# Cloudflare Workers（Track C）设置清单

适用于 `firefly-hyde` Worker（仓库根 [wrangler.jsonc](../wrangler.jsonc)）。
部署方式：GitHub Actions（`.github/workflows/deploy-cf-workers.yml`）、
Cloudflare Workers Builds（Git 集成）或本地 `pnpm deploy:workers`，三者共用本清单。

设计说明见 [DEPLOYMENT.md](../DEPLOYMENT.md) §3C 与
[docs/plans/2026-11-19-workers-admin-variant-design.md](plans/2026-11-19-workers-admin-variant-design.md)。

## 0. 仓库侧已声明（无需手工配置）

| 项 | 值 | 作用 |
|---|---|---|
| `keep_vars` | `true` | 部署不清空控制台配置的**明文（Text）环境变量**；Secret 本身也不会被部署删除 |
| `kv_namespaces` | `[{ "binding": "FIREFLY_KV" }]`（**不写 id**） | wrangler 4.x 自动继承控制台现有同名 KV 绑定（`type: "inherit"`），namespace id 不需要进仓库 / GitHub Actions / 环境变量 |
| `build.command` | `pnpm build:workers` | CI 的 Deploy command 为 `npx wrangler deploy` 时自动补构建 |
| `main` / `assets` | `admin-cf/worker/entry.js` / `./dist/client` | Worker 入口与静态资产目录 |

## 1. 绑定（Cloudflare 控制台，一次性）

- [ ] **KV 命名空间**：确认 `FIREFLY_KV` 命名空间已存在
      （`npx wrangler kv namespace create FIREFLY_KV` 或控制台创建）。
- [ ] **KV 绑定**：Workers & Pages → `firefly-hyde` → Settings →
      **KV Namespace Bindings** → 添加绑定，绑定名必须为 `FIREFLY_KV`
      （代码统一经 `env.FIREFLY_KV` 访问，见 `admin-cf/functions` 处理器），
      指向第 1 项的命名空间。
- 无需在其他任何地方填写 namespace id；后续 `wrangler deploy` 会自动继承该绑定。
- 未绑定 KV 时部署仍成功：静态站与 `/admin/` 正常，公开只读接口降级为空数据，
  依赖 KV 的后台功能（登录限流、说说/友链/公告读写）返回「KV 未绑定」。

## 2. 环境变量与密钥（Cloudflare 控制台，一次性）

控制台路径：Workers & Pages → `firefly-hyde` → Settings → **Variables and
Secrets**，分 **Environment Variable**（明文 Text）与 **Encrypted Key**（Secret）
两个区域；命令行等价：`npx wrangler secret put <KEY>`（仅 Secret 类）。

### 必填（Secret）

| 名称 | 用途 | 取值 |
|---|---|---|
| `ADMIN_USERNAME` | 后台登录用户名 | 自定义 |
| `ADMIN_PASSWORD_HASH` | 后台登录密码校验（PBKDF2 哈希） | `cd admin && node scripts/generate-password-hash.mjs "<明文>"` |
| `JWT_SECRET` | 后台会话 JWT 签名密钥 | 长随机串 |
| `CNB_TOKEN` | git 写/读通道凭据 | 见下方「git 源二选一」 |
| `CNB_USERNAME` | git 写通道用户名 | 见下方 |
| `CNB_REPO` | git 仓库路径 | 见下方 |

### git 源二选一（决定 `CNB_TOKEN` / `CNB_USERNAME` / `CNB_REPO` 的取值）

| git 源 | `CNB_TOKEN` | `CNB_USERNAME` | `CNB_REPO` | 额外 |
|---|---|---|---|---|
| CNB 仓库 | CNB 个人访问令牌（需 git push 写权限 + `repo-cnb-history:r` 读构建记录） | CNB 用户名 | `你的namespace/仓库名` | — |
| GitHub 仓库 | GitHub PAT（Contents 读写） | GitHub 用户名 | `user/repo` | 明文变量 `GIT_REMOTE_URL=https://github.com/<user>/<repo>.git`（后台保存文章时写回 GitHub；读通道自动跟随） |

> 若把 `BUILDS_SOURCE` 设为 `cf`（或 `auto` 缺省 + 已配 CF 凭据），构建记录改由 Cloudflare API 读取，此时 `CNB_TOKEN`
> 不再需要 `repo-cnb-history:r` 读权限（仅保留 git 写权限即可）。

### 可选（按需配置）

