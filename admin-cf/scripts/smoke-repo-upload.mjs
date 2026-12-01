/**
 * smoke-repo-upload.mjs — git-cf.js GitHub Git Data API 快速通道 + /api/image/repo 端到端冒烟
 *
 * 覆盖：
 *   1. git-cf.js：GIT_REMOTE_URL 指向 GitHub 时走 GitHub Git Data REST API（不触发 clone）：
 *      - 二进制写入（Uint8Array → encoding:"base64"）
 *      - 文本读写（repo.read 走 contents raw + repo.write 走 encoding:"utf-8"）
 *      - 删除（存在文件下发 sha:null，不存在文件自动跳过）
 *      - 并发冲突（PATCH ref 首次 422 自动重试一次后成功）
 *      - 鉴权错误（401 抛 GitOpError(401)）
 *   2. /api/image/repo 处理器（真实 JWT 签发 + 内存 KV + stub GitHub API）：
 *      - 正常上传 PNG 返回 200，url 为 /images/uploads/...（去掉 public/ 前缀），key 为 public/images/uploads/...
 *      - 超大小上限 base64 拒绝 400
 *      - 非 repo provider 拒绝 400
 *      - 非法扩展名拒绝 400
 *
 * 用法（仓库根，Node ≥ 18）：node admin-cf/scripts/smoke-repo-upload.mjs
 */
import { commitAndPush, deleteRepoFile, GitOpError, writeRepoFile } from "../functions/_shared/git-cf.js";
import { signJwt } from "../functions/_shared/jwt-cf.js";
import { onRequestPost as repoOnPost } from "../functions/api/image/repo.js";

const calls = [];
let patchFailOnce = false;
let authFail401 = false;
const existingFiles = new Map([
	["src/content/posts/hello.md", "---\ntitle: hi\n---\nbody"],
	["src/content/posts/old.md", "old"],
]);

function makeResp(status, body, contentType = "application/json") {
	const text = typeof body === "string" ? body : JSON.stringify(body);
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: new Headers({ "content-type": contentType }),
		text: async () => text,
		json: async () => (typeof body === "string" ? JSON.parse(body) : body),
	};
}

globalThis.fetch = async (url, init = {}) => {
	const u = String(url);
	const method = (init.method || "GET").toUpperCase();
	const body = init.body ? JSON.parse(init.body) : undefined;
	calls.push({ method, url: u, body });

	if (authFail401) {
		return makeResp(401, { message: "Bad credentials" });
	}
	if (!u.startsWith("https://api.github.com/repos/Nocticur/Firefly-hyde")) {
		throw new Error(`Unexpected fetch URL: ${u}`);
	}
	if (method === "GET" && u.endsWith("/git/ref/heads/main")) {
		return makeResp(200, { object: { sha: "head-sha-1" } });
	}
	if (method === "GET" && u.endsWith("/git/commits/head-sha-1")) {
		return makeResp(200, { tree: { sha: "base-tree-1" } });
	}
	if (method === "GET" && u.includes("/contents/")) {
		const pathPart = decodeURIComponent(u.split("/contents/")[1].split("?")[0]);
		if (!existingFiles.has(pathPart)) return makeResp(404, { message: "Not Found" });
		return makeResp(200, existingFiles.get(pathPart), "text/plain");
	}
	if (method === "POST" && u.endsWith("/git/blobs")) {
		return makeResp(201, { sha: `blob-${calls.length}` });
	}
	if (method === "POST" && u.endsWith("/git/trees")) {
		return makeResp(201, { sha: "new-tree-1" });
	}
	if (method === "POST" && u.endsWith("/git/commits")) {
		return makeResp(201, { sha: "new-commit-1" });
	}
	if (method === "PATCH" && u.endsWith("/git/refs/heads/main")) {
		if (patchFailOnce) {
			patchFailOnce = false;
			return makeResp(422, { message: "Update is not a fast forward" });
		}
		return makeResp(200, { object: { sha: body.sha } });
	}
	return makeResp(500, { message: `Unhandled ${method} ${u}` });
};

const GH_ENV = {
	GIT_REMOTE_URL: "https://github.com/Nocticur/Firefly-hyde.git",
	CNB_TOKEN: "ghp_test",
	CNB_BRANCH: "main",
	GIT_AUTHOR_NAME: "Tester",
	GIT_AUTHOR_EMAIL: "tester@example.com",
	JWT_SECRET: "test-jwt-secret-123456",
};

let failed = 0;
async function test(name, fn) {
	calls.length = 0;
	patchFailOnce = false;
	authFail401 = false;
	try {
		await fn();
		console.log(`[PASS] ${name}`);
	} catch (err) {
		failed += 1;
		console.log(`[FAIL] ${name} — ${err?.message || err}`);
	}
}
function assert(cond, msg) {
	if (!cond) throw new Error(msg);
}

await test("git-cf.js GitHub 二进制写入走 base64 blob", async () => {
	const bin = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const res = await commitAndPush(GH_ENV, "图片: 新增 a.png", async (repo) => {
		await writeRepoFile(repo, "public/images/uploads/a.png", bin);
	});
	assert(res.commitOid === "new-commit-1", `unexpected commit: ${res.commitOid}`);
	const blobCall = calls.find((c) => c.url.endsWith("/git/blobs"));
	assert(blobCall?.body?.encoding === "base64", "expected base64 encoding");
	assert(blobCall?.body?.content === "iVBORw0KGgo=", `bad b64: ${blobCall?.body?.content}`);
	const treeCall = calls.find((c) => c.url.endsWith("/git/trees"));
	assert(treeCall?.body?.tree?.[0]?.path === "public/images/uploads/a.png", "bad tree path");
});

