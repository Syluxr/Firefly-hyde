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
 *   1. npx wrangler kv namespace create FIREFLY_KV → 把 namespace id 填回 wrangler.jsonc
 *   2. npx wrangler secret put <KEY> ...（ADMIN_USERNAME / ADMIN_PASSWORD_HASH / JWT_SECRET / CNB_* / ...）
 *   3. 如需 EdgeOne 存量数据：node admin-cf/scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USER> '<PASS>'
 *      → npx wrangler kv key bulk FIREFLY_KV --json kv-export.json --remote
 *
 * 构建部分（gen-functions → CF 构建 → 组装 → .assetsignore → 清理陈旧重定向）在
 * scripts/workers-build.mjs，与 build-workers.mjs 共用。
 */

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ROOT, buildWorkers } from "./workers-build.mjs";

function log(msg) {
	console.log(`[deploy-workers] ${msg}`);
}

// 0) 守卫：KV namespace id 不能是占位符（否则 wrangler deploy 会报无效 kv id，晚发现）
const cfgRaw = readFileSync(`${ROOT}/wrangler.jsonc`, "utf8");
if (cfgRaw.includes("<PASTE-YOUR-KV-NAMESPACE-ID>")) {
	console.error(
		"[deploy-workers] wrangler.jsonc 的 FIREFLY_KV 还是占位符。\n" +
			"  请先在 CF 账号内创建 KV 命名空间，并把返回的 id 填回 wrangler.jsonc：\n" +
			"    npx wrangler kv namespace create FIREFLY_KV\n" +
			"  然后重跑 pnpm deploy:workers（一次性 secrets 配置见 DEPLOYMENT.md「Track C」）。",
	);
	process.exit(1);
}

// 1) 构建（gen-functions → CF_WORKERS=1 pnpm build → BUILD_ADMIN_CF=1 组装 → 守卫/忽略项/重定向清理）
buildWorkers();

// 2) 部署（wrangler 读仓库根 wrangler.jsonc：main 代码 + 静态资产 + KV 绑定一起上）
log("$ pnpm exec wrangler deploy");
execSync("pnpm exec wrangler deploy", { cwd: ROOT, stdio: "inherit", env: process.env });
log("完成：dist/client（含 Worker 入口 + Pages 兼容函数 + KV 绑定）已部署。");
log("  后台地址：https://<worker>.<account-subdomain>.workers.dev/admin/");
log("  验证：CF_ORIGIN=<该地址> pnpm verify-deploy-cf");
