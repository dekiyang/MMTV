// functions/proxy/[[path]].js

import { sha256 } from '../../js/sha256.js'; // 全仓库唯一的 WebCrypto SHA-256 实现
import { validateProxyAuthParams } from '../../shared/proxy-auth.mjs';
import { checkProxyTarget } from '../../shared/ssrf-guard.mjs';
// m3u8 解析与重写与其他两端共用同一份核心实现
import { isM3u8Content, shouldStreamUpstream, processM3u8Content, buildProxyAuthQuery, isM3u8Url } from '../../shared/hls-rewrite.mjs';

// --- 配置 (现在从 Cloudflare 环境变量读取) ---
// 在 Cloudflare Pages 设置 -> 函数 -> 环境变量绑定 中设置以下变量:
// CACHE_TTL (例如 86400)
// MAX_RECURSION (例如 5)
// MAX_REDIRECTS (例如 5)
// M3U8_MAX_BYTES (例如 4194304)
// REQUEST_TIMEOUT (例如 15000)
// USER_AGENTS_JSON (例如 ["UA1", "UA2"]) - JSON 字符串数组
// DEBUG (例如 false 或 true)
// PASSWORD (例如 "your_password") - 鉴权密码
// --- 配置结束 ---

// --- 常量 ---
// m3u8 解析相关常量统一收敛在 shared/hls-rewrite.mjs。

// 重定向目标被 SSRF 黑名单拒绝时抛出，调用方据此返回 400
class BlockedTargetError extends Error {
    constructor(targetUrl) {
        super(`重定向目标被拒绝: ${targetUrl}`);
        this.name = 'BlockedTargetError';
        this.targetUrl = targetUrl;
    }
}


/**
 * 主要的 Pages Function 处理函数
 * 拦截发往 /proxy/* 的请求
 */
