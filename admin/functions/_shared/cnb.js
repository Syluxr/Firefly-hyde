/**
 * Git 读通道 OpenAPI 客户端（目标感知，适配 EdgeOne 与独立服务器）
 *
 * 只做读：目录树、文件 raw、markdown 列表、构建记录。写通道（git.js）单独处理。
 *
 * 目标选择（与写通道 git.js 共享 GIT_REMOTE_URL / CNB_TOKEN / CNB_BRANCH，保证读写同源）：
 *   - 默认（未设 GIT_REMOTE_URL）：走 CNB OpenAPI（api.cnb.cool）。
 *       需 CNB_TOKEN（CNB 访问令牌）+ CNB_REPO（"org/repo"）+ CNB_BRANCH（默认 main）。
 *   - GIT_REMOTE_URL 指向 github.com：读改走 GitHub API。
 *       CNB_TOKEN 此时 = GitHub PAT（与写通道同一个令牌）；CNB_REPO 无需配置。
 *
 * 构建记录的数据源可单独指定（BUILDS_SOURCE），与读通道目标解耦：
 *   - "auto"（缺省）：跟随 git 源 —— 无 GIT_REMOTE_URL 走 CNB 构建日志；
 *       GitHub 源走 GitHub Actions runs。
 *   - "cnb" / "edgeone"：强制读 CNB 构建日志（EdgeOne 轨道）。git 源本身为 CNB 时复用 CNB_TOKEN/CNB_REPO；
 *       git 源为 GitHub 时请配 CNB_BUILDS_TOKEN + CNB_BUILDS_REPO（避免与 GitHub PAT 冲突）。
 *   - "github"：强制读 GitHub Actions runs（需 CNB_TOKEN = GitHub PAT + GIT_REMOTE_URL）。
 *
 * 说明：自托管 git（GIT_REMOTE_URL 非 GitHub）读通道暂不支持（写支持、读不支持），
 *      命中时给出明确错误。
 */

const CNB_API_BASE = "https://api.cnb.cool";
const GITHUB_API_BASE = "https://api.github.com";

export class CnbError extends Error {
	constructor(status, message) {
		super(message);
		this.name = "CnbError";
		this.status = status;
	}
}

// ---------- 目标解析 ----------

// 从 GIT_REMOTE_URL 解析 GitHub owner/repo（支持 https / ssh / 带 .git 后缀 / 尾部斜杠）
function parseGitHubOwnerRepo(url) {
	const m = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i.exec((url || "").trim());
	if (!m) return null;
	const repo = m[2].replace(/\.git$/i, "");
	return repo ? { owner: m[1], repo } : null;
}

/**
 * 解析读通道目标。返回：
 *   { kind: "cnb",     token, repo, branch }
 *   { kind: "github",  owner, repo, branch, token }
 *   { kind: "unsupported", remote }
 * CNB 目标缺配置时按原行为抛 CnbError(500)。
 */
function resolveTarget(env) {
	const remote = (env.GIT_REMOTE_URL || "").trim();
	const branch = (env.CNB_BRANCH || "").trim() || "main";
	const token = (env.CNB_TOKEN || "").trim();
	if (remote) {
		const gh = parseGitHubOwnerRepo(remote);
		if (gh) {
			return {
				kind: "github",
				...gh,
				branch,
				token, // 与写通道同一个 GitHub PAT
			};
		}
		return { kind: "unsupported", remote };
	}
	const repo = (env.CNB_REPO || "").trim();
	if (!token || !repo) {
		throw new CnbError(500, "服务器缺少 CNB_TOKEN / CNB_REPO 配置");
	}
	return { kind: "cnb", token, repo, branch };
}

// 对路径的每一段做 encode，保留斜杠分隔（文件名可能含空格、中文），并去掉多余首尾斜杠
function encodePath(path) {
	return String(path || "")
		.replace(/^\/+|\/+$/g, "")
		.split("/")
		.filter(Boolean)
		.map((seg) => encodeURIComponent(seg))
		.join("/");
}

const UPSTREAM_TIMEOUT_MS = 15_000;

function fetchWithTimeout(url, init = {}) {
	const signal =
		typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
			? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
			: undefined;
	return fetch(url, signal ? { ...init, signal } : init);
}

// ---------- CNB 实现（默认，原样保留） ----------

async function cnbFetch(target, url, accept) {
	return fetchWithTimeout(url, {
		headers: {
			Authorization: `Bearer ${target.token}`,
			Accept: accept,
		},
	});
}

