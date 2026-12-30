// js/search.js 标题归一化单测：vm 沙箱加载（浏览器全局函数），不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const jsPath = fileURLToPath(new URL('../js/search.js', import.meta.url));
const code = readFileSync(jsPath, 'utf8');

function loadSearch() {
    const sandbox = {
        window: {},
        localStorage: { getItem: () => null },
        API_CONFIG: { search: { path: '', pagePath: '', headers: {}, maxPages: 5 } },
        API_SITES: {},
        getCustomApiInfo: () => null,
        ProxyAuth: null,
        PROXY_URL: '/proxy/',
        fetch: () => Promise.reject(new Error('no network in test')),
        console,
    };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'search.js' });
    return sandbox;
}

const ctx = loadSearch();
const { normalizeTitle, getMainTitle, titleDedupKey, filterResultsBySource } = ctx;

test('全角括号归一：三体(2024) 与 三体（2024）归一后一致', () => {
    assert.equal(normalizeTitle('三体(2024)'), normalizeTitle('三体（2024）'));
    assert.equal(normalizeTitle('三体(2024)'), '三体(2024)');
});

test('空白归一：首尾/多空格/全角括号空格压缩', () => {
    assert.equal(normalizeTitle('  三体　（2024）  '), '三体(2024)');
    assert.equal(normalizeTitle('三体 ( 2024 )'), '三体(2024)');
});

test('不同年份不合并：三体(2024) vs 三体(2020) 去重键不同', () => {
    assert.notEqual(titleDedupKey('三体(2024)'), titleDedupKey('三体(2020)'));
    assert.equal(titleDedupKey('三体(2024)'), titleDedupKey('三体（2024）'));
});

test('主标题提取：年份注释不参与主标题竞争', () => {
    assert.equal(getMainTitle('三体(2024)'), '三体');
    assert.equal(getMainTitle('名侦探柯南：黑铁的鱼影'), '名侦探柯南');
});

test('去重键：无年份时只按主标题', () => {
    assert.equal(titleDedupKey('流浪地球'), titleDedupKey('流浪地球'));
    assert.equal(titleDedupKey('流浪地球'), titleDedupKey('流浪地球'));
});

test('回归：filterResultsBySource 行为不变', () => {
    const results = [
        { source_code: 'zy360' },
        { source_code: 'bfzy' },
        { source_code: 'zy360' },
    ];
    assert.equal(filterResultsBySource(results, 'all').length, 3);
    assert.equal(filterResultsBySource(results, 'zy360').length, 2);
    assert.equal(filterResultsBySource(results, 'unknown').length, 0);
    // vm 沙箱内的 Array 与 Node 外层非同构，用 JSON 比较
    assert.equal(JSON.stringify(filterResultsBySource([], 'all')), '[]');
    assert.equal(JSON.stringify(filterResultsBySource(null, 'unknown')), '[]');
});
