// 画质菜单真实链路验证：vm 沙箱模拟 ArtPlayer setting.add，
// 验证 selector 列表、onSelect 行为（选档写偏好/自动清偏好）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const jsPath = fileURLToPath(new URL('../js/player.js', import.meta.url));
const code = readFileSync(jsPath, 'utf8');

function loadPlayer(levelHeights) {
    // 收集 setting.add 调用
    const addedItems = [];
    const storage = {};
    const sandbox = {
        localStorage: {
            getItem: (k) => storage[k] ?? null,
            setItem: (k, v) => { storage[k] = String(v); },
        },
        window: {},
        console,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);

    // 加载我们关心的区段：从 BITRATE_LADDER 到 savePlayerPrefs 结束
    const start = code.indexOf('/** 码率阶梯');
    const end = code.indexOf('// 音量 / 静音 / 倍速变化时写回');
    // 预定义 playerPrefs 与 PLAYER_PREFS_KEY（player.js 顶部的全局状态）
    sandbox.playerPrefs = { volume: 0.8, muted: false, rate: 1, qualityHeight: 0 };
    sandbox.PLAYER_PREFS_KEY = 'playerPreferences';
    vm.runInContext(code.slice(start, end), sandbox);

    // 构造模拟 hls
    const levels = levelHeights.map(h => ({ height: h, bitrate: h * 4000 }));
    const hls = { levels, currentLevel: -1 };
    // 构造模拟 art
    const art = {
        setting: {
            add(item) { addedItems.push(item); },
            items: [],
        },
    };
    sandbox.art = art;
    sandbox.hls = hls;

    // 调用 setupQualityMenu
    sandbox.setupQualityMenu(hls);
    return { addedItems, hls, storage, sandbox };
}

test('3 档流：注册「画质」项，selector = [自动,1080P,720P,480P]', () => {
    const { addedItems } = loadPlayer([1080, 720, 480]);
    assert.equal(addedItems.length, 1);
    assert.equal(addedItems[0].html, '画质');
    // selector 是对象数组，取 html 字段
    assert.equal(JSON.stringify(addedItems[0].selector.map(s => s.html)), JSON.stringify(['自动', '1080P', '720P', '480P']));
    assert.equal(typeof addedItems[0].onSelect, 'function');
});

test('选 1080P（value=0）→ currentLevel=0 且写入 qualityHeight=1080', () => {
    const { addedItems, hls, storage } = loadPlayer([1080, 720, 480]);
    // selector[1] = 1080P, value=0（level index）
    addedItems[0].onSelect(addedItems[0].selector[1]);
    assert.equal(hls.currentLevel, 0);
    const prefs = JSON.parse(storage['playerPreferences'] || '{}');
    assert.equal(prefs.qualityHeight, 1080);
});

test('选「自动」（value=-1）→ currentLevel=-1 且清偏好', () => {
    const { addedItems, hls, storage } = loadPlayer([1080, 720, 480]);
    // 先手动设个偏好
    storage['playerPreferences'] = JSON.stringify({ qualityHeight: 1080 });
    // selector[0] = 自动, value=-1
    addedItems[0].onSelect(addedItems[0].selector[0]);
    assert.equal(hls.currentLevel, -1);
    const prefs = JSON.parse(storage['playerPreferences']);
    assert.equal(prefs.qualityHeight, 0);
});

test('单档流：不注册画质项（隐藏）', () => {
    const { addedItems } = loadPlayer([1080]);
    assert.equal(addedItems.length, 0, '单档不显示画质菜单');
});

