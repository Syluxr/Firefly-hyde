/**
 * POST /api/auth/login（Cloudflare Pages Functions，Workers 运行时）
 *
 * 对应 EdgeOne 版 cloud-functions/api/auth/login.js 的 CF 改写：
 *   - EdgeOne 用 node:crypto 的 pbkdf2Sync（Edge Runtime Web Crypto 不支持 PBKDF2 才下沉到
 *     Node 20）；CF 的 Web Crypto 原生支持 PBKDF2 deriveBits，直接走 Web Crypto。
 *   - 存储格式不变：pbkdf2$[sha256$]iter$salt$hash（generate-password-hash.mjs 产物通用）。
 *   - JWT 签发用 _shared/jwt-cf.js（Web Crypto HMAC），与 EdgeOne 版同格式。
 *
 * 鉴权：_middleware.js 白名单放行 /api/auth/login，无需登录即可访问。
 *
 * 请求体：{ username, password }
 * 成功：200 + Set-Cookie（httpOnly JWT，7 天）
 * 失败：401
 */

import { signJwt } from "../../_shared/jwt-cf.js";

const SESSION_COOKIE = "firefly_admin_token";
const DEFAULT_MAX_AGE = 60 * 60 * 24 * 7; // 7 天

// ---------- 登录失败限流（防暴力破解） ----------
//
// 为什么必须有：/api/auth/login 在中间件白名单内，任何人不带凭证即可调用。
// 没有限流时，攻击者可对单个已知用户名无限次猜测密码；PBKDF2 只提高单次成本，
// 不阻止持续尝试（CF 免费/付费层也不对 Pages Functions 做自动限流）。
//
// 策略：按「IP + 用户名」分桶，15 分钟窗口内失败 5 次即 429。
// 只统计失败（成功登录清零），避免正常用户被自己前几次手误锁死。
const RL_PREFIX = "login_rl_";
const RL_MAX_FAILS = 5;
const RL_WINDOW_MS = 15 * 60 * 1000;

function getClientIp(context) {
	const h = context.request.headers;
	// cf-connecting-ip 由边缘写入、客户端不可伪造（优先于可伪造的 x-forwarded-for）
	const cfIp = h.get("cf-connecting-ip");
	if (cfIp) return cfIp.trim();
	const xff = h.get("x-forwarded-for");
	if (xff) {
		const first = xff.split(",")[0].trim();
		if (first) return first;
	}
	return "unknown";
}

async function hashKey(s) {
	const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
	const bytes = new Uint8Array(buf);
	let hex = "";
	for (let i = 0; i < 16; i++) hex += bytes[i].toString(16).padStart(2, "0");
	return hex;
}

async function readFailState(kv, key) {
	const now = Date.now();
	if (!kv) return { key, count: 0, windowStart: now };
	try {
		const rec = await kv.get(key, { type: "json" });
		if (!rec || typeof rec !== "object") return { key, count: 0, windowStart: now };
		const start = Number(rec.windowStart) || now;
		if (now - start >= RL_WINDOW_MS) return { key, count: 0, windowStart: now };
		return { key, count: Number(rec.count) || 0, windowStart: start };
	} catch {
		// KV 短暂不可用时降级放行，避免锁死后台登录
		return { key, count: 0, windowStart: now };
	}
}

async function bumpFail(kv, state) {
	if (!kv) return;
	try {
		await kv.put(
			state.key,
			JSON.stringify({ count: (state.count || 0) + 1, windowStart: state.windowStart }),
			{ expirationTtl: Math.ceil(RL_WINDOW_MS / 1000) },
		);
	} catch {
		// 限流写入失败不影响错误响应
	}
}

async function clearFail(kv, key) {
	if (!kv) return;
	try {
		await kv.delete(key);
	} catch {
		// 清限流失败不影响登录成功
	}
}

// ---------- Web Crypto PBKDF2（替代 node:crypto pbkdf2Sync） ----------

