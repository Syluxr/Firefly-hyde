import type { SiteConfig } from "@/types/siteConfig";
import { resolvePageToggles } from "../utils/page-toggle-utils";
import { resolveSiteLangFromDoc } from "../utils/site-config-utils";
import settingsSite from "./settings/site.json";
import {
	applySettings,
	deepMergeInto,
	isPlainObject,
} from "./settings-utils";

// 定义站点语言
// 语言代码，例如：'zh_CN', 'zh_TW', 'en', 'ja', 'ru', 'ko'。
// 后台「博客配置 → 站点」域的 lang 字段可覆盖（settings/site.json）
const siteDoc = settingsSite as unknown as Record<string, unknown>;
const SITE_LANG = resolveSiteLangFromDoc(siteDoc.lang, "zh_CN");

// 页面开关配置 - 控制特定页面的访问权限，设为false会返回404并自动隐藏对应的导航栏菜单项
const pages = resolvePageToggles({
	// ── 社交 (Social) ──────────────────────────────────

	// 友链页面开关
	friends: true,

	// ── 我的 (My) ──────────────────────────────────

	// 动态页面开关
	dynamic: true,
	// 项目展示页开关
	projects: true,
	// 相册页面开关
	gallery: true,
	// 书签导航页面开关
	booknav: true,
	// 哔哩哔哩追番页面开关
	bilibili: true,
	// 番组计划页面开关
	bangumi: true,
	// VNDB页面开关
	vndb: true,
	// MyAnimeList页面开关
	mal: true,
	// 设备页面开关
	devices: true,
	// 时间线页面开关
	timeline: true,
	// 技能页面开关
	skills: true,
	// 追番页面开关
	anime: true,
	// 音乐可视化页面开关
	music: true,
	// 足迹地图页面开关
	places: true,

	// ── 关于 (About) ──────────────────────────────────

	// 打赏页面开关
	sponsor: true,
});

