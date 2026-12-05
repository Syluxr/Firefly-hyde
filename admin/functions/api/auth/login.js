/**
 * POST /api/auth/login（统一后台路由，单文件、零本地 import）
 *
 * 密码与 JWT 全部走 Web Crypto（两平台运行时均支持 PBKDF2 / HMAC-SHA256）：
 *   - 存储格式不变：pbkdf2$[sha256$]iter$salt$hash（generate-password-hash.mjs 产物通用）
 *   - JWT 签发内联（与 _shared/jwt.js 同结构：HS256 + base64url + iat/exp），
 *     零本地 import 保证 EdgeOne 拆分器把它归入 edge-functions（Edge 运行时可访问 KV），
 *     CF Workers 侧由路由表直接调用，行为不变。
 *
 * 限流状态写 KV（双平台探测：CF 经 env.FIREFLY_KV，EdgeOne 经全局 firefly_kv）。
 * 鉴权：_middleware.js 白名单放行 /api/auth/login，无需登录即可访问。
 *
 * 请求体：{ username, password }
 * 成功：200 + Set-Cookie（httpOnly JWT，7 天）
 * 失败：401
 */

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
	// eo-connecting-ip 由 EdgeOne 边缘加速写入、客户端不可伪造（优先）
	const eoIp = h.get("eo-connecting-ip");
	if (eoIp) return eoIp.trim();
	// 平台注入的 clientIp（EdgeOne / 独立服务器）同样可信，优先于 XFF
	if (context.clientIp) return String(context.clientIp).trim();
	const realIp = h.get("x-real-ip");
	if (realIp) return realIp.trim();
	const xff = h.get("x-forwarded-for");
	if (xff) {
		const first = xff.split(",")[0].trim();
		if (first) return first;
	}
	return "unknown";
}

function getKV(context) {
	// 双运行时 KV 探测：独立服务器经 context.env.FIREFLY_KV，EdgeOne 经全局变量 firefly_kv
	const envKv = context?.env?.FIREFLY_KV;
	if (envKv) return envKv;
	// biome-ignore lint/correctness/noUndeclaredVariables: firefly_kv 是 EdgeOne KV 绑定的全局变量
	if (typeof firefly_kv !== "undefined" && firefly_kv) return firefly_kv;
	return null;
}

// ---------- HS256 JWT 签发（内联；结构与 _shared/jwt.js 一致，同 secret 下互相可验） ----------
function b64urlEncode(bytes) {
	let bin = "";
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	return btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function signJwt(payload, secret, ttlSeconds = DEFAULT_MAX_AGE) {
	const now = Math.floor(Date.now() / 1000);
	const fullPayload = { ...payload, iat: now, exp: now + ttlSeconds };
	const header = b64urlEncode(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const body = b64urlEncode(new TextEncoder().encode(JSON.stringify(fullPayload)));
	const signingInput = `${header}.${body}`;
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = new Uint8Array(
		await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput)),
	);
	return `${signingInput}.${b64urlEncode(sig)}`;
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
	const kv = getKV(context);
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
	const forwardedProto = (request.headers.get("x-forwarded-proto") || "")
		.split(",")[0]
		.trim()
		.toLowerCase();
	const isHttps = new URL(request.url).protocol === "https:" || forwardedProto === "https";

	return json({ ok: true, username }, 200, { "Set-Cookie": buildSessionCookie(token, isHttps) });
}
