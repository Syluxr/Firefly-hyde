/**
 * Cloudflare Pages 全局中间件（对应 EdgeOne 版 admin/middleware.js 的 CF 改写）
 *
 * 行为与 EdgeOne 版保持一致（两平台鉴权链路对齐）：
 *   1. 非 /api/* 路径（静态资源 / SPA）直接放行
 *   2. /api/* 中，白名单（登录、登出、公开只读）放行；其余要求请求带会话 Cookie，否则 401
 *   真正的 JWT 验签由各受保护函数内部完成（需 env.JWT_SECRET）——与 EdgeOne 版
 *   「middleware 只做 Cookie 存在性检查」的架构决策一致（坑 6）。
 *
 * 与 EdgeOne 版的差异：
 *   - Pages 的 _middleware.js 作用于全站路由，需自行对非 /api/* 放行
 *   - 导出形态为 `middleware(context, next)`（EdgeOne 是 `middleware(context)` + next()）
 *   - CF 中间件可访问 env，但为两平台行为一致，仍不做验签
 */

const PUBLIC_PATHS = ["/api/auth/login", "/api/auth/logout", "/api/public/"];

function isPublic(pathname) {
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
 * Cloudflare Pages Functions 中间件标准入口（Track B）：
 * Pages 运行时只识别 `onRequest(context)`（通过 `context.next()` 继续），
 * 不识别 `middleware(context, next)`；此处转调实现 Track B / Track C 共用同一套鉴权逻辑。
 */
export async function onRequest(context) {
	return middleware(context, () => context.next());
}