| 名称 | 类型 | 用途 / 缺省值 |
|---|---|---|
| `CNB_BRANCH` | Text | git 分支；缺省 `main` |
| `GIT_AUTHOR_NAME` | Text | 后台提交的作者名；缺省 `Firefly Admin` |
| `GIT_AUTHOR_EMAIL` | Text | 后台提交的作者邮箱；缺省 `admin@firefly.local` |
| `PUBLIC_ALLOWED_ORIGIN` | Text | 公开只读接口 CORS 头；缺省 `*`（自定义域建议设本站域） |
| `WECHAT_WORK_WEBHOOK` | Secret | 构建/告警企业微信通知 |
| `FRIEND_APPLY_WEBHOOK` | Secret | 友链申请通知（未设时回退 `WECHAT_WORK_WEBHOOK`，均未设则跳过） |
| `QINIU_ACCESS_KEY` | Secret | 七牛图床（仅 provider=qiniu 时需要） |
| `QINIU_SECRET_KEY` | Secret | 七牛图床（仅 provider=qiniu 时需要） |
| `BUILDS_SOURCE` | Text | 「构建记录」页数据源：`auto`（缺省，跟随 git 源；GitHub 源有 CF 凭据时读 Cloudflare）/ `cf` / `cnb`（同 `edgeone`）/ `github` |
| `CF_ACCOUNT_ID` | Text | 读 Cloudflare 构建记录时必填：Cloudflare 账号 ID（即 `BUILDS_SOURCE=cf`，或 `auto` + GitHub 源读 CF） |
| `CF_API_TOKEN` | Secret | 读 Cloudflare 构建记录时必填：API Token（Pages Read；或 Workers Builds Read + Workers Scripts Read） |
| `CF_PAGES_PROJECT` | Text | 读 Cloudflare 构建记录时二选一：Pages 项目名（优先，含构建阶段状态） |
| `CF_WORKER_NAME` | Text | 读 Cloudflare 构建记录时二选一：Worker 名（优先读 Workers Builds，无记录/无权限时回退部署列表） |
| `CF_WORKER_TAG` | Text | 可选：Worker 的不可变 `tag`（`external_script_id`），缺省自动查 scripts 列表解析 |
| `CNB_BUILDS_TOKEN` | Secret | git 源为 GitHub 且 `BUILDS_SOURCE=edgeone/cnb` 时必填：CNB 只读 Token（`repo-cnb-history:r`） |
| `CNB_BUILDS_REPO` | Text | git 源为 GitHub 且 `BUILDS_SOURCE=edgeone/cnb` 时必填：CNB 仓库（`org/repo`） |
| `CNB_BUILDS_BRANCH` | Text | 可选：CNB 构建分支，缺省复用 `CNB_BRANCH` / `main` |

> **构建记录数据源**：默认 `auto` 跟随 git 源（CNB 仓库读 CNB 构建日志；GitHub 仓库在有 CF 凭据
> （`CF_API_TOKEN` + `CF_ACCOUNT_ID`）时读 Cloudflare 构建记录，否则回退 GitHub Actions）。
> - 只读 Cloudflare：设 `BUILDS_SOURCE=cf`（或保持 `auto` 并配齐 CF 凭据，见上）并配齐 `CF_ACCOUNT_ID` + `CF_API_TOKEN`，再给
>   `CF_PAGES_PROJECT`（Pages 轨道）或 `CF_WORKER_NAME`（Workers 轨道，本仓库 Track C 用
>   `firefly-hyde`；接入了 Workers Builds 时自动显示真实构建状态与提交，否则回退部署列表）。
> - 只读 EdgeOne（CNB 流水线）：设 `BUILDS_SOURCE=edgeone`（同 `cnb`）。若同时把 git 源
>   切到了 GitHub，因 `CNB_TOKEN` 存的是 GitHub PAT，需另配 `CNB_BUILDS_TOKEN` 与 `CNB_BUILDS_REPO`。

> 控制台配置的明文 Text 变量由 `keep_vars: true` 保护，部署不清空；
> 若某变量在 Text 与 Secret 两处重名，以 Secret 为准（wrangler 合并行为）。

## 3. GitHub Actions（GitHub 部署轨道）

仓库 `Settings → Secrets and variables → Actions`：

- [ ] Secret `CF_API_TOKEN`：Cloudflare API Token，权限 **Workers Scripts: Edit**
      （wrangler 自动读取；KV 走控制台绑定继承，无需 KV 权限）。
- [ ] Variable `CF_ORIGIN`（可选）：Worker 公网地址（如 `https://firefly-hyde.<账号>.workers.dev`
      或自定义域），部署后校验用；不填则回退 `build-info.json` 内 `siteUrl`。
- ~~`FIREFLY_KV_ID`~~ 已不再需要（KV 改由控制台绑定 + `wrangler.jsonc` 继承）。

## 4. 自定义域名（可选）

- [ ] 域名解析：CNAME 指向 `firefly-hyde.<账号>.workers.dev`（Zone 内加
      Custom Domain / 解析记录，或 Worker → Settings → Domains）。
- [ ] 设置 `PUBLIC_ALLOWED_ORIGIN` 为自定义域（CORS 精确化）。

## 5. 一次性数据迁移（从 EdgeOne 切过来时执行一次）

```bash
cd admin-cf
node scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USERNAME> '<PASSWORD>'
# 生成 kv-export.json（[{ "key": "...", "value": "<JSON 字符串值>" }, ...]）
npx wrangler kv bulk put kv-export.json --binding FIREFLY_KV --remote
```

覆盖 key：`announcements_all`、`quotes_all`、`devices_all`、`moments_idx` +
`moments_<YYYYMM>`、`friends_all`、`friend_applications_all`、`site_flags`、
`image_hosting_config`。

## 6. 本地开发

- [ ] 仓库根 `.dev.vars`（已 gitignore）：放 `CF_API_TOKEN` 与 §2 各
      Secret；KV 本地由 wrangler 自动模拟，**无需** `FIREFLY_KV_ID`。
- 启动：`npx wrangler dev`（默认 8787）+
  `cd admin-cf && VITE_API_BASE=http://localhost:8787 pnpm dev`（5173）。

## 7. 部署后验收

1. `CF_ORIGIN=https://... pnpm verify-deploy-cf`（构建指纹 + 缓存头校验）。
2. 浏览器访问 `<CF_ORIGIN>/admin/` 登录，核对说说/友链/公告列表（数据来自 KV）。
3. 后台保存一篇短文 → git 源出现新 commit（作者 = `GIT_AUTHOR_*`），push 再触发自动发布。
4. 抽查「保留行为」：再部署一次，确认控制台的 Text 变量与 `FIREFLY_KV` 绑定仍在。
   （`keep_vars` 与绑定继承生效后，两者都不应被部署清除。）
