/**
 * 部署 Track C（Workers 变体）：构建 CF 布局 + 组装 admin-cf + wrangler deploy
 *
 * 设计文档：docs/plans/2026-11-19-workers-admin-variant-design.md
 *
 * 两种用法：
 *   - 本地/手动：`pnpm deploy:workers`（= `pnpm build:workers` + `wrangler deploy`）
 *   - Cloudflare Workers Builds（Git 集成）：Build command 填 `pnpm build:workers`，
 *     Deploy command 保持 `npx wrangler deploy`（构建与部署分离，见 build-workers.mjs）
 *
 * 凭据：wrangler 自动读取 CF_API_TOKEN 环境变量（或本机 .wrangler 登录态）。
 *
 * 前置（一次性，CF 账号侧，见 DEPLOYMENT.md「Track C」）：
 *   1. KV 绑定：npx wrangler kv namespace create FIREFLY_KV 拿到 namespace id，
 *      然后在 Cloudflare Workers Builds 的项目环境变量里加 FIREFLY_KV_ID=<该 id>
 *      （本地部署则 export FIREFLY_KV_ID=<该 id>）。构建脚本会把它注入临时 wrangler 配置，
 *      无需修改仓库里的 wrangler.jsonc，id 也不进版本库。
 *      不要只靠控制台手工绑定：wrangler 以配置文件为准，下一次部署会把它覆盖掉（workers-sdk#9528）。
 *      未提供该变量时部署仍成功，但后台 KV 功能（登录限流、说说/友链等）不可用。
 *   2. npx wrangler secret put <KEY> ...（ADMIN_USERNAME / ADMIN_PASSWORD_HASH / JWT_SECRET / CNB_* / ...）
 *   3. 如需 EdgeOne 存量数据：node admin-cf/scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USER> '<PASS>'
 *      → npx wrangler kv bulk put kv-export.json --binding FIREFLY_KV --remote
 *
 * 构建部分（gen-functions → CF 构建 → 组装 → .assetsignore → 清理陈旧重定向）在
 * scripts/workers-build.mjs，与 build-workers.mjs 共用。
 */

import { execSync } from "node:child_process";
import { ROOT, buildWorkers } from "./workers-build.mjs";

function log(msg) {
	console.log(`[deploy-workers] ${msg}`);
}

// 1) 构建 + KV 绑定注入（返回非 null 表示要额外指定配置文件）
const configPath = buildWorkers();

// 2) 部署（wrangler 读仓库根 wrangler.jsonc：main 代码 + 静态资产 + KV 绑定一起上）
//    传 FIREFLY_WORKERS_PREBUILT=1 避免 wrangler.jsonc 的 build.command 再重复构建一遍
const deployCmd = configPath
	? `pnpm exec wrangler deploy --config "${configPath}"`
	: "pnpm exec wrangler deploy";
log(`$ ${deployCmd}`);
execSync(deployCmd, {
	cwd: ROOT,
	stdio: "inherit",
	env: { ...process.env, FIREFLY_WORKERS_PREBUILT: "1" },
});
log("完成：dist/client（含 Worker 入口 + Pages 兼容函数）已部署。");
log("  后台地址：https://<worker>.<account-subdomain>.workers.dev/admin/");
log(
	configPath
		? "  KV 绑定：已随本次部署注入 FIREFLY_KV。"
		: "  KV 绑定：使用 wrangler.jsonc 声明（FIREFLY_KV 自动继承 Cloudflare 控制台现有绑定）。",
);
log("  验证：CF_ORIGIN=<该地址> pnpm verify-deploy-cf");
