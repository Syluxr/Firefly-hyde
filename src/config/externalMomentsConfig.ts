// 外部说说数据源配置（基于 GitHub Gist，完全免费）
// 数据存储在 GitHub Gist 中，通过 GitHub API 读写
// 添加新说说不会修改仓库中的任何代码
//
// 使用步骤：
// 1. 在 https://gist.github.com 新建一个 secret gist，文件名为 moments.json，内容为 []
// 2. 从 Gist URL 末尾取得 ID，填入下面的 gistId
// 3. 按需填入你的作者信息、后台密码哈希与 GitHub Token
// 不填写 gistId 时，外部说说功能自动失效，页面只显示本地 content/moments 里的动态。
//
// 后台「博客配置 → 站点」域的 diary.defaultAvatar 字段覆盖默认头像。

import settingsSite from "./settings/site.json";
import { docSection } from "./settings-utils";

const baseExternalMomentsConfig = {
	// 是否启用外部说说数据源
	enable: false,

	// GitHub Gist ID（创建 Gist 后从 URL 中获取）
	// TODO: 填入你自己的 Gist ID
	gistId: "",

	// Gist 中的文件名
	fileName: "moments.json",

	// 默认作者信息
	// TODO: 改成你自己的昵称与头像地址
	defaultAuthor: "",
	defaultAvatar: "",

	// 后台登录密码的 SHA-256 哈希（明文密码不再存入代码）
	// 生成方式：echo -n "你的密码" | sha256sum
	// TODO: 填入你自己的密码哈希，留空则后台不可登录
	adminPasswordHash: "",

	// GitHub Token（优先从环境变量 GITHUB_TOKEN 读取）
	// EdgeOne 部署时在环境变量中设置 GITHUB_TOKEN=你的token
	githubToken: process.env.GITHUB_TOKEN || "",
};

export const externalMomentsConfig = (() => {
	const cfg = { ...baseExternalMomentsConfig };
	const diary = docSection(settingsSite as unknown as Record<string, unknown>, "diary");
	if (typeof diary.defaultAvatar === "string") cfg.defaultAvatar = diary.defaultAvatar;
	return cfg;
})();
