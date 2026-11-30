"""截圖給 PR 和通知用：python3 shots.py <網站資料夾> <輸出資料夾> [畫面清單.json]
畫面清單（由修改的 Claude 寫在 bot-out/shots.json）：
  {"screens":[{"name":"設定視窗","steps":[{"click":"#btnSettings"},{"scroll":"[data-mact=update]"}]}]}
  步驟只有 click、scroll（CSS 選擇器）、wait（毫秒，≤3000）；最多 3 個畫面、每個 8 步。
每個畫面都從頭開始：打開網站 → 跑 .github/claude-bot.json 的 shots.setup（waitFor/click/wait）→ 關掉 shots.dismiss 裡找得到的東西。
  沒有清單就只拍首頁。每個畫面輸出 <序號>_mobile.png、<序號>_desktop.png，並寫 meta.json。
外部服務全部攔下來：地圖圖磚畫成灰格子，其他（維基、路線、天氣…）一律回空，所以每次截圖都一樣、不花錢。"""
import os, sys, io, re, json, threading, functools, http.server
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

ROOT, OUT = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
os.makedirs(OUT, exist_ok=True)
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

def load_plan(path):
    home = [{'name': '首頁', 'steps': []}]
    try:
        raw = json.load(open(path, encoding='utf-8')) if path and os.path.exists(path) else {}
        out = []
        for sc in (raw.get('screens') or [])[:3]:
            steps = []
            for st in (sc.get('steps') or [])[:8]:
                if not isinstance(st, dict) or len(st) != 1: continue
                k, v = next(iter(st.items()))
                if k in ('click', 'scroll') and isinstance(v, str) and 0 < len(v) <= 200: steps.append((k, v))
                elif k == 'wait' and isinstance(v, (int, float)): steps.append((k, min(max(int(v), 0), 3000)))
            out.append({'name': str(sc.get('name') or f'畫面 {len(out) + 1}')[:30], 'steps': steps})
        return out or home
    except Exception as e:
        print('畫面清單讀不到，只拍首頁：', e); return home
try: CFG = (json.load(open('.github/claude-bot.json', encoding='utf-8')).get('shots') or {})
except Exception: CFG = {}
SETUP, DISMISS = CFG.get('setup') or [], CFG.get('dismiss') or []
PLAN = load_plan(sys.argv[3] if len(sys.argv) > 3 else '')
META = [{'name': sc['name'], 'missing': False} for sc in PLAN]

class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Q, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{srv.server_port}/'

def tile():
    im = Image.new('RGB', (256, 256), (238, 240, 233)); d = ImageDraw.Draw(im)
    for i in range(0, 256, 64):
        d.line([(i, 0), (i, 256)], fill=(222, 225, 216)); d.line([(0, i), (256, i)], fill=(222, 225, 216))
    b = io.BytesIO(); im.save(b, 'PNG'); return b.getvalue()
TILE = tile()

def handle(route):
    u = route.request.url
    if u.startswith(BASE): return route.continue_()
    if re.search(r'tile|cartocdn|basemaps|/\d+/\d+/\d+\.(png|pbf)', u): return route.fulfill(status=200, content_type='image/png', body=TILE)
    return route.fulfill(status=404, body='')

IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    for name, kw in [('mobile', dict(viewport={'width': 393, 'height': 852}, device_scale_factor=2, is_mobile=True, has_touch=True, user_agent=IPHONE_UA)),
                     ('desktop', dict(viewport={'width': 1366, 'height': 800}, device_scale_factor=1))]:
        for i, sc in enumerate(PLAN):
            ctx = br.new_context(locale='zh-TW', **kw); ctx.route('**/*', handle)   # 每個畫面重新開始（範例行程存在 localStorage）
            pg = ctx.new_page()
            try:
                pg.goto(BASE); pg.wait_for_load_state('load')
                for st in SETUP:
                    if 'waitFor' in st: pg.wait_for_selector(st['waitFor'], timeout=15000)
                    elif 'click' in st: pg.click(st['click'], timeout=10000)
                    elif 'wait' in st: pg.wait_for_timeout(min(int(st['wait']), 10000))
                for sel in DISMISS:
                    if pg.locator(sel).count(): pg.locator(sel).first.click()
                for k, v in sc['steps']:
                    try:
                        if k == 'wait': pg.wait_for_timeout(v); continue
                        loc = pg.locator(v).first
                        loc.wait_for(state='attached', timeout=3000)
                        if k == 'scroll': loc.scroll_into_view_if_needed(timeout=3000)
                        else: loc.click(timeout=3000); pg.wait_for_timeout(600)
                    except Exception:
                        META[i]['missing'] = True   # 這個版本沒有這個元素（常見於「改前」）
                pg.wait_for_timeout(400)
                pg.screenshot(path=os.path.join(OUT, f'{i}_{name}.png'))
            except Exception as e:
                print('截圖失敗', name, sc['name'], e)
            ctx.close()
    br.close()
json.dump(META, open(os.path.join(OUT, 'meta.json'), 'w', encoding='utf-8'), ensure_ascii=False)
srv.shutdown()
print('screenshots →', OUT)
