// 全局变量
let selectedAPIs = JSON.parse(localStorage.getItem('selectedAPIs') || '["zy360","dyttzy", "bfzy", "ruyi"]'); // 默认选中资源（tyyszy 已不支持搜索，改用 zy360）
let customAPIs = JSON.parse(localStorage.getItem('customAPIs') || '[]'); // 存储自定义API列表

// 最近一次搜索的全量结果与当前来源筛选状态（仅内存态，不做偏好记忆）
// 挂到 window 上，与 showDetails 等既有全局函数保持同一作用域风格
window.lastSearchResults = [];
window.currentSourceFilter = 'all';

/**
 * 多源同名片合并：主标题+年份一致的结果合并为一条。
 * 合并规则（保守）：
 *  - titleDedupKey（主标题+末尾年份）相同才合并；
 *  - 合并后保留所有来源：source_codes 数组（去重），source_name 取第一个非空；
 *  - 其他字段（vod_id/vod_pic/vod_year 等）取第一条的，不猜。
 * 拿不准就不合并：无年份信息时 titleDedupKey 已含完整归一标题，
 * 只有主标题与年份都一致才会归并。
 */
function mergeDuplicateTitles(results) {
    if (!Array.isArray(results)) return [];
    if (results.length <= 1) return results;
    const groups = new Map();
    for (const item of results) {
        const key = titleDedupKey(item.vod_name || '');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    const merged = [];
    for (const group of groups.values()) {
        // 同 key 下先按 (source_code, vod_id) 去重——真正的「同源同片」重复才合并。
        // 同源不同片（如 dyttzy「流浪地球2」40510 与「流浪地球2：再次冒险」31431，
        // getMainTitle 取最长片段使 dedup key 相同，但年份/内容不同）各自成独立卡，
        // 不合并：合并只会让后者覆盖 source_vod_ids、卡片标题与详情错位。
        const seen = new Map();
        const deduped = [];
        for (const it of group) {
            const uid = `${it.source_code || ''}::${it.vod_id ?? ''}`;
            if (!seen.has(uid)) {
                seen.set(uid, true);
                deduped.push(it);
            }
        }
        // 同 key 下只剩一个源的多条时（无法跨源合并），按源分组取每源第一条成卡
        const sourceCodes = [...new Set(deduped.map(it => it.source_code || ''))];
        if (sourceCodes.length <= 1) {
            // 单源多条不同片：直接全部保留为独立卡，不做任何合并
            for (const it of deduped) merged.push(it);
            continue;
        }
        // 跨源合并：每源只取其第一条作为该源的代表，避免同源多条把 base 顶掉
        const firstPerSource = [];
        const used = new Set();
        for (const it of deduped) {
            const c = it.source_code || '';
            if (!used.has(c)) {
                used.add(c);
                firstPerSource.push(it);
            }
        }
        // 同源的其它影片（如 dyttzy「再次冒险」）不并入跨源卡，单独成卡保留，
        // 否则用户搜「流浪地球2」会丢掉「再次冒险」这部片
        const firstUid = new Set(firstPerSource.map(it => `${it.source_code || ''}::${it.vod_id ?? ''}`));
        for (const it of deduped) {
            const uid = `${it.source_code || ''}::${it.vod_id ?? ''}`;
            if (!firstUid.has(uid)) merged.push(it);
        }
        // 以第一条为基底，收集所有 source_code
        const base = { ...firstPerSource[0] };
        const codes = [];
        const names = [];
        // 保存每个合并源自己的 vod_id，切换源时用对应源的 id 请求详情，
        // 不能复用 base 的 vod_id（不同采集站对同一标题的 id 不通用）
        const vodIds = {};
        for (const it of firstPerSource) {
            if (it.source_code && !codes.includes(it.source_code)) codes.push(it.source_code);
            if (it.source_name && !names.includes(it.source_name)) names.push(it.source_name);
            if (it.source_code && it.vod_id != null) vodIds[it.source_code] = it.vod_id;
        }
        base.source_codes = codes;
        base.source_names = names;
        base.source_vod_ids = vodIds;
        // 兼容按源筛选：source_code 仍指向第一个源（filterResultsBySource 按 source_code 匹配）
        base.source_code = codes[0] || base.source_code;
        base.source_name = names[0] || base.source_name;
        base._mergedCount = firstPerSource.length;
        merged.push(base);
    }
    return merged;
}

// 添加当前播放的集数索引
let currentEpisodeIndex = 0;
// 添加当前视频的所有集数
let currentEpisodes = [];
// 添加当前视频的标题
let currentVideoTitle = '';
// 全局变量用于倒序状态
let episodesReversed = false;

// 页面初始化
document.addEventListener('DOMContentLoaded', function () {
    // 旧默认源 tyyszy 固定返回“暂不支持搜索”，把已保存的选择迁移到搜索可用的 zy360
    if (Array.isArray(selectedAPIs) && selectedAPIs.includes('tyyszy')) {
        selectedAPIs = selectedAPIs.map(id => id === 'tyyszy' ? 'zy360' : id);
        localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));
    }

    // 初始化API复选框
    initAPICheckboxes();

    // 初始化自定义API列表
    renderCustomAPIsList();

    // 初始化显示选中的API数量
    updateSelectedApiCount();

    // 渲染搜索历史
    renderSearchHistory();

    // 设置默认API选择（如果是第一次加载）
    if (!localStorage.getItem('hasInitializedDefaults')) {
        // 默认选中资源
        selectedAPIs = ["zy360", "bfzy", "dyttzy", "ruyi"];
        localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));

        // 默认选中过滤开关
        localStorage.setItem('yellowFilterEnabled', 'true');
        localStorage.setItem(PLAYER_CONFIG.adFilteringStorage, 'true');

        // 默认启用豆瓣功能
        localStorage.setItem('doubanEnabled', 'true');

        // 标记已初始化默认值
        localStorage.setItem('hasInitializedDefaults', 'true');
    }

    // 设置黄色内容过滤器开关初始状态
    const yellowFilterToggle = document.getElementById('yellowFilterToggle');
    if (yellowFilterToggle) {
        yellowFilterToggle.checked = localStorage.getItem('yellowFilterEnabled') === 'true';
    }

    // 设置广告过滤开关初始状态
    const adFilterToggle = document.getElementById('adFilterToggle');
    if (adFilterToggle) {
        adFilterToggle.checked = localStorage.getItem(PLAYER_CONFIG.adFilteringStorage) !== 'false'; // 默认为true
    }

    // 设置事件监听器
    setupEventListeners();

    // 初始检查成人API选中状态
    setTimeout(checkAdultAPIsSelected, 100);
});

// 初始化API复选框
function initAPICheckboxes() {
    const container = document.getElementById('apiCheckboxes');
    container.innerHTML = '';

    // 添加普通API组标题
    const normaldiv = document.createElement('div');
    normaldiv.id = 'normaldiv';
    normaldiv.className = 'grid grid-cols-2 gap-2';
    const normalTitle = document.createElement('div');
    normalTitle.className = 'api-group-title';
    normalTitle.textContent = '普通资源';
    normaldiv.appendChild(normalTitle);

    // 创建普通API源的复选框
    Object.keys(API_SITES).forEach(apiKey => {
        const api = API_SITES[apiKey];
        if (api.adult) return; // 跳过成人内容API，稍后添加

        const checked = selectedAPIs.includes(apiKey);

        const checkbox = document.createElement('div');
        checkbox.className = 'flex items-center';
        checkbox.innerHTML = `
            <input type="checkbox" id="api_${apiKey}" 
                   class="form-checkbox h-3 w-3 text-blue-600 bg-[#222] border border-[#333]" 
                   ${checked ? 'checked' : ''} 
                   data-api="${apiKey}">
            <label for="api_${apiKey}" class="ml-1 text-xs text-gray-400 truncate">${api.name}</label>
        `;
        normaldiv.appendChild(checkbox);

        // 添加事件监听器
        checkbox.querySelector('input').addEventListener('change', function () {
            updateSelectedAPIs();
            checkAdultAPIsSelected();
        });
    });
    container.appendChild(normaldiv);

    // 添加成人API列表
    addAdultAPI();

    // 初始检查成人内容状态
    checkAdultAPIsSelected();
}

