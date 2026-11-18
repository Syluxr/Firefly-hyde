<img src="./docs/images/1131.png" width="350" height="500" alt="Blog" align=right />

<div align="center">

# My Blog

> A personal site built with Astro

> ![Node.js >= 22](https://img.shields.io/badge/node.js-%3E%3D22-brightgreen)
![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9-blue)
![Astro](https://img.shields.io/badge/Astro-7-orange)
![TypeScript](https://img.shields.io/badge/TypeScript-6-blue)

</div>

---

## About

A static personal blog built with [Astro](https://astro.build), based on the open-source theme [Firefly](https://github.com/CuteLeaf/Firefly) (itself a derivative of [Fuwari](https://github.com/saicaca/fuwari)).

All posts, moments, and gallery content are original or used with permission. The theme's open-source license is in [LICENSE](./LICENSE).

## Development

Requires Node.js >= 22 and pnpm.

```bash
# Install dependencies
pnpm install

# Start the dev server (http://localhost:4321)
pnpm dev

# Type and content checks
pnpm check
pnpm type-check

# Production build (outputs to dist/)
pnpm build

# Preview the production build
pnpm preview
```

> A `preinstall` script enforces pnpm. Do not install with npm or yarn.

## Project structure

| Path | Description |
|---|---|
| `src/pages/` | Routes |
| `src/layouts/` | Page layouts |
| `src/components/` | Reusable components (Astro + Svelte) |
| `src/content/` | Content collections: posts, moments, gallery, places |
| `src/config/` | Site configuration (site info, nav, comments, analytics) |
| `src/utils/` | Utilities |
| `src/plugins/` | Custom remark / rehype plugins |
| `src/i18n/` | Translations |
| `public/` | Static assets served as-is |
| `scripts/` | Build-time scripts (LQIP, font subsetting) |

## Configuration

Site configuration lives in `src/config/` and is re-exported from `src/config/index.ts`. On first use, edit at least:

- `siteConfig.ts` — site title, domain, description, keywords, feature toggles
- `profileConfig.ts` — avatar, name, bio, social links
- `navBarConfig.ts` — navigation menu
- `friendsConfig.ts` — friend links
- `commentConfig.ts` — comment system (bring your own service)
- `analyticsConfig.ts` — analytics (bring your own service)

Placeholders such as `your-domain.com`, `your-username`, and `your@email.com` must be replaced with your own values.

## Environment variables

Keep secrets (GitHub tokens, deployment credentials) in your hosting platform's environment variables — never commit them.

## Deployment

The build outputs plain static files (`dist/`), deployable to any static host: Cloudflare Pages, Vercel, Netlify, object storage, and so on.

Example for Cloudflare Pages:

- Build command: `pnpm build`
- Output directory: `dist`
- Node version: 22 or newer

## Credits

The theme comes from the open-source project **Firefly**; thanks to its author and all contributors:

- [Firefly](https://github.com/CuteLeaf/Firefly) — MIT License
- [Fuwari](https://github.com/saicaca/fuwari) — upstream of Firefly

See [LICENSE](./LICENSE) for the full terms.

## License

Repository code is under the [MIT License](./LICENSE). Post content is my own; please do not republish without permission.
