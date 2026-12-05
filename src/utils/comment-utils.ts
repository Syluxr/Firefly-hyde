import type { CommentConfig } from "@/types/commentConfig";

/**
 * 评论可用性判定的唯一来源。
 *
 * 「总开关」与「服务商类型」是两个独立维度：
 *   - enabled 控制是否允许出现评论（关掉后不渲染挂载点、入口，也不加载服务商资源）；
 *   - type 记录使用哪个服务商，关闭时原样保留，重新开启无需重填。
 *
 * 旧配置没有 enabled 字段，此时按 type 是否为 "none" 推断，保持升级前的行为。
 */

/** 服务商类型（含 "none"） */
export type CommentProvider = CommentConfig["type"];

/** 总开关的有效值：显式布尔优先，否则由 type 推断 */
export function resolveCommentEnabled(config?: CommentConfig | null): boolean {
	if (!config) return false;
	if (typeof config.enabled === "boolean") return config.enabled;
	return isCommentProviderSelected(config);
}

/** 是否已选定一个真实服务商（不等于总开关） */
export function isCommentProviderSelected(
	config?: CommentConfig | null,
): config is CommentConfig & { type: Exclude<CommentProvider, "none"> } {
	if (!config) return false;
	return Boolean(config.type) && config.type !== "none";
}

/**
 * 是否可以真正渲染评论：总开关开 且 选定服务商。
 * 页面级/文章级开关（frontmatter.comment、各页面 showComment）由调用方再叠加。
 */
export function isCommentAvailable(config?: CommentConfig | null): boolean {
	return resolveCommentEnabled(config) && isCommentProviderSelected(config);
}

/** 最近评论（站点统计页）支持的服务商：只有这两家有公开只读接口 */
export function resolveCommentFeedBackend(config?: CommentConfig | null): {
	provider: "Twikoo" | "Waline";
	server: string;
} | null {
	// 先走 type predicate 收窄类型，再判总开关（isCommentAvailable 返回 boolean，不收窄）
	if (!isCommentProviderSelected(config)) return null;
	if (!resolveCommentEnabled(config)) return null;
	if (config.type === "waline") {
		const server = config.waline?.serverURL?.trim();
		return server ? { provider: "Waline", server } : null;
	}
	if (config.type === "twikoo") {
		const server = config.twikoo?.envId?.trim();
		return server ? { provider: "Twikoo", server } : null;
	}
	return null;
}
