/**
 * 构建产物根目录。
 *
 * Astro 静态站点与 EdgeOne / 独立服务器构建均输出到 dist。
 */
export function resolveSiteRoot(): string {
	return "dist";
}
