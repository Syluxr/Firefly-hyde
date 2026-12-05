/**
 * POST /api/auth/logout
 * 清除会话 Cookie。
 */
import { clearSessionCookie } from "../../_shared/cookie.js";
import { jsonResponse, methodNotAllowed } from "../../_shared/response.js";

export async function onRequestPost(context) {
	// Secure 标志与登录保持一致（仅 https 或 HTTPS 反向代理/EdgeOne 回源下发），避免 http 退不出登录态
	const forwardedProto = (context.request.headers.get("x-forwarded-proto") || "")
		.split(",")[0]
		.trim()
		.toLowerCase();
	const isHttps = new URL(context.request.url).protocol === "https:" || forwardedProto === "https";
	return jsonResponse(
		{ ok: true },
		{
			status: 200,
			headers: { "Set-Cookie": clearSessionCookie(isHttps) },
		},
	);
}

export async function onRequest(context) {
	if (context.request.method !== "POST") {
		return methodNotAllowed(["POST"]);
	}
	return onRequestPost(context);
}
