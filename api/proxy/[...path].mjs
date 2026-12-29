// /api/proxy/[...path].mjs - Vercel Serverless Function (ES Module)

import fetch from 'node-fetch';
import { URL } from 'url'; // 使用 Node.js 内置 URL 处理
import { sha256 } from '../../js/sha256.js'; // 全仓库唯一的 WebCrypto SHA-256 实现
import { validateProxyAuthParams } from '../../shared/proxy-auth.mjs';
import { checkProxyTarget } from '../../shared/ssrf-guard.mjs';
import { isM3u8Content, shouldStreamUpstream, processM3u8Content, buildProxyAuthQuery, isM3u8Url } from '../../shared/hls-rewrite.mjs';

// --- 配置 (从环境变量读取) ---
const DEBUG_ENABLED = process.env.DEBUG === 'true';
const CACHE_TTL = parseInt(process.env.CACHE_TTL || '86400', 10); // 默认 24 小时
const MAX_RECURSION = parseInt(process.env.MAX_RECURSION || '5', 10); // 默认 5 层

// --- User Agent 处理 ---
// 默认 User Agent 列表
let USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
];
// 尝试从环境变量读取并解析 USER_AGENTS_JSON
try {
    const agentsJsonString = process.env.USER_AGENTS_JSON;
    if (agentsJsonString) {
        const parsedAgents = JSON.parse(agentsJsonString);
        // 检查解析结果是否为非空数组
        if (Array.isArray(parsedAgents) && parsedAgents.length > 0) {
            USER_AGENTS = parsedAgents; // 使用环境变量中的数组
            console.log(`[代理日志] 已从环境变量加载 ${USER_AGENTS.length} 个 User Agent。`);
        } else {
            console.warn("[代理日志] 环境变量 USER_AGENTS_JSON 不是有效的非空数组，使用默认值。");
        }
    } else {
        console.log("[代理日志] 未设置环境变量 USER_AGENTS_JSON，使用默认 User Agent。");
    }
} catch (e) {
    // 如果 JSON 解析失败，记录错误并使用默认值
    console.error(`[代理日志] 解析环境变量 USER_AGENTS_JSON 出错: ${e.message}。使用默认 User Agent。`);
}

// 重定向最大跳数（环境变量可覆盖）
const MAX_REDIRECTS = parseInt(process.env.MAX_REDIRECTS || '5', 10);

// 需要当文本处理的响应体上限（m3u8 列表通常只有几十 KB，4MB 足够宽松）
const TEXT_MAX_BYTES = parseInt(process.env.M3U8_MAX_BYTES || '4194304', 10);

// 上游请求超时（毫秒）
const REQUEST_TIMEOUT = parseInt(process.env.REQUEST_TIMEOUT || '15000', 10);


// --- 辅助函数 ---

// 重定向目标被 SSRF 黑名单拒绝时抛出，调用方据此返回 400
class BlockedTargetError extends Error {
    constructor(targetUrl) {
        super(`重定向目标被拒绝: ${targetUrl}`);
        this.name = 'BlockedTargetError';
        this.targetUrl = targetUrl;
    }
}

function logDebug(message) {
    if (DEBUG_ENABLED) {
        console.log(`[代理日志] ${message}`);
    }
}

// SSRF 防护：内置私网/保留网段表（shared/ssrf-guard.mjs）+ 环境变量附加黑名单。
// 语义变化：BLOCKED_HOSTS / BLOCKED_IP_PREFIXES 只做「附加」拦截，内置表始终生效。
function isValidUrl(urlString) {
    const { allowed, reason } = checkProxyTarget(urlString, {
        blockedHosts: process.env.BLOCKED_HOSTS,
        blockedIpPrefixes: process.env.BLOCKED_IP_PREFIXES,
        allowPrivateNetwork: process.env.ALLOW_PRIVATE_PROXY_TARGETS === 'true',
    });
    if (!allowed) logDebug(`[SSRF 防护] 拒绝代理目标 ${urlString}: ${reason}`);
    return allowed;
}

