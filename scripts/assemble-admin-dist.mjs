/**
 * 组装统一管理后台 admin/ 到构建产物目录 dist/
 *
 * 支持两种目标模式：
 *   1. EdgeOne Pages / 边缘加速 OC 模式（BUILD_ADMIN=1 / BUILD_ADMIN=edgeone / --target=edgeone）：
 *      - 构建 admin 前端（Vite）→ dist/admin/
 *      - 打包 isomorphic-git bundle → admin/functions/_shared/vendor/isomorphic-git.bundle.js
 *      - 按运行时约束拆分 admin/functions/api/**：
 *          * 零本地 import 的单文件路由 → dist/edge-functions/api/**
 *          * 引用 _shared/ 的云函数路由 → dist/cloud-functions/api/**（将 [[...path]].js 转为 [[path]].js）
 *          * admin/functions/_shared/** → dist/cloud-functions/_shared/**
 *      - 复制 admin/edgeone/middleware.js → dist/middleware.js
 *      - 合并根 edgeone.json（headers/caches）与 admin/edgeone/edgeone.json（cloudFunctions）生成产物专用 dist/edgeone.json（不含 buildCommand）
 *      - 生成 dist/package.json（type: "module"）
 *
 *   2. 独立服务器模式（BUILD_ADMIN=server / --target=server）：
 *      - 构建 admin 前端（Vite）→ dist/admin/
 *      - 打包 isomorphic-git bundle（供服务器 admin/server.mjs 使用）
 *      - 清理 dist/ 下可能残留的 EdgeOne 函数文件，保持纯静态目录供 Nginx 托管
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
		const rel = toPosixRel(apiDir, src);
		const content = await readFile(src, "utf8");
		// EdgeOne Edge Functions 严禁本地 import（会 545），凡引用本地模块的一律归入 cloud-functions
		const hasLocalImport = /\bfrom\s+["']\.\.?\//.test(content);

		if (hasLocalImport) {
			// EdgeOne catch-all 路由语法为 [[param]].js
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

function resolveTarget() {
	const arg = process.argv.find((a) => a.startsWith("--target="));
	if (arg) {
		const val = arg.slice("--target=".length).trim().toLowerCase();
		if (val === "server" || val === "edgeone") return val;
	}
	const envVal = (process.env.BUILD_ADMIN || "").trim().toLowerCase();
	if (envVal === "1" || envVal === "true" || envVal === "edgeone") return "edgeone";
	if (envVal === "server") return "server";
	return null;
}

function runAdminBuild() {
	const hasModules = existsSync(resolve(ADMIN_DIR, "node_modules"));
	const skipInstall = process.env.SKIP_ADMIN_INSTALL === "1" && hasModules;

	if (!skipInstall) {
		log("安装 admin 依赖...");
		execSync("pnpm install", {
			cwd: ADMIN_DIR,
			stdio: "inherit",
			env: { ...process.env, NODE_ENV: "development" },
		});
	} else {
		log("已设置 SKIP_ADMIN_INSTALL=1 且存在 node_modules，跳过安装");
	}

	log("构建 admin 前端...");
	const localTsc = resolve(ADMIN_DIR, "node_modules", "typescript", "bin", "tsc");
	const localVite = resolve(ADMIN_DIR, "node_modules", "vite", "bin", "vite.js");
	if (existsSync(localTsc) && existsSync(localVite)) {
		execSync(`"${process.execPath}" "${localTsc}" -b`, { cwd: ADMIN_DIR, stdio: "inherit" });
		execSync(`"${process.execPath}" "${localVite}" build`, { cwd: ADMIN_DIR, stdio: "inherit" });
	} else {
		execSync("pnpm build:vite", { cwd: ADMIN_DIR, stdio: "inherit" });
	}

	log("打包 isomorphic-git...");
	execSync(`"${process.execPath}" scripts/bundle-isomorphic-git.mjs`, {
		cwd: ADMIN_DIR,
		stdio: "inherit",
	});
}

async function generateArtifactEdgeOneConfig() {
	const rootEoPath = resolve(ROOT, "edgeone.json");
	const adminEoPath = resolve(ADMIN_DIR, "edgeone", "edgeone.json");

	const rootCfg = existsSync(rootEoPath)
		? JSON.parse(await readFile(rootEoPath, "utf8"))
		: {};
	const adminCfg = existsSync(adminEoPath)
		? JSON.parse(await readFile(adminEoPath, "utf8"))
		: {};

	// 产物级 edgeone.json 严禁包含 buildCommand / outputDirectory / nodeVersion，
	// 否则 edgeone pages deploy ./dist 会误判为源码仓库并尝试再次执行 pnpm build。
	const merged = {
		$schema: rootCfg.$schema || adminCfg.$schema,
		...(adminCfg.cloudFunctions || rootCfg.cloudFunctions
			? { cloudFunctions: { ...(adminCfg.cloudFunctions || {}), ...(rootCfg.cloudFunctions || {}) } }
			: {}),
		...(rootCfg.headers ? { headers: rootCfg.headers } : adminCfg.headers ? { headers: adminCfg.headers } : {}),
		...(rootCfg.caches ? { caches: rootCfg.caches } : {}),
	};

	await writeFile(resolve(DIST, "edgeone.json"), `${JSON.stringify(merged, null, "\t")}\n`, "utf8");
	log("已生成产物专用 dist/edgeone.json（含 cloudFunctions + headers + caches，已剔除 buildCommand）");
}

async function main() {
	if (!existsSync(ADMIN_DIR)) {
		log("admin 目录不存在，跳过组装");
		return;
	}

	const target = resolveTarget();
	if (!target) {
		log("未设置 BUILD_ADMIN=1|edgeone|server，跳过 admin 组装");
		return;
	}

	log(`开始组装管理后台 admin（目标：${target === "edgeone" ? "EdgeOne Pages / OC" : "独立服务器"}）...`);

	runAdminBuild();

	// 复制 admin 前端产物到 dist/admin/
	const adminOut = resolve(DIST, "admin");
	await rm(adminOut, { recursive: true, force: true });
	await mkdir(adminOut, { recursive: true });
	if (!existsSync(ADMIN_DIST)) {
		throw new Error(`admin 构建产物不存在：${ADMIN_DIST}`);
	}
	await cp(ADMIN_DIST, adminOut, { recursive: true });
	log(`已复制 admin 前端：${ADMIN_DIST} → ${adminOut}`);

	if (target === "server") {
		// 独立服务器模式：清理可能残留的 EdgeOne 函数产物，保持 dist 纯静态
		for (const leftover of ["edge-functions", "cloud-functions", "middleware.js", "edgeone.json", "package.json"]) {
			await rm(resolve(DIST, leftover), { recursive: true, force: true });
		}
		log("✅ 独立服务器 admin 前端与 isomorphic-git bundle 组装完成！");
		return;
	}

	// EdgeOne 模式：拆分统一 functions/ → dist/edge-functions/ + dist/cloud-functions/
	const funcsSrc = resolve(ADMIN_DIR, "functions");
	if (!existsSync(funcsSrc)) {
		throw new Error(`未找到统一函数目录：${funcsSrc}`);
	}
	const { edgeCount, cloudCount } = await splitFunctionsForEdgeOne(funcsSrc, DIST);
	log(`已装配函数：edge-functions ${edgeCount} 个 + cloud-functions ${cloudCount} 个（含 _shared）`);

	// 复制 EdgeOne 中间件与合并产物级 edgeone.json
	const eoMiddleware = resolve(ADMIN_DIR, "edgeone", "middleware.js");
	if (existsSync(eoMiddleware)) {
		await cp(eoMiddleware, resolve(DIST, "middleware.js"));
		log("已复制 middleware.js");
	}
	await generateArtifactEdgeOneConfig();

	// 生成根级 package.json（EdgeOne CLI 要求）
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
