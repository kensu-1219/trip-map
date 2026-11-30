// 本機測試用：BOT_MOCK=1 時取代 Claude，不呼叫 API、不花錢。
import fs from 'node:fs';
export async function* query({ prompt }) {
  if (prompt.includes('程式審查者') || prompt.includes('<diff>')) {
    const verdict = process.env.BOT_MOCK_REVIEW || 'approve';
    yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.04,
      result: `看過了。\n{"verdict":"${verdict}","problems":${verdict === 'approve' ? '[]' : '["按鈕在手機上還是太小"]'},"dataRisk":false,"note":"改動單純，可以上線。"}` };
    return;
  }
  const f = 'css/' + fs.readdirSync('css').find(n => n.endsWith('.css'));
  fs.appendFileSync(f, `\n/* mock change ${Date.now()} */\n`);
  yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.31, result: '（模擬）已把樣式檔加上一行註解，用來測試流程。' };
}
