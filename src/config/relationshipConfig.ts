import type { RelationshipConfig } from "../types/RelationshipConfig";
import settingsRelationship from "./settings/relationship.json";
import { applySettings } from "./settings-utils";

// 后台「博客配置 → 恋爱计时」域：settings/relationship.json 深合并覆盖
const baseRelationshipConfig: RelationshipConfig = {
	// 恋爱开始日期
	startDate: "2026-01-06",
	// 双方名称
	name1: "---------TSH",
	name2: "CXY---------",
	// 双方头像
	avatar1: "https://re.tsh520.cn/zl/tsh.jpg",
	avatar2: "https://re.tsh520.cn/zl/cxy.jpg",
	// 小组件标题
	title: "我和宝宝在一起已经",
};

export const relationshipConfig: RelationshipConfig = applySettings(
	baseRelationshipConfig,
	settingsRelationship as unknown as Record<string, unknown>,
);
