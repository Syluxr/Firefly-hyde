import type { MermaidConfig } from "../types/mermaidConfig";
import settingsMermaid from "./settings/mermaid.json";
import { applySettings } from "./settings-utils";

/**
 * Mermaid 图表渲染配置
 *
 * 使用 merman 在构建时将 mermaid 代码块渲染为静态 SVG，
 * 支持浅色/深色双主题，通过 CSS 自动切换。
 * 后台「博客配置 → Mermaid」域：settings/mermaid.json 深合并覆盖。
 *
 * @see https://github.com/Latias94/merman
 */
const baseMermaidConfig: MermaidConfig = {
	/**
	 * 亮色模式主题。
	 * 可选：editor-light、gruvbox-light、ayu-light。
	 */
	lightTheme: "editor-light",

	/**
	 * 暗色模式主题。
	 * 可选：editor-dark、one-dark、gruvbox-dark、ayu-dark。
	 */
	darkTheme: "editor-dark",
};

export const mermaidConfig: MermaidConfig = applySettings(
	baseMermaidConfig,
	settingsMermaid as unknown as Record<string, unknown>,
);
