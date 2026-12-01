# Firefly 管理后台（Cloudflare Pages 变体）

`admin-cf/` 是 `admin/`（EdgeOne Makers 变体）的 **Cloudflare Pages 适配副本**。两套并存、二选一（选择指南见仓库根 [DEPLOYMENT.md](../DEPLOYMENT.md)）：

- **`admin/`**：EdgeOne Makers（edge-functions + cloud-functions + middleware.js + edgeone.json）——原有部署，保持不变
- **`admin-cf/`**（本目录）：Cloudflare Pages（静态产物 + Pages Functions + KV 绑定）

## 技术栈

与 `admin/` 相同：Vite 5 + React 18 + TypeScript + Semi Design + HashRouter（`base: "/admin/"` 并入主站 `/admin/` 子路径）。前端代码为 `admin/src` 的镜像副本，用 `pnpm sync:admin-cf`（根目录）单向同步。

## 目录

```
admin-cf/
├─ src/                  前端 SPA（与 admin/src 镜像，平台无关）
├─ functions/            Cloudflare Pages Functions（合并 edge + cloud 后端）
│  ├─ _middleware.js     全局鉴权中间件（白名单 + 会话 Cookie 存在性检查，与 EdgeOne 版行为一致）
│  ├─ _shared/          共享模块
│  │  ├─ cnb.js / cookie.js / frontmatter.js / response.js   （纯函数，自 admin 原样复制）
│  │  ├─ jwt-cf.js      Web Crypto HS256（EdgeOne 版 node:crypto 的 CF 替代，token 格式互通）
│  │  ├─ git-cf.js      写通道：零依赖内存 FsClient + isomorphic-git plumbing（替代 EdgeOne 的 /tmp + node:fs）
│  │  ├─ requireAuth-cf.js
│  │  └─ vendor/        isomorphic-git CF bundle（生成物，gitignore）
│  └─ api/**            路由（edge 派生 + cloud 派生合并；catch-all 为 CF 语法 [[...path]]）
└─ scripts/
   ├─ gen-functions.mjs       从 admin/ 生成 functions/ 的生成部分（机械改写 + manifest）
   ├─ bundle-isomorphic-git-cf.mjs   生成 functions/_shared/vendor/ bundle
   ├─ sync-from-edgeone.mjs   前端镜像同步（src/ + index.html，--check 供 CI 门禁）
   ├─ kv-sync.mjs             EdgeOne KV → CF KV 迁移（批量导入 JSON）
   └─ seed-all.mjs / smoke-*.mjs      种子/冒烟（指向 CF origin 使用）
```

## 本地开发

```bash
cd admin-cf
pnpm install
npx wrangler pages dev        # Functions 本地模拟（默认 8788；KV 本地模拟）
# 另一个终端
pnpm dev                      # Vite 5173，proxy /api/* → 8788
```

## 构建与部署（CF 轨道）

```bash
# 仓库根（CI 由 .cnb.yml DEPLOY_TARGET=cloudflare 链路自动执行）：
pnpm gen:admin-cf             # 从 admin/ 重新生成 functions/（后端业务逻辑变更后执行）
pnpm build:cf                 # CF_WORKERS=1 pnpm build + BUILD_ADMIN_CF=1 组装（→ dist/client）
pnpm deploy:cf                # CF_PAGES_PROJECT=... 下 wrangler pages deploy（含 --functions）
CF_ORIGIN=https://... pnpm verify-deploy-cf
```

# 构建与部署（Workers 变体，Track C）

不建 Pages 项目，后台 API 直接跑在 **Worker 代码**里（`wrangler deploy`，`.workers.dev` 或自定义域名）：

```bash
# 仓库根（Cloudflare Workers Builds 的 Git 集成，或本地手动）：
pnpm build:workers           # gen-functions（含路由表）→ CF_WORKERS=1 pnpm build → BUILD_ADMIN_CF=1 组装（→ dist/client）
npx wrangler deploy          # 读仓库根 wrangler.jsonc（CI 的 Deploy command 就是它）
# 本地一键构建 + 部署：pnpm deploy:workers（= 上面两步；一次性配置见 DEPLOYMENT.md §3C）
CF_ORIGIN=https://<...>.workers.dev pnpm verify-deploy-cf
```

