const selectedAPIs = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
const customAPIs = JSON.parse(localStorage.getItem('customAPIs') || '[]'); // 存储自定义API列表

// 改进返回功能
function goBack(event) {
    // 防止默认链接行为
    if (event) event.preventDefault();
    
    // 1. 优先检查URL参数中的returnUrl
    const urlParams = new URLSearchParams(window.location.search);
    const returnUrl = urlParams.get('returnUrl');
    
    if (returnUrl) {
        // 如果URL中有returnUrl参数，优先使用
        window.location.href = decodeURIComponent(returnUrl);
        return;
    }
    
    // 2. 检查localStorage中保存的lastPageUrl
    const lastPageUrl = localStorage.getItem('lastPageUrl');
    if (lastPageUrl && lastPageUrl !== window.location.href) {
        window.location.href = lastPageUrl;
        return;
    }
    
    // 3. 检查是否是从搜索页面进入的播放器
    const referrer = document.referrer;
    
    // 检查 referrer 是否包含搜索参数
    if (referrer && (referrer.includes('/s=') || referrer.includes('?s='))) {
        // 如果是从搜索页面来的，返回到搜索页面
        window.location.href = referrer;
        return;
    }
    
    // 4. 如果是在iframe中打开的，尝试关闭iframe
    if (window.self !== window.top) {
        try {
            // 尝试调用父窗口的关闭播放器函数
            window.parent.closeVideoPlayer && window.parent.closeVideoPlayer();
            return;
        } catch (e) {
            console.error('调用父窗口closeVideoPlayer失败:', e);
        }
    }
    
    // 5. 无法确定上一页，则返回首页
    if (!referrer || referrer === '') {
        window.location.href = '/';
        return;
    }
    
    // 6. 以上都不满足，使用默认行为：返回上一页
    window.history.back();
}

// 页面加载时保存当前URL到localStorage，作为返回目标
window.addEventListener('load', function () {
    // 保存前一页面URL
    if (document.referrer && document.referrer !== window.location.href) {
        localStorage.setItem('lastPageUrl', document.referrer);
    }

    // 提取当前URL中的重要参数，以便在需要时能够恢复当前页面
    const urlParams = new URLSearchParams(window.location.search);
    const videoId = urlParams.get('id');
    const sourceCode = urlParams.get('source');

    if (videoId && sourceCode) {
        // 保存当前播放状态，以便其他页面可以返回
        localStorage.setItem('currentPlayingId', videoId);
        localStorage.setItem('currentPlayingSource', sourceCode);
    }
});


// =================================
// ============== PLAYER ==========
// =================================
// 全局变量
let currentVideoTitle = '';
let currentEpisodeIndex = 0;
let art = null; // 用于 ArtPlayer 实例
let currentHls = null; // 跟踪当前HLS实例
let currentEpisodes = [];
let episodesReversed = false;
let autoplayEnabled = true; // 默认开启自动连播
let videoHasEnded = false; // 跟踪视频是否已经自然结束
let userClickedPosition = null; // 记录用户点击的位置
let shortcutHintTimeout = null; // 用于控制快捷键提示显示时间
let adFilteringEnabled = true; // 默认开启广告过滤
let progressSaveInterval = null; // 定期保存进度的计时器
let currentVideoUrl = ''; // 记录当前实际的视频URL
let pendingSeekPosition = 0; // 换源后待恢复的播放位置（秒）
// 播放偏好（音量 / 静音 / 倍速）：跨影片、跨集数沿用，与按集保存的进度分开存
const PLAYBACK_PREFS_KEY = 'playerPlaybackPrefs';
let playbackPrefsSaveTimer = null;
// 移动端手势状态
let cancelLongPressSpeed = null; // 由 setupLongPressSpeedControl 注入，手势层占用触摸时取消长按
let lastTouchGestureAt = 0; // 最近一次触摸手势时间，用于屏蔽随后浏览器补发的 dblclick
let playerBrightness = 1; // 画面亮度（1 = 原始亮度），用视频滤镜实现
let temporarySpeedBoost = false; // 长按三倍速的临时倍速，不能被记成用户的倍速偏好
// 记住「上次成功播放」的来源：{ [视频标题]: { source, vodId, ts } }
const LAST_GOOD_SOURCE_KEY = 'lastGoodPlaybackSource';
const LAST_GOOD_SOURCE_MAX = 50;
// 自动换源状态：一次播放尝试内最多自动切换 MAX_AUTO_FALLBACK 次，避免来回跳
const MAX_AUTO_FALLBACK = 2;
let autoFallbackAttempts = 0;
let autoFallbackInProgress = false;
let autoFallbackTried = [];
// 每次重建播放器自增：旧的播放实例发出的延迟回调据此丢弃，避免换源后又被上一次的错误拖走
let playbackGeneration = 0;
const isWebkit = (typeof window.webkitConvertPointFromNodeToPage === 'function')
Artplayer.FULLSCREEN_WEB_IN_BODY = true;

// 页面加载
document.addEventListener('DOMContentLoaded', function () {
    // 先检查用户是否已通过密码验证
    if (!isPasswordVerified()) {
        // 隐藏加载提示
        document.getElementById('player-loading').style.display = 'none';
        return;
    }

    initializePageContent();
});

// 监听密码验证成功事件
document.addEventListener('passwordVerified', () => {
    document.getElementById('player-loading').style.display = 'block';

    initializePageContent();
});

// 初始化页面内容
function initializePageContent() {

    // 解析URL参数
    const urlParams = new URLSearchParams(window.location.search);
    let videoUrl = urlParams.get('url');
    const title = urlParams.get('title');
    const sourceCode = urlParams.get('source');
    let index = parseInt(urlParams.get('index') || '0');
    const episodesList = urlParams.get('episodes'); // 从URL获取集数信息
    const savedPosition = parseInt(urlParams.get('position') || '0'); // 获取保存的播放位置
    // 解决历史记录问题：检查URL是否是player.html开头的链接
    // 如果是，说明这是历史记录重定向，需要解析真实的视频URL
    if (videoUrl && videoUrl.includes('player.html')) {
        try {
            // 尝试从嵌套URL中提取真实的视频链接
            const nestedUrlParams = new URLSearchParams(videoUrl.split('?')[1]);
            // 从嵌套参数中获取真实视频URL
            const nestedVideoUrl = nestedUrlParams.get('url');
            // 检查嵌套URL是否包含播放位置信息
            const nestedPosition = nestedUrlParams.get('position');
            const nestedIndex = nestedUrlParams.get('index');
            const nestedTitle = nestedUrlParams.get('title');

            if (nestedVideoUrl) {
                videoUrl = nestedVideoUrl;

                // 更新当前URL参数
                const url = new URL(window.location.href);
                if (!urlParams.has('position') && nestedPosition) {
                    url.searchParams.set('position', nestedPosition);
                }
                if (!urlParams.has('index') && nestedIndex) {
                    url.searchParams.set('index', nestedIndex);
                }
                if (!urlParams.has('title') && nestedTitle) {
                    url.searchParams.set('title', nestedTitle);
                }
                // 替换当前URL
                window.history.replaceState({}, '', url);
            } else {
                showError('历史记录链接无效，请返回首页重新访问', { retry: false, sub: '链接里的视频地址已丢失，回首页重新搜索即可' });
            }
        } catch (e) {
        }
    }

    // 保存当前视频URL
    currentVideoUrl = videoUrl || '';

    // 从localStorage获取数据
    currentVideoTitle = title || localStorage.getItem('currentVideoTitle') || '未知视频';
    currentEpisodeIndex = index;

    // 设置自动连播开关状态
    autoplayEnabled = localStorage.getItem('autoplayEnabled') !== 'false'; // 默认为true
    document.getElementById('autoplayToggle').checked = autoplayEnabled;

    // 获取广告过滤设置
    adFilteringEnabled = localStorage.getItem(PLAYER_CONFIG.adFilteringStorage) !== 'false'; // 默认为true

    // 监听自动连播开关变化
    document.getElementById('autoplayToggle').addEventListener('change', function (e) {
        autoplayEnabled = e.target.checked;
        localStorage.setItem('autoplayEnabled', autoplayEnabled);
        // 正在倒计时时关掉开关，立即收起倒计时
        if (!autoplayEnabled) {
            hideNextEpisodeCountdown();
        }
    });

    // 倒计时面板的「立即播放 / 取消」
    setupNextEpisodeCountdownActions();

    // 优先使用URL传递的集数信息，否则从localStorage获取
    try {
        if (episodesList) {
            // 如果URL中有集数数据，优先使用它
            currentEpisodes = JSON.parse(decodeURIComponent(episodesList));

        } else {
            // 否则从localStorage获取
            currentEpisodes = JSON.parse(localStorage.getItem('currentEpisodes') || '[]');

        }

        // 检查集数索引是否有效，如果无效则调整为0
        if (index < 0 || (currentEpisodes.length > 0 && index >= currentEpisodes.length)) {
            // 如果索引太大，则使用最大有效索引
            if (index >= currentEpisodes.length && currentEpisodes.length > 0) {
                index = currentEpisodes.length - 1;
            } else {
                index = 0;
            }

            // 更新URL以反映修正后的索引
            const newUrl = new URL(window.location.href);
            newUrl.searchParams.set('index', index);
            window.history.replaceState({}, '', newUrl);
        }

        // 更新当前索引为验证过的值
        currentEpisodeIndex = index;

        episodesReversed = localStorage.getItem('episodesReversed') === 'true';
    } catch (e) {
        currentEpisodes = [];
        currentEpisodeIndex = 0;
        episodesReversed = false;
    }

    // 设置页面标题
    document.title = currentVideoTitle + ' - LibreTV播放器';
    document.getElementById('videoTitle').textContent = currentVideoTitle;

    // 初始化播放器
    if (videoUrl) {
        initPlayer(videoUrl);
    } else {
        showError('无效的视频链接', { retry: false, sub: '请返回首页重新选择要播放的影片' });
    }

    // 渲染源信息
    renderResourceInfoBar();

    // 更新集数信息
    updateEpisodeInfo();

    // 渲染集数列表
    renderEpisodes();

    // 更新按钮状态
    updateButtonStates();

    // 更新排序按钮状态
    updateOrderButton();

    // 添加对进度条的监听，确保点击准确跳转
    setTimeout(() => {
        setupProgressBarPreciseClicks();
    }, 1000);

    // 添加键盘快捷键事件监听
    document.addEventListener('keydown', handleKeyboardShortcuts);

    // 添加页面离开事件监听，保存播放位置
    window.addEventListener('beforeunload', saveCurrentProgress);

    // 新增：页面隐藏（切后台/切标签）时也保存
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') {
            saveCurrentProgress();
        }
    });

    // 视频暂停时也保存
    const waitForVideo = setInterval(() => {
        if (art && art.video) {
            art.video.addEventListener('pause', saveCurrentProgress);

            // 新增：播放进度变化时节流保存
            let lastSave = 0;
            art.video.addEventListener('timeupdate', function() {
                const now = Date.now();
                if (now - lastSave > 5000) { // 每5秒最多保存一次
                    saveCurrentProgress();
                    lastSave = now;
                }
            });

            clearInterval(waitForVideo);
        }
    }, 200);
}

