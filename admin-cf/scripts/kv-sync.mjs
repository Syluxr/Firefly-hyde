/**
 * KV 数据迁移：EdgeOne admin（现网）→ Cloudflare KV 批量导入文件
 *
 * 背景：两平台 KV 各自独立。切到 CF 部署前，把 EdgeOne 侧用户修改过的 KV 数据
 * 通过 admin 只读端点读出，打包成 Cloudflare KV bulk import 的 JSON，
 * 用 `wrangler kv key bulk` 导入 CF 命名空间（一次切换，无平台侧 KV 遍历 API 依赖）。
 *
 * 只读不写：本脚本不调用任何写端点；CF 侧导入由 wrangler 完成。
 *
 * 覆盖的 KV key（与代码常量一致）：
 *   announcements_all（GET /api/announcements → .announcements）
 *   quotes_all        （GET /api/quotes → .quotes）
 *   devices_all       （GET /api/devices → .devices）
 *   moments_idx + moments_<YYYYMM>（GET /api/moments → .moments 按月 UTC 重分组）
 *   friends_all       （GET /api/public/friends → .friends，公开端点）
 *   friend_applications_all（GET /api/friend-applications → .applications）
 *   site_flags        （GET /api/site-flags → .config）
 *   image_hosting_config（GET /api/image/config → .config）
 *
 * 用法（在 admin-cf/ 下，Node 22+，无第三方依赖）：
 *   node scripts/kv-sync.mjs <EDGEONE_ORIGIN> <USERNAME> <PASSWORD> [--dry-run]
 *   例：node scripts/kv-sync.mjs https://admin.example.com zane '<PASSWORD>'
 * 产物：kv-export.json（{ "<key>": "<JSON 字符串值>" }，CF KV value 为字符串）
 * 导入：npx wrangler kv key bulk FIREFLY_KV --namespace-id <NS_ID> --json kv-export.json --remote
 *       （wrangler 4.x 的 bulk import 子命令/参数以 `npx wrangler kv --help` 为准；
 *        也可在 CF 控制台逐 key 粘贴）
 */

const { resolve } = await import("node:path"); // 顶部统一（下方 main 使用 resolve）

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const positional = args.filter((a) => a !== "--dry-run");
const [BASE_RAW, USERNAME, PASSWORD, OUT = "kv-export.json"] = positional;

if (!BASE_RAW || !USERNAME || !PASSWORD) {
	console.error(
		"用法: node scripts/kv-sync.mjs <EDGEONE_ORIGIN> <USERNAME> <PASSWORD> [OUT_JSON] [--dry-run]",
	);
	process.exit(1);
}

const BASE = BASE_RAW.replace(/\/+$/, "");

// ---------- 极简 cookie jar（与 seed-all.mjs 同做法） ----------
const jar = new Map();
function cookieHeader() {
	return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}
function mergeSetCookie(res) {
	const list =
		typeof res.headers.getSetCookie === "function"
			? res.headers.getSetCookie()
			: [res.headers.get("set-cookie")].filter(Boolean);
	for (const line of list) {
		const first = line.split(";")[0];
		const idx = first.indexOf("=");
		if (idx > 0) jar.set(first.slice(0, idx), first.slice(idx + 1));
	}
}

