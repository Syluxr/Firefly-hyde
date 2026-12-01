/**
 * smoke-builds-source.mjs — BUILDS_SOURCE 分发逻辑冒烟（不依赖真实网络）
 *
 * 验证 functions/_shared/cnb.js 的 getBuildLogs() 数据源分发：
 *   - BUILDS_SOURCE=auto（缺省）+ git 源为 GitHub：
 *       有 CF 凭据（CF_API_TOKEN + CF_ACCOUNT_ID）→ 读 Cloudflare 构建
 *         （CF_PAGES_PROJECT → Pages 部署；CF_WORKER_NAME → 优先 Workers Builds Git 集成构建）
 *       无 CF 凭据 → 回退 GitHub Actions runs（向后兼容）
 *   - 显式 cf / github、auto + CNB 源行为不变
 *   - auto + GitHub 源 + 有 CF 凭据但 CF 读失败（403）→ 抛清晰 CnbError，不静默回退 GHA
 *
 * 用法（仓库根，Node ≥ 18）：node admin-cf/scripts/smoke-builds-source.mjs
 */
import { CnbError, getBuildLogs } from "../functions/_shared/cnb.js";

// ---------- fetch stub：记录命中的上游 URL，按域返回最小 fixture ----------
const hits = [];
let cfFail = false;

globalThis.fetch = async (url) => {
	const u = String(url);
	hits.push(u);
	if (cfFail && u.startsWith("https://api.cloudflare.com")) {
		return {
			ok: false,
			status: 403,
			text: async () => JSON.stringify({ errors: [{ message: "Invalid API Token" }] }),
		};
	}
	let body;
	if (u.startsWith("https://api.cnb.cool")) body = { data: [], total: 0 };
	else if (u.startsWith("https://api.github.com")) body = { workflow_runs: [] };
	else body = { result: [] }; // api.cloudflare.com（builds/workers 与 pages 部署共用 result 形态）
	return {
		ok: true,
		status: 200,
		text: async () => JSON.stringify(body),
		json: async () => body,
	};
};

// ---------- 环境 fixture ----------
const CNB_ENV = { CNB_TOKEN: "cnb-pat", CNB_REPO: "org/repo", CNB_BRANCH: "main" };
const GH_ENV = { GIT_REMOTE_URL: "https://github.com/user/repo.git", CNB_TOKEN: "gh-pat" };
const CF_ENV = {
	CF_API_TOKEN: "cf-token",
	CF_ACCOUNT_ID: "acc",
	CF_WORKER_NAME: "firefly-hyde",
	CF_WORKER_TAG: "tag-1",
};

const cases = [
	{
		name: "auto + CNB 源 → CNB 构建日志",
		env: { ...CNB_ENV },
		expect: "https://api.cnb.cool/org/repo/-/build/logs",
	},
	{
		name: "auto + GitHub 源、无 CF 凭据 → 回退 GitHub Actions runs",
		env: { ...GH_ENV },
		expect: "https://api.github.com/repos/user/repo/actions/runs",
		forbid: ["https://api.cloudflare.com"],
	},
	{
		name: "auto + GitHub 源、有 CF 凭据 + CF_WORKER_NAME → Workers Builds（Git 集成）",
		env: { ...GH_ENV, ...CF_ENV },
		expect: "https://api.cloudflare.com/client/v4/accounts/acc/builds/workers/tag-1/builds",
	},
	{
		name: "auto + GitHub 源、有 CF 凭据 + CF_PAGES_PROJECT → Pages 部署列表",
		env: {
			...GH_ENV,
			CF_API_TOKEN: "cf-token",
			CF_ACCOUNT_ID: "acc",
			CF_PAGES_PROJECT: "firefly-pages",
		},
		expect: "https://api.cloudflare.com/client/v4/accounts/acc/pages/projects/firefly-pages/deployments",
	},
	{
		name: "显式 BUILDS_SOURCE=cf + GitHub 源 → Cloudflare（行为不变）",
		env: { ...GH_ENV, ...CF_ENV, BUILDS_SOURCE: "cf" },
		expect: "https://api.cloudflare.com/client/v4/accounts/acc/builds/workers/tag-1/builds",
	},
	{
		name: "显式 BUILDS_SOURCE=github + GitHub 源、无 CF 凭据 → GitHub Actions（行为不变）",
		env: { ...GH_ENV, BUILDS_SOURCE: "github" },
		expect: "https://api.github.com/repos/user/repo/actions/runs",
	},
	{
		name: "auto + CNB 源、CF 凭据在位 → 仍走 CNB（CF 只作用于 GitHub 源）",
		env: { ...CNB_ENV, ...CF_ENV },
		expect: "https://api.cnb.cool/org/repo/-/build/logs",
		forbid: ["https://api.cloudflare.com"],
	},
	{
		name: "auto + GitHub 源、有 CF 凭据但 CF 读 403 → 抛 CnbError(403)，不静默回退 GHA",
		env: { ...GH_ENV, ...CF_ENV },
		expectThrow: 403,
		forbid: ["https://api.github.com"],
		cfFail: true,
	},
];

// ---------- 运行 ----------
let failed = 0;
for (const c of cases) {
	hits.length = 0;
	cfFail = Boolean(c.cfFail);
	let err = null;
	try {
		await getBuildLogs(c.env, { event: "push", pageSize: 20 });
	} catch (e) {
		err = e;
	}

	if (c.expectThrow) {
		const threw = err instanceof CnbError && err.status === c.expectThrow;
		const noForbidden = !(c.forbid || []).some((p) => hits.some((u) => u.startsWith(p)));
		const pass = threw && noForbidden;
		if (!pass) failed += 1;
		console.log(
			`[${pass ? "PASS" : "FAIL"}] ${c.name}${pass ? "" : `（err=${err ? err.message : "无"}；hits=${hits.join(" | ") || "无"}）`}`,
		);
		continue;
	}

	const hitOk = (c.expect ? hits.some((u) => u.startsWith(c.expect)) : true) &&
		!(c.forbid || []).some((p) => hits.some((u) => u.startsWith(p)));
	const pass = !err && hitOk;
	if (!pass) failed += 1;
	console.log(
		`[${pass ? "PASS" : "FAIL"}] ${c.name}${pass ? "" : `（${err ? `err=${err.message}` : `hits=${hits.join(" | ") || "无"}`}）`}`,
	);
}

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 组失败`);
process.exit(failed === 0 ? 0 : 1);