// 处理键盘快捷键
function handleKeyboardShortcuts(e) {
    // 忽略输入框中的按键事件
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    // 带 Ctrl / Cmd 的组合是浏览器快捷键（Ctrl+F、Cmd+← 等），不拦截
    if (e.ctrlKey || e.metaKey) return;

    // Alt + 左箭头 = 上一集
    if (e.altKey && e.key === 'ArrowLeft') {
        if (currentEpisodeIndex > 0) {
            playPreviousEpisode();
            showShortcutHint('上一集', 'left');
            e.preventDefault();
        }
    }

    // Alt + 右箭头 = 下一集
    if (e.altKey && e.key === 'ArrowRight') {
        if (currentEpisodeIndex < currentEpisodes.length - 1) {
            playNextEpisode();
            showShortcutHint('下一集', 'right');
            e.preventDefault();
        }
    }

    // 左箭头 = 快退
    if (!e.altKey && e.key === 'ArrowLeft') {
        if (art && art.currentTime > 5) {
            art.currentTime = Math.max(0, art.currentTime - 5);
            showShortcutHint('快退', 'left');
            e.preventDefault();
        }
    }

    // 右箭头 = 快进
    if (!e.altKey && e.key === 'ArrowRight') {
        if (art && art.currentTime < art.duration - 5) {
            // 末尾留 1s，避免误触直接触发 ended
            art.currentTime = Math.min(art.duration - 1, art.currentTime + 5);
            showShortcutHint('快进', 'right');
            e.preventDefault();
        }
    }

    // 上箭头 = 音量+
    if (e.key === 'ArrowUp') {
        if (art && art.volume < 1) {
            // 静音状态下调音量等于「取消静音」，否则按了没有声音反馈
            if (art.muted) art.muted = false;
            art.volume = Math.min(1, art.volume + 0.1);
            showShortcutHint('音量+', 'up');
            e.preventDefault();
        }
    }

    // 下箭头 = 音量-
    if (e.key === 'ArrowDown') {
        if (art && art.volume > 0) {
            art.volume = Math.max(0, art.volume - 0.1);
            showShortcutHint('音量-', 'down');
            e.preventDefault();
        }
    }

    // 空格 = 播放/暂停
    if (e.key === ' ') {
        if (art) {
            art.toggle();
            showShortcutHint('播放/暂停', 'play');
            e.preventDefault();
        }
    }

    // f 键 = 切换全屏
    if (e.key === 'f' || e.key === 'F') {
        if (art) {
            art.fullscreen = !art.fullscreen;
            showShortcutHint('切换全屏', 'fullscreen');
            e.preventDefault();
        }
    }

    // m 键 = 静音 / 取消静音
    if (e.key === 'm' || e.key === 'M') {
        if (art) {
            art.muted = !art.muted;
            showShortcutHint(art.muted ? '已静音' : '取消静音', art.muted ? 'down' : 'up');
            e.preventDefault();
        }
    }
}

// 显示快捷键提示
function showShortcutHint(text, direction) {
    const hintElement = document.getElementById('shortcutHint');
    const textElement = document.getElementById('shortcutText');
    const iconElement = document.getElementById('shortcutIcon');

    // 清除之前的超时
    if (shortcutHintTimeout) {
        clearTimeout(shortcutHintTimeout);
    }

    // 设置文本和图标方向
    textElement.textContent = text;

    if (direction === 'left') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"></path>';
    } else if (direction === 'right') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>';
    }  else if (direction === 'up') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"></path>';
    } else if (direction === 'down') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>';
    } else if (direction === 'fullscreen') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5"></path>';
    } else if (direction === 'play') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 3l14 9-14 9V3z"></path>';
    }

    // 显示提示
    hintElement.classList.add('show');

    // 两秒后隐藏
    shortcutHintTimeout = setTimeout(() => {
        hintElement.classList.remove('show');
    }, 2000);
}

// 播放链路是否走代理由 PLAYER_CONFIG.useProxy 控制（默认关闭）。
// 关闭时原样返回地址，播放行为与改造前完全一致；开启时走 /proxy/ 并附加鉴权参数。
async function resolvePlaybackUrl(videoUrl) {
    if (!PLAYER_CONFIG.useProxy || !videoUrl) {
        return videoUrl;
    }
    if (videoUrl.startsWith(PROXY_URL)) {
        return videoUrl; // 已是代理地址，避免重复包裹
    }
    const proxyUrl = PROXY_URL + encodeURIComponent(videoUrl);
    try {
        return window.ProxyAuth?.addAuthToProxyUrl ? await window.ProxyAuth.addAuthToProxyUrl(proxyUrl) : proxyUrl;
    } catch (e) {
        console.error('播放代理地址生成失败，回退直连:', e);
        return videoUrl;
    }
}

// 读取播放偏好；脏数据/越界值一律忽略，回落到默认值。
// 音量不在这里存：Artplayer 自带 artplayer_settings 记忆音量，避免重复实现。
function getPlaybackPrefs() {
    let prefs = {};
    try {
        prefs = JSON.parse(localStorage.getItem(PLAYBACK_PREFS_KEY) || '{}') || {};
    } catch (e) {
        prefs = {};
    }
    const playbackRate = Number(prefs.playbackRate);
    return {
        muted: prefs.muted === true,
        playbackRate: Number.isFinite(playbackRate) && playbackRate >= 0.5 && playbackRate <= 3 ? playbackRate : 1
    };
}

// 保存静音 / 倍速：音量拖拽与倍速切换都会连续触发事件，这里做一次合并写入
function savePlaybackPrefs(partial) {
    if (playbackPrefsSaveTimer) {
        clearTimeout(playbackPrefsSaveTimer);
    }
    playbackPrefsSaveTimer = setTimeout(() => {
        playbackPrefsSaveTimer = null;
        try {
            const merged = { ...getPlaybackPrefs(), ...partial };
            localStorage.setItem(PLAYBACK_PREFS_KEY, JSON.stringify(merged));
        } catch (e) {
        }
    }, 250);
}

// 播放器就绪后恢复最近一次的静音状态与倍速，并持续记录变化
function setupPlaybackPrefsPersistence(instance) {
    const video = instance.video;
    if (!video) return;

    const { muted, playbackRate } = getPlaybackPrefs();
    instance.muted = muted;
    // 倍速只能通过实例的 setter 设置（option 里的 playbackRate 是「是否显示倍速面板」）
    if (playbackRate !== 1) {
        instance.playbackRate = playbackRate;
    }

    const persist = () => {
        // 长按三倍速只是临时加速，不写入用户偏好
        if (temporarySpeedBoost) return;
        savePlaybackPrefs({
            muted: instance.muted,
            playbackRate: video.playbackRate
        });
    };
    video.addEventListener('volumechange', persist);
    video.addEventListener('ratechange', persist);
}

