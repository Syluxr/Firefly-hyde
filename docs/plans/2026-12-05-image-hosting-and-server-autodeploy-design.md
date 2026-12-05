# 图床改造与自有服务器自动部署设计

日期：2026-12-05

## 1. 目标

- 管理后台彻底移除七牛云图床配置、上传凭证与管理代码。
- 保留仓库静态图（`repo`）和通用外部图床（`custom`），新增 Edgeone-Imgbed / CNB 图床（`edgeone`），默认提供方为 `custom`。
- 图片管理按提供方适配列表、预览、复制 URL、分页和删除，不再以七牛为唯一可管理图床。
- 后台退出后返回博客首页；登录页左上角提供返回博客按钮。
- 页脚预留并显示 ICP / 公安备案信息占位，备案完成后只改配置。
- 推送 GitHub `main` 后由 GitHub Actions 云端构建，并经 SSH `27926` 端口部署到阿里云轻量应用服务器 `39.107.30.128`。当前系统为 Alibaba Cloud Linux 4.0.3（x86_64），博客和后台 API 均自托管。
- 服务器后台登录名为 `lzvior`，密码、哈希、JWT 与 git 凭据仅保存在服务器环境文件或 GitHub Secrets。

## 2. 图床架构

### 2.1 配置模型

提供方集合调整为 `repo | custom | edgeone`。移除 bucket、region 等七牛专属字段；保留外部图床需要的通用字段，新增 Edgeone-Imgbed 的站点地址、访问密码或 PicGo Token 等配置。

读取旧配置时若发现 `provider=qiniu`，回退为 `custom` 且保持上传关闭，防止误传。文章和既有内容中的旧七牛 URL 不在本次批量改写。

### 2.2 上传

- `repo`：沿用现有后端解码、提交到 `public/` 的流程。
- `custom`：沿用浏览器 multipart 直传，保留认证方式、文件字段和 URL 字段映射。
- `edgeone`：由本站后端代理到 Edgeone-Imgbed 的 PicGo 兼容接口，避免跨域限制，并按其响应格式解析图片 URL。上传仍复用本地转码、大小限制和进度提示。

### 2.3 图片管理

前后端统一使用图片项结构：`key`、`url`、`fsize`、`putTimeMs`、`mimeType`，分页统一为 `marker` / `hasMore`。

- `repo`：通过 git 通道枚举所配置 `public/` 目录的图片；删除会生成 git 删除提交，随下一次自动部署生效。
- `edgeone`：后端适配其登录鉴权、图片记录列表和源文件删除接口，将记录字段转换为统一结构。
- `custom`：按已知的 CloudFlare-ImgBed 管理协议适配；无法提供管理能力的通用服务显示明确说明，不伪报列表或删除成功。
- 上传成功后失效并刷新当前提供方的列表缓存；切换提供方时列表查询隔离，避免串数据。

## 3. 后台导航与页脚备案

- 退出登录完成后使用博客绝对根路径 `/`，而不是后台 `/login`。
- 登录页左上角增加返回 `/` 的按钮，不依赖浏览器历史记录。
- 页脚备案改为配置驱动。ICP 和公安备案字段为空时显示“待填写”占位，不伪造编号；填写后显示编号并链接到对应官方查询页。
- 替换 Footer 组件中现有硬编码备案号，保留原有页脚视觉样式和移动端布局。

## 4. 自动部署架构

参考 Seasir-Hyde/Firefly-hyde 的 pnpm 构建和部署配置分离方式，但采用本仓库已确认的 GitHub Actions + SSH 路线。

1. 推送到 `main` 触发工作流，构建使用 Node.js 22 与 pnpm 11。
2. 使用锁定的依赖，检查发布脚本和回滚逻辑，再执行 `BUILD_ADMIN=server pnpm build`。
3. 将 `dist/`、`admin/server.mjs`、`admin/functions/` 和版本信息打成发布包，通过 SSH 上传。
4. 服务器解压到 `/opt/firefly/releases/<commit>`，原子切换 `/opt/firefly/current`。Nginx 读取其 `dist/`，systemd 从其 `admin/` 启动服务。
5. 重启 `firefly-admin.service`，检查本机 `/api/health` 与 Nginx 页面；失败时恢复上一版本。
6. 保留有限数量的历史发布用于回滚。

服务器使用独立 `firefly-deploy` 用户接收发布包，并通过受限的 sudo 规则重启服务。后台 API 由 `firefly-admin` 运行，监听 `127.0.0.1:8788`。Nginx 通过 `8080` 提供博客和 `/admin/`，并将动态 `/api/*` 转发到 Node。配置与 KV 数据存放在发布目录之外。

## 5. 安全与运维

- GitHub `firefly-server` 环境的 Variables 保存 `DEPLOY_HOST=39.107.30.128` 与 `DEPLOY_PORT=27926`。Secrets 保存专用部署私钥与 SSH 主机公钥记录。部署账号为 `firefly-deploy`。
- 部署密钥与当前个人 SSH 密钥分离，可随时单独吊销。
- 服务器增加 2 GiB swap；实际构建仍在 GitHub 云端。
- 后台登录名为 `lzvior`；密码哈希和 JWT 仅放 `/etc/firefly-admin.env`。
- 后台写仓库需要单独配置 GitHub 凭据；未配置时前端保留清晰错误提示。
- 暂用 `http://39.107.30.128:8080`，后续完成备案并绑定域名后再启用 HTTPS。

## 6. 验证

- 管理后台 TypeScript / Vite 构建与项目 `pnpm check`、`pnpm type-check`。
- 图床配置兼容、上传响应解析、列表分页和删除适配的自动化测试或本地 mock 验证。
- 完整执行 `BUILD_ADMIN=server pnpm build`，确认产物不含七牛管理代码和 EdgeOne 函数残留。
- 部署脚本语法检查；服务器 systemd、Nginx、健康检查和回滚路径验证。
- 配置 GitHub Secrets 后推送一次实际提交，确认 Actions 自动完成部署且页面版本更新。
