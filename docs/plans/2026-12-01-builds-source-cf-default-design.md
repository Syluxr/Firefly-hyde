# 设计文档：构建记录数据源 auto + GitHub 源默认读 Cloudflare 构建

日期：2026-12-01　状态：已批准（会话内确认）　关联：admin-cf/README.md（BUILDS_SOURCE 节）、docs/cloudflare-setup-checklist.md §2

## 1. 背景

- 后台「构建记录」页（`/builds`）与仪表盘「最近构建」读仓库主分支的 CI 构建记录，
  数据源由 `admin-cf/functions/_shared/cnb.js` 的 `getBuildLogs()` 提供，`BUILDS_SOURCE` 可选：
  `auto`（缺省，跟随 git 源）/ `cf` / `cnb`（同 `edgeone`）/ `github`。
- 现状 `auto` + git 源为 GitHub 时读 **GitHub Actions runs**。但 Track C（本仓库 Workers 部署）
  实际构建走 **Cloudflare Workers Builds（Git 集成）** 或 Pages，GitHub Actions 不参与构建；
  GHA 回退读到的 runs 与真实构建状态脱节（仓库没有对应 GHA 流水线时页面为空）。
- 用户要求：「GitHub Actions 不用，采用读取 Cloudflare 的构建」；同时保留 `BUILDS_SOURCE=github`
  显式选项与向后兼容（未配 CF 凭据的既有 GHA 用户零影响）。

## 2. 目标 / 非目标

**目标**

- `BUILDS_SOURCE=auto`（未设置）且 git 源为 GitHub 时，**有 CF 凭据即读 Cloudflare 构建记录**
  （复用现有 `cf` 数据源逻辑：`CF_PAGES_PROJECT` → Pages 部署；`CF_WORKER_NAME` → 优先 Workers Builds
  Git 集成构建，无记录/无权限回退 Workers 部署列表）。
- 无 CF 凭据时回退 GitHub Actions runs（保持现状行为）。
- 文档 / UI 文案与新默认一致；新增冒烟脚本守护分发逻辑。

**非目标**

- 不改显式 `cf` / `cnb` / `github` 取值的行为。
- 不删除 GitHub Actions 代码路径（`githubGetBuildLogs` 保留，供 `BUILDS_SOURCE=github` 使用）。
- 不动 `admin/`（EdgeOne 变体）的 CNB-only 构建记录逻辑。
- 不新增环境变量（复用 `CF_API_TOKEN` / `CF_ACCOUNT_ID` / `CF_PAGES_PROJECT` / `CF_WORKER_NAME` / `CF_WORKER_TAG`）。

## 3. 变更明细

### 3.1 核心代码：`admin-cf/functions/_shared/cnb.js`（手工维护 KEEP 文件，gen 不覆盖）

1. 新增判定函数：

   ```js
   // CF 构建凭据齐备（token + 账号）才算「有 CF 凭据」；缺任一项视为未配置
   function cfBuildsConfigured(env) {
     return Boolean(
       (env.CF_API_TOKEN || "").trim() && (env.CF_ACCOUNT_ID || "").trim(),
     );
   }
   ```

2. `getBuildLogs(env, opts)` 分发（仅 `auto` 分支变化）：

   | `BUILDS_SOURCE` | git 源 | 变更前 | 变更后 |
   |---|---|---|---|
   | 显式 `cf` | 任意 | `cfGetBuildLogs` | 不变 |
   | 显式 `cnb`/`edgeone` | 任意 | CNB build/logs（含 CNB_BUILDS_* 强制凭据） | 不变 |
   | 显式 `github` | GitHub | `githubGetBuildLogs` | 不变 |
   | `auto` | CNB | `cnbGetBuildLogs` | 不变 |
   | `auto` | GitHub | `githubGetBuildLogs` | **`cfBuildsConfigured` 为真 → `cfGetBuildLogs`；为假 → `githubGetBuildLogs`（回退）** |
   | `auto` | 自托管 | 报「读通道不支持」 | 不变 |

3. 语义边界：auto + GitHub + 有 CF 凭据时，CF 读取失败（403/404/无权限/项目不存在）**不静默回退 GHA**，
   按 `cf` 模式抛清晰 CnbError（与显式 `cf` 完全一致），避免掩盖配置错误。
4. 同步更新：文件头「构建记录的数据源」注释、`resolveBuildsSource` JSDoc、`getBuildLogs` JSDoc。

### 3.2 部署侧配置（Track C 用户侧一次性操作，代码不代做）

`firefly-hyde` Worker（控制台 Variables / wrangler）：

