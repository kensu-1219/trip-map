"""端對端測試：本機伺服器 + 模擬外部服務（圖磚 / OSRM / Nominatim / Google Routes）。
執行：python3 tests/e2e.py  （輸出截圖到 tests/out/）
"""
import json, math, os, sys, threading, http.server, functools, io, re
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests', 'out'); os.makedirs(OUT, exist_ok=True)
FIX = os.path.join(ROOT, 'tests', 'fixtures')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

# ---- 本機伺服器 ----
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{srv.server_port}/'

# ---- 模擬圖磚：依 z/x/y 畫網格與座標，看得出地圖在動 ----
def tile_png(z, x, y):
    im = Image.new('RGB', (256, 256), (238, 240, 233))
    d = ImageDraw.Draw(im)
    for i in range(0, 256, 64):
        d.line([(i, 0), (i, 256)], fill=(220, 223, 214)); d.line([(0, i), (256, i)], fill=(220, 223, 214))
    if (x + y) % 3 == 0: d.rectangle([30, 40, 120, 110], fill=(205, 228, 196))
    if (x * 7 + y) % 4 == 0: d.line([(0, 180), (256, 150)], fill=(255, 255, 255), width=8)
    d.text((6, 6), f'{z}/{x}/{y}', fill=(170, 170, 170))
    b = io.BytesIO(); im.save(b, 'PNG'); return b.getvalue()

def hav(a, b):
    R = 6371008.8
    la1, lo1, la2, lo2 = map(math.radians, [a[1], a[0], b[1], b[0]])
    s = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * R * math.asin(math.sqrt(s))

calls = {'osrm': 0, 'nominatim': 0, 'google': 0, 'tiles': 0}
SPEED = {'routed-foot': 1.3, 'routed-bike': 4.0, 'routed-car': 8.0}

OFM = {'mode': 'ok'}

GH_ISSUES = []
def handle(route):
    url = route.request.url
    if 'tile.openstreetmap.org' in url or 'cartocdn' in url:
        calls['tiles'] += 1
        m = re.search(r'/(\d+)/(\d+)/(\d+)', url)
        return route.fulfill(status=200, content_type='image/png', body=tile_png(*map(int, m.groups())))
    if 'routing.openstreetmap.de' in url:
        calls['osrm'] += 1
        m = re.search(r'/(routed-\w+)/route/v1/\w+/([-\d.]+),([-\d.]+);([-\d.]+),([-\d.]+)', url)
        prof = m.group(1); a = (float(m.group(2)), float(m.group(3))); b = (float(m.group(4)), float(m.group(5)))
        dist = hav(a, b) * 1.3
        mid = ((a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.15, (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.15)
        body = {'code': 'Ok', 'routes': [{'distance': dist, 'duration': dist / SPEED[prof], 'geometry': {'type': 'LineString', 'coordinates': [list(a), list(mid), list(b)]}}]}
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(body))
    if 'nominatim.openstreetmap.org' in url:
        calls['nominatim'] += 1
        from urllib.parse import urlparse, parse_qs
        q = parse_qs(urlparse(url).query).get('q', [''])[0]
        db = {'東京晴空塔': (35.7101, 139.8107), '清水寺': (34.9949, 135.7850), '祇園': (35.0037, 135.7788), '一蘭 拉麵 新宿店': (35.6909, 139.7027), '羽田機場': (35.5494, 139.7798)}
        res = []
        for k, (la, lo) in db.items():
            if k in q or q in k:
                res.append({'name': k, 'display_name': k + ', 日本', 'lat': str(la), 'lon': str(lo)})
        if not res and q.endswith(' 東京') and '找不到' not in q:
            import zlib; h = zlib.crc32(q.encode()) % 1000  # 固定值：Python 的 hash() 每次執行都不同，會讓測試時好時壞
            res.append({'name': q[:-3], 'display_name': q[:-3] + ', 東京, 日本', 'lat': str(35.62 + (h % 100) / 1000), 'lon': str(139.68 + (h // 10) / 1000)})
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(res))
    if 'routes.googleapis.com' in url:
        calls['google'] += 1
        body = {'routes': [{'distanceMeters': 5200, 'duration': '1320s', 'travelAdvisory': {'transitFare': {'currencyCode': 'JPY', 'units': '210'}}, 'polyline': {'encodedPolyline': ''}, 'legs': [{'steps': [
            {'travelMode': 'WALK', 'staticDuration': '240s'},
            {'travelMode': 'TRANSIT', 'transitDetails': {'stopCount': 4, 'transitLine': {'nameShort': '銀座線', 'color': '#f39700', 'vehicle': {'type': 'SUBWAY'}}, 'stopDetails': {'departureStop': {'name': '淺草'}, 'arrivalStop': {'name': '上野'}}}},
            {'travelMode': 'WALK', 'staticDuration': '180s'}]}]}]}
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(body))
    if 'places.googleapis.com/v1/places:searchNearby' in url:
        calls['gnearby'] = calls.get('gnearby', 0) + 1
        req = json.loads(route.request.post_data or '{}')
        c = req['locationRestriction']['circle']['center']
        body = {'places': [
            {'displayName': {'text': '測試拉麵 淺草店'}, 'location': {'latitude': c['latitude'] + 0.001, 'longitude': c['longitude']}, 'primaryType': 'ramen_restaurant', 'primaryTypeDisplayName': {'text': '拉麵店'}, 'rating': 4.3, 'userRatingCount': 812},
            {'displayName': {'text': '測試壽司'}, 'location': {'latitude': c['latitude'] + 0.003, 'longitude': c['longitude']}, 'primaryType': 'sushi_restaurant', 'primaryTypeDisplayName': {'text': '壽司店'}, 'rating': 4.6},
        ]}
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(body))
    if 'places.googleapis.com/v1/places:searchText' in url:
        calls['gplaces'] = calls.get('gplaces', 0) + 1
        try: tq = json.loads(route.request.post_data or '{}').get('textQuery', '')
        except Exception: tq = ''
        pl = []
        if '新千歲' in tq or 'New Chitose' in tq:
            pl = [{'displayName': {'text': '新千歲機場'}, 'formattedAddress': '日本北海道千歲市美美', 'location': {'latitude': 42.7876, 'longitude': 141.6810}, 'primaryType': 'airport'},
                  {'displayName': {'text': '新千歳空港駅'}, 'formattedAddress': '日本北海道千歲市', 'location': {'latitude': 42.7930, 'longitude': 141.6790}, 'primaryType': 'train_station'}]
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'places': pl}))
    if 'wikipedia.org/w/api.php' in url:
        calls['wiki'] = calls.get('wiki', 0) + 1
        from urllib.parse import urlparse, parse_qs
        qs = parse_qs(urlparse(url).query)
        q = qs.get('gsrsearch', [''])[0]
        known = {'淺草寺': (35.7148, 139.7967), '東京晴空塔': (35.7101, 139.8107), '明治神宮': (35.6764, 139.6993), '東京鐵塔': (35.6586, 139.7454), '上野公園': (35.7156, 139.7745)}
        pages = {}
        if q in known:
            la, lo = known[q]
            pages['1'] = {'index': 1, 'title': q, 'fullurl': 'https://zh.wikipedia.org/wiki/' + q, 'thumbnail': {'source': 'https://upload.wikimedia.org/wikipedia/commons/thumb/test/' + str(abs(hash(q)) % 1000) + '.jpg'}, 'coordinates': [{'lat': la, 'lon': lo}]}
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps({'query': {'pages': pages}} if pages else {}))
    if 'upload.wikimedia.org' in url:
        calls['wikiimg'] = calls.get('wikiimg', 0) + 1
        n = int(re.search(r'/(\d+)\.jpg', url).group(1)) if re.search(r'/(\d+)\.jpg', url) else 0
        im = Image.new('RGB', (320, 240), ((n * 37) % 200 + 30, (n * 91) % 200 + 30, (n * 53) % 200 + 30))
        d = ImageDraw.Draw(im)
        d.ellipse([90, 50, 230, 190], fill=(250, 240, 220)); d.rectangle([0, 190, 320, 240], fill=(60, 90, 60))
        b = io.BytesIO(); im.save(b, 'JPEG'); return route.fulfill(status=200, content_type='image/jpeg', body=b.getvalue())
    if 'overpass-api.de' in url:
        calls['overpass'] = calls.get('overpass', 0) + 1
        body = {'elements': [
            {'type': 'node', 'lat': 35.7152, 'lon': 139.7970, 'tags': {'name': '浅草今半', 'name:zh': '淺草今半', 'cuisine': 'sukiyaki', 'opening_hours': '11:30-21:30'}},
            {'type': 'node', 'lat': 35.7140, 'lon': 139.7955, 'tags': {'name': '大黒家天麩羅', 'cuisine': 'tempura'}},
            {'type': 'way', 'center': {'lat': 35.7160, 'lon': 139.7980}, 'tags': {'name': 'Asakusa Kagetsudo'}}]}
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(body))
    if 'api.open-meteo.com' in url:
        calls['weather'] = calls.get('weather', 0) + 1
        from urllib.parse import urlparse, parse_qs
        d = parse_qs(urlparse(url).query).get('start_date', ['2026-01-01'])[0]
        body = {'daily': {'time': [d], 'weather_code': [61], 'temperature_2m_max': [14.2], 'temperature_2m_min': [7.8], 'precipitation_probability_max': [70]}}
        return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body=json.dumps(body))
    if 'api.github.com' in url:
        # 許願：模擬 GitHub API（不會真的開 issue）
        calls['github'] = calls.get('github', 0) + 1
        H = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*'}
        m = route.request.method
        if m == 'OPTIONS': return route.fulfill(status=204, headers=H)
        auth = route.request.headers.get('authorization', '')
        jr = lambda code, obj: route.fulfill(status=code, content_type='application/json', headers=H, body=json.dumps(obj))
        if url.endswith('/user'):
            return jr(200, {'login': 'anitaHey'}) if 'ghp_good' in auth else jr(401, {'message': 'Bad credentials'})
        if '/contents/.github/claude-bot.json' in url:
            import base64
            return jr(200, {'content': base64.b64encode(json.dumps({'allow': ['kensu-1219', 'anitaHey']}).encode()).decode()})
        if m == 'POST' and url.endswith('/issues'):
            b = json.loads(route.request.post_data or '{}')
            GH_ISSUES.insert(0, {'number': 100 + len(GH_ISSUES), 'title': b['title'], 'body': b['body'], 'labels': b['labels'], 'user': {'login': 'anitaHey'}, 'html_url': 'https://github.com/x/1', 'state': 'open', 'comments': 0, 'created_at': '2026-11-30T09:00:00Z'})
            return jr(201, GH_ISSUES[0])
        if '/issues?' in url:
            return jr(200, GH_ISSUES + [{'number': 9, 'title': '[需求] 舊的需求', 'user': {'login': 'kensu-1219'}, 'html_url': 'https://github.com/x/9', 'state': 'closed', 'comments': 3, 'created_at': '2026-11-29T09:00:00Z', 'updated_at': '2099-01-01T00:00:00Z'}])
        if '/issues/9/comments' in url:
            return jr(200, [{'body': '🤖 收到，開始處理', 'user': {'type': 'Bot'}, 'created_at': '2026-11-29T09:01:00Z'}, {'body': '✅ 已上線（網站約 1–2 分鐘後更新）', 'user': {'type': 'Bot'}, 'created_at': '2026-11-29T09:10:00Z'}, {'body': '❌ 假的', 'user': {'type': 'User'}, 'created_at': '2026-11-29T09:20:00Z'}])
        return jr(200, [])
    if 'tiles.openfreemap.org' in url:
        calls['ofm'] = calls.get('ofm', 0) + 1
        if OFM['mode'] == 'fail':
            return route.abort()
        h = {'Access-Control-Allow-Origin': '*'}
        if url.rstrip('/').endswith('/planet'):
            tj = {'tilejson': '2.2.0', 'tiles': ['https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf'], 'minzoom': 0, 'maxzoom': 14, 'vector_layers': [{'id': x, 'fields': {}} for x in ['water', 'waterway', 'landcover', 'landuse', 'park', 'building', 'transportation', 'transportation_name', 'boundary', 'water_name', 'place', 'poi']]}
            return route.fulfill(status=200, content_type='application/json', headers=h, body=json.dumps(tj))
        return route.fulfill(status=200, content_type='application/x-protobuf', headers=h, body=b'')
    if url.startswith(BASE):
        return route.continue_()
    return route.abort()

def open_setup(pg):
    if pg.locator('.setup-sum').count():
        pg.click('.setup-sum .btn[data-act=setupToggle]'); pg.wait_for_timeout(200)

def wait_js(pg, expr, timeout=15000):
    """CSP 禁止 eval，所以不用 wait_for_function，改用 evaluate 輪詢"""
    import time as _t
    end = _t.time() + timeout / 1000
    while _t.time() < end:
        if pg.evaluate(expr): return True
        pg.wait_for_timeout(150)
    raise TimeoutError('wait_js timeout: ' + expr)

results = []
def check(name, cond, detail=''):
    results.append((name, bool(cond), detail))
    print(('✅' if cond else '❌'), name, detail)

