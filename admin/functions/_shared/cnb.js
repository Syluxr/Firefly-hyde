/**
 * Git 读通道 OpenAPI 客户端（CF 版，目标感知）
 *
 * 只做读：目录树、文件 raw、markdown 列表、构建记录。写通道（git-cf.js）单独处理。
 *
 * 目标选择（与写通道 git-cf.js 共享 GIT_REMOTE_URL / CNB_TOKEN / CNB_BRANCH，保证读写同源）：
 *   - 默认（未设 GIT_REMOTE_URL）：走 CNB OpenAPI（api.cnb.cool），行为与 EdgeOne 版一致。
 *       需 CNB_TOKEN（CNB 访问令牌）+ CNB_REPO（"org/repo"）+ CNB_BRANCH（默认 main）。
 *   - GIT_REMOTE_URL 指向 github.com：读改走 GitHub API。
 *       CNB_TOKEN 此时 = GitHub PAT（与写通道同一个令牌）；CNB_REPO 无需配置。
 *
 * 构建记录的数据源可单独指定（BUILDS_SOURCE），与读通道目标解耦：
 *   - "auto"（缺省）：跟随 git 源 —— 无 GIT_REMOTE_URL 走 CNB 构建日志；
 *       GitHub 源在有 CF 凭据（CF_API_TOKEN + CF_ACCOUNT_ID）时读 Cloudflare 构建
 *       （与 "cf" 同源逻辑），无 CF 凭据时回退 GitHub Actions runs（向后兼容，与历史行为一致）。
 *   - "cf"：读 Cloudflare 自己的构建/部署记录（需 CF_API_TOKEN + CF_ACCOUNT_ID）。
 *       配了 CF_PAGES_PROJECT → Pages 部署列表（含构建阶段状态）；
 *       否则配 CF_WORKER_NAME → 优先读 Workers Builds（Git 集成构建记录，含真实构建状态与提交信息），
 *       无构建记录或无权限时自动回退 Workers 部署列表。
 *   - "cnb" / "edgeone"：强制读 CNB 构建日志（EdgeOne 轨道）。git 源本身为 CNB 时复用 CNB_TOKEN/CNB_REPO；
 *       git 源为 GitHub 时请配 CNB_BUILDS_TOKEN + CNB_BUILDS_REPO（避免与 GitHub PAT 冲突）。
 *   - "github"：强制读 GitHub Actions runs（需 CNB_TOKEN = GitHub PAT + GIT_REMOTE_URL）。
 * 四种来源都映射成 /builds 前端期望的同一组字段。
 *
 * 说明：自托管 git（GIT_REMOTE_URL 非 GitHub）读通道暂不支持（写支持、读不支持），
 *      命中时给出明确错误。
 */

