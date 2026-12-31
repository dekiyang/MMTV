// 最小 smoke 网：覆盖 P0/P1 之后的关键链路
// 运行：npm run smoke（等价 node --test tests/smoke.test.mjs）
//
// 覆盖项：
//   1. 代理鉴权（shared/proxy-auth.mjs）：合法 / 错误哈希 / 过期 / 畸形时间戳 / 未配置密码
//   2. SSRF 黑名单：三端代理对 localhost 目标返回 400，与 server.mjs 行为一致
//   3. 密码注入：server.mjs、Vercel middleware、Netlify 边缘函数、Cloudflare Pages 中间件
//      注入的是 PASSWORD 的 SHA-256；必需页面缺占位符时返回 500（不再静默放行）
//   4. m3u8 重写：三端代理保留主列表全部子列表（交给播放器做 ABR）并把子列表 /
//      分片 / KEY / MAP 重写为 /proxy/
//   5. 代理状态码：401（未鉴权）、400（SSRF）、200（正常）、500（上游失败）
//   6. P3 不变量：/s= 深链接注入、注入后响应头、逐跳重定向校验、私网表精度、
//      二进制流式透传与文本上限、上游超时、4xx 不重试、fetch 拦截抛错
//      （这些断言均针对修复后的行为，改回旧实现会直接失败）

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import { Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

// --- 运行环境兜底（仓库声明支持 Node >= 16） ---
if (!globalThis.crypto?.subtle) {
    globalThis.crypto = webcrypto;
}
if (typeof globalThis.fetch !== 'function') {
    const nodeFetch = await import('node-fetch');
    globalThis.fetch = nodeFetch.default;
    globalThis.Headers = nodeFetch.Headers;
    globalThis.Request = nodeFetch.Request;
    globalThis.Response = nodeFetch.Response;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'smoke-password';

// 三端 handler 运行时会打印大量日志；统一转到 stderr，
// 避免与 `node --test` 在 stdout 上的测试报告通道互相干扰。
for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    console[method] = (...args) => {
        process.stderr.write(`${args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' ')}\n`);
    };
}

// 三端代理在黑名单校验时才读取环境变量，这里先设定：
// - 放行 127.0.0.1（本地片源桩），保留 localhost 用于 SSRF 用例
// - 与 .env.example 的默认值保持一致
process.env.PASSWORD = PASSWORD;
process.env.BLOCKED_HOSTS = 'localhost';
process.env.BLOCKED_IP_PREFIXES = '192.168.,10.,172.';
process.env.DEBUG = 'false';
// P3-4 起内置私网表默认拦截回环地址，smoke 的片源桩跑在 127.0.0.1 上，
// 用这个「仅本地联调」开关放行内置表；环境变量附加黑名单（localhost）仍然生效。
process.env.ALLOW_PRIVATE_PROXY_TARGETS = 'true';
// 收紧文本上限与超时，便于用本地桩验证「超限 502 / 超时快速失败」
process.env.M3U8_MAX_BYTES = '1024';
process.env.REQUEST_TIMEOUT = '300';

const { sha256 } = await import('../js/sha256.js');
const { checkAuthToken, validateProxyAuthParams } = await import('../shared/proxy-auth.mjs');
const { checkProxyTarget } = await import('../shared/ssrf-guard.mjs');
const { default: vercelProxy } = await import('../api/proxy/[...path].mjs');
const { handler: netlifyProxy } = await import('../netlify/functions/proxy.mjs');
const { onRequest: cloudflareProxy } = await import('../functions/proxy/[[path]].js');
const { default: vercelMiddleware } = await import('../middleware.js');
const { onRequest: cloudflareMiddleware } = await import('../functions/_middleware.js');
const { default: netlifyEdge } = await import('../netlify/edge-functions/inject-env.js');

const PASSWORD_HASH = await sha256(PASSWORD);
const AUTH_QUERY = `auth=${encodeURIComponent(PASSWORD_HASH)}&t=${Date.now()}`;

// --- 本地片源桩 ---
const MASTER_PLAYLIST = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
v/low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720
v/high.m3u8
`;

const HIGH_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-KEY:METHOD=AES-128,URI="key.bin"
#EXTINF:10,
seg1.ts
#EXTINF:10,
sub/seg2.ts
#EXT-X-ENDLIST
`;

const LOW_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXTINF:10,
low-seg.ts
#EXT-X-ENDLIST
`;

const PAGE_WITH_PLACEHOLDER = '<!doctype html><html><body><script>window.__ENV__ = { PASSWORD: "{{PASSWORD}}" };</script></body></html>';
const PAGE_WITHOUT_PLACEHOLDER = '<!doctype html><html><body><script>window.__ENV__ = { PASSWORD: "plain" };</script></body></html>';

// 二进制分片（用于验证流式/base64 透传）与超限文本（用于验证 502）
const SEGMENT_BYTES = Buffer.alloc(256 * 1024, 0xab);
const BIG_PLAYLIST = `#EXTM3U\n#EXTINF:10,\n${'a'.repeat(4096)}\n`;
const upstreamHits = { notFound: 0, serverError: 0 };

let upstreamServer;
let baseUrl;
let selfHosted; // { child, port } 自托管 server.mjs 子进程，整套用例复用

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

before(async () => {
    upstreamServer = http.createServer((req, res) => {
        const pathname = req.url.split('?')[0];
        const send = (status, type, body, extraHeaders = {}) => {
            res.writeHead(status, { 'Content-Type': type, ...extraHeaders });
            res.end(body);
        };
        // 支持 Range 的上游：fMP4 / BYTERANGE 播放器依赖 206 + Content-Range
        const sendRange = (request, response, type, body) => {
            const matched = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range || '').trim());
            if (!matched) {
                response.writeHead(200, {
                    'Content-Type': type,
                    'Content-Length': String(body.length),
                    'Accept-Ranges': 'bytes',
                });
                return response.end(body);
            }
            const [, rawStart, rawEnd] = matched;
            const start = rawStart === '' ? Math.max(body.length - Number(rawEnd), 0) : Number(rawStart);
            const end = rawStart === '' || rawEnd === '' ? body.length - 1 : Number(rawEnd);
            if (start > end || start >= body.length) {
                response.writeHead(416, { 'Content-Range': `bytes */${body.length}` });
                return response.end();
            }
            const chunk = body.subarray(start, end + 1);
            response.writeHead(206, {
                'Content-Type': type,
                'Content-Length': String(chunk.length),
                'Content-Range': `bytes ${start}-${end}/${body.length}`,
                'Accept-Ranges': 'bytes',
            });
            return response.end(chunk);
        };
        switch (pathname) {
            case '/master.m3u8':
                return send(200, 'application/vnd.apple.mpegurl', MASTER_PLAYLIST);
            case '/audio-master.m3u8':
                // mux 等源站常用 audio/mpegurl 返回多码率主列表
                return send(200, 'audio/mpegurl', MASTER_PLAYLIST);
            case '/octet-master.m3u8':
                // 部分源站只给 application/octet-stream，需要按路径判定为 m3u8
                return send(200, 'application/octet-stream', MASTER_PLAYLIST);
            case '/track.mp3':
                return send(200, 'audio/mpeg', SEGMENT_BYTES, { 'Content-Length': String(SEGMENT_BYTES.length) });
            case '/v/high.m3u8':
                return send(200, 'application/vnd.apple.mpegurl', HIGH_PLAYLIST);
            case '/v/low.m3u8':
                return send(200, 'application/vnd.apple.mpegurl', LOW_PLAYLIST);
            case '/v/seg1.ts':
                return sendRange(req, res, 'video/mp2t', SEGMENT_BYTES);
            case '/v/sub/seg2.ts':
            case '/v/low-seg.ts':
                return send(200, 'video/mp2t', 'SEGMENT');
            case '/v/key.bin':
                return send(200, 'application/octet-stream', '0123456789abcdef');
            case '/raw.txt':
                return send(200, 'text/plain; charset=utf-8', 'RAW-UPSTREAM-CONTENT');
            case '/page.html':
                return send(200, 'text/html; charset=utf-8', PAGE_WITH_PLACEHOLDER);
            case '/page-meta.html':
                // 带旧 content-length / etag，验证注入后不会沿用
                return send(200, 'text/html; charset=utf-8', PAGE_WITH_PLACEHOLDER, {
                    'Content-Length': String(Buffer.byteLength(PAGE_WITH_PLACEHOLDER)),
                    'ETag': '"stale-etag"',
                });
            case '/index.html':
                return send(200, 'text/html; charset=utf-8', PAGE_WITHOUT_PLACEHOLDER);
            case '/big.m3u8':
                return send(200, 'application/vnd.apple.mpegurl', BIG_PLAYLIST);
            case '/redirect-blocked': {
                const port = String(req.headers.host || '').split(':')[1];
                res.writeHead(302, { Location: `http://localhost:${port}/raw.txt` });
                return res.end();
            }
            case '/redirect-ok':
                res.writeHead(302, { Location: '/raw.txt' });
                return res.end();
            case '/slow':
                return setTimeout(() => send(200, 'text/plain; charset=utf-8', 'slow'), 900);
            case '/count-404':
                upstreamHits.notFound++;
                return send(404, 'text/plain; charset=utf-8', '404');
            case '/count-500':
                upstreamHits.serverError++;
                return send(500, 'text/plain; charset=utf-8', '500');
            default:
                if (pathname.startsWith('/s=')) {
                    return send(200, 'text/html; charset=utf-8', PAGE_WITH_PLACEHOLDER);
                }
                return send(404, 'text/plain; charset=utf-8', 'not found');
        }
    });
    const port = await listen(upstreamServer);
    baseUrl = `http://127.0.0.1:${port}`;
    selfHosted = await startSelfHostedServer();
});

