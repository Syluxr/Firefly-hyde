/**
 * 组装 admin 管理后台（Cloudflare 变体）到主博客 dist 目录
 *
 * 对应 EdgeOne 版 scripts/assemble-admin-dist.mjs 的 CF 改写：
 *   1. 构建 admin-cf 前端（Vite）→ admin-cf/dist/
 *   2. 打包 isomorphic-git CF vendor bundle（写链路依赖，缺失早失败）
 *   3. 复制 admin-cf 产物到 <siteRoot>/admin/（siteRoot = CF_WORKERS 时 dist/client，否则 dist）
 *   4. 生成 <siteRoot>/_headers（CF Pages 缓存头，替代 edgeone.json 的 /assets/* immutable）
 *
 * 与 EdgeOne 版的关键差异：
 *   - 不拍平函数/中间件到 dist 根级：CF Pages Functions 经 wrangler 的 functions 目录
 *     单独部署（`npx wrangler pages deploy <siteRoot> --functions admin-cf/functions`）
 *   - 开关为 BUILD_ADMIN_CF（与 EdgeOne 的 BUILD_ADMIN 互不干扰）
 *
 * 使用方式：
 *   CF_WORKERS=1 BUILD_ADMIN_CF=1 pnpm build && CF_WORKERS=1 node scripts/assemble-admin-dist-cf.mjs
 */

import { cp, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const ADMIN_CF_DIR = resolve(ROOT, "admin-cf");
const ADMIN_CF_DIST = resolve(ADMIN_CF_DIR, "dist");

function log(msg) {
	console.log(`[assemble-admin-cf] ${msg}`);
}

// CF_WORKERS 时 Astro CF adapter 输出 dist/client（见 scripts/site-root.ts）
function siteRoot() {
	return existsSync(resolve(ROOT, "dist/client")) ? resolve(ROOT, "dist/client") : resolve(ROOT, "dist");
}

async function main() {
	if (!existsSync(ADMIN_CF_DIR)) {
		log("admin-cf 目录不存在，跳过组装");
		return;
	}
	if (process.env.BUILD_ADMIN_CF !== "1") {
		log("未设置 BUILD_ADMIN_CF=1，跳过 CF 版 admin 构建");
		return;
	}

	log("开始组装 admin-cf（Cloudflare 变体）...");

	// 1. 安装 admin-cf 依赖（含 devDependencies：构建需 TS 类型定义与 Vite）
	log("安装 admin-cf 依赖...");
	execSync("pnpm install", {
		cwd: ADMIN_CF_DIR,
		stdio: "inherit",
		env: { ...process.env, NODE_ENV: "development" },
	});

	// 2. 构建前端
	log("构建 admin-cf 前端...");
	execSync("pnpm build:vite", { cwd: ADMIN_CF_DIR, stdio: "inherit" });

	// 3. 打包 isomorphic-git CF vendor bundle（写链路依赖；缺失通常是漏跑 bundle 步骤，
	//    早失败避免部署后运行时才炸——与 EdgeOne 版 assemble-admin-dist.mjs 的守卫一致）
	const VENDOR_BUNDLE = resolve(
		ADMIN_CF_DIR,
		"functions/_shared/vendor/isomorphic-git-cf.bundle.js",
	);
	if (!existsSync(VENDOR_BUNDLE)) {
		execSync("pnpm bundle:git-cf", { cwd: ADMIN_CF_DIR, stdio: "inherit" });
	}
	if (!existsSync(VENDOR_BUNDLE)) {
		throw new Error(
			`未找到 isomorphic-git CF 打包产物：${VENDOR_BUNDLE}\n请先执行 pnpm bundle:git-cf（或在 admin-cf 下 pnpm build）`,
		);
	}

	// 4. 复制 admin 前端到 <siteRoot>/admin/
	const out = resolve(siteRoot(), "admin");
	await mkdir(dirname(out), { recursive: true });
	if (existsSync(out)) {
		const { rm } = await import("node:fs/promises");
		await rm(out, { recursive: true, force: true });
	}
	if (!existsSync(ADMIN_CF_DIST)) {
		throw new Error(`admin-cf 构建产物不存在：${ADMIN_CF_DIST}`);
	}
	await cp(ADMIN_CF_DIST, out, { recursive: true });
	log(`已复制 admin-cf 前端：${ADMIN_CF_DIST} → ${out}`);

	// 5. 生成 _headers（CF Pages 缓存头约定文件，随输出目录一起上传）
	const headersFile = resolve(siteRoot(), "_headers");
	const headersContent =
		"/assets/*\n" +
		"  Cache-Control: public, max-age=31536000, immutable\n" +
		"/admin/assets/*\n" +
		"  Cache-Control: public, max-age=31536000, immutable\n";
	await writeFile(headersFile, headersContent, "utf8");
	log(`已生成 ${headersFile}`);

	log("✅ admin-cf（Cloudflare 变体）组装完成！");
	log("   下一步：npx wrangler pages deploy <siteRoot> --functions admin-cf/functions --project-name <CF_PAGES_PROJECT>");
}

main().catch((err) => {
	console.error("[assemble-admin-cf] 失败：", err);
	process.exitCode = 1;
});
