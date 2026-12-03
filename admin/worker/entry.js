/**
 * Firefly 管理后台 —— Cloudflare Workers 入口（Track C）
 *
 * 设计文档：docs/plans/2026-11-19-workers-admin-variant-design.md
 *
 * 把 admin/functions（统一后台函数处理器）复用进「静态资产 + 代码」的 Worker：
 *   - /api/* 命中路由表（worker/routes.generated.js，gen-routes.mjs 生成）
 *       → _middleware.js（cookie 存在性检查，语义与 Pages 一致）→ 处理器分发
 *       分发顺序与 Pages 一致：onRequest（全方法）→ onRequest<Method>（方法专属，
 *       如 image/list.js 仅 onRequestGet）→ 405 method_not_allowed
 *   - /api/* 未命中（如博客静态数据 /api/*.json）→ env.ASSETS 静态回退。
 *     与 Pages 的有意差异：Pages 的 _middleware.js 作用于全站，未命中函数的静态
 *     /api/*.json 也会被 cookie 检查拦成 401；Workers 变体不拦，保持公开可读
 *     （博客前台静态数据 JSON 本就无鉴权）。命中函数的路径鉴权行为与 Pages 完全一致。
 *   - 其余全部路径 → env.ASSETS（dist/client 静态资产，含 admin/ SPA）
 *
 * context 形态与 Pages 保持一致（函数代码零改动）：
 *   { request, env, params, waitUntil, log }
 *
 * params 编码约定（与 Pages 语义对齐，现有函数代码已按此实现）：
 *   - 动态段 [name]：params.name = 解码后的字符串
 *   - catch-all [[...path]]：params.path = 未解码段数组（消费方逐段 decode，
 *     见 functions/api/posts/[[...path]].js 的 resolveRelPath）
 *
 * 手工维护文件（KEEP 集，gen-functions.mjs 重跑不覆盖）。
 */

import { middleware } from "../functions/_middleware.js";
import { apiRoutes } from "./routes.generated.js";

function decodeSeg(s) {
	try {
		return decodeURIComponent(s);
	} catch {
		return s; // 畸形编码原样返回，交由下游 404 / 白名单校验
	}
}

/**
 * 尝试用单个路由 spec 匹配路径段序列。
 * @param {Array} segs    路由 segs（见 routes.generated.js 头部记号说明）
 * @param {Array} pathSegs URL 路径段（未解码；/api 前缀已含在 segs 内）
 * @returns {null | Record<string, string | string[]>} 命中返回 params，否则 null
 */
function tryMatch(segs, pathSegs) {
	const params = {};
	let i = 0;
	for (let j = 0; j < segs.length; j++) {
		const spec = segs[j];
		const kind = spec[0];
		if (kind === "s") {
			if (pathSegs[i] !== spec[1]) return null;
			i++;
		} else if (kind === "p") {
			if (i >= pathSegs.length) return null;
			params[spec[1]] = decodeSeg(pathSegs[i]);
			i++;
		} else {
			// "c"：catch-all，必为末段。spec[2] === 0 → 必选（≥1 段）；1 → 可选（≥0 段）
			const required = spec[2] === 0;
			const rest = pathSegs.slice(i);
			if (required && rest.length < 1) return null;
			params[spec[1]] = rest;
			return params;
		}
	}
	if (i !== pathSegs.length) return null;
	return params;
}

const HTTP_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

function methodExportName(method) {
	const m = String(method || "");
	if (!m) return "";
	return `onRequest${m[0].toUpperCase()}${m.slice(1).toLowerCase()}`;
}

function allowedMethodsOf(mod) {
	return HTTP_METHODS.filter((m) => typeof mod[methodExportName(m)] === "function");
}

/**
 * 单个路由模块的分发（与 Pages Functions 一致）：
 * onRequest（全方法）→ onRequest<Method>（方法专属，PascalCase 如 onRequestGet/onRequestPost）→ 405。
 * 注：部分路由文件只导出方法专属处理器（如 image/list.js 仅 onRequestGet，
 * image/delete.js / image/token.js 仅 onRequestPost）。
 */
