/**
 * 独立服务器全局中间件（由 admin/server.mjs 加载，与 EdgeOne 版 admin/edgeone/middleware.js 对齐）
 *
 * 行为与 EdgeOne 版保持一致：
 *   1. 非 /api/* 路径或静态 JSON（/api/*.json）直接放行
 *   2. /api/* 中，白名单（登录、登出、公开只读、健康检查）放行；其余要求请求带会话 Cookie，否则 401
 *   3. 真正的 JWT 验签由各受保护函数内部完成（需 env.JWT_SECRET）
 */

const PUBLIC_PATHS = ["/api/auth/login", "/api/auth/logout", "/api/public/", "/api/health"];

function isPublic(pathname) {
	if (pathname.endsWith(".json")) return true;
	return PUBLIC_PATHS.some((p) => (p.endsWith("/") ? pathname.startsWith(p) : pathname === p));
}

function readCookie(cookieHeader, name) {
	if (!cookieHeader) return null;
	for (const seg of cookieHeader.split(";")) {
		const [k, ...v] = seg.trim().split("=");
		if (k === name) {
			const raw = v.join("=");
			try {
				return decodeURIComponent(raw);
			} catch {
				return raw;
			}
		}
	}
	return null;
}

function unauthorized() {
	return new Response(JSON.stringify({ error: "unauthorized" }), {
		status: 401,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
		},
	});
}

export async function middleware(context, next) {
	const { request } = context;
	const url = new URL(request.url);
	const { pathname, searchParams } = url;

	// 非 /api/* 直接放行（Pages 中间件作用于全站）
	if (!pathname.startsWith("/api/")) return next();

	// 白名单放行
	if (isPublic(pathname)) return next();

	// 诊断模式：?diag=1 直接放行（联调用）。
	// 仅在显式开启 ADMIN_DIAG=1 时生效——默认关闭，避免生产环境存在「跳过鉴权」的旁路：
	// 该参数会让 /api/* 绕过 cookie 检查直达下游函数（下游仍验签，但等于多暴露一层攻击面）。
	if (context.env?.ADMIN_DIAG === "1" && searchParams.get("diag") === "1") {
		return next();
	}

	// 其余 /api/* 要求带会话 Cookie；签名是否有效由下游函数验签
	const token = readCookie(request.headers.get("cookie"), "firefly_admin_token");
	if (!token) {
		return unauthorized();
	}

	return next();
}

/**
 * 标准入口（供独立服务器 admin/server.mjs 调用）
 */
export async function onRequest(context) {
	return middleware(context, () => context.next());
}
