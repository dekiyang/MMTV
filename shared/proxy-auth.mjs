// 代理请求鉴权的唯一共享实现
// 使用方：server.mjs（自托管）、api/proxy（Vercel）、netlify/functions/proxy.mjs、
//        functions/proxy（Cloudflare Pages），以及浏览器端 js/proxy-auth.js 的本地校验。
// 约束：本文件必须保持运行时无关（不 import node:* 内置模块），
//      密码哈希由调用方通过 hashPassword 注入（Node 用 node:crypto，边缘运行时用 WebCrypto）。

// 鉴权参数有效期（10 分钟）
export const AUTH_MAX_AGE_MS = 10 * 60 * 1000;

const FAILURE_TEXT = {
    'missing-expected-hash': '服务端缺少密码哈希',
    'hash-mismatch': '密码哈希不匹配',
    'invalid-timestamp': '时间戳格式非法',
    'expired': '时间戳过期',
};

/**
 * 校验鉴权三要素：auth（密码哈希）、t（时间戳）。纯函数，便于各端复用与测试。
 * @param {{ authHash?: string|null, expectedHash?: string|null, timestamp?: string|null, now?: number }} params
 * @returns {{ valid: boolean, reason: string }}
 */
export function checkAuthToken({ authHash, expectedHash, timestamp, now = Date.now() }) {
    if (!expectedHash) return { valid: false, reason: 'missing-expected-hash' };
    if (!authHash || authHash !== expectedHash) return { valid: false, reason: 'hash-mismatch' };
    // 未带时间戳时保持既有行为：视为有效（仅校验密码哈希）
    if (timestamp === undefined || timestamp === null || timestamp === '') {
        return { valid: true, reason: 'no-timestamp' };
    }
    const parsed = Number.parseInt(timestamp, 10);
    // 旧实现中 parseInt 得到 NaN 时比较结果为 false，畸形时间戳可绕过有效期校验
    if (!Number.isFinite(parsed)) return { valid: false, reason: 'invalid-timestamp' };
    if (now - parsed > AUTH_MAX_AGE_MS) return { valid: false, reason: 'expired' };
    return { valid: true, reason: 'ok' };
}

/**
 * 服务端鉴权入口：从查询参数取 auth/t，与 PASSWORD 的哈希比对。
 * @param {URLSearchParams} searchParams 请求查询参数
 * @param {{ password?: string, hashPassword: (password: string) => Promise<string>|string, now?: number, logger?: Console }} options
 * @returns {Promise<boolean>}
 */
export async function validateProxyAuthParams(searchParams, { password, hashPassword, now, logger = console } = {}) {
    if (!password) {
        logger.error('服务器未设置 PASSWORD 环境变量，代理访问被拒绝');
        return false;
    }
    if (typeof hashPassword !== 'function') {
        throw new TypeError('validateProxyAuthParams 需要传入 hashPassword 函数');
    }

    const expectedHash = await hashPassword(password);
    const result = checkAuthToken({
        authHash: searchParams.get('auth'),
        expectedHash,
        timestamp: searchParams.get('t'),
        now,
    });

    if (!result.valid) {
        // 注意：不要把期望的哈希写进日志，等于把代理口令打到平台日志里
        logger.warn(`代理请求鉴权失败：${FAILURE_TEXT[result.reason] || result.reason}`);
    }

    return result.valid;
}