- **入口** `worker/entry.js`（手工维护，KEEP 集）：`/api/*` 命中路由表 → `_middleware.js` → 函数处理器；未命中 `/api/*` 与其余路径 → `env.ASSETS`（`dist/client` 静态资产，含本目录前端产物）。
- **路由表** `worker/routes.generated.js`：由 `scripts/gen-functions.mjs` 从终态 `functions/api/**` 生成（specificity 升序；`[name]` 动态段解码、`[[...path]]` catch-all 保留未解码段数组，与现有函数代码约定一致），随函数目录同步，勿手工编辑。
- **平台配置**（`wrangler.jsonc`）：`main` 入口 + `assets`（`dist/client`；`functions/**`、`_routes.json` 经资产目录 `.assetsignore` 排除——wrangler 4.147 的 assets schema 无 `exclude` 字段，2026-11 实测）+ `build.command`（CI 自动构建）；secrets 与 Pages 轨道同名（`wrangler secret put`）。
- **KV 绑定**：仓库里**不写死** namespace id。用环境变量 `FIREFLY_KV_ID=<namespace id>`（CI 放项目环境变量，本地 export），构建脚本会注入临时 `wrangler.deploy.jsonc` 并以 `--config` 部署，id 不进版本库。不要只靠控制台手工绑定——wrangler 以配置文件为准，下次部署会覆盖掉（[workers-sdk#9528](https://github.com/cloudflare/workers-sdk/issues/9528)）。未提供时部署仍成功，只是依赖 KV 的后台功能不可用（公开只读接口降级为空数据）。
- **本地开发**：`npx wrangler dev`（默认 8787，KV 本地模拟；wrangler 4.147 无 `--kv` 参数；secrets 放仓库根 `.dev.vars`）+ `cd admin-cf && VITE_API_BASE=http://localhost:8787 pnpm dev`。

## 平台侧配置（一次性）

| 项 | 说明 |
|---|---|
| Pages 项目 | 如 `firefly-blog`；自定义域名绑定到该项目 |
| KV 绑定 `FIREFLY_KV` | Pages 赛道（B）：在 Pages 项目设置里新建 namespace 并绑定（`wrangler pages kv namespace create`，子命令以 --help 为准）。代码经 `context.env.FIREFLY_KV` 访问（绑定名必须为 `FIREFLY_KV`）。**Workers 赛道（C）不用这里**，见上文「KV 绑定」用 `FIREFLY_KV_ID` |
| secrets | `ADMIN_USERNAME`、`ADMIN_PASSWORD_HASH`、`JWT_SECRET`、`CNB_TOKEN`、`CNB_USERNAME`、`CNB_REPO`、`CNB_BRANCH`（+ 可选 `GIT_AUTHOR_NAME/EMAIL`、`PUBLIC_ALLOWED_ORIGIN`、`WECHAT_WORK_WEBHOOK`、`FRIEND_APPLY_WEBHOOK`、`QINIU_ACCESS_KEY`、`QINIU_SECRET_KEY`；`QINIU_*` 仅图床 provider=七牛时需要） |
| CNB 写 scope | CNB_TOKEN 需有 git push（写）权限；构建记录读取需 `repo-cnb-history:r` |

## 用 GitHub 作 git 源（GitHub Actions 轨道，可选）

默认写通道指向 CNB 仓库。若把 git 源切到 GitHub（构建部署交给 GitHub Actions，CNB 完全不参与），**零代码改动**（`functions/_shared/git-cf.js` 原生支持 `GIT_REMOTE_URL`）：

1. **Cloudflare Worker 级 secrets**（`npx wrangler secret put` 或控制台 Worker → Settings）：
   - `GIT_REMOTE_URL=https://github.com/<user>/<repo>.git`
   - `CNB_USERNAME=<GitHub 用户名>`、`CNB_TOKEN=<GitHub PAT（Contents 读写）>`（变量名为历史命名，此时语义是 GitHub 凭据）
   - **读通道自动跟随** `GIT_REMOTE_URL`：文章列表/单篇正文/资料配置（`functions/_shared/cnb.js`，CF 目标感知，手工维护不入生成）一并切到 GitHub，读写同源；未设 `GIT_REMOTE_URL` 时默认 CNB 行为不变（EdgeOne 版不受影响）。注意：读通道仅支持 CNB / GitHub，自托管 git 只支持写、读会报「读通道不支持该 git 源」。构建记录数据源另由 `BUILDS_SOURCE` 单独选择（`auto` 下 GitHub 源在有 CF 凭据时默认读 Cloudflare，见下方「构建记录数据源」节）。
2. **GitHub 仓库 CI**（本仓库已提供，Track C 部署）：
   - `.github/workflows/deploy-cf-workers.yml`：push main → `pnpm deploy:workers`（gen-functions → CF_WORKERS=1 构建 → 组装 admin-cf → KV 注入 → wrangler deploy）→ `pnpm verify-deploy-cf`；commit 带 `[skip build]`（后台存草稿）时自动跳过构建
   - `.github/workflows/friend-probe.yml`：每周一、三、六 08:17（CST，一周 3 次）探测友链 → 快照提交 main → 触发上面那条流水线
   - GitHub 侧配置：Secrets `CF_API_TOKEN`（wrangler 部署凭据）；Variables `FIREFLY_KV_ID`（KV namespace id，构建时注入绑定名 `FIREFLY_KV`）、`CF_ORIGIN`（Worker 公网地址，部署后校验用）
   - 若要 Track B（CF Pages）部署，CI 改用 `pnpm build:cf` + `pnpm deploy:cf`（需 `CF_PAGES_PROJECT`）
3. **注意**：git 源切到 GitHub 后，`.cnb.yml` 的友链 cron 建议停用，避免两套仓库双写；EdgeOne 版（`admin/` + CNB 轨道）不受影响，可继续并行保留。

## 构建记录数据源（`BUILDS_SOURCE`）

后台「构建记录」页与仪表盘的「最近构建」由 `functions/_shared/cnb.js` 的
`getBuildLogs()` 提供，数据源可独立于 git 源选择：

| `BUILDS_SOURCE` | 读取来源 | 需要的配置 |
|---|---|---|
| `auto`（缺省） | 跟随 git 源：无 `GIT_REMOTE_URL` → CNB 构建日志；GitHub 源 → 有 CF 凭据（`CF_API_TOKEN`+`CF_ACCOUNT_ID`）时读 Cloudflare 构建记录，否则回退 GitHub Actions runs | 同 git 源配置；读 Cloudflare 时需 `CF_API_TOKEN`+`CF_ACCOUNT_ID`（再加 `CF_PAGES_PROJECT` 或 `CF_WORKER_NAME`，见下节） |
| `cf` | Cloudflare 自己的构建/部署记录 | `CF_ACCOUNT_ID` + `CF_API_TOKEN`，再加 `CF_PAGES_PROJECT`（Pages，优先）或 `CF_WORKER_NAME`（Workers） |
| `cnb` / `edgeone` | 强制 CNB 构建日志（EdgeOne 轨道） | git 源为 CNB 时复用 `CNB_TOKEN`+`CNB_REPO`；git 源为 GitHub 时另配 `CNB_BUILDS_TOKEN`+`CNB_BUILDS_REPO` |
| `github` | 强制 GitHub Actions runs | `GIT_REMOTE_URL` 指向 GitHub |

**`auto` 缺省语义**：git 源为 GitHub 且 Worker 上配了 CF 凭据（`CF_API_TOKEN`+`CF_ACCOUNT_ID`）时，`auto`
自动按 `cf` 的读取来源读 Cloudflare 构建记录（无需显式设 `BUILDS_SOURCE=cf`）；CF 读取失败（403/404 等）
**不静默回退 GitHub Actions**，按 cf 模式报清晰错误（避免掩盖配置错）。需要强制 GHA 时显式设
`BUILDS_SOURCE=github`。

`BUILDS_SOURCE=cf` 的行为：

- 配了 `CF_PAGES_PROJECT` → `GET /accounts/{id}/pages/projects/{project}/deployments?env=production`，
  取 `latest_stage.status`（及 `is_skipped`）映射成 `success / error / cancel / pending`，
  按 `created_on` 至结束时间算总耗时，日志链接指向控制台 Pages 部署详情。API Token 需 `Pages Read`。
- 只配 `CF_WORKER_NAME` → **优先**查 Workers Builds（先经 `CF_WORKER_TAG` 或 `/workers/scripts`
  解析 `tag`，再调 `/builds/workers/{tag}/builds`，可拿到真实的 `构建中/成功/失败/已取消`、提交信息、
  SHA、作者、耗时与构建日志链接，Token 需 `Workers Builds Read` + `Workers Scripts Read`）；
  未接入 Workers Builds、无记录或无权限时**自动回退**到 `/workers/scripts/{script}/deployments`
  部署列表（仅 `Workers Scripts Read` 即可，状态恒为 `success`、耗时 0）。
- 两者都配时优先 Pages；都没配时用 `GIT_REMOTE_URL` 的仓库名猜 Pages 项目名，
  猜不到则报错并提示补 `CF_PAGES_PROJECT` / `CF_WORKER_NAME`。

## 数据迁移（EdgeOne → CF）

```bash
node scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USERNAME> '<PASSWORD>'
# 生成 kv-export.json（[{ "key": "...", "value": "<JSON 字符串值>" }, ...]，wrangler kv bulk put 格式）
npx wrangler kv bulk put kv-export.json --binding FIREFLY_KV --remote
```

覆盖 key：`announcements_all`、`quotes_all`、`devices_all`、`moments_idx` + `moments_<YYYYMM>`、`friends_all`、`friend_applications_all`、`site_flags`、`image_hosting_config`。

## 已知约束（实现时验证/留意）

- **30s wall-clock**：写通道（git-cf.js）目标 <10s；超限时启用付费 wall-clock 延长。详见 `functions/_shared/git-cf.js` 头部注释
- **内存**：shallow 拉取的对象库 ≈ 仓库 tip 树体积（付费计划 512MB 上限；仓库越大越接近上限）
- **Functions 单文件约束**：CF Pages Functions 允许跨文件 import（无 EdgeOne 单文件 545 约束）；edge 派生文件仍保持原单文件风格（最小改写）
- **KV 语义**：`FIREFLY_KV.get(key, { type: "json" })` / `put(key, str)` 与 EdgeOne 绑定调用同形，业务零改动
