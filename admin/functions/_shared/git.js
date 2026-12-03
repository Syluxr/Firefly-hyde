/**
 * Git 写操作 —— Cloudflare Pages / Workers 版
 *
 * 写通道按远程目标自动选择：
 *   1. GIT_REMOTE_URL 指向 github.com（快速通道，优先）：
 *      直接走 GitHub Git Data REST API（ref → commit → blob → tree → commit → update ref），
 *      不 clone 仓库、不在 Worker 内存解压 packfile/执行纯 JS zlib，单次写入仅需 ~1s、
 *      <5ms CPU 与几 MB 内存，避免大仓库或二进制图片上传触发 CF Workers 503（Error 1102 资源超限）。
 *   2. 默认 CNB 仓库 / 自托管 git / 本地 Spike：
 *      内存 FsClient（memory-fs-client.js，零依赖）+ isomorphic-git/http/web（fetch 传输）
 *      + shallow clone（noCheckout）+ 增量写树 + 最小 push。
 *
 * 依赖 isomorphic-git CF vendor bundle（scripts/bundle-isomorphic-git-cf.mjs 生成，
 * 含 isomorphic-git 主体 + http/web fetch 传输；零 Node 内置依赖，browser 可打包）。
 *
 * 对外签名与 EdgeOne 版一致：
 *   commitAndPush(env, commitMessage, mutate)
 *   writeRepoFile(repo, relPath, content)
 *   deleteRepoFile(repo, relPath)
 *   GitOpError
 * 唯一差别：mutate(repo) 的回调参数不是真实工作树目录，而是「仓库门面」：
 *   repo.read(relPath)  → 读仓库当前文件内容（内存 pending 优先，否则 HEAD 对象库/API 按需取；不存在返回 null）
 *   repo.write(relPath, content) / repo.delete(relPath) → 记录变更，commit 时统一落盘
 *
 * 依赖环境变量（与 EdgeOne 版相同）：
 *   CNB_TOKEN / CNB_USERNAME / CNB_REPO / CNB_BRANCH / GIT_AUTHOR_NAME / GIT_AUTHOR_EMAIL
 *   可选：GIT_REMOTE_URL（指向 github.com 时切到 GitHub Git Data API，CNB_TOKEN = GitHub PAT）
 */

import { git, http } from "./vendor/isomorphic-git.bundle.js";
import { createMemoryFsClient } from "./memory-fs-client.js";

const CNB_HOST = "https://cnb.cool";
const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_USER_AGENT = "firefly-hyde-admin-cf";
const GITHUB_TIMEOUT_MS = 20_000;

function normalizeRemoteUrl(raw) {
	const trimmed = (raw || "").trim();
	if (!trimmed) return "";
	// isomorphic-git/http/web 仅支持 http/https；若配置成 SSH 形态（git@github.com:owner/repo.git）自动转 HTTPS
	const sshGh = /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(trimmed);
	if (sshGh) return `https://github.com/${sshGh[1]}/${sshGh[2]}.git`;
	return trimmed;
}

function resolveConfig(env) {
	const token = (env.CNB_TOKEN || "").trim();
	const remoteUrl = normalizeRemoteUrl(env.GIT_REMOTE_URL); // 可选覆盖：GitHub / 本地 Spike / 自托管 git
	const username =
		(env.CNB_USERNAME || "").trim() ||
		(remoteUrl && /github\.com/i.test(remoteUrl) ? "x-access-token" : "");
	const repo = (env.CNB_REPO || "").trim();
	if ((!token || !username) && !remoteUrl) {
		throw new GitOpError(500, "服务器缺少 CNB_TOKEN / CNB_USERNAME 配置（或 GIT_REMOTE_URL）");
	}
	if (!repo && !remoteUrl) {
		throw new GitOpError(500, "服务器缺少 CNB_REPO 配置（或 GIT_REMOTE_URL）");
	}
	return {
		token,
		username,
		repo,
		remoteUrl,
		branch: (env.CNB_BRANCH || "").trim() || "main",
		authorName: (env.GIT_AUTHOR_NAME || "").trim() || "Firefly Admin",
		authorEmail: (env.GIT_AUTHOR_EMAIL || "").trim() || "admin@firefly.local",
	};
}

