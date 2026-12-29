// m3u8 重写核心（三端代理共用：Vercel / Netlify / Cloudflare Pages）
//
// 边界说明：server.mjs 不参与本模块。自托管端是“流式透传”上游响应
// （axios stream 直接 pipe），不做任何 m3u8 解析与改写；把本模块并入
// server.mjs 会改变其透传行为，故明确排除。
//
// 本模块只负责“解析 + 重写”这一核心，HTTP 抓取、KV 缓存、响应构造仍留在
// 各平台处理器里，通过 options 注入：
//   fetchContent(url)            -> Promise<{ content, contentType }>
//   log                          -> (message) => void
//   maxRecursion                 -> number（保留参数，兼容旧调用方）
//   recursionDepth               -> number
//   getCachedVariant(url)        -> Promise<string|null>   处理后的播放列表缓存读取（可选，CF 用 KV）
//   cacheVariant(url, content)   -> Promise<void>          处理后的播放列表缓存写入（可选，CF 用 KV）

export function getBaseUrl(urlStr) {
    if (!urlStr) return '';
    try {
        const parsedUrl = new URL(urlStr);
        // 处理根目录或只有文件名的情况
        const pathSegments = parsedUrl.pathname.split('/').filter(Boolean); // 移除空字符串
        if (pathSegments.length <= 1) {
            return `${parsedUrl.origin}/`;
        }
        pathSegments.pop(); // 移除最后一段
        return `${parsedUrl.origin}/${pathSegments.join('/')}/`;
    } catch (e) {
        logSafe(`获取 BaseUrl 失败: "${urlStr}": ${e.message}`);
        // 备用方法：查找最后一个斜杠
        const lastSlashIndex = urlStr.lastIndexOf('/');
        if (lastSlashIndex > urlStr.indexOf('://') + 2) { // 确保不是协议部分的斜杠
            return urlStr.substring(0, lastSlashIndex + 1);
        }
        return urlStr + '/'; // 如果没有路径，添加斜杠
    }
}

export function resolveUrl(baseUrl, relativeUrl) {
    if (!relativeUrl) return ''; // 处理空的 relativeUrl
    if (relativeUrl.match(/^https?:\/\/.+/i)) {
        return relativeUrl; // 已经是绝对 URL
    }
    if (!baseUrl) return relativeUrl; // 没有基础 URL 无法解析

    try {
        return new URL(relativeUrl, baseUrl).toString();
    } catch (e) {
        logSafe(`URL 解析失败: base="${baseUrl}", relative="${relativeUrl}". 错误: ${e.message}`);
        // 简单的备用逻辑
        if (relativeUrl.startsWith('/')) {
            try {
                const baseOrigin = new URL(baseUrl).origin;
                return `${baseOrigin}${relativeUrl}`;
            } catch { return relativeUrl; } // 如果 baseUrl 也无效，返回原始相对路径
        }
        // 假设相对于包含基础 URL 资源的目录
        return `${baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1)}${relativeUrl}`;
    }
}

// 把目标地址重写为内部代理路径，三端一致（与 vercel.json / netlify.toml / CF 路由相同）
export function rewriteUrlToProxy(targetUrl) {
    if (!targetUrl || typeof targetUrl !== 'string') return '';
    return `/proxy/${encodeURIComponent(targetUrl)}`;
}

export function isM3u8Content(content, contentType) {
    if (contentType && (contentType.includes('application/vnd.apple.mpegurl') || contentType.includes('application/x-mpegurl') || contentType.includes('audio/mpegurl'))) {
        return true;
    }
    return content && typeof content === 'string' && content.trim().startsWith('#EXTM3U');
}

// 二进制媒体响应（分片、密钥、图片、字幕等）判定：命中时应当直接流式透传，
// 不要整包读进内存再当文本处理。m3u8 列表本身永远走文本路径。
const MEDIA_PATH_PATTERN = /\.(ts|m4s|mp4|m4a|aac|mp3|key|jpg|jpeg|png|webp|gif|vtt|srt|ass)(\?|$)/i;
const MEDIA_CONTENT_TYPE_PREFIXES = ['video/', 'audio/', 'image/'];

export function shouldStreamUpstream(url, contentType) {
    const type = (contentType || '').toLowerCase();
    if (MEDIA_CONTENT_TYPE_PREFIXES.some((prefix) => type.startsWith(prefix))) {
        return true;
    }
    try {
        return MEDIA_PATH_PATTERN.test(new URL(url).pathname);
    } catch {
        return false;
    }
}

// 无 log 注入时的兜底日志（保持与旧实现一致：只在调试场景输出）
function logSafe(message) {
    if (typeof console !== 'undefined') console.debug(`[hls] ${message}`);
}

function processUriAttributeLine(line, baseUrl, log, label) {
    return line.replace(/URI="([^"]+)"/, (match, uri) => {
        const absoluteUri = resolveUrl(baseUrl, uri);
        log?.(`处理 ${label} URI: 原始='${uri}', 绝对='${absoluteUri}'`);
        return `URI="${rewriteUrlToProxy(absoluteUri)}"`;
    });
}

