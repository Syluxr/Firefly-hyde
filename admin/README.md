# Firefly 统一管理后台（Cloudflare + EdgeOne 双平台通用）

Firefly 博客的 Web 管理后台。**已合并为唯一一套后台源码（`admin/`）并并站进主博客 `/admin/` 子路径**，构建期按目标平台装包，同时支持 **Cloudflare Workers（Track C）**、**Cloudflare Pages（Track B）** 与 **EdgeOne Pages（Track A）**（完整部署与迁移见仓库根 [DEPLOYMENT.md](../DEPLOYMENT.md) 与 [设计文档](../docs/plans/2026-12-02-unified-admin-design.md)）。

## 技术栈

- Vite 5 + React 18 + TypeScript
- Semi Design（`@douyinfe/semi-ui` + `@douyinfe/semi-icons`）
- React Router（HashRouter，免 SPA rewrite）
- TanStack Query（请求缓存 / 失效重取）
- md-editor-rt（Markdown 编辑器）

## 目录

```
admin/
├─ src/                 唯一前端 SPA（React + Semi，base=/admin/）
├─ functions/           唯一后端源码（32 个路由 + 纯 Web 标准共享层）
│  ├─ _middleware.js    Cloudflare Pages / Workers 全局鉴权中间件
│  ├─ _shared/          统一共享模块：cnb.js（读+BUILDS_SOURCE）/ git.js（GitHub API + 内存 isomorphic-git）/ jwt.js / requireAuth.js / memory-fs-client.js / cookie.js / frontmatter.js / response.js / vendor/
│  └─ api/**            22 个单文件双平台 KV 路由 + 10 个云函数路由
├─ worker/              Cloudflare Workers 入口（entry.js + scripts/gen-routes.mjs 生成的 routes.generated.js）
├─ edgeone/             EdgeOne 平台薄配置（middleware.js + edgeone.json，仅 EdgeOne 装包时复制）
└─ scripts/             gen-routes.mjs / bundle-isomorphic-git.mjs / kv-sync.mjs / seed-all.mjs / generate-password-hash.mjs / smoke-*
```

> 生产构建时：
> - **Cloudflare**：`pnpm build:workers` / `pnpm build:cf` 将 `admin/dist` 装到 `dist/client/admin/`，直接复用 `admin/functions/` 与 `admin/worker/entry.js`。
> - **EdgeOne**：`BUILD_ADMIN=1 pnpm build` 通过 `scripts/assemble-admin-dist.mjs` 自动将 `admin/functions/api/**` 拆分为 `dist/edge-functions/api/**`（零本地 import 单文件）与 `dist/cloud-functions/api/**`（引用 `_shared/`，并将 `posts/[[...path]].js` 重命名为 `posts/[[path]].js`），同时复制 `admin/edgeone/{middleware.js,edgeone.json}` 到 `dist/`。

## 本地开发

```bash
cd admin && pnpm install

# Cloudflare Workers（Track C，推荐）
npx wrangler dev                        # 仓库根，默认 8787（KV 本地模拟，secrets 放 .dev.vars）
cd admin && pnpm dev                    # 5173，默认 proxy /api/* → 8787

# Cloudflare Pages（Track B）
npx wrangler pages dev                  # 默认 8788
cd admin && VITE_API_BASE=http://localhost:8788 pnpm dev

# EdgeOne Pages（Track A）
edgeone makers dev                      # 默认 8088
cd admin && VITE_API_BASE=http://localhost:8088 pnpm dev
```

## 构建与部署

```bash
# 仓库根：
pnpm gen:admin                  # 新增/删除 functions/api/** 路由后更新 worker/routes.generated.js
pnpm deploy:workers             # Cloudflare Workers（Track C）一键构建 + 部署
pnpm build:cf && pnpm deploy:cf # Cloudflare Pages（Track B）
BUILD_ADMIN=1 pnpm build        # EdgeOne Pages（Track A）构建到 dist/
```

## 构建记录数据源（`BUILDS_SOURCE`）

后台「构建记录」页与仪表盘的「最近构建」由 `functions/_shared/cnb.js` 的 `getBuildLogs()` 提供：
- `auto`（缺省）：无 `GIT_REMOTE_URL` → CNB 构建日志；GitHub 源在有 CF 凭据（`CF_API_TOKEN`+`CF_ACCOUNT_ID`）时默认读 Cloudflare 构建（Pages / Workers Builds），无 CF 凭据回退 GitHub Actions runs。
- `cf` / `cnb`（同 `edgeone`）/ `github`：显式指定数据源。详参 [cloudflare-setup-checklist.md](../docs/cloudflare-setup-checklist.md) §2。