async function dispatch(mod, context) {
	if (typeof mod.onRequest === "function") {
		return mod.onRequest(context);
	}
	const method = context.request.method;
	const handler = mod[methodExportName(method)] || mod[`onRequest${method}`];
	if (typeof handler === "function") {
		return handler(context);
	}
	const allowed = allowedMethodsOf(mod);
	const headers = {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
	};
	if (allowed.length > 0) headers.Allow = allowed.join(", ");
	return new Response(JSON.stringify({ error: "method_not_allowed" }), {
		status: 405,
		headers,
	});
}

/**
 * 路由匹配。apiRoutes 已按 specificity 升序生成（静态段多者优先），
 * 故首个命中即最具体路由；同 specificity 路由互不重叠，顺序无歧义。
 */
function matchPath(pathname) {
	const pathSegs = pathname.split("/").filter(Boolean);
	for (const route of apiRoutes) {
		const params = tryMatch(route.segs, pathSegs);
		if (params) return { mod: route.mod, params };
	}
	return null;
}

/**
 * 静态回退：未知路径回博客 404 页（不用 SPA 回退：未知路径不应返回 index.html）。
 * 未命中的 /api/* 保持裸 404（API 语义），不套 404 页。
 */
async function serveStatic(request, env, pathname) {
	const res = await env.ASSETS.fetch(request);
	if (res.status === 404 && !pathname.startsWith("/api/")) {
		// 博客 404 页：/404 由 CF html_handling 自动映射到 404.html（200）；
		// /404.html、/404/ 在部分配置下是 307，故不直接取。未命中则保持裸 404。
		const notFoundReq = new Request(new URL("/404", request.url), request);
		const notFound = await env.ASSETS.fetch(notFoundReq);
		if (notFound.ok) {
			return new Response(notFound.body, {
				status: 404,
				statusText: "Not Found",
				headers: notFound.headers,
			});
		}
	}
	return res;
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		const pathname = url.pathname;

		if (pathname === "/api" || pathname.startsWith("/api/")) {
			const hit = matchPath(pathname);
			if (hit) {
				const context = {
					request,
					env,
					params: hit.params,
					waitUntil: (p) => ctx.waitUntil(p),
					log: (...args) => console.log(...args),
				};
				// Pages 中间件语义：middleware(context, next)；next() = 继续到处理器
				const next = async () => dispatch(hit.mod, context);
				try {
					return await middleware(context, next);
				} catch (err) {
					console.error(`[worker] unhandled error on ${request.method} ${pathname}:`, err);
					return new Response(JSON.stringify({ error: "internal_server_error" }), {
						status: 500,
						headers: {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store",
						},
					});
				}
			}
			// 未命中的 /api/*（博客静态数据 JSON 等）→ 静态直出，保持公开
			return env.ASSETS.fetch(request);
		}
		return serveStatic(request, env, pathname);
	},

	/**
	 * 每日清理（wrangler.jsonc 的 crons trigger 调用，不进 fetch）：
	 * 修剪友链申请队列中超过 90 天的非 pending 历史。
	 * 「访问即清理」（api/friend-applications）覆盖有管理员操作时的常态；
	 * 这里是兜底：长期无人访问后台时旧历史也会被回收。
	 * 语义与 api/friend-applications 的 pruneApps 一致（pending 全保留，
	 * 历史按 updatedAt/createdAt 超 90 天删除，时间戳不可解析的一并删）。
	 * 未绑定 KV 时静默跳过（该能力降级，不影响博客与后台主流程）。
	 */
	async scheduled(_event, env) {
		const kv = env?.FIREFLY_KV;
		if (!kv) return;
		const HISTORY_MS = 90 * 24 * 60 * 60 * 1000;
		try {
			const raw = await kv.get("friend_applications_all", { type: "json" });
			if (!Array.isArray(raw)) return;
			const now = Date.now();
			const kept = raw.filter(
				(a) =>
					a &&
					(a.status === "pending" ||
						Date.parse(a.updatedAt || a.createdAt || "") > now - HISTORY_MS),
			);
			if (kept.length !== raw.length) {
				await kv.put("friend_applications_all", JSON.stringify(kept));
				console.log(
					`[worker:scheduled] pruned friend_applications_all ${raw.length} -> ${kept.length}`,
				);
			}
		} catch (err) {
			console.error("[worker:scheduled] KV cleanup failed:", err);
		}
	},
};
