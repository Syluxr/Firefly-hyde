import type { SponsorConfig } from "../types/sponsorConfig";
import settingsSponsor from "./settings/sponsor.json";
import { applySettings } from "./settings-utils";

// 后台「博客配置 → 赞助」域：settings/sponsor.json 深合并覆盖
const baseSponsorConfig: SponsorConfig = {
	// 页面标题，如果留空则使用 i18n 中的翻译
	title: "",

	// 页面描述文本，如果留空则使用 i18n 中的翻译
	description: "",

	// 打赏用途说明
	usage:
		"您的打赏将用于服务器维护、内容创作和功能开发，帮助我持续提供优质内容。",

	// 是否显示打赏者列表
	showSponsorsList: true,

	// 是否显示评论区，需要先在commentConfig.ts启用评论系统
	showComment: true,

	// 是否在文章详情页底部显示打赏按钮
	showButtonInPost: true,

	// 打赏方式列表
	// TODO: 换成你自己的收款码图片（放到 public/assets/images/sponsor/ 下），再把 enabled 改为 true
	methods: [
		{
			name: "支付宝",
			icon: "fa7-brands:alipay",
			// 收款码图片路径（需要放在 public 目录下）
			qrCode: "/assets/images/sponsor/alipay.png",
			link: "",
			description: "使用 支付宝 扫码打赏",
			enabled: false,
		},
		{
			name: "微信",
			icon: "fa7-brands:weixin",
			qrCode: "/assets/images/sponsor/wechat.png",
			link: "",
			description: "使用 微信 扫码打赏",
			enabled: false,
		},
	],

	// 打赏者列表（可选）
	// TODO: 填入你自己的打赏者记录
	sponsors: [],
};

export const sponsorConfig: SponsorConfig = applySettings(
	baseSponsorConfig,
	settingsSponsor as unknown as Record<string, unknown>,
);