// 添加成人API列表
function addAdultAPI() {
    // 仅在隐藏设置为false时添加成人API组
    if (!HIDE_BUILTIN_ADULT_APIS && (localStorage.getItem('yellowFilterEnabled') === 'false')) {
        const container = document.getElementById('apiCheckboxes');

        // 添加成人API组标题
        const adultdiv = document.createElement('div');
        adultdiv.id = 'adultdiv';
        adultdiv.className = 'grid grid-cols-2 gap-2';
        const adultTitle = document.createElement('div');
        adultTitle.className = 'api-group-title adult';
        adultTitle.innerHTML = `黄色资源采集站 <span class="adult-warning">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
        </span>`;
        adultdiv.appendChild(adultTitle);

        // 创建成人API源的复选框
        Object.keys(API_SITES).forEach(apiKey => {
            const api = API_SITES[apiKey];
            if (!api.adult) return; // 仅添加成人内容API

            const checked = selectedAPIs.includes(apiKey);

            const checkbox = document.createElement('div');
            checkbox.className = 'flex items-center';
            checkbox.innerHTML = `
                <input type="checkbox" id="api_${apiKey}" 
                       class="form-checkbox h-3 w-3 text-blue-600 bg-[#222] border border-[#333] api-adult" 
                       ${checked ? 'checked' : ''} 
                       data-api="${apiKey}">
                <label for="api_${apiKey}" class="ml-1 text-xs text-pink-400 truncate">${api.name}</label>
            `;
            adultdiv.appendChild(checkbox);

            // 添加事件监听器
            checkbox.querySelector('input').addEventListener('change', function () {
                updateSelectedAPIs();
                checkAdultAPIsSelected();
            });
        });
        container.appendChild(adultdiv);
    }
}

// 检查是否有成人API被选中
function checkAdultAPIsSelected() {
    // 查找所有内置成人API复选框
    const adultBuiltinCheckboxes = document.querySelectorAll('#apiCheckboxes .api-adult:checked');

    // 查找所有自定义成人API复选框
    const customApiCheckboxes = document.querySelectorAll('#customApisList .api-adult:checked');

    const hasAdultSelected = adultBuiltinCheckboxes.length > 0 || customApiCheckboxes.length > 0;

    const yellowFilterToggle = document.getElementById('yellowFilterToggle');
    const yellowFilterContainer = yellowFilterToggle.closest('div').parentNode;
    const filterDescription = yellowFilterContainer.querySelector('p.filter-description');

    // 如果选择了成人API，禁用黄色内容过滤器
    if (hasAdultSelected) {
        yellowFilterToggle.checked = false;
        yellowFilterToggle.disabled = true;
        localStorage.setItem('yellowFilterEnabled', 'false');

        // 添加禁用样式
        yellowFilterContainer.classList.add('filter-disabled');

        // 修改描述文字
        if (filterDescription) {
            filterDescription.innerHTML = '<strong class="text-pink-300">选中黄色资源站时无法启用此过滤</strong>';
        }

        // 移除提示信息（如果存在）
        const existingTooltip = yellowFilterContainer.querySelector('.filter-tooltip');
        if (existingTooltip) {
            existingTooltip.remove();
        }
    } else {
        // 启用黄色内容过滤器
        yellowFilterToggle.disabled = false;
        yellowFilterContainer.classList.remove('filter-disabled');

        // 恢复原来的描述文字
        if (filterDescription) {
            filterDescription.innerHTML = '过滤"伦理片"等黄色内容';
        }

        // 移除提示信息
        const existingTooltip = yellowFilterContainer.querySelector('.filter-tooltip');
        if (existingTooltip) {
            existingTooltip.remove();
        }
    }
}

// 渲染自定义API列表
function renderCustomAPIsList() {
    const container = document.getElementById('customApisList');
    if (!container) return;

    if (customAPIs.length === 0) {
        container.innerHTML = '<p class="text-xs text-gray-500 text-center my-2">未添加自定义API</p>';
        return;
    }

    container.innerHTML = '';
    customAPIs.forEach((api, index) => {
        const apiItem = document.createElement('div');
        apiItem.className = 'flex items-center justify-between p-1 mb-1 bg-[#222] rounded';
        const textColorClass = api.isAdult ? 'text-pink-400' : 'text-white';
        const adultTag = api.isAdult ? '<span class="text-xs text-pink-400 mr-1">(18+)</span>' : '';
        // 新增 detail 地址显示
        const detailLine = api.detail ? `<div class="text-xs text-gray-400 truncate">detail: ${api.detail}</div>` : '';
        apiItem.innerHTML = `
            <div class="flex items-center flex-1 min-w-0">
                <input type="checkbox" id="custom_api_${index}" 
                       class="form-checkbox h-3 w-3 text-blue-600 mr-1 ${api.isAdult ? 'api-adult' : ''}" 
                       ${selectedAPIs.includes('custom_' + index) ? 'checked' : ''} 
                       data-custom-index="${index}">
                <div class="flex-1 min-w-0">
                    <div class="text-xs font-medium ${textColorClass} truncate">
                        ${adultTag}${api.name}
                    </div>
                    <div class="text-xs text-gray-500 truncate">${api.url}</div>
                    ${detailLine}
                </div>
            </div>
            <div class="flex items-center">
                <button class="text-blue-500 hover:text-blue-700 text-xs px-1" onclick="editCustomApi(${index})">✎</button>
                <button class="text-red-500 hover:text-red-700 text-xs px-1" onclick="removeCustomApi(${index})">✕</button>
            </div>
        `;
        container.appendChild(apiItem);
        apiItem.querySelector('input').addEventListener('change', function () {
            updateSelectedAPIs();
            checkAdultAPIsSelected();
        });
    });
}

// 编辑自定义API
function editCustomApi(index) {
    if (index < 0 || index >= customAPIs.length) return;
    const api = customAPIs[index];
    document.getElementById('customApiName').value = api.name;
    document.getElementById('customApiUrl').value = api.url;
    document.getElementById('customApiDetail').value = api.detail || '';
    const isAdultInput = document.getElementById('customApiIsAdult');
    if (isAdultInput) isAdultInput.checked = api.isAdult || false;
    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.remove('hidden');
        const buttonContainer = form.querySelector('div:last-child');
        buttonContainer.innerHTML = `
            <button onclick="updateCustomApi(${index})" class="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded text-xs">更新</button>
            <button onclick="cancelEditCustomApi()" class="bg-[#444] hover:bg-[#555] text-white px-3 py-1 rounded text-xs">取消</button>
        `;
    }
}

// 更新自定义API
function updateCustomApi(index) {
    if (index < 0 || index >= customAPIs.length) return;
    const nameInput = document.getElementById('customApiName');
    const urlInput = document.getElementById('customApiUrl');
    const detailInput = document.getElementById('customApiDetail');
    const isAdultInput = document.getElementById('customApiIsAdult');
    const name = nameInput.value.trim();
    let url = urlInput.value.trim();
    const detail = detailInput ? detailInput.value.trim() : '';
    const isAdult = isAdultInput ? isAdultInput.checked : false;
    if (!name || !url) {
        showToast('请输入API名称和链接', 'warning');
        return;
    }
    if (!/^https?:\/\/.+/.test(url)) {
        showToast('API链接格式不正确，需以http://或https://开头', 'warning');
        return;
    }
    if (url.endsWith('/')) url = url.slice(0, -1);
    // 保存 detail 字段
    customAPIs[index] = { name, url, detail, isAdult };
    localStorage.setItem('customAPIs', JSON.stringify(customAPIs));
    renderCustomAPIsList();
    checkAdultAPIsSelected();
    restoreAddCustomApiButtons();
    nameInput.value = '';
    urlInput.value = '';
    if (detailInput) detailInput.value = '';
    if (isAdultInput) isAdultInput.checked = false;
    document.getElementById('addCustomApiForm').classList.add('hidden');
    showToast('已更新自定义API: ' + name, 'success');
}

// 取消编辑自定义API
function cancelEditCustomApi() {
    // 清空表单
    document.getElementById('customApiName').value = '';
    document.getElementById('customApiUrl').value = '';
    document.getElementById('customApiDetail').value = '';
    const isAdultInput = document.getElementById('customApiIsAdult');
    if (isAdultInput) isAdultInput.checked = false;

    // 隐藏表单
    document.getElementById('addCustomApiForm').classList.add('hidden');

    // 恢复添加按钮
    restoreAddCustomApiButtons();
}

// 恢复自定义API添加按钮
function restoreAddCustomApiButtons() {
    const form = document.getElementById('addCustomApiForm');
    const buttonContainer = form.querySelector('div:last-child');
    buttonContainer.innerHTML = `
        <button onclick="addCustomApi()" class="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded text-xs">添加</button>
        <button onclick="cancelAddCustomApi()" class="bg-[#444] hover:bg-[#555] text-white px-3 py-1 rounded text-xs">取消</button>
    `;
}

