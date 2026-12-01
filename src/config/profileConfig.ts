import type { ProfileConfig } from "../types/profileConfig";
import settingsProfile from "./settings/profile.json";
import { applySettings } from "./settings-utils";

// 后台「博客配置 → 个人资料」域：settings/profile.json 深合并覆盖
const baseProfileConfig: ProfileConfig = {
	// 头像
	// 图片路径支持三种格式：
	// 1. public 目录（以 "/" 开头，不优化）："/assets/images/avatar.webp"
	// 2. src 目录（不以 "/" 开头，自动优化但会增加构建时间，推荐）："assets/images/avatar.avif"
	// 3. 远程 URL："https://example.com/avatar.jpg"
	// TODO: 换成你自己的头像
	avatar: "assets/images/avatar.avif",

	// 名字
	// TODO: 换成你的名字
	name: "Your Name",

	// 个人签名
	// TODO: 换成你的签名
	bio: "Hello, I'm Your Name.",

	// 链接配置
	// 已经预装的图标集：fa7-brands，fa7-regular，fa7-solid，material-symbols，simple-icons
	// 访问https://icones.js.org/ 获取图标代码，
	// 如果想使用尚未包含相应的图标集，则需要安装它
	// `pnpm add @iconify-json/<icon-set-name>`
	// showName: true 时显示图标和名称，false 时只显示图标
	// TODO: 下面全部改成你自己的账号，不需要的条目整段删除
	links: [
		{
			name: "GitHub",
			icon: "fa7-brands:github",
			url: "https://github.com/your-github-username",
			showName: false,
		},
		{
			name: "Email",
			icon: "fa7-solid:envelope",
			url: "mailto:your@email.com",
			showName: false,
		},
		{
			name: "RSS",
			icon: "fa7-solid:rss",
			url: "/rss/",
			showName: false,
		},
	],
};

export const profileConfig: ProfileConfig = applySettings(
	baseProfileConfig,
	settingsProfile as unknown as Record<string, unknown>,
);
