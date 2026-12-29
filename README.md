# LibreTV - 免费在线视频搜索与观看平台

<div align="center">
  <img src="image/logo.png" alt="LibreTV Logo" width="120">
  <br>
  <p><strong>自由观影，畅享精彩</strong></p>
</div>

## 📺 项目简介

LibreTV 是一个轻量级、免费的在线视频搜索与观看平台，提供来自多个视频源的内容搜索与播放服务。无需注册，即开即用，支持多种设备访问。项目结合了前端技术和后端代理功能，可部署在支持服务端功能的各类网站托管服务上。**项目门户**： [libretv.is-an.org](https://libretv.is-an.org)

本项目基于 [bestK/tv](https://github.com/bestK/tv) 进行重构与增强。

<details>
  <summary>点击查看项目截图</summary>
  <img src="https://github.com/user-attachments/assets/df485345-e83b-4564-adf7-0680be92d3c7" alt="项目截图" style="max-width:600px">
</details>

## 🚀 快速部署

选择以下任一平台，点击一键部署按钮，即可快速创建自己的 LibreTV 实例：

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FLibreSpark%2FLibreTV)  
[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/LibreSpark/LibreTV)  
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/LibreSpark/LibreTV)

## 🚨 重要声明

- 本项目仅供学习和个人使用，为避免版权纠纷，必须设置PASSWORD环境变量
- 请勿将部署的实例用于商业用途或公开服务
- 如因公开分享导致的任何法律问题，用户需自行承担责任
- 项目开发者不对用户的使用行为承担任何法律责任

## ⚠️ 同步与升级

Pull Bot 会反复触发无效的 PR 和垃圾邮件，严重干扰项目维护。作者可能会直接拉黑所有 Pull Bot 自动发起的同步请求的仓库所有者。

**推荐做法：**

建议在 fork 的仓库中启用本仓库自带的 GitHub Actions 自动同步功能（见 `.github/workflows/sync.yml`）。 