// 更新选中的API列表
function updateSelectedAPIs() {
    // 获取所有内置API复选框
    const builtInApiCheckboxes = document.querySelectorAll('#apiCheckboxes input:checked');

    // 获取选中的内置API
    const builtInApis = Array.from(builtInApiCheckboxes).map(input => input.dataset.api);

    // 获取选中的自定义API
    const customApiCheckboxes = document.querySelectorAll('#customApisList input:checked');
    const customApiIndices = Array.from(customApiCheckboxes).map(input => 'custom_' + input.dataset.customIndex);

    // 合并内置和自定义API
    selectedAPIs = [...builtInApis, ...customApiIndices];

    // 保存到localStorage
    localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));

    // 更新显示选中的API数量
    updateSelectedApiCount();
}

// 更新选中的API数量显示
function updateSelectedApiCount() {
    const countEl = document.getElementById('selectedApiCount');
    if (countEl) {
        countEl.textContent = selectedAPIs.length;
    }
}

// 全选或取消全选API
function selectAllAPIs(selectAll = true, excludeAdult = false) {
    const checkboxes = document.querySelectorAll('#apiCheckboxes input[type="checkbox"]');

    checkboxes.forEach(checkbox => {
        if (excludeAdult && checkbox.classList.contains('api-adult')) {
            checkbox.checked = false;
        } else {
            checkbox.checked = selectAll;
        }
    });

    updateSelectedAPIs();
    checkAdultAPIsSelected();
}

// 显示添加自定义API表单
function showAddCustomApiForm() {
    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.remove('hidden');
    }
}

// 取消添加自定义API - 修改函数来重用恢复按钮逻辑
function cancelAddCustomApi() {
    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.add('hidden');
        document.getElementById('customApiName').value = '';
        document.getElementById('customApiUrl').value = '';
        document.getElementById('customApiDetail').value = '';
        const isAdultInput = document.getElementById('customApiIsAdult');
        if (isAdultInput) isAdultInput.checked = false;

        // 确保按钮是添加按钮
        restoreAddCustomApiButtons();
    }
}

// 添加自定义API
function addCustomApi() {
    const nameInput = document.getElementById('customApiName');
    const urlInput = document.getElementById('customApiUrl');
    const detailInput = document.getElementById('customApiDetail');
    const isAdultInput = document.getElementById('customApiIsAdult');
    const name = nameInput.value.trim();
    let url = urlInput.value.trim();
    const detail = detailInput ? detailInput.value.trim() : '';
    const isAdult = isAdultInput ? isAdultInput.checked : false;
    if (!name || !url) {
        showToast('请输入API名称和链接', 'warning');
        return;
    }
    if (!/^https?:\/\/.+/.test(url)) {
        showToast('API链接格式不正确，需以http://或https://开头', 'warning');
        return;
    }
    if (url.endsWith('/')) {
        url = url.slice(0, -1);
    }
    // 保存 detail 字段
    customAPIs.push({ name, url, detail, isAdult });
    localStorage.setItem('customAPIs', JSON.stringify(customAPIs));
    const newApiIndex = customAPIs.length - 1;
    selectedAPIs.push('custom_' + newApiIndex);
    localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));

    // 重新渲染自定义API列表
    renderCustomAPIsList();
    updateSelectedApiCount();
    checkAdultAPIsSelected();
    nameInput.value = '';
    urlInput.value = '';
    if (detailInput) detailInput.value = '';
    if (isAdultInput) isAdultInput.checked = false;
    document.getElementById('addCustomApiForm').classList.add('hidden');
    showToast('已添加自定义API: ' + name, 'success');
}

// 移除自定义API
function removeCustomApi(index) {
    if (index < 0 || index >= customAPIs.length) return;

    const apiName = customAPIs[index].name;

    // 从列表中移除API
    customAPIs.splice(index, 1);
    localStorage.setItem('customAPIs', JSON.stringify(customAPIs));

    // 从选中列表中移除此API
    const customApiId = 'custom_' + index;
    selectedAPIs = selectedAPIs.filter(id => id !== customApiId);

    // 更新大于此索引的自定义API索引
    selectedAPIs = selectedAPIs.map(id => {
        if (id.startsWith('custom_')) {
            const currentIndex = parseInt(id.replace('custom_', ''));
            if (currentIndex > index) {
                return 'custom_' + (currentIndex - 1);
            }
        }
        return id;
    });

    localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));

    // 重新渲染自定义API列表
    renderCustomAPIsList();

    // 更新选中的API数量
    updateSelectedApiCount();

    // 重新检查成人API选中状态
    checkAdultAPIsSelected();

    showToast('已移除自定义API: ' + apiName, 'info');
}

function toggleSettings(e) {
    const settingsPanel = document.getElementById('settingsPanel');
    if (!settingsPanel) return;

    if (settingsPanel.classList.contains('show')) {
        settingsPanel.classList.remove('show');
    } else {
        settingsPanel.classList.add('show');
    }

    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
}

// 设置事件监听器
function setupEventListeners() {
    // 回车搜索
    document.getElementById('searchInput').addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
            search();
        }
    });

    // 点击外部关闭设置面板和历史记录面板
    document.addEventListener('click', function (e) {
        // 关闭设置面板
        const settingsPanel = document.querySelector('#settingsPanel.show');
        const settingsButton = document.querySelector('#settingsPanel .close-btn');

        if (settingsPanel && settingsButton &&
            !settingsPanel.contains(e.target) &&
            !settingsButton.contains(e.target)) {
            settingsPanel.classList.remove('show');
        }

        // 关闭历史记录面板
        const historyPanel = document.querySelector('#historyPanel.show');
        const historyButton = document.querySelector('#historyPanel .close-btn');

        if (historyPanel && historyButton &&
            !historyPanel.contains(e.target) &&
            !historyButton.contains(e.target)) {
            historyPanel.classList.remove('show');
        }
    });

    // 黄色内容过滤开关事件绑定
    const yellowFilterToggle = document.getElementById('yellowFilterToggle');
    if (yellowFilterToggle) {
        yellowFilterToggle.addEventListener('change', function (e) {
            localStorage.setItem('yellowFilterEnabled', e.target.checked);

            // 控制黄色内容接口的显示状态
            const adultdiv = document.getElementById('adultdiv');
            if (adultdiv) {
                if (e.target.checked === true) {
                    adultdiv.style.display = 'none';
                } else if (e.target.checked === false) {
                    adultdiv.style.display = ''
                }
            } else {
                // 添加成人API列表
                addAdultAPI();
            }
        });
    }

    // 广告过滤开关事件绑定
    const adFilterToggle = document.getElementById('adFilterToggle');
    if (adFilterToggle) {
        adFilterToggle.addEventListener('change', function (e) {
            localStorage.setItem(PLAYER_CONFIG.adFilteringStorage, e.target.checked);
        });
    }
}

// 重置搜索区域
function resetSearchArea() {
    // 清理搜索结果
    document.getElementById('results').innerHTML = '';
    document.getElementById('searchInput').value = '';

    // 恢复搜索区域的样式
    document.getElementById('searchArea').classList.add('flex-1');
    document.getElementById('searchArea').classList.remove('mb-8');
    document.getElementById('resultsArea').classList.add('hidden');

    // 确保页脚正确显示，移除相对定位
    const footer = document.querySelector('.footer');
    if (footer) {
        footer.style.position = '';
    }

    // 如果有豆瓣功能，检查是否需要显示豆瓣推荐区域
    if (typeof updateDoubanVisibility === 'function') {
        updateDoubanVisibility();
    }

    // 重置URL为主页
    try {
        window.history.pushState(
            {},
            `MMTV - 免费在线视频搜索与观看平台`,
            `/`
        );
        // 更新页面标题
        document.title = `MMTV - 免费在线视频搜索与观看平台`;
    } catch (e) {
        console.error('更新浏览器历史失败:', e);
    }
}

// 获取自定义API信息
function getCustomApiInfo(customApiIndex) {
    const index = parseInt(customApiIndex);
    if (isNaN(index) || index < 0 || index >= customAPIs.length) {
        return null;
    }
    return customAPIs[index];
}

// 密码验证前发起的搜索（含 /s= 深链接）会被保护逻辑拦下。
// 记住这次意图，验证成功后自动补跑，否则用户输完密码页面仍是空结果，看起来就是“搜索无效”。
let pendingSearchAfterPassword = false;

document.addEventListener('passwordVerified', () => {
    if (!pendingSearchAfterPassword) return;
    pendingSearchAfterPassword = false;
    const input = document.getElementById('searchInput');
    if (input && input.value.trim()) {
        search();
    }
});

