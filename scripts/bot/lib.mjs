// 共用小工具
export function taipeiMonth(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit' }).format(d).slice(0, 7);
}
// costs.csv：month,issue,user,usd,status
export function monthSpent(csv, month = taipeiMonth()) {
  return String(csv || '').split('\n').slice(1).map(l => l.split(','))
    .filter(c => c[0] === month).reduce((s, c) => s + (parseFloat(c[3]) || 0), 0);
}
// 從 Claude 的回覆裡抓最後一個 JSON 物件
export function lastJson(text) {
  const s = String(text || '');
  for (let end = s.lastIndexOf('}'); end >= 0; end = s.lastIndexOf('}', end - 1)) {
    for (let st = s.lastIndexOf('{', end); st >= 0; st = s.lastIndexOf('{', st - 1)) {
      try { return JSON.parse(s.slice(st, end + 1)); } catch {}
    }
  }
  return null;
}