test('无 RESOLUTION 时用推断高度命名档位', () => {
    // 所有档位 height=0（无 RESOLUTION），只有 bitrate
    const storage = {};
    const sandbox = {
        localStorage: {
            getItem: (k) => storage[k] ?? null,
            setItem: (k, v) => { storage[k] = String(v); },
        },
        window: {},
        console,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const start = code.indexOf('/** 码率阶梯');
    const end = code.indexOf('// 音量 / 静音 / 倍速变化时写回');
    vm.runInContext(code.slice(start, end), sandbox);

    // 档位只有 bitrate：4.5M, 2.5M, 1.2M → 推断 1080, 720, 480
    const levels = [
        { height: undefined, bitrate: 4500000 },
        { height: undefined, bitrate: 2500000 },
        { height: undefined, bitrate: 1200000 },
    ];
    const hls = { levels, currentLevel: -1 };
    const addedItems = [];
    sandbox.art = { setting: { add: (item) => addedItems.push(item), items: [] } };
    sandbox.setupQualityMenu(hls);
    assert.equal(addedItems[0].selector[1].html, '1080P', '4.5M 推断为 1080P');
    assert.equal(addedItems[0].selector[2].html, '720P', '2.5M 推断为 720P');
    assert.equal(addedItems[0].selector[3].html, '480P', '1.2M 推断为 480P');
});

test('换源到档位不同的源：重注册新 selector（key 变了）', () => {
    const storage = {};
    const sandbox = {
        localStorage: {
            getItem: (k) => storage[k] ?? null,
            setItem: (k, v) => { storage[k] = String(v); },
        },
        window: {},
        console,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const start = code.indexOf('/** 码率阶梯');
    const end = code.indexOf('// 音量 / 静音 / 倍速变化时写回');
    vm.runInContext(code.slice(start, end), sandbox);

    const addedItems = [];
    sandbox.art = { setting: { add: (item) => addedItems.push(item), items: [] } };

    // 源 A：1080/720/480
    sandbox.setupQualityMenu({ levels: [{height:1080},{height:720},{height:480}], currentLevel: -1 });
    // 源 B：只有 720/480（换源后）
    sandbox.setupQualityMenu({ levels: [{height:720},{height:480}], currentLevel: -1 });
    assert.equal(addedItems.length, 2, '换源后应重注册');
    assert.equal(JSON.stringify(addedItems[1].selector.map(s=>s.html)), JSON.stringify(['自动', '720P', '480P']));
});

test('level 无 height/bitrate：selector 文案为「档位 N」，不出现 undefined', () => {
    const storage = {};
    const sandbox = {
        localStorage: {
            getItem: (k) => storage[k] ?? null,
            setItem: (k, v) => { storage[k] = String(v); },
        },
        window: {},
        console,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const start = code.indexOf('/** 码率阶梯');
    const end = code.indexOf('// 音量 / 静音 / 倍速变化时写回');
    sandbox.playerPrefs = { volume: 0.8, muted: false, rate: 1, qualityHeight: 0 };
    sandbox.PLAYER_PREFS_KEY = 'playerPreferences';
    vm.runInContext(code.slice(start, end), sandbox);

    // 三档都无 height 无 bitrate
    const levels = [{}, {}, {}];
    const hls = { levels, currentLevel: -1 };
    const addedItems = [];
    sandbox.art = { setting: { add: (item) => addedItems.push(item), items: [] } };
    sandbox.setupQualityMenu(hls);

    const htmls = addedItems[0].selector.map(s => s.html);
    assert.equal(JSON.stringify(htmls), JSON.stringify(['自动', '档位 1', '档位 2', '档位 3']));
    // 不得有 undefined
    assert.ok(htmls.every(h => typeof h === 'string' && h.length > 0), '所有档位文案非空字符串');
});

test('onSelect 返回确定字符串（不是 undefined），避免 ArtPlayer 把 tooltip 设成 undefined', () => {
    const storage = {};
    const sandbox = {
        localStorage: {
            getItem: (k) => storage[k] ?? null,
            setItem: (k, v) => { storage[k] = String(v); },
        },
        window: {},
        console,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const start = code.indexOf('/** 码率阶梯');
    const end = code.indexOf('// 音量 / 静音 / 倍速变化时写回');
    sandbox.playerPrefs = { volume: 0.8, muted: false, rate: 1, qualityHeight: 0 };
    sandbox.PLAYER_PREFS_KEY = 'playerPreferences';
    vm.runInContext(code.slice(start, end), sandbox);

    const levels = [{height:1080}, {height:720}, {height:480}];
    const hls = { levels, currentLevel: -1 };
    const addedItems = [];
    sandbox.art = { setting: { add: (item) => addedItems.push(item), items: [] } };
    sandbox.setupQualityMenu(hls);

    const item = addedItems[0];
    // 选 720P（value=1）
    const ret720 = item.onSelect(item.selector[2]);
    assert.equal(typeof ret720, 'string', 'onSelect 返回字符串');
    assert.equal(ret720, '720P', '返回 720P 文案');
    // 选自动（value=-1）
    const retAuto = item.onSelect(item.selector[0]);
    assert.equal(retAuto, '自动', '返回自动文案');
    // 不得返回 undefined
    assert.ok(ret720 !== undefined && retAuto !== undefined);
});

test('程序化同步 UI（syncQualityMenuUI）不触发 onSelect、不改偏好、不改 currentLevel', () => {
    const storage = {};
    const sandbox = {
        localStorage: {
            getItem: (k) => storage[k] ?? null,
            setItem: (k, v) => { storage[k] = String(v); },
        },
        window: {},
        console,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const start = code.indexOf('/** 码率阶梯');
    const end = code.indexOf('// 音量 / 静音 / 倍速变化时写回');
    sandbox.playerPrefs = { volume: 0.8, muted: false, rate: 1, qualityHeight: 1080 };
    sandbox.PLAYER_PREFS_KEY = 'playerPreferences';
    vm.runInContext(code.slice(start, end), sandbox);

    // 模拟 ArtPlayer setting.check：记录被 check 的 selector 项
    const checkCalls = [];
    const levels = [{height:1080}, {height:720}, {height:480}];
    const hls = { levels, currentLevel: -1 };
    const addedItems = [];
    sandbox.art = {
        setting: {
            add: (item) => { addedItems.push(item); item.items = []; },
            check: (sel) => checkCalls.push(sel),
            items: [],
        },
    };
    sandbox.setupQualityMenu(hls);

    // 记录初始偏好与 currentLevel
    const prefsBefore = JSON.parse(storage['playerPreferences'] || '{}');
    const levelBefore = hls.currentLevel;

    // 应用偏好后：currentLevel 被外部设为 0（1080档），然后调用 syncQualityMenuUI
    hls.currentLevel = 0;
    sandbox.syncQualityMenuUI(hls);

    // 1. check 被调用，且选中的是 selector[1]（1080P 档）
    assert.equal(checkCalls.length, 1, 'setting.check 被调用一次');
    assert.equal(checkCalls[0].html, '1080P', 'check 选中 1080P 档');

    // 2. 偏好未被改写（qualityHeight 仍是 1080，没被 onSelect 重写）
    const prefsAfter = JSON.parse(storage['playerPreferences'] || '{}');
    assert.equal(prefsAfter.qualityHeight, prefsBefore.qualityHeight, '偏好未被同步过程改写');

    // 3. currentLevel 未被同步过程改动
    assert.equal(hls.currentLevel, 0, 'currentLevel 未被同步过程改动');

    // 4. currentLevel=-1（自动）时，check 选中 selector[0]（自动）
    checkCalls.length = 0;
    hls.currentLevel = -1;
    sandbox.syncQualityMenuUI(hls);
    assert.equal(checkCalls[0].html, '自动', '自动时 check 选中「自动」项');
});