// 结果区上方的来源筛选条：按本次结果里实际出现的源生成「全部 / 各源」按钮，
// 点击只切换内存中的 currentSourceFilter 并重渲染卡片，不发请求、不记忆偏好。
function renderSourceFilterBar() {
    const bar = document.getElementById('sourceFilterBar');
    if (!bar) return;

    // 每次渲染都重建按钮：以 window.currentSourceFilter 为高亮基准，
    // 避免点击后只改卡片、按钮高亮不刷新（高亮由「重渲染整条筛选条」保证）
    const currentFilter = window.currentSourceFilter;
    // 计数口径：合并后的一条卡可能属于多个 source_code（source_codes 数组），
    // 每个源各计一次；未合并的单源卡按 source_code 计一次。
    const counts = new Map();
    for (const item of window.lastSearchResults) {
        const codes = Array.isArray(item.source_codes) && item.source_codes.length > 0
            ? item.source_codes
            : [item.source_code || ''];
        for (const key of codes) {
            counts.set(key, (counts.get(key) || 0) + 1);
        }
    }

    // 本次搜索中失败/超时、未返回数据的源：按钮置灰并标注「未返回」，不参与计数点击。
    const failedSet = new Set(window.__failedSearchSources || []);

    const makeButton = (key, label, count) => {
        const active = key === currentFilter;
        const btn = document.createElement('button');
        const failed = failedSet.has(key);
        btn.className = 'source-filter-btn'
            + (active ? ' source-filter-btn-active' : '')
            + (failed ? ' opacity-40 cursor-not-allowed' : '');
        btn.textContent = failed ? `${label}（未返回）` : `${label} (${count})`;
        if (!failed) {
            btn.addEventListener('click', () => {
                window.currentSourceFilter = key;
                renderSourceFilterBar();
                renderSearchResults();
            });
        }
        return btn;
    };

    bar.innerHTML = '';
    bar.appendChild(makeButton('all', '全部', window.lastSearchResults.length));
    // 按条数从多到少排列各源；按钮标签统一用源配置名（API_SITES[key].name），
    // 不能用样本卡的 source_name——合并卡的 source_name 是 base 第一个源的名字，
    // 会导致四个按钮标签都显示成同一个源。
    const sortedKeys = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
    for (const key of sortedKeys) {
        const label = (typeof API_SITES !== 'undefined' && API_SITES[key]?.name) || key;
        bar.appendChild(makeButton(key, label, counts.get(key)));
    }
    // 失败但本次没有任何结果的源（counts 里没有）也要列出，让用户知道该源没返回
    for (const key of failedSet) {
        if (counts.has(key)) continue;
        const label = (typeof API_SITES !== 'undefined' && API_SITES[key]?.name) || key;
        bar.appendChild(makeButton(key, label, 0));
    }
}

// 把 lastSearchResults 按当前 currentSourceFilter 筛选后渲染到结果网格，
// 并同步筛选条高亮与结果计数。
function renderSearchResults() {
    const resultsDiv = document.getElementById('results');
    if (!resultsDiv) return;

    const filtered = filterResultsBySource(window.lastSearchResults, window.currentSourceFilter);

    const countEl = document.getElementById('searchResultsCount');
    if (countEl) countEl.textContent = filtered.length;

    if (filtered.length === 0) {
        resultsDiv.innerHTML = `
            <div class="col-span-full text-center py-16">
                <h3 class="mt-2 text-lg font-medium text-gray-400">该来源下没有匹配的结果</h3>
                <p class="mt-1 text-sm text-gray-500">请切换到「全部」或其他来源</p>
            </div>
        `;
        return;
    }

    // 添加XSS保护，使用textContent和属性转义
    // 记录当前渲染的卡列表与每张卡的渲染序号，供卡片点击/徽标点击按索引取回卡对象。
    window.__currentRenderedCards = filtered;
    resultsDiv.innerHTML = filtered.map((item, index) => {
        item.__renderIndex = index;
        const safeId = item.vod_id ? item.vod_id.toString().replace(/[^\w-]/g, '') : '';
        const safeName = (item.vod_name || '').toString()
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        // 多源徽标：展示该卡所有 source_codes 对应源名，点哪个徽标走哪个源
        const badgesHtml = renderCardSourceBadges(item, safeName);

        // 添加API URL属性，用于详情获取
        const apiUrlAttr = item.api_url ?
            `data-api-url="${item.api_url.replace(/"/g, '&quot;')}"` : '';

        // 水平卡片布局：图片在左侧，文本在右侧
        const hasCover = item.vod_pic && item.vod_pic.startsWith('http');

        return `
                <div class="card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer transition-all hover:scale-[1.02] h-full shadow-sm hover:shadow-md" 
                     onclick="openCardDetails(${index})" ${apiUrlAttr}>
                    <div class="flex h-full">
                        ${hasCover ? `
                        <div class="relative flex-shrink-0 search-card-img-container">
                            <img src="${item.vod_pic}" alt="${safeName}" 
                                 class="h-full w-full object-cover transition-transform hover:scale-110" 
                                 onerror="this.onerror=null; this.src='https://via.placeholder.com/300x450?text=无封面'; this.classList.add('object-contain');" 
                                 loading="lazy">
                            <div class="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent"></div>
                        </div>` : ''}
                        
                        <div class="p-2 flex flex-col flex-grow">
                            <div class="flex-grow">
                                <h3 class="font-semibold mb-2 break-words line-clamp-2 ${hasCover ? '' : 'text-center'}" title="${safeName}">${safeName}</h3>
                                
                                <div class="flex flex-wrap ${hasCover ? '' : 'justify-center'} gap-1 mb-2">
                                    ${(item.type_name || '').toString().replace(/</g, '&lt;') ?
                    `<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-blue-500 text-blue-300">
                                          ${(item.type_name || '').toString().replace(/</g, '&lt;')}
                                      </span>` : ''}
                                    ${(item.vod_year || '') ?
                    `<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-purple-500 text-purple-300">
                                          ${item.vod_year}
                                      </span>` : ''}
                                </div>
                                <p class="text-gray-400 line-clamp-2 overflow-hidden ${hasCover ? '' : 'text-center'} mb-2">
                                    ${(item.vod_remarks || '暂无介绍').toString().replace(/</g, '&lt;')}
                                </p>
                            </div>
                            
                            <div class="flex justify-between items-center mt-1 pt-1 border-t border-gray-800">
                                ${badgesHtml ? `<div class="flex flex-wrap gap-1">${badgesHtml}</div>` : '<div></div>'}
                            </div>
                        </div>
                    </div>
                </div>
            `;
    }).join('');
}

