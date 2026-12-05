import { CnbError, getContents } from "./cnb.js";
import { commitAndPush, deleteRepoFile } from "./git.js";

const DEFAULT_REPO_DIR = "public/images/uploads";
const MIME_TYPES = new Map([
	["jpg", "image/jpeg"],
	["jpeg", "image/jpeg"],
	["png", "image/png"],
	["webp", "image/webp"],
	["avif", "image/avif"],
	["gif", "image/gif"],
	["bmp", "image/bmp"],
	["ico", "image/x-icon"],
]);

function isSafePath(path) {
	if (typeof path !== "string" || /[\\\u0000-\u001f\u007f]/.test(path)) return false;
	return path.split("/").every((segment) =>
		segment && segment !== "." && segment !== ".." && !/%(?:2e|2f|5c)/i.test(segment),
	);
}

function repoDirectory(config) {
	const dir = (config?.repoDir || DEFAULT_REPO_DIR).replace(/\/+$/, "");
	if (!isSafePath(dir) || (dir !== "public" && !dir.startsWith("public/"))) {
		throw new CnbError(400, "仓库图片目录必须位于 public/ 下");
	}
	return dir;
}

function imageMime(path) {
	const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
	return MIME_TYPES.get(extension);
}

async function readChildren(env, dir) {
	try {
		const contents = await getContents(env, dir);
		if (Array.isArray(contents?.entries)) return contents.entries;
		throw new CnbError(400, "仓库图片目录不是目录");
	} catch (error) {
		if (error instanceof CnbError && error.status === 404) return [];
		throw error;
	}
}

function isImageBlob(entry) {
	return entry?.type === "blob" && !["120000", "160000", 40960, 57344].includes(entry.mode) && imageMime(entry.path);
}

export async function listRepoImages(env, config, offset, pageSize) {
	const dir = repoDirectory(config);
	const paths = [];
	const directories = [dir];
	for (const parent of directories) {
		const prefix = `${parent}/`;
		for (const entry of await readChildren(env, parent)) {
			const path = entry?.path;
			if (!isSafePath(path) || !path.startsWith(prefix) || path.slice(prefix.length).includes("/")) {
				continue;
			}
			if (entry.type === "tree") directories.push(path);
			else if (isImageBlob(entry)) paths.push(entry);
		}
	}
	paths.sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));
	const parsedOffset = Number(offset);
	const start = Number.isSafeInteger(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;
	const parsedSize = Number(pageSize);
	const limit = Number.isSafeInteger(parsedSize) && parsedSize > 0 ? Math.min(parsedSize, 100) : 50;
	const items = paths.slice(start, start + limit).map((entry) => ({
		key: entry.path,
		url: `/${entry.path.slice("public/".length).split("/").map(encodeURIComponent).join("/")}`,
		fsize: Number.isFinite(entry.size) && entry.size > 0 ? entry.size : 0,
		putTimeMs: 0,
		mimeType: imageMime(entry.path),
	}));
	const next = start + items.length;
	const hasMore = next < paths.length;
	return { items, marker: hasMore ? String(next) : "", hasMore };
}

export async function deleteRepoImage(env, config, key) {
	const dir = repoDirectory(config);
	if (!isSafePath(key) || !key.startsWith(`${dir}/`) || !imageMime(key)) {
		throw new CnbError(400, "只能删除仓库图片目录中的受支持图片");
	}
	const cut = key.lastIndexOf("/");
	const parent = key.slice(0, cut);
	const entries = await readChildren(env, parent);
	if (!entries.some((entry) => entry?.path === key && isImageBlob(entry))) {
		throw new CnbError(404, "仓库图片不存在");
	}
	await commitAndPush(env, `图片: 删除 ${key.slice(cut + 1)}`, (repo) => deleteRepoFile(repo, key));
}