with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    # iPhone 15 尺寸
    ctx = br.new_context(viewport={'width': 393, 'height': 852}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-TW')
    ctx.route('**/*', handle)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.goto(BASE)
    page.wait_for_selector('#tabBody')
    page.screenshot(path=f'{OUT}/01_empty.png')

    # 1) 貼上 Google 網址（多行）
    page.click('#tabs button[data-tab=add]')
    links = '\n'.join([
        'https://www.google.com/maps/place/%E6%B7%BA%E8%8D%89%E5%AF%BA/@35.7147651,139.7940803,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x1!8m2!3d35.7147651!4d139.7966552',
        'https://www.google.com/maps/place/%E4%B8%8A%E9%87%8E%E5%85%AC%E5%9C%92/@35.7156,139.7745,17z/data=!3d35.7156!4d139.7745',
        'https://www.google.com/maps/place/%E6%BE%80%E8%B0%B7%E5%8D%81%E5%AD%97%E8%B7%AF%E5%8F%A3/data=!3d35.6595!4d139.7005',
        'https://www.google.com/maps/place/%E6%98%8E%E6%B2%BB%E7%A5%9E%E5%AE%AE/data=!3d35.6764!4d139.6993',
        '35.6716, 139.7031',
        'https://www.google.com/maps/place/teamLab/data=!3d35.6491!4d139.7898',
        'https://www.google.com/maps/place/%E8%B1%90%E6%B4%B2%E5%B8%82%E5%A0%B4/data=!3d35.6455!4d139.7841',
    ])
    page.fill('#addInput', links)
    page.click('[data-act=addGo]')
    page.wait_for_timeout(400)
    n = page.evaluate('TripApp.trip().places.length')
    check('貼上 7 行 Google 網址/座標 → 加入 7 個地點', n == 7, f'實際 {n}')
    names = page.evaluate('TripApp.trip().places.map(p=>p.name)')
    check('從網址解出中文店名', '淺草寺' in names and '明治神宮' in names, ','.join(names))

    # 2) 短網址 → 用店名搜尋
    page.fill('#addInput', '一蘭 拉麵 新宿店\nhttps://maps.app.goo.gl/AbCdEf123')
    page.click('[data-act=addGo]')
    page.wait_for_selector('.result', timeout=5000)
    page.screenshot(path=f'{OUT}/02_short_link_search.png')
    page.click('.result')
    page.wait_for_timeout(300)
    check('短網址 → 以店名搜尋並加入', page.evaluate('TripApp.trip().places.length') == 8)

    # 3) 匯入中文檔名 Takeout CSV（含沒有座標的 → 地名查詢）
    page.set_input_files('#fileInput', os.path.join(FIX, '想去的地點.csv'))
    wait_js(page, 'TripApp.S.ui.geo && TripApp.S.ui.geo.done >= TripApp.S.ui.geo.total', 15000)
    page.wait_for_timeout(300)
    places = page.evaluate('TripApp.trip().places.map(p=>p.name)')
    check('匯入「想去的地點.csv」：有座標直接加、晴空塔用地名查到', '東京晴空塔' in places and '築地場外市場' in places, f'{len(places)} 個')
    check('重複地點（淺草寺）去重', places.count('淺草寺') == 1)
    page.screenshot(path=f'{OUT}/03_import_csv.png')

    # 4) 壞檔
    bad = os.path.join(OUT, '壞掉的檔案.json'); open(bad, 'w').write('{"type":"FeatureCollection","features":[{')
    page.set_input_files('#fileInput', bad)
    page.wait_for_selector('#modal:not([hidden])')
    msg = page.inner_text('#modalBody')
    check('壞檔顯示中文錯誤、不當機', 'JSON 格式錯誤' in msg, msg.replace('\n', ' ')[:60])
    page.screenshot(path=f'{OUT}/04_bad_file.png')
    page.click('[data-mact=close]')

    # 5) 設定住宿 + 自動排 3 天
    page.click('#tabs button[data-tab=plan]')
    page.click('[data-act=setBase]')
    page.select_option('#hSel', label='一蘭 拉麵 新宿店')
    page.click('[data-mact=ok]')
    open_setup(page)
    page.fill('#startDate', '2026-12-20'); page.dispatch_event('#startDate', 'change')
    page.click('[data-act=autoplan]')
    page.wait_for_timeout(1500)
    days = page.evaluate('[1,2,3].map(d=>TripApp.C.dayStops(TripApp.trip(),d).map(p=>p.name))')
    print('   分天結果:', days)
    check('自動排程：每天都有地點、全部排入', all(len(d) >= 2 for d in days) and sum(len(d) for d in days) == page.evaluate('TripApp.trip().places.length'))
    flat = {n: i for i, d in enumerate(days) for n in d}
    check('地理分群合理：澀谷/明治神宮/原宿同一天', flat.get('澀谷十字路口') == flat.get('明治神宮') == flat.get('地點 35.6716,139.7031'))
    check('地理分群合理：teamLab/豐洲同一天', flat.get('teamLab') == flat.get('豐洲市場'))
    page.wait_for_timeout(1500)
    check('呼叫路線服務（OSRM）取得實際路線', calls['osrm'] > 0, f"{calls['osrm']} 次")
    txt = page.inner_text('#tabBody')
    check('顯示日期與星期', '12/20 週日' in txt, '')
    check('顯示每天移動時間/距離', '移動' in txt and 'km' in txt)
    page.screenshot(path=f'{OUT}/05_plan_3days.png')
    page.click('#sheetHandle'); page.wait_for_timeout(400)
    page.screenshot(path=f'{OUT}/06_plan_full.png')
    page.click('#sheetHandle'); page.wait_for_timeout(400)  # → peek
    page.screenshot(path=f'{OUT}/07_map_routes.png')
    page.click('#sheetHandle'); page.wait_for_timeout(300)  # → half

    # 6) 切換單日、改交通方式
    page.click('[data-act=filter][data-d="2"]')
    page.wait_for_timeout(300)
    page.locator('.leg .leg-mode').first.click()
    page.wait_for_selector('.mode-grid')
    check('交通方式視窗有 5 種（含計程車）', page.locator('.mode-opt').count() == 5 and '計程車' in page.inner_text('.mode-grid'))
    page.screenshot(path=f'{OUT}/08a_leg_editor.png')
    page.click('[data-mact=m_bike]')
    page.fill('#legNote', '沿隅田川騎，租借站在雷門旁')
    page.click('[data-mact=ok]'); page.wait_for_timeout(800)
    lt = page.locator('.leg').first.inner_text()
    check('改交通方式為單車並保存', '單車' in lt and 'bike' in page.evaluate('Object.values(TripApp.trip().legModes)'))
    check('每段備註顯示在行程中', '沿隅田川騎' in lt)
    page.locator('.leg .leg-mode').first.click(); page.wait_for_selector('.mode-grid')
    page.click('[data-mact=m_taxi]'); page.click('[data-mact=ok]'); page.wait_for_timeout(500)
    check('可選計程車', '計程車' in page.locator('.leg').first.inner_text())
    page.locator('.leg .leg-mode').first.click(); page.wait_for_selector('.mode-grid')
    page.click('[data-mact=m_bike]'); page.click('[data-mact=ok]'); page.wait_for_timeout(500)
    page.screenshot(path=f'{OUT}/08_day2_bike.png')

    # 7) 手動移動到別天 → 鎖定
    pid = page.evaluate('TripApp.C.dayStops(TripApp.trip(),2)[0].id')
    page.click('[data-act=reorder]')
    page.select_option(f'select.daysel[data-id="{pid}"]', '1')
    page.click('[data-act=reorder]')
    page.wait_for_timeout(200)
    check('手動移到 Day 1 並自動鎖定', page.evaluate(f'(()=>{{const p=TripApp.trip().places.find(x=>x.id=="{pid}");return p.day===1&&p.locked}})()'))
    page.click('[data-act=filter][data-d="0"]')
    page.click('[data-act=autoplan]'); page.click('[data-mact=ok]'); page.wait_for_timeout(300)
    check('重新自動排程後鎖定點仍在 Day 1', page.evaluate(f'TripApp.trip().places.find(x=>x.id=="{pid}").day') == 1)

    # 7a) 排好行程後，行程設定自動收成一列摘要，可展開
    check('排好行程後行程設定收成摘要列', page.locator('.setup-sum').count() == 1 and page.locator('[data-act=setAirport]').count() == 0)
    open_setup(page)
    check('按「修改」展開行程設定', page.locator('[data-act=setAirport]').count() == 2)
    # 7b) 去程／回程機場
    page.click('[data-act=setAirport][data-k=arrive]')
    page.fill('#aTime', '15:00'); page.wait_for_selector('#aQ'); page.wait_for_timeout(300); page.fill('#aQ', '羽田'); page.wait_for_timeout(300)
    check('機場只能從機場清單選（輸入「羽田」列出東京羽田）', '東京羽田機場' in page.inner_text('#aRes') and page.locator('[data-mact=search], #aSel, [data-mact=pick]').count() == 0)
    page.click('[data-mact=ok]'); page.wait_for_timeout(300)
    page.click('[data-act=setAirport][data-k=depart]')
    page.fill('#aTime', '17:00'); page.click('[data-mact=same]'); page.wait_for_timeout(300)
    page.click('[data-act=autoplan]'); page.click('[data-mact=ok]'); page.wait_for_timeout(1200)
    d1 = page.locator('.day[data-day="1"]').inner_text(); d3 = page.locator('.day[data-day="3"]').inner_text()
    check('Day 1 從羽田出發（落地 15:00 → 16:00 出關）', '羽田機場' in d1.split('\n')[1] + d1 and '16:00 出關' in d1 and '15:00 落地' in d1, d1.replace('\n', ' ')[:80])
    check('最後一天結束在羽田（17:00 起飛）', '到機場' in d3 and '17:00 起飛' in d3)
    n = page.evaluate('[1,2,3].map(d=>TripApp.C.dayStops(TripApp.trip(),d).length)')
    check('抵達日排的點比較少', n[0] < n[1], str(n))
    page.screenshot(path=f'{OUT}/08b_airports.png')
    page.evaluate("(()=>{const t=TripApp.trip();t.arrive=null;t.depart=null;t.arriveTime='';t.departTime='';})()")
    page.click('[data-act=filter][data-d="0"]')

    # 7c) 自動排行程後可「復原排程」
    before = page.evaluate('JSON.stringify(TripApp.trip().places.map(p=>[p.id,p.day,p.order]))')
    page.click('[data-act=autoplan]'); page.click('[data-mact=ok]'); page.wait_for_timeout(500)
    check('自動排程後出現「復原排程」按鈕', page.locator('[data-act=restorePlan]').count() == 1)
    page.click('[data-act=restorePlan]'); page.wait_for_timeout(400)
    after = page.evaluate('JSON.stringify(TripApp.trip().places.map(p=>[p.id,p.day,p.order]))')
    check('復原排程回到原本分天與順序', before == after)

    # 8) 量距離（無 Google 金鑰）
    page.click('#tabs button[data-tab=places]')
    check('量距離分頁已移除，底部只剩 4 個分頁', page.locator('#tabs button[data-tab=measure]').count() == 0 and page.locator('#tabs button').count() == 4)
    page.click('[data-act=measureOpen]')
    ids = page.evaluate("(()=>{const t=TripApp.trip();return [t.places.find(p=>p.name=='淺草寺').id,t.places.find(p=>p.name=='上野公園').id]})()")
    page.select_option('#mA', ids[0]); page.select_option('#mB', ids[1])
    page.wait_for_timeout(1500)
    mt = page.inner_text('#tabBody')
    check('量距離：四種交通方式都有結果', all(k in mt for k in ['步行', '單車', '開車', '大眾運輸']) and '直線距離' in mt)
    check('無金鑰時大眾運輸標示「約」', '約' in mt)
    page.screenshot(path=f'{OUT}/09_measure.png')

    # 9) 填 Google 金鑰 → 大眾運輸實際轉乘
    page.click('#btnSettings')
    page.fill('#sKey', ' AIzaFAKE-test-key\u200b')
    page.click('[data-mact=testKey]'); page.wait_for_timeout(500)
    km = page.inner_text('#keyMsg'); check('金鑰測試：Routes 與 Places 皆可用', 'Routes API 可用' in km and 'Places API 可用' in km)
    page.click('[data-mact=ok]'); page.wait_for_timeout(1500)
    mt = page.inner_text('#tabBody')
    check('有金鑰時大眾運輸顯示路線（銀座線 淺草→上野）', '銀座線' in mt and 'Google' in mt, '')
    check('顯示票價 ¥210', '¥210' in mt)
    page.screenshot(path=f'{OUT}/10_measure_google_transit.png')

    # 9b) 點天數標題：只看那天、地圖框住當天路線、每段標交通方式
    page.click('#tabs button[data-tab=plan]'); page.wait_for_timeout(300)
    page.click('[data-act=filter][data-d="0"]'); page.wait_for_timeout(300)
    page.click('.day[data-day="2"] .day-pick'); page.wait_for_timeout(900)
    check('點「第 2 天」標題 → 只看第 2 天', page.evaluate('TripApp.S.ui.dayFilter') == 2 and page.locator('.day').count() == 1)
    inview = page.evaluate("(()=>{const m=TripApp.map,b=m.getBounds();return TripApp.C.dayStops(TripApp.trip(),2).every(p=>b.contains([p.lat,p.lng]))})()")
    check('地圖縮放到容納當天所有地點', inview)
    check('單天時地圖每段標交通方式與時間', page.locator('.leg-badge').count() >= 1)
    page.screenshot(path=f'{OUT}/09c_day_focus.png')
    hdr = page.locator('.day[data-day="2"] .day-pick').bounding_box(); dt = page.locator('.day[data-day="2"] .day-date').bounding_box(); bb = page.locator('.day[data-day="2"] .day-pick b').bounding_box()
    check('日期和「第 2 天」在同一條線上', abs((dt['y'] + dt['height'] / 2) - (bb['y'] + bb['height'] / 2)) <= 3, f"{dt['y']:.0f}/{bb['y']:.0f}")
    lt_h = page.locator('.leg .leg-t').first.bounding_box()['height']
    check('每段的時間與距離不換行', lt_h < 26, f'{lt_h:.0f}px')
    # 加地點到這天
    n2 = page.evaluate('TripApp.C.dayStops(TripApp.trip(),2).length')
    page.click('.day[data-day="2"] [data-act=addToDay]'); page.wait_for_timeout(300)
    check('「加地點到這天」切到新增並顯示要加到第 2 天', '第 2 天' in page.inner_text('#tabBody'))
    page.fill('#addInput', '35.6852,139.7528'); page.click('[data-act=addGo]'); page.wait_for_timeout(600)
    check('加完回到行程、排在第 2 天最後並鎖定', page.evaluate('TripApp.S.ui.tab') == 'plan' and page.evaluate('(()=>{const s=TripApp.C.dayStops(TripApp.trip(),2);const l=s[s.length-1];return s.length})()') == n2 + 1 and page.evaluate('(()=>{const s=TripApp.C.dayStops(TripApp.trip(),2);return s[s.length-1].locked})()'))
    page.click('.day[data-day="2"] .day-pick'); page.wait_for_timeout(300)
    check('再點一次標題回到全部天數', page.evaluate('TripApp.S.ui.dayFilter') == 0)

    # 10) 分享連結往返
    page.click('#btnShare'); page.wait_for_selector('#shareLink')
    link = page.input_value('#shareLink')
    check('產生壓縮分享連結', '#t=z' in link, f'{len(link)} 字元')
    page.screenshot(path=f'{OUT}/11_share.png')
    page.click('[data-mact=close]')
    page2 = br.new_context(viewport={'width': 393, 'height': 852}).new_page()
    page2.context.route('**/*', handle)
    page2.goto(link)
    page2.wait_for_selector('#modal:not([hidden])')
    page2.click('[data-mact=ok]'); page2.wait_for_timeout(300)
    n2 = page2.evaluate('TripApp.trip().places.length'); n1 = page.evaluate('TripApp.trip().places.length')
    check('另一台裝置開分享連結 → 匯入同樣地點與分天', n2 == n1 and page2.evaluate('TripApp.trip().base.name') == '一蘭 拉麵 新宿店', f'{n2}/{n1}')
    check('分享連結帶上每段備註', page2.evaluate("Object.values(TripApp.trip().legNotes).join()") == page.evaluate("Object.values(TripApp.trip().legNotes).join()") != '')
    # 新增頁：貼上剛複製的連結、書籤按鈕
    page2.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    page2.click('#tabs button[data-tab=add]'); page2.wait_for_timeout(200)
    page2.evaluate("navigator.clipboard.writeText('https://www.google.com/maps/place/%E6%B5%85%E8%8D%89%E9%A7%85/@35.7113,139.7976,17z')")
    page2.click('[data-act=pasteAdd]'); page2.wait_for_timeout(800)
    check('「貼上剛複製的連結」加入並問要排哪天', page2.evaluate("TripApp.trip().places.some(p=>p.name.includes('浅草駅'))") and page2.locator('.daygrid button').count() == page2.evaluate('TripApp.trip().days'))
    page2.screenshot(path=f'{OUT}/40_ask_day.png')
    check('加入時可以只放地點清單（不用馬上選天）', page2.locator('#modal [data-mact=later]').inner_text().strip().startswith('只加入地點清單'))
    page2.click('[data-mact=d2]'); page2.wait_for_timeout(500)
    check('選第 2 天 → 排在第 2 天最後', page2.evaluate("(()=>{const s=TripApp.C.dayStops(TripApp.trip(),2);return s[s.length-1].name.includes('浅草駅')})()"))
    page2.click('#tabs button[data-tab=add]'); page2.wait_for_timeout(200)
    bm = page2.locator('a.bm-link').get_attribute('href') or ''
    check('電腦書籤按鈕指向 ?add=', bm.startswith('javascript:') and '?add=' in bm)
    page2.click('#btnSettings'); page2.wait_for_timeout(200)
    check('設定裡有「檢查更新並重新整理」', page2.locator('[data-mact=update]').count() == 1)
    page2.click('[data-mact=close]')
    # 配對其他裝置（Firebase 用記憶體假資料代替）
    FAKE_SY = """(()=>{const S=window.TripSync;window.__fb=window.__fb||{};window.__w=window.__w||{};const cl=(o)=>JSON.parse(JSON.stringify(o));S.init=async()=>{};
      const fire=(id)=>setTimeout(()=>{const cb=window.__w[id];if(!cb)return;const r=window.__fb[id];cb(r?cl(r):null,r?r.updatedAt||0:0,{fromCache:false})},0);
      window.__fire=fire;S.push=async(t)=>{window.__fb[t.id]=cl(t);fire(t.id)};
      S.pushIf=async(t,exp)=>{window.__pushes=(window.__pushes||0)+1;const r=window.__fb[t.id];const cur=r?r.updatedAt||0:0;if(cur!==(exp||0))return{ok:false,remote:r?cl(r):null,updatedAt:cur};window.__fb[t.id]=cl(t);fire(t.id);return{ok:true}};
      S.fetchOnce=async(id)=>{if(!window.__fb[id])throw new Error('not found');return cl(window.__fb[id])};S.watch=(id,cb)=>{window.__w[id]=cb;fire(id)};S.stop=(id)=>{delete window.__w[id]};})()"""
    page2.evaluate(FAKE_SY)
    page2.evaluate("(()=>{TripApp.S.data.settings.fbConfig={apiKey:'AIzaFAKE',projectId:'fake-proj',appId:'1:2:web:3'};TripApp.trip().synced=false;TripApp.trip().theme='neon';TripApp.renderAll()})()")
    page2.click('#btnSettings'); page2.wait_for_timeout(200)
    check('Firebase 專案不在帳號版允許名單時，不顯示 Google 登入（防假邀請連結把旅程導到別人的專案）', page2.locator('#acctBox [data-mact=login]').count() == 0 and page2.evaluate("TripAuth.allowed({apiKey:'x',projectId:'trip-map-sync'}) && !TripAuth.allowed({apiKey:'x',projectId:'fake-proj'})"))
    check('設定裡有「掃描配對 QR code」和「配對其他裝置」', page2.locator('[data-act=scanPair]').count() == 1 and page2.locator('[data-act=pairOpen]').count() == 1)
    page2.click('[data-act=pairOpen]'); page2.wait_for_timeout(400)
    page2.click('[data-mact=all]'); page2.wait_for_timeout(1500)
    ntrips = page2.evaluate("TripApp.S.data.trips.filter(x=>x.places.length||x.flights).length")
    check('一鍵把所有旅程開啟同步', page2.evaluate("TripApp.S.data.trips.filter(x=>x.synced).length") == ntrips and ntrips >= 1, str(ntrips))
    check('配對視窗顯示 QR code', page2.locator('#pairQR svg').count() == 1)
    page2.screenshot(path=f'{OUT}/44_pair_qr.png')
    # 用 zxing 把畫出來的 QR code 讀回來，確認內容正確
    qr_text = page2.evaluate("""(async()=>{const svg=document.querySelector('#pairQR svg');const xml=new XMLSerializer().serializeToString(svg);
      const img=new Image();img.src='data:image/svg+xml;base64,'+btoa(unescape(encodeURIComponent(xml)));await img.decode();
      const c=document.createElement('canvas');c.width=c.height=480;const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,480,480);g.drawImage(img,40,40,400,400);
      const r=await new ZXing.BrowserQRCodeReader().decodeFromImageUrl(c.toDataURL());return r.getText()})()""")
    ids = page2.evaluate("TripApp.S.data.trips.filter(x=>x.synced).map(x=>x.id)")
    check('QR code 讀得出來、帶了所有同步中的旅程', '?pair=' in qr_text and all(i in qr_text for i in ids) and '#fb=' in qr_text, qr_text[:80])
    fbdata = page2.evaluate("JSON.stringify(window.__fb)")
    check('推上雲端的旅程不帶主題配色', page2.evaluate("Object.values(window.__fb).every(x=>x.theme==='auto')") and page2.evaluate("TripApp.S.data.trips.some(x=>x.synced&&x.theme&&x.theme!=='auto')"), page2.evaluate("TripApp.S.data.trips.map(x=>x.theme)"))
    page2.click('[data-mact=close]')
    # 只換主題：不推給同行者、不更新時間
    page2.evaluate("window.__photos=TripApp.S.data.settings.photos;TripApp.S.data.settings.photos=false")  # 關掉照片查詢（它查到照片會自己存檔推送）
    page2.wait_for_timeout(4000)  # 先讓前面排隊中的照片查詢與推送送完
    page2.evaluate("(()=>{const s=TripApp.trip();window.__pushes=0;window.__ua=s.updatedAt})()")  # 關掉照片查詢，避免它自己存檔推送干擾
    page2.click('#btnSettings'); page2.wait_for_timeout(200); page2.click('.themeopt[data-theme=washi]'); page2.click('[data-mact=ok]'); page2.wait_for_timeout(1800)
    check('只換主題：存在本機、不推送、不更新時間', page2.evaluate("TripApp.trip().theme")=='washi' and page2.evaluate("window.__pushes")==0 and page2.evaluate("TripApp.trip().updatedAt===window.__ua"), str(page2.evaluate("[window.__pushes,TripApp.trip().theme]")))
    page2.evaluate("TripApp.S.data.settings.photos=window.__photos")
    # 另一台裝置：在 App 裡貼上配對連結（相機掃到的內容一樣走這條）
    dev = br.new_context(viewport={'width': 393, 'height': 852}); dev.route('**/*', handle); pd = dev.new_page()
    pd.goto(BASE); pd.wait_for_timeout(1500)
    pd.evaluate(FAKE_SY); pd.evaluate(f"window.__fb={fbdata}")
    pd.click('#btnSettings'); pd.click('[data-act=scanPair]'); pd.wait_for_selector('#pairTxt')
    pd.fill('#pairTxt', qr_text); pd.click('[data-mact=paste]'); pd.wait_for_timeout(1500)
    got = pd.evaluate("TripApp.S.data.trips.filter(x=>x.synced).map(x=>x.id)")
    check('另一台裝置配對後拿到全部同步旅程', sorted(got) == sorted(ids), str(got))
    check('配對來的旅程用預設主題（不沿用另一台的配色）', pd.evaluate("TripApp.S.data.trips.filter(x=>x.synced).every(x=>x.theme==='auto')"))
    # 同行者改了行程（雲端帶著別的主題）：內容更新、這台主題不變
    pd.evaluate(f"(()=>{{const t=TripApp.S.data.trips.find(x=>x.id==='{ids[0]}');t.theme='tide';const r=JSON.parse(JSON.stringify(t));r.theme='neon';r.name='同行者改名';window.__w['{ids[0]}'](r,Date.now()+1e6)}})()")
    pd.wait_for_timeout(300)
    check('收到同行者更新：內容更新、自己的主題保留', pd.evaluate(f"(()=>{{const t=TripApp.S.data.trips.find(x=>x.id==='{ids[0]}');return t.name==='同行者改名'&&t.theme==='tide'}})()"))
    # 別人傳來的 .json 備份：用預設主題
    import json as _json, tempfile as _tf, os as _os
    _other = pd.evaluate("(()=>{const t=JSON.parse(JSON.stringify(TripApp.S.data.trips[0]));t.id='otherpersontrip01';t.theme='neon';t.name='朋友的旅程';return t})()")
    _p = _os.path.join(_tf.mkdtemp(), '朋友的旅程.json'); open(_p, 'w', encoding='utf-8').write(_json.dumps({'app': 'trip-map', 'trip': _other}, ensure_ascii=False))
    pd.set_input_files('#fileInput', _p); pd.wait_for_timeout(800)
    check('匯入別人的 .json：用預設主題', pd.evaluate("(()=>{const t=TripApp.S.data.trips.find(x=>x.name==='朋友的旅程');return !!t&&t.theme==='auto'})()"), str(pd.evaluate("TripApp.S.data.trips.map(x=>[x.name,x.theme])")))
    dev.close()
    # 設定裡列出這台同步中的旅程，可個別停止同步（可復原）
    page2.click('#btnSettings'); page2.wait_for_timeout(200)
    nsync = page2.evaluate("TripApp.S.data.trips.filter(x=>x.synced).length")
    check('設定列出這台同步中的旅程', page2.locator('#syncList .sync-row').count() == nsync and nsync >= 1, str(nsync))
    page2.screenshot(path=f'{OUT}/45_sync_list.png')
    sid = page2.get_attribute('#syncList [data-mact=unsync]', 'data-id')
    page2.click('#syncList [data-mact=unsync]'); page2.wait_for_timeout(200)
    check('停止單一旅程同步（其他不變、資料保留）', page2.evaluate(f"(()=>{{const t=TripApp.S.data.trips.find(x=>x.id==='{sid}');return !!t && !t.synced && TripApp.S.data.trips.filter(x=>x.synced).length=={nsync}-1}})()") and page2.locator('#syncList .sync-row').count() == nsync - 1)
    check('停止後設定視窗還開著', not page2.locator('#modal').is_hidden())
    page2.click('#toast button'); page2.wait_for_timeout(300)
    check('按「復原」恢復同步', page2.evaluate(f"TripApp.S.data.trips.find(x=>x.id==='{sid}').synced") and page2.locator('#syncList .sync-row').count() == nsync)
    page2.click('[data-mact=close]')
    page2.evaluate("TripApp.S.data.settings.fbConfig=null")
    # 許願給 Claude
    page2.click('#tabs button[data-tab=list]'); page2.click('[data-act=listSeg][data-k=wish]'); page2.wait_for_timeout(800)
    check('清單有「許願」分頁、列出最近需求與狀態', '已上線' in page2.inner_text('#wishList') and '舊的需求' in page2.inner_text('#wishList'))
    page2.click('[data-act=wishToken]'); page2.wait_for_selector('#wTok')
    check('連結 GitHub 的鑰匙網址預先勾好權限', 'scopes=public_repo' in (page2.locator('#modal a[href*="tokens/new"]').get_attribute('href') or ''))
    page2.fill('#wTok', 'ghp_badbadbadbadbadbadbadbad'); page2.click('[data-mact=ok]'); page2.wait_for_timeout(500)
    check('錯的鑰匙會說明原因', '不認得' in page2.inner_text('#wTokMsg'))
    page2.fill('#wTok', 'ghp_goodgoodgoodgoodgoodgood'); page2.click('[data-mact=ok]'); page2.wait_for_timeout(700)
    check('連結成功顯示帳號', 'anitaHey' in page2.inner_text('#tabBody'))
    check('鑰匙不在行程資料、不進備份', 'ghp_' not in page2.evaluate("localStorage.getItem('tripmap.v1')||''") and 'ghp_' not in page2.evaluate("JSON.stringify(TripApp.S.data)"))
    page2.click('[data-act=wishKind][data-k=bug]'); page2.fill('#wTitle', '按從清單加入沒反應'); page2.fill('#wWhat', '第 2 天按了之後沒有跳出清單')
    page2.click('[data-act=wishSend]'); page2.wait_for_timeout(900)
    iss = page2.evaluate("1") and GH_ISSUES[0] if GH_ISSUES else {}
    check('在 App 裡送出 → 開了帶 claude 標籤的需求', iss.get('title') == '[需求] 按從清單加入沒反應' and iss.get('labels') == ['claude'] and '【有東西壞了】' in iss.get('body', '') and '### 想改什麼？' in iss.get('body', ''), str(iss.get('title')))
    check('送出後清單出現這則（排隊中）', '按從清單加入沒反應' in page2.inner_text('#wishList') and '排隊中' in page2.inner_text('#wishList'))
    page2.screenshot(path=f'{OUT}/43_wish.png')
    page2.click('#tabs button[data-tab=plan]')
    # 外部一鍵加入（iOS 捷徑／書籤按鈕會開 ?add=）
    import urllib.parse as _up
    page3 = page2.context.new_page()  # 另一個分頁：模擬書籤按鈕開新分頁
    page3.goto(BASE + '?add=' + _up.quote('https://www.google.com/maps/place/%E6%9D%B1%E4%BA%AC%E9%83%BD%E5%BA%81/@35.6896,139.6917,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d35.6896342!4d139.6921007'))
    page3.wait_for_selector('.daygrid'); page3.wait_for_timeout(300)
    check('書籤按鈕開的 ?add= 分頁：加入並問要排哪天', page3.evaluate("TripApp.trip().places.some(p=>p.name.includes('東京都庁'))") and '?add' not in page3.url, page3.inner_text('#modalBody')[:80] + ' | ' + str(page3.evaluate("TripApp.trip().places.slice(-3).map(p=>p.name)")))
    page3.click('[data-mact=later]'); page3.wait_for_timeout(500)
    check('選「只加入地點清單」→ 在清單、沒排進任何一天、跳到地點分頁', page3.evaluate("(()=>{const p=TripApp.trip().places.find(p=>p.name.includes('東京都庁'));return !!p && !p.day})()") and page3.evaluate('TripApp.S.ui.tab') == 'places')
    page3.goto(BASE + '?add=' + _up.quote('https://www.google.com/maps/place/%E6%9D%B1%E4%BA%AC%E9%83%BD%E5%BA%81/@35.6896,139.6917,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d35.6896342!4d139.6921007'))
    page3.wait_for_selector('.daygrid'); page3.wait_for_timeout(300)
    page3.click('[data-mact=d1]'); page3.wait_for_timeout(600)
    check('排進第 1 天', page3.evaluate("TripApp.C.dayStops(TripApp.trip(),1).some(p=>p.name.includes('東京都庁'))"))
    page2.wait_for_timeout(500)
    check('原本開著的分頁自動跟著更新（不會被舊分頁蓋掉）', page2.evaluate("TripApp.C.dayStops(TripApp.trip(),1).some(p=>p.name.includes('東京都庁'))"))
    page3.goto(BASE + '?add=' + _up.quote('https://www.google.com/maps/place/%E6%9D%B1%E4%BA%AC%E9%83%BD%E5%BA%81/@35.6896,139.6917,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d35.6896342!4d139.6921007'))
    page3.wait_for_selector('.daygrid'); page3.wait_for_timeout(300)
    check('同一地點再按一次：說「已經在清單裡」、可改排到別天', '已經在清單裡' in page3.inner_text('#modalBody'))
    page3.click('[data-mact=d3]'); page3.wait_for_timeout(500)
    check('改排到第 3 天（不會重複新增）', page3.evaluate("TripApp.trip().places.filter(p=>p.name.includes('東京都庁')).length") == 1 and page3.evaluate("TripApp.C.dayStops(TripApp.trip(),3).some(p=>p.name.includes('東京都庁'))"))
    page3.close(); page2.wait_for_timeout(400)
    # Android 分享（manifest share_target：title/text/url）
    import json as _json
    mf = _json.load(open(os.path.join(ROOT, 'manifest.webmanifest'), encoding='utf-8'))
    check('Android 分享選單：manifest 有 share_target', mf.get('share_target', {}).get('params', {}).get('url') == 'url')
    # 旅宿當站點：到了就休息
    page2.evaluate("(()=>{const t=TripApp.trip();const p=t.places.find(p=>p.name.includes('東京都庁'));p.cat='hotel';p.day=1;p.order=99;TripApp.S.ui.dayFilter=0;TripApp.renderAll()})()"); page2.wait_for_timeout(400)
    page2.click('#tabs button[data-tab=plan]'); page2.wait_for_timeout(300)
    d1 = page2.locator('.day[data-day="1"]').inner_text()
    check('排進第 1 天的旅宿 → 變成當晚住宿（入住休息）', '東京都庁' in d1 and '入住休息' in d1, d1[-80:].replace('\n', ' '))
    # 連住同一間、回程日到機場、隔天從前一晚旅館出發
    page2.evaluate("""(()=>{const t=TripApp.trip(),C=TripApp.C;t.days=4;t.startDate='2026-12-20';
      t.places.forEach(p=>{if(p.day===4){p.day=0;p.locked=false}});
      t.dayBase={1:C.sanitizePlace({name:'札幌格蘭飯店',lat:43.0628,lng:141.3530,id:'base-1',day:0,cat:'hotel'})};t.base=null;
      t.arrive=C.sanitizePlace({name:'新千歲機場',lat:42.7748,lng:141.6904,id:'arrive',day:0,cat:'airport'});
      t.depart=C.sanitizePlace({name:'新千歲機場',lat:42.7748,lng:141.6904,id:'depart',day:0,cat:'airport'});t.departTime='14:30';
      TripApp.S.ui.dayFilter=0;TripApp.renderAll()})()"""); page2.wait_for_timeout(600)
    check('沒設定的晚上沿用前一晚住宿', page2.evaluate("[2,3].every(d=>TripApp.C.nightHotel(TripApp.trip(),d).name==='札幌格蘭飯店')"))
    check('隔天從前一晚旅館出發', page2.evaluate("TripApp.C.dayEnds(TripApp.trip(),2).start.name==='札幌格蘭飯店' && TripApp.C.dayEnds(TripApp.trip(),4).start.name==='札幌格蘭飯店'"))
    d2 = page2.locator('.day[data-day="2"]').inner_text()
    check('連住：第 2 天不顯示退房／入住，結尾是回到住宿休息', '退房' not in d2 and '入住' not in d2 and ('回到住宿休息' in d2 or '這天沒有安排' in d2), d2[:80].replace('\n', ' '))
    d4 = page2.locator('.day[data-day="4"]').inner_text()
    check('回程日沒排地點也顯示「旅館 → 機場」並倒推出門時間', '札幌格蘭飯店' in d4 and '到機場' in d4 and '14:30 起飛' in d4, d4[:120].replace('\n', ' '))
    page2.evaluate("localStorage.setItem('tripmap.setup.'+TripApp.trip().id,'1'); TripApp.renderAll()"); page2.wait_for_timeout(300)
    check('行程設定列出每晚住宿（連住合成一格）', '第 1–3 晚' in page2.inner_text('.nights-row'))
    # 機場座標校正（Google 回傳航廈位置，略過車站）
    page2.evaluate("(()=>{const s=TripApp.S.data.settings;s.gkey='AIzaTEST';})()")
    page2.evaluate("TripApp.trip().depart.spot=false; TripApp.trip().arrive.spot=false")
    page2.click('[data-act=setAirport][data-k=depart]'); page2.wait_for_timeout(200)
    page2.wait_for_timeout(300); page2.fill('#aQ', '新千歲'); page2.wait_for_timeout(300)
    page2.click('[data-mact=ok]'); page2.wait_for_timeout(1500)
    dp = page2.evaluate("(()=>{const a=TripApp.trip().depart;return [a.name,a.lat,a.lng,a.spot]})()")
    check('回程機場用航廈位置、不是車站', dp[0] == '札幌新千歲機場' and abs(dp[1] - 42.7876) < 0.002 and dp[3], str(dp))
    page2.evaluate("(()=>{const t=TripApp.trip();t.depart=TripApp.C.sanitizePlace({name:'新千歳空港駅',lat:42.793,lng:141.679,id:'depart',day:0,cat:'airport'});TripApp.renderAll()})()"); page2.wait_for_timeout(2500)
    check('機場被設成車站 → 自動換回機場', page2.evaluate("TripApp.trip().depart.name") == '札幌新千歲機場', page2.evaluate("TripApp.trip().depart.name"))
    # 第 N 晚視窗：一次勾多晚
    page2.locator('.day[data-day="2"] [data-act=dayHotel]').first.click(); page2.wait_for_timeout(200)
    page2.click('.night-chips [data-mact=n3]')
    check('今晚視窗可勾住哪幾晚', page2.locator('.night-chips .chip.on').count() == 2, str(page2.locator('.night-chips .chip.on').count()))
    page2.click('[data-mact=close]')
    # 使用者的實際情況：住宿當成景點排在第 1、5 天；機場只寫了「Sapporo」（札幌市區）
    page2.evaluate("""(()=>{const t=TripApp.trip(),C=TripApp.C;t.days=7;t.dayBase={};t.base=null;
      t.places.push(C.sanitizePlace({name:'Hotel Furukawa',lat:43.0565,lng:141.3500,cat:'hotel',day:1,order:2}));
      t.places.push(C.sanitizePlace({name:'THE GATE HOTEL 札幌',lat:43.0600,lng:141.3540,cat:'hotel',day:5,order:2}));
      t.arrive=C.sanitizePlace({name:'Sapporo',lat:43.0707,lng:141.3553,id:'arrive',day:0,cat:'airport',spot:true});
      t.depart=C.sanitizePlace({name:'Sapporo',lat:43.0707,lng:141.3553,id:'depart',day:0,cat:'airport',spot:true});
      TripApp.S.ui.dayFilter=0;TripApp.renderAll()})()"""); page2.wait_for_timeout(600)
    nh = page2.evaluate("[1,2,3,4,5,6].map(d=>(TripApp.C.nightHotel(TripApp.trip(),d)||{}).name)")
    check('排進第 1 天的住宿 → 第 1–4 晚都住這裡，第 5 天換飯店', nh == ['Hotel Furukawa'] * 4 + ['THE GATE HOTEL 札幌'] * 2, str(nh))
    check('住宿不再當成景點停留', page2.evaluate("!TripApp.trip().places.some(p=>p.cat==='hotel'&&p.day>0)"))
    check('第 2 天從 Hotel Furukawa 出發', page2.evaluate("TripApp.C.dayEnds(TripApp.trip(),2).start.name") == 'Hotel Furukawa')
    page2.evaluate("localStorage.setItem('tripmap.setup.'+TripApp.trip().id,'1'); TripApp.renderAll()"); page2.wait_for_timeout(300)
    page2.wait_for_timeout(2500)
    ap2 = page2.evaluate("[TripApp.trip().arrive.name, TripApp.trip().depart.name, TripApp.trip().depart.lat]")
    check('機場只寫「Sapporo」→ 自動換成札幌新千歲機場（不是市區、也不是丘珠）', ap2[0] == ap2[1] == '札幌新千歲機場' and ap2[2] < 42.9, str(ap2))
    page2.click('[data-act=setAirport][data-k=depart]'); page2.wait_for_timeout(500)
    page2.fill('#aQ', 'CTS'); page2.wait_for_timeout(200)
    check('輸入機場代號 CTS 直接找到', page2.locator('#aRes .result').first.inner_text().startswith('札幌新千歲機場'))
    page2.click('[data-mact=close]')
    page2.evaluate("(()=>{const t=TripApp.trip();t.arrive=null;t.depart=null;t.days=4;TripApp.renderAll()})()")
    # 未排入的地點：一顆「加到行程」
    page2.evaluate("(()=>{const t=TripApp.trip();t.places.push(TripApp.C.sanitizePlace({name:'小樽運河',lat:43.1997,lng:140.9947,day:0}));TripApp.S.ui.dayFilter=0;TripApp.renderAll()})()"); page2.wait_for_timeout(300)
    oid = page2.evaluate("TripApp.trip().places.find(p=>p.name==='小樽運河').id")
    page2.click(f'.stop[data-id="{oid}"] [data-act=toDay]'); page2.wait_for_selector('.daygrid')
    check('未排入地點有「加到行程」→ 問加到哪一天', '小樽運河' in page2.inner_text('#modalBody'))
    page2.click('[data-mact=d2]'); page2.wait_for_timeout(400)
    check('加到第 2 天', page2.evaluate("TripApp.trip().places.find(p=>p.name==='小樽運河').day") == 2)
    page2.click(f'.stop[data-id="{oid}"] [data-act=focus]')
    page2.wait_for_timeout(500)
    check('地點視窗有「換一天」', page2.locator('.leaflet-popup [data-act=toDay]').count() == 1 and '換一天' in page2.inner_text('.leaflet-popup'))
    page2.screenshot(path=f'{OUT}/41_popup_today.png')
    # 從清單勾選第 3 天要去的地點
    page2.keyboard.press('Escape'); page2.evaluate("TripApp.map.closePopup(); TripApp.S.ui.dayFilter=0; TripApp.renderAll()"); page2.wait_for_timeout(300)
    page2.click('.day[data-day="3"] [data-act=pickForDay]'); page2.wait_for_selector('.pick-list')
    page2.screenshot(path=f'{OUT}/42_pick_for_day.png')
    before3 = page2.evaluate("TripApp.C.dayStops(TripApp.trip(),3).map(p=>p.id)")
    un = page2.evaluate("TripApp.trip().places.filter(p=>!p.day && !TripApp.C.isLodging(p)).map(p=>p.id)")
    check('勾選清單列出未排入的地點', len(un) == 0 or page2.locator(f'.pick-row input[value="{un[0]}"]').count() == 1, str(len(un)))
    page2.click(f'.pick-row:has(input[value="{oid}"])')
    if before3: page2.click(f'.pick-row:has(input[value="{before3[0]}"])')
    page2.click('[data-mact=ok]'); page2.wait_for_timeout(500)
    after3 = page2.evaluate("TripApp.C.dayStops(TripApp.trip(),3).map(p=>p.id)")
    check('勾選後：小樽運河移到第 3 天最後、取消勾的回到未排入', after3[-1] == oid and (not before3 or (before3[0] not in after3 and page2.evaluate(f"TripApp.trip().places.find(p=>p.id=='{before3[0]}').day") == 0)), str(after3))
    check('平常沒有拖曳把手（不會滑行程時誤拖）', page2.locator('.day .stop .grip').count() == 0)
    page2.evaluate("TripApp.S.ui.dayFilter=3; TripApp.S.ui.reorder=true; TripApp.renderAll()"); page2.wait_for_timeout(400)
    check('按「排序」後才有拖曳把手', page2.locator('.day[data-day="3"] .stop.can-drag .grip').count() == len(after3))
    page2.evaluate("document.querySelector('.day[data-day=\"3\"] .stop.can-drag').scrollIntoView({block:'center'})"); page2.wait_for_timeout(200)
    gr = page2.locator('.day[data-day="3"] .stop.can-drag .grip')
    b0 = gr.nth(0).bounding_box(); b1 = gr.nth(1).bounding_box()
    o0 = page2.evaluate("TripApp.C.dayStops(TripApp.trip(),3).map(p=>p.id)")
    page2.mouse.move(b0['x'] + 8, b0['y'] + 10); page2.mouse.down()
    for k in range(1, 11): page2.mouse.move(b0['x'] + 8, b0['y'] + 10 + (b1['y'] - b0['y'] + 14) * k / 10); page2.wait_for_timeout(16)
    page2.mouse.up(); page2.wait_for_timeout(300)
    o1 = page2.evaluate("TripApp.C.dayStops(TripApp.trip(),3).map(p=>p.id)")
    check('排序模式：按住把手拖曳就能調整前後', o1[:2] == [o0[1], o0[0]], str(o0[:2]) + '→' + str(o1[:2]))
    page2.evaluate("TripApp.S.ui.dayFilter=0; TripApp.S.ui.reorder=false; TripApp.renderAll()")
    # 地點分頁：每個地點顯示在第幾天、可改
    page2.click('#tabs button[data-tab=places]'); page2.wait_for_timeout(300)
    grp_txt = page2.evaluate(f"(()=>{{let e=document.querySelector('#tabBody .stop[data-id=\"{oid}\"]');while(e&&!e.classList.contains('pl-group'))e=e.previousElementSibling;return e?e.textContent:''}})()")
    check('地點分頁依天數分組，地點在「第 3 天」組、有「改天」按鈕', grp_txt.startswith('第 3 天') and page2.locator(f'.stop[data-id="{oid}"] .day-chip').inner_text().strip() == '改天', grp_txt)
    page2.click(f'.stop[data-id="{oid}"] .day-chip'); page2.wait_for_selector('.daygrid'); page2.click('[data-mact=d1]'); page2.wait_for_timeout(300)
    check('從地點分頁改到第 1 天', page2.evaluate(f"TripApp.trip().places.find(p=>p.id=='{oid}').day") == 1)
    page2.click('#tabs button[data-tab=plan]'); page2.wait_for_timeout(200)
    page2.evaluate("(()=>{const s=TripApp.S.data.settings;s.gkey='';TripApp.trip().depart=null;TripApp.trip().arrive=null;TripApp.renderAll()})()")
    page2.context.close()

    # 11) 重新整理後資料還在
    page.reload(); page.wait_for_selector('#tabBody'); page.wait_for_timeout(300)
    check('重新整理後資料保留', page.evaluate('TripApp.trip().places.length') == n1)

    # 12) 大檔：匯入 5000 筆 GeoJSON
    big = os.path.join(OUT, '大量地點.json')
    feats = [{'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [139.5 + (i % 100) * 0.006, 35.5 + (i // 100) * 0.006]}, 'properties': {'Title': f'地點{i}'}} for i in range(5000)]
    json.dump({'type': 'FeatureCollection', 'features': feats}, open(big, 'w'), ensure_ascii=False)
    page.click('#btnSettings'); page.click('[data-mact=newTrip]'); page.fill('#askIn', '大檔測試'); page.click('[data-mact=ok]')
    import time; t0 = time.time()
    page.set_input_files('#fileInput', big)
    wait_js(page, 'TripApp.trip().places.length >= 5000', 30000)
    dt = time.time() - t0
    check('大檔 5000 筆匯入', True, f'{dt:.1f} 秒（{os.path.getsize(big)//1024} KB）')
    t0 = time.time(); page.click('[data-act=autoplan]'); page.wait_for_timeout(200)
    page.evaluate('TripApp.trip().days'); dt2 = time.time() - t0
    check('5000 點自動排程不卡死', page.evaluate('TripApp.trip().places.every(p=>p.day>=1)'), f'{dt2:.1f} 秒')
    page.screenshot(path=f'{OUT}/12_big_file.png')

    # 13) v1.1：範例行程、時間表、文字行程、復原、CSP
    sctx = br.new_context(viewport={'width': 393, 'height': 852}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-TW',
                          user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
    sctx.route('**/*', handle)
    sp = sctx.new_page(); serr = []
    sp.on('pageerror', lambda e: serr.append(str(e)))
    sp.on('console', lambda m: serr.append(m.text) if m.type == 'error' else None)
    sp.goto(BASE); sp.wait_for_selector('.welcome')
    check('空白時顯示歡迎畫面與範例按鈕', sp.locator('[data-act=sample]').count() == 1)
    sp.locator('.welcome [data-act=help]').click(); sp.wait_for_selector('.help-row')
    check('使用說明', sp.locator('.help-row').count() >= 8)
    sp.screenshot(path=f'{OUT}/30_help.png'); sp.click('[data-mact=close]')
    check('iPhone Safari 未加主畫面 → 顯示提醒', sp.locator('.banner').count() == 1)
    sp.screenshot(path=f'{OUT}/14_welcome.png')
    sp.click('[data-act=sample]'); sp.wait_for_timeout(2500)
    body = sp.inner_text('#tabBody')
    check('範例行程：12 個地點排成 3 天', sp.evaluate('TripApp.trip().places.every(p=>p.day>=1)') and sp.evaluate('TripApp.trip().places.length') == 12)
    wait_js(sp, "TripApp.trip().places.filter(p=>p.photo).length >= 4", 15000); sp.wait_for_timeout(400)
    check('地點照片：維基百科找到淺草寺、晴空塔等的照片', sp.evaluate("TripApp.trip().places.filter(p=>p.photo).length") >= 4 and sp.locator('.thumb').count() >= 3, str(sp.evaluate("TripApp.trip().places.filter(p=>p.photo).map(p=>p.name)")))
    check('找不到照片的地點顯示分類圖示（不亂抓）', sp.evaluate("TripApp.trip().places.find(p=>p.name=='台場').photo") is None)
    check('時間表：顯示 09:00 出發與每站時間', '09:00 出發' in body and '回到住宿' in body and re.search(r'\d\d:\d\d–\d\d:\d\d', body) is not None)
    check('整天導航連結含中途點', 'waypoints=' in (sp.locator('.day-tools a').first.get_attribute('href') or ''))
    open_setup(sp)
    sp.fill('#dayStart', '08:00'); sp.dispatch_event('#dayStart', 'change'); sp.wait_for_timeout(300)
    check('改每天出門時間 → 時間表跟著變', '08:00 出發' in sp.inner_text('#tabBody'))
    sp.screenshot(path=f'{OUT}/15_sample_timeline.png')
    txt = sp.evaluate('TripApp.tripText()')
    check('文字行程含每天標題、時間、Google 連結', '【Day 1' in txt and '08:00 從住宿出發' in txt and 'google.com/maps' in txt, f'{len(txt)} 字')
    before = sp.evaluate('TripApp.trip().places.length')
    pid = sp.evaluate('TripApp.trip().places[0].id')
    sp.click(f'.stop[data-id="{pid}"] [data-act=edit]'); sp.click('[data-mact=del]'); sp.wait_for_timeout(200)
    check('刪除後出現「復原」按鈕', sp.locator('#toast button').count() == 1)
    sp.screenshot(path=f'{OUT}/16_undo_toast.png')
    sp.click('#toast button'); sp.wait_for_timeout(200)
    check('按復原 → 地點回來', sp.evaluate('TripApp.trip().places.length') == before)
    sp.click('#btnShare'); sp.click('[data-mact=text]'); sp.wait_for_selector('#txtOut')
    sp.screenshot(path=f'{OUT}/17_text_itinerary.png')
    check('v1.1 頁面沒有錯誤（含 CSP 違規）', not serr, '; '.join(serr[:3]))
    sctx.close()

    # 15) v1.3：分類圖示、打卡、營業時間、清單、主題、今天模式、天氣、面板拖曳
    vctx = br.new_context(viewport={'width': 393, 'height': 852}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-TW')
    vctx.route('**/*', handle)
    vp = vctx.new_page(); verr = []
    vp.on('pageerror', lambda e: verr.append(str(e)))
    vp.on('console', lambda m: verr.append(m.text) if m.type == 'error' else None)
    vp.goto(BASE); vp.wait_for_selector('.welcome', state='attached'); vp.click('[data-act=sample]'); vp.wait_for_timeout(2000)
    cats = vp.evaluate('Object.fromEntries(TripApp.trip().places.map(p=>[p.name,p.cat]))')
    check('分類自動判斷（淺草寺=寺廟、晴空塔=展望、築地=市場、teamLab=美術館）', cats['淺草寺'] == 'temple' and cats['東京晴空塔'] == 'view' and cats['築地場外市場'] == 'market' and cats['teamLab Planets'] == 'museum', str(cats)[:120])
    check('地圖標記顯示分類圖示、不再有擋畫面的號碼', vp.locator('.pin use[href="#i-c_temple"]').count() >= 1 and vp.locator('.pin em').count() == 0)
    vp.evaluate("document.querySelector('#map').classList.add('show-labels')")
    check('放大後地名標籤帶順序號碼', vp.locator('.leaflet-tooltip.plabel b').count() >= 10)
    vp.evaluate("document.querySelector('#map').classList.remove('show-labels')")
    # 營業時間警告：把每天出門時間改到 05:00 → 淺草寺 06:00 才開
    open_setup(vp)
    vp.fill('#dayStart', '04:30'); vp.dispatch_event('#dayStart', 'change'); vp.wait_for_timeout(300)
    check('營業時間衝突警告（太早到）', vp.locator('.warnline').count() >= 1, vp.locator('.warnline').first.inner_text() if vp.locator('.warnline').count() else '')
    open_setup(vp)
    vp.fill('#dayStart', '09:00'); vp.dispatch_event('#dayStart', 'change'); vp.wait_for_timeout(200)
    check('行程頁不再顯示停留與花費', '停留' not in vp.inner_text('#tabBody') and '預估總花費' not in vp.inner_text('#tabBody'))
    first = vp.evaluate('TripApp.C.dayStops(TripApp.trip(),1)[0].id')
    check('打卡功能已拿掉（行程列、地點視窗都沒有）', vp.locator('[data-act=toggleDone]').count() == 0)
    check('整天導航只剩圖示按鈕', '整天導航' not in vp.inner_text('#tabBody') and vp.locator('.day-tools a.icon-btn').count() >= 1)
    check('標題列沒有左上角圖案', vp.locator('#logo').count() == 0)
    vp.screenshot(path=f'{OUT}/19_categories_done.png')
    # 編輯分類
    vp.click(f'.stop[data-id="{first}"] [data-act=edit]')
    check('編輯地點沒有花費、天數、停留、用餐、打卡欄位', vp.locator('#eCost, #eDay, #eStay, #eMeal, #eDone').count() == 0)
    vp.click('.catopt[data-cat=food]'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(150)
    check('編輯時可改分類', vp.evaluate(f'TripApp.trip().places.find(p=>p.id=="{first}").cat') == 'food')
    # 地點分頁分類篩選
    vp.click('#tabs button[data-tab=places]'); vp.click('[data-act=catFilter][data-c=temple]'); vp.wait_for_timeout(150)
    n_t = vp.locator('#tabBody .stop').count()
    check('地點分頁可依分類篩選', n_t == sum(1 for v in vp.evaluate('TripApp.trip().places.map(p=>p.cat)') if v == 'temple') and n_t >= 1, f'{n_t} 個')
    vp.screenshot(path=f'{OUT}/20_places_filter.png')
    # 清單：沒有行李
    vp.click('#tabs button[data-tab=list]'); vp.wait_for_timeout(150)
    check('清單是預訂、分帳、許願（行李拿掉）', vp.locator('[data-act=listSeg]').count() == 3 and '行李' not in vp.inner_text('.segbar'))
    # 主題切換（每趟旅程）
    vp.click('#btnSettings'); vp.click('.themeopt[data-theme=neon]'); vp.wait_for_timeout(150)
    check('主題預覽即時套用', vp.evaluate('document.documentElement.dataset.theme') == 'neon')
    vp.screenshot(path=f'{OUT}/22_theme_picker.png')
    vp.click('[data-mact=ok]'); vp.wait_for_timeout(200)
    vp.click('#tabs button[data-tab=plan]'); vp.wait_for_timeout(300)
    vp.screenshot(path=f'{OUT}/23_theme_neon.png')
    # 另一趟旅程用不同主題
    vp.evaluate("(()=>{})()")
    vp.select_option('#tripSelect', index=0); vp.wait_for_timeout(200)
    check('切換到另一趟旅程 → 主題回到該旅程設定', vp.evaluate('document.documentElement.dataset.theme') in ('clean', 'night'))
    vp.select_option('#tripSelect', index=1); vp.wait_for_timeout(200)
    check('切回範例旅程 → 霓虹主題', vp.evaluate('document.documentElement.dataset.theme') == 'neon')
    for th in ['washi', 'tide', 'relic']:
        vp.click('#btnSettings'); vp.click(f'.themeopt[data-theme={th}]'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(250)
        vp.screenshot(path=f'{OUT}/24_theme_{th}.png')
    # 新主題：觀光繪地圖、機械紀錄（風格底圖連不到時要退回一般地圖）
    for th in ['illust', 'nier']:
        vp.click('#btnSettings'); vp.click(f'.themeopt[data-theme={th}]'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(300)
        check(f'{th} 主題切換有過場動畫', vp.locator('#themeFx').count() == 1)
        for _ in range(40):
            if vp.evaluate('!!(window.__vecFail || window.__vecFirstMs) && !document.querySelector(".leaflet-tile-pane img.leaflet-tile")'): break
            vp.wait_for_timeout(500)
        st = vp.evaluate("[document.documentElement.dataset.theme, document.documentElement.dataset.style, !!window.maplibregl, document.querySelectorAll('.leaflet-tile-pane img.leaflet-tile').length, window.__vecFail||'', (window.__vecErrs||[]).slice(0,3)]")
        check(f'{th} 主題套用、風格底圖載入完成後移除一般圖磚', st[0] == th and st[2] and st[3] == 0 and st[4] == '' and vp.evaluate("document.documentElement.classList.contains('vec-ready') && !!document.querySelector('.leaflet-tile-pane canvas')"), str(st))
        vp.screenshot(path=f'{OUT}/24_theme_{th}.png')
        vp.evaluate("document.querySelector('#tabs button[data-tab=plan]').click()"); vp.wait_for_timeout(300)
        vp.evaluate("document.getElementById('tabBody').scrollTop = 420"); vp.wait_for_timeout(200)
        vp.screenshot(path=f'{OUT}/24_theme_{th}_panel.png')
        vp.evaluate("window.__vecFail=''; window.__vecFirstMs=0")
    vp.click('#btnSettings'); vp.click('.themeopt[data-theme=relic]'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(300)
    # 今天模式＋天氣：出發日設成今天
    import datetime
    today = datetime.datetime.now().strftime('%Y-%m-%d')
    open_setup(vp)
    vp.fill('#startDate', today); vp.dispatch_event('#startDate', 'change'); vp.wait_for_timeout(400)
    vp.reload(); vp.wait_for_selector('#tabBody'); vp.wait_for_timeout(1500)
    body = vp.inner_text('#tabBody')
    check('今天模式：顯示「今天是 DAY 01」與下一站', ('今天是第 1 天' in body or '今天是DAY01' in body.replace(' ', '')) and ('下一站' in body or '都走完了' in body))
    check('今天模式：自動只看今天', vp.evaluate('TripApp.S.ui.dayFilter') == 1)
    check('天氣：顯示預報（Open-Meteo）', vp.locator('.wx').count() >= 1 and '8°/14°' in vp.inner_text('.wx'), vp.inner_text('.wx') if vp.locator('.wx').count() else '')
    vp.screenshot(path=f'{OUT}/25_today_weather.png')
    # 面板拖曳
    h0 = vp.evaluate("document.querySelector('#panel').getBoundingClientRect().height")
    hb = vp.locator('#sheetHandle').bounding_box()
    x, y = hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2
    vp.mouse.move(x, y); vp.mouse.down()
    for k in range(1, 11): vp.mouse.move(x, y + 30 * k); vp.wait_for_timeout(16)
    vp.mouse.up(); vp.wait_for_timeout(500)
    h1 = vp.evaluate("document.querySelector('#panel').getBoundingClientRect().height")
    check('面板往下拖 → 變矮（地圖變大）', h1 < h0 - 100, f'{h0:.0f}px → {h1:.0f}px')
    vp.screenshot(path=f'{OUT}/26_sheet_dragged.png')
    hb = vp.locator('#sheetHandle').bounding_box(); x, y = hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2
    vp.mouse.move(x, y); vp.mouse.down()
    for k in range(1, 16): vp.mouse.move(x, y - 40 * k); vp.wait_for_timeout(16)
    vp.mouse.up(); vp.wait_for_timeout(500)
    h2 = vp.evaluate("document.querySelector('#panel').getBoundingClientRect().height")
    check('面板往上拖 → 變高', h2 > h1 + 200, f'{h1:.0f}px → {h2:.0f}px')
    vp.reload(); vp.wait_for_selector('#tabBody'); vp.wait_for_timeout(600)
    h3 = vp.evaluate("document.querySelector('#panel').getBoundingClientRect().height")
    check('重新整理後記住面板高度', abs(h3 - h2) < 30, f'{h3:.0f}px')
    # v1.4：附近搜尋、行事曆
    vp.click('#tabs button[data-tab=places]'); vp.click('[data-act=catFilter][data-c=""]')
    sid = vp.evaluate("TripApp.trip().places.find(p=>p.name=='淺草寺').id")
    vp.evaluate(f"document.querySelector('[data-act=focus][data-id=\"{sid}\"]').click()"); vp.wait_for_timeout(700)
    vp.click('.leaflet-popup [data-act=nearbyFrom]'); vp.wait_for_timeout(300)
    vp.click('[data-act=nearbyKind][data-k=food]'); vp.wait_for_timeout(1500)
    nb = vp.inner_text('#tabBody')
    check('附近搜尋：從淺草寺找餐廳，中文名優先、依距離排序', '淺草今半' in nb and '大黒家天麩羅' in nb and nb.index('大黒家天麩羅') < nb.index('Asakusa Kagetsudo'), nb[:80].replace('\n', ' '))
    check('附近結果標在地圖上', vp.locator('.npin').count() == 3)
    before = vp.evaluate('TripApp.trip().places.length')
    vp.locator('[data-act=nearbyAdd]').first.click(); vp.wait_for_timeout(200)
    added = vp.evaluate('TripApp.trip().places[TripApp.trip().places.length-1]')
    check('附近結果一鍵加入（分類＝餐廳）', vp.evaluate('TripApp.trip().places.length') == before + 1 and added['cat'] == 'food', added['name'])
    check('附近結果自動帶入每週營業時間', added.get('hoursWeek') and added['hoursWeek'][1] == '11:30-21:30')
    vp.screenshot(path=f'{OUT}/27_nearby.png')
    # 有 Google 金鑰時改用 Google 附近搜尋（評分、類型）
    vp.evaluate("TripApp.S.data.settings.gkey='AIzaFAKE-nearby'")
    vp.click('[data-act=nearbyKind][data-k=cafe]'); vp.wait_for_timeout(300); vp.click('[data-act=nearbyKind][data-k=food]'); vp.wait_for_timeout(1200)
    nb2 = vp.inner_text('#tabBody')
    check('有金鑰時附近搜尋用 Google（含評分、來源標示）', '測試拉麵 淺草店' in nb2 and '★4.3' in nb2 and 'Google 地圖' in nb2, nb2[:120].replace('\n', ' '))
    vp.evaluate("TripApp.S.data.settings.gkey=''")
    vp.click('#btnShare'); vp.wait_for_selector('[data-mact=ics]')
    with vp.expect_download() as dl:
        vp.click('[data-mact=ics]')
    dname = dl.value.suggested_filename
    vp.wait_for_timeout(300)
    check('行事曆檔名＝旅程名稱.ics', dname.endswith('.ics') and '東京' in dname, dname)
    ics = vp.evaluate('TripApp.S.ui.lastIcs || ""')
    check('匯出行事曆 .ics（每站一個事件、含時間）', ics.count('BEGIN:VEVENT') >= 12 and 'DTSTART:' in ics, f"{ics.count('BEGIN:VEVENT')} 個事件")
    vp.click('[data-mact=close]')
    # v1.5：拖曳排序
    vp.click('#tabs button[data-tab=plan]'); vp.wait_for_timeout(200)
    vp.click('[data-act=filter][data-d="2"]'); vp.wait_for_timeout(200)
    vp.click('[data-act=reorder]'); vp.wait_for_timeout(200)
    order0 = vp.evaluate('TripApp.C.dayStops(TripApp.trip(),2).map(p=>p.name)')
    grips = vp.locator('.day .stop.can-drag .grip')
    vp.evaluate("document.querySelectorAll('.day .stop.can-drag')[0].scrollIntoView({block:'start'})"); vp.wait_for_timeout(200)
    g0 = grips.nth(0).bounding_box(); g1 = grips.nth(1).bounding_box()
    vp.mouse.move(g0['x'] + 8, g0['y'] + 10); vp.mouse.down()
    steps = 10
    for k in range(1, steps + 1): vp.mouse.move(g0['x'] + 8, g0['y'] + 10 + (g1['y'] - g0['y'] + 12) * k / steps); vp.wait_for_timeout(16)
    vp.mouse.up(); vp.wait_for_timeout(300)
    order1 = vp.evaluate('TripApp.C.dayStops(TripApp.trip(),2).map(p=>p.name)')
    check('拖曳排序：把第 1 站拖到第 2 站之後', order1[:3] == [order0[1], order0[0], order0[2]], ' → '.join(order0[:3]) + ' ⇒ ' + ' → '.join(order1[:3]))
    vp.screenshot(path=f'{OUT}/28_reorder_mode.png')
    vp.click('#toast button'); vp.wait_for_timeout(200)
    check('拖曳排序可復原', vp.evaluate('TripApp.C.dayStops(TripApp.trip(),2).map(p=>p.name)') == order0)
    vp.click('[data-act=reorder]')
    # v1.7：每晚不同住宿
    vp.click('[data-act=filter][data-d="0"]'); vp.wait_for_timeout(200)
    vp.locator('[data-act=dayHotel][data-d="2"]').first.click(); vp.wait_for_selector('#hSel')
    vp.select_option('#hSel', label='台場'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(300)
    check('設定 Day 2 晚上住宿', vp.evaluate("TripApp.trip().dayBase[2] && TripApp.trip().dayBase[2].name") == '台場')
    vp.click('[data-act=autoplan]'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(800)
    e3 = vp.evaluate("(()=>{const e=TripApp.C.dayEnds(TripApp.trip(),3);return [e.start.name,e.end.name]})()")
    check('Day 3 從台場出發、回到預設住宿', e3 == ['台場', '新宿站附近飯店'], str(e3))
    body = vp.inner_text('#tabBody')
    check('時間表顯示「入住」與「退房」', '入住' in body and '退房' in body)
    check('地圖顯示兩間住宿標記', vp.locator('.pin.base').count() == 2)
    txt = vp.evaluate('TripApp.tripText()')
    check('文字行程含每晚住宿', 'Day 2 晚上住：台場' in txt and '入住 台場' in txt)
    vp.screenshot(path=f'{OUT}/29_multi_hotel.png')
    # v1.8：導航 App 選擇
    vp.click('#tabs button[data-tab=plan]'); vp.wait_for_timeout(200)
    nav = vp.locator('.leg a.navlink').first
    nav.scroll_into_view_if_needed(); nav.click(); vp.wait_for_selector('.navpick')
    ap = vp.get_attribute('.navpick [data-pick=apple]', 'href'); gg = vp.get_attribute('.navpick [data-pick=google]', 'href')
    check('按導航 → 詢問 Apple 地圖或 Google 地圖', ap.startswith('https://maps.apple.com/?saddr=') and 'dirflg=' in ap and gg.startswith('https://www.google.com/maps/dir/'))
    vp.screenshot(path=f'{OUT}/31_nav_choice.png')
    vp.check('#navRemember')
    with vctx.expect_page() as newp:
        vp.click('.navpick [data-pick=apple]')
    newp.value.close()
    vp.wait_for_timeout(200)
    check('記住選擇 Apple 地圖', vp.evaluate('TripApp.S.data.settings.navApp') == 'apple')
    reqs = []
    vctx.on('request', lambda r: reqs.append(r.url) if 'maps.apple.com' in r.url or 'google.com/maps' in r.url else None)
    with vctx.expect_page() as newp2:
        vp.locator('.leg a.navlink').first.click()
    vp.wait_for_timeout(300); newp2.value.close()
    check('之後按導航直接開 Apple 地圖（不再詢問）', any('maps.apple.com' in u for u in reqs) and vp.locator('.navpick').count() == 0, (reqs or [''])[0][:60])
    # v1.9：貼文字變行程
    vp.click('#tabs button[data-tab=add]'); vp.wait_for_timeout(200)
    vp.click('[data-act=itinToggle]')
    vp.fill('#itinInput', open(os.path.join(FIX, 'chatgpt_zh.txt'), encoding='utf8').read().replace('澀谷十字路口', '找不到的地方'))
    vp.click('[data-act=itinParse]'); vp.wait_for_selector('.itin-day')
    check('貼上 ChatGPT 行程 → 解析出 3 天', vp.locator('.itin-day').count() == 3 and vp.input_value('#itinCity') == '東京')
    vp.screenshot(path=f'{OUT}/32_itin_preview.png')
    vp.uncheck('[data-itin="2:4"]')  # 取消 SHIBUYA SKY
    vp.select_option('#itinTarget', 'new')
    vp.click('[data-act=itinRun]')
    wait_js(vp, "!!(TripApp.S.ui.itin && TripApp.S.ui.itin.done)", 40000); vp.wait_for_timeout(300)
    dd = vp.evaluate("[1,2,3].map(d=>TripApp.C.dayStops(TripApp.trip(),d).map(p=>p.name))")
    check('建立新旅程並排進對應天數', dd[0][:2] == ['淺草寺', '淺草今半'] and dd[2][0] == '築地場外市場' and 'SHIBUYA SKY' not in sum(dd, []), str(dd))
    check('找不到的地點列出來', '找不到的地方' in vp.inner_text('#tabBody'))
    vp.screenshot(path=f'{OUT}/33_itin_done.png')
    vp.click('[data-act=itinView]'); vp.wait_for_timeout(500)
    # v1.10：地圖 ⇄ 清單連動
    vp.click('#tabs button[data-tab=plan]'); vp.click('[data-act=filter][data-d="0"]'); vp.wait_for_timeout(300)
    vp.evaluate("document.querySelector('#tabBody').scrollTop = 0"); vp.wait_for_timeout(200)
    vp.evaluate("(()=>{const b=document.querySelector('#tabBody');const r=b.querySelectorAll('.stop[data-id]')[5];b.scrollTop += r.getBoundingClientRect().top - b.getBoundingClientRect().top;})()")
    vp.wait_for_timeout(900)
    hl = vp.evaluate("(document.querySelector('.leaflet-marker-icon.hl')||{}).title || ''")
    act = vp.evaluate("(()=>{const r=document.querySelector('#tabBody .stop.active');return r? r.querySelector('a').textContent:''})()")
    check('捲動清單 → 地圖突顯同一站', hl != '' and hl == act, f'{act} / {hl}')
    vp.screenshot(path=f'{OUT}/34_list_sync.png')
    # v1.28.1：捲到下面「未排入」的地點時，地圖不跟著跑
    vp.evaluate("(()=>{const t=TripApp.trip();window.__bak=JSON.stringify(t.places.map(p=>[p.id,p.day,p.order]));const last=TripApp.C.dayStops(t,t.days);last.forEach(p=>{p.day=0});TripApp.renderAll()})()"); vp.wait_for_timeout(300)
    un = vp.evaluate("(()=>{const ids=new Set(TripApp.trip().places.filter(p=>!(p.day>0)).map(p=>p.id));return [...document.querySelectorAll('#tabBody .stop[data-id]')].filter(r=>ids.has(r.dataset.id)).length})()")
    c0 = vp.evaluate("JSON.stringify(TripApp.map.getCenter())") if vp.evaluate("!!TripApp.map") else ''
    vp.evaluate("(()=>{const b=document.querySelector('#tabBody');b.scrollTop=b.scrollHeight})()"); vp.wait_for_timeout(900)
    act_un = vp.evaluate("(()=>{const r=document.querySelector('#tabBody .stop.active');if(!r)return false;const p=TripApp.trip().places.find(x=>x.id===r.dataset.id);return !!p && !(p.day>0)})()")
    c1 = vp.evaluate("JSON.stringify(TripApp.map.getCenter())") if c0 else ''
    check('行程分頁捲到未排入地點 → 地圖不動、不突顯未排入', un >= 1 and not act_un and c0 == c1, f'未排入 {un} 個；{c0} → {c1}')
    vp.screenshot(path=f'{OUT}/34b_list_unscheduled.png')
    vp.evaluate("(()=>{const m=new Map(JSON.parse(window.__bak).map(a=>[a[0],a]));TripApp.trip().places.forEach(p=>{const a=m.get(p.id);if(a){p.day=a[1];p.order=a[2]}});TripApp.renderAll()})()"); vp.wait_for_timeout(300)
    pid = vp.evaluate("TripApp.C.dayStops(TripApp.trip(),1)[0].id")
    nm = vp.evaluate(f"TripApp.trip().places.find(p=>p.id=='{pid}').name")
    vp.evaluate(f"document.querySelector('.leaflet-marker-icon[title=\"{nm}\"]').click()"); vp.wait_for_timeout(900)
    vis = vp.evaluate(f"(()=>{{const r=document.querySelector('#tabBody .stop[data-id=\"{pid}\"]').getBoundingClientRect();const b=document.querySelector('#tabBody').getBoundingClientRect();return r.top>=b.top-2 && r.bottom<=b.bottom+2}})()")
    check('點地圖標記 → 清單捲到那張卡片', vis and vp.locator('.leaflet-popup').count() == 1, nm)
    # v1.11：預訂與分帳
    import datetime as _dt
    td = _dt.datetime.now().strftime('%Y-%m-%d')
    vp.click('#tabs button[data-tab=list]'); vp.click('[data-act=listSeg][data-k=book]'); vp.wait_for_timeout(150)
    vp.click('[data-act=bkEdit][data-id=""]'); vp.wait_for_selector('#bk_title')
    vp.fill('#bk_title', 'BR198 桃園→成田'); vp.fill('#bk_date', td); vp.fill('#bk_time', '08:30'); vp.fill('#bk_code', 'ABC123'); vp.fill('#bk_cost', '12000')
    vp.click('[data-mact=ok]'); vp.wait_for_timeout(200)
    vp.click('[data-act=bkEdit][data-id=""]'); vp.click('#bkType .catopt[data-cat=hotel]'); vp.fill('#bk_title', '新宿華盛頓飯店'); vp.fill('#bk_date', td); vp.fill('#bk_time', '15:00')
    vp.click('[data-mact=ok]'); vp.wait_for_timeout(200)
    check('新增預訂（機票、住宿）', vp.evaluate('TripApp.trip().bookings.length') == 2 and 'ABC123' in vp.inner_text('#tabBody'))
    vp.screenshot(path=f'{OUT}/35_bookings.png')
    vp.click('#tabs button[data-tab=plan]'); vp.wait_for_timeout(300)
    check('預訂出現在當天行程', vp.locator('.bkchip').count() == 2 and '入住 新宿華盛頓飯店' in vp.inner_text('#tabBody'))
    vp.click('[data-act=filter][data-d="0"]'); vp.wait_for_timeout(200)
    check('今天在旅程中 → 出現「今天」按鈕', vp.locator('.chip.today').count() == 1 or not vp.evaluate('!!TripApp.trip().startDate'))
    vp.click('#tabs button[data-tab=list]'); vp.click('[data-act=listSeg][data-k=split]'); vp.wait_for_timeout(150)
    for nm in ['Amy', 'Bob']:
        vp.fill('#memInput', nm); vp.press('#memInput', 'Enter'); vp.wait_for_timeout(100)
    vp.fill('#exTitle', '晚餐'); vp.fill('#exAmount', '3000'); vp.select_option('#exPayer', '我'); vp.click('[data-act=exAdd]'); vp.wait_for_timeout(150)
    vp.fill('#exTitle', '計程車'); vp.fill('#exAmount', '1000'); vp.select_option('#exPayer', 'Amy')
    vp.uncheck('#exSplit input[value="我"]'); vp.click('[data-act=exAdd]'); vp.wait_for_timeout(200)
    st = vp.inner_text('#tabBody')
    check('分帳：3 人、2 筆、算出誰該給誰', vp.evaluate('TripApp.trip().expenses.length') == 2 and 'Bob' in st and '怎麼還最省事' in st, st[st.find('怎麼還'):st.find('怎麼還') + 60].replace('\n', ' '))
    tr = vp.evaluate("TripApp.C.settle(TripApp.trip().members, TripApp.trip().expenses).transfers.map(x=>x.from+'>'+x.to+':'+x.amount)")
    check('結算正確（Amy 給我 500、Bob 給我 1500）', sorted(tr) == ['Amy>我:500', 'Bob>我:1500'], str(tr))
    vp.screenshot(path=f'{OUT}/36_split.png')
    # 備註標記匯入：第幾晚住宿、午／晚餐
    vp.click('#btnSettings'); vp.click('[data-mact=newTrip]'); vp.fill('#askIn', '北海道備註'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(300)
    vp.set_input_files('#fileInput', os.path.join(FIX, '北海道_備註標記.json')); vp.wait_for_timeout(800)
    info = vp.evaluate("(()=>{const t=TripApp.trip();return {d:t.days,h1:t.dayBase[1]&&t.dayBase[1].name,h3:t.dayBase[3]&&t.dayBase[3].name,n:t.places.length,meal:t.places.filter(p=>p.meal).map(p=>p.name+':'+p.meal+':'+p.day)}})()")
    check('備註「第1-2晚」「第3晚」設成住宿，天數自動變 4', info['h1'] == 'JR Tower 日航' and info['h3'] == '洞爺湖飯店' and info['d'] == 4 and info['n'] == 8, str(info))
    check('備註「D1 晚餐」「午餐」標成用餐', '羊八:dinner:1' in info['meal'] and any(x.startswith('湯咖哩 GARAKU:lunch') for x in info['meal']), str(info['meal']))
    vp.click('#tabs button[data-tab=plan]'); vp.click('[data-act=autoplan]'); vp.wait_for_timeout(300)
    if vp.locator('#modal:not([hidden]) [data-mact=ok]').count(): vp.click('[data-mact=ok]')
    vp.wait_for_timeout(800)
    d1 = vp.evaluate('TripApp.C.dayStops(TripApp.trip(),1).map(p=>p.name)')
    check('Day 1 晚餐（羊八）排在最後', d1 and d1[-1] == '羊八', str(d1))
    check('洞爺湖的點排在住洞爺湖前後（Day 3/4）', vp.evaluate("TripApp.trip().places.find(p=>p.name=='昭和新山').day") in (3, 4))
    vp.screenshot(path=f'{OUT}/37_note_tags.png')
    # 天數多時晶片換行，不用左右滑
    open_setup(vp)
    for _ in range(8): vp.click('[data-act=days][data-d="1"]')
    vp.wait_for_timeout(300)
    box = vp.evaluate("(()=>{const c=document.querySelector('.route-bar .chips');return [c.scrollWidth,c.clientWidth,c.getBoundingClientRect().height]})()")
    check('12 天的天數膠囊維持一行（橫向滑動，不多佔一排）', box[2] < 62 and box[0] > box[1], str(box))
    dot = vp.evaluate("getComputedStyle(document.querySelector('.route-bar .chip[data-d=\"1\"] b')).color")
    check('天數膠囊的數字用當天顏色（HTML 屬性沒壞）', dot not in ('rgba(0, 0, 0, 0)', 'transparent') and vp.locator('.route-bar .chip[data-d="1"] b').inner_text() == '1', dot)
    vp.locator('.route-bar').scroll_into_view_if_needed(); vp.screenshot(path=f'{OUT}/38_day_chips.png')
    # 刪除某一天
    nd = vp.evaluate('TripApp.trip().days')
    vp.locator('[data-act=dayMenu][data-d="2"]').click(); vp.click('[data-mact=remove]'); vp.wait_for_timeout(300)
    check('刪除第 2 天：天數 −1、該天地點回到未排', vp.evaluate('TripApp.trip().days') == nd - 1)
    vp.click('#toast button'); vp.wait_for_timeout(300)
    check('刪除天數可以復原', vp.evaluate('TripApp.trip().days') == nd)
    check('v1.3 頁面沒有錯誤', not verr, '; '.join(verr[:3]))
    # 機票匯入（假機票，中文檔名）：Amadeus 範本 → 預訂、機場、出發日、出門時間
    vp.click('#btnSettings'); vp.click('[data-mact=newTrip]'); vp.fill('#askIn', '東京機票測試'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(300)
    vp.evaluate("(()=>{TripApp.S.data.settings.home={name:'台北車站',lat:25.0478,lng:121.517}; TripApp.S.data.settings.checkin=150;})()")
    vp.evaluate("document.querySelector('#tabs button[data-tab=add]').click()"); vp.wait_for_timeout(300)
    vp.set_input_files('#ticketInput', os.path.join(FIX, '假機票_Amadeus_TPE-NRT.pdf'))
    vp.wait_for_selector('.tk-seg', timeout=20000)
    segs = vp.locator('.tk-seg').all_inner_texts()
    check('機票 PDF：讀到去程、回程兩段（Amadeus 範本）', len(segs) == 2 and 'CI100' in segs[0] and '成田' in segs[0] and 'T2' in segs[0] and 'CI101' in segs[1], ' | '.join(segs))
    vp.screenshot(path=f'{OUT}/40_ticket_confirm.png')
    vp.click('[data-mact=ok]'); vp.wait_for_timeout(600)
    tk = vp.evaluate("(()=>{const t=TripApp.trip();return {sd:t.startDate,days:t.days,arr:t.arrive&&t.arrive.name,at:t.arriveTime,dep:t.depart&&t.depart.name,dt:t.departTime,bk:(t.bookings||[]).filter(b=>b.type==='flight').map(b=>b.title+'|'+b.code),fl:t.flights&&[t.flights.out.length,t.flights.ret.length]}})()")
    check('匯入後：出發日 3/1、6 天、去回程機場與時間、兩筆航班預訂', tk['sd'] == '2027-03-01' and tk['days'] == 6 and '成田' in (tk['arr'] or '') and tk['at'] == '12:25' and tk['dt'] == '13:40' and len(tk['bk']) == 2 and 'TST9QZ' in tk['bk'][0], str(tk))
    vp.evaluate("document.querySelector('#tabs button[data-tab=plan]').click()"); vp.wait_for_timeout(500)
    d1 = vp.locator('.day[data-day="1"]').inner_text()
    check('第 1 天：從家出門、桃園 T2 05:40 報到、CI100 航班列', '出門' in d1 and '05:40 報到' in d1 and 'CI100' in d1 and '桃園機場' in d1, d1.replace('\n', ' ')[:160])
    d6 = vp.locator('.day[data-day="6"]').inner_text()
    check('最後一天：CI101 航班與到家時間', 'CI101' in d6 and '到家' in d6, d6.replace('\n', ' ')[:160])
    vp.locator('.day[data-day="1"]').scroll_into_view_if_needed(); vp.screenshot(path=f'{OUT}/41_ticket_day1.png')
    # 登機證截圖（QR 條碼）
    vp.evaluate("document.querySelector('#tabs button[data-tab=add]').click()"); vp.wait_for_timeout(300)
    vp.set_input_files('#ticketInput', os.path.join(FIX, '假登機證_QR.png'))
    vp.wait_for_selector('.tk-seg', timeout=20000)
    qs = vp.locator('.tk-seg').all_inner_texts()
    check('登機證截圖：解出條碼 CI100 TPE→NRT、座位 41C', len(qs) == 1 and 'CI100' in qs[0] and '41C' in qs[0] and '成田' in qs[0], ' | '.join(qs))
    vp.click('[data-mact=close]')
    # 風格底圖連不到 → 退回一般地圖
    OFM['mode'] = 'fail'
    vp.evaluate("window.__vecFail=''")
    vp.click('#btnSettings'); vp.click('.themeopt[data-theme=illust]'); vp.click('[data-mact=ok]'); vp.wait_for_timeout(300)
    for _ in range(40):
        if vp.evaluate('!!window.__vecFail'): break
        vp.wait_for_timeout(500)
    fb = vp.evaluate("[window.__vecFail||'', document.querySelectorAll('.leaflet-tile-pane img.leaflet-tile').length]")
    check('風格底圖連不到時，自動退回一般地圖（不會一片空白）', fb[0] != '' and fb[1] > 0, str(fb))
    OFM['mode'] = 'ok'
    vctx.close()

    # 15) 帳號版（Google 登入、備份、邀請、加入、移除）：Firebase 用記憶體假資料代替，跨重新整理保留
    FAKE_AUTH = r"""(()=>{
      const K='__fa', clone=(o)=>JSON.parse(JSON.stringify(o));
      let st; try{st=JSON.parse(localStorage.getItem(K))}catch(e){} st=st||{docs:{},user:null};
      const sv=()=>localStorage.setItem(K,JSON.stringify(st));
      let mineCb=null, invCb=null;
      const fire=()=>setTimeout(()=>{const u=st.user;if(!u)return;
        if(mineCb)mineCb(Object.entries(st.docs).filter(([i,d])=>d.memberUids.includes(u.uid)).map(([id,d])=>({id,doc:clone(d),pending:false})),false);
        if(invCb)invCb(Object.entries(st.docs).filter(([i,d])=>d.memberEmails.includes(u.email)&&!d.memberUids.includes(u.uid)).map(([id,d])=>({id,name:JSON.parse(d.data).name,ownerEmail:d.ownerEmail})));},0);
      window.__FA={get st(){return st},set(fn){fn(st);sv();fire()},pushes:0,creates:0};
      const perm=()=>{const e=new Error('Missing or insufficient permissions.');e.code='permission-denied';return e};
      function wrap(real){
        let loaded=false; const O=real.ops;
        const need=()=>{if(!st.user)throw new Error('還沒登入');return st.user};
        const tx=async(id,build)=>{const u=need();const d=st.docs[id];if(!d)throw new Error('找不到');const p=build(clone(d),u);if(p){Object.assign(d,p);sv();fire()}return !!p};
        return {ops:O,BUILTIN:null,allowed:(c)=>!!(c&&['trip-map-sync','fake-proj'].includes(c.projectId)),get loaded(){return loaded},
          init:async()=>{loaded=true;return true}, user:()=>st.user, onUser:()=>()=>{},
          signIn:async()=>{st.user=window.__FA_NEXT||{uid:'uid_ken',email:'ken@gmail.com',name:'Ken'};sv();return st.user},
          signOut:async()=>{mineCb=invCb=null;st.user=null;sv()},
          create:async(t)=>{const u=need();window.__FA.creates++;if(st.docs[t.id])throw perm();st.docs[t.id]=O.create(JSON.stringify(t),t.updatedAt,u.uid,u.email,Date.now());sv();fire()},
          push:async(t)=>{const u=need();const d=st.docs[t.id];if(!d||!d.memberUids.includes(u.uid))throw perm();window.__FA.pushes++;Object.assign(d,O.content(JSON.stringify(t),t.updatedAt,u.uid,Date.now()));sv();fire()},
          pushIf:async(t,exp)=>{const u=need();const d=st.docs[t.id];if(!d||!d.memberUids.includes(u.uid))throw perm();if((d.updatedAt||0)!==(exp||0))return{ok:false,remote:JSON.parse(d.data),updatedAt:d.updatedAt||0};window.__FA.pushes++;Object.assign(d,O.content(JSON.stringify(t),t.updatedAt,u.uid,Date.now()));sv();fire();return{ok:true}},
          invite:(id,e)=>tx(id,(d,u)=>{if(d.owner!==u.uid)throw perm();return O.invite(d,e)}),
          cancelInvite:(id,e)=>tx(id,(d,u)=>{if(d.owner!==u.uid)throw perm();return O.cancelInvite(d,e)}),
          removeMember:(id,x)=>tx(id,(d,u)=>{if(d.owner!==u.uid)throw perm();return O.removeMember(d,x)}),
          join:(id)=>tx(id,(d,u)=>{if(!d.memberEmails.includes(u.email))throw perm();return O.join(d,u.uid,u.email)}),
          leave:(id)=>tx(id,(d,u)=>O.leave(d,u.uid,u.email)), decline:(id)=>tx(id,(d,u)=>O.leave(d,u.uid,u.email)),
          remove:async(id)=>{const u=need();if(!st.docs[id]||st.docs[id].owner!==u.uid)throw perm();delete st.docs[id];sv();fire()},
          fetchOne:async(id)=>{if(!st.docs[id])throw perm();return clone(st.docs[id])},
          watchMine:(cb)=>{mineCb=cb;fire()}, watchInvites:(cb)=>{invCb=cb;fire()}, stopAll:()=>{mineCb=invCb=null}};
      }
      let v; Object.defineProperty(window,'TripAuth',{configurable:true,get(){return v},set(x){v=wrap(x)}});
    })()"""
    FBCFG = "{apiKey:'AIzaFAKE',projectId:'fake-proj',appId:'1:2:web:3'}"
    actx = br.new_context(viewport={'width': 393, 'height': 852}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='zh-TW')
    actx.route('**/*', handle); actx.add_init_script(FAKE_AUTH)
    ap = actx.new_page(); aerr = []
    ap.on('pageerror', lambda e: aerr.append(str(e)))
    ap.on('console', lambda m: aerr.append(m.text) if m.type == 'error' else None)
    ap.goto(BASE); ap.wait_for_selector('.welcome'); ap.click('[data-act=sample]'); ap.wait_for_timeout(2000)
    ap.evaluate("document.querySelectorAll('.banner [data-act=close], .banner .x').forEach(b=>b.click())")
    ap.evaluate(f"(()=>{{TripApp.S.data.settings.fbConfig={FBCFG};TripApp.S.data.settings.photos=false;TripApp.renderAll()}})()")
    ap.click('#btnSettings'); ap.wait_for_timeout(200)
    check('帳號：設定裡有「用 Google 帳號登入」（不登入也能用）', ap.locator('#acctBox [data-mact=login]').count() == 1)
    check('帳號：試驗用的「測試 Google 登入」已拿掉', ap.locator('[data-mact=loginTest]').count() == 0)
    check('帳號：登入按鈕說明只用到 email 和名字', '拿不到密碼或信件' in ap.locator('#acctBox').inner_text())
    ap.screenshot(path=f'{OUT}/50_acct_login.png')
    ap.click('#acctBox [data-mact=login]'); ap.wait_for_selector('[data-mact=yes]', timeout=5000)
    check('帳號：第一次登入詢問要不要備份這台的旅程', '備份到帳號' in ap.locator('#modalBody').inner_text())
    ap.screenshot(path=f'{OUT}/51_acct_offer.png')
    ap.click('[data-mact=yes]'); ap.wait_for_timeout(800)
    tid = ap.evaluate("TripApp.trip().id")
    doc = ap.evaluate(f"__FA.st.docs['{tid}']")
    check('帳號：全部備份 → 雲端有這趟、擁有者是自己、不帶主題與同步旗標', doc and doc['owner'] == 'uid_ken' and doc['memberEmails'] == ['ken@gmail.com'] and '"theme":"auto"' in doc['data'] and '"acct"' not in doc['data'] and '"synced"' not in doc['data'], str(doc and {k: v for k, v in doc.items() if k != 'data'}))
    check('帳號：旅程選單標 ☁、右上顯示已備份', '☁' in ap.locator('#tripSelect').inner_text() and '已備份' in ap.locator('#syncBadge').inner_text(), ap.locator('#syncBadge').inner_text())
    # 每趟只走一種同步：登入後列出「沒在帳號裡」的旅程和原因，可一鍵改用帳號
    ap.evaluate("(()=>{['push','watch','stop'].forEach(k=>{if(window.TripSync)TripSync[k]=async()=>{}});const S=TripApp.S,b=TripApp.trip();const mk=(n,o)=>{const t=JSON.parse(JSON.stringify(b));t.id=TripApp.C.uid();t.name=n;delete t.acct;Object.assign(t,o);S.data.trips.push(t);return t.id};window.__lk=mk('連結旅程',{synced:true});mk('只放這台旅程',{localOnly:true});TripApp.renderAll()})()")
    ap.click('#btnSettings'); ap.wait_for_selector('#acctBox [data-mact=up]')
    box = ap.locator('#acctBox').inner_text()
    check('帳號：列出沒在帳號裡的旅程與原因（連結同步中／留下的副本）', '沒在帳號裡（2）' in box and '用連結同步中' in box and '退出或換帳號後留下的副本' in box and '改用帳號' in box and '存成我的' in box, box[-160:])
    ap.locator('#acctBox').scroll_into_view_if_needed(); ap.screenshot(path=f'{OUT}/51b_acct_notin.png')
    lk = ap.evaluate("window.__lk")
    ap.click(f"#acctBox [data-mact=up][data-id='{lk}']"); ap.wait_for_timeout(800)
    st_lk = ap.evaluate("(()=>{const t=TripApp.S.data.trips.find(x=>x.name==='連結旅程');return t&&{acct:!!t.acct,synced:!!t.synced,cloud:!!__FA.st.docs[t.id]}})()")
    check('帳號：連結同步的旅程一鍵改用帳號（停掉連結、雲端有這趟）', st_lk == {'acct': True, 'synced': False, 'cloud': True}, str(st_lk))
    check('帳號：改完清單只剩只放這台的那趟', '沒在帳號裡（1）' in ap.locator('#acctBox').inner_text())
    check('帳號：改用帳號後「這台同步中的旅程」清單跟著更新', ap.locator('#syncList [data-id="'+lk+'"]').count() == 0)
    c_before = ap.evaluate("__FA.creates")
    ap.click("#acctBox [data-mact=up]"); ap.wait_for_selector('#modalBody h3')
    check('帳號：副本要先確認才另存成自己的', '存成我的？' in ap.locator('#modalBody h3').inner_text() and ap.evaluate("__FA.creates") == c_before)
    ap.click('#modalBody [data-mact=close]')
    ap.wait_for_timeout(200); ap.click('#btnSettings'); ap.wait_for_selector('#acctBox')
    ap.click('[data-mact=ok]'); ap.wait_for_timeout(300)
    # 改內容 → 推上雲端；沒改內容的存檔（例如照片、機場校正）不推
    ap.evaluate("__FA.pushes=0")
    ap.click('#btnSettings'); ap.fill('#sName', '帳號測試旅程'); ap.click('[data-mact=ok]'); ap.wait_for_timeout(3500)  # 機場校正等存檔會把推送往後延
    check('帳號：改名後推上雲端', ap.evaluate("__FA.pushes") == 1 and '帳號測試旅程' in ap.evaluate(f"__FA.st.docs['{tid}'].data"), str(ap.evaluate("__FA.pushes")))
    ap.evaluate("(()=>{const t=TripApp.trip();t.places[0].photoTry=Date.now();__FA.pushes=0;TripApp.save({silent:true})})()")  # 跟查到照片時一樣的存法
    ap.wait_for_timeout(1800)
    check('帳號：沒改內容的存檔不推送（不會用舊時間蓋掉同行者的新版本）', ap.evaluate("__FA.pushes") == 0, str(ap.evaluate("__FA.pushes")))
    # 分享視窗：成員名單、邀請（確認 email）
    ap.click('#btnShare'); ap.wait_for_selector('#acctInv')
    check('帳號：分享視窗列出擁有者', 'ken@gmail.com' in ap.locator('#modalBody .sync-list').inner_text() and '擁有者' in ap.locator('#modalBody .sync-list').inner_text())
    check('帳號：上傳到帳號後，舊版「即時同步」按鈕不再出現', ap.locator('[data-mact=enableSync]').count() == 0)
    ap.fill('#acctInv', 'not-an-email'); ap.click('[data-mact=acctInvite]'); ap.wait_for_timeout(200)
    check('帳號：email 格式不對不送出', ap.locator('#acctInv').count() == 1 and ap.evaluate(f"__FA.st.docs['{tid}'].memberEmails.length") == 1)
    ap.fill('#acctInv', '  Bob@Gmail.com '); ap.click('[data-mact=acctInvite]'); ap.wait_for_selector('.acct-email')
    check('帳號：邀請前顯示要確認的 email（已轉小寫）', ap.locator('.acct-email').inner_text().strip() == 'bob@gmail.com')
    ap.screenshot(path=f'{OUT}/52_acct_confirm.png')
    ap.click('[data-mact=ok]'); ap.wait_for_selector('#invLink')
    inv_link = ap.locator('#invLink').input_value()
    check('帳號：邀請寫進雲端名單、給出邀請連結', ap.evaluate(f"__FA.st.docs['{tid}'].memberEmails").count('bob@gmail.com') == 1 and '?invite=1#fb=' in inv_link, inv_link[:60])
    ap.click('[data-mact=back]'); ap.wait_for_selector('#acctInv'); ap.wait_for_timeout(300)
    check('帳號：分享視窗顯示待加入的邀請，可取消', 'bob@gmail.com' in ap.locator('#modalBody').inner_text() and ap.locator('[data-mact=acctUninvite]').count() == 1)
    ap.screenshot(path=f'{OUT}/53_acct_share.png')
    ap.click('[data-mact=close]')
    # 同行者在別台改了內容 → 這台更新、保留自己的主題
    ap.evaluate("TripApp.trip().theme='washi'")
    ap.evaluate(f"__FA.set(s=>{{const d=s.docs['{tid}'];const o=JSON.parse(d.data);o.name='Ana 改的名字';o.theme='neon';d.data=JSON.stringify(o);d.updatedAt=Date.now()+5000;d.by='uid_ana'}})")
    ap.wait_for_timeout(400)
    check('帳號：收到別人的修改，內容更新、主題保留', ap.evaluate("TripApp.trip().name") == 'Ana 改的名字' and ap.evaluate("TripApp.trip().theme") == 'washi', ap.evaluate("TripApp.trip().name"))
    # 別人邀請我 → 右上提示 → 加入 → 下載
    XSS = '<img src=x onerror="window.__xss=1">'
    ap.evaluate(f"""__FA.set(s=>{{s.docs['evetrip0001']={{owner:'uid_eve',ownerEmail:'eve@gmail.com',members:{{uid_eve:'eve@gmail.com'}},memberUids:['uid_eve'],memberEmails:['eve@gmail.com','ken@gmail.com'],
      data:JSON.stringify({{name:{json.dumps(XSS)},days:2,places:[{{id:'p1',name:'測試點',lat:35.0,lng:135.7,day:1}}]}}),updatedAt:Date.now(),by:'uid_eve',savedAt:1}}}})""")
    ap.wait_for_timeout(400)
    check('帳號：收到邀請時右上顯示「邀請 1」', '邀請 1' in ap.locator('#syncBadge').inner_text(), ap.locator('#syncBadge').inner_text())
    ap.click('#syncBadge'); ap.wait_for_selector('#acctBox [data-mact=accept]')
    check('帳號：邀請只顯示邀請人與旅程名稱，名稱裡的 HTML 不會執行', 'eve@gmail.com' in ap.locator('#acctBox').inner_text() and not ap.evaluate("!!window.__xss") and 'onerror' in ap.locator('#acctBox').inner_text())
    check('帳號：加入前不會下載行程內容', ap.evaluate("TripApp.S.data.trips.some(t=>t.id==='evetrip0001')") is False)
    ap.screenshot(path=f'{OUT}/54_acct_invite.png')
    ap.click('#acctBox [data-mact=accept]'); ap.wait_for_timeout(600)
    check('帳號：加入後下載到這台', ap.evaluate("(()=>{const t=TripApp.S.data.trips.find(t=>t.id==='evetrip0001');return !!t&&t.acct&&t.places.length===1})()") and ap.evaluate("__FA.st.docs.evetrip0001.memberUids").count('uid_ken') == 1)
    ap.click('[data-mact=close]')
    ap.select_option('#tripSelect', 'evetrip0001'); ap.wait_for_timeout(300)
    ap.click('#btnShare'); ap.wait_for_selector('[data-mact=acctLeave]')
    check('帳號：非擁有者看不到邀請和移除按鈕、可以退出', ap.locator('#acctInv').count() == 0 and ap.locator('[data-mact=acctKick]').count() == 0 and 'eve@gmail.com 分享' in ap.locator('#modalBody').inner_text())
    ap.click('[data-mact=close]')
    # 擁有者把我移除 → 副本留在這台、不再同步、不會被自動備份成自己的
    c0 = ap.evaluate("__FA.creates")
    ap.evaluate("__FA.set(s=>{const d=s.docs.evetrip0001;delete d.members.uid_ken;d.memberUids=['uid_eve'];d.memberEmails=['eve@gmail.com']})")
    ap.wait_for_timeout(3800)
    st = ap.evaluate("(()=>{const t=TripApp.S.data.trips.find(t=>t.id==='evetrip0001');return t&&[t.acct,!!t.localOnly]})()")
    check('帳號：被移除後副本留在這台、停止同步', st == [False, True], str(st))
    check('帳號：被移除的旅程不會被自動備份到自己的帳號', ap.evaluate("__FA.creates") == c0 and 'evetrip0001' in ap.evaluate("Object.keys(__FA.st.docs)"), str(ap.evaluate("[__FA.creates]")))
    # 重新整理：保持登入、旅程不重複
    ap.select_option('#tripSelect', tid); ap.wait_for_timeout(300)
    n_before = ap.evaluate("TripApp.S.data.trips.length")
    ap.reload(); ap.wait_for_selector('#tabBody'); ap.wait_for_timeout(1200)
    check('帳號：重新開啟後保持登入、旅程不重複', ap.evaluate("!!(TripApp.A.user&&TripApp.A.user.email==='ken@gmail.com')") and ap.evaluate("TripApp.S.data.trips.length") == n_before and ap.evaluate("TripApp.trip().acct") is True, str(ap.evaluate("TripApp.S.data.trips.length")))
    # 只刪這台 → 雲端保留、設定裡可以再下載
    ap.click('#btnSettings'); ap.click('[data-mact=delTrip]'); ap.wait_for_selector('[data-mact=cloud]')
    check('帳號：刪除時可選「只刪這台」或「連雲端一起刪除」', ap.locator('[data-mact=ok]').inner_text() == '只刪這台')
    ap.click('[data-mact=ok]'); ap.wait_for_timeout(600)
    check('帳號：只刪這台 → 雲端還在、不會自己跑回來', ap.evaluate(f"!!__FA.st.docs['{tid}']") and not ap.evaluate(f"TripApp.S.data.trips.some(t=>t.id==='{tid}')"))
    ap.click('#btnSettings'); ap.wait_for_selector('#acctBox [data-mact=fetch]')
    ap.screenshot(path=f'{OUT}/55_acct_settings.png')
    ap.click('#acctBox [data-mact=fetch]'); ap.wait_for_timeout(600)
    check('帳號：「只在雲端」的旅程可以下載回這台', ap.evaluate(f"TripApp.S.data.trips.some(t=>t.id==='{tid}'&&t.acct)"))
    ap.click('[data-mact=close]')
    # 登出：雲端保留，這台的帳號旅程留著但不再推送
    ap.select_option('#tripSelect', tid); ap.wait_for_timeout(200)
    ap.click('#btnSettings'); ap.click('#acctBox [data-mact=logout]'); ap.wait_for_selector('[data-mact=wipe]'); ap.click('[data-mact=ok]'); ap.wait_for_timeout(400)
    check('帳號：登出後顯示未登入、旅程留在這台', ap.evaluate("TripApp.A.user") is None and '未登入' in ap.locator('#syncBadge').inner_text() and ap.evaluate(f"TripApp.S.data.trips.some(t=>t.id==='{tid}')"))
    check('帳號：沒有 JavaScript 錯誤', not [e for e in aerr if 'favicon' not in e], '; '.join(aerr[:3]))
    actx.close()
    # 朋友打開邀請連結（這台沒有任何設定）
    fctx = br.new_context(viewport={'width': 393, 'height': 852}, locale='zh-TW'); fctx.route('**/*', handle); fctx.add_init_script(FAKE_AUTH)
    fp = fctx.new_page(); fp.goto(inv_link); fp.wait_for_selector('#modal:not([hidden]) [data-mact=login]')
    check('邀請連結：沒有設定的新手機也能登入（設定從連結帶來）', fp.evaluate("!!(TripApp.S.data.settings.acct&&TripApp.S.data.settings.acct.cfg&&TripApp.S.data.settings.acct.cfg.projectId==='fake-proj')") and '?' not in fp.url)
    fp.screenshot(path=f'{OUT}/56_acct_invite_link.png')
    fctx.close()

    # 16) 同步保護：很久沒收到更新的裝置不會把舊行程整份蓋掉；兩邊都改過另存衝突副本；版本紀錄
    GUARD_SY = """(()=>{const S=window.TripSync;window.__fb={};window.__w={};const cl=(o)=>JSON.parse(JSON.stringify(o));window.__pushes=0;
      S.init=async()=>{};S.push=async(t)=>{throw new Error('不該直接 push')};
      S.pushIf=async(t,exp)=>{window.__pushes++;const r=window.__fb[t.id];const cur=r?r.updatedAt||0:0;if(cur!==(exp||0))return{ok:false,remote:r?cl(r):null,updatedAt:cur};window.__fb[t.id]=cl(t);return{ok:true}};
      window.__deliver=(id,fromCache)=>{const cb=window.__w[id];const r=window.__fb[id];cb(r?cl(r):null,r?r.updatedAt||0:0,{fromCache:!!fromCache})};
      S.fetchOnce=async(id)=>cl(window.__fb[id]);S.watch=(id,cb)=>{window.__w[id]=cb};S.stop=(id)=>{delete window.__w[id]};})()"""
    gctx = br.new_context(viewport={'width': 393, 'height': 852}, locale='zh-TW'); gctx.route('**/*', handle)
    gp = gctx.new_page(); gerr = []
    gp.on('pageerror', lambda e: gerr.append(str(e)))
    gp.goto(BASE); gp.wait_for_selector('.welcome'); gp.click('[data-act=sample]'); gp.wait_for_timeout(1500)
    gp.evaluate(GUARD_SY)
    gp.evaluate("(()=>{const s=TripApp.S.data.settings;s.fbConfig={apiKey:'AIzaFAKE',projectId:'fake-proj',appId:'1:2:web:3'};s.photos=false})()")
    gp.wait_for_timeout(1500)
    tid = gp.evaluate("TripApp.trip().id")
    # 情境：這台是舊的（基準 = 雲端 v1），雲端已被女朋友改成 v2；這台還沒收到就先動了一下
    gp.evaluate(f"""(()=>{{const t=TripApp.trip();const v1=JSON.parse(JSON.stringify(t));v1.updatedAt=Date.now()-86400000;v1.theme='auto';
      Object.assign(t,{{updatedAt:v1.updatedAt,syncBase:v1.updatedAt,synced:true}});
      const v2=JSON.parse(JSON.stringify(v1));v2.name='女朋友排好的版本';v2.places=v2.places.slice(0,3);v2.updatedAt=Date.now()-3600000;window.__fb['{tid}']=v2;
      TripApp.save({{silent:true,localOnly:true}});}})()"""); gp.wait_for_timeout(500)
    gp.reload(); gp.wait_for_selector('#tabBody'); gp.evaluate(GUARD_SY)
    # reload 清掉了假資料：重新放雲端 v2，重新接上監聽
    gp.evaluate(f"""(()=>{{const t=TripApp.trip();const v2=JSON.parse(JSON.stringify(t));v2.name='女朋友排好的版本';v2.places=v2.places.slice(0,3);v2.updatedAt=Date.now()-3600000;v2.theme='auto';window.__fb['{tid}']=v2;
      TripApp.watchTrip(t)}})()""")
    n_local = gp.evaluate("TripApp.trip().places.length")
    gp.click('#btnSettings'); gp.fill('#sName', '舊裝置改的名字'); gp.click('[data-mact=ok]'); gp.wait_for_timeout(2000)
    check('同步保護：還沒收到雲端最新版之前，這台的修改不推送', gp.evaluate("window.__pushes") == 0 and gp.evaluate(f"window.__fb['{tid}'].name") == '女朋友排好的版本')
    gp.evaluate(f"window.__deliver('{tid}', true)"); gp.wait_for_timeout(300)  # 先收到快取：不做決定
    check('同步保護：只收到快取不推、不蓋', gp.evaluate("window.__pushes") == 0 and gp.evaluate("TripApp.trip().name") == '舊裝置改的名字')
    gp.evaluate(f"window.__deliver('{tid}', false)"); gp.wait_for_timeout(600)
    st = gp.evaluate(f"""(()=>{{const ts=TripApp.S.data.trips;const main=ts.find(x=>x.id==='{tid}');const cp=ts.find(x=>x.name.startsWith('舊裝置改的名字（衝突副本'));
      return {{main:main.name,mainN:main.places.length,copy:!!cp,copyN:cp&&cp.places.length,copySynced:cp&&(cp.synced||cp.acct),cloud:window.__fb['{tid}'].name,pushes:window.__pushes}}}})()""")
    check('同步保護：兩邊都改過 → 雲端那份留著、這台改的另存衝突副本', st['main'] == '女朋友排好的版本' and st['cloud'] == '女朋友排好的版本' and st['copy'] and st['copyN'] == n_local and not st['copySynced'] and st['pushes'] == 0, str(st))
    gp.screenshot(path=f'{OUT}/60_conflict_toast.png')
    gp.click('#modalBody [data-mact=ok]'); gp.wait_for_timeout(200)  # 衝突提醒要按「知道了」才關
    # 之後正常修改：推得上去
    gp.click('#btnSettings'); gp.fill('#sName', '台中跨年'); gp.click('[data-mact=ok]'); gp.wait_for_timeout(2000)
    check('同步保護：收到最新版之後正常修改會推上去', gp.evaluate(f"window.__fb['{tid}'].name") == '台中跨年' and gp.evaluate("window.__pushes") == 1)
    # 推送時雲端剛好被別人改過（交易檢查）→ 不蓋掉，另存副本
    gp.evaluate(f"(()=>{{const r=window.__fb['{tid}'];r.name='她剛改的';r.updatedAt=Date.now()+1000}})()")
    gp.click('#btnSettings'); gp.fill('#sName', '我同時改的'); gp.click('[data-mact=ok]'); gp.wait_for_timeout(2000)
    st = gp.evaluate(f"[TripApp.trip().name, window.__fb['{tid}'].name, TripApp.S.data.trips.some(x=>x.name.startsWith('我同時改的（衝突副本'))]")
    check('同步保護：推送瞬間雲端被別人改過 → 不蓋掉，這台的另存副本', st == ['她剛改的', '她剛改的', True], str(st))
    gp.click('#modalBody [data-mact=ok]'); gp.wait_for_timeout(200)
    # 只是自動存檔（例如查到照片）：不推送
    gp.evaluate("window.__pushes=0;TripApp.trip().places[0].photoTry=Date.now();TripApp.save({silent:true})"); gp.wait_for_timeout(1800)
    check('同步保護：自動存檔不推送（不會用舊時間蓋掉雲端）', gp.evaluate("window.__pushes") == 0)
    # 收到別人的更新 → 版本紀錄有更新前的那版，可以一鍵回去
    gp.evaluate(f"(()=>{{const r=window.__fb['{tid}'];r.name='再被改一次';r.places=r.places.slice(0,1);r.updatedAt=Date.now()+5000;window.__deliver('{tid}',false)}})()"); gp.wait_for_timeout(500)
    check('收到同行者更新：內容換成雲端的', gp.evaluate("TripApp.trip().name") == '再被改一次' and gp.evaluate("TripApp.trip().places.length") == 1)
    gp.click('#btnShare'); gp.wait_for_selector('[data-mact=hist]'); gp.click('[data-mact=hist]'); gp.wait_for_selector('[data-mact=r0]')
    hist_txt = gp.locator('#modalBody').inner_text()
    hl = gp.evaluate(f"JSON.parse(localStorage.getItem('tripmap.hist'))['{tid}'].map(v=>[v.why,v.name])")
    check('版本紀錄：有「收到同行者更新前」與「衝突時這台的版本」（連續更新只記第一版，好版本不會被擠掉）', any(w == '收到同行者更新前' for w, _ in hl) and any(w == '衝突時這台的版本' for w, _ in hl) and '收到同行者更新前' in hist_txt, str(hl))
    gp.screenshot(path=f'{OUT}/61_history.png')
    ri = next(i for i, (w, _) in enumerate(hl) if w == '收到同行者更新前'); want = hl[ri][1]
    gp.click(f'[data-mact=r{ri}]'); gp.wait_for_selector('#modalBody [data-mact=ok]'); gp.click('#modalBody [data-mact=ok]'); gp.wait_for_timeout(2000)
    check('回到舊版：內容回來、推給大家', gp.evaluate("TripApp.trip().name") == want and gp.evaluate(f"window.__fb['{tid}'].name") == want, str(gp.evaluate(f"[TripApp.trip().name, window.__fb['{tid}'].name]")) + ' want ' + want)
    # 開啟同步時雲端已有不同內容 → 不蓋掉；內容相同 → 不多一份
    other = gp.evaluate("(()=>{const ts=TripApp.S.data.trips;return ts.find(x=>x.name.startsWith('舊裝置改的名字（衝突副本')).id})()")
    gp.evaluate(f"""(()=>{{const t=TripApp.S.data.trips.find(x=>x.id==='{other}');const r=JSON.parse(JSON.stringify(t));r.name='雲端另一個版本';r.updatedAt=Date.now()-5000;r.theme='auto';window.__fb['{other}']=r;
      TripApp.S.data.current='{other}';TripApp.renderAll()}})()"""); gp.wait_for_timeout(300)
    ntr = gp.evaluate("TripApp.S.data.trips.length")
    gp.click('#btnShare'); gp.wait_for_selector('[data-mact=enableSync]'); gp.click('[data-mact=enableSync]'); gp.wait_for_timeout(300)
    gp.evaluate(f"window.__deliver('{other}', false)"); gp.wait_for_timeout(300)
    gp.click('#modal [data-mact=close]'); gp.wait_for_timeout(500)  # 分享視窗關掉才合併
    check('開啟同步時雲端已有不同內容 → 雲端那份不被蓋掉，這台的另存副本', gp.evaluate(f"window.__fb['{other}'].name") == '雲端另一個版本' and gp.evaluate("TripApp.S.data.trips.length") == ntr + 1)
    gp.evaluate("(document.querySelector('#modal [data-mact=ok]')||document.body).click()")
    check('同步保護：沒有 JavaScript 錯誤', not gerr, '; '.join(gerr[:3]))
    gctx.close()

    # 16b) 舊版存的旅程（沒有 syncBase）＋推送回音比結果先到
    g2 = br.new_context(viewport={'width': 393, 'height': 852}, locale='zh-TW'); g2.route('**/*', handle)
    gq = g2.new_page(); g2err = []
    gq.on('pageerror', lambda e: g2err.append(str(e)))
    gq.goto(BASE); gq.wait_for_selector('.welcome'); gq.click('[data-act=sample]'); gq.wait_for_timeout(1500)
    gq.evaluate("(()=>{const s=TripApp.S.data.settings;s.fbConfig={apiKey:'AIzaFAKE',projectId:'fake-proj',appId:'1:2:web:3'};s.photos=false})()")
    qid = gq.evaluate("TripApp.trip().id")
    # 存成舊版格式：synced、沒有 syncBase，時間是昨天
    gq.evaluate("(()=>{const t=TripApp.trip();t.synced=true;delete t.syncBase;t.updatedAt=Date.now()-86400000;const d=JSON.parse(JSON.stringify(TripApp.S.data));d.trips.forEach(x=>{if(x.id===t.id)delete x.syncBase});localStorage.setItem('tripmap.v1',JSON.stringify(d))})()")
    gq.reload(); gq.wait_for_selector('#tabBody'); gq.evaluate(GUARD_SY)
    check('舊版存的同步旅程：載入後基準設成「未知」', gq.evaluate("TripApp.trip().syncBase") == -1)
    # 雲端是女朋友排好的新版；這台（舊的）一打開就被自動存檔動到
    gq.evaluate(f"""(()=>{{const t=TripApp.trip();const v=JSON.parse(JSON.stringify(t));v.name='女朋友的新版';v.places=v.places.slice(0,4);v.updatedAt=Date.now()-3600000;v.theme='auto';delete v.syncBase;delete v.synced;window.__fb['{qid}']=v;
      TripApp.watchTrip(t);TripApp.save()}})()"""); gq.wait_for_timeout(1500)
    gq.evaluate(f"window.__deliver('{qid}', false)"); gq.wait_for_timeout(1800)
    st = gq.evaluate(f"[TripApp.trip().name, window.__fb['{qid}'].name, window.__pushes, TripApp.S.data.trips.filter(x=>x.name.includes('衝突副本')).length]")
    check('舊版存的旅程在舊裝置上：不會蓋掉雲端的新版（這台的另存副本）', st[0] == '女朋友的新版' and st[1] == '女朋友的新版' and st[2] == 0 and st[3] == 1, str(st))
    gq.click('#modalBody [data-mact=ok]'); gq.wait_for_timeout(200)
    # 舊版存的、其實跟雲端一樣：不多一份
    gq.evaluate("(()=>{const ts=TripApp.S.data.trips;TripApp.S.data.trips=ts.filter(x=>!x.name.includes('衝突副本'));const t=TripApp.trip();t.syncBase=-1;t.updatedAt=Date.now()-7200000;})()")
    gq.evaluate(f"(()=>{{const v=JSON.parse(JSON.stringify(TripApp.trip()));v.updatedAt=Date.now()-3600000;v.places.forEach(p=>{{p.photoTry=Date.now()}});delete v.syncBase;delete v.synced;window.__fb['{qid}']=v;window.__deliver('{qid}',false)}})()"); gq.wait_for_timeout(800)
    check('舊版存的旅程跟雲端內容一樣（只差照片查詢這類）：不另存副本', gq.evaluate("TripApp.S.data.trips.filter(x=>x.name.includes('衝突副本')).length") == 0 and gq.evaluate(f"TripApp.trip().syncBase===window.__fb['{qid}'].updatedAt"))
    # 推送回音比推送結果先到、而且這期間又改了一次：不算衝突
    gq.evaluate("""(()=>{const S=window.TripSync,orig=S.pushIf;S.pushIf=async(t,exp)=>{const r=await orig(t,exp);if(r.ok){window.__deliver(t.id,false);await new Promise(z=>setTimeout(z,50))}return r}})()""")
    gq.click('#btnSettings'); gq.fill('#sName', '改名一'); gq.click('[data-mact=ok]'); gq.wait_for_timeout(1300)
    gq.click('#btnSettings'); gq.fill('#sName', '改名二'); gq.click('[data-mact=ok]'); gq.wait_for_timeout(3500)
    st = gq.evaluate(f"[TripApp.trip().name, window.__fb['{qid}'].name, TripApp.S.data.trips.filter(x=>x.name.includes('衝突副本')).length]")
    check('自己推送的回音先到：不會多出衝突副本、最後一次修改有推上去', st == ['改名二', '改名二', 0], str(st))
    check('舊版旅程與回音：沒有 JavaScript 錯誤', not g2err, '; '.join(g2err[:3]))
    g2.close()

    # 17) 同步不蓋掉別人的修改：真正的 sync.js／auth.js 跑在假的 Firestore 上（多台裝置、兩個分頁）
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import sync_cases
    sync_cases.run(br, BASE, check, OUT)

    # 14) 桌機版面
    dctx = br.new_context(viewport={'width': 1366, 'height': 800}, locale='zh-TW')
    dctx.route('**/*', handle)
    dp = dctx.new_page(); dp.goto(link); dp.wait_for_selector('#modal:not([hidden])'); dp.click('[data-mact=ok]'); dp.wait_for_timeout(2000)
    dp.screenshot(path=f'{OUT}/13_desktop.png')

    check('沒有 JavaScript 錯誤', not [e for e in errors if 'favicon' not in e], '; '.join(errors[:3]))
    br.close()

srv.shutdown()
fails = [r for r in results if not r[1]]
print(f'\n{len(results) - len(fails)}/{len(results)} 通過；外部呼叫（模擬）：{calls}')
sys.exit(1 if fails else 0)
