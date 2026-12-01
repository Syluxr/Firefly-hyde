/**
 * POST /api/devices/seed  设备存量数据导入（Edge Functions，Edge Runtime）
 *
 * 同 announcements/seed.js 的理由：KV 只有 Edge 能访问，存量数据经受保护端点写入。
 * 幂等：默认已有数据（对象非空）则跳过；带 ?force=1 强制重种（覆盖）。
 *
 * 种子数据：转自博客 src/data/devices.json（3 类 9 条，2026-07-15 迁移时的快照）。
 *
 * 单文件、零本地 import（避免 545）。
 */

const SESSION_COOKIE = "firefly_admin_token";
const DATA_KEY = "devices_all";

// ---------- 响应封装（内联） ----------
function json(data, status = 200) {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
	});
}
function unauthorized(message = "未登录或会话已过期") {
	return json({ error: message }, 401);
}

// ---------- Cookie（内联） ----------
function readCookie(cookieHeader, name) {
	if (!cookieHeader) return null;
	for (const seg of cookieHeader.split(";")) {
		const [k, ...v] = seg.trim().split("=");
		if (k === name) { const raw = v.join("="); try { return decodeURIComponent(raw); } catch { return raw; } }
	}
	return null;
}

// ---------- JWT 验签（内联，Web Crypto HMAC-SHA256） ----------
function b64urlToBytes(str) {
	const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
	const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
	const bin = atob(b64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return bytes;
}
function timingSafeEqual(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}
async function verifyJwt(token, secret) {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [header, body, sigB64] = parts;
	const signingInput = `${header}.${body}`;
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const expected = new Uint8Array(
		await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput)),
	);
	// 畸形 token 的 base64url 解码会抛异常（atob 遇非法字符），捕获后按验签失败处理，避免 545
	let actual;
	try {
		actual = b64urlToBytes(sigB64);
	} catch {
		return null;
	}
	if (!timingSafeEqual(expected, actual)) return null;
	let payload;
	try {
		payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(body)));
	} catch {
		return null;
	}
	if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
	return payload;
}
async function requireAuth(context) {
	const secret = (context.env?.JWT_SECRET || "").trim();
	if (!secret) return { ok: false, response: json({ error: "server_misconfigured" }, 500) };
	const token = readCookie(context.request.headers.get("cookie"), SESSION_COOKIE);
	if (!token) return { ok: false, response: unauthorized() };
	const payload = await verifyJwt(token, secret);
	if (!payload) return { ok: false, response: unauthorized() };
	return { ok: true, payload };
}

// ---------- KV 辅助 ----------
function getKV(context) {
	// 双平台 KV 探测：Cloudflare 经 context.env.FIREFLY_KV，EdgeOne 经全局变量 firefly_kv
	const cfKv = context?.env?.FIREFLY_KV;
	if (cfKv) return cfKv;
	// biome-ignore lint/correctness/noUndeclaredVariables: firefly_kv 是 EdgeOne KV 绑定的全局变量
	if (typeof firefly_kv !== "undefined" && firefly_kv) return firefly_kv;
	return null;
}

function countDevices(map) {
	let n = 0;
	for (const list of Object.values(map)) {
		if (Array.isArray(list)) n += list.length;
	}
	return n;
}

// ---------- 种子数据 ----------
// 种子已清空（fork 清理）：原内置设备清单为原作者个人设备。
// 请通过后台「资料数据」页面自建内容；本端点保留用于将来灌入自定义种子。
function seedDevices() {
	// 空对象：新 KV 首种不写入任何设备数据（幂等逻辑保持：已有数据时跳过）
	return {};
}

export async function onRequest(context) {
	if (context.request.method !== "POST") {
		return json({ error: "method_not_allowed" }, 405);
	}
	const auth = await requireAuth(context);
	if (!auth.ok) return auth.response;

	const kv = getKV(context);
	if (!kv) {
		return json(
			{ error: "KV 未绑定（FIREFLY_KV / firefly_kv 均不可用），请确认命名空间已绑定且已重新部署" },
			500,
		);
	}

	const url = new URL(context.request.url);
	const force = url.searchParams.get("force") === "1";

	const existing = await kv.get(DATA_KEY, { type: "json" });
	const existingMap =
		existing && typeof existing === "object" && !Array.isArray(existing)
			? existing
			: {};
	const existingCount = countDevices(existingMap);
	if (existingCount > 0 && !force) {
		return json({
			ok: true,
			skipped: true,
			reason: "已有数据，未导入（用 ?force=1 强制重种）",
			total: existingCount,
		});
	}

	const devices = seedDevices();
	await kv.put(DATA_KEY, JSON.stringify(devices));
	return json({
		ok: true,
		seeded: countDevices(devices),
		categories: Object.keys(devices).length,
	});
}
