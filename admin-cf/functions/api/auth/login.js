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
	const parts = String(stored).split("$");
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

	const salt = b64decode(saltB64);
	const expected = b64decode(hashB64);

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

function buildSessionCookie(token) {
	return [
		`${SESSION_COOKIE}=${encodeURIComponent(token)}`,
		"Path=/",
		`Max-Age=${DEFAULT_MAX_AGE}`,
		"HttpOnly",
		"Secure",
		"SameSite=Strict",
	].join("; ");
}

function json(body, status = 200, extraHeaders = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
	});
}

export async function onRequest(context) {
	const { request, env } = context;
	if (request.method !== "POST") {
		return json({ error: "method_not_allowed" }, 405);
	}

	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: "请求体解析失败" }, 400);
	}

	const username = body?.username?.trim();
	const password = body?.password;
	if (!username || !password) {
		return json({ error: "用户名和密码必填" }, 400);
	}

	const expectedUsername = env.ADMIN_USERNAME;
	const passwordHash = env.ADMIN_PASSWORD_HASH;
	const jwtSecret = env.JWT_SECRET;

	if (!expectedUsername || !passwordHash || !jwtSecret) {
		return json({ error: "服务器缺少认证配置" }, 500);
	}

	const usernameOk = username === expectedUsername;
	const passwordOk = await verifyPassword(password, passwordHash);

	if (!usernameOk || !passwordOk) {
		return json({ error: "用户名或密码错误" }, 401);
	}

	const token = await signJwt({ sub: username }, jwtSecret);

	return json({ ok: true, username }, 200, { "Set-Cookie": buildSessionCookie(token) });
}
