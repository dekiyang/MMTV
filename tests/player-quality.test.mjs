// js/player.js 码率按高度记忆单测：vm 沙箱加载纯函数部分，不联网、不实例化播放器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const jsPath = fileURLToPath(new URL('../js/player.js', import.meta.url));
const code = readFileSync(jsPath, 'utf8');

// 提取纯函数区段（避免跑整个 player.js 的浏览器依赖）：
// 直接 eval 含函数定义的片段即可。
function loadPureFunctions() {
    const sandbox = {
        localStorage: { getItem: () => null, setItem: () => {} },
        console,
    };
    vm.createContext(sandbox);
    // 只跑我们新增的函数定义部分（从 BITRATE_LADDER 到 pickLevelIndexByHeight）
    const start = code.match(/\/\*\* 码率阶梯/).index;
    const end = code.indexOf('// 读取上次的音量');
    const snippet = code.slice(start, end);
    vm.runInContext(snippet, sandbox, { filename: 'player-pure.js' });
    return sandbox;
}

const ctx = loadPureFunctions();
const { inferHeightFromBitrate, levelHeight, pickLevelIndexByHeight } = ctx;

test('inferHeightFromBitrate：无 RESOLUTION 时按码率推断正确高度', () => {
    assert.equal(inferHeightFromBitrate(4500000), 1080);  // 4.5Mbps → 1080
    assert.equal(inferHeightFromBitrate(2500000), 720);   // 2.5Mbps → 720
    assert.equal(inferHeightFromBitrate(15000000), 2160); // 15Mbps → 4K
    assert.equal(inferHeightFromBitrate(100000), 144);    // 极低码率 → 兜底 144
    assert.equal(inferHeightFromBitrate(0), 0);
    assert.equal(inferHeightFromBitrate(null), 0);
    assert.equal(inferHeightFromBitrate(NaN), 0);
});

test('levelHeight：优先用 RESOLUTION，缺失时按码率推断', () => {
    assert.equal(levelHeight({ height: 1080, bitrate: 4000000 }), 1080);
    assert.equal(levelHeight({ height: undefined, bitrate: 4500000 }), 1080);
    assert.equal(levelHeight({}), 0);
});

test('pickLevelIndexByHeight：换到档位不同的源时选到不高于记忆高度的最近档', () => {
    // 记忆 1080；源 A 有 [4320, 2160, 1080, 720, 480] → 应选 1080（idx 2）
    const levelsA = [
        { height: 4320, bitrate: 30000000 },
        { height: 2160, bitrate: 15000000 },
        { height: 1080, bitrate: 4500000 },
        { height: 720, bitrate: 2500000 },
        { height: 480, bitrate: 1200000 },
    ];
    assert.equal(pickLevelIndexByHeight(levelsA, 1080), 2);

    // 换到源 B：只有 [2160, 720, 480]（没有 1080）→ 应选不高于 1080 的最高档 = 720（idx 1）
    const levelsB = [
        { height: 2160, bitrate: 15000000 },
        { height: 720, bitrate: 2500000 },
        { height: 480, bitrate: 1200000 },
    ];
    assert.equal(pickLevelIndexByHeight(levelsB, 1080), 1);

    // 换到源 C：只有 [4320, 2160]（都高于 1080）→ 取最低档 = 2160（idx 1）
    const levelsC = [
        { height: 4320, bitrate: 30000000 },
        { height: 2160, bitrate: 15000000 },
    ];
    assert.equal(pickLevelIndexByHeight(levelsC, 1080), 1);
});

test('pickLevelIndexByHeight：master 无 RESOLUTION 时按码率推断再匹配', () => {
    // 所有档位都没有 height，只有 bitrate：
    // 4.5M→1080, 2.5M→720, 1.2M→480。记忆 1080 → 应选 4.5M 那档（idx 0）
    const levels = [
        { height: undefined, bitrate: 4500000 },
        { height: undefined, bitrate: 2500000 },
        { height: undefined, bitrate: 1200000 },
    ];
    assert.equal(pickLevelIndexByHeight(levels, 1080), 0);
});

test('pickLevelIndexByHeight：未手动选过档（记忆为 0）时不干预（返回 -1）', () => {
    const levels = [{ height: 1080, bitrate: 4500000 }];
    assert.equal(pickLevelIndexByHeight(levels, 0), -1);
    assert.equal(pickLevelIndexByHeight(levels, -1080), -1);
    assert.equal(pickLevelIndexByHeight([], 1080), -1);
    // 档位完全拿不到高度 → 交给 ABR
    assert.equal(pickLevelIndexByHeight([{ height: undefined, bitrate: 0 }], 1080), -1);
});

test('行为验证：手动选 1080 → 换源到只有 720/480 的源应选 720；选自动清偏好', () => {
    // 模拟用户在源 A 选了 1080 档
    const sourceA = [
        { height: 1080, bitrate: 4500000 },
        { height: 720, bitrate: 2500000 },
    ];
    const chosenIndex = pickLevelIndexByHeight(sourceA, 1080);
    const rememberedHeight = levelHeight(sourceA[chosenIndex]); // 应=1080
    assert.equal(rememberedHeight, 1080);

    // 换到源 B：只有 720/480（无 1080）
    const sourceB = [
        { height: 720, bitrate: 2500000 },
        { height: 480, bitrate: 1200000 },
    ];
    const idxB = pickLevelIndexByHeight(sourceB, rememberedHeight);
    assert.equal(idxB, 0, '应选不高于 1080 的最高档 = 720（idx 0）');
    assert.equal(levelHeight(sourceB[idxB]), 720);

    // 换回源 A（多档）应回到 1080
    const idxBack = pickLevelIndexByHeight(sourceA, rememberedHeight);
    assert.equal(idxBack, 0);
    assert.equal(levelHeight(sourceA[idxBack]), 1080);

    // 选「自动」：偏好清零，下次不干预
    const cleared = 0;
    assert.equal(pickLevelIndexByHeight(sourceA, cleared), -1, '清偏好后返回 -1（ABR）');
});
