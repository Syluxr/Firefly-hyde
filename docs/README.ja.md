<img src="./images/1131.png" width="350" height="500" alt="Blog" align=right />

<div align="center">

# 私のブログ

> Astro で構築した個人サイト

</div>

---

## このサイトについて

[Astro](https://astro.build) で構築した静的個人ブログです。テーマはオープンソースプロジェクト [Firefly](https://github.com/CuteLeaf/Firefly)（[Fuwari](https://github.com/saicaca/fuwari) の派生）を使用しています。

記事・つぶやき・ギャラリーの内容はすべて自作、または許諾を得たものです。テーマのライセンスは [LICENSE](../LICENSE) を参照してください。

## ローカル開発

Node.js >= 22 と pnpm が必要です。

```bash
pnpm install   # 依存関係のインストール
pnpm dev       # 開発サーバー（既定 http://localhost:4321）
pnpm check     # 型・コンテンツ検査
pnpm build     # 本番ビルド（dist/ に出力）
pnpm preview   # 本番ビルドのプレビュー
```

> `preinstall` スクリプトにより pnpm が必須です。npm / yarn は使用しないでください。

## 設定

サイト設定は `src/config/` にあり、`src/config/index.ts` から一括エクスポートされています。初回は以下を必ず変更してください：

- `siteConfig.ts` — サイト名、ドメイン、説明、キーワード、機能スイッチ
- `profileConfig.ts` — アバター、名前、自己紹介、SNS リンク
- `navBarConfig.ts` — ナビゲーションメニュー
- `friendsConfig.ts` — 相互リンク
- `commentConfig.ts` — コメント機能（サービスは各自用意）
- `analyticsConfig.ts` — アクセス解析（サービスは各自用意）

`your-domain.com`、`your-username`、`your@email.com` などはプレースホルダーです。ご自身の情報に置き換えてください。

## デプロイ

ビルド成果物は静的ファイル（`dist/`）です。Cloudflare Pages、Vercel、Netlify、オブジェクトストレージなど任意の静的ホスティングに配置できます。

## クレジット

テーマはオープンソースプロジェクト **Firefly** によるものです。作者とすべての貢献者に感謝します：

- [Firefly](https://github.com/CuteLeaf/Firefly) — MIT License
- [Fuwari](https://github.com/saicaca/fuwari) — Firefly の上流プロジェクト

ライセンス全文は [LICENSE](../LICENSE) を参照してください。

## ライセンス

本リポジトリのコードは [MIT License](../LICENSE) に従います。記事などのコンテンツの著作権は本人に帰属し、無断転載はご遠慮ください。
