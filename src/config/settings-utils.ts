/**
 * 后台「博客配置」JSON 化桥接层
 *
 * 设计：
 *   - 管理后台（admin / admin-cf）读写 `src/config/settings/<domain>.json`（22 个域，
 *     域名 = settings/ 目录下 JSON 文件名 = /api/config 的 API key）。
 *   - 每个 settings JSON 是一份**完整配置文档**（后台读-改-写整对象），字段形态以
 *     后台 config-schema 为准（与 src/config/*.ts 的默认值字段名对齐，个别域有
 *     归一化映射，如 announcement.link 单对象 ↔ links 数组、site.rehypeCallouts 顶层
 *     ↔ siteConfig.post.rehypeCallouts）。
 *   - 各配置模块保留 .ts 默认值（类型安全 + 文档作用），构建时用本文件的
 *     applySettings() 把 JSON 文档深合并到默认值上：**JSON 里出现的键覆盖默认值，
 *     未出现的键保持默认值**；数组/标量整体替换，未知键被忽略（不影响类型与运行）。
 *
 * 保存链路：后台 PUT /api/config → git push settings/*.json → CI 构建时各模块
 * 读取新 JSON → 约 3-5 分钟生效（与「资料数据走 git 通道」一致）。
 */

/** 运行时判断「纯对象」（与后台服务端 isPlainObject 同语义） */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 深合并：把 override 中出现的键应用到 target（原地修改并返回 target）。
 *   - 双方都是纯对象 → 递归
 *   - override 为数组 / 标量 / null 之外的值 → 整体替换
 *   - override 为 undefined / null → 跳过（保留 target 原值，后台表单清空某字段
 *     会以空串/空数组表达，不会以 null 表达，故 null 跳过是安全的）
 * 未知键会被复制进 target（运行时无害；TS 层通过返回值断言收敛）。
 */
export function deepMergeInto<T extends Record<string, unknown>>(
	target: T,
	override: unknown,
): T {
	if (!isPlainObject(override)) return target;
	// 泛型 T 只允许索引读取，写入经本地 Record 视图进行（返回仍是原对象）
	const mutable = target as Record<string, unknown>;
	for (const [key, value] of Object.entries(override)) {
		if (value === undefined || value === null) continue;
		const existing = mutable[key];
		if (isPlainObject(existing) && isPlainObject(value)) {
			deepMergeInto(existing, value);
		} else {
			mutable[key] = value;
		}
	}
	return target;
}

/**
 * 把 settings JSON 文档应用到默认配置：克隆默认值 → 深合并 → 收敛回 T。
 * @param base  .ts 模块内的默认值（保持现有类型）
 * @param doc   settings/<domain>.json 导入的文档（unknown，容忍后台写入的任意形态）
 */
export function applySettings<T>(base: T, doc: unknown): T {
	if (!isPlainObject(doc)) return base;
	// structuredClone 兜底：默认值里若有嵌套对象/数组，避免合并时污染模块级单例
	const clone: T =
		typeof structuredClone === "function"
			? structuredClone(base)
			: (JSON.parse(JSON.stringify(base)) as T);
	if (isPlainObject(clone)) {
		deepMergeInto(clone as unknown as Record<string, unknown>, doc);
	}
	return clone;
}

/** 从文档取某个纯对象字段（缺省/非对象 → 空对象），供「域文档 → 子配置」映射用 */
export function docSection(doc: unknown, key: string): Record<string, unknown> {
	if (!isPlainObject(doc)) return {};
	const v = doc[key];
	return isPlainObject(v) ? v : {};
}
