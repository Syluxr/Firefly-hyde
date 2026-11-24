/**
 * 构建 Track C（Workers 变体）产物——供 Cloudflare Workers Builds（Git 集成）的 Build command 使用：
 *
 *   Build command:  pnpm build:workers
 *   Deploy command: npx wrangler deploy
 *
 * 本地「构建 + 部署」一步到位用 `pnpm deploy:workers`（本脚本 + wrangler deploy）。
 *
 * 产物：dist/client/（静态站点 + admin/ + _headers + .assetsignore，wrangler 按仓库根
 * wrangler.jsonc 打包）+ admin-cf/worker 入口及其引用的 admin-cf/functions/**。
 *
 * 注意：不能用 `pnpm run build` 充当 CF 的 Build command——那是 EdgeOne 布局（产物在 dist/），
 * wrangler.jsonc 的 assets.directory 是 ./dist/client，部署阶段会报
 * 「The directory specified by the "assets.directory" ... does not exist」。
 * 现已在 wrangler.jsonc 声明 build.command = pnpm build:workers，即使控制台漏改也能自愈。
 */

import { buildWorkers } from "./workers-build.mjs";

buildWorkers();
