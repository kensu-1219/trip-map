# 🗺️ 旅遊地圖 Trip Map

出國旅遊用的行程地圖：把想去的地點放上地圖，看點與點之間的距離、各種交通方式要花多久，並自動排成每天的行程。

**網址：<https://kensu-1219.github.io/trip-map/>**
iPhone 用 Safari 打開 → 分享 → **加入主畫面**，之後就像 App 一樣使用。

- 不用註冊、不用安裝、不用金鑰就能用
- 資料存在你自己的手機上（可另外開雲端同步）
- 同事拿網址就能用，完全不用碰命令列

---

## 功能

| 分頁 | 做什麼 |
|---|---|
| 🗓️ 行程 | 設定天數、出發日、住宿 → **✨ 自動排行程**：依遠近分成每天一群，排出最順的拜訪順序。每段路可切換 🚶步行／🚲單車／🚗開車／🚇大眾運輸，並顯示時間與距離，按「導航」直接開 Google Maps |
| 📍 地點 | 所有地點清單、篩選、編輯備註／停留時間、刪除 |
| ➕ 新增 | 貼上 Google Maps 連結（可一次貼多行）、座標、地名搜尋、在地圖上點選、**匯入 Google 已儲存清單** |
| 📋 清單 | 預訂（機票、住宿、交通、票券，自動顯示在當天）、分帳（誰付誰分、最少轉帳結清）、行李清單 |
| 📅 看某一天 | 在行程頁點「第 N 天」標題：只看那天，地圖放大到那天的路線、每段標交通方式與時間；旅行中多一顆「今天」 |
| ➕ 自己加地點 | 每天最後有「加地點到這天」，搜尋或貼 Google 地圖連結就排進那天最後；「調整順序」可拖曳 |
| 🔗 一鍵加入 | iPhone：Google 地圖複製連結 → 回 App 按「貼上加入」。電腦：把新增頁的「加到行程」拖到書籤列。也可直接開 `…/trip-map/?add=<連結或地名>` |
| 📏 量距離 | 在「地點」分頁上方按「量距離」：任選兩點，同時算出各交通方式的時間、距離與直線距離 |
| 📤 分享 | 產生行程連結傳給同行的人、下載／匯入 .json 備份、開啟多人即時同步 |

**v1.11**：預訂管理、分帳。**v1.10**：地圖與清單連動。**v1.9**：貼上 ChatGPT／部落格行程文字自動變成地圖行程。**v1.8**：清爽主題（預設）、地點照片、Apple／Google 地圖導航選擇。**v1.7**：每晚不同住宿（多城市）。**v1.6**：營業時間自動帶入。**v1.5**：拖曳排序。**v1.4**：附近搜尋（餐廳、咖啡、超商、車站、廁所、ATM）、匯出到行事曆、票價、放大顯示地名。**v1.3**：面板可拖曳縮放、地點分類圖示、每趟旅程可換主題、今天模式＋打卡、營業時間提醒、花費、天氣、行前清單。**v1.2**：全新美術風格與自繪圖示。**v1.1 新增**：每站抵達／離開時間（設定每天幾點出門）、整天路線一鍵開 Google Maps、文字行程（貼 LINE）、刪除與重排可「復原」、範例行程、深色模式地圖、新版提示。

**小技巧**
- 手動把地點移到別天時，它會自動 🔒 鎖定，之後再按「自動排行程」也不會被移走
- 行程裡每段移動的按鈕 → 改交通方式（步行／大眾運輸／計程車／開車／單車）、寫備註
- 看過的地圖會留在手機裡，到國外沒網路時，那些範圍還看得到
- 電腦版可以直接把檔案拖進視窗匯入
- 「整天導航」會把當天所有站點一次帶進 Google Maps（Google 最多支援 9 個中途點；iPhone 的 Google Maps App 可能只顯示前幾個）

## 把 Google Maps 存的地點整批匯入

1. 用電腦打開 <https://takeout.google.com/>，先按「**取消全選**」
2. 只勾選 **「已儲存」**（各清單的 .csv，例如「想去的地點」）和 **「地圖（你的地點）」**（已加星號，.json）
3. 建立匯出 → 下載 zip → 解壓縮
4. 在工具的「➕ 新增 → 選擇檔案」選 .csv 或 .json（可一次選多個）

