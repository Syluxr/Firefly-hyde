/**
 * 广告位配置（后台「博客配置 → 广告」域，settings/ad.json）
 *
 * 顶层两个广告位 ad1 / ad2（与后台 config-schema/ad.ts 一致）：
 *   - 侧边栏「广告」组件通过 configId（"ad1" / "ad2"）引用本配置；
 *     未填 configId 的旧组件仍走 specificConfig.ad 内联配置（向后兼容）。
 *   - 后台编辑 settings/ad.json 后 git push，CI 构建后生效（约 3-5 分钟）。
 */
import type { AdConfig } from "@/types/sidebarConfig";
import settingsAd from "./settings/ad.json";
import { applySettings } from "./settings-utils";

export type AdSettings = {
	ad1: AdConfig;
	ad2: AdConfig;
};

// 默认值（与 sidebarConfig 中原内联广告块一致；ad.json 快照自此处）
const baseAdSettings: AdSettings = {
	ad1: {
		image: {
			src: "/assets/images/ad/ad-placeholder.webp",
			alt: "广告横幅",
			link: "https://your-domain.com",
			external: true,
		},
		closable: false,
		displayCount: -1,
		padding: { all: "1rem" },
	},
	ad2: {
		title: "支持博主",
		content: "如果您觉得本站内容对您有帮助，欢迎支持我们的创作！您的支持是我们持续更新的动力。",
		link: {
			text: "支持一下",
			url: "about/",
			external: false,
		},
		closable: false,
		displayCount: -1,
	},
};

export const adSettings: AdSettings = applySettings(
	{ ...baseAdSettings, ad1: { ...baseAdSettings.ad1 }, ad2: { ...baseAdSettings.ad2 } },
	// 文档是 { ad1, ad2 } 两个子文档分别覆盖（深合并）
	settingsAd as unknown as Record<string, unknown>,
);

/** 按 configId 取广告位配置（"ad1" / "ad2"），未知 id 返回 undefined */
export function getAdByConfigId(configId?: string): AdConfig | undefined {
	if (configId === "ad1") return adSettings.ad1;
	if (configId === "ad2") return adSettings.ad2;
	return undefined;
}
