import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { activateRelease } from "./activate-release.mjs";

const origin = "http://127.0.0.1:8080";
const [release] = process.argv.slice(2);

async function get(path) {
	const res = await fetch(new URL(path, origin), {
		signal: AbortSignal.timeout(2500),
		redirect: "error",
	});
	if (!res.ok) throw new Error(`${path} returned ${res.status}`);
	return res;
}

async function probe(expected) {
	let lastError;
	for (let attempt = 0; attempt < 12; attempt++) {
		try {
			const health = await (await get("/api/health")).json();
			if (!health.ok || !health.authConfigured || !(health.routes > 0)) {
				throw new Error("Admin API is missing routes or login configuration");
			}
			const version = await (await get("/release-version.txt")).text();
			if (version.trim() !== expected) throw new Error("Published version mismatch");
			await (await get("/")).body?.cancel();
			const html = await (await get("/admin/")).text();
			const asset = html.match(/\bsrc="(\/admin\/assets\/[^"\s]+\.js)"/)?.[1];
			if (!asset) throw new Error("No JavaScript asset found in the admin page");
			await (await get(asset)).body?.cancel();
			return;
		} catch (error) {
			lastError = error;
			if (attempt < 11) await sleep(1000);
		}
	}
	throw lastError;
}

function service(action) {
	execFileSync("/usr/bin/sudo", ["-n", "/usr/bin/systemctl", action, "firefly-admin.service"], {
		stdio: "inherit",
	});
}

try {
	await activateRelease({ root: "/opt/firefly", release, restart: () => service("restart"), stop: () => service("stop"), probe });
	console.log(`Released ${release}`);
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
