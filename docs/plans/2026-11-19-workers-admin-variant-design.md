# 设计文档：admin-cf Workers 变体（Track C）—— 后台 API 移植进 Cloudflare Worker

日期：2026-11-19　状态：已批准（会话内确认）　关联：DEPLOYMENT.md（A/B 轨道）、admin-cf/README.md

## 1. 背景

- 线上目标为 Cloudflare **Workers**（静态资产 + 代码）：`firefly-hyde.mourn.workers.dev`（账号 subdomain `mourn`）。
  不是 Cloudflare Pages（`*.pages.dev`）。用户明确只走 Workers 形态。
- 现状 `wrangler.jsonc` 是**纯静态资产 Worker**（无 `main`、无 KV、无 secrets）：
  - `/admin/` 404：部署的资源集里没有 admin 文件（构建期 admin 装配步骤曾丢失，5bd0ab6b 修复；且 CF 布局在 `dist/client`，
    仓库根 wrangler.jsonc 的 `assets.directory` 却指向 `./dist`，存在错位部署的可能）。
  - 即便静态 admin 页面齐了，`/api/*` 仍全部 404：`admin-cf/functions/` 是 Pages Functions 目录约定，
    只在 `wrangler pages deploy` 下生效；纯静态 Worker 上传后它们只是不执行的文件。
- 结论：要让 Workers 目标上的后台完整可用（登录 / 读 / 写回 CNB），需要新增一个 **Workers 变体（Track C）**：
  worker 代码入口路由 `/api/*` 到 admin-cf 现有函数处理器，静态资产经 `env.ASSETS` 提供，KV/secrets 挂在 Worker 上。

## 2. 目标 / 非目标

**目标**

- `https://firefly-hyde.mourn.workers.dev/admin/` 完整可用：登录（含 KV 限流）、读（CNB API + KV）、写（isomorphic-git push CNB）。
- 业务函数代码**零改动**复用 `admin-cf/functions/`（运行时已是 Worker 兼容：Web Crypto、KV API、预打包 isomorphic-git，零 Node 内置依赖）。
- 路由表由生成器产出，与函数目录永不失同步（`gen:admin-cf` 门禁覆盖）。
- 一条命令完成构建+部署：`pnpm deploy:workers`。

**非目标**

- 不改 A（EdgeOne）/ B（Pages）轨道的行为。
- 不引入 SSR（站点全静态；Astro CF adapter 的 `dist/server` 产物不用，保持静态）。
- 不做 Workers 专属的新功能（如 R2/D1）；写通道沿用 CNB git push。

## 3. 架构

```
firefly-hyde Worker（wrangler deploy，静态资产 + 代码）
├─ main: admin-cf/worker/entry.js                    ← 新增（手写）
│   ├─ /api/* 命中路由表 → _middleware.js（原样复用）
│   │      → admin-cf/functions/api/**.js 的 onRequest(context)   ← 原样复用
│   ├─ /api/* 未命中（如博客静态数据 /api/*.json）→ env.ASSETS.fetch(request)
│   └─ 其余全部路径 → env.ASSETS.fetch(request)（静态资产 = dist/client，含 admin/）
├─ assets: ./dist/client（binding: ASSETS）
│   ├─ exclude: functions/**、_routes.json、_headers（Pages 专用产物，防 API 源码当静态文件外泄）
│   ├─ headers: 复刻原 _headers（hashed 资产 immutable、build-info.json no-store）
│   └─ not_found_handling: 404-page（复用博客 404.html）
└─ KV: FIREFLY_KV（限流桶 + moments/announcements/quotes/friends 等数据）
   secrets: 与 Pages 轨道同名同语义（见 §6）
```

### 3.1 路由表（生成物）

`admin-cf/scripts/gen-functions.mjs` 末尾新增一步：扫描**终态** `functions/api/**`，生成
`admin-cf/worker/routes.generated.js`（ESM，命名空间 `import * as mN` 全部路由文件 + 段描述表），并登记进
`functions/.generated-manifest.json`（`workerRoutes` 字段）。

