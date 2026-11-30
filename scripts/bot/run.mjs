// Claude 依 Issue 修改 → 跑測試 → 另一個 Claude 審查 → 不通過就帶著意見再改（最多 maxRounds 輪）
// 結果寫到 bot-out/result.json，由 publish.sh 開 PR／合併／回報。
// 這一步只拿得到 ANTHROPIC_API_KEY，拿不到 GitHub 權杖。
import fs from 'node:fs';
import { execSync, spawnSync } from 'node:child_process';
import { lastJson } from './lib.mjs';

const MOCK = process.env.BOT_MOCK === '1';
const { query } = MOCK ? await import('./mock.mjs') : await import('@anthropic-ai/claude-agent-sdk');
const cfg = JSON.parse(fs.readFileSync('.github/claude-bot.json', 'utf8'));
const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const issue = ev.issue;
fs.mkdirSync('bot-out', { recursive: true });

const GIT = 'git -c core.fsmonitor=false -c core.hooksPath=/dev/null';
const sh = (cmd) => { try { return execSync(cmd, { encoding: 'utf8', maxBuffer: 64 << 20 }); } catch (e) { return (e.stdout || '') + (e.stderr || ''); } };
const extra = fs.existsSync('bot-out/comments.txt') ? fs.readFileSync('bot-out/comments.txt', 'utf8').trim() : '';
const request = (`#${issue.number} ${issue.title}\n\n${issue.body || ''}` + (extra ? `\n\n後來的補充留言：\n${extra}` : '')).slice(0, 12000);

const FIX_RULES = `
你在 GitHub Actions 裡，依照使用者的需求修改 trip-map（旅遊地圖 PWA）。沒有人能即時回答你的問題：需求不清楚時，採用最合理的解讀，並在最後的摘要裡說明你怎麼解讀。
規則：
- 先讀 CLAUDE.md 和相關程式，再動手；改動盡量小、只做需求要的事。
- 介面文字用繁體中文，風格和現有畫面一致；手機（約 393px 寬）一定要能用。
- 不要修改 .github/、scripts/bot/、tests/fixtures/。
- 版本號：js/app.js 的 VERSION 和 sw.js 的 VERSION 一起加一（小改加第三位，新功能加第二位），並在 CHANGELOG.md 最上面寫一段這次的更新（繁體中文、條列）。
- 改完執行 node --test tests/core.test.js 確認通過（這是唯一能用的指令；看差異請直接讀檔）（端對端測試會由流程另外跑）。
- 截圖：最後用 Write 寫 bot-out/shots.json，指定 1–3 個「看得到這次改動」的畫面，流程會用範例行程拍改前／改後（手機與桌機）。格式：
  {"screens":[{"name":"設定視窗","steps":[{"click":"#btnSettings"},{"scroll":"[data-mact=update]"}]}]}
  步驟只能用 {"tab":"plan|places|list|add"}（切分頁）、{"click":"CSS 選擇器"}、{"scroll":"CSS 選擇器"}（捲到看得見）、{"wait":毫秒}。畫面從「載入範例行程後的首頁」開始；選擇器請從程式裡找實際存在的 id、data-act、data-mact。改動就在首頁時寫 {"screens":[{"name":"首頁","steps":[]}]}。
- 最後一則回覆：用 2–4 句繁體中文，向提需求的人（不懂程式）說明改了什麼、在 App 哪裡看得到。不要提測試、檔名、程式碼或你沒做的事，流程會另外附上測試結果和截圖。`;

async function runAgent(prompt, opts) {
  let text = '', cost = 0, ok = false, sub = '';
  for await (const m of query({ prompt, options: opts })) {
    if (m.type === 'result') { cost = m.total_cost_usd || 0; ok = m.subtype === 'success' && !m.is_error; text = m.result || ''; sub = m.subtype; }
  }
  return { text, cost, ok, sub };
}

