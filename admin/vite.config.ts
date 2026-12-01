import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// Vite 配置：React 18 + Semi Design（统一管理后台，兼容 Cloudflare 与 EdgeOne）
// - 使用 HashRouter，无需 SPA 路由重写
// - base: "/admin/" 将 admin 合并进主博客 /admin 子路径部署
// - dev 时通过 proxy 转发 /api/* 到本地后端（支持 VITE_API_BASE；默认 8787 适配 wrangler dev，
//   Cloudflare Pages 本地可设 http://localhost:8788，EdgeOne 本地可设 http://localhost:9000）
export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, __dirname, "");
	const apiTarget =
		(process.env.VITE_API_BASE || env.VITE_API_BASE || "").trim() ||
		"http://localhost:8787";

	return {
		base: "/admin/",
		plugins: [react()],
		resolve: {
			alias: {
				"@": path.resolve(__dirname, "src"),
			},
		},
		server: {
			port: 5173,
			host: true,
			proxy: {
				"/api": {
					target: apiTarget,
					changeOrigin: true,
				},
			},
		},
		build: {
			outDir: "dist",
			emptyOutDir: true,
			target: "es2020",
			sourcemap: false,
		},
	};
});
