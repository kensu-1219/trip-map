#!/usr/bin/env bash
# 讀 bot-out/result.json：開 PR、貼截圖、記帳，通過就合併並觸發 GitHub Pages；沒通過就通知人來看。
set -uo pipefail
REPO="$GITHUB_REPOSITORY"; OWNER_LOGIN=$(jq -r .owner .github/claude-bot.json)
R=bot-out/result.json
[ -f "$R" ] || { gh issue comment "$N" --repo "$REPO" --body "❌ 流程中斷，沒有產生結果，請到 Actions 看紀錄。@$OWNER_LOGIN"; exit 1; }
STATUS=$(jq -r .status $R); COST=$(jq -r .cost $R); NOTE=$(jq -r '.note // ""' $R)
SUMMARY=$(jq -r '.rounds[-1].summary // ""' $R)
MONTH=$(TZ=Asia/Taipei date +%Y-%m)
RUN_URL="$GITHUB_SERVER_URL/$REPO/actions/runs/$GITHUB_RUN_ID"
PUSH_URL="${BOT_PUSH_URL:-https://x-access-token:${GH_TOKEN}@github.com/${REPO}.git}"
git config core.hooksPath /dev/null; git config user.name "claude-bot"; git config user.email "claude-bot@users.noreply.github.com"

# ---- 記帳＋截圖放到 bot-screens 分支（不影響網站）----
SHOTS_DIR="$(mktemp -d)/screens"
if git ls-remote --exit-code --heads "$PUSH_URL" bot-screens >/dev/null 2>&1; then
  git fetch -q "$PUSH_URL" bot-screens:refs/remotes/origin/bot-screens
  git worktree add -f "$SHOTS_DIR" origin/bot-screens -B bot-screens >/dev/null
else
  git worktree add -f --detach "$SHOTS_DIR" >/dev/null; (cd "$SHOTS_DIR" && git checkout -q --orphan bot-screens && git rm -rqf . && echo "# Claude 自動流程的截圖與花費紀錄（不是網站內容）" > README.md)
