import http from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FUNCTIONS_DIR = resolve(__dirname, "functions");
const API_DIR = resolve(FUNCTIONS_DIR, "api");

// 可选加载本地 .env.local（不覆盖已注入的系统环境变量）
function loadDotEnvIfExists(filePath) {
	if (!existsSync(filePath)) return;
	const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
	for (const raw of lines) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq <= 0) continue;
		const key = line.slice(0, eq).trim();
		let val = line.slice(eq + 1).trim();
		if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
			val = val.slice(1, -1);
		}
		if (!(key in process.env)) {
			process.env[key] = val;
		}
	}
}

loadDotEnvIfExists(join(__dirname, ".env.local"));

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8788);
const KV_FILE = resolve(process.env.KV_FILE || join(__dirname, "kv-data.json"));

// --- 基于本地 JSON 文件的 KV 存储（兼容 EdgeOne KV 接口） ---
function createFileKV(filePath) {
	let store = {};
	try {
		if (existsSync(filePath)) {
			store = JSON.parse(readFileSync(filePath, "utf8"));
		}
	} catch {
		store = {};
	}

	function persist() {
		mkdirSync(dirname(filePath), { recursive: true });
		writeFileSync(filePath, JSON.stringify(store, null, 2), "utf8");
	}

	function isExpired(entry) {
		return entry && typeof entry.expiresAt === "number" && Date.now() > entry.expiresAt;
	}

	return {
		async get(key, opts) {
			const entry = store[key];
			if (!entry || isExpired(entry)) {
				if (entry) {
					delete store[key];
					persist();
				}
				return null;
			}
			const type = typeof opts === "string" ? opts : opts?.type;
			if (type === "json") {
				try {
					return JSON.parse(entry.value);
				} catch {
					return null;
				}
			}
			return entry.value;
		},
		async put(key, value, opts) {
			const str = typeof value === "string" ? value : JSON.stringify(value);
			const expiresAt = opts?.expirationTtl ? Date.now() + opts.expirationTtl * 1000 : null;
			store[key] = { value: str, expiresAt, metadata: opts?.metadata ?? null };
			persist();
		},
		async delete(key) {
			if (key in store) {
				delete store[key];
				persist();
			}
		},
		async list(opts = {}) {
			const prefix = opts.prefix || "";
			const limit = opts.limit || 1000;
			const keys = [];
			let changed = false;
			for (const [k, entry] of Object.entries(store)) {
				if (isExpired(entry)) {
					delete store[k];
					changed = true;
					continue;
				}
				if (k.startsWith(prefix)) {
					keys.push({ name: k, metadata: entry.metadata ?? undefined });
					if (keys.length >= limit) break;
				}
			}
			if (changed) persist();
			return { keys, list_complete: true, cursor: "" };
		},
	};
}

// --- 扫描并编译路由 ---
async function collectJsFiles(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) await collectJsFiles(full, out);
		else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
	}
	return out;
}

function buildRouteMatcher(relPath) {
	const noExt = relPath.replace(/\.js$/, "");
	const parts = noExt.split("/").filter(Boolean);
	if (parts[parts.length - 1] === "index") parts.pop();

	let score = 0; // 越高越优先：静态 > 单段动态 > catch-all
	const matchers = parts.map((seg) => {
		const catchAll = seg.match(/^\[\[\.\.\.([^\]]+)\]\]$/);
		if (catchAll) {
			score -= 100;
			return { type: "catchAll", name: catchAll[1] };
		}
		const param = seg.match(/^\[([^\]]+)\]$/);
		if (param) {
			score += 1;
			return { type: "param", name: param[1] };
		}
		score += 10;
		return { type: "static", value: seg };
	});

	return {
		score,
		match(pathname) {
			const reqParts = pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
			const params = {};
			let i = 0;
			for (let mIdx = 0; mIdx < matchers.length; mIdx++) {
				const m = matchers[mIdx];
				if (m.type === "catchAll") {
					params[m.name] = reqParts.slice(i);
					return params;
				}
				if (i >= reqParts.length) return null;
				if (m.type === "static") {
					if (reqParts[i] !== m.value) return null;
				} else if (m.type === "param") {
					params[m.name] = decodeURIComponent(reqParts[i]);
				}
				i++;
			}
			return i === reqParts.length ? params : null;
		},
	};
}

const kv = createFileKV(KV_FILE);
const env = { ...process.env, FIREFLY_KV: kv };

let middlewareMod = null;
const middlewarePath = resolve(FUNCTIONS_DIR, "_middleware.js");
if (existsSync(middlewarePath)) {
	middlewareMod = await import(pathToFileURL(middlewarePath).href);
}

