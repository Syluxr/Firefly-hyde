import type { FriendLink, FriendsPageConfig } from "../types/friendsConfig";
import settingsFriendsPage from "./settings/friends-page.json";
import { applySettings } from "./settings-utils";

// 后台「博客配置 → 友链页面」域：settings/friends-page.json 深合并覆盖页面级配置
// （友链条目数据本身走 KV，见后台「资料数据 → 友链」）
const baseFriendsPageConfig: FriendsPageConfig = {
	// 页面标题，如果留空则使用 i18n 中的翻译
	title: "友链墙",

	// 页面描述文本，如果留空则使用 i18n 中的翻译
	description: "",

	// 是否显示底部自定义内容（friends.mdx 中的内容）
	showCustomContent: false, // 本站信息、申请表单、注意事项已内联，故关闭

	// 是否显示评论区，需要先在commentConfig.ts启用评论系统
	showComment: false,

	// 是否开启随机排序配置，如果开启，就会忽略权重，构建时进行一次随机排序
	randomizeSort: false,

	// 本站点信息（用于友链申请表单，请改为你自己的站点信息）
	site: {
		// TODO: 改成你自己的站点信息
		name: "Your Blog",
		desc: "你的站点描述",
		url: "https://your-domain.com",
		avatar: "/assets/avatar.avif",
		rss: "https://your-domain.com/rss.xml",
	},

	// 注意事项
	notes: [
		{
			title: "互换原则",
			content: "请先将本站添加到您的友链页面，确认后会添加您的友链",
		},
		{
			title: "链接维护",
			content: "友链网站长期无法访问或内容违规，将会被移除",
		},
		{
			title: "内容要求",
			content: "内容积极向上，不含有任何含色情/反动/暴力等违法违规内容",
		},
		{
			title: "站点要求",
			content: "支持 HTTPS，以原创内容为主，能够正常访问且有持续更新",
		},
		{
			title: "通过审核",
			content: "工作日 48 小时内，节假日顺延",
		},
	],
};

export const friendsPageConfig: FriendsPageConfig = applySettings(
	baseFriendsPageConfig,
	settingsFriendsPage as unknown as Record<string, unknown>,
);

// 友链配置
//
// 模板自带的示例友链已全部移除，请按下面的结构添加你自己的友链：
//
// {
// 	title: "站点名称",
// 	desc: "一句话描述",
// 	siteurl: "https://example.com",
// 	imgurl: "https://example.com/avatar.png",
// 	tags: ["技术", "生活"],
// 	weight: 10,           // 数值越大越靠前
// 	enabled: true,        // 设为 false 可临时隐藏而不删除
// 	// rss: "https://example.com/rss.xml",   // 可选：手动指定 feed 地址，留空则自动探测
// 	// screenshot: "https://example.com/og.png", // 可选：悬停预览图
// }
export const friendsConfig: FriendLink[] = [];

// 「加入的项目」区块数据源（复用 FriendLink 结构），留空时该区块自动隐藏
export const friendsProjects: FriendLink[] = [];

/**
 * 获取已启用的友链，并按权重从高到低排序。
 * 页面在友链为空时会展示「暂无友链」占位，不会报错。
 */
export function getEnabledFriends(): FriendLink[] {
	const enabled = friendsConfig.filter((friend) => friend.enabled !== false);
	if (!friendsPageConfig.randomizeSort) {
		return enabled.sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
	}
	return enabled
		.map((friend) => ({ friend, key: Math.random() }))
		.sort((a, b) => a.key - b.key)
		.map(({ friend }) => friend);
}
