#!/usr/bin/env bash
# 把 Claude 自動改需求流程（claude-bot-kit）裝進另一個 repo，正本就是 trip-map 現在用的這份。
# 用法（在 trip-map 裡）：bash scripts/bot/kit/install.sh <新 repo 資料夾>
# 已有 .github/claude-bot.json 時不覆蓋設定與 Issue 表單，只更新流程程式，所以也能拿來升級。
set -euo pipefail
KIT="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$KIT/../../.." && pwd)"
DST="$(cd "${1:?用法：bash scripts/bot/kit/install.sh <repo 資料夾>}" && pwd)"
[ -d "$DST/.git" ] || { echo "❌ $DST 不是 git repo"; exit 1; }
[ "$SRC" != "$DST" ] || { echo "❌ 不能裝到自己身上"; exit 1; }
mkdir -p "$DST/.github/workflows" "$DST/.github/ISSUE_TEMPLATE" "$DST/scripts/bot"
W="$DST/.github/workflows/claude-bot.yml"
if [ -f "$W" ] && ! cmp -s "$SRC/.github/workflows/claude-bot.yml" "$W"; then cp "$W" "$W.bak"; echo "⚠️ 舊的 workflow 不同，已備份成 claude-bot.yml.bak"; fi
cp "$SRC/.github/workflows/claude-bot.yml" "$W"
for f in gate.mjs lib.mjs run.mjs mock.mjs shots.py publish.sh package.json package-lock.json README.md; do cp "$SRC/scripts/bot/$f" "$DST/scripts/bot/"; done
[ -f "$DST/.github/ISSUE_TEMPLATE/claude-request.yml" ] || cp "$KIT/claude-request.yml" "$DST/.github/ISSUE_TEMPLATE/"
[ -f "$DST/.github/ISSUE_TEMPLATE/config.yml" ] || printf 'blank_issues_enabled: true\n' > "$DST/.github/ISSUE_TEMPLATE/config.yml"
if [ -f "$DST/.github/claude-bot.json" ]; then echo "保留既有設定 .github/claude-bot.json"
else cp "$KIT/claude-bot.template.json" "$DST/.github/claude-bot.json"; echo "⚠️ 請編輯 .github/claude-bot.json 裡【】的欄位"; fi
G="$DST/.gitignore"; [ -s "$G" ] && [ -n "$(tail -c1 "$G")" ] && echo >> "$G"
for l in scripts/bot/node_modules/ bot-out/; do grep -qxF "$l" "$G" 2>/dev/null || echo "$l" >> "$G"; done
echo "提醒：測試會產生輸出檔的話，把那些資料夾也加進 .gitignore。"
echo "✅ 已安裝。接著：改設定 → 寫 CLAUDE.md → commit、push → 照 scripts/bot/kit/README.md 做 GitHub 端一次性設定"
