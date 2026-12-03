# 自建服务器部署方案：博客 + 图床 + 邮箱（阿里云轻量 · 香港节点）

> 目标：同一台**阿里云轻量应用服务器（SWAS，HK）**上承载：
> 1. 本博客（`dist/` 静态产物，Nginx 托管）
> 2. 图床（MinIO，S3 API）
> 3. 收发邮箱（`you@domain.com`）
>
> **关键约束（2026-12 核实）**：阿里云 SWAS 的公网 IP **不支持配置 PTR（rDNS）**，且
> 官方 FAQ 明确轻量服务器 **25 端口不能用于对外发邮件**（建议使用 465；ECS 侧对
> "自建 MX" 场景的 25 解封申请按协议直接拒绝）。
> - 收信：无 PTR → Gmail/163 的 FCrDNS 校验不过 → 高概率进垃圾箱或被拒
> - 发信：平台层封出方向 25，直投外部 MX 走不通
>
> 结论：**完整自建邮箱（Stalwart）放不进 SWAS**，邮箱走 §6 三条路径之一；
> 博客 + 图床不受影响，照旧。

## 1. 机器采购（阿里云轻量）

| 项 | 选择 |
|---|---|
| 产品/地域 | 阿里云轻量应用服务器（SWAS），**中国（香港）**——免备案；大陆地域要备案且邮件问题更严重 |
| 规格 | 2 vCPU / 2 GiB / 40 GiB SSD，带宽选峰值大的档位（图床吃带宽） |
| 系统镜像 | **Alibaba Cloud Linux 3**（厂商官方支持、EL 系；命令差异见 §3）或 Ubuntu 24.04 LTS |
| 注意 | 购买页"应用镜像"（WordPress/Halo 等一键建站）与本项目无关，选**系统镜像** |

开通后在控制台「防火墙」页放行：22/80/443（+ 9000/9001 若 MinIO 不走 Nginx 反代）。
**不要**指望在这台机器上拿到 25 端口与 PTR（§9）。

## 2. 域名与 DNS（假设主域 `domain.com`）

### 路径 A（CF 转发收信 + DirectMail 发信，推荐）

| 类型 | 主机记录 | 值 |
|---|---|---|
| A | `blog` | SWAS 公网 IP |
| A | `img` | SWAS 公网 IP |
| MX | `@` | `route.mx.cloudflare.net`（优先级 18） |
| TXT | `@` / DKIM | 按阿里云 DirectMail「域名配置」页面给出的 SPF/DKIM/DMARC 值填写 |

### 路径 B/C（Stalwart 落地第二台 25+PTR 机器）

| 类型 | 主机记录 | 值 |
|---|---|---|
| A | `blog`、`img` | （路径 C 时）港/新机器公网 IP |
| A | `mail` | 第二台机器 IP |
| MX | `@` | `mail.domain.com`（10） |
| TXT | `@` | `v=spf1 mx -all` |
| TXT | `dkim._domainkey` | Stalwart 生成的公钥 |
| TXT | `_dmarc` | `v=DMARC1; p=quarantine; rua=mailto:postmaster@domain.com` |
| PTR | 第二台机器 IP | `mail.domain.com`（向该厂商工单申请） |

## 3. 基础环境（SWAS 上）

```bash
# 更新 + 非 root 用户 + 仅 SSH 密钥登录
sudo dnf -y update && sudo dnf -y groupinstall "Core Utilities"
# 防火墙（Alinux 为 firewalld）
sudo firewall-cmd --permanent --add-service={ssh,http,https}
sudo firewall-cmd --permanent --add-port={9000,9001}/tcp
sudo firewall-cmd --reload
# fail2ban + 2 GB swap 兜底
sudo dnf -y install fail2ban && sudo systemctl enable --now fail2ban
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

> **系统镜像命令对照**：Alinux 3（RHEL 系）用 `dnf` 替代 `apt`、`firewalld` 替代 `ufw`；
> certbot 走 EPEL：`sudo dnf -y install epel-release && sudo dnf install python3-certbot-nginx`。

不装 Node：构建走 CNB CI（或本地），服务器只收产物。

## 4. 博客（Nginx + CI 同步）

构建链路保持现状（CNB 流水线 `pnpm build`），末尾加同步：

```bash
rsync -az --delete -e ssh ./dist/ root@<SWAS_IP>:/var/www/blog/
```

Nginx 站点（`/etc/nginx/sites-available/blog` 或 `/etc/nginx/conf.d/blog.conf`）：

```nginx
server {
    listen 443 ssl http2;
    server_name blog.domain.com;
    root /var/www/blog;
    location / { try_files $uri $uri/ =404; }
}
```

- `sudo certbot --nginx -d blog.domain.com`（自动续期由定时器维护）
- EdgeOne/CF Pages 轨道不动，继续作为零成本冷备与后台（`admin/` 动态 API）宿主

## 5. 图床（MinIO）

```bash
sudo dnf -y install docker-ce docker-ce-plugin || yum install -y docker   # Alinux 以 dnf 源为准
sudo docker run -d --name minio \
  -p 9000:9000 -p 9001:9001 -v /var/lib/minio:/data \
  -e MINIO_ROOT_USER=<admin> -e MINIO_ROOT_PASSWORD=<strong-pw> \
  minio/minio server /data --console-address ":9001"
