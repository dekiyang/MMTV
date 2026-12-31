// 搜索关键词/标题归一化：忽略大小写与空白（含全角空格）差异。
// 本文件的命中过滤与 app.js 的相关性排序共用这一份实现。
function normalizeSearchText(text) {
    return String(text || '').toLowerCase().replace(/\s+/g, '');
}

// --- 标题归一化（移植自 MoonTV search-title.ts，MIT © LunaTechLab） ---
// 全角括号/空白/分隔符归一，用于相关性过滤与多源同名片去重；
// 年份注释不参与「主标题」比较，避免「三体(2024)」与「三体(2020)」被误合。

/** 全角括号转半角、压缩空白、括号两侧不留空格、小写 */
function normalizeTitle(title) {
    return String(title || '')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/\s*([()])\s*/g, '$1')
        .toLowerCase();
}

/** 常见标点/分隔符：上游引擎会据此切分标题 */
const SEARCH_TITLE_SEPARATORS =
    /[().,!?;:#&|/~\\。，、！？；：＃＊｜／＜～～…]/;

/** 纯年份片段（不参与主标题竞争） */
const YEAR_FRAGMENT = /^(?:19|20)\d{2}$/;

/** 取最长的非年份片段作为主标题；整串只有年份时返回归一后的整串 */
function getMainTitle(title) {
    const normalized = String(title || '')
        .replace(/（/g, '(')
        .replace(/）/g, ')')
        .trim()
        .replace(/\s+/g, ' ');
    let longest = '';
    for (const fragment of normalized.split(SEARCH_TITLE_SEPARATORS)) {
        const candidate = fragment.trim();
        if (!candidate || YEAR_FRAGMENT.test(candidate)) continue;
        if (Array.from(candidate).length > Array.from(longest).length) {
            longest = candidate;
        }
    }
    return longest || normalized;
}

/**
 * 多源同名片去重键：主标题 + 年份注释。
 * 同名不同年份（三体(2024) vs 三体(2020)）键不同，不合并。
 */
function titleDedupKey(title) {
    const full = normalizeTitle(title);
    // 提取末尾的年份注释，保留在键里，区分同名不同年份
    const yearMatch = full.match(/\((\d{4})\)$/);
    const year = yearMatch ? yearMatch[1] : '';
    const main = getMainTitle(title).toLowerCase();
    return year ? `${main}(${year})` : main;
}

// 按采集源筛选结果：'all' 返回全量；指定 source_code 只保留该源；未知源/空输入返回空数组。
// 结果卡片徽标与结果区上方的来源筛选条共用这一份实现（见 app.js 的 renderSourceFilterBar）。
// 合并后的卡（source_codes 数组）只要该源在数组里就算命中。
function filterResultsBySource(results, sourceKey) {
    if (!Array.isArray(results)) return [];
    if (sourceKey === 'all') return results;
    if (!sourceKey) return [];
    return results.filter(item => {
        if (!item) return false;
        if (Array.isArray(item.source_codes) && item.source_codes.length > 0) {
            return item.source_codes.includes(sourceKey);
        }
        return item.source_code === sourceKey;
    });
}

// 单源独立搜索超时（毫秒）。单源慢/超时只影响该源自身，不拖垮整批；
// 调用方（app.js search）用 Promise.allSettled 聚合，失败源在结果区轻量标注。
const SEARCH_SOURCE_TIMEOUT_MS = 10000;

async function searchByAPIAndKeyWord(apiId, query) {
    try {
        let apiUrl, apiName, apiBaseUrl;
        
        // 处理自定义API
        if (apiId.startsWith('custom_')) {
            const customIndex = apiId.replace('custom_', '');
            const customApi = getCustomApiInfo(customIndex);
            if (!customApi) return [];
            
            apiBaseUrl = customApi.url;
            apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
            apiName = customApi.name;
        } else {
            // 内置API
            if (!API_SITES[apiId]) return [];
            apiBaseUrl = API_SITES[apiId].api;
            apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
            apiName = API_SITES[apiId].name;
        }
        
        // 添加超时处理（单源独立，10s）
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), SEARCH_SOURCE_TIMEOUT_MS);
        
        // 添加鉴权参数到代理URL
        const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ? 
            await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(apiUrl)) :
            PROXY_URL + encodeURIComponent(apiUrl);
        
        const response = await fetch(proxiedUrl, {
            headers: API_CONFIG.search.headers,
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            return [];
        }
        
        const data = await response.json();
        
        if (!data || !data.list || !Array.isArray(data.list) || data.list.length === 0) {
            return [];
        }
        
        // 关键词与标题都做「小写 + 去空白」归一化后再比对
        const keyword = normalizeSearchText(query);
        const isRelevant = (item) =>
            normalizeSearchText(`${item.vod_name || ''}${item.vod_sub || ''}`).includes(keyword);

        // 处理第一页结果：同样只保留命中关键词的条目。
        // 采集源（如暴风资源）第一页也会用模糊匹配塞入只沾边的条目，不能原样放行。
        const firstPageMatches = data.list.filter(isRelevant);
        // 第一页就没有命中项，说明该源对本次关键词没有有效结果，继续翻页只会更偏
        if (firstPageMatches.length === 0) {
            return [];
        }

        const results = firstPageMatches.map(item => ({
            ...item,
            source_name: apiName,
            source_code: apiId,
            api_url: apiId.startsWith('custom_') ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined
        }));
        
        // 获取总页数
        const pageCount = data.pagecount || 1;
        // 确定需要获取的额外页数 (最多获取maxPages页)
        const pagesToFetch = Math.min(pageCount - 1, API_CONFIG.search.maxPages - 1);
        
        // 采集源的搜索多为标题模糊匹配，翻页后常退化成“只命中关键词里的一个字”的海量无关数据
        // （例如暴风资源对任意关键词都返回 pagecount=50 / total=1000）。
        // 因此逐页抓取时只保留仍命中关键词的条目，某页完全不命中就停止翻页：
        // 既不让无关结果涌入，也避免为纯噪声页额外发起几十次请求。
        for (let page = 2; page <= pagesToFetch + 1; page++) {
            // 构建分页URL
            const pageUrl = apiBaseUrl + API_CONFIG.search.pagePath
                .replace('{query}', encodeURIComponent(query))
                .replace('{page}', page);

            try {
                const pageController = new AbortController();
                const pageTimeoutId = setTimeout(() => pageController.abort(), SEARCH_SOURCE_TIMEOUT_MS);

                // 添加鉴权参数到代理URL
                const proxiedPageUrl = window.ProxyAuth?.addAuthToProxyUrl ?
                    await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(pageUrl)) :
                    PROXY_URL + encodeURIComponent(pageUrl);

                const pageResponse = await fetch(proxiedPageUrl, {
                    headers: API_CONFIG.search.headers,
                    signal: pageController.signal
                });

                clearTimeout(pageTimeoutId);

                if (!pageResponse.ok) break;

                const pageData = await pageResponse.json();

                if (!pageData || !pageData.list || !Array.isArray(pageData.list)) break;

                const matched = pageData.list.filter(isRelevant);
                // 该页已无命中关键词的结果，继续翻页只会得到更多无关条目
                if (matched.length === 0) break;

                results.push(...matched.map(item => ({
                    ...item,
                    source_name: apiName,
                    source_code: apiId,
                    api_url: apiId.startsWith('custom_') ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined
                })));
            } catch (error) {
                console.warn(`API ${apiId} 第${page}页搜索失败:`, error);
                break;
            }
        }
        
        return results;
    } catch (error) {
        // 单源失败/超时统一兜底，返回带 __sourceFailed 标记的占位数组。
        // 调用方据此区分「失败/超时」与「真无结果」，对失败源轻量标注，不影响其它源聚合。
        console.warn(`API ${apiId} 搜索失败:`, error);
        return Object.assign([], { __sourceFailed: true });
    }
}