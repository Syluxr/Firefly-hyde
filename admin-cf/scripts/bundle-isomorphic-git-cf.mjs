// 把 isomorphic-git（CF 版入口：web fetch 传输）预打包成单个自含文件
//
// 与 EdgeOne 版 scripts/bundle-isomorphic-git.mjs 的区别：
//   - 传输层用 isomorphic-git/http/web（fetch，Workers 原生可用），而非 http/node（node:https）
//   - 内存 fs 不进 bundle：零依赖实现随 Functions 部署（functions/_shared/memory-fs-client.js）
//   - platform=browser / target=es2022：产物零 Node 内置依赖（nodejs_compat 下亦安全）
//
// 产物：functions/_shared/vendor/isomorphic-git-cf.bundle.js（gitignore，CI 每次 build 重生成）
// 依赖 devDep：isomorphic-git（admin-cf/package.json）

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT = resolve(ROOT, "functions/_shared/vendor/isomorphic-git-cf.bundle.js");

// 内联入口：只重导出写链路真正用到的两个入口
//   git      —— isomorphic-git 主 API（含 plumbing：readTree/writeTree/writeBlob/writeCommit/writeRef…）
//   http     —— Web 环境的 fetch 传输层（isomorphic-git/http/web）
const ENTRY = `
export { default as git } from "isomorphic-git";
export { default as http } from "isomorphic-git/http/web";
`;

async function main() {
	const result = await build({
		stdin: {
			contents: ENTRY,
			resolveDir: ROOT,
			sourcefile: "isomorphic-git-cf-entry.mjs",
			loader: "js",
		},
		bundle: true,
		platform: "browser",
		format: "esm",
		target: "es2022",
		outfile: OUT,
		legalComments: "none",
		// isomorphic-git 及依赖（safe-buffer/sha.js 等）为 CJS，esbuild 自动内联；
		// 如仍有 Node 内置泄漏，esbuild 会在此报错（platform=browser 下 builtin 不可解析）——
		// 届时按需补 polyfill devDep（预期不需要：http/web 路线无 node 依赖，内存 fs 为零依赖模块）
	});
	if (result.errors.length > 0) {
		console.error("[bundle-isomorphic-git-cf] 打包出错：", result.errors);
		process.exitCode = 1;
		return;
	}
	console.log(`[bundle-isomorphic-git-cf] 已生成：${OUT}`);
}

main().catch((err) => {
	console.error("[bundle-isomorphic-git-cf] 失败：", err);
	process.exitCode = 1;
});
