/**
 * POST /api/auth/logout
 * 清除会话 Cookie。
 */
import { clearSessionCookie } from "../../_shared/cookie.js";
import { jsonResponse, methodNotAllowed } from "../../_shared/response.js";

export async function onRequestPost(context) {
	// Secure 标志与登录保持一致（仅 https 请求下发），避免本地 http 调试退不出登录态
	const isHttps = new URL(context.request.url).protocol === "https:";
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
