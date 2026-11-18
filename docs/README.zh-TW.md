<img src="./images/1131.png" width="350" height="500" alt="Blog" align=right />

<div align="center">

# 我的部落格

> 以 Astro 建置的個人網站

</div>

---

## 關於本站

這是一個使用 [Astro](https://astro.build) 建置的靜態個人部落格，主題基於開源專案 [Firefly](https://github.com/CuteLeaf/Firefly)（該專案衍伸自 [Fuwari](https://github.com/saicaca/fuwari)）。

站內文章、動態與相簿內容皆為原創或已取得授權。主題本身的開源授權條款見 [LICENSE](../LICENSE)。

## 本地開發

需要 Node.js >= 22 與 pnpm。

```bash
pnpm install   # 安裝依賴
pnpm dev       # 開發伺服器（預設 http://localhost:4321）
pnpm check     # 型別與內容檢查
pnpm build     # 生產建置（輸出至 dist/）
pnpm preview   # 預覽生產建置
```

> 專案透過 `preinstall` 腳本強制使用 pnpm，請勿以 npm / yarn 安裝依賴。

## 設定說明

站點設定集中於 `src/config/`，並由 `src/config/index.ts` 統一匯出。首次使用請優先修改：

- `siteConfig.ts` —— 站點名稱、網域、描述、關鍵字與功能開關
- `profileConfig.ts` —— 頭像、暱稱、簽名與社群連結
- `navBarConfig.ts` —— 導覽列選單
- `friendsConfig.ts` —— 友鏈
- `commentConfig.ts` —— 留言系統（需自備服務）
- `analyticsConfig.ts` —— 流量統計（需自備服務）

設定檔中如 `your-domain.com`、`your-username`、`your@email.com` 的值皆為佔位符，請替換為你自己的資訊。

## 部署

建置產物為純靜態檔案（`dist/`），可部署至任何靜態託管服務：Cloudflare Pages、Vercel、Netlify、物件儲存等。

## 致謝

本站主題來自開源專案 **Firefly**，感謝其作者與所有貢獻者：

- [Firefly](https://github.com/CuteLeaf/Firefly) —— MIT License
- [Fuwari](https://github.com/saicaca/fuwari) —— Firefly 的上游專案

完整授權條款見 [LICENSE](../LICENSE)。

## 授權

本倉庫程式碼遵循 [MIT License](../LICENSE)。文章等內容版權歸本人所有，未經許可請勿轉載。