// 后台「博客配置 → 站点」域：settings/site.json 为归一化文档（config-schema/site.ts 形态），
// 由 applySiteSettings() 映射到本默认值后导出。文档中无对应博客消费的键（未知键）被忽略；
// 文档未出现的键保持 .ts 默认值。
const baseSiteConfig: SiteConfig = {
	// 站点标题
	// TODO: 改成你的站点名称
	title: "My Blog",

	// 站点副标题
	// TODO: 改成你的副标题
	subtitle: "这里填站点副标题",

	// 站点 URL
	// TODO: 改成你的正式域名（含协议，末尾不要带 /），影响 RSS、OG、站点地图等绝对链接
	site_url: "https://your-domain.com",

	// 站点描述
	// TODO: 改成你的站点描述
	description: "这里填站点描述，会用于 SEO 和社交分享卡片。",

	// 站点关键词
	keywords: [
		"个人博客",
		"Astro",
		"技术博客",
		"静态博客",
		"生活记录",
	],

	// 主题色
	themeColor: {
		// 主题色的默认色相，范围从 0 到 360。例如：红色：0，青色：200，蓝绿色：250，粉色：345
		hue: 270,
		// 是否对访问者隐藏主题色选择器
		fixed: false,
		// 默认模式："light" 亮色，"dark" 暗色，"system" 跟随系统
		defaultMode: "system",
	},

	// 页面整体宽度（单位：rem）
	// 数值越大可以让页面内容区域更宽
	// 在使用单侧栏边栏时，建议调低一些宽度以获得更好的视觉效果。
	pageWidth: 105,

	// 网站Card样式配置
	card: {
		// 是否开启卡片边框和阴影，开启后让网站更有立体感
		border: false,
		// 是否让卡片风格跟随主题色相
		followTheme: true,
	},

	// Favicon 配置
	// 如果启用了OpenGraph图片功能，数组中需要包含png格式的favicon图标
	// TODO: 放入你自己的 favicon 图标（public/favicon/ 下）后在此填入路径，再按需配置 theme/sizes
	favicon: [],

	// 标签页图标（favicon）是否跟随导航栏头像（后台「博客配置 → 站点 → 导航栏」开关）
	// 开启后 favicon 用导航栏头像的当前来源（个人资料头像或 navbar.logo），关闭则使用 favicon 列表配置
	faviconFollowNavbar: false,

	// 导航栏配置
	navbar: {
		// 导航栏Logo
		// 支持三种类型：
		// 1. Astro图标库: { type: "icon", value: "material-symbols:home-pin-outline" }
		// 2. 本地图片（public目录，不优化）: { type: "image", value: "/assets/images/logo.webp", alt: "Logo" }
		// 3. 本地图片（src目录，自动优化但会增加构建时间）: { type: "image", value: "assets/images/logo.webp", alt: "Logo" }
		// 4. 网络图片: { type: "url", value: "https://example.com/logo.png", alt: "Logo" }
		// image 和 url 类型可额外设置 valueDark，用于暗色模式下显示另一张图片，不设置则亮暗色共用 value
		// 例如: { type: "image", value: "assets/images/logo.png", valueDark: "assets/images/logo-dark.png", alt: "Logo" }
		// 使用 Astro 图标库时不需要设置 valueDark，图标会自动跟随主题亮暗色切换
		logo: {
			type: "image",
			value: "assets/images/logo.webp",
			alt: "🍀",
		},
		// 导航栏标题
		// TODO: 改成你的站点名（可与 title 不同，这里显示在导航栏 Logo 右侧）
		title: "My Blog",
		// 全宽导航栏，导航栏是否占满屏幕宽度
		widthFull: true,
		// 导航菜单对齐方式，left：左对齐，center：居中
		menuAlign: "center",
		// 导航栏图标和标题是否跟随主题色
		followTheme: false,
		// 导航栏模式navbarMode：
		// "static"：不固定，随页面滚动消失
		// "fixed"：固定在顶部常显
		// "dynamic"：固定在顶部，下滑隐藏、轻微上滑显示
		navbarMode: "dynamic",
		// 导航栏 Logo 是否跟随「个人资料」头像（profileConfig.avatar），亮暗色共用该头像
		followProfileAvatar: false,
	},

	// 站点开始日期，用于统计运行天数
	siteStartDate: "2026-10-03",

	// 站点时区（IANA 时区字符串），用于格式化bangumi、rss里的构建日期时间等等..
	// 示例："Asia/Shanghai", "UTC", 如果为空，则按照构建服务器的时区进行时区转换
	timezone: "Asia/Shanghai",

	// 页面开关配置 - 控制特定页面的访问权限，设为false会返回404并自动隐藏对应的导航栏菜单项
	pages,

	// 足迹地图配置（高德地图）
	placesMap: {
		// 高德 Web 端 JS API Key
		amapKey: "599f1507ae283cc3d8fe300a2327b876",
		// 高德安全密钥
		amapSecurityJsCode: "a128a9062568528700bbd3a8cc574a37",
		// 站点主人位置（地图初始中心和标记点）
		ownerLocation: {
			lng: 113.321276,
			lat: 23.119376,
			label: "中国尊",
		},
	},
	// 说说页面封面配置（微信朋友圈风格）
	// TODO: 放入你自己的封面图到 public/ 或 src/assets/ 后填入路径，再改为 enable: true
	momentsCover: {
		enable: false,
		image: "",
	},

	// 分类导航栏开关，在首页和归档页顶部显示分类快捷导航
	categoryBar: true,

	// 分类导航栏按钮样式
	// "pill"：胶囊，主题色浅底圆角
	// "rectangle"：矩形，配色同胶囊，仅圆角更小
	categoryStyle: "rectangle",

	// 标签样式，作用于文章列表底部标签、标签页和侧边栏标签
	// "pill"：胶囊，主题色底圆角
	// "pill-gray"：胶囊，中性灰底圆角
	// "rectangle"：矩形，主题色底小圆角
	tagStyle: "pill",

	// 归档页是否折叠非最新年份文章，禁用后默认展开全部年份
	foldArticle: true,

	// ── 文章列表布局配置 ──────────────────────────────────
	postListLayout: {
		defaultMode: "grid",
		mobileDefaultMode: "grid",
		allowSwitch: true,
		allowCoverSwitch: true,
		showCover: true,
		// 列表模式下封面图显示在哪一侧："right" 右侧，"left" 左侧
		// 网格模式的封面固定在卡片顶部，不受此项影响
		coverPosition: "right",
		// 文章简介显示行数，设为 0 则不截断
		descriptionLines: 2,
		// 文章卡片底部统计和发布日期是否显示图标
		showStatsIcons: true,
		// 标签显示位置
		// 设置为"meta"：显示在文章标题下的元数据
		// 设置为"bottom"：顶替stats在底部显示
		tagsPosition: "bottom",
		// 底部标签样式，仅在 tagsPosition 为 "bottom" 时生效
		// "chip"：按钮样式，形状跟随上方的 tagStyle 配置
		// "text"：无底色，只有文字
		tagsBottomStyle: "chip",
		// PostMeta 元数据显示控制
		meta: {
			// 是否显示发布日期
			showPublished: true,
			// 是否显示分类
			showCategory: true,
			// 是否显示标签
			showTags: true,
			// 标签数量，设为 0 则不限制
			tagCount: 3,
			// 是否显示字数
			showWords: false,
			// 是否显示阅读时间
			showReadingTime: false,
		},
		// 底部 PostStats 统计信息显示控制
		// 如果tagsPosition设置为"bottom"，则stats将不显示
		stats: {
			// 是否显示发布日期
			showPublished: true,
			// 是否显示字数
			showWords: true,
			// 是否显示阅读时间
			showReadingTime: true,
		},
		// 网格布局配置，仅在 defaultMode 为 "grid" 或允许切换布局时生效
		grid: {
			// 是否开启瀑布流布局，同时有封面图和无封面图的混合文章推荐开启
			masonry: false,
			// 网格模式卡片最小宽度(px)，浏览器根据容器宽度自动计算列数
			columnWidth: 320,
			// 网格模式封面是否撑满卡片贴边
			// true：封面顶到卡片左右和上边缘，只有上面两角是圆角
			// false：封面按卡片内边距内缩，上、左、右留出间距，四角都是圆角
			coverFullWidth: false,
		},
	},

	// 分页配置
	pagination: {
		// 每页显示的文章数量
		postsPerPage: 12,
	},

	// ── 文章内容页配置 ──────────────────────────────────
	post: {
		// 提醒框（Admonitions）配置，修改后需要重启开发服务器才能生效
		// 主题：'github' | 'obsidian' | 'vitepress' | 'docusaurus'，每个主题风格和语法不同，可根据喜好选择
		rehypeCallouts: {
			theme: "vitepress",
			// 是否启用兼容 Python-Markdown 风格的 admonition 语法（!!!和???语法）
			// 注意：只有 theme 配置成 obsidian 主题才能基本支持这些语法，其他主题会有样式问题或不兼容的情况
			enablePythonMarkdownAdmonitions: false,
		},
		// 文章页底部的"上次编辑时间"卡片开关
		showLastModified: true,
		// 文章过期阈值（天数），超过此天数才显示"上次编辑"卡片
		outdatedThreshold: 30,
		// 是否显示文章页的分享按钮
		share: true,
		// 是否显示文章页的分享海报生成按钮（开启后文章底部会出现"生成分享海报"功能）
		sharePoster: false,
		// 是否显示上一篇/下一篇文章导航
		postNavigation: true,
		// 是否显示相关文章推荐
		relatedPosts: true,
		// 是否显示随机文章推荐
		randomPosts: true,
		// OpenGraph图片功能，注意开启后要渲染很长时间，不建议本地调试的时候开启
		generateOgImages: true,
		// 沉浸阅读配置：电脑端文章详情页右下角按钮，进入后只留文章卡片+左侧目录
		immersiveReading: {
			// 总开关：false 则不显示按钮
			enable: true,
			// 进入文章页是否默认开启沉浸阅读
			defaultOn: false,
			// 沉浸阅读中是否显示目录栏
			tocEnabled: true,
			// 目录栏位置："left" | "right"
			tocPosition: "left",
		},
	},

	// ── Bilibili配置 ──────────────────────────────────
	bilibili: {
		// 你的 Bilibili 用户 UID
		// TODO: 填入你自己的 UID；留空则追番页无数据
		uid: "",
	},

	// ── 番组计划bangumi配置 ──────────────────────────────────
	bangumi: {
		// Bangumi用户ID
		// TODO: 填入你自己的 Bangumi 用户 ID；留空则跳过抓取
		userId: "",
		// 数据模式：static=构建时获取，dynamic=客户端实时获取
		// static 模式在构建时获取数据并静态渲染，部署后数据不更新
		// dynamic 模式在浏览器中实时请求 API，始终显示最新数据
		mode: "dynamic",
		// Bangumi API 地址
		// 注意：api.bangumi.pro 已无 DNS 记录（NXDOMAIN），构建期必然 ENOTFOUND，
		// 因此改用公开镜像 bgmapi.anibt.net（接口兼容 bgm.tv 的 /v0 规范）。
		// 自建反代时直接替换此地址即可。
		apiUrl: "https://bgmapi.anibt.net",
		// 详情页地址（镜像只提供 API，条目页仍指向官方站点）
		subjectBaseUrl: "https://bgm.tv/subject/",
		// 条目类型排序，数组中的类型将按顺序优先展示
		// 可选值: "anime" | "book" | "music" | "game" | "real" (暂不支持"real"类型)
		// 未列出的类型将按默认顺序排在后面
		categoryOrder: ["anime", "book", "music", "game"],
		// 控制各分类的启用状态（true/false），未指定的分类默认启用
		// categories: {
		// 	game: false, // 禁用游戏分类显示
		// },
		// NSFW 处理："off" 不过滤 | "blur" 仅模糊封面 | "hide" 隐藏条目
		nsfw: "hide",
	},

	// ── VNDB配置 ──────────────────────────────────
	vndb: {
		// VNDB 用户 ID
		// TODO: 填入你自己的 VNDB 用户 ID（形如 u123456）；留空则跳过抓取
		userId: "",
		// 数据模式：static=构建时获取，dynamic=客户端实时获取
		// static 模式在构建时获取数据并静态渲染，部署后数据不更新
		// dynamic 模式在浏览器中实时请求 API，始终显示最新数据
		mode: "static",
		// 构建时下载并压缩封面到 public/vndb-covers，图片由本站服务器提供
		downloadCovers: false,
		// VNDB API 地址
		apiUrl: "https://api.vndb.org/kana",
		// 条目详情页地址，末尾需要带 /
		vnBaseUrl: "https://vndb.org/",
		// 私密列表访问令牌，仅 static 模式下使用；不要把真实令牌提交到公开仓库！
		apiToken: "",
		// NSFW 处理："off" 不过滤 | "blur" 仅模糊封面 | "hide" 隐藏条目
		nsfw: "hide",
	},

	// ── MyAnimeList配置 ──────────────────────────────────
	mal: {
		// MyAnimeList 用户名（列表需为公开状态，私密列表无法读取）
		// TODO: 填入你自己的 MAL 用户名；留空则跳过抓取
		username: "",
		// MyAnimeList Client ID，在 https://myanimelist.net/apiconfig 注册免费应用后获取
		// TODO: 填入你自己的 Client ID（原模板自带的 ID 已移除）
		clientId: "",
		// MAL API 地址
		apiUrl: "https://api.myanimelist.net/v2",
		// 动画条目详情页地址，末尾需要带 /
		animeBaseUrl: "https://myanimelist.net/anime/",
		// 漫画条目详情页地址，末尾需要带 /
		mangaBaseUrl: "https://myanimelist.net/manga/",
		// NSFW 处理："off" 不过滤 | "blur" 仅模糊封面 | "hide" 隐藏条目
		nsfw: "hide",
	},

	// 音乐配置
	music: {
		// TODO: 换成你自己的网易云歌单 ID
		playlists: [
			{
				id: "",
				name: "我的收藏",
				server: "netease",
				type: "playlist",
			},
		],
	},

	// 图像优化及响应式配置
	// ── 图像优化配置 ──────────────────────────────────
	// 图像优化压缩只保留avif或webp
	// 响应式图像是为在不同设备上提高性能而调整的图像。这些图像可以调整大小以适应其容器，并且可以根据访问者的屏幕尺寸和分辨率以不同的大小提供。
	// Astro 仅能对 src 目录下的图像进行优化，src 目录下的图像越多，构建时间会越长
	// Astro 图像文档 https://docs.astro.build/zh-cn/guides/images/
	imageOptimization: {
		// 输出图片格式
		// - "avif": 仅输出 AVIF 格式（最新技术，最小体积，目前兼容性较低，构建时间较长）
		// - "webp": 仅输出 WebP 格式（体积适中，兼容性好，构建时间短）
		// - "both": 同时输出 AVIF 和 WebP（浏览器自动选择最佳格式）
		formats: "webp",
		// 图片压缩质量 (1-100)，值越低体积越小但质量越差，推荐 70-85
		quality: 85,
		// 为特定域名的图片添加 referrerpolicy="no-referrer" 属性
		// 支持通配符 *，例如：["i0.hdslb.com", "*.bilibili.com"]
		// 可解决指定域名图片加载时的 403 问题（如防盗链图片）
		noReferrerDomains: [
			"*.hdslb.com",
			"*.bilibili.com",
			"*.myanimelist.net",
			"*.vndb.org",
		],
	},

	// ── 订阅 (RSS / Atom) 配置 ──────────────────────────────────
	feed: {
		// 订阅条目内容模式：
		// - "full": 包含文章正文全文（默认）
		// - "summary": 仅包含文章摘要/描述，不含正文，体积更小
		contentMode: "full",
	},

	// 站点语言，可被 settings/site.json 的 lang 覆盖（见文件顶部 SITE_LANG 解析）
	lang: SITE_LANG,
};

