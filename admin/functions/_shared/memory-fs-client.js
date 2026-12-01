/**
 * 零依赖内存文件系统客户端（实现 isomorphic-git 期望的 FsClient 表面）
 *
 * 用途：git-cf.js 在 Cloudflare Workers 里做「无工作树」的 plumbing 写链路。
 * 替代方案演进：EdgeOne 版用 node:fs + /tmp；CF 无文件系统 → 内存实现。
 * 不引入 memfs（其依赖 @jsonjoy.com/fs-node-builtins 需要 Node 内置模块，
 * browser 目标无法打包）；本文件零依赖、纯 JS，直接随 Functions 部署。
 *
 * 实现的方法子集（isomorphic-git 实际用到的 10 个命令）：
 *   readFile / writeFile / unlink / readdir（含 withFileTypes）/ mkdir（含 recursive）
 *   / rmdir（含 recursive）/ stat / lstat / readlink / symlink（后两者 ENOSYS 占位）
 *   另提供 chmod no-op。
 *
 * 语义约定：
 *   - 路径统一归一化到根 "/"（支持相对段与 ".."）
 *   - 抛出的 Error 带 code（ENOENT/EEXIST/ENOTDIR/ENOTEMPTY/EISDIR/ENOSYS），与 Node fs 对齐
 *   - stat 返回带 isFile()/isDirectory() 的对象
 *   - 顶层与嵌套 .promises 双暴露：isomorphic-git 1.38 的 isPromiseFs 探测顶层
 *     fs.readFile()（返回 Promise 即判定为 promise fs，bind 顶层方法）；
 *     部分工具读 .promises，两种形态都支持。
 */

export function createMemoryFsClient() {
	const files = new Map(); // absPath → Uint8Array
	const dirs = new Set(["/"]); // absPath（目录集合）

	function makeError(code, message) {
		const e = new Error(message);
		e.code = code;
		return e;
	}

	function normalize(p) {
		const segs = String(p).split("/");
		const out = [];
		for (const s of segs) {
			if (s === "" || s === ".") continue;
			if (s === "..") {
				out.pop();
				continue;
			}
			out.push(s);
		}
		return "/" + out.join("/");
	}

	const isFile = (p) => files.has(p);
	const isDir = (p) => dirs.has(p);

	function parentDir(p) {
		const idx = p.lastIndexOf("/");
		return idx <= 0 ? "/" : p.slice(0, idx);
	}

	function ensureDirChain(p) {
		if (isDir(p)) return;
		const stack = [];
		let cur = p;
		while (!isDir(cur)) {
			stack.push(cur);
			cur = parentDir(cur);
		}
		for (const d of stack.reverse()) dirs.add(d);
		dirs.add(p);
	}

	function statImpl(np) {
		const base = {
			mtimeMs: 0,
			atimeMs: 0,
			ctimeMs: 0,
			isSymbolicLink: () => false,
			isBlockDevice: () => false,
			isCharacterDevice: () => false,
			isFIFO: () => false,
			isSocket: () => false,
		};
		if (files.has(np)) {
			return {
				size: files.get(np).length,
				mode: 0o100644,
				isFile: () => true,
				isDirectory: () => false,
				...base,
			};
		}
		if (isDir(np)) {
			return {
				size: 0,
				mode: 0o40755,
				isFile: () => false,
				isDirectory: () => true,
				...base,
			};
		}
		throw makeError("ENOENT", `ENOENT: no such file or directory, stat '${np}'`);
	}

	function toBytes(data) {
		if (data instanceof Uint8Array) return data;
		return new TextEncoder().encode(String(data));
	}

	const promisesApi = {
		/** 探测调用（isPromiseFs 无参调用顶层 readFile）：无参 → 路径归一化为 "/undefined" → ENOENT 的 rejected Promise */
		async readFile(p, opts) {
			const np = normalize(p);
			if (!isFile(np)) throw makeError("ENOENT", `ENOENT: no such file, open '${np}'`);
			const data = files.get(np);
			const enc = typeof opts === "string" ? opts : opts?.encoding;
			if (enc === "utf8" || enc === "utf-8") return new TextDecoder().decode(data);
			return data.slice();
		},

		async writeFile(p, data) {
			const np = normalize(p);
			if (isDir(np)) throw makeError("EISDIR", `EISDIR: illegal operation on a directory '${np}'`);
			ensureDirChain(parentDir(np));
			files.set(np, toBytes(data));
		},

		async unlink(p) {
			const np = normalize(p);
			if (!isFile(np)) throw makeError("ENOENT", `ENOENT: no such file, unlink '${np}'`);
			files.delete(np);
		},

		async readdir(p, opts) {
			const np = normalize(p);
			if (!isDir(np)) throw makeError("ENOENT", `ENOENT: no such file or directory, scandir '${np}'`);
			const prefix = np === "/" ? "/" : np + "/";
			const names = new Set();
			for (const d of dirs) {
				if (d !== np && d.startsWith(prefix) && !d.slice(prefix.length).includes("/")) {
					names.add(d.slice(prefix.length));
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix) && !f.slice(prefix.length).includes("/")) {
					names.add(f.slice(prefix.length));
				}
			}
			if (opts?.withFileTypes) {
				return [...names].map((name) => {
					const fullPath = np === "/" ? `/${name}` : `${np}/${name}`;
					return {
						name,
						isFile: () => files.has(fullPath),
						isDirectory: () => dirs.has(fullPath),
						isSymbolicLink: () => false,
					};
				});
			}
			return [...names];
		},

		async mkdir(p, opts) {
			const np = normalize(p);
			if (isDir(np)) {
				if (opts?.recursive) return;
				throw makeError("EEXIST", `EEXIST: file already exists, mkdir '${np}'`);
			}
			if (isFile(np)) throw makeError("EEXIST", `EEXIST: file already exists, mkdir '${np}'`);
			if (opts?.recursive) {
				ensureDirChain(np);
			} else {
				const parent = parentDir(np);
				if (!isDir(parent)) throw makeError("ENOENT", `ENOENT: no such file or directory, mkdir '${np}'`);
				dirs.add(np);
			}
		},

		async rmdir(p, opts) {
			const np = normalize(p);
			if (!isDir(np)) throw makeError("ENOENT", `ENOENT: no such file or directory, rmdir '${np}'`);
			const prefix = np === "/" ? "/" : np + "/";
			if (opts?.recursive) {
				for (const d of [...dirs]) if (d !== "/" && (d === np || d.startsWith(prefix))) dirs.delete(d);
				for (const f of [...files.keys()]) if (f.startsWith(prefix)) files.delete(f);
				return;
			}
			const occupied =
				[...dirs, ...files.keys()].some((x) => x !== np && x.startsWith(prefix));
			if (occupied) throw makeError("ENOTEMPTY", `ENOTEMPTY: directory not empty, rmdir '${np}'`);
			if (np !== "/") dirs.delete(np);
		},

		async stat(p) {
			return statImpl(normalize(p));
		},

		async lstat(p) {
			return statImpl(normalize(p));
		},

		// isomorphic-git 的 10 命令列表要求存在；内存 fs 不支持符号链接 → ENOSYS
		async readlink() {
			throw makeError("ENOSYS", "readlink: not supported by in-memory fs");
		},

		async symlink() {
			throw makeError("ENOSYS", "symlink: not supported by in-memory fs");
		},

		// 内存 fs 无权限语义：no-op
		async chmod() {},
	};

	return {
		...promisesApi,
		promises: promisesApi,
	};
}