## 环境变量（生产）

在部署平台控制台（Cloudflare Workers/Pages 或 EdgeOne 项目设置）配置，双平台变量名完全一致：

| 变量 | 说明 |
|------|------|
| `ADMIN_USERNAME` | 后台登录用户名 |
| `ADMIN_PASSWORD_HASH` | 登录密码哈希，格式 `pbkdf2$100000$<salt>$<hash>`，用 `node scripts/generate-password-hash.mjs "<明文>"` 生成；真实值勿写进仓库 |
| `JWT_SECRET` | 会话 JWT 签名密钥 |
| `CNB_TOKEN` / `CNB_USERNAME` / `CNB_REPO` / `CNB_BRANCH` | 写回 Git / 触发仓库的 CNB 凭据 |
| `PUBLIC_ALLOWED_ORIGIN` | 公开 API 的 CORS 允许来源（博客域名，如 `https://your-blog.example`） |
| `WECHAT_WORK_WEBHOOK` | 企业微信群机器人 Webhook；构建通知 + 友链申请通知共用 |
| `FRIEND_APPLY_WEBHOOK` | 可选，覆盖友链申请专用机器人；未设则用 `WECHAT_WORK_WEBHOOK`（一个机器人时无需配此项） |

> 图床凭据（外部图床 Token / EdgeOne-Imgbed 的 PICGO 上传码与访问密码）不在环境变量里，
> 而是随图床配置存在本站 KV（`image_hosting_config`，登录后台可见），在「系统设置 → 图床配置」中填写。

## KV 绑定

KV namespace 绑定到 `<your-edgeone-project>` 项目，**绑定的变量名必须叫 `firefly_kv`**——admin 代码全部通过全局变量 `firefly_kv` 访问 KV（`typeof firefly_kv === "undefined"` 为真即返回"KV 未绑定"）。namespace 可与原独立 admin 项目共用同一份数据。

## 功能页面

| 路由 | 页面 | 说明 |
|------|------|------|
| `/dashboard` | 仪表盘 | 文章 / 说说 / 公告 / 每日一言统计、最近构建、快捷入口 |
| `/posts` `/posts/new` `/posts/edit` | 文章管理 | 列表、新建 / 编辑、存草稿（不构建）、保存并发布、批量发布草稿 |
| `/moments` | 说说 | 列表 + 图片轮播 / 网格、CRUD（KV） |
| `/announcements` | 公告 | 列表 + 可选链接、CRUD（KV） |
| `/quotes` | 每日一言 | 列表、CRUD（KV） |
| `/data` | 资料数据 | 友链 / 申请审核 / 项目 / 设备 / 技能 / 时间线 多 Tab |
| `/pages` | 页面内容 | about / guestbook 等特殊页面 MDX 编辑 |
| `/builds` | 构建记录 | CNB 构建状态轮询 |
| `/site-config/*` | 博客配置 | 站点 / 布局 / 功能 / 内容 / 外观 / 开发者 等配置域 |
| `/settings` | 系统设置 | 图片上传（EdgeOne-Imgbed / 仓库静态图 / 外部图床）与图片管理（EdgeOne-Imgbed）等系统级配置 |

## 数据通道

- **KV 通道（秒级生效，无需构建）**：说说、公告、每日一言、友链、设备、友链申请、动态数据快照开关（site-flags）
- **Git 通道（写回仓库并触发构建，约 3-5 分钟生效）**：文章、项目、技能、时间线、站点配置

## 脚本

| 脚本 | 用途 |
|------|------|
| `scripts/build-deploy-dist.mjs` | 组装 `deploy-dist/`（Vite 产物 + edge/cloud-functions + middleware + edgeone.json） |
| `scripts/bundle-isomorphic-git.mjs` | 预打包 isomorphic-git 为自含 vendor bundle（写链路依赖，缺失部署后会 545） |
| `scripts/generate-password-hash.mjs` | 生成登录密码 hash（PBKDF2-SHA256 / 10 万次） |
| `scripts/seed-all.mjs` | 登录后台后给说说 / 公告 / 每日一言 / 设备灌初始种子数据（幂等，`--force` 强制重种） |
| `scripts/smoke-moments.mjs` | 说说 CRUD 真机冒烟（会建 / 改 / 删测试数据） |
| `scripts/smoke-announcements-quotes.mjs` | 公告 / 每日一言 CRUD 冒烟 |