/**
 * 从代理请求路径中提取编码后的目标 URL。
 * @param {string} encodedPath - URL 编码后的路径部分 (例如 "https%3A%2F%2F...")
 * @returns {string|null} 解码后的目标 URL，如果无效则返回 null。
 */
function getTargetUrlFromPath(encodedPath) {
    if (!encodedPath) {
        logDebug("getTargetUrlFromPath 收到空路径。");
        return null;
    }
    try {
        const decodedUrl = decodeURIComponent(encodedPath);
        // 基础检查，看是否像一个 HTTP/HTTPS URL
        if (decodedUrl.match(/^https?:\/\/.+/i)) {
            return decodedUrl;
        } else {
            logDebug(`无效的解码 URL 格式: ${decodedUrl}`);
            // 备选检查：原始路径是否未编码但看起来像 URL？
            if (encodedPath.match(/^https?:\/\/.+/i)) {
                logDebug(`警告: 路径未编码但看起来像 URL: ${encodedPath}`);
                return encodedPath;
            }
            return null;
        }
    } catch (e) {
        // 捕获解码错误 (例如格式错误的 URI)
        logDebug(`解码目标 URL 出错: ${encodedPath} - ${e.message}`);
        return null;
    }
}

function getRandomUserAgent() {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

/**
 * 手动跟随重定向：每一跳都重新做 SSRF 校验，避免 302 跳到内网地址。
 * node-fetch 的 redirect:'follow' 只在入口校验一次，可被跳转绕过，故改为 manual。
 */
async function fetchWithRedirectCheck(targetUrl, headers) {
    let currentUrl = targetUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        // 每跳单独计时，避免单次请求无限挂起
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
        let response;
        try {
            response = await fetch(currentUrl, { headers, redirect: 'manual', signal: controller.signal });
        } catch (error) {
            if (error.name === 'AbortError') {
                throw new Error(`上游请求超时 (${REQUEST_TIMEOUT}ms): ${currentUrl}`);
            }
            throw error;
        } finally {
            clearTimeout(timer);
        }
        const status = response.status;
        if (status >= 300 && status < 400) {
            const location = response.headers.get('location');
            if (!location) {
                return { response, finalUrl: currentUrl };
            }
            const nextUrl = new URL(location, currentUrl).toString();
            if (!isValidUrl(nextUrl)) {
                throw new BlockedTargetError(nextUrl);
            }
            logDebug(`跟随重定向 ${status}: ${currentUrl} -> ${nextUrl}`);
            currentUrl = nextUrl;
            continue;
        }
        return { response, finalUrl: currentUrl };
    }
    throw new Error(`重定向次数超过上限 (${MAX_REDIRECTS}): ${targetUrl}`);
}

function buildUpstreamHeaders(targetUrl, requestHeaders) {
    // 准备请求头
    const headers = {
        'User-Agent': getRandomUserAgent(),
        'Accept': requestHeaders['accept'] || '*/*', // 传递原始 Accept 头（如果有）
        'Accept-Language': requestHeaders['accept-language'] || 'zh-CN,zh;q=0.9,en;q=0.8',
        // 尝试设置一个合理的 Referer
        'Referer': requestHeaders['referer'] || new URL(targetUrl).origin,
    };
    // Range 透传：fMP4 / BYTERANGE 播放器会按字节区间请求，不透传会退化成整包下载。
    // m3u8 是文本列表，切片没有意义，这里直接忽略它的 Range。
    const range = requestHeaders['range'] || requestHeaders['Range'];
    if (range && !isM3u8Url(targetUrl)) {
        headers['Range'] = range;
    }
    // 清理空值的头
    Object.keys(headers).forEach(key => headers[key] === undefined || headers[key] === null || headers[key] === '' ? delete headers[key] : {});
    return headers;
}

