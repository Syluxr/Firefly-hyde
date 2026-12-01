// 构建记录 API 封装：读仓库主分支的 CI 构建记录
// 数据源在服务端选择（CNB 构建日志 / Cloudflare 构建记录 / GitHub Actions，见 BUILDS_SOURCE）
import { apiClient } from "./client";

export interface BuildItem {
	sn: string;
	status: string;
	commitTitle: string;
	createTime: string;
	duration: number;
	sha: string;
	targetRef: string;
	buildLogUrl: string;
	userName: string;
}

export interface BuildListResult {
	builds: BuildItem[];
	total: number;
}

export const buildsApi = {
	list: (pageSize = 20) =>
		apiClient.get<BuildListResult>(`/api/build/status?page_size=${pageSize}`),
};