// 搜索功能 - 修改为支持多选API和多页结果
async function search() {
    // 强化的密码保护校验 - 防止绕过
    try {
        if (window.ensurePasswordProtection) {
            window.ensurePasswordProtection();
        } else {
            // 兼容性检查
            if (window.isPasswordProtected && window.isPasswordVerified) {
                if (window.isPasswordProtected() && !window.isPasswordVerified()) {
                    pendingSearchAfterPassword = true;
                    showPasswordModal && showPasswordModal();
                    return;
                }
            }
        }
    } catch (error) {
        pendingSearchAfterPassword = true;
        console.warn('Password protection check failed:', error.message);
        return;
    }
    const query = document.getElementById('searchInput').value.trim();

    if (!query) {
        showToast('请输入搜索内容', 'info');
        return;
    }

    if (selectedAPIs.length === 0) {
        showToast('请至少选择一个API源', 'warning');
        return;
    }

    showLoading();

    try {
        // 保存搜索历史
        saveSearchHistory(query);

        // 从所有选中的API源搜索。
        // 单源失败/超时只返回空数组，绝不影响其它源；用 allSettled 聚合，
        // 失败源单独收集，在结果区轻量标注（置灰/未返回），不弹错误提示。
        const settled = await Promise.allSettled(
            selectedAPIs.map(apiId => searchByAPIAndKeyWord(apiId, query))
        );

        // 失败/超时的源（rejected 或返回带 __sourceFailed 标记的占位）
        const failedSources = [];
        // 合并所有结果；同时记录每个源是否有有效返回，用于筛选栏标注
        const sourcesWithResults = new Set();
        let allResults = [];
        settled.forEach((item, idx) => {
            const apiId = selectedAPIs[idx];
            if (item.status === 'rejected') {
                failedSources.push(apiId);
                return;
            }
            const results = item.value;
            if (Array.isArray(results) && results.__sourceFailed) {
                failedSources.push(apiId);
                return;
            }
            if (Array.isArray(results) && results.length > 0) {
                allResults = allResults.concat(results);
                results.forEach(r => r && r.source_code && sourcesWithResults.add(r.source_code));
            }
        });
        // 把失败源列表挂到 window，供筛选栏/结果区渲染标注（不引入新的模块级状态）
        window.__failedSearchSources = failedSources;

        // 多源同名片合并：主标题+年份一致的结果合并为一条，
        // 保留所有来源（source_code 数组）；同名不同年份不合并；拿不准不合并。
        allResults = mergeDuplicateTitles(allResults);

        // 采集源会返回仅模糊命中的条目（例如只命中关键词里的一个字）。
        // 按归一化后的标题/副标题是否命中关键词分组，命中项在前，组内沿用名称、来源排序，
        // 保证真正相关的结果排在前面，而不是被字母序里的无关条目顶掉。
        const keyword = normalizeSearchText(query);
        const relevanceRank = (item) =>
            normalizeSearchText(`${item.vod_name || ''}${item.vod_sub || ''}`).includes(keyword) ? 0 : 1;
        allResults.sort((a, b) => {
            const relevanceCompare = relevanceRank(a) - relevanceRank(b);
            if (relevanceCompare !== 0) return relevanceCompare;

            // 首先按照视频名称排序
            const nameCompare = (a.vod_name || '').localeCompare(b.vod_name || '');
            if (nameCompare !== 0) return nameCompare;
            
            // 如果名称相同，则按照来源排序
            return (a.source_name || '').localeCompare(b.source_name || '');
        });

        // 显示结果区域，调整搜索区域
        document.getElementById('searchArea').classList.remove('flex-1');
        document.getElementById('searchArea').classList.add('mb-8');
        document.getElementById('resultsArea').classList.remove('hidden');

        // 隐藏豆瓣推荐区域（如果存在）
        const doubanArea = document.getElementById('doubanArea');
        if (doubanArea) {
            doubanArea.classList.add('hidden');
        }

        // 如果没有结果：不渲染筛选条，给出空态提示。
        // 全部源都失败/超时 vs 真无结果，文案区分。
        if (!Array.isArray(allResults) || allResults.length === 0) {
            const failedNames = (window.__failedSearchSources || [])
                .map(c => (typeof API_SITES !== 'undefined' && API_SITES[c]?.name) || c);
            const allFailed = failedNames.length > 0;
            const emptyTitle = allFailed ? '部分数据源暂未响应' : '没有找到匹配的结果';
            const emptyDesc = allFailed
                ? `以下来源未返回数据：${failedNames.join('、')}。请稍后重试或更换关键词。`
                : '请尝试其他关键词或更换数据源';
            document.getElementById('results').innerHTML = `
                <div class="col-span-full text-center py-16">
                    <svg class="mx-auto h-12 w-12 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" 
                              d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <h3 class="mt-2 text-lg font-medium text-gray-400">${emptyTitle}</h3>
                    <p class="mt-1 text-sm text-gray-500">${emptyDesc}</p>
                </div>
            `;
            const countEl = document.getElementById('searchResultsCount');
            if (countEl) countEl.textContent = '0';
            const bar = document.getElementById('sourceFilterBar');
            if (bar) bar.innerHTML = '';
            hideLoading();
            return;
        }

        // 有搜索结果时，才更新URL
        try {
            // 使用URI编码确保特殊字符能够正确显示
            const encodedQuery = encodeURIComponent(query);
            // 使用HTML5 History API更新URL，不刷新页面
            window.history.pushState(
                { search: query },
                `搜索: ${query} - MMTV`,
                `/s=${encodedQuery}`
            );
            // 更新页面标题
            document.title = `搜索: ${query} - MMTV`;
        } catch (e) {
            console.error('更新浏览器历史失败:', e);
            // 如果更新URL失败，继续执行搜索
        }

        // 处理搜索结果过滤：如果启用了黄色内容过滤，则过滤掉分类含有敏感内容的项目
        const yellowFilterEnabled = localStorage.getItem('yellowFilterEnabled') === 'true';
        if (yellowFilterEnabled) {
            const banned = ['伦理片', '福利', '里番动漫', '门事件', '萝莉少女', '制服诱惑', '国产传媒', 'cosplay', '黑丝诱惑', '无码', '日本无码', '有码', '日本有码', 'SWAG', '网红主播', '色情片', '同性片', '福利视频', '福利片'];
            allResults = allResults.filter(item => {
                const typeName = item.type_name || '';
                return !banned.some(keyword => typeName.includes(keyword));
            });
        }

        // 汇总结果保留每条结果的 source_code / source_name（见 search.js），
        // 这里只缓存全量结果并渲染来源筛选条与卡片；具体卡片 HTML 在 renderSearchResults。
        window.lastSearchResults = allResults;
        window.currentSourceFilter = 'all';
        renderSourceFilterBar();
        renderSearchResults();
    } catch (error) {
        console.error('搜索错误:', error);
        if (error.name === 'AbortError') {
            showToast('搜索请求超时，请检查网络连接', 'error');
        } else {
            showToast('搜索请求失败，请稍后重试', 'error');
        }
    } finally {
        hideLoading();
    }
}

// 切换清空按钮的显示状态
function toggleClearButton() {
    const searchInput = document.getElementById('searchInput');
    const clearButton = document.getElementById('clearSearchInput');
    if (searchInput.value !== '') {
        clearButton.classList.remove('hidden');
    } else {
        clearButton.classList.add('hidden');
    }
}

// 清空搜索框内容
function clearSearchInput() {
    const searchInput = document.getElementById('searchInput');
    searchInput.value = '';
    const clearButton = document.getElementById('clearSearchInput');
    clearButton.classList.add('hidden');
}

