/**
 * Worker 路由表（Track C：Workers 变体）——由 admin-cf/scripts/gen-functions.mjs 生成，勿手工编辑。
 *
 * 消费方：admin-cf/worker/entry.js（命名空间 import 全部 functions/api/** 路由文件 + segs 描述表）。
 * segs 项记号：
 *   ["s", "posts"]      静态段，字面匹配
 *   ["p", "name"]       动态段 [name]（值由 entry.js 解码后写入 params）
 *   ["c", "path", 1]   catch-all [[...path]] 可选（0+ 段；值 = 未解码段原始数组）
 *   ["c", "path", 0]   catch-all [...path] 必选（1+ 段）
 * 已按 specificity 升序排序：匹配时首个命中即最具体路由。
 */

import * as m0 from "../functions/api/announcements/index.js";
import * as m1 from "../functions/api/config/index.js";
import * as m2 from "../functions/api/devices/index.js";
import * as m3 from "../functions/api/friend-applications/index.js";
import * as m4 from "../functions/api/friends/index.js";
import * as m5 from "../functions/api/moments/index.js";
import * as m6 from "../functions/api/posts/index.js";
import * as m7 from "../functions/api/quotes/index.js";
import * as m8 from "../functions/api/site-flags/index.js";
import * as m9 from "../functions/api/announcements/seed.js";
import * as m10 from "../functions/api/auth/login.js";
import * as m11 from "../functions/api/auth/logout.js";
import * as m12 from "../functions/api/auth/me.js";
import * as m13 from "../functions/api/build/status.js";
import * as m14 from "../functions/api/devices/seed.js";
import * as m15 from "../functions/api/image/config.js";
import * as m16 from "../functions/api/image/delete.js";
import * as m17 from "../functions/api/image/list.js";
import * as m18 from "../functions/api/image/repo.js";
import * as m19 from "../functions/api/image/token.js";
import * as m20 from "../functions/api/moments/seed.js";
import * as m21 from "../functions/api/public/announcements.js";
import * as m22 from "../functions/api/public/devices.js";
import * as m23 from "../functions/api/public/friend-apply.js";
import * as m24 from "../functions/api/public/friends.js";
import * as m25 from "../functions/api/public/moments.js";
import * as m26 from "../functions/api/public/quotes.js";
import * as m27 from "../functions/api/public/site-flags.js";
import * as m28 from "../functions/api/quotes/seed.js";
import * as m29 from "../functions/api/data/[name].js";
import * as m30 from "../functions/api/spec/[name].js";
import * as m31 from "../functions/api/posts/[[...path]].js";

export const apiRoutes = [
	{ segs: [["s","api"],["s","announcements"]], mod: m0 }, // announcements/index.js
	{ segs: [["s","api"],["s","config"]], mod: m1 }, // config/index.js
	{ segs: [["s","api"],["s","devices"]], mod: m2 }, // devices/index.js
	{ segs: [["s","api"],["s","friend-applications"]], mod: m3 }, // friend-applications/index.js
	{ segs: [["s","api"],["s","friends"]], mod: m4 }, // friends/index.js
	{ segs: [["s","api"],["s","moments"]], mod: m5 }, // moments/index.js
	{ segs: [["s","api"],["s","posts"]], mod: m6 }, // posts/index.js
	{ segs: [["s","api"],["s","quotes"]], mod: m7 }, // quotes/index.js
	{ segs: [["s","api"],["s","site-flags"]], mod: m8 }, // site-flags/index.js
	{ segs: [["s","api"],["s","announcements"],["s","seed"]], mod: m9 }, // announcements/seed.js
	{ segs: [["s","api"],["s","auth"],["s","login"]], mod: m10 }, // auth/login.js
	{ segs: [["s","api"],["s","auth"],["s","logout"]], mod: m11 }, // auth/logout.js
	{ segs: [["s","api"],["s","auth"],["s","me"]], mod: m12 }, // auth/me.js
	{ segs: [["s","api"],["s","build"],["s","status"]], mod: m13 }, // build/status.js
	{ segs: [["s","api"],["s","devices"],["s","seed"]], mod: m14 }, // devices/seed.js
	{ segs: [["s","api"],["s","image"],["s","config"]], mod: m15 }, // image/config.js
	{ segs: [["s","api"],["s","image"],["s","delete"]], mod: m16 }, // image/delete.js
	{ segs: [["s","api"],["s","image"],["s","list"]], mod: m17 }, // image/list.js
	{ segs: [["s","api"],["s","image"],["s","repo"]], mod: m18 }, // image/repo.js
	{ segs: [["s","api"],["s","image"],["s","token"]], mod: m19 }, // image/token.js
	{ segs: [["s","api"],["s","moments"],["s","seed"]], mod: m20 }, // moments/seed.js
	{ segs: [["s","api"],["s","public"],["s","announcements"]], mod: m21 }, // public/announcements.js
	{ segs: [["s","api"],["s","public"],["s","devices"]], mod: m22 }, // public/devices.js
	{ segs: [["s","api"],["s","public"],["s","friend-apply"]], mod: m23 }, // public/friend-apply.js
	{ segs: [["s","api"],["s","public"],["s","friends"]], mod: m24 }, // public/friends.js
	{ segs: [["s","api"],["s","public"],["s","moments"]], mod: m25 }, // public/moments.js
	{ segs: [["s","api"],["s","public"],["s","quotes"]], mod: m26 }, // public/quotes.js
	{ segs: [["s","api"],["s","public"],["s","site-flags"]], mod: m27 }, // public/site-flags.js
	{ segs: [["s","api"],["s","quotes"],["s","seed"]], mod: m28 }, // quotes/seed.js
	{ segs: [["s","api"],["s","data"],["p","name"]], mod: m29 }, // data/[name].js
	{ segs: [["s","api"],["s","spec"],["p","name"]], mod: m30 }, // spec/[name].js
	{ segs: [["s","api"],["s","posts"],["c","path",1]], mod: m31 }, // posts/[[...path]].js
];