const CNB_API_BASE = "https://api.cnb.cool";
const GITHUB_API_BASE = "https://api.github.com";
const CF_API_BASE = "https://api.cloudflare.com/client/v4";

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
		// 目录：归一化成 CNB 的 { entries: [{ type, path, name }] } 形态（tree/blob 对齐）
		return {
			entries: body.map((e) => ({
				type: e.type === "dir" ? "tree" : "blob",
				path: e.path,
				name: e.name,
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

// ---------- Cloudflare 实现（BUILDS_SOURCE=cf 时启用） ----------

/**
 * 解析构建记录数据源。取值不区分大小写，未知值回退 auto（保持向后兼容）。
 * 返回 "auto" | "cf" | "cnb" | "github"。
 */
function resolveBuildsSource(env) {
	const raw = String(env.BUILDS_SOURCE || "")
		.trim()
		.toLowerCase();
	if (raw === "cf" || raw === "cloudflare") return "cf";
	if (raw === "cnb" || raw === "edgeone") return "cnb";
	if (raw === "github") return "github";
	return "auto";
}

// CF 构建凭据齐备（CF_API_TOKEN + CF_ACCOUNT_ID）才算「有 CF 凭据」，缺任一项视为未配置。
// 供 auto + GitHub 源判定：有则默认读 Cloudflare 构建，无则回退 GitHub Actions runs。
function cfBuildsConfigured(env) {
	return Boolean(
		(env.CF_API_TOKEN || "").trim() && (env.CF_ACCOUNT_ID || "").trim(),
	);
}

// 读 CF 失败响应里的 errors[0].message，避免把鉴权/权限/参数错全混成一句
async function readCfErrorDetail(res) {
	let msg = "";
	try {
		const text = await res.text();
		if (text) {
			try {
				const parsed = JSON.parse(text);
				const first = parsed?.errors?.[0];
				if (first?.message) msg = String(first.message);
			} catch {
				msg = text.slice(0, 160).replace(/\s+/g, " ").trim();
			}
		}
	} catch {
		// 忽略响应体读取失败
	}
	return msg ? `${res.status}，${msg}` : String(res.status);
}

function cfHeaders(token) {
	return {
		Authorization: `Bearer ${token}`,
		Accept: "application/json",
	};
}

// Pages 部署阶段状态 → 前端状态词（pending/success/error/cancel）
function mapCfPagesStatus(status, isSkipped) {
	if (isSkipped) return "cancel";
	const s = String(status || "").toLowerCase();
	if (s === "success") return "success";
	if (s === "failure") return "error";
	if (s === "canceled" || s === "cancelled" || s === "skipped") return "cancel";
	return "pending"; // idle / active / 未知 → 视为进行中
}

// Workers Builds 状态 + outcome → 前端状态词（pending/success/error/cancel）
function mapCfWorkerBuildStatus(status, outcome) {
	const st = String(status || "").toLowerCase();
	if (st && st !== "stopped") return "pending"; // queued / initializing / running
	const out = String(outcome || "").toLowerCase();
	if (out === "success") return "success";
	if (out === "skipped" || out === "cancelled" || out === "canceled") return "cancel";
	if (out === "fail" || out === "terminated") return "error";
	return st === "stopped" ? "error" : "pending";
}

// CF 构建记录配置：缺项时给出可直接照做的错误信息
function resolveCfBuildsConfig(env) {
	const token = (env.CF_API_TOKEN || "").trim();
	const accountId = (env.CF_ACCOUNT_ID || "").trim();
	const project = (env.CF_PAGES_PROJECT || "").trim();
	const worker = (env.CF_WORKER_NAME || "").trim();
	const workerTag = (env.CF_WORKER_TAG || "").trim();
	if (!token || !accountId) {
		throw new CnbError(
			500,
			"BUILDS_SOURCE=cf 需要服务器配置 CF_API_TOKEN 与 CF_ACCOUNT_ID（建议再加 CF_PAGES_PROJECT 或 CF_WORKER_NAME 指定项目）",
		);
	}
	if (!project && !worker) {
		// 两者都没配时，仍可尝试：名字缺省取 GIT 仓库名（Pages 项目名 / Worker 名通常与仓库同名）
		const remote = (env.GIT_REMOTE_URL || "").trim();
		const m = /[/:]([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(remote);
		const guessed = m ? m[1] : "";
		if (!guessed) {
			throw new CnbError(
				500,
				"BUILDS_SOURCE=cf 需要配置 CF_PAGES_PROJECT（Pages 项目名）或 CF_WORKER_NAME（Worker 名）",
			);
		}
		// 猜测值同时用于 Pages 与 Worker：Pages 读不到时按下方 cfGetBuildLogs 的回退逻辑走 Worker
		return { token, accountId, project: guessed, worker: guessed, workerTag };
	}
	return { token, accountId, project, worker, workerTag };
}

// Pages 部署列表 → /builds 字段
async function cfGetPagesBuilds(cfg, opts) {
	const perPage = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
	const params = new URLSearchParams();
	params.set("per_page", String(perPage));
	params.set("page", "1");
	// 只取生产环境部署：后台保存文章触发的就是生产构建
	params.set("env", "production");
	const url = `${CF_API_BASE}/accounts/${encodeURIComponent(
		cfg.accountId,
	)}/pages/projects/${encodeURIComponent(cfg.project)}/deployments?${params.toString()}`;
	const res = await fetchWithTimeout(url, { headers: cfHeaders(cfg.token) });
	if (!res.ok) {
		const detail = await readCfErrorDetail(res);
		throw new CnbError(res.status, `读取 Cloudflare Pages 构建记录失败（${detail}）`);
	}
	const body = await res.json();
	if (body?.success === false) {
		const msg = body?.errors?.[0]?.message || "Cloudflare API 返回失败";
		throw new CnbError(502, `读取 Cloudflare Pages 构建记录失败（${msg}）`);
	}
	const list = Array.isArray(body?.result) ? body.result : [];
	const builds = list.slice(0, perPage).map((d) => {
		const meta = d?.deployment_trigger?.metadata ?? {};
		const stage = d?.latest_stage ?? {};
		const status = mapCfPagesStatus(stage.status, d?.is_skipped);
		// 总耗时用部署创建时间 created_on 起算（latest_stage.started_on 仅为最后阶段耗时）
		const start = Date.parse(d?.created_on || stage.started_on || "");
		const end =
			status === "pending"
				? Date.now()
				: Date.parse(stage.ended_on || d?.modified_on || "");
		const duration =
			Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
		const triggerType = d?.deployment_trigger?.type || "";
		const userName =
			triggerType === "ad_hoc"
				? "Wrangler / Direct"
				: triggerType === "deploy_hook"
					? "Deploy Hook"
					: d?.source?.config?.owner || "";
		return {
			sn: d?.short_id || d?.id || "",
			status,
			commitTitle: String(meta.commit_message || "").split("\n")[0] || d?.id || "",
			createTime: d?.created_on || "",
			duration,
			sha: meta.commit_hash || "",
			targetRef: meta.branch || d?.environment || "",
			buildLogUrl: `https://dash.cloudflare.com/${encodeURIComponent(cfg.accountId)}/pages/view/${encodeURIComponent(cfg.project)}/${encodeURIComponent(d?.id ?? "")}`,
			userName,
		};
	});
	return { data: builds, total: builds.length };
}

// 尝试读取 Workers Builds（Git 集成构建记录，需 Workers Builds: Read 权限）。
// 成功且有记录时返回 { data, total }；未接入 Workers Builds、无记录或 403/404 时返回 null 以便回退部署列表。
async function cfTryGetWorkerGitBuilds(cfg, opts) {
	let tag = cfg.workerTag;
	if (!tag) {
		const listUrl = `${CF_API_BASE}/accounts/${encodeURIComponent(cfg.accountId)}/workers/scripts`;
		const listRes = await fetchWithTimeout(listUrl, { headers: cfHeaders(cfg.token) });
		if (!listRes.ok) return null;
		const listBody = await listRes.json().catch(() => null);
		const matched = Array.isArray(listBody?.result)
			? listBody.result.find((s) => s?.id === cfg.worker)
			: null;
		tag = matched?.tag || "";
		if (!tag) return null;
	}
	const perPage = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
	const url = `${CF_API_BASE}/accounts/${encodeURIComponent(
		cfg.accountId,
	)}/builds/workers/${encodeURIComponent(tag)}/builds?per_page=${perPage}`;
	const res = await fetchWithTimeout(url, { headers: cfHeaders(cfg.token) });
	if (!res.ok) return null;
	const body = await res.json().catch(() => null);
	const list = Array.isArray(body?.result) ? body.result : [];
	if (list.length === 0) return null;
	const builds = list.slice(0, perPage).map((b) => {
		const meta = b?.build_trigger_metadata ?? {};
		const status = mapCfWorkerBuildStatus(b?.status, b?.build_outcome);
		const start = Date.parse(b?.running_on || b?.initializing_on || b?.created_on || "");
		const end =
			status === "pending"
				? Date.now()
				: Date.parse(b?.stopped_on || b?.modified_on || "");
		const duration =
			Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
		return {
			sn: String(b?.build_uuid || ""),
			status,
			commitTitle:
				String(meta.commit_message || "").split("\n")[0] ||
				b?.trigger?.trigger_name ||
				"Workers Build",
			createTime: b?.created_on || "",
			duration,
			sha: meta.commit_hash || "",
			targetRef: meta.branch || "",
			buildLogUrl: `https://dash.cloudflare.com/${encodeURIComponent(cfg.accountId)}/workers/services/view/${encodeURIComponent(cfg.worker)}/production/builds/${encodeURIComponent(b?.build_uuid || "")}`,
			userName: meta.author || "",
		};
	});
	return { data: builds, total: builds.length };
}

// Workers 构建/部署记录：优先 Workers Builds（真实构建态），无记录或无权限时回退 Workers Deployments
async function cfGetWorkerBuilds(cfg, opts) {
	const gitBuilds = await cfTryGetWorkerGitBuilds(cfg, opts).catch(() => null);
	if (gitBuilds) return gitBuilds;

	const perPage = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
	const url = `${CF_API_BASE}/accounts/${encodeURIComponent(
		cfg.accountId,
	)}/workers/scripts/${encodeURIComponent(cfg.worker)}/deployments`;
	const res = await fetchWithTimeout(url, { headers: cfHeaders(cfg.token) });
	if (!res.ok) {
		const detail = await readCfErrorDetail(res);
		throw new CnbError(res.status, `读取 Cloudflare Workers 部署记录失败（${detail}）`);
	}
	const body = await res.json();
	if (body?.success === false) {
		const msg = body?.errors?.[0]?.message || "Cloudflare API 返回失败";
		throw new CnbError(502, `读取 Cloudflare Workers 部署记录失败（${msg}）`);
	}
	const list = Array.isArray(body?.result?.deployments) ? body.result.deployments : [];
	const builds = list.slice(0, perPage).map((d) => {
		const ann = d?.annotations ?? {};
		const message = String(ann["workers/message"] || "").trim();
		const versionId = Array.isArray(d?.versions) ? d.versions[0]?.version_id : "";
		return {
			sn: String(d?.id || ""),
			// Workers 部署记录只保留成功的部署，无 pending/error 态
			status: "success",
			commitTitle: message.split("\n")[0] || d?.source || "wrangler deploy",
			createTime: d?.created_on || "",
			duration: 0,
			sha: String(versionId || "").slice(0, 7),
			targetRef: d?.strategy || "",
			buildLogUrl: `https://dash.cloudflare.com/${encodeURIComponent(cfg.accountId)}/workers/services/view/${encodeURIComponent(cfg.worker)}/production/deployments`,
			userName: String(d?.author_email || ann["workers/triggered_by"] || d?.source || "").trim(),
		};
	});
	return { data: builds, total: builds.length };
}

async function cfGetBuildLogs(env, opts = {}) {
	const cfg = resolveCfBuildsConfig(env);
	// Pages 项目优先（能反映构建阶段状态）；否则用 Worker 构建/部署记录
	// CF Workers 部署（Track C）时 Pages 项目不存在（或名字只是猜测值）→ 404/403，
	// 自动回退到 Worker 构建/部署记录，避免「后台构建记录 404」的假故障
	if (cfg.project) {
		try {
			return await cfGetPagesBuilds(cfg, opts);
		} catch (err) {
			if (!cfg.worker || !(err instanceof CnbError) || (err.status !== 404 && err.status !== 403)) {
				throw err;
			}
			// 落到下方 Worker 记录
		}
	}
	return cfGetWorkerBuilds(cfg, opts);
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
 *   - cf     → Cloudflare Pages 部署 / Workers 部署（映射为前端字段）
 *   - cnb    → CNB build/logs（EdgeOne 轨道）
 *   - github → GitHub Actions runs（显式指定，映射为前端字段）
 *   - auto   → CNB 源走 CNB build/logs；GitHub 源在有 CF 凭据（CF_API_TOKEN + CF_ACCOUNT_ID）
 *              时读 Cloudflare 构建（与 cf 同源逻辑），无 CF 凭据时回退 GitHub Actions runs
 * 返回 { data: [...], total }。
 */
export async function getBuildLogs(env, opts = {}) {
	const source = resolveBuildsSource(env);
	if (source === "cf") {
		return cfGetBuildLogs(env, opts);
	}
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
	if (source === "auto" && target.kind === "github" && cfBuildsConfigured(env)) {
		// auto + GitHub 源 + 有 CF 凭据：默认读 Cloudflare 构建（而非 GitHub Actions）。
		// CF 读取失败（403/404/无权限）不静默回退 GHA，按 cf 模式报清晰错误（避免掩盖配置错）。
		return cfGetBuildLogs(env, opts);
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
