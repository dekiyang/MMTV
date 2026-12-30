// HLS 播放列表广告分片剔除（纯逻辑，无网络）。
//
// 移植自 MoonTV（MIT, © LunaTechLab）src/lib/ad-filter.ts 的「结构特征」部分。
// 原文：https://github.com/Stardm0/MoonTV/blob/main/src/lib/ad-filter.ts
// 仅保留可在代理层离线判定的结构规则；媒体参数探测（需 Range 读分片本体）
// 与结论缓存不移植（代理层是无状态函数调用，缓存由各端平台自管）。
//
// 判定以「块」为单位（两个 #EXT-X-DISCONTINUITY 之间），命中任一即视为广告：
//  1. 块内所有分片都落在 SCTE-35 广告窗内（#EXT-X-CUE-OUT 之后、CUE-IN 之前）；
//  2. 块内所有分片 URL 都带广告特征词（/ad/、preroll、guanggao 等）；
//  3. 短块（≤90s）里部分分片带广告特征 URL；
//  4. 被两侧长内容（≥4 倍时长）夹住的 ≤30s 中插短块。
//
// 安全性（与上游一致）：
//  - 仅处理含 #EXT-X-ENDLIST 的点播列表，直播/主列表原样返回；
//  - 单块超过 5 分钟不判广告；
//  - 剔除时长超过总时长 50%、或会把分片删光时放弃；
//  - #EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA 等标签永不删除；
//  - 只删命中块的分片条目（连同其 #EXTINF 等绑定标签），不残留空块。

/** 强广告特征：必须出现在路径/文件名的分隔边界上，避免 shadow 误判 */
const AD_URL_PATTERN =
    /(^|[/_.-])(ad|ads|adv|advert|advertisement|advertising|guanggao|preroll|pre-roll|midroll|mid-roll|commercial|cueout|cue-out)([/_.-]|$)/i;

/** 单个广告块的时长上限（秒），超过更可能是正文 */
const MAX_AD_BLOCK_SECONDS = 300;
/** 短块阈值（秒）：局部命中广告特征即可判定 */
const SHORT_BLOCK_SECONDS = 90;
/** 中插短块阈值（秒）：被两侧长内容夹住才判广告 */
const SANDWICHED_AD_SECONDS = 30;
/** 两侧正文至少是短块的多少倍才判定为中插广告 */
const SANDWICHED_CONTENT_RATIO = 4;
/** 最多允许剔除的时长占比，超过则视为规则误判 */
const MAX_REMOVED_RATIO = 0.5;

/** 与具体分片绑定、可随分片一起删除的标签 */
const SEGMENT_TAGS = [
    '#EXTINF:',
    '#EXT-X-BYTERANGE:',
    '#EXT-X-PROGRAM-DATE-TIME:',
    '#EXT-X-GAP',
    '#EXT-X-BITRATE:',
];

function isSegmentTag(line) {
    return SEGMENT_TAGS.some(tag => line.startsWith(tag));
}

/**
 * 把点播媒体播放列表切成 token 与块。
 * @returns {null|{tokens:Array, blocks:Array, totalDuration:number, totalSegments:number}}
 *          直播/主列表/无分片列表返回 null（调用方应原样返回）
 */
function analyzePlaylist(content) {
    if (!content) return null;
    // 主播放列表没有分片，交给子列表处理
    if (content.includes('#EXT-X-STREAM-INF')) return null;
    // 直播列表不做处理（每次刷新都会触发，纯噪音）
    if (!content.includes('#EXT-X-ENDLIST')) return null;

    const lines = content.split('\n');
    const tokens = [];
    const blocks = new Map();

    let blockId = 0;
    let pending = [];
    let pendingDuration = 0;
    /** 当前分片是否处于 SCTE-35 广告窗内（CUE-OUT 之后、CUE-IN 之前） */
    let cueWindow = false;

    const ensureBlock = (id) => {
        if (!blocks.has(id)) {
            blocks.set(id, {
                id,
                duration: 0,
                uris: [],
                cueSegments: 0,
                segmentCount: 0,
            });
        }
        return blocks.get(id);
    };

    const flushPending = () => {
        if (pending.length === 0) return;
        tokens.push({ kind: 'plain', lines: pending });
        pending = [];
        pendingDuration = 0;
    };

    for (const rawLine of lines) {
        const line = rawLine.trim();

        if (!line) {
            pending.push(rawLine);
            continue;
        }

        if (line.startsWith('#EXT-X-DISCONTINUITY')) {
            flushPending();
            blockId += 1;
            tokens.push({ kind: 'plain', lines: [rawLine] });
            continue;
        }

        if (line.startsWith('#EXT-X-CUE-OUT')) {
            cueWindow = true;
            tokens.push({ kind: 'plain', lines: [rawLine] });
            continue;
        }
        if (line.startsWith('#EXT-X-CUE-IN')) {
            cueWindow = false;
            tokens.push({ kind: 'plain', lines: [rawLine] });
            continue;
        }

        if (line.startsWith('#')) {
            // 只有绑定到具体分片的标签跟随分片，其余（KEY/MAP/版本等）一律保留
            if (isSegmentTag(line)) {
                if (line.startsWith('#EXTINF:')) {
                    pendingDuration = Number.parseFloat(line.slice('#EXTINF:'.length)) || 0;
                }
                pending.push(rawLine);
            } else {
                flushPending();
                tokens.push({ kind: 'plain', lines: [rawLine] });
            }
            continue;
        }

        // 分片地址
        const block = ensureBlock(blockId);
        block.duration += pendingDuration;
        block.uris.push(line);
        block.segmentCount += 1;
        if (cueWindow) block.cueSegments += 1;

        tokens.push({
            kind: 'segment',
            lines: [...pending, rawLine],
            uri: line,
            duration: pendingDuration,
            blockId,
        });
        pending = [];
        pendingDuration = 0;
    }
    flushPending();

    const ordered = Array.from(blocks.values())
        .filter(block => block.segmentCount > 0)
        .sort((a, b) => a.id - b.id);

    let totalDuration = 0;
    let totalSegments = 0;
    ordered.forEach((block) => {
        totalDuration += block.duration;
        totalSegments += block.segmentCount;
    });

    return { tokens, blocks: ordered, totalDuration, totalSegments };
}

