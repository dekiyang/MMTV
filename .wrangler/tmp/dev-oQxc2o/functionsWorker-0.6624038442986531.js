var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// .wrangler/tmp/pages-HGHiFL/functionsWorker-0.6624038442986531.mjs
var __defProp2 = Object.defineProperty;
var __name2 = /* @__PURE__ */ __name((target, value) => __defProp2(target, "name", { value, configurable: true }), "__name");
async function sha256(message) {
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest("SHA-256", msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(sha256, "sha256");
__name2(sha256, "sha256");
var AUTH_MAX_AGE_MS = 10 * 60 * 1e3;
var FAILURE_TEXT = {
  "missing-expected-hash": "\u670D\u52A1\u7AEF\u7F3A\u5C11\u5BC6\u7801\u54C8\u5E0C",
  "hash-mismatch": "\u5BC6\u7801\u54C8\u5E0C\u4E0D\u5339\u914D",
  "invalid-timestamp": "\u65F6\u95F4\u6233\u683C\u5F0F\u975E\u6CD5",
  "expired": "\u65F6\u95F4\u6233\u8FC7\u671F"
};
function checkAuthToken({ authHash, expectedHash, timestamp, now = Date.now() }) {
  if (!expectedHash) return { valid: false, reason: "missing-expected-hash" };
  if (!authHash || authHash !== expectedHash) return { valid: false, reason: "hash-mismatch" };
  if (timestamp === void 0 || timestamp === null || timestamp === "") {
    return { valid: true, reason: "no-timestamp" };
  }
  const parsed = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(parsed)) return { valid: false, reason: "invalid-timestamp" };
  if (now - parsed > AUTH_MAX_AGE_MS) return { valid: false, reason: "expired" };
  return { valid: true, reason: "ok" };
}
__name(checkAuthToken, "checkAuthToken");
__name2(checkAuthToken, "checkAuthToken");
async function validateProxyAuthParams(searchParams, { password, hashPassword, now, logger = console } = {}) {
  if (!password) {
    logger.error("\u670D\u52A1\u5668\u672A\u8BBE\u7F6E PASSWORD \u73AF\u5883\u53D8\u91CF\uFF0C\u4EE3\u7406\u8BBF\u95EE\u88AB\u62D2\u7EDD");
    return false;
  }
  if (typeof hashPassword !== "function") {
    throw new TypeError("validateProxyAuthParams \u9700\u8981\u4F20\u5165 hashPassword \u51FD\u6570");
  }
  const expectedHash = await hashPassword(password);
  const result = checkAuthToken({
    authHash: searchParams.get("auth"),
    expectedHash,
    timestamp: searchParams.get("t"),
    now
  });
  if (!result.valid) {
    logger.warn(`\u4EE3\u7406\u8BF7\u6C42\u9274\u6743\u5931\u8D25\uFF1A${FAILURE_TEXT[result.reason] || result.reason}`);
  }
  return result.valid;
}
__name(validateProxyAuthParams, "validateProxyAuthParams");
__name2(validateProxyAuthParams, "validateProxyAuthParams");
var IPV4_RESERVED_RANGES = [
  { base: [0, 0, 0, 0], bits: 8, label: "0.0.0.0/8\uFF08\u672C\u7F51\u7EDC\uFF09" },
  { base: [10, 0, 0, 0], bits: 8, label: "10.0.0.0/8\uFF08\u79C1\u7F51\uFF09" },
  { base: [100, 64, 0, 0], bits: 10, label: "100.64.0.0/10\uFF08\u8FD0\u8425\u5546\u7EA7 NAT\uFF09" },
  { base: [127, 0, 0, 0], bits: 8, label: "127.0.0.0/8\uFF08\u56DE\u73AF\uFF09" },
  { base: [169, 254, 0, 0], bits: 16, label: "169.254.0.0/16\uFF08\u94FE\u8DEF\u672C\u5730 / \u4E91\u5143\u6570\u636E\uFF09" },
  { base: [172, 16, 0, 0], bits: 12, label: "172.16.0.0/12\uFF08\u79C1\u7F51\uFF09" },
  { base: [192, 0, 0, 0], bits: 24, label: "192.0.0.0/24\uFF08IETF \u534F\u8BAE\u4FDD\u7559\uFF09" },
  { base: [192, 0, 2, 0], bits: 24, label: "192.0.2.0/24\uFF08TEST-NET-1\uFF09" },
  { base: [192, 168, 0, 0], bits: 16, label: "192.168.0.0/16\uFF08\u79C1\u7F51\uFF09" },
  { base: [198, 18, 0, 0], bits: 15, label: "198.18.0.0/15\uFF08\u57FA\u51C6\u6D4B\u8BD5\uFF09" },
  { base: [198, 51, 100, 0], bits: 24, label: "198.51.100.0/24\uFF08TEST-NET-2\uFF09" },
  { base: [203, 0, 113, 0], bits: 24, label: "203.0.113.0/24\uFF08TEST-NET-3\uFF09" },
  { base: [224, 0, 0, 0], bits: 4, label: "224.0.0.0/4\uFF08\u7EC4\u64AD\uFF09" },
  { base: [240, 0, 0, 0], bits: 4, label: "240.0.0.0/4\uFF08\u4FDD\u7559\uFF09" }
];
var BLOCKED_HOSTNAMES = ["localhost", "localhost.localdomain", "ip6-localhost", "metadata.google.internal"];
var BLOCKED_HOSTNAME_SUFFIXES = [".localhost", ".local"];
function normalizeHostname(hostname) {
  if (!hostname) return "";
  let host = String(hostname).trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}
__name(normalizeHostname, "normalizeHostname");
__name2(normalizeHostname, "normalizeHostname");
function parseIPv4(host) {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    nums.push(value);
  }
  return nums;
}
__name(parseIPv4, "parseIPv4");
__name2(parseIPv4, "parseIPv4");
function ipv4ToUint32(nums) {
  return (nums[0] << 24 | nums[1] << 16 | nums[2] << 8 | nums[3]) >>> 0;
}
__name(ipv4ToUint32, "ipv4ToUint32");
__name2(ipv4ToUint32, "ipv4ToUint32");
function ipv4InReservedRange(nums) {
  const value = ipv4ToUint32(nums);
  for (const rule of IPV4_RESERVED_RANGES) {
    const mask = rule.bits === 0 ? 0 : 4294967295 << 32 - rule.bits >>> 0;
    if ((value & mask) === (ipv4ToUint32(rule.base) & mask)) {
      return rule.label;
    }
  }
  return null;
}
__name(ipv4InReservedRange, "ipv4InReservedRange");
__name2(ipv4InReservedRange, "ipv4InReservedRange");
function parseIPv6(host) {
  let value = host;
  const zoneIndex = value.indexOf("%");
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);
  if (!value.includes(":")) return null;
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const high = (v4[0] << 8 | v4[1]).toString(16);
    const low = (v4[2] << 8 | v4[3]).toString(16);
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const compressed = value.split("::");
  if (compressed.length > 2) return null;
  const left = compressed[0] ? compressed[0].split(":") : [];
  const right = compressed.length === 2 && compressed[1] ? compressed[1].split(":") : [];
  const total = left.length + right.length;
  if (compressed.length === 1 && total !== 8) return null;
  if (compressed.length === 2 && total > 7) return null;
  const zeros = 8 - total;
  const segments = [...left, ...new Array(compressed.length === 2 ? zeros : 0).fill("0"), ...right];
  if (segments.length !== 8) return null;
  const groups = [];
  for (const segment of segments) {
    if (!/^[0-9a-f]{1,4}$/.test(segment)) return null;
    groups.push(parseInt(segment, 16));
  }
  return groups;
}
__name(parseIPv6, "parseIPv6");
__name2(parseIPv6, "parseIPv6");
function ipv4FromGroups(high, low) {
  return [high >> 8, high & 255, low >> 8, low & 255];
}
__name(ipv4FromGroups, "ipv4FromGroups");
__name2(ipv4FromGroups, "ipv4FromGroups");
function classifyIPv6(groups) {
  if (groups.every((g) => g === 0)) return "::\uFF08\u672A\u6307\u5B9A\u5730\u5740\uFF09";
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return "::1\uFF08\u56DE\u73AF\uFF09";
  if ((groups[0] & 65024) === 64512) return "fc00::/7\uFF08\u552F\u4E00\u672C\u5730\u5730\u5740\uFF09";
  if ((groups[0] & 65472) === 65152) return "fe80::/10\uFF08\u94FE\u8DEF\u672C\u5730\uFF09";
  if ((groups[0] & 65280) === 65280) return "ff00::/8\uFF08\u7EC4\u64AD\uFF09";
  if (groups[0] === 8193 && groups[1] === 3512) return "2001:db8::/32\uFF08\u6587\u6863\u5730\u5740\uFF09";
  const headIsZero = groups.slice(0, 5).every((g) => g === 0);
  const isIpv4Mapped = headIsZero && groups[5] === 65535;
  const isIpv4Compatible = headIsZero && groups[5] === 0;
  const isNat64 = groups[0] === 100 && groups[1] === 65435 && groups.slice(2, 6).every((g) => g === 0);
  if (isIpv4Mapped || isIpv4Compatible || isNat64) {
    const embedded = ipv4FromGroups(groups[6], groups[7]);
    const label = ipv4InReservedRange(embedded);
    if (label) return `IPv6 \u5185\u5D4C ${label}`;
  }
  return null;
}
__name(classifyIPv6, "classifyIPv6");
__name2(classifyIPv6, "classifyIPv6");
function classifyPrivateHost(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return "empty-hostname";
  if (BLOCKED_HOSTNAMES.includes(host) || BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return "\u672C\u673A / \u672C\u5730\u57DF\u540D";
  }
  const ipv4 = parseIPv4(host);
  if (ipv4) return ipv4InReservedRange(ipv4);
  if (host.includes(":")) {
    const ipv6 = parseIPv6(host);
    if (!ipv6) return "\u65E0\u6CD5\u89E3\u6790\u7684 IPv6 \u5730\u5740";
    return classifyIPv6(ipv6);
  }
  return null;
}
__name(classifyPrivateHost, "classifyPrivateHost");
__name2(classifyPrivateHost, "classifyPrivateHost");
function toHostList(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : String(value).split(",");
  return list.map((item) => normalizeHostname(item)).filter(Boolean);
}
__name(toHostList, "toHostList");
__name2(toHostList, "toHostList");
function toPrefixList(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : String(value).split(",");
  return list.map((item) => String(item).trim().toLowerCase()).filter(Boolean);
}
__name(toPrefixList, "toPrefixList");
__name2(toPrefixList, "toPrefixList");
function checkProxyTarget(rawUrl, options = {}) {
  let parsed;
  try {
    parsed = new URL(typeof rawUrl === "string" ? rawUrl : String(rawUrl ?? ""));
  } catch {
    return { allowed: false, reason: "url-parse-error" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { allowed: false, reason: `protocol-not-allowed: ${parsed.protocol}` };
  }
  const hostname = normalizeHostname(parsed.hostname);
  if (!hostname) {
    return { allowed: false, reason: "empty-hostname" };
  }
  if (!options.allowPrivateNetwork) {
    const privateReason = classifyPrivateHost(hostname);
    if (privateReason) {
      return { allowed: false, reason: `private-network: ${privateReason}` };
    }
  }
  if (toHostList(options.blockedHosts).includes(hostname)) {
    return { allowed: false, reason: "env-blocked-host" };
  }
  for (const prefix of toPrefixList(options.blockedIpPrefixes)) {
    if (hostname.startsWith(prefix)) {
      return { allowed: false, reason: "env-blocked-prefix" };
    }
  }
  return { allowed: true, reason: "ok" };
}
__name(checkProxyTarget, "checkProxyTarget");
__name2(checkProxyTarget, "checkProxyTarget");
function getBaseUrl(urlStr) {
  if (!urlStr) return "";
  try {
    const parsedUrl = new URL(urlStr);
    const pathSegments = parsedUrl.pathname.split("/").filter(Boolean);
    if (pathSegments.length <= 1) {
      return `${parsedUrl.origin}/`;
    }
    pathSegments.pop();
    return `${parsedUrl.origin}/${pathSegments.join("/")}/`;
  } catch (e) {
    logSafe(`\u83B7\u53D6 BaseUrl \u5931\u8D25: "${urlStr}": ${e.message}`);
    const lastSlashIndex = urlStr.lastIndexOf("/");
    if (lastSlashIndex > urlStr.indexOf("://") + 2) {
      return urlStr.substring(0, lastSlashIndex + 1);
    }
    return urlStr + "/";
  }
}
__name(getBaseUrl, "getBaseUrl");
__name2(getBaseUrl, "getBaseUrl");
function resolveUrl(baseUrl, relativeUrl) {
  if (!relativeUrl) return "";
  if (relativeUrl.match(/^https?:\/\/.+/i)) {
    return relativeUrl;
  }
  if (!baseUrl) return relativeUrl;
  try {
    return new URL(relativeUrl, baseUrl).toString();
  } catch (e) {
    logSafe(`URL \u89E3\u6790\u5931\u8D25: base="${baseUrl}", relative="${relativeUrl}". \u9519\u8BEF: ${e.message}`);
    if (relativeUrl.startsWith("/")) {
      try {
        const baseOrigin = new URL(baseUrl).origin;
        return `${baseOrigin}${relativeUrl}`;
      } catch {
        return relativeUrl;
      }
    }
    return `${baseUrl.substring(0, baseUrl.lastIndexOf("/") + 1)}${relativeUrl}`;
  }
}
__name(resolveUrl, "resolveUrl");
__name2(resolveUrl, "resolveUrl");
function rewriteUrlToProxy(targetUrl, authQuery = "") {
  if (!targetUrl || typeof targetUrl !== "string") return "";
  return `/proxy/${encodeURIComponent(targetUrl)}${authQuery}`;
}
__name(rewriteUrlToProxy, "rewriteUrlToProxy");
__name2(rewriteUrlToProxy, "rewriteUrlToProxy");
function buildProxyAuthQuery(authHash) {
  if (!authHash || typeof authHash !== "string") return "";
  return `?auth=${encodeURIComponent(authHash)}`;
}
__name(buildProxyAuthQuery, "buildProxyAuthQuery");
__name2(buildProxyAuthQuery, "buildProxyAuthQuery");
function isM3u8Content(content, contentType) {
  if (contentType && (contentType.includes("application/vnd.apple.mpegurl") || contentType.includes("application/x-mpegurl") || contentType.includes("audio/mpegurl"))) {
    return true;
  }
  return content && typeof content === "string" && content.trim().startsWith("#EXTM3U");
}
__name(isM3u8Content, "isM3u8Content");
__name2(isM3u8Content, "isM3u8Content");
var MEDIA_PATH_PATTERN = /\.(ts|m4s|mp4|m4a|aac|mp3|key|jpg|jpeg|png|webp|gif|vtt|srt|ass)(\?|$)/i;
var MEDIA_CONTENT_TYPE_PREFIXES = ["video/", "audio/", "image/"];
var M3U8_TYPE_PATTERN = /^(?:application|audio|video|text)\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)$/i;
var M3U8_PATH_PATTERN = /\.m3u8?$/i;
function isM3u8Type(contentType) {
  if (!contentType || typeof contentType !== "string") return false;
  return M3U8_TYPE_PATTERN.test(contentType.split(";")[0].trim());
}
__name(isM3u8Type, "isM3u8Type");
__name2(isM3u8Type, "isM3u8Type");
function isM3u8Path(url) {
  try {
    return M3U8_PATH_PATTERN.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
__name(isM3u8Path, "isM3u8Path");
__name2(isM3u8Path, "isM3u8Path");
function isM3u8Url(url) {
  return isM3u8Path(url);
}
__name(isM3u8Url, "isM3u8Url");
__name2(isM3u8Url, "isM3u8Url");
function shouldStreamUpstream(url, contentType) {
  if (isM3u8Type(contentType) || isM3u8Path(url)) {
    return false;
  }
  const type = (contentType || "").toLowerCase();
  if (MEDIA_CONTENT_TYPE_PREFIXES.some((prefix) => type.startsWith(prefix))) {
    return true;
  }
  try {
    return MEDIA_PATH_PATTERN.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
__name(shouldStreamUpstream, "shouldStreamUpstream");
__name2(shouldStreamUpstream, "shouldStreamUpstream");
function logSafe(message) {
  if (typeof console !== "undefined") console.debug(`[hls] ${message}`);
}
__name(logSafe, "logSafe");
__name2(logSafe, "logSafe");
function processUriAttributeLine(line, baseUrl, log, label, authQuery = "") {
  return line.replace(/URI="([^"]+)"/, (match2, uri) => {
    const absoluteUri = resolveUrl(baseUrl, uri);
    log?.(`\u5904\u7406 ${label} URI: \u539F\u59CB='${uri}', \u7EDD\u5BF9='${absoluteUri}'`);
    return `URI="${rewriteUrlToProxy(absoluteUri, authQuery)}"`;
  });
}
__name(processUriAttributeLine, "processUriAttributeLine");
__name2(processUriAttributeLine, "processUriAttributeLine");
function processMediaPlaylist(url, content, { log, authQuery = "" } = {}) {
  const baseUrl = getBaseUrl(url);
  if (!baseUrl) {
    log?.(`\u65E0\u6CD5\u786E\u5B9A\u5A92\u4F53\u5217\u8868\u7684 Base URL: ${url}\uFF0C\u76F8\u5BF9\u8DEF\u5F84\u53EF\u80FD\u65E0\u6CD5\u5904\u7406\u3002`);
  }
  const lines = content.split("\n");
  const output = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line && i === lines.length - 1) {
      output.push(line);
      continue;
    }
    if (!line) continue;
    if (line.startsWith("#EXT-X-KEY")) {
      output.push(processUriAttributeLine(line, baseUrl, log, "KEY", authQuery));
      continue;
    }
    if (line.startsWith("#EXT-X-MAP")) {
      output.push(processUriAttributeLine(line, baseUrl, log, "MAP", authQuery));
      continue;
    }
    if (line.startsWith("#EXTINF")) {
      output.push(line);
      continue;
    }
    if (!line.startsWith("#")) {
      const absoluteUrl = resolveUrl(baseUrl, line);
      log?.(`\u91CD\u5199\u5A92\u4F53\u7247\u6BB5: \u539F\u59CB='${line}', \u89E3\u6790\u540E='${absoluteUrl}'`);
      output.push(rewriteUrlToProxy(absoluteUrl, authQuery));
      continue;
    }
    output.push(line);
  }
  return output.join("\n");
}
__name(processMediaPlaylist, "processMediaPlaylist");
__name2(processMediaPlaylist, "processMediaPlaylist");
async function processM3u8Content(targetUrl, content, options = {}) {
  const { log, recursionDepth = 0 } = options;
  if (content.includes("#EXT-X-STREAM-INF") || content.includes("#EXT-X-MEDIA:")) {
    log?.(`\u68C0\u6D4B\u5230\u4E3B\u64AD\u653E\u5217\u8868: ${targetUrl} (\u6DF1\u5EA6: ${recursionDepth})`);
    return processMasterPlaylist(targetUrl, content, options);
  }
  log?.(`\u68C0\u6D4B\u5230\u5A92\u4F53\u64AD\u653E\u5217\u8868: ${targetUrl} (\u6DF1\u5EA6: ${recursionDepth})`);
  return processMediaPlaylist(targetUrl, content, options);
}
__name(processM3u8Content, "processM3u8Content");
__name2(processM3u8Content, "processM3u8Content");
async function processMasterPlaylist(url, content, options = {}) {
  const {
    log,
    maxRecursion = 5,
    recursionDepth = 0,
    authQuery = "",
    getCachedVariant,
    cacheVariant
  } = options;
  if (recursionDepth > maxRecursion) {
    throw new Error(`\u5904\u7406\u4E3B\u64AD\u653E\u5217\u8868\u65F6\uFF0C\u9012\u5F52\u6DF1\u5EA6\u8D85\u8FC7\u6700\u5927\u9650\u5236 (${maxRecursion}): ${url}`);
  }
  if (getCachedVariant) {
    const cached = await getCachedVariant(url);
    if (cached) {
      log?.(`[\u7F13\u5B58\u547D\u4E2D] \u5904\u7406\u540E\u7684\u4E3B\u5217\u8868: ${url}`);
      return cached;
    }
  }
  const baseUrl = getBaseUrl(url);
  if (!baseUrl) {
    log?.(`\u65E0\u6CD5\u786E\u5B9A\u4E3B\u5217\u8868\u7684 Base URL: ${url}\uFF0C\u76F8\u5BF9\u8DEF\u5F84\u53EF\u80FD\u65E0\u6CD5\u5904\u7406\u3002`);
  }
  const lines = content.split("\n");
  const output = [];
  let variantCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line) {
      if (i === lines.length - 1) output.push(rawLine);
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA:") || line.startsWith("#EXT-X-I-FRAME-STREAM-INF:")) {
      const label = line.startsWith("#EXT-X-MEDIA:") ? "MEDIA" : "I-FRAME";
      output.push(processUriAttributeLine(line, baseUrl, log, label, authQuery));
      continue;
    }
    if (line.startsWith("#")) {
      output.push(line);
      continue;
    }
    const absoluteUrl = resolveUrl(baseUrl, line);
    log?.(`\u91CD\u5199\u5B50\u5217\u8868: \u539F\u59CB='${line}', \u89E3\u6790\u540E='${absoluteUrl}'`);
    output.push(rewriteUrlToProxy(absoluteUrl, authQuery));
    variantCount++;
  }
  if (variantCount === 0) {
    log?.(`\u4E3B\u64AD\u653E\u5217\u8868 ${url} \u4E2D\u672A\u627E\u5230\u5B50\u5217\u8868 URI\uFF0C\u5C06\u5176\u4F5C\u4E3A\u5A92\u4F53\u5217\u8868\u5904\u7406\u3002`);
    return processMediaPlaylist(url, content, options);
  }
  const processed = output.join("\n");
  if (cacheVariant) {
    await cacheVariant(url, processed);
  }
  return processed;
}
__name(processMasterPlaylist, "processMasterPlaylist");
__name2(processMasterPlaylist, "processMasterPlaylist");
var BlockedTargetError = class extends Error {
  static {
    __name(this, "BlockedTargetError");
  }
  static {
    __name2(this, "BlockedTargetError");
  }
  constructor(targetUrl) {
    super(`\u91CD\u5B9A\u5411\u76EE\u6807\u88AB\u62D2\u7EDD: ${targetUrl}`);
    this.name = "BlockedTargetError";
    this.targetUrl = targetUrl;
  }
};
async function onRequest(context) {
  const { request, env, next, waitUntil } = context;
  const url = new URL(request.url);
  let isAuthorized = false;
  try {
    isAuthorized = await validateProxyAuthParams(url.searchParams, {
      password: env.PASSWORD,
      hashPassword: sha256
    });
  } catch (error) {
    console.error("\u4EE3\u7406\u9274\u6743\u6821\u9A8C\u5F02\u5E38\uFF0C\u6309\u672A\u6388\u6743\u62D2\u7EDD:", error);
    isAuthorized = false;
  }
  if (!isAuthorized) {
    return new Response(JSON.stringify({
      success: false,
      error: "\u4EE3\u7406\u8BBF\u95EE\u672A\u6388\u6743\uFF1A\u8BF7\u68C0\u67E5\u5BC6\u7801\u914D\u7F6E\u6216\u9274\u6743\u53C2\u6570"
    }), {
      status: 401,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "Content-Type": "application/json"
      }
    });
  }
  const DEBUG_ENABLED = env.DEBUG === "true";
  const CACHE_TTL = parseInt(env.CACHE_TTL || "86400");
  const MAX_RECURSION = parseInt(env.MAX_RECURSION || "5");
  const MAX_REDIRECTS = parseInt(env.MAX_REDIRECTS || "5");
  const TEXT_MAX_BYTES = parseInt(env.M3U8_MAX_BYTES || "4194304");
  const REQUEST_TIMEOUT = parseInt(env.REQUEST_TIMEOUT || "15000");
  let USER_AGENTS = [
    // 提供一个基础的默认值
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
  ];
  try {
    const agentsJson = env.USER_AGENTS_JSON;
    if (agentsJson) {
      const parsedAgents = JSON.parse(agentsJson);
      if (Array.isArray(parsedAgents) && parsedAgents.length > 0) {
        USER_AGENTS = parsedAgents;
      } else {
        logDebug("\u73AF\u5883\u53D8\u91CF USER_AGENTS_JSON \u683C\u5F0F\u65E0\u6548\u6216\u4E3A\u7A7A\uFF0C\u4F7F\u7528\u9ED8\u8BA4\u503C");
      }
    }
  } catch (e) {
    logDebug(`\u89E3\u6790\u73AF\u5883\u53D8\u91CF USER_AGENTS_JSON \u5931\u8D25: ${e.message}\uFF0C\u4F7F\u7528\u9ED8\u8BA4\u503C`);
  }
  function isValidUrl(urlString) {
    const { allowed, reason } = checkProxyTarget(urlString, {
      blockedHosts: env.BLOCKED_HOSTS,
      blockedIpPrefixes: env.BLOCKED_IP_PREFIXES,
      allowPrivateNetwork: env.ALLOW_PRIVATE_PROXY_TARGETS === "true"
    });
    if (!allowed) logDebug(`[SSRF \u9632\u62A4] \u62D2\u7EDD\u4EE3\u7406\u76EE\u6807 ${urlString}: ${reason}`);
    return allowed;
  }
  __name(isValidUrl, "isValidUrl");
  __name2(isValidUrl, "isValidUrl");
  function logDebug(message) {
    if (DEBUG_ENABLED) {
      console.log(`[Proxy Func] ${message}`);
    }
  }
  __name(logDebug, "logDebug");
  __name2(logDebug, "logDebug");
  function getTargetUrlFromPath(pathname) {
    const encodedUrl = pathname.replace(/^\/proxy\//, "");
    if (!encodedUrl) return null;
    try {
      let decodedUrl = decodeURIComponent(encodedUrl);
      if (!decodedUrl.match(/^https?:\/\//i)) {
        if (encodedUrl.match(/^https?:\/\//i)) {
          decodedUrl = encodedUrl;
          logDebug(`Warning: Path was not encoded but looks like URL: ${decodedUrl}`);
        } else {
          logDebug(`\u65E0\u6548\u7684\u76EE\u6807URL\u683C\u5F0F (\u89E3\u7801\u540E): ${decodedUrl}`);
          return null;
        }
      }
      return decodedUrl;
    } catch (e) {
      logDebug(`\u89E3\u7801\u76EE\u6807URL\u65F6\u51FA\u9519: ${encodedUrl} - ${e.message}`);
      return null;
    }
  }
  __name(getTargetUrlFromPath, "getTargetUrlFromPath");
  __name2(getTargetUrlFromPath, "getTargetUrlFromPath");
  function createResponse(body, status = 200, headers = {}) {
    const responseHeaders = new Headers(headers);
    responseHeaders.set("Access-Control-Allow-Origin", "*");
    responseHeaders.set("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
    responseHeaders.set("Access-Control-Allow-Headers", "*");
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        // No Content
        headers: responseHeaders
        // 包含上面设置的 CORS 头
      });
    }
    return new Response(body, { status, headers: responseHeaders });
  }
  __name(createResponse, "createResponse");
  __name2(createResponse, "createResponse");
  function createM3u8Response(content) {
    return createResponse(content, 200, {
      "Content-Type": "application/vnd.apple.mpegurl",
      // M3U8 的标准 MIME 类型
      "Cache-Control": `public, max-age=${CACHE_TTL}`
      // 允许浏览器和CDN缓存
    });
  }
  __name(createM3u8Response, "createM3u8Response");
  __name2(createM3u8Response, "createM3u8Response");
  function getRandomUserAgent() {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
  }
  __name(getRandomUserAgent, "getRandomUserAgent");
  __name2(getRandomUserAgent, "getRandomUserAgent");
  async function fetchWithRedirectCheck(targetUrl, headers) {
    let currentUrl = targetUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
      let response;
      try {
        response = await fetch(currentUrl, { headers, redirect: "manual", signal: controller.signal });
      } catch (error) {
        if (error.name === "AbortError") {
          throw new Error(`\u4E0A\u6E38\u8BF7\u6C42\u8D85\u65F6 (${REQUEST_TIMEOUT}ms): ${currentUrl}`);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
      const status = response.status;
      if (status >= 300 && status < 400) {
        const location = response.headers.get("Location");
        if (!location) {
          return { response, finalUrl: currentUrl };
        }
        const nextUrl = new URL(location, currentUrl).toString();
        if (!isValidUrl(nextUrl)) {
          throw new BlockedTargetError(nextUrl);
        }
        logDebug(`\u8DDF\u968F\u91CD\u5B9A\u5411 ${status}: ${currentUrl} -> ${nextUrl}`);
        currentUrl = nextUrl;
        continue;
      }
      return { response, finalUrl: currentUrl };
    }
    throw new Error(`\u91CD\u5B9A\u5411\u6B21\u6570\u8D85\u8FC7\u4E0A\u9650 (${MAX_REDIRECTS}): ${targetUrl}`);
  }
  __name(fetchWithRedirectCheck, "fetchWithRedirectCheck");
  __name2(fetchWithRedirectCheck, "fetchWithRedirectCheck");
  function buildUpstreamHeaders(targetUrl) {
    const headers = new Headers({
      "User-Agent": getRandomUserAgent(),
      "Accept": "*/*",
      // 尝试传递一些原始请求的头信息
      "Accept-Language": request.headers.get("Accept-Language") || "zh-CN,zh;q=0.9,en;q=0.8",
      // 尝试设置 Referer 为目标网站的域名，或者传递原始 Referer
      "Referer": request.headers.get("Referer") || new URL(targetUrl).origin
    });
    const range = request.headers.get("Range");
    if (range && !isM3u8Url(targetUrl)) {
      headers.set("Range", range);
    }
    return headers;
  }
  __name(buildUpstreamHeaders, "buildUpstreamHeaders");
  __name2(buildUpstreamHeaders, "buildUpstreamHeaders");
  function tooLargeError(limit) {
    const err = new Error(`\u4E0A\u6E38\u54CD\u5E94\u4F53\u8D85\u8FC7\u6587\u672C\u5904\u7406\u4E0A\u9650 (${limit} \u5B57\u8282)`);
    err.isTooLarge = true;
    return err;
  }
  __name(tooLargeError, "tooLargeError");
  __name2(tooLargeError, "tooLargeError");
  async function fetchUpstream(targetUrl) {
    const headers = buildUpstreamHeaders(targetUrl);
    logDebug(`\u5F00\u59CB\u4E0A\u6E38\u8BF7\u6C42: ${targetUrl}`);
    const { response, finalUrl } = await fetchWithRedirectCheck(targetUrl, headers);
    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      logDebug(`\u8BF7\u6C42\u5931\u8D25: ${response.status} ${response.statusText} - ${finalUrl}`);
      throw new Error(`HTTP error ${response.status}: ${response.statusText}. URL: ${finalUrl}. Body: ${errorBody.substring(0, 150)}`);
    }
    return { response, finalUrl };
  }
  __name(fetchUpstream, "fetchUpstream");
  __name2(fetchUpstream, "fetchUpstream");
  async function readTextCapped(response, limit) {
    const declared = Number(response.headers.get("Content-Length") || "0");
    if (declared > limit) {
      await response.body?.cancel?.();
      throw tooLargeError(limit);
    }
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw tooLargeError(limit);
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  __name(readTextCapped, "readTextCapped");
  __name2(readTextCapped, "readTextCapped");
  async function fetchContentWithType(targetUrl) {
    try {
      const { response, finalUrl } = await fetchUpstream(targetUrl);
      const contentType = response.headers.get("Content-Type") || "";
      const content = await readTextCapped(response, TEXT_MAX_BYTES);
      logDebug(`\u8BF7\u6C42\u6210\u529F: ${finalUrl}, Content-Type: ${contentType}, \u5185\u5BB9\u957F\u5EA6: ${content.length}`);
      return { content, contentType, responseHeaders: response.headers, finalUrl };
    } catch (error) {
      logDebug(`\u8BF7\u6C42\u5F7B\u5E95\u5931\u8D25: ${targetUrl}: ${error.message}`);
      if (error instanceof BlockedTargetError) throw error;
      if (error.isTooLarge) throw error;
      throw new Error(`\u8BF7\u6C42\u76EE\u6807URL\u5931\u8D25 ${targetUrl}: ${error.message}`);
    }
  }
  __name(fetchContentWithType, "fetchContentWithType");
  __name2(fetchContentWithType, "fetchContentWithType");
  function buildRewriteOptions() {
    let kvNamespace = null;
    try {
      kvNamespace = env.LIBRETV_PROXY_KV;
      if (!kvNamespace) throw new Error("KV \u547D\u540D\u7A7A\u95F4\u672A\u7ED1\u5B9A");
    } catch (e) {
      logDebug(`KV \u547D\u540D\u7A7A\u95F4 'LIBRETV_PROXY_KV' \u8BBF\u95EE\u51FA\u9519\u6216\u672A\u7ED1\u5B9A: ${e.message}`);
      kvNamespace = null;
    }
    const options = {
      log: logDebug,
      maxRecursion: MAX_RECURSION,
      fetchContent: /* @__PURE__ */ __name2((target) => fetchContentWithType(target), "fetchContent"),
      // 重写后的子列表 / 分片 / KEY 必须自带鉴权，否则播放器请求会 401
      authQuery: buildProxyAuthQuery(url.searchParams.get("auth"))
    };
    if (kvNamespace) {
      options.getCachedVariant = async (variantUrl) => {
        try {
          return await kvNamespace.get(`m3u8_processed:${variantUrl}`);
        } catch (kvError) {
          logDebug(`\u4ECE KV \u8BFB\u53D6\u7F13\u5B58\u5931\u8D25 (m3u8_processed:${variantUrl}): ${kvError.message}`);
          return null;
        }
      };
      options.cacheVariant = async (variantUrl, processedVariant) => {
        try {
          waitUntil(kvNamespace.put(`m3u8_processed:${variantUrl}`, processedVariant, { expirationTtl: CACHE_TTL }));
          logDebug(`\u5DF2\u5C06\u5904\u7406\u540E\u7684\u64AD\u653E\u5217\u8868\u5199\u5165\u7F13\u5B58: ${variantUrl}`);
        } catch (kvError) {
          logDebug(`\u5411 KV \u5199\u5165\u7F13\u5B58\u5931\u8D25 (m3u8_processed:${variantUrl}): ${kvError.message}`);
        }
      };
    }
    return options;
  }
  __name(buildRewriteOptions, "buildRewriteOptions");
  __name2(buildRewriteOptions, "buildRewriteOptions");
  try {
    const targetUrl = getTargetUrlFromPath(url.pathname);
    if (!targetUrl) {
      logDebug(`\u65E0\u6548\u7684\u4EE3\u7406\u8BF7\u6C42\u8DEF\u5F84: ${url.pathname}`);
      return createResponse("\u65E0\u6548\u7684\u4EE3\u7406\u8BF7\u6C42\u3002\u8DEF\u5F84\u5E94\u4E3A /proxy/<\u7ECF\u8FC7\u7F16\u7801\u7684URL>", 400);
    }
    if (!isValidUrl(targetUrl)) {
      logDebug(`[SSRF \u9632\u62A4] \u5DF2\u62E6\u622A\u4E0D\u5141\u8BB8\u7684\u4EE3\u7406\u76EE\u6807: ${targetUrl}`);
      return createResponse("\u65E0\u6548\u7684 URL", 400);
    }
    logDebug(`\u6536\u5230\u4EE3\u7406\u8BF7\u6C42: ${targetUrl}`);
    const cacheKey = `proxy_raw:${targetUrl}`;
    let kvNamespace = null;
    try {
      kvNamespace = env.LIBRETV_PROXY_KV;
      if (!kvNamespace) throw new Error("KV \u547D\u540D\u7A7A\u95F4\u672A\u7ED1\u5B9A");
    } catch (e) {
      logDebug(`KV \u547D\u540D\u7A7A\u95F4 'LIBRETV_PROXY_KV' \u8BBF\u95EE\u51FA\u9519\u6216\u672A\u7ED1\u5B9A: ${e.message}`);
      kvNamespace = null;
    }
    if (kvNamespace) {
      try {
        const cachedDataJson = await kvNamespace.get(cacheKey);
        if (cachedDataJson) {
          logDebug(`[\u7F13\u5B58\u547D\u4E2D] \u539F\u59CB\u5185\u5BB9: ${targetUrl}`);
          const cachedData = JSON.parse(cachedDataJson);
          const content2 = cachedData.body;
          let headers = {};
          try {
            headers = JSON.parse(cachedData.headers);
          } catch (e) {
          }
          const contentType2 = headers["content-type"] || headers["Content-Type"] || "";
          if (isM3u8Content(content2, contentType2)) {
            logDebug(`\u7F13\u5B58\u5185\u5BB9\u662F M3U8\uFF0C\u91CD\u65B0\u5904\u7406: ${targetUrl}`);
            const processedM3u8 = await processM3u8Content(targetUrl, content2, buildRewriteOptions());
            return createM3u8Response(processedM3u8);
          } else {
            logDebug(`\u4ECE\u7F13\u5B58\u8FD4\u56DE\u975E M3U8 \u5185\u5BB9: ${targetUrl}`);
            return createResponse(content2, 200, new Headers(headers));
          }
        } else {
          logDebug(`[\u7F13\u5B58\u672A\u547D\u4E2D] \u539F\u59CB\u5185\u5BB9: ${targetUrl}`);
        }
      } catch (kvError) {
        logDebug(`\u4ECE KV \u8BFB\u53D6\u6216\u89E3\u6790\u7F13\u5B58\u5931\u8D25 (${cacheKey}): ${kvError.message}`);
      }
    }
    const { response: upstream, finalUrl } = await fetchUpstream(targetUrl);
    const contentType = upstream.headers.get("Content-Type") || "";
    if (shouldStreamUpstream(finalUrl, contentType)) {
      const isPartial = upstream.status === 206;
      logDebug(`\u6D41\u5F0F\u8FD4\u56DE\u4E8C\u8FDB\u5236\u5185\u5BB9: ${finalUrl}, \u7C7B\u578B: ${contentType}, \u72B6\u6001: ${upstream.status}`);
      const streamHeaders = new Headers(upstream.headers);
      streamHeaders.delete("Content-Encoding");
      if (!isPartial) {
        streamHeaders.delete("Content-Length");
      }
      streamHeaders.set("Cache-Control", `public, max-age=${CACHE_TTL}`);
      streamHeaders.set("Access-Control-Allow-Origin", "*");
      streamHeaders.set("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
      streamHeaders.set("Access-Control-Allow-Headers", "*");
      return new Response(request.method === "HEAD" ? null : upstream.body, {
        status: upstream.status || 200,
        headers: streamHeaders
      });
    }
    const content = await readTextCapped(upstream, TEXT_MAX_BYTES);
    if (kvNamespace) {
      try {
        const headersToCache = {};
        upstream.headers.forEach((value, key) => {
          headersToCache[key.toLowerCase()] = value;
        });
        const cacheValue = { body: content, headers: JSON.stringify(headersToCache) };
        waitUntil(kvNamespace.put(cacheKey, JSON.stringify(cacheValue), { expirationTtl: CACHE_TTL }));
        logDebug(`\u5DF2\u5C06\u539F\u59CB\u5185\u5BB9\u5199\u5165\u7F13\u5B58: ${targetUrl}`);
      } catch (kvError) {
        logDebug(`\u5411 KV \u5199\u5165\u7F13\u5B58\u5931\u8D25 (${cacheKey}): ${kvError.message}`);
      }
    }
    if (isM3u8Content(content, contentType)) {
      logDebug(`\u5185\u5BB9\u662F M3U8\uFF0C\u5F00\u59CB\u5904\u7406: ${targetUrl}`);
      const processedM3u8 = await processM3u8Content(finalUrl, content, buildRewriteOptions());
      return createM3u8Response(processedM3u8);
    } else {
      logDebug(`\u5185\u5BB9\u4E0D\u662F M3U8 (\u7C7B\u578B: ${contentType})\uFF0C\u76F4\u63A5\u8FD4\u56DE: ${targetUrl}`);
      const finalHeaders = new Headers(upstream.headers);
      finalHeaders.set("Cache-Control", `public, max-age=${CACHE_TTL}`);
      finalHeaders.set("Access-Control-Allow-Origin", "*");
      finalHeaders.set("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
      finalHeaders.set("Access-Control-Allow-Headers", "*");
      return createResponse(content, 200, finalHeaders);
    }
  } catch (error) {
    if (error instanceof BlockedTargetError) {
      logDebug(`[SSRF \u9632\u62A4] \u5DF2\u62E6\u622A\u4E0D\u5141\u8BB8\u7684\u91CD\u5B9A\u5411\u76EE\u6807: ${error.targetUrl}`);
      return createResponse("\u65E0\u6548\u7684 URL", 400);
    }
    if (error.isTooLarge) {
      logDebug(`[\u4EE3\u7406] ${error.message}`);
      return createResponse(error.message, 502);
    }
    logDebug(`\u5904\u7406\u4EE3\u7406\u8BF7\u6C42\u65F6\u53D1\u751F\u4E25\u91CD\u9519\u8BEF: ${error.message} 
 ${error.stack}`);
    return createResponse(`\u4EE3\u7406\u5904\u7406\u9519\u8BEF: ${error.message}`, 500);
  }
}
__name(onRequest, "onRequest");
__name2(onRequest, "onRequest");
var PASSWORD_PLACEHOLDER = "{{PASSWORD}}";
function isPasswordPage(pathname) {
  return pathname === "/" || pathname === "/index.html" || pathname === "/player.html" || pathname.startsWith("/s=");
}
__name(isPasswordPage, "isPasswordPage");
__name2(isPasswordPage, "isPasswordPage");
function injectPasswordPlaceholder(html, passwordHash) {
  if (!html.includes(PASSWORD_PLACEHOLDER)) return null;
  return html.split(PASSWORD_PLACEHOLDER).join(passwordHash);
}
__name(injectPasswordPlaceholder, "injectPasswordPlaceholder");
__name2(injectPasswordPlaceholder, "injectPasswordPlaceholder");
function buildInjectedHeaders(sourceHeaders) {
  const headers = new Headers(sourceHeaders);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("etag");
  return headers;
}
__name(buildInjectedHeaders, "buildInjectedHeaders");
__name2(buildInjectedHeaders, "buildInjectedHeaders");
async function onRequest2(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const response = await next();
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("text/html")) {
    const html = await response.text();
    const password = env.PASSWORD || "";
    let passwordHash = "";
    if (password) {
      passwordHash = await sha256(password);
    }
    const injectedHtml = injectPasswordPlaceholder(html, passwordHash);
    if (injectedHtml === null) {
      if (isPasswordPage(url.pathname)) {
        console.error(`[\u5BC6\u7801\u6CE8\u5165] ${url.pathname} \u672A\u627E\u5230\u5360\u4F4D\u7B26 ${PASSWORD_PLACEHOLDER}\uFF0C\u62D2\u7EDD\u8FD4\u56DE\u672A\u53D7\u4FDD\u62A4\u7684\u9875\u9762`);
        return new Response("\u9875\u9762\u6E32\u67D3\u5931\u8D25\uFF1A\u6A21\u677F\u7F3A\u5C11\u5BC6\u7801\u5360\u4F4D\u7B26", {
          status: 500,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
      console.warn(`[\u5BC6\u7801\u6CE8\u5165] ${url.pathname} \u4E0D\u542B\u5360\u4F4D\u7B26 ${PASSWORD_PLACEHOLDER}\uFF0C\u539F\u6837\u8FD4\u56DE`);
      return new Response(html, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText
      });
    }
    return new Response(injectedHtml, {
      headers: buildInjectedHeaders(response.headers),
      status: response.status,
      statusText: response.statusText
    });
  }
  return response;
}
__name(onRequest2, "onRequest2");
__name2(onRequest2, "onRequest");
var routes = [
  {
    routePath: "/proxy/:path*",
    mountPath: "/proxy",
    method: "",
    middlewares: [],
    modules: [onRequest]
  },
  {
    routePath: "/",
    mountPath: "/",
    method: "",
    middlewares: [onRequest2],
    modules: []
  }
];
function lexer(str) {
  var tokens = [];
  var i = 0;
  while (i < str.length) {
    var char = str[i];
    if (char === "*" || char === "+" || char === "?") {
      tokens.push({ type: "MODIFIER", index: i, value: str[i++] });
      continue;
    }
    if (char === "\\") {
      tokens.push({ type: "ESCAPED_CHAR", index: i++, value: str[i++] });
      continue;
    }
    if (char === "{") {
      tokens.push({ type: "OPEN", index: i, value: str[i++] });
      continue;
    }
    if (char === "}") {
      tokens.push({ type: "CLOSE", index: i, value: str[i++] });
      continue;
    }
    if (char === ":") {
      var name = "";
      var j = i + 1;
      while (j < str.length) {
        var code = str.charCodeAt(j);
        if (
          // `0-9`
          code >= 48 && code <= 57 || // `A-Z`
          code >= 65 && code <= 90 || // `a-z`
          code >= 97 && code <= 122 || // `_`
          code === 95
        ) {
          name += str[j++];
          continue;
        }
        break;
      }
      if (!name)
        throw new TypeError("Missing parameter name at ".concat(i));
      tokens.push({ type: "NAME", index: i, value: name });
      i = j;
      continue;
    }
    if (char === "(") {
      var count = 1;
      var pattern = "";
      var j = i + 1;
      if (str[j] === "?") {
        throw new TypeError('Pattern cannot start with "?" at '.concat(j));
      }
      while (j < str.length) {
        if (str[j] === "\\") {
          pattern += str[j++] + str[j++];
          continue;
        }
        if (str[j] === ")") {
          count--;
          if (count === 0) {
            j++;
            break;
          }
        } else if (str[j] === "(") {
          count++;
          if (str[j + 1] !== "?") {
            throw new TypeError("Capturing groups are not allowed at ".concat(j));
          }
        }
        pattern += str[j++];
      }
      if (count)
        throw new TypeError("Unbalanced pattern at ".concat(i));
      if (!pattern)
        throw new TypeError("Missing pattern at ".concat(i));
      tokens.push({ type: "PATTERN", index: i, value: pattern });
      i = j;
      continue;
    }
    tokens.push({ type: "CHAR", index: i, value: str[i++] });
  }
  tokens.push({ type: "END", index: i, value: "" });
  return tokens;
}
__name(lexer, "lexer");
__name2(lexer, "lexer");
function parse(str, options) {
  if (options === void 0) {
    options = {};
  }
  var tokens = lexer(str);
  var _a = options.prefixes, prefixes = _a === void 0 ? "./" : _a, _b = options.delimiter, delimiter = _b === void 0 ? "/#?" : _b;
  var result = [];
  var key = 0;
  var i = 0;
  var path = "";
  var tryConsume = /* @__PURE__ */ __name2(function(type) {
    if (i < tokens.length && tokens[i].type === type)
      return tokens[i++].value;
  }, "tryConsume");
  var mustConsume = /* @__PURE__ */ __name2(function(type) {
    var value2 = tryConsume(type);
    if (value2 !== void 0)
      return value2;
    var _a2 = tokens[i], nextType = _a2.type, index = _a2.index;
    throw new TypeError("Unexpected ".concat(nextType, " at ").concat(index, ", expected ").concat(type));
  }, "mustConsume");
  var consumeText = /* @__PURE__ */ __name2(function() {
    var result2 = "";
    var value2;
    while (value2 = tryConsume("CHAR") || tryConsume("ESCAPED_CHAR")) {
      result2 += value2;
    }
    return result2;
  }, "consumeText");
  var isSafe = /* @__PURE__ */ __name2(function(value2) {
    for (var _i = 0, delimiter_1 = delimiter; _i < delimiter_1.length; _i++) {
      var char2 = delimiter_1[_i];
      if (value2.indexOf(char2) > -1)
        return true;
    }
    return false;
  }, "isSafe");
  var safePattern = /* @__PURE__ */ __name2(function(prefix2) {
    var prev = result[result.length - 1];
    var prevText = prefix2 || (prev && typeof prev === "string" ? prev : "");
    if (prev && !prevText) {
      throw new TypeError('Must have text between two parameters, missing text after "'.concat(prev.name, '"'));
    }
    if (!prevText || isSafe(prevText))
      return "[^".concat(escapeString(delimiter), "]+?");
    return "(?:(?!".concat(escapeString(prevText), ")[^").concat(escapeString(delimiter), "])+?");
  }, "safePattern");
  while (i < tokens.length) {
    var char = tryConsume("CHAR");
    var name = tryConsume("NAME");
    var pattern = tryConsume("PATTERN");
    if (name || pattern) {
      var prefix = char || "";
      if (prefixes.indexOf(prefix) === -1) {
        path += prefix;
        prefix = "";
      }
      if (path) {
        result.push(path);
        path = "";
      }
      result.push({
        name: name || key++,
        prefix,
        suffix: "",
        pattern: pattern || safePattern(prefix),
        modifier: tryConsume("MODIFIER") || ""
      });
      continue;
    }
    var value = char || tryConsume("ESCAPED_CHAR");
    if (value) {
      path += value;
      continue;
    }
    if (path) {
      result.push(path);
      path = "";
    }
    var open = tryConsume("OPEN");
    if (open) {
      var prefix = consumeText();
      var name_1 = tryConsume("NAME") || "";
      var pattern_1 = tryConsume("PATTERN") || "";
      var suffix = consumeText();
      mustConsume("CLOSE");
      result.push({
        name: name_1 || (pattern_1 ? key++ : ""),
        pattern: name_1 && !pattern_1 ? safePattern(prefix) : pattern_1,
        prefix,
        suffix,
        modifier: tryConsume("MODIFIER") || ""
      });
      continue;
    }
    mustConsume("END");
  }
  return result;
}
__name(parse, "parse");
__name2(parse, "parse");
function match(str, options) {
  var keys = [];
  var re = pathToRegexp(str, keys, options);
  return regexpToFunction(re, keys, options);
}
__name(match, "match");
__name2(match, "match");
function regexpToFunction(re, keys, options) {
  if (options === void 0) {
    options = {};
  }
  var _a = options.decode, decode = _a === void 0 ? function(x) {
    return x;
  } : _a;
  return function(pathname) {
    var m = re.exec(pathname);
    if (!m)
      return false;
    var path = m[0], index = m.index;
    var params = /* @__PURE__ */ Object.create(null);
    var _loop_1 = /* @__PURE__ */ __name2(function(i2) {
      if (m[i2] === void 0)
        return "continue";
      var key = keys[i2 - 1];
      if (key.modifier === "*" || key.modifier === "+") {
        params[key.name] = m[i2].split(key.prefix + key.suffix).map(function(value) {
          return decode(value, key);
        });
      } else {
        params[key.name] = decode(m[i2], key);
      }
    }, "_loop_1");
    for (var i = 1; i < m.length; i++) {
      _loop_1(i);
    }
    return { path, index, params };
  };
}
__name(regexpToFunction, "regexpToFunction");
__name2(regexpToFunction, "regexpToFunction");
function escapeString(str) {
  return str.replace(/([.+*?=^!:${}()[\]|/\\])/g, "\\$1");
}
__name(escapeString, "escapeString");
__name2(escapeString, "escapeString");
function flags(options) {
  return options && options.sensitive ? "" : "i";
}
__name(flags, "flags");
__name2(flags, "flags");
function regexpToRegexp(path, keys) {
  if (!keys)
    return path;
  var groupsRegex = /\((?:\?<(.*?)>)?(?!\?)/g;
  var index = 0;
  var execResult = groupsRegex.exec(path.source);
  while (execResult) {
    keys.push({
      // Use parenthesized substring match if available, index otherwise
      name: execResult[1] || index++,
      prefix: "",
      suffix: "",
      modifier: "",
      pattern: ""
    });
    execResult = groupsRegex.exec(path.source);
  }
  return path;
}
__name(regexpToRegexp, "regexpToRegexp");
__name2(regexpToRegexp, "regexpToRegexp");
function arrayToRegexp(paths, keys, options) {
  var parts = paths.map(function(path) {
    return pathToRegexp(path, keys, options).source;
  });
  return new RegExp("(?:".concat(parts.join("|"), ")"), flags(options));
}
__name(arrayToRegexp, "arrayToRegexp");
__name2(arrayToRegexp, "arrayToRegexp");
function stringToRegexp(path, keys, options) {
  return tokensToRegexp(parse(path, options), keys, options);
}
__name(stringToRegexp, "stringToRegexp");
__name2(stringToRegexp, "stringToRegexp");
function tokensToRegexp(tokens, keys, options) {
  if (options === void 0) {
    options = {};
  }
  var _a = options.strict, strict = _a === void 0 ? false : _a, _b = options.start, start = _b === void 0 ? true : _b, _c = options.end, end = _c === void 0 ? true : _c, _d = options.encode, encode = _d === void 0 ? function(x) {
    return x;
  } : _d, _e = options.delimiter, delimiter = _e === void 0 ? "/#?" : _e, _f = options.endsWith, endsWith = _f === void 0 ? "" : _f;
  var endsWithRe = "[".concat(escapeString(endsWith), "]|$");
  var delimiterRe = "[".concat(escapeString(delimiter), "]");
  var route = start ? "^" : "";
  for (var _i = 0, tokens_1 = tokens; _i < tokens_1.length; _i++) {
    var token = tokens_1[_i];
    if (typeof token === "string") {
      route += escapeString(encode(token));
    } else {
      var prefix = escapeString(encode(token.prefix));
      var suffix = escapeString(encode(token.suffix));
      if (token.pattern) {
        if (keys)
          keys.push(token);
        if (prefix || suffix) {
          if (token.modifier === "+" || token.modifier === "*") {
            var mod = token.modifier === "*" ? "?" : "";
            route += "(?:".concat(prefix, "((?:").concat(token.pattern, ")(?:").concat(suffix).concat(prefix, "(?:").concat(token.pattern, "))*)").concat(suffix, ")").concat(mod);
          } else {
            route += "(?:".concat(prefix, "(").concat(token.pattern, ")").concat(suffix, ")").concat(token.modifier);
          }
        } else {
          if (token.modifier === "+" || token.modifier === "*") {
            throw new TypeError('Can not repeat "'.concat(token.name, '" without a prefix and suffix'));
          }
          route += "(".concat(token.pattern, ")").concat(token.modifier);
        }
      } else {
        route += "(?:".concat(prefix).concat(suffix, ")").concat(token.modifier);
      }
    }
  }
  if (end) {
    if (!strict)
      route += "".concat(delimiterRe, "?");
    route += !options.endsWith ? "$" : "(?=".concat(endsWithRe, ")");
  } else {
    var endToken = tokens[tokens.length - 1];
    var isEndDelimited = typeof endToken === "string" ? delimiterRe.indexOf(endToken[endToken.length - 1]) > -1 : endToken === void 0;
    if (!strict) {
      route += "(?:".concat(delimiterRe, "(?=").concat(endsWithRe, "))?");
    }
    if (!isEndDelimited) {
      route += "(?=".concat(delimiterRe, "|").concat(endsWithRe, ")");
    }
  }
  return new RegExp(route, flags(options));
}
__name(tokensToRegexp, "tokensToRegexp");
__name2(tokensToRegexp, "tokensToRegexp");
function pathToRegexp(path, keys, options) {
  if (path instanceof RegExp)
    return regexpToRegexp(path, keys);
  if (Array.isArray(path))
    return arrayToRegexp(path, keys, options);
  return stringToRegexp(path, keys, options);
}
__name(pathToRegexp, "pathToRegexp");
__name2(pathToRegexp, "pathToRegexp");
var escapeRegex = /[.+?^${}()|[\]\\]/g;
function getOriginalPathPrefix(requestPath, normalizedPrefix) {
  let end = 0;
  for (let index = 0; index < normalizedPrefix.length; index++) {
    end++;
    if (normalizedPrefix[index] === "/") {
      while (requestPath[end] === "/") {
        end++;
      }
    }
  }
  return requestPath.slice(0, end);
}
__name(getOriginalPathPrefix, "getOriginalPathPrefix");
__name2(getOriginalPathPrefix, "getOriginalPathPrefix");
function* executeRequest(request) {
  const requestPath = new URL(request.url).pathname;
  const normalizedRequestPath = requestPath.replace(/\/+/g, "/");
  for (const route of [...routes].reverse()) {
    if (route.method && route.method !== request.method) {
      continue;
    }
    const routeMatcher = match(route.routePath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const mountMatcher = match(route.mountPath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const matchResult = routeMatcher(requestPath) || routeMatcher(normalizedRequestPath);
    const originalMountMatch = mountMatcher(requestPath);
    const mountMatchResult = originalMountMatch || mountMatcher(normalizedRequestPath);
    if (matchResult && mountMatchResult) {
      const path = originalMountMatch ? originalMountMatch.path : getOriginalPathPrefix(requestPath, mountMatchResult.path);
      for (const handler of route.middlewares.flat()) {
        yield {
          handler,
          params: matchResult.params,
          path
        };
      }
    }
  }
  for (const route of routes) {
    if (route.method && route.method !== request.method) {
      continue;
    }
    const routeMatcher = match(route.routePath.replace(escapeRegex, "\\$&"), {
      end: true
    });
    const mountMatcher = match(route.mountPath.replace(escapeRegex, "\\$&"), {
      end: false
    });
    const matchResult = routeMatcher(requestPath);
    const mountMatchResult = mountMatcher(requestPath);
    if (matchResult && mountMatchResult && route.modules.length) {
      for (const handler of route.modules.flat()) {
        yield {
          handler,
          params: matchResult.params,
          path: matchResult.path
        };
      }
      break;
    }
  }
}
__name(executeRequest, "executeRequest");
__name2(executeRequest, "executeRequest");
var pages_template_worker_default = {
  async fetch(originalRequest, env, workerContext) {
    let request = originalRequest;
    const handlerIterator = executeRequest(request);
    let data = {};
    let isFailOpen = false;
    const next = /* @__PURE__ */ __name2(async (input, init) => {
      if (input !== void 0) {
        let url = input;
        if (typeof input === "string") {
          url = new URL(input, request.url).toString();
        }
        request = new Request(url, init);
      }
      const result = handlerIterator.next();
      if (result.done === false) {
        const { handler, params, path } = result.value;
        const context = {
          request: new Request(request.clone()),
          functionPath: path,
          next,
          params,
          get data() {
            return data;
          },
          set data(value) {
            if (typeof value !== "object" || value === null) {
              throw new Error("context.data must be an object");
            }
            data = value;
          },
          env,
          waitUntil: workerContext.waitUntil.bind(workerContext),
          passThroughOnException: /* @__PURE__ */ __name2(() => {
            isFailOpen = true;
          }, "passThroughOnException")
        };
        const response = await handler(context);
        if (!(response instanceof Response)) {
          throw new Error("Your Pages function should return a Response");
        }
        return cloneResponse(response);
      } else if ("ASSETS") {
        const response = await env["ASSETS"].fetch(request);
        return cloneResponse(response);
      } else {
        const response = await fetch(request);
        return cloneResponse(response);
      }
    }, "next");
    try {
      return await next();
    } catch (error) {
      if (isFailOpen) {
        const response = await env["ASSETS"].fetch(request);
        return cloneResponse(response);
      }
      throw error;
    }
  }
};
var cloneResponse = /* @__PURE__ */ __name2((response) => (
  // https://fetch.spec.whatwg.org/#null-body-status
  new Response(
    [101, 204, 205, 304].includes(response.status) ? null : response.body,
    response
  )
), "cloneResponse");
var drainBody = /* @__PURE__ */ __name2(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
__name2(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name2(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = pages_template_worker_default;
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
__name2(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
__name2(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");
__name2(__facade_invoke__, "__facade_invoke__");
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  static {
    __name(this, "___Facade_ScheduledController__");
  }
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name2(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name2(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name2(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
__name2(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name2((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name2((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
__name2(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;

// ../../tmp/wdev/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody2 = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default2 = drainBody2;

// ../../tmp/wdev/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError2(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError2(e.cause)
  };
}
__name(reduceError2, "reduceError");
var jsonError2 = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError2(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default2 = jsonError2;

// .wrangler/tmp/bundle-YWRDTi/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__2 = [
  middleware_ensure_req_body_drained_default2,
  middleware_miniflare3_json_error_default2
];
var middleware_insertion_facade_default2 = middleware_loader_entry_default;

// ../../tmp/wdev/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__2 = [];
function __facade_register__2(...args) {
  __facade_middleware__2.push(...args.flat());
}
__name(__facade_register__2, "__facade_register__");
function __facade_invokeChain__2(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__2(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__2, "__facade_invokeChain__");
function __facade_invoke__2(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__2(request, env, ctx, dispatch, [
    ...__facade_middleware__2,
    finalMiddleware
  ]);
}
__name(__facade_invoke__2, "__facade_invoke__");

// .wrangler/tmp/bundle-YWRDTi/middleware-loader.entry.ts
var __Facade_ScheduledController__2 = class ___Facade_ScheduledController__2 {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__2)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler2(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__2 === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__2.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__2) {
    __facade_register__2(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__2(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__2(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler2, "wrapExportedHandler");
function wrapWorkerEntrypoint2(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__2 === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__2.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__2) {
    __facade_register__2(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__2(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__2(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint2, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY2;
if (typeof middleware_insertion_facade_default2 === "object") {
  WRAPPED_ENTRY2 = wrapExportedHandler2(middleware_insertion_facade_default2);
} else if (typeof middleware_insertion_facade_default2 === "function") {
  WRAPPED_ENTRY2 = wrapWorkerEntrypoint2(middleware_insertion_facade_default2);
}
var middleware_loader_entry_default2 = WRAPPED_ENTRY2;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__2 as __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default2 as default
};
//# sourceMappingURL=functionsWorker-0.6624038442986531.js.map
