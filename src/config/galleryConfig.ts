import type { GalleryConfig } from "@/types/galleryConfig";
import settingsGallery from "./settings/gallery.json";
import { applySettings } from "./settings-utils";

// 相册配置（后台「博客配置 → 相册」域：settings/gallery.json 深合并覆盖；
// albums 增删/改 id 影响相册路由生成，请确保 public/gallery/<id>/ 目录存在对应图片）
const baseGalleryConfig: GalleryConfig = {
	// 相册列表（当前为空，页面会显示空状态）
	albums: [
		// 添加相册的步骤：
		// 1. 在 public/gallery/ 下新建子目录，目录名与下方 id 一致，例如 public/gallery/my-trip/
		// 2. 把图片放进去（支持 jpg/png/webp/avif/gif）
		// 3. 打开下面这段注释，按需修改后保存
		//
		// {
		// 	id: "my-trip",              // 唯一标识，也对应 public/gallery/ 下的目录名
		// 	name: "我的旅行",            // 相册名称
		// 	description: "一次短途旅行", // 相册描述
		// 	location: "某地",            // 拍摄地点
		// 	date: "2026-01-01",          // 日期，格式 YYYY-MM-DD，用于排序
		// 	tags: ["旅行"],              // 标签，用于分类和过滤
		// 	// cover: "/gallery/my-trip/cover.jpg",  // 可选，手动指定封面图
		// 	// password: "",             // 可选，设置后需输入密码查看
		// 	// passwordHint: "",         // 可选，密码提示
		// },
	],

	// 瀑布流最小列宽(px)，浏览器根据容器宽度自动计算列数，默认 240
	// 值越小列数越多，值越大列数越少
	columnWidth: 240,
};

export const galleryConfig: GalleryConfig = applySettings(
	baseGalleryConfig,
	settingsGallery as unknown as Record<string, unknown>,
);