如需手动同步主仓库更新，也可以使用 GitHub 官方的 [Sync fork](https://docs.github.com/cn/github/collaborating-with-issues-and-pull-requests/syncing-a-fork) 功能。

对于更新后可能会出现的错误和异常，在设置中备份配置后，首先清除页面Cookie，然后 Ctrl + F5 刷新页面。再次访问网页检查是否解决问题。


## 📋 详细部署指南

### Cloudflare Pages

> 本项目是**纯静态站点 + Pages Functions**，必须部署为 **Pages 项目**（不是 Workers）。
> 仓库根目录的 [wrangler.toml](wrangler.toml) 已声明 `name = "mmtv"`、`pages_build_output_dir = "."`，
> 服务端逻辑全部在 `functions/`（`_middleware.js` 密码注入、`proxy/[[path]].js` 代理）。

#### 方式一：Dashboard 连接 Git（推荐）

1. Fork 或克隆本仓库到您的 GitHub 账户
2. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **创建** → 切到 **Pages** 标签页（不要选 Worker）→ 连接您的 Git 仓库
3. 项目名填 `mmtv`（与 `wrangler.toml` 的 `name` 保持一致）
4. 构建配置：
   - 框架预设：`None`
   - **构建命令（Build command）：留空**
   - **输出目录（Build output directory）：`/`**（即仓库根目录，本项目没有构建步骤）
   - **不要**把部署命令填成 `npx wrangler deploy`（那是 Workers 的部署命令，会直接失败，见下方「常见坑」）
5. **⚠️ 重要：在「设置」→「变量和机密」中添加 `PASSWORD`（必须设置）**
6. 点击「保存并部署」。部署后的 Functions 生效路径为 `/proxy/*`，中间件对 `/`、`/index.html`、`/player.html`、`/s=*` 注入密码哈希

#### 方式二：命令行 Wrangler

```bash
npx wrangler login
# 读取 wrangler.toml：项目名 mmtv、输出目录为仓库根目录
npx wrangler pages deploy

# 需要显式指定时：
# npx wrangler pages deploy . --project-name mmtv --branch main

# 设置密码（也可以在 Dashboard 里配）
npx wrangler pages secret put PASSWORD --project-name mmtv
```

首次执行会自动创建名为 `mmtv` 的 Pages 项目（得到 `https://mmtv.pages.dev`）。

#### 可选环境变量

除 `PASSWORD` 外，其余变量均可不配（Functions 内有默认值）：
`REQUEST_TIMEOUT`、`MAX_REDIRECTS`、`M3U8_MAX_BYTES`、`CACHE_TTL`、`MAX_RECURSION`、
`USER_AGENTS_JSON`（JSON 数组字符串）、`BLOCKED_HOSTS`、`BLOCKED_IP_PREFIXES`、
`ALLOW_PRIVATE_PROXY_TARGETS`、`DEBUG`。

m3u8 子列表缓存可选绑定 KV，**绑定变量名必须为 `LIBRETV_PROXY_KV`**（见 `wrangler.toml` 注释）；
未绑定时函数自动跳过缓存，播放不受影响。

#### 常见坑

- **`npx wrangler deploy` 报 “This project has a `functions` directory and static files in its root”**：
  根目录同时有静态文件和 `functions/` 时，Wrangler 会把根目录当 Workers 静态资源项目，而 Pages Functions
  无法自动迁移到 Workers。加上 `wrangler.toml` 后该命令会明确提示「这是 Pages 项目，请用 `wrangler pages deploy`」，
  CI 非交互环境仍会继续并以缺少入口文件失败 —— 因此**构建/部署命令必须留空或改成 `npx wrangler pages deploy`**。
- **项目名显示成 `mmtv.production` / 建成了 Worker**：说明项目建在 Workers 下，Pages Functions 不会生效。
  需在 Pages 里新建项目（名字 `mmtv`）。
- **输出目录填成 `dist`、`public`、`build`**：仓库没有构建产物，会 404。必须填 `/`（仓库根目录）。
- **改了 `functions/` 目录位置**：Functions 必须位于「输出目录」的 `functions/` 下。本项目输出目录就是根目录，
  所以 `functions/_middleware.js`、`functions/proxy/[[path]].js` 天然满足；调整目录结构时需同步修改
  `pages_build_output_dir`。
- **`shared/` 的相对导入**：`functions/proxy/[[path]].js` 通过 `../../shared/*.mjs` 引用 `proxy-auth`/`ssrf-guard`/`hls-rewrite`，
  Pages 打包（esbuild）会把这些模块内联进 Worker，无需额外配置；但不要把 `shared/` 移出仓库根目录。
- **`/s=关键词` 深链接 404**：Pages 对未命中静态文件的路径没有兜底，依赖根目录 [_redirects](_redirects) 的
  200 rewrite 回落到首页。rewrite 目标要写 `/` 而不是 `/index.html`——Pages 会把 `/index.html` 规范化成 `/`，
  写成 `/index.html` 时本地 `wrangler pages dev` 会 308 跳到 `/`，搜索关键词丢失。
  另外本地 `wrangler pages dev` 对未命中路径会兜底返回 `index.html`，本地正常不能证明线上正常。
- **`/player.html` 被 308 跳到 `/player`**：Cloudflare Pages 会去掉 `.html` 后缀做「pretty URL」跳转，属正常行为，
  密码注入仍然生效。
- **忘记配 `PASSWORD`**：页面会提示设置密码，`/proxy/*` 一律返回 401。
- 仓库根目录作为发布目录，意味着 `server.mjs`、`api/`、`netlify/` 等源码也会作为静态文件可被直接下载
  （与 Vercel 部署一致）；这不影响功能与鉴权，如需收敛需另行调整目录结构。

#### 本地验证

```bash
# 1) 打包 Pages Functions（验证 functions/ 与 shared/ 的相对导入）
npx wrangler pages functions build --outdir .wrangler/functions-build

# 2) 本地跑 Pages 运行时（含 Functions 与 _redirects）
npx wrangler pages dev . --port 8788 --binding PASSWORD=test123
#    http://localhost:8788/                     → 200，页面内 PASSWORD 为 test123 的 SHA-256
#    http://localhost:8788/proxy/https%3A%2F%2Fexample.com%2Fa.m3u8 → 401（未带鉴权参数）
#    http://localhost:8788/s=测试               → 200，回落到首页并注入密码哈希
```

### Vercel

1. Fork 或克隆本仓库到您的 GitHub/GitLab 账户
2. 登录 [Vercel](https://vercel.com/)，点击"New Project"
3. 导入您的仓库，使用默认设置
4. **⚠️ 重要：在"Settings" > "Environment Variables"中添加 `PASSWORD` 变量（必须设置）**
5. 点击"Deploy"


### Docker
```
docker run -d \
  --name libretv \
  --restart unless-stopped \
  -p 8899:8080 \
  -e PASSWORD=your_password \
  bestzwei/libretv:latest
```

### Docker Compose

`docker-compose.yml` 文件：

```yaml
services:
  libretv:
    image: bestzwei/libretv:latest
    container_name: libretv
    ports:
      - "8899:8080" # 将内部 8080 端口映射到主机的 8899 端口
    environment:
      - PASSWORD=${PASSWORD:-111111} # 可将 111111 修改为你想要的密码，默认为 your_password
    restart: unless-stopped
```
启动 LibreTV：

```bash
docker compose up -d
```
访问 `http://localhost:8899` 即可使用。

### 本地开发环境

项目包含后端代理功能，需要支持服务器端功能的环境：

```bash
# 首先，通过复制示例来设置 .env 文件（可选）
cp .env.example .env

# 安装依赖
npm install

# 启动开发服务器
npm run dev
```

访问 `http://localhost:8080` 即可使用（端口可在.env文件中通过PORT变量修改）。

> ⚠️ 注意：使用简单静态服务器（如 `python -m http.server` 或 `npx http-server`）时，视频代理功能将不可用，视频无法正常播放。完整功能测试请使用 Node.js 开发服务器。

## 🔧 自定义配置

### 密码保护

**重要提示**: 为确保安全，所有部署都必须设置 PASSWORD 环境变量，否则用户将看到设置密码的提示。


### API兼容性

LibreTV 支持标准的苹果 CMS V10 API 格式。添加自定义 API 时需遵循以下格式：
- 搜索接口: `https://example.com/api.php/provide/vod/?ac=videolist&wd=关键词`
- 详情接口: `https://example.com/api.php/provide/vod/?ac=detail&ids=视频ID`

**添加 CMS 源**:
1. 在设置面板中选择"自定义接口"
2. 接口地址: `https://example.com/api.php/provide/vod`

## ⌨️ 键盘快捷键

播放器支持以下键盘快捷键：

- **空格键**: 播放/暂停
- **左右箭头**: 快退/快进
- **上下箭头**: 音量增加/减小
- **M 键**: 静音/取消静音
- **F 键**: 全屏/退出全屏
- **Esc 键**: 退出全屏

## 🛠️ 技术栈

- HTML5 + CSS3 + JavaScript (ES6+)
- Tailwind CSS
- HLS.js 用于 HLS 流处理
- DPlayer 视频播放器核心
- Cloudflare/Vercel/Netlify Serverless Functions
- 服务端 HLS 代理和处理技术
- localStorage 本地存储

## ⚠️ 免责声明

LibreTV 仅作为视频搜索工具，不存储、上传或分发任何视频内容。所有视频均来自第三方 API 接口提供的搜索结果。如有侵权内容，请联系相应的内容提供方。

本项目开发者不对使用本项目产生的任何后果负责。使用本项目时，您必须遵守当地的法律法规。

## 🤝 衍生项目

它们提供了更多丰富的自定义功能，欢迎体验~

- **[MoonTV](https://github.com/senshinya/MoonTV)**  
- **[OrionTV](https://github.com/zimplexing/OrionTV)**  

## 🥇 感谢支持

- **[Sharon](https://sharon.io)**
- **[ZMTO](https://zmto.com)**
- **[YXVM](https://yxvm.com)**  