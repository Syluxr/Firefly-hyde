/**
 * 从 admin/（EdgeOne 变体，唯一事实源）生成 admin-cf/functions/ 的「生成部分」。
 *
 * 生成内容（每次重跑覆盖）：
 *   functions/api/**          —— 由 admin/edge-functions/api/** 与 admin/cloud-functions/api/** 合并
 *   functions/_shared/{cookie,frontmatter,response}.js —— 原样复制自 cloud _shared（纯函数）
 *   worker/routes.generated.js —— Worker 路由表（Track C：Workers 变体入口 entry.js 消费）
 *
 * 手工维护（KEEP 集，重跑不覆盖，由人审改）：
 *   functions/_middleware.js
 *   functions/_shared/{jwt-cf,git-cf,requireAuth-cf,cnb}.js
 *     （cnb.js 为 CF 目标感知读通道：默认 CNB OpenAPI，GIT_REMOTE_URL 指向 GitHub 时读 GitHub API；
 *       与写通道 git-cf.js 共享 GIT_REMOTE_URL/CNB_TOKEN，保证读写同源，故不随 admin/ 同步覆盖。
 *       构建记录数据源另由 BUILDS_SOURCE 选择（auto/cf/cnb/github；auto + GitHub 源在有 CF 凭据时
 *       默认读 Cloudflare 构建，无凭据回退 GitHub Actions），cf 走 Cloudflare REST API）
 *   functions/api/auth/login.js
 *   functions/_shared/vendor/**（由 scripts/bundle-isomorphic-git-cf.mjs 生成）
 *   worker/entry.js            —— Track C（Workers 变体）fetch 入口，路由表由生成器产出
 *
 * 平台改写规则：
 *   1. edge 派生文件：内联 getKV()（读 EdgeOne 全局 firefly_kv）→ getKV(context)（读 CF 绑定 FIREFLY_KV）；
 *      其余 firefly_kv 字样（注释/错误文案）→ FIREFLY_KV
 *   2. cloud 派生文件：_shared 导入改指 cf 变体（git.js→git-cf.js、requireAuth.js→requireAuth-cf.js、
 *      jwt.js→jwt-cf.js）；posts/index.js 去掉 node:fs/node:path，工作树读取改仓库门面 dir.read()
 *   3. 路由：CF Pages catch-all 语法为 [[...param]]（EdgeOne 为 [[param]]）→ posts/[[path]].js 改名
 *
 * 用法：node scripts/gen-functions.mjs   （在 admin-cf/ 下；CI 与本地均可）
 */

import { cp, mkdir, readFile, rm, stat, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, sep } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ADMIN_CF = resolve(__dirname, "..");
const REPO_ROOT = resolve(ADMIN_CF, "..");
const ADMIN = resolve(REPO_ROOT, "admin");
const FUNCS = resolve(ADMIN_CF, "functions");
const MANIFEST = resolve(FUNCS, ".generated-manifest.json");

// 手工维护文件（重跑不覆盖；删除/生成时跳过）
const KEEP = new Set([
	"functions/_middleware.js",
	"functions/_shared/jwt-cf.js",
	"functions/_shared/git-cf.js",
	"functions/_shared/requireAuth-cf.js",
	"functions/_shared/cnb.js",
	"functions/_shared/memory-fs-client.js",
	"functions/api/auth/login.js",
	"worker/entry.js",
]);

function log(msg) {
	console.log(`[gen-functions] ${msg}`);
}

async function listFilesRecursive(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) await listFilesRecursive(full, out);
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

/**
 * 计算相对 base 的仓库相对路径，**统一用正斜杠**。
 *
 * 必须归一化：Windows 下 path.relative/slice 会产出 `api\posts\index.js`，
 * 而下方所有 `rel === "api/posts/index.js"` 之类的判断都以正斜杠书写，
 * 直接比较会静默失配（既不报错也不生效），导致：
 *   - posts/index.js 的 node:fs 改写被跳过 → CF Workers 运行时 import 失败
 *   - catch-all 改名被跳过 → 生成 `[[path]].js`（EdgeOne 语法），CF 不识别
 * 2026-11 审计实测确认。
 */