// 劫持搜索框的value属性以检测外部修改
function hookInput() {
    const input = document.getElementById('searchInput');
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

    // 重写 value 属性的 getter 和 setter
    Object.defineProperty(input, 'value', {
        get: function () {
            // 确保读取时返回字符串（即使原始值为 undefined/null）
            const originalValue = descriptor.get.call(this);
            return originalValue != null ? String(originalValue) : '';
        },
        set: function (value) {
            // 显式将值转换为字符串后写入
            const strValue = String(value);
            descriptor.set.call(this, strValue);
            this.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });

    // 初始化输入框值为空字符串（避免初始值为 undefined）
    input.value = '';
}
document.addEventListener('DOMContentLoaded', hookInput);

// 根据 sourceCode 构建 /api/detail 的查询参数（内置源 vs 自定义源）
function buildDetailApiParams(sourceCode) {
    if (!sourceCode) return '';
    if (sourceCode.startsWith('custom_')) {
        const customIndex = sourceCode.replace('custom_', '');
        const customApi = getCustomApiInfo(customIndex);
        if (!customApi) return '';
        if (customApi.detail) {
            return '&customApi=' + encodeURIComponent(customApi.url) + '&customDetail=' + encodeURIComponent(customApi.detail) + '&source=custom';
        }
        return '&customApi=' + encodeURIComponent(customApi.url) + '&source=custom';
    }
    return '&source=' + sourceCode;
}

// 取一张卡实际要走的「默认源」与对应 vod_id。
// 规则（可解释）：
//   1) 卡上 source_codes 按合并顺序（即各源首次出现的顺序）排列；
//   2) 默认走 source_codes[0]，其对应 id 为 source_vod_ids[source_codes[0]]，
//      没有则回退到卡自身的 vod_id；
//   3) 这样卡片主体点击是确定的、可预期的，而不是依赖某条归一化排序里
//      碰巧谁排在前面；用户想换源时点徽标或详情里的「切换来源」。
function cardDefaultSource(card) {
    if (!card) return { sourceCode: '', sourceId: '' };
    const codes = Array.isArray(card.source_codes) && card.source_codes.length > 0
        ? card.source_codes
        : [card.source_code].filter(Boolean);
    const sourceCode = codes[0] || card.source_code || '';
    const sourceId = (card.source_vod_ids && sourceCode && card.source_vod_ids[sourceCode] != null)
        ? card.source_vod_ids[sourceCode]
        : card.vod_id;
    return { sourceCode, sourceId };
}

// 在当前卡的 source_vod_ids 内，按 sourceCode 取该卡自己的 vod_id。
// 只查当前卡，绝不遍历 lastSearchResults——避免「流浪地球2」卡片切换到
// 「流浪地球」卡片的 id 这种串卡。
function sourceIdForCard(card, sourceCode) {
    if (!card || !sourceCode) return '';
    if (Array.isArray(card.source_codes) && !card.source_codes.includes(sourceCode)) {
        return '';
    }
    if (card.source_vod_ids && card.source_vod_ids[sourceCode] != null) {
        return card.source_vod_ids[sourceCode];
    }
    // 单源卡：自身 vod_id 即该源 id
    if ((card.source_code || '') === sourceCode) return card.vod_id;
    return '';
}

// 把一张卡的 source_codes 渲染成一组可点击的来源徽标。
// 点哪个徽标就用该卡 source_vod_ids 里对应源的 id 进详情（showCardSource）。
function renderCardSourceBadges(card, safeName) {
    const codes = Array.isArray(card.source_codes) && card.source_codes.length > 0
        ? card.source_codes
        : [card.source_code].filter(Boolean);
    if (codes.length === 0) return '';
    const { sourceCode: defCode } = cardDefaultSource(card);
    return codes.map(code => {
        const name = (typeof API_SITES !== 'undefined' && API_SITES[code]?.name) || code;
        const safeNameAttr = safeName.replace(/'/g, "\\'");
        const isDefault = code === defCode;
        return `<span onclick="event.stopPropagation(); showCardSource(this.dataset.cardIndex,'${code}')"
            data-card-index="${card.__renderIndex ?? ''}"
            data-source-code="${code}"
            title="用 ${name} 播放"
            class="cursor-pointer text-xs px-1.5 py-0.5 rounded-full ${isDefault ? 'bg-blue-600 text-white' : 'bg-[#222] text-gray-300 hover:bg-[#333]'} transition-colors">${name}</span>`;
    }).join('');
}

// 点卡片徽标：定位到渲染时记录的当前卡，取该卡对应源的 id 进详情。
// 由 renderSearchResults 把当前结果列表挂到 window，按渲染序号索引。
function showCardSource(cardIndex, sourceCode) {
    const list = window.__currentRenderedCards || [];
    const card = list[Number(cardIndex)];
    if (!card) {
        showToast('未找到该卡片数据', 'error');
        return;
    }
    const sourceId = sourceIdForCard(card, sourceCode);
    if (!sourceId) {
        showToast('该来源在本卡片下没有可用条目', 'error');
        return;
    }
    window.__currentDetailCard = card;
    showDetails(sourceId, card.vod_name || '', sourceCode);
}

// 卡片主体点击：用该卡的默认源（cardDefaultSource）进详情，并记录当前卡。
function openCardDetails(cardIndex) {
    const list = window.__currentRenderedCards || [];
    const card = list[Number(cardIndex)];
    if (!card) {
        showToast('未找到该卡片数据', 'error');
        return;
    }
    const { sourceCode, sourceId } = cardDefaultSource(card);
    if (!sourceId) {
        showToast('该卡片没有可用条目', 'error');
        return;
    }
    window.__currentDetailCard = card;
    showDetails(sourceId, card.vod_name || '', sourceCode);
}

// 详情弹窗里「切换来源」：保持当前卡不变，只换源与对应 id。
function switchDetailSource(id, vod_name, sourceCode) {
    // 当前卡仍在 window.__currentDetailCard，showDetails 会复用它取备选源 id
    showDetails(id, vod_name, sourceCode);
}

// 显示详情 - 修改为支持自定义API
async function showDetails(id, vod_name, sourceCode) {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    if (!id) {
        showToast('视频ID无效', 'error');
        return;
    }

    // 当前详情对应的「卡」：由卡片点击/徽标点击/切换来源时显式传入，
    // 切换来源只在当前卡的 source_vod_ids 内取 id，不遍历 lastSearchResults。
    // 缺省为 null（单源卡或外部直接调用 showDetails）。
    const currentCard = window.__currentDetailCard || null;
    window.__currentDetailCard = currentCard;

    showLoading();
    try {
        const apiParams = buildDetailApiParams(sourceCode);
        if (!apiParams) {
            showToast('自定义API配置无效', 'error');
            hideLoading();
            return;
        }

        // Add a timestamp to prevent caching
        const timestamp = new Date().getTime();
        const cacheBuster = `&_t=${timestamp}`;
        const response = await fetch(`/api/detail?id=${encodeURIComponent(id)}${apiParams}${cacheBuster}`);

        const data = await response.json();

        const modal = document.getElementById('modal');
        const modalTitle = document.getElementById('modalTitle');
        const modalContent = document.getElementById('modalContent');

        // 显示来源信息
        const sourceName = data.videoInfo && data.videoInfo.source_name ?
            ` <span class="text-sm font-normal text-gray-400">(${data.videoInfo.source_name})</span>` : '';

        // 不对标题进行截断处理，允许完整显示
        modalTitle.innerHTML = `<span class="break-words">${vod_name || '未知视频'}</span>${sourceName}`;
        currentVideoTitle = vod_name || '未知视频';

        if (data.episodes && data.episodes.length > 0) {
            // 构建详情信息HTML
            let detailInfoHtml = '';
            if (data.videoInfo) {
                // Prepare description text, strip HTML and trim whitespace
                const descriptionText = data.videoInfo.desc ? data.videoInfo.desc.replace(/<[^>]+>/g, '').trim() : '';

                // Check if there's any actual grid content
                const hasGridContent = data.videoInfo.type || data.videoInfo.year || data.videoInfo.area || data.videoInfo.director || data.videoInfo.actor || data.videoInfo.remarks;

                if (hasGridContent || descriptionText) { // Only build if there's something to show
                    detailInfoHtml = `
                <div class="modal-detail-info">
                    ${hasGridContent ? `
                    <div class="detail-grid">
                        ${data.videoInfo.type ? `<div class="detail-item"><span class="detail-label">类型:</span> <span class="detail-value">${data.videoInfo.type}</span></div>` : ''}
                        ${data.videoInfo.year ? `<div class="detail-item"><span class="detail-label">年份:</span> <span class="detail-value">${data.videoInfo.year}</span></div>` : ''}
                        ${data.videoInfo.area ? `<div class="detail-item"><span class="detail-label">地区:</span> <span class="detail-value">${data.videoInfo.area}</span></div>` : ''}
                        ${data.videoInfo.director ? `<div class="detail-item"><span class="detail-label">导演:</span> <span class="detail-value">${data.videoInfo.director}</span></div>` : ''}
                        ${data.videoInfo.actor ? `<div class="detail-item"><span class="detail-label">主演:</span> <span class="detail-value">${data.videoInfo.actor}</span></div>` : ''}
                        ${data.videoInfo.remarks ? `<div class="detail-item"><span class="detail-label">备注:</span> <span class="detail-value">${data.videoInfo.remarks}</span></div>` : ''}
                    </div>` : ''}
                    ${descriptionText ? `
                    <div class="detail-desc">
                        <p class="detail-label">简介:</p>
                        <p class="detail-desc-content">${descriptionText}</p>
                    </div>` : ''}
                </div>
                `;
                }
            }

            currentEpisodes = data.episodes;
            currentEpisodeIndex = 0;

            // 若当前卡还包含其它源，在详情弹窗顶部展示「切换来源」按钮。
            // 只在当前卡的 source_vod_ids 内取 id，不遍历 lastSearchResults，杜绝串卡。
            const mergedItem = currentCard;
            const alternativeCodes = Array.isArray(mergedItem?.source_codes)
                ? mergedItem.source_codes.filter(c => c && c !== sourceCode)
                : [];
            const alternativeIds = {};
            for (const code of alternativeCodes) {
                alternativeIds[code] = sourceIdForCard(mergedItem, code) || id;
            }

            let switchSourceHtml = '';
            if (alternativeCodes.length > 0) {
                switchSourceHtml = `<div class="flex flex-wrap items-center gap-2 mb-4">`;
                switchSourceHtml += `<span class="text-gray-500 text-xs">切换来源：</span>`;
                for (const code of alternativeCodes) {
                    const name = (typeof API_SITES !== 'undefined' && API_SITES[code]?.name) || code;
                    const altId = alternativeIds[code];
                    switchSourceHtml += `<button onclick="switchDetailSource('${altId}','${(vod_name || '').replace(/'/g, "\\'")}','${code}')" class="px-2 py-1 bg-[#333] hover:bg-[#444] border border-[#444] rounded text-xs transition-colors">${name}</button>`;
                }
                switchSourceHtml += `</div>`;
            }

            modalContent.innerHTML = `
                ${switchSourceHtml}
                ${detailInfoHtml}
                <div class="flex flex-wrap items-center justify-between mb-4 gap-2">
                    <div class="flex items-center gap-2">
                        <button onclick="toggleEpisodeOrder('${sourceCode}', '${id}')" 
                                class="px-3 py-1.5 bg-[#333] hover:bg-[#444] border border-[#444] rounded text-sm transition-colors flex items-center gap-1">
                            <svg class="w-4 h-4 transform ${episodesReversed ? 'rotate-180' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 14l-7 7m0 0l-7-7m7 7V3"></path>
                            </svg>
                            <span>${episodesReversed ? '正序排列' : '倒序排列'}</span>
                        </button>
                        <span class="text-gray-400 text-sm">共 ${data.episodes.length} 集</span>
                    </div>
                    <button onclick="copyLinks()" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded text-sm transition-colors">
                        复制链接
                    </button>
                </div>
                <div id="episodesGrid" class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                    ${renderEpisodes(vod_name, sourceCode, id)}
                </div>
            `;
        } else {
            // 详情无播放地址：不只是显示「未找到播放资源」。
            // 若当前卡还包含其它源，逐个尝试这些源的详情（用各源自己的 vod_id），
            // 找到有播放地址的即展示一键切换按钮；若全部源都拿不到播放地址，明确列出失败原因。
            const mergedItem = currentCard;
            const alternativeCodes = Array.isArray(mergedItem?.source_codes)
                ? mergedItem.source_codes.filter(c => c && c !== sourceCode)
                : [];
            // 每个备选源自己的 vod_id（只在当前卡的 source_vod_ids 内取）
            const alternativeIds = {};
            for (const code of alternativeCodes) {
                alternativeIds[code] = sourceIdForCard(mergedItem, code) || id;
            }

            modalContent.innerHTML = await renderNoEpisodesContent({
                id, vodName: vod_name, currentSourceCode: sourceCode, currentSourceName: data.videoInfo?.source_name,
                alternativeCodes, alternativeIds, mergedItem,
            });
        }

        modal.classList.remove('hidden');
    } catch (error) {
        console.error('获取详情错误:', error);
        showToast('获取详情失败，请稍后重试', 'error');
    } finally {
        hideLoading();
    }
}

// 渲染「无播放资源」提示：优先给出可切换的可用源，否则明确列出失败原因。
// 独立成函数便于 smoke 测试直接调用（jsdom/vm 环境不依赖真实 DOM）。
async function renderNoEpisodesContent({ id, vodName, currentSourceCode, currentSourceName, alternativeCodes = [], alternativeIds = {}, mergedItem = null }) {
    const currentName = currentSourceName || (typeof API_SITES !== 'undefined' && API_SITES[currentSourceCode]?.name) || currentSourceCode;

    // 逐个尝试其它合并源（用各源自己的 vod_id），收集成功/失败结果
    const attempts = [];
    for (const code of alternativeCodes) {
        const name = (typeof API_SITES !== 'undefined' && API_SITES[code]?.name) || code;
        const sourceId = alternativeIds[code] ?? id;
        try {
            const apiParams = buildDetailApiParams(code);
            if (!apiParams) {
                attempts.push({ code, name, ok: false, reason: '自定义源配置无效' });
                continue;
            }
            const resp = await fetch(`/api/detail?id=${encodeURIComponent(sourceId)}${apiParams}&_t=${Date.now()}`);
            const data = await resp.json();
            if (data.episodes && data.episodes.length > 0) {
                attempts.push({ code, name, ok: true, sourceId, episodes: data.episodes, videoInfo: data.videoInfo });
            } else {
                attempts.push({ code, name, ok: false, reason: data.msg || '详情无播放地址' });
            }
        } catch (e) {
            attempts.push({ code, name, ok: false, reason: String(e?.message || e) });
        }
    }

    const working = attempts.filter(a => a.ok);
    const failed = attempts.filter(a => !a.ok);

    let html = `<div class="text-center py-8">`;
    html += `<div class="text-red-400 mb-2">❌「${currentName}」未找到播放资源</div>`;

    if (working.length > 0) {
        html += `<div class="text-gray-400 text-sm mb-3">该源暂无播放地址，以下合并来源可用：</div>`;
        html += `<div class="flex flex-wrap justify-center gap-2">`;
        for (const a of working) {
            const safeId = String(a.sourceId ?? id).replace(/'/g, "\\'");
            const safeName = (vodName || '').replace(/'/g, "\\'");
            html += `<button onclick="showDetails('${safeId}','${safeName}','${a.code}')" class="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm transition-colors">▶ 切换到 ${a.name}</button>`;
        }
        html += `</div>`;
    } else {
        html += `<div class="text-gray-500 text-sm mb-3">该视频可能暂时无法播放，请尝试其他视频</div>`;
    }

    if (failed.length > 0) {
        html += `<div class="mt-4 text-left">`;
        html += `<div class="text-gray-500 text-xs mb-1">其它来源也无法播放：</div>`;
        for (const f of failed) {
            html += `<div class="text-gray-600 text-xs">· ${f.name}：${f.reason}</div>`;
        }
        html += `</div>`;
    }

    html += `</div>`;
    return html;
}

// 更新播放视频函数，修改为使用/watch路径而不是直接打开player.html
function playVideo(url, vod_name, sourceCode, episodeIndex = 0, vodId = '') {
    // 密码保护校验
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }

    // 获取当前路径作为返回页面
    let currentPath = window.location.href;

    // 构建播放页面URL，使用watch.html作为中间跳转页
    let watchUrl = `watch.html?id=${vodId || ''}&source=${sourceCode || ''}&url=${encodeURIComponent(url)}&index=${episodeIndex}&title=${encodeURIComponent(vod_name || '')}`;

    // 添加返回URL参数
    if (currentPath.includes('index.html') || currentPath.endsWith('/')) {
        watchUrl += `&back=${encodeURIComponent(currentPath)}`;
    }

    // 保存当前状态到localStorage
    try {
        localStorage.setItem('currentVideoTitle', vod_name || '未知视频');
        localStorage.setItem('currentEpisodes', JSON.stringify(currentEpisodes));
        localStorage.setItem('currentEpisodeIndex', episodeIndex);
        localStorage.setItem('currentSourceCode', sourceCode || '');
        localStorage.setItem('lastPlayTime', Date.now());
        localStorage.setItem('lastSearchPage', currentPath);
        localStorage.setItem('lastPageUrl', currentPath);  // 确保保存返回页面URL
    } catch (e) {
        console.error('保存播放状态失败:', e);
    }

    // 在当前标签页中打开播放页面
    window.location.href = watchUrl;
}

// 弹出播放器页面
function showVideoPlayer(url) {
    // 在打开播放器前，隐藏详情弹窗
    const detailModal = document.getElementById('modal');
    if (detailModal) {
        detailModal.classList.add('hidden');
    }
    // 临时隐藏搜索结果和豆瓣区域，防止高度超出播放器而出现滚动条
    document.getElementById('resultsArea').classList.add('hidden');
    document.getElementById('doubanArea').classList.add('hidden');
    // 在框架中打开播放页面
    videoPlayerFrame = document.createElement('iframe');
    videoPlayerFrame.id = 'VideoPlayerFrame';
    videoPlayerFrame.className = 'fixed w-full h-screen z-40';
    videoPlayerFrame.src = url;
    document.body.appendChild(videoPlayerFrame);
    // 将焦点移入iframe
    videoPlayerFrame.focus();
}

// 关闭播放器页面
function closeVideoPlayer(home = false) {
    videoPlayerFrame = document.getElementById('VideoPlayerFrame');
    if (videoPlayerFrame) {
        videoPlayerFrame.remove();
        // 恢复搜索结果显示
        document.getElementById('resultsArea').classList.remove('hidden');
        // 关闭播放器时也隐藏详情弹窗
        const detailModal = document.getElementById('modal');
        if (detailModal) {
            detailModal.classList.add('hidden');
        }
        // 如果启用豆瓣区域则显示豆瓣区域
        if (localStorage.getItem('doubanEnabled') === 'true') {
            document.getElementById('doubanArea').classList.remove('hidden');
        }
    }
    if (home) {
        // 刷新主页
        window.location.href = '/'
    }
}

// 播放上一集
function playPreviousEpisode(sourceCode) {
    if (currentEpisodeIndex > 0) {
        const prevIndex = currentEpisodeIndex - 1;
        const prevUrl = currentEpisodes[prevIndex];
        playVideo(prevUrl, currentVideoTitle, sourceCode, prevIndex);
    }
}

// 播放下一集
function playNextEpisode(sourceCode) {
    if (currentEpisodeIndex < currentEpisodes.length - 1) {
        const nextIndex = currentEpisodeIndex + 1;
        const nextUrl = currentEpisodes[nextIndex];
        playVideo(nextUrl, currentVideoTitle, sourceCode, nextIndex);
    }
}

// 处理播放器加载错误
function handlePlayerError() {
    hideLoading();
    showToast('视频播放加载失败，请尝试其他视频源', 'error');
}

// 辅助函数用于渲染剧集按钮（使用当前的排序状态）
function renderEpisodes(vodName, sourceCode, vodId) {
    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    return episodes.map((episode, index) => {
        // 根据倒序状态计算真实的剧集索引
        const realIndex = episodesReversed ? currentEpisodes.length - 1 - index : index;
        return `
            <button id="episode-${realIndex}" onclick="playVideo('${episode}','${vodName.replace(/"/g, '&quot;')}', '${sourceCode}', ${realIndex}, '${vodId}')" 
                    class="px-4 py-2 bg-[#222] hover:bg-[#333] border border-[#333] rounded-lg transition-colors text-center episode-btn">
                ${realIndex + 1}
            </button>
        `;
    }).join('');
}

// 复制视频链接到剪贴板
function copyLinks() {
    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    const linkList = episodes.join('\r\n');
    navigator.clipboard.writeText(linkList).then(() => {
        showToast('播放链接已复制', 'success');
    }).catch(err => {
        showToast('复制失败，请检查浏览器权限', 'error');
    });
}

// 切换排序状态的函数
function toggleEpisodeOrder(sourceCode, vodId) {
    episodesReversed = !episodesReversed;
    // 重新渲染剧集区域，使用 currentVideoTitle 作为视频标题
    const episodesGrid = document.getElementById('episodesGrid');
    if (episodesGrid) {
        episodesGrid.innerHTML = renderEpisodes(currentVideoTitle, sourceCode, vodId);
    }

    // 更新按钮文本和箭头方向
    const toggleBtn = document.querySelector(`button[onclick="toggleEpisodeOrder('${sourceCode}', '${vodId}')"]`);
    if (toggleBtn) {
        toggleBtn.querySelector('span').textContent = episodesReversed ? '正序排列' : '倒序排列';
        const arrowIcon = toggleBtn.querySelector('svg');
        if (arrowIcon) {
            arrowIcon.style.transform = episodesReversed ? 'rotate(180deg)' : 'rotate(0deg)';
        }
    }
}

// 从URL导入配置
async function importConfigFromUrl() {
    // 创建模态框元素
    let modal = document.getElementById('importUrlModal');
    if (modal) {
        document.body.removeChild(modal);
    }

    modal = document.createElement('div');
    modal.id = 'importUrlModal';
    modal.className = 'fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-40';

    modal.innerHTML = `
        <div class="bg-[#191919] rounded-lg p-6 max-w-md w-full max-h-[90vh] overflow-y-auto relative">
            <button id="closeUrlModal" class="absolute top-4 right-4 text-gray-400 hover:text-white text-xl">&times;</button>
            
            <h3 class="text-xl font-bold mb-4">从URL导入配置</h3>
            
            <div class="mb-4">
                <input type="text" id="configUrl" placeholder="输入配置文件URL" 
                       class="w-full px-3 py-2 bg-[#222] border border-[#333] rounded-lg text-white focus:outline-none focus:ring-1 focus:ring-blue-500">
            </div>
            
            <div class="flex justify-end space-x-2">
                <button id="confirmUrlImport" class="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded">导入</button>
                <button id="cancelUrlImport" class="bg-[#444] hover:bg-[#555] text-white px-4 py-2 rounded">取消</button>
            </div>
        </div>`;

    document.body.appendChild(modal);

    // 关闭按钮事件
    document.getElementById('closeUrlModal').addEventListener('click', () => {
        document.body.removeChild(modal);
    });

    // 取消按钮事件
    document.getElementById('cancelUrlImport').addEventListener('click', () => {
        document.body.removeChild(modal);
    });

    // 确认导入按钮事件
    document.getElementById('confirmUrlImport').addEventListener('click', async () => {
        const url = document.getElementById('configUrl').value.trim();
        if (!url) {
            showToast('请输入配置文件URL', 'warning');
            return;
        }

        // 验证URL格式
        try {
            const urlObj = new URL(url);
            if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
                showToast('URL必须以http://或https://开头', 'warning');
                return;
            }
        } catch (e) {
            showToast('URL格式不正确', 'warning');
            return;
        }

        showLoading('正在从URL导入配置...');

        try {
            // 获取配置文件 - 直接请求URL
            const response = await fetch(url, {
                mode: 'cors',
                headers: {
                    'Accept': 'application/json'
                }
            });
            if (!response.ok) throw '获取配置文件失败';

            // 验证响应内容类型
            const contentType = response.headers.get('content-type');
            if (!contentType || !contentType.includes('application/json')) {
                throw '响应不是有效的JSON格式';
            }

            const config = await response.json();
            if (config.name !== 'LibreTV-Settings') throw '配置文件格式不正确';

            // 验证哈希
            const dataHash = await sha256(JSON.stringify(config.data));
            if (dataHash !== config.hash) throw '配置文件哈希值不匹配';

            // 导入配置
            for (let item in config.data) {
                localStorage.setItem(item, config.data[item]);
            }

            showToast('配置文件导入成功，3 秒后自动刷新本页面。', 'success');
            setTimeout(() => {
                window.location.reload();
            }, 3000);
        } catch (error) {
            const message = typeof error === 'string' ? error : '导入配置失败';
            showToast(`从URL导入配置出错 (${message})`, 'error');
        } finally {
            hideLoading();
            document.body.removeChild(modal);
        }
    });

    // 点击模态框外部关闭
    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            document.body.removeChild(modal);
        }
    });
}

