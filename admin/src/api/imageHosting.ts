// 图片上传（图床）API 封装：走 Edge Functions + KV（路径 A，配置秒级生效）
// 与后端 api/image/config.js 数据模型保持一致
import { apiClient } from "./client";

// 图床提供方：repo=直接提交进仓库静态目录（无图床）；custom=外部图床（CloudFlare-ImgBed 等）；
// edgeone=EdgeOne-Imgbed（CNB 图床，PicGo 兼容上传 + 图片记录管理）
export type ImageProvider = "repo" | "custom" | "edgeone";

// 提供方选项（配置页 Select 用）
export const PROVIDER_OPTIONS: { value: ImageProvider; label: string }[] = [
	{ value: "repo", label: "仓库静态图（无图床，随博客构建发布）" },
	{ value: "custom", label: "外部图床（CloudFlare-ImgBed 等兼容服务）" },
	{ value: "edgeone", label: "EdgeOne-Imgbed（CNB 图床）" },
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

// 上传时转换的目标格式(与后端 CONVERT_FORMATS 白名单一致)
export type ConvertFormat = "webp" | "avif";

// 转换格式选项(配置页 Select 用)
export const CONVERT_FORMAT_OPTIONS: { value: ConvertFormat; label: string }[] =
	[
		{ value: "webp", label: "WebP（兼容性好，压缩率高）" },
		{ value: "avif", label: "AVIF（压缩率更高，编码依赖浏览器支持）" },
	];

// 图床业务配置（凭据均存本站 KV，登录后台可读；七牛提供方与字段已移除）
export interface ImageHostingConfig {
	/** 图床提供方 */
	provider: ImageProvider;
	/** repo：图片提交进仓库的目标目录（必须在 public/ 下） */
	repoDir: string;
	/** custom：外部图床上传接口地址（如 https://cfbed.example.com/upload） */
	customUrl: string;
	/** custom：API Token 或 authCode */
	customToken: string;
	/** CloudFlare-ImgBed 管理令牌，需 list/delete 权限 */
	customManageToken: string;
	customAuthMode: CustomAuthMode;
	/** custom：multipart 文件字段名（CloudFlare-ImgBed 为 file） */
	customFileField: string;
	/** custom：响应 JSON 中 URL 的 dot-path（留空=智能解析 publicUrl/src/url） */
	customUrlField: string;
	/** edgeone：图床站点地址（含协议，末尾无需 /；上传走 {地址}/api/upload/picgo） */
	edgeoneUrl: string;
	/** edgeone：图床 PICGO_TOKEN（PicGo 上传码，图床侧环境变量设置后启用） */
	edgeoneToken: string;
	/** edgeone：图床访问密码 SITE_PASSWORD（可选；设了则图片列表/删除管理必填，开放图床留空） */
	edgeonePassword: string;
	maxSizeMB: number;
	enabled: boolean;
	/** 上传前是否在浏览器本地转码为 convertFormat */
	convertEnabled: boolean;
	convertFormat: ConvertFormat;
}

// 已上传图片项（list 接口返回；edgeone 提供方下 key 为记录 id，putTimeMs 为创建时间毫秒）
export interface ImageItem {
	key: string;
	url: string;
	fsize: number;
	putTimeMs: number;
	mimeType: string;
}

export interface ImageListResult {
	items: ImageItem[];
	/** 下一页游标（edgeone 为 offset 字符串；空 = 没有更多） */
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
	// 仓库图片：后端 base64 解码后 git 提交到 public/ 下，返回站内 URL
	repoUpload: (payload: RepoUploadPayload) =>
		apiClient.post<RepoUploadResult>("/api/image/repo", payload),
	// 图片列表（仅 edgeone 提供方）：marker 为下一页游标（空 = 末页）
	list: (marker?: string) =>
		apiClient.get<ImageListResult>(
			`/api/image/list${marker ? `?marker=${encodeURIComponent(marker)}` : ""}`,
		),
	// 图片删除（仅 edgeone 提供方）：key 为记录 id
	remove: (key: string) =>
		apiClient.post<{ ok: true; key: string }>("/api/image/delete", { key }),
};
