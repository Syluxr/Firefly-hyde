/**
 * /api/image/list  已上传图片列表（Edge Functions，Edge Runtime）
 *
 *   GET ?marker=<offset 游标> → { items: [{key,url,fsize,putTimeMs,mimeType}], marker, hasMore }
 *
 * 按图床提供方分发：
 *   - edgeone：服务端代理 EdgeOne-Imgbed（CNB 图床）的图片记录接口
 *     （GET {edgeoneUrl}/image-records，服务端分页 limit/offset），
 *     图床访问密码（可选 SITE_PASSWORD）在服务端换 Bearer token，凭据不出后端；
 *     记录 {id,url,size,type,createdAt} 统一映射为 {key,url,fsize,mimeType,putTimeMs}。
 *   - repo / custom：不提供服务端列表，返回 400 + 管理指引（仓库图在 git 仓库管理，
 *     外部图床到其自身后台管理）。
 *
 * 单文件零本地 import（Edge 多模块 import 会 545，见 docs/admin-console-plan.md 十三章坑 12/15）。
 */

import { listCustomImages } from "../../_shared/custom-images.js";
import { listRepoImages } from "../../_shared/repo-images.js";

const SESSION_COOKIE = "firefly_admin_token";
const CONFIG_KEY = "image_hosting_config";
const PAGE_LIMIT = 50;
const IMGBED_TIMEOUT_MS = 15000;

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
	if (!password) return { ok: true, token: null }; // 开放图床：记录接口无需鉴权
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

async function handleList(context) {
	const auth = await requireAuth(context);
	if (!auth.ok) return auth.response;

	const kv = getKV(context);
	if (!kv) return json({ error: "KV 未绑定：FIREFLY_KV 全局变量不可用" }, 500);
	const config = await kv.get(CONFIG_KEY, { type: "json" });
	if (!config) return badRequest("图床未配置：请先在系统设置 → 图床中完成配置");

	const offsetValue = Number(new URL(context.request.url).searchParams.get("marker") || 0);
	if (!Number.isSafeInteger(offsetValue) || offsetValue < 0) return badRequest("分页游标无效");
	if (config.provider === "repo") return json(await listRepoImages(context.env, config, offsetValue, PAGE_LIMIT));
	if (config.provider === "custom") return json(await listCustomImages(config, offsetValue, PAGE_LIMIT));
	if (config.provider !== "edgeone" || !config.edgeoneUrl) return badRequest("请先配置图床地址");

	const base = String(config.edgeoneUrl).replace(/\/+$/, "");
	const authResult = await getImgbedToken(config);
	if (!authResult.ok) return json({ error: authResult.error }, 502);
	const token = authResult.token;

	// 服务端分页：marker 为下一页 offset（字符串游标，前端原样带回）
	const url = new URL(context.request.url);
	const offset = Math.max(0, Number(url.searchParams.get("marker")) || 0);
	const qs = new URLSearchParams();
	qs.set("sort", "createdAt");
	qs.set("dir", "desc");
	qs.set("limit", String(PAGE_LIMIT));
	qs.set("offset", String(offset));

	const headers = {};
	if (token) headers.Authorization = `Bearer ${token}`;
	const resp = await fetchWithTimeout(`${base}/image-records?${qs.toString()}`, { headers });

	let body = null;
	try {
		body = await resp.json();
	} catch {
		// 非 JSON 响应
	}
	if (!resp.ok || body?.code !== 0) {
		if (resp.status === 401) {
			return json({ error: "图床鉴权失败：请在「图床配置」中填写图床访问密码后保存" }, 502);
		}
		const msg = body?.msg || `图床列表接口返回 ${resp.status}`;
		return json({ error: `拉取图片列表失败：${msg}` }, 502);
	}

	const records = Array.isArray(body?.data?.records) ? body.data.records : [];
	const total = typeof body?.data?.total === "number" ? body.data.total : records.length;
	const items = records.map((r) => ({
		key: String(r?.id ?? ""),
		url: String(r?.url ?? ""),
		fsize: typeof r?.size === "number" ? r.size : 0,
		putTimeMs: typeof r?.createdAt === "number" ? r.createdAt : 0,
		mimeType: typeof r?.type === "string" ? r.type : "",
	}));
	const hasMore = offset + records.length < total;

	return json({
		items,
		marker: hasMore ? String(offset + records.length) : "",
		hasMore,
	});
}

export async function onRequestGet(context) {
	try { return await handleList(context); }
	catch (error) { return json({ error: error.message || "图片列表获取失败" }, error.status || 502); }
}