export async function onRequest(context) {
    const { request, env, next, waitUntil } = context; // next 和 waitUntil 可能需要
    const url = new URL(request.url);

    // 验证鉴权（规则见 shared/proxy-auth.mjs）
    // 鉴权过程中的异常一律按未授权处理（fail-closed），不得放行
    let isAuthorized = false;
    try {
        isAuthorized = await validateProxyAuthParams(url.searchParams, {
            password: env.PASSWORD,
            hashPassword: sha256,
        });
    } catch (error) {
        console.error('代理鉴权校验异常，按未授权拒绝:', error);
        isAuthorized = false;
    }
    if (!isAuthorized) {
        return new Response(JSON.stringify({
            success: false,
            error: '代理访问未授权：请检查密码配置或鉴权参数'
        }), { 
            status: 401,
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
                'Access-Control-Allow-Headers': '*',
                'Content-Type': 'application/json'
            }
        });
    }

    // --- 从环境变量读取配置 ---
    const DEBUG_ENABLED = (env.DEBUG === 'true');
    const CACHE_TTL = parseInt(env.CACHE_TTL || '86400'); // 默认 24 小时
    const MAX_RECURSION = parseInt(env.MAX_RECURSION || '5'); // 默认 5 层
    const MAX_REDIRECTS = parseInt(env.MAX_REDIRECTS || '5'); // 重定向最大跳数
    // 需要当文本处理的响应体上限（m3u8 列表通常只有几十 KB）
    const TEXT_MAX_BYTES = parseInt(env.M3U8_MAX_BYTES || '4194304');
    // 上游请求超时（毫秒）
    const REQUEST_TIMEOUT = parseInt(env.REQUEST_TIMEOUT || '15000');
    // 广告过滤已移至播放器处理，代理不再执行
    let USER_AGENTS = [ // 提供一个基础的默认值
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    ];
    try {
        // 尝试从环境变量解析 USER_AGENTS_JSON
        const agentsJson = env.USER_AGENTS_JSON;
        if (agentsJson) {
            const parsedAgents = JSON.parse(agentsJson);
            if (Array.isArray(parsedAgents) && parsedAgents.length > 0) {
                USER_AGENTS = parsedAgents;
            } else {
                 logDebug("环境变量 USER_AGENTS_JSON 格式无效或为空，使用默认值");
            }
        }
    } catch (e) {
        logDebug(`解析环境变量 USER_AGENTS_JSON 失败: ${e.message}，使用默认值`);
    }
    // --- 配置读取结束 ---


    // --- 辅助函数 ---

    // SSRF 防护：内置私网/保留网段表（shared/ssrf-guard.mjs）+ 环境变量附加黑名单。
    // 语义变化：BLOCKED_HOSTS / BLOCKED_IP_PREFIXES 只做「附加」拦截，内置表始终生效。
    function isValidUrl(urlString) {
        const { allowed, reason } = checkProxyTarget(urlString, {
            blockedHosts: env.BLOCKED_HOSTS,
            blockedIpPrefixes: env.BLOCKED_IP_PREFIXES,
            allowPrivateNetwork: env.ALLOW_PRIVATE_PROXY_TARGETS === 'true',
        });
        if (!allowed) logDebug(`[SSRF 防护] 拒绝代理目标 ${urlString}: ${reason}`);
        return allowed;
    }

    // 输出调试日志 (需要设置 DEBUG: true 环境变量)
    function logDebug(message) {
        if (DEBUG_ENABLED) {
            console.log(`[Proxy Func] ${message}`);
        }
    }

    // 从请求路径中提取目标 URL
    function getTargetUrlFromPath(pathname) {
        // 路径格式: /proxy/经过编码的URL
        // 例如: /proxy/https%3A%2F%2Fexample.com%2Fplaylist.m3u8
        const encodedUrl = pathname.replace(/^\/proxy\//, '');
        if (!encodedUrl) return null;
        try {
            // 解码
            let decodedUrl = decodeURIComponent(encodedUrl);

             // 简单检查解码后是否是有效的 http/https URL
             if (!decodedUrl.match(/^https?:\/\//i)) {
                 // 也许原始路径就没有编码？如果看起来像URL就直接用
                 if (encodedUrl.match(/^https?:\/\//i)) {
                     decodedUrl = encodedUrl;
                     logDebug(`Warning: Path was not encoded but looks like URL: ${decodedUrl}`);
                 } else {
                    logDebug(`无效的目标URL格式 (解码后): ${decodedUrl}`);
                    return null;
                 }
             }
             return decodedUrl;

        } catch (e) {
            logDebug(`解码目标URL时出错: ${encodedUrl} - ${e.message}`);
            return null;
        }
    }

    // 创建标准化的响应
    function createResponse(body, status = 200, headers = {}) {
        const responseHeaders = new Headers(headers);
        // 关键：添加 CORS 跨域头，允许前端 JS 访问代理后的响应
        responseHeaders.set("Access-Control-Allow-Origin", "*"); // 允许任何来源访问
        responseHeaders.set("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS"); // 允许的方法
        responseHeaders.set("Access-Control-Allow-Headers", "*"); // 允许所有请求头

        // 处理 CORS 预检请求 (OPTIONS) - 放在这里确保所有响应都处理
         if (request.method === "OPTIONS") {
             // 使用下面的 onOptions 函数可以更规范，但在这里处理也可以
             return new Response(null, {
                 status: 204, // No Content
                 headers: responseHeaders // 包含上面设置的 CORS 头
             });
         }

        return new Response(body, { status, headers: responseHeaders });
    }

    // 创建 M3U8 类型的响应
    function createM3u8Response(content) {
        return createResponse(content, 200, {
            "Content-Type": "application/vnd.apple.mpegurl", // M3U8 的标准 MIME 类型
            "Cache-Control": `public, max-age=${CACHE_TTL}` // 允许浏览器和CDN缓存
        });
    }

    // 获取随机 User-Agent
    function getRandomUserAgent() {
        return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
    }

    // 手动跟随重定向：每一跳都重新做 SSRF 校验，避免 302 跳到内网地址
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
                const location = response.headers.get('Location');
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

    function buildUpstreamHeaders(targetUrl) {
        const headers = new Headers({
            'User-Agent': getRandomUserAgent(),
            'Accept': '*/*',
            // 尝试传递一些原始请求的头信息
            'Accept-Language': request.headers.get('Accept-Language') || 'zh-CN,zh;q=0.9,en;q=0.8',
            // 尝试设置 Referer 为目标网站的域名，或者传递原始 Referer
            'Referer': request.headers.get('Referer') || new URL(targetUrl).origin
        });
        // Range 透传：fMP4 / BYTERANGE 播放器按字节区间请求，不透传会退化成整包下载。
        // m3u8 是文本列表，切片没有意义，直接忽略它的 Range。
        const range = request.headers.get('Range');
        if (range && !isM3u8Url(targetUrl)) {
            headers.set('Range', range);
        }
        return headers;
    }

    function tooLargeError(limit) {
        const err = new Error(`上游响应体超过文本处理上限 (${limit} 字节)`);
        err.isTooLarge = true;
        return err;
    }

    // 发起上游请求并校验状态（重定向逐跳校验）
    async function fetchUpstream(targetUrl) {
        const headers = buildUpstreamHeaders(targetUrl);
        logDebug(`开始上游请求: ${targetUrl}`);
        const { response, finalUrl } = await fetchWithRedirectCheck(targetUrl, headers);
        if (!response.ok) {
            const errorBody = await response.text().catch(() => '');
            logDebug(`请求失败: ${response.status} ${response.statusText} - ${finalUrl}`);
            throw new Error(`HTTP error ${response.status}: ${response.statusText}. URL: ${finalUrl}. Body: ${errorBody.substring(0, 150)}`);
        }
        return { response, finalUrl };
    }

    // 读取文本时限制字节数，避免超大响应占满 Worker 内存
    async function readTextCapped(response, limit) {
        const declared = Number(response.headers.get('Content-Length') || '0');
        if (declared > limit) {
            await response.body?.cancel?.();
            throw tooLargeError(limit);
        }
        if (!response.body) return '';
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) {
                await reader.cancel();
                throw tooLargeError(limit);
            }
            chunks.push(value);
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return new TextDecoder().decode(merged);
    }

    // 获取远程文本内容及其类型（用于 m3u8 解析与递归抓取）
    async function fetchContentWithType(targetUrl) {
        try {
            const { response, finalUrl } = await fetchUpstream(targetUrl);
            const contentType = response.headers.get('Content-Type') || '';
            const content = await readTextCapped(response, TEXT_MAX_BYTES);
            logDebug(`请求成功: ${finalUrl}, Content-Type: ${contentType}, 内容长度: ${content.length}`);
            // finalUrl 用于 m3u8 相对路径解析，避免重定向后基准错误
            return { content, contentType, responseHeaders: response.headers, finalUrl };
        } catch (error) {
            logDebug(`请求彻底失败: ${targetUrl}: ${error.message}`);
            // 重定向被拦截的错误保留类型，交给上层返回 400
            if (error instanceof BlockedTargetError) throw error;
            if (error.isTooLarge) throw error;
            // 抛出更详细的错误
            throw new Error(`请求目标URL失败 ${targetUrl}: ${error.message}`);
        }
    }

    // 共享重写核心的依赖注入：抓取、日志、递归上限与 KV 播放列表缓存
    function buildRewriteOptions() {
        let kvNamespace = null;
        try {
            kvNamespace = env.LIBRETV_PROXY_KV; // 从环境获取 KV 命名空间 (变量名在 Cloudflare 设置)
            if (!kvNamespace) throw new Error("KV 命名空间未绑定");
        } catch (e) {
            logDebug(`KV 命名空间 'LIBRETV_PROXY_KV' 访问出错或未绑定: ${e.message}`);
            kvNamespace = null;
        }

        const options = {
            log: logDebug,
            maxRecursion: MAX_RECURSION,
            fetchContent: (target) => fetchContentWithType(target),
            // 重写后的子列表 / 分片 / KEY 必须自带鉴权，否则播放器请求会 401
            authQuery: buildProxyAuthQuery(url.searchParams.get('auth')),
        };

        if (kvNamespace) {
            options.getCachedVariant = async (variantUrl) => {
                try {
                    return await kvNamespace.get(`m3u8_processed:${variantUrl}`);
                } catch (kvError) {
                    logDebug(`从 KV 读取缓存失败 (m3u8_processed:${variantUrl}): ${kvError.message}`);
                    return null; // 读取失败不影响功能
                }
            };
            options.cacheVariant = async (variantUrl, processedVariant) => {
                try {
                    // 使用 waitUntil 异步写入缓存，不阻塞响应返回
                    // 注意 KV 的写入限制 (免费版每天 1000 次)
                    waitUntil(kvNamespace.put(`m3u8_processed:${variantUrl}`, processedVariant, { expirationTtl: CACHE_TTL }));
                    logDebug(`已将处理后的播放列表写入缓存: ${variantUrl}`);
                } catch (kvError) {
                    logDebug(`向 KV 写入缓存失败 (m3u8_processed:${variantUrl}): ${kvError.message}`);
                }
            };
        }

        return options;
    }

    // --- 主要请求处理逻辑 ---

    try {
        const targetUrl = getTargetUrlFromPath(url.pathname);

        if (!targetUrl) {
            logDebug(`无效的代理请求路径: ${url.pathname}`);
            return createResponse("无效的代理请求。路径应为 /proxy/<经过编码的URL>", 400);
        }

        // --- SSRF 防护：黑名单校验（与 server.mjs 一致）---
        if (!isValidUrl(targetUrl)) {
            logDebug(`[SSRF 防护] 已拦截不允许的代理目标: ${targetUrl}`);
            return createResponse('无效的 URL', 400);
        }

        logDebug(`收到代理请求: ${targetUrl}`);

        // --- 缓存检查 (KV) ---
        const cacheKey = `proxy_raw:${targetUrl}`; // 使用原始内容的缓存键
        let kvNamespace = null;
        try {
            kvNamespace = env.LIBRETV_PROXY_KV;
            if (!kvNamespace) throw new Error("KV 命名空间未绑定");
        } catch (e) {
            logDebug(`KV 命名空间 'LIBRETV_PROXY_KV' 访问出错或未绑定: ${e.message}`);
            kvNamespace = null;
        }

        if (kvNamespace) {
            try {
                const cachedDataJson = await kvNamespace.get(cacheKey); // 直接获取字符串
                if (cachedDataJson) {
                    logDebug(`[缓存命中] 原始内容: ${targetUrl}`);
                    const cachedData = JSON.parse(cachedDataJson); // 解析 JSON
                    const content = cachedData.body;
                    let headers = {};
                    try { headers = JSON.parse(cachedData.headers); } catch(e){} // 解析头部
                    const contentType = headers['content-type'] || headers['Content-Type'] || '';

                    if (isM3u8Content(content, contentType)) {
                        logDebug(`缓存内容是 M3U8，重新处理: ${targetUrl}`);
                        const processedM3u8 = await processM3u8Content(targetUrl, content, buildRewriteOptions());
                        return createM3u8Response(processedM3u8);
                    } else {
                        logDebug(`从缓存返回非 M3U8 内容: ${targetUrl}`);
                        return createResponse(content, 200, new Headers(headers));
                    }
                } else {
                     logDebug(`[缓存未命中] 原始内容: ${targetUrl}`);
                 }
            } catch (kvError) {
                 logDebug(`从 KV 读取或解析缓存失败 (${cacheKey}): ${kvError.message}`);
                 // 出错则继续执行，不影响功能
            }
        }

        // --- 实际请求 ---
        const { response: upstream, finalUrl } = await fetchUpstream(targetUrl);
        const contentType = upstream.headers.get('Content-Type') || '';

        // --- 二进制媒体（分片 / 密钥 / 图片等）：直接流式返回，绝不整包读入 Worker 内存 ---
        if (shouldStreamUpstream(finalUrl, contentType)) {
            const isPartial = upstream.status === 206;
            logDebug(`流式返回二进制内容: ${finalUrl}, 类型: ${contentType}, 状态: ${upstream.status}`);
            const streamHeaders = new Headers(upstream.headers);
            streamHeaders.delete('Content-Encoding');
            // 206 的 Content-Length 是本次区间长度，必须保留；200 可能经过解压，长度不可信
            if (!isPartial) {
                streamHeaders.delete('Content-Length');
            }
            streamHeaders.set('Cache-Control', `public, max-age=${CACHE_TTL}`);
            streamHeaders.set('Access-Control-Allow-Origin', '*');
            streamHeaders.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
            streamHeaders.set('Access-Control-Allow-Headers', '*');
            return new Response(request.method === 'HEAD' ? null : upstream.body, {
                status: upstream.status || 200,
                headers: streamHeaders,
            });
        }

        // --- 文本类内容：读取时限制大小 ---
        const content = await readTextCapped(upstream, TEXT_MAX_BYTES);

        // --- 写入缓存 (KV)：只缓存文本，二进制分片不落 KV ---
        if (kvNamespace) {
             try {
                 const headersToCache = {};
                 upstream.headers.forEach((value, key) => { headersToCache[key.toLowerCase()] = value; });
                 const cacheValue = { body: content, headers: JSON.stringify(headersToCache) };
                 // 注意 KV 写入限制
                 waitUntil(kvNamespace.put(cacheKey, JSON.stringify(cacheValue), { expirationTtl: CACHE_TTL }));
                 logDebug(`已将原始内容写入缓存: ${targetUrl}`);
            } catch (kvError) {
                 logDebug(`向 KV 写入缓存失败 (${cacheKey}): ${kvError.message}`);
                 // 写入失败不影响返回结果
            }
        }

        // --- 处理响应 ---
        if (isM3u8Content(content, contentType)) {
            logDebug(`内容是 M3U8，开始处理: ${targetUrl}`);
            const processedM3u8 = await processM3u8Content(finalUrl, content, buildRewriteOptions());
            return createM3u8Response(processedM3u8);
        } else {
            logDebug(`内容不是 M3U8 (类型: ${contentType})，直接返回: ${targetUrl}`);
            const finalHeaders = new Headers(upstream.headers);
            finalHeaders.set('Cache-Control', `public, max-age=${CACHE_TTL}`);
            // 添加 CORS 头，确保非 M3U8 内容也能跨域访问（例如图片、字幕文件等）
            finalHeaders.set("Access-Control-Allow-Origin", "*");
            finalHeaders.set("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
            finalHeaders.set("Access-Control-Allow-Headers", "*");
            return createResponse(content, 200, finalHeaders);
        }

    } catch (error) {
        // 重定向跳到黑名单目标：按无效 URL 处理（与入口 SSRF 校验一致）
        if (error instanceof BlockedTargetError) {
            logDebug(`[SSRF 防护] 已拦截不允许的重定向目标: ${error.targetUrl}`);
            return createResponse('无效的 URL', 400);
        }
        if (error.isTooLarge) {
            logDebug(`[代理] ${error.message}`);
            return createResponse(error.message, 502);
        }
        logDebug(`处理代理请求时发生严重错误: ${error.message} \n ${error.stack}`);
        return createResponse(`代理处理错误: ${error.message}`, 500);
    }
}

// 处理 OPTIONS 预检请求的函数
export async function onOptions(context) {
    // 直接返回允许跨域的头信息
    return new Response(null, {
        status: 204, // No Content
        headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
            "Access-Control-Allow-Headers": "*", // 允许所有请求头
            "Access-Control-Max-Age": "86400", // 预检请求结果缓存一天
        },
    });
}
