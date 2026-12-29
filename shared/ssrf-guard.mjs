// 代理目标安全校验（SSRF 防护）的唯一共享实现
// 使用方：server.mjs（自托管）、api/proxy（Vercel）、netlify/functions/proxy.mjs（Netlify）、
//        functions/proxy（Cloudflare Pages）。
// 约束：运行时无关 —— 不 import node:* 内置模块，Node / 边缘运行时均可加载。
//
// 规则：内置「私网 + 保留网段」表始终生效；环境变量 BLOCKED_HOSTS / BLOCKED_IP_PREFIXES
// 仅作为附加黑名单（语义与旧实现不同，见 .env.example 说明）。
// 覆盖的绕过形式：IPv4 数字/十六进制/八进制变体（依赖 WHATWG URL 规范化）、
// [::1] 带方括号的主机名、IPv4-mapped IPv6（[::ffff:127.0.0.1]）、NAT64、
// 以及 172.16.0.0/12 的精确匹配（修掉旧实现 172. 前缀把 172.32.x 等公网地址误杀）。

// IPv4 私网 / 保留网段表（base + 前缀位数）
const IPV4_RESERVED_RANGES = [
    { base: [0, 0, 0, 0], bits: 8, label: '0.0.0.0/8（本网络）' },
    { base: [10, 0, 0, 0], bits: 8, label: '10.0.0.0/8（私网）' },
    { base: [100, 64, 0, 0], bits: 10, label: '100.64.0.0/10（运营商级 NAT）' },
    { base: [127, 0, 0, 0], bits: 8, label: '127.0.0.0/8（回环）' },
    { base: [169, 254, 0, 0], bits: 16, label: '169.254.0.0/16（链路本地 / 云元数据）' },
    { base: [172, 16, 0, 0], bits: 12, label: '172.16.0.0/12（私网）' },
    { base: [192, 0, 0, 0], bits: 24, label: '192.0.0.0/24（IETF 协议保留）' },
    { base: [192, 0, 2, 0], bits: 24, label: '192.0.2.0/24（TEST-NET-1）' },
    { base: [192, 168, 0, 0], bits: 16, label: '192.168.0.0/16（私网）' },
    { base: [198, 18, 0, 0], bits: 15, label: '198.18.0.0/15（基准测试）' },
    { base: [198, 51, 100, 0], bits: 24, label: '198.51.100.0/24（TEST-NET-2）' },
    { base: [203, 0, 113, 0], bits: 24, label: '203.0.113.0/24（TEST-NET-3）' },
    { base: [224, 0, 0, 0], bits: 4, label: '224.0.0.0/4（组播）' },
    { base: [240, 0, 0, 0], bits: 4, label: '240.0.0.0/4（保留）' },
];

// 本机 / 本地域名
const BLOCKED_HOSTNAMES = ['localhost', 'localhost.localdomain', 'ip6-localhost', 'metadata.google.internal'];
const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local'];

/**
 * 规范化主机名：去方括号（IPv6）、去末尾点、转小写。
 * @param {string} hostname
 * @returns {string}
 */
export function normalizeHostname(hostname) {
    if (!hostname) return '';
    let host = String(hostname).trim().toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) {
        host = host.slice(1, -1);
    }
    if (host.endsWith('.')) {
        host = host.slice(0, -1);
    }
    return host;
}

function parseIPv4(host) {
    const parts = host.split('.');
    if (parts.length !== 4) return null;
    const nums = [];
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const value = Number(part);
        if (value > 255) return null;
        nums.push(value);
    }
    return nums;
}