// 处理媒体播放列表（分片列表）
export function processMediaPlaylist(url, content, { log } = {}) {
    const baseUrl = getBaseUrl(url);
    if (!baseUrl) {
        log?.(`无法确定媒体列表的 Base URL: ${url}，相对路径可能无法处理。`);
    }
    const lines = content.split('\n');
    const output = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        // 保留最后一个空行
        if (!line && i === lines.length - 1) { output.push(line); continue; }
        if (!line) continue; // 跳过中间空行
        if (line.startsWith('#EXT-X-KEY')) { output.push(processUriAttributeLine(line, baseUrl, log, 'KEY')); continue; }
        if (line.startsWith('#EXT-X-MAP')) { output.push(processUriAttributeLine(line, baseUrl, log, 'MAP')); continue; }
        if (line.startsWith('#EXTINF')) { output.push(line); continue; }
        // 处理 URL 行
        if (!line.startsWith('#')) {
            const absoluteUrl = resolveUrl(baseUrl, line);
            log?.(`重写媒体片段: 原始='${line}', 解析后='${absoluteUrl}'`);
            output.push(rewriteUrlToProxy(absoluteUrl));
            continue;
        }
        // 保留其他 M3U8 标签
        output.push(line);
    }
    return output.join('\n');
}

export async function processM3u8Content(targetUrl, content, options = {}) {
    const { log, recursionDepth = 0 } = options;
    // 判断是主列表还是媒体列表
    if (content.includes('#EXT-X-STREAM-INF') || content.includes('#EXT-X-MEDIA:')) {
        log?.(`检测到主播放列表: ${targetUrl} (深度: ${recursionDepth})`);
        return processMasterPlaylist(targetUrl, content, options);
    }
    log?.(`检测到媒体播放列表: ${targetUrl} (深度: ${recursionDepth})`);
    return processMediaPlaylist(targetUrl, content, options);
}

// 处理主播放列表：保留主列表结构，只把其中每个子列表的 URI 改写为内部代理路径。
//
// 旧实现会在这里挑出「带宽最高」的子列表并把它的内容内联返回，等于把多码率流
// 压成单码率：播放器 ABR 失效（首帧就去拉最高码率分片），#EXT-X-MEDIA 里的
// 备用音轨 / 字幕也会随主列表一起被丢弃。现在改为「只改写、不选择」：
// 码率与音轨由播放器（hls.js）按带宽自适应决定，代理只负责让子列表同样可代理。
async function processMasterPlaylist(url, content, options = {}) {
    const {
        log,
        maxRecursion = 5,
        recursionDepth = 0,
        getCachedVariant,
        cacheVariant,
    } = options;

    if (recursionDepth > maxRecursion) {
        throw new Error(`处理主播放列表时，递归深度超过最大限制 (${maxRecursion}): ${url}`);
    }

    // 缓存键就是主列表自身地址（旧实现的键是子列表地址，两者不会互相命中）
    if (getCachedVariant) {
        const cached = await getCachedVariant(url);
        if (cached) {
            log?.(`[缓存命中] 处理后的主列表: ${url}`);
            return cached;
        }
    }

    const baseUrl = getBaseUrl(url);
    if (!baseUrl) {
        log?.(`无法确定主列表的 Base URL: ${url}，相对路径可能无法处理。`);
    }

    const lines = content.split('\n');
    const output = [];
    let variantCount = 0;

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const line = rawLine.trim();
        if (!line) {
            // 保留最后一个空行，丢弃中间空行（与媒体列表处理保持一致）
            if (i === lines.length - 1) output.push(rawLine);
            continue;
        }
        // 备用音轨 / 字幕 / I-frame 子列表：URI 属性同样指向子播放列表
        if (line.startsWith('#EXT-X-MEDIA:') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
            const label = line.startsWith('#EXT-X-MEDIA:') ? 'MEDIA' : 'I-FRAME';
            output.push(processUriAttributeLine(line, baseUrl, log, label));
            continue;
        }
        // #EXT-X-STREAM-INF 等描述行原样保留（BANDWIDTH / RESOLUTION / CODECS / AUDIO 由播放器决策）
        if (line.startsWith('#')) {
            output.push(line);
            continue;
        }
        // 主列表里的裸 URI 行 = 子播放列表地址
        const absoluteUrl = resolveUrl(baseUrl, line);
        log?.(`重写子列表: 原始='${line}', 解析后='${absoluteUrl}'`);
        output.push(rewriteUrlToProxy(absoluteUrl));
        variantCount++;
    }

    // 没有任何子列表 URI：按媒体列表处理（兼容被误判为主列表的媒体列表）
    if (variantCount === 0) {
        log?.(`主播放列表 ${url} 中未找到子列表 URI，将其作为媒体列表处理。`);
        return processMediaPlaylist(url, content, options);
    }

    const processed = output.join('\n');
    if (cacheVariant) {
        await cacheVariant(url, processed);
    }
    return processed;
}
