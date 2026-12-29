import path from 'path';
import express from 'express';
import axios from 'axios';
import cors from 'cors';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { validateProxyAuthParams } from './shared/proxy-auth.mjs';
import { checkProxyTarget } from './shared/ssrf-guard.mjs';
// 只复用 m3u8 路径判定（Range 是否透传），不参与 m3u8 重写
import { isM3u8Url } from './shared/hls-rewrite.mjs';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const config = {
  port: process.env.PORT || 8080,
  password: process.env.PASSWORD || '',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  timeout: parseInt(process.env.REQUEST_TIMEOUT || '5000'),
  maxRetries: parseInt(process.env.MAX_RETRIES || '2'),
  maxRedirects: parseInt(process.env.MAX_REDIRECTS || '5'),
  cacheMaxAge: process.env.CACHE_MAX_AGE || '1d',
  userAgent: process.env.USER_AGENT || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
  debug: process.env.DEBUG === 'true'
};

const log = (...args) => {
  if (config.debug) {
    console.log('[DEBUG]', ...args);
  }
};

const app = express();

app.use(cors({
  origin: config.corsOrigin,
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

function sha256Hash(input) {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    hash.update(input);
    resolve(hash.digest('hex'));
  });
}

// 密码占位符约定：模板 index.html / player.html 中的
// window.__ENV__.PASSWORD = "{{PASSWORD}}"; 必须保留该字面量。
// 四个注入端（本文件、Vercel middleware.js、Netlify netlify/edge-functions/inject-env.js、
// Cloudflare functions/_middleware.js）统一替换同一个占位符，改模板需同步这四处。
const PASSWORD_PLACEHOLDER = '{{PASSWORD}}';

function injectPasswordHash(html, passwordHash) {
  if (!html.includes(PASSWORD_PLACEHOLDER)) {
    throw new Error(`模板缺少密码占位符 ${PASSWORD_PLACEHOLDER}，密码保护会失效`);
  }
  // 替换全部出现位置，避免模板中存在多处占位符时只替换第一处
  return html.split(PASSWORD_PLACEHOLDER).join(passwordHash);
}

async function renderPage(filePath, password) {
  const content = fs.readFileSync(filePath, 'utf8');
  const passwordHash = password !== '' ? await sha256Hash(password) : '';
  return injectPasswordHash(content, passwordHash);
}

app.get(['/', '/index.html', '/player.html'], async (req, res) => {
  try {
    let filePath;
    switch (req.path) {
      case '/player.html':
        filePath = path.join(__dirname, 'player.html');
        break;
      default: // '/' 和 '/index.html'
        filePath = path.join(__dirname, 'index.html');
        break;
    }
    
    const content = await renderPage(filePath, config.password);
    res.send(content);
  } catch (error) {
    console.error('页面渲染错误:', error);
    res.status(500).send(error.message.includes(PASSWORD_PLACEHOLDER) ? '页面渲染失败：模板缺少密码占位符' : '读取静态页面失败');
  }
});

app.get('/s=:keyword', async (req, res) => {
  try {
    const filePath = path.join(__dirname, 'index.html');
    const content = await renderPage(filePath, config.password);
    res.send(content);
  } catch (error) {
    console.error('搜索页面渲染错误:', error);
    res.status(500).send(error.message.includes(PASSWORD_PLACEHOLDER) ? '页面渲染失败：模板缺少密码占位符' : '读取静态页面失败');
  }
});

// SSRF 防护：内置私网/保留网段表（shared/ssrf-guard.mjs）+ 环境变量附加黑名单。
// 语义变化：BLOCKED_HOSTS / BLOCKED_IP_PREFIXES 只做「附加」拦截，内置表始终生效。
function isValidUrl(urlString) {
  const { allowed, reason } = checkProxyTarget(urlString, {
    blockedHosts: process.env.BLOCKED_HOSTS,
    blockedIpPrefixes: process.env.BLOCKED_IP_PREFIXES,
    allowPrivateNetwork: process.env.ALLOW_PRIVATE_PROXY_TARGETS === 'true',
  });
  if (!allowed) log(`[SSRF 防护] 拒绝代理目标 ${urlString}: ${reason}`);
  return allowed;
}

// 验证代理请求的鉴权（具体规则见 shared/proxy-auth.mjs）
function validateProxyAuth(req) {
  // 用完整请求 URL 解析查询参数，避免不同 query parser 下的取值差异
  const searchParams = new URL(req.originalUrl, 'http://localhost').searchParams;
  return validateProxyAuthParams(searchParams, {
    password: config.password,
    hashPassword: sha256Hash,
  });
}

// 重定向目标被 SSRF 黑名单拒绝时抛出，调用方据此返回 400
class BlockedTargetError extends Error {
  constructor(targetUrl) {
    super(`重定向目标被拒绝: ${targetUrl}`);
    this.name = 'BlockedTargetError';
    this.targetUrl = targetUrl;
  }
}

// 手动跟随重定向：每一跳都重新做 SSRF 校验，避免 302 跳到内网。
// axios 默认 maxRedirects>0 会自己跟随且只在入口校验一次，故这里设为 0 手动处理。
// extraHeaders 用于透传 Range 等客户端请求头（每一跳都要带，否则重定向后区间请求丢失）。
async function requestFollowingRedirects(targetUrl, extraHeaders = {}) {
  let currentUrl = targetUrl;
  for (let hop = 0; hop <= config.maxRedirects; hop++) {
    try {
      return await axios({
        method: 'get',
        url: currentUrl,
        responseType: 'stream',
        timeout: config.timeout,
        maxRedirects: 0,
        headers: {
          'User-Agent': config.userAgent,
          ...extraHeaders
        }
      });
    } catch (error) {
      const status = error.response?.status;
      const location = error.response?.headers?.location;
      if (!(status >= 300 && status < 400) || !location) {
        throw error;
      }
      // 丢弃重定向响应体，避免占用连接
      const redirectBody = error.response?.data;
      if (redirectBody && typeof redirectBody.destroy === 'function') {
        redirectBody.destroy();
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isValidUrl(nextUrl)) {
        throw new BlockedTargetError(nextUrl);
      }
      log(`跟随重定向 ${status}: ${currentUrl} -> ${nextUrl}`);
      currentUrl = nextUrl;
      continue;
    }
  }
  throw new Error(`重定向次数超过上限 (${config.maxRedirects}): ${targetUrl}`);
}

app.get('/proxy/:encodedUrl', async (req, res) => {
  try {
    // 验证鉴权
    if (!(await validateProxyAuth(req))) {
      return res.status(401).json({
        success: false,
        error: '代理访问未授权：请检查密码配置或鉴权参数'
      });
    }

    const encodedUrl = req.params.encodedUrl;
    const targetUrl = decodeURIComponent(encodedUrl);

    // 安全验证
    if (!isValidUrl(targetUrl)) {
      return res.status(400).send('无效的 URL');
    }

    log(`代理请求: ${targetUrl}`);

    // 添加请求超时和重试逻辑
    const maxRetries = config.maxRetries;
    let retries = 0;

    // Range 透传：fMP4 / BYTERANGE 播放器按字节区间请求，不透传会退化成整包下载。
    // m3u8 是文本列表，切片没有意义，这里直接忽略它的 Range（与三端代理一致）。
    const extraHeaders = {};
    if (req.headers.range && !isM3u8Url(targetUrl)) {
      extraHeaders.Range = req.headers.range;
    }
    
    const makeRequest = async () => {
      try {
        return await requestFollowingRedirects(targetUrl, extraHeaders);
      } catch (error) {
        // 重定向到黑名单目标属于确定性拒绝，不重试
        if (error instanceof BlockedTargetError) {
          throw error;
        }
        // 4xx 是上游的确定性响应（目标不存在、无权限等），重试只会放大请求量
        const status = error.response?.status;
        if (status >= 400 && status < 500) {
          log(`上游返回 ${status}，不重试: ${targetUrl}`);
          throw error;
        }
        if (retries < maxRetries) {
          retries++;
          log(`重试请求 (${retries}/${maxRetries}): ${targetUrl}`);
          return makeRequest();
        }
        throw error;
      }
    };

    const response = await makeRequest();

    // 转发响应头（过滤敏感头）
    const headers = { ...response.headers };
    const sensitiveHeaders = (
      process.env.FILTERED_HEADERS || 
      'content-security-policy,cookie,set-cookie,x-frame-options,access-control-allow-origin'
    ).split(',');
    
    sensitiveHeaders.forEach(header => delete headers[header]);
    res.set(headers);

    // 206 Partial Content 必须原样回传状态码与 Content-Range，播放器据此判断区间是否命中
    res.status(response.status || 200);

    // 管道传输响应流
    response.data.pipe(res);
  } catch (error) {
    if (error instanceof BlockedTargetError) {
      console.warn(`[SSRF 防护] 已拦截不允许的重定向目标: ${error.targetUrl}`);
      return res.status(400).send('无效的 URL');
    }
    console.error('代理请求错误:', error.message);
    if (error.response) {
      res.status(error.response.status || 500);
      error.response.data.pipe(res);
    } else {
      res.status(500).send(`请求失败: ${error.message}`);
    }
  }
});

app.use(express.static(path.join(__dirname), {
  maxAge: config.cacheMaxAge
}));

app.use((err, req, res, next) => {
  console.error('服务器错误:', err);
  res.status(500).send('服务器内部错误');
});

app.use((req, res) => {
  res.status(404).send('页面未找到');
});

// 启动服务器
app.listen(config.port, () => {
  console.log(`服务器运行在 http://localhost:${config.port}`);
  if (config.password !== '') {
    console.log('用户登录密码已设置');
  } else {
    console.log('警告: 未设置 PASSWORD 环境变量，用户将被要求设置密码');
  }
  if (config.debug) {
    console.log('调试模式已启用');
    console.log('配置:', { ...config, password: config.password ? '******' : '' });
  }
});