// 配置文件导入功能
async function importConfig() {
    showImportBox(async (file) => {
        try {
            // 检查文件类型
            if (!(file.type === 'application/json' || file.name.endsWith('.json'))) throw '文件类型不正确';

            // 检查文件大小
            if (file.size > 1024 * 1024 * 10) throw new Error('文件大小超过 10MB');

            // 读取文件内容
            const content = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject('文件读取失败');
                reader.readAsText(file);
            });

            // 解析并验证配置
            const config = JSON.parse(content);
            if (config.name !== 'LibreTV-Settings') throw '配置文件格式不正确';

            // 验证哈希
            const dataHash = await sha256(JSON.stringify(config.data));
            if (dataHash !== config.hash) throw '配置文件哈希值不匹配';

            // 导入配置
            for (let item in config.data) {
                localStorage.setItem(item, config.data[item]);
            }

            showToast('配置文件导入成功，3 秒后自动刷新本页面。', 'success');
            setTimeout(() => {
                window.location.reload();
            }, 3000);
        } catch (error) {
            const message = typeof error === 'string' ? error : '配置文件格式错误';
            showToast(`配置文件读取出错 (${message})`, 'error');
        }
    });
}

// 配置文件导出功能
async function exportConfig() {
    // 存储配置数据
    const config = {};
    const items = {};

    const settingsToExport = [
        'selectedAPIs',
        'customAPIs',
        'yellowFilterEnabled',
        'adFilteringEnabled',
        'doubanEnabled',
        'hasInitializedDefaults'
    ];

    // 导出设置项
    settingsToExport.forEach(key => {
        const value = localStorage.getItem(key);
        if (value !== null) {
            items[key] = value;
        }
    });

    // 导出历史记录
    const viewingHistory = localStorage.getItem('viewingHistory');
    if (viewingHistory) {
        items['viewingHistory'] = viewingHistory;
    }

    const searchHistory = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (searchHistory) {
        items[SEARCH_HISTORY_KEY] = searchHistory;
    }

    const times = Date.now().toString();
    config['name'] = 'LibreTV-Settings';  // 配置文件名，用于校验
    config['time'] = times;               // 配置文件生成时间
    config['cfgVer'] = '1.0.0';           // 配置文件版本
    config['data'] = items;               // 配置文件数据
    config['hash'] = await sha256(JSON.stringify(config['data']));  // 计算数据的哈希值，用于校验

    // 将配置数据保存为 JSON 文件
    saveStringAsFile(JSON.stringify(config), 'LibreTV-Settings_' + times + '.json');
}

// 将字符串保存为文件
function saveStringAsFile(content, fileName) {
    // 创建Blob对象并指定类型
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    // 生成临时URL
    const url = window.URL.createObjectURL(blob);
    // 创建<a>标签并触发下载
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    // 清理临时对象
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}

// 移除Node.js的require语句，因为这是在浏览器环境中运行的
