/**
 * Track C（Workers 变体）构建流水线——build-workers.mjs 与 deploy-workers.mjs 共用。
 *
 * 对应设计文档 docs/plans/2026-11-19-workers-admin-variant-design.md §3.4：
 *   1. gen-functions（生成 functions/** + worker/routes.generated.js 路由表）
 *   2. CF_WORKERS=1 pnpm build（→ dist/client + dist/server；build 尾部的 EdgeOne 组装器
 *      因未设 BUILD_ADMIN 自动 no-op，与 pnpm build:cf 前两步同语义）
 *   3. BUILD_ADMIN_CF=1 组装 admin-cf（装依赖 → Vite → isomorphic-git CF bundle →
 *      dist/client/admin/、functions/、_headers、_routes.json）
 *   4. 守卫 dist/client/build-info.json；往 .assetsignore 追加 functions/、_routes.json
 *   5. 清理陈旧 .wrangler/deploy/config.json 重定向（防部署被劫持到旧产物配置）
 *
 * 产物是「一条 wrangler deploy 命令即可上线」的 dist/client：build-workers 只构建不部署
 * （CI 的 deploy command 再跑 `npx wrangler deploy`），deploy-workers 构建后直接部署。
 *
 * CI 兜底：wrangler.jsonc 的 build.command 也是 `pnpm build:workers`。即使 Workers Builds 控制台的
 * Build command 仍是旧的 `pnpm build`（EdgeOne 布局、产物在 dist/），deploy 阶段 wrangler 也会按
 * build.command 再构建一次，因此仍能拿到 dist/client；若控制台已正确配置，本脚本靠 alreadyBuilt()
 * 在 CI 中短路，避免重复构建。
 *
 * KV 绑定：本脚本是唯一把 FIREFLY_KV_ID 注入 wrangler 配置的地方（见 materializeWranglerConfig），
 * 无该环境变量时不做任何绑定处理。
 */