// 初始化播放器
async function initPlayer(videoUrl) {
    if (!videoUrl) {
        return
    }

    // 实际交给播放器的地址：开关关闭时与 videoUrl 完全相同
    const playbackUrl = await resolvePlaybackUrl(videoUrl);

    // 新的播放实例：旧实例的延迟回调（换源/看门狗）会因代次不匹配而被丢弃
    playbackGeneration++;
    const generation = playbackGeneration;

    // 销毁旧实例
    if (art) {
        art.destroy();
        art = null;
    }
    hideBuffering();
    hideNextEpisodeCountdown();

    // 配置HLS.js选项
    // 调优原则：先起播，再升档。起始清晰度交给 ABR（startLevel: -1），
    // 不再指定某个固定码率子流，避免一上来就拉最高清晰度的分片拖慢首屏。
    const hlsConfig = {
        debug: false,
        loader: adFilteringEnabled ? CustomHlsJsLoader : Hls.DefaultConfig.loader,
        enableWorker: true,
        lowLatencyMode: false,

        // --- 自适应码率（ABR） ---
        // -1 = 起始清晰度由 ABR 依据带宽估算自动决定；播放中继续按带宽升降档
        startLevel: -1,
        // 起步带宽估算保持保守，让首屏先出画面，再依靠 ABR 逐步升到高码率
        abrEwmaDefaultEstimate: 500000,
        abrBandWidthFactor: 0.9,
        abrBandWidthUpFactor: 0.7,
        abrMaxWithRealBitrate: true,

        // --- 起播与缓冲 ---
        // 首个分片提前预取，配合较短的起播缓冲换取更快的首帧
        startFragPrefetch: true,
        maxBufferLength: 24,
        maxMaxBufferLength: 60,
        maxBufferSize: 30 * 1000 * 1000,
        maxBufferHole: 0.5,
        // 回看缓冲从 90s 收到 30s，降低长视频的内存与解码压力（卡顿诱因之一）
        backBufferLength: 30,

        // --- 超时与重试 ---
        // 清单/子列表拉取失败要尽快暴露，交给上层换源，而不是长时间空等
        manifestLoadingTimeOut: 8000,
        manifestLoadingMaxRetry: 3,
        manifestLoadingRetryDelay: 500,
        levelLoadingTimeOut: 8000,
        levelLoadingMaxRetry: 3,
        levelLoadingRetryDelay: 500,
        fragLoadingTimeOut: 20000,
        fragLoadingMaxRetry: 6,
        fragLoadingMaxRetryTimeout: 32000,
        fragLoadingRetryDelay: 500,
        appendErrorMaxRetry: 5,

        stretchShortVideoTrack: true,
        liveSyncDurationCount: 3,
        liveDurationInfinity: false
    };

    // Create new ArtPlayer instance
    const playbackPrefs = getPlaybackPrefs();
    art = new Artplayer({
        container: '#player',
        url: playbackUrl,
        type: 'm3u8',
        title: videoTitle,
        volume: 0.8,
        isLive: false,
        muted: playbackPrefs.muted,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: true,
        screenshot: true,
        setting: true,
        loop: false,
        flip: false,
        playbackRate: true,
        aspectRatio: false,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: false,
        miniProgressBar: true,
        mutex: true,
        backdrop: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        hotkey: false,
        theme: '#23ade5',
        lang: navigator.language.toLowerCase(),
        moreVideoAttr: {
            crossOrigin: 'anonymous',
        },
        customType: {
            m3u8: function (video, url) {
                // 清理之前的HLS实例
                if (currentHls && currentHls.destroy) {
                    try {
                        currentHls.destroy();
                    } catch (e) {
                    }
                }

                // 创建新的HLS实例
                const hls = new Hls(hlsConfig);
                currentHls = hls;

                // 跟踪是否已经显示错误
                let errorDisplayed = false;
                // 跟踪是否有错误发生
                let errorCount = 0;
                // 跟踪视频是否开始播放
                let playbackStarted = false;
                // 跟踪视频是否出现bufferAppendError
                let bufferAppendErrorCount = 0;
                // 致命错误计数：用于区分「还能自愈」与「该换源了」
                let fatalNetworkErrors = 0;
                let fatalMediaErrors = 0;
                let fallbackScheduled = false;

                // 延迟触发自动换源：给 hls.js 一点自愈时间，期间恢复播放就放弃换源
                // allowDuringPlayback = true 用于「播放中途源失效」，恢复出进度也会放弃
                function scheduleSourceFallback(reason, delay = 4000, allowDuringPlayback = false) {
                    if (fallbackScheduled) {
                        return;
                    }
                    fallbackScheduled = true;
                    const timeAtSchedule = video.currentTime;
                    setTimeout(() => {
                        fallbackScheduled = false;
                        // 播放器已被重建（用户换源/自动换源）：这次错误属于旧实例，丢弃
                        if (generation !== playbackGeneration) {
                            return;
                        }
                        if (allowDuringPlayback) {
                            if (video.currentTime - timeAtSchedule > 1) {
                                return;
                            }
                        } else if (playbackStarted || video.currentTime > 1) {
                            return;
                        }
                        handlePlaybackFailure(reason);
                    }, delay);
                }

                // 监听视频播放事件
                video.addEventListener('playing', function () {
                    playbackStarted = true;
                    document.getElementById('player-loading').style.display = 'none';
                    document.getElementById('error').style.display = 'none';
                    // 成功出画面：清掉上一次失败留下的重试按钮
                    clearErrorActions();
                    // 真正播出画面后，把这个来源记为「上次成功来源」
                    rememberGoodSource(getCurrentSourceKey(), getCurrentVodId());
                });

                // 监听视频进度事件
                video.addEventListener('timeupdate', function () {
                    if (video.currentTime > 1) {
                        // 视频进度超过1秒，隐藏错误（如果存在）
                        document.getElementById('error').style.display = 'none';
                    }
                });

                hls.loadSource(url);
                hls.attachMedia(video);

                // enable airplay, from https://github.com/video-dev/hls.js/issues/5989
                // 检查是否已存在source元素，如果存在则更新，不存在则创建
                let sourceElement = video.querySelector('source');
                if (sourceElement) {
                    // 更新现有source元素的URL
                    sourceElement.src = playbackUrl;
                } else {
                    // 创建新的source元素
                    sourceElement = document.createElement('source');
                    sourceElement.src = playbackUrl;
                    video.appendChild(sourceElement);
                }
                video.disableRemotePlayback = false;

                hls.on(Hls.Events.MANIFEST_PARSED, function () {
                    video.play().catch(e => {
                    });
                });

                hls.on(Hls.Events.ERROR, function (event, data) {
                    // 增加错误计数
                    errorCount++;

                    // 处理bufferAppendError
                    if (data.details === 'bufferAppendError') {
                        bufferAppendErrorCount++;
                        // 如果视频已经开始播放，则忽略这个错误
                        if (playbackStarted) {
                            return;
                        }

                        // 如果出现多次bufferAppendError但视频未播放，尝试恢复
                        if (bufferAppendErrorCount >= 3) {
                            hls.recoverMediaError();
                        }
                    }

                    // 非致命错误交给 hls.js 自身的重试逻辑
                    if (!data.fatal) {
                        return;
                    }

                    // 致命错误：先就地重试一两次，仍失败则自动换源
                    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                        fatalNetworkErrors++;
                        if (!playbackStarted && fatalNetworkErrors <= 2) {
                            hls.startLoad();
                            // 自愈没有起色就换源（6s 后仍在原地则触发，恢复播放则自动放弃）
                            scheduleSourceFallback('网络错误', 6000);
                        } else if (!playbackStarted) {
                            scheduleSourceFallback('网络错误');
                        } else {
                            // 播放中途源失效：给 3s 自愈窗口，仍无进度就换源并接着当前进度播
                            scheduleSourceFallback('网络错误', 3000, true);
                        }
                    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                        fatalMediaErrors++;
                        if (!playbackStarted && fatalMediaErrors <= 2) {
                            hls.recoverMediaError();
                            scheduleSourceFallback('解码错误', 6000);
                        } else if (!playbackStarted) {
                            scheduleSourceFallback('解码错误');
                        } else {
                            scheduleSourceFallback('解码错误', 3000, true);
                        }
                    } else {
                        // 仅在多次恢复尝试后显示错误
                        if (errorCount > 3 && !errorDisplayed) {
                            errorDisplayed = true;
                            showError('视频加载失败，可能是格式不兼容或源不可用');
                        }
                        scheduleSourceFallback('播放错误', 3000, playbackStarted);
                    }
                });

                // 监听分段加载事件
                hls.on(Hls.Events.FRAG_LOADED, function () {
                    document.getElementById('player-loading').style.display = 'none';
                });

                // 监听级别加载事件
                hls.on(Hls.Events.LEVEL_LOADED, function () {
                    document.getElementById('player-loading').style.display = 'none';
                });
            }
        }
    });

    // artplayer 没有 'fullscreenWeb:enter', 'fullscreenWeb:exit' 等事件
    // 所以原控制栏隐藏代码并没有起作用
    // 实际起作用的是 artplayer 默认行为，它支持自动隐藏工具栏
    // 但有一个 bug： 在副屏全屏时，鼠标移出副屏后不会自动隐藏工具栏
    // 下面进一并重构和修复：
    const playerInstance = art;
    let hideTimer;

    // 隐藏控制栏
    function hideControls() {
        if (art && art.controls) {
            art.controls.show = false;
        }
    }

    // 重置计时器，计时器超时时间与 artplayer 保持一致
    function resetHideTimer() {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
            hideControls();
        }, Artplayer.CONTROL_HIDE_TIME);
    }

    // 处理鼠标离开浏览器窗口
    function handleMouseOut(e) {
        if (e && !e.relatedTarget) {
            resetHideTimer();
        }
    }

    // 全屏状态切换时注册/移除 mouseout 事件，监听鼠标移出屏幕事件
    // 从而对播放器状态栏进行隐藏倒计时
    function handleFullScreen(isFullScreen, isWeb) {
        if (isFullScreen) {
            document.addEventListener('mouseout', handleMouseOut);
        } else {
            document.removeEventListener('mouseout', handleMouseOut);
            // 退出全屏时清理计时器
            clearTimeout(hideTimer);
        }

        if (!isWeb) {
            if (window.screen.orientation && window.screen.orientation.lock) {
                window.screen.orientation.lock('landscape')
                    .then(() => {
                    })
                    .catch((error) => {
                    });
            }
        }
    }

    // 播放器加载完成后初始隐藏工具栏
    art.on('ready', () => {
        hideControls();
        // 恢复并持续记录音量 / 静音 / 倍速
        setupPlaybackPrefsPersistence(playerInstance);
        // 播放器重建后恢复手势调过的画面亮度
        applyPlayerBrightness(playerBrightness);
        // 播放中的缓冲提示
        setupBufferingIndicator(playerInstance);
    });

    // 全屏 Web 模式处理
    art.on('fullscreenWeb', function (isFullScreen) {
        handleFullScreen(isFullScreen, true);
    });

    // 全屏模式处理
    art.on('fullscreen', function (isFullScreen) {
        handleFullScreen(isFullScreen, false);
    });

    art.on('video:loadedmetadata', function() {
        document.getElementById('player-loading').style.display = 'none';
        videoHasEnded = false; // 视频加载时重置结束标志
        // 换源保留进度：优先级高于 URL / localStorage 中记录的进度
        const resumeFromSwitch = pendingSeekPosition;
        pendingSeekPosition = 0;
        // 优先使用URL传递的position参数
        const urlParams = new URLSearchParams(window.location.search);
        const savedPosition = parseInt(urlParams.get('position') || '0');

        if (resumeFromSwitch > 10 && resumeFromSwitch < art.duration - 2) {
            art.currentTime = resumeFromSwitch;
            showPositionRestoreHint(resumeFromSwitch);
        } else if (savedPosition > 10 && savedPosition < art.duration - 2) {
            // 如果URL中有有效的播放位置参数，直接使用它
            art.currentTime = savedPosition;
            showPositionRestoreHint(savedPosition);
        } else {
            // 否则尝试从本地存储恢复播放进度
            try {
                const progressKey = 'videoProgress_' + getVideoId();
                const progressStr = localStorage.getItem(progressKey);
                if (progressStr && art.duration > 0) {
                    const progress = JSON.parse(progressStr);
                    if (
                        progress &&
                        typeof progress.position === 'number' &&
                        progress.position > 10 &&
                        progress.position < art.duration - 2
                    ) {
                        art.currentTime = progress.position;
                        showPositionRestoreHint(progress.position);
                    }
                }
            } catch (e) {
            }
        }

        // 设置进度条点击监听
        setupProgressBarPreciseClicks();

        // 视频加载成功后，在稍微延迟后将其添加到观看历史
        setTimeout(saveToHistory, 3000);

        // 启动定期保存播放进度
        startProgressSaveInterval();
    })

    // 错误处理
    art.on('video:error', function (error) {
        // 如果正在切换视频，忽略错误
        if (window.isSwitchingVideo) {
            return;
        }

        // 隐藏所有加载指示器
        const loadingElements = document.querySelectorAll('#player-loading, .player-loading-container');
        loadingElements.forEach(el => {
            if (el) el.style.display = 'none';
        });

        // 还有候选来源时先自动换源，避免用户手动退出重选
        if (getFallbackCandidateKeys().length > 0 && autoFallbackAttempts < MAX_AUTO_FALLBACK) {
            showToast('播放出错，正在尝试其它来源...', 'warning');
            setTimeout(() => {
                if (generation === playbackGeneration) {
                    handlePlaybackFailure('播放器错误');
                }
            }, 1200);
            return;
        }

        // 按 MediaError.code 分级：2=网络，3=解码，4=格式/来源不支持
        const mediaErrorCode = art.video && art.video.error ? art.video.error.code : 0;
        const errorType = mediaErrorCode === 2 ? 'network' : (mediaErrorCode === 3 || mediaErrorCode === 4 ? 'decode' : 'unknown');
        console.error('播放器错误:', mediaErrorCode, error && error.message);
        showError(null, { type: errorType });
    });

    // 添加移动端长按三倍速播放功能
    setupLongPressSpeedControl();

    // 添加移动端双击快进/快退、上下滑调音量与亮度
    setupTouchGestures();

    // 视频播放结束事件
    art.on('video:ended', function () {
        videoHasEnded = true;

        clearVideoProgress();

        // 自动连播开启且确实有下一集：倒计时几秒后再切，期间可立即播放或取消
        if (autoplayEnabled && currentEpisodeIndex < currentEpisodes.length - 1) {
            startNextEpisodeCountdown();
        } else {
            art.fullscreen = false;
        }
    });

    // 用户重新播放当前视频（空格 / 点击 / 拖动进度条）时收起倒计时
    art.on('video:play', hideNextEpisodeCountdown);

    // 添加双击全屏支持（触摸双击由设置手势层处理，这里只处理鼠标）
    art.on('video:playing', () => {
        // 绑定双击事件到视频容器
        if (art.video && art.video.dataset.dblclickBound !== 'true') {
            art.video.dataset.dblclickBound = 'true';
            art.video.addEventListener('dblclick', () => {
                // 触摸双击刚处理过：避免同一次连点既快进又全屏
                if (Date.now() - lastTouchGestureAt < 800) return;
                art.fullscreen = !art.fullscreen;
                art.play();
            });
        }
    });

    // 10秒后如果仍在加载，但不立即显示错误
    setTimeout(function () {
        // 如果视频已经播放开始，则不显示错误
        if (art && art.video && art.video.currentTime > 0) {
            return;
        }

        const loadingElement = document.getElementById('player-loading');
        if (loadingElement && loadingElement.style.display !== 'none') {
            loadingElement.innerHTML = `
                <div class="loading-spinner"></div>
                <div>视频加载时间较长，请耐心等待...</div>
                <div style="font-size: 12px; color: #aaa; margin-top: 10px;">如长时间无响应，请尝试其他视频源</div>
            `;
        }
    }, 10000);

    // 首屏看门狗：20s 还没出画面就认为该源不可用，自动换源
    setTimeout(function () {
        if (generation !== playbackGeneration) {
            return;
        }
        if (window.isSwitchingVideo || !art || !art.video) {
            return;
        }
        // 已经有画面，或已经缓冲到数据（可能只是自动播放被浏览器拦截），都不算失败
        if (art.video.currentTime > 0) {
            return;
        }
        if (art.video.buffered.length > 0 && art.video.buffered.end(0) > 1) {
            return;
        }
        handlePlaybackFailure('首屏加载超时');
    }, 20000);
}

