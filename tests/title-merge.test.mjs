// 标题合并测试：mergeDuplicateTitles（app.js）+ filterResultsBySource（search.js）兼容 source_codes。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function loadBoth() {
    const sandbox = {
        window: {},
        localStorage: { getItem: () => null },
        API_CONFIG: { search: { path: '', pagePath: '', headers: {}, maxPages: 5 } },
        API_SITES: {},
        getCustomApiInfo: () => null,
        ProxyAuth: null,
        PROXY_URL: '/proxy/',
        fetch: () => Promise.reject(new Error('no network')),
        console,
    };
    vm.createContext(sandbox);
    // 先跑 search.js（提供 titleDedupKey / filterResultsBySource）
    vm.runInContext(readFileSync(fileURLToPath(new URL('../js/search.js', import.meta.url)), 'utf8'), sandbox);
    // 再跑 app.js 的 mergeDuplicateTitles（只需函数本体）。
    // 用正则按函数名截取，兼容 CRLF/LF（不要写死 \n 锚点）。
    const appCode = readFileSync(fileURLToPath(new URL('../js/app.js', import.meta.url)), 'utf8');
    const fnMatch = appCode.match(/function mergeDuplicateTitles\(results\)\s*\{[\s\S]*?\r?\n\}/);
    if (!fnMatch) throw new Error('mergeDuplicateTitles 函数未找到');
    vm.runInContext(fnMatch[0], sandbox);
    return sandbox;
}

const ctx = loadBoth();

test('两个源同名片（主标题+年份一致）合并为一条', () => {
    const results = [
        { vod_name: '三体(2024)', source_code: 'zy360', source_name: '360资源', vod_id: '1' },
        { vod_name: '三体（2024）', source_code: 'bfzy', source_name: '暴风', vod_id: '2' },
    ];
    const merged = ctx.mergeDuplicateTitles(results);
    assert.equal(merged.length, 1, '应合并为一条');
    assert.equal(JSON.stringify(merged[0].source_codes.sort()), JSON.stringify(['bfzy', 'zy360']));
    assert.equal(merged[0].source_code, 'zy360', 'source_code 指向第一个源');
    assert.equal(merged[0].vod_id, '1', '其他字段取第一条');
});

test('不同年份不合并', () => {
    const results = [
        { vod_name: '三体(2024)', source_code: 'zy360', source_name: '360资源' },
        { vod_name: '三体(2020)', source_code: 'bfzy', source_name: '暴风' },
    ];
    const merged = ctx.mergeDuplicateTitles(results);
    assert.equal(merged.length, 2, '不同年份应保留两条');
});

test('无年份时只有完整标题一致才合并', () => {
    const results = [
        { vod_name: '流浪地球', source_code: 'zy360', source_name: '360资源' },
        { vod_name: '流浪地球', source_code: 'bfzy', source_name: '暴风' },
        { vod_name: '流浪地球2', source_code: 'ruyi', source_name: '如意' },
    ];
    const merged = ctx.mergeDuplicateTitles(results);
    assert.equal(merged.length, 2, '流浪地球合并为一条，流浪地球2 单独一条');
});

test('filterResultsBySource：合并卡按 source_codes 匹配', () => {
    const merged = [
        { vod_name: '三体', source_code: 'zy360', source_codes: ['zy360', 'bfzy'], source_name: '360资源' },
        { vod_name: '其他', source_code: 'ruyi', source_name: '如意' },
    ];
    assert.equal(ctx.filterResultsBySource(merged, 'zy360').length, 1);
    assert.equal(ctx.filterResultsBySource(merged, 'bfzy').length, 1, '合并卡的第二个源也能命中');
    assert.equal(ctx.filterResultsBySource(merged, 'ruyi').length, 1);
    assert.equal(ctx.filterResultsBySource(merged, 'all').length, 2);
    assert.equal(ctx.filterResultsBySource(merged, 'unknown').length, 0);
});

test('单源卡（无 source_codes）按 source_code 匹配（向后兼容）', () => {
    const results = [
        { vod_name: 'A', source_code: 'zy360', source_name: '360资源' },
        { vod_name: 'B', source_code: 'bfzy', source_name: '暴风' },
    ];
    assert.equal(ctx.filterResultsBySource(results, 'zy360').length, 1);
    assert.equal(ctx.filterResultsBySource(results, 'bfzy').length, 1);
});

test('空输入/非数组返回空数组', () => {
    assert.equal(JSON.stringify(ctx.mergeDuplicateTitles([])), '[]');
    assert.equal(JSON.stringify(ctx.mergeDuplicateTitles(null)), '[]');
    assert.equal(JSON.stringify(ctx.filterResultsBySource(null, 'all')), '[]');
});