fi
[ -f "$SHOTS_DIR"/costs.csv ] || echo "month,issue,user,usd,status" > "$SHOTS_DIR"/costs.csv
echo "$MONTH,$N,$AUTHOR,$COST,$STATUS" >> "$SHOTS_DIR"/costs.csv
mkdir -p "$SHOTS_DIR/issue-$N"
for w in before after; do
  for f in bot-out/$w/*.png; do [ -f "$f" ] && cp "$f" "$SHOTS_DIR/issue-$N/${w}_$(basename "$f")"; done
done
(cd "$SHOTS_DIR" && git add -A && git commit -qm "issue #$N ($STATUS, US\$$COST)" && git push -q "$PUSH_URL" bot-screens) || echo "截圖分支更新失敗"
SPENT=$(awk -F, -v m="$MONTH" 'NR>1 && $1==m {s+=$4} END {printf "%.2f", s}' "$SHOTS_DIR"/costs.csv)
CAP=$(jq -r .monthlyCapUsd .github/claude-bot.json)
RAW="https://raw.githubusercontent.com/$REPO/bot-screens/issue-$N"
# 截圖表格：每個畫面一列手機、一列桌機；改前沒有那個畫面時註明
SHOTS="| 畫面 | 改前 | 改後 |
|---|---|---|"
if [ -f bot-out/after/meta.json ]; then
  CNT=$(jq length bot-out/after/meta.json)
  for ((i=0; i<CNT; i++)); do
    NAME=$(jq -r ".[$i].name" bot-out/after/meta.json)
    MISS=$(jq -r ".[$i].missing // false" bot-out/before/meta.json 2>/dev/null || echo false)
    NOTE=""; [ "$MISS" = "true" ] && NOTE="<br>（改前沒有這個畫面）"
    SHOTS="$SHOTS
| $NAME · 手機 | <img src=\"$RAW/before_${i}_mobile.png\" width=\"220\">$NOTE | <img src=\"$RAW/after_${i}_mobile.png\" width=\"220\"> |
| $NAME · 桌機 | <img src=\"$RAW/before_${i}_desktop.png\" width=\"340\"> | <img src=\"$RAW/after_${i}_desktop.png\" width=\"340\"> |"
  done
else
  SHOTS="（這次沒有截圖）"
fi
MENTION="@$AUTHOR"; [ "${AUTHOR,,}" != "${OWNER_LOGIN,,}" ] && MENTION="@$AUTHOR @$OWNER_LOGIN"
COSTLINE="本次花費約 US\$$COST；本月 US\$$SPENT / $CAP。"

if [ "$STATUS" = "nochange" ] || [ "$STATUS" = "error" ]; then
  gh issue comment "$N" --repo "$REPO" --body "$( [ "$STATUS" = nochange ] && echo "🤔 沒有修改程式。" || echo "❌ 沒有完成。" ) $NOTE

$SUMMARY

$COSTLINE 紀錄：$RUN_URL
$MENTION"
  exit 0
fi

# ---- 建分支、開 PR ----
BR="claude/issue-$N-$GITHUB_RUN_ID"
git checkout -q -b "$BR"
git add -A -- . ':!bot-out'
TITLE=$(gh issue view "$N" --repo "$REPO" --json title -q .title)
git commit -qm "Claude：#$N $TITLE" || { echo "沒有東西可提交"; exit 1; }
git push -q "$PUSH_URL" "$BR"

ROUNDS=$(jq -r '.rounds | length' $R)
TESTS=$(jq -r '.rounds[-1].tests.line // "（沒有跑測試）"' $R)
REVIEW=$(jq -r '.rounds[-1].review | "審查：\(.verdict)。\(.note // "")\n" + ((.problems // []) | map("- " + .) | join("\n"))' $R)
DATAWARN=""
if [ "$(jq -r '.dataRisk // false' $R)" = "true" ]; then DATAWARN="
> ⚠️ **這次動到資料相關程式**（$(jq -r '(.dataFiles // []) | join("、")' $R)）。已存的資料如果出問題，按 Revert 只能還原程式，雲端資料需要另外處理。"; fi

BODY="提需求：#$N（@$AUTHOR）

**改了什麼**
$SUMMARY
$DATAWARN

$SHOTS

**檢查**：$TESTS（$ROUNDS 輪）
$REVIEW

$COSTLINE [流程紀錄]($RUN_URL)

Closes #$N"
PR_URL=$(gh pr create --repo "$REPO" --base "${BASE:-main}" --head "$BR" --title "Claude：$TITLE" --body "$BODY")
echo "PR: $PR_URL"
if [ -z "$PR_URL" ]; then
  gh issue comment "$N" --repo "$REPO" --body "❌ 改好了但開不了 PR（請確認 Settings → Actions → General 勾選 Allow GitHub Actions to create and approve pull requests）。分支：$BR，紀錄：$RUN_URL
$MENTION"; exit 1
fi

AUTO=$(jq -r .autoMerge .github/claude-bot.json)
if [ "$STATUS" = "approved" ] && [ "$AUTO" = "true" ]; then
  if gh pr merge "$PR_URL" --repo "$REPO" --squash --delete-branch; then
    [ "$(jq -r '.deployPages // false' .github/claude-bot.json)" = "true" ] && { gh api -X POST "repos/$REPO/pages/builds" >/dev/null 2>&1 || true; }
    gh issue close "$N" --repo "$REPO" --reason completed >/dev/null 2>&1 || true
    gh issue comment "$N" --repo "$REPO" --body "✅ 已上線（$(jq -r '.liveNote // "網站約 1–2 分鐘後更新"' .github/claude-bot.json)）。

$SUMMARY
$DATAWARN

$SHOTS

**檢查**：$TESTS（$ROUNDS 輪）

不滿意的話：打開 $PR_URL → 按「Revert」→ 再按「Merge」就會還原。
$COSTLINE
$MENTION"
    exit 0
  fi
  NOTE="自動合併失敗（可能和其他改動衝突）"
fi

gh issue comment "$N" --repo "$REPO" --body "⚠️ 需要你看一下：$NOTE

$SUMMARY

$REVIEW
$DATAWARN

$SHOTS

改好的版本在 $PR_URL ，沒問題就按「Merge」，不要就按「Close」。也可以在這裡留言補充，再把 \`claude\` 標籤拿掉重新加上，Claude 會重做一次。
$COSTLINE
$MENTION"
