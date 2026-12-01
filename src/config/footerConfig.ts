/**
 * 页脚自定义 HTML 注入配置（后台「博客配置 → 页脚」域，settings/footer.json）
 *
 * 页脚 HTML 正文走「页面内容 → 页脚 HTML」Tab（spec 通道，整文件读写
 * src/config/FooterConfig.html，git push 后构建生效）。
 * 本配置只管开关：enable=true 时 Footer 组件注入 FooterConfig.html 内容。
 * 默认 false —— 与现状零回归（未启用前页脚保持原样）。
 */
import settingsFooter from "./settings/footer.json";
import { applySettings } from "./settings-utils";

export type FooterConfig = {
	// 是否注入 FooterConfig.html 的自定义内容
	enable: boolean;
};

const baseFooterConfig: FooterConfig = {
	enable: false,
};

export const footerConfig: FooterConfig = applySettings(
	baseFooterConfig,
	settingsFooter as unknown as Record<string, unknown>,
);
