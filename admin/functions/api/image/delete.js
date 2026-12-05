/**
 * /api/image/delete  删除图片（Edge Functions，Edge Runtime）
 *
 *   POST { key } → { ok, key }
 *
 * 按图床提供方分发：
 *   - edgeone：服务端代理 EdgeOne-Imgbed 的图片记录删除接口
 *     （DELETE {edgeoneUrl}/image-records?id=<key>&purge=1，彻底删除并联动清理源文件），
 *     图床访问密码（可选 SITE_PASSWORD）在服务端换 Bearer token，凭据不出后端。
 *     key 为记录 id（列表接口返回的 key 字段），白名单字符校验防参数注入。
 *   - repo / custom：不提供服务端删除，返回 400 + 管理指引。
 *
 * 单文件零本地 import（Edge 多模块 import 会 545，见 docs/admin-console-plan.md 十三章坑 12/15）。
 */

import { deleteCustomImage } from "../../_shared/custom-images.js";
import { deleteRepoImage } from "../../_shared/repo-images.js";

const SESSION_COOKIE = "firefly_admin_token";
const CONFIG_KEY = "image_hosting_config";
const IMGBED_TIMEOUT_MS = 20000;

// ---------- 响应封装（内联） ----------
function json(data, status = 200, extraHeaders = {}) {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders },
	});
}
function unauthorized(message = "未登录或会话已过期") {
	return json({ error: message }, 401);
}
function badRequest(message) {
	return json({ error: message }, 400);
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
// 常量时间比较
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

// ---------- EdgeOne-Imgbed 鉴权（开放图床返回 null；设了 SITE_PASSWORD 时换 Bearer token） ----------
async function fetchWithTimeout(url, init = {}) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), IMGBED_TIMEOUT_MS);
	try {
		return await fetch(url, { ...init, signal: ctrl.signal });
	} finally {
		clearTimeout(timer);
	}
}

// 返回 { ok: true, token } 或 { ok: false, error }；开放图床（未设 SITE_PASSWORD）token 为 null
async function getImgbedToken(config) {
	const base = String(config.edgeoneUrl || "").replace(/\/+$/, "");
	const password = String(config.edgeonePassword || "").trim();
	if (!password) return { ok: true, token: null };
	let resp;
	try {
		resp = await fetchWithTimeout(`${base}/api/auth/verify`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ password }),
		});
	} catch {
		return { ok: false, error: "连接图床失败：请检查站点地址是否可达" };
	}
	let body = null;
	try {
		body = await resp.json();
	} catch {
		// 非 JSON 响应按鉴权失败处理
	}
	if (!resp.ok || body?.code !== 0) {
		return {
			ok: false,
			error: `图床鉴权失败（HTTP ${resp.status}）：${body?.msg || "请检查站点地址与访问密码"}`,
		};
	}
	const token = body?.data?.token;
	if (!token || typeof token !== "string") {
		return { ok: false, error: "图床鉴权未返回 token，请确认站点地址与访问密码" };
	}
	return { ok: true, token };
}

async function handleDelete(context) {
	const auth = await requireAuth(context);
	if (!auth.ok) return auth.response;

	let body;
	try {
		body = await context.request.json();
	} catch {
		return badRequest("请求体解析失败");
	}
	const key = typeof body?.key === "string" ? body.key.trim() : "";
	if (!key || key.length > 1024) return badRequest("图片标识无效");

	const kv = getKV(context);
	if (!kv) return json({ error: "KV 未绑定：FIREFLY_KV 全局变量不可用" }, 500);
	const config = await kv.get(CONFIG_KEY, { type: "json" });
	if (!config) return badRequest("图床未配置：请先在系统设置 → 图床中完成配置");

	if (config.provider === "repo") {
		await deleteRepoImage(context.env, config, key);
		return json({ ok: true, key });
	}
	if (config.provider === "custom") {
		await deleteCustomImage(config, key);
		return json({ ok: true, key });
	}
	if (config.provider !== "edgeone" || !config.edgeoneUrl) return badRequest("请先配置图床地址");
	if (!/^[A-Za-z0-9_]{1,128}$/.test(key)) return badRequest("非法的图片记录 ID");

	const base = String(config.edgeoneUrl).replace(/\/+$/, "");
	const authResult = await getImgbedToken(config);
	if (!authResult.ok) return json({ error: authResult.error }, 502);

	// 彻底删除：imgbed 服务端联动删除源文件（CNB/S3），全部成功才删记录；
	// 源文件删除失败时记录保留在 imgbed 回收站可重试（sourceFailed > 0）
	const qs = new URLSearchParams();
	qs.set("id", key);
	qs.set("purge", "1");
	const headers = {};
	if (authResult.token) headers.Authorization = `Bearer ${authResult.token}`;

	const resp = await fetchWithTimeout(`${base}/image-records?${qs.toString()}`, {
		method: "DELETE",
		headers,
	});
	let respBody = null;
	try {
		respBody = await resp.json();
	} catch {
		// 非 JSON 响应
	}
	if (!resp.ok || respBody?.code !== 0) {
		if (resp.status === 401) {
			return json({ error: "图床鉴权失败：请在「图床配置」中填写图床访问密码后保存" }, 502);
		}
		const msg = respBody?.msg || `图床删除接口返回 ${resp.status}`;
		return json({ error: `删除失败：${msg}` }, 502);
	}
	// 彻底删除失败（源文件残留）：如实上报，记录仍在图床回收站可重试
	if (typeof respBody?.data?.sourceFailed === "number" && respBody.data.sourceFailed > 0) {
		return json(
			{ error: "源文件删除失败，图片已移入图床回收站（30 天内可重试彻底删除）" },
			502,
		);
	}

	return json({ ok: true, key });
}

export async function onRequestPost(context) {
	try { return await handleDelete(context); }
	catch (error) { return json({ error: error.message || "图片删除失败" }, error.status || 502); }
}