export class GitOpError extends Error {
	constructor(status, message) {
		super(message);
		this.name = "GitOpError";
		this.status = status;
	}
}

// ---------- 仓库门面（替代 EdgeOne 版的 /tmp 工作树） ----------
//
// read 基于 HEAD 对象库（plumbing 逐层 readTree + readBlob），不依赖 CNB HTTP API：
// 本地 Spike / 自托管 git（GIT_REMOTE_URL）路径同样可用。

function makeRepoFacade(ctx) {
	const { fs, dir, headTree, writes, deletes, directChildrenOf } = ctx;

	// 从根树按路径段定位目标文件的 blob oid（直接子级列表带缓存）
	async function blobAt(relPath) {
		let treeOid = headTree;
		const parts = String(relPath).split("/");
		for (let i = 0; i < parts.length; i++) {
			const entries = await directChildrenOf(treeOid);
			const hit = entries.find((e) => e.path === parts[i]);
			if (!hit) return null;
			if (i === parts.length - 1) {
				if (hit.type !== "blob") return null;
				// readBlob 返回 { blob }（blob 为 Buffer/Uint8Array）
				const res = await git.readBlob({ fs, dir, oid: hit.oid });
				const blob = res && typeof res === "object" && "blob" in res ? res.blob : res;
				return typeof blob === "string" ? blob : new TextDecoder().decode(blob);
			}
			if (hit.type !== "tree") return null;
			treeOid = hit.oid;
		}
		return null;
	}

	return {
		/** 读仓库当前文件内容（内存 pending 优先；不存在 / 待删 → null） */
		async read(relPath) {
			if (writes.has(relPath)) return writes.get(relPath);
			if (deletes.has(relPath)) return null;
			return await blobAt(relPath);
		},
		write(relPath, content) {
			writes.set(relPath, content);
			deletes.delete(relPath);
		},
		delete(relPath) {
			deletes.add(relPath);
			writes.delete(relPath);
		},
	};
}

/** 兼容 EdgeOne 调用点的两个助手（first arg 改为仓库门面） */
export function writeRepoFile(repo, relPath, content) {
	repo.write(relPath, content);
	return Promise.resolve();
}
export function deleteRepoFile(repo, relPath) {
	repo.delete(relPath);
	return Promise.resolve();
}

/**
 * 在内存仓库做一次「shallow 拉取（不 checkout）→ 变更回调 → 增量 commit → 最小 push」事务。
 * @param {Record<string,string|undefined>} env
 * @param {string} commitMessage 提交信息（中文），skipBuild 时调用方自行加 [skip build] 前缀
 * @param {(repo: object) => Promise<void>} mutate 变更回调（repo.read/write/delete）
 * @returns {Promise<{ commitOid: string, branch: string }>}
 */
/**
 * 核心写事务（不含网络 clone/push）：变更收集 → 新 blob → 增量写树 → writeCommit → writeRef。
 * 导出供 scripts/spike-git-cf.mjs 在本地 fixture 上验证（seeded 对象库 + 本函数）。
 *
 * @param {object} p
 * @param {object} p.fs 内存 FsClient（PromiseFsClient）
 * @param {string} p.dir 仓库根（"/"）
 * @param {string} p.branchRef refs/heads/<branch>
 * @param {string} p.headOid 当前 HEAD commit oid
 * @param {string} p.headTree 当前 HEAD 根 tree oid
 * @param {string} p.commitMessage
 * @param {(repo: object) => Promise<void>} p.mutate 变更回调
 * @param {object} p.author { name, email }
 * @returns {Promise<{ commitOid: string, newTreeOid: string }>}
 */
