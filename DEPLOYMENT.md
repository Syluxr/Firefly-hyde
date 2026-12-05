# 部署方案：统一管理后台（`admin/`），支持 EdgeOne Pages（OC 构建）与独立服务器 + EdgeOne 边缘加速回源

本仓库使用**唯一一套管理后台源码（`admin/`）**，构建期按目标模式装包，支持两种部署形态（已移除 Cloudflare Pages / Workers 版本）：

| 模式 | 目标环境 | 后台运行方式 | 构建命令 | 产物 |
|---|---|---|---|---|
| **A. EdgeOne Pages / OC 构建** | 腾讯 EdgeOne Pages | 构建期自动拆分为 `dist/edge-functions` + `dist/cloud-functions` + `dist/middleware.js` | `BUILD_ADMIN=1 pnpm build`（或 `pnpm build:admin:edgeone`） | `dist/`（含静态站 + `admin/` + 函数 + 产物专用 `edgeone.json`） |
| **B. 独立服务器 + EdgeOne 边缘加速** | 自有 Linux VPS（Nginx + Node.js 22+） | Nginx 托管 `dist/` 静态站与 `/admin/`，`/api/*` 反向代理至 `admin/server.mjs`（systemd 托管） | `BUILD_ADMIN=server pnpm build`（或 `pnpm build:admin:server`） | `dist/` 纯静态目录 + `admin/server.mjs` + `admin/functions/` |

---

## 1. 模式 A：EdgeOne Pages / OC 边缘加速构建

1. 仓库根目录 [`edgeone.json`](edgeone.json) 已配置：
   - `"buildCommand": "BUILD_ADMIN=1 pnpm build"`
   - `"outputDirectory": "dist"`
   - `"cloudFunctions": { "nodejs": { "maxDuration": 120 } }`
   - `/api/*` 与 `/admin/*` 禁止边缘缓存（`Cache-Control: no-store, max-age=0`，`cacheTtl: 0`），静态资源长缓存 `immutable`。
2. `scripts/assemble-admin-dist.mjs` 在 `BUILD_ADMIN=1` 时会自动：
   - 构建 `admin/` 前端到 `dist/admin/`
   - 打包 `isomorphic-git` bundle 到 `admin/functions/_shared/vendor/isomorphic-git.bundle.js`
   - 按是否含本地 `import` 自动拆分 `admin/functions/api/**` 到 `dist/edge-functions/` 与 `dist/cloud-functions/`
   - 复制 `admin/edgeone/middleware.js` 到 `dist/middleware.js`（自动放行静态 `/api/*.json`）
   - 合并根目录 `edgeone.json` 与 `admin/edgeone/edgeone.json`，剔除 `buildCommand` / `outputDirectory` 生成产物专用 `dist/edgeone.json`
   - 生成 `dist/package.json`（`type: "module"`）
3. 在 EdgeOne Pages 项目控制台绑定 KV 命名空间 `firefly_kv` 并配置环境变量：
   - 必填认证：`ADMIN_USERNAME`、`ADMIN_PASSWORD_HASH`、`JWT_SECRET`
   - Git 读写通道：`CNB_TOKEN`、`CNB_REPO`、`CNB_BRANCH`（或 `GIT_REMOTE_URL` 指向 GitHub 仓库）
   - 可选：`PUBLIC_ALLOWED_ORIGIN`、`WECHAT_WORK_WEBHOOK`、`FRIEND_APPLY_WEBHOOK`
    - 图床凭据不在环境变量：外部图床 Token / EdgeOne-Imgbed 上传码与访问密码随「系统设置 → 图床配置」存于 KV（`image_hosting_config`）
4. 生成密码哈希：
   ```bash
   cd admin && node scripts/generate-password-hash.mjs "<你的明文密码>"
   ```
5. CLI 部署与验收：
   ```bash
   BUILD_ADMIN=1 pnpm build
   npx edgeone pages deploy ./dist --name <项目名> --token <TOKEN>
   npx tsx scripts/verify-deploy.ts
   ```

---

## 2. 模式 B：独立服务器（Nginx + Node.js）+ EdgeOne 边缘加速回源

