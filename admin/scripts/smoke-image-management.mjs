import assert from "node:assert/strict";
import { test } from "node:test";
import { signJwt } from "../functions/_shared/jwt.js";
import { onRequestGet as list } from "../functions/api/image/list.js";
import { onRequestPost as remove } from "../functions/api/image/delete.js";

const env = {
	JWT_SECRET: "test-secret",
	IMAGE_PROXY_ORIGINS: "https://images.example.test",
	FIREFLY_KV: { get: async () => ({
		provider: "custom", customUrl: "https://images.example.test/upload",
		customManageToken: "manage-test-token",
	}) },
};
const cookie = `firefly_admin_token=${await signJwt({ sub: "test" }, env.JWT_SECRET)}`;

function context(path, body) {
	return { env, request: new Request(`https://blog.example.test${path}`, {
		method: body ? "POST" : "GET",
		headers: { cookie, "content-type": "application/json" },
		body: body ? JSON.stringify(body) : undefined,
	}) };
}

test("CloudFlare-ImgBed list adapts paths and offset pagination", async (t) => {
	const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
		const target = new URL(url);
		assert.equal(target.pathname, "/api/manage/list");
		assert.equal(target.searchParams.get("start"), "4");
		assert.equal(new Headers(init.headers).get("authorization"), "Bearer manage-test-token");
		return Response.json({ files: [{ name: "photos/a b.png", metadata: {
			"File-Mime": "image/png", "File-Size": "1000", TimeStamp: "1700000000000",
		} }], totalCount: 6 });
	});
	const response = await list(context("/api/image/list?marker=4"));
	assert.equal(response.status, 200);
	assert.equal(mock.mock.callCount(), 1);
	assert.deepEqual(await response.json(), { items: [{ key: "photos/a b.png",
		url: "https://images.example.test/file/photos/a%20b.png", fsize: 1000,
		putTimeMs: 1700000000000, mimeType: "image/png" }], marker: "5", hasMore: true });
});

test("CloudFlare-ImgBed deletion reports upstream rejection", async (t) => {
	const mock = t.mock.method(globalThis, "fetch", async (url) => {
		assert.equal(new URL(url).pathname, "/api/manage/delete/photos/a%20b.png");
		return Response.json({ success: false });
	});
	const response = await remove(context("/api/image/delete", { key: "photos/a b.png" }));
	assert.equal(mock.mock.callCount(), 1);
	assert.equal(response.status, 502);
});