> Google 匯出的 .csv **沒有座標**，工具會用地名自動查（每秒約 1 個）。查不到的會列出來，可以手動搜尋。填了 Google 金鑰會查得更準。
> Google「我的地圖」（My Maps）：選單 → 匯出為 KML/KMZ → 勾「匯出為 KML」。

**手機分享的 `maps.app.goo.gl` 短網址**：網址本身看不到座標，工具會改用分享文字裡的店名／地址搜尋。想要最準的話，用 Safari 打開短網址，等它跳轉成完整網址後，再從網址列複製。

---

## Google 金鑰（選填）

不填也能用：步行、單車、開車都是實際路線，大眾運輸則用估算，並提供一鍵開 Google Maps 查班次。
填了以後，**大眾運輸會顯示實際轉乘**（例如 🚶4分 › 🚇銀座線 淺草→上野（4站）），地名搜尋也更準。

**費用**：Google 每個月有免費額度（每項功能 5,000～10,000 次），個人旅遊用不完。但申請時仍要綁信用卡，所以請照下面做好**限制**，以防萬一。

1. 到 <https://console.cloud.google.com/> → 建立專案（名稱隨意，例如 trip-map）
2. 依提示設定帳單（綁卡）
3. 左上選單 → API 和服務 → 程式庫，搜尋並**啟用**：
   - **Routes API**
   - **Places API (New)**
4. API 和服務 → 憑證 → 建立憑證 → **API 金鑰**
5. 點進這把金鑰，設定限制（**很重要**）：
   - 應用程式限制：選「**網站**」，新增 `https://kensu-1219.github.io/*`
   - API 限制：選「限制金鑰」，只勾 Routes API、Places API (New)
6. 設定**每日上限**（被盜用也不會爆）：API 和服務 → 已啟用的 API → Routes API → 配額 → 把「Compute Routes requests per day」改成 `300`；Places API (New) 的「Text Search requests per day」改成 `200`
7. （建議）帳單 → 預算與快訊 → 設一個 US$1 的預算通知
8. 把金鑰貼進工具的 ⚙️ 設定 → 按「測試」，看到 ✅ 就完成了

## Firebase 同步（選填）

不設定時，資料只在你這台裝置上，可以用分享連結或備份檔給別人。
設定後，你和同行的人會**即時共用同一份行程**：任何人修改，大家的畫面都會更新。大約 10 分鐘，全程點網頁。

1. 到 <https://console.firebase.google.com/> 用 Google 帳號登入 → **新增專案**（不需要 Google Analytics）
2. 左側「建構」→ **Authentication** → 開始使用 → 登入方式 → 啟用「**匿名**」
3. 左側「建構」→ **Firestore Database** → 建立資料庫 → 位置選 `asia-east1`（台灣）→ 以**正式版模式**開始
4. Firestore 的「**規則**」分頁，整段換成下面這段後按「發布」：
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /trips/{tripId} {
         // 只能用「知道代碼」的方式讀取單一行程，不能列出全部
         allow get: if request.auth != null;
         allow create, update: if request.auth != null
           && tripId.matches('^[a-z0-9]{6,40}$')
           && request.resource.data.keys().hasOnly(['data', 'updatedAt', 'by'])
           && request.resource.data.data is string
           && request.resource.data.data.size() < 900000;
         allow list, delete: if false;
       }
     }
   }
   ```
5. 專案總覽旁的齒輪 → 專案設定 → 「你的應用程式」→ 按 **</>（網頁）** → 名稱隨意 → 註冊
6. 畫面會出現一段 `const firebaseConfig = { apiKey: "...", ... };`，**整段複製**
7. 貼到工具的 ⚙️ 設定 →「Firebase 設定」→ 儲存
8. 📤 分享 → **☁️ 開啟這趟旅程的即時同步** → 把「共同編輯連結」傳給同行的人

> Firebase 免費方案（Spark）每天可讀 5 萬次、寫 2 萬次，旅遊用綽綽有餘，**不用綁卡**。
> 隱私：行程代碼是 16 碼亂數，規則禁止「列出全部行程」，所以只有拿到連結的人能讀寫那一趟。共同編輯連結不要貼在公開的地方。

---

## 帳號版：用 Google 登入、分享給朋友（選填）

不登入也能完整使用（行程存在這台、離線可用）。登入後多三件事：**雲端備份**、**換手機登入就找回**、**把某趟分享給朋友的 Gmail**（對方用那個 Google 帳號登入才看得到，可隨時移除）。

使用方式
- ⚙️ 設定 →「用 Google 帳號登入」（彈出視窗）。第一次會問要不要把這台的旅程備份到帳號。
- 📤 分享 →「一起編輯的人」：輸入朋友的 email → 確認 email 沒打錯 → 把「邀請連結」傳給他。朋友打開連結、登入後按「加入」。
- 刪除時可選「只刪這台」（雲端保留，設定裡可再下載）或「連雲端一起刪除」（只有擁有者）。被移除或退出時，手機上的副本會留著、不再同步。

第一次啟用（擁有 Firebase 專案的人做一次）
1. Firestore →「規則」：把 repo 的 [`firestore.rules`](firestore.rules) 整段貼上 → 發布（舊版共同編輯連結照樣能用）。
2. Authentication → 登入方式 → 啟用「**Google**」（匿名保留給舊版同步）。
3. Authentication → 設定 → 授權網域：確認有 `kensu-1219.github.io`。
4. Google Cloud 主控台 → API 和服務 → 憑證 → Firebase 自動建的瀏覽器金鑰：應用程式限制選「網站」只填 `https://kensu-1219.github.io/*`。
5. 想讓新手機不用貼設定就能登入：把 Firebase 設定寫進 `js/auth.js` 的 `BUILTIN`（網頁用設定本來就公開，安全靠規則與金鑰限制）。沒寫的話，用設定裡貼的 Firebase 設定或邀請連結帶來的設定。