当前源站为阿里云轻量应用服务器 `39.107.30.128`，运行 **Alibaba Cloud Linux 4.0.3（x86_64）**。管理员通过 SSH 端口 `27926` 连接。发布完成后，Nginx 通过 `8080` 提供服务，可作为 EdgeOne 的回源地址。

### 2.1 发布结构

Nginx 在 `8080` 提供博客和 `/admin/`。静态 `/api/*.json` 由 Nginx 提供，其余 `/api/*` 转给 systemd 托管的 Node 服务，地址为 `127.0.0.1:8788`。

每次发布放到 `/opt/firefly/releases/<commit>`。Nginx 和 systemd 共用 `/opt/firefly/current`，发布脚本原子替换这个符号链接、重启后台并检查首页、后台资源、健康端点和版本。检查失败时恢复旧链接并重启旧服务。首发失败时清除链接并停止后台服务。成功后最多保留当前版本和四个历史版本。

### 2.2 初始化 Alibaba Cloud Linux 4

1. 生成独立的 Ed25519 部署密钥。将公钥和 [`scripts/server/`](scripts/server/) 中的部署脚本上传到服务器，私钥用于 CI。
2. 以管理员身份在服务器上运行现有引导入口。脚本会检测 `dnf`，兼容旧有的 Debian/Ubuntu 安装方式。
   ```bash
   sudo bash scripts/server/bootstrap-debian.sh /path/to/firefly-ci.pub
   ```
   首次运行时为 `lzvior` 设置后台密码。脚本安装 Nginx 和 Node 22（至少 22.23），配置 `firefly-deploy` 与 `firefly-admin`，并在没有活动 swap 时创建 2 GiB swap。重新运行会保留后台凭据，并用传入的公钥更新 CI 登录钥匙。当前服务器由自动化初始化，初始密码保存在服务器仅 root 可读的 `/root/.firefly-initial-password`，请通过管理员 SSH 会话查看。
3. 若已有后台环境文件，在 `/etc/firefly-admin.env` 中把 `ADMIN_USERNAME` 改为 `lzvior`，保留原密码哈希和 JWT 密钥。后台配置与数据分别持久化在 `/etc/firefly-admin.env` 和 `/var/lib/firefly-admin/kv.json`。已有云端 KV 数据需单独迁移。
4. 在阿里云防火墙按需放行 `8080`，并让 CI 能连接 SSH 端口。HTTP 可预览公开博客。后台登录请用 HTTPS，或通过 SSH 隧道访问 `http://localhost:8080/admin/`：
   ```bash
   ssh -p 27926 -N -L 8080:127.0.0.1:8080 root@39.107.30.128
   ```

### 2.3 手动发布

已取消 GitHub Actions 自动部署。推送仓库不会更新此服务器，也不需要配置 GitHub 部署 Secrets。需要更新网站时，在本地构建后手动执行发布脚本。

后台的 Git 读写凭据只负责读写文章和配置，与服务器发布分开。GitHub 源使用 `GIT_REMOTE_URL=https://github.com/owner/repo.git` 和 `CNB_TOKEN`（该仓库的 PAT）；CNB 源设置 `CNB_REPO`、`CNB_USERNAME`、`CNB_TOKEN` 并留空 `GIT_REMOTE_URL`。修改环境文件后重启 `firefly-admin.service`。

```bash
pnpm install --frozen-lockfile
pnpm --dir admin install --frozen-lockfile
BUILD_ADMIN=server SKIP_ADMIN_INSTALL=1 pnpm build
# 手动发布前设置 DEPLOY_HOST、DEPLOY_PORT、DEPLOY_SSH_KEY、DEPLOY_KNOWN_HOSTS。
bash scripts/server/package-release.sh "$COMMIT_SHA" /tmp/firefly.tar.gz
bash scripts/server/send-release.sh "$COMMIT_SHA" /tmp/firefly.tar.gz
```

在服务器本机检查版本和后台服务。

```bash
curl -fsS http://127.0.0.1:8080/release-version.txt
curl -fsS http://127.0.0.1:8080/api/health
sudo journalctl -u firefly-admin.service -n 50
```

---

## 3. 本地开发

```bash
# 终端 1：启动本地后台 API（默认监听 http://127.0.0.1:8788）
pnpm start:admin

# 终端 2：启动后台前端（Vite 5173，默认代理 /api -> 8788）
cd admin && pnpm dev
```
