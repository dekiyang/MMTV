// MMTV Service Worker
// 策略：
//   - 版本号变化时创建新缓存，激活后清理旧缓存（含旧版 LibreTV 缓存）
//   - 导航 / HTML：网络优先，失败回退缓存（避免长期停留在旧页面标题与旧脚本）
//   - JS / CSS / 图片 / 字体 / manifest：stale-while-revalidate（先给缓存，后台更新）
//   - /proxy/ 代理链路与 VERSION.txt 完全绕过缓存（鉴权、Range、m3u8、版本号必须实时）
const CACHE_VERSION = 'v3';
const CACHE_PREFIX = 'mmtv-static';
const CACHE_NAME = `${CACHE_PREFIX}-${CACHE_VERSION}`;
// 旧版 SW（含上游 LibreTV）可能留下的缓存名前缀，激活时一并删除
const LEGACY_CACHE_PATTERN = /libretv|mmtv/i;

const SCOPE = self.registration.scope;
const INDEX_URL = new URL('index.html', SCOPE).href;
// 安装时预缓存的应用外壳；失败不阻塞安装
const PRECACHE_URLS = [SCOPE, INDEX_URL];

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await Promise.all(PRECACHE_URLS.map(async (url) => {
            try {
                const response = await fetch(new Request(url, { cache: 'reload' }));
                if (response && response.ok) {
                    await cache.put(url, response);
                }
            } catch (error) {
                // 预缓存失败（离线/鉴权拦截）不阻断新 SW 安装
            }
        }));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const cacheKeys = await caches.keys();
        await Promise.all(cacheKeys
            .filter((key) => key !== CACHE_NAME && LEGACY_CACHE_PATTERN.test(key))
            .map((key) => caches.delete(key)));
        await self.clients.claim();
    })());
});

// 判断请求是否应留给网络直连
function shouldBypass(url, request) {
    if (request.method !== 'GET') return true;
    if (url.origin !== self.location.origin) return true;
    if (url.pathname.includes('/proxy/')) return true;
    if (url.pathname.startsWith('/api/')) return true;
    // 版本号必须实时获取，否则更新后仍显示旧版本
    if (url.pathname.endsWith('VERSION.txt')) return true;
    return false;
}

// 导航请求：网络优先，成功即写入缓存；失败回退同 URL 缓存 -> 应用外壳
async function handleNavigation(event) {
    const { request } = event;
    try {
        const response = await fetch(request);
        if (response && response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone());
        }
        return response;
    } catch (error) {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request)
            || await cache.match(INDEX_URL)
            || await cache.match(SCOPE);
        if (cached) return cached;
        return new Response('<!doctype html><meta charset="utf-8"><title>MMTV</title><p>当前网络不可用，请稍后重试。</p>', {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
    }
}

// 静态资源：stale-while-revalidate
function handleStaleWhileRevalidate(event) {
    const { request } = event;
    const networkPromise = (async () => {
        const cache = await caches.open(CACHE_NAME);
        const response = await fetch(request);
        if (response && response.ok) {
            await cache.put(request, response.clone());
        }
        return response;
    })();
    // 即使页面已拿到缓存，也让 SW 存活到后台更新完成
    event.waitUntil(networkPromise.catch(() => {}));

    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
            return await networkPromise;
        } catch (error) {
            return new Response('', { status: 504, statusText: 'Offline' });
        }
    })());
}

self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (shouldBypass(url, request)) return;

    if (request.mode === 'navigate') {
        event.respondWith(handleNavigation(event));
        return;
    }

    if (['script', 'style', 'image', 'font', 'manifest'].includes(request.destination)) {
        handleStaleWhileRevalidate(event);
    }
});
