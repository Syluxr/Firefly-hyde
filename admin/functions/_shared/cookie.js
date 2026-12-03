/**
 * 会话 Cookie 读写工具
 * 后台使用 httpOnly Cookie 存放 JWT，防 XSS。
 */

export const SESSION_COOKIE = "firefly_admin_token";
const DEFAULT_MAX_AGE = 60 * 60 * 24 * 7; // 7 天

export function getCookie(cookieHeader, name) {
	if (!cookieHeader) return null;
	for (const part of cookieHeader.split(";")) {
		const [rawKey, ...rest] = part.split("=");
		const key = rawKey?.trim();
		if (key === name) {
			const raw = rest.join("=").trim();
			try {
				return decodeURIComponent(raw);
			} catch {
				return raw;
			}
		}
	}
	return null;
}

export function readSessionCookie(cookieHeader) {
	return getCookie(cookieHeader, SESSION_COOKIE);
}

export function buildSessionCookie(token, maxAge = DEFAULT_MAX_AGE) {
	const parts = [
		`${SESSION_COOKIE}=${encodeURIComponent(token)}`,
		"Path=/",
		`Max-Age=${maxAge}`,
		"HttpOnly",
		"Secure",
		"SameSite=Strict",
	];
	return parts.join("; ");
}

/**
 * 登出清除 Cookie。Secure 必须与登录时一致（登录仅在 https 请求下发 Secure），
 * 否则本地 http:// 调试时浏览器会忽略清除指令，导致退不掉登录态。
 */
export function clearSessionCookie(isHttps = true) {
	const parts = [`${SESSION_COOKIE}=`, "Path=/", "Max-Age=0", "HttpOnly"];
	if (isHttps) parts.push("Secure");
	parts.push("SameSite=Strict");
	return parts.join("; ");
}
