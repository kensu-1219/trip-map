# Claude 自動改需求流程（claude-bot-kit）

Issue 加上 `claude` 標籤 → 檢查名單與額度 → Claude 修改 → 跑測試 → 另一個 Claude 審查 → 通過就合併上線，留言附改前／改後截圖與花費；沒通過就開 PR 等人決定。

這個資料夾和 `.github/workflows/claude-bot.yml` 是通用程式，**專案相關的設定全部在 `.github/claude-bot.json`**。

## 檔案

| 檔案 | 作用 |
|---|---|
| `gate.mjs` | 檢查提需求的人、加標籤的人都在 `allow` 名單（不在名單的人提的需求，由 `owner` 親手加標籤即核准），以及本月花費 |
| `run.mjs` | Claude 修改 → 跑 `tests` → 審查，最多 `maxRounds` 輪；結果寫 `bot-out/result.json` |
| `shots.py` | 依 Claude 指定的畫面拍改前／改後（手機 393px、桌機 1366px） |
| `publish.sh` | 記帳、存截圖到 `bot-screens` 分支、開 PR、合併、留言 |
| `mock.mjs` | `BOT_MOCK=1` 時取代 Claude，本機測試不花錢 |

## 設定欄位（.github/claude-bot.json）

| 欄位 | 說明 |
|---|---|
| `app` | 一句話描述這個工具，寫進給 Claude 的指示 |
| `allow` | 可以直接提需求的 GitHub 使用者名稱（其他人的 issue 要 `owner` 看過後加標籤才會處理；他們後續留言不會被讀） |
| `owner` | 出問題時要通知的人 |
| `label` | 觸發標籤；workflow 裡寫死 `claude`，要改的話兩邊一起改 |
| `model` / `reviewModel` | 修改／審查用的模型 |
| `maxRounds` | 最多改幾輪（審查不過會帶意見再改） |
| `maxUsdPerFix` / `maxUsdPerReview` | 每輪修改／審查的花費上限（美元） |
| `monthlyCapUsd` | 每月上限，開始前與每輪前檢查；硬上限請在 Anthropic Console 設 |
| `autoMerge` | 通過後自動合併 |
| `deployPages` | 合併後要求 GitHub Pages 重新部署（Pages 用「從分支部署」時才需要） |
| `liveNote` | 上線留言括號裡的說明 |
| `protect` | Claude 不能改的路徑（`.github/`、`scripts/bot/` 一定包含）；改到就轉人工，流程結束前也會還原並刪掉新增的檔案 |
| `dataFiles` | 動到就在留言加「資料相關」警告 |
| `rules` | 專案規則（介面語言、版本號、CHANGELOG…），逐條給 Claude |
| `reviewChecks` | 審查時額外要檢查的項目 |
| `tests` | 依序執行的測試（**沒有測試時，審查通過也不會自動合併**）：`name`、`cmd`、`agent`（Claude 自己也能跑這個，只能一個）、`needsChrome`、`timeoutMin`、`failPrefix`（失敗行開頭，用來摘錄） |
| `shots` | 截圖設定；不是網頁就刪掉這欄。`site` 網站根目錄、`setup` 每個畫面開始前的步驟（`waitFor`/`click`/`wait`）、`dismiss` 要關掉的提示、`start` 起始畫面名稱、`hint` 給 Claude 的選擇器提示 |

## 安全設計

- Claude 那一步只有 API 金鑰、沒有 GitHub 權杖；測試在拿掉金鑰的環境跑；修改內容出現金鑰就停止。
- 流程程式先複製到工作區外面執行，結束前還原 `.github`、`scripts/bot`、`protect`、`.git/config`，並停用 git hooks。
- 測試在獨立的程序群組跑，結束後清掉它留下的背景程式；開 PR 的步驟不讀家目錄的 git／gh 設定。
- 只收允許名單的人的需求與補充留言。

## 本機模擬

```bash
BOT_MOCK=1 GITHUB_EVENT_PATH=event.json node scripts/bot/run.mjs   # 不花錢
```