async function api(method, path, body) {
	const res = await fetch(`${BASE}${path}`, {
		method,
		headers: {
			cookie: cookieHeader(),
			...(body ? { "content-type": "application/json" } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
		redirect: "manual",
	});
	mergeSetCookie(res);
	if (res.status === 302) {
		// EdgeOne 预设域名的访问保护：跟随一次 warm up 拿 eo cookie 后重试
		const loc = res.headers.get("location");
		if (loc) {
			const warm = await fetch(loc.startsWith("http") ? loc : `${BASE}${loc}`, { redirect: "manual" });
			mergeSetCookie(warm);
			return api(method, path, body);
		}
	}
	if (res.status === 401) throw new Error(`401 未登录（${path}）：检查用户名/密码与 Cookie 链路`);
	const text = await res.text();
	let data = null;
	try {
		data = JSON.parse(text);
	} catch {
		data = text;
	}
	if (!res.ok) throw new Error(`HTTP ${res.status}（${method} ${path}）：${String(text).slice(0, 200)}`);
	return data;
}

// ---------- 按月重分组（与 moments/seed.js 的 monthOf 一致：UTC） ----------
function monthOf(dateStr) {
	const d = new Date(dateStr);
	if (Number.isNaN(d.getTime())) return null;
	return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function main() {
	console.log(`[kv-sync] 登录 ${BASE} ...`);
	await api("POST", "/api/auth/login", { username: USERNAME, password: PASSWORD });

	const out = {};

	// 直接映射的资源
	const direct = [
		["announcements", "/api/announcements", "announcements", "announcements_all"],
		["quotes", "/api/quotes", "quotes", "quotes_all"],
		["devices", "/api/devices", "devices", "devices_all"],
		["friend-applications", "/api/friend-applications", "applications", "friend_applications_all"],
	];
	for (const [label, path, field, key] of direct) {
		const data = await api("GET", path);
		out[key] = JSON.stringify(data?.[field] ?? null);
		console.log(`[kv-sync] ${label}：${key} = ${Array.isArray(data?.[field]) ? `${data[field].length} 条` : "对象/空"}`);
	}

	// moments：平铺数组 → 按月分桶 + 索引
	const momentsData = await api("GET", "/api/moments");
	const moments = momentsData?.moments ?? [];
	const byMonth = new Map();
	for (const m of moments) {
		const mk = monthOf(m.date);
		if (!mk) continue;
		if (!byMonth.has(mk)) byMonth.set(mk, []);
		byMonth.get(mk).push(m);
	}
	const months = [...byMonth.keys()].sort((a, b) => (a < b ? 1 : -1)); // 新→旧（与 seed 一致）
	for (const [mk, arr] of byMonth) out[`moments_${mk}`] = JSON.stringify(arr);
	out["moments_idx"] = JSON.stringify({ months, total: moments.length });
	console.log(`[kv-sync] moments：${moments.length} 条 / ${months.length} 个月桶 + moments_idx`);

	// friends（公开端点）
	const friendsData = await api("GET", "/api/public/friends");
	out["friends_all"] = JSON.stringify(friendsData?.friends ?? []);
	console.log(`[kv-sync] friends：${(friendsData?.friends ?? []).length} 条 → friends_all`);

	// 配置类
	const flagsData = await api("GET", "/api/site-flags");
	out["site_flags"] = JSON.stringify(flagsData?.config ?? {});
	console.log(`[kv-sync] site-flags：${Object.keys(flagsData?.config ?? {}).length} 个键 → site_flags`);

	const imageCfgData = await api("GET", "/api/image/config");
	out["image_hosting_config"] = JSON.stringify(imageCfgData?.config ?? {});
	console.log(`[kv-sync] image-hosting：${Object.keys(imageCfgData?.config ?? {}).length} 个键 → image_hosting_config`);

	const lines = [
		`[kv-sync] 导出 ${Object.keys(out).length} 个 key：`,
		...Object.keys(out).map((k) => `  - ${k}（${out[k].length} 字节）`),
	];
	if (DRY) {
		console.log(lines.join("\n"));
		console.log("[kv-sync] --dry-run：未写文件");
		return;
	}
	const { writeFile } = await import("node:fs/promises");
	const outPath = resolve(process.cwd(), OUT);
	await writeFile(outPath, JSON.stringify(out, null, 2), "utf8");
	console.log(lines.join("\n"));
	console.log(`[kv-sync] 已写 ${outPath}`);
	console.log(`[kv-sync] 下一步：npx wrangler kv key bulk FIREFLY_KV --json ${OUT} --remote（参数以 wrangler kv --help 为准）`);
}

main().catch((err) => {
	console.error("[kv-sync] 失败：", err.message || err);
	process.exit(1);
});