after(() => {
    selfHosted?.child.kill('SIGTERM');
    upstreamServer?.close();
});

function parseJson(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

// --- 三端代理调用适配器（直接调用各平台 handler，无需部署） ---

// Vercel 的 res 是 Node 可写流（流式分支会 pipe），这里用 Writable 模拟
class VercelRes extends Writable {
    constructor() {
        super();
        this.statusCode = 200;
        this.headers = {};
        this.body = null;
        this.chunks = [];
        this.headersSent = false;
    }
    _write(chunk, encoding, callback) {
        this.chunks.push(Buffer.from(chunk));
        callback();
    }
    setHeader(key, value) { this.headers[String(key).toLowerCase()] = value; return this; }
    removeHeader(key) { delete this.headers[String(key).toLowerCase()]; return this; }
    status(code) { this.statusCode = code; return this; }
    json(payload) { this.body = JSON.stringify(payload); this.headersSent = true; return this; }
    send(payload) { this.body = typeof payload === 'string' ? payload : String(payload); this.headersSent = true; this.end(); return this; }
    buffer() { return this.body !== null ? Buffer.from(this.body) : Buffer.concat(this.chunks); }
}

async function callVercel(targetUrl, { authQuery = AUTH_QUERY, headers = {} } = {}) {
    const encoded = encodeURIComponent(targetUrl);
    // 真实 Vercel 会把 :path* 捕获内容放进 req.query['...path']，这里按同样形状构造
    const req = {
        method: 'GET',
        url: `/proxy/${encoded}${authQuery ? `?${authQuery}` : ''}`,
        query: { '...path': [encoded] },
        headers: { ...headers },
    };
    const res = new VercelRes();
    await vercelProxy(req, res);
    if (!res.writableEnded && res.body === null) {
        // 流式分支在 handler 返回后仍在 pipe，等它结束
        await Promise.race([
            new Promise((resolve) => res.once('finish', resolve)),
            new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
    }
    const buffer = res.buffer();
    return { status: res.statusCode, headers: res.headers, body: buffer.toString('utf8'), buffer, json: parseJson(res.body) };
}

async function callNetlify(targetUrl, { authQuery = AUTH_QUERY, headers = {} } = {}) {
    const encoded = encodeURIComponent(targetUrl);
    const event = {
        httpMethod: 'GET',
        path: `/proxy/${encoded}`,
        queryStringParameters: authQuery
            ? Object.fromEntries(new URLSearchParams(authQuery).entries())
            : {},
        headers: { ...headers },
    };
    const result = await netlifyProxy(event, {});
    return {
        status: result?.statusCode,
        headers: result?.headers || {},
        body: String(result?.body ?? ''),
        json: parseJson(result?.body),
        isBase64: Boolean(result?.isBase64Encoded),
    };
}

async function callCloudflare(targetUrl, { authQuery = AUTH_QUERY, headers = {} } = {}) {
    const encoded = encodeURIComponent(targetUrl);
    const request = new Request(`http://libretv.local/proxy/${encoded}${authQuery ? `?${authQuery}` : ''}`, { method: 'GET', headers });
    const env = {
        PASSWORD,
        BLOCKED_HOSTS: process.env.BLOCKED_HOSTS,
        BLOCKED_IP_PREFIXES: process.env.BLOCKED_IP_PREFIXES,
        ALLOW_PRIVATE_PROXY_TARGETS: process.env.ALLOW_PRIVATE_PROXY_TARGETS,
        M3U8_MAX_BYTES: process.env.M3U8_MAX_BYTES,
        REQUEST_TIMEOUT: process.env.REQUEST_TIMEOUT,
        MAX_RECURSION: '5',
    };
    const context = {
        request,
        env,
        next: async () => new Response('', { status: 404 }),
        waitUntil: () => {},
    };
    const response = await cloudflareProxy(context);
    const buffer = Buffer.from(await response.arrayBuffer());
    const body = buffer.toString('utf8');
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body, buffer, json: parseJson(body) };
}

const PLATFORMS = [
    { name: 'Vercel', call: callVercel },
    { name: 'Netlify', call: callNetlify },
    { name: 'Cloudflare Pages', call: callCloudflare },
];

// 把重写后的 `/proxy/<编码目标>?query` 拆成「目标 URL + 查询串」，
// 用于模拟播放器「完全按重写地址请求、不额外补鉴权」的真实链路。
function splitProxyUrl(proxyUrl) {
    const matched = /^\/proxy\/([^?]*)(?:\?(.*))?$/.exec(proxyUrl || '');
    assert.ok(matched, `不是内部代理地址: ${proxyUrl}`);
    return { target: decodeURIComponent(matched[1]), authQuery: matched[2] || '' };
}

// ==================== 1. 代理鉴权 ====================

test('鉴权：合法哈希 + 新鲜时间戳通过', () => {
    const result = checkAuthToken({ authHash: PASSWORD_HASH, expectedHash: PASSWORD_HASH, timestamp: String(Date.now()) });
    assert.deepEqual(result, { valid: true, reason: 'ok' });
});

test('鉴权：哈希不匹配拒绝', () => {
    const result = checkAuthToken({ authHash: 'deadbeef', expectedHash: PASSWORD_HASH, timestamp: String(Date.now()) });
    assert.equal(result.valid, false);
    assert.equal(result.reason, 'hash-mismatch');
});

test('鉴权：时间戳过期拒绝（10 分钟窗口）', () => {
    const result = checkAuthToken({
        authHash: PASSWORD_HASH,
        expectedHash: PASSWORD_HASH,
        timestamp: String(Date.now() - 11 * 60 * 1000),
    });
    assert.equal(result.valid, false);
    assert.equal(result.reason, 'expired');
});

test('鉴权：畸形时间戳拒绝（P1 收敛后的行为）', () => {
    const result = checkAuthToken({ authHash: PASSWORD_HASH, expectedHash: PASSWORD_HASH, timestamp: 'abc' });
    assert.equal(result.valid, false);
    assert.equal(result.reason, 'invalid-timestamp');
});

test('鉴权：服务端未配置 PASSWORD 时一律拒绝', async () => {
    const logger = { warn() {}, error() {} };
    const searchParams = new URLSearchParams(AUTH_QUERY);
    const withPassword = await validateProxyAuthParams(searchParams, { password: PASSWORD, hashPassword: sha256, logger });
    assert.equal(withPassword, true);
    const withoutPassword = await validateProxyAuthParams(searchParams, { password: '', hashPassword: sha256, logger });
    assert.equal(withoutPassword, false);
});

for (const platform of PLATFORMS) {
    test(`${platform.name}：缺少鉴权参数返回 401`, async () => {
        const result = await platform.call(`${baseUrl}/raw.txt`, { authQuery: '' });
        assert.equal(result.status, 401);
    });

    test(`${platform.name}：鉴权时间戳过期返回 401`, async () => {
        const stale = `auth=${encodeURIComponent(PASSWORD_HASH)}&t=${Date.now() - 11 * 60 * 1000}`;
        const result = await platform.call(`${baseUrl}/raw.txt`, { authQuery: stale });
        assert.equal(result.status, 401);
    });
}

// ==================== 2. SSRF 黑名单 ====================

for (const platform of PLATFORMS) {
    test(`${platform.name}：localhost 目标被 SSRF 黑名单拦截（400）`, async () => {
        const result = await platform.call(`http://localhost:${upstreamServer.address().port}/raw.txt`);
        assert.equal(result.status, 400);
    });
}

// ==================== 3. 密码注入 ====================

test('密码注入：server.mjs 渲染 index.html / player.html 时替换为 PASSWORD 的 SHA-256', async () => {
    const { child, port } = await startSelfHostedServer();
    try {
        for (const route of ['/', '/player.html']) {
            const response = await fetch(`http://127.0.0.1:${port}${route}`);
            assert.equal(response.status, 200, `${route} 应返回 200`);
            const html = await response.text();
            assert.ok(html.includes(PASSWORD_HASH), `${route} 应注入密码哈希`);
            assert.ok(!html.includes('{{PASSWORD}}'), `${route} 不应残留占位符`);
        }
    } finally {
        child.kill('SIGTERM');
    }
});

test('密码注入：Vercel middleware 注入哈希', async () => {
    const response = await vercelMiddleware(new Request(`${baseUrl}/page.html`));
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.ok(html.includes(PASSWORD_HASH));
    assert.ok(!html.includes('{{PASSWORD}}'));
});

test('密码注入：Vercel middleware 缺占位符的必需页面返回 500', async () => {
    const response = await vercelMiddleware(new Request(`${baseUrl}/index.html`));
    assert.equal(response.status, 500);
});

test('密码注入：Cloudflare Pages 中间件注入哈希且缺占位符时 500', async () => {
    const makeContext = (pathname, html) => ({
        request: new Request(`${baseUrl}${pathname}`),
        env: { PASSWORD },
        next: async () => new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    });

    const ok = await cloudflareMiddleware(makeContext('/page.html', PAGE_WITH_PLACEHOLDER));
    assert.equal(ok.status, 200);
    const okHtml = await ok.text();
    assert.ok(okHtml.includes(PASSWORD_HASH));
    assert.ok(!okHtml.includes('{{PASSWORD}}'));

    const missing = await cloudflareMiddleware(makeContext('/index.html', PAGE_WITHOUT_PLACEHOLDER));
    assert.equal(missing.status, 500);
});

test('密码注入：Netlify 边缘函数注入哈希且缺占位符时 500', async () => {
    const previousNetlify = globalThis.Netlify;
    globalThis.Netlify = { env: { get: (key) => (key === 'PASSWORD' ? PASSWORD : '') } };
    try {
        const makeContext = (pathname, html) => ({
            next: async () => new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
            request: new Request(`${baseUrl}${pathname}`),
        });

        const ok = await netlifyEdge(new Request(`${baseUrl}/page.html`), makeContext('/page.html', PAGE_WITH_PLACEHOLDER));
        assert.equal(ok.status, 200);
        const okHtml = await ok.text();
        assert.ok(okHtml.includes(PASSWORD_HASH));
        assert.ok(!okHtml.includes('{{PASSWORD}}'));

        const missing = await netlifyEdge(new Request(`${baseUrl}/index.html`), makeContext('/index.html', PAGE_WITHOUT_PLACEHOLDER));
        assert.equal(missing.status, 500);
    } finally {
        if (previousNetlify === undefined) delete globalThis.Netlify;
        else globalThis.Netlify = previousNetlify;
    }
});

// ==================== 4. m3u8 重写 + 5. 代理状态码 ====================

for (const platform of PLATFORMS) {
    test(`${platform.name}：m3u8 主列表保留全部子列表，子列表分片 / KEY 重写为 /proxy/`, async () => {
        const master = await platform.call(`${baseUrl}/master.m3u8`);
        assert.equal(master.status, 200);
        assert.match(master.body, /^#EXTM3U/);
        // 主列表原样保留：高/低码率子列表都在，码率选择权交回播放器（ABR）
        assert.match(master.body, /#EXT-X-STREAM-INF:BANDWIDTH=800000/);
        assert.match(master.body, /#EXT-X-STREAM-INF:BANDWIDTH=2000000/);
        for (const variant of ['v/low.m3u8', 'v/high.m3u8']) {
            const target = `${baseUrl}/${variant}`;
            assert.ok(master.body.includes(`/proxy/${encodeURIComponent(target)}`), `应把 ${variant} 重写为 /proxy/`);
        }
        // 不应残留裸的相对子列表行
        assert.ok(!master.body.split('\n').some((line) => line.trim() === 'v/high.m3u8'));

        // 播放器按需拉取子列表时，分片、子目录分片、KEY 全部改写为内部代理路径
        const variant = await platform.call(`${baseUrl}/v/high.m3u8`);
        assert.equal(variant.status, 200);
        for (const target of [`${baseUrl}/v/seg1.ts`, `${baseUrl}/v/sub/seg2.ts`, `${baseUrl}/v/key.bin`]) {
            assert.ok(variant.body.includes(`/proxy/${encodeURIComponent(target)}`), `应把 ${target} 重写为 /proxy/`);
        }
        // 不应残留裸的相对分片行
        assert.ok(!variant.body.split('\n').some((line) => line.trim() === 'seg1.ts'));
    });

    test(`${platform.name}：非 m3u8 内容原样透传（200）`, async () => {
        const result = await platform.call(`${baseUrl}/raw.txt`);
        assert.equal(result.status, 200);
        assert.equal(result.body, 'RAW-UPSTREAM-CONTENT');
    });

    test(`${platform.name}：audio/mpegurl 主列表按 m3u8 重写，不再当二进制直传`, async () => {
        const result = await platform.call(`${baseUrl}/audio-master.m3u8`);
        assert.equal(result.status, 200);
        assert.match(result.body, /^#EXTM3U/, '应返回文本播放列表');
        assert.match(result.body, /#EXT-X-STREAM-INF:BANDWIDTH=2000000/);
        assert.ok(
            result.body.includes(`/proxy/${encodeURIComponent(`${baseUrl}/v/high.m3u8`)}`),
            '子列表应被重写为代理地址'
        );
        assert.ok(
            !result.body.split('\n').some((line) => line.trim() === 'v/high.m3u8'),
            '相对子列表行应被替换'
        );
    });

    test(`${platform.name}：content-type 为 octet-stream 的 .m3u8 仍按 m3u8 重写`, async () => {
        const result = await platform.call(`${baseUrl}/octet-master.m3u8`);
        assert.equal(result.status, 200);
        assert.match(result.body, /^#EXTM3U/);
        assert.ok(result.body.includes('/proxy/'), '应按播放列表重写');
    });

    test(`${platform.name}：真正的音频二进制（audio/mpeg）仍原样透传`, async () => {
        const result = await platform.call(`${baseUrl}/track.mp3`);
        assert.equal(result.status, 200);
        const bytes = result.buffer || Buffer.from(result.body, result.isBase64 ? 'base64' : 'utf8');
        assert.ok(bytes.equals(SEGMENT_BYTES), '音频内容应逐字节一致');
    });

    test(`${platform.name}：重写出的子列表 / 分片自带鉴权，按原地址请求不再 401`, async () => {
        // 模拟播放器：只按代理返回的重写地址继续请求，不额外拼 auth/t
        const master = await platform.call(`${baseUrl}/master.m3u8`);
        const variantLine = master.body
            .split('\n')
            .map((line) => line.trim())
            .find((line) => line.startsWith('/proxy/') && line.includes(encodeURIComponent(`${baseUrl}/v/high.m3u8`)));
        const variantRef = splitProxyUrl(variantLine);
        assert.match(variantRef.authQuery, /(^|&)auth=/, '子列表地址应携带 auth');
        assert.ok(!/(^|&)t=/.test(variantRef.authQuery), '重写地址不应带会过期的 t');

        const variant = await platform.call(variantRef.target, { authQuery: variantRef.authQuery });
        assert.equal(variant.status, 200, '子列表按重写地址请求应直接通过鉴权');

        const segmentLine = variant.body.split('\n').map((line) => line.trim()).find((line) => line.startsWith('/proxy/'));
        const segmentRef = splitProxyUrl(segmentLine);
        const segment = await platform.call(segmentRef.target, { authQuery: segmentRef.authQuery });
        assert.equal(segment.status, 200, '分片按重写地址请求应直接通过鉴权');

        const keyLine = variant.body.split('\n').find((line) => line.startsWith('#EXT-X-KEY'));
        assert.ok(keyLine.includes('auth='), 'KEY 地址应携带 auth');
    });

    test(`${platform.name}：上游失败返回 500`, async () => {
        const result = await platform.call(`${baseUrl}/missing`);
        assert.equal(result.status, 500);
    });
}

// ==================== server.mjs 自托管链路 ====================

test('server.mjs：未鉴权 401、SSRF 400、正常代理 200 且保持流式透传不改写 m3u8', async () => {
    const origin = `http://127.0.0.1:${selfHosted.port}`;

    const unauthorized = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/raw.txt`)}`);
    assert.equal(unauthorized.status, 401);

    const ssrf = await fetch(
        `${origin}/proxy/${encodeURIComponent(`http://localhost:${upstreamServer.address().port}/raw.txt`)}?${AUTH_QUERY}`
    );
    assert.equal(ssrf.status, 400);

    const ok = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/raw.txt`)}?${AUTH_QUERY}`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'RAW-UPSTREAM-CONTENT');

    // 边界：server.mjs 是流式透传，不参与 m3u8 重写（重写只发生在三端）
    const m3u8 = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/master.m3u8`)}?${AUTH_QUERY}`);
    assert.equal(m3u8.status, 200);
    const body = await m3u8.text();
    assert.equal(body, MASTER_PLAYLIST);
    assert.ok(!body.includes('/proxy/'));
});

// --- 启动自托管服务（server.mjs 是入口脚本，导入即监听，故用子进程） ---

function getFreePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

async function startSelfHostedServer() {
    const port = await getFreePort();
    const child = spawn(process.execPath, ['server.mjs'], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(port),
            PASSWORD,
            BLOCKED_HOSTS: 'localhost',
            BLOCKED_IP_PREFIXES: '192.168.,10.,172.',
            REQUEST_TIMEOUT: '3000',
            MAX_RETRIES: '2',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

    // 等待端口就绪（最多 10 秒）
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`server.mjs 提前退出: ${stderr}`);
        }
        try {
            const response = await fetch(`http://127.0.0.1:${port}/robots.txt`);
            if (response.ok) return { child, port };
        } catch {
            // 尚未监听，继续等待
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    child.kill('SIGKILL');
    throw new Error(`server.mjs 启动超时: ${stderr}`);
}

// ==================== 6. P3 不变量（改回旧实现即失败） ====================

test('P3-1：/s= 深链接在 Vercel / Netlify 也注入密码哈希', async () => {
    const vercelResponse = await vercelMiddleware(new Request(`${baseUrl}/s=测试关键词`));
    assert.equal(vercelResponse.status, 200);
    const vercelHtml = await vercelResponse.text();
    assert.ok(vercelHtml.includes(PASSWORD_HASH), 'Vercel /s= 未注入哈希');
    assert.ok(!vercelHtml.includes('{{PASSWORD}}'), 'Vercel /s= 残留占位符');

    const previousNetlify = globalThis.Netlify;
    globalThis.Netlify = { env: { get: (key) => (key === 'PASSWORD' ? PASSWORD : '') } };
    try {
        const netlifyResponse = await netlifyEdge(new Request(`${baseUrl}/s=测试关键词`), {
            next: async () => new Response(PAGE_WITH_PLACEHOLDER, {
                status: 200,
                headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }),
        });
        const netlifyHtml = await netlifyResponse.text();
        assert.ok(netlifyHtml.includes(PASSWORD_HASH), 'Netlify /s= 未注入哈希');
        assert.ok(!netlifyHtml.includes('{{PASSWORD}}'), 'Netlify /s= 残留占位符');
    } finally {
        if (previousNetlify === undefined) delete globalThis.Netlify;
        else globalThis.Netlify = previousNetlify;
    }
});

test('P3-1：server.mjs 的 /s= 路由同样注入密码哈希', async () => {
    const response = await fetch(`http://127.0.0.1:${selfHosted.port}/s=测试`);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes(PASSWORD_HASH));
});

test('P3-2：注入后不沿用原始 content-length / etag（三端）', async () => {
    const staleHeaders = () => ({
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(PAGE_WITH_PLACEHOLDER)),
        'ETag': '"stale-etag"',
    });

    const vercelResponse = await vercelMiddleware(new Request(`${baseUrl}/page-meta.html`));

    const previousNetlify = globalThis.Netlify;
    globalThis.Netlify = { env: { get: (key) => (key === 'PASSWORD' ? PASSWORD : '') } };
    let netlifyResponse;
    try {
        netlifyResponse = await netlifyEdge(new Request(`${baseUrl}/page-meta.html`), {
            next: async () => new Response(PAGE_WITH_PLACEHOLDER, { status: 200, headers: staleHeaders() }),
        });
    } finally {
        if (previousNetlify === undefined) delete globalThis.Netlify;
        else globalThis.Netlify = previousNetlify;
    }

    const cfResponse = await cloudflareMiddleware({
        request: new Request(`${baseUrl}/page-meta.html`),
        env: { PASSWORD },
        next: async () => new Response(PAGE_WITH_PLACEHOLDER, { status: 200, headers: staleHeaders() }),
    });

    const cases = [
        ['Vercel', vercelResponse, await vercelResponse.clone().text()],
        ['Netlify', netlifyResponse, await netlifyResponse.clone().text()],
        ['Cloudflare', cfResponse, await cfResponse.clone().text()],
    ];
    for (const [label, response, body] of cases) {
        const bytes = Buffer.byteLength(body, 'utf8');
        const declared = response.headers.get('content-length');
        assert.ok(declared === null || Number(declared) === bytes, `${label} 仍沿用旧 content-length (${declared} vs ${bytes})`);
        assert.equal(response.headers.get('etag'), null, `${label} 仍沿用旧 etag`);
        assert.ok(body.includes(PASSWORD_HASH), `${label} 注入内容不完整`);
    }
});

for (const platform of PLATFORMS) {
    test(`${platform.name}：重定向逐跳校验，302 跳 localhost 返回 400`, async () => {
        const blocked = await platform.call(`${baseUrl}/redirect-blocked`);
        assert.equal(blocked.status, 400, '跳内网的重定向应被拦截');

        const ok = await platform.call(`${baseUrl}/redirect-ok`);
        assert.equal(ok.status, 200);
        assert.equal(ok.body, 'RAW-UPSTREAM-CONTENT');
    });
}

test('P3-3：server.mjs 同样逐跳校验重定向', async () => {
    const origin = `http://127.0.0.1:${selfHosted.port}`;
    const blocked = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/redirect-blocked`)}?${AUTH_QUERY}`);
    assert.equal(blocked.status, 400);

    const ok = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/redirect-ok`)}?${AUTH_QUERY}`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'RAW-UPSTREAM-CONTENT');
});

test('P3-4：内置私网表覆盖 [::1] / IPv4-mapped / 数字变体，且不误杀 172.32.x', () => {
    const mustBlock = [
        'http://localhost/x',
        'http://127.0.0.1/x',
        'http://2130706433/x',
        'http://0x7f.1/x',
        'http://[::1]/x',
        'http://[::ffff:127.0.0.1]/x',
        'http://10.1.2.3/x',
        'http://172.16.0.1/x',
        'http://192.168.1.1/x',
        'http://169.254.169.254/latest/meta-data',
        'ftp://example.com/x',
    ];
    for (const url of mustBlock) {
        assert.equal(checkProxyTarget(url, { allowPrivateNetwork: false }).allowed, false, `应拦截 ${url}`);
    }

    const mustAllow = [
        'http://example.com/x',
        'https://cdn.example.com/a.m3u8',
        'http://8.8.8.8/x',
        'http://172.15.0.1/x',
        'http://172.32.0.1/x',
    ];
    for (const url of mustAllow) {
        assert.equal(checkProxyTarget(url, { allowPrivateNetwork: false }).allowed, true, `应放行 ${url}`);
    }
});

test('P3-4：环境变量黑名单仅为附加，未配置时私网仍然被拦截', () => {
    assert.equal(checkProxyTarget('http://127.0.0.1/x', { allowPrivateNetwork: false, blockedHosts: '', blockedIpPrefixes: '' }).allowed, false);
    assert.equal(checkProxyTarget('http://example.com/x', { allowPrivateNetwork: false, blockedHosts: 'example.com' }).allowed, false);
    assert.equal(checkProxyTarget('http://8.8.8.8/x', { allowPrivateNetwork: false, blockedIpPrefixes: '8.8.' }).allowed, false);
});

test('P3-4：关闭联调开关后三端代理直接拒绝回环目标（内置表生效）', async () => {
    const previous = process.env.ALLOW_PRIVATE_PROXY_TARGETS;
    process.env.ALLOW_PRIVATE_PROXY_TARGETS = 'false';
    try {
        for (const platform of PLATFORMS) {
            const result = await platform.call(`${baseUrl}/raw.txt`);
            assert.equal(result.status, 400, `${platform.name} 未拦截回环目标`);
        }
    } finally {
        process.env.ALLOW_PRIVATE_PROXY_TARGETS = previous;
    }
});

test('P3-5：二进制分片流式 / base64 透传且内容逐字节一致', async () => {
    const vercel = await callVercel(`${baseUrl}/v/seg1.ts`);
    assert.equal(vercel.status, 200);
    assert.ok(vercel.buffer.equals(SEGMENT_BYTES), 'Vercel 分片内容不一致');

    const netlify = await callNetlify(`${baseUrl}/v/seg1.ts`);
    assert.equal(netlify.status, 200);
    assert.equal(netlify.isBase64, true, 'Netlify 二进制应按 base64 返回');
    assert.ok(Buffer.from(netlify.body, 'base64').equals(SEGMENT_BYTES), 'Netlify 分片内容不一致');

    const cloudflare = await callCloudflare(`${baseUrl}/v/seg1.ts`);
    assert.equal(cloudflare.status, 200);
    assert.ok(cloudflare.buffer.equals(SEGMENT_BYTES), 'Cloudflare 分片内容不一致');
});

// ==================== Range 透传（fMP4 / BYTERANGE） ====================

const RANGE_HEADER = 'bytes=0-1023';

function normalizeHeaders(headers) {
    return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
}

function responseBytes(result) {
    return result.buffer || Buffer.from(result.body, result.isBase64 ? 'base64' : 'utf8');
}

for (const platform of PLATFORMS) {
    test(`${platform.name}：Range 透传返回 206 + Content-Range + 区间内容`, async () => {
        const result = await platform.call(`${baseUrl}/v/seg1.ts`, { headers: { Range: RANGE_HEADER } });
        const headers = normalizeHeaders(result.headers);
        assert.equal(result.status, 206, '应原样回传 206');
        assert.equal(headers['content-range'], `bytes 0-1023/${SEGMENT_BYTES.length}`, 'Content-Range 应透传');
        assert.equal(headers['content-length'], '1024', 'Content-Length 应为区间长度');
        const bytes = responseBytes(result);
        assert.equal(bytes.length, 1024, '响应体应为区间字节数');
        assert.ok(bytes.equals(SEGMENT_BYTES.subarray(0, 1024)), '区间内容应与上游一致');
    });

    test(`${platform.name}：m3u8 文本不透传 Range，仍完整重写并以 200 返回`, async () => {
        const result = await platform.call(`${baseUrl}/master.m3u8`, { headers: { Range: 'bytes=0-30' } });
        assert.equal(result.status, 200);
        assert.match(result.body, /#EXT-X-STREAM-INF:BANDWIDTH=2000000/, '文本列表不应被切片');
        assert.ok(result.body.includes('/proxy/'), '仍应完整重写');
    });
}

test('P3-8：server.mjs 同样透传 Range，返回 206 + Content-Range', async () => {
    const origin = `http://127.0.0.1:${selfHosted.port}`;
    const response = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/v/seg1.ts`)}?${AUTH_QUERY}`, {
        headers: { Range: RANGE_HEADER },
    });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), `bytes 0-1023/${SEGMENT_BYTES.length}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    assert.equal(buffer.length, 1024);
    assert.ok(buffer.equals(SEGMENT_BYTES.subarray(0, 1024)));
});

for (const platform of PLATFORMS) {
    test(`${platform.name}：文本超过 M3U8_MAX_BYTES 返回 502`, async () => {
        const result = await platform.call(`${baseUrl}/big.m3u8`);
        assert.equal(result.status, 502);
    });
}

for (const platform of PLATFORMS) {
    test(`${platform.name}：上游超时快速失败（REQUEST_TIMEOUT=300ms）`, async () => {
        const startedAt = Date.now();
        const result = await platform.call(`${baseUrl}/slow`);
        const elapsed = Date.now() - startedAt;
        assert.equal(result.status, 500);
        assert.ok(elapsed < 700, `超时未生效，耗时 ${elapsed}ms`);
    });
}

test('P3-6：server.mjs 对 4xx 不重试、对 5xx 重试', async () => {
    const origin = `http://127.0.0.1:${selfHosted.port}`;

    upstreamHits.notFound = 0;
    const notFound = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/count-404`)}?${AUTH_QUERY}`);
    assert.equal(notFound.status, 404);
    assert.equal(upstreamHits.notFound, 1, '4xx 不应重试');

    upstreamHits.serverError = 0;
    const serverError = await fetch(`${origin}/proxy/${encodeURIComponent(`${baseUrl}/count-500`)}?${AUTH_QUERY}`);
    assert.equal(serverError.status, 500);
    assert.equal(upstreamHits.serverError, 3, 'MAX_RETRIES=2 时 5xx 应请求 3 次');
});

