// 外部图床响应解析（纯函数，零依赖，供上传工具与冒烟测试共用）
// 兼容 CloudFlare-ImgBed 的 [{ src, publicUrl }] 响应，也兼容常见 { url } / { data: [...] } / 纯文本 URL

function getByPath(obj: unknown, path: string): unknown {
	let cur: unknown = obj;
	for (const seg of path.split(".")) {
		if (cur == null || typeof cur !== "object") return undefined;
		cur = (cur as Record<string, unknown>)[seg];
	}
	return cur;
}

function absolutizeUrl(url: string, base: string): string {
	const u = url.trim();
	if (/^https?:\/\//i.test(u)) return u;
	try {
		return new URL(u, base).toString();
	} catch {
		return u;
	}
}

/**
 * 从外部图床响应中解析出最终图片 URL。
 * 支持：JSON 数组取首项（publicUrl > url > src）、{data:[...]}、对象字段、纯文本 URL；
 * urlField 非空时优先按 dot-path 取（如 "0.publicUrl"）。返回空串表示无法解析。
 */
export function extractUrlFromResponse(
	responseText: string,
	uploadUrl: string,
	urlField?: string,
): string {
	const text = String(responseText || "").trim();
	if (!text) return "";
	let json: unknown = null;
	try {
		json = JSON.parse(text);
	} catch {
		json = null;
	}
	if (json != null && urlField) {
		const v = getByPath(json, urlField);
		if (typeof v === "string" && v.trim()) return absolutizeUrl(v, uploadUrl);
	}
	let item: unknown = null;
	if (Array.isArray(json)) item = json[0];
	else if (json && typeof json === "object") {
		const data = (json as Record<string, unknown>).data;
		item = Array.isArray(data) ? data[0] : json;
	}
	if (item && typeof item === "object") {
		for (const key of ["publicUrl", "url", "src"]) {
			const v = (item as Record<string, unknown>)[key];
			if (typeof v === "string" && v.trim()) return absolutizeUrl(v, uploadUrl);
		}
	}
	if (json == null) return absolutizeUrl(text, uploadUrl); // 纯文本响应
	return "";
}
