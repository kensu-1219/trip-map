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

const APP = cfg.app || process.env.GITHUB_REPOSITORY;
const PROTECT = [...new Set(['.github/', 'scripts/bot/', ...(cfg.protect || [])])];
const TESTS = cfg.tests || [];
const AGENT_TEST = TESTS.find(t => t.agent);
const SH = cfg.shots;
const FIX_RULES = `
你在 GitHub Actions 裡，依照使用者的需求修改 ${APP}。沒有人能即時回答你的問題：需求不清楚時，採用最合理的解讀，並在最後的摘要裡說明你怎麼解讀。需求要的東西如果已經存在，就不要重做，在摘要裡說明在哪裡。
規則：
- 先讀 CLAUDE.md（有的話）和相關程式，再動手；改動盡量小、只做需求要的事。
${(cfg.rules || []).map(r => '- ' + r).join('\n')}
- 不要修改 ${PROTECT.join('、')}。
` + (AGENT_TEST ? `- 改完執行 ${AGENT_TEST.cmd} 確認通過（這是唯一能用的指令；看差異請直接讀檔）。其他測試由流程另外跑。\n` : '- 你不能執行指令；測試由流程另外跑。\n')
  + (SH ? `- 截圖：最後用 Write 寫 bot-out/shots.json，指定 1–3 個「看得到這次改動」的畫面，流程會拍改前／改後（手機與桌機）。格式：
  {"screens":[{"name":"畫面名稱","steps":[{"click":"CSS 選擇器"},{"scroll":"CSS 選擇器"}]}]}
  步驟只能用 {"click":"CSS 選擇器"}、{"scroll":"CSS 選擇器"}（捲到看得見）、{"wait":毫秒}。畫面從「${SH.start || '首頁'}」開始；選擇器請從程式裡找實際存在的。${SH.hint || ''}改動就在起始畫面時寫 {"screens":[{"name":"首頁","steps":[]}]}。
` : '')
  + `- 最後一則回覆：用 2–4 句繁體中文，向提需求的人（不懂程式）說明改了什麼、在哪裡看得到。不要提測試、檔名、程式碼或你沒做的事，流程會另外附上測試結果和截圖。`;

async function runAgent(prompt, opts) {
  let text = '', cost = 0, ok = false, sub = '';
  for await (const m of query({ prompt, options: opts })) {
    if (m.type === 'result') { cost = m.total_cost_usd || 0; ok = m.subtype === 'success' && !m.is_error; text = m.result || ''; sub = m.subtype; }
  }
  return { text, cost, ok, sub };
}

// 測試在拿掉 API 金鑰的環境裡跑，Claude 寫的程式讀不到金鑰
function runTests() {
  const env = { ...process.env }; delete env.ANTHROPIC_API_KEY;
  const res = [];
  for (const t of TESTS) {
    if (t.needsChrome && !(process.env.CHROME && fs.existsSync(process.env.CHROME))) { res.push({ name: t.name, ok: true, sum: '略過（沒有瀏覽器）', fails: '' }); continue; }
    // setsid：測試自己開的背景程式之後整組清掉，不會留到拿 GitHub 權杖的步驟
    const r = spawnSync('setsid', ['bash', '-c', `${t.cmd}\ns=$?; for p in $(pgrep -g $$); do [ "$p" != $$ ] && kill -9 "$p" 2>/dev/null; done; exit $s`], { encoding: 'utf8', env, timeout: (t.timeoutMin || 10) * 60e3, maxBuffer: 64 << 20 });
    const out = (r.stdout || '') + (r.stderr || ''), ok = r.status === 0;
    const np = out.match(/# pass (\d+)/), nf = out.match(/# fail (\d+)/), frac = out.match(/(\d+\/\d+ 通過)/);
    const sum = np ? `${np[1]} 通過、${nf ? nf[1] : 0} 失敗` : frac ? frac[1] : (ok ? '通過' : '失敗');
    const fl = t.failPrefix ? out.split('\n').filter(l => l.startsWith(t.failPrefix)).slice(0, 15).join('\n') : '';
    res.push({ name: t.name, ok, sum, fails: ok ? '' : (fl || out.slice(-1500)) });
  }
  return {
    ok: res.every(x => x.ok),
    line: res.map(x => `${x.name} ${x.sum}`).join('；') || '（沒有設定測試）',
    fails: res.filter(x => !x.ok).map(x => `${x.name}：\n${x.fails}`).join('\n'),
  };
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
      allowedTools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', ...(AGENT_TEST ? [`Bash(${AGENT_TEST.cmd})`] : [])],
      maxTurns: 80, maxBudgetUsd: cfg.maxUsdPerFix || 3,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: FIX_RULES },
    });
    result.cost += fix.cost;
    const diff = currentDiff();
    const touched = [...new Set([...diff.matchAll(/^diff --git a\/(\S+)/gm)].map(m => m[1]))];
    const forbidden = touched.filter(f => PROTECT.some(p => f === p || f.startsWith(p)));
    const R = { round, summary: fix.text.trim(), fixOk: fix.ok, fixStop: fix.sub, touched };
    result.rounds.push(R);
    if (!diff.trim()) { result.status = fix.ok ? 'nochange' : 'error'; result.note = fix.ok ? 'Claude 判斷不需要修改程式。' : `Claude 沒有完成（${fix.sub}）。`; break; }
    const key = process.env.ANTHROPIC_API_KEY || '';
    if (/sk-ant-/.test(diff) || (key && diff.includes(key))) { result.status = 'error'; result.note = '修改內容疑似含有 API 金鑰，已停止，不會發佈。'; break; }
    if (forbidden.length) { result.status = 'needs-human'; result.note = `改到了不允許自動修改的檔案：${forbidden.join('、')}`; break; }

    const tests = runTests(); R.tests = tests;
    const dataTouched = touched.filter(f => (cfg.dataFiles || []).includes(f));
    const reviewPrompt = `你是獨立的程式審查者，只看下面的資料，判斷這次修改能不能直接上線到 ${APP}。
<request>\n${request}\n</request>
<tests>\n${tests.line}\n${tests.fails}\n</tests>
<diff>\n${diff.slice(0, 120000)}\n</diff>
檢查：${['有沒有確實做到需求', '有沒有改壞其他功能或留下錯誤', '有沒有動到使用者已存資料的格式', ...(cfg.reviewChecks || [])].map((c, i) => `${i + 1}) ${c}`).join('；')}。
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
    if (tests.ok && j.verdict === 'approve') {
      if (!TESTS.length) { result.status = 'needs-human'; result.note = '審查通過，但這個專案沒有設定測試，請人確認後再合併'; break; }
      result.status = 'approved'; break;
    }
    feedback = [!tests.ok ? `測試沒過：\n${tests.fails}` : '', ...(j.problems || []).map(p => '- ' + p)].filter(Boolean).join('\n');
    result.status = 'needs-human'; result.note = tests.ok ? '審查沒有通過' : '測試沒有通過';
  }
} catch (e) {
  result.status = 'error'; result.note = String(e && e.message || e).slice(0, 500);
}
result.cost = Math.round(result.cost * 1000) / 1000;
fs.writeFileSync('bot-out/result.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify({ status: result.status, cost: result.cost, rounds: result.rounds.length }, null, 1));
