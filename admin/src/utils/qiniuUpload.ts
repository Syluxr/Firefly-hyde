// 图片上传工具：封面 Upload 与 Markdown 编辑器 onUploadImg 共用
// 按图床配置（provider）分发：
//   - qiniu  ：按配置本地转码 → 后端签发 token/key → XHR FormData 直传七牛 → 返回 publicUrl
//   - custom ：浏览器直接 multipart 上传到外部图床（CloudFlare-ImgBed 等）→ 解析响应 URL
//   - repo   ：后端 base64 解码后 git 提交进仓库 public/ 下 → 返回站内相对 URL（构建后可用）
// 不经过 EdgeOne 函数体直传可避免请求体/时长限制；XHR 可拿上传进度
import { Toast } from "@douyinfe/semi-ui";
import {
	type ConvertFormat,
	type ImageHostingConfig,
	imageHostingApi,
} from "@/api/imageHosting";
import { extractUrlFromResponse } from "./image-url-extract";

export { extractUrlFromResponse };

// 可本地转码的源类型:GIF 跳过(canvas 只取首帧会丢动画)、SVG 跳过(栅格化丢矢量)
const CONVERTIBLE_TYPES = /^image\/(jpeg|png|webp|avif|bmp)$/;

// 转码质量(webp/avif 有损压缩系数,0.85 在体积与画质间平衡)
const CONVERT_QUALITY = 0.85;

/**
 * 浏览器本地把图片转码为目标格式。
 * 返回 null 表示不转(类型不适用/已是目标格式/浏览器不支持该编码/转码失败),调用方回退原图。
 * createImageBitmap 默认尊重 EXIF 方向,转出的图方向正确。
 */
async function convertToFormat(
	file: File,
	format: ConvertFormat,
): Promise<{ blob: Blob; name: string } | null> {
	const targetMime = `image/${format}`;
	if (!CONVERTIBLE_TYPES.test(file.type) || file.type === targetMime) {
		return null;
	}
	try {
		const bitmap = await createImageBitmap(file);
		const canvas = document.createElement("canvas");
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;
		ctx.drawImage(bitmap, 0, 0);
		bitmap.close();
		const blob = await new Promise<Blob | null>((resolve) => {
			canvas.toBlob(resolve, targetMime, CONVERT_QUALITY);
		});
		// toBlob 对不支持的格式会静默回退产出 png:产物 type 不等于目标 = 浏览器不支持该编码
		if (!blob || blob.type !== targetMime) {
			Toast.warning(
				`当前浏览器不支持 ${format.toUpperCase()} 编码，已按原格式上传`,
			);
			return null;
		}
		const name = `${file.name.replace(/\.[^.]+$/, "")}.${format}`;
		return { blob, name };
	} catch {
		Toast.warning("图片转码失败，已按原格式上传");
		return null;
	}
}

export interface UploadOptions {
	/** 图床配置；不传则内部拉一次 /api/image/config */
	config?: ImageHostingConfig | null;
	/** 上传进度（0–100）；Semi Upload 的 onProgress 另有 total/loaded 形态 */
	onProgress?: (percent: number) => void;
}

export interface UploadResult {
	url: string;
	key: string;
}

// ---------- 各 provider 的上传实现 ----------

function checkEnabled(config: ImageHostingConfig): void {
	if (config.enabled !== true) {
		const msg = "图片上传未启用：请先在「图床配置」中填写并启用";
		Toast.error(msg);
		throw new Error(msg);
	}
}

// 七牛直传：后端签发 token/key，XHR 直传七牛
async function uploadToQiniu(
	options: UploadOptions,
	uploadBlob: Blob,
	uploadName: string,
): Promise<UploadResult> {
	let tokenResult: Awaited<ReturnType<typeof imageHostingApi.createToken>>;
	try {
		tokenResult = await imageHostingApi.createToken(uploadName);
	} catch (e) {
		const msg = e instanceof Error ? e.message : "获取上传凭证失败";
		Toast.error(msg || "获取上传凭证失败");
		throw new Error(msg || "获取上传凭证失败");
	}

	await new Promise<void>((resolve, reject) => {
		const form = new FormData();
		form.append("key", tokenResult.key);
		form.append("token", tokenResult.token);
		form.append("file", uploadBlob, uploadName);
		const xhr = new XMLHttpRequest();
		xhr.open("POST", tokenResult.uploadHost);
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable && options.onProgress) {
				options.onProgress(Math.round((e.loaded / e.total) * 100));
			}
		};
		xhr.onload = () => {
			if (xhr.status >= 200 && xhr.status < 300) {
				resolve();
				return;
			}
			// 七牛错误响应体形如 {"error":"..."}，透出给用户
			let msg = `七牛返回 ${xhr.status}`;
			try {
				msg =
					(JSON.parse(xhr.responseText) as { error?: string }).error || msg;
			} catch {
				// 非 JSON 响应保留状态码提示
			}
			Toast.error(`上传失败：${msg}`);
			reject(new Error(msg));
		};
		xhr.onerror = () => {
			const msg = "上传失败：网络错误或跨域被拦截";
			Toast.error(msg);
			reject(new Error(msg));
		};
		xhr.send(form);
	});

	return { url: tokenResult.publicUrl, key: tokenResult.key };
}

