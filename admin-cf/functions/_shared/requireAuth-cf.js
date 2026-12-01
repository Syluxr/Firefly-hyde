/**
 * 受保护 Cloud Functions 的鉴权辅助（Cloudflare Pages 版）
 *
 * 对应 EdgeOne 版 cloud-functions/_shared/requireAuth.js：
 * JWT 验签走 Web Crypto（jwt-cf.js，async）。
 * middleware（_middleware.js）在请求进入前做 cookie 存在性检查；真正验签在这里完成（需 env.JWT_SECRET）。
 *
 * 用法（与 EdgeOne 版一致）：
 *   const auth = await requireAuth(context);
 *   if (auth instanceof Response) return auth;   // 401 / 500
 *   // auth = { username, payload }
 */
import { readSessionCookie } from "./cookie.js";
import { verifyJwt } from "./jwt-cf.js";
import { unauthorized } from "./response.js";

/**
 * @param {{ request: Request, env: Record<string, string|undefined> }} context
 * @returns {Promise<Response | { username: string, payload: object }>}
 */
export async function requireAuth(context) {
	const secret = (context.env?.JWT_SECRET || "").trim();
	if (!secret) {
		return new Response(JSON.stringify({ error: "server_misconfigured" }), {
			status: 500,
			headers: {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store",
			},
		});
	}

	const token = readSessionCookie(context.request.headers.get("cookie"));
	if (!token) {
		return unauthorized();
	}

	const payload = await verifyJwt(token, secret);
	if (!payload) {
		return unauthorized();
	}
	return { username: payload.sub, payload };
}