| 变量 | 类型 | 值 |
|---|---|---|
| `CF_ACCOUNT_ID` | Text | Cloudflare 账号 ID |
| `CF_API_TOKEN` | Secret | API Token（Workers Builds Read + Workers Scripts Read；Pages 轨道则 Pages Read） |
| `CF_WORKER_NAME` | Text | `firefly-hyde`（接 Workers Builds 时自动显示真实构建状态/提交；无记录时回退部署列表） |
| `CF_WORKER_TAG` | Text（可选） | 固定 Worker tag（external_script_id），省一次 scripts 列表查询 |

`BUILDS_SOURCE` 不设置（新 auto 默认生效）；显式设 `cf` 等价。

### 3.3 文档 / UI 文案同步

- `admin-cf/README.md`：BUILDS_SOURCE 表格 `auto` 行 →「无 GIT_REMOTE_URL → CNB 构建日志；GitHub 源 →
  有 CF 凭据读 Cloudflare 构建，否则 GitHub Actions runs」；「构建记录数据源」节补充回退语义。
- `docs/cloudflare-setup-checklist.md` §2：注释「默认 auto 跟随 git 源…」更新为新默认；
  Track C + GitHub 源的必配项（CF_ACCOUNT_ID / CF_API_TOKEN / CF_WORKER_NAME）提示。
- `admin/src/pages/BuildsPage.tsx`：头注释 + 页内说明文字改为「CNB / Cloudflare / GitHub Actions（auto 默认：
  有 CF 凭据时 GitHub 源读 Cloudflare）」；`admin/src/api/builds.ts` 头注释同改。
  → `pnpm sync:admin-cf` 镜像到 `admin-cf/src/`，`pnpm sync:admin-cf:check` 过 CI 门禁。
- 生成源注释流转：`admin/cloud-functions/api/build/status.js`、`admin/edge-functions/api/build/status.js`
  头注释「读取 CNB 最近构建记录」→「读取仓库主分支最近构建记录（数据源由 BUILDS_SOURCE 决定）」；
  `pnpm gen:admin-cf` 再生 `admin-cf/functions/api/build/status.js`（仅注释，行为不变）。
- `admin-cf/scripts/gen-functions.mjs` 头注释 BUILDS_SOURCE 一行补 auto 新默认说明。

### 3.4 冒烟脚本：`admin-cf/scripts/smoke-builds-source.mjs`（新增）

stub `globalThis.fetch`（记录命中 URL + 返回固定 fixture），直接 `import { getBuildLogs } from "../functions/_shared/cnb.js"`，
覆盖 6 组分发：

| # | env | 期望命中 URL 域 |
|---|---|---|
| 1 | auto + CNB 源（无 GIT_REMOTE_URL） | `api.cnb.cool` |
| 2 | auto + GitHub 源，无 CF 凭据 | `api.github.com`（GHA 回退） |
| 3 | auto + GitHub 源，有 CF 凭据 + `CF_WORKER_NAME` | `api.cloudflare.com .../builds/workers/` |
| 4 | auto + GitHub 源，有 CF 凭据 + `CF_PAGES_PROJECT` | `api.cloudflare.com .../pages/projects/` |
| 5 | 显式 `cf` + GitHub 源 | `api.cloudflare.com` |
| 6 | 显式 `github` + GitHub 源（无 CF 凭据） | `api.github.com` |

Node ≥ 22 直接 `node` 执行（cnb.js 为纯 ESM、仅依赖 Web fetch/AbortSignal.timeout）；非 0 退出码表示失败。

## 4. 验证

1. `node admin-cf/scripts/smoke-builds-source.mjs` 全绿。
2. `pnpm type-check`（覆盖 `admin/src` UI 文案改动）。
3. `pnpm sync:admin-cf:check`（前端镜像门禁）+ `pnpm gen:admin-cf`（生成物再生 + manifest 一致）。
4. 部署侧 E2E（用户验收）：§3.2 配好 Worker 变量 → `npx wrangler deploy` → 后台「构建记录」页
   显示 Cloudflare Workers Builds（真实构建状态/提交），日志链接指向 Cloudflare 控制台构建详情。

## 5. 风险与回退

- 行为变更面：仅 `auto` + GitHub 源 + 已配 CF 凭据的用户（构建记录改读 Cloudflare）；其余组合零变化。
- 回退路径：删除 `BUILDS_SOURCE` 无关——显式设 `BUILDS_SOURCE=github` 即恢复 GHA 行为；
  或删掉 `CF_API_TOKEN`/`CF_ACCOUNT_ID` 让 auto 自然回退 GHA。
