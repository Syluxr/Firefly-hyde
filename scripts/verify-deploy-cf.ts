// 部署后状态确认（Cloudflare Pages 版）
//
// 流程：CF Pages 部署完成后，轮询线上构建指纹 build-info.json，
// 确认「线上版本 == 本次构建的 commit」。不通过则重试若干次，
// 仍不通过则以非零退出码结束流水线（与 EdgeOne 版 scripts/verify-deploy.ts 同一机制）。
//
// 与 EdgeOne 版的差异：
//   - 站点根目录优先 dist/client（CF_WORKERS 构建布局，见 scripts/site-root.ts）
//   - 目标 origin 由 CF_ORIGIN 环境变量提供（CNB 变量 / 本地 .env），回退 build-info.json 内 siteUrl
//   - 缓存头读 cf-cache-status（EdgeOne 为 eo-cache-status）
//
// 用法：CF_ORIGIN=https://your-cf-domain npx tsx scripts/verify-deploy-cf.ts

import { readFile } from "node:fs/promises";
import { friendsProbeConfig } from "../src/config/friendsProbeConfig";

type BuildInfo = {
	commit: string;
	branch?: string;
	builtAt?: string;
	siteUrl?: string;
};

const { retries, intervalMs, timeoutMs } = friendsProbeConfig.verify;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 优先读 dist/client/（CF 布局）再回退 dist/ 与 public/ */
const CANDIDATE_PATHS = [
	"dist/client/build-info.json",
	"dist/build-info.json",
	"public/build-info.json",
];

async function readLocalBuildInfo(): Promise<{
	info: BuildInfo | null;
	found: boolean;
}> {
	for (const path of CANDIDATE_PATHS) {
		try {
			const info = JSON.parse(await readFile(path, "utf8")) as BuildInfo;
			return { info, found: true };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				console.error(
					`[CF 部署校验] 构建指纹 ${path} 解析失败：${error instanceof Error ? error.message : String(error)}`,
				);
				return { info: null, found: true };
			}
		}
	}
	return { info: null, found: false };
}

/**
 * 校验边缘缓存没有返回旧页面。
 * 请求不带随机参数的首页，比对页面内 <meta name="build-version"> 与本次 commit。
 */
async function verifyHtmlFreshness(
	siteUrl: string,
	expectedCommit: string,
): Promise<void> {
	const response = await fetch(`${siteUrl}/`, {
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!response.ok) {
		throw new Error(`首页请求失败：HTTP ${response.status}`);
	}

	const html = await response.text();
	const cacheStatus = response.headers.get("cf-cache-status") ?? "unknown";
	const lastModified = response.headers.get("last-modified") ?? "unknown";
	const versionMatch = html.match(
		/<meta[^>]+name="build-version"[^>]+content="([^"]+)"/,
	);
	const onlineVersion = versionMatch?.[1] ?? null;

	if (onlineVersion === expectedCommit) {
		console.log(
			`[CF 部署校验] 首页版本校验通过：build-version=${onlineVersion}，cf-cache-status=${cacheStatus}`,
		);
		return;
	}

	throw new Error(
		onlineVersion
			? `首页仍是旧版本：页面标记 ${onlineVersion} ≠ 本次构建 ${expectedCommit}` +
					`（cf-cache-status=${cacheStatus}，Last-Modified=${lastModified}）；CF Pages 缓存通常秒级生效，若持续旧版本请在 Cloudflare 控制台 Purge 缓存`
			: `首页未返回 build-version 标记（cf-cache-status=${cacheStatus}，Last-Modified=${lastModified}）；` +
				"响应大概率是旧缓存，或构建未注入版本标记",
	);
}

async function main(): Promise<void> {
	const { info: local, found } = await readLocalBuildInfo();
	if (!local) {
		if (!found) {
			console.error(
				"[CF 部署校验] 未找到构建指纹，请先执行构建（CF_WORKERS=1 pnpm build）。\n" +
					`  当前工作目录：${process.cwd()}\n` +
					`  查找路径：${CANDIDATE_PATHS.join("、")}`,
			);
		} else {
			console.error(
				"[CF 部署校验] 构建指纹内容异常（缺少有效字段），请重新执行构建生成",
			);
		}
		process.exit(1);
	}
	if (local.commit === "unknown") {
		console.error(
			"[CF 部署校验] 构建指纹中的 commit 为 unknown（构建环境取不到 git/CNB_COMMIT），无法比对线上版本",
		);
		process.exit(1);
	}
	const cfOrigin = (process.env.CF_ORIGIN ?? local.siteUrl ?? "").replace(/\/+$/, "");
	if (!cfOrigin) {
		console.error(
			"[CF 部署校验] 缺少 CF_ORIGIN 环境变量，且 build-info.json 未含 siteUrl，无法确定线上地址",
		);
		process.exit(1);
	}
	const expected = local.commit;
	console.log(
		`[CF 部署校验] 目标站点 ${cfOrigin}，期望版本 ${expected}，最多重试 ${retries} 次（间隔 ${intervalMs}ms）`,
	);

	for (let attempt = 1; attempt <= retries; attempt++) {
		// 附加随机查询串，绕开边缘缓存，避免读到旧版本
		const url = `${cfOrigin}/build-info.json?t=${Date.now()}-${attempt}`;
		try {
			const response = await fetch(url, {
				headers: { "Cache-Control": "no-cache" },
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (response.ok) {
				const online = (await response.json()) as BuildInfo;
				if (online.commit === expected) {
					console.log(
						`[CF 部署校验] 通过：线上已更新到 ${expected}（第 ${attempt} 次校验，构建于 ${online.builtAt ?? "未知"}）`,
					);
					try {
						await verifyHtmlFreshness(cfOrigin, expected);
					} catch (error) {
						console.error(
							`[CF 部署校验] 失败：${error instanceof Error ? error.message : String(error)}`,
						);
						process.exit(1);
					}
					return;
				}
				console.warn(
					`[CF 部署校验] 第 ${attempt} 次校验：线上版本 ${online.commit} ≠ 本次 ${expected}`,
				);
			} else {
				console.warn(
					`[CF 部署校验] 第 ${attempt} 次校验：HTTP ${response.status}`,
				);
			}
		} catch (error) {
			console.warn(
				`[CF 部署校验] 第 ${attempt} 次校验请求失败：${error instanceof Error ? error.message : String(error)}`,
			);
		}
		if (attempt < retries) await sleep(intervalMs);
	}

	console.error(
		`[CF 部署校验] 失败：线上在 ${(retries * intervalMs) / 1000}s 内未更新到 ${expected}`,
	);
	process.exit(1);
}

await main();
