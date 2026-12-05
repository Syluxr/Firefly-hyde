import { randomUUID } from "node:crypto";
import { readlink, rename, symlink, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

// Only the release directory moves. Both Nginx and systemd resolve this link.
export async function activateRelease({ root, release, restart, stop, probe }) {
	if (!/^[a-f0-9]{40}$/.test(release)) throw new Error("Invalid release SHA");
	const current = join(root, "current");
	const target = join(root, "releases", release);
	const previous = await readlink(current).then((link) => resolve(root, link), (error) => {
		if (error.code === "ENOENT") return null;
		throw error;
	});

	async function switchTo(destination) {
		const pending = join(root, `.current-${randomUUID()}`);
		await symlink(destination, pending, process.platform === "win32" ? "junction" : "dir");
		try {
			await rename(pending, current);
		} catch (error) {
			await unlink(pending);
			throw error;
		}
	}

	if (previous !== target) await switchTo(target);
	try {
		await restart();
		await probe(release);
	} catch (error) {
		try {
			if (previous && previous !== target) {
				await switchTo(previous);
				await restart();
				await probe(previous.split(/[\\/]/).at(-1));
			} else if (!previous) {
				await unlink(current);
				await stop();
			}
		} catch (rollbackError) {
			throw new AggregateError([error, rollbackError], "Deployment and rollback failed");
		}
		throw error;
	}
}
