// 页脚开关配置 schema（P1）
// 页脚 HTML 正文走「页面内容」页的「页脚 HTML」Tab（spec 通道 FooterConfig.html）
import type { ConfigDomainSchema } from "./types";

export const footerSchema: ConfigDomainSchema = {
	domain: "footer",
	label: "页脚",
	group: "内容",
	hasForm: true,
	groups: [
		{
			label: "开关",
			help: "页脚自定义 HTML（徽章/计时等）请到「页面内容 → 页脚 HTML」编辑",
			fields: [
				{
					key: "enable",
					label: "启用页脚 HTML 注入",
					control: "switch",
					help: "关闭后不注入 FooterConfig.html 的自定义内容",
				},
			],
		},
		{
			label: "备案信息",
			help: "页脚备案区随博客构建发布（git 提交后生效，非秒级）；ICP 留空时页脚显示「待填写」占位",
			fields: [
				{
					key: "icp",
					label: "ICP 备案号",
					control: "input",
					placeholder: "如 粤ICP备1234567890-1",
					help: "留空则页脚显示「ICP 备案：待填写」；填写后链接到 beian.miit.gov.cn",
				},
				{
					key: "gongan",
					label: "公安备案号",
					control: "input",
					placeholder: "如 粤公网安备 12345678901234 号",
					help: "留空则页脚显示「公安备案：待填写」；填写后链接到 beian.mps.gov.cn",
				},
			],
		},
	],
};
