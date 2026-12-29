// 全仓库唯一的 WebCrypto SHA-256 实现
// 使用方：浏览器（js/proxy-auth.js）、Vercel/Netlify 函数与边缘中间件、
//        Cloudflare Pages Functions / _middleware。
// 约束：必须保持运行时无关 —— 不得 import node:* 内置模块，
//      浏览器以 text/javascript 直接加载。Node 端自托管（server.mjs）使用 node:crypto，故不引用本文件。
export async function sha256(message) {
    const msgBuffer = new TextEncoder().encode(message);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}