// 自定义M3U8 Loader用于过滤广告
class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
    constructor(config) {
        super(config);
        const load = this.load.bind(this);
        this.load = function (context, config, callbacks) {
            // 拦截manifest和level请求
            if (context.type === 'manifest' || context.type === 'level') {
                const onSuccess = callbacks.onSuccess;
                callbacks.onSuccess = function (response, stats, context) {
                    // 如果是m3u8文件，处理内容以移除广告分段
                    if (response.data && typeof response.data === 'string') {
                        // 过滤掉广告段 - 实现更精确的广告过滤逻辑
                        response.data = filterAdsFromM3U8(response.data, true);
                    }
                    return onSuccess(response, stats, context);
                };
            }
            // 执行原始load方法
            load(context, config, callbacks);
        };
    }
}

// 过滤可疑的广告内容
function filterAdsFromM3U8(m3u8Content, strictMode = false) {
    if (!m3u8Content) return '';

    // 按行分割M3U8内容
    const lines = m3u8Content.split('\n');
    const filteredLines = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // 只过滤#EXT-X-DISCONTINUITY标识
        if (!line.includes('#EXT-X-DISCONTINUITY')) {
            filteredLines.push(line);
        }
    }

    return filteredLines.join('\n');
}


// 分级错误文案：不同失败原因给出不同指引，而不是统一一句「加载失败」
const PLAYBACK_ERROR_TEXT = {
    network: { message: '网络连接失败，拉不到视频数据', sub: '多为网络波动或来源暂时不可用，可重试或换源' },
    timeout: { message: '加载超时，来源响应太慢', sub: '稍后重试当前源，或换一个更快的来源' },
    decode: { message: '视频解码失败，当前格式可能不受支持', sub: '可换源重试，或换用其它浏览器' },
    nosource: { message: '当前来源没有可播放的地址', sub: '请换源后重试' },
    unknown: { message: '视频加载失败', sub: '请尝试其他视频源或稍后重试' }
};

// 错误层的操作按钮统一带这个 class，重新展示错误时先清掉旧的，避免按钮堆叠
function clearErrorActions() {
    const errorEl = document.getElementById('error');
    if (!errorEl) return;
    errorEl.querySelectorAll('.error-action-btn').forEach((btn) => btn.remove());
}

// 重试当前来源：保留播放位置重建播放器（不刷新页面、不换源）
function retryCurrentPlayback() {
    if (!currentVideoUrl) return;
    const position = getCurrentPlaybackPosition();
    const errorEl = document.getElementById('error');
    if (errorEl) errorEl.style.display = 'none';
    clearErrorActions();
    // 手动重试视为一次新的播放尝试，清空自动换源的「已试过」记录
    resetPlaybackRecovery();
    pendingSeekPosition = position;
    showPlayerLoading('正在重试当前来源...');
    initPlayer(currentVideoUrl);
}

// 显示错误
// message 可直接给文案；也可只给 options.type，由分级文案表决定标题与副标题
function showError(message, options = {}) {
    // 在视频已经播放的情况下不显示错误
    if (art && art.video && art.video.currentTime > 1) {
        return;
    }
    const preset = options.type ? PLAYBACK_ERROR_TEXT[options.type] : null;
    const loadingEl = document.getElementById('player-loading');
    if (loadingEl) loadingEl.style.display = 'none';
    hideBuffering();
    const errorEl = document.getElementById('error');
    if (errorEl) errorEl.style.display = 'flex';
    const errorMsgEl = document.getElementById('error-message');
    if (errorMsgEl) errorMsgEl.textContent = message || (preset && preset.message) || PLAYBACK_ERROR_TEXT.unknown.message;
    const errorSubEl = errorEl && errorEl.querySelector('.error-message-sub');
    if (errorSubEl) {
        errorSubEl.textContent = options.sub || (preset && preset.sub) || PLAYBACK_ERROR_TEXT.unknown.sub;
    }

    clearErrorActions();
    // 默认给「重试当前源」，调用方可以用 retry: false 关掉（例如链接本身无效）
    if (options.retry !== false) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.textContent = '重试当前源';
        retryBtn.className = 'error-action-btn mt-2 px-4 py-2 bg-[#222] hover:bg-[#333] border border-[#333] text-white rounded-lg transition-colors';
        retryBtn.onclick = retryCurrentPlayback;
        errorEl.appendChild(retryBtn);
    }
}

// 更新集数信息
function updateEpisodeInfo() {
    if (currentEpisodes.length > 0) {
        document.getElementById('episodeInfo').textContent = `第 ${currentEpisodeIndex + 1}/${currentEpisodes.length} 集`;
    } else {
        document.getElementById('episodeInfo').textContent = '无集数信息';
    }
}

// 更新按钮状态
function updateButtonStates() {
    const prevButton = document.getElementById('prevButton');
    const nextButton = document.getElementById('nextButton');

    // 处理上一集按钮
    if (currentEpisodeIndex > 0) {
        prevButton.classList.remove('bg-gray-700', 'cursor-not-allowed');
        prevButton.classList.add('bg-[#222]', 'hover:bg-[#333]');
        prevButton.removeAttribute('disabled');
    } else {
        prevButton.classList.add('bg-gray-700', 'cursor-not-allowed');
        prevButton.classList.remove('bg-[#222]', 'hover:bg-[#333]');
        prevButton.setAttribute('disabled', '');
    }

    // 处理下一集按钮
    if (currentEpisodeIndex < currentEpisodes.length - 1) {
        nextButton.classList.remove('bg-gray-700', 'cursor-not-allowed');
        nextButton.classList.add('bg-[#222]', 'hover:bg-[#333]');
        nextButton.removeAttribute('disabled');
    } else {
        nextButton.classList.add('bg-gray-700', 'cursor-not-allowed');
        nextButton.classList.remove('bg-[#222]', 'hover:bg-[#333]');
        nextButton.setAttribute('disabled', '');
    }
}

// 渲染集数按钮
function renderEpisodes() {
    const episodesList = document.getElementById('episodesList');
    if (!episodesList) return;

    if (!currentEpisodes || currentEpisodes.length === 0) {
        episodesList.innerHTML = '<div class="col-span-full text-center text-gray-400 py-8">没有可用的集数</div>';
        return;
    }

    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    let html = '';

    episodes.forEach((episode, index) => {
        // 根据倒序状态计算真实的剧集索引
        const realIndex = episodesReversed ? currentEpisodes.length - 1 - index : index;
        const isActive = realIndex === currentEpisodeIndex;

        html += `
            <button id="episode-${realIndex}" 
                    onclick="playEpisode(${realIndex})" 
                    class="px-4 py-2 ${isActive ? 'episode-active' : '!bg-[#222] hover:!bg-[#333] hover:!shadow-none'} !border ${isActive ? '!border-blue-500' : '!border-[#333]'} rounded-lg transition-colors text-center episode-btn">
                ${realIndex + 1}
            </button>
        `;
    });

    episodesList.innerHTML = html;
}

// 播放指定集数
async function playEpisode(index) {
    // 确保index在有效范围内
    if (index < 0 || index >= currentEpisodes.length) {
        return;
    }

    // 保存当前播放进度（如果正在播放）
    if (art && art.video && !art.video.paused && !videoHasEnded) {
        saveCurrentProgress();
    }

    // 清除进度保存计时器
    if (progressSaveInterval) {
        clearInterval(progressSaveInterval);
        progressSaveInterval = null;
    }

    // 切集时收起「下一集倒计时」（上一集结束后可能正显示着）
    hideNextEpisodeCountdown();

    // 首先隐藏之前可能显示的错误
    document.getElementById('error').style.display = 'none';
    // 显示加载指示器
    document.getElementById('player-loading').style.display = 'flex';
    document.getElementById('player-loading').innerHTML = `
        <div class="loading-spinner"></div>
        <div>正在加载视频...</div>
    `;

    // 获取 sourceCode
    const urlParams2 = new URLSearchParams(window.location.search);
    const sourceCode = urlParams2.get('source_code');

    // 准备切换剧集的URL
    const url = currentEpisodes[index];

    // 更新当前剧集索引
    currentEpisodeIndex = index;
    currentVideoUrl = url;
    videoHasEnded = false; // 重置视频结束标志
    pendingSeekPosition = 0; // 换集不沿用换源时的待恢复进度
    resetPlaybackRecovery(); // 换集属于新的播放尝试

    clearVideoProgress();

    // 更新URL参数（不刷新页面）
    const currentUrl = new URL(window.location.href);
    currentUrl.searchParams.set('index', index);
    currentUrl.searchParams.set('url', url);
    currentUrl.searchParams.delete('position');
    window.history.replaceState({}, '', currentUrl.toString());

    if (isWebkit) {
        initPlayer(url);
    } else {
        art.switch = await resolvePlaybackUrl(url);
    }

    // 更新UI
    updateEpisodeInfo();
    updateButtonStates();
    renderEpisodes();

    // 重置用户点击位置记录
    userClickedPosition = null;

    // 三秒后保存到历史记录
    setTimeout(() => saveToHistory(), 3000);
}

// 播放上一集
function playPreviousEpisode() {
    if (currentEpisodeIndex > 0) {
        playEpisode(currentEpisodeIndex - 1);
    }
}

// 播放下一集
function playNextEpisode() {
    if (currentEpisodeIndex < currentEpisodes.length - 1) {
        playEpisode(currentEpisodeIndex + 1);
    }
}

// =================================
// ========= 下一集倒计时 ==========
// =================================
const AUTOPLAY_COUNTDOWN_SECONDS = 5;
let nextEpisodeCountdownTimer = null;

// 收起倒计时（切集 / 换源 / 用户重新播放时都要收）
function hideNextEpisodeCountdown() {
    if (nextEpisodeCountdownTimer) {
        clearInterval(nextEpisodeCountdownTimer);
        nextEpisodeCountdownTimer = null;
    }
    const panel = document.getElementById('nextEpisodeCountdown');
    if (panel) panel.classList.add('hidden');
}

// 播完一集后展示倒计时，到点仍未取消才切下一集（自动连播关闭时不会走到这里）
function startNextEpisodeCountdown() {
    const panel = document.getElementById('nextEpisodeCountdown');
    if (!panel) return;

    const titleEl = document.getElementById('countdownTitle');
    const secondsEl = document.getElementById('countdownSeconds');
    // 索引从 0 开始，下一集序号 = 当前索引 + 2
    if (titleEl) titleEl.textContent = `即将播放第 ${currentEpisodeIndex + 2} 集`;
    let remaining = AUTOPLAY_COUNTDOWN_SECONDS;
    if (secondsEl) secondsEl.textContent = String(remaining);
    panel.classList.remove('hidden');

    if (nextEpisodeCountdownTimer) {
        clearInterval(nextEpisodeCountdownTimer);
    }
    nextEpisodeCountdownTimer = setInterval(() => {
        remaining--;
        if (secondsEl) secondsEl.textContent = String(Math.max(0, remaining));
        if (remaining <= 0) {
            hideNextEpisodeCountdown();
            videoHasEnded = false;
            playNextEpisode();
        }
    }, 1000);
}

