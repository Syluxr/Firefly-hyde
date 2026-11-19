import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Vite 配置：React 18 + Semi Design（Cloudflare Pages 变体）
// - 使用 HashRouter，无需 SPA 路由重写
// - base: "/admin/" 将 admin 合并进主博客 /admin 子路径部署
// - dev 时通过 proxy 转发 /api/* 到本地 wrangler pages dev（默认 8788 端口）方便联调
export default defineConfig({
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
			// 本地并行运行 `npx wrangler pages dev` 时，通过 vite 转发 /api/* 请求
			"/api": {
				target: "http://localhost:8788",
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
});