await test("git-cf.js GitHub 文本读写 + 删除（存在删除、缺失跳过）", async () => {
	let readOk = false;
	await commitAndPush(GH_ENV, "文章: 更新与清理", async (repo) => {
		const raw = await repo.read("src/content/posts/hello.md");
		readOk = raw?.includes("title: hi") === true;
		await writeRepoFile(repo, "src/content/posts/hello.md", `${raw}\nmore`);
		await deleteRepoFile(repo, "src/content/posts/old.md");
		await deleteRepoFile(repo, "src/content/posts/not-exists.md");
	});
	assert(readOk, "repo.read failed");
	const blobCall = calls.find((c) => c.url.endsWith("/git/blobs"));
	assert(blobCall?.body?.encoding === "utf-8", "expected utf-8 encoding");
	const treeCall = calls.find((c) => c.url.endsWith("/git/trees"));
	const paths = treeCall.body.tree.map((e) => `${e.path}:${e.sha === null ? "DEL" : "PUT"}`);
	assert(paths.includes("src/content/posts/hello.md:PUT"), "missing PUT");
	assert(paths.includes("src/content/posts/old.md:DEL"), "missing DEL");
	assert(!paths.some((p) => p.startsWith("src/content/posts/not-exists.md")), "should skip missing");
});

await test("git-cf.js GitHub 并发 422 自动重试一次后成功", async () => {
	patchFailOnce = true;
	const res = await commitAndPush(GH_ENV, "重试测试", async (repo) => {
		await writeRepoFile(repo, "public/images/uploads/retry.png", new Uint8Array([1, 2, 3]));
	});
	assert(res.commitOid === "new-commit-1", "retry did not succeed");
	const patches = calls.filter((c) => c.method === "PATCH");
	assert(patches.length === 2, `expected 2 PATCH attempts, got ${patches.length}`);
});

await test("git-cf.js GitHub 401 抛 GitOpError(401)", async () => {
	authFail401 = true;
	let err = null;
	try {
		await commitAndPush(GH_ENV, "鉴权失败测试", async (repo) => {
			await writeRepoFile(repo, "a.txt", "x");
		});
	} catch (e) {
		err = e;
	}
	assert(err instanceof GitOpError && err.status === 401, `expected GitOpError(401), got ${err}`);
});

// 准备真实登录态 Cookie 供 /api/image/repo 测试
const jwtToken = await signJwt({ sub: "admin" }, GH_ENV.JWT_SECRET, 3600);
function makeKv(cfg) {
	return {
		async get() {
			return cfg;
		},
	};
}
function makeRepoContext(cfg, payload) {
	return {
		request: new Request("https://blog.example.com/api/image/repo", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: `firefly_admin_token=${jwtToken}`,
			},
			body: JSON.stringify(payload),
		}),
		env: { ...GH_ENV, FIREFLY_KV: makeKv(cfg) },
	};
}

await test("/api/image/repo 正常上传返回站内路径（无 /public/ 前缀）", async () => {
	const ctx = makeRepoContext(
		{ provider: "repo", enabled: true, maxSizeMB: 5, repoDir: "public/images/uploads/" },
		{ name: "cover.png", mime: "image/png", dataBase64: "iVBORw0KGgo=" },
	);
	const res = await repoOnPost(ctx);
	const data = await res.json();
	assert(res.status === 200, `expected 200, got ${res.status}: ${JSON.stringify(data)}`);
	assert(data.url.startsWith("/images/uploads/cover-"), `bad url (should strip public/): ${data.url}`);
	assert(!data.url.startsWith("/public/"), `url must not start with /public/: ${data.url}`);
	assert(data.key.startsWith("public/images/uploads/cover-"), `bad key: ${data.key}`);
	assert(data.commit === "new-commit-1", `bad commit: ${data.commit}`);
});

await test("/api/image/repo 超过 maxSizeMB 前置拒 400", async () => {
	const bigB64 = "A".repeat(1500000); // > 1MB
	const ctx = makeRepoContext(
		{ provider: "repo", enabled: true, maxSizeMB: 1, repoDir: "public/images/uploads/" },
		{ name: "big.png", mime: "image/png", dataBase64: bigB64 },
	);
	const res = await repoOnPost(ctx);
	assert(res.status === 400, `expected 400, got ${res.status}`);
});

await test("/api/image/repo 非 repo provider 拒 400", async () => {
	const ctx = makeRepoContext(
		{ provider: "qiniu", enabled: true, maxSizeMB: 5, repoDir: "public/images/uploads/" },
		{ name: "a.png", mime: "image/png", dataBase64: "iVBORw0KGgo=" },
	);
	const res = await repoOnPost(ctx);
	assert(res.status === 400, `expected 400, got ${res.status}`);
});

await test("/api/image/repo 不支持扩展名拒 400", async () => {
	const ctx = makeRepoContext(
		{ provider: "repo", enabled: true, maxSizeMB: 5, repoDir: "public/images/uploads/" },
		{ name: "evil.html", mime: "text/html", dataBase64: "PGgxPmhpPC9oMT4=" },
	);
	const res = await repoOnPost(ctx);
	assert(res.status === 400, `expected 400, got ${res.status}`);
});

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 组失败`);
process.exit(failed === 0 ? 0 : 1);
