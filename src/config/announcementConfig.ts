import type { AnnouncementConfig } from "../types/announcementConfig";
import settingsAnnouncement from "./settings/announcement.json";
import { applySettings, docSection } from "./settings-utils";

// 后台「博客配置 → 公告兜底」域（仅 KV 公告为空时生效，日常公告用后台「公告」页）：
// settings/announcement.json 深合并覆盖；文档中 link 为单个链接对象，
// 博客侧 AnnouncementConfig.links 为数组形态，保存时由生成器/本模块做双向映射。
const baseAnnouncementConfig: AnnouncementConfig = {
	// 公告标题
	title: "📢 欢迎来访者",

	// 公告内容
	content:
		"👋🏻 欢迎来到我的博客！这里记录学习与生活中的所思所得，希望你能在这里找到有价值的内容。",

	// 是否允许用户关闭公告
	closable: true,

	links: [
		{
			// 启用链接
			enable: true,
			// 链接文本
			text: "了解更多",
			// 链接 URL
			url: "/about/",
			// 内部链接
			external: false,
		},
	],
};

export const announcementConfig: AnnouncementConfig = (() => {
	const merged = applySettings(
		baseAnnouncementConfig,
		settingsAnnouncement as unknown as Record<string, unknown>,
	);
	// 文档 link（单对象）→ links（数组）：link.enable=false 表示无链接；文档无 link 时保持默认
	const doc = docSection(settingsAnnouncement as unknown as Record<string, unknown>, "link");
	if (Object.keys(doc).length > 0) {
		const link = {
			enable: true,
			...(doc as Record<string, unknown>),
		};
		merged.links = link.enable
			? ([link] as NonNullable<AnnouncementConfig["links"]>)
			: [];
	}
	return merged;
})();
