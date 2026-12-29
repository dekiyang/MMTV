// /netlify/functions/proxy.mjs - Netlify Function (ES Module)

import fetch from 'node-fetch';
import { URL } from 'url'; // Use Node.js built-in URL
import { sha256 } from '../../js/sha256.js'; // 全仓库唯一的 WebCrypto SHA-256 实现
import { validateProxyAuthParams } from '../../shared/proxy-auth.mjs';
import { checkProxyTarget } from '../../shared/ssrf-guard.mjs';
import { isM3u8Content, shouldStreamUpstream, processM3u8Content, buildProxyAuthQuery, isM3u8Url } from '../../shared/hls-rewrite.mjs';

// --- Configuration (Read from Environment Variables) ---
const DEBUG_ENABLED = process.env.DEBUG === 'true';
const CACHE_TTL = parseInt(process.env.CACHE_TTL || '86400', 10); // Default 24 hours
const MAX_RECURSION = parseInt(process.env.MAX_RECURSION || '5', 10); // Default 5 levels

// --- User Agent Handling ---
let USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
];
try {
    const agentsJsonString = process.env.USER_AGENTS_JSON;
    if (agentsJsonString) {
        const parsedAgents = JSON.parse(agentsJsonString);
        if (Array.isArray(parsedAgents) && parsedAgents.length > 0) {
            USER_AGENTS = parsedAgents;
            console.log(`[Proxy Log Netlify] Loaded ${USER_AGENTS.length} user agents from environment variable.`);
        } else {
            console.warn("[Proxy Log Netlify] USER_AGENTS_JSON environment variable is not a valid non-empty array, using default.");
        }
    } else {
        console.log("[Proxy Log Netlify] USER_AGENTS_JSON environment variable not set, using default user agents.");
    }
} catch (e) {
    console.error(`[Proxy Log Netlify] Error parsing USER_AGENTS_JSON environment variable: ${e.message}. Using default user agents.`);
}
// 重定向最大跳数（环境变量可覆盖）
const MAX_REDIRECTS = parseInt(process.env.MAX_REDIRECTS || '5', 10);

// 需要当文本处理的响应体上限（m3u8 列表通常很小）
const TEXT_MAX_BYTES = parseInt(process.env.M3U8_MAX_BYTES || '4194304', 10);

// Netlify Functions 只能整包返回响应体，这里给二进制内容一个硬上限，
// 超过直接 502，避免把超大分片读进内存（Netlify 自身响应上限约 6MB）。
const MAX_INLINE_BYTES = parseInt(process.env.MAX_INLINE_BYTES || '6291456', 10);

// 上游请求超时（毫秒）
const REQUEST_TIMEOUT = parseInt(process.env.REQUEST_TIMEOUT || '15000', 10);

// --- Helper Functions (m3u8 解析与重写已收敛到 shared/hls-rewrite.mjs) ---

// 重定向目标被 SSRF 黑名单拒绝时抛出，调用方据此返回 400
class BlockedTargetError extends Error {
    constructor(targetUrl) {
        super(`Blocked redirect target: ${targetUrl}`);
        this.name = 'BlockedTargetError';
        this.targetUrl = targetUrl;
    }
}

function logDebug(message) {
    if (DEBUG_ENABLED) {
        console.log(`[Proxy Log Netlify] ${message}`);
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
    if (!allowed) logDebug(`[SSRF 防护] Rejected target ${urlString}: ${reason}`);
    return allowed;
}

function getTargetUrlFromPath(encodedPath) {
    if (!encodedPath) { logDebug("getTargetUrlFromPath received empty path."); return null; }
    try {
        const decodedUrl = decodeURIComponent(encodedPath);
        if (decodedUrl.match(/^https?:\/\/.+/i)) { return decodedUrl; }
        else {
            logDebug(`Invalid decoded URL format: ${decodedUrl}`);
            if (encodedPath.match(/^https?:\/\/.+/i)) { logDebug(`Warning: Path was not encoded but looks like URL: ${encodedPath}`); return encodedPath; }
            return null;
        }
    } catch (e) { logDebug(`Error decoding target URL: ${encodedPath} - ${e.message}`); return null; }
}

function getRandomUserAgent() { return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]; }

/**
 * 验证代理请求的鉴权（规则见 shared/proxy-auth.mjs）
 */
function validateAuth(event) {
    return validateProxyAuthParams(new URLSearchParams(event.queryStringParameters || {}), {
        password: process.env.PASSWORD,
        hashPassword: sha256,
    });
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
                throw new Error(`Upstream timeout (${REQUEST_TIMEOUT}ms): ${currentUrl}`);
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
            logDebug(`Follow redirect ${status}: ${currentUrl} -> ${nextUrl}`);
            currentUrl = nextUrl;
            continue;
        }
        return { response, finalUrl: currentUrl };
    }
    throw new Error(`Too many redirects (${MAX_REDIRECTS}): ${targetUrl}`);
}

// Netlify 传入的 event.headers 键名大小写不固定，这里统一按小写查找
function getHeaderValue(headers, name) {
    if (!headers) return undefined;
    const target = name.toLowerCase();
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === target) return headers[key];
    }
    return undefined;
}