function runTests() {
  // 測試在拿掉 API 金鑰的環境裡跑，Claude 寫的程式讀不到金鑰
  const env = { ...process.env }; delete env.ANTHROPIC_API_KEY;
  const unit = spawnSync('node', ['--test', 'tests/core.test.js'], { encoding: 'utf8', env });
  const unitOut = (unit.stdout || '') + (unit.stderr || '');
  const pass = (unitOut.match(/# pass (\d+)/) || [])[1], fail = (unitOut.match(/# fail (\d+)/) || [])[1];
  let e2eOk = true, e2eSum = '（略過：沒有瀏覽器）', e2eFails = '';
  if (process.env.CHROME && fs.existsSync(process.env.CHROME)) {
    const e = spawnSync('python3', ['tests/e2e.py'], { encoding: 'utf8', timeout: 15 * 60e3, env });
    const out = (e.stdout || '') + (e.stderr || '');
    e2eOk = e.status === 0;
    e2eSum = (out.match(/\n(\d+\/\d+ 通過)/) || [])[1] || (e2eOk ? '通過' : '失敗（沒有跑完）');
    e2eFails = out.split('\n').filter(l => l.startsWith('❌')).slice(0, 15).join('\n') || (e2eOk ? '' : out.slice(-1500));
  }
  const unitOk = unit.status === 0;
  return { ok: unitOk && e2eOk, unit: `${pass || 0} 通過、${fail || 0} 失敗`, unitTail: unitOk ? '' : unitOut.slice(-1500), e2e: e2eSum, e2eFails };
}

function currentDiff() {
  sh(`${GIT} add -N .`);
  return sh(`${GIT} diff -- . ":(exclude)bot-out" ":(exclude)scripts/bot/node_modules"`);
}

const result = { issue: issue.number, author: issue.user.login, rounds: [], cost: 0, status: 'error' };
let feedback = '';
try {
  const spentBefore = Number(process.env.SPENT || 0), cap = Number(process.env.CAP || cfg.monthlyCapUsd || 30);
  const perRound = (cfg.maxUsdPerFix || 3) + (cfg.maxUsdPerReview || 0.5);
  for (let round = 1; round <= (cfg.maxRounds || 2); round++) {
    if (round > 1 && spentBefore + result.cost + perRound > cap) { result.note = '本月額度不夠再改一輪，交給人看'; break; }
    const prompt = round === 1
      ? `使用者的需求：\n<request>\n${request}\n</request>`
      : `你上一輪的修改還有問題，請在目前的工作目錄上繼續修正（不要重來）。\n\n原本的需求：\n<request>\n${request}\n</request>\n\n要處理的問題：\n${feedback}`;
    const fix = await runAgent(prompt, {
      cwd: process.cwd(), model: cfg.model, permissionMode: 'dontAsk', settingSources: ['project'],
      allowedTools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(node --test tests/core.test.js)'],
      maxTurns: 80, maxBudgetUsd: cfg.maxUsdPerFix || 3,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: FIX_RULES },
    });
    result.cost += fix.cost;
    const diff = currentDiff();
    const touched = [...new Set([...diff.matchAll(/^diff --git a\/(\S+)/gm)].map(m => m[1]))];
    const forbidden = touched.filter(f => f.startsWith('.github/') || f.startsWith('scripts/bot/') || f.startsWith('tests/fixtures/'));
    const R = { round, summary: fix.text.trim(), fixOk: fix.ok, fixStop: fix.sub, touched };
    result.rounds.push(R);
    if (!diff.trim()) { result.status = fix.ok ? 'nochange' : 'error'; result.note = fix.ok ? 'Claude 判斷不需要修改程式。' : `Claude 沒有完成（${fix.sub}）。`; break; }
    const key = process.env.ANTHROPIC_API_KEY || '';
    if (/sk-ant-/.test(diff) || (key && diff.includes(key))) { result.status = 'error'; result.note = '修改內容疑似含有 API 金鑰，已停止，不會發佈。'; break; }
    if (forbidden.length) { result.status = 'needs-human'; result.note = `改到了不允許自動修改的檔案：${forbidden.join('、')}`; break; }

    const tests = runTests(); R.tests = tests;
    const dataTouched = touched.filter(f => (cfg.dataFiles || []).includes(f));
    const reviewPrompt = `你是獨立的程式審查者，只看下面的資料，判斷這次修改能不能直接上線到 trip-map（旅遊地圖 PWA，使用者在手機上用）。
<request>\n${request}\n</request>
<tests>\n單元測試：${tests.unit}\n端對端測試：${tests.e2e}\n${tests.e2eFails}\n${tests.unitTail}\n</tests>
<diff>\n${diff.slice(0, 120000)}\n</diff>
檢查：1) 有沒有確實做到需求；2) 有沒有改壞其他功能或留下錯誤；3) 手機版面、繁體中文文字是否合理；4) 有沒有動到儲存或同步資料的格式（會影響已存的行程）；5) 版本號與 CHANGELOG 是否更新。
小問題（措辭、風格偏好）不要擋。只有真的會出錯、沒做到需求、或可能弄壞使用者資料時才退回。
最後輸出一行 JSON：{"verdict":"approve"或"changes","problems":["要修的具體問題"],"dataRisk":true/false,"note":"給使用者看的一句話（繁體中文）"}`;
    const rv = await runAgent(reviewPrompt, {
      cwd: process.cwd(), model: cfg.reviewModel || cfg.model, permissionMode: 'dontAsk', tools: [], allowedTools: [], maxTurns: 1,
      maxBudgetUsd: cfg.maxUsdPerReview || 0.5, settingSources: [],
      systemPrompt: '你是嚴謹的程式審查者。只根據使用者提供的需求、測試結果和 diff 判斷，最後輸出指定格式的 JSON。',
    });
    result.cost += rv.cost;
    const j = lastJson(rv.text) || { verdict: 'changes', problems: ['審查結果讀不到，交給人看'], dataRisk: false, note: '' };
    R.review = j; result.dataRisk = !!(j.dataRisk || dataTouched.length); result.dataFiles = dataTouched;
    if (tests.ok && j.verdict === 'approve') { result.status = 'approved'; break; }
    feedback = [!tests.ok ? `測試沒過：\n${tests.e2eFails || ''}\n${tests.unitTail || ''}` : '', ...(j.problems || []).map(p => '- ' + p)].filter(Boolean).join('\n');
    result.status = 'needs-human'; result.note = tests.ok ? '審查沒有通過' : '測試沒有通過';
  }
} catch (e) {
  result.status = 'error'; result.note = String(e && e.message || e).slice(0, 500);
}
result.cost = Math.round(result.cost * 1000) / 1000;
fs.writeFileSync('bot-out/result.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify({ status: result.status, cost: result.cost, rounds: result.rounds.length }, null, 1));
