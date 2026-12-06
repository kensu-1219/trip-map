# trip-map 開發守則（給 Claude 與協作者）

旅遊地圖 PWA，純前端、沒有建置步驟，GitHub Pages 直接提供 main 分支。

## 必守
- 介面文字一律繁體中文，風格跟現有畫面一致；手機（約 393px 寬）一定要能用，iOS 輸入框字級 ≥16px。
- 使用者的行程資料存在瀏覽器 localStorage，可選 Firebase 同步（js/sync.js）。**不要改動已存資料的格式**；非改不可時要相容舊資料。
- 不要把任何真實行程、地址、訂位代號、金鑰放進 repo。測試資料在 tests/fixtures/（假資料，不要修改）。
- 不要修改 .github/、scripts/bot/、js/wish.js、js/auth.js、js/sync.js、firestore.rules、tests/rules/（自動流程本身、許願、登入、同步與安全規則，只能由人改；這些功能的外觀在 js/app.js 和 css/app.css，可以改）。

## 每次修改
1. js/app.js 的 `VERSION` 和 sw.js 的 `VERSION` 一起加一（小修第三位、新功能第二位）。
2. CHANGELOG.md 最上面加一段（日期、繁體中文條列）。
3. 測試：
   - `node --test tests/core.test.js`（單元，幾秒）
   - `python3 tests/e2e.py`（端對端，約 3 分鐘，需 Chrome；`CHROME=` 指定路徑，截圖在 tests/out/）

## 檔案
- js/core.js 純邏輯（可單獨測試）、js/services.js 外部服務、js/sync.js Firebase、js/app.js 介面、css/app.css 樣式、sw.js 離線快取。