test('P3-7：/api/ 请求在密码未验证时抛出明确错误而非返回 undefined', async () => {
    const code = fs.readFileSync(path.join(ROOT, 'js/api.js'), 'utf8');
    const sandbox = {
        console,
        URL,
        Response,
        setTimeout,
        clearTimeout,
        window: {
            location: { origin: 'http://libretv.local' },
            fetch: async () => ({ ok: true, json: async () => ({}) }),
            isPasswordProtected: () => true,
            isPasswordVerified: () => false,
        },
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'js/api.js' });

    await assert.rejects(() => sandbox.window.fetch('/api/search?wd=test'), /密码未验证/);
});

// ==================== P4：详情无播放地址时的回退提示 ====================

// 用 vm 加载 app.js 中的 mergeDuplicateTitles 与 renderNoEpisodesContent，
// 模拟「dyttzy 详情无播放地址、合并卡还包含 zy360 可用源」的场景。
function loadAppHelpers() {
    const appCode = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
    const sandbox = {
        console,
        window: { lastSearchResults: [], currentSourceFilter: 'all' },
        localStorage: { getItem: () => null, setItem: () => {} },
        API_SITES: {
            dyttzy: { name: '电影天堂资源' },
            zy360: { name: '360资源' },
            bfzy: { name: '暴风资源' },
            ruyi: { name: '如意资源' },
        },
        API_CONFIG: { search: { path: '', pagePath: '', headers: {}, maxPages: 5 } },
        PROXY_URL: '/proxy/',
        getCustomApiInfo: () => null,
        fetch: async () => ({ ok: true, json: async () => ({ episodes: [], msg: '获取到的详情内容无效' }) }),
        Date,
        encodeURIComponent,
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);

    // mergeDuplicateTitles 依赖 search.js 里的 titleDedupKey，先加载 search.js
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/search.js'), 'utf8'), sandbox, { filename: 'js/search.js' });

    // 提取需要的函数（支持 async function；括号匹配到顶层的换行 + 右大括号）
    const extract = (name) => {
        const re = new RegExp(`(?:async\\s+)?function\\s+${name}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}`);
        const m = appCode.match(re);
        if (!m) throw new Error(`${name} 未找到`);
        vm.runInContext(m[0], sandbox);
    };
    extract('mergeDuplicateTitles');
    extract('buildDetailApiParams');
    extract('cardDefaultSource');
    extract('sourceIdForCard');
    extract('renderCardSourceBadges');
    extract('renderNoEpisodesContent');
    return sandbox;
}

