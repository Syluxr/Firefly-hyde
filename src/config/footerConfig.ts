/**
 * 页脚自定义 HTML 注入配置（后台「博客配置 → 页脚」域，settings/footer.json）
 *
 * 页脚 HTML 正文走「页面内容 → 页脚 HTML」Tab（spec 通道，整文件读写
 * src/config/FooterConfig.html，git push 后构建生效）。
 * enable=true 时 Footer 组件注入 FooterConfig.html 内容。
 * 备案信息由 icp 和 gongan 分别配置，留空时显示「待填写」。
 */
import settingsFooter from "./settings/footer.json";
import { applySettings } from "./settings-utils";

export type FooterConfig = {
	// 是否注入 FooterConfig.html 的自定义内容
	enable: boolean;
	// ICP 备案号（如「粤ICP备1234567890-1」）。
	// 非空时页脚备案区渲染为可点击链接（指向 beian.miit.gov.cn）；
	// 留空则页脚显示「ICP 备案：待填写」占位（备案完成后台修改后随构建生效）。
	icp?: string;
	// 公安备案号（如「粤公网安备 12345678901234 号」）。留空则显示「公安备案：待填写」。
	gongan?: string;
};

const baseFooterConfig: FooterConfig = {
	enable: false,
	icp: "",
	gongan: "",
};

export const footerConfig: FooterConfig = applySettings(
	baseFooterConfig,
	settingsFooter as unknown as Record<string, unknown>,
);
