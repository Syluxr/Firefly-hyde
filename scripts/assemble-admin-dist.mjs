/**
 * 组装统一管理后台 admin/ 到 EdgeOne Pages 产物目录 dist/
 *
 * 从唯一后台源码 admin/ 打包为 EdgeOne Pages 目录约定：
 *   1. 构建 admin 前端（Vite）→ dist/admin/
 *   2. 打包统一 isomorphic-git bundle → admin/functions/_shared/vendor/isomorphic-git.bundle.js
 *   3. 按运行时约束自动拆分 admin/functions/api/**：
 *      - 零本地 import 的单文件路由（22 个 KV 路由）→ dist/edge-functions/api/**
 *      - 引用 _shared/ 的云函数路由（10 个 git / auth / build 路由）→ dist/cloud-functions/api/**
 *        （同时将 CF catch-all 语法 [[...path]].js 改名为 EdgeOne 语法 [[path]].js）
 *      - admin/functions/_shared/** → dist/cloud-functions/_shared/**
 *   4. 复制 admin/edgeone/middleware.js、admin/edgeone/edgeone.json 到 dist/ 根级
 *   5. 生成 dist/package.json（EdgeOne CLI 要求 type: "module"）
 *
 * 使用方式：
 * - 在根目录 package.json 的 build 脚本末尾调用（仅 BUILD_ADMIN=1 时生效）
 */

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, sep } from "node:path";
import { execSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const ADMIN_DIR = resolve(ROOT, "admin");
const DIST = resolve(ROOT, "dist");
const ADMIN_DIST = resolve(ADMIN_DIR, "dist");

function log(msg) {
	console.log(`[assemble-admin] ${msg}`);
}

async function listJsFiles(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) await listJsFiles(full, out);
		else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
	}
	return out;
}

function toPosixRel(base, full) {
	return full.slice(base.length + 1).split(sep).join("/");
}

/**
 * 将统一的 admin/functions/ 拆分为 EdgeOne Pages 的 edge-functions + cloud-functions 布局。
 * 导出供自动化校验脚本复测（不依赖完整 astro build）。
 */
export async function splitFunctionsForEdgeOne(funcsDir, outRoot) {
	const apiDir = resolve(funcsDir, "api");
	const sharedDir = resolve(funcsDir, "_shared");
	const edgeOut = resolve(outRoot, "edge-functions");
	const cloudOut = resolve(outRoot, "cloud-functions");

	await rm(edgeOut, { recursive: true, force: true });
	await rm(cloudOut, { recursive: true, force: true });

	const apiFiles = await listJsFiles(apiDir);
	let edgeCount = 0;
	let cloudCount = 0;

	for (const src of apiFiles) {
		const rel = toPosixRel(apiDir, src); // 如 "posts/[[...path]].js"
		const content = await readFile(src, "utf8");
		// EdgeOne Edge Functions 严禁本地 import（会 545），故凡引用本地模块的一律归入 cloud-functions
		const hasLocalImport = /\bfrom\s+["']\.\.?\//.test(content);

		if (hasLocalImport) {
			// EdgeOne catch-all 路由语法为 [[param]].js（Cloudflare 为 [[...param]].js）
			const edgeOneRel = rel.replace(/\[\[\.\.\.([^\]]+)\]\]/g, "[[$1]]");
			const dst = resolve(cloudOut, "api", edgeOneRel);
			await mkdir(dirname(dst), { recursive: true });
			await cp(src, dst);
			cloudCount++;
		} else {
			const dst = resolve(edgeOut, "api", rel);
			await mkdir(dirname(dst), { recursive: true });
			await cp(src, dst);
			edgeCount++;
		}
	}

	if (existsSync(sharedDir)) {
		await cp(sharedDir, resolve(cloudOut, "_shared"), { recursive: true });
	}

	return { edgeCount, cloudCount };
}

async function main() {
	if (!existsSync(ADMIN_DIR)) {
		log("admin 目录不存在，跳过组装");
		return;
	}

	if (process.env.BUILD_ADMIN !== "1") {
		log("未设置 BUILD_ADMIN=1，跳过 EdgeOne admin 组装");
		return;
	}

	log("开始组装统一管理后台 admin（EdgeOne Pages 目标）...");

	// 1. 安装 admin 依赖（包含 devDependencies：TS 与 Vite）
	log("安装 admin 依赖...");
	execSync("pnpm install", {
		cwd: ADMIN_DIR,
		stdio: "inherit",
		env: { ...process.env, NODE_ENV: "development" },
	});

	// 2. 构建 admin 前端
	log("构建 admin 前端...");
	execSync("pnpm build:vite", { cwd: ADMIN_DIR, stdio: "inherit" });

	// 3. 打包统一 isomorphic-git bundle
	log("打包 isomorphic-git...");
	execSync("pnpm bundle:git", { cwd: ADMIN_DIR, stdio: "inherit" });

	// 4. 复制 admin 前端产物到 dist/admin/
	const adminOut = resolve(DIST, "admin");
	await rm(adminOut, { recursive: true, force: true });
	await mkdir(adminOut, { recursive: true });
	if (!existsSync(ADMIN_DIST)) {
		throw new Error(`admin 构建产物不存在：${ADMIN_DIST}`);
	}
	await cp(ADMIN_DIST, adminOut, { recursive: true });
	log(`已复制 admin 前端：${ADMIN_DIST} → ${adminOut}`);

	// 5. 拆分统一 functions/ → dist/edge-functions/ + dist/cloud-functions/
	const funcsSrc = resolve(ADMIN_DIR, "functions");
	if (!existsSync(funcsSrc)) {
		throw new Error(`未找到统一函数目录：${funcsSrc}`);
	}
	const { edgeCount, cloudCount } = await splitFunctionsForEdgeOne(funcsSrc, DIST);
	log(`已装配函数：edge-functions ${edgeCount} 个 + cloud-functions ${cloudCount} 个（含 _shared）`);

	// 6. 复制 EdgeOne 平台薄配置（middleware.js + edgeone.json）
	const eoMiddleware = resolve(ADMIN_DIR, "edgeone", "middleware.js");
	if (existsSync(eoMiddleware)) {
		await cp(eoMiddleware, resolve(DIST, "middleware.js"));
		log("已复制 middleware.js");
	}
	const eoConfig = resolve(ADMIN_DIR, "edgeone", "edgeone.json");
	if (existsSync(eoConfig)) {
		await cp(eoConfig, resolve(DIST, "edgeone.json"));
		log("已复制 edgeone.json");
	}

	// 7. 生成根级 package.json（EdgeOne CLI 要求）
	const adminPkg = JSON.parse(await readFile(resolve(ADMIN_DIR, "package.json"), "utf8"));
	const deployPkg = {
		name: adminPkg.name || "firefly-admin",
		private: true,
		version: adminPkg.version || "0.1.0",
		type: "module",
	};
	await writeFile(
		resolve(DIST, "package.json"),
		`${JSON.stringify(deployPkg, null, "\t")}\n`,
		"utf8",
	);
	log("已生成 dist/package.json");

	log("✅ EdgeOne admin 管理后台组装完成！");
}

if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
	main().catch((err) => {
		console.error("[assemble-admin] 失败：", err);
		process.exitCode = 1;
	});
}