// 发起上游请求并校验状态（重定向逐跳校验）
async function fetchUpstream(targetUrl, requestHeaders) {
    const headers = {
        'User-Agent': getRandomUserAgent(),
        'Accept': requestHeaders['accept'] || '*/*',
        'Accept-Language': requestHeaders['accept-language'] || 'zh-CN,zh;q=0.9,en;q=0.8',
        'Referer': requestHeaders['referer'] || new URL(targetUrl).origin,
    };
    // Range 透传：fMP4 / BYTERANGE 播放器按字节区间请求，不透传会退化成整包下载。
    // m3u8 是文本列表，切片没有意义，直接忽略它的 Range。
    const range = getHeaderValue(requestHeaders, 'range');
    if (range && !isM3u8Url(targetUrl)) {
        headers['Range'] = range;
    }
    Object.keys(headers).forEach(key => headers[key] === undefined || headers[key] === null || headers[key] === '' ? delete headers[key] : {});
    logDebug(`Fetching target: ${targetUrl} with headers: ${JSON.stringify(headers)}`);

    const { response, finalUrl } = await fetchWithRedirectCheck(targetUrl, headers);
    if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        logDebug(`Fetch failed: ${response.status} ${response.statusText} - ${finalUrl}`);
        const err = new Error(`HTTP error ${response.status}: ${response.statusText}. URL: ${finalUrl}. Body: ${errorBody.substring(0, 200)}`);
        err.status = response.status; throw err;
    }
    return { response, finalUrl };
}

function tooLargeError(limit) {
    const err = new Error(`上游响应体超过内存处理上限 (${limit} 字节)`);
    err.status = 502;
    err.isTooLarge = true;
    return err;
}

// 边读边计数，超过上限立即中断，避免整包读入内存
async function readBufferCapped(response, limit) {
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
    return Buffer.concat(chunks);
}

async function readTextCapped(response, limit) {
    return (await readBufferCapped(response, limit)).toString('utf8');
}

async function fetchContentWithType(targetUrl, requestHeaders) {
    try {
        const { response, finalUrl } = await fetchUpstream(targetUrl, requestHeaders);
        const content = await readBufferCapped(response, TEXT_MAX_BYTES);
        const contentType = response.headers.get('content-type') || '';
        const text = content.toString('utf8');
        logDebug(`Fetch success: ${finalUrl}, Content-Type: ${contentType}, Length: ${text.length}`);
        // finalUrl 用于 m3u8 相对路径解析，避免重定向后基准错误
        return { content: text, contentType, responseHeaders: response.headers, finalUrl };
    } catch (error) {
        logDebug(`Fetch exception for ${targetUrl}: ${error.message}`);
        if (error instanceof BlockedTargetError) throw error;
        if (error.isTooLarge) throw error;
        throw new Error(`Failed to fetch target URL ${targetUrl}: ${error.message}`);
    }
}