import { execSync } from "node:child_process";
import { appendFileSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const ROOT = resolve(__dirname, "..");

function log(msg) {
	console.log(`[workers-build] ${msg}`);
}

function run(cmd, env = {}) {
	log(`$ ${cmd}`);
	execSync(cmd, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
}

/**
 * KV 绑定的环境变量注入。
 *
 * 背景：wrangler 以配置文件为唯一事实来源，部署时会**删除**配置里没有的绑定
 * （workers-sdk#9528：仓库里写空数组或不写，都会清掉控制台手工绑定的 KV）。
 * 因此「后期在控制台绑定」会被下一次 CI 部署覆盖，必须让绑定进入部署配置本身。
 *
 * 做法：从环境变量 FIREFLY_KV_ID（或 FIREFLY_KV_NAMESPACE_ID）读取 namespace id，
 * 把它注入到 wrangler 配置的 kv_namespaces 里；id 只存在于运行时，不进版本库。
 *
 * 全靠环境变量，所以「CI 里怎么让 id 生效」只取决于环境变量在哪个阶段可见：
 *   - Workers Builds 的项目环境变量在构建阶段就可用，因此 build.command（本脚本）注入后，
 *     随后的 `npx wrangler deploy` 直接读到带绑定的 wrangler.jsonc —— 见下方两个落盘分支。
 *
 * 未提供该变量时：直接返回 null，部署照常成功（KV 功能降级，见 wrangler.jsonc 注释）。
 */
const KV_ID_ENV_KEYS = ["FIREFLY_KV_ID", "FIREFLY_KV_NAMESPACE_ID"];

function resolveKvId() {
	for (const key of KV_ID_ENV_KEYS) {
		const v = process.env[key];
		if (v?.trim()) return v.trim();
	}
	return null;
}

/**
 * 生成带 KV 绑定的 wrangler 配置；无 FIREFLY_KV_ID 时返回 null（沿用仓库配置原样部署）。
 *
 * 两种落盘方式，取决于谁在消费这份配置：
 *   - CI（Workers Builds）：Deploy command 是固定的 `npx wrangler deploy`，它只认仓库根的
 *     wrangler.jsonc，无法传 --config。因此**原地**把绑定写进 wrangler.jsonc——CI 是临时检出，
 *     改动不会进版本库。构建阶段（Dashboard 的 Build command）先跑一次，部署时 wrangler
 *     读到的就是已带绑定的配置。
 *   - 本地：写临时文件 wrangler.deploy.jsonc（已 gitignore），用 --config 指过去，
 *     仓库里的 wrangler.jsonc 保持干净（git status 不脏）。
 *
 * @returns {string | null} 要传给 `wrangler deploy --config` 的路径；null 表示沿用默认配置
 */
export function materializeWranglerConfig() {
	const repoConfig = resolve(ROOT, "wrangler.jsonc");
	const src = readFileSync(repoConfig, "utf8");

	const kvId = resolveKvId();
	if (!kvId) {
		if (src.includes('"binding": "FIREFLY_KV"')) {
			log(
				"wrangler.jsonc 已声明 FIREFLY_KV（未写死 id）：部署时将自动继承 Cloudflare 控制台现有 KV 绑定。",
			);
		} else {
			log(
				"未设置 FIREFLY_KV_ID 且 wrangler.jsonc 未声明 FIREFLY_KV：本次部署不含 KV 绑定（KV 功能降级）。",
			);
		}
		return null;
	}

	if (/"binding"\s*:\s*"FIREFLY_KV"[^}]*"id"\s*:/.test(src)) {
		log("wrangler.jsonc 已含 FIREFLY_KV 及其 id，跳过注入。");
		return null;
	}

	const injected = src.includes('"binding": "FIREFLY_KV"')
		? src.replace(
				/\{\s*"binding"\s*:\s*"FIREFLY_KV"\s*\}/,
				`{ "binding": "FIREFLY_KV", "id": "${kvId}" }`,
			)
		: src.replace(
				/("build"\s*:\s*\{[^}]*\})/,
				`$1,\n\n\t"kv_namespaces": [{ "binding": "FIREFLY_KV", "id": "${kvId}" }]`,
			);
	if (injected === src) {
		throw new Error(
			"未能在 wrangler.jsonc 中定位 FIREFLY_KV 或 build 字段，无法注入 KV 绑定；请检查该文件结构。",
		);
	}

	// 去掉 build.command：本地部署已经显式构建过，否则 wrangler 会再跑一遍
	// `pnpm build:workers`，白等一次完整构建。CI 里**必须保留**——那是
	// 「控制台 Build command 还是旧值 → 没有 dist/client」时的唯一兜底（见文件头注释）；
	// 已构建的情况下重跑会被 alreadyBuilt() 短路，代价很小。
	const ciMode = Boolean(process.env.WORKERS_CI || process.env.CI);
	const body = ciMode ? injected : injected.replace(/,?\s*"build"\s*:\s*\{[^}]*\}/, "");

	if (ciMode) {
		writeFileSync(repoConfig, body, "utf8");
		log(
			`CI：已把 FIREFLY_KV（${kvId.slice(0, 8)}…）写入 wrangler.jsonc（临时检出，不入库；保留 build.command 兜底）。`,
		);
		return null;
	}

	const outPath = resolve(ROOT, "wrangler.deploy.jsonc");
	writeFileSync(outPath, body, "utf8");
	log(`已生成临时配置 ${outPath}（FIREFLY_KV → ${kvId.slice(0, 8)}…，已移除 build.command）`);
	return outPath;
}

/**
 * 幂等短路：
 *   - CI（WORKERS_CI/CI）：Build command 若已是 `pnpm build:workers`，wrangler deploy 再次触发 build.command 时短路；
 *   - 本地 deploy-workers（FIREFLY_WORKERS_PREBUILT=1）：刚执行完 buildWorkers() 后调 wrangler deploy，
 *     避免 wrangler.jsonc 的 build.command 再全量跑第二遍构建。
 * 仅当 dist/client 核心产物齐全时短路；独立运行 `pnpm build:workers` 时始终全量构建。
 */
function alreadyBuilt() {
	const canShortCircuit = Boolean(
		process.env.WORKERS_CI ||
			process.env.CI ||
			process.env.FIREFLY_WORKERS_PREBUILT === "1",
	);
	if (!canShortCircuit) return false;
	const client = resolve(ROOT, "dist/client");
	return (
		existsSync(resolve(client, "build-info.json")) &&
		existsSync(resolve(client, "admin/index.html")) &&
		existsSync(resolve(client, "functions"))
	);
}

