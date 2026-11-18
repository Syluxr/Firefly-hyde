<img src="./docs/images/1131.png" width="350" height="500" alt="Blog" align=right />

<div align="center">

# 我的博客

> 基于 Astro 构建的个人站点
>
> ![Node.js >= 22](https://img.shields.io/badge/node.js-%3E%3D22-brightgreen)
![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9-blue)
![Astro](https://img.shields.io/badge/Astro-7-orange)
![TypeScript](https://img.shields.io/badge/TypeScript-6-blue)

</div>

---

## 关于本站

这是一个使用 [Astro](https://astro.build) 构建的静态个人博客，主题基于开源项目 [Firefly](https://github.com/CuteLeaf/Firefly)（该项目又是 [Fuwari](https://github.com/saicaca/fuwari) 的衍生）。

站点的文章、动态、相册等内容均为本人原创或已获授权，主题本身的开源许可见 [LICENSE](./LICENSE)。

## 本地开发

需要 Node.js >= 22 与 pnpm。

```bash
# 安装依赖
pnpm install

# 启动开发服务器（默认 http://localhost:4321）
pnpm dev

# 类型与内容检查
pnpm check
pnpm type-check

# 生产构建（输出到 dist/）
pnpm build

# 本地预览生产构建
pnpm preview
```

> 本项目通过 `preinstall` 脚本强制使用 pnpm，请勿使用 npm / yarn 安装依赖。

## 目录结构

| 路径 | 说明 |
|---|---|
| `src/pages/` | 路由页面 |
| `src/layouts/` | 页面布局 |
| `src/components/` | 可复用组件（Astro + Svelte） |
| `src/content/` | 内容集合：文章、动态、相册、足迹等 |
| `src/config/` | 站点配置（站点信息、导航、评论、统计等） |
| `src/utils/` | 工具函数 |
| `src/plugins/` | 自定义 remark / rehype 插件 |
| `src/i18n/` | 多语言文案 |
| `public/` | 直接对外提供的静态资源 |
| `scripts/` | 构建期脚本（LQIP、字体子集化等） |

## 配置说明

站点的主要配置集中在 `src/config/`，通过 `src/config/index.ts` 统一导出。首次使用请重点修改：

- `siteConfig.ts` —— 站点名称、域名、描述、关键词、各功能开关
- `profileConfig.ts` —— 头像、昵称、个人签名、社交链接
- `navBarConfig.ts` —— 导航栏菜单
- `friendsConfig.ts` —— 友链
- `commentConfig.ts` —— 评论系统（需自备服务）
- `analyticsConfig.ts` —— 访问统计（需自备服务）

配置文件中形如 `your-domain.com`、`your-username`、`your@email.com` 的值均为占位符，请替换为你自己的信息。

## 环境变量

需要私密配置（如 GitHub Token、部署凭据）时，请通过部署平台的环境变量注入，**不要**写进仓库文件。

## 部署

构建产物为纯静态文件（`dist/`），可部署到任意静态托管：Cloudflare Pages、Vercel、Netlify、对象存储等。

以 Cloudflare Pages 为例：

- 构建命令：`pnpm build`
- 输出目录：`dist`
- Node 版本：22 或以上

## 致谢

本站主题来自开源项目 **Firefly**，感谢其作者与所有贡献者：

- [Firefly](https://github.com/CuteLeaf/Firefly) —— MIT License
- [Fuwari](https://github.com/saicaca/fuwari) —— Firefly 的上游项目

完整授权条款见 [LICENSE](./LICENSE)。

## 许可证

本仓库代码遵循 [MIT License](./LICENSE)。文章等内容版权归本人所有，未经许可请勿转载。
