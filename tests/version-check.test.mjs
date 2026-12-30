// 版本检查回退链单测：候选顺序 / URL 合法性 / 全失败返回 null / 非法版本号按失败处理
// 运行：node --test tests/version-check.test.mjs
//
// 不写会真实联网的测试：所有 fetch 均为注入的桩。
// js/version-check.js 是浏览器全局脚本（末尾带 module.exports 导出块），
// 这里用 vm 沙箱加载后取其 exports（与 tests/search-filter.test.mjs 同一套路）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadVersionCheck() {
    const code = fs.readFileSync(path.join(ROOT, 'js/version-check.js'), 'utf8');
    const sandbox = {
        window: {}, console,
        setTimeout, clearTimeout,
        // 预置 module 容器，供 version-check.js 尾部的 module.exports 导出块写入
        module: { exports: {} },
        // 浏览器全局在 Node 沙箱里不存在，提供空实现避免加载时报错
        document: {
            addEventListener: () => {},
            createElement: () => ({ style: {} }),
            head: { appendChild: () => {} }
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'js/version-check.js' });
    return sandbox.module.exports;
}

const { VERSION_LATEST_CANDIDATES, fetchLatestVersion, isValidVersionText, VERSION_CONFIG } = loadVersionCheck();

// --- 候选列表：顺序与 URL 合法性 ---

test('候选列表按 直连 → jsDelivr CDN → ghfast代理 顺序排列', () => {
    assert.equal(VERSION_LATEST_CANDIDATES.length, 3);
    assert.equal(VERSION_LATEST_CANDIDATES[0], 'https://raw.githubusercontent.com/dekiyang/MMTV/main/VERSION.txt');
    assert.equal(VERSION_LATEST_CANDIDATES[1], 'https://cdn.jsdelivr.net/gh/dekiyang/MMTV@main/VERSION.txt');
    assert.equal(VERSION_LATEST_CANDIDATES[2], 'https://ghfast.top/raw.githubusercontent.com/dekiyang/MMTV/main/VERSION.txt');
});

test('每个候选都是合法 https URL 且指向同一文件', () => {
    for (const url of VERSION_LATEST_CANDIDATES) {
        const u = new URL(url);
        assert.equal(u.protocol, 'https:', url);
        assert.ok(u.pathname.endsWith('/VERSION.txt'), url);
    }
});

test('超时为短超时（≤5s）', () => {
    assert.ok(VERSION_CONFIG.FETCH_TIMEOUT <= 5000, VERSION_CONFIG.FETCH_TIMEOUT);
});

// --- fetchLatestVersion：顺序尝试与降级 ---

// 构造一个“依次失败/成功”的桩 fetch，返回 { ok, text } 或抛错
function makeStubFetch(behavior) {
    const calls = [];
    const fn = async (url) => {
        calls.push(url);
        const b = behavior[url];
        if (b instanceof Error) throw b;
        return { ok: b.ok, text: async () => b.body };
    };
    return { fn, calls };
}

const GOOD = '202612292051';

test('第一个候选成功即返回其内容，且不再请求后续候选', async () => {
    const { fn, calls } = makeStubFetch({
        [VERSION_LATEST_CANDIDATES[0]]: { ok: true, body: GOOD }
    });
    const result = await fetchLatestVersion(fn);
    assert.equal(result, GOOD);
    assert.deepEqual(calls, [VERSION_LATEST_CANDIDATES[0]]);
});

test('前面候选失败时按顺序回退到下一个成功候选', async () => {
    const { fn, calls } = makeStubFetch({
        [VERSION_LATEST_CANDIDATES[0]]: new Error('dns fail'),
        [VERSION_LATEST_CANDIDATES[1]]: { ok: true, body: GOOD }
    });
    const result = await fetchLatestVersion(fn);
    assert.equal(result, GOOD);
    assert.deepEqual(calls, [VERSION_LATEST_CANDIDATES[0], VERSION_LATEST_CANDIDATES[1]]);
});

test('全部候选失败时返回 null（静默降级）', async () => {
    const { fn, calls } = makeStubFetch({
        [VERSION_LATEST_CANDIDATES[0]]: new Error('dns fail'),
        [VERSION_LATEST_CANDIDATES[1]]: { ok: false, body: '' },
        [VERSION_LATEST_CANDIDATES[2]]: new Error('timeout')
    });
    const result = await fetchLatestVersion(fn);
    assert.equal(result, null);
    assert.equal(calls.length, 3);
});

// --- 版本号合法性：非法内容按失败处理（继续下一个候选） ---

test('候选返回非法版本号时跳过，并回退到下一个合法候选', async () => {
    const { fn } = makeStubFetch({
        [VERSION_LATEST_CANDIDATES[0]]: { ok: true, body: 'not-a-version' },
        [VERSION_LATEST_CANDIDATES[1]]: { ok: true, body: GOOD }
    });
    const result = await fetchLatestVersion(fn);
    assert.equal(result, GOOD);
});

test('全部候选都是非法版本号时返回 null', async () => {
    const { fn } = makeStubFetch({
        [VERSION_LATEST_CANDIDATES[0]]: { ok: true, body: '2026-12-29' },
        [VERSION_LATEST_CANDIDATES[1]]: { ok: true, body: '' },
        [VERSION_LATEST_CANDIDATES[2]]: { ok: true, body: '12345' }
    });
    const result = await fetchLatestVersion(fn);
    assert.equal(result, null);
});

test('isValidVersionText：仅 12 位数字通过', () => {
    assert.equal(isValidVersionText('202612292051'), true);
    assert.equal(isValidVersionText(' 202612292051\n'), true); // 允许两端空白
    assert.equal(isValidVersionText('2026-12-29'), false);
    assert.equal(isValidVersionText('20261229205'), false);   // 11 位
    assert.equal(isValidVersionText('2026122920510'), false); // 13 位
    assert.equal(isValidVersionText(''), false);
    assert.equal(isValidVersionText(null), false);
    assert.equal(isValidVersionText(undefined), false);
});