function ipv4ToUint32(nums) {
    return ((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0;
}

function ipv4InReservedRange(nums) {
    const value = ipv4ToUint32(nums);
    for (const rule of IPV4_RESERVED_RANGES) {
        const mask = rule.bits === 0 ? 0 : (0xffffffff << (32 - rule.bits)) >>> 0;
        if ((value & mask) === (ipv4ToUint32(rule.base) & mask)) {
            return rule.label;
        }
    }
    return null;
}

// 解析 IPv6 为 8 组 16 位整数；兼容内嵌 IPv4 写法（::ffff:127.0.0.1）
function parseIPv6(host) {
    let value = host;
    const zoneIndex = value.indexOf('%');
    if (zoneIndex !== -1) value = value.slice(0, zoneIndex);
    if (!value.includes(':')) return null;

    // 末尾若为点分 IPv4（正常经 URL 规范化后不会出现），先换算成两组十六进制
    const lastColon = value.lastIndexOf(':');
    const tail = value.slice(lastColon + 1);
    if (tail.includes('.')) {
        const v4 = parseIPv4(tail);
        if (!v4) return null;
        const high = ((v4[0] << 8) | v4[1]).toString(16);
        const low = ((v4[2] << 8) | v4[3]).toString(16);
        value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
    }

    const compressed = value.split('::');
    if (compressed.length > 2) return null;
    const left = compressed[0] ? compressed[0].split(':') : [];
    const right = compressed.length === 2 && compressed[1] ? compressed[1].split(':') : [];
    const total = left.length + right.length;
    if (compressed.length === 1 && total !== 8) return null;
    if (compressed.length === 2 && total > 7) return null;
    const zeros = 8 - total;
    const segments = [...left, ...new Array(compressed.length === 2 ? zeros : 0).fill('0'), ...right];
    if (segments.length !== 8) return null;

    const groups = [];
    for (const segment of segments) {
        if (!/^[0-9a-f]{1,4}$/.test(segment)) return null;
        groups.push(parseInt(segment, 16));
    }
    return groups;
}

function ipv4FromGroups(high, low) {
    return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function classifyIPv6(groups) {
    if (groups.every((g) => g === 0)) return '::（未指定地址）';
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return '::1（回环）';
    if ((groups[0] & 0xfe00) === 0xfc00) return 'fc00::/7（唯一本地地址）';
    if ((groups[0] & 0xffc0) === 0xfe80) return 'fe80::/10（链路本地）';
    if ((groups[0] & 0xff00) === 0xff00) return 'ff00::/8（组播）';
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return '2001:db8::/32（文档地址）';

    const headIsZero = groups.slice(0, 5).every((g) => g === 0);
    const isIpv4Mapped = headIsZero && groups[5] === 0xffff;
    const isIpv4Compatible = headIsZero && groups[5] === 0;
    const isNat64 = groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0);
    if (isIpv4Mapped || isIpv4Compatible || isNat64) {
        const embedded = ipv4FromGroups(groups[6], groups[7]);
        const label = ipv4InReservedRange(embedded);
        if (label) return `IPv6 内嵌 ${label}`;
    }
    return null;
}

/**
 * 判断主机名是否指向私网 / 保留地址 / 本机域名。
 * @param {string} hostname
 * @returns {string|null} 命中时返回可读原因，未命中返回 null
 */
export function classifyPrivateHost(hostname) {
    const host = normalizeHostname(hostname);
    if (!host) return 'empty-hostname';

    if (BLOCKED_HOSTNAMES.includes(host) || BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
        return '本机 / 本地域名';
    }

    const ipv4 = parseIPv4(host);
    if (ipv4) return ipv4InReservedRange(ipv4);

    if (host.includes(':')) {
        const ipv6 = parseIPv6(host);
        // 解析失败时按拒绝处理（fail-closed）
        if (!ipv6) return '无法解析的 IPv6 地址';
        return classifyIPv6(ipv6);
    }

    return null;
}

function toHostList(value) {
    if (!value) return [];
    const list = Array.isArray(value) ? value : String(value).split(',');
    return list.map((item) => normalizeHostname(item)).filter(Boolean);
}

function toPrefixList(value) {
    if (!value) return [];
    const list = Array.isArray(value) ? value : String(value).split(',');
    return list.map((item) => String(item).trim().toLowerCase()).filter(Boolean);
}

/**
 * 校验代理目标是否允许访问。
 * @param {string} rawUrl 目标 URL
 * @param {{ blockedHosts?: string|string[], blockedIpPrefixes?: string|string[], allowPrivateNetwork?: boolean }} [options]
 *   blockedHosts / blockedIpPrefixes 为「附加」黑名单；allowPrivateNetwork 仅用于本地联调（默认 false）。
 * @returns {{ allowed: boolean, reason: string }}
 */
export function checkProxyTarget(rawUrl, options = {}) {
    let parsed;
    try {
        parsed = new URL(typeof rawUrl === 'string' ? rawUrl : String(rawUrl ?? ''));
    } catch {
        return { allowed: false, reason: 'url-parse-error' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { allowed: false, reason: `protocol-not-allowed: ${parsed.protocol}` };
    }

    const hostname = normalizeHostname(parsed.hostname);
    if (!hostname) {
        return { allowed: false, reason: 'empty-hostname' };
    }

    if (!options.allowPrivateNetwork) {
        const privateReason = classifyPrivateHost(hostname);
        if (privateReason) {
            return { allowed: false, reason: `private-network: ${privateReason}` };
        }
    }

    if (toHostList(options.blockedHosts).includes(hostname)) {
        return { allowed: false, reason: 'env-blocked-host' };
    }
    for (const prefix of toPrefixList(options.blockedIpPrefixes)) {
        if (hostname.startsWith(prefix)) {
            return { allowed: false, reason: 'env-blocked-prefix' };
        }
    }

    return { allowed: true, reason: 'ok' };
}

/**
 * 布尔版本，供各端 isValidUrl() 直接复用。
 * @param {string} rawUrl
 * @param {Parameters<typeof checkProxyTarget>[1]} [options]
 * @returns {boolean}
 */
export function isAllowedProxyTarget(rawUrl, options = {}) {
    return checkProxyTarget(rawUrl, options).allowed;
}
