// 侧边栏配置 schema（P0）
import type { ConfigDomainSchema } from "./types";

// 各组件类型在左右侧的存放情况（由现有 sidebarConfig.ts 决定，不凭空添加对侧支持）
// side: "left" | "right" | "both"
export const WIDGET_SIDE_MAP: Record<string, "left" | "right" | "both"> = {
	profile: "left",
	announcement: "left",
	music: "left",
	categories: "left",
	tags: "left",
	quoteOfTheDay: "left",
	umamiStats: "left",
	relationship: "left",
	timeGreeting: "right",
	dynamic: "right",
	weather: "right",
	stats: "right",
	siteInfo: "right",
	calendar: "right",
	sidebarToc: "right",
	schedule: "right",
};

const WIDGET_TYPE_OPTIONS = [
	{ label: "个人资料（左侧）", value: "profile" },
	{ label: "公告（左侧）", value: "announcement" },
	{ label: "音乐（左侧）", value: "music" },
	{ label: "分类（左侧）", value: "categories" },
	{ label: "标签（左侧）", value: "tags" },
	{ label: "今日一言（左侧）", value: "quoteOfTheDay" },
	{ label: "数据统计（左侧）", value: "umamiStats" },
	{ label: "恋爱时光（左侧）", value: "relationship" },
	{ label: "时间问候（右侧）", value: "timeGreeting" },
	{ label: "最新动态（右侧）", value: "dynamic" },
	{ label: "天气（右侧）", value: "weather" },
	{ label: "站点统计（右侧）", value: "stats" },
	{ label: "站点信息（右侧）", value: "siteInfo" },
	{ label: "站点日历（右侧）", value: "calendar" },
	{ label: "文章目录（右侧）", value: "sidebarToc" },
	{ label: "日程（右侧）", value: "schedule" },
];

const POSITION_OPTIONS = [
	{ label: "顶部固定", value: "top" },
	{ label: "粘性定位", value: "sticky" },
];

// 字段键名与前台 src/config/sidebarConfig.ts + src/utils/responsive-utils.ts 的消费键严格对齐：
//   showOnPostPage        文章详情页是否显示
//   hideOnNonPostPage     非文章详情页是否隐藏（true = 仅文章页显示）——注意是「隐藏」语义
//   specificConfig.*      组件专属配置（前台按 specificConfig.<组件名>.<字段> 读取）
//   side                  组件所在侧（由现有存放位置决定，不可跨侧移动）
const widgetItemSchema = [
	{
		key: "type",
		label: "组件类型",
		control: "select" as const,
		options: WIDGET_TYPE_OPTIONS,
		help: "左侧组件与右侧组件由存放位置决定，选择后自动归入对应侧",
	},
	{ key: "enable", label: "启用", control: "switch" as const },
	{
		key: "position",
		label: "位置",
		control: "select" as const,
		options: POSITION_OPTIONS,
		help: "移动端底部组件无此字段",
	},
	{
		key: "showOnPostPage",
		label: "文章页显示",
		control: "switch" as const,
	},
	{
		key: "hideOnNonPostPage",
		label: "非文章页隐藏",
		control: "switch" as const,
		help: "开启后该组件仅在文章详情页显示",
	},
	{
		key: "specificConfig.collapseThreshold",
		label: "折叠阈值",
		control: "number" as const,
		min: 0,
		visibleWhenType: ["categories", "tags"],
		help: "分类/标签组件：超过该数量自动折叠",
	},
	{
		key: "specificConfig.calendar.showHeatmap",
		label: "显示热力图",
		control: "switch" as const,
		visibleWhenType: ["calendar"],
		help: "仅日历组件",
	},
	{
		key: "specificConfig.dynamic.limit",
		label: "动态条数限制",
		control: "number" as const,
		min: 1,
		visibleWhenType: ["dynamic"],
		help: "仅最新动态组件",
	},
	{
		key: "specificConfig.siteInfo.unknownBuildPlatform",
		label: "未知构建平台文案",
		control: "input" as const,
		visibleWhenType: ["siteInfo"],
		placeholder: "Cloudflare",
		help: "仅站点信息组件；识别失败时显示",
	},
];

const emptyWidget = {
	type: "profile",
	enable: true,
	position: "top",
	showOnPostPage: true,
};

export const sidebarSchema: ConfigDomainSchema = {
	domain: "sidebar",
	label: "侧边栏",
	group: "布局",
	hasForm: true,
	groups: [
		{
			label: "布局",
			fields: [
				{ key: "enable", label: "启用侧边栏", control: "switch" },
				{
					key: "position",
					label: "侧边栏位置",
					control: "select",
					options: [
						{ label: "仅左侧", value: "left" },
						{ label: "仅右侧", value: "right" },
						{ label: "双侧", value: "both" },
					],
				},
				{
					key: "tabletSidebar",
					label: "平板显示侧",
					control: "select",
					options: [
						{ label: "左侧", value: "left" },
						{ label: "右侧", value: "right" },
					],
					help: "双侧模式下平板端显示哪一侧",
				},
				{
					key: "hideSidebarOnPostPage",
					label: "文章页隐藏侧边栏",
					control: "switch",
				},
			],
		},
		{
			label: "组件",
			help: "组件归入左侧还是右侧由组件类型决定（见选项标注），不可跨侧移动。",
			fields: [
				{
					key: "leftComponents",
					label: "左侧组件",
					control: "objectList",
					itemLabelKey: "type",
					emptyItem: emptyWidget,
					itemSchema: widgetItemSchema,
					help: "左侧边栏组件，渲染顺序 = 数组顺序",
				},
				{
					key: "rightComponents",
					label: "右侧组件",
					control: "objectList",
					itemLabelKey: "type",
					emptyItem: {
						...emptyWidget,
						type: "timeGreeting",
					},
					itemSchema: widgetItemSchema,
					help: "右侧边栏组件，渲染顺序 = 数组顺序",
				},
			],
		},
		{
			label: "移动端底部组件",
			fields: [
				{
					key: "mobileBottomComponents",
					label: "移动端组件列表",
					control: "objectList",
					itemLabelKey: "type",
					emptyItem: {
						type: "profile",
						enable: true,
						showOnPostPage: true,
					},
					itemSchema: widgetItemSchema.filter(
						(f) => f.key !== "position",
					),
					help: "移动端（<768px）底部组件，独立于左右侧边栏",
				},
			],
		},
	],
};
