import assert from "node:assert/strict";
import { mkdir, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { activateRelease } from "./activate-release.mjs";

const first = "a".repeat(40);
const next = "b".repeat(40);

async function setup(t) {
	const root = await mkdtemp(join(tmpdir(), "firefly-release-test-"));
	t.after(() => rm(root, { force: true, recursive: true }));
	for (const release of [first, next]) await mkdir(join(root, "releases", release), { recursive: true });
	return root;
}

test("activates the release before restarting and probing", async (t) => {
	const root = await setup(t);
	const calls = [];
	const restart = async () => calls.push("restart");
	const probe = async () => calls.push(resolve(root, await readlink(join(root, "current"))));
	await activateRelease({ root, release: first, restart, probe });
	assert.deepEqual(calls, ["restart", join(root, "releases", first)]);
});

test("restores the previous release and restarts it after a failed check", async (t) => {
	const root = await setup(t);
	const calls = [];
	const active = async () => resolve(root, await readlink(join(root, "current")));
	const restart = async () => calls.push(await active());
	const passing = async () => {};
	await activateRelease({ root, release: first, restart, probe: passing });
	await assert.rejects(activateRelease({ root, release: next, restart, probe: async () => {
		if (await active() === join(root, "releases", next)) throw new Error("unhealthy");
	} }), /unhealthy/);
	assert.equal(await active(), join(root, "releases", first));
	assert.deepEqual(calls, [first, next, first].map((id) => join(root, "releases", id)));
});

test("removes the active link and stops the API after a failed first deploy", async (t) => {
	const root = await setup(t);
	let stopped = false;
	await assert.rejects(activateRelease({ root, release: first, restart: async () => {},
		probe: async () => { throw new Error("unhealthy"); }, stop: async () => { stopped = true; } }), /unhealthy/);
	assert.equal(stopped, true);
	await assert.rejects(readlink(join(root, "current")), { code: "ENOENT" });
});