test('P4：合并卡保存各源自己的 vod_id，切换源时不串用 base 的 id', () => {
    const ctx = loadAppHelpers();
    const merged = ctx.mergeDuplicateTitles([
        { vod_name: '三体(2024)', source_code: 'zy360', source_name: '360资源', vod_id: '58434' },
        { vod_name: '三体（2024）', source_code: 'dyttzy', source_name: '电影天堂资源', vod_id: '12345' },
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].source_vod_ids.zy360, '58434');
    assert.equal(merged[0].source_vod_ids.dyttzy, '12345');
    assert.equal(merged[0].source_code, 'zy360');
    assert.equal(merged[0].vod_id, '58434');
});

test('P7：cardDefaultSource 按 source_codes[0] 取默认源与对应 id', () => {
    const ctx = loadAppHelpers();
    const card = {
        vod_name: '流浪地球2', vod_id: '71142', source_code: 'zy360',
        source_codes: ['zy360', 'bfzy', 'dyttzy', 'ruyi'],
        source_vod_ids: { zy360: '71142', bfzy: '48499', dyttzy: '40510', ruyi: '6573' },
    };
    const def = ctx.cardDefaultSource(card);
    assert.equal(def.sourceCode, 'zy360');
    assert.equal(def.sourceId, '71142', '默认源 id 取自 source_vod_ids[zy360]');

    // 单源卡：没有 source_codes 时回退自身 source_code / vod_id
    const single = ctx.cardDefaultSource({ vod_name: '让子弹飞', vod_id: '68154', source_code: 'dyttzy' });
    assert.equal(single.sourceCode, 'dyttzy');
    assert.equal(single.sourceId, '68154');
});

