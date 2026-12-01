// 把 isomorphic-git（纯 Web fetch 传输）预打包成单个自含 ESM 文件
//
// 统一供 Cloudflare Workers / Pages 与 EdgeOne Cloud Functions（Node.js 20/22）共用：
//   - 传输层用 isomorphic-git/http/web（标准 fetch，CF Workers 与 Node 20+ 原生可用）
//   - 内存 fs 不进 bundle：零依赖实现随 functions 部署（functions/_shared/memory-fs-client.js）
//   - platform=browser / target=es2022：产物零 Node 内置依赖，CF 与 EdgeOne 两端通用
//
// 产物：functions/_shared/vendor/isomorphic-git.bundle.js（gitignore，构建期重生成）
// 依赖 devDep：isomorphic-git（admin/package.json）

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT = resolve(ROOT, "functions/_shared/vendor/isomorphic-git.bundle.js");

const ENTRY = `
export { default as git } from "isomorphic-git";
export { default as http } from "isomorphic-git/http/web";
`;

async function main() {
	const result = await build({
		stdin: {
			contents: ENTRY,
			resolveDir: ROOT,
			sourcefile: "isomorphic-git-entry.mjs",
			loader: "js",
		},
		bundle: true,
		platform: "browser",
		format: "esm",
		target: "es2022",
		outfile: OUT,
		legalComments: "none",
	});
	if (result.errors.length > 0) {
		console.error("[bundle-isomorphic-git] 打包出错：", result.errors);
		process.exitCode = 1;
		return;
	}
	console.log(`[bundle-isomorphic-git] 已生成：${OUT}`);
}

main().catch((err) => {
	console.error("[bundle-isomorphic-git] 失败：", err);
	process.exitCode = 1;
});
