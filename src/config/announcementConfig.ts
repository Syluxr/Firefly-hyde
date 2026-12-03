import type { AnnouncementConfig } from "../types/announcementConfig";
import settingsAnnouncement from "./settings/announcement.json";
import { applySettings, docSection } from "./settings-utils";

// 后台「博客配置 → 公告兜底」域（仅 KV 公告为空时生效，日常公告用后台「公告」页）：
// settings/announcement.json 深合并覆盖；文档中 link 为单个链接对象，
// 博客侧 AnnouncementConfig.links 为数组形态，保存时由生成器/本模块做双向映射。
const baseAnnouncementConfig: AnnouncementConfig = {
	// 公告标题
	title: "",

	// 公告内容
	content: "",

	// 是否允许用户关闭公告
	closable: true,

	links: [],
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