test('P7：sourceIdForCard 只在当前卡的 source_vod_ids 内取 id，不串到其它卡', () => {
    const ctx = loadAppHelpers();
    // 「流浪地球2」卡（base zy360）
    const card2 = {
        vod_name: '流浪地球2', vod_id: '71142', source_code: 'zy360',
        source_codes: ['zy360', 'bfzy', 'dyttzy', 'ruyi'],
        source_vod_ids: { zy360: '71142', bfzy: '48499', dyttzy: '40510', ruyi: '6573' },
    };
    assert.equal(ctx.sourceIdForCard(card2, 'dyttzy'), '40510', '取当前卡的 dyttzy id');
    assert.equal(ctx.sourceIdForCard(card2, 'bfzy'), '48499');
    // 当前卡不含的源返回空，不会去 lastSearchResults 里乱找
    assert.equal(ctx.sourceIdForCard(card2, 'ffzy'), '', '当前卡不含 ffzy，返回空');

    // 「流浪地球」卡（base zy360，dyttzy id 是 2354）——验证两卡互不串
    const card1 = {
        vod_name: '流浪地球', vod_id: '22928', source_code: 'zy360',
        source_codes: ['zy360', 'bfzy', 'dyttzy', 'ruyi'],
        source_vod_ids: { zy360: '22928', bfzy: '20717', dyttzy: '2354', ruyi: '15971' },
    };
    assert.equal(ctx.sourceIdForCard(card1, 'dyttzy'), '2354', '流浪地球卡的 dyttzy id 与流浪地球2 不同');
});

