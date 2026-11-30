# claude-bot-kit（正本在 kensu-1219/trip-map 的 scripts/bot）— 讓 Claude 依 GitHub Issue 自動改你的工具

在 GitHub 上寫一個需求（Issue），Claude 會自動修改 → 跑測試 → 另一個 Claude 審查 → 通過就上線，並在 Issue 留言附改前／改後截圖與花費。花的是 Anthropic API 額度（例如 Max 方案每月附的 API credits），不是聊天額度。

第一個使用者：trip-map（實測 6 個需求，一次 US$0.03–0.08）。

## 適合 / 不適合

- ✅ 放在 GitHub 上的工具：網頁、PWA、腳本都行（網頁才有截圖）。
- ✅ 幾個人一起用：名單上的人都能提需求。
- ❌ claude.ai 上的 artifact（不在 GitHub）。
- ❌ 只能離線、或要在特定電腦上才能測的工具（例如接機台的程式）：流程跑在 GitHub 的雲端機器上。

## 裝到新工具（約 10 分鐘）

最簡單的方式：在 Claude 的對話裡說「把 claude-bot-kit 裝到 <repo>」，Claude 會做完 1–4，你只要做「GitHub 端一次性設定」。

自己裝：

1. `bash scripts/bot/kit/install.sh <新 repo 資料夾>`（在 trip-map 裡執行）（已裝過的 repo 執行同一行就是升級，設定檔不會被覆蓋）。
2. 編輯 `.github/claude-bot.json`：
   - `app`：一句話描述工具。
   - `allow`：可以提需求的 GitHub 使用者名稱（只要名稱，不要密碼）。
   - `rules`：這個工具的規則（介面語言、版本號放哪裡、CHANGELOG…）。
   - `tests`：測試指令；沒有測試就留空，但建議至少有一個。
   - `shots`：網頁的截圖設定；不是網頁就刪掉這欄。
   - 全部欄位見 `scripts/bot/README.md`。
3. 在 repo 根目錄寫 `CLAUDE.md`：檔案結構、資料存在哪、不能動的東西。Claude 每次都會先讀它。
4. commit、push。

## GitHub 端一次性設定（每個 repo 做一次）

1. **API 金鑰**：console.anthropic.com → 建一個 workspace（例如 `<工具名>-bot`），在 Limits 設每月上限 → API Keys 建金鑰（用途選 Somewhere else，Scope 選這個 workspace，到期選最長）。
   - 同一把金鑰可以給多個 repo 用，但分開比較好管花費。
2. **存金鑰**：repo → Settings → Secrets and variables → Actions → New repository secret，Name `ANTHROPIC_API_KEY`。
3. **權限**：`https://github.com/<帳號>/<repo>/settings/actions` 拉到最底 Workflow permissions → Read and write ＋ 勾 Allow GitHub Actions to create and approve pull requests → Save。
4. **標籤**：Issues → Labels → New label，名稱 `claude`。
5. **協作者**：Settings → Collaborators 邀請其他提需求的人（才能重新觸發、按 Merge）。
6. 網頁工具：Settings → Pages 設定從 main 分支部署。

## 怎麼用

- Issues → New issue → 「🤖 請 Claude 修改」→ 寫「現在哪裡不好、希望變怎樣」，不要指定做法。
- 補充或重做：在 Issue 留言，再把 `claude` 標籤拿掉重加。
- 不滿意：打開那次的 PR → Revert → Merge。
- Issue 是公開的（公開 repo），不要寫私人資料。

## 已知限制

- 需求本身寫錯時，測試和審查擋不住（它們檢查「有沒有照需求做」）。上線後實際打開看一下。
- 截圖從固定的起始畫面開始，只在特定資料下才出現的畫面拍不到。
- 同時排很多需求時，中間的可能被 GitHub 略過（沒出現「🤖 收到」），重加標籤即可。

## 本機測試（不花錢）

`BOT_MOCK=1` 會用假的 Claude，見 `scripts/bot/README.md`。