## 常见运维操作

### 修改登录密码

1. 本地生成新密码哈希（在 `admin/` 目录）：
   ```bash
   node scripts/generate-password-hash.mjs "你的新密码"
   ```
   输出形如 `pbkdf2$100000$<salt>$<hash>`，复制整行。
2. 在 EdgeOne 控制台 `<your-edgeone-project>` 环境变量里用该值替换 `ADMIN_PASSWORD_HASH` 并保存。
3. 重新部署一次（push main 触发 CNB 重建，或在控制台触发重新部署）让新 env 生效。

> 明文密码与 hash 都不要提交进仓库；`admin/.env` 仅本地调试用。

### 手动部署后台（应急独立部署退路）

生产默认走主博客统一部署（见上"部署"段）。**仅当主博客统一部署出问题、需要 admin 临时独立上线时**，用 admin 自带的 `deploy-dist/` 独立部署到一个备用 Makers 项目：

```bash
cd admin
pnpm install
pnpm build
npx edgeone makers deploy ./deploy-dist -n <your-admin-project> -t $EO_API_TOKEN
```

> 注：原独立 admin 项目已于并站后删除（见 `docs/admin-merge-plan.md` P6，文档缺失时以代码注释为准）。此应急路径需先在控制台重建同名项目、重配 secrets 与 KV 绑定（变量名仍 `firefly_kv`）才能使用。正常情况下**不要走这条路**。

部署后等约 40s 再 curl 验证；响应体必须是 JSON 而非 SPA HTML 才算函数真上线。

### 给动态内容灌初始数据（KV 为空时）

```bash
# 已绑自定义域名
node scripts/seed-all.mjs https://admin.example.com <USERNAME> '<PASSWORD>'

# 仍用预设域名过渡期（需带 eo_token）
node scripts/seed-all.mjs <https://your-edgeone-preset-domain> <USERNAME> '<PASSWORD>' <EO_TOKEN>

# 强制重种（先清空再写，慎用于生产）
node scripts/seed-all.mjs https://admin.example.com <USERNAME> '<PASSWORD>' --force
```

### 轮换凭据

- **JWT_SECRET**：更换后所有已登录会话失效，需重新登录；后台与博客公开 API 不共享该密钥。
- **CNB_TOKEN**：在 CNB 个人设置生成新 token，同步到 EdgeOne 环境变量；旧 token 立即失效。
- **图床凭据（外部图床 Token / EdgeOne-Imgbed 上传码与访问密码）**：直接改「系统设置 → 图床配置」即可，存于本站 KV，秒级生效。
- **企微 / 友链 webhook**：在群机器人重新获取 key，替换 `WECHAT_WORK_WEBHOOK`（或 `FRIEND_APPLY_WEBHOOK`）。

### 验证线上接口

并站后 admin 与博客同域，`<ADMIN_ORIGIN>` 即博客域名（如 `https://your-domain.com`），无需跨域：

```bash
# 公开友链申请（无需登录，同域无需带 Origin 头验 CORS）
curl -s -X POST https://<BLOG_ORIGIN>/api/public/friend-apply \
  -H "Content-Type: application/json; charset=utf-8" \
  -d '{"title":"测试站","desc":"desc","siteurl":"https://example.com","imgurl":"https://example.com/a.png","website":""}'

# 受保护接口需先登录拿 cookie
curl -s -c cookies.txt -X POST https://<BLOG_ORIGIN>/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"<USERNAME>","password":"<PASSWORD>"}'
curl -s -b cookies.txt "https://<BLOG_ORIGIN>/api/friend-applications?status=pending"
```

## 注意事项

- **Edge Functions 必须单文件零本地 import**：多模块 import 会触发 545 且无日志（见 `docs/admin-console-plan.md` 坑 12/15）；JWT / KV / 响应封装全部内联。
- **博客侧硬约束**：绝不擅自改动博客前端 class / 样式（见根 `CLAUDE.md`）。
- **友链审核竞态**：通过申请会读改写 `friends_all`；若友链表有未保存草稿，先刷新再编辑，避免覆盖审核通过新写入的友链。
- **构建假成功**：任何部署 / 构建汇报必须先跑真命令看真输出，不凭预期编造。