function toRepoRel(base, full) {
	return full.slice(base.length + 1).split(sep).join("/");
}

/** edge 派生文件改写：getKV 换 CF 绑定访问，其余 firefly_kv/EdgeOne 文案替换，并加固 cookie 解码与 JWT_SECRET trim */
function transformEdge(src) {
	let out = src;
	// getKV 函数体（无嵌套花括号，匹配到第一个顶格闭合 }）
	out = out.replace(
		/function getKV\(\) \{[\s\S]*?\n\}/,
		'function getKV(context) {\n' +
			"\t// CF Pages：KV 为项目级绑定，经 context.env 访问（绑定名 FIREFLY_KV）\n" +
			"\tconst kv = context?.env?.FIREFLY_KV;\n" +
			"\tif (!kv) return null;\n" +
			"\treturn kv;\n" +
			"}",
	);
	// 调用点 getKV() → getKV(context)（定义行已是 getKV(context)，不受影响）
	out = out.replace(/\bgetKV\(\)/g, "getKV(context)");
	// 其余 firefly_kv 字样（注释 / 错误文案）→ FIREFLY_KV
	out = out.replace(/firefly_kv/g, "FIREFLY_KV");
	// 平台错误提示：EdgeOne 控制台 → Cloudflare 控制台
	out = out.replaceAll("请在 EdgeOne 控制台配置", "请在 Cloudflare 控制台配置");
	// 加固内联 readCookie：畸形百分号编码不应触发未捕获 URIError 500
	out = out.replace(
		'if (k === name) return decodeURIComponent(v.join("="));',
		'if (k === name) { const raw = v.join("="); try { return decodeURIComponent(raw); } catch { return raw; } }',
	);
	// 加固内联 JWT_SECRET 读取：容忍 wrangler secret put 尾部空白/换行，与 login.js / requireAuth-cf.js 一致
	out = out.replace(
		"const secret = context.env?.JWT_SECRET;",
		'const secret = (context.env?.JWT_SECRET || "").trim();',
	);
	return out;
}

/** cloud 派生文件改写：_shared 导入指向 cf 变体 */
function transformCloudImport(src) {
	return src
		.replaceAll('"../../_shared/git.js"', '"../../_shared/git-cf.js"')
		.replaceAll('"../../_shared/requireAuth.js"', '"../../_shared/requireAuth-cf.js"')
		.replaceAll('"../../_shared/jwt.js"', '"../../_shared/jwt-cf.js"');
}

/** posts/index.js 专项：去 node:fs/node:path，工作树读取改仓库门面 */
function transformPostsIndex(src) {
	let out = src.replace('\nimport { readFile } from "node:fs/promises";', "").replace(
		'\nimport { join } from "node:path";',
		"",
	);
	out = out.replace(
		/const filePath = join\(dir, absPath\);\n(\t+)let raw;\n(\t+)try \{\n(\t+)raw = await readFile\(filePath, "utf8"\);\n(\t+)\} catch \{\n(\t+)continue;\n(\t+)\}/,
		// 每组直接用原缩进：$1=let raw 层、$2=try、$3=raw=、$4=} catch、$5=continue、$6=}
		"$1let raw;\n$2try {\n$3raw = await dir.read(absPath);\n$4} catch {\n$5continue;\n$6}\n$1if (raw == null) continue; // 文件已被并发删除，跳过",
	);
	// 消除替换后 `let raw;` 行可能残留的多余前导空白（正则已吞掉原行首，此处兜底归一）
	out = out.replace(/^[ \t]+(let raw;)$/m, "\t\t\t\t$1");
	// 注释同步（工作树 → 仓库门面）
	out = out.replace(
		"// 在工作树内再读一遍并改写，保证与 clone 内容一致",
		"// dir 为内存仓库门面（无工作树）：再读一遍并改写，保证与仓库内容一致",
	);
	if (!out.includes("dir.read(absPath)")) {
		throw new Error("posts/index.js 专项改写未命中（源码结构可能已变化），请人工检查");
	}
	return out;
}