export function buildWorkers() {
	if (alreadyBuilt()) {
		log("检测到 CI 环境且 dist/client 产物已就位（Build command 已执行），跳过重复构建。");
		return materializeWranglerConfig();
	}

	// 1) 生成 functions/** + Worker 路由表（gen-functions 内含 KEEP 写回，纯 Node 无依赖）
	run("node admin-cf/scripts/gen-functions.mjs");

	// 2) CF 布局构建（CF_WORKERS=1 → dist/client）
	run("pnpm build", { CF_WORKERS: "1" });

	// 3) 组装 admin-cf（admin-cf 依赖安装 + Vite 前端 + isomorphic-git CF bundle + 复制产物/函数）
	run("node scripts/assemble-admin-dist-cf.mjs", { BUILD_ADMIN_CF: "1" });

	// 4) 守卫：CF 布局产物必须存在（对齐 deploy-cf.mjs 的 build-info 校验），防止资产根错位部署
	const siteRoot = existsSync(resolve(ROOT, "dist/client")) ? "dist/client" : "dist";
	if (!existsSync(resolve(ROOT, siteRoot, "build-info.json"))) {
		throw new Error(
			`未找到 ${siteRoot}/build-info.json：CF 布局构建失败或未执行。\n` +
				"  请检查上面 CF_WORKERS=1 pnpm build 的日志。",
		);
	}

	// 4b) 防 API 源码外泄：wrangler 4.147 的 assets schema 不支持 exclude（实测 config-schema.json），
	// 改为往 <assets directory>/.assetsignore 追加 Pages 专用产物（wrangler 上传/本地 dev 均忽略该文件）。
	// functions/ 一旦作为静态文件上传，/functions/_shared/git-cf.js 等 API 源码对公网可读。
	// 注意：_headers **不**忽略——wrangler 4.147 识别静态资产目录下的 _headers 文件（实测
	// “Parsed N valid header rules”），assemble 生成的缓存/安全头靠它生效；_routes.json 无对应
	// 函数运行时，忽略。
	{
		const ignoreFile = resolve(ROOT, siteRoot, ".assetsignore");
		let content = "";
		try {
			content = readFileSync(ignoreFile, "utf8");
		} catch {
			content = ""; // CF adapter 未生成时兜底自建
		}
		const lines = content.split(/\r?\n/);
		const extra = ["functions/", "_routes.json"].filter((p) => !lines.includes(p));
		if (extra.length > 0) {
			const needNewline = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
			appendFileSync(ignoreFile, needNewline + extra.join("\n") + "\n");
			log(`已追加 .assetsignore 忽略项：${extra.join(", ")}`);
		}
	}

	// 4c) 清掉陈旧的 wrangler 重定向态：.wrangler/deploy/config.json 是 wrangler（pages dev 等）
	// 留下的「用某 configPath 替代仓库根配置」状态（2026-11 实测：它会劫持 wrangler dev/deploy，
	// 把部署指向 dist/client/wrangler.json 这类旧产物配置）。仅当它指向「非仓库根 wrangler.jsonc」
	// 时删除，保证部署一定读仓库根 wrangler.jsonc。
	{
		const redirect = resolve(ROOT, ".wrangler", "deploy", "config.json");
		let raw = "";
		try {
			raw = readFileSync(redirect, "utf8");
		} catch {
			raw = "";
		}
		const m = raw.match(/"configPath"\s*:\s*"([^"]+)"/);
		if (m) {
			// configPath 相对 .wrangler/deploy/ 解析
			const targetAbs = resolve(dirname(redirect), m[1].split("\\").join("/"));
			if (targetAbs.toLowerCase() !== resolve(ROOT, "wrangler.jsonc").toLowerCase()) {
				rmSync(redirect, { force: true });
				log(
					`已删除陈旧重定向 .wrangler/deploy/config.json（原指向 ${m[1]}），部署将使用仓库根 wrangler.jsonc`,
				);
			}
		}
	}

	log(`构建完成：${siteRoot}（静态资产 + admin/ + Worker 入口 + Pages 兼容函数）`);

	// 5) KV 绑定注入（放在最后：CI 会原地改写 wrangler.jsonc，需在构建成功后进行）
	return materializeWranglerConfig();
}
