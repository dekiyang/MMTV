// 电视剧「最新」标签合并逻辑单测：withTvLatestTag
// 运行：node --test tests/douban-tv-latest.test.mjs
//
// 背景：远端 search_tags?type=tv 返回的合法 tag 不含「最新」，
// 直接覆盖 tvTags 会把前端补的「最新」冲掉。合并函数负责把它插到「热门」之后、去重、保序。
// js/douban.js 是浏览器全局脚本，用 vm 沙箱加载后取其 module.exports（与既有测试同一套路）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDouban() {
    const code = fs.readFileSync(path.join(ROOT, 'js/douban.js'), 'utf8');
    const sandbox = {
        window: {}, console,
        setTimeout, clearTimeout,
        localStorage: { getItem: () => null, setItem: () => {} },
        module: { exports: {} },
        document: {
            addEventListener: () => {},
            getElementById: () => null,
            querySelector: () => null,
            createElement: () => ({ style: {}, classList: { add(){}, remove(){} } })
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'js/douban.js' });
    return sandbox.module.exports;
}

const { withTvLatestTag, defaultTvTags } = loadDouban();

// 注意：js/douban.js 经 vm 沙箱加载，返回数组跨 realm，
// deepStrictEqual 按原型严格比对会失败，统一用 JSON 序列化比对。
const assertArrayEqual = (actual, expected) =>
    assert.equal(JSON.stringify(actual), JSON.stringify(expected));

// 远端真实返回（实测，不含「最新」）
const remoteTvTags = ['热门', '美剧', '英剧', '韩剧', '日剧', '国产剧', '港剧', '日本动画', '综艺', '纪录片'];

test('远端不含「最新」时，在「热门」之后插入「最新」', () => {
    const merged = withTvLatestTag(remoteTvTags);
    assertArrayEqual(merged, ['热门', '最新', '美剧', '英剧', '韩剧', '日剧', '国产剧', '港剧', '日本动画', '综艺', '纪录片']);
    // 远端其余标签顺序不变
    assertArrayEqual(merged.filter(t => t !== '最新'), remoteTvTags);
});

test('远端已含「最新」时不重复插入、保留其原位置', () => {
    const withLatest = ['热门', '美剧', '最新', '韩剧'];
    const merged = withTvLatestTag(withLatest);
    assert.equal(merged.filter(t => t === '最新').length, 1);
    assertArrayEqual(merged, withLatest);
});

test('远端无「热门」时，「最新」插到最前', () => {
    const merged = withTvLatestTag(['美剧', '韩剧']);
    assertArrayEqual(merged, ['最新', '美剧', '韩剧']);
});

test('空输入/非数组时返回只含「最新」的数组，不抛错', () => {
    assertArrayEqual(withTvLatestTag([]), ['最新']);
    assertArrayEqual(withTvLatestTag(null), ['最新']);
    assertArrayEqual(withTvLatestTag(undefined), ['最新']);
});

test('默认列表 defaultTvTags 本身含「最新」且紧跟「热门」', () => {
    assert.equal(defaultTvTags[0], '热门');
    assert.equal(defaultTvTags[1], '最新');
});
