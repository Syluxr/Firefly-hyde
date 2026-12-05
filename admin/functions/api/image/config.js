/**
 * /api/image/config  图床业务配置读写（Edge Functions，Edge Runtime）
 *
 *   GET  读业务配置（供配置页回显 + 上传组件取域名/前缀），KV 无数据时返回默认值
 *   PUT  存业务配置（字段白名单校验，非法值 400）
 *
 * 存储设计：配置存 KV 单 key `image_hosting_config`。各提供方凭据只存本站 KV（登录后台可读）；
 * provider=repo 无第三方凭据；provider=edgeone 的 PicGo 上传码 / 图床访问密码存本 KV；
 * provider=custom 的外部图床 Token / 上传码存本 KV。
 * 配置模型：{ provider, repoDir, customUrl, customToken, customAuthMode, customFileField,
 *   customUrlField, edgeoneUrl, edgeoneToken, edgeonePassword,
 *   maxSizeMB, enabled, convertEnabled, convertFormat }
 *
 * 七牛提供方与其 bucket/domain/region/prefix 字段已于 2026-12 移除：旧 KV 数据中的
 * 七牛字段被白名单忽略，provider=qiniu 自动回退为 custom 且保持 enabled=false，避免误传。
 *
 * 为什么放 Edge Functions + 单文件零本地 import：KV 只有 Edge 能访问，而 Edge 多模块
 * import 会 545 且无日志（见 docs/admin-console-plan.md 十三章坑 12/15）。同 quotes/index.js，
 * JWT 验签（Web Crypto HMAC-SHA256）、KV 访问、响应封装全部内联。
 */

const SESSION_COOKIE = "firefly_admin_token";
const DATA_KEY = "image_hosting_config";

// 图床提供方白名单：repo=直接提交进仓库静态目录（无图床）；custom=外部图床（兼容 CloudFlare-ImgBed 等）；
// edgeone=EdgeOne-Imgbed（CNB 图床：PicGo 兼容上传 + 图片记录管理）
const PROVIDERS = ["repo", "custom", "edgeone"];
// 缺省提供方：外部图床（上传默认关闭，需先填写接口地址）
const DEFAULT_PROVIDER = "custom";

// 外部图床认证传递方式：header=Authorization Bearer；query=?authCode=...
const CUSTOM_AUTH_MODES = ["header", "query"];

// 上传时转换的目标格式白名单（转码在浏览器本地做，这里只存偏好）
const CONVERT_FORMATS = ["webp", "avif"];

// 默认配置：未配置时 GET 返回它；enabled 默认 false，防止半配置状态上传失败
const DEFAULT_CONFIG = {
	provider: DEFAULT_PROVIDER,
	repoDir: "public/images/uploads/",
	customUrl: "",
	customToken: "",
	customManageToken: "",
	customAuthMode: "header",
	customFileField: "file",
	customUrlField: "",
	edgeoneUrl: "",
	edgeoneToken: "",
	edgeonePassword: "",
	maxSizeMB: 10,
	enabled: false,
	convertEnabled: false,
	convertFormat: "webp",
};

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