---

## 安全與隱私

- 資料預設只存在你的裝置（瀏覽器的 localStorage）；**一定要加入主畫面**，否則 iPhone Safari 可能在 7 天沒使用後清除網站資料。重要行程請下載備份。
- 分享連結＝整份行程（含備註），傳出去就等於給對方一份副本。
- 網頁設有內容安全政策（CSP），只允許連到地圖、路線、搜尋、Google、Firebase 這幾個服務；所有匯入資料顯示前都會跳脫處理。
- 算路線、搜尋時，地點座標會送到 OpenStreetMap／FOSSGIS（以及有金鑰時的 Google）。
- Google 金鑰存在你的瀏覽器裡，懂技術的人能看到；請務必設定網站限制＋每日上限（見上方步驟）。

## 檔案結構

```
index.html            入口
css/app.css           樣式（手機底部抽屜／電腦左側欄、深色模式）
js/core.js            純邏輯：網址解析、匯入、分天排程、路線解析（可單獨測試）
js/services.js        外部服務：OSRM 路線、Nominatim/Google 搜尋、快取
js/sync.js            Firebase 同步（有設定才載入）
js/app.js             介面
sw.js                 離線快取（程式本體＋看過的地圖）
vendor/               Leaflet 1.9.4、Firebase 10.14.1（已內含，不依賴 CDN）
tests/                單元測試＋端對端測試
```

## 使用的免費服務

