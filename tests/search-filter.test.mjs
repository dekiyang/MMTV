// 来源筛选纯函数单测：filterResultsBySource(results, sourceKey)
// 运行：node --test tests/search-filter.test.mjs
//
// 断言：
//   1. sourceKey='all' 返回全量（且为原数组引用，不做拷贝）
//   2. 指定源（source_code）只保留该源条目，保持原顺序
//   3. 未知源 key 返回空数组
//   4. 空输入（null / undefined / 非数组）返回空数组且不抛错
//
// js/search.js 是浏览器全局脚本（无 export），这里用 vm 沙箱加载后取全局函数。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadFilterResultsBySource() {
    const code = fs.readFileSync(path.join(ROOT, 'js/search.js'), 'utf8');
    const sandbox = { window: {}, console };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'js/search.js' });
    return sandbox.filterResultsBySource;
}

const results = [
    { vod_name: '甲', source_code: 'zy360', source_name: '360资源' },
    { vod_name: '乙', source_code: 'bfzy', source_name: '暴风资源' },
    { vod_name: '丙', source_code: 'zy360', source_name: '360资源' },
    { vod_name: '丁', source_code: 'dyttzy', source_name: '电影天堂资源' },
];

test("'all' 返回全量且保持原引用", () => {
    const fn = loadFilterResultsBySource();
    assert.equal(fn(results, 'all'), results);
    assert.deepEqual(fn(results, 'all'), results);
});

test('指定源只保留该源条目并保持顺序', () => {
    const fn = loadFilterResultsBySource();
    const filtered = fn(results, 'zy360');
    assert.deepEqual(filtered.map(r => r.vod_name), ['甲', '丙']);
    assert.ok(filtered.every(r => r.source_code === 'zy360'));
});

test('未知源返回空数组', () => {
    const fn = loadFilterResultsBySource();
    // 注意：js/search.js 经 vm 沙箱加载，返回数组跨 realm，
    // 不能用 deepStrictEqual 比原型，只断言长度与数组形态。
    const unknown = fn(results, 'not-a-source');
    const emptyKey = fn(results, '');
    assert.ok(Array.isArray(unknown) && unknown.length === 0);
    assert.ok(Array.isArray(emptyKey) && emptyKey.length === 0);
});

test('空输入（null/undefined/非数组）返回空数组且不抛错', () => {
    const fn = loadFilterResultsBySource();
    for (const bad of [null, undefined, '不是数组']) {
        const out = fn(bad, 'all');
        assert.ok(Array.isArray(out) && out.length === 0, `输入 ${String(bad)} 应返回空数组`);
    }
    assert.equal(fn([], 'zy360').length, 0);
});
