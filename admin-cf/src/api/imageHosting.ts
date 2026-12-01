// 图片上传（图床）API 封装：走 Edge Functions + KV（路径 A，配置秒级生效）
// 与后端 edge-functions/api/image/config.js 数据模型保持一致
import { apiClient } from "./client";

// 图床提供方：qiniu=七牛云（缺省）；repo=直接提交进仓库静态目录（无图床）；custom=外部图床
export type ImageProvider = "qiniu" | "repo" | "custom";

// 提供方选项（配置页 Select 用）
export const PROVIDER_OPTIONS: { value: ImageProvider; label: string }[] = [
	{ value: "qiniu", label: "七牛云 Kodo" },
	{ value: "repo", label: "仓库静态图（无图床，随博客构建发布）" },
	{ value: "custom", label: "外部图床（CloudFlare-ImgBed 等兼容服务）" },
];

// 外部图床认证传递方式：header=Authorization Bearer；query=上传地址追加 ?authCode=
export type CustomAuthMode = "header" | "query";

export const CUSTOM_AUTH_MODE_OPTIONS: {
	value: CustomAuthMode;
	label: string;
}[] = [
	{ value: "header", label: "Authorization: Bearer <Token>" },
	{ value: "query", label: "URL 参数 authCode（CloudFlare-ImgBed 上传码）" },
];

// 七牛存储区域代号（与后端 REGIONS 白名单一致）
export type QiniuRegion = "z0" | "z1" | "z2" | "na0" | "as0";

// 区域选项（配置页 Select 用）：代号 → 展示名
export const REGION_OPTIONS: { value: QiniuRegion; label: string }[] = [
	{ value: "z0", label: "华东-浙江 (z0)" },
	{ value: "z1", label: "华北-河北 (z1)" },
	{ value: "z2", label: "华南-广东 (z2)" },
	{ value: "na0", label: "北美 (na0)" },
	{ value: "as0", label: "东南亚 (as0)" },
];

// 上传时转换的目标格式(与后端 CONVERT_FORMATS 白名单一致)
export type ConvertFormat = "webp" | "avif";

// 转换格式选项(配置页 Select 用)
export const CONVERT_FORMAT_OPTIONS: { value: ConvertFormat; label: string }[] =
	[
		{ value: "webp", label: "WebP（兼容性好，压缩率高）" },
		{ value: "avif", label: "AVIF（压缩率更高，编码依赖浏览器支持）" },
	];

// 图床业务配置（七牛 AK/SK 不在配置里，只存 EdgeOne 环境变量）
export interface ImageHostingConfig {
	/** 图床提供方 */
	provider: ImageProvider;
	bucket: string;
	domain: string;
	region: QiniuRegion;
	prefix: string;
	/** repo：图片提交进仓库的目标目录（必须在 public/ 下） */
	repoDir: string;
	/** custom：外部图床上传接口地址（如 https://cfbed.example.com/upload） */
	customUrl: string;
	/** custom：API Token 或 authCode */
	customToken: string;
	customAuthMode: CustomAuthMode;
	/** custom：multipart 文件字段名（CloudFlare-ImgBed 为 file） */
	customFileField: string;
	/** custom：响应 JSON 中 URL 的 dot-path（留空=智能解析 publicUrl/src/url） */
	customUrlField: string;
	maxSizeMB: number;
	enabled: boolean;
	/** 上传前是否在浏览器本地转码为 convertFormat */
	convertEnabled: boolean;
	convertFormat: ConvertFormat;
}

// 上传凭证签发结果：token/key 由后端生成，publicUrl 为后端权威拼接的最终访问地址
export interface UploadTokenResult {
	token: string;
	key: string;
	uploadHost: string;
	publicUrl: string;
}

// 已上传图片项（list 接口返回；putTimeMs 已由后端从七牛 100ns 纪元转成毫秒）
export interface QiniuImageItem {
	key: string;
	url: string;
	fsize: number;
	putTimeMs: number;
	mimeType: string;
}

export interface ImageListResult {
	items: QiniuImageItem[];
	marker: string;
	hasMore: boolean;
}

// 仓库图片提交请求 / 结果（provider=repo）
export interface RepoUploadPayload {
	name: string;
	mime: string;
	dataBase64: string;
}

export interface RepoUploadResult {
	ok: boolean;
	url: string;
	key: string;
	commit: string;
	branch: string;
}

export const imageHostingApi = {
	getConfig: () => apiClient.get<ImageHostingConfig>("/api/image/config"),
	saveConfig: (data: ImageHostingConfig) =>
		apiClient.put<{ ok: true; config: ImageHostingConfig }>(
			"/api/image/config",
			data,
		),
	createToken: (filename: string) =>
		apiClient.post<UploadTokenResult>("/api/image/token", { filename }),
	// 仓库图片：后端 base64 解码后 git 提交到 public/ 下，返回站内 URL
	repoUpload: (payload: RepoUploadPayload) =>
		apiClient.post<RepoUploadResult>("/api/image/repo", payload),
	// scope=prefix 只看配置前缀下的图；all 看整个空间。marker 为七牛分页游标
	list: (scope: "prefix" | "all", marker?: string) =>
		apiClient.get<ImageListResult>(
			`/api/image/list?scope=${scope}${marker ? `&marker=${encodeURIComponent(marker)}` : ""}`,
		),
	remove: (key: string) =>
		apiClient.post<{ ok: true; key: string }>("/api/image/delete", { key }),
};