段描述（紧凑形式，`segs` 数组逐项）：

| 记号 | 含义 |
|---|---|
| `["s", "posts"]` | 静态段，字面匹配 |
| `["p", "name"]` | 动态段 `[name]`：消费 1 段，值 **decode 后** 写入 `params.name`（Nitro/Pages 语义） |
| `["c", "path", true]` | catch-all `[[...path]]`：末段，`true`=可选（`[[...]]`，可消费 0 段）；值 = **未解码** 原始段数组（沿用现有 `posts/[[...path]].js` 的逐段解码约定） |

匹配优先级：静态段数多（动态段数少）者优先 —— 即 exact > 动态段 > catch-all；
并列时按路由表顺序（生成序稳定）。尾斜杠归一化：`/api/auth/login/` 与 `/api/auth/login` 等价（匹配前去掉单个尾部 `/`）。

**处理器分发**（实现时发现）：部分路由文件只导出方法专属处理器（`image/list.js` 仅 `onRequestGet`，
`image/delete.js` / `image/token.js` 仅 `onRequestPost`），因此路由表用命名空间导入，entry.js 按
`onRequest` → `onRequest<Method>` → 405 `method_not_allowed` 依次分发（与 Pages 语义一致）。

### 3.2 入口 entry.js（手写，KEEP 集）

- `context = { request, env, params, waitUntil, log }`（现有函数只用到 `request/env/params`，
  多给 `waitUntil/log` 保持与 Pages context 同形，向后兼容）。
- middleware 链：`middleware(context, next)`，`next()` = 调处理器；`_middleware.js` 行为原样
  （非 /api 放行、白名单、cookie 存在性检查）。
