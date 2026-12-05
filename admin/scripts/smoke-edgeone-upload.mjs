import assert from "node:assert/strict";
import { test } from "node:test";
import { signJwt } from "../functions/_shared/jwt.js";
import { onRequestPost as upload } from "../functions/api/image/upload.js";
const cookie = `firefly_admin_token=${await signJwt({ sub: "test" }, "test")}`;
test("EdgeOne upload writes the record and returns its ID", async (t) => {
	const urls = [];
	t.mock.method(globalThis, "fetch", async (url, init) => {
		urls.push(url);
		if (url.endsWith("/api/upload/img")) return Response.json({ code: 0, data: { url: "https://img.test/api/img/test.png" } });
		assert.equal(url, "https://img.test/image-records");
		const record = JSON.parse(init.body);
		assert.equal(record.size, 3);
		assert.equal(record.type, "image/png");
		assert.match(record.id, /^[a-f0-9]{32}$/);
		return Response.json({ code: 0, data: { id: record.id } });
	});
	const form = new FormData(); form.append("file", new File(["png"], "test.png", { type: "image/png" }));
	const response = await upload({ request: new Request("https://blog.test/api/image/upload", { method: "POST", headers: { cookie }, body: form }), env: {
		JWT_SECRET: "test", FIREFLY_KV: { get: async () => ({ provider: "edgeone", enabled: true, edgeoneUrl: "https://img.test" }) },
	} });
	assert.equal(response.status, 200);
	assert.equal(urls.length, 2);
	assert.match((await response.json()).key, /^[a-f0-9]{32}$/);
});