/**
 * 应用 settings/site.json（归一化文档）到站点默认值：
 *   1. 同名键直接深合并（title/subtitle/site_url/description/keywords/themeColor/
 *      pageWidth/card/favicon/navbar/pages/postListLayout/pagination/
 *      categoryBar/tagStyle/foldArticle/bangumi/imageOptimization 等）；
 *   2. 键名归一化映射（文档键 → .ts 实际消费键）：
 *      - rehypeCallouts          → post.rehypeCallouts
 *      - showLastModified        → post.showLastModified
 *      - outdatedThreshold       → post.outdatedThreshold
 *      - sharePoster             → post.sharePoster
 *      - generateOgImages        → post.generateOgImages
 *      - anime.bilibili.uid      → bilibili.uid
 *      - navbar.stickyNavbar     → navbar.navbarMode（false→static）
 */
function applySiteSettings(base: SiteConfig, doc: unknown): SiteConfig {
	const merged = applySettings(base, doc);
	if (!isPlainObject(doc)) return merged;
	const d = doc as Record<string, unknown>;

	// post 子键映射
	const post = merged.post as unknown as Record<string, unknown>;
	if (isPlainObject(d.rehypeCallouts) && isPlainObject(post.rehypeCallouts)) {
		deepMergeInto(post.rehypeCallouts as Record<string, unknown>, d.rehypeCallouts);
	}
	if (typeof d.showLastModified === "boolean") post.showLastModified = d.showLastModified;
	if (typeof d.outdatedThreshold === "number") post.outdatedThreshold = d.outdatedThreshold;
	if (typeof d.sharePoster === "boolean") post.sharePoster = d.sharePoster;
	if (typeof d.generateOgImages === "boolean") post.generateOgImages = d.generateOgImages;

	// anime.bilibili.uid → bilibili.uid
	const anime = isPlainObject(d.anime) ? (d.anime as Record<string, unknown>) : undefined;
	const bili = anime?.bilibili;
	if (bili && isPlainObject(bili) && typeof bili.uid === "string") {
		(merged.bilibili as unknown as Record<string, unknown>).uid = bili.uid;
	}

	// navbar.stickyNavbar（后台开关）→ navbarMode（.ts 实际消费键）
	const navbarDoc = isPlainObject(d.navbar) ? (d.navbar as Record<string, unknown>) : undefined;
	if (navbarDoc && isPlainObject(merged.navbar)) {
		const nav = merged.navbar as unknown as Record<string, unknown>;
		if (navbarDoc.stickyNavbar === false) nav.navbarMode = "static";
		else if (typeof navbarDoc.navbarMode === "string") nav.navbarMode = navbarDoc.navbarMode;
	}

	// pages：文档里只管理部分开关，其余（booknav/bilibili/vndb/mal/places…）保持 .ts 默认
	// （深合并已把 doc.pages 合进 merged.pages，此处无需再处理；仅防御非布尔值）
	if (isPlainObject(d.pages) && isPlainObject(merged.pages)) {
		for (const [k, v] of Object.entries(d.pages)) {
			if (typeof v !== "boolean") delete (merged.pages as Record<string, unknown>)[k];
		}
	}
	return merged;
}

export const siteConfig: SiteConfig = applySiteSettings(
	baseSiteConfig,
	settingsSite as unknown as Record<string, unknown>,
);
