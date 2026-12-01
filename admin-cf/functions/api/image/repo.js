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
 * 生成约定：本文件位于 admin/cloud-functions（事实源），由 gen-functions.mjs
 * 机械派生到 admin-cf/functions/api/image/repo.js，import 会改指 cf 变体。
 * 不得 import node:* 内置模块（CF Workers 无法打包）。
 */
import { commitAndPush, GitOpError, writeRepoFile } from "../../_shared/git-cf.js";
import { requireAuth } from "../../_shared/requireAuth-cf.js";
import {
	badRequest,
	errorResponse,
	jsonResponse,
	methodNotAllowed,
} from "../../_shared/response.js";

const DATA_KEY = "image_hosting_config";

// 允许的图片扩展名（与前端 accept/转码产物对齐）
const EXT_BY_MIME = {
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
	"image/avif": "avif",
	"image/gif": "gif",
	"image/svg+xml": "svg",
	"image/bmp": "bmp",
	"image/x-icon": "ico",
	"image/vnd.microsoft.icon": "ico",
};
const EXT_BY_NAME = /\.(jpe?g|png|webp|avif|gif|svg|bmp|ico)$/i;

const DEFAULT_CONFIG = { provider: "qiniu", enabled: false, maxSizeMB: 10, repoDir: "public/images/uploads/" };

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

async function readConfig(context) {
	const kv = context.env?.FIREFLY_KV;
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
			"当前部署无法读取图床配置（EdgeOne 云函数无 KV），仓库图片上传仅支持 Cloudflare 部署",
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
		return badRequest("不支持的图片格式（仅 png/jpg/webp/avif/gif/svg/bmp/ico）");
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
