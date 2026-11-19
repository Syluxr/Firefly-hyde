/**
 * 部署 Track C（Workers 变体）：构建 CF 布局 + 组装 admin-cf + wrangler deploy
 *
 * 设计文档：docs/plans/2026-11-19-workers-admin-variant-design.md
 *
 * 用法（仓库根）：
 *   pnpm deploy:workers
 *   凭据：wrangler 自动读取 CF_API_TOKEN 环境变量（或本机 .wrangler 登录态）。
 *
 * 前置（一次性，CF 账号侧，见 DEPLOYMENT.md「Track C」）：
 *   1. npx wrangler kv namespace create FIREFLY_KV → 把 namespace id 填回 wrangler.jsonc
 *   2. npx wrangler secret put <KEY> ...（ADMIN_USERNAME / ADMIN_PASSWORD_HASH / JWT_SECRET / CNB_* / ...）
 *   3. 如需 EdgeOne 存量数据：node admin-cf/scripts/kv-sync.mjs <EDGEONE_ADMIN_ORIGIN> <USER> '<PASS>'
 *      → npx wrangler kv key bulk FIREFLY_KV --json kv-export.json --remote
 *
 * 步骤（对应设计文档 §3.4）：
 *   0. 守卫：wrangler.jsonc 的 KV id 不能是占位符
 *   1. gen-functions（生成 functions/** + worker/routes.generated.js 路由表）
 *   2. CF_WORKERS=1 pnpm build（→ dist/client + dist/server）
 *   3. BUILD_ADMIN_CF=1 assemble-admin-dist-cf（admin 前端 → dist/client/admin/、functions/、_headers、_routes.json）
 *   4b. 往 dist/client/.assetsignore 追加 functions/、_routes.json、_headers（防 API 源码当静态文件上传）
 *   4c. 清除指向别处的陈旧 .wrangler/deploy/config.json 重定向（防部署被劫持到旧产物配置）
 *   5. wrangler deploy（读仓库根 wrangler.jsonc；main 打包 entry + 路由表 + functions + KV 绑定）
 */

import { execSync } from "node:child_process";
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

function log(msg) {
	console.log(`[deploy-workers] ${msg}`);
}

function run(cmd, env = {}) {
	log(`$ ${cmd}`);
	execSync(cmd, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
}

// 0) 守卫：KV namespace id 不能是占位符（否则 wrangler deploy 会报无效 kv id，晚发现）
const cfgRaw = readFileSync(resolve(ROOT, "wrangler.jsonc"), "utf8");
if (cfgRaw.includes("<PASTE-YOUR-KV-NAMESPACE-ID>")) {
	console.error(
		"[deploy-workers] wrangler.jsonc 的 FIREFLY_KV 还是占位符。\n" +
			"  请先在 CF 账号内创建 KV 命名空间，并把返回的 id 填回 wrangler.jsonc：\n" +
			"    npx wrangler kv namespace create FIREFLY_KV\n" +
			"  然后重跑 pnpm deploy:workers（一次性 secrets 配置见 DEPLOYMENT.md「Track C」）。",
	);
	process.exit(1);
}

// 1) 生成 functions/** + Worker 路由表（含 KEEP 写回，纯 Node 无依赖）
run("node admin-cf/scripts/gen-functions.mjs");

// 2) CF 布局构建（CF_WORKERS=1 → dist/client；build 脚本尾部的 EdgeOne 组装器
//    因未设 BUILD_ADMIN 自动 no-op，与 pnpm build:cf 同语义）
run("pnpm build", { CF_WORKERS: "1" });

// 3) 组装 admin-cf（安装 admin-cf 依赖 + Vite 前端 + isomorphic-git CF bundle + 复制产物/函数）
run("node scripts/assemble-admin-dist-cf.mjs", { BUILD_ADMIN_CF: "1" });

// 4) 守卫：CF 布局产物必须存在（对齐 deploy-cf.mjs 的 build-info 校验），防止资产根错位部署
const siteRoot = existsSync(resolve(ROOT, "dist/client")) ? "dist/client" : "dist";
if (!existsSync(resolve(ROOT, siteRoot, "build-info.json"))) {
	console.error(
		`[deploy-workers] 未找到 ${siteRoot}/build-info.json：CF 布局构建失败或未执行。\n` +
			"  请检查上面 CF_WORKERS=1 pnpm build 的日志。",
	);
	process.exit(1);
}

// 4b) 防 API 源码外泄：wrangler 4.147 的 assets schema 不支持 exclude（实测 config-schema.json），
// 改为往 <assets directory>/.assetsignore 追加 Pages 专用产物（wrangler 上传/本地 dev 均忽略该文件）。
// functions/ 一旦作为静态文件上传，/functions/_shared/git-cf.js 等 API 源码对公网可读。
// 注意：_headers **不**忽略——wrangler 4.147 识别静态资产目录下的 _headers 文件（实测
// “Parsed N valid header rules”），assemble 生成的缓存/安全头靠它生效；_routes.json 无
// 对应函数运行时，忽略。
{
	const ignoreFile = resolve(ROOT, siteRoot, ".assetsignore");
	let content = "";
	try {
		content = readFileSync(ignoreFile, "utf8");
	} catch {
		content = ""; // CF adapter 未生成时兜底自建
	}
	const lines = content.split(/\r?\n/);
	const extra = ["functions/", "_routes.json"].filter((p) => !lines.includes(p));
	if (extra.length > 0) {
		const needNewline = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
		appendFileSync(ignoreFile, needNewline + extra.join("\n") + "\n");
		log(`已追加 .assetsignore 忽略项：${extra.join(", ")}`);
	}
}

// 4c) 清掉陈旧的 wrangler 重定向态：.wrangler/deploy/config.json 是 wrangler（pages dev 等）
// 留下的「用某 configPath 替代仓库根配置」状态（2026-11 实测：它会劫持 wrangler dev/deploy，
// 把部署指向 dist/client/wrangler.json 这类旧产物配置）。仅当它指向「非仓库根 wrangler.jsonc」
// 时删除，保证本次部署一定读仓库根 wrangler.jsonc。
{
	const redirect = resolve(ROOT, ".wrangler", "deploy", "config.json");
	let raw = "";
	try {
		raw = readFileSync(redirect, "utf8");
	} catch {
		raw = "";
	}
	const m = raw.match(/"configPath"\s*:\s*"([^"]+)"/);
	if (m) {
		// configPath 相对 .wrangler/deploy/ 解析
		const targetAbs = resolve(dirname(redirect), m[1].split("\\").join("/"));
		if (targetAbs.toLowerCase() !== resolve(ROOT, "wrangler.jsonc").toLowerCase()) {
			const { rmSync } = await import("node:fs");
			rmSync(redirect, { force: true });
			log(`已删除陈旧重定向 .wrangler/deploy/config.json（原指向 ${m[1]}），部署将使用仓库根 wrangler.jsonc`);
		}
	}
}

// 5) 部署（wrangler 读仓库根 wrangler.jsonc：main 代码 + 静态资产 + KV 绑定一起上）
run("pnpm exec wrangler deploy");
log(`完成：${siteRoot}（含 Worker 入口 + Pages 兼容函数 + KV 绑定）已部署。`);
log("  后台地址：https://<worker>.<account-subdomain>.workers.dev/admin/");
log("  验证：CF_ORIGIN=<该地址> pnpm verify-deploy-cf");