test('P7：renderCardSourceBadges 为合并卡渲染所有来源徽标，默认源高亮', () => {
    const ctx = loadAppHelpers();
    const card = {
        vod_name: '流浪地球2', vod_id: '71142', source_code: 'zy360', __renderIndex: 3,
        source_codes: ['zy360', 'bfzy', 'dyttzy', 'ruyi'],
        source_vod_ids: { zy360: '71142', bfzy: '48499', dyttzy: '40510', ruyi: '6573' },
    };
    const html = ctx.renderCardSourceBadges(card, '流浪地球2');
    // 四个源名都出现
    for (const name of ['360资源', '暴风资源', '电影天堂资源', '如意资源']) {
        assert.ok(html.includes(name), `徽标应包含 ${name}`);
    }
    // 每个徽标可点击，携带 cardIndex 与对应 source_code
    assert.ok(html.includes("showCardSource(this.dataset.cardIndex,'dyttzy')"), '点 dyttzy 徽标应调用 showCardSource(cardIndex, dyttzy)');
    assert.ok(html.includes('data-card-index="3"'), '徽标应携带渲染序号 3');
    assert.ok(html.includes('bg-blue-600'), '默认源 zy360 应有高亮样式');
});

test('P6：同源多条不同片不合并，各自成独立卡（流浪地球2 vs 再次冒险）', () => {
    const ctx = loadAppHelpers();
    // 线上真实场景：dyttzy 搜「流浪地球2」返回两条——
    // 40510 正片（2023）与 31431 再次冒险（2024），getMainTitle 使两者 dedup key 相同
    const merged = ctx.mergeDuplicateTitles([
        { vod_name: '流浪地球2', source_code: 'dyttzy', source_name: '电影天堂资源', vod_id: '40510' },
        { vod_name: '流浪地球2：再次冒险', source_code: 'dyttzy', source_name: '电影天堂资源', vod_id: '31431' },
    ]);
    assert.equal(merged.length, 2, '同源不同片应分成两张独立卡');
    const ids = merged.map(c => String(c.vod_id)).sort();
    assert.equal(ids[0], '31431');
    assert.equal(ids[1], '40510', '两部片的 id 都要保留');
    // 每张卡都是单源，不应带 source_vod_ids
    assert.ok(!merged[0].source_vod_ids && !merged[1].source_vod_ids);
});