// 发起上游请求并校验状态（重定向逐跳校验）
async function fetchUpstream(targetUrl, requestHeaders) {
    const headers = buildUpstreamHeaders(targetUrl, requestHeaders);
    logDebug(`准备请求目标: ${targetUrl}，请求头: ${JSON.stringify(headers)}`);

    const { response, finalUrl } = await fetchWithRedirectCheck(targetUrl, headers);

    // 检查响应是否成功
    if (!response.ok) {
        const errorBody = await response.text().catch(() => ''); // 尝试获取错误响应体
        logDebug(`请求失败: ${response.status} ${response.statusText} - ${finalUrl}`);
        // 创建一个包含状态码的错误对象
        const err = new Error(`HTTP 错误 ${response.status}: ${response.statusText}. URL: ${finalUrl}. Body: ${errorBody.substring(0, 200)}`);
        err.status = response.status; // 将状态码附加到错误对象
        throw err;
    }

    return { response, finalUrl };
}

function tooLargeError(limit) {
    const err = new Error(`上游响应体超过文本处理上限 (${limit} 字节)`);
    err.status = 502;
    err.isTooLarge = true;
    return err;
}

// 边读边计数，超过上限立即中断，避免把超大响应整包读进内存
async function readTextCapped(response, limit) {
    const declared = Number(response.headers.get('content-length') || '0');
    if (declared > limit) {
        response.body?.destroy?.();
        throw tooLargeError(limit);
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
        total += chunk.length;
        if (total > limit) {
            response.body.destroy?.();
            throw tooLargeError(limit);
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

async function fetchContentWithType(targetUrl, requestHeaders) {
    try {
        const { response, finalUrl } = await fetchUpstream(targetUrl, requestHeaders);

        // 读取响应内容（带上限）
        const content = await readTextCapped(response, TEXT_MAX_BYTES);
        const contentType = response.headers.get('content-type') || '';
        logDebug(`请求成功: ${finalUrl}, Content-Type: ${contentType}, 内容长度: ${content.length}`);
        // 返回结果（finalUrl 用于 m3u8 相对路径解析，避免重定向后基准错误）
        return { content, contentType, responseHeaders: response.headers, finalUrl };

    } catch (error) {
        // 捕获 fetch 本身的错误（网络、超时等）或上面抛出的 HTTP 错误
        logDebug(`请求异常 ${targetUrl}: ${error.message}`);
        // 重定向被拦截的错误保留类型，交给上层返回 400
        if (error instanceof BlockedTargetError) throw error;
        // 超限错误保留 502
        if (error.isTooLarge) throw error;
        // 重新抛出，确保包含原始错误信息
        throw new Error(`请求目标 URL 失败 ${targetUrl}: ${error.message}`);
    }
}

/**
 * 验证代理请求的鉴权（规则见 shared/proxy-auth.mjs）
 */
function validateAuth(req) {
    return validateProxyAuthParams(new URL(req.url, 'http://localhost').searchParams, {
        password: process.env.PASSWORD,
        hashPassword: sha256,
    });
}

// --- Vercel Handler 函数 ---
export default async function handler(req, res) {
    // --- 记录请求开始 ---
    console.info('--- Vercel 代理请求开始 ---');
    console.info('时间:', new Date().toISOString());
    console.info('方法:', req.method);
    console.info('URL:', req.url); // 原始请求 URL (例如 /proxy/...)
    console.info('查询参数:', JSON.stringify(req.query)); // Vercel 解析的查询参数

    // --- 提前设置 CORS 头 ---
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*'); // 允许所有请求头

    // --- 处理 OPTIONS 预检请求 ---
    if (req.method === 'OPTIONS') {
        console.info("处理 OPTIONS 预检请求");
        res.status(204).setHeader('Access-Control-Max-Age', '86400').end(); // 缓存预检结果 24 小时
        return;
    }

    let targetUrl = null; // 初始化目标 URL

    try { // ---- 开始主处理逻辑的 try 块 ----

        // --- 验证鉴权 ---
        const isAuthorized = await validateAuth(req);
        if (!isAuthorized) {
            console.warn('代理请求鉴权失败');
            res.status(401).json({
                success: false,
                error: '代理访问未授权：请检查密码配置或鉴权参数'
            });
            return;
        }

        // --- 提取目标 URL (主要依赖 req.query["...path"]) ---
        // Vercel 将 :path* 捕获的内容（可能包含斜杠）放入 req.query["...path"] 数组
        const pathData = req.query["...path"]; // 使用正确的键名
        let encodedUrlPath = '';

        if (pathData) {
            if (Array.isArray(pathData)) {
                encodedUrlPath = pathData.join('/'); // 重新组合
                console.info(`从 req.query["...path"] (数组) 组合的编码路径: ${encodedUrlPath}`);
            } else if (typeof pathData === 'string') {
                encodedUrlPath = pathData; // 也处理 Vercel 可能只返回字符串的情况
                console.info(`从 req.query["...path"] (字符串) 获取的编码路径: ${encodedUrlPath}`);
            } else {
                console.warn(`[代理警告] req.query["...path"] 类型未知: ${typeof pathData}`);
            }
        } else {
            console.warn(`[代理警告] req.query["...path"] 为空或未定义。`);
            // 备选：尝试从 req.url 提取（如果需要）
            if (req.url && req.url.startsWith('/proxy/')) {
                encodedUrlPath = req.url.substring('/proxy/'.length);
                console.info(`使用备选方法从 req.url 提取的编码路径: ${encodedUrlPath}`);
            }
        }

        // 如果仍然为空，则无法继续
        if (!encodedUrlPath) {
             throw new Error("无法从请求中确定编码后的目标路径。");
        }

        // 解析目标 URL
        targetUrl = getTargetUrlFromPath(encodedUrlPath);
        console.info(`解析出的目标 URL: ${targetUrl || 'null'}`); // 记录解析结果

        // 检查目标 URL 是否有效
        if (!targetUrl) {
            // 抛出包含更多上下文的错误
            throw new Error(`无效的代理请求路径。无法从组合路径 "${encodedUrlPath}" 中提取有效的目标 URL。`);
        }

        // --- SSRF 防护：黑名单校验（与 server.mjs 一致）---
        if (!isValidUrl(targetUrl)) {
            console.warn(`[SSRF 防护] 已拦截不允许的代理目标: ${targetUrl}`);
            res.status(400).json({ success: false, error: '无效的 URL' });
            return;
        }

        console.info(`开始处理目标 URL 的代理请求: ${targetUrl}`);

        // --- 获取上游响应 ---
        const { response: upstream, finalUrl } = await fetchUpstream(targetUrl, req.headers);
        const contentType = upstream.headers.get('content-type') || '';

        // --- 二进制媒体（分片 / 密钥 / 图片 / 字幕等）直接流式透传，不整包读入内存 ---
        if (shouldStreamUpstream(finalUrl, contentType)) {
            const isPartial = upstream.status === 206;
            console.info(`流式透传二进制内容: ${finalUrl}, 类型: ${contentType}, 状态: ${upstream.status}`);
            upstream.headers.forEach((value, key) => {
                const lowerKey = key.toLowerCase();
                if (!lowerKey.startsWith('access-control-') &&
                    lowerKey !== 'content-encoding' && // node-fetch 已解压
                    // 206 的 content-length 是本次区间长度，必须原样回传；200 经过解压后长度已变
                    (lowerKey !== 'content-length' || isPartial)) {
                    res.setHeader(key, value);
                }
            });
            res.setHeader('Cache-Control', `public, max-age=${CACHE_TTL}`);
            // 206 Partial Content 必须原样回传状态码，播放器据此判断区间是否命中
            res.status(upstream.status || 200);
            if (req.method === 'HEAD' || !upstream.body) {
                res.end();
                return;
            }
            // 客户端断开时同步终止上游连接
            res.on?.('close', () => upstream.body.destroy?.());
            upstream.body.pipe(res);
            return;
        }

        // --- 文本类内容（m3u8 或其它文本）：读取时限制大小 ---
        const content = await readTextCapped(upstream, TEXT_MAX_BYTES);

        // --- 如果是 M3U8，处理并返回 ---
        if (isM3u8Content(content, contentType)) {
            console.info(`正在处理 M3U8 内容: ${targetUrl}`);
            const processedM3u8 = await processM3u8Content(finalUrl, content, {
                fetchContent: (url) => fetchContentWithType(url, {}),
                log: logDebug,
                maxRecursion: MAX_RECURSION,
                // 重写后的子列表 / 分片 / KEY 必须自带鉴权，否则播放器请求会 401
                authQuery: buildProxyAuthQuery(new URL(req.url, 'http://localhost').searchParams.get('auth')),
            });

            console.info(`成功处理 M3U8: ${targetUrl}`);
            // 发送处理后的 M3U8 响应
            res.status(200)
                .setHeader('Content-Type', 'application/vnd.apple.mpegurl;charset=utf-8')
                .setHeader('Cache-Control', `public, max-age=${CACHE_TTL}`)
                // 移除可能导致问题的原始响应头
                .removeHeader('content-encoding') // 很重要！node-fetch 已解压
                .removeHeader('content-length')   // 长度已改变
                .send(processedM3u8); // 发送 M3U8 文本

        } else {
            // --- 如果不是 M3U8，直接返回原始内容 ---
            console.info(`直接返回非 M3U8 内容: ${targetUrl}, 类型: ${contentType}`);

            // 设置原始响应头，但排除有问题的头和 CORS 头（已设置）
            upstream.headers.forEach((value, key) => {
                 const lowerKey = key.toLowerCase();
                 if (!lowerKey.startsWith('access-control-') &&
                     lowerKey !== 'content-encoding' && // 很重要！
                     lowerKey !== 'content-length') {   // 很重要！
                     res.setHeader(key, value); // 设置其他原始头
                 }
             });
            // 设置我们自己的缓存策略
            res.setHeader('Cache-Control', `public, max-age=${CACHE_TTL}`);

            // 发送原始（已解压）内容
            res.status(200).send(content);
        }

    // ---- 结束主处理逻辑的 try 块 ----
    } catch (error) { // ---- 捕获处理过程中的任何错误 ----
        // 重定向跳到黑名单目标：按无效 URL 处理（与入口 SSRF 校验一致）
        if (error instanceof BlockedTargetError) {
            console.warn(`[SSRF 防护] 已拦截不允许的重定向目标: ${error.targetUrl}`);
            if (!res.headersSent) {
                res.status(400).json({ success: false, error: '无效的 URL' });
            }
            return;
        }

        // **检查这个错误是否是 "Assignment to constant variable"**
        console.error(`[代理错误处理 V3] 捕获错误！目标: ${targetUrl || '解析失败'} | 错误类型: ${error.constructor.name} | 错误消息: ${error.message}`);
        console.error(`[代理错误堆栈 V3] ${error.stack}`); // 记录完整的错误堆栈信息

        // 特别标记 "Assignment to constant variable" 错误
        if (error instanceof TypeError && error.message.includes("Assignment to constant variable")) {
             console.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
             console.error("捕获到 'Assignment to constant variable' 错误!");
             console.error("请再次检查函数代码及所有辅助函数中，是否有 const 声明的变量被重新赋值。");
             console.error("错误堆栈指向:", error.stack);
             console.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
        }

        // 尝试从错误对象获取状态码：超限统一 502，其余保持原有的 500 语义
        const statusCode = error.isTooLarge ? 502 : 500;

        // 确保在发送错误响应前没有发送过响应头
        if (!res.headersSent) {
             res.setHeader('Content-Type', 'application/json');
             // CORS 头应该已经在前面设置好了
             res.status(statusCode).json({
                success: false,
                error: `代理处理错误: ${error.message}`, // 返回错误消息给前端
                targetUrl: targetUrl // 包含目标 URL 以便调试
            });
        } else {
            // 如果响应头已发送，无法再发送 JSON 错误
            console.error("[代理错误处理 V3] 响应头已发送，无法发送 JSON 错误响应。");
            // 尝试结束响应
             if (!res.writableEnded) {
                 res.end();
             }
        }
    } finally {
         // 记录请求处理结束
         console.info('--- Vercel 代理请求结束 ---');
    }
}

// --- 说明 ---
// 本文件只保留 Vercel 平台相关逻辑（参数解析、抓取、响应构造）。
// m3u8 解析与重写、URL 解析等通用能力已收敛到 shared/hls-rewrite.mjs。
