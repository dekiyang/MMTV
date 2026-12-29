// PWA 注册
if ('serviceWorker' in navigator) {
    // 页面初始是否已被（旧版）SW 控制：只有升级场景才自动刷新，首访不刷新
    const hadController = !!navigator.serviceWorker.controller;
    let refreshing = false;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || refreshing) return;
        refreshing = true;
        // 新 SW 激活并接管后刷新一次，确保页面不再使用旧版 HTML/JS
        window.location.reload();
    });

    window.addEventListener('load', () => {
        // updateViaCache: none 让浏览器每次都向网络校验 service-worker.js，避免脚本本身被长期缓存
        navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' })
            .then((registration) => registration.update())
            .catch((error) => {
                console.warn('Service Worker 注册失败:', (error && error.message) || error);
            });
    });
}