// ---------- 配置规整与校验 ----------
// 只接受白名单字段；未下发的 provider 专属字段从 existing 保留（切换 provider 不丢原配置）。
// 返回 { config } 或 { error }
function normalizeConfig(input, existing = DEFAULT_CONFIG) {
	if (!input || typeof input !== "object") return { error: "请求体必须是配置对象" };

	// 七牛为已移除的旧提供方：存量配置一律回退缺省值（并关闭上传，防半配置误传）
	const rawProvider =
		input.provider === undefined ? existing.provider || DEFAULT_PROVIDER : input.provider;
	let provider =
		typeof rawProvider === "string" && PROVIDERS.includes(rawProvider)
			? rawProvider
			: rawProvider === "qiniu"
				? DEFAULT_PROVIDER
				: null;
	if (provider === null) {
		return { error: `图床提供方必须是 ${PROVIDERS.join(" / ")} 之一` };
	}

	// repo 模式目标目录：强制落在 public/ 下，防目录穿越或误写源码
	let repoDir =
		input.repoDir === undefined
			? String(existing.repoDir || DEFAULT_CONFIG.repoDir)
			: typeof input.repoDir === "string"
				? input.repoDir.trim()
				: "";
	repoDir = repoDir.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
	if (repoDir === "") repoDir = "public/images/uploads";
	if (repoDir !== "public" && !repoDir.startsWith("public/")) {
		return { error: "仓库图片目录必须位于 public/ 下（例如 public/images/uploads/）" };
	}
	if (repoDir.includes("..") || /[:*?"<>|]/.test(repoDir)) {
		return { error: "仓库图片目录不能包含 .. 或非法路径字符" };
	}
	repoDir = `${repoDir}/`;

	// custom 外部图床字段
	const customUrl =
		input.customUrl === undefined
			? String(existing.customUrl || "")
			: typeof input.customUrl === "string"
				? input.customUrl.trim()
				: "";
	if (customUrl !== "" && !/^https?:\/\//.test(customUrl)) {
		return { error: "外部图床上传接口地址必须以 http:// 或 https:// 开头" };
	}

	const customToken =
		input.customToken === undefined
			? String(existing.customToken || "")
			: typeof input.customToken === "string"
				? input.customToken.trim()
				: "";

	const customAuthMode =
		input.customAuthMode === undefined
			? String(existing.customAuthMode || "header")
			: typeof input.customAuthMode === "string"
				? input.customAuthMode
				: "";
	if (!CUSTOM_AUTH_MODES.includes(customAuthMode)) {
		return { error: `认证方式必须是 ${CUSTOM_AUTH_MODES.join(" / ")} 之一` };
	}

	const customFileField =
		(input.customFileField === undefined
			? String(existing.customFileField || "file")
			: typeof input.customFileField === "string"
				? input.customFileField.trim()
				: "") || "file";

	const customUrlField =
		input.customUrlField === undefined
			? String(existing.customUrlField || "")
			: typeof input.customUrlField === "string"
				? input.customUrlField.trim()
				: "";

	// edgeone（EdgeOne-Imgbed / CNB 图床）字段
	const edgeoneUrl =
		(input.edgeoneUrl === undefined
			? String(existing.edgeoneUrl || "")
			: typeof input.edgeoneUrl === "string"
				? input.edgeoneUrl.trim()
				: "").replace(/\/+$/, "");
	if (edgeoneUrl !== "" && !/^https?:\/\//.test(edgeoneUrl)) {
		return { error: "图床站点地址必须以 http:// 或 https:// 开头" };
	}
	const edgeoneToken =
		input.edgeoneToken === undefined
			? String(existing.edgeoneToken || "")
			: typeof input.edgeoneToken === "string"
				? input.edgeoneToken.trim()
				: "";
	const edgeonePassword =
		input.edgeonePassword === undefined
			? String(existing.edgeonePassword || "")
			: typeof input.edgeonePassword === "string"
				? input.edgeonePassword.trim()
				: "";

	const maxSizeMB = Number(input.maxSizeMB);
	if (!Number.isFinite(maxSizeMB) || maxSizeMB < 1 || maxSizeMB > 100) {
		return { error: "上传大小上限必须是 1~100 之间的数字（MB）" };
	}

	const enabled = input.enabled === true && rawProvider !== "qiniu";
	// 启用时按 provider 检查硬前提
	if (enabled) {
		if (provider === "custom" && customUrl === "") {
			return { error: "启用外部图床前必须先填写上传接口地址" };
		}
		if (provider === "edgeone" && edgeoneUrl === "") {
			return { error: "启用 EdgeOne-Imgbed 图床前必须先填写站点地址" };
		}
	}

	const convertEnabled = input.convertEnabled === true;
	// 开关关闭时前端字段会卸载不下发 convertFormat，此处兜底保留或默认 webp
	const convertFormat = CONVERT_FORMATS.includes(input.convertFormat)
		? input.convertFormat
		: CONVERT_FORMATS.includes(existing.convertFormat)
			? existing.convertFormat
			: "webp";

	return {
		config: {
			provider,
			repoDir,
			customUrl,
			customToken,
			customManageToken: String(input.customManageToken === undefined ? existing.customManageToken || "" : input.customManageToken).trim(),
			customAuthMode,
			customFileField,
			customUrlField,
			edgeoneUrl,
			edgeoneToken,
			edgeonePassword,
			maxSizeMB: Math.round(maxSizeMB),
			enabled,
			convertEnabled,
			convertFormat,
		},
	};
}

// ---------- 读配置（GET） ----------
async function handleGet(_context, kv) {
	const stored = await kv.get(DATA_KEY, { type: "json" });
	// 与默认值合并：日后新增配置项时，旧 KV 数据也能补全字段
	const merged = stored && typeof stored === "object" ? { ...DEFAULT_CONFIG, ...stored } : DEFAULT_CONFIG;
	const config = Object.fromEntries(Object.keys(DEFAULT_CONFIG).map((key) => [key, merged[key]]));
	// 七牛旧配置读回时回退缺省值，避免前端出现已移除的提供方
	if (!PROVIDERS.includes(config.provider)) {
		config.provider = DEFAULT_PROVIDER;
		config.enabled = false;
	}
	return json(config);
}

// ---------- 存配置（PUT） ----------
async function handlePut(context, kv) {
	let body;
	try {
		body = await context.request.json();
	} catch {
		return badRequest("请求体解析失败");
	}
	const stored = await kv.get(DATA_KEY, { type: "json" });
	const existing =
		stored && typeof stored === "object" ? { ...DEFAULT_CONFIG, ...stored } : DEFAULT_CONFIG;
	const result = normalizeConfig(body, existing);
	if (result.error) return badRequest(result.error);

	await kv.put(DATA_KEY, JSON.stringify(result.config));
	return json({ ok: true, config: result.config });
}

export async function onRequest(context) {
	const auth = await requireAuth(context);
	if (!auth.ok) return auth.response;

	const kv = getKV(context);
	if (!kv) {
		return json(
			{ error: "KV 未绑定（FIREFLY_KV / firefly_kv 均不可用），请确认命名空间已绑定且已重新部署" },
			500,
		);
	}

	const method = context.request.method;
	if (method === "GET") return handleGet(context, kv);
	if (method === "PUT") return handlePut(context, kv);
	return json({ error: "method_not_allowed" }, 405, { Allow: "GET, PUT" });
}