function isAdBlock(block) {
    if (block.segmentCount === 0 || block.duration <= 0) return false;
    if (block.duration > MAX_AD_BLOCK_SECONDS) return false;

    // 整块都在 SCTE-35 广告窗内：最可靠的信号
    if (block.cueSegments > 0 && block.cueSegments === block.segmentCount) {
        return true;
    }

    const hits = block.uris.filter(uri => AD_URL_PATTERN.test(uri)).length;
    if (hits === 0) return false;
    // 整个块都是广告地址，或短块里出现广告地址
    return hits === block.uris.length || block.duration <= SHORT_BLOCK_SECONDS;
}

/** 结构特征判定：CUE 广告窗 / 广告特征 URL / 被长内容夹住的短块 */
function detectStructuralAdBlocks(blocks) {
    const adBlocks = new Set();
    blocks.forEach((block) => {
        if (isAdBlock(block)) adBlocks.add(block.id);
    });

    // 被两侧长内容夹住的短块（无 CUE / 无 URL 特征的中插广告）
    blocks.forEach((block, index) => {
        if (adBlocks.has(block.id)) return;
        if (block.duration <= 0 || block.duration > SANDWICHED_AD_SECONDS) return;
        const prev = index > 0 ? blocks[index - 1] : null;
        const next = index < blocks.length - 1 ? blocks[index + 1] : null;
        // 只处理中插：首块可能是片头、末块可能是片尾，不做无依据的删除
        if (!prev || !next) return;
        if (
            prev.duration >= block.duration * SANDWICHED_CONTENT_RATIO &&
            next.duration >= block.duration * SANDWICHED_CONTENT_RATIO
        ) {
            adBlocks.add(block.id);
        }
    });

    return adBlocks;
}

/**
 * 从点播 HLS 媒体播放列表中移除广告分片（结构特征）。
 *
 * 只删除命中广告块的分片条目（连同其 #EXTINF 等绑定标签），其余标签
 * （#EXT-X-KEY / #EXT-X-MAP / #EXT-X-ENDLIST / #EXT-X-DISCONTINUITY）原样保留。
 *
 * @param {string} content 媒体播放列表文本
 * @returns {string} 过滤后的播放列表；无法安全判定 / 无广告时原样返回
 */
export function stripAdSegmentsFromM3U8(content) {
    if (!content) return content;
    const analyzed = analyzePlaylist(content);
    if (!analyzed) return content;

    const adBlocks = detectStructuralAdBlocks(analyzed.blocks);
    if (adBlocks.size === 0) return content;

    // 守卫：不许删光、删除占比不超过 50%
    let removedSegments = 0;
    let removedDuration = 0;
    analyzed.blocks.forEach((block) => {
        if (!adBlocks.has(block.id)) return;
        removedSegments += block.segmentCount;
        removedDuration += block.duration;
    });
    if (removedSegments === 0) return content;
    if (removedSegments >= analyzed.totalSegments) return content;
    if (analyzed.totalDuration > 0 && removedDuration / analyzed.totalDuration > MAX_REMOVED_RATIO) {
        return content;
    }

    const kept = [];
    for (const token of analyzed.tokens) {
        if (token.kind === 'segment' && adBlocks.has(token.blockId)) continue;
        kept.push(...token.lines);
    }
    return kept.join('\n');
}
