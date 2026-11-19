/**
 * 前端单向同步：admin/src（EdgeOne 变体，事实源）→ admin-cf/src（CF 变体）
 *
 * 目的：admin-cf 的前端是 admin/ 前端的副本（平台无关代码），本脚本防止两份漂移。
 * 同步范围：src/ 全量镜像 + index.html。
 * 不触碰：functions/、scripts/、package.json、vite.config.ts、tsconfig*、.env.example 等
 *        admin-cf 平台专属文件（各自独立维护）。
 *
 * 用法（在 admin-cf/ 下）：
 *   node scripts/sync-from-edgeone.mjs           # 镜像同步（新增/覆盖/删除多余文件）
 *   node scripts/sync-from-edgeone.mjs --check  # 只报告差异，不写盘；有差异时退出码 1（CI 门禁）
 */

import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, readdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, relative } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ADMIN_CF = resolve(__dirname, "..");
const REPO_ROOT = resolve(ADMIN_CF, "..");
const ADMIN = resolve(REPO_ROOT, "admin");

const CHECK = process.argv.includes("--check");

function log(msg) {
	console.log(`[sync-from-edgeone] ${msg}`);
}

async function hashFile(path) {
	const buf = await readFile(path);
	return createHash("sha256").update(buf).digest("hex");
}

async function walk(dir, out = []) {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) await walk(full, out);
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

async function main() {
	const added = [];
	const updated = [];
	const removed = [];

	// ---------- 1) src/ 目录镜像 ----------
	const srcRoot = join(ADMIN, "src");
	const dstRoot = join(ADMIN_CF, "src");
	const srcFiles = await walk(srcRoot);
	const dstFiles = await walk(dstRoot).catch(() => []);

	for (const srcFile of srcFiles) {
		const rel = relative(srcRoot, srcFile);
		const dstPath = join(dstRoot, rel);
		const srcHash = await hashFile(srcFile);
		const dstExists = await stat(dstPath).then(() => true, () => false);
		if (!dstExists) {
			added.push(rel);
			if (!CHECK) {
				await mkdir(dirname(dstPath), { recursive: true });
				await cp(srcFile, dstPath);
			}
		} else if ((await hashFile(dstPath)) !== srcHash) {
			updated.push(rel);
			if (!CHECK) await cp(srcFile, dstPath);
		}
	}
	// 镜像语义：dst 中多出的文件删除（--check 只报告）
	for (const dstFile of dstFiles) {
		const rel = relative(dstRoot, dstFile);
		const srcExists = await stat(join(srcRoot, rel)).then(() => true, () => false);
		if (!srcExists) {
			removed.push(rel);
			if (!CHECK) await rm(dstFile, { force: true });
		}
	}

	// ---------- 2) index.html 单文件 ----------
	const htmlSrc = join(ADMIN, "index.html");
	const htmlDst = join(ADMIN_CF, "index.html");
	const htmlDstExists = await stat(htmlDst).then(() => true, () => false);
	if (!htmlDstExists) {
		added.push("index.html");
		if (!CHECK) await cp(htmlSrc, htmlDst);
	} else if ((await hashFile(htmlDst)) !== (await hashFile(htmlSrc))) {
		updated.push("index.html");
		if (!CHECK) await cp(htmlSrc, htmlDst);
	}

	// ---------- 报告 ----------
	const diff = added.length + updated.length + removed.length;
	log(`新增 ${added.length}：${added.join(", ") || "（无）"}`);
	log(`更新 ${updated.length}：${updated.join(", ") || "（无）"}`);
	log(`删除 ${removed.length}：${removed.join(", ") || "（无）"}`);
	if (CHECK && diff > 0) {
		log("存在差异（--check 模式不写盘）");
		process.exitCode = 1;
	} else {
		log(CHECK ? "无差异" : "同步完成");
	}
}

main().catch((err) => {
	console.error("[sync-from-edgeone] 失败：", err);
	process.exitCode = 1;
});
