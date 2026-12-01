/**
 * 生成 Cloudflare Workers 路由表（admin/worker/routes.generated.js）并校验 functions/ 合法性。
 *
 * 扫描 admin/functions/api/** 全部路由文件，产出紧凑的 segs 描述表供 worker/entry.js 消费：
 *   ["s", "posts"]     静态段，字面匹配
 *   ["p", "name"]      动态段 [name]（值由 entry.js 解码后写入 params）
 *   ["c", "path", 1]   catch-all [[...path]] 可选（0+ 段；值 = 未解码段原始数组）
 *   ["c", "path", 0]   catch-all [...path] 必选（1+ 段）
 * 已按 specificity 升序排序：匹配时首个命中即最具体路由。
 *
 * 守卫：校验 functions/** 中无 node:* 内置依赖（保证 Cloudflare Workers 与 EdgeOne 两端通用）。
 *
 * 用法（仓库根或 admin/ 下均可）：node admin/scripts/gen-routes.mjs
 */

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, sep } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ADMIN = resolve(__dirname, "..");
const FUNCS = resolve(ADMIN, "functions");

function log(msg) {
	console.log(`[gen-routes] ${msg}`);
}

async function listFilesRecursive(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) await listFilesRecursive(full, out);
		else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
	}
	return out;
}

function toPosixRel(base, full) {
	return full.slice(base.length + 1).split(sep).join("/");
}

function specificityOf(segs) {
	let score = 0;
	for (const s of segs) {
		if (s[0] === "p") score += 1;
		else if (s[0] === "c") score += 2;
	}
	return score;
}

async function main() {
	const apiDir = resolve(FUNCS, "api");
	const files = await listFilesRecursive(apiDir);
	const routes = [];

	// 守卫：禁止在 functions/api/** 出现 node:* 内置依赖（CF Workers 不可用）
	for (const full of files) {
		const rel = toPosixRel(apiDir, full);
		const src = await readFile(full, "utf8");
		if (/from\s+["']node:/.test(src)) {
			throw new Error(`校验失败：functions/api/${rel} 含有 node: 内置依赖，CF Workers 运行时将崩溃`);
		}
		const base = rel.slice(0, -3);
		const parts = base.split("/").filter(Boolean);
		const segs = [["s", "api"]];
		for (const part of parts) {
			const optCatch = part.match(/^\[\[\.\.\.(.+)\]\]$/);
			const reqCatch = part.match(/^\[\.\.\.(.+)\]$/);
			const param = part.match(/^\[(.+)\]$/);
			if (optCatch) segs.push(["c", optCatch[1], 1]);
			else if (reqCatch) segs.push(["c", reqCatch[1], 0]);
			else if (param) segs.push(["p", param[1]]);
			else if (part !== "index") segs.push(["s", part]);
		}
		routes.push({ rel, segs, score: specificityOf(segs) });
	}

	routes.sort(
		(a, b) =>
			a.score - b.score ||
			a.segs.length - b.segs.length ||
			a.rel.localeCompare(b.rel),
	);

	const header = [
		"/**",
		" * Worker 路由表——由 admin/scripts/gen-routes.mjs 生成，勿手工编辑。",
		" *",
		" * 消费方：admin/worker/entry.js（命名空间 import 全部 functions/api/** 路由文件 + segs 描述表）。",
		" * segs 项记号：",
		' *   ["s", "posts"]      静态段，字面匹配',
		' *   ["p", "name"]       动态段 [name]（值由 entry.js 解码后写入 params）',
		' *   ["c", "path", 1]   catch-all [[...path]] 可选（0+ 段；值 = 未解码段原始数组）',
		' *   ["c", "path", 0]   catch-all [...path] 必选（1+ 段）',
		" * 已按 specificity 升序排序：匹配时首个命中即最具体路由。",
		" */",
		"",
	];

	const imports = [];
	const entries = [];
	routes.forEach((r, i) => {
		const baseNoExt = r.rel.slice(0, -3);
		imports.push(`import * as m${i} from "../functions/api/${baseNoExt}.js";`);
		entries.push(`\t{ segs: ${JSON.stringify(r.segs)}, mod: m${i} }, // ${r.rel}`);
	});

	const body = [
		...header,
		...imports,
		"",
		"export const apiRoutes = [",
		...entries,
		"];",
		"",
	].join("\n");

	const dst = resolve(ADMIN, "worker", "routes.generated.js");
	await mkdir(dirname(dst), { recursive: true });
	await writeFile(dst, body, "utf8");
	log(`完成：${routes.length} 条路由 → ${dst}`);
}

main().catch((err) => {
	console.error("[gen-routes] 失败：", err);
	process.exitCode = 1;
});
