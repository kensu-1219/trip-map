// 決定這次要不要處理：提需求的人、加標籤的人都要在允許名單上（或由 owner 加標籤核准），且本月花費未超過上限。
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { monthSpent } from './lib.mjs';

const cfg = JSON.parse(fs.readFileSync('.github/claude-bot.json', 'utf8'));
const allow = new Set((cfg.allow || []).map(s => s.toLowerCase()));
const author = (process.env.AUTHOR || '').toLowerCase(), actor = (process.env.ACTOR || '').toLowerCase();
const out = (k, v) => fs.appendFileSync(process.env.GITHUB_OUTPUT || '/dev/stdout', `${k}=${v}\n`);

let csv = '';
try { csv = execSync('git show origin/bot-screens:costs.csv', { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch {}
const spent = monthSpent(csv), cap = cfg.monthlyCapUsd || 30;
out('spent', spent.toFixed(2)); out('cap', cap);

// 作者不在名單時（例如朋友），由 owner 親手加標籤＝核准，照樣處理
const owner = (cfg.owner || '').toLowerCase();
const approved = (allow.has(author) && allow.has(actor)) || (owner && actor === owner);

if (!approved) { console.log(`略過：${author}/${actor} 不在允許名單`); out('ok', 'false'); }
else if (spent >= cap) { console.log('本月額度已用完'); out('ok', 'over'); }
else out('ok', 'true');