async function cnbGetContents(target, path) {
	const encoded = encodePath(path);
	const url = `${CNB_API_BASE}/${target.repo}/-/git/contents/${encoded}?ref=${encodeURIComponent(
		target.branch,
	)}`;
	const res = await cnbFetch(target, url, "application/json");
	if (!res.ok) {
		throw new CnbError(res.status, `读取目录失败：${path}（${res.status}）`);
	}
	return await res.json();
}

async function cnbGetRaw(target, path) {
	const refWithPath = encodePath(`${target.branch}/${path}`);
	const url = `${CNB_API_BASE}/${target.repo}/-/git/raw/${refWithPath}`;
	const res = await cnbFetch(target, url, "text/plain");
	if (res.status === 404) {
		throw new CnbError(404, `文件不存在：${path}`);
	}
	if (!res.ok) {
		throw new CnbError(res.status, `读取文件失败：${path}（${res.status}）`);
	}
	return await res.text();
}

async function cnbWalkMarkdown(target, dir, getContents) {
	const result = [];
	const root = await getContents(target, dir);
	const entries = root.entries ?? [];
	const subDirTasks = [];
	for (const entry of entries) {
		if (entry.type === "tree") {
			subDirTasks.push(cnbWalkMarkdown(target, entry.path, getContents));
		} else if (entry.type === "blob" && /\.mdx?$/.test(entry.name)) {
			result.push(entry.path);
		}
	}
	const subResults = await Promise.all(subDirTasks);
	for (const sub of subResults) {
		result.push(...sub);
	}
	return result;
}

async function cnbGetBuildLogs(target, opts = {}) {
	const params = new URLSearchParams();
	params.set("targetRef", opts.targetRef ?? target.branch);
	if (opts.event) params.set("event", opts.event);
	params.set("page_size", String(opts.pageSize ?? 20));
	const url = `${CNB_API_BASE}/${target.repo}/-/build/logs?${params.toString()}`;
	const res = await cnbFetch(target, url, "application/json");
	if (!res.ok) {
		throw new CnbError(res.status, `读取构建记录失败（${res.status}）`);
	}
	return await res.json();
}

// ---------- GitHub 实现（GIT_REMOTE_URL 指向 github.com 时启用） ----------

// GitHub REST API 强制要求 User-Agent；Cloudflare Workers 的 fetch 默认不带该头，缺失会直接 403
const GITHUB_USER_AGENT = "firefly-hyde-admin-cf";

function ghHeaders(target, accept = "application/vnd.github+json") {
	const headers = {
		Accept: accept,
		"User-Agent": GITHUB_USER_AGENT,
		"X-GitHub-Api-Version": "2022-11-28",
	};
	if (target.token) headers.Authorization = `Bearer ${target.token}`;
	return headers;
}

async function ghFetch(target, url, accept) {
	return fetchWithTimeout(url, { headers: ghHeaders(target, accept) });
}

// 从 GitHub 失败响应提取精简原因，避免把权限/鉴权/限流全部混成同一句提示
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

async function githubGetContents(target, path) {
	const url = `${GITHUB_API_BASE}/repos/${target.owner}/${target.repo}/contents/${encodePath(
		path,
	)}?ref=${encodeURIComponent(target.branch)}`;
	const res = await ghFetch(target, url);
	if (res.status === 404) {
		throw new CnbError(404, `路径不存在：${path}`);
	}
	if (!res.ok) {
		const detail = await readGhErrorDetail(res);
		throw new CnbError(res.status, `读取目录失败：${path}（${detail}）`);
	}
	const body = await res.json();
	if (Array.isArray(body)) {
		// 目录：归一化成 CNB 的 tree/blob 形态，排除符号链接和子模块。
		return {
			entries: body
				.filter((e) => e.type === "dir" || (e.type === "file" && !e.submodule_git_url))
				.map((e) => ({
					type: e.type === "dir" ? "tree" : "blob",
					path: e.path,
					name: e.name,
					size: e.size,
				})),
		};
	}
	return body; // 单文件
}

async function githubGetRaw(target, path) {
	const url = `${GITHUB_API_BASE}/repos/${target.owner}/${target.repo}/contents/${encodePath(
		path,
	)}?ref=${encodeURIComponent(target.branch)}`;
	const res = await ghFetch(target, url, "application/vnd.github.v3.raw");
	if (res.status === 404) {
		throw new CnbError(404, `文件不存在：${path}`);
	}
	if (!res.ok) {
		const detail = await readGhErrorDetail(res);
		throw new CnbError(res.status, `读取文件失败：${path}（${detail}）`);
	}
	return await res.text();
}