# mc alias set local ... && mc mb s3/local/blog-img && mc anonymous set download s3/local/blog-img
```

使用方式：**PicGo（S3 插件）** 直传（端点 `http(s)://img.domain.com`，Nginx 反代 9000 并加
`Host/Real-IP/Forwarded-*` 头），或项目内图床配置改指 S3 端点。

## 6. 邮箱——三条路径

### 6A（推荐）：Cloudflare Email Routing 转发收信 + 阿里云 DirectMail 发信
- **收**：CF Email Routing（免费档 1000 个邮箱 / 每封 ≤25 收件人），MX 按 §2 指向 CF，
  `you@domain.com` 来信自动转发到你现有邮箱（163/Gmail）。零服务器参与。
- **发**：阿里云 DirectMail（免费额度约 200 封/日，以控制台为准），完成域名 DKIM 认证后
  即可以 `you@domain.com` 发信；博客留言通知、友链申请等接 API/SMTP（465）。
- **成本 0**，SWAS 上不需要装任何邮件服务；"收"是转发到现有邮箱而非独立 IMAP 信箱。
- **腾讯系替代（更推荐，若域名在 DNSPod/EdgeOne 侧）**：收信改用**腾讯企业邮箱基础版（免费，真 IMAP 信箱，
  控制台口径：账号数无上限 / 单箱 ~1G / 对外 500 封/天）**，发信用其自带 SMTP 或**腾讯邮件推送 SES**
  （1000 封免费额度不限有效期，超出 0.0019 元/封）。相比 CF Routing 的优势：独立信箱可直接登录，不依赖 Cloudflare。

### 6B：第二台小机器自建 Stalwart（~¥20–50/月）
- 买一台**25 端口开放且支持 PTR** 的机器：华为云 HK 轻量（社区反馈轻量 HK 可收信）、
  OVH/netcup/Vultr SG 等；1C1G 足够。
- Stalwart 单二进制（~200–300 MB 内存）：`curl -sSf https://install.stalw.art | sh` 或 Docker；
  端口 25/465/587/993/110；DNS 按 §2 路径 B 配全（含 PTR 工单）。
- **预热纪律**：上线头 1–2 周每日 ≤5–10 封逐步加码；用 MXToolbox + mail-tester.com 体检（≥9/10）。
- 形态："三个项目"落在两台小机器上（SWAS 跑博客+图床，小机器跑邮箱）。

### 6C：整体挪去华为云 HK 轻量
- 想要真·一台机器三合一：把博客+图床+Stalwart 全放华为云 HK 轻量 2C2G（邮件可用性按
  6B 的 DNS/PTR 要求），§3–§5 内容原样适用；SWAS 退掉或留作冷备。

## 7. 资源预算

| 机器 | 组件 | 内存 |
|---|---|---|
| SWAS 2C2G（路径 A） | 系统 ~500 MB + Nginx ~100 MB + MinIO ~300–500 MB | **~1.0–1.1 GB / 2 GB** ✅ |
| 第二台 1C1G（路径 B） | Stalwart ~300 MB | ✅（1G 偏紧，选 1C2G 更稳） |

路径 C 时按 SWAS 预算 + Stalwart ~300 MB ≈ 1.3–1.5 GB，2C2G 加 swap 可行。

## 8. 验收清单

- [ ] `curl -I https://blog.domain.com` 200，certbot 自动续期定时器已装
- [ ] PicGo 上传一张图 → `https://img.domain.com/...` 可访问
- [ ] CI push 后 dist 已同步，页面更新生效
- [ ] 路径 A：向 `you@domain.com` 发测试信，确认转发到现有邮箱；DirectMail 发出后 Gmail/163 均不进垃圾箱
- [ ] 路径 B：Gmail ↔ 自建邮箱互发双通且不进垃圾箱；mail-tester ≥ 9/10；PTR/SPF/DKIM/DMARC 全绿

## 9. 风险与备注

- **SWAS 的 25/PTR 是硬限制**：官方轻量 FAQ 明确 25 不能对外发信（用 465）；PTR 仅支持
  EIP/ECS 固定公网 IP，**不支持轻量公网 IP** → 自建邮箱在 SWAS 上必然投递不佳，不建议抱
  工单侥幸。
- DirectMail 免费额度有日上限，超了买付费包或换 CF Email Workers 发出。
- CF Routing 免费档限制（1000 邮箱/25 收件人）对个人绰绰有余。
- 轻量"峰值带宽"晚高峰衰减；图床图片多就把大图走 CDN 缓存，服务器只存源。
- HK 对大陆 ~30–60 ms；在意极致体验就给博客静态页再套一层 CDN。
- `admin/` 动态 API 未迁移：KV/函数仍归 EdgeOne/CF，本方案不动它。
