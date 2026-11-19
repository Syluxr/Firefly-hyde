# 部署方案：EdgeOne / Cloudflare 双轨（二选一）+ Workers 单 worker 形态（三选一）

本仓库并存**两套后台管理（admin）部署形态**，同一站点/域名只能启用其一，由你根据部署情况选择；另增 **Track C（Workers 单 worker 形态）**——后台 API 直接跑在 Cloudflare Worker 代码里（复用 admin-cf/functions 处理器），无 Pages 项目：

| 轨道 | 平台 | 后台代码 | 构建开关 | 部署 | 验证 |
|---|---|---|---|---|---|
| A | 腾讯 EdgeOne Makers | `admin/`（edge-functions + cloud-functions + middleware.js） | `BUILD_ADMIN=1 pnpm build` | `npx edgeone pages deploy ./dist` | `npx tsx scripts/verify-deploy.ts` |
| B | Cloudflare Pages | `admin-cf/`（functions/ + Pages Functions） | `CF_WORKERS=1 pnpm build` + `BUILD_ADMIN_CF=1 node scripts/assemble-admin-dist-cf.mjs` | `pnpm deploy:cf` | `CF_ORIGIN=... npx tsx scripts/verify-deploy-cf.ts` |
| C | Cloudflare Workers（静态资产 + worker 代码） | `admin-cf/worker/entry.js` 路由到 `admin-cf/functions/`（处理器与 B 共用，业务零改动） | 同 B（`CF_WORKERS=1 pnpm build` + `BUILD_ADMIN_CF=1` 组装） | `pnpm deploy:workers`（`wrangler deploy`，读仓库根 `wrangler.jsonc`） | `CF_ORIGIN=<workers.dev 地址> pnpm verify-deploy-cf` |

两套共享同一份 CNB 仓库与同一套后台环境变量（secrets）语义；**选择 = 选 CI 轨道 + 把域名指向对应平台**；C 轨道不走 CNB CI（手动 `pnpm deploy:workers` 部署，与 B 互斥启用）。

## 1. 选择原则（只能二选一）

- 同一自定义域名/DNS 只能指向一个平台的源站；`/api/*` 函数与 KV 也各归各平台。
- 选 A（EdgeOne）：保持现状，`DEPLOY_TARGET` 不设置（或 `edgeone`）。
- 选 B（Cloudflare）：`DEPLOY_TARGET=cloudflare`（CNB 流水线变量），完成 §3 一次性配置后切换域名。
- 选 C（Workers 单 worker 形态）：不走 CNB CI，手动 `pnpm deploy:workers`，完成 §3C 一次性配置；与 B 互斥（同一后台同一时刻只挂一个 CF 产品，避免双写 CNB）。
- Git 写回通道（后台保存文章/配置 → CNB commit → push）两平台共用同一个 CNB 仓库；push 触发的构建部署跟随 `DEPLOY_TARGET`，即切到 B 后后台的保存自动走 CF 发布。

## 2. CI 切换（CNB 流水线）

`.cnb.yml` main 流水线按 `DEPLOY_TARGET` 分流（各阶段内置 shell 守卫，互斥执行）：

| DEPLOY_TARGET | 执行链路 |
|---|---|
| （空/`edgeone`，默认） | 安装依赖 → 编译（EdgeOne）→ 部署 EdgeOne Pages → 部署后确认 → 通知 → GitHub 镜像同步 |
| `cloudflare` | 安装依赖 → 编译（Cloudflare）→ 部署 CF Pages → CF 部署后确认 → 通知 → GitHub 镜像同步 |

切轨操作：在 CNB 流水线设置里把 `DEPLOY_TARGET` 置为 `cloudflare`（或改回空值）；**无需改代码**。

## 3. 选 B（Cloudflare）时的一次性配置

1. **Cloudflare 账号**（订阅 ≥ Paid：Functions + KV + 写通道内存/时长余量；Free 可先跑只读链路）
2. **Pages 项目**：控制台创建（项目名如 `firefly-blog`），记下项目名 → CNB 变量 `CF_PAGES_PROJECT`
3. **KV 命名空间 + 绑定**：
   ```
   npx wrangler kv namespace create FIREFLY_KV
   # 把返回的 namespace 绑定到 Pages 项目（控制台或：）
   npx wrangler pages kv namespace create FIREFLY_KV <NAMESPACE_ID>   # 子命令以 wrangler kv --help 为准
   ```
4. **secrets**（与 EdgeOne 侧同名；在 Pages 项目设置或命令行配置）：
   `ADMIN_USERNAME`、`ADMIN_PASSWORD_HASH`、`JWT_SECRET`、`CNB_TOKEN`、`CNB_USERNAME`、`CNB_REPO`、`CNB_BRANCH`、`GIT_AUTHOR_NAME`（可选）、`GIT_AUTHOR_EMAIL`（可选）、`PUBLIC_ALLOWED_ORIGIN`、`WECHAT_WORK_WEBHOOK`（可选）、`FRIEND_APPLY_WEBHOOK`（可选）、`QINIU_ACCESS_KEY` / `QINIU_SECRET_KEY`（图床启用时）
   ```
   npx wrangler pages secret put <KEY> --project <CF_PAGES_PROJECT>   # 逐个，或控制台
   ```
   `ADMIN_PASSWORD_HASH` 生成：`cd admin && node scripts/generate-password-hash.mjs "<明文>"`（两平台通用）