/**
 * friend-apply.js 专项（CF）：IP 取值优先级改写。
 *
 * EdgeOne 源里 `x-forwarded-for` 优先、`cf-connecting-ip` 兜底；在 CF 上这个顺序是错的——
 * cf-connecting-ip 由边缘写入且客户端不可伪造，而 x-forwarded-for 可被请求方随意填写。
 * 顺序反了意味着攻击者每次带一个不同 XFF 就能绕过 friend_apply_rl_* 的 IP 限流。
 * 该改写放在生成器里（而非直接改产物），保证重跑 gen 不会丢失。
 */
function transformFriendApplyIp(src) {
	const OLD = `	const xff = h.get("x-forwarded-for") || h.get("X-Forwarded-For");
	if (xff) {
		const first = xff.split(",")[0].trim();
		if (first) return first;
	}
	if (context.clientIp) return String(context.clientIp);
	const real = h.get("x-real-ip") || h.get("cf-connecting-ip");
	if (real) return real.trim();
	return "unknown";`;
	const NEW = `	// CF：cf-connecting-ip 由边缘写入、客户端不可伪造，必须优先于可伪造的 x-forwarded-for，
	// 否则每次伪造不同 XFF 即可绕过 IP 限流。
	const cfIp = h.get("cf-connecting-ip");
	if (cfIp) return cfIp.trim();
	const xff = h.get("x-forwarded-for") || h.get("X-Forwarded-For");
	if (xff) {
		const first = xff.split(",")[0].trim();
		if (first) return first;
	}
	if (context.clientIp) return String(context.clientIp);
	const real = h.get("x-real-ip");
	if (real) return real.trim();
	return "unknown";`;
	if (!src.includes(OLD)) {
		throw new Error(
			"friend-apply.js IP 取值改写未命中（上游 admin/ 源码结构可能已变化），请人工检查",
		);
	}
	let out = src.replace(OLD, NEW);
	// CF KV 支持 expirationTtl：给限流 key 加 24h 自动过期，避免 friend_apply_rl_* 长期堆积
	out = out.replace(
		"await kv.put(state.key, JSON.stringify(next));",
		"await kv.put(state.key, JSON.stringify(next), { expirationTtl: Math.ceil(RL_WINDOW_MS / 1000) });",
	);
	// CF 支持 context.waitUntil：把企微通知放后台执行，避免阻塞公开申请响应
	const NOTIFY_OLD = `	// 通知失败不影响申请成功
	try {
		await sendWecomNotify(context, app);
	} catch (err) {
		console.error("notify wrapper:", err);
	}`;
	const NOTIFY_NEW = `	// 通知失败不影响申请成功；优先走 waitUntil 异步发送，避免阻塞响应
	const notifyTask = sendWecomNotify(context, app).catch((err) => {
		console.error("notify wrapper:", err);
	});
	if (typeof context.waitUntil === "function") {
		context.waitUntil(notifyTask);
	} else {
		await notifyTask;
	}`;
	if (out.includes(NOTIFY_OLD)) {
		out = out.replace(NOTIFY_OLD, NOTIFY_NEW);
	}
	return out;
}

// ---------- Track C：Workers 变体路由表 ----------
//
// 扫描终态 functions/api/**，生成 worker/routes.generated.js（entry.js 消费）。
// segs 记号（紧凑形式，entry.js 直接读字面量）：
//   ["s", "posts"]     静态段
//   ["p", "name"]      动态段 [name]（entry.js 解码后写入 params）
//   ["c", "path", 1]   catch-all [[...path]] 可选（可消费 0 段；值 = 未解码段原始数组）
//   ["c", "path", 0]   catch-all [...path] 必选（至少 1 段）
// 排序：specificity 升序（动态段越少越靠前）→ entry.js 首个命中即最具体路由；
// 同 specific 按路径排序保证确定性。
function specificityOf(segs) {
	let score = 0;
	for (const s of segs) {
		if (s[0] === "p") score += 1;
		else if (s[0] === "c") score += 2;
	}
	return score;
}