const apiFiles = await collectJsFiles(API_DIR);
const routes = [];
for (const file of apiFiles) {
	const rel = file.slice(API_DIR.length + 1).split(sep).join("/");
	const mod = await import(pathToFileURL(file).href);
	const matcher = buildRouteMatcher(rel);
	routes.push({ rel, mod, ...matcher });
}
routes.sort((a, b) => b.score - a.score);

function pickHandler(mod, method) {
	const m = method.toUpperCase();
	const specific = mod[`onRequest${m[0]}${m.slice(1).toLowerCase()}`];
	if (typeof specific === "function") return specific;
	if (typeof mod.onRequest === "function") return mod.onRequest;
	return null;
}

function resolveClientIp(req) {
	const eoIp = req.headers["eo-connecting-ip"];
	if (typeof eoIp === "string" && eoIp.trim()) return eoIp.trim();
	const realIp = req.headers["x-real-ip"];
	if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
	const xff = req.headers["x-forwarded-for"];
	if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
	return req.socket?.remoteAddress || "unknown";
}

const server = http.createServer(async (req, res) => {
	try {
		const rawProto = req.headers["x-forwarded-proto"];
		const proto =
			typeof rawProto === "string" && rawProto.split(",")[0].trim().toLowerCase() === "https"
				? "https"
				: "http";
		const host =
			(typeof req.headers["x-forwarded-host"] === "string" && req.headers["x-forwarded-host"].split(",")[0].trim()) ||
			req.headers.host ||
			"localhost";
		const url = new URL(req.url || "/", `${proto}://${host}`);

		// 内置健康检查端点
		if (url.pathname === "/api/health" && (req.method === "GET" || req.method === "HEAD")) {
			res.statusCode = 200;
			res.setHeader("content-type", "application/json; charset=utf-8");
			res.setHeader("cache-control", "no-store");
			res.end(
				req.method === "HEAD"
					? ""
					: JSON.stringify({
							ok: true,
							routes: routes.length,
							kvFile: KV_FILE,
							authConfigured: Boolean(env.ADMIN_USERNAME && env.ADMIN_PASSWORD_HASH && env.JWT_SECRET),
						}),
			);
			return;
		}

		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

		const headers = new Headers();
		for (const [k, v] of Object.entries(req.headers)) {
			if (Array.isArray(v)) {
				for (const item of v) headers.append(k, item);
			} else if (v !== undefined) {
				headers.set(k, v);
			}
		}

		const webReq = new Request(url.href, {
			method: req.method,
			headers,
			body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
		});

		const clientIp = resolveClientIp(req);

		let matchedRoute = null;
		let params = {};
		for (const r of routes) {
			const p = r.match(url.pathname);
			if (p !== null) {
				matchedRoute = r;
				params = p;
				break;
			}
		}

		const runRoute = async () => {
			if (!matchedRoute) {
				return new Response(JSON.stringify({ ok: false, error: "Not Found" }), {
					status: 404,
					headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
				});
			}
			const handler = pickHandler(matchedRoute.mod, req.method || "GET");
			if (!handler) {
				return new Response(JSON.stringify({ ok: false, error: "Method Not Allowed" }), {
					status: 405,
					headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
				});
			}
			return await handler({ request: webReq, env, params, clientIp, next: runRoute });
		};

		let webRes;
		if (middlewareMod && typeof middlewareMod.onRequest === "function") {
			webRes = await middlewareMod.onRequest({
				request: webReq,
				env,
				params,
				clientIp,
				next: runRoute,
			});
		} else {
			webRes = await runRoute();
		}

		res.statusCode = webRes.status;
		// 单独处理多条 Set-Cookie，避免 forEach setHeader 覆盖
		const setCookies = typeof webRes.headers.getSetCookie === "function" ? webRes.headers.getSetCookie() : [];
		webRes.headers.forEach((value, key) => {
			if (key.toLowerCase() === "set-cookie") return;
			res.setHeader(key, value);
		});
		if (setCookies.length > 0) {
			res.setHeader("set-cookie", setCookies);
		}
		const buf = Buffer.from(await webRes.arrayBuffer());
		res.end(buf);
	} catch (err) {
		console.error("[admin-server] Error:", err);
		res.statusCode = 500;
		res.setHeader("content-type", "application/json; charset=utf-8");
		res.setHeader("cache-control", "no-store");
		res.end(JSON.stringify({ ok: false, error: "Internal Server Error" }));
	}
});

server.listen(PORT, HOST, () => {
	console.log(`[admin-server] Listening on http://${HOST}:${PORT} (${routes.length} API routes, kv=${KV_FILE})`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
	process.on(sig, () => {
		console.log(`[admin-server] Received ${sig}, shutting down...`);
		server.close(() => process.exit(0));
	});
}