test('P6：跨源同名片 + 同源另一条时，主卡用每源第一条、同源额外片独立成卡', () => {
    const ctx = loadAppHelpers();
    const merged = ctx.mergeDuplicateTitles([
        { vod_name: '流浪地球2', source_code: 'dyttzy', source_name: '电影天堂资源', vod_id: '40510' },
        { vod_name: '流浪地球2：再次冒险', source_code: 'dyttzy', source_name: '电影天堂资源', vod_id: '31431' },
        { vod_name: '流浪地球2', source_code: 'zy360', source_name: '360资源', vod_id: '71142' },
    ]);
    assert.equal(merged.length, 2, '一张跨源合并卡 + 一张再次冒险独立卡');
    // 跨源合并卡：dyttzy 取 40510（第一条）、zy360 取 71142
    const cross = merged.find(c => c.source_codes && c.source_codes.length > 1);
    assert.ok(cross, '应存在跨源合并卡');
    assert.equal(cross.vod_id, '40510', 'base 保留第一条（与搜索词最匹配）');
    assert.equal(cross.source_vod_ids.dyttzy, '40510');
    assert.equal(cross.source_vod_ids.zy360, '71142');
    // 再次冒险独立卡
    const extra = merged.find(c => c.vod_id === '31431');
    assert.ok(extra, '再次冒险应独立成卡保留');
    assert.equal(extra.vod_name, '流浪地球2：再次冒险');
});

test('P4：renderNoEpisodesContent 在有可用合并源时输出一键切换按钮', async () => {
    const ctx = loadAppHelpers();
    // 模拟 fetch：对 zy360 返回有播放地址，对 dyttzy 返回空
    ctx.fetch = async (url) => {
        if (url.includes('source=zy360')) {
            return { ok: true, json: async () => ({ episodes: ['https://example.com/index.m3u8'], videoInfo: { source_name: '360资源' } }) };
        }
        return { ok: true, json: async () => ({ episodes: [], msg: '获取到的详情内容无效' }) };
    };

    const html = await ctx.renderNoEpisodesContent({
        id: '12345', vodName: '三体', currentSourceCode: 'dyttzy', currentSourceName: '电影天堂资源',
        alternativeCodes: ['zy360'], alternativeIds: { zy360: '58434' },
    });

    assert.match(html, /电影天堂资源.*未找到播放资源/, '应明确指出是哪个源没有播放资源');
    assert.match(html, /切换到 360资源/, '应给出可用源的一键切换按钮');
    assert.match(html, /showDetails\('58434'/, '切换按钮应使用 zy360 自己的 vod_id');
});

test('P4：renderNoEpisodesContent 在所有源都失败时列出每个源的原因', async () => {
    const ctx = loadAppHelpers();
    ctx.fetch = async () => ({ ok: true, json: async () => ({ episodes: [], msg: '详情无播放地址' }) });

    const html = await ctx.renderNoEpisodesContent({
        id: '12345', vodName: '三体', currentSourceCode: 'dyttzy', currentSourceName: '电影天堂资源',
        alternativeCodes: ['zy360', 'bfzy'], alternativeIds: { zy360: '58434', bfzy: '67890' },
    });

    assert.match(html, /其它来源也无法播放/, '应列出失败的其它来源');
    assert.match(html, /360资源：详情无播放地址/, '应包含每个源的具体失败原因');
    assert.match(html, /暴风资源：详情无播放地址/, '应包含每个源的具体失败原因');
});

test('P4：renderNoEpisodesContent 无合并源时保持原有空态提示', async () => {
    const ctx = loadAppHelpers();
    const html = await ctx.renderNoEpisodesContent({
        id: '12345', vodName: '三体', currentSourceCode: 'dyttzy', currentSourceName: '电影天堂资源',
        alternativeCodes: [], alternativeIds: {},
    });

    assert.match(html, /未找到播放资源/);
    assert.match(html, /该视频可能暂时无法播放/);
    assert.doesNotMatch(html, /切换来源/);
});

// ==================== P5：vod_play_url 解析优先选 m3u8 直链 ====================

function loadApiSandbox() {
    const code = fs.readFileSync(path.join(ROOT, 'js/api.js'), 'utf8');
    const sandbox = {
        console,
        URL,
        Response,
        setTimeout,
        clearTimeout,
        window: {
            location: { origin: 'http://libretv.local' },
            fetch: async () => ({ ok: true, json: async () => ({}) }),
            isPasswordProtected: () => false,
            isPasswordVerified: () => true,
        },
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'js/api.js' });
    return sandbox;
}

test('P5：isDirectM3u8 区分真 m3u8 直链与 share HTML 页', () => {
    const { isDirectM3u8 } = loadApiSandbox();
    assert.equal(isDirectM3u8('https://vip.dytt-live.com/20250505/5821_926c11cc/index.m3u8'), true);
    assert.equal(isDirectM3u8('https://example.com/playlist.m3u8?token=x'), true, '带查询串的 m3u8 也算直链');
    assert.equal(isDirectM3u8('https://vip.dytt-live.com/share/926c11cc055de9b8d697b6a587d40c4d'), false, 'share 页不是 m3u8');
    assert.equal(isDirectM3u8(''), false);
});

test('P5：流浪地球2(40510) 跨源 share 与 m3u8 混排时选 m3u8 直链', () => {
    const { parseVodPlayUrl } = loadApiSandbox();
    // 线上真实返回（/tmp/live_40510.json）：源0=share 页，源1=m3u8 直链
    const vodPlayUrl = 'HD国语$https://vip.dytt-live.com/share/926c11cc055de9b8d697b6a587d40c4d$$$HD国语$https://vip.dytt-live.com/20250505/5821_926c11cc/index.m3u8';
    const eps = parseVodPlayUrl(vodPlayUrl);
    assert.equal(eps.length, 1);
    assert.equal(eps[0], 'https://vip.dytt-live.com/20250505/5821_926c11cc/index.m3u8', '应选择 m3u8 直链而非 share 页');
});

test('P5：让子弹飞(68154) 同样优先选源1的 m3u8 直链', () => {
    const { parseVodPlayUrl } = loadApiSandbox();
    const vodPlayUrl = 'HD国语$https://svip.dyttai.com/share/2bba9f4124283edd644799e0cecd45ca$$$HD国语$https://svip.dyttai.com/20251019/8594_2bba9f41/index.m3u8';
    const eps = parseVodPlayUrl(vodPlayUrl);
    assert.equal(eps[0], 'https://svip.dyttai.com/20251019/8594_2bba9f41/index.m3u8');
});