function b64decode(str) {
	const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
	const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
	const bin = atob(b64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return bytes;
}

// 常量时间比较
function timingSafeEqual(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

// 校验密码：兼容 4 段 pbkdf2$iter$salt$hash 和 5 段 pbkdf2$sha256$iter$salt$hash
async function verifyPassword(password, stored) {
	const parts = String(stored || "").trim().split("$");
	if (parts.length < 4 || parts[0] !== "pbkdf2") return false;

	let iterations;
	let saltB64;
	let hashB64;

	if (parts.length === 5 && parts[1] === "sha256") {
		iterations = Number.parseInt(parts[2], 10);
		saltB64 = parts[3];
		hashB64 = parts[4];
	} else if (parts.length === 4) {
		iterations = Number.parseInt(parts[1], 10);
		saltB64 = parts[2];
		hashB64 = parts[3];
	} else {
		return false;
	}

	if (!Number.isFinite(iterations) || iterations < 1000) return false;

	let salt;
	let expected;
	try {
		salt = b64decode(saltB64);
		expected = b64decode(hashB64);
	} catch {
		return false;
	}
	if (expected.length === 0) return false;

	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(password),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const actual = new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: "PBKDF2", hash: "SHA-256", salt, iterations },
			key,
			expected.length * 8,
		),
	);
	return timingSafeEqual(actual, expected);
}

function buildSessionCookie(token, isHttps) {
	const parts = [
		`${SESSION_COOKIE}=${encodeURIComponent(token)}`,
		"Path=/",
		`Max-Age=${DEFAULT_MAX_AGE}`,
		"HttpOnly",
	];
	if (isHttps) parts.push("Secure");
	parts.push("SameSite=Strict");
	return parts.join("; ");
}

function json(body, status = 200, extraHeaders = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			...extraHeaders,
		},
	});
}

export async function onRequest(context) {
	const { request, env } = context;
	if (request.method !== "POST") {
		return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
	}

	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: "请求体解析失败" }, 400);
	}

	const username = typeof body?.username === "string" ? body.username.trim() : "";
	const password = typeof body?.password === "string" ? body.password : "";
	if (!username || !password) {
		return json({ error: "用户名和密码必填" }, 400);
	}

	const expectedUsername = (env.ADMIN_USERNAME || "").trim();
	const passwordHash = (env.ADMIN_PASSWORD_HASH || "").trim();
	const jwtSecret = (env.JWT_SECRET || "").trim();

	if (!expectedUsername || !passwordHash || !jwtSecret) {
		return json({ error: "服务器缺少认证配置" }, 500);
	}

	const enc = new TextEncoder();
	const usernameOk = timingSafeEqual(enc.encode(username), enc.encode(expectedUsername));

	// 限流键：IP + 用户名（用户名归一化，避免大小写变体绕过）
	const kv = env.FIREFLY_KV;
	const rlKey = `${RL_PREFIX}${await hashKey(`${getClientIp(context)}|${username.toLowerCase()}`)}`;
	const rlState = await readFailState(kv, rlKey);
	if (rlState.count >= RL_MAX_FAILS) {
		return json(
			{ error: "尝试次数过多，请稍后再试" },
			429,
			{ "Retry-After": String(Math.ceil(RL_WINDOW_MS / 1000)) },
		);
	}

	const passwordOk = await verifyPassword(password, passwordHash);

	if (!usernameOk || !passwordOk) {
		await bumpFail(kv, rlState);
		return json({ error: "用户名或密码错误" }, 401);
	}

	// 登录成功清零该分桶，避免历史失败影响后续登录
	await clearFail(kv, rlKey);

	const token = await signJwt({ sub: username }, jwtSecret);
	const isHttps = new URL(request.url).protocol === "https:";

	return json({ ok: true, username }, 200, { "Set-Cookie": buildSessionCookie(token, isHttps) });
}