| 用途 | 服務 | 備註 |
|---|---|---|
| 地圖 | OpenStreetMap 圖磚（可換 CARTO） | 地名用當地文字 |
| 步行／單車／開車路線 | [FOSSGIS OSRM](https://routing.openstreetmap.de/) | 免費公益伺服器，工具會快取結果、限制同時請求數 |
| 地名搜尋 | Nominatim | 每秒 1 次限制，工具已遵守 |
| 天氣預報 | [Open-Meteo](https://open-meteo.com/) | 免金鑰，出發前 16 天內 |
| 附近搜尋 | [Overpass API](https://overpass-api.de/)（OpenStreetMap） | 免金鑰，社群資料可能不完整 |
| 地點照片 | 維基百科（Wikimedia Commons）；有金鑰時 Google Places 照片 | 照片版權屬原作者，點照片可看來源 |
| 大眾運輸（選填） | Google Routes API | 需金鑰 |

## 開發與測試

```bash
node --test tests/core.test.js     # 47 項單元測試
pip install playwright pillow
python3 tests/e2e.py               # 約 160 項端對端測試（模擬外部服務），截圖輸出到 tests/out/
```


## 請 Claude 修改（自動流程）

在 App 的「設定 → 請 Claude 修改」，或 GitHub 的 Issues → New issue → 「🤖 請 Claude 修改」，寫下想改什麼送出即可。

流程：Issue 加上 `claude` 標籤 → GitHub Actions 檢查提需求的人在名單內、本月額度還夠 → Claude 修改 → 跑單元＋端對端測試 → 另一個 Claude 只看需求、測試結果和差異來審查 → 不通過就帶著意見再改（最多 2 輪）→ 通過就自動合併上線，在 Issue 留言附改前／改後截圖與花費；沒通過就開 PR 等人決定。

- 設定檔：`.github/claude-bot.json`（`allow` 名單、每月上限 `monthlyCapUsd`、模型、`autoMerge`）。
- 花費與截圖記在 `bot-screens` 分支（不影響網站）。
- 還原：打開那次的 PR → Revert → Merge。
- Issue 是公開的：**不要寫訂位代號、地址、電話**。
- 補充需求：在 Issue 留言，再把 `claude` 標籤拿掉重新加上。
- 一次只處理一個需求；同時排隊太多時，中間的可能被 GitHub 略過（沒收到「🤖 收到」留言），把標籤拿掉重加即可。
- 每月上限是「開始前檢查」：單次最多約 US$7（2 輪）；真正的硬上限請在 Anthropic Console 幫這把金鑰的 workspace 設花費上限。

一次性設定（擁有者）：
1. Anthropic Console 建 API 金鑰（建議獨立 workspace 並設每月花費上限）。
2. Repo → Settings → Secrets and variables → Actions → New repository secret：`ANTHROPIC_API_KEY`。
3. Repo → Settings → Actions → General → Workflow permissions：Read and write，並勾選 Allow GitHub Actions to create and approve pull requests。
4. Issues → Labels 建立 `claude` 標籤（已建立）。
5. 其他提需求的人：Settings → Collaborators 邀請為協作者（才能重加標籤、按 Merge），並把帳號加到 `.github/claude-bot.json` 的 `allow`。

要裝到其他工具：見 `scripts/bot/kit/README.md`（claude-bot-kit 的正本就在這裡）。

程式：`.github/workflows/claude-bot.yml`、`scripts/bot/`（gate 檢查權限與額度、run 修改＋測試＋審查、shots 截圖、publish 開 PR／合併／回報）。

## 去程／回程機場
「行程」分頁設定區有兩列 ✈：
- **去程抵達**：選機場（搜尋、從地點清單選、或在地圖上點），可填落地時間。第 1 天從機場出發，落地 1 小時後開始排。
- **回程出發**：可直接按「用同一個機場」，可填起飛時間。最後一天結束在機場，太晚會提醒。
設定後按「自動排行程」重新分天。


## 用 Google 清單的「附註」安排行程
在 Google 地圖清單裡替地點加附註，匯入後會自動套用：
| 附註寫法 | 效果 |
|---|---|
| `第1晚`、`第1-3晚`、`第1、2晚`、`D2住` | 設成那幾晚的住宿（天數不夠會自動加） |
| `午餐`、`中餐` | 標成午餐，排在最接近中午的位置 |
| `晚餐`、`第2晚吃` | 標成晚餐，排在當天最後 |
| `D3 午餐`、`第2天晚餐`、`D4` | 鎖在指定那天 |


## 主題與風格底圖
- 「觀光繪地圖」「機械紀錄」兩個主題使用向量底圖（MapLibre GL 4.7.1 + OpenFreeMap，資料 © OpenStreetMap、OpenMapTiles），其餘主題用一般圖磚。
- 只有選這兩個主題時才下載 MapLibre（約 280 KB 壓縮後），之後由快取提供。
- 設定 →「地圖樣式」選了固定圖磚（OpenStreetMap／CARTO）時，會優先用你選的圖磚。


## 匯入機票
- 「新增」分頁 →「匯入機票」：選電子機票 PDF 或登機證截圖；或按「貼上」貼確認信文字。
- 讀取方式（全部在手機上處理，不上傳、不用 AI）：
  1. 登機證條碼（IATA BCBP 國際標準）
  2. 電子機票收據的訂位系統範本（目前：Amadeus）
  3. 通用規則
- 讀不到時：改用貼上文字，或把檔案傳給 Claude。
- 第三方元件：pdf.js（Apache-2.0）、ZXing（Apache-2.0）、OurAirports 機場資料（Public Domain）。只在匯入機票時才下載。
