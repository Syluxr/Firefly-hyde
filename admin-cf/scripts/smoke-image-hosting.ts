/**
 * smoke-image-hosting.ts —— 外部图床响应解析冒烟（纯函数，不依赖网络）
 *
 * 覆盖 extractUrlFromResponse 的常见响应形态：
 *   - CloudFlare-ImgBed 数组响应（publicUrl 优先 / 仅 src 相对路径拼 origin）
 *   - 自定义 urlField dot-path
 *   - 对象 url / data 数组 / 纯文本 URL / 空响应
 *
 * 用法（仓库根，需已安装依赖）：
 *   node node_modules/tsx/dist/cli.mjs admin-cf/scripts/smoke-image-hosting.ts
 */
import { extractUrlFromResponse } from "../src/utils/image-url-extract";

const BASE = "https://cfbed.example.com/upload";

const cases: {
	name: string;
	text: string;
	field?: string;
	expect: string;
}[] = [
	{
		name: "ImgBed 数组：publicUrl 优先",
		text: '[{"src":"/file/a.jpg","publicUrl":"https://img.example.com/file/a.jpg"}]',
		expect: "https://img.example.com/file/a.jpg",
	},
	{
		name: "ImgBed 数组：仅 src，相对路径拼上传端点 origin",
		text: '[{"src":"/file/b.png"}]',
		expect: "https://cfbed.example.com/file/b.png",
	},
	{
		name: "自定义 urlField（0.publicUrl）",
		text: '[{"src":"/file/a.jpg","publicUrl":"https://img.example.com/file/a.jpg"}]',
		field: "0.publicUrl",
		expect: "https://img.example.com/file/a.jpg",
	},
	{
		name: "对象：url 字段",
		text: '{"url":"https://x.example.com/y.jpg"}',
		expect: "https://x.example.com/y.jpg",
	},
	{
		name: "对象：data 数组首项 src",
		text: '{"data":[{"src":"/d.webp"}]}',
		expect: "https://cfbed.example.com/d.webp",
	},
	{
		name: "纯文本 URL",
		text: "https://foo.example.com/bar.jpg",
		expect: "https://foo.example.com/bar.jpg",
	},
	{
		name: "空响应 → 空串",
		text: "   ",
		expect: "",
	},
	{
		name: "无可用字段 → 空串",
		text: '{"ok":true}',
		expect: "",
	},
];

let failed = 0;
for (const c of cases) {
	const got = extractUrlFromResponse(c.text, BASE, c.field);
	const pass = got === c.expect;
	if (!pass) failed += 1;
	console.log(
		`[${pass ? "PASS" : "FAIL"}] ${c.name}${pass ? "" : `（期望 ${JSON.stringify(c.expect)}，实际 ${JSON.stringify(got)}）`}`,
	);
}

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 组失败`);
process.exit(failed === 0 ? 0 : 1);