async function githubListMarkdownFiles(target, dir) {
	// 优先一次取整棵递归树（1 次 API 调用）；被截断时退回递归目录遍历
	const url = `${GITHUB_API_BASE}/repos/${target.owner}/${target.repo}/git/trees/${encodeURIComponent(
		target.branch,
	)}?recursive=1`;
	const res = await ghFetch(target, url);
	if (res.status === 404) {
		throw new CnbError(404, `路径不存在：${dir}`);
	}
	if (!res.ok) {
		const detail = await readGhErrorDetail(res);
		throw new CnbError(res.status, `读取仓库树失败（${detail}）`);
	}
	const data = await res.json();
	if (data.truncated) {
		return await cnbWalkMarkdown(target, dir, githubGetContents);
	}
	const prefix = dir.endsWith("/") ? dir : `${dir}/`;
	const result = [];
	for (const item of data.tree ?? []) {
		if (item.type !== "blob") continue;
		if (!item.path.startsWith(prefix)) continue;
		const name = item.path.split("/").pop() || "";
		if (!/\.mdx?$/.test(name)) continue;
		result.push(item.path);
	}
	return result;
}

async function githubGetBuildLogs(target, opts = {}) {
	// 读 GitHub Actions runs，映射成 /builds 前端期望的字段（状态词 pending/success/error/cancel，duration 毫秒）
	const branch = opts.targetRef ?? target.branch;
	const perPage = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
	const fetchSize = Math.min(perPage * 3, 100); // 多取一些，客户端按事件过滤后仍够 perPage
	const url = `${GITHUB_API_BASE}/repos/${target.owner}/${target.repo}/actions/runs?branch=${encodeURIComponent(
		branch,
	)}&per_page=${fetchSize}`;
	const res = await ghFetch(target, url);
	if (!res.ok) {
		const detail = await readGhErrorDetail(res);
		throw new CnbError(res.status, `读取构建记录失败（${detail}）`);
	}
	const data = await res.json();
	const builds = (data.workflow_runs ?? [])
		.filter((r) => r.event === "push" || r.event === "workflow_dispatch") // 只看构建（排除友链探测 schedule）
		.slice(0, perPage)
		.map((r) => {
			const status =
				r.status === "queued" ||
				r.status === "in_progress" ||
				r.status === "waiting" ||
				r.status === "requested" ||
				r.status === "pending" ||
				r.status === "created"
					? "pending"
					: r.conclusion === "success" || r.conclusion === "neutral"
						? "success"
						: r.conclusion === "failure" ||
								r.conclusion === "timed_out" ||
								r.conclusion === "action_required"
							? "error"
							: "cancel";
			const start = Date.parse(r.run_started_at || r.created_at || "");
			const end = r.status === "completed" ? Date.parse(r.updated_at || "") : Date.now();
			const duration =
				Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
			return {
				sn: String(r.id ?? ""),
				status,
				commitTitle: (r.head_commit?.message || "").split("\n")[0] || r.name || "",
				createTime: r.created_at || "",
				duration,
				sha: r.head_sha || "",
				targetRef: r.head_branch || "",
				buildLogUrl: r.html_url || "",
				userName: r.actor?.login || "",
			};
		});
	return { data: builds, total: builds.length };
}

// ---------- 构建记录数据源解析 ----------

/**
 * 解析构建记录数据源。取值不区分大小写，未知值回退 auto（保持向后兼容）。
 * 返回 "auto" | "cnb" | "github"。
 */
function resolveBuildsSource(env) {
	const raw = String(env.BUILDS_SOURCE || "")
		.trim()
		.toLowerCase();
	if (raw === "cnb" || raw === "edgeone") return "cnb";
	if (raw === "github") return "github";
	return "auto";
}

// ---------- 对外统一入口（按目标分发） ----------

function dispatch(target, githubFn, cnbFn) {
	switch (target.kind) {
		case "github":
			return githubFn(target);
		case "cnb":
			return cnbFn(target);
		default:
			throw new CnbError(
				500,
				`读通道不支持该 git 源：${target.remote}（读仅支持 CNB 或 GitHub；写通道可支持自托管 git）`,
			);
	}
}

/**
 * 读取目录或单文件的 contents 元信息。
 * 传目录路径返回 entries；传文件路径返回含 base64/content 的对象。
 */
export async function getContents(env, path) {
	const target = resolveTarget(env);
	return dispatch(target, (t) => githubGetContents(t, path), (t) => cnbGetContents(t, path));
}

/**
 * 读取文件原始文本（markdown 正文 / JSON 数据）。文件不存在抛 CnbError(404)。
 */
