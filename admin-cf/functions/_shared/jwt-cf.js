/**
 * JWT 签发与校验工具（HS256）—— Cloudflare Workers / Web Crypto 版
 *
 * 对应 EdgeOne 版 cloud-functions/_shared/jwt.js 的 CF 改写：
 * Workers 运行时无 node:crypto（nodejs_compat 也不保证 PBKDF2/HMAC 的同步 API），
 * 统一用 Web Crypto。JWT 结构（HS256 + base64url + iat/exp）与 EdgeOne 版完全一致，
 * 两平台签发的 token 在相同 JWT_SECRET 下互相可验（切换部署平台时旧会话仍有效）。
 *
 * 注意：signJwt / verifyJwt 为 async（EdgeOne 版为同步）。
 */

const DEFAULT_TTL = 60 * 60 * 24 * 7; // 7 天

// ---------- base64url 工具（Workers 环境） ----------
function b64url(bytes) {
	let bin = "";
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	return btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function b64urlStr(str) {
	return b64url(new TextEncoder().encode(str));
}
function b64urlToBytes(str) {
	const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
	const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
	const bin = atob(b64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return bytes;
}

// 常量时间比较
function safeEqual(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

async function hmacKey(secret, ops) {
	return crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		ops,
	);
}

/**
 * 签发 JWT。payload 传业务字段（如 { sub }），iat/exp 自动填充。
 * @returns {Promise<string>}
 */
export async function signJwt(payload, secret, ttlSeconds = DEFAULT_TTL) {
	const now = Math.floor(Date.now() / 1000);
	const fullPayload = { ...payload, iat: now, exp: now + ttlSeconds };
	const header = b64urlStr(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const body = b64urlStr(JSON.stringify(fullPayload));
	const signingInput = `${header}.${body}`;
	const key = await hmacKey(secret, ["sign"]);
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput)));
	return `${signingInput}.${b64url(sig)}`;
}

/**
 * 校验 JWT 签名与过期时间，返回 payload 或 null。
 * 失败模式：结构/签名/过期一律返回 null（不抛），便于调用方统一处理。
 * @returns {Promise<object|null>}
 */
export async function verifyJwt(token, secret) {
	const parts = String(token || "").split(".");
	if (parts.length !== 3) return null;
	const [header, body, sigB64] = parts;

	const signingInput = `${header}.${body}`;
	let expected;
	try {
		const key = await hmacKey(secret, ["sign"]);
		expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput)));
	} catch {
		return null;
	}
	let actual;
	try {
		actual = b64urlToBytes(sigB64);
	} catch {
		return null;
	}
	if (!safeEqual(expected, actual)) return null;

	let payload;
	try {
		payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(body)));
	} catch {
		return null;
	}
	if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
	return payload;
}
