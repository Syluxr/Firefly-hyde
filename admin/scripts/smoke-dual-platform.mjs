/**
 * smoke-dual-platform.mjs — 统一后台 admin/ 双平台（Cloudflare + EdgeOne）兼容性冒烟
 *
 * 验证：
 *   1. Cloudflare Workers 入口（admin/worker/entry.js + routes.generated.js）可无错导入且 32 条路由全部注册
 *   2. KV 路由双平台探测：
 *      - Cloudflare 模式（context.env.FIREFLY_KV）正常读写
 *      - EdgeOne 模式（全局 firefly_kv、env 无 FIREFLY_KV）正常读写
 *      - 双未绑定时返回 500 中性提示
 *   3. EdgeOne 装包拆分（scripts/assemble-admin-dist.mjs 的 splitFunctionsForEdgeOne）：
 *      - 产出 23 个 edge-functions（校验全部零本地 import，规避 EdgeOne 545）
 *      - 产出 9 个 cloud-functions + _shared/
 *      - posts/[[...path]].js 自动改名为 EdgeOne 语法 posts/[[path]].js
 *      - 装包后的 cloud-functions/api/posts/[[path]].js 与 auth/login.js 可在 Node 22 直接动态 import
 *
 * 用法（仓库根，Node ≥ 20）：node admin/scripts/smoke-dual-platform.mjs
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import workerEntry from "../worker/entry.js";
import { apiRoutes } from "../worker/routes.generated.js";
import { signJwt } from "../functions/_shared/jwt.js";
import { onRequest as imageConfigHandler } from "../functions/api/image/config.js";
import { splitFunctionsForEdgeOne } from "../../scripts/assemble-admin-dist.mjs";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ADMIN = resolve(__dirname, "..");

let failed = 0;
function assert(cond, msg) {
	if (!cond) throw new Error(msg);
}
async function test(name, fn) {
	try {
		await fn();
		console.log(`[PASS] ${name}`);
	} catch (err) {
		failed += 1;
		console.log(`[FAIL] ${name} — ${err?.message || err}`);
	}
}

async function listJs(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const e of await readdir(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) await listJs(p, out);
		else if (e.isFile() && e.name.endsWith(".js")) out.push(p);
	}
	return out;
}

const JWT_SECRET = "dual-platform-test-secret";
const validJwt = await signJwt({ sub: "admin" }, JWT_SECRET, 3600);

function makeMemoryKv(initial = {}) {
	const map = new Map(Object.entries(initial));
	return {
		async get(key, opts) {
			if (!map.has(key)) return null;
			const v = map.get(key);
			return opts?.type === "json" ? JSON.parse(v) : v;
		},
		async put(key, val) {
			map.set(key, String(val));
		},
	};
}

await test("Cloudflare Worker 入口与路由表加载正常（32 条路由）", async () => {
	assert(typeof workerEntry?.fetch === "function", "workerEntry.fetch missing");
	assert(apiRoutes.length === 32, `expected 32 routes, got ${apiRoutes.length}`);
});

await test("KV 路由：Cloudflare 模式（context.env.FIREFLY_KV）正常读取", async () => {
	const kv = makeMemoryKv({
		image_hosting_config: JSON.stringify({ provider: "repo", enabled: true }),
	});
	const res = await imageConfigHandler({
		request: new Request("https://blog.example.com/api/image/config", {
			headers: { cookie: `firefly_admin_token=${validJwt}` },
		}),
		env: { JWT_SECRET, FIREFLY_KV: kv },
	});
	const data = await res.json();
	assert(res.status === 200, `expected 200, got ${res.status}`);
	assert(data.provider === "repo" && data.enabled === true, `bad payload: ${JSON.stringify(data)}`);
});

await test("KV 路由：EdgeOne 模式（全局 firefly_kv，无 env.FIREFLY_KV）正常读取", async () => {
	const kv = makeMemoryKv({
		image_hosting_config: JSON.stringify({ provider: "custom", enabled: true }),
	});
	globalThis.firefly_kv = kv;
	try {
		const res = await imageConfigHandler({
			request: new Request("https://blog.example.com/api/image/config", {
				headers: { cookie: `firefly_admin_token=${validJwt}` },
			}),
			env: { JWT_SECRET },
		});
		const data = await res.json();
		assert(res.status === 200, `expected 200, got ${res.status}`);
		assert(
			data.provider === "custom" && data.enabled === true,
			`bad payload: ${JSON.stringify(data)}`,
		);
	} finally {
		delete globalThis.firefly_kv;
	}
});

await test("KV 路由：双平台均未绑定 KV 时返回 500 提示", async () => {
	delete globalThis.firefly_kv;
	const res = await imageConfigHandler({
		request: new Request("https://blog.example.com/api/image/config", {
			headers: { cookie: `firefly_admin_token=${validJwt}` },
		}),
		env: { JWT_SECRET },
	});
	assert(res.status === 500, `expected 500, got ${res.status}`);
});

await test("EdgeOne 装包拆分：22 个零 import edge-functions + 10 个 cloud-functions + [[path]].js 可直接加载", async () => {
	const tmp = await mkdtemp(join(tmpdir(), "firefly-eo-test-"));
	try {
		const { edgeCount, cloudCount } = await splitFunctionsForEdgeOne(
			resolve(ADMIN, "functions"),
			tmp,
		);
		assert(edgeCount === 22, `expected 22 edge-functions, got ${edgeCount}`);
		assert(cloudCount === 10, `expected 10 cloud-functions, got ${cloudCount}`);

		// 校验 edge-functions 全部零本地 import（防 EdgeOne 545）
		const edgeFiles = await listJs(join(tmp, "edge-functions"));
		assert(edgeFiles.length === 22, `edge file count mismatch: ${edgeFiles.length}`);
		for (const f of edgeFiles) {
			const src = await readFile(f, "utf8");
			assert(!/\bfrom\s+["']\.\.?\//.test(src), `edge function has local import: ${f}`);
		}

		// 校验 EdgeOne catch-all 改名与 Node 22 动态 import
		const eoPostPath = join(tmp, "cloud-functions", "api", "posts", "[[path]].js");
		const eoLoginPath = join(tmp, "cloud-functions", "api", "auth", "login.js");
		assert(existsSync(eoPostPath), "missing cloud-functions/api/posts/[[path]].js");
		assert(
			!existsSync(join(tmp, "cloud-functions", "api", "posts", "[[...path]].js")),
			"unexpected [[...path]].js left in cloud-functions",
		);

		const postMod = await import(pathToFileURL(eoPostPath).href);
		const loginMod = await import(pathToFileURL(eoLoginPath).href);
		assert(typeof postMod.onRequest === "function", "EdgeOne posts [[path]].js missing onRequest");
		assert(typeof loginMod.onRequest === "function", "EdgeOne login.js missing onRequest");
	} finally {
		await rm(tmp, { recursive: true, force: true });
	}
});

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 组失败`);
process.exit(failed === 0 ? 0 : 1);
