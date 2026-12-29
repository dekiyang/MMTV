// Cloudflare Workers 入口（Workers + 静态资源）
//
// 目标：让同一个仓库既能用 `npx wrangler deploy`（Workers）部署，也保留 Pages 部署路径。
// 做法：不重写业务逻辑，直接复用 Pages Functions 的两个入口：
//   - functions/proxy/[[path]].js ：鉴权（shared/proxy-auth.mjs）、SSRF 校验（shared/ssrf-guard.mjs）、
//                                   m3u8 重写（shared/hls-rewrite.mjs）与流式透传
//   - functions/_middleware.js    ：HTML 密码注入（PASSWORD 的 SHA-256 替换 {{PASSWORD}}）
// 这样 Workers 与 Pages 两条部署链路共用同一份实现，行为保持一致。
//
// 静态资源通过 wrangler.toml 的 [assets] 绑定为 env.ASSETS，并设置 run_worker_first = true，
// 否则静态文件会绕过 Worker，密码注入将不会执行。

import { onRequest as proxyHandler } from '../functions/proxy/[[path]].js';
import { onRequest as injectEnv } from '../functions/_middleware.js';

const PROXY_PREFIX = '/proxy';

function isProxyPath(pathname) {
  return pathname === PROXY_PREFIX || pathname.startsWith(`${PROXY_PREFIX}/`);
}

// Pages 由根目录 _redirects 兜底 /s=关键词 深链接；Workers 静态资源不保证读取该文件，
// 这里做等价处理：404 时回落到 index.html，前端再从 location.pathname 解析关键词。
function isSpaFallbackPath(pathname) {
  return pathname.startsWith('/s=');
}

async function fetchAsset(request, env, url) {
  const response = await env.ASSETS.fetch(request);
  if (response.status !== 404 || !isSpaFallbackPath(url.pathname)) {
    return response;
  }
  return env.ASSETS.fetch(new Request(new URL('/index.html', url), {
    method: 'GET',
    headers: request.headers,
  }));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    return injectEnv({
      request,
      env,
      next: () => isProxyPath(url.pathname)
        ? proxyHandler({ request, env, waitUntil: (promise) => ctx.waitUntil(promise) })
        : fetchAsset(request, env, url),
    });
  },
};
