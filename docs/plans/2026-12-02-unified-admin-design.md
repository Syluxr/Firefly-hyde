# 设计文档：统一管理后台（删除双目录，一套 `admin/` 同时兼容 Cloudflare 与 EdgeOne）

日期：2026-12-02　状态：已批准（会话内确认）　关联：DEPLOYMENT.md、admin/README.md、docs/cloudflare-setup-checklist.md

## 1. 背景

仓库历史上并存两套几乎完全重复的管理后台目录：
- `admin/`（EdgeOne Makers 变体：`src/` + `node_modules/` + `edge-functions/` + `cloud-functions/` + Node `isomorphic-git` bundle）
- `admin-cf/`（Cloudflare Pages/Workers 变体：`src/` 镜像 + 第二套 `node_modules/` + 正则改写生成的 `functions/` + KEEP 集 + Web `isomorphic-git` bundle + `worker/` + `gen-functions.mjs` + `sync-from-edgeone.mjs`）

两套并存导致：
1. 前端代码、依赖（`node_modules`）、`pnpm-lock.yaml`、`isomorphic-git` bundle 与大量后端函数全部双份冗余；
2. 每次改后台都要在 `admin/` 修改后再跑 `sync-from-edgeone.mjs` 与 409 行正则改写的 `gen-functions.mjs`；
3. EdgeOne 侧的云函数仍使用旧的 `/tmp + node:fs` 写通道，未享受 CF 侧的 GitHub Git Data API 快速通道与 `BUILDS_SOURCE` 多源能力。

用户明确要求：合并为一个唯一的后台目录 `admin/`，减少体积占用，且 Cloudflare（Pages / Workers）与 EdgeOne Pages 两方均正常可用。

## 2. 架构设计（一套源码，构建期按目标装包）

### 2.1 目录布局（删除 `admin-cf/` 与旧 `admin/{edge,cloud}-functions/`）

```
admin/
├─ src/                           唯一前端 SPA（React 18 + Vite 5 + Semi Design）
├─ index.html / package.json / vite.config.ts / tsconfig*.json
├─ functions/                     唯一后端源码（32 个路由 + 共享层 + CF 中间件）
│  ├─ _middleware.js              Cloudflare Pages / Workers 中间件
│  ├─ _shared/                    统一纯 Web 标准共享模块（零 node:* 依赖）
│  │  ├─ cnb.js                   目标感知读通道（CNB / GitHub + BUILDS_SOURCE）
│  │  ├─ git.js                   统一写通道（GitHub Git Data API 免 clone；CNB 走内存 isomorphic-git）
│  │  ├─ jwt.js                   Web Crypto HS256（CF Workers 与 Node 22 原生支持）
│  │  ├─ requireAuth.js           统一鉴权辅助
│  │  ├─ memory-fs-client.js      零依赖内存 fs
│  │  ├─ cookie.js / frontmatter.js / response.js
│  │  └─ vendor/isomorphic-git.bundle.js   唯一通用 bundle（Web/ESM，gitignore，构建期生成）
│  └─ api/**                      全部 32 个路由（22 个单文件双平台 KV 路由 + 10 个云函数路由）
├─ worker/
│  ├─ entry.js                    Cloudflare Workers (Track C) fetch 入口
│  └─ routes.generated.js         Worker 路由表（由 scripts/gen-routes.mjs 扫描生成）
├─ edgeone/                       EdgeOne 平台薄配置（仅 2 个文件）
│  ├─ middleware.js               EdgeOne 根中间件
│  └─ edgeone.json                EdgeOne cloudFunctions maxDuration 与缓存头
└─ scripts/
   ├─ gen-routes.mjs              扫描 functions/api/** 生成 worker/routes.generated.js
   ├─ bundle-isomorphic-git.mjs   打包唯一通用 bundle（functions/_shared/vendor/isomorphic-git.bundle.js）
   ├─ generate-password-hash.mjs / kv-sync.mjs / seed-all.mjs
   └─ smoke-*.mjs / smoke-image-hosting.ts / spike-git.mjs
```

### 2.2 双平台运行时兼容机制