// --- Netlify Handler ---
export const handler = async (event, context) => {
    console.log('--- Netlify Proxy Request ---');
    console.log('Time:', new Date().toISOString());
    console.log('Method:', event.httpMethod);
    console.log('Path:', event.path);
    // Note: event.queryStringParameters contains query params if any
    // Note: event.headers contains incoming headers

    // --- CORS Headers (for all responses) ---
    const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*', // Allow all headers client might send
    };

    // --- Handle OPTIONS Preflight Request ---
    if (event.httpMethod === 'OPTIONS') {
        logDebug("Handling OPTIONS request");
        return {
            statusCode: 204,
            headers: {
                ...corsHeaders,
                'Access-Control-Max-Age': '86400', // Cache preflight for 24 hours
            },
            body: '',
        };
    }

    // --- 验证鉴权 ---
    if (!(await validateAuth(event))) {
        console.warn('Netlify 代理请求鉴权失败');
        return {
            statusCode: 401,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                success: false,
                error: '代理访问未授权：请检查密码配置或鉴权参数'
            }),
        };
    }

    // --- Extract Target URL ---
    // Based on netlify.toml rewrite: from = "/proxy/*" to = "/.netlify/functions/proxy/:splat"
    // The :splat part should be available in event.path after the base path
    let encodedUrlPath = '';
    const proxyPrefix = '/proxy/'; // Match the 'from' path in netlify.toml
    if (event.path && event.path.startsWith(proxyPrefix)) {
        encodedUrlPath = event.path.substring(proxyPrefix.length);
        logDebug(`Extracted encoded path from event.path: ${encodedUrlPath}`);
    } else {
        logDebug(`Could not extract encoded path from event.path: ${event.path}`);
        // Potentially handle direct calls too? Less likely needed.
        // const functionPath = '/.netlify/functions/proxy/';
        // if (event.path && event.path.startsWith(functionPath)) {
        //     encodedUrlPath = event.path.substring(functionPath.length);
        // }
    }

    const targetUrl = getTargetUrlFromPath(encodedUrlPath);
    logDebug(`Resolved target URL: ${targetUrl || 'null'}`);

    if (!targetUrl) {
        logDebug('Error: Invalid proxy request path.');
        return {
            statusCode: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ success: false, error: "Invalid proxy request path. Could not extract target URL." }),
        };
    }

    // --- SSRF 防护：黑名单校验（与 server.mjs 一致）---
    if (!isValidUrl(targetUrl)) {
        console.warn(`[SSRF 防护] 已拦截不允许的代理目标: ${targetUrl}`);
        return {
            statusCode: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ success: false, error: '无效的 URL' }),
        };
    }

    logDebug(`Processing proxy request for target: ${targetUrl}`);

    try {
        // 鉴权已在入口处完成（401），这里不再重复校验

        // Fetch Original Content (Pass Netlify event headers)
        const { response: upstream, finalUrl } = await fetchUpstream(targetUrl, event.headers);
        const contentType = upstream.headers.get('content-type') || '';

        // --- 二进制媒体：整包读取但有硬上限，按 base64 返回（文本方式会破坏二进制）---
        if (shouldStreamUpstream(finalUrl, contentType)) {
            logDebug(`Returning binary content (base64): ${finalUrl}, Type: ${contentType}, Status: ${upstream.status}`);
            const buffer = await readBufferCapped(upstream, MAX_INLINE_BYTES);
            const netlifyHeaders = { ...corsHeaders, 'Content-Type': contentType || 'application/octet-stream' };
            netlifyHeaders['Cache-Control'] = `public, max-age=${CACHE_TTL}`;
            // 206 区间响应：Content-Range 必须回传，Content-Length 用本次实际字节数。
            // m3u8 文本路径不会带 Range，因此这里不会出现 206 文本。
            const contentRange = upstream.headers.get('content-range');
            if (upstream.status === 206 && contentRange) {
                netlifyHeaders['Content-Range'] = contentRange;
            }
            const acceptRanges = upstream.headers.get('accept-ranges');
            if (acceptRanges) {
                netlifyHeaders['Accept-Ranges'] = acceptRanges;
            }
            netlifyHeaders['Content-Length'] = String(buffer.length);
            return {
                statusCode: upstream.status || 200,
                headers: netlifyHeaders,
                body: buffer.toString('base64'),
                isBase64Encoded: true,
            };
        }

        const content = await readTextCapped(upstream, TEXT_MAX_BYTES);

        // --- Process if M3U8 ---
        if (isM3u8Content(content, contentType)) {
            logDebug(`Processing M3U8 content: ${targetUrl}`);
            const processedM3u8 = await processM3u8Content(finalUrl, content, {
                fetchContent: (url) => fetchContentWithType(url, {}),
                log: logDebug,
                maxRecursion: MAX_RECURSION,
                // 重写后的子列表 / 分片 / KEY 必须自带鉴权，否则播放器请求会 401
                authQuery: buildProxyAuthQuery((event.queryStringParameters || {}).auth),
            });

            logDebug(`Successfully processed M3U8 for ${targetUrl}`);
            return {
                statusCode: 200,
                headers: {
                    ...corsHeaders, // Include CORS headers
                    'Content-Type': 'application/vnd.apple.mpegurl;charset=utf-8',
                    'Cache-Control': `public, max-age=${CACHE_TTL}`,
                    // Note: Do NOT include content-encoding or content-length from original response
                    // as node-fetch likely decompressed it and length changed.
                },
                body: processedM3u8, // Netlify expects body as string
            };
        } else {
            // --- Return Original Content (Non-M3U8) ---
            logDebug(`Returning non-M3U8 content directly: ${targetUrl}, Type: ${contentType}`);

            // Prepare headers for Netlify response object
            const netlifyHeaders = { ...corsHeaders };
            upstream.headers.forEach((value, key) => {
                 const lowerKey = key.toLowerCase();
                 // Exclude problematic headers and CORS headers (already added)
                 if (!lowerKey.startsWith('access-control-') &&
                     lowerKey !== 'content-encoding' &&
                     lowerKey !== 'content-length') {
                     netlifyHeaders[key] = value; // Add other original headers
                 }
             });
            netlifyHeaders['Cache-Control'] = `public, max-age=${CACHE_TTL}`; // Set our cache policy

            return {
                statusCode: 200,
                headers: netlifyHeaders,
                body: content, // Body as string
                // isBase64Encoded: false, // Set true only if returning binary data as base64
            };
        }

    } catch (error) {
        // 重定向跳到黑名单目标：按无效 URL 处理（与入口 SSRF 校验一致）
        if (error instanceof BlockedTargetError) {
            console.warn(`[SSRF 防护] 已拦截不允许的重定向目标: ${error.targetUrl}`);
            return {
                statusCode: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ success: false, error: '无效的 URL' }),
            };
        }

        logDebug(`ERROR in proxy processing for ${targetUrl}: ${error.message}`);
        console.error(`[Proxy Error Stack Netlify] ${error.stack}`); // Log full stack

        const statusCode = error.isTooLarge ? 502 : 500; // 超限 502，其余保持原有 500 语义

        return {
            statusCode: statusCode,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                success: false,
                error: `Proxy processing error: ${error.message}`,
                targetUrl: targetUrl
            }),
        };
    }
};