export async function getRaw(env, path) {
	const target = resolveTarget(env);
	return dispatch(target, (t) => githubGetRaw(t, path), (t) => cnbGetRaw(t, path));
}

/**
 * 递归列出某目录下所有 markdown 文件（.md/.mdx）的仓库相对路径。
 */
export async function listMarkdownFiles(env, dir) {
	const target = resolveTarget(env);
	if (target.kind === "github") {
		return githubListMarkdownFiles(target, dir);
	}
	if (target.kind === "unsupported") {
		throw new CnbError(500, `读通道不支持该 git 源：${target.remote}（读仅支持 CNB 或 GitHub）`);
	}
	return cnbWalkMarkdown(target, dir, cnbGetContents);
}

/**
 * 读取构建记录列表。数据源由 BUILDS_SOURCE 决定（auto 时跟随 git 源）：
 *   - cnb    → CNB build/logs（EdgeOne 轨道）
 *   - github → GitHub Actions runs（显式指定，映射为前端字段）
 *   - auto   → CNB 源走 CNB build/logs；GitHub 源走 GitHub Actions runs
 * 返回 { data: [...], total }。
 */
export async function getBuildLogs(env, opts = {}) {
	const source = resolveBuildsSource(env);
	if (source === "cnb") {
		const remote = (env.GIT_REMOTE_URL || "").trim();
		const branch = (env.CNB_BUILDS_BRANCH || env.CNB_BRANCH || "").trim() || "main";
		if (!remote) {
			// git 源本来就是 CNB：CNB_BUILDS_* 可选覆盖，默认复用 CNB_TOKEN / CNB_REPO
			const token = (env.CNB_BUILDS_TOKEN || env.CNB_TOKEN || "").trim();
			const repo = (env.CNB_BUILDS_REPO || env.CNB_REPO || "").trim();
			if (!token || !repo) {
				throw new CnbError(500, "服务器缺少 CNB_TOKEN / CNB_REPO 配置");
			}
			return cnbGetBuildLogs({ kind: "cnb", token, repo, branch }, opts);
		}
		// git 源为 GitHub（或其他远程）时，CNB_TOKEN 存的是 GitHub PAT，不能直接发给 CNB OpenAPI；
		// 强制要求通过 CNB_BUILDS_TOKEN + CNB_BUILDS_REPO 单独提供 CNB 构建只读凭据。
		const token = (env.CNB_BUILDS_TOKEN || "").trim();
		const repo = (env.CNB_BUILDS_REPO || "").trim();
		if (!token || !repo) {
			throw new CnbError(
				500,
				"当前 git 源为远程 Git（CNB_TOKEN 用作 Git PAT），BUILDS_SOURCE=cnb/edgeone 需单独配置 CNB_BUILDS_TOKEN（含 repo-cnb-history:r）与 CNB_BUILDS_REPO",
			);
		}
		return cnbGetBuildLogs({ kind: "cnb", token, repo, branch }, opts);
	}
	const target = resolveTarget(env);
	if (source === "github" && target.kind === "cnb") {
		throw new CnbError(
			500,
			"BUILDS_SOURCE=github 需要 GIT_REMOTE_URL 指向 GitHub 仓库（CNB_TOKEN 用作 GitHub PAT）",
		);
	}
	return dispatch(target, (t) => githubGetBuildLogs(t, opts), (t) => cnbGetBuildLogs(t, opts));
}

/**
 * 读取主分支当前 HEAD commit oid（best-effort：失败返回 null，不抛）。
 * 供 /api/config GET 返回基线 HEAD，供 PUT 做乐观并发控制（baseCommit → 409）。
 * 写通道（git.js）始终自行解析 HEAD，本函数失败只意味着 CAS 本次不生效。
 */
export async function getHeadCommit(env) {
	const target = resolveTarget(env);
	try {
		if (target.kind === "github") {
			const url = `${GITHUB_API_BASE}/repos/${target.owner}/${target.repo}/git/ref/heads/${encodeURIComponent(target.branch)}`;
			const res = await ghFetch(target, url);
			if (!res.ok) return null;
			const data = await res.json().catch(() => null);
			return data?.object?.sha || null;
		}
		if (target.kind === "cnb") {
			const res = await cnbFetch(target, `${CNB_API_BASE}/${target.repo}/-/git/refs`, "application/json");
			if (!res.ok) return null;
			const data = await res.json().catch(() => null);
			const refs = Array.isArray(data) ? data : data?.refs || [];
			const hit = refs.find((r) => (r?.ref || r?.name) === `refs/heads/${target.branch}`);
			return (hit && (hit.oid || hit.sha)) || null;
		}
	} catch {
		return null;
	}
	return null;
}
