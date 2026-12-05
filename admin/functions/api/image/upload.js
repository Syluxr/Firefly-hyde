import { requireAuth } from "../../_shared/requireAuth.js";
import { jsonResponse } from "../../_shared/response.js";

const json = (data, status = 200) => jsonResponse(data, { status, cache: "no-store" });

export async function onRequestPost(context) {
	const auth = await requireAuth(context);
	if (auth instanceof Response) return auth;
	try {
		const kv = context.env?.FIREFLY_KV;
		if (!kv) return json({ error: "图床配置存储不可用" }, 500);
		const config = await kv.get("image_hosting_config", { type: "json" });
		if (config?.provider !== "edgeone" || !config.enabled) return json({ error: "请启用 EdgeOne-Imgbed" }, 400);
		const base = String(config.edgeoneUrl || "").replace(/\/+$/, "");
		const form = await context.request.formData();
		const file = form.get("file");
		if (!file || typeof file.arrayBuffer !== "function" || !/^image\/(jpeg|png|gif|webp)$/.test(file.type)) return json({ error: "EdgeOne-Imgbed 支持 JPG、PNG、GIF、WebP" }, 400);
		if (file.size > (Number(config.maxSizeMB) || 10) * 1048576) return json({ error: "图片超过上传大小上限" }, 400);
		const headers = {};
		if (config.edgeonePassword) {
			const login = await fetch(`${base}/api/auth/verify`, {
				method: "POST", headers: { "content-type": "application/json" },
				body: JSON.stringify({ password: config.edgeonePassword }),
				redirect: "error", signal: AbortSignal.timeout(15000),
			});
			const data = await login.json();
			if (!login.ok || data.code !== 0 || !data.data?.token) throw new Error("图床访问密码不正确");
			headers.Authorization = `Bearer ${data.data.token}`;
		}
		// The normal upload API returns the source metadata; its records API is separate.
		const upload = new FormData();
		upload.append("file", file, file.name);
		const picgo = Boolean(config.edgeoneToken);
		const uploadHeaders = picgo ? { Authorization: `Basic ${btoa(`api:${config.edgeoneToken}`)}` } : headers;
		const response = await fetch(`${base}/api/upload/${picgo ? "picgo" : "img"}`, {
			method: "POST", headers: uploadHeaders, body: upload, redirect: "error", signal: AbortSignal.timeout(60000),
		});
		const result = await response.json();
		const imageUrl = picgo ? (result.success === true ? result.result?.[0] : null) : (result.code === 0 ? result.data?.url : null);
		if (!response.ok || !/^https?:\/\//.test(imageUrl || "")) throw new Error(result.msg || result.message || "图床上传失败");
		const record = { id: crypto.randomUUID().replaceAll("-", ""), name: file.name,
			url: imageUrl, size: file.size, type: file.type, createdAt: Date.now() };
		const save = await fetch(`${base}/image-records`, {
			method: "POST", headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify(record), redirect: "error", signal: AbortSignal.timeout(15000),
		});
		const saved = await save.json();
		if (!save.ok || saved.code !== 0 || !saved.data?.id) return json({ error: `图片已上传，但管理记录写入失败，请到图床检查：${record.url}` }, 502);
		return json({ url: record.url, key: saved.data.id });
	} catch (error) {
		return json({ error: error.message || "图床服务连接失败" }, 502);
	}
}
