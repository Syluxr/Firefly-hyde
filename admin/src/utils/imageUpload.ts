// Shared upload entry point for covers, Markdown, and image management.
import { Toast } from "@douyinfe/semi-ui";
import { imageHostingApi, type ImageHostingConfig } from "@/api/imageHosting";
import { extractUrlFromResponse } from "./image-url-extract";
export { extractUrlFromResponse };
export interface UploadOptions { config?: ImageHostingConfig | null; onProgress?: (percent: number) => void }
export interface UploadResult { url: string; key: string }

async function prepare(file: File, config: ImageHostingConfig): Promise<File> {
	// EdgeOne-Imgbed currently accepts JPEG/PNG/GIF/WebP, not AVIF or SVG.
	const format = config.provider === "edgeone" ? "webp" : config.convertFormat;
	if (!config.convertEnabled || !/^image\/(jpeg|png|webp|avif|bmp)$/.test(file.type) || file.type === `image/${format}`) return file;
	try {
		const bitmap = await createImageBitmap(file);
		const canvas = document.createElement("canvas");
		canvas.width = bitmap.width; canvas.height = bitmap.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) { bitmap.close(); return file; }
		ctx.drawImage(bitmap, 0, 0); bitmap.close();
		const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, `image/${format}`, 0.85));
		if (!blob || blob.type !== `image/${format}`) { Toast.warning("浏览器不支持目标编码，保留原图"); return file; }
		return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.${format}`, { type: blob.type });
	} catch { Toast.warning("图片转码失败，保留原图"); return file; }
}
function base64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}
async function multipart(file: File, config: ImageHostingConfig, options: UploadOptions): Promise<UploadResult> {
	const edgeone = config.provider === "edgeone";
	const target = new URL(edgeone ? "/api/image/upload" : config.customUrl, window.location.origin);
	if (!edgeone && config.customAuthMode === "query" && config.customToken) target.searchParams.set("authCode", config.customToken);
	return new Promise((resolve, reject) => {
		const form = new FormData();
		form.append(edgeone ? "file" : config.customFileField || "file", file, file.name);
		const xhr = new XMLHttpRequest();
		xhr.open("POST", target.toString());
		xhr.timeout = 120000;
		if (!edgeone && config.customAuthMode === "header" && config.customToken) xhr.setRequestHeader("Authorization", `Bearer ${config.customToken}`);
		xhr.upload.onprogress = (event) => { if (event.lengthComputable) options.onProgress?.(Math.round(event.loaded * 100 / event.total)); };
		xhr.onerror = () => reject(new Error("图床网络连接失败或跨域访问被拦截"));
		xhr.ontimeout = () => reject(new Error("图床上传超时，请稍后重试"));
		xhr.onload = () => {
			let data: { error?: string; message?: string; url?: string; key?: string } = {};
			try { data = JSON.parse(xhr.responseText); } catch { /* custom services may return plain URLs */ }
			if (xhr.status < 200 || xhr.status >= 300) { reject(new Error(data?.error || data?.message || `上传失败（${xhr.status}）`)); return; }
			const url = edgeone ? data?.url : extractUrlFromResponse(xhr.responseText, target.toString(), config.customUrlField);
			if (!url || !/^https?:\/\//i.test(url)) { reject(new Error("图床未返回有效的图片地址")); return; }
			if (edgeone && !data.key) { reject(new Error("图床未返回管理记录 ID")); return; }
			options.onProgress?.(100);
			resolve({ url, key: edgeone ? data.key! : url });
		};
		xhr.send(form);
	});
}
export async function uploadImage(file: File, options: UploadOptions = {}): Promise<UploadResult> {
	try {
		const config = options.config ?? await imageHostingApi.getConfig();
		if (!config.enabled) throw new Error("请先在「图床配置」中启用图片上传");
		const max = (config.maxSizeMB || 10) * 1048576;
		if (file.size > max) throw new Error(`图片超过 ${config.maxSizeMB}MB 上限`);
		const image = await prepare(file, config);
		if (image.size > max) throw new Error("转码后的图片超过大小上限");
		if (config.provider === "repo") {
			options.onProgress?.(30);
			const result = await imageHostingApi.repoUpload({ name: image.name, mime: image.type,
				dataBase64: base64(new Uint8Array(await image.arrayBuffer())) });
			options.onProgress?.(100);
			return { url: result.url, key: result.key };
		}
		if (config.provider !== "custom" && config.provider !== "edgeone") throw new Error("不支持的图床提供方");
		return await multipart(image, config, options);
	} catch (error) { Toast.error(error instanceof Error ? error.message : "图片上传失败"); throw error; }
}
export async function uploadFiles(files: File[], options: UploadOptions = {}): Promise<UploadResult[]> {
	const config = options.config ?? await imageHostingApi.getConfig();
	const results: UploadResult[] = [];
	for (const file of files) {
		try { results.push(await uploadImage(file, { ...options, config })); }
		catch { /* A failed image must not block the remaining files. */ }
	}
	return results;
}
