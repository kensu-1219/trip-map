/* 許願給 Claude：在 App 裡寫需求 → 直接開 GitHub issue（帶 claude 標籤）→ 自動流程修改上線。
 * 每支手機設定一次 GitHub 鑰匙（classic token，只勾 public_repo），只存在這支手機的 localStorage，
 * 不進行程資料、不進備份、不同步。沒有鑰匙時改開 GitHub 預填好的頁面。 */
(function () {
  'use strict';
  const REPO = 'kensu-1219/trip-map';
  const API = 'https://api.github.com';
  const KEY = 'tripmap.gh';
  const LABEL = 'claude';
  const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=public_repo&description=' + encodeURIComponent('旅遊地圖 許願');

  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } };
  const store = (v) => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch (e) { /* 私密模式 */ } };

  async function gh(path, opts) {
    const o = opts || {};
    const a = load();
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (o.body) headers['Content-Type'] = 'application/json';
    if (a && a.token && o.auth !== false) headers.Authorization = 'Bearer ' + a.token;
    const r = await fetch(API + path, { method: o.method || 'GET', headers, body: o.body ? JSON.stringify(o.body) : undefined });
    if (r.status === 204) return null;
    let j = null; try { j = await r.json(); } catch (e) { j = null; }
    if (!r.ok) {
      const e = new Error((j && j.message) || ('HTTP ' + r.status));
      e.status = r.status; throw e;
    }
    return j;
  }

  /** 驗證鑰匙：拿到帳號名、確認在允許名單 */
  async function verify(token) {
    const t = String(token || '').trim();
    if (!/^(ghp_|github_pat_|gho_)[A-Za-z0-9_]{20,}$/.test(t)) throw new Error('格式不對：應該是 ghp_ 開頭的一長串');
    const r = await fetch(API + '/user', { headers: { Authorization: 'Bearer ' + t, Accept: 'application/vnd.github+json' } });
    if (r.status === 401) throw new Error('GitHub 不認得這把鑰匙（可能複製不完整或已過期）');
    if (!r.ok) throw new Error('連不到 GitHub（' + r.status + '）');
    const u = await r.json();
    const allow = await allowList().catch(() => null);
    return { token: t, login: u.login, allowed: !allow || allow.map((x) => x.toLowerCase()).includes(String(u.login).toLowerCase()) };
  }
  async function allowList() {
    const j = await gh('/repos/' + REPO + '/contents/.github/claude-bot.json', { auth: false });
    const txt = decodeURIComponent(escape(atob(String(j.content || '').replace(/\s/g, ''))));
    return JSON.parse(txt).allow || [];
  }

  function body(what, extra, info) {
    return '### 想改什麼？\n\n' + what.trim() + '\n\n### 補充（選填）\n\n' + ((extra || '').trim() || '_No response_') + '\n\n<sub>從 App 送出 · ' + info + '</sub>';
  }
  async function create(title, what, extra, info) {
    return gh('/repos/' + REPO + '/issues', { method: 'POST', body: { title: '[需求] ' + title.trim(), body: body(what, extra, info), labels: [LABEL] } });
  }
  /** 沒有鑰匙：開 GitHub 預填好的表單（只差按 Submit） */
  function newIssueUrl(title, what, extra) {
    const q = new URLSearchParams({ template: 'claude-request.yml', title: '[需求] ' + title.trim(), what: what.trim(), extra: (extra || '').trim() });
    return 'https://github.com/' + REPO + '/issues/new?' + q.toString();
  }

  /** 最近的需求和狀態（看機器人最後一則留言） */
  const STATUS = [
    ['✅', 'done', '已上線'], ['⚠️', 'check', '要看一下'], ['❌', 'fail', '沒完成'],
    ['🤔', 'nochange', '沒有修改'], ['⏸️', 'paused', '本月額度用完'], ['🤖', 'working', '處理中'],
  ];
  async function list(n) {
    const issues = await gh('/repos/' + REPO + '/issues?labels=' + LABEL + '&state=all&sort=created&direction=desc&per_page=' + (n || 8));
    const out = [];
    let limited = false;
    for (const it of issues.filter((x) => !x.pull_request)) {
      let st = { key: 'queued', label: '排隊中', at: it.created_at, text: '' };
      // 省查詢次數：只看開著的、或 3 天內的需求的留言；已關閉的舊需求直接當已完成
      const recent = Date.now() - Date.parse(it.updated_at || it.created_at) < 3 * 86400e3;
      if (it.state === 'closed' && !recent) st = { key: 'done', label: '已上線', at: it.closed_at || it.created_at, text: '' };
      else if (it.comments && !limited) {
        try {
          const cs = await gh('/repos/' + REPO + '/issues/' + it.number + '/comments?per_page=30');
          for (let i = cs.length - 1; i >= 0; i--) {
            // 只信自動流程（github-actions[bot]）的留言，別人留「✅」不算
            if (!cs[i].user || cs[i].user.type !== 'Bot') continue;
            const b = String(cs[i].body || '');
            const hit = STATUS.find((s) => b.startsWith(s[0]));
            if (hit) { st = { key: hit[1], label: hit[2], at: cs[i].created_at, text: b.slice(hit[0].length).trim().split('\n')[0].slice(0, 120) }; break; }
          }
        } catch (e) { if (e.status === 403 || e.status === 429) limited = true; }
      }
      if (limited && st.key === 'queued' && it.comments) st = { key: 'unknown', label: '狀態未知', at: it.created_at, text: '' };
      out.push({ number: it.number, title: it.title.replace(/^\[需求\]\s*/, ''), url: it.html_url, by: it.user && it.user.login, created: it.created_at, state: it.state, st });
    }
    out.limited = limited;
    return out;
  }
  /** 補充說明再請 Claude 試一次：留言 → 拿掉標籤再加回去（流程看到標籤就重跑，會讀允許名單的人的留言） */
  async function retry(number, text) {
    if (text && text.trim()) await gh('/repos/' + REPO + '/issues/' + number + '/comments', { method: 'POST', body: { body: text.trim() } });
    try { await gh('/repos/' + REPO + '/issues/' + number + '/labels/' + LABEL, { method: 'DELETE' }); } catch (e) { if (e.status !== 404) throw e; }
    await gh('/repos/' + REPO + '/issues/' + number + '/labels', { method: 'POST', body: { labels: [LABEL] } });
    try { await gh('/repos/' + REPO + '/issues/' + number, { method: 'PATCH', body: { state: 'open' } }); } catch (e) { /* 沒權限關開就算了 */ }
  }

  window.TripWish = { REPO, TOKEN_URL, load, store, verify, create, newIssueUrl, list, retry };
})();