- 与 Pages 的行为差异（有意）：Pages 的 `_middleware.js` 作用于**全站**（含未命中函数的静态 /api/*.json，
  会被 cookie 检查拦成 401）；Workers 入口下未命中函数的 /api/* 直接走 ASSETS 静态回退，**保持公开可读**
  （博客前台静态数据 JSON 本就无鉴权）。命中函数的路径鉴权行为与 Pages 完全一致。
- 静态回退（serveStatic，实现时补充）：非 /api 路径未命中静态资产 → 由 worker 兜底返回博客 404 页
  （取 `/404`，CF html_handling 自动映射到 `404.html`；实测 `/404/`、`/404.html` 为 307，故不直接取）；
  未命中的 /api/* 保持裸 404，不套 404 页（API 语义）。

### 3.3 wrangler.jsonc（仓库根，改造）

```jsonc
{
  "name": "firefly-hyde",                  // 原 TODO 占位 my-blog → 实名
  "compatibility_date": "2025-01-01",
  "compatibility_flags": ["nodejs_compat"],
  "main": "admin-cf/worker/entry.js",
  "assets": {
    "directory": "./dist/client",          // CF 布局（CF_WORKERS=1 astro build 输出），纠正 ./dist 错位
    "binding": "ASSETS",
    "run_worker_first": ["/api/*"]         // /api/* 一律先进 worker（关键，见下）
  },
  "kv_namespaces": [{ "binding": "FIREFLY_KV", "id": "<PASTE-YOUR-KV-NAMESPACE-ID>" }]
}
```

实现时发现的三个 wrangler 4.147 约束（均以实测为准，替代设计初稿的 assets.exclude/headers 方案）：

1. **不支持 `assets.exclude` / `assets.headers`**：`node_modules/wrangler/config-schema.json` 的 assets 仅含
   binding/directory/html_handling/not_found_handling/run_worker_first。Pages 专用产物（functions/、`_routes.json`）
   改由 `deploy-workers.mjs` 追加进 `<assets directory>/.assetsignore` 忽略（wrangler 上传/本地 dev 均认该文件，
   防 `/functions/_shared/git-cf.js` 等 API 源码当静态文件对公网可读）。
2. **`_headers` 文件反而被识别**：wrangler 4.147 会解析静态资产目录下的 `_headers`（dev 实测
   “Parsed 5 valid header rules”），assemble 生成的缓存/安全头靠它生效——故 `.assetsignore` **不**忽略 `_headers`。
3. **`not_found_handling: "404-page"` 会吞掉 /api/**：设了它且不设 `run_worker_first` 时，未命中静态资产的
   /api/* 直接返回 404/405，永远到不了 worker 路由（本地 wrangler dev 实测确诊）。因此：
   - `run_worker_first: ["/api/*"]` 保证 /api/* 先进 User Worker（数组形式 wrangler 4.147 可用）；
   - 不设 `not_found_handling`，非 /api 未命中进 worker，由 entry.js serveStatic 兜底 `/404` 页。

- KV id 为占位符：`deploy:workers` 前置守卫检测到占位符时给出明确指引（先 `npx wrangler kv namespace create FIREFLY_KV` 再填回）。
- `_routes.json` 无 Workers 对应运行时，忽略上传（`_headers` 保留生效）。

### 3.4 部署编排 scripts/deploy-workers.mjs（新增） + package.json

```
pnpm deploy:workers  =  node scripts/deploy-workers.mjs
  0. 守卫：wrangler.jsonc 的 FIREFLY_KV 占位符检查（缺失则打印指引退出）
  1. node admin-cf/scripts/gen-functions.mjs          （含 routes.generated.js 生成）
  2. CF_WORKERS=1 pnpm build                          （→ dist/client + dist/server）
  3. BUILD_ADMIN_CF=1 node scripts/assemble-admin-dist-cf.mjs （admin-cf 前端 → dist/client/admin/、functions/、_headers、_routes.json）
  4b. 往 dist/client/.assetsignore 追加 functions/、_routes.json（防 API 源码外泄；_headers 保留生效）
  4c. 清除指向别处的陈旧 .wrangler/deploy/config.json 重定向（防部署被劫持到旧产物配置）
  5. pnpm exec wrangler deploy                        （读仓库根 wrangler.jsonc）
```

Windows 注意：脚本内用 `process.env.CF_WORKERS="1"` 后 spawn pnpm，不依赖 `VAR=x` 前缀语法。

实现时发现的两个部署陷阱（已由脚本自动处理）：

- **`.wrangler/deploy/config.json` 劫持**：上一轮会话的 `wrangler pages dev` 留下该文件（configPath 指向
  `dist/client/wrangler.json`），此后 `wrangler dev`/`deploy` 会用那个旧产物配置而不是仓库根 wrangler.jsonc
  （2026-11 本地实测：dev 显示 “Using redirected Wrangler configuration”，绑定里冒出 SESSION/IMAGES）。
  脚本 4c 在指向非仓库根配置时删除它。
- **CF adapter 生成的 `.assetsignore`** 已含 wrangler.json/.dev.vars；脚本 4b 幂等追加 functions//_routes.json。

## 4. 数据 / 凭据（用户侧一次性，见 §6）

KV 数据源为 EdgeOne 侧存量数据（moments/announcements/quotes/friends/site_flags 等），
用 `admin-cf/scripts/kv-sync.mjs` 导出后批量导入（与 B 轨道 §3.6 相同流程）。

## 5. 验证

| 层 | 方式 | 说明 |
|---|---|---|
| 路由表 | gen-functions 重跑 diff | 路由文件增减 → 表自动同步；manifest 审计 |
| 本地 e2e | `npx wrangler dev`（miniflare，KV 本地模拟，`.dev.vars` 提供测试 secrets） | curl：`/`、`/admin/`、登录 401/200、`/api/auth/me` 带 cookie、未命中 `/api/xxx` 静态回退 |
| 线上 | `CF_ORIGIN=https://firefly-hyde.mourn.workers.dev pnpm verify-deploy-cf` + 手工验收 | build-info commit 一致；写链路（git push CNB）只能线上验 |

本地实测结果（2026-11-19，wrangler 4.147.0 + miniflare，`.dev.vars` 测试凭据）：

| 请求 | 结果 | 说明 |
|---|---|---|
| `GET /` | 200 HTML | 静态首页 |
| `GET /admin/` | 200 HTML | admin SPA index（/admin/ 404 已修复） |
| `GET /missing-page-xyz` | 404 + 博客 404 页（406KB） | worker serveStatic 兜底 |
| `GET /api/auth/me`（无 cookie） | 401 `{"error":"unauthorized"}` | middleware cookie 检查 |
| `POST /api/auth/login`（错密码） | 401 | PBKDF2 校验拒绝 |
| `POST /api/auth/login`（正确） | 200 `{"ok":true,"username":"admin"}` + Set-Cookie | JWT 签发（Web Crypto HMAC） |
| `GET /api/auth/me`（带 cookie） | 200 `{"username":"admin",...}` | JWT 验签通过 |
| `GET /api/posts`（带 cookie） | 401 `读取目录失败…（401）` | dummy CNB_TOKEN 被 CNB API 拒绝——证明路由+鉴权已通过、走到了 CNB 读链路；线上换真 token 即 200 |
| `GET /api/public/friends` | 200 `{"friends":[],"total":0}` | 公开 KV 接口（空数据） |
| `GET /api/allPostMeta.json` | 200 `[]` | 未命中函数的 /api/* 静态直出 |

`.dev.vars` 加入 `.gitignore`（wrangler dev 约定路径）。

## 6. 用户侧一次性步骤（CF 账号 mourn）

1. `npx wrangler kv namespace create FIREFLY_KV` → 把 namespace id 填回 `wrangler.jsonc`
2. secrets（逐个 `npx wrangler secret put <KEY>` 或控制台）：
   `ADMIN_USERNAME`、`ADMIN_PASSWORD_HASH`（`cd admin && node scripts/generate-password-hash.mjs "<明文>"`）、
   `JWT_SECRET`、`CNB_TOKEN`（需 git push 写权限）、`CNB_USERNAME`、`CNB_REPO`、`CNB_BRANCH`、
   可选 `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`/`PUBLIC_ALLOWED_ORIGIN`/`WECHAT_WORK_WEBHOOK`/`FRIEND_APPLY_WEBHOOK`/
   `QINIU_ACCESS_KEY`/`QINIU_SECRET_KEY`
3. 数据迁移（如需）：`node admin-cf/scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USERNAME> '<PASSWORD>'`
   → `npx wrangler kv key bulk FIREFLY_KV --json kv-export.json --remote`（子命令以 --help 为准）
4. `pnpm deploy:workers` → 验收清单见 DEPLOYMENT.md §7（只读链路 → 登录 → 写链路）

## 7. 风险与约束

- **30s wall-clock**：写链路（git-cf.js）目标 <10s，与 B 轨道相同约束（付费可延长）；免费层内存 128MB（shallow 仓库体积大时接近上限，与 B 同）。
- **限流/安全语义不变**：登录 KV 限流、middleware cookie 检查、requireAuth JWT 验签全部原样。
- **静态回退差异**：未命中 /api/* 走 ASSETS（含 404-page），与 B 轨道 Pages 行为一致（Pages 未命中函数也落静态）。
- **A 轨道不受影响**：EdgeOne 构建/部署链路零改动。
- `dist/server`（Astro CF adapter 服务端产物）不部署、不引用；纯静态站点无需 SSR worker。

## 8. 改动文件清单

| 文件 | 动作 |
|---|---|
| `admin-cf/worker/entry.js` | 新增（手写，KEEP 集） |
| `admin-cf/worker/routes.generated.js` | 生成物（gen-functions 产出） |
| `admin-cf/scripts/gen-functions.mjs` | 扩展：生成路由表 + manifest 登记 |
| `wrangler.jsonc` | 改造（§3.3） |
| `scripts/deploy-workers.mjs` | 新增（§3.4） |
| `package.json` | `deploy:workers` 脚本 |
| `DEPLOYMENT.md` | 补 Track C 说明 + 一次性配置 |
| `admin-cf/README.md` | 补 Workers 变体小节 |
| `.gitignore` | `.dev.vars` |
