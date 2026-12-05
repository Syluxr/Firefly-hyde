/**
 * /api/image/repo  图片直接提交进仓库（provider=repo，无图床）
 *
 *   POST body: { name: string, mime: string, dataBase64: string }
 *     name     —— 原始文件名（仅用于推导扩展名，最终名会重写为时间戳随机名）
 *     mime     —— 图片 MIME（image/png 等）
 *     dataBase64 —— 图片字节的 base64（可带 data: 前缀，前端 FileReader 产物）
 *
 * 行为：校验图床配置（provider=repo 且 enabled）→ 大小上限 → 扩展名白名单 →
 *       生成不冲突的文件名 → git 提交到 <repoDir><finalName>（public/ 下，随博客构建发布）
 *       → 返回 { url, key, commit }，url 为站内相对路径（如 /images/uploads/xxx.webp）
 *
 * 读写分离说明：仓库图片同样走 git 写通道（与文章保存一致），因此 CF 端受 30s
 * wall-clock 与 shallow clone 内存约束；EdgeOne 云函数无 KV，读不到图床配置时直接
 * 返回明确错误（该能力仅 CF 端可用）。
 *
 * 统一后台路由（admin/functions/api/image/repo.js），不得 import node:* 内置模块（CF Workers 不可用）。
 */
import { commitAndPush, GitOpError, writeRepoFile } from "../../_shared/git.js";
import { requireAuth } from "../../_shared/requireAuth.js";
import {
	badRequest,
	errorResponse,
	jsonResponse,
	methodNotAllowed,
} from "../../_shared/response.js";

const DATA_KEY = "image_hosting_config";

// 允许的图片扩展名（与前端 accept/转码产物对齐）
// 注意：刻意不含 svg——SVG 可携带 <script>，上传后与后台同域部署时会构成同源 XSS 通道
const EXT_BY_MIME = {
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
	"image/avif": "avif",
	"image/gif": "gif",
	"image/bmp": "bmp",
	"image/x-icon": "ico",
	"image/vnd.microsoft.icon": "ico",
};
const EXT_BY_NAME = /\.(jpe?g|png|webp|avif|gif|bmp|ico)$/i;

// 缺省 provider 与 config.js 保持一致（custom），仅用于 KV 无数据时的合并兜底
const DEFAULT_CONFIG = { provider: "custom", enabled: false, maxSizeMB: 10, repoDir: "public/images/uploads/" };

function resolveExt(name, mime) {
	const lower = String(mime || "").toLowerCase();
	if (EXT_BY_MIME[lower]) return EXT_BY_MIME[lower];
	const m = EXT_BY_NAME.exec(String(name || "").trim());
	return m ? m[1].toLowerCase() : "";
}

// 只保留安全字符，去掉目录部分与非法路径字符
function sanitizeBaseName(name) {
	const base = String(name || "")
		.split(/[\\/]/)
		.pop()
		.trim()
		.replace(/\.[^.]+$/, "")
		.replace(/[^\w.\-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "");
	return base.slice(0, 40);
}

function pad2(n) {
	return String(n).padStart(2, "0");
}

// 时间戳 + 随机后缀，避免同名覆盖
function makeFinalName(base, ext) {
	const d = new Date();
	const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(
		d.getHours(),
	)}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
	let rand = "";
	const arr = new Uint8Array(3);
	crypto.getRandomValues(arr);
	for (const b of arr) rand += b.toString(16).padStart(2, "0");
	return `${base ? `${base}-` : ""}${stamp}-${rand}.${ext}`;
}

function base64ToBytes(dataBase64, maxBytes) {
	let raw = String(dataBase64 || "").trim();
	const comma = raw.indexOf(",");
	if (/^data:/i.test(raw) && comma !== -1) raw = raw.slice(comma + 1);
	raw = raw.replace(/\s+/g, "");
	if (!raw) return { error: "empty" };
	// 解码前按 base64 长度先做上限拦阻，避免超大载荷在 Worker 内存里先 atob 再拒
	if (maxBytes && Math.floor((raw.length * 3) / 4) > maxBytes + 3) {
		return { error: "too_large" };
	}
	let bin;
	try {
		bin = atob(raw);
	} catch {
		return { error: "invalid" };
	}
	if (maxBytes && bin.length > maxBytes) {
		return { error: "too_large" };
	}
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return { bytes };
}