async function generateWorkerRoutes() {
	const apiDir = resolve(FUNCS, "api");
	const files = await listFilesRecursive(apiDir);
	const routes = [];
	for (const full of files) {
		const rel = toRepoRel(apiDir, full); // "auth/login.js" / "data/[name].js" / "posts/[[...path]].js"
		const base = rel.slice(0, -3); // 去掉 .js
		const parts = base.split("/").filter(Boolean); // index.js → 不贡献段（父目录路由）
		const segs = [["s", "api"]];
		for (const part of parts) {
			const optCatch = part.match(/^\[\[\.\.\.(.+)\]\]$/);
			const reqCatch = part.match(/^\[\.\.\.(.+)\]$/);
			const param = part.match(/^\[(.+)\]$/);
			if (optCatch) segs.push(["c", optCatch[1], 1]);
			else if (reqCatch) segs.push(["c", reqCatch[1], 0]);
			else if (param) segs.push(["p", param[1]]);
			else if (part !== "index") segs.push(["s", part]);
		}
		routes.push({ rel, segs, score: specificityOf(segs) });
	}
	routes.sort(
		(a, b) =>
			a.score - b.score ||
			a.segs.length - b.segs.length ||
			a.rel.localeCompare(b.rel),
	);

	const lines = [
		"/**",
		" * Worker 路由表（Track C：Workers 变体）——由 admin-cf/scripts/gen-functions.mjs 生成，勿手工编辑。",
		" *",
		" * 消费方：admin-cf/worker/entry.js（命名空间 import 全部 functions/api/** 路由文件 + segs 描述表）。",
		" * segs 项记号：",
		' *   ["s", "posts"]      静态段，字面匹配',
		' *   ["p", "name"]       动态段 [name]（值由 entry.js 解码后写入 params）',
		' *   ["c", "path", 1]   catch-all [[...path]] 可选（0+ 段；值 = 未解码段原始数组）',
		' *   ["c", "path", 0]   catch-all [...path] 必选（1+ 段）',
		" * 已按 specificity 升序排序：匹配时首个命中即最具体路由。",
		" */",
		"",
	];
	const imports = [];
	const entries = [];
	routes.forEach((r, i) => {
		const baseNoExt = r.rel.slice(0, -3);
		// 命名空间导入：路由文件可能只导出 onRequest<Method>（如 image/list.js 仅 onRequestGet），
		// 不保证有 onRequest；entry.js 按 onRequest → onRequest<Method> → 405 依次分发
		imports.push(`import * as m${i} from "../functions/api/${baseNoExt}.js";`);
		entries.push(`\t{ segs: ${JSON.stringify(r.segs)}, mod: m${i} }, // ${r.rel}`);
	});
	const body = [
		...lines,
		...imports,
		"",
		"export const apiRoutes = [",
		...entries,
		"];",
		"",
	].join("\n");

	const dst = resolve(ADMIN_CF, "worker", "routes.generated.js");
	await mkdir(dirname(dst), { recursive: true });
	await writeFile(dst, body, "utf8");
	log(`路由表：${routes.length} 条路由 → ${dst}`);
	return routes.length;
}