// 倒计时面板按钮：立即播放 / 取消本次连播（自动连播开关状态保持不变）
function setupNextEpisodeCountdownActions() {
    const playNowBtn = document.getElementById('countdownPlayNow');
    const cancelBtn = document.getElementById('countdownCancel');
    if (playNowBtn && playNowBtn.dataset.bound !== 'true') {
        playNowBtn.dataset.bound = 'true';
        playNowBtn.addEventListener('click', function () {
            hideNextEpisodeCountdown();
            videoHasEnded = false;
            playNextEpisode();
        });
    }
    if (cancelBtn && cancelBtn.dataset.bound !== 'true') {
        cancelBtn.dataset.bound = 'true';
        cancelBtn.addEventListener('click', function () {
            hideNextEpisodeCountdown();
            showToast('已取消本次自动播放', 'info');
        });
    }
}

// 复制播放链接
function copyLinks() {
    // 尝试从URL中获取参数
    const urlParams = new URLSearchParams(window.location.search);
    const linkUrl = urlParams.get('url') || '';
    if (linkUrl !== '') {
        navigator.clipboard.writeText(linkUrl).then(() => {
            showToast('播放链接已复制', 'success');
        }).catch(err => {
            showToast('复制失败，请检查浏览器权限', 'error');
        });
    }
}

// 切换集数排序
function toggleEpisodeOrder() {
    episodesReversed = !episodesReversed;

    // 保存到localStorage
    localStorage.setItem('episodesReversed', episodesReversed);

    // 重新渲染集数列表
    renderEpisodes();

    // 更新排序按钮
    updateOrderButton();
}

// 更新排序按钮状态
function updateOrderButton() {
    const orderText = document.getElementById('orderText');
    const orderIcon = document.getElementById('orderIcon');

    if (orderText && orderIcon) {
        orderText.textContent = episodesReversed ? '正序排列' : '倒序排列';
        orderIcon.style.transform = episodesReversed ? 'rotate(180deg)' : '';
    }
}

// 设置进度条准确点击处理
function setupProgressBarPreciseClicks() {
    // 查找DPlayer的进度条元素
    const progressBar = document.querySelector('.dplayer-bar-wrap');
    if (!progressBar || !art || !art.video) return;

    // 移除可能存在的旧事件监听器
    progressBar.removeEventListener('mousedown', handleProgressBarClick);

    // 添加新的事件监听器
    progressBar.addEventListener('mousedown', handleProgressBarClick);

    // 在移动端也添加触摸事件支持
    progressBar.removeEventListener('touchstart', handleProgressBarTouch);
    progressBar.addEventListener('touchstart', handleProgressBarTouch);

    // 处理进度条点击
    function handleProgressBarClick(e) {
        if (!art || !art.video) return;

        // 计算点击位置相对于进度条的比例
        const rect = e.currentTarget.getBoundingClientRect();
        const percentage = (e.clientX - rect.left) / rect.width;

        // 计算点击位置对应的视频时间
        const duration = art.video.duration;
        let clickTime = percentage * duration;

        // 处理视频接近结尾的情况
        if (duration - clickTime < 1) {
            // 如果点击位置非常接近结尾，稍微往前移一点
            clickTime = Math.min(clickTime, duration - 1.5);

        }

        // 记录用户点击的位置
        userClickedPosition = clickTime;

        // 阻止默认事件传播，避免DPlayer内部逻辑将视频跳至末尾
        e.stopPropagation();

        // 直接设置视频时间
        art.seek(clickTime);
    }

    // 处理移动端触摸事件
    function handleProgressBarTouch(e) {
        if (!art || !art.video || !e.touches[0]) return;

        const touch = e.touches[0];
        const rect = e.currentTarget.getBoundingClientRect();
        const percentage = (touch.clientX - rect.left) / rect.width;

        const duration = art.video.duration;
        let clickTime = percentage * duration;

        // 处理视频接近结尾的情况
        if (duration - clickTime < 1) {
            clickTime = Math.min(clickTime, duration - 1.5);
        }

        // 记录用户点击的位置
        userClickedPosition = clickTime;

        e.stopPropagation();
        art.seek(clickTime);
    }
}

// 在播放器初始化后添加视频到历史记录
function saveToHistory() {
    // 确保 currentEpisodes 非空且有当前视频URL
    if (!currentEpisodes || currentEpisodes.length === 0 || !currentVideoUrl) {
        return;
    }

    // 尝试从URL中获取参数
    const urlParams = new URLSearchParams(window.location.search);
    const sourceName = urlParams.get('source') || '';
    const sourceCode = urlParams.get('source') || '';
    const id_from_params = urlParams.get('id'); // Get video ID from player URL (passed as 'id')

    // 获取当前播放进度
    let currentPosition = 0;
    let videoDuration = 0;

    if (art && art.video) {
        currentPosition = art.video.currentTime;
        videoDuration = art.video.duration;
    }

    // Define a show identifier: Prioritize sourceName_id, fallback to first episode URL or current video URL
    let show_identifier_for_video_info;
    if (sourceName && id_from_params) {
        show_identifier_for_video_info = `${sourceName}_${id_from_params}`;
    } else {
        show_identifier_for_video_info = (currentEpisodes && currentEpisodes.length > 0) ? currentEpisodes[0] : currentVideoUrl;
    }

    // 构建要保存的视频信息对象
    const videoInfo = {
        title: currentVideoTitle,
        directVideoUrl: currentVideoUrl, // Current episode's direct URL
        url: `player.html?url=${encodeURIComponent(currentVideoUrl)}&title=${encodeURIComponent(currentVideoTitle)}&source=${encodeURIComponent(sourceName)}&source_code=${encodeURIComponent(sourceCode)}&id=${encodeURIComponent(id_from_params || '')}&index=${currentEpisodeIndex}&position=${Math.floor(currentPosition || 0)}`,
        episodeIndex: currentEpisodeIndex,
        sourceName: sourceName,
        vod_id: id_from_params || '', // Store the ID from params as vod_id in history item
        sourceCode: sourceCode,
        showIdentifier: show_identifier_for_video_info, // Identifier for the show/series
        timestamp: Date.now(),
        playbackPosition: currentPosition,
        duration: videoDuration,
        episodes: currentEpisodes && currentEpisodes.length > 0 ? [...currentEpisodes] : []
    };
    
    try {
        const history = JSON.parse(localStorage.getItem('viewingHistory') || '[]');

        // 检查是否已经存在相同的系列记录 (基于标题、来源和 showIdentifier)
        const existingIndex = history.findIndex(item => 
            item.title === videoInfo.title && 
            item.sourceName === videoInfo.sourceName && 
            item.showIdentifier === videoInfo.showIdentifier
        );

        if (existingIndex !== -1) {
            // 存在则更新现有记录的当前集数、时间戳、播放进度和URL等
            const existingItem = history[existingIndex];
            existingItem.episodeIndex = videoInfo.episodeIndex;
            existingItem.timestamp = videoInfo.timestamp;
            existingItem.sourceName = videoInfo.sourceName; // Should be consistent, but update just in case
            existingItem.sourceCode = videoInfo.sourceCode;
            existingItem.vod_id = videoInfo.vod_id;
            
            // Update URLs to reflect the current episode being watched
            existingItem.directVideoUrl = videoInfo.directVideoUrl; // Current episode's direct URL
            existingItem.url = videoInfo.url; // Player link for the current episode

            // 更新播放进度信息
            existingItem.playbackPosition = videoInfo.playbackPosition > 10 ? videoInfo.playbackPosition : (existingItem.playbackPosition || 0);
            existingItem.duration = videoInfo.duration || existingItem.duration;
            
            // 更新集数列表（如果新的集数列表与存储的不同，例如集数增加了）
            if (videoInfo.episodes && videoInfo.episodes.length > 0) {
                if (!existingItem.episodes || 
                    !Array.isArray(existingItem.episodes) || 
                    existingItem.episodes.length !== videoInfo.episodes.length || 
                    !videoInfo.episodes.every((ep, i) => ep === existingItem.episodes[i])) { // Basic check for content change
                    existingItem.episodes = [...videoInfo.episodes]; // Deep copy
                }
            }
            
            // 移到最前面
            const updatedItem = history.splice(existingIndex, 1)[0];
            history.unshift(updatedItem);
        } else {
            // 添加新记录到最前面
            history.unshift(videoInfo);
        }

        // 限制历史记录数量为50条
        if (history.length > 50) history.splice(50);

        localStorage.setItem('viewingHistory', JSON.stringify(history));
    } catch (e) {
    }
}

// 显示恢复位置提示（附带「从头播放」，避免用户被迫从上次位置开始）
function showPositionRestoreHint(position) {
    if (!position || position < 10) return;

    // 换集/换源可能连续触发，同一时刻只保留一个提示
    document.querySelectorAll('.position-restore-hint').forEach((el) => el.remove());

    // 创建提示元素
    const hint = document.createElement('div');
    hint.className = 'position-restore-hint';
    hint.innerHTML = `
        <div class="hint-content">
            <span>已从 ${formatTime(position)} 继续播放</span>
            <button type="button" class="hint-action">从头播放</button>
        </div>
    `;

    // 添加到播放器容器
    const playerContainer = document.querySelector('.player-container'); // Ensure this selector is correct
    if (playerContainer) { // Check if playerContainer exists
        playerContainer.appendChild(hint);
    } else {
        return; // Exit if container not found
    }

    let removeTimer = null;
    function dismiss() {
        if (removeTimer) clearTimeout(removeTimer);
        hint.classList.remove('show');
        setTimeout(() => hint.remove(), 300);
    }

    // 从头播放：清掉该集的进度记录，避免下次又跳回原位置
    hint.querySelector('.hint-action').addEventListener('click', () => {
        if (art) {
            art.currentTime = 0;
        }
        clearVideoProgress();
        dismiss();
    });

    // 显示提示
    setTimeout(() => {
        hint.classList.add('show');

        // 留出点击「从头播放」的时间，再自动隐藏
        removeTimer = setTimeout(() => {
            hint.classList.remove('show');
            setTimeout(() => hint.remove(), 300);
        }, 6000);
    }, 100);
}

