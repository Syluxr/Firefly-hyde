/**
 * 组装统一管理后台 admin/ 到 Cloudflare（Pages / Workers）产物目录
 *
 *   1. 构建 admin 前端（Vite）→ admin/dist/
 *   2. 打包统一 isomorphic-git vendor bundle → admin/functions/_shared/vendor/isomorphic-git.bundle.js
 *   3. 复制 admin 前端产物到 <siteRoot>/admin/（siteRoot = CF_WORKERS 时 dist/client，否则 dist）
 *   4. 生成 <siteRoot>/_headers（缓存头 + 安全头）与 <siteRoot>/_routes.json
 *   5. 复制 admin/functions/ → <siteRoot>/functions/（Pages Functions 目录约定；Workers 由 .assetsignore 排除）
 *
 * 开关：BUILD_ADMIN_CF=1（与 EdgeOne 的 BUILD_ADMIN=1 互不干扰）
 *
 * 使用方式：
 *   CF_WORKERS=1 pnpm build && BUILD_ADMIN_CF=1 node scripts/assemble-admin-dist-cf.mjs
 */

import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const ADMIN_DIR = resolve(ROOT, "admin");
const ADMIN_DIST = resolve(ADMIN_DIR, "dist");

function log(msg) {
	console.log(`[assemble-admin-cf] ${msg}`);
}

// CF_WORKERS 时 Astro CF adapter 输出 dist/client（见 scripts/site-root.ts）
function siteRoot() {
	return existsSync(resolve(ROOT, "dist/client")) ? resolve(ROOT, "dist/client") : resolve(ROOT, "dist");
}

async function main() {
	if (!existsSync(ADMIN_DIR)) {
		log("admin 目录不存在，跳过组装");
		return;
	}
	if (process.env.BUILD_ADMIN_CF !== "1") {
		log("未设置 BUILD_ADMIN_CF=1，跳过 Cloudflare admin 组装");
		return;
	}

	log("开始组装统一管理后台 admin（Cloudflare 目标）...");

	// 1. 安装 admin 依赖（含 devDependencies：构建需 TS 类型定义与 Vite）
	log("安装 admin 依赖...");
	execSync("pnpm install", {
		cwd: ADMIN_DIR,
		stdio: "inherit",
		env: { ...process.env, NODE_ENV: "development" },
	});

	// 2. 构建前端
	log("构建 admin 前端...");
	execSync("pnpm build:vite", { cwd: ADMIN_DIR, stdio: "inherit" });

	// 3. 打包统一 isomorphic-git vendor bundle（CNB / 自托管 git 写链路依赖）
	const VENDOR_BUNDLE = resolve(
		ADMIN_DIR,
		"functions/_shared/vendor/isomorphic-git.bundle.js",
	);
	if (!existsSync(VENDOR_BUNDLE)) {
		execSync("pnpm bundle:git", { cwd: ADMIN_DIR, stdio: "inherit" });
	}
	if (!existsSync(VENDOR_BUNDLE)) {
		throw new Error(
			`未找到 isomorphic-git 打包产物：${VENDOR_BUNDLE}\n请先执行 cd admin && pnpm bundle:git`,
		);
	}

	// 4. 复制 admin 前端到 <siteRoot>/admin/
	const out = resolve(siteRoot(), "admin");
	await mkdir(dirname(out), { recursive: true });
	await rm(out, { recursive: true, force: true });
	if (!existsSync(ADMIN_DIST)) {
		throw new Error(`admin 构建产物不存在：${ADMIN_DIST}`);
	}
	await cp(ADMIN_DIST, out, { recursive: true });
	log(`已复制 admin 前端：${ADMIN_DIST} → ${out}`);

	// 5. 生成 _headers（CF Pages / Workers Assets 缓存头 + 安全头）
	const headersFile = resolve(siteRoot(), "_headers");
	const headersContent = [
		"/*",
		"  X-Content-Type-Options: nosniff",
		"  X-Frame-Options: SAMEORIGIN",
		"  Referrer-Policy: strict-origin-when-cross-origin",
		"",
		"/assets/*",
		"  Cache-Control: public, max-age=31536000, immutable",
		"",
		"/admin/assets/*",
		"  Cache-Control: public, max-age=31536000, immutable",
		"",
		"/build-info.json",
		"  Cache-Control: no-store, max-age=0",
		"",
		"/api/*",
		"  Cache-Control: no-store",
		"",
	].join("\n");
	await writeFile(headersFile, headersContent, "utf8");
	log(`已生成 ${headersFile}`);

	// 6. 生成 _routes.json：只把 /api/* 交给 CF Pages Functions
	const routesFile = resolve(siteRoot(), "_routes.json");
	const routesContent = `${JSON.stringify(
		{ version: 1, include: ["/api/*"], exclude: [] },
		null,
		"\t",
	)}\n`;
	await writeFile(routesFile, routesContent, "utf8");
	log(`已生成 ${routesFile}`);

	// 7. 把 Functions 装配进输出目录（CF Pages 按目录约定识别 <siteRoot>/functions/）
	const funcsSrc = resolve(ADMIN_DIR, "functions");
	const funcsOut = resolve(siteRoot(), "functions");
	if (!existsSync(funcsSrc)) {
		throw new Error(`未找到 Functions 源目录：${funcsSrc}`);
	}
	await rm(funcsOut, { recursive: true, force: true });
	await cp(funcsSrc, funcsOut, { recursive: true });
	log(`已装配 Functions：${funcsSrc} → ${funcsOut}`);

	log("✅ Cloudflare admin 管理后台组装完成！");
	log("   下一步：pnpm deploy:cf（Pages）或 npx wrangler deploy（Workers）");
}

main().catch((err) => {
	console.error("[assemble-admin-cf] 失败：", err);
	process.exitCode = 1;
});