async function main() {
	// 1) 清理旧生成物（api/** 全量 + _shared 纯模块）；KEEP 集内的 api 文件先内存备份，生成后写回
	const keepApiFiles = [...KEEP].filter((k) => k.startsWith("functions/api/"));
	const keepBackups = new Map();
	for (const rel of keepApiFiles) {
		const p = resolve(ADMIN_CF, rel);
		if (existsSync(p)) keepBackups.set(rel, await readFile(p, "utf8"));
	}
	await rm(resolve(FUNCS, "api"), { recursive: true, force: true });
	// cnb.js 为 CF 手工维护的目标感知读通道（KEEP 集），不删不复写
	for (const f of ["cookie.js", "frontmatter.js", "response.js"]) {
		await rm(resolve(FUNCS, "_shared", f), { force: true });
	}

	const generated = [];

	// 2) edge 派生：admin/edge-functions/api/** → functions/api/**
	const edgeFiles = await listFilesRecursive(resolve(ADMIN, "edge-functions/api"));
	for (const src of edgeFiles) {
		const rel = toRepoRel(resolve(ADMIN, "edge-functions"), src); // api/...
		const dst = resolve(FUNCS, rel);
		await mkdir(dirname(dst), { recursive: true });
		const text = transformEdge(await readFile(src, "utf8"));
		const finalText =
			rel === "api/public/friend-apply.js" ? transformFriendApplyIp(text) : text;
		await writeFile(dst, finalText, "utf8");
		generated.push(rel);
	}
	log(`edge 派生：${edgeFiles.length} 个文件`);

	// 3) cloud 派生：admin/cloud-functions/api/** → functions/api/**（跳过 login.js）
	const cloudFiles = await listFilesRecursive(resolve(ADMIN, "cloud-functions/api"));
	for (const src of cloudFiles) {
		const rel = toRepoRel(resolve(ADMIN, "cloud-functions"), src); // api/...
		if (rel === "api/auth/login.js") continue; // KEEP：CF Web Crypto 版
		const dstBase = resolve(FUNCS, rel);
		const dst =
			rel === "api/posts/[[path]].js"
				? resolve(FUNCS, "api/posts/[[...path]].js") // CF catch-all 语法
				: dstBase;
		await mkdir(dirname(dst), { recursive: true });
		let text = await readFile(src, "utf8");
		text = transformCloudImport(text);
		if (rel === "api/posts/index.js") text = transformPostsIndex(text);
		await writeFile(dst, text, "utf8");
		generated.push(
			rel === "api/posts/[[path]].js" ? "api/posts/[[...path]].js" : rel,
		);
	}

	// 守卫：CF 变体的两处关键产物必须存在，否则说明上面的 rel 判断又失配了（静默失败）
	const MUST_HAVE = [
		["api/posts/[[...path]].js", "CF catch-all 路由（EdgeOne 为 [[path]]，CF 必须 [[...path]]）"],
	];
	for (const [rel, why] of MUST_HAVE) {
		if (!existsSync(resolve(FUNCS, rel))) {
			throw new Error(`生成缺失：functions/${rel}（${why}）`);
		}
	}
	{
		// posts/index.js 不得残留 Node 内置依赖（Workers 无 node:fs/node:path）
		const postsIndex = await readFile(resolve(FUNCS, "api/posts/index.js"), "utf8");
		if (/from "node:/.test(postsIndex)) {
			throw new Error(
				"生成失败：functions/api/posts/index.js 仍含 node: 内置依赖，CF Workers 运行时将崩溃",
			);
		}
		if (!postsIndex.includes("dir.read(absPath)")) {
			throw new Error(
				"生成失败：functions/api/posts/index.js 未改用仓库门面 dir.read(absPath)",
			);
		}
	}
	log(`cloud 派生：${cloudFiles.length - 1} 个文件（login.js 手工维护）`);

	// 4) _shared 纯模块：原样复制（cnb.js 除外——CF 手工维护的目标感知读通道，见 KEEP 集）
	for (const f of ["cookie.js", "frontmatter.js", "response.js"]) {
		const dst = resolve(FUNCS, "_shared", f);
		await mkdir(dirname(dst), { recursive: true });
		await cp(resolve(ADMIN, "cloud-functions/_shared", f), dst);
		generated.push(`_shared/${f}`);
	}

	// 5) 写回 KEEP api 文件（如 login.js，避免被 rm 清掉后丢失）
	for (const [rel, text] of keepBackups) {
		const p = resolve(ADMIN_CF, rel);
		await mkdir(dirname(p), { recursive: true });
		await writeFile(p, text, "utf8");
	}

	// 6) Track C：生成 Worker 路由表（基于终态 functions/api/**，含 KEEP 写回后的文件）
	const routeCount = await generateWorkerRoutes();

	// 7) 写 manifest（审计：哪些文件是生成的）
	await writeFile(
		MANIFEST,
		JSON.stringify(
			{
				generated,
				keep: [...KEEP],
				keptVendor: true,
				workerRoutes: "worker/routes.generated.js",
			},
			null,
			"\t",
		) + "\n",
		"utf8",
	);
	log(`完成：生成 ${generated.length} 个文件（+ ${routeCount} 条 Worker 路由），manifest → ${MANIFEST}`);
}

main().catch((err) => {
	console.error("[gen-functions] 失败：", err);
	process.exitCode = 1;
});