export async function applyChangesAndCommit(p) {
	const { fs, dir, branchRef, headOid, headTree, commitMessage, mutate, author } = p;

	// 1) 目录 oid 解析缓存（门面 read 与树重建共享同一份 depth-1 缓存）
	const dirOid = new Map(); // 目录路径 → treeOid（未改目录 = 原 oid；writeTree 后替换为新 oid）
	const listingCache = new Map(); // treeOid → 直接子 entries
	dirOid.set("", headTree);

	// isomorphic-git 1.38 的 readTree 无 depth 参数、总返回「该 tree 的直接子级」：
	// { oid, tree: [{ mode, type, oid, path: <子级名> }] }
	const directChildrenOf = async (treeOid) => {
		if (!listingCache.has(treeOid)) {
			const res = await git.readTree({ fs, dir, oid: treeOid });
			listingCache.set(treeOid, res.tree ?? []);
		}
		return listingCache.get(treeOid);
	};

	// 子目录 oid 解析：从父目录的直接子列表里找；HEAD 中尚不存在的新目录返回 null（允许新建多层子目录）
	const oidOfDir = async (d) => {
		if (dirOid.has(d)) return dirOid.get(d);
		const parent = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "";
		const name = d.slice(d.lastIndexOf("/") + 1);
		const parentOid = await oidOfDir(parent);
		if (!parentOid) {
			dirOid.set(d, null);
			return null;
		}
		const entries = await directChildrenOf(parentOid);
		const hit = entries.find((e) => e.path === name && e.type === "tree");
		const oid = hit ? hit.oid : null;
		dirOid.set(d, oid);
		return oid;
	};

	// 2) 变更收集（门面；read 走 HEAD 对象库）
	const writes = new Map(); // relPath → content
	const deletes = new Set(); // relPath
	await mutate(
		makeRepoFacade({ fs, dir, headTree, writes, deletes, directChildrenOf }),
	);

	const changed = [...new Set([...writes.keys(), ...deletes])];

	// 3) 新 blob（writeBlob 只认二进制：字符串需转 UTF-8 字节，空串会得到空 blob）
	for (const [relPath, content] of writes) {
		const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
		const oid = await git.writeBlob({ fs, dir, blob: bytes });
		// 记入 pending blob：relPath → { oid, content }（落树时用）
		writes.set(relPath, { oid, content });
	}

	// 4) 受影响目录（变更路径的完整父链，**含叶子目录** = 文件所在目录，及根 ""）；最深层优先处理
	const affectedDirs = new Set([""]);
	for (const cp of changed) {
		const parts = cp.split("/");
		let prefix = "";
		for (let i = 0; i < parts.length - 1; i++) {
			prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
			affectedDirs.add(prefix);
		}
	}
	const dirDepth = (p) => (p === "" ? 0 : p.split("/").length);
	const dirs = [...affectedDirs].sort((a, b) => dirDepth(b) - dirDepth(a) || b.localeCompare(a));

	// 5) 自底向上重建目录树
	// 支持：
	//   - 新建任意深度的子目录（HEAD 中不存在 → 从空 entries 起建，向上作为 tree 项插入父目录）
	//   - 删除目录内最后一个文件 → 自动裁剪空子目录（符合 Git 标准，不提交空 tree）
	//   - 已有文件更新时保留原 mode（如 100755）
	const newDirOid = new Map(); // 目录路径 → 新 tree oid | null（空子目录待裁剪）
	for (const d of dirs) {
		const baseOid = await oidOfDir(d);
		const entries = baseOid ? await directChildrenOf(baseOid) : [];

		// entry 内部形态：{ type, oid, mode, path }（path 为该目录下的直接子项名）
		const entryByName = new Map(entries.map((e) => [e.path, e]));

		// 应用文件级变更（parent === d 的 changed 路径）
		for (const cp of changed) {
			const parent = cp.includes("/") ? cp.slice(0, cp.lastIndexOf("/")) : "";
			if (parent !== d) continue;
			const name = cp.slice(cp.lastIndexOf("/") + 1);
			if (writes.has(cp)) {
				const { oid } = writes.get(cp);
				const old = entryByName.get(name);
				entryByName.set(name, {
					oid,
					mode: old?.type === "blob" && old.mode ? old.mode : "100644",
					type: "blob",
					path: name,
				});
			} else if (deletes.has(cp)) {
				entryByName.delete(name);
			}
		}

		// 合并直接子目录的重建结果（更新已有子目录 / 插入新建子目录 / 裁剪已空子目录）
		for (const [childPath, childOid] of newDirOid) {
			if (!childPath) continue;
			const childParent = childPath.includes("/")
				? childPath.slice(0, childPath.lastIndexOf("/"))
				: "";
			if (childParent !== d) continue;
			const childName = childPath.slice(childPath.lastIndexOf("/") + 1);
			if (childOid === null) {
				entryByName.delete(childName);
			} else {
				entryByName.set(childName, {
					oid: childOid,
					mode: "040000",
					type: "tree",
					path: childName,
				});
			}
		}

		// 非根目录被删空时裁剪该目录，不向 Git 写入空 tree
		if (entryByName.size === 0 && d !== "") {
			newDirOid.set(d, null);
			continue;
		}

		const newEntries = [...entryByName.values()].map((e) => ({
			oid: e.oid,
			mode: e.mode,
			type: e.type,
			path: e.path,
		}));

		const newOid = await git.writeTree({
			fs,
			dir,
			tree: newEntries,
		});
		newDirOid.set(d, newOid);
	}

	const newRootOid = newDirOid.get("") ?? headTree;

	// 6) 新 commit（parent = HEAD）
	const ts = Math.floor(Date.now() / 1000);
	const tz = -new Date().getTimezoneOffset();
	const newCommit = await git.writeCommit({
		fs,
		dir,
		commit: {
			type: "commit",
			parent: [headOid],
			tree: newRootOid,
			author: { name: author.name, email: author.email, timestamp: ts, timezoneOffset: tz },
			committer: { name: author.name, email: author.email, timestamp: ts, timezoneOffset: tz },
			message: commitMessage,
		},
	});

	// 7) 更新本地 ref（push 前把分支指到新 commit；1.38 的 writeRef 取代旧 updateRef）
	await git.writeRef({ fs, dir, ref: branchRef, value: newCommit, force: true });

	return { commitOid: newCommit, newTreeOid: newRootOid };
}