5. **CNB 流水线变量**：`CF_PAGES_PROJECT`、`CF_API_TOKEN`（wrangler 自动读取）、`CF_ORIGIN`（线上 CF 站点地址，CF 部署后确认用）、`DEPLOY_TARGET=cloudflare`
6. **KV 数据迁移**（切域名前执行一次）：
   ```
   cd admin-cf
   node scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USERNAME> '<PASSWORD>'
   npx wrangler kv key bulk FIREFLY_KV --json kv-export.json --remote   # 参数以 wrangler kv --help 为准
   ```
   详见 [admin-cf/README.md](admin-cf/README.md)。
7. **自定义域名**：把博客域名指向 CF Pages（控制台 Custom Domains），EdgeOne 侧域名解绑/保留（保留作回滚冷备，停止写入即可）。

## 3C. 选 C（Workers 单 worker 形态）时的一次性配置

C 轨道把后台 API 直接跑在 Cloudflare **Worker 代码**里（`admin-cf/worker/entry.js` 路由 `/api/*` 到
`admin-cf/functions/` 处理器，静态资产经 `env.ASSETS` 提供；设计文档见
`docs/plans/2026-11-19-workers-admin-variant-design.md`）。无 Pages 项目；可本地手动部署，也可用
Cloudflare Workers Builds 的 Git 集成（Build command 必须是 `pnpm build:workers`，**不能**是
`pnpm run build`——后者是 EdgeOne 布局，产物在 `dist/`，而 `wrangler.jsonc` 的
`assets.directory` 是 `./dist/client`，部署阶段会报 `assets.directory ... does not exist`）。

1. **Worker**：`wrangler deploy` 会自动创建同名 worker（`wrangler.jsonc` 的 `name`，当前 `firefly-hyde`，账号 subdomain 即线上前缀，如 `firefly-hyde.mourn.workers.dev`）。
2. **KV 命名空间 + 绑定**（id 写进 `wrangler.jsonc` 的 `kv_namespaces`）：
   ```
   npx wrangler kv namespace create FIREFLY_KV
   # 把返回的 namespace id 填回 wrangler.jsonc（替换 <PASTE-YOUR-KV-NAMESPACE-ID>）
   ```
3. **secrets**（与 B 同名同语义；Worker 级）：
   `ADMIN_USERNAME`、`ADMIN_PASSWORD_HASH`、`JWT_SECRET`、`CNB_TOKEN`、`CNB_USERNAME`、`CNB_REPO`、`CNB_BRANCH`、`GIT_AUTHOR_NAME`（可选）、`GIT_AUTHOR_EMAIL`（可选）、`PUBLIC_ALLOWED_ORIGIN`、`WECHAT_WORK_WEBHOOK`（可选）、`FRIEND_APPLY_WEBHOOK`（可选）、`QINIU_ACCESS_KEY` / `QINIU_SECRET_KEY`（图床启用时）
   ```
   npx wrangler secret put <KEY>   # 逐个，或控制台（Workers & Pages → 该 worker → Settings）
   ```
4. **KV 数据迁移**（如从 EdgeOne 切过来，同 §3.6 流程，批量导入 Worker 绑定的 KV）：
   ```
   cd admin-cf
   node scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USERNAME> '<PASSWORD>'
   npx wrangler kv key bulk FIREFLY_KV --json kv-export.json --remote
   ```
5. **部署**：
   - 本地/手动：`pnpm deploy:workers`（= `pnpm build:workers` + `wrangler deploy`；含 KV 占位符守卫与资产根校验）。
   - CI（Cloudflare Workers Builds）：项目设置 → Build command 填 `pnpm build:workers`，Deploy command 保持 `npx wrangler deploy`。
     `pnpm build:workers` 产出 `dist/client/`（静态站点 + `admin/` + `.assetsignore` + Worker 入口），与 `pnpm build:cf` 等价但自带 gen-functions/占位符清理。
6. **本地调试**：`npx wrangler dev`（默认 8787；KV 本地模拟，wrangler 4.147 无 `--kv` 参数；secrets 放仓库根 `.dev.vars`，已 gitignore；`wrangler.jsonc` 的 KV 占位符 id 不影响本地 dev）。

与 B 的行为差异（有意，见设计文档 §3.2）：
- 未命中函数路由的 `/api/*`（如博客静态数据 `/api/*.json`）走静态回退、保持公开；B（Pages）上这类路径会被全局中间件的 cookie 检查拦成 401。
- 命中函数路由的鉴权/限流行为与 B 完全一致（middleware + requireAuth + KV 登录限流）。
- `assets.exclude` 已把 `functions/**`、`_routes.json`、`_headers` 挡在静态资产外（B 的 `functions/` 是部署约定，C 里它们是 worker 代码的源码，不能当静态文件上传）。