// public/images/uploads/xxx.webp → /images/uploads/xxx.webp（Astro 将 public/ 映射到站点根 /）
function toPublicUrl(absPath) {
	const stripped = String(absPath || "").replace(/^\/+/, "").replace(/^public(?=\/|$)/, "");
	return stripped.startsWith("/") ? stripped : `/${stripped}`;
}

function getKV(context) {
	// 双平台 KV 探测：Cloudflare 经 context.env.FIREFLY_KV，EdgeOne 经全局变量 firefly_kv
	const cfKv = context?.env?.FIREFLY_KV;
	if (cfKv) return cfKv;
	// biome-ignore lint/correctness/noUndeclaredVariables: firefly_kv 是 EdgeOne KV 绑定的全局变量
	if (typeof firefly_kv !== "undefined" && firefly_kv) return firefly_kv;
	return null;
}

async function readConfig(context) {
	const kv = getKV(context);
	if (!kv) return null;
	const stored = await kv.get(DATA_KEY, { type: "json" });
	const config = stored && typeof stored === "object" ? { ...DEFAULT_CONFIG, ...stored } : DEFAULT_CONFIG;
	return config;
}

export async function onRequestPost(context) {
	const auth = await requireAuth(context);
	if (auth instanceof Response) return auth;

	let body;
	try {
		body = await context.request.json();
	} catch {
		return badRequest("请求体解析失败");
	}

	const config = await readConfig(context);
	if (!config) {
		return errorResponse(
			500,
			"无法读取图床配置：KV 未绑定（FIREFLY_KV / firefly_kv 均不可用），请确认命名空间已绑定且已重新部署",
		);
	}
	if (config.enabled !== true) {
		return badRequest("图片上传未启用：请先在「图床配置」中启用");
	}
	if (config.provider !== "repo") {
		return badRequest(
			`当前图床提供方为 ${config.provider}，不是「提交进仓库」；请到「图床配置」切换 provider=repo`,
		);
	}

	const maxSizeMB = Number(config.maxSizeMB) || 10;
	const maxBytes = maxSizeMB * 1024 * 1024;
	const decoded = base64ToBytes(body?.dataBase64, maxBytes);
	if (decoded.error === "too_large") {
		return badRequest(`图片超过大小上限 ${maxSizeMB}MB`);
	}
	if (!decoded.bytes || decoded.bytes.length === 0) {
		return badRequest("图片数据为空或 base64 解析失败");
	}
	const bytes = decoded.bytes;

	const ext = resolveExt(body?.name, body?.mime);
	if (!ext) {
		return badRequest("不支持的图片格式（仅 png/jpg/webp/avif/gif/bmp/ico，不允许 svg）");
	}

	const repoDir = String(config.repoDir || "public/images/uploads/")
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "");
	if ((repoDir !== "public" && !repoDir.startsWith("public/")) || repoDir.includes("..")) {
		return badRequest("仓库图片目录配置无效（必须位于 public/ 下且不含 ..）");
	}
	const finalName = makeFinalName(sanitizeBaseName(body?.name), ext);
	const absPath = `${repoDir}/${finalName}`;

	try {
		const result = await commitAndPush(context.env, `图片: 新增 ${finalName}`, async (dir) => {
			await writeRepoFile(dir, absPath, bytes);
		});
		return jsonResponse(
			{
				ok: true,
				url: toPublicUrl(absPath),
				key: absPath,
				commit: result.commitOid,
				branch: result.branch,
			},
			{ cache: "no-store" },
		);
	} catch (err) {
		const status = err instanceof GitOpError ? err.status : 500;
		return errorResponse(status, err?.message || "图片提交失败");
	}
}

export async function onRequest(context) {
	if (context.request.method !== "POST") {
		return methodNotAllowed(["POST"]);
	}
	return onRequestPost(context);
}