// ---------- GitHub Git Data API 快速写通道（免 clone，规避 CF Workers CPU/内存 503） ----------

function parseGitHubOwnerRepo(url) {
	const m = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i.exec((url || "").trim());
	if (!m) return null;
	const repo = m[2].replace(/\.git$/i, "");
	return repo ? { owner: m[1], repo } : null;
}

function encodePath(p) {
	return String(p || "")
		.replace(/^\/+|\/+$/g, "")
		.split("/")
		.filter(Boolean)
		.map((seg) => encodeURIComponent(seg))
		.join("/");
}

function bytesToBase64(data) {
	const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
	const CHUNK = 0x2000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += CHUNK) {
		binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
	}
	return btoa(binary);
}

async function readGhErrorDetail(res) {
	const remaining = res.headers?.get?.("x-ratelimit-remaining");
	let msg = "";
	try {
		const text = await res.text();
		if (text) {
			try {
				const parsed = JSON.parse(text);
				if (typeof parsed?.message === "string") msg = parsed.message;
			} catch {
				msg = text.slice(0, 160).replace(/\s+/g, " ").trim();
			}
		}
	} catch {
		// 忽略响应体读取失败
	}
	const parts = [String(res.status)];
	if (remaining === "0") parts.push("GitHub API 限流");
	if (msg) parts.push(msg);
	return parts.join("，");
}