// 外部图床：浏览器直传（CloudFlare-ImgBed 为 POST /upload + file 字段）
async function uploadToCustom(
	config: ImageHostingConfig,
	options: UploadOptions,
	uploadBlob: Blob,
	uploadName: string,
): Promise<UploadResult> {
	const endpoint = String(config.customUrl || "").trim();
	if (!endpoint) throw new Error("外部图床上传接口地址未配置");

	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		const msg = "外部图床上传接口地址不合法";
		Toast.error(msg);
		throw new Error(msg);
	}
	if (config.customAuthMode === "query" && config.customToken) {
		url.searchParams.set("authCode", config.customToken);
	}
	const target = url.toString();

	const resultUrl = await new Promise<string>((resolve, reject) => {
		const form = new FormData();
		form.append(config.customFileField || "file", uploadBlob, uploadName);
		const xhr = new XMLHttpRequest();
		xhr.open("POST", target);
		if (config.customAuthMode === "header" && config.customToken) {
			xhr.setRequestHeader("Authorization", `Bearer ${config.customToken}`);
		}
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable && options.onProgress) {
				options.onProgress(Math.round((e.loaded / e.total) * 100));
			}
		};
		xhr.onload = () => {
			if (xhr.status >= 200 && xhr.status < 300) {
				const parsed = extractUrlFromResponse(
					xhr.responseText,
					target,
					config.customUrlField,
				);
				if (!parsed) {
					const msg =
						"外部图床未返回图片 URL（请检查响应格式或自定义 URL 字段）";
					Toast.error(msg);
					reject(new Error(msg));
					return;
				}
				resolve(parsed);
				return;
			}
			let msg = `外部图床返回 ${xhr.status}`;
			try {
				const parsed = JSON.parse(xhr.responseText) as {
					error?: string;
					message?: string;
				};
				msg = parsed.error || parsed.message || msg;
			} catch {
				// 非 JSON 响应保留状态码提示
			}
			if (xhr.status === 401 || xhr.status === 403) {
				msg = `外部图床鉴权失败（${xhr.status}）：请检查 Token / authCode`;
			}
			Toast.error(`上传失败：${msg}`);
			reject(new Error(msg));
		};
		xhr.onerror = () => {
			const msg =
				"上传失败：网络错误或跨域被拦截（外部图床需允许管理后台域访问）";
			Toast.error(msg);
			reject(new Error(msg));
		};
		xhr.send(form);
	});

	options.onProgress?.(100);
	return { url: resultUrl, key: resultUrl };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	const chunk = 0x8000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode.apply(
			null,
			bytes.subarray(i, i + chunk) as unknown as number[],
		);
	}
	return btoa(binary);
}

// 仓库静态图：提交进仓库 public/ 下
async function uploadToRepo(
	file: File,
	options: UploadOptions,
	uploadBlob: Blob,
	uploadName: string,
): Promise<UploadResult> {
	let dataBase64: string;
	try {
		dataBase64 = arrayBufferToBase64(await uploadBlob.arrayBuffer());
	} catch {
		const msg = "读取图片数据失败";
		Toast.error(msg);
		throw new Error(msg);
	}
	options.onProgress?.(50);
	try {
		const res = await imageHostingApi.repoUpload({
			name: uploadName,
			mime: uploadBlob.type || file.type || "application/octet-stream",
			dataBase64,
		});
		options.onProgress?.(100);
		return { url: res.url, key: res.key };
	} catch (e) {
		const msg = e instanceof Error ? e.message : "提交进仓库失败";
		Toast.error(msg || "提交进仓库失败");
		throw new Error(msg || "提交进仓库失败");
	}
}

// ---------- 对外统一入口 ----------

/**
 * 单文件上传（按 provider 分发）。失败抛 Error（message 已是用户可读中文）。
 * 调用方负责遮罩/计数；本函数不弹成功 Toast，失败会 Toast 再 throw。
 */
export async function uploadImage(
	file: File,
	options: UploadOptions = {},
): Promise<UploadResult> {
	const config = options.config ?? (await imageHostingApi.getConfig());
	checkEnabled(config);

	const maxBytes = (config.maxSizeMB ?? 10) * 1024 * 1024;
	if (file.size > maxBytes) {
		const msg = `图片超过大小上限 ${config.maxSizeMB ?? 10}MB`;
		Toast.error(msg);
		throw new Error(msg);
	}

	// 按配置本地转码(失败/不适用回退原图);用转码后的文件名签发凭证/提交,
	// 后端 buildKey / repo 命名从文件名取扩展名,key 自然带 .webp/.avif
	let uploadBlob: Blob = file;
	let uploadName = file.name || "image.png";
	if (config.convertEnabled === true) {
		const converted = await convertToFormat(
			file,
			config.convertFormat ?? "webp",
		);
		if (converted) {
			uploadBlob = converted.blob;
			uploadName = converted.name;
		}
	}

	if (config.provider === "repo") {
		return uploadToRepo(file, options, uploadBlob, uploadName);
	}
	if (config.provider === "custom") {
		return uploadToCustom(config, options, uploadBlob, uploadName);
	}
	return uploadToQiniu(options, uploadBlob, uploadName);
}

/**
 * 多文件顺序上传；单张失败不中断其余。
 * 返回成功项列表（可能为空）。
 */
export async function uploadFilesToQiniu(
	files: File[],
	options: UploadOptions = {},
): Promise<UploadResult[]> {
	// 配置只拉一次，多文件复用
	const config = options.config ?? (await imageHostingApi.getConfig());
	const results: UploadResult[] = [];
	for (const file of files) {
		try {
			const r = await uploadImage(file, { ...options, config });
			results.push(r);
		} catch {
			// 单张失败已 Toast，继续下一张
		}
	}
	return results;
}

// 兼容旧命名（七牛专用时代的单文件入口）
export const uploadFileToQiniu = uploadImage;
