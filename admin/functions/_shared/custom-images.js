// CloudFlare-ImgBed public management API adapter.
export function customManagement(config) {
	if (!config.customManageToken) throw new Error("请填写具有 list/delete 权限的图床管理 API Token；上传码不能用于图片管理");
	const upload = new URL(config.customUrl);
	if (!/^https?:$/.test(upload.protocol) || upload.username || upload.password) throw new Error("图床地址无效");
	return { base: upload.origin, headers: { Authorization: `Bearer ${config.customManageToken}` } };
}
export async function listCustomImages(config, offset, limit = 50) {
	const { base, headers } = customManagement(config);
	const response = await fetch(`${base}/api/manage/list?start=${offset}&count=${limit}&recursive=true&fileType=image`, {
		headers, redirect: "error", signal: AbortSignal.timeout(15000),
	});
	const data = await response.json();
	if (!response.ok || !Array.isArray(data.files)) throw new Error(data.error || "该图床不支持 CloudFlare-ImgBed 管理接口或 Token 缺少 list 权限");
	const items = data.files.map((file) => ({
		key: file.name,
		url: `${base}/file/${String(file.name).split("/").map(encodeURIComponent).join("/")}`,
		fsize: Number(file.metadata?.["File-Size"]) || 0,
		putTimeMs: Number(file.metadata?.TimeStamp) || 0,
		mimeType: file.metadata?.["File-Mime"] || "",
	}));
	const next = offset + items.length;
	const hasMore = items.length > 0 && next < Number(data.totalCount);
	return { items, marker: hasMore ? String(next) : "", hasMore };
}
export async function deleteCustomImage(config, key) {
	if (!key || key.startsWith("/") || key.includes("\\") || key.split("/").some((s) => !s || s === "." || s === "..")) throw new Error("图片路径无效");
	const { base, headers } = customManagement(config);
	const path = key.split("/").map(encodeURIComponent).join("/");
	const response = await fetch(`${base}/api/manage/delete/${path}`, {
		headers, redirect: "error", signal: AbortSignal.timeout(15000),
	});
	const data = await response.json();
	if (!response.ok || data.success !== true) throw new Error(data.error || "图床删除失败，请检查 delete 权限");
}