function ghFetch(token, url, opts = {}) {
	const headers = {
		Accept: opts.accept || "application/vnd.github+json",
		"User-Agent": GITHUB_USER_AGENT,
		"X-GitHub-Api-Version": "2022-11-28",
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	if (opts.body !== undefined) headers["Content-Type"] = "application/json";
	const signal =
		typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
			? AbortSignal.timeout(GITHUB_TIMEOUT_MS)
			: undefined;
	return fetch(url, {
		method: opts.method || "GET",
		headers,
		body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
		...(signal ? { signal } : {}),
	});
}

async function ghJson(token, url, opts = {}, actionLabel = "GitHub API 写入") {
	const res = await ghFetch(token, url, opts);
	if (!res.ok) {
		const detail = await readGhErrorDetail(res);
		if (res.status === 401) {
			throw new GitOpError(401, `GitHub 鉴权失败（${detail}）：请检查 CNB_TOKEN（GitHub PAT）`);
		}
		if (res.status === 403) {
			throw new GitOpError(
				403,
				`GitHub 权限不足或限流（${detail}）：请确认 PAT 具有 Contents 读写权限`,
			);
		}
		throw new GitOpError(res.status, `${actionLabel}失败（${detail}）`);
	}
	return await res.json();
}

async function commitAndPushViaGitHubApi(gh, cfg, commitMessage, mutate, expectHead) {
	if (!cfg.token) {
		throw new GitOpError(500, "服务器缺少 CNB_TOKEN（GitHub PAT）配置");
	}
	const repoBase = `${GITHUB_API_BASE}/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(
		gh.repo,
	)}`;
	const branchPath = encodePath(cfg.branch);

	// 遇到并发推送导致的 fast-forward 冲突（PATCH ref 422）时自动基于最新 HEAD 重试 1 次
	for (let attempt = 0; attempt < 2; attempt++) {
		// 1) 获取分支 HEAD commit 与根 tree
		const refData = await ghJson(
			cfg.token,
			`${repoBase}/git/ref/heads/${branchPath}`,
			{},
			"读取 GitHub 分支引用",
		);
		const headOid = refData?.object?.sha;
		if (!headOid) {
			throw new GitOpError(502, `无法解析分支 ${cfg.branch} 的 HEAD SHA`);
		}
		// 乐观并发控制（CAS）：调用方提供基线 HEAD（expectHead）时，首次读取即校验，
		// 不匹配直接 409，避免把别人（本地 git / 另一标签页）刚推的提交静默覆盖
		if (expectHead && attempt === 0 && headOid !== expectHead) {
			throw new GitOpError(
				409,
				`仓库主分支已被他人更新（HEAD 已从 ${String(expectHead).slice(0, 7)} 前进），请刷新数据后重试`,
			);
		}
		const headCommit = await ghJson(
			cfg.token,
			`${repoBase}/git/commits/${encodeURIComponent(headOid)}`,
			{},
			"读取 GitHub HEAD 提交",
		);
		const baseTreeOid = headCommit?.tree?.sha;
		if (!baseTreeOid) {
			throw new GitOpError(502, `无法解析提交 ${headOid} 的 tree SHA`);
		}

		// 2) 收集变更（门面 read 按需走 contents raw API，与 isomorphic-git 门面语义一致）
		const writes = new Map();
		const deletes = new Set();
		const normRel = (p) => String(p || "").replace(/^\/+/, "");
		const repoFacade = {
			async read(relPath) {
				const np = normRel(relPath);
				if (writes.has(np)) return writes.get(np);
				if (deletes.has(np)) return null;
				const res = await ghFetch(
					cfg.token,
					`${repoBase}/contents/${encodePath(np)}?ref=${encodeURIComponent(headOid)}`,
					{ accept: "application/vnd.github.v3.raw" },
				);
				if (res.status === 404) return null;
				if (!res.ok) {
					const detail = await readGhErrorDetail(res);
					throw new GitOpError(res.status, `读取仓库文件失败：${np}（${detail}）`);
				}
				return await res.text();
			},
			write(relPath, content) {
				const np = normRel(relPath);
				writes.set(np, content);
				deletes.delete(np);
			},
			delete(relPath) {
				const np = normRel(relPath);
				deletes.add(np);
				writes.delete(np);
			},
		};

		await mutate(repoFacade);
		if (writes.size === 0 && deletes.size === 0) {
			return { commitOid: headOid, branch: cfg.branch };
		}

		// 3) 写入新 blob（有界并发 ≤ 4，契合 CF Workers 出站连接上限）
		const writeEntries = [...writes.entries()];
		const treeEntries = [];
		const BLOB_CONCURRENCY = 4;
		for (let i = 0; i < writeEntries.length; i += BLOB_CONCURRENCY) {
			const batch = writeEntries.slice(i, i + BLOB_CONCURRENCY);
			const created = await Promise.all(
				batch.map(async ([relPath, content]) => {
					const payload =
						typeof content === "string"
							? { content, encoding: "utf-8" }
							: { content: bytesToBase64(content), encoding: "base64" };
					const blob = await ghJson(
						cfg.token,
						`${repoBase}/git/blobs`,
						{ method: "POST", body: payload },
						`创建文件对象 ${relPath}`,
					);
					return { path: relPath, mode: "100644", type: "blob", sha: blob.sha };
				}),
			);
			treeEntries.push(...created);
		}

		// 4) 处理删除：仅对 HEAD 中实际存在的文件下发 sha: null（兼容 deleteRepoFile 忽略不存在文件语义）
		for (const relPath of deletes) {
			const check = await ghFetch(
				cfg.token,
				`${repoBase}/contents/${encodePath(relPath)}?ref=${encodeURIComponent(headOid)}`,
			);
			if (check.status === 404) continue;
			if (!check.ok) {
				const detail = await readGhErrorDetail(check);
				throw new GitOpError(check.status, `校验待删文件失败：${relPath}（${detail}）`);
			}
			treeEntries.push({ path: relPath, mode: "100644", type: "blob", sha: null });
		}

		if (treeEntries.length === 0) {
			return { commitOid: headOid, branch: cfg.branch };
		}

		// 5) 增量建树 + 创建提交
		const newTree = await ghJson(
			cfg.token,
			`${repoBase}/git/trees`,
			{ method: "POST", body: { base_tree: baseTreeOid, tree: treeEntries } },
			"构建 GitHub 目录树",
		);
		const nowIso = new Date().toISOString();
		const newCommit = await ghJson(
			cfg.token,
			`${repoBase}/git/commits`,
			{
				method: "POST",
				body: {
					message: commitMessage,
					tree: newTree.sha,
					parents: [headOid],
					author: { name: cfg.authorName, email: cfg.authorEmail, date: nowIso },
					committer: { name: cfg.authorName, email: cfg.authorEmail, date: nowIso },
				},
			},
			"创建 GitHub 提交",
		);

		// 6) 更新分支引用（非强推）
		const patchRes = await ghFetch(cfg.token, `${repoBase}/git/refs/heads/${branchPath}`, {
			method: "PATCH",
			body: { sha: newCommit.sha, force: false },
		});
		if (patchRes.ok) {
			return { commitOid: newCommit.sha, branch: cfg.branch };
		}
		if (patchRes.status === 422 && attempt === 0) {
			continue; // 分支并发前进，重跑一次
		}
		const detail = await readGhErrorDetail(patchRes);
		throw new GitOpError(
			patchRes.status === 422 ? 409 : patchRes.status,
			`推送到分支 ${cfg.branch} 失败（${detail}）`,
		);
	}
	throw new GitOpError(409, `推送到分支 ${cfg.branch} 发生并发冲突，请重试`);
}

/**
 * 提交并推送变更。
 * - GIT_REMOTE_URL 指向 GitHub 时走 GitHub Git Data API（免 clone，低内存/低 CPU，无 503）；
 * - 其余远程（CNB / 自托管 git）走内存 isomorphic-git shallow clone → 增量 commit → push。
 * @param {Record<string,string|undefined>} env
 * @param {string} commitMessage 提交信息（中文），skipBuild 时调用方自行加 [skip build] 前缀
 * @param {(repo: object) => Promise<void>} mutate 变更回调（repo.read/write/delete）
 * @param {{ expectHead?: string }} [opts] expectHead：基线 HEAD commit（乐观并发控制）。
 *   提供且与当前 HEAD 不一致时抛 GitOpError(409)，防止静默覆盖他人提交；缺省不校验。
 * @returns {Promise<{ commitOid: string, branch: string }>}
 */
export async function commitAndPush(env, commitMessage, mutate, opts = {}) {
	const cfg = resolveConfig(env);
	const gh = cfg.remoteUrl ? parseGitHubOwnerRepo(cfg.remoteUrl) : null;
	if (gh) {
		try {
			return await commitAndPushViaGitHubApi(gh, cfg, commitMessage, mutate, opts.expectHead);
		} catch (err) {
			if (err instanceof GitOpError) throw err;
			const msg = err && err.message ? err.message : String(err);
			throw new GitOpError(502, `GitHub API 操作失败：${msg}`);
		}
	}

	// 每次事务独立内存 fs（零依赖实现，见 memory-fs-client.js）
	const fs = createMemoryFsClient();
	const dir = "/";
	// 本地 Spike / 自托管 git 走 GIT_REMOTE_URL；默认 CNB 仓库
	const url = cfg.remoteUrl || `${CNB_HOST}/${cfg.repo}.git`;
	const onAuth = () => ({ username: cfg.username, password: cfg.token });
	const headers = { "User-Agent": "git/isomorphic-git@1.38.6" };
	const branchRef = `refs/heads/${cfg.branch}`;

	try {
		// 1) shallow 拉取：noCheckout 不写工作树；对象库 = 浅层 tip 的 pack（commit + tree + tip blobs）
		await git.clone({
			fs,
			http,
			dir,
			url,
			ref: cfg.branch,
			singleBranch: true,
			depth: 1,
			noCheckout: true,
			headers,
			onAuth,
		});

		const headCommit = await git.readCommit({
			fs,
			dir,
			oid: await git.resolveRef({ fs, dir, ref: branchRef }),
		});

		// 乐观并发控制（CAS）：基线 HEAD 不匹配时中止，防止静默覆盖他人提交
		if (opts.expectHead && headCommit.oid !== opts.expectHead) {
			throw new GitOpError(
				409,
				`仓库主分支已被他人更新（HEAD 已从 ${String(opts.expectHead).slice(0, 7)} 前进），请刷新数据后重试`,
			);
		}

		// 2) 核心写事务（门面 + 增量树 + commit + 本地 ref）
		const { commitOid } = await applyChangesAndCommit({
			fs,
			dir,
			branchRef,
			headOid: headCommit.oid,
			headTree: headCommit.commit.tree,
			commitMessage,
			mutate,
			author: { name: cfg.authorName, email: cfg.authorEmail },
		});

		// 3) push（远程已有 HEAD，push 包只含新对象：最小增量）
		await git.push({
			fs,
			http,
			dir,
			remote: "origin",
			url,
			ref: cfg.branch,
			headers,
			onAuth,
		});

		return { commitOid, branch: cfg.branch };
	} catch (err) {
		if (err instanceof GitOpError) throw err;
		const msg = err && err.message ? err.message : String(err);
		throw new GitOpError(502, `git 操作失败：${msg}`);
	}
}