1. **23 个 KV 路由（单文件、零本地 import）**
   - 保持单文件零 import 以满足 EdgeOne Edge Functions 硬约束（禁止跨文件 import，否则 545），Cloudflare Pages/Workers 同样原生支持。
   - 统一双端 `getKV(context)`：优先读 `context?.env?.FIREFLY_KV`（Cloudflare），否则回退全局 `firefly_kv`（EdgeOne）。
   - `public/friend-apply.js`：`cf-connecting-ip` 优先（EdgeOne 自动回落 `x-forwarded-for` / `context.clientIp`）；`kv.put` 的 `{ expirationTtl }` 仅在 CF KV 分支传入，EdgeOne 保持双参 `kv.put(k, v)`；`context.waitUntil` 带存在性守卫。
   - 错误提示文案中性化（同时兼容 Cloudflare 与 EdgeOne）。

2. **9 个 Git / Auth / Build 路由**
   - `auth/login.js`、`auth/me.js`、`build/status.js`、`config/index.js`、`data/[name].js`、`image/repo.js`、`posts/index.js`、`posts/[[...path]].js`、`spec/[name].js`。
   - 全部基于 Web 标准 API（`crypto.subtle` PBKDF2/HMAC、`fetch`、`AbortSignal.timeout`、`TextEncoder/Decoder`、`atob/btoa`）与零依赖内存 `git.js`；Cloudflare Workers 与 EdgeOne Cloud Functions（Node.js 22，`edgeone.json` 已声明 `22.11.0`）均原生支持。
   - `auth/login.js` 登录限流在无 KV 时（EdgeOne Cloud Functions）自动降级放行。

3. **构建期双目标装包**
   - **Cloudflare（`scripts/assemble-admin-dist-cf.mjs` / `scripts/workers-build.mjs`）**：
     - `admin/scripts/gen-routes.mjs` → `CF_WORKERS=1 pnpm build` → 复制 `admin/dist/` → `<siteRoot>/admin/`、`admin/functions/` → `<siteRoot>/functions/`、生成 `_headers` 与 `_routes.json`（Workers 模式 `.assetsignore` 排除 `functions/` 与 `_routes.json`）。
     - `wrangler.jsonc` 的 `main` 指向 `admin/worker/entry.js`。
   - **EdgeOne（`scripts/assemble-admin-dist.mjs`）**：
     - 复制 `admin/dist/` → `dist/admin/`；
     - 按明确白名单将 23 个单文件 KV 路由复制到 `dist/edge-functions/api/**`；
     - 将 9 个云路由与 `admin/functions/_shared/**` 复制到 `dist/cloud-functions/**`，自动将 `api/posts/[[...path]].js` 重命名为 EdgeOne 语法 `api/posts/[[path]].js`；
     - 复制 `admin/edgeone/middleware.js`、`admin/edgeone/edgeone.json` 并生成 `dist/package.json`。

## 3. 删除项与配套改造

- 删除整个 `admin-cf/` 目录（含重复 `src/`、`node_modules/`、`pnpm-lock.yaml`、`gen-functions.mjs`、`sync-from-edgeone.mjs`）。
- 删除旧 `admin/edge-functions/`、`admin/cloud-functions/`、`admin/middleware.js`、`admin/edgeone.json`、`admin/scripts/build-deploy-dist.mjs`。
- 同步更新：`wrangler.jsonc`、`package.json`、`.gitignore`、`.cnb.yml`、`.github/workflows/deploy-cf-workers.yml`、`scripts/assemble-admin-dist.mjs`、`scripts/assemble-admin-dist-cf.mjs`、`scripts/workers-build.mjs`、`scripts/deploy-cf.mjs`、`scripts/deploy-workers.mjs`、`admin/README.md`、`DEPLOYMENT.md`、`docs/cloudflare-setup-checklist.md`。

## 4. 验证

1. `node admin/scripts/gen-routes.mjs` 与 `node admin/scripts/bundle-isomorphic-git.mjs` 成功，32 条路由完整。
2. `admin/` 下 `tsc -b`、`vite build` 通过；全量 `admin/functions/**/*.js` 语法检查通过。
3. 冒烟测试全通过：`smoke-builds-source.mjs`、`smoke-repo-upload.mjs`、`smoke-image-hosting.ts` + 新增双平台装包/兼容性校验（验证 23 个 KV 路由零本地 import 且兼容 `FIREFLY_KV` + `firefly_kv`，验证 EdgeOne `dist/` 装包结构与 `[[path]].js` 可在 Node 22 直接 import，验证 `admin/worker/entry.js` 可在 Node 22 直接 import 且 32 条路由全部命中）。
4. 全仓检查无残留失效的 `admin-cf` 引用。