test('P5：单源内同集多 CDN 线路保持原样（zy360 三体 vod1/vod2 不被去重）', () => {
    const { parseVodPlayUrl } = loadApiSandbox();
    // 线上真实结构：单源，53 集，其中 14 个集名重复（vod1/vod2 双线路）
    // 用前 6 集模拟：彩蛋1, 彩蛋10, 彩蛋2, 彩蛋3, 彩蛋4, 彩蛋4（两条线路）
    const vodPlayUrl = [
        '彩蛋1$https://vod2.maowushi.com/20241029/DKXISf8L/index.m3u8',
        '彩蛋10$https://vod2.maowushi.com/20241029/qU6QrC3G/index.m3u8',
        '彩蛋2$https://vod2.maowushi.com/20241029/Hh4RXZER/index.m3u8',
        '彩蛋3$https://vod2.maowushi.com/20241029/VYogGjdy/index.m3u8',
        '彩蛋4$https://vod1.maowushi.com/20250202/DX6QStlR/index.m3u8',
        '彩蛋4$https://vod2.maowushi.com/20241029/lfh341W3/index.m3u8',
    ].join('#');
    const eps = parseVodPlayUrl(vodPlayUrl);
    assert.equal(eps.length, 6, '单源不去重，保留全部 6 条（含同集双线路）');
    assert.equal(eps[4], 'https://vod1.maowushi.com/20250202/DX6QStlR/index.m3u8');
    assert.equal(eps[5], 'https://vod2.maowushi.com/20241029/lfh341W3/index.m3u8');
});

test('P5：多源但全是 m3u8（无 share 页）时走旧逻辑取第一个源', () => {
    const { parseVodPlayUrl } = loadApiSandbox();
    // 模拟两个源都是纯 m3u8（如某站多 CDN 线路）
    const vodPlayUrl = '第1集$https://cdn1.example.com/a.m3u8#第2集$https://cdn1.example.com/b.m3u8$$$第1集$https://cdn2.example.com/c.m3u8#第2集$https://cdn2.example.com/d.m3u8';
    const eps = parseVodPlayUrl(vodPlayUrl);
    assert.equal(eps.length, 2);
    assert.equal(eps[0], 'https://cdn1.example.com/a.m3u8', '无 share 页时保持旧逻辑：取源0');
    assert.equal(eps[1], 'https://cdn1.example.com/b.m3u8');
});

test('P5：混排时某集只有 share 页无 m3u8 则保留 share 兜底', () => {
    const { parseVodPlayUrl, isDirectM3u8 } = loadApiSandbox();
    // 源0：第1集=share, 第2集=share；源1：第1集=m3u8, 第2集=share
    const vodPlayUrl = [
        '第1集$https://host.com/share/aaa#第2集$https://host.com/share/bbb',
        '第1集$https://host.com/20240101/1_aaa/index.m3u8#第2集$https://host.com/share/bbb2',
    ].join('$$$');
    const eps = parseVodPlayUrl(vodPlayUrl);
    assert.equal(eps.length, 2);
    assert.equal(eps[0], 'https://host.com/20240101/1_aaa/index.m3u8', '第1集选 m3u8');
    assert.equal(eps[1], 'https://host.com/share/bbb', '第2集无 m3u8，保留 share 兜底');
    assert.equal(isDirectM3u8(eps[1]), false);
});

// ==================== P8：搜索请求层单源容错 ====================

// 构造一个 search.js 沙箱：fetch 按 source_code 决定成功/失败，模拟单源超时或 reject。
function loadSearchSandbox(fetchImpl) {
    const searchCode = fs.readFileSync(path.join(ROOT, 'js/search.js'), 'utf8');
    const sandbox = {
        console,
        window: { ProxyAuth: { addAuthToProxyUrl: async (u) => u } },
        API_SITES: {
            dyttzy: { name: '电影天堂资源', api: 'http://dyttzy.example/api' },
            zy360: { name: '360资源', api: 'https://zy360.example/api' },
            bfzy: { name: '暴风资源', api: 'https://bfzy.example/api' },
        },
        API_CONFIG: { search: { path: '?wd=', pagePath: '?wd={query}&pg={page}', headers: {}, maxPages: 1 } },
        PROXY_URL: '/proxy/',
        getCustomApiInfo: () => null,
        fetch: fetchImpl,
        setTimeout, clearTimeout,
        AbortController,
        encodeURIComponent,
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(searchCode, sandbox, { filename: 'js/search.js' });
    return sandbox;
}

test('P8：单源 reject/超时时返回 __sourceFailed 占位，不抛异常', async () => {
    // dyttzy 的 fetch 直接 reject（模拟 AbortError）；zy360 正常返回
    const sandbox = loadSearchSandbox(async (url) => {
        if (url.includes('dyttzy')) throw new Error('aborted');
        return { ok: true, json: async () => ({ pagecount: 1, list: [{ vod_name: '流浪地球2', vod_id: '71142' }] }) };
    });
    const dyttzyRes = await sandbox.searchByAPIAndKeyWord('dyttzy', '流浪地球2');
    assert.ok(Array.isArray(dyttzyRes), '失败源返回数组（而非抛出）');
    assert.equal(dyttzyRes.__sourceFailed, true, '失败源带 __sourceFailed 标记');

    const zy360Res = await sandbox.searchByAPIAndKeyWord('zy360', '流浪地球2');
    assert.equal(zy360Res.length, 1, '正常源不受影响，返回结果');
    assert.equal(zy360Res[0].source_code, 'zy360');
});

test('P8：allSettled 聚合时单源失败不影响其它源结果合并', async () => {
    const sandbox = loadSearchSandbox(async (url) => {
        if (url.includes('dyttzy')) throw new Error('timeout');
        if (url.includes('bfzy')) throw new Error('network error');
        return { ok: true, json: async () => ({ pagecount: 1, list: [{ vod_name: '流浪地球2', vod_id: '71142' }] }) };
    });
    const settled = await Promise.allSettled(
        ['dyttzy', 'zy360', 'bfzy'].map(apiId => sandbox.searchByAPIAndKeyWord(apiId, '流浪地球2'))
    );
    const failed = [];
    let all = [];
    settled.forEach((item, idx) => {
        if (item.status === 'rejected') { failed.push(['dyttzy','zy360','bfzy'][idx]); return; }
        const v = item.value;
        if (v && v.__sourceFailed) { failed.push(['dyttzy','zy360','bfzy'][idx]); return; }
        if (Array.isArray(v) && v.length) all = all.concat(v);
    });
    assert.equal(failed.length, 2, '两个失败源被正确收集');
    assert.deepEqual(failed.sort(), ['bfzy', 'dyttzy']);
    assert.equal(all.length, 1, '只有 zy360 的结果被合并');
    assert.equal(all[0].vod_id, '71142');
});

test('P8：全部源都失败时 allResults 为空（触发空态）', async () => {
    const sandbox = loadSearchSandbox(async () => { throw new Error('all down'); });
    const settled = await Promise.allSettled(
        ['dyttzy', 'zy360'].map(apiId => sandbox.searchByAPIAndKeyWord(apiId, '流浪地球2'))
    );
    let all = [];
    for (const item of settled) {
        const v = item.status === 'fulfilled' ? item.value : null;
        if (Array.isArray(v) && v.length && !v.__sourceFailed) all = all.concat(v);
    }
    assert.equal(all.length, 0, '全部失败时无任何结果，应进入空态分支');
});
