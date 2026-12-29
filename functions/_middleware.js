import { sha256 } from '../js/sha256.js';

// --- 密码占位符约定（四个注入端必须完全一致） ---
// 模板 index.html / player.html 中固定写入：
//   window.__ENV__.PASSWORD = "{{PASSWORD}}";
// 注入端只替换占位符字面量，不再匹配整行语句，避免模板空白/注释调整后匹配失败。
// 同一约定见：server.mjs、middleware.js（Vercel）、netlify/edge-functions/inject-env.js
const PASSWORD_PLACEHOLDER = '{{PASSWORD}}';

// 必须完成密码注入的页面（与 server.mjs 渲染的页面保持一致）
function isPasswordPage(pathname) {
  return pathname === '/' || pathname === '/index.html' ||
    pathname === '/player.html' || pathname.startsWith('/s=');
}

// 替换全部占位符；模板中不存在占位符时返回 null
function injectPasswordPlaceholder(html, passwordHash) {
  if (!html.includes(PASSWORD_PLACEHOLDER)) return null;
  return html.split(PASSWORD_PLACEHOLDER).join(passwordHash);
}

// 注入后页面长度已变化：沿用原始 content-length 会截断响应，
// 沿用原始 etag / content-encoding 会让缓存与内容不一致，这里统一剔除。
function buildInjectedHeaders(sourceHeaders) {
  const headers = new Headers(sourceHeaders);
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.delete('etag');
  return headers;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const response = await next();
  const contentType = response.headers.get("content-type") || "";
  
  if (contentType.includes("text/html")) {
    const html = await response.text();
    
    // 处理普通密码
    const password = env.PASSWORD || "";
    let passwordHash = "";
    if (password) {
      passwordHash = await sha256(password);
    }
    const injectedHtml = injectPasswordPlaceholder(html, passwordHash);

    // 模板缺少占位符时不能静默返回未注入的页面，否则密码保护会悄悄失效
    if (injectedHtml === null) {
      if (isPasswordPage(url.pathname)) {
        console.error(`[密码注入] ${url.pathname} 未找到占位符 ${PASSWORD_PLACEHOLDER}，拒绝返回未受保护的页面`);
        return new Response('页面渲染失败：模板缺少密码占位符', {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
      console.warn(`[密码注入] ${url.pathname} 不含占位符 ${PASSWORD_PLACEHOLDER}，原样返回`);
      return new Response(html, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
      });
    }
    
    return new Response(injectedHtml, {
      headers: buildInjectedHeaders(response.headers),
      status: response.status,
      statusText: response.statusText,
    });
  }
  
  return response;
}