// 格式化时间为 mm:ss 格式
function formatTime(seconds) {
    if (isNaN(seconds)) return '00:00';

    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);

    return `${minutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
}

// 开始定期保存播放进度
function startProgressSaveInterval() {
    // 清除可能存在的旧计时器
    if (progressSaveInterval) {
        clearInterval(progressSaveInterval);
    }

    // 每30秒保存一次播放进度
    progressSaveInterval = setInterval(saveCurrentProgress, 30000);
}

// 保存当前播放进度
function saveCurrentProgress() {
    if (!art || !art.video) return;
    const currentTime = art.video.currentTime;
    const duration = art.video.duration;
    if (!duration || currentTime < 1) return;

    // 在localStorage中保存进度
    const progressKey = `videoProgress_${getVideoId()}`;
    const progressData = {
        position: currentTime,
        duration: duration,
        timestamp: Date.now()
    };
    try {
        localStorage.setItem(progressKey, JSON.stringify(progressData));
        // --- 新增：同步更新 viewingHistory 中的进度 ---
        try {
            const historyRaw = localStorage.getItem('viewingHistory');
            if (historyRaw) {
                const history = JSON.parse(historyRaw);
                // 用 title + 集数索引唯一标识
                const idx = history.findIndex(item =>
                    item.title === currentVideoTitle &&
                    (item.episodeIndex === undefined || item.episodeIndex === currentEpisodeIndex)
                );
                if (idx !== -1) {
                    // 只在进度有明显变化时才更新，减少写入
                    if (
                        Math.abs((history[idx].playbackPosition || 0) - currentTime) > 2 ||
                        Math.abs((history[idx].duration || 0) - duration) > 2
                    ) {
                        history[idx].playbackPosition = currentTime;
                        history[idx].duration = duration;
                        history[idx].timestamp = Date.now();
                        localStorage.setItem('viewingHistory', JSON.stringify(history));
                    }
                }
            }
        } catch (e) {
        }
    } catch (e) {
    }
}

// 设置移动端长按三倍速播放功能
function setupLongPressSpeedControl() {
    if (!art || !art.video) return;

    const playerElement = document.getElementById('player');
    let longPressTimer = null;
    let originalPlaybackRate = 1.0;
    let isLongPress = false;

    // 结束临时加速：恢复用户自己的倍速，并解除「不记录偏好」的标记
    function endSpeedBoost() {
        if (!isLongPress) return false;
        art.video.playbackRate = originalPlaybackRate;
        isLongPress = false;
        temporarySpeedBoost = false;
        return true;
    }

    // 手势层开始上下滑动时调用：立刻放弃长按计时，避免「滑一下音量」变成三倍速
    cancelLongPressSpeed = function () {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
        endSpeedBoost();
    };

    // 显示快速提示
    function showSpeedHint(speed) {
        showShortcutHint(`${speed}倍速`, 'right');
    }

    // 禁用右键
    playerElement.oncontextmenu = () => {
        // 检测是否为移动设备
        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

        // 只在移动设备上禁用右键
        if (isMobile) {
            const dplayerMenu = document.querySelector(".dplayer-menu");
            const dplayerMask = document.querySelector(".dplayer-mask");
            if (dplayerMenu) dplayerMenu.style.display = "none";
            if (dplayerMask) dplayerMask.style.display = "none";
            return false;
        }
        return true; // 在桌面设备上允许右键菜单
    };

    // 触摸开始事件
    playerElement.addEventListener('touchstart', function (e) {
        // 检查视频是否正在播放，如果没有播放则不触发长按功能
        if (art.video.paused) {
            return; // 视频暂停时不触发长按功能
        }

        // 保存原始播放速度
        originalPlaybackRate = art.video.playbackRate;

        // 设置长按计时器
        longPressTimer = setTimeout(() => {
            // 再次检查视频是否仍在播放
            if (art.video.paused) {
                clearTimeout(longPressTimer);
                longPressTimer = null;
                return;
            }

            // 长按超过500ms，设置为3倍速（临时加速，不作为用户的倍速偏好保存）
            art.video.playbackRate = 3.0;
            isLongPress = true;
            temporarySpeedBoost = true;
            showSpeedHint(3.0);

            // 只在确认为长按时阻止默认行为
            e.preventDefault();
        }, 500);
    }, { passive: false });

    // 触摸结束事件
    playerElement.addEventListener('touchend', function (e) {
        // 清除长按计时器
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }

        // 如果是长按状态，恢复原始播放速度
        if (endSpeedBoost()) {
            showSpeedHint(originalPlaybackRate);

            // 阻止长按后的点击事件
            e.preventDefault();
        }
        // 如果不是长按，则允许正常的点击事件（暂停/播放）
    });

    // 触摸取消事件
    playerElement.addEventListener('touchcancel', function () {
        // 清除长按计时器
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }

        // 如果是长按状态，恢复原始播放速度
        endSpeedBoost();
    });

    // 触摸移动事件 - 防止在长按时触发页面滚动
    playerElement.addEventListener('touchmove', function (e) {
        if (isLongPress) {
            e.preventDefault();
        }
    }, { passive: false });

    // 视频暂停时取消长按状态
    art.video.addEventListener('pause', function () {
        endSpeedBoost();

        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
    });
}

// =================================
// ========= 移动端手势 ============
// =================================
const TOUCH_SEEK_STEP = 10; // 双击快进/快退秒数
const DOUBLE_TAP_WINDOW = 320; // 双击判定窗口（毫秒）
const TOUCH_MOVE_THRESHOLD = 12; // 纵向滑动判定阈值（像素）

// 按秒跳转（双击手势用），末尾留 1s 避免误触 ended
function seekBySeconds(seconds) {
    if (!art || !Number.isFinite(art.duration) || !art.duration) return;
    const target = Math.min(art.duration - 1, Math.max(0, art.currentTime + seconds));
    art.currentTime = target;
    showShortcutHint(`${seconds > 0 ? '快进' : '快退'} ${Math.abs(seconds)} 秒`, seconds > 0 ? 'right' : 'left');
}

// 画面亮度：网页改不了系统亮度，用视频滤镜达到同样观感；播放器重建后按记录值恢复
function applyPlayerBrightness(value) {
    playerBrightness = Math.min(1, Math.max(0.25, value));
    if (!art || !art.video) return playerBrightness;
    art.video.style.filter = playerBrightness >= 1 ? '' : `brightness(${playerBrightness.toFixed(2)})`;
    return playerBrightness;
}

// 双击左右区域快进/快退、上下滑动调音量（右半屏）与亮度（左半屏）
// 与长按三倍速共存：一旦判定为上下滑动，立刻取消长按计时
function setupTouchGestures() {
    const playerElement = document.getElementById('player');
    if (!playerElement || !art || !art.video) return;
    // 播放器容器不随换源重建，事件只绑定一次
    if (playerElement.dataset.touchGesturesBound === 'true') return;
    playerElement.dataset.touchGesturesBound = 'true';

    let startX = 0;
    let startY = 0;
    let startVolume = 1;
    let startBrightness = 1;
    let mode = ''; // '' | 'volume' | 'brightness'
    let moved = false;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let firstTapWasPlaying = true;

    playerElement.addEventListener('touchstart', function (e) {
        if (e.touches.length !== 1 || !art || !art.video) return;
        // 控制栏上的触摸交给 Artplayer（音量条、进度条拖动）
        if (e.target.closest && e.target.closest('.art-bottom, .art-settings, .art-layer')) return;

        const touch = e.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        startVolume = art.volume;
        startBrightness = playerBrightness;
        mode = '';
        moved = false;
        // 第一次点击前的播放状态，双击后用它还原（第一次点击会被 Artplayer 当作播放/暂停）
        if (Date.now() - lastTapTime > DOUBLE_TAP_WINDOW) {
            firstTapWasPlaying = !art.video.paused;
        }
    }, { passive: true });

    playerElement.addEventListener('touchmove', function (e) {
        if (e.touches.length !== 1 || !art || !art.video) return;

        const touch = e.touches[0];
        const dx = touch.clientX - startX;
        const dy = touch.clientY - startY;

        if (!mode) {
            if (Math.abs(dy) < TOUCH_MOVE_THRESHOLD || Math.abs(dx) > Math.abs(dy)) return;
            // 左半屏调亮度、右半屏调音量
            const rect = playerElement.getBoundingClientRect();
            mode = (touch.clientX - rect.left) < rect.width / 2 ? 'brightness' : 'volume';
            // 手势成立：放弃长按三倍速
            if (cancelLongPressSpeed) cancelLongPressSpeed();
        }

        moved = true;
        e.preventDefault();
        // 上滑为正：满屏高度对应 100% 调节量
        const ratio = -dy / Math.max(1, playerElement.clientHeight);
        if (mode === 'volume') {
            const volume = Math.min(1, Math.max(0, startVolume + ratio));
            art.volume = volume;
            if (volume > 0 && art.muted) art.muted = false;
            showShortcutHint(`音量 ${Math.round(volume * 100)}%`, ratio >= 0 ? 'up' : 'down');
        } else {
            const brightness = applyPlayerBrightness(startBrightness + ratio);
            showShortcutHint(`亮度 ${Math.round(brightness * 100)}%`, ratio >= 0 ? 'up' : 'down');
        }
    }, { passive: false });

    playerElement.addEventListener('touchend', function (e) {
        if (mode) {
            // 手势结束，这一次触摸不再当作点击
            mode = '';
            return;
        }
        if (moved) return;

        const touch = e.changedTouches && e.changedTouches[0];
        if (!touch) return;
        const now = Date.now();
        const isDoubleTap = now - lastTapTime < DOUBLE_TAP_WINDOW &&
            Math.abs(touch.clientX - lastTapX) < 40 &&
            Math.abs(touch.clientY - lastTapY) < 40;

        if (!isDoubleTap) {
            lastTapTime = now;
            lastTapX = touch.clientX;
            lastTapY = touch.clientY;
            return;
        }

        lastTapTime = 0;
        lastTouchGestureAt = now;
        // 阻止第二次点击再触发一次播放/暂停
        e.preventDefault();

        const rect = playerElement.getBoundingClientRect();
        const relativeX = touch.clientX - rect.left;
        if (relativeX < rect.width * 0.35) {
            seekBySeconds(-TOUCH_SEEK_STEP);
        } else if (relativeX > rect.width * 0.65) {
            seekBySeconds(TOUCH_SEEK_STEP);
        } else {
            art.fullscreen = !art.fullscreen;
            showShortcutHint('切换全屏', 'fullscreen');
        }

        // 还原第一次点击前的播放状态
        if (firstTapWasPlaying && art.video.paused) {
            art.play();
        } else if (!firstTapWasPlaying && !art.video.paused) {
            art.pause();
        }
    });
}

// 清除视频进度记录
function clearVideoProgress() {
    const progressKey = `videoProgress_${getVideoId()}`;
    try {
        localStorage.removeItem(progressKey);
    } catch (e) {
    }
}

// 获取视频唯一标识
function getVideoId() {
    // 使用视频标题和集数索引作为唯一标识
    // If currentVideoUrl is available and more unique, prefer it. Otherwise, fallback.
    if (currentVideoUrl) {
        return `${encodeURIComponent(currentVideoUrl)}`;
    }
    return `${encodeURIComponent(currentVideoTitle)}_${currentEpisodeIndex}`;
}

let controlsLocked = false;
function toggleControlsLock() {
    const container = document.getElementById('playerContainer');
    controlsLocked = !controlsLocked;
    container.classList.toggle('controls-locked', controlsLocked);
    const icon = document.getElementById('lockIcon');
    // 切换图标：锁 / 解锁
    icon.innerHTML = controlsLocked
        ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d=\"M12 15v2m0-8V7a4 4 0 00-8 0v2m8 0H4v8h16v-8H6v-6z\"/>'
        : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d=\"M15 11V7a3 3 0 00-6 0v4m-3 4h12v6H6v-6z\"/>';
}

// 支持在iframe中关闭播放器
function closeEmbeddedPlayer() {
    try {
        if (window.self !== window.top) {
            // 如果在iframe中，尝试调用父窗口的关闭方法
            if (window.parent && typeof window.parent.closeVideoPlayer === 'function') {
                window.parent.closeVideoPlayer();
                return true;
            }
        }
    } catch (e) {
        console.error('尝试关闭嵌入式播放器失败:', e);
    }
    return false;
}

// =================================
// ========= 来源（换源）管理 ======
// =================================

// 当前 URL 中的来源标识（采集源代码，如 zy360 / custom_0）
function getCurrentSourceKey() {
    return new URLSearchParams(window.location.search).get('source') || '';
}

// 当前 URL 中的视频 ID（同一部剧在不同采集源下 ID 不同）
function getCurrentVodId() {
    return new URLSearchParams(window.location.search).get('id') || '';
}

// 自定义源配置：player 页面没有加载 app.js，这里直接读 localStorage，
// 不能用 app.js 里的 getCustomApiInfo（会 ReferenceError）
function resolveCustomApi(sourceKey) {
    if (!sourceKey || !sourceKey.startsWith('custom_')) return null;
    const index = parseInt(sourceKey.replace('custom_', ''), 10);
    if (!Number.isInteger(index)) return null;
    const list = JSON.parse(localStorage.getItem('customAPIs') || '[]');
    return list[index] || null;
}

// 来源展示名：内置源查 API_SITES，自定义源查 customAPIs
function getSourceDisplayName(sourceKey) {
    if (!sourceKey) return '未知来源';
    if (API_SITES[sourceKey]) return API_SITES[sourceKey].name;
    const customApi = resolveCustomApi(sourceKey);
    if (customApi) return customApi.name || '自定义资源';
    return sourceKey;
}

// 读取 / 记录「上次成功播放」的来源，用于换源列表排序与自动换源优先尝试
function readLastGoodSources() {
    try {
        const memory = JSON.parse(localStorage.getItem(LAST_GOOD_SOURCE_KEY) || '{}');
        return memory && typeof memory === 'object' ? memory : {};
    } catch (e) {
        return {};
    }
}

function rememberGoodSource(sourceKey, vodId) {
    if (!sourceKey) return;
    try {
        const memory = readLastGoodSources();
        memory[currentVideoTitle] = { source: sourceKey, vodId: vodId || '', ts: Date.now() };
        // 控制体积：只保留最近使用的若干条
        const entries = Object.entries(memory).sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
        localStorage.setItem(LAST_GOOD_SOURCE_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, LAST_GOOD_SOURCE_MAX))));
    } catch (e) {
    }
}

function getLastGoodSource(title = currentVideoTitle) {
    const memory = readLastGoodSources();
    return memory[title] || null;
}

// 构建 /api/detail 的来源参数（内置源与自定义源参数不同）
function buildDetailApiParams(sourceKey) {
    const customApi = resolveCustomApi(sourceKey);
    if (sourceKey.startsWith('custom_')) {
        if (!customApi) return null;
        return customApi.detail
            ? '&customApi=' + encodeURIComponent(customApi.url) + '&customDetail=' + encodeURIComponent(customApi.detail) + '&source=custom'
            : '&customApi=' + encodeURIComponent(customApi.url) + '&source=custom';
    }
    return '&source=' + sourceKey;
}

// 拉取某个来源下这部剧的播放列表（换源与自动换源共用）
async function fetchSourceDetail(sourceKey, vodId) {
    const apiParams = buildDetailApiParams(sourceKey);
    if (apiParams === null) throw new Error('API配置无效');
    const response = await fetch(`/api/detail?id=${encodeURIComponent(vodId)}${apiParams}&_t=${Date.now()}`);
    if (!response.ok) throw new Error('详情请求失败');
    const data = await response.json();
    if (!data || !data.episodes || data.episodes.length === 0) throw new Error('无播放源');
    return { episodes: data.episodes, vodName: data.vod_name || '' };
}

// =================================
// ========= 自动换源 ===============
// =================================

// 重置自动换源状态（换集 / 用户手动换源 / 打开页面都算一次新的播放尝试）
function resetPlaybackRecovery() {
    autoFallbackAttempts = 0;
    autoFallbackInProgress = false;
    autoFallbackTried = [];
}

// 候选来源：上次成功来源优先，其余按已选顺序；跳过当前源与已试过的
function getFallbackCandidateKeys() {
    const current = getCurrentSourceKey();
    const pool = [...new Set(selectedAPIs)].filter((key) => (
        key && key !== current && !autoFallbackTried.includes(key) && Boolean(API_SITES[key] || resolveCustomApi(key))
    ));
    const lastGood = getLastGoodSource();
    if (lastGood && pool.includes(lastGood.source)) {
        return [lastGood.source, ...pool.filter((key) => key !== lastGood.source)];
    }
    return pool;
}

// 找到下一个能取到播放地址的来源
async function findNextPlayableSource() {
    const targetIndex = currentEpisodeIndex;
    const resumePosition = getCurrentPlaybackPosition();
    for (const sourceKey of getFallbackCandidateKeys()) {
        autoFallbackTried.push(sourceKey);
        try {
            const results = await searchByAPIAndKeyWord(sourceKey, currentVideoTitle);
            if (!results || results.length === 0) continue;
            const match = results.find((item) => item.vod_name === currentVideoTitle) || results[0];
            if (!match) continue;
            const detail = await fetchSourceDetail(sourceKey, match.vod_id);
            const index = Math.max(0, Math.min(targetIndex, detail.episodes.length - 1));
            return {
                sourceKey,
                vodId: match.vod_id,
                title: detail.vodName || currentVideoTitle,
                episodes: detail.episodes,
                index,
                position: resumePosition,
            };
        } catch (e) {
            // 该来源不可用，继续尝试下一个
        }
    }
    return null;
}

// 错误层里的「换源重试」入口（沿用现有按钮样式）
function showFallbackSwitchButton() {
    const errorElement = document.getElementById('error');
    if (!errorElement || document.getElementById('fallbackSwitchBtn')) return;
    const button = document.createElement('button');
    button.id = 'fallbackSwitchBtn';
    button.type = 'button';
    button.textContent = '换源重试';
    button.className = 'error-action-btn mt-2 px-4 py-2 bg-[#222] hover:bg-[#333] border border-[#333] text-white rounded-lg transition-colors';
    button.onclick = function () {
        button.remove();
        showSwitchResourceModal();
    };
    errorElement.appendChild(button);
}

// 播放致命错误：自动切换到下一个可用来源（一次播放尝试内最多 MAX_AUTO_FALLBACK 次）
async function handlePlaybackFailure(reason) {
    if (autoFallbackInProgress || window.isSwitchingVideo) {
        return;
    }
    const currentSource = getCurrentSourceKey();
    if (!autoFallbackTried.includes(currentSource)) {
        autoFallbackTried.push(currentSource);
    }

    if (autoFallbackAttempts >= MAX_AUTO_FALLBACK) {
        showToast('自动换源未成功，请手动选择其它来源', 'error');
        showError(null, {
            type: getErrorTypeFromReason(reason),
            sub: `已自动尝试其它来源未成功（${reason}），可重试当前源或手动换源`
        });
        showFallbackSwitchButton();
        return;
    }

    autoFallbackInProgress = true;
    autoFallbackAttempts++;
    try {
        const next = await findNextPlayableSource();
        if (!next) {
            showToast('没有其它可用来源，请手动换源', 'error');
            showError(null, {
                type: getErrorTypeFromReason(reason),
                sub: `没有找到可用的其它来源（${reason}），可重试当前源或手动换源`
            });
            showFallbackSwitchButton();
            return;
        }
        showToast(`当前来源播放失败（${reason}），已自动切换到「${getSourceDisplayName(next.sourceKey)}」`, 'warning');
        applySourceSwitch({ ...next, keepFallbackState: true });
    } catch (error) {
        console.error('自动换源失败:', error);
        showToast('自动换源失败，请手动选择其它来源', 'error');
        showError(null, { type: 'unknown', sub: '自动换源失败，可重试当前源或手动换源' });
        showFallbackSwitchButton();
    } finally {
        autoFallbackInProgress = false;
    }
}

// 失败原因 -> 错误文案分级
function getErrorTypeFromReason(reason) {
    if (!reason) return 'unknown';
    if (reason.includes('网络')) return 'network';
    if (reason.includes('解码') || reason.includes('格式')) return 'decode';
    if (reason.includes('超时')) return 'timeout';
    return 'unknown';
}

function renderResourceInfoBar() {
    // 获取容器元素
    const container = document.getElementById('resourceInfoBarContainer');
    if (!container) {
        console.error('找不到资源信息卡片容器');
        return;
    }

    container.innerHTML = `
      <div class="resource-info-bar-left flex">
        <span>${getSourceDisplayName(getCurrentSourceKey())}</span>
        <span class="resource-info-bar-videos">${currentEpisodes.length} 个视频</span>
      </div>
      <button class="resource-switch-btn flex" id="switchResourceBtn" onclick="showSwitchResourceModal()">
        <span class="resource-switch-icon">
          <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 4v16m0 0l-6-6m6 6l6-6" stroke="#a67c2d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </span>
        换源
      </button>
    `;
}

// 测试视频源速率的函数
async function testVideoSourceSpeed(sourceKey, vodId) {
    try {
        const startTime = performance.now();

        // 构建API参数（内置源 / 自定义源统一走 buildDetailApiParams）
        const apiParams = buildDetailApiParams(sourceKey);
        if (apiParams === null) {
            return { speed: -1, error: 'API配置无效' };
        }

        // 添加时间戳防止缓存
        const timestamp = new Date().getTime();
        const cacheBuster = `&_t=${timestamp}`;
        
        // 获取视频详情
        const response = await fetch(`/api/detail?id=${encodeURIComponent(vodId)}${apiParams}${cacheBuster}`, {
            method: 'GET',
            cache: 'no-cache'
        });
        
        if (!response.ok) {
            return { speed: -1, error: '获取失败' };
        }
        
        const data = await response.json();
        
        if (!data.episodes || data.episodes.length === 0) {
            return { speed: -1, error: '无播放源' };
        }
        
        // 测试第一个播放链接的响应速度
        const firstEpisodeUrl = data.episodes[0];
        if (!firstEpisodeUrl) {
            return { speed: -1, error: '链接无效' };
        }
        
        // 测试视频链接响应时间
        const videoTestStart = performance.now();
        try {
            const videoResponse = await fetch(firstEpisodeUrl, {
                method: 'HEAD',
                mode: 'no-cors',
                cache: 'no-cache',
                signal: AbortSignal.timeout(5000) // 5秒超时
            });
            
            const videoTestEnd = performance.now();
            const totalTime = videoTestEnd - startTime;
            
            // 返回总响应时间（毫秒）
            return { 
                speed: Math.round(totalTime),
                episodes: data.episodes.length,
                error: null 
            };
        } catch (videoError) {
            // 如果视频链接测试失败，只返回API响应时间
            const apiTime = performance.now() - startTime;
            return { 
                speed: Math.round(apiTime),
                episodes: data.episodes.length,
                error: null,
                note: 'API响应' 
            };
        }
        
    } catch (error) {
        return { 
            speed: -1, 
            error: error.name === 'AbortError' ? '超时' : '测试失败' 
        };
    }
}

// 格式化速度显示
function formatSpeedDisplay(speedResult) {
    if (speedResult.speed === -1) {
        return `<span class="speed-indicator error">❌ ${speedResult.error}</span>`;
    }
    
    const speed = speedResult.speed;
    let className = 'speed-indicator good';
    let icon = '🟢';
    
    if (speed > 2000) {
        className = 'speed-indicator poor';
        icon = '🔴';
    } else if (speed > 1000) {
        className = 'speed-indicator medium';
        icon = '🟡';
    }
    
    const note = speedResult.note ? ` (${speedResult.note})` : '';
    return `<span class="${className}">${icon} ${speed}ms${note}</span>`;
}

// 换源弹窗：先出列表、再逐个回填测速结果，
// 不再等所有来源测速完成才显示内容（切源体验的关键延迟点）
async function showSwitchResourceModal() {
    const modal = document.getElementById('modal');
    const modalTitle = document.getElementById('modalTitle');
    const modalContent = document.getElementById('modalContent');

    const currentSourceCode = getCurrentSourceKey();
    const lastGood = getLastGoodSource();

    modalTitle.innerHTML = `<span class="break-words">${currentVideoTitle}</span>`;
    modalContent.innerHTML = '<div style="text-align:center;padding:20px;color:#aaa;grid-column:1/-1;">正在加载资源列表...</div>';
    modal.classList.remove('hidden');

    // 候选来源：已勾选的采集源（去重并过滤失效配置）
    const candidateKeys = [...new Set(selectedAPIs)].filter((key) => Boolean(API_SITES[key] || resolveCustomApi(key)));
    if (candidateKeys.length === 0) {
        modalContent.innerHTML = '<div style="text-align:center;padding:20px;color:#aaa;">没有可用的视频源，请先在首页设置中勾选来源</div>';
        return;
    }

    // 并发搜索各来源，优先取同名条目
    const found = {};
    await Promise.all(candidateKeys.map(async (key) => {
        const results = await searchByAPIAndKeyWord(key, currentVideoTitle);
        if (!results || results.length === 0) return;
        found[key] = results.find((item) => item.vod_name === currentVideoTitle) || results[0];
    }));

    // 排序：当前来源 -> 上次成功来源 -> 其余（组内保持已选顺序）
    const sorted = Object.entries(found).sort(([keyA], [keyB]) => {
        const rank = (key) => (key === currentSourceCode ? 0 : (lastGood && key === lastGood.source ? 1 : 2));
        return rank(keyA) - rank(keyB) || candidateKeys.indexOf(keyA) - candidateKeys.indexOf(keyB);
    });

    if (sorted.length === 0) {
        modalContent.innerHTML = '<div style="text-align:center;padding:20px;color:#aaa;">其它来源暂时没有找到这部剧，请稍后再试</div>';
        return;
    }

    // 先渲染列表（测速位置显示占位），随后逐个回填
    let html = '<div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 p-4">';

    for (const [sourceKey, result] of sorted) {
        const isCurrentSource = sourceKey === currentSourceCode;
        const isLastGood = Boolean(lastGood && lastGood.source === sourceKey);
        const sourceName = getSourceDisplayName(sourceKey);

        html += `
            <div class="relative group ${isCurrentSource ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:scale-105 transition-transform'}"
                 ${!isCurrentSource ? `onclick="switchToResource('${sourceKey}', '${result.vod_id}')"` : ''}>
                <div class="aspect-[2/3] rounded-lg overflow-hidden bg-gray-800 relative">
                    <img src="${result.vod_pic}"
                         alt="${result.vod_name}"
                         class="w-full h-full object-cover"
                         onerror="this.src='data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjNjY2IiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHJlY3QgeD0iMyIgeT0iMyIgd2lkdGg9IjE4IiBoZWlnaHQ9IjE4IiByeD0iMiIgcnk9IjIiPjwvcmVjdD48cGF0aCBkPSJNMjEgMTV2NGEyIDIgMCAwIDEtMiAySDVhMiAyIDAgMCAxLTItMnYtNCI+PC9wYXRoPjxwb2x5bGluZSBwb2ludHM9IjE3IDggMTIgMyA3IDgiPjwvcG9seWxpbmU+PHBhdGggZD0iTTEyIDN2MTIiPjwvcGF0aD48L3N2Zz4='">

                    <!-- 速率显示在图片右上角 -->
                    <div class="absolute top-1 right-1 speed-badge bg-black bg-opacity-75" id="speed-${sourceKey}">
                        <span class="speed-indicator">测速中...</span>
                    </div>
                </div>
                <div class="mt-2">
                    <div class="text-xs font-medium text-gray-200 truncate">${result.vod_name}</div>
                    <div class="text-[10px] text-gray-400 truncate">
                        ${sourceName}${isLastGood ? '<span class="text-emerald-400 ml-1">上次可用</span>' : ''}
                    </div>
                    <div class="text-[10px] text-gray-500 mt-1" id="meta-${sourceKey}"></div>
                </div>
                ${isCurrentSource ? `
                    <div class="absolute inset-0 flex items-center justify-center">
                        <div class="bg-blue-600 bg-opacity-75 rounded-lg px-2 py-0.5 text-xs text-white font-medium">
                            当前播放
                        </div>
                    </div>
                ` : ''}
            </div>
        `;
    }

    html += '</div>';
    modalContent.innerHTML = html;

    // 逐源测速并回填徽标（不阻塞列表展示）
    await Promise.all(sorted.map(async ([sourceKey, result]) => {
        const speedResult = await testVideoSourceSpeed(sourceKey, result.vod_id);
        const badge = document.getElementById(`speed-${sourceKey}`);
        if (badge) badge.innerHTML = formatSpeedDisplay(speedResult);
        const meta = document.getElementById(`meta-${sourceKey}`);
        if (meta && speedResult.episodes) meta.textContent = `${speedResult.episodes}集`;
    }));
}

// 当前播放位置（太靠前不必恢复）
function getCurrentPlaybackPosition() {
    if (!art || !art.video) return 0;
    const position = art.video.currentTime;
    return Number.isFinite(position) && position > 10 ? position : 0;
}

// 播放器加载遮罩（沿用原有 loading 样式）
function showPlayerLoading(text = '正在加载视频...') {
    const loadingElement = document.getElementById('player-loading');
    if (!loadingElement) return;
    loadingElement.style.display = 'flex';
    loadingElement.innerHTML = `
        <div class="loading-spinner"></div>
        <div>${text}</div>
    `;
}

// =================================
// ========= 缓冲提示 ==============
// =================================
let bufferingTimer = null;

// 显示缓冲中：宽限 400ms 再显示，避免轻微卡顿闪一下
function scheduleBuffering(text) {
    if (bufferingTimer) return;
    bufferingTimer = setTimeout(() => {
        bufferingTimer = null;
        const indicator = document.getElementById('bufferingIndicator');
        const textEl = document.getElementById('bufferingText');
        if (textEl) textEl.textContent = text;
        if (indicator) indicator.classList.add('show');
    }, 400);
}

function hideBuffering() {
    if (bufferingTimer) {
        clearTimeout(bufferingTimer);
        bufferingTimer = null;
    }
    const indicator = document.getElementById('bufferingIndicator');
    if (indicator) indicator.classList.remove('show');
}

// 首屏加载由整屏 loading 遮罩负责，这里只提示「已经出过画面之后」的缓冲
function setupBufferingIndicator(instance) {
    const video = instance.video;
    if (!video) return;
    const isPlaybackPhase = () => video.currentTime > 0.5 && !video.paused && !video.ended;

    video.addEventListener('waiting', function () {
        if (isPlaybackPhase()) scheduleBuffering('缓冲中…');
    });
    video.addEventListener('stalled', function () {
        if (isPlaybackPhase()) scheduleBuffering('网络较慢，正在缓冲…');
    });
    video.addEventListener('seeking', function () {
        if (isPlaybackPhase()) scheduleBuffering('正在跳转…');
    });
    ['playing', 'canplay', 'seeked', 'pause', 'ended'].forEach(function (eventName) {
        video.addEventListener(eventName, hideBuffering);
    });
}

// 原地应用新的来源：更新状态 / 地址栏 / 周边 UI，并重建播放器（不刷新页面）
function applySourceSwitch({ sourceKey, vodId, title, episodes, index, position = 0, keepFallbackState = false }) {
    const targetUrl = episodes[index];
    if (!targetUrl) {
        throw new Error('目标集数没有播放地址');
    }

    // 用户手动换源视为新的播放尝试；自动换源则要保留已尝试记录，避免来回跳
    if (!keepFallbackState) {
        resetPlaybackRecovery();
    }

    currentVideoTitle = title || currentVideoTitle;
    currentEpisodes = episodes;
    currentEpisodeIndex = index;
    currentVideoUrl = targetUrl;
    videoHasEnded = false;
    pendingSeekPosition = position > 10 ? position : 0;

    // 保存状态：刷新页面 / 返回后仍停留在新的来源
    try {
        localStorage.setItem('currentVideoTitle', currentVideoTitle);
        localStorage.setItem('currentEpisodes', JSON.stringify(currentEpisodes));
        localStorage.setItem('currentEpisodeIndex', String(index));
        localStorage.setItem('currentSourceCode', sourceKey);
        localStorage.setItem('lastPlayTime', Date.now());
    } catch (e) {
        console.error('保存播放状态失败:', e);
    }

    // 地址栏同步（replaceState，不产生历史记录、不刷新）
    const newUrl = new URL(window.location.href);
    newUrl.searchParams.set('id', vodId || '');
    newUrl.searchParams.set('source', sourceKey);
    newUrl.searchParams.set('url', targetUrl);
    newUrl.searchParams.set('index', String(index));
    newUrl.searchParams.set('title', currentVideoTitle);
    newUrl.searchParams.delete('position');
    // 旧的集合参数会盖掉 localStorage 里的新集数列表，一并移除
    newUrl.searchParams.delete('episodes');
    window.history.replaceState({}, '', newUrl.toString());

    document.title = currentVideoTitle + ' - LibreTV播放器';
    const titleElement = document.getElementById('videoTitle');
    if (titleElement) titleElement.textContent = currentVideoTitle;

    // 隐藏错误、显示加载，再重建播放器（旧 HLS 实例随之销毁）
    const errorElement = document.getElementById('error');
    if (errorElement) errorElement.style.display = 'none';
    showPlayerLoading('正在切换来源...');
    initPlayer(targetUrl);

    // 周边 UI
    renderResourceInfoBar();
    updateEpisodeInfo();
    updateButtonStates();
    renderEpisodes();
}

// 切换来源：原地切换（不跳页），保留当前集数与播放位置
async function switchToResource(sourceKey, vodId) {
    const modal = document.getElementById('modal');
    if (modal) modal.classList.add('hidden');

    if (!sourceKey || sourceKey === getCurrentSourceKey()) {
        return;
    }

    showLoading(`正在切换到「${getSourceDisplayName(sourceKey)}」...`);
    try {
        const detail = await fetchSourceDetail(sourceKey, vodId);
        // 新来源集数可能少于当前集，越界时回落到最后一集
        const targetIndex = Math.max(0, Math.min(currentEpisodeIndex, detail.episodes.length - 1));

        applySourceSwitch({
            sourceKey,
            vodId,
            title: detail.vodName || currentVideoTitle,
            episodes: detail.episodes,
            index: targetIndex,
            // 集数不变时接着上次的进度播，避免用户重新找位置
            position: targetIndex === currentEpisodeIndex ? getCurrentPlaybackPosition() : 0,
        });

        showToast(`已切换到「${getSourceDisplayName(sourceKey)}」`, 'success');
    } catch (error) {
        console.error('切换资源失败:', error);
        showToast('切换资源失败，请稍后重试', 'error');
    } finally {
        hideLoading();
    }
}
