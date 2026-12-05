// EdgeOne Pages 根 middleware：在所有 /api/* 请求前做轻量 Cookie 存在性检查
//
// 重要：EdgeOne middleware 的 context 文档只列了 request/next/redirect/rewrite/geo/clientIp，
// 不保证能访问 env。因此本中间件不读环境变量、不做 JWT 验签（验签需 JWT_SECRET）。
// 真正的 JWT 签名验证由各受保护函数内部完成（它们能访问 env.JWT_SECRET）。
// 本文件仅在 EdgeOne 构建装包时复制到 dist/middleware.js；独立服务器使用 admin/functions/_middleware.js。

export const config = {
	matcher: ["/api/:path*"],
};

// 白名单：无需登录即可访问的路径前缀
const PUBLIC_PATHS = ["/api/auth/login", "/api/auth/logout", "/api/public/"];

function isPublic(pathname) {
	// 博客构建产出的静态数据（如 /api/allPostMeta.json、/api/dynamic.json）保持公开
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

// EdgeOne middleware 导出名必须是 `middleware`（不是 onRequest）
export async function middleware(context) {
	const { request, next } = context;
	const url = new URL(request.url);
	const { pathname, searchParams } = url;

	// 白名单放行
	if (isPublic(pathname)) {
		return next();
	}

	// 诊断模式：仅在显式开启 ADMIN_DIAG=1 时允许 ?diag=1 放行到下游函数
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
