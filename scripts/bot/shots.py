"""截兩張圖（手機、桌機）給 PR 和通知用：python3 shots.py <網站資料夾> <輸出資料夾>
外部服務全部攔下來：地圖圖磚畫成灰格子，其他（維基、路線、天氣…）一律回空，所以每次截圖都一樣、不花錢。"""
import os, sys, io, re, threading, functools, http.server
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

ROOT, OUT = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
os.makedirs(OUT, exist_ok=True)
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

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
        ctx = br.new_context(locale='zh-TW', **kw); ctx.route('**/*', handle)
        pg = ctx.new_page()
        try:
            pg.goto(BASE); pg.wait_for_selector('.welcome', timeout=15000)
            pg.click('[data-act=sample]'); pg.wait_for_timeout(2500)
            for sel in ['.banner [data-act=close]', '.banner .x']:
                if pg.locator(sel).count(): pg.locator(sel).first.click()
            pg.screenshot(path=os.path.join(OUT, f'{name}.png'))
        except Exception as e:
            print('截圖失敗', name, e)
        ctx.close()
    br.close()
srv.shutdown()
print('screenshots →', OUT)
