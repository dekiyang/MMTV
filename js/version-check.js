// 添加动画样式
(function() {
    const style = document.createElement('style');
    style.textContent = `
        @keyframes pulse {
            0%, 100% {
                opacity: 1;
            }
            50% {
                opacity: 0.6;
            }
        }
        .animate-pulse {
            animation: pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
        }
    `;
    document.head.appendChild(style);
})();

// 版本相关地址
// 当前版本：仓库内静态文件 VERSION.txt，随站点一起部署，不依赖外部仓库
// 最新版本：MMTV 仓库 main 分支的同一文件，仅用于提示是否有更新；获取不到时静默忽略
const VERSION_CONFIG = {
    CURRENT: 'VERSION.txt',
    REPO_URL: 'https://github.com/dekiyang/MMTV',
    FETCH_TIMEOUT: 4000
};

// 最新版本拉取候选（按顺序尝试，任一成功即用，全部失败静默降级为 null）。
// 纯数据常量、不依赖网络：原始源 → jsDelivr CDN → ghfast 代理兜底。
// 线上曾因 ghfast.top 域名解析失败（ERR_NAME_NOT_RESOLVED）导致版本检测静默失效，
// 因此把它降级为最后兜底，优先走更稳定的直连与 CDN。
const VERSION_LATEST_CANDIDATES = [
    'https://raw.githubusercontent.com/dekiyang/MMTV/main/VERSION.txt',
    'https://cdn.jsdelivr.net/gh/dekiyang/MMTV@main/VERSION.txt',
    'https://ghfast.top/raw.githubusercontent.com/dekiyang/MMTV/main/VERSION.txt'
];

// 获取版本信息
async function fetchVersion(url, options = {}) {
    const response = await fetch(url, options);
    if (!response.ok) {
        throw new Error(`获取版本失败: ${url}`);
    }
    return await response.text();
}

// 带超时的单次拉取：超时/非 2xx/网络错误都会 reject，由调用方逐个候选降级
async function fetchVersionWithTimeout(url, timeoutMs = VERSION_CONFIG.FETCH_TIMEOUT) {
    const fetchPromise = fetchVersion(url, { cache: 'no-store' });
    const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('版本检查超时')), timeoutMs)
    );
    return await Promise.race([fetchPromise, timeoutPromise]);
}

// 版本号合法性校验：VERSION.txt 为 12 位数字时间戳（yyyyMMddhhmm），
// 非法内容按失败处理（视为没拿到最新版本），避免展示误导。
function isValidVersionText(text) {
    return typeof text === 'string' && /^\d{12}$/.test(text.trim());
}

// 获取最新版本：按 VERSION_LATEST_CANDIDATES 顺序逐个尝试（各带短超时），
// 任一成功且版本号合法即返回；全部失败返回 null（由调用方静默处理）。
// fetchImpl 可注入（测试用），默认走全局 fetch。
async function fetchLatestVersion(fetchImpl = null, candidates = VERSION_LATEST_CANDIDATES) {
    for (const url of candidates) {
        try {
            const fetchFn = fetchImpl
                ? (async (u) => {
                    const res = await fetchImpl(u);
                    if (!res || !res.ok) throw new Error(`获取版本失败: ${u}`);
                    return await res.text();
                })
                : fetchVersionWithTimeout;
            const text = await fetchFn(url);
            if (isValidVersionText(text)) {
                return text;
            }
            console.warn('版本内容非法，跳过该候选:', url);
        } catch (error) {
            // 继续下一个候选
        }
    }
    console.warn('未获取到最新版本信息，仅显示当前版本');
    return null;
}

// 版本检查函数
async function checkForUpdates() {
    // 获取当前版本（读取站点自带的 VERSION.txt）
    const currentVersion = await fetchVersion(VERSION_CONFIG.CURRENT, {
        cache: 'no-store'
    });

    // 获取最新版本，失败返回 null
    const latestVersion = await fetchLatestVersion();

    // 清理版本字符串（移除可能的空格或换行符）
    const cleanCurrentVersion = currentVersion.trim();
    const cleanLatestVersion = latestVersion ? latestVersion.trim() : '';

    // 返回版本信息
    return {
        current: cleanCurrentVersion,
        latest: cleanLatestVersion,
        hasUpdate: !!cleanLatestVersion && parseInt(cleanLatestVersion) > parseInt(cleanCurrentVersion),
        currentFormatted: formatVersion(cleanCurrentVersion),
        latestFormatted: formatVersion(cleanLatestVersion)
    };
}

// 格式化版本号为可读形式 (yyyyMMddhhmm -> yyyy-MM-dd hh:mm)
function formatVersion(versionString) {
    // 检测版本字符串是否有效
    if (!versionString) {
        return '未知版本';
    }

    // 清理版本字符串（移除可能的空格或换行符）
    const cleanedString = versionString.trim();

    // 格式化标准12位版本号
    if (cleanedString.length === 12) {
        const year = cleanedString.substring(0, 4);
        const month = cleanedString.substring(4, 6);
        const day = cleanedString.substring(6, 8);
        const hour = cleanedString.substring(8, 10);
        const minute = cleanedString.substring(10, 12);

        return `${year}-${month}-${day} ${hour}:${minute}`;
    }

    return cleanedString;
}

// 添加版本信息到页脚
function addVersionInfoToFooter() {
    checkForUpdates().then(result => {
        // 创建版本信息元素
        const versionElement = document.createElement('p');
        versionElement.className = 'text-gray-500 text-sm mt-1 text-center md:text-left';

        // 添加当前版本信息
        versionElement.innerHTML = `版本: ${result.currentFormatted}`;

        // 如果有更新，添加更新提示
        if (result.hasUpdate) {
            versionElement.innerHTML += ` <span class="inline-flex items-center bg-red-600 text-white text-xs px-2 py-0.5 rounded-md ml-1 cursor-pointer animate-pulse font-medium">
                <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
                发现新版
            </span>`;

            setTimeout(() => {
                const updateBtn = versionElement.querySelector('span');
                if (updateBtn) {
                    updateBtn.addEventListener('click', () => {
                        window.open(VERSION_CONFIG.REPO_URL, '_blank');
                    });
                }
            }, 100);
        } else if (result.latest) {
            // 已确认是最新版本
            versionElement.innerHTML = `版本: ${result.currentFormatted} <span class="text-green-500">(最新版本)</span>`;
        }

        // 显示版本元素
        displayVersionElement(versionElement);
    }).catch(error => {
        // 版本检测失败时保持静默：只写控制台，不在页面上显示错误提示
        console.warn('版本检测已跳过:', error.message);
    });
}

// 在页脚显示版本元素的辅助函数
function displayVersionElement(element) {
    // 获取页脚元素
    const footerElement = document.querySelector('.footer p.text-gray-500.text-sm');
    if (footerElement) {
        // 在原版权信息后插入版本信息
        footerElement.insertAdjacentElement('afterend', element);
    } else {
        // 如果找不到页脚元素，尝试在页脚区域最后添加
        const footer = document.querySelector('.footer .container');
        if (footer) {
            footer.querySelector('div').appendChild(element);
        }
    }
}

// 页面加载完成后添加版本信息
document.addEventListener('DOMContentLoaded', addVersionInfoToFooter);

// 供 node:test 消费的纯数据导出（浏览器端无 module，此块被忽略）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { VERSION_LATEST_CANDIDATES, fetchLatestVersion, isValidVersionText, VERSION_CONFIG };
}