## 4. 回滚（B → A）

1. `DEPLOY_TARGET` 改回空值（或 `edgeone`），push 触发 EdgeOne 链路重建部署
2. 域名切回 EdgeOne 源站
3. EdgeOne KV 在切换前是「停止写入」状态（非删除），回滚后继续可用；若切 B 期间 EdgeOne KV 有漂移（期间后台写入了 EdgeOne 侧），回滚前用 kv-sync 反向同步一次（`EDGEONE_ORIGIN` 与 `CF_ORIGIN` 对调 + 导入方向反转，参考 admin-cf/scripts/kv-sync.mjs）

## 5. 本地开发

| 轨道 | 前端 | 函数 |
|---|---|---|
| A | `cd admin && pnpm dev`（5173，proxy /api → 8088） | `edgeone makers dev`（8088） |
| B | `cd admin-cf && pnpm dev`（5173，proxy /api → 8788） | `npx wrangler pages dev`（8788，functions/ + KV 本地模拟） |
| C | `cd admin-cf && VITE_API_BASE=http://localhost:8787 pnpm dev`（5173，proxy /api → 8787） | `npx wrangler dev`（默认 8787，worker 入口 + KV 本地模拟；secrets 放 `.dev.vars`） |

## 6. 日常维护

- **前端改动只改 `admin/src`**（EdgeOne 变体为事实源），然后 `pnpm sync:admin-cf` 同步到 admin-cf（CI 可加 `pnpm sync:admin-cf:check` 门禁）
- **后端业务逻辑改动**：edge/cloud functions 在 `admin/` 改完 → `pnpm gen:admin-cf` 重新生成 `admin-cf/functions/`（机械改写自动应用；`_middleware.js`、`login.js`、`_shared/{jwt-cf,git-cf,requireAuth-cf}.js` 为 CF 手工模块，改业务逻辑时同步检查）
- 生成物审计：`admin-cf/functions/.generated-manifest.json`

## 7. CF 实机验收清单（P5/P6，需凭据由你执行）

C（Workers 形态）同样适用本清单：`CF_ORIGIN` 设为 workers.dev 域名（如 `https://firefly-hyde.mourn.workers.dev`），部署步骤换成 §3C.5（本地 `pnpm deploy:workers`；CI 用 Build command `pnpm build:workers` + Deploy command `npx wrangler deploy`），「CF 部署后状态确认」手动跑 `CF_ORIGIN=... pnpm verify-deploy-cf`。

本地已验证 plumbing（读树/写树/写 commit/写 ref + 增量树传播 + 门面读）；`git.clone(noCheckout)` 与 `git.push`（http 网络路径）只能线上验证。按序执行：

1. **前置**：完成 §3 全部一次性配置（Pages 项目、KV 绑定、secrets、CNB 变量 `DEPLOY_TARGET=cloudflare`）。
2. **部署命令**：`pnpm deploy:cf`（`CF_PAGES_PROJECT=<项目名>`）。注意 `wrangler pages deploy`
   **没有** `--functions` 参数——Pages 按目录约定识别函数，assemble 阶段已把
   `admin-cf/functions` 复制到 `<siteRoot>/functions`；`deploy-cf.mjs` 会校验该目录存在。
3. **首次部署**：push 任意提交触发流水线，确认「编译项目（Cloudflare）→ 部署到 Cloudflare Pages → CF 部署后状态确认」三阶段通过（失败阶段看日志）。
4. **只读链路**：浏览器访问 `<CF_ORIGIN>/admin/#/`，登录后核对动态/公告/友链/引用等列表与 EdgeOne 侧一致（数据来自 FIREFLY_KV，确认 §3.6 kv-sync 已迁移）。
5. **登录（PBKDF2 写密钥校验）**：用 `ADMIN_USERNAME` + 原密码登录；失败检查 `ADMIN_PASSWORD_HASH` 是否两侧一致。
   连续 5 次失败会返回 429（15 分钟窗口，按 IP+用户名分桶）——这是预期的防爆破行为。
6. **写链路（关键）**：后台改一篇短文 → 保存。预期：CNB 出现新 commit（作者 `GIT_AUTHOR_NAME/EMAIL`），该 push 再触发流水线自动发布 CF。30s 内保存成功且页面生效即通过。
   - 若保存超时/报错：看 CF Pages 函数日志（Console → Logs），常见为 `CNB_TOKEN` 权限不足、shallow clone 过大（30s wall-clock 上限）——后续可将 clone depth 调小或拆分。
7. **缓存与版本**：`CF_ORIGIN=<CF 域名> pnpm verify-deploy-cf` 通过（build-info.json commit 一致 + cf-cache-status）。
8. **回滚演练**：`DEPLOY_TARGET` 改回空值 push 一次，确认 EdgeOne 链路恢复且 EdgeOne 站点正常；域名暂不切回，保留双轨冷备状态观察 1–2 天再解绑 EdgeOne。
