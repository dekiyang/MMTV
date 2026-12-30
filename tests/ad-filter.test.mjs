// shared/ad-filter.mjs 单测：结构特征广告剔除。
// 全部为离线字符串断言，不发起网络请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripAdSegmentsFromM3U8 } from '../shared/ad-filter.mjs';
import { processMediaPlaylist } from '../shared/hls-rewrite.mjs';

const base = 'https://cdn.example.com/video/ep1/';

// 带 SCTE-35 CUE 窗的点播列表：中间一个广告块，前后是正文块。
// 正文总时长需明显大于广告块，避免触发「剔除占比超 50%」守卫。
const cuePlaylist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"
#EXTINF:30.0,
content-1.ts
#EXTINF:30.0,
content-2.ts
#EXTINF:30.0,
content-3.ts
#EXTINF:30.0,
content-4.ts
#EXT-X-DISCONTINUITY
#EXT-X-CUE-OUT:DURATION=30
#EXTINF:10.0,
ad-1.ts
#EXTINF:10.0,
ad-2.ts
#EXTINF:10.0,
ad-3.ts
#EXT-X-CUE-IN
#EXT-X-DISCONTINUITY
#EXTINF:30.0,
content-5.ts
#EXTINF:30.0,
content-6.ts
#EXTINF:30.0,
content-7.ts
#EXTINF:30.0,
content-8.ts
#EXT-X-ENDLIST
`;

// 广告特征 URL 块（无 CUE 标记）
const urlAdPlaylist = `#EXTM3U
#EXT-X-VERSION:3
#EXTINF:10.0,
content-a.ts
#EXTINF:10.0,
content-b.ts
#EXT-X-DISCONTINUITY
#EXTINF:10.0,
https://cdn.example.com/ad/preroll-1.ts
#EXTINF:10.0,
https://cdn.example.com/ad/preroll-2.ts
#EXT-X-DISCONTINUITY
#EXTINF:10.0,
content-c.ts
#EXT-X-ENDLIST
`;

// 无广告的正常点播流
const cleanPlaylist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"
#EXTINF:10.0,
seg-1.ts
#EXTINF:10.0,
seg-2.ts
#EXTINF:10.0,
seg-3.ts
#EXT-X-ENDLIST
`;

test('SCTE-35 广告块删除后不残留广告分片与空段', () => {
    const out = stripAdSegmentsFromM3U8(cuePlaylist);
    // 广告分片全部消失
    assert.ok(!out.includes('ad-1.ts'), 'ad-1.ts 应被删除');
    assert.ok(!out.includes('ad-2.ts'), 'ad-2.ts 应被删除');
    assert.ok(!out.includes('ad-3.ts'), 'ad-3.ts 应被删除');
    // 正文分片保留
    assert.ok(out.includes('content-1.ts'));
    assert.ok(out.includes('content-8.ts'));
    // CUE 标记作为 plain token 保留（不删标签，只删分片条目）
    assert.ok(out.includes('#EXT-X-CUE-OUT'));
    assert.ok(out.includes('#EXT-X-CUE-IN'));
});

test('广告特征 URL 块（preroll）被删除', () => {
    const out = stripAdSegmentsFromM3U8(urlAdPlaylist);
    assert.ok(!out.includes('/ad/preroll-1.ts'));
    assert.ok(!out.includes('/ad/preroll-2.ts'));
    assert.ok(out.includes('content-a.ts'));
    assert.ok(out.includes('content-c.ts'));
});

test('无广告流逐字节不变', () => {
    const out = stripAdSegmentsFromM3U8(cleanPlaylist);
    assert.equal(out, cleanPlaylist);
});

test('直播列表（无 ENDLIST）原样返回，不误删', () => {
    const live = cleanPlaylist.replace('#EXT-X-ENDLIST', '');
    const out = stripAdSegmentsFromM3U8(live);
    assert.equal(out, live);
});

test('KEY/MAP 与多码率语义不受剔除影响（经 hls-rewrite 重写后仍在）', () => {
    const rewritten = processMediaPlaylist(base + 'index.m3u8', cuePlaylist, { authQuery: '?auth=abc' });
    // KEY URI 被重写为代理路径（鉴权透传），且未被广告剔除删掉
    assert.ok(rewritten.includes('URI="/proxy/'), 'KEY URI 应被重写');
    assert.ok(rewritten.includes('key.bin'), 'KEY 地址仍在');
    // 正文分片被重写为代理路径
    assert.ok(rewritten.includes('/proxy/'));
    // 广告分片在重写前已被剔除
    assert.ok(!rewritten.includes('ad-1.ts'));
    assert.ok(!rewritten.includes('ad-2.ts'));
    // 正文分片仍被重写
    assert.ok(rewritten.includes('content-1.ts'));
});

test('守卫：会把分片删光时放弃（原样返回）', () => {
    // 整块都是广告特征 URL，且占全部分片 → 应触发 would-remove-all 守卫
    const allAd = `#EXTM3U
#EXT-X-VERSION:3
#EXTINF:10.0,
https://cdn.example.com/ad/a.ts
#EXTINF:10.0,
https://cdn.example.com/ad/b.ts
#EXT-X-ENDLIST
`;
    const out = stripAdSegmentsFromM3U8(allAd);
    assert.equal(out, allAd, '删光所有分片时应原样返回，保护直播/误判');
});

test('守卫：剔除占比超 50% 时放弃', () => {
    // 广告块 100s，正文 40s → 占比 >50%，应放弃
    const bigAd = `#EXTM3U
#EXT-X-VERSION:3
#EXTINF:20.0,
content-x.ts
#EXTINF:20.0,
content-y.ts
#EXT-X-DISCONTINUITY
#EXTINF:50.0,
https://cdn.example.com/ad/a.ts
#EXTINF:50.0,
https://cdn.example.com/ad/b.ts
#EXT-X-ENDLIST
`;
    const out = stripAdSegmentsFromM3U8(bigAd);
    assert.equal(out, bigAd, '广告占比超 50% 应视为误判、原样返回');
});
