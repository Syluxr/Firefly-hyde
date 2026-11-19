/**
 * 部署 Cloudflare 变体：wrangler pages deploy <siteRoot> --functions admin-cf/functions
 *
 * 用法（仓库根）：
 *   CF_PAGES_PROJECT=<pages 项目名> pnpm deploy:cf
 *   凭据：wrangler 自动读取 CF_API_TOKEN 环境变量（或本机 .wrangler 登录态）。
 *
 * 前置：已执行 pnpm build:cf（或 CNB 流水线的 CF 构建阶段）产出 <siteRoot> + admin-cf/functions。
 *
 * 说明：CF Pages 的 Functions（functions/ 目录）与静态产物（<siteRoot>）一起上传，
 * KV 绑定 FIREFLY_KV 与 secrets 在 Pages 项目级配置（见 DEPLOYMENT.md），不随本次上传。
 */

import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const project = process.env.CF_PAGES_PROJECT;
if (!project) {
	console.error(
		"[deploy-cf] 缺少 CF_PAGES_PROJECT 环境变量（Cloudflare Pages 项目名）。\n" +
			"  设置：CF_PAGES_PROJECT=<项目名> pnpm deploy:cf\n" +
			"  凭据：CF_API_TOKEN（wrangler 自动读取）或本机 wrangler login 登录态。",
	);
	process.exit(1);
}

if (!existsSync(resolve(ROOT, "admin-cf/functions"))) {
	console.error("[deploy-cf] 未找到 admin-cf/functions/（请先 pnpm gen:admin-cf 生成并检查手工模块）");
	process.exit(1);
}

// CF_WORKERS 构建布局为 dist/client（见 scripts/site-root.ts），回退 dist
const siteRoot = existsSync(resolve(ROOT, "dist/client")) ? "dist/client" : "dist";
if (!existsSync(resolve(ROOT, siteRoot, "build-info.json"))) {
	console.error(
		`[deploy-cf] 未找到 ${siteRoot}/build-info.json：请先执行 pnpm build:cf（CF_WORKERS 构建 + admin-cf 组装）`,
	);
	process.exit(1);
}

// `wrangler pages deploy` 没有 --functions 参数（2026-11 实测 --help 确认）：
// Pages 按目录约定从输出目录下的 functions/ 识别函数，故 assemble 阶段已把
// admin-cf/functions 复制到 <siteRoot>/functions。此处只校验它到位，不再传 --functions。
if (!existsSync(resolve(ROOT, siteRoot, "functions"))) {
	console.error(
		`[deploy-cf] 未找到 ${siteRoot}/functions/：Pages Functions 未装配。\n` +
			"  请重新执行 BUILD_ADMIN_CF=1 node scripts/assemble-admin-dist-cf.mjs（它会复制 functions/ 到输出目录）",
	);
	process.exit(1);
}

const cmd = `pnpm exec wrangler pages deploy ${siteRoot} --project-name ${project} --commit-dirty=true`;
console.log(`[deploy-cf] ${cmd}`);
try {
	execSync(cmd, { cwd: ROOT, stdio: "inherit" });
} catch {
	console.error("[deploy-cf] 部署失败（wrangler 非零退出）。请检查 CF_API_TOKEN 与项目名是否正确。");
	process.exit(1);
}
console.log(`[deploy-cf] 完成：${project}（${siteRoot}，含 Pages Functions）`);
