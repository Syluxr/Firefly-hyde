/**
 * 生成/刷新 后台「博客配置」settings JSON 文档（src/config/settings/*.json）
 *
 * 背景：后台 /api/config 读写 src/config/settings/<domain>.json（22 个域），
 * 各配置模块（src/config/*.ts）通过 settings-utils.applySettings() 把这些文档
 * 深合并到 .ts 默认值上。本脚本把当前 .ts 默认值（+ 归一化映射）快照成 JSON 文档，
 * 使「博客配置」各域在仓库里即刻可读可写（消除「文件不存在」报错）。
 *
 * 用法：npx tsx scripts/generate-settings-json.ts
 *   - 幂等：每次按 .ts 模块当前导出值重新生成全部 22 个文件；
 *   - 管理员已改过的 settings/*.json 会被覆盖（快照是 .ts 默认值的基准态），
 *     因此本脚本只在「新增域 / 字段改名」时运行，日常改配置走后台。
 *
 * 输出格式与后台 PUT 通道一致：tab 缩进 + 末尾换行（JSON.stringify(x, null, "\t") + "\n"）。
 */
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const SETTINGS_DIR = resolve(ROOT, "src/config/settings");

// ---------- 1) 占位：模块顶层 import 了 settings/*.json，先确保文件存在 ----------
const DOMAINS = [
	"site",
	"sidebar",
	"wallpaper",
	"music",
	"pio",
	"effects",
	"announcement",
	"comment",
	"cover",
	"profile",
	"sponsor",
	"license",
	"footer",
	"friends-page",
	"relationship",
	"expressive-code",
	"mermaid",
	"plantuml",
	"ad",
	"dynamic",
	"gallery",
	"font",
] as const;

mkdirSync(SETTINGS_DIR, { recursive: true });
for (const domain of DOMAINS) {
	const file = resolve(SETTINGS_DIR, `${domain}.json`);
	if (!existsSync(file)) writeFileSync(file, "{}\n", "utf8");
}

// ---------- 2) 动态导入配置模块（占位就绪后） ----------
const { siteConfig } = await import("../src/config/siteConfig");
const { sidebarLayoutConfig } = await import("../src/config/sidebarConfig");
const { backgroundWallpaper } = await import("../src/config/backgroundWallpaper");
const { musicPlayerConfig } = await import("../src/config/musicConfig");
const { spineModelConfig, live2dWidgetConfig } = await import("../src/config/pioConfig");
const { sakuraConfig } = await import("../src/config/effectsConfig");
const { announcementConfig } = await import("../src/config/announcementConfig");
const { commentConfig } = await import("../src/config/commentConfig");
const { coverImageConfig } = await import("../src/config/coverImageConfig");
const { profileConfig } = await import("../src/config/profileConfig");
const { sponsorConfig } = await import("../src/config/sponsorConfig");
const { licenseConfig } = await import("../src/config/licenseConfig");
const { footerConfig } = await import("../src/config/footerConfig");
const { friendsPageConfig } = await import("../src/config/friendsConfig");
const { relationshipConfig } = await import("../src/config/relationshipConfig");
const { expressiveCodeConfig } = await import("../src/config/expressiveCodeConfig");
const { mermaidConfig } = await import("../src/config/mermaidConfig");
const { plantumlConfig } = await import("../src/config/plantumlConfig");
const { adSettings } = await import("../src/config/adConfig");
const { dynamicConfig } = await import("../src/config/dynamicConfig");
const { galleryConfig } = await import("../src/config/galleryConfig");
const { fontConfig, fontsList } = await import("../src/config/fontConfig");
const { analyticsConfig } = await import("../src/config/analyticsConfig");
const { externalMomentsConfig } = await import("../src/config/externalMomentsConfig");

// ---------- 3) 构建 22 个域文档（形态 = 后台 config-schema） ----------

/** 只挑出存在的键（避免快照里写 undefined 成 JSON null 被后端校验拒绝） */
function pick<T extends Record<string, unknown>>(obj: T, keys: string[]): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
	return out;
}

const siteDoc = {
	...pick(siteConfig as unknown as Record<string, unknown>, [
		"title",
		"subtitle",
		"site_url",
		"description",
		"keywords",
		"timezone",
		"siteStartDate",
		"themeColor",
		"pageWidth",
		"card",
		"navbar",
		"favicon",
		"pages",
		"postListLayout",
		"pagination",
		"categoryBar",
		"tagStyle",
		"foldArticle",
		"bangumi",
		"imageOptimization",
	]),
	// 文档用顶层键，博客侧映射到 siteConfig.post.*（见 siteConfig.ts applySiteSettings）
	showLastModified: (siteConfig.post as unknown as Record<string, unknown>).showLastModified,
	outdatedThreshold: (siteConfig.post as unknown as Record<string, unknown>).outdatedThreshold,
	sharePoster: (siteConfig.post as unknown as Record<string, unknown>).sharePoster,
	generateOgImages: (siteConfig.post as unknown as Record<string, unknown>).generateOgImages,
	rehypeCallouts: (siteConfig.post as unknown as Record<string, unknown>).rehypeCallouts,
	// 文档键 anime.bilibili.uid ↔ 博客 siteConfig.bilibili.uid
	anime: { bilibili: { uid: siteConfig.bilibili?.uid ?? "" } },
	// 文档键 diary.defaultAvatar ↔ 博客 externalMomentsConfig.defaultAvatar
	diary: { defaultAvatar: externalMomentsConfig.defaultAvatar },
	lang: siteConfig.lang,
	// 分析统计子文档（博客侧合并进 analyticsConfig）
	analytics: analyticsConfig,
};

const docs: Record<string, unknown> = {
	site: siteDoc,
	sidebar: sidebarLayoutConfig,
	wallpaper: backgroundWallpaper,
	music: musicPlayerConfig,
	pio: { spine: spineModelConfig, live2d: live2dWidgetConfig },
	effects: sakuraConfig,
	announcement: {
		title: announcementConfig.title,
		content: announcementConfig.content,
		closable: announcementConfig.closable,
		// 文档 link 单对象 ↔ 博客 links 数组（取第一个）
		...(announcementConfig.links?.[0] ? { link: announcementConfig.links[0] } : {}),
	},
	comment: commentConfig,
	cover: coverImageConfig,
	profile: profileConfig,
	sponsor: sponsorConfig,
	license: licenseConfig,
	footer: footerConfig,
	"friends-page": pick(friendsPageConfig as unknown as Record<string, unknown>, [
		"title",
		"description",
		"showCustomContent",
		"showComment",
		"randomizeSort",
	]),
	relationship: relationshipConfig,
	"expressive-code": expressiveCodeConfig,
	mermaid: mermaidConfig,
	plantuml: plantumlConfig,
	ad: adSettings,
	dynamic: dynamicConfig,
	gallery: galleryConfig,
	font: { fontConfig, fontsList },
};

// ---------- 4) 写盘（tab 缩进 + 末尾换行，与后台 PUT 序列化格式一致） ----------
for (const domain of DOMAINS) {
	const doc = docs[domain] ?? {};
	const file = resolve(SETTINGS_DIR, `${domain}.json`);
	writeFileSync(file, `${JSON.stringify(doc, null, "\t")}\n`, "utf8");
	console.log(`[settings] ${domain}.json 已生成（${Object.keys(doc).length} 个顶层键）`);
}
console.log(`[settings] 完成：${DOMAINS.length} 个域 → src/config/settings/`);
