/**
 * P1 Spike：在本地 fixture 仓库上验证 git-cf.js 的核心写链路（无需 CNB 账号）
 *
 * 验证范围（git-cf.js 的新逻辑，本地可测部分）：
 *   1. 内存 FsClient（memory-fs-client.js）+ isomorphic-git plumbing 协同
 *   2. 门面 read（HEAD 对象库逐层 readTree + readBlob）
 *   3. 增量写树：新增（含 CJK 嵌套路径）/ 修改 / 删除 / 未动 CJK 文件回归
 *   4. writeBlob → writeTree（自底向上 + 子目录新 oid 传播）→ writeCommit → writeRef
 *   5. 连续两次 commit 的父子关系
 *
 * 不在本地覆盖（留 P5 实机验证）：git.clone（noCheckout shallow）与 git.push
 *   —— isomorphic-git 1.38 的 remote 管理器仅支持 http/https（本地路径无法作为 remote），
 *   两者为 EdgeOne 版已验证的库标准路径（CF 侧仅换 http/web fetch 传输层）。
 *
 * 方法：fixture 仓库的 .git 对象库（系统 git 产生）注入内存 fs，
 * 直接调用生产代码 applyChangesAndCommit（与 commitAndPush 同一事务核心）。
 *
 * 前置：已运行 scripts/bundle-isomorphic-git-cf.mjs（生成 vendor bundle）
 * 运行：node scripts/spike-git-cf.mjs   （成功退出码 0；失败退出码 1）
 */

import { execSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../functions/_shared/vendor/isomorphic-git-cf.bundle.js";
import { createMemoryFsClient } from "../functions/_shared/memory-fs-client.js";
import { applyChangesAndCommit } from "../functions/_shared/git-cf.js";

function sh(cmd, cwd) {
	execSync(cmd, { cwd, stdio: "inherit" });
}
function expect(cond, msg) {
	if (!cond) throw new Error(`断言失败：${msg}`);
	console.log(`  ✓ ${msg}`);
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
	const work = await mkdtemp(join(tmpdir(), "firefly-gitcf-spike-"));
	const repo = join(work, "fixture");

	// ---------- 1) fixture：2 个提交（含 CJK 嵌套路径与待删文件） ----------
	await mkdir(repo, { recursive: true });
	sh(`git init -b main ${repo}`);
	sh("git config user.name spike", repo);
	sh("git config user.email spike@example.com", repo);
	await mkdir(join(repo, "src/content/posts"), { recursive: true });
	await mkdir(join(repo, "src/config/settings"), { recursive: true });
	await writeFile(join(repo, "README.md"), "# fixture\n");
	await writeFile(join(repo, "src/content/posts/快速开始.md"), "---\ntitle: 快速开始\n---\n正文一\n");
	await writeFile(join(repo, "src/config/settings/site.json"), JSON.stringify({ site: { title: "T1" } }, null, "\t"));
	await writeFile(join(repo, "delete-me.txt"), "to be deleted\n");
	sh("git add -A && git commit -m \"c1: initial\"", repo);
	await writeFile(join(repo, "README.md"), "# fixture\n\nsecond\n");
	sh("git add -A && git commit -m \"c2: modify readme\"", repo);

	// ---------- 2) 把 fixture 的 .git 对象库注入内存 fs ----------
	const fs = createMemoryFsClient();
	const gitdir = join(repo, ".git");
	const dotGitFiles = await walk(gitdir);
	for (const f of dotGitFiles) {
		const rel = f.slice(gitdir.length + 1).split("\\").join("/");
		await fs.writeFile(`/.git/${rel}`, await readFile(f));
	}
	console.log(`[spike] 注入 ${dotGitFiles.length} 个 .git 文件到内存 fs`);

	// ---------- 2b) memory-fs-client 根目录 readdir 回归 ----------
	const rootEntries = await fs.readdir("/");
	expect(rootEntries.includes(".git"), 'memory-fs-client: readdir("/") 能列出根目录下的 .git');

	const dir = "/";
	const branchRef = "refs/heads/main";
	const headOid = await git.resolveRef({ fs, dir, ref: branchRef });
	const headCommit = await git.readCommit({ fs, dir, oid: headOid });
	// isomorphic-git 1.38 的 readCommit 返回 { oid, commit, payload }；tree 在 .commit.tree
	const headTree = headCommit.commit.tree;

	// 1.38 的 readTree 只返回该 tree 的直接子级（无 depth 参数）：递归收集全树
	async function walkTree(oid, prefix = "") {
		const res = await git.readTree({ fs, dir, oid });
		const out = [];
		for (const e of res.tree ?? []) {
			const p = prefix ? `${prefix}/${e.path}` : e.path;
			out.push({ path: p, oid: e.oid, type: e.type, mode: e.mode });
			if (e.type === "tree") out.push(...(await walkTree(e.oid, p)));
		}
		return out;
	}

	// ---------- 3) 写事务 1：read + 修改 + 新增（CJK 嵌套）+ 深度修改 + 删除 ----------
	console.log("\n[spike] 写事务 1：read + 修改 + 新增（CJK 嵌套）+ 深度修改 + 删除");
	const t0 = Date.now();
	const r1 = await applyChangesAndCommit({
		fs,
		dir,
		branchRef,
		headOid,
		headTree,
		commitMessage: "spike: 变更验证",
		mutate: async (r) => {
			const readme = await r.read("README.md");
			expect(typeof readme === "string" && readme.includes("second"), "门面 read 回读 HEAD 内容（c2 状态）");
			const quick = await r.read("src/content/posts/快速开始.md");
			expect(quick === "---\ntitle: 快速开始\n---\n正文一\n", "门面 read CJK 路径文件");

			r.write("README.md", readme + "modified-by-spike\n");
			r.write("src/content/posts/新建文章.md", "---\ntitle: 新文章\n---\n正文\n");
			r.write("src/config/settings/site.json", JSON.stringify({ site: { title: "T2" } }, null, "\t"));
			r.delete("delete-me.txt");
			// 未动文件回归：读取但不修改
			await r.read("src/content/posts/快速开始.md");
		},
		author: { name: "Firefly Admin", email: "admin@firefly.local" },
	});
	const ms1 = Date.now() - t0;
	console.log(`  新 commit ${r1.commitOid.slice(0, 12)}（${ms1}ms，本地对象库）`);

	// ---------- 4) plumbing 验证落库结果 ----------
	console.log("\n[spike] plumbing 验证：");
	expect(await git.resolveRef({ fs, dir, ref: branchRef }) === r1.commitOid, "writeRef：分支已指向新 commit");
	const newCommit = await git.readCommit({ fs, dir, oid: r1.commitOid });
	expect(newCommit.commit.parent[0] === headOid, "新 commit 的 parent = 原 HEAD");
	expect(newCommit.commit.tree === r1.newTreeOid, "新 commit 的 tree = 增量写树结果");

	// 递归收集全树（readTree 只给直接子级）
	const allNew = await walkTree(r1.newTreeOid);
	const allOld = await walkTree(headTree);
	const names = allNew.map((e) => e.path);
	expect(names.includes("README.md"), "树含 README.md");
	expect(names.includes("src/content/posts/新建文章.md"), "树含新增 CJK 文件");
	expect(names.includes("src/content/posts/快速开始.md"), "未动 CJK 文件仍在（无全树丢失回归）");
	expect(names.includes("src/config/settings/site.json"), "深度目录文件仍在");
	expect(!names.includes("delete-me.txt"), "delete-me.txt 已从树中删除");

	const newQuick = allNew.find((e) => e.path === "src/content/posts/快速开始.md");
	const oldQuick = allOld.find((e) => e.path === "src/content/posts/快速开始.md");
	expect(newQuick.oid === oldQuick.oid, "未动文件的 blob oid 未变（增量树正确复用旧对象）");

	// 深层目录的 tree 也应在 newRootOid 的父树链上被重建（回归：全树丢失 bug）
	expect(allNew.find((e) => e.path === "README.md").oid !== allOld.find((e) => e.path === "README.md").oid, "README.md blob oid 已更新（修改生效）");

	const newSite = allNew.find((e) => e.path === "src/config/settings/site.json");
	const siteRes = await git.readBlob({ fs, dir, oid: newSite.oid });
	const siteContent = new TextDecoder().decode(siteRes.blob);
	expect(siteContent.includes('"T2"'), "修改后的 blob 内容正确");

	// ---------- 5) 写事务 2：新建多层嵌套新目录（回归：曾抛 目录不存在） ----------
	console.log("\n[spike] 写事务 2：新建多层嵌套新目录（src/content/posts/2026/旅行/游记.md）");
	const r2 = await applyChangesAndCommit({
		fs,
		dir,
		branchRef,
		headOid: r1.commitOid,
		headTree: r1.newTreeOid,
		commitMessage: "spike: 新建多层嵌套目录文章",
		mutate: async (r) => {
			r.write("README.md", (await r.read("README.md")) + "second-spike\n");
			r.write("src/content/posts/2026/旅行/游记.md", "---\ntitle: 游记\n---\n出发！\n");
		},
		author: { name: "Firefly Admin", email: "admin@firefly.local" },
	});
	const c2 = await git.readCommit({ fs, dir, oid: r2.commitOid });
	expect(c2.commit.parent[0] === r1.commitOid, "第二次提交的 parent = 第一次提交（ref 链正确）");
	const allAfterR2 = await walkTree(r2.newTreeOid);
	const namesR2 = allAfterR2.map((e) => e.path);
	expect(namesR2.includes("src/content/posts/2026/旅行/游记.md"), "新建多层嵌套子目录文章已写入树");
	expect(namesR2.includes("src/content/posts/快速开始.md"), "原有同级文章未丢失");

	// ---------- 5b) 写事务 3：删除嵌套目录唯一文件 → 自动裁剪空目录 ----------
	console.log("\n[spike] 写事务 3：删除多层嵌套目录唯一文件（自动裁剪空目录）");
	const r3 = await applyChangesAndCommit({
		fs,
		dir,
		branchRef,
		headOid: r2.commitOid,
		headTree: r2.newTreeOid,
		commitMessage: "spike: 删除嵌套目录文章并裁剪空目录",
		mutate: async (r) => {
			const content = await r.read("src/content/posts/2026/旅行/游记.md");
			expect(content?.includes("出发！"), "门面 read 可读新建多层目录文章");
			r.delete("src/content/posts/2026/旅行/游记.md");
		},
		author: { name: "Firefly Admin", email: "admin@firefly.local" },
	});
	const allAfterR3 = await walkTree(r3.newTreeOid);
	const namesR3 = allAfterR3.map((e) => e.path);
	expect(!namesR3.includes("src/content/posts/2026/旅行/游记.md"), "嵌套文章已删除");
	expect(!namesR3.includes("src/content/posts/2026/旅行"), "空叶子目录 2026/旅行 已裁剪");
	expect(!namesR3.includes("src/content/posts/2026"), "空父目录 2026 已级联裁剪");
	expect(namesR3.includes("src/content/posts/快速开始.md"), "同级有效文章仍完整保留");

	// ---------- 6) 说明：oid 一致性 ----------
	console.log("\n[spike] oid 一致性：git 对象 oid = SHA1(内容)，plumbing 写出的 commit/tree/blob oid 由哈希天然保证正确；");
	console.log("  clone(noCheckout) 与 push（http 网络路径）为 isomorphic-git 库标准流程，留 P5 实机验证。");

	console.log(`\n[spike] 全部通过。写事务 1 耗时 ${ms1}ms（本地对象库；CNB 线上另加 shallow 拉取/推送网络时间）`);
	await rm(work, { recursive: true, force: true });
}

main().catch((err) => {
	console.error("[spike] 失败：", err.message || err);
	console.error(err.stack);
	process.exitCode = 1;
});
