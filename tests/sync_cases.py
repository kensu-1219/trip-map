"""同步不蓋掉別人修改的測試：真正的 js/sync.js、js/auth.js 跑在假的 Firestore 上，多台裝置／多個分頁共用同一份雲端。
單獨跑：python3 tests/sync_cases.py [只跑名稱含這段字的案例]；tests/e2e.py 也會一起跑。
"""
import copy, json, os, sys, time

ID = 'synctrip0001'
CFG = {'apiKey': 'AIzaFAKE', 'projectId': 'trip-map-sync', 'appId': '1:2:web:3'}

# 假的 Firebase SDK（compat 介面中 App 用到的部分）。雲端資料放在 Python 這邊，交易用版本號模擬樂觀鎖。
# 快照不會自己送：測試用 __deliver 控制先後；__auto=true 時一註冊就送伺服器版。
FAKE_FB = r"""(()=>{
  if (location.pathname.endsWith('.webmanifest')) return;
  const L=window.__L=[]; const err=(c)=>Object.assign(new Error(c),{code:c});
  const cl=(o)=>o==null?o:JSON.parse(JSON.stringify(o));
  window.__auto=true; window.__txDelay=0; window.__commits=0; window.__sets=0; window.__offline=false; window.__beforeResolve=null;
  const docSnap=(id,r,cache)=>({id,exists:!!r,data:()=>r?cl(r.d):undefined,metadata:{fromCache:!!cache,hasPendingWrites:false}});
  const uidOf=(db)=>db.__app.auth().currentUser&&db.__app.auth().currentUser.uid;
  const mine=(d,u)=>(d.memberUids||[]).includes(u);
  const fire=async(l,o)=>{o=o||{};
    if(l.kind==='doc'){const r='raw' in o?(o.raw?{d:o.raw}:null):await window.__cg(l.path);l.cb(docSnap(l.path.split('/')[1],r,o.cache));}
    else{const rows=await window.__cl(l.col);const f=rows.filter(([id,r])=>(r.d[l.w[0]]||[]).includes(l.w[2]));
      l.cb({docs:f.map(([id,r])=>docSnap(id,r,o.cache)),metadata:{fromCache:!!o.cache}});}};
  window.__deliver=async(match,o)=>{for(const l of L.slice())if((l.path||l.col).includes(match))await fire(l,o)};
  const reg=(l)=>{L.push(l);if(window.__auto)setTimeout(()=>L.includes(l)&&fire(l),20);return()=>{const i=L.indexOf(l);if(i>=0)L.splice(i,1)}};
  const mkDb=(app)=>{const db={__app:app,enablePersistence:async()=>{},
    collection:(c)=>({
      doc:(id)=>{const path=c+'/'+id;const ref={path,
        get:async()=>{if(window.__offline)throw err('unavailable');const r=await window.__cg(path);
          if(c==='userTrips'&&(!r||!mine(r.d,uidOf(db))))throw err('permission-denied');return docSnap(id,r)},
        set:async(d)=>{if(window.__offline)throw err('unavailable');window.__sets++;const r=await window.__cg(path);
          if(c==='userTrips'&&r&&!mine(r.d,uidOf(db)))throw err('permission-denied');await window.__cc(path,null,d,false);window.__commits++},
        update:async(d)=>{await window.__cc(path,null,d,true);window.__commits++},
        onSnapshot:(...a)=>reg({kind:'doc',path,cb:a.filter((x)=>typeof x==='function')[0]})};return ref},
      where:(...w)=>({limit:()=>({onSnapshot:(...a)=>reg({kind:'q',col:c,w,cb:a.filter((x)=>typeof x==='function')[0]})})})}),
    runTransaction:async(fn)=>{for(let n=0;n<5;n++){if(window.__offline)throw err('unavailable');const reads={},writes=[];
        const out=await fn({get:async(ref)=>{const r=await window.__cg(ref.path);reads[ref.path]=r?r.v:0;return docSnap(ref.path.split('/')[1],r)},
          set:(ref,d)=>{if(ref.path.startsWith('userTrips'))window.__sets++;writes.push([ref.path,d,false])},update:(ref,d)=>writes.push([ref.path,d,true])});
        if(window.__txDelay)await new Promise((z)=>setTimeout(z,window.__txDelay));
        for(const [p] of writes)if(p.startsWith('userTrips')){const r=await window.__cg(p);if(r&&!mine(r.d,uidOf(db)))throw err('permission-denied')}
        let ok=true;for(const [p,d,m] of writes)ok=ok&&await window.__cc(p,reads[p]==null?null:reads[p],d,m);
        if(ok){if(writes.length)window.__commits++;if(writes.length&&window.__beforeResolve)await window.__beforeResolve();return out}}
      throw err('aborted')}};return db};
  const auths={};
  const mkApp=(name)=>{let u=null,db=null;const app={name,
    auth:()=>auths[name]||(auths[name]={get currentUser(){return name.startsWith('trip-acct-')?JSON.parse(localStorage.getItem('__user')||'null'):u},
      signInAnonymously:async()=>{u={uid:'anon',isAnonymous:true}},setPersistence:async()=>{},signOut:async()=>{localStorage.removeItem('__user')},
      onAuthStateChanged:(cb)=>{const t=setTimeout(()=>cb(),5);return()=>clearTimeout(t)}}),
    firestore:()=>db||(db=mkDb(app))};return app};
  const auth=()=>{};auth.Auth={Persistence:{LOCAL:'local'}};auth.GoogleAuthProvider=function(){this.setCustomParameters=()=>{}};
  const firestore=()=>{};firestore.FieldValue={serverTimestamp:()=>Date.now()};
  window.firebase={apps:[],initializeApp:(c,name)=>{const a=mkApp(name);window.firebase.apps.push(a);return a},auth,firestore};
})()"""


def place(i, **k):
    return {**{'id': f'p{i}', 'name': f'地點{i}', 'lat': 24.1 + i / 100, 'lng': 120.6 + i / 100, 'note': '', 'url': '', 'address': '', 'day': 1, 'order': i,
               'fixTime': '', 'locked': False, 'stay': 60, 'cat': 'food', 'done': False, 'hours': '', 'meal': '', 'hoursWeek': None, 'spot': False,
               'photo': None, 'photoTry': 0, 'cost': 0}, **k}


def seg(**k):
    return {**{'flight': 'BR198', 'from': {'code': 'TPE', 'name': '桃園', 'lat': 25.08, 'lng': 121.23, 'terminal': '2'},
               'to': {'code': 'NRT', 'name': '成田', 'lat': 35.77, 'lng': 140.39, 'terminal': '1'}, 'depDate': '2026-12-31', 'depTime': '08:50',
               'arrDate': '2026-12-31', 'arrTime': '13:15', 'seat': '', 'durationMin': 200}, **k}


def mk(name='台中跨年', at=1000, **k):
    return {**{'id': ID, 'name': name, 'days': 3, 'startDate': '2026-12-31', 'dayStart': '09:00', 'theme': 'auto', 'currency': '', 'base': None, 'arrive': None,
               'depart': None, 'arriveTime': '', 'departTime': '', 'prevPlan': None, 'dayBase': {}, 'places': [place(1), place(2), place(3)], 'legModes': {}, 'legNotes': {},
               'checklist': [], 'bookings': [], 'flights': None, 'members': ['我'], 'expenses': [], 'updatedAt': at}, **k}


class Cloud:
    def __init__(self): self.d = {}; self.v = 0
    def get(self, p): return self.d.get(p)
    def list(self, c): return [[p.split('/')[1], r] for p, r in self.d.items() if p.startswith(c + '/')]
    def commit(self, p, ver, data, merge):
        cur = self.d.get(p)
        if ver is not None and (cur['v'] if cur else 0) != ver: return False
        self.v += 1
        self.d[p] = {'v': self.v, 'd': {**(cur['d'] if cur and merge else {}), **data}}
        return True
    # 測試直接動雲端（別人的裝置）
    def put(self, trip, at=None, rev=None, col='trips', **extra):
        t = copy.deepcopy(trip); at = at if at is not None else t['updatedAt']; t['updatedAt'] = at
        for k in ('synced', 'acct', 'syncBase', 'localOnly'): t.pop(k, None)
        if rev: t['rev'] = rev; t.setdefault('line', 'L0')  # 有版本碼＝新版 App 推的，接續代碼會一直沿用
        self.commit(f"{col}/{t['id']}", None, {'data': json.dumps(t, ensure_ascii=False), 'updatedAt': at, 'by': 'other', **extra}, False)
    def trip(self, id=ID, col='trips'):
        r = self.d.get(f'{col}/{id}'); return json.loads(r['d']['data']) if r else None


def run(br, base, check, out, only=''):
    ctxs = []

    def device(cloud, trips, settings=None, user=None, path='', auto=True, pages=1):
        c = br.new_context(viewport={'width': 393, 'height': 852}, locale='zh-TW', service_workers='block'); ctxs.append(c)
        c.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
        c.expose_function('__cg', cloud.get); c.expose_function('__cl', cloud.list); c.expose_function('__cc', cloud.commit)
        c.add_init_script(FAKE_FB)
        if not auto: c.add_init_script("window.__auto=false")
        s = c.new_page(); s.goto(base + 'manifest.webmanifest')
        data = {'trips': trips, 'current': trips[0]['id'] if trips else '', 'flags': {'installDismissed': int(time.time() * 1000)},
                'settings': {'gkey': '', 'fbConfig': CFG, 'tiles': 'auto', 'photos': False, **(settings or {})}}
        s.evaluate("([d,u])=>{localStorage.setItem('tripmap.v1',JSON.stringify(d));if(u)localStorage.setItem('__user',JSON.stringify(u))}", [data, user])
        s.close(); ps = []
        for _ in range(pages):
            p = c.new_page(); p.errs = []
            p.on('pageerror', lambda e, p=p: p.errs.append(str(e)))
            p.goto(base + path); p.wait_for_function("window.TripApp&&TripApp.S.data"); p.wait_for_timeout(500); ps.append(p)
        return ps[0] if pages == 1 else ps

    edit = lambda p, js: p.evaluate("(()=>{const t=TripApp.trip();" + js + ";TripApp.save()})()")
    trips = lambda p: p.evaluate("TripApp.S.data.trips.map(t=>JSON.parse(JSON.stringify(t)))")
    main = lambda p: next(t for t in trips(p) if t['id'] == ID)
    copies = lambda p: [t for t in trips(p) if '衝突副本' in t['name']]
    deliver = lambda p, m=ID, **o: (p.evaluate("([m,o])=>window.__deliver(m,o)", [m, o]), p.wait_for_timeout(150))
    link = lambda at=1000, base=None, **k: {**mk(at=at, **k), 'synced': True, 'syncBase': at if base is None else base}
    cases = []
    def case(f): cases.append(f); return f

    # ---------- 1. 內容比對要涵蓋所有使用者可編輯欄位 ----------
    @case
    def c01_每個可編輯欄位不同都要另存副本():
        now = int(time.time() * 1000)
        muts = {
            '交通備註 legNotes': "t.legNotes={'p1|p2':'搭 300 號公車'}", '航班 flights': "t.flights=%s" % json.dumps({'out': [seg()], 'ret': [], 'pnr': 'ABC123'}),
            '地點座標': "t.places[0].lat+=0.01", '營業時間': "t.places[0].hours='10:00-18:00'", '地址': "t.places[0].address='台中市'", '用餐': "t.places[0].meal='lunch'",
            '完成': "t.places[0].done=true", '花費': "t.places[0].cost=300", '備註': "t.places[0].note='要訂位'", '分類': "t.places[0].cat='shop'", '指定時間': "t.places[0].fixTime='12:00'",
            '住宿位置': "t.base=Object.assign({},t.places[1],{id:'base',cat:'hotel',day:0,name:'飯店'})", '每晚住宿': "t.dayBase={1:Object.assign({},t.places[1],{id:'base-1',cat:'hotel',day:0,name:'飯店'})}",
            '交通方式': "t.legModes={'p1|p2':'walk'}", '清單': "t.checklist=[{t:'護照',done:false,g:''}]", '同行者': "t.members=['我','她']", '天數': "t.days=4", '出發時間': "t.dayStart='08:00'", '幣別': "t.currency='JPY'",
        }
        p = device(Cloud(), [link()], auto=False); bad = []
        for k, js in muts.items():
            r = p.evaluate("""([d,js,now])=>{const T=TripApp;T.S.data.trips=[JSON.parse(JSON.stringify(d))];T.S.data.current=d.id;const t=T.trip();T.G.seen.clear();
              if(T.G.timer[t.id]){clearTimeout(T.G.timer[t.id]);delete T.G.timer[t.id]}
              t.name='同名';const remote=T.C.sanitizeTrip(JSON.parse(JSON.stringify(t)));remote.updatedAt=now;
              new Function('t',js)(t);t.updatedAt=now-500;
              T.reconcile(t,remote,now,false);const m=document.querySelector('#modal');if(m)m.hidden=true;
              return T.S.data.trips.length}""", [link(), js, now])
            if r != 2: bad.append(k)
        check('同步 1：任何一個可編輯欄位不同都另存衝突副本', not bad, '沒比到：' + '、'.join(bad))

    @case
    def c02_同時改航班與交通備註不會互蓋():
        cl = Cloud(); cl.put(mk(at=1000)); a = device(cl, [link()]); b = device(cl, [link()])
        for p in (a, b): p.evaluate("window.__auto=false")
        edit(a, "t.legNotes={'p1|p2':'A 的備註'}"); a.wait_for_timeout(1700)
        edit(b, "t.legNotes={'p1|p2':'B 的備註'}"); deliver(b); b.wait_for_timeout(1700)
        c = copies(b)
        check('同步 1：兩人同時改交通備註 → 雲端留先到的、後到的另存副本', cl.trip()['legNotes'] == {'p1|p2': 'A 的備註'} and len(c) == 1 and c[0]['legNotes'] == {'p1|p2': 'B 的備註'}, str([cl.trip()['legNotes'], len(c)]))

    @case
    def c03_內容相同就取消排隊中的推送():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        edit(p, "t.name='一樣的名字'"); cl.put(mk(name='一樣的名字', at=int(time.time() * 1000) + 50), rev='r9'); deliver(p); p.wait_for_timeout(1800)
        check('同步 1：判定內容相同後，排隊中的推送取消', p.evaluate("window.__commits") == 0 and not copies(p) and cl.trip().get('rev') == 'r9', str(p.evaluate("window.__commits")))

    # ---------- 2. 兩個分頁 ----------
    @case
    def c04_舊分頁的內容經另一分頁推上去():
        cl = Cloud(); cl.put(mk(at=1000)); a, b = device(cl, [link()], pages=2)
        for p in (a, b): p.evaluate("window.__auto=false")
        cl.put(mk(name='她的新版', at=int(time.time() * 1000)), rev='her1'); deliver(a)          # 只有分頁 A 收到
        b.evaluate("window.__offline=true"); edit(b, "t.name='舊分頁改的'"); a.wait_for_timeout(600)  # 分頁 B 還是舊的；內容經 storage 進到 A
        b.close(); edit(a, "t.days=5"); a.wait_for_timeout(1800)
        names = [t['name'] for t in trips(a)]
        check('同步 2：舊分頁的內容不會經由另一個分頁蓋掉雲端', cl.trip()['name'] == '她的新版' and any('舊分頁改的' in n for n in names), str([cl.trip()['name'], names]))

    @case
    def c05_兩個分頁基準不同且都改過():
        cl = Cloud(); cl.put(mk(at=1000)); a, b = device(cl, [link()], pages=2)
        for p in (a, b): p.evaluate("window.__auto=false;window.__offline=true")
        cl.put(mk(name='她的新版', at=int(time.time() * 1000)), rev='her1'); deliver(a)
        edit(a, "t.places[0].note='A 分頁的修改'"); a.wait_for_timeout(50)
        edit(b, "t.name='舊分頁改的'"); a.wait_for_timeout(700)
        ts = trips(a); m = main(a)
        check('同步 2：storage 收到不同基準的內容 → 走衝突處理，兩份都留著', m['name'] == '她的新版' and m['places'][0]['note'] == 'A 分頁的修改' and any('舊分頁改的' in t['name'] for t in ts if t['id'] != ID), str([t['name'] for t in ts]))
        for p in (a, b): p.evaluate("window.__offline=false")
        deliver(b); a.wait_for_timeout(500); edit(a, "t.days=4"); a.wait_for_timeout(2500)
        n = [len([t for t in copies(p) if '舊分頁改的' in t['name']]) for p in (a, b)]
        check('同步 2：兩個分頁各自處理同一個衝突，副本不重複', max(n) == 1 and cl.trip()['name'] == '她的新版', str(n))

    @case
    def c06_兩個分頁正常輪流改不會多出副本():
        cl = Cloud(); cl.put(mk(at=1000)); a, b = device(cl, [link()], pages=2)
        for i in range(3):
            edit(a, f"t.name='A{i}'"); a.wait_for_timeout(1500); deliver(b); deliver(a)
            edit(b, f"t.places[0].note='B{i}'"); a.wait_for_timeout(1500); deliver(a); deliver(b)
        a.wait_for_timeout(1500); t = cl.trip()
        check('同步 2：兩個分頁輪流改 → 都推上去、沒有多餘副本', t['name'] == 'A2' and t['places'][0]['note'] == 'B2' and not copies(a) and not copies(b), str([t['name'], t['places'][0]['note'], len(copies(a)), len(copies(b))]))

    # ---------- 3. 雲端時間比基準舊 ----------
    @case
    def c07_雲端時間較舊但內容不同():
        cl = Cloud(); cl.put(mk(name='慢時鐘的新版', at=5000)); p = device(cl, [link(at=9000, name='這台的版本')]); p.wait_for_timeout(1700)
        check('同步 3：雲端時間比基準舊 → 不強制蓋回去，兩份都保留', cl.trip()['name'] == '慢時鐘的新版' and main(p)['name'] == '慢時鐘的新版' and len(copies(p)) == 1 and copies(p)[0]['name'].startswith('這台的版本'), str([cl.trip()['name'], [t['name'] for t in trips(p)]]))
        edit(p, "t.days=5"); p.wait_for_timeout(1700)
        check('同步 3：之後在這台修改照常推得上去', cl.trip()['days'] == 5 and cl.trip()['name'] == '慢時鐘的新版' and len(copies(p)) == 1, str(cl.trip()['days']))

    @case
    def c08_雲端時間較舊但內容相同():
        cl = Cloud(); cl.put(mk(at=5000)); p = device(cl, [link(at=9000)]); p.wait_for_timeout(1700)
        check('同步 3：雲端時間較舊但內容一樣 → 不推、不另存', not copies(p) and p.evaluate("window.__commits") == 0, str(p.evaluate("window.__commits")))

    # ---------- 4. 兩台算出同一個 updatedAt ----------
    @case
    def c09_同一時間戳記兩台都改():
        cl = Cloud(); cl.put(mk(at=1000)); T = int(time.time() * 1000)
        p = device(cl, [link(at=T, base=1000, name='這台改的')], auto=False); cl.put(mk(name='她改的', at=T), rev='her1'); deliver(p); p.wait_for_timeout(1700)
        edit(p, "t.days=5"); p.wait_for_timeout(1700)
        check('同步 4：兩台時間戳記相同、內容不同 → 不當成自己的回音，另存副本', cl.trip()['name'] == '她改的' and len(copies(p)) == 1, str([cl.trip()['name'], len(copies(p))]))

    @case
    def c10_基準時間相同但雲端已換成別人的():
        cl = Cloud(); T = int(time.time() * 1000) - 60000; cl.put(mk(name='她改的', at=T), rev='her1'); p = device(cl, [link(at=T, name='這台的')]); p.wait_for_timeout(300)
        edit(p, "t.days=5"); p.wait_for_timeout(1700)
        check('同步 4：基準時間相同但內容是別人的 → 不蓋掉', cl.trip()['name'] == '她改的' and any('這台的' in t['name'] for t in trips(p)) or cl.trip()['name'] == '她改的' and main(p)['name'] == '她改的', str([cl.trip()['name'], [t['name'] for t in trips(p)]]))

    @case
    def c11_推送瞬間雲端換成同時間的別人版本():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [link()]); p.wait_for_timeout(200)
        edit(p, "t.name='第一次'"); p.wait_for_timeout(1700); at = cl.trip()['updatedAt']
        cl.put(mk(name='她改的', at=at, line=cl.trip()['line']), rev='her1'); edit(p, "t.days=5"); p.wait_for_timeout(3200)
        check('同步 4：推送前雲端被換成時間相同的別人版本 → 交易擋下，改不同欄位就合併', cl.trip()['name'] == '她改的' and cl.trip()['days'] == 5 and not copies(p), str([cl.trip()['name'], len(copies(p))]))

    # ---------- 5. 貼連結／配對 ----------
    def pair_path():
        import base64
        return '?pair=' + ID + '#fb=' + base64.urlsafe_b64encode(json.dumps(CFG).encode()).decode().rstrip('=')
    @case
    def c12_配對時這台有未同步修改但較舊():
        cl = Cloud(); cl.put(mk(name='她的新版', at=9000), rev='her1')
        for nm, t in {'同步中有未推修改': link(at=8000, base=1000, name='這台沒推的'), '沒開同步': {**mk(at=8000, name='這台沒推的')}}.items():
            p = device(cl, [t], path=pair_path()); p.wait_for_timeout(1700)
            check(f'同步 5：配對連結、這台{nm} → 這台的另存副本', main(p)['name'] == '她的新版' and any(c['name'].startswith('這台沒推的') for c in copies(p)) and cl.trip()['name'] == '她的新版', str([x['name'] for x in trips(p)]))

    @case
    def c13_配對新裝置與內容相同():
        cl = Cloud(); cl.put(mk(name='她的新版', at=9000), rev='her1')
        p = device(cl, [{**mk(name='別趟'), 'id': 'othertrip001'}], path=pair_path()); p.wait_for_timeout(700); edit(p, "t.days=6"); p.wait_for_timeout(1700)
        check('同步 5：新裝置配對 → 直接加入、之後能推', cl.trip()['days'] == 6 and not copies(p), str(cl.trip()['days']))
        cl = Cloud(); cl.put(mk(at=9000), rev='her1'); p = device(cl, [mk(at=8000)], path=pair_path()); p.wait_for_timeout(700)
        check('同步 5：配對時內容相同 → 不多一份', not copies(p) and main(p).get('synced') is True)

    # ---------- 6. 帳號上傳 ----------
    KEN = {'uid': 'uid_ken', 'email': 'ken@gmail.com', 'emailVerified': True, 'providerData': [{'providerId': 'google.com'}]}
    ACCT = {'acct': {'on': True, 'auto': False, 'asked': True, 'uid': 'uid_ken'}}
    MEM = dict(owner='uid_ken', ownerEmail='ken@gmail.com', members={'uid_ken': 'ken@gmail.com'}, memberUids=['uid_ken'], memberEmails=['ken@gmail.com'])
    @case
    def c14_清單還沒回來就按上傳():
        cl = Cloud(); cl.put(mk(name='雲端較新的', at=9000), rev='c1', col='userTrips', **MEM)
        p = device(cl, [mk(at=2000, name='這台舊的')], settings=ACCT, user=KEN, auto=False)
        p.wait_for_function("!!TripApp.A.user"); p.click('#btnShare'); p.click('[data-mact=acctUp]'); p.wait_for_timeout(700)
        check('同步 6：雲端清單還沒回來 → 不會寫入', p.evaluate("window.__sets") == 0 and cl.trip(col='userTrips')['name'] == '雲端較新的', str(cl.trip(col='userTrips')['name']))
        deliver(p, 'userTrips'); p.wait_for_timeout(300)
        if not copies(p): p.evaluate("document.querySelector('#modal [data-mact=close]').click()")  # 分享視窗還開著：關掉才合併
        p.wait_for_timeout(1700); names = [t['name'] for t in trips(p)]
        check('同步 6：清單回來後 → 雲端不被蓋掉、這台的另存副本', cl.trip(col='userTrips')['name'] == '雲端較新的' and any(n.startswith('這台舊的') for n in names) and '雲端較新的' in names, str(names))

    @case
    def c15_正常上傳且上傳中又改():
        cl = Cloud(); p = device(cl, [mk(at=2000)], settings=ACCT, user=KEN); p.wait_for_function("!!TripApp.A.user"); p.wait_for_timeout(200)
        p.evaluate("(()=>{const f=window.__cc;window.__cc=async(...a)=>{const r=await f(...a);await new Promise(z=>setTimeout(z,400));return r}})()")
        p.click('#btnShare'); p.click('[data-mact=acctUp]'); p.wait_for_timeout(250); edit(p, "t.name='上傳中改的'"); p.wait_for_timeout(700); deliver(p, 'userTrips'); p.wait_for_timeout(2500)
        check('同步 6：上傳途中又改 → 後來的修改也會上雲端、沒有副本', cl.trip(col='userTrips')['name'] == '上傳中改的' and not copies(p), str([cl.trip(col='userTrips')['name'], len(copies(p))]))

    # ---------- 7. 衝突視窗與副本提醒 ----------
    @case
    def c16_衝突視窗():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()], auto=True)
        edit(p, "t.name='這台改的'"); cl.put(mk(name='她改的', at=int(time.time() * 1000) + 50), rev='h'); deliver(p)
        vis = lambda: p.evaluate("!document.querySelector('#modal').hidden") and '衝突' in p.locator('#modalBody').inner_text()
        a = vis(); p.screenshot(path=f'{out}/70_conflict_modal.png') if a else None
        p.mouse.click(5, 5); p.keyboard.press('Escape'); p.wait_for_timeout(200)
        check('同步 7：衝突用視窗提醒，點旁邊或 Esc 不會關掉', a and vis())
        p.reload(); p.wait_for_timeout(900)
        check('同步 7：還沒按過就重新開啟 → 再提醒一次', vis())
        if not vis(): return
        p.click('#modalBody [data-mact=see]'); p.wait_for_timeout(300)
        txt = lambda: p.locator('#tabBody').inner_text()
        ok = [('不會同步' in txt())]
        for tab in ('places', 'add', 'list'): p.click(f'#tabs button[data-tab={tab}]'); p.wait_for_timeout(100); ok.append('不會同步' in txt())
        p.click('#tabs button[data-tab=plan]'); p.wait_for_timeout(200); p.screenshot(path=f'{out}/71_conflict_copy.png')
        check('同步 7：副本的每個分頁都有「不會同步」提醒', all(ok), str(ok))
        p.select_option('#tripSelect', ID); p.wait_for_timeout(300)
        check('同步 7：正本沒有這個提醒', '不會同步' not in txt())
        p.reload(); p.wait_for_timeout(900)
        check('同步 7：看過就不再跳、提醒條重新開啟後還在', not vis() and p.evaluate("(()=>{const c=TripApp.S.data.trips.find(t=>t.name.includes('衝突副本'));TripApp.S.data.current=c.id;TripApp.renderAll();return document.querySelector('#tabBody').innerText.includes('不會同步')})()"))

    @case
    def c17_正在用別的視窗時衝突():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()], auto=True)
        edit(p, "t.name='這台改的'"); p.click('#btnSettings'); cl.put(mk(name='她改的', at=int(time.time() * 1000) + 50), rev='h'); deliver(p)
        a = p.locator('#sName').count() == 1; p.click('#modalBody [data-mact=close]'); p.wait_for_timeout(400)
        check('同步 7：正在用別的視窗時不打斷，關掉後才跳衝突提醒', a and p.evaluate("!document.querySelector('#modal').hidden") and '衝突' in p.locator('#modalBody').inner_text())

    # ---------- 8、9. 排序模式 ----------
    @case
    def c18_切換就離開排序模式():
        p = device(Cloud(), [mk(), {**mk(name='第二趟'), 'id': 'othertrip001'}])
        on = lambda: p.locator('#tabBody .grip').count() > 0
        p.click('[data-act=reorder]'); a = on(); p.select_option('#tripSelect', 'othertrip001'); p.wait_for_timeout(300); b = on()
        p.select_option('#tripSelect', ID); p.wait_for_timeout(200)
        if not on(): p.click('[data-act=reorder]')
        p.click('#tabs button[data-tab=places]'); p.click('#tabs button[data-tab=plan]'); p.wait_for_timeout(200); c = on()
        check('排序 8：切換旅程、切換分頁後自動離開排序模式', a and not b and not c, str([a, b, c]))
        p.click('#btnSettings'); p.click('[data-mact=help]'); p.wait_for_timeout(200); h = p.locator('#modalBody').inner_text()
        check('排序 9：說明的按鈕名稱是「排序」', '調整順序' not in h and '「排序」' in h)

    # ---------- 其他：修的時候不能弄壞的 ----------
    @case
    def c20_復原不會蓋掉同行者的更新():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.click('[data-act=reorder]'); p.locator('.stop .daysel').first.select_option('2'); p.wait_for_timeout(1700); p.evaluate("window.__c0=window.__commits")
        p.evaluate("TripApp.undo()"); p.wait_for_timeout(1700)
        check('復原：自己推過之後復原 → 照常推、沒有副本', p.evaluate("window.__commits-window.__c0") == 1 and not copies(p), str([p.evaluate("window.__commits-window.__c0"), len(copies(p))]))
        p.click('[data-act=reorder]') if not p.locator('.stop .daysel').count() else None
        p.locator('.stop .daysel').first.select_option('2'); p.wait_for_timeout(1700)
        cl.put({**cl.trip(), 'name': '她的更新'}, at=int(time.time() * 1000) + 500, rev='h2'); deliver(p); p.evaluate("TripApp.undo()"); p.wait_for_timeout(2000)
        check('復原：中間收到同行者更新 → 她的更新還在', cl.trip()['name'] == '她的更新', cl.trip()['name'])

    @case
    def c21_推送結果遲到與連續修改():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.evaluate("window.__beforeResolve=async()=>{await window.__deliver('%s');await new Promise(z=>setTimeout(z,1500))};0" % ID)
        edit(p, "t.name='一'"); p.wait_for_timeout(1300); edit(p, "t.name='二'"); p.wait_for_timeout(1500); edit(p, "t.name='三'"); p.wait_for_timeout(5000); deliver(p)
        check('回音先到、推送途中一直改 → 最後一次有推上去、沒有副本', cl.trip()['name'] == '三' and not copies(p), str([cl.trip()['name'], len(copies(p))]))

    @case
    def c22_推送途中別人接著改():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.expose_function('__other', lambda: cl.put({**cl.trip(), 'days': 7}, at=cl.trip()['updatedAt'] + 5, rev='h7'))
        p.evaluate("window.__beforeResolve=async()=>{window.__beforeResolve=null;await window.__other();await window.__deliver('%s');await new Promise(z=>setTimeout(z,200))};0" % ID)
        edit(p, "t.name='我改的'"); p.wait_for_timeout(2500); m = main(p)
        check('推送完別人馬上接著改 → 兩人的都在、沒有副本', m['days'] == 7 and m['name'] == '我改的' and not copies(p), str([m['name'], m['days'], len(copies(p))]))
        edit(p, "t.dayStart='08:00'"); p.wait_for_timeout(1700)
        check('推送完別人馬上接著改 → 之後照常同步', cl.trip()['dayStart'] == '08:00' and cl.trip()['days'] == 7, str([cl.trip()['dayStart'], cl.trip()['days']]))

    @case
    def c23_推送後馬上關掉再開():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.evaluate("window.__beforeResolve=()=>new Promise(()=>{});0"); edit(p, "t.name='關掉前'"); p.wait_for_timeout(1700); edit(p, "t.days=4"); p.wait_for_timeout(400)
        p.reload(); p.wait_for_timeout(2500)
        check('推送成功但還沒收到結果就關掉 → 重開後不會多出副本、修改有推上去', cl.trip()['name'] == '關掉前' and cl.trip()['days'] == 4 and not copies(p), str([cl.trip()['days'], len(copies(p))]))

    @case
    def c24_遲到的舊快照():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()]); old = copy.deepcopy(cl.get('trips/' + ID)['d'])
        edit(p, "t.name='新的'"); p.wait_for_timeout(1700); edit(p, "t.days=4"); deliver(p, raw=old); p.wait_for_timeout(1700)
        check('遲到的舊快照 → 不會倒退、不會多出副本', cl.trip()['days'] == 4 and cl.trip()['name'] == '新的' and not copies(p), str([cl.trip()['name'], len(copies(p))]))

    @case
    def c25_雲端沒有這趟就補上():
        cl = Cloud(); p = device(cl, [link(at=5000)]); p.wait_for_timeout(1700); a = cl.trip() is not None
        edit(p, "t.days=4"); p.wait_for_timeout(1700)
        check('雲端沒有這趟 → 補上去、之後照常同步', a and cl.trip()['days'] == 4 and not copies(p))

    @case
    def c26_離線修改再上線():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()]); p.evaluate("window.__offline=true"); edit(p, "t.name='離線改的'"); p.wait_for_timeout(1700)
        p.evaluate("window.__offline=false"); deliver(p); p.wait_for_timeout(1700)
        check('離線改、上線後推上去（別人沒改）', cl.trip()['name'] == '離線改的' and not copies(p), cl.trip()['name'])

    # ---------- 獨立審查找到的情況（視窗開著時收到更新、分頁互相蓋設定、舊版 App、同時上傳…） ----------
    now = lambda: int(time.time()*1000)
    sub = lambda p, act: p.click(f'#modalBody [data-mact={act}]')
    @case
    def r01_edit_place_dialog():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.evaluate("(()=>{const b=document.createElement('button');b.dataset.act='edit';b.dataset.id='p1';document.body.appendChild(b);b.click();b.remove()})()")
        p.fill('#eNote', 'MY NOTE'); cl.put(mk(at=now(), checklist=[{'t':'HERS','done':False,'g':''}]), rev='h'); deliver(p); sub(p,'ok'); p.wait_for_timeout(1700)
        everywhere = json.dumps(trips(p), ensure_ascii=False)+json.dumps(cl.trip(), ensure_ascii=False)
        check('編輯地點時對方更新 → 我寫的備註沒有不見', 'MY NOTE' in everywhere, 'note gone from trips+cloud; copies=%d commits=%s'%(len(copies(p)), p.evaluate('window.__commits')))
    @case
    def r01b_delete_place_dialog():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [linkr()])
        p.evaluate("(()=>{const b=document.createElement('button');b.dataset.act='edit';b.dataset.id='p1';document.body.appendChild(b);b.click();b.remove()})()")
        cl.put(mk(at=now(), days=4), rev='h'); deliver(p); sub(p,'del'); p.wait_for_timeout(300)
        p.wait_for_timeout(1700); gone = lambda t: not any(x['id'] == 'p1' for x in t['places'])
        check('刪除地點的視窗開著時對方改天數 → 兩個都算數、沒有副本', main(p)['days'] == cl.trip()['days'] == 4 and gone(main(p)) and gone(cl.trip()) and not copies(p), str([main(p)['days'], len(copies(p))]))
    @case
    def r02_booking_dialog():
        bk=lambda **k: {**{'id':'book1','type':'hotel','title':'H','date':'2026-12-31','time':'','endDate':'','endTime':'','from':'','to':'','code':'','cost':0,'link':'','note':''},**k}
        cl = Cloud(); cl.put(mk(at=1000,bookings=[bk()])); p = device(cl, [link(bookings=[bk()])])
        p.evaluate("(()=>{const b=document.createElement('button');b.dataset.act='bkEdit';b.dataset.id='book1';document.body.appendChild(b);b.click();b.remove()})()")
        p.fill('#bk_note','mine'); cl.put(mk(at=now(),bookings=[bk(code='HERCODE')]), rev='h'); deliver(p); sub(p,'ok'); p.wait_for_timeout(1700)
        check('訂位視窗開著時對方更新 → 她填的代號沒被蓋掉', 'HERCODE' in json.dumps(cl.trip()) or len(copies(p))>0, 'cloud booking='+json.dumps(cl.trip()['bookings'])+' copies=%d'%len(copies(p)))
    @case
    def r03_settings_name():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()]); p.click('#btnSettings')
        cl.put(mk(name='HER NAME',at=now()), rev='h'); deliver(p); sub(p,'ok'); p.wait_for_timeout(1700)
        check('旅程設定開著時對方改名，我沒改就按儲存 → 名稱不會改回去', cl.trip()['name']=='HER NAME', 'cloud name=%s copies=%d'%(cl.trip()['name'],len(copies(p))))
    @case
    def r04_pick_for_day():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.evaluate("(()=>{const b=document.createElement('button');b.dataset.act='pickForDay';b.dataset.d='1';document.body.appendChild(b);b.click();b.remove()})()")
        cl.put(mk(at=now(),places=[place(1),place(2),place(3),place(4)]), rev='h'); deliver(p); sub(p,'ok'); p.wait_for_timeout(1700)
        check('「從清單加入」開著時對方排了新地點 → 不會被取消', next(x for x in cl.trip()['places'] if x['id']=='p4')['day']==1, 'p4.day=%s copies=%d'%(next(x for x in cl.trip()['places'] if x['id']=='p4')['day'],len(copies(p))))
    @case
    def r06_sync_on_in_A_edit_in_B():
        cl = Cloud(); a,b = device(cl, [mk(at=1000)], pages=2)
        a.click('#btnShare'); a.click('[data-mact=enableSync]'); a.wait_for_timeout(2500); on=main(a).get('synced')
        edit(b,"t.name='B edit'"); a.wait_for_timeout(2500)
        check('分頁 A 開同步、分頁 B 再編輯 → 同步還開著', main(a).get('synced') and cl.trip()['name']=='B edit', 'before=%s after A.synced=%s B.synced=%s cloud=%s'%(on,main(a).get('synced'),main(b).get('synced'),cl.trip()['name']))
    @case
    def r07_pair_link_with_old_tab():
        import base64
        cl = Cloud(); cl.put(mk(name='SHARED',at=9000),rev='h'); a = device(cl, [{**mk(name='other'),'id':'othertrip001'}], settings={'fbConfig':None})
        q=a.context.new_page(); q.errs=[]; q.goto(base+'?pair='+ID+'#fb='+base64.urlsafe_b64encode(json.dumps(CFG).encode()).decode().rstrip('=')); q.wait_for_timeout(2000)
        ls=json.loads(q.evaluate("localStorage.getItem('tripmap.v1')")); t=[x for x in ls['trips'] if x['id']==ID]
        a.close(); q.close(); r=ctxs[-1].new_page(); r.errs=[]; r.goto(base); r.wait_for_timeout(1200); r.evaluate("i=>{TripApp.S.data.current=i}",ID); edit(r,"t.name='AFTER REOPEN'"); r.wait_for_timeout(2000)
        check('有舊分頁時開配對連結 → 重新開啟後同步還在', cl.trip()['name']=='AFTER REOPEN', 'LS fbConfig=%s, trip.synced=%s, cloud=%s'%(bool(ls['settings'].get('fbConfig')), t and t[0].get('synced'), cl.trip()['name']))
    @case
    def r08_conflict_flag_other_tab():
        cl = Cloud(); cl.put(mk(at=1000)); a,b = device(cl, [link()], pages=2)
        for x in (a,b): x.evaluate("window.__auto=false")
        a.evaluate("window.__offline=true"); b.evaluate("window.__offline=true")
        edit(a,"t.name='MINE'"); a.wait_for_timeout(500); cl.put(mk(name='HERS',at=now()),rev='h'); deliver(a); a.wait_for_timeout(700)
        va=a.evaluate("!document.querySelector('#modal').hidden"); vb=b.evaluate("!document.querySelector('#modal').hidden")
        fl=json.loads(a.evaluate("localStorage.getItem('tripmap.v1')"))['flags'].get('conflicts')
        a.close(); b.reload(); b.wait_for_timeout(900)
        check('衝突視窗還沒按、分頁就關了 → 另一個分頁會提醒', b.evaluate("!document.querySelector('#modal').hidden"), 'dialog A=%s B=%s, LS flags.conflicts=%s, B copies=%d name=%s'%(va,vb,fl,len(copies(b)),main(b)['name']))
    @case
    def r09_old_client_blind():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        cl.put(mk(at=now(),days=4)); deliver(p); p.wait_for_timeout(200)
        edit(p,"t.name='MY PUSHED EDIT'"); p.wait_for_timeout(1700); ok=cl.trip()['name']
        cl.put(mk(at=now()+5,days=5)); deliver(p); p.wait_for_timeout(1700)
        hist=p.evaluate("localStorage.getItem('tripmap.hist')")or''
        check('舊版 App 整份蓋掉 → 我推過的版本在版本紀錄', bool(copies(p)) or 'MY PUSHED EDIT' in hist, 'pushed=%s copies=%d inHistory=%s modal=%s'%(ok,len(copies(p)),'MY PUSHED EDIT' in hist, p.evaluate("!document.querySelector('#modal').hidden")))
    @case
    def r10_edit_during_failing_push():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.evaluate("(()=>{const f=window.__cc;let n=0;window.__cc=async(...a)=>{if(n++==0){await new Promise(z=>setTimeout(z,2000));throw new Error('unavailable')}return f(...a)}})()")
        edit(p,"t.name='one'"); p.wait_for_timeout(1500); edit(p,"t.days=6"); p.wait_for_timeout(8000)
        check('推送失敗 → 自動重試，不用再改一次', cl.trip()['days']==6, 'cloud days=%s name=%s badge=%s'%(cl.trip()['days'],cl.trip()['name'],p.locator('#syncBadge').inner_text()))
    @case
    def r11_two_devices_upload():
        KEN={'uid':'uid_ken','email':'ken@gmail.com','emailVerified':True,'providerData':[{'providerId':'google.com'}]}; ACCT={'acct':{'on':True,'auto':False,'asked':True,'uid':'uid_ken'}}
        cl = Cloud(); a=device(cl,[mk(at=2000,name='PHONE')],settings=ACCT,user=KEN); b=device(cl,[mk(at=3000,name='PC')],settings=ACCT,user=KEN)
        b.evaluate("(()=>{const f=window.__cc;window.__cc=async(...a)=>{await new Promise(z=>setTimeout(z,1500));return f(...a)}})()")
        for x in (b,a): x.click('#btnShare'); x.click('[data-mact=acctUp]')
        a.wait_for_timeout(500); mid=cl.trip(col='userTrips'); a.wait_for_timeout(2000)
        for x in (a,b):
            deliver(x,'userTrips'); x.evaluate("(document.querySelector('#modal [data-mact=close]')||document.body).click()"); x.wait_for_timeout(300)  # 分享視窗關掉才合併
        a.wait_for_timeout(500)
        check('兩台同時第一次上傳同一趟 → 被蓋的那份留成副本', len(copies(a)) + len(copies(b)) == 1, 'cloud mid=%s end=%s copies=%d/%d A shows=%s'%(mid and mid['name'],cl.trip(col='userTrips')['name'],len(copies(a)),len(copies(b)),main(a)['name']))
    @case
    def r12_stop_sync_other_tab():
        cl = Cloud(); cl.put(mk(at=1000)); a,b = device(cl, [link()], pages=2)
        a.click('#btnShare'); a.click('[data-mact=disableSync]'); a.wait_for_timeout(600)
        edit(b,"t.name='PRIVATE'"); a.wait_for_timeout(2500)
        check('分頁 A 停止同步 → 分頁 B 的修改不會上傳', cl.trip()['name']!='PRIVATE', 'cloud=%s A.synced=%s B.synced=%s'%(cl.trip()['name'],main(a).get('synced'),main(b).get('synced')))
    @case
    def r13_delete_with_other_tab():
        cl = Cloud(); a,b = device(cl, [mk(at=1000),{**mk(name='second'),'id':'othertrip001'}], pages=2)
        a.click('#btnSettings'); a.click('[data-mact=delTrip]'); sub(a,'ok'); a.wait_for_timeout(500); gone=len(trips(a))
        b.evaluate("TripApp.S.data.current='othertrip001'"); edit(b,"t.days=5"); a.wait_for_timeout(700)
        check('開著另一個分頁時刪除旅程 → 不會復活', not any(t['id']==ID for t in trips(a)), 'after delete=%d now=%d'%(gone,len(trips(a))))
    @case
    def r14_timeout_lands_late():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.evaluate("(()=>{const f=window.__cc;let n=0;window.__cc=async(...a)=>{if(n++==0)await new Promise(z=>setTimeout(z,33000));return f(...a)}})()")
        edit(p,"t.name='one'"); p.wait_for_timeout(32000); edit(p,"t.days=6"); p.wait_for_timeout(5000); deliver(p); p.wait_for_timeout(2500)
        check('推送逾時後才落地 → 內容正確、沒有副本', cl.trip()['days']==6 and cl.trip()['name']=='one' and not copies(p), 'days=%s copies=%d'%(cl.trip()['days'],len(copies(p))))
    @case
    def r15_norev_same_time_dirty():
        cl = Cloud(); cl.put(mk(at=5000)); p = device(cl, [link(at=5000)]); cl.put(mk(name='HERS',at=5000)); edit(p,"t.days=6"); p.wait_for_timeout(1700)
        check('舊版 App 推的同一毫秒版本 → 不會被蓋掉', cl.trip()['name']=='HERS' or copies(p), 'cloud=%s copies=%d'%(cl.trip()['name'],len(copies(p))))
    @case
    def r16_two_conflicts():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        for i in (1,2):
            edit(p,f"t.name='MINE{i}'"); cl.put(mk(name=f'HERS{i}',at=now()+20),rev=f'h{i}'); deliver(p); p.wait_for_timeout(300)
        n=len(copies(p)); seen=0
        while seen<5 and p.evaluate("!document.querySelector('#modal').hidden"): sub(p,'ok'); seen+=1; p.wait_for_timeout(200)
        p.wait_for_timeout(1500)
        check('連續兩次衝突 → 兩份副本、提醒兩次', n==2 and seen==2 and cl.trip()['name']=='HERS2', f'{n} {seen}')
    @case
    def r17_leave_rejoin_signout():
        KEN={'uid':'uid_ken','email':'ken@gmail.com','emailVerified':True,'providerData':[{'providerId':'google.com'}]}; ACCT={'acct':{'on':True,'auto':False,'asked':True,'uid':'uid_ken'}}
        MEM=dict(owner='o',ownerEmail='o@x.com',members={'uid_ken':'ken@gmail.com','o':'o@x.com'},memberUids=['o','uid_ken'],memberEmails=['ken@gmail.com','o@x.com'])
        cl=Cloud(); cl.put(mk(at=1000),rev='r',col='userTrips',**MEM); p=device(cl,[{**mk(at=1000),'acct':True,'syncBase':1000,'syncRev':'r','syncVia':'acct'}],settings=ACCT,user=KEN); p.wait_for_timeout(300)
        cl.d['userTrips/'+ID]['d']['memberUids']=['o']; deliver(p,'userTrips'); lo=main(p).get('localOnly'); edit(p,"t.name='WHILE OUT'"); cl.put(mk(name='HERS',at=now()),rev='h',col='userTrips',**MEM); deliver(p,'userTrips'); p.wait_for_timeout(1700)
        check('被移出後修改再加入 → 兩份都在', lo and cl.trip(col='userTrips')['name']=='HERS' and len(copies(p))==1, str([lo,len(copies(p))]))
        edit(p,"t.days=7"); p.wait_for_timeout(1700); check('重新加入後能繼續同步', cl.trip(col='userTrips')['days']==7)
    @case
    def r18_dialog_in_B_edit_in_A():
        cl = Cloud(); cl.put(mk(at=1000)); a,b = device(cl, [link()], pages=2)
        b.evaluate("(()=>{const b=document.createElement('button');b.dataset.act='edit';b.dataset.id='p1';document.body.appendChild(b);b.click();b.remove()})()"); b.fill('#eNote','B NOTE')
        edit(a,"t.days=4"); a.wait_for_timeout(500); sub(b,'ok'); b.wait_for_timeout(1800)
        check('分頁 B 編輯地點時分頁 A 存檔 → B 寫的備註還在', 'B NOTE' in json.dumps(cl.trip())+json.dumps(trips(b)), 'lost; copies=%d'%len(copies(b)))
    @case
    def r19_itin_switch_trip():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link(),{**mk(name='second',places=[]),'id':'othertrip001'}])
        p.evaluate("(()=>{let n=0;window.TripServices.geocode=async(q)=>{await new Promise(z=>setTimeout(z,900));n++;return [{name:q,lat:24.3+n/50,lng:120.9}]};const A=TripApp;A.S.ui.tab='add';A.S.ui.itinOpen=true;A.S.ui.itin={days:[{day:3,title:'',items:[{name:'X1',on:true},{name:'X2',on:true}]}],city:'',ok:0,fail:[]};A.renderAll()})()")
        p.select_option('#itinTarget','cur'); p.click('[data-act=itinRun]'); p.wait_for_timeout(200); p.select_option('#tripSelect','othertrip001'); p.wait_for_timeout(4500)
        o=next(t for t in trips(p) if t['id']=='othertrip001'); m=main(p)
        check('貼上行程途中切到別趟 → 地點加回原本那趟', any(x['name']=='X2' for x in m['places']) , 'original has %s; other trip got %s'%([x['name'] for x in m['places']],[x['name'] for x in o['places']]))
    @case
    def r20_ls_full():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        edit(p,"t.name='MINE'"); p.wait_for_timeout(400)
        p.evaluate("(()=>{const f=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('tripmap'))throw new Error('Quota');return f.call(this,k,v)}})()")
        cl.put(mk(name='HERS',at=now()+20),rev='h'); deliver(p); p.wait_for_timeout(1500); p.reload(); p.wait_for_timeout(1500)
        check('儲存空間滿時衝突、再重開 → 兩份都在', cl.trip()['name']=='HERS' and any('MINE' in t['name'] for t in copies(p)), str([t['name'] for t in trips(p)]))

    @case
    def g1_two_tabs_near_simultaneous():
        cl = Cloud(); cl.put(mk(at=1000)); a,b = device(cl, [link()], pages=2)
        a.evaluate("(()=>{const t=TripApp.trip();t.checklist.push({t:'FROM_A',done:false,g:''});TripApp.save()})()")
        b.evaluate("(()=>{const t=TripApp.trip();t.checklist.push({t:'FROM_B',done:false,g:''});TripApp.save()})()")
        a.wait_for_timeout(4000); al=json.dumps(cl.trip())+json.dumps(trips(a))+json.dumps(trips(b))
        check('兩個分頁 0.2 秒內同時存檔 → 兩份修改都在', 'FROM_A' in al and 'FROM_B' in al, 'A=%s B=%s hist=%s copies=%d'%('FROM_A' in al,'FROM_B' in al,'FROM_A' in (a.evaluate("localStorage.getItem('tripmap.hist')")or''),len(copies(a))))
    @case
    def g2_leg_dialog_note():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()])
        p.evaluate("(()=>{const b=document.createElement('button');b.dataset.act='legEdit';b.dataset.key='p1>p2';document.body.appendChild(b);b.click();b.remove()})()")
        cl.put(mk(at=now(),legNotes={'p1>p2':'HER BUS'}),rev='h'); deliver(p); p.click('#modalBody [data-mact=ok]'); p.wait_for_timeout(1700)
        check('交通備註視窗開著時對方更新 → 她的備註還在', cl.trip()['legNotes'].get('p1>p2')=='HER BUS', str([cl.trip()['legNotes'],len(copies(p))]))
    @case
    def g3_restore_dialog():
        cl = Cloud(); cl.put(mk(at=1000)); p = device(cl, [link()]); edit(p,"t.days=4"); p.wait_for_timeout(1700)
        p.click('#btnShare'); p.click('[data-mact=hist]'); p.click('[data-mact=r0]')
        cl.put({**cl.trip(),'name':'HERS'},at=now(),rev='h'); deliver(p); p.click('#modalBody [data-mact=ok]'); p.wait_for_timeout(1700)
        check('還原版本時對方剛好更新 → 她的那份還在', cl.trip()['name']=='HERS' or copies(p), 'cloud=%s copies=%d inHist=%s'%(cl.trip()['name'],len(copies(p)),'HERS' in (p.evaluate("localStorage.getItem('tripmap.hist')")or'')))
    @case
    def g4_ask_day():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [linkr()])
        p.evaluate("(()=>{const b=document.createElement('button');b.dataset.act='toDay';b.dataset.id='p1';document.body.appendChild(b);b.click();b.remove()})()")
        cl.put(mk(at=now(),name='HERS'),rev='h'); deliver(p); p.click('#modalBody [data-mact=d3]'); p.wait_for_timeout(1700)
        day = lambda t: next(x for x in t['places'] if x['id'] == 'p1')['day']
        check('選「排到哪天」時對方改名 → 兩個都算數、沒有副本', main(p)['name'] == cl.trip()['name'] == 'HERS' and day(main(p)) == day(cl.trip()) == 3 and not copies(p), str([main(p)['name'], [day(t) for t in copies(p)]]))
    @case
    def g5_tab_acct_vs_plain():
        KEN={'uid':'uid_ken','email':'ken@gmail.com','emailVerified':True,'providerData':[{'providerId':'google.com'}]}
        cl = Cloud(); a,b=device(cl,[mk(at=2000)],settings={'acct':{'on':True,'auto':False,'asked':True,'uid':'uid_ken'}},user=KEN,pages=2)
        a.click('#btnShare'); a.click('[data-mact=acctUp]'); a.wait_for_timeout(1500); edit(b,"t.name='B edit'"); b.wait_for_timeout(2500); s1=(main(a).get('acct'),main(b).get('acct'),cl.trip(col='userTrips')['name'])
        for x in (a,b): deliver(x,'userTrips')
        a.wait_for_timeout(2000)
        check('分頁 A 上傳帳號、分頁 B 編輯 → 會上雲端、沒有多餘副本', cl.trip(col='userTrips')['name']=='B edit' and not copies(a), 'flags/cloud after edit=%s; after next snapshot cloud=%s copies=%s'%(s1,cl.trip(col='userTrips')['name'],[c['name'] for c in copies(a)]))

    KEN3={'uid':'uid_ken','email':'ken@gmail.com','emailVerified':True,'providerData':[{'providerId':'google.com'}]}
    OTHER3={**mk(name='second',at=1000),'id':'othertrip001'}
    store = lambda p: p.evaluate("JSON.parse(localStorage.getItem('tripmap.v1'))")
    act = lambda p, a, **k: p.evaluate("([a,k])=>{const b=document.createElement('button');b.dataset.act=a;Object.assign(b.dataset,k);document.body.appendChild(b);b.click();b.remove()}", [a, k])
    @case
    def n01_login_wiped_by_other_tab():
        cl = Cloud(); a, b = device(cl, [mk(at=1000)], pages=2)
        for p in (a, b): p.set_viewport_size({'width':1200,'height':850}); p.goto(base+'manifest.webmanifest')
        a.evaluate("(()=>{const d=JSON.parse(localStorage.getItem('tripmap.v1'));delete d.settings.acct;localStorage.setItem('tripmap.v1',JSON.stringify(d))})()")
        for p in (a, b): p.goto(base); p.wait_for_function("window.TripApp&&TripApp.S.data"); p.wait_for_timeout(600)
        a.click('#btnSettings'); a.wait_for_timeout(500)
        a.evaluate("u=>{TripAuth.signIn=async()=>{localStorage.setItem('__user',JSON.stringify(u));return TripAuth.user()}}", KEN3)
        a.click('[data-mact=login]'); a.wait_for_timeout(1200); s0 = store(a)['settings'].get('acct')
        edit(b, "t.days=5"); b.wait_for_timeout(700); s1 = store(a)['settings'].get('acct')
        a.reload(); a.wait_for_timeout(1200)
        check('桌機兩個分頁：A 登入後 B 存檔 → 登入設定還在、重開仍登入', bool((s1 or {}).get('on')) and a.evaluate("!!TripApp.A.user"), f'before={s0} after={s1} loggedIn={a.evaluate("!!TripApp.A.user")}')
    @case
    def n02_settings_dialog_stale_fields():
        cl = Cloud(); a, b = device(cl, [mk(at=1000)], settings={'fbConfig':None}, pages=2)
        b.click('#btnSettings')
        a.click('#btnSettings'); a.fill('#sKey','AIzaNEWKEY'); a.fill('#sFb', json.dumps(CFG)); a.click('#modalBody [data-mact=ok]'); a.wait_for_timeout(600)
        b.fill('#sName','renamed'); b.click('#modalBody [data-mact=ok]'); b.wait_for_timeout(700)
        s = store(a)['settings']
        check('B 的設定視窗開著時 A 改金鑰／Firebase，B 只改名字按儲存 → A 的設定還在', s['gkey']=='AIzaNEWKEY' and bool(s['fbConfig']), str([s['gkey'], s['fbConfig']]))
    @case
    def n03_delete_future_updatedAt():
        cl = Cloud(); f = int(time.time()*1000)+300000; cl.put(mk(at=f), rev='r')
        a, b = device(cl, [{**link(at=f),'syncRev':'r','syncVia':'link'}, OTHER3], pages=2)
        a.click('#btnSettings'); a.click('[data-mact=delTrip]'); a.click('#modalBody [data-mact=ok]'); a.wait_for_timeout(700)
        edit(b, "t.places[0].note='x'") if b.evaluate("TripApp.S.data.current") != ID else b.evaluate("(()=>{TripApp.S.data.current='othertrip001';TripApp.trip().days=4;TripApp.save()})()")
        a.wait_for_timeout(900)
        check('行程時間比這台快 5 分鐘（對方時鐘快）→ 刪除後不復活', not any(t['id']==ID for t in trips(a)+store(a)['trips']), str([t['name'] for t in trips(a)]))
    @case
    def n04_delete_last_trip_two_tabs():
        a, b = device(Cloud(), [mk(at=1000)], pages=2)
        a.click('#btnSettings'); a.click('[data-mact=delTrip]'); a.click('#modalBody [data-mact=ok]'); a.wait_for_timeout(1200)
        check('兩個分頁、刪掉唯一一趟 → 只有一趟空白旅程', len(trips(a))==1, str([t['name'] for t in trips(a)]))
    @case
    def n05_many_edits_while_dialog_open():
        a, b = device(Cloud(), [mk(at=1000)], pages=2); edit(b, "t.days=4"); b.wait_for_timeout(500)
        b.click('#btnShare'); b.wait_for_timeout(300)
        for i in range(45): edit(a, f"t.places[0].note='n{i}'"); a.wait_for_timeout(15)
        a.wait_for_timeout(600); b.keyboard.press('Escape'); b.wait_for_timeout(900)
        check('B 只是開著視窗沒改、A 改超過 40 次 → 沒有衝突副本', not copies(b) and main(b)['places'][0]['note']=='n44', str([[t['name'] for t in trips(b)], main(b)['places'][0]['note']]))
    @case
    def n06_stop_sync_not_persisted():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); a, b = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}, OTHER3], pages=2)
        b.click('#btnShare'); b.wait_for_selector('[data-mact=disableSync]')
        a.evaluate("TripApp.S.data.flags.zz=1;TripApp.save({silent:true});0"); a.wait_for_timeout(500)
        b.click('[data-mact=disableSync]'); b.wait_for_timeout(600); b.click('#modalBody [data-mact=close]'); b.wait_for_timeout(700)
        s = next(t for t in store(b)['trips'] if t['id']==ID)
        a.close(); b.reload(); b.wait_for_timeout(800)
        check('分享視窗開著時別的分頁存過檔，B 停止同步 → 重開後仍是停止', main(b)['synced'] is False, f"mem after={main(b)['synced']} stored={s['synced']}")
    @case
    def n07_deferred_older_than_tab_merge():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); a, b = device(cl, [{**link(),'syncRev':'r0','syncVia':'link'}], pages=2)
        for p in (a, b): p.evaluate("window.__auto=false")
        b.click('#btnShare'); b.wait_for_timeout(200)
        cl.put(mk(name='HERS', at=int(time.time()*1000)), rev='h'); deliver(b); deliver(a)
        edit(a, "t.days=7"); a.wait_for_timeout(1900)
        b.keyboard.press('Escape'); b.wait_for_timeout(1800); deliver(b); deliver(a); b.wait_for_timeout(1500)
        check('B 開視窗時暫存的雲端版本，A 已接著改並推完 → 關視窗不會退回舊版、沒有副本', not copies(b) and main(b)['days']==7 and cl.trip()['days']==7, str([[t['name'] for t in trips(b)], main(b)['days'], cl.trip()['days']]))
    @case
    def n08_late_snapshot_after_tab_merge():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); a, b = device(cl, [{**link(),'syncRev':'r0','syncVia':'link'}], pages=2)
        for p in (a, b): p.evaluate("window.__auto=false")
        cl.put(mk(name='HERS', at=int(time.time()*1000)), rev='h'); raw = copy.deepcopy(cl.d['trips/'+ID]['d']); deliver(a)
        edit(a, "t.days=7"); a.wait_for_timeout(1900)
        deliver(b, raw=raw); b.wait_for_timeout(300); deliver(b); b.wait_for_timeout(1500)
        check('B 的快照比分頁合併晚到一步 → 沒有多餘副本', not copies(b) and cl.trip()['days']==7, str([[t['name'] for t in trips(b)], cl.trip()['days']]))
    @case
    def n09_old_version_tab_overwrites_storage():
        a, b = device(Cloud(), [mk(at=1000)], pages=2); b.goto(base+'manifest.webmanifest')
        old = b.evaluate("localStorage.getItem('tripmap.v1')")
        edit(a, "t.name='NEW EDIT'"); a.wait_for_timeout(600)
        b.evaluate("s=>{const d=JSON.parse(s);d.flags.sheet='peek';localStorage.setItem('tripmap.v1',JSON.stringify(d))}", old); a.wait_for_timeout(800)
        a.reload(); a.wait_for_timeout(700)
        check('舊版分頁把舊資料寫回儲存 → 新版分頁的修改重開後還在', main(a)['name']=='NEW EDIT', main(a)['name'])
    @case
    def n10_mode_change_clock_back():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); f = int(time.time()*1000)+3600000
        a, b = device(cl, [{**link(),'syncRev':'r','syncVia':'link','modeAt':f}], pages=2)
        a.click('#btnShare'); a.click('[data-mact=disableSync]'); a.wait_for_timeout(500); a.click('#modalBody [data-mact=close]'); a.wait_for_timeout(300)
        edit(b, "t.days=6"); a.wait_for_timeout(1900)
        check('時鐘往回調後停止同步 → 不會被另一個分頁重新打開', not main(a)['synced'] and cl.trip()['days']==3, str([main(a)['synced'], cl.trip()['days']]))
    @case
    def n11_typing_inline_lost():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); a, b = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}, OTHER3], pages=2)
        b.click('#tabs [data-tab=add]'); b.fill('#addInput', '打到一半的地點清單'); b.focus('#addInput')
        a.evaluate("(()=>{const t=TripApp.S.data.trips.find(x=>x.id==='othertrip001');t.days=9;TripApp.save({trip:t})})()"); b.wait_for_timeout(800)
        v1 = b.input_value('#addInput'); b.fill('#addInput','第二次'); b.focus('#addInput')
        cl.put(mk(name='HERS', at=int(time.time()*1000)), rev='h'); deliver(b); b.wait_for_timeout(500)
        v2 = b.input_value('#addInput'); foc = b.evaluate("document.activeElement.id")
        check('正在輸入時別處更新 → 打的字與游標還在', v1=='打到一半的地點清單' and v2=='第二次' and foc=='addInput', str([v1, v2, foc]))
    @case
    def n12_delete_in_A_while_dialog_in_B():
        a, b = device(Cloud(), [mk(at=1000), OTHER3], pages=2)
        act(b, 'edit', id='p1'); b.fill('#eNote', 'B TYPED')
        a.click('#btnSettings'); a.click('[data-mact=delTrip]'); a.click('#modalBody [data-mact=ok]'); a.wait_for_timeout(600)
        o0 = next(t for t in trips(b) if t['id']=='othertrip001')['updatedAt']
        b.click('#modalBody [data-mact=ok]'); b.wait_for_timeout(700)
        o1 = next(t for t in trips(b) if t['id']=='othertrip001')['updatedAt']
        check('B 正在編輯的旅程被 A 刪掉 → 備註不會無聲消失、別趟不會被標成改過', 'B TYPED' in json.dumps(trips(b)) and o0==o1, str(['B TYPED' in json.dumps(trips(b)), o0, o1, b.inner_text('#toast')]))
    @case
    def n13_idle_no_pingpong():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); a, b = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}, OTHER3], pages=2)
        for p in (a, b): p.evaluate("(()=>{window.__w=0;const f=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='tripmap.v1')window.__w++;return f.call(this,k,v)}})()")
        edit(a, "t.days=4"); edit(b, "t.name='BB'"); a.wait_for_timeout(4000)
        w1 = [p.evaluate("window.__w") for p in (a, b)]; a.wait_for_timeout(4000); w2 = [p.evaluate("window.__w") for p in (a, b)]
        check('兩個分頁衝突後會靜下來', w1==w2, str([w1, w2]))
    @case
    def n14_readd_after_delete():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); a, b = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}, OTHER3], pages=2)
        a.click('#btnSettings'); a.click('[data-mact=delTrip]'); a.click('#modalBody [data-mact=ok]'); a.wait_for_timeout(600)
        g = any(t['id']==ID for t in trips(b))
        a.set_input_files('#fileInput', {'name':'x.json','mimeType':'application/json','buffer':json.dumps({'app':'trip-map','trip':mk(at=1000)}).encode()}); a.wait_for_timeout(800)
        r = [any(t['id']==ID for t in trips(p)) for p in (a, b)]; edit(b, "t.days=4"); a.wait_for_timeout(700)
        r += [any(t['id']==ID for t in trips(p)) for p in (a, b)]
        check('刪除後從備份匯入 → 兩個分頁都有、不會又被刪', not g and all(r), str([g, r]))
    @case
    def n15_rejoin_after_delete():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); a, b = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}, OTHER3], pages=2)
        a.click('#btnSettings'); a.click('[data-mact=delTrip]'); a.click('#modalBody [data-mact=ok]'); a.wait_for_timeout(600)
        a.goto(base + pair_path()); a.wait_for_timeout(1500)
        r = [any(t['id']==ID for t in trips(p)) for p in (a, b)]; b.evaluate("(()=>{TripApp.S.data.current='othertrip001';TripApp.trip().days=4;TripApp.save()})()"); a.wait_for_timeout(700)
        r += [any(t['id']==ID for t in trips(p)) for p in (a, b)]; a.reload(); a.wait_for_timeout(600); r.append(any(t['id']==ID for t in trips(a)))
        check('刪除後用連結重新加入 → 留得住', all(r), str(r))
    @case
    def n16_fresh_install_two_tabs():
        a = device(Cloud(), [mk(at=1000)]); c = a.context; a.goto(base+'manifest.webmanifest'); a.evaluate("localStorage.clear()"); b = c.new_page(); b.errs=[]; 
        a.goto(base, wait_until='commit'); b.goto(base); a.wait_for_timeout(1500)
        check('全新安裝開兩個分頁 → 只有一趟空白旅程', len(trips(a))==1 and len(trips(b))==1, str([[t['name'] for t in trips(p)] for p in (a, b)]))
    @case
    def n17_perf():
        big = [{**mk(name=f'T{k}', places=[place(i, day=i%10+1, note='備註'*30) for i in range(200)], days=10, at=1000), 'id': f'bigtrip{k:04d}'} for k in range(10)]
        a, b = device(Cloud(), big, pages=2)
        for p in (a, b): p.evaluate("(()=>{window.__long=[];new PerformanceObserver(l=>l.getEntries().forEach(e=>window.__long.push(Math.round(e.duration)))).observe({entryTypes:['longtask']})})()")
        for i in range(3): a.evaluate(f"(()=>{{TripApp.trip().name='E{i}';TripApp.save()}})()"); a.wait_for_timeout(1500)
        print('   longtasks A', a.evaluate("window.__long"), 'B', b.evaluate("window.__long"))
        check('大資料存檔不會卡超過 1 秒', max(a.evaluate("window.__long")+b.evaluate("window.__long")+[0]) < 1000)
    @case
    def n18_permission_revoked_retry():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); p = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}])
        p.evaluate("(()=>{window.__n=0;TripSync.pushIf=async()=>{window.__n++;throw Object.assign(new Error('x'),{code:'permission-denied'})}})()")
        edit(p, "t.days=5"); p.wait_for_timeout(20000); n = p.evaluate("window.__n")
        check('權限被拿掉 → 重試有間隔', 2 <= n <= 5, str(n))

    @case
    def n19_control_login_single_tab_and_mobile():
        for w, pages in ((1200, 1), (393, 2)):
            cl = Cloud(); ps = device(cl, [mk(at=1000)], pages=pages); ps = ps if pages > 1 else [ps]; a = ps[0]
            for p in ps: p.set_viewport_size({'width':w,'height':850}); p.goto(base+'manifest.webmanifest')
            a.evaluate("(()=>{const d=JSON.parse(localStorage.getItem('tripmap.v1'));delete d.settings.acct;localStorage.setItem('tripmap.v1',JSON.stringify(d))})()")
            for p in ps: p.goto(base); p.wait_for_function("window.TripApp&&TripApp.S.data"); p.wait_for_timeout(600)
            a.click('#btnSettings'); a.wait_for_timeout(500)
            a.evaluate("u=>{TripAuth.signIn=async()=>{localStorage.setItem('__user',JSON.stringify(u));return TripAuth.user()}}", KEN3)
            a.click('[data-mact=login]'); a.wait_for_timeout(1200); edit(ps[-1], "t.days=5"); a.wait_for_timeout(700)
            check(f'對照組 寬{w} 分頁{pages} 登入設定還在', bool((store(a)['settings'].get('acct') or {}).get('on')))
    @case
    def n20_every_way_out_merges_deferred():
        ways = {
          'Esc 關視窗': (lambda p: p.click('#btnShare'), lambda p: p.keyboard.press('Escape')),
          '點旁邊關視窗': (lambda p: p.click('#btnShare'), lambda p: p.mouse.click(3, 3)),
          '視窗換視窗再關': (lambda p: (p.click('#btnShare'), p.click('[data-mact=hist]')), lambda p: p.click('#modalBody [data-mact=close]')),
          '選點按取消': (lambda p: act(p, 'pickAdd'), lambda p: p.click('[data-act=cancelPick]')),
          '選點按 Esc': (lambda p: act(p, 'pickAdd'), lambda p: p.keyboard.press('Escape')),
          '選點時切旅程再取消': (lambda p: act(p, 'pickAdd'), lambda p: (p.select_option('#tripSelect','othertrip001'), p.click('[data-act=cancelPick]'))),
        }; bad = []
        for k, (op, cl_) in ways.items():
            cl = Cloud(); cl.put(mk(at=1000), rev='r'); p = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}, OTHER3]); op(p); p.wait_for_timeout(200)
            cl.put(mk(name='HERS', at=int(time.time()*1000)), rev='h'); deliver(p); held = main(p)['name'] != 'HERS'; cl_(p); p.wait_for_timeout(500)
            if not held or main(p)['name'] != 'HERS' or copies(p): bad.append([k, held, main(p)['name'], len(copies(p))])
        check('各種結束方式都會合併暫存的更新', not bad, str(bad))
    @case
    def n21_old_data_same_as_cloud():
        cl = Cloud(); cl.put(mk(at=1000)); o = mk(at=1000); o['synced'] = True; a, b = device(cl, [o], pages=2); a.wait_for_timeout(1700)
        edit(a, "t.days=6"); a.wait_for_timeout(1900); deliver(a); deliver(b); edit(b, "t.dayStart='07:00'"); a.wait_for_timeout(1900)
        check('舊資料（沒有新旗標）升級、兩個分頁 → 沒有副本、照常同步', not copies(a) and not copies(b) and cl.trip()['days']==6 and cl.trip()['dayStart']=='07:00', str([len(copies(a)), cl.trip()['days'], cl.trip()['dayStart']]))
    @case
    def n22_logout_login_other_user():
        MEM=dict(owner='uid_ken',ownerEmail='ken@gmail.com',members={'uid_ken':'ken@gmail.com'},memberUids=['uid_ken'],memberEmails=['ken@gmail.com'])
        cl=Cloud(); cl.put(mk(at=1000),rev='r',col='userTrips',**MEM)
        a,b=device(cl,[{**mk(at=1000),'acct':True,'syncBase':1000,'syncRev':'r','syncVia':'acct'},OTHER3],settings={'acct':{'on':True,'auto':True,'asked':True,'uid':'uid_ken'}},user=KEN3,pages=2); a.wait_for_timeout(1500)
        for p in (a,b): p.evaluate("u=>{localStorage.setItem('__user',JSON.stringify(u));0}", {**KEN3,'uid':'uid_z','email':'z@gmail.com'})
        a.reload(); b.reload(); a.wait_for_timeout(5000)
        t=main(a); rows=[(k,r['d']['owner']) for k,r in cl.d.items()]
        check('換另一個帳號登入 → 前一個人的旅程不會上傳到新帳號', not t.get('acct') and t.get('localOnly') and cl.d['userTrips/'+ID]['d']['owner']=='uid_ken' and not copies(a), str([t.get('acct'),t.get('localOnly'),rows]))
    @case
    def n23_job_throws():
        cl = Cloud(); cl.put(mk(at=1000), rev='r'); p = device(cl, [{**link(),'syncRev':'r','syncVia':'link'}])
        p.evaluate("(()=>{window.TripServices.geocode=async(q)=>[null];const A=TripApp;A.S.ui.tab='add';A.S.ui.itinOpen=true;A.S.ui.itin={days:[{day:3,title:'',items:[{name:'X1',on:true}]}],city:'',ok:0,fail:[]};A.renderAll()})()")
        p.select_option('#itinTarget','cur'); p.click('[data-act=itinRun]'); p.wait_for_timeout(500); p.errs.clear()
        cl.put(mk(name='HERS', at=int(time.time()*1000)), rev='h'); deliver(p); p.wait_for_timeout(1500)
        check('批次查地點中途出錯 → 之後的同步不會卡住', main(p)['name']=='HERS' or cl.trip()['name']!='HERS' or len(copies(p))>0, str([main(p)['name'], p.evaluate("JSON.stringify(TripApp.G.work)")]))

    def listtab(p):
        p.click('#tabs [data-tab=list]'); p.wait_for_timeout(100); p.click('[data-act=listSeg][data-k=split]'); p.focus('#memInput')
    SLOW = """(n)=>{let i=0;window.TripServices.geocode=async(q)=>{await new Promise(z=>setTimeout(z,900));i++;return [{name:q,lat:24.3+i/50,lng:120.9}]};const A=TripApp;A.S.ui.tab='add';A.S.ui.itinOpen=true;A.S.ui.itin={days:[{day:3,title:'',items:Array.from({length:n},(_,k)=>({name:'X'+k,on:true}))}],city:'',ok:0,fail:[]};A.renderAll();0}"""
    def job(p, n=6): p.evaluate(SLOW, n); p.select_option('#itinTarget','cur'); p.click('[data-act=itinRun]')
    everywhere = lambda cl, *ps: json.dumps(cl.trip() or {}, ensure_ascii=False) + ''.join(json.dumps(trips(p), ensure_ascii=False) for p in ps)
    synced4 = lambda: {**link(),'syncRev':'r0','syncVia':'link'}
    @case
    def m01_job_in_C_her_update_via_B():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); b, c = device(cl, [synced4()], pages=2)
        for p in (b, c): p.evaluate("window.__auto=false")
        job(c, 6); c.wait_for_timeout(1000)
        her = mk(at=int(time.time()*1000)); her['places'][0]['note'] = 'HER NOTE'; cl.put(her, rev='h'); deliver(b); deliver(c)
        c.wait_for_timeout(9000)
        al = everywhere(cl, b, c)
        check('C 批次查地點時、B 收到同行者的更新 → 她的修改還在雲端或副本', 'HER NOTE' in al, f"cloud note={cl.trip()['places'][0]['note']!r} rev={cl.trip().get('rev')} copies={[len(copies(p)) for p in (b,c)]} inHist={'HER NOTE' in (b.evaluate('localStorage.getItem(`tripmap.hist`)') or '')}")
    @case
    def m02_job_in_C_edit_in_B_local():
        cl = Cloud(); b, c = device(cl, [mk(at=1000)], pages=2); job(c, 6); c.wait_for_timeout(1000)
        edit(b, "t.places[0].note='B NOTE'"); c.wait_for_timeout(7500)
        check('C 批次查地點時、B 改備註（沒同步）→ B 的修改還在', 'B NOTE' in everywhere(cl, b, c), f"copies={[len(copies(p)) for p in (b,c)]} inHist={'B NOTE' in (b.evaluate('localStorage.getItem(`tripmap.hist`)') or '')}")
    @case
    def m03_typing_in_C_her_update_via_B():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); b, c = device(cl, [synced4()], pages=2)
        for p in (b, c): p.evaluate("window.__auto=false")
        listtab(c)
        c.focus('#memInput'); c.keyboard.type('one')
        her = mk(at=int(time.time()*1000)); her['places'][0]['note'] = 'HER NOTE'; cl.put(her, rev='h'); deliver(b); deliver(c)
        c.keyboard.press('Enter'); c.wait_for_timeout(1000); c.keyboard.type('two'); c.keyboard.press('Enter'); c.wait_for_timeout(4000)
        c.evaluate("document.activeElement.blur()"); c.wait_for_timeout(3000)
        check('C 正在打同行者名字時、B 收到同行者的更新 → 她的修改還在雲端或副本', 'HER NOTE' in everywhere(cl, b, c), f"cloud note={cl.trip()['places'][0]['note']!r} members={cl.trip()['members']} copies={[len(copies(p)) for p in (b,c)]}")
    @case
    def m04_single_device_add_checklist_during_update():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [synced4()]); listtab(p)
        p.focus('#memInput'); p.keyboard.type('pass'); cl.put(mk(name='HERS', at=int(time.time()*1000)), rev='h'); deliver(p)
        p.keyboard.type('port'); p.keyboard.press('Enter'); p.wait_for_timeout(500); p.evaluate("document.activeElement.blur()"); p.wait_for_timeout(2500)
        check('打同行者名字途中同行者更新、按 Enter 加入 → 接在她的版本後面，沒有副本', not copies(p) and 'passport' in main(p)['members'], str([len(copies(p)), main(p)['name'], main(p)['members']]))
    @case
    def m05_timer_lost_after_add():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [synced4()]); listtab(p)
        p.focus('#memInput'); p.keyboard.type('a'); act(p,'memAdd'); p.wait_for_timeout(1700); cl2 = cl.trip()
        cl.put({**cl2, 'name':'HERS'}, at=int(time.time()*1000), rev='h'); deliver(p); p.wait_for_timeout(14000)
        n1 = main(p)['name']; foc = p.evaluate("document.activeElement.id"); p.evaluate("document.activeElement.blur()"); p.wait_for_timeout(900)
        check('按「加入」後游標留在輸入框、不再打字 → 14 秒內會套用同行者更新', n1=='HERS', str([n1, foc, 'after blur', main(p)['name'], len(copies(p))]))
    @case
    def m06_half_typed_text_after_8s_or_select():
        r = []
        for how in ('wait', 'select'):
            cl = Cloud(); cl.put(mk(at=1000, members=['我','她']), rev='r0'); p = device(cl, [{**synced4(),'members':['我','她']}])
            p.click('#tabs [data-tab=list]')
            for k in p.evaluate("[...document.querySelectorAll('[data-act=listSeg]')].map(x=>x.dataset.k)"):
                if p.locator('#exAmount').count(): break
                p.click(f'[data-act=listSeg][data-k={k}]')
            p.click('#exAmount'); p.keyboard.type('1200'); cl.put(mk(name='HERS', at=int(time.time()*1000), members=['我','她']), rev='h'); deliver(p)
            if how == 'select': p.focus('#exPayer'); p.wait_for_timeout(900)
            else: p.wait_for_timeout(8600)
            r.append([how, p.input_value('#exAmount'), main(p)['name']])
        check('金額打好後停 8 秒、或去點付款人選單時套用更新 → 金額還在', all(x[1]=='1200' for x in r), str(r))
    @case
    def m07_recheck_result_late():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); a, b = device(cl, [synced4()], pages=2)
        for p in (a, b): p.evaluate("window.__auto=false")
        cl.put(mk(name='HERS', at=int(time.time()*1000)), rev='h'); deliver(a); a.wait_for_timeout(400)   # B 從分頁接到新基準
        her2 = mk(name='HERS2', at=int(time.time()*1000)); cl.put(her2, rev='h2')
        b.evaluate("(()=>{const f=TripSync.fetchOnce;TripSync.fetchOnce=async(id)=>{const r=await f(id);await new Promise(z=>setTimeout(z,4000));return r}})()")
        deliver(b); deliver(a); a.wait_for_timeout(400); edit(a, "t.days=7"); a.wait_for_timeout(1800); deliver(a); a.wait_for_timeout(3500); deliver(b); b.wait_for_timeout(1500)
        check('問伺服器的結果晚回來、期間另一個分頁已推新版 → 沒有副本、不退回', not copies(b) and main(b)['days']==7 and cl.trip()['days']==7, str([[t['name'] for t in trips(b)], main(b)['days'], cl.trip()['days']]))
    @case
    def m08_three_tabs_quiet():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); ps = device(cl, [synced4(), OTHER3], pages=3)
        for p in ps: p.evaluate("(()=>{window.__w=0;const f=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='tripmap.v1')window.__w++;return f.call(this,k,v)}})()")
        for i, p in enumerate(ps): edit(p, f"t.places[{i}].note='N{i}'")
        ps[0].wait_for_timeout(5000); w1=[p.evaluate("window.__w") for p in ps]; ps[0].wait_for_timeout(4000); w2=[p.evaluate("window.__w") for p in ps]
        al = everywhere(cl, *ps); check('三個分頁同時改 → 會靜下來、三份修改都在', w1==w2 and all(f'N{i}' in al for i in range(3)), str([w1, w2, [f'N{i}' in al for i in range(3)], len(copies(ps[0]))]))
    @case
    def m09_blank_renamed_kept():
        a, b = device(Cloud(), [{**mk(name='我的旅程', places=[], at=1000)}], pages=2)
        edit(a, "t.base={id:'base',name:'HOTEL',lat:24,lng:120,cat:'hotel',day:0}"); a.wait_for_timeout(400)
        b.click('#btnSettings'); b.click('[data-mact=newTrip]'); b.fill('#askIn','我的旅程'); b.click('#modalBody [data-mact=ok]'); b.wait_for_timeout(900)
        for p in (a, b): p.reload(); p.wait_for_timeout(500)
        check('使用者自己建的空白「我的旅程」不會被丟掉', [len(trips(p)) for p in (a, b)] == [2, 2] and 'HOTEL' in json.dumps(trips(a)), str([[t['name'] for t in trips(p)] for p in (a, b)]))
    @case
    def m10_upload_reid_other_tab():
        cl = Cloud(); cl.put(mk(name='別人的', at=5), rev='x', col='userTrips', owner='z', ownerEmail='z@x.com', members={'z':'z@x.com'}, memberUids=['z'], memberEmails=['z@x.com'])
        a, b = device(cl, [mk(at=1000), OTHER3], settings={'acct':{'on':True,'auto':False,'asked':True,'uid':'uid_ken'}}, user=KEN3, pages=2)
        a.click('#btnShare'); a.click('[data-mact=acctUp]'); a.wait_for_timeout(2000)
        r = [sorted(t['name'] for t in trips(p)) for p in (a, b)]; edit(b, "t.days=t.days+1"); a.wait_for_timeout(2500)
        r2 = [sorted(t['name'] for t in trips(p)) for p in (a, b)]
        check('代碼被別人用掉、換新代碼上傳 → 兩個分頁都只有一份', r==r2==[sorted(['台中跨年','second'])]*2, str([r, r2]))

    canon3 = lambda t: json.dumps([t['name'], t['days'], t['places'][0]['note']], ensure_ascii=False)
    @case
    def f01_亂數測試():
        import random
        for seed in [int(x) for x in os.environ.get('SEEDS', '1,2').split(',')]:
            R = random.Random(seed); cl = Cloud(); cl.put(mk(at=1000), rev='r0')
            A = device(cl, [synced4(), OTHER3], pages=2); B = device(cl, [synced4(), OTHER3], pages=2); ps = A + B; toks = []; log = []
            for p in ps: p.evaluate("window.__auto=false")
            for n in range(22):
                i = R.randrange(4); p = ps[i]; op = R.choice(['edit', 'edit', 'edit', 'modal', 'close', 'deliver', 'deliver', 'wait', 'offline', 'online'])
                if op == 'edit' and p.evaluate("TripApp.S.data.current") == ID:
                    k = f'<{i}{n}>'; toks.append(k); log.append(k); edit(p, f"t.places[0].note+='{k}'")
                elif op == 'modal' and p.evaluate("document.querySelector('#modal').hidden"): p.evaluate("document.querySelector('#btnShare').click()"); log.append(f'modal{i}')
                elif op == 'close': p.evaluate("(document.querySelector('#modal [data-mact=close]')||document.querySelector('#modal [data-mact=ok]')||document.body).click()"); log.append(f'close{i}')
                elif op == 'deliver': deliver(p); log.append(f'deliver{i}')
                elif op in ('offline', 'online'): p.evaluate(f"window.__offline={'true' if op == 'offline' else 'false'}"); log.append(op + str(i))
                p.wait_for_timeout(R.choice([20, 150, 400, 1300]))
            for p in ps: p.evaluate("window.__offline=false;window.dispatchEvent(new Event('online'))")
            for _ in range(5):
                for p in ps:
                    for _k in range(6): p.evaluate("(document.querySelector('#modal [data-mact=close]')||document.querySelector('#modal [data-mact=ok]')||document.body).click()"); p.wait_for_timeout(20)
                    deliver(p)
                ps[0].wait_for_timeout(1500)
            al = everywhere(cl, *ps); lost = [k for k in toks if k not in al]
            stored = json.dumps(cl.trip(), ensure_ascii=False) + ''.join(json.dumps(store(p), ensure_ascii=False) for p in (A[0], B[0])); lost2 = [k for k in toks if k not in stored]
            same = {canon3(main(p)) for p in ps} | {canon3(cl.trip())}
            check(f'亂數測試 {seed}：兩台各兩個分頁，每筆修改都還在、最後內容一致', not lost and not lost2 and len(same) == 1 and not any(p.errs for p in ps), str([lost, lost2, len(same), len(copies(A[0])), len(copies(B[0])), [p.errs for p in ps], log]))
            for p in ps[::2]: p.context.close()

    KENX={'uid':'uid_ken','email':'ken@gmail.com','emailVerified':True,'providerData':[{'providerId':'google.com'}]}
    linkr = lambda **k: {**link(**k),'syncRev':'r0','syncVia':'link'}
    tms = lambda: int(time.time()*1000)
    @case
    def k01_split_checkbox_shifts():
        cl = Cloud(); M=['我','小美','阿明','小華']; cl.put(mk(at=1000, members=M), rev='r0'); p = device(cl, [linkr(members=M)])
        p.click('#tabs [data-tab=list]'); p.click('[data-act=listSeg][data-k=split]'); p.fill('#exAmount','900')
        p.evaluate("(()=>{const x=[...document.querySelectorAll('#exSplit input')].find(x=>x.value==='阿明');x.click()})()")
        q = "[...document.querySelectorAll('#exSplit input')].filter(x=>!x.checked).map(x=>x.value)"; before = p.evaluate(q)
        cl.put(mk(at=tms(), members=['我','阿明','小華']), rev='h'); deliver(p); after = p.evaluate(q)
        check('分帳取消勾選阿明後、同行者移除小美 → 沒勾的仍是阿明', before==['阿明'] and after==['阿明'], str([before, after]))
    @case
    def k02_payer_removed():
        cl = Cloud(); M=['我','小美','阿明']; cl.put(mk(at=1000, members=M), rev='r0'); p = device(cl, [linkr(members=M)])
        p.click('#tabs [data-tab=list]'); p.click('[data-act=listSeg][data-k=split]'); p.fill('#exAmount','900'); p.select_option('#exPayer','小美')
        cl.put(mk(at=tms(), members=['我','阿明']), rev='h'); deliver(p); v = p.input_value('#exPayer')
        check('選好的付款人被同行者移除 → 選單不會變空白', v in ('我','阿明'), repr(v))
    @case
    def k03_recheck_after_stop_sync():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); a, b = device(cl, [linkr()], pages=2)
        for p in (a, b): p.evaluate("window.__auto=false")
        cl.put(mk(name='HERS', at=tms()), rev='h'); deliver(a); a.wait_for_timeout(400); cl.put(mk(name='HERS2', at=tms()), rev='h2')
        b.evaluate("(()=>{const f=TripSync.fetchOnce;TripSync.fetchOnce=async(id)=>{const r=await f(id);await new Promise(z=>setTimeout(z,2500));return r}})()")
        deliver(b); b.click('#btnShare'); b.click('[data-mact=disableSync]'); b.wait_for_timeout(300); b.click('#modalBody [data-mact=close]'); b.wait_for_timeout(5000)
        check('問伺服器途中按停止同步 → 內容不再被換掉、沒有副本', main(b)['name']=='HERS' and not copies(b) and not main(b)['synced'], str([main(b)['synced'], [t['name'] for t in trips(b)]]))
    @case
    def k04_two_updates_while_typing_itin_name():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [linkr()])
        p.evaluate("(()=>{const A=TripApp;A.S.ui.tab='add';A.S.ui.itinOpen=true;A.S.ui.itin={days:[{day:1,title:'',items:[{name:'X1',on:true},{name:'X2',on:true}]}],city:'',ok:0,fail:[]};A.renderAll()})()")
        s = '[data-itin-name="1:0"]'; p.focus(s); p.keyboard.press('End'); p.keyboard.type('abc')
        for n in ('H1','H2'): cl.put(mk(name=n, at=tms()), rev=n); deliver(p)
        v = p.input_value(s); foc = p.evaluate("document.activeElement.dataset.itinName"); p.keyboard.type('d'); p.evaluate("document.activeElement.blur()"); p.wait_for_timeout(300)
        m = p.evaluate("TripApp.S.ui.itin.days[0].items[0].name")
        check('改名途中連來兩次更新 → 字、游標、最後存的都對', v=='X1abc' and foc=='1:0' and m=='X1abcd', str([v, foc, m]))
    @case
    def k05_focused_date_not_reverted():
        cl = Cloud(); cl.put(mk(at=1000, places=[]), rev='r0'); p = device(cl, [linkr(places=[])]); p.focus('#startDate')
        cl.put(mk(at=tms(), places=[], startDate='2027-01-05'), rev='h'); deliver(p); v = p.input_value('#startDate'); p.evaluate("document.activeElement.blur()"); p.wait_for_timeout(1700)
        check('游標在出發日時同行者改日期 → 用她的、離開欄位不會改回', v=='2027-01-05' and cl.trip()['startDate']=='2027-01-05' and p.evaluate("window.__commits")==0, str([v, cl.trip()['startDate']]))
    @case
    def k06_dirty_date_over_companion():
        cl = Cloud(); cl.put(mk(at=1000, places=[]), rev='r0'); p = device(cl, [linkr(places=[])]); p.focus('#dayStart'); p.keyboard.press('Delete')
        d = p.evaluate("[document.activeElement.id,document.querySelector('#dayStart').value]")
        cl.put(mk(at=tms(), places=[], dayStart='07:15'), rev='h'); deliver(p); v = p.input_value('#dayStart'); p.evaluate("document.activeElement.blur()"); p.wait_for_timeout(1700)
        check('時間欄位打到一半時同行者改時間 → 她的不會被改回', cl.trip()['dayStart']=='07:15' and main(p)['dayStart']=='07:15', str([d, v, cl.trip()['dayStart']]))
    @case
    def k07_no_focus_steal_from_modal():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [linkr(), {**mk(name='second'),'id':'othertrip001'}], pages=2); a, b = p
        b.click('#tabs [data-tab=add]'); b.fill('#addInput','half'); b.click('#btnSettings'); b.focus('#sName')
        a.evaluate("(()=>{const t=TripApp.S.data.trips.find(x=>x.id==='othertrip001');t.days=9;TripApp.save({trip:t})})()"); b.wait_for_timeout(900)
        check('視窗裡打字時背景更新 → 游標不被搶走、面板的字還在', b.evaluate("document.activeElement.id")=='sName' and b.input_value('#addInput')=='half', str([b.evaluate("document.activeElement.id"), b.input_value('#addInput')]))
    @case
    def k08_submit_not_restored():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); p = device(cl, [linkr()]); p.click('#tabs [data-tab=list]'); p.click('[data-act=listSeg][data-k=split]')
        p.focus('#memInput'); p.keyboard.type('小'); cl.put(mk(name='H1', at=tms()), rev='h1'); deliver(p); p.keyboard.type('美'); p.keyboard.press('Enter'); p.wait_for_timeout(1700)
        cl.put({**cl.trip(),'name':'H2'}, at=tms(), rev='h2'); deliver(p)
        check('加入後又來更新 → 輸入框是空的、名字只加一次', p.input_value('#memInput')=='' and main(p)['members']==['我','小美'] and main(p)['name']=='H2' and not copies(p), str([p.input_value('#memInput'), main(p)['members'], main(p)['name']]))

    # ---------- 自動合併（1.38）：兩台真的各自改、經過同一個雲端 ----------
    def pair():
        cl = Cloud(); cl.put(mk(at=1000), rev='r0'); a = device(cl, [linkr()]); b = device(cl, [linkr()])
        for p in (a, b): p.evaluate("window.__auto=false")
        return cl, a, b
    def settle_all(cl, *ps):
        for _ in range(3):
            for p in ps: deliver(p)
            ps[0].wait_for_timeout(1500)
    note = lambda t, i: next(x for x in t['places'] if x['id'] == f'p{i}')['note']
    @case
    def a01_離線改不同地點():
        cl, a, b = pair(); a.evaluate("window.__offline=true"); edit(a, "t.places[0].note='手機'"); a.wait_for_timeout(300); edit(b, "t.places[1].note='電腦'"); b.wait_for_timeout(1700)
        a.evaluate("window.__offline=false"); deliver(a); a.wait_for_timeout(300); toast = a.inner_text('#toast'); a.screenshot(path=f'{out}/72_merged.png'); settle_all(cl, a, b)
        got = [[note(t, 1), note(t, 2)] for t in (cl.trip(), main(a), main(b))]
        check('合併 1：離線改地點 A、對方改地點 B → 兩邊都有、沒有副本、有提示', got == [['手機', '電腦']] * 3 and not copies(a) and not copies(b) and '合併' in toast, str([got, len(copies(a)), toast]))
    @case
    def a02_同一個地點仍留副本():
        cl, a, b = pair(); a.evaluate("window.__offline=true"); edit(a, "t.places[0].note='手機'"); edit(b, "t.places[0].note='電腦'"); b.wait_for_timeout(1700)
        a.evaluate("window.__offline=false"); deliver(a); a.wait_for_timeout(500)
        check('合併 2：同一個地點都改 → 雲端當正本、這台的另存副本、跳視窗', note(cl.trip(), 1) == note(main(a), 1) == '電腦' and [note(t, 1) for t in copies(a)] == ['手機'] and '衝突' in a.locator('#modalBody').inner_text())
        a.screenshot(path=f'{out}/73_conflict_same_place.png')
    @case
    def a03_排順序與加地點():
        cl, a, b = pair(); a.evaluate("window.__offline=true"); edit(a, "[2,1,0].forEach((k,i)=>{t.places[k].order=i})")
        edit(b, "t.places.push(TripApp.C.sanitizePlace(Object.assign({},t.places[0],{id:'pnew',name:'甜點店',order:3})));t.places[1].note='要訂位'"); b.wait_for_timeout(1700)
        a.evaluate("window.__offline=false"); settle_all(cl, a, b); q = "TripApp.C.dayStops(TripApp.trip(),1).map(p=>p.id)"; s = [p.evaluate(q) for p in (a, b)]
        check('合併 3：我排順序、對方加地點又寫備註 → 都在、兩台順序一樣', s[0] == s[1] and [x for x in s[0] if x != 'pnew'] == ['p3', 'p2', 'p1'] and 'pnew' in s[0] and note(cl.trip(), 2) == '要訂位' and not copies(a), str([s, len(copies(a))]))
    @case
    def a04_推送途中又改():
        cl, a, b = pair(); a.evaluate("window.__txDelay=900"); edit(a, "t.places[0].note='一'"); a.wait_for_timeout(1500); edit(a, "t.places[2].note='途中'"); a.wait_for_timeout(400)
        a.evaluate("window.__offline=true;window.__txDelay=0"); a.wait_for_timeout(900); t = cl.trip(); t['days'] = 6; cl.put(t, at=tms() + 50, rev='h'); a.evaluate("window.__offline=false"); settle_all(cl, a, b)
        check('合併 4：推送途中又改、對方接著改 → 途中那筆沒有不見', [note(cl.trip(), 1), note(cl.trip(), 3), cl.trip()['days']] == ['一', '途中', 6] and not copies(a), str([note(cl.trip(), 1), note(cl.trip(), 3), cl.trip()['days'], len(copies(a))]))
    @case
    def a05_分不出誰改的就留副本():
        cl, a, b = pair(); a.evaluate("window.__offline=true"); edit(a, "t.places[0].note='手機'"); cl.put(mk(at=tms(), days=5)); a.evaluate("window.__offline=false"); deliver(a); a.wait_for_timeout(400)
        check('合併 5：對方是舊版 App → 不合併，兩份都留', main(a)['days'] == 5 and [note(t, 1) for t in copies(a)] == ['手機'])
        cl, a, b = pair(); a.evaluate("window.__offline=true"); edit(a, "t.places[0].note='手機'"); a.wait_for_timeout(400); a.evaluate("localStorage.removeItem('tripmap.last')"); cl.put(mk(at=tms(), days=5), rev='h')
        a.reload(); a.wait_for_timeout(1500); deliver(a); a.wait_for_timeout(400)
        check('合併 6：沒有上次同步的內容（剛從 1.37 更新）→ 不猜，兩份都留', main(a)['days'] == 5 and [note(t, 1) for t in copies(a)] == ['手機'], str([main(a)['days'], len(copies(a))]))
    @case
    def a06_關掉重開後仍能合併():
        cl, a, b = pair(); a.evaluate("window.__offline=true"); edit(a, "t.places[0].note='手機'"); a.wait_for_timeout(500); edit(b, "t.places[1].note='電腦'"); b.wait_for_timeout(1700)
        a.reload(); a.wait_for_timeout(1500); settle_all(cl, a, b)
        check('合併 7：離線改完關掉 App 再開 → 照樣合併', [note(cl.trip(), 1), note(cl.trip(), 2)] == ['手機', '電腦'] and not copies(a), str([note(cl.trip(), 1), note(cl.trip(), 2), len(copies(a))]))
    @case
    def f02_亂數改不同地方():
        import random
        for seed in [int(x) for x in os.environ.get('SEEDS', '1,2').split(',')]:
            R = random.Random(seed + 100); cl = Cloud(); cl.put(mk(at=1000), rev='r0'); A = device(cl, [synced4(), OTHER3], pages=2); ps = A + [device(cl, [synced4(), OTHER3])]; toks = []; log = []
            for p in ps: p.evaluate("window.__auto=false")
            for n in range(24):
                i = R.randrange(3); p = ps[i]; op = R.choice(['note', 'note', 'add', 'swap', 'deliver', 'deliver', 'offline', 'online', 'reload']); log.append(op + str(i))
                if op in ('note', 'add', 'swap') and p.evaluate("TripApp.S.data.current") != ID: continue
                k = f'<{i}{n}>'
                if op == 'note': toks.append(k); edit(p, f"t.places[{R.randrange(3)}].note+='{k}'")
                elif op == 'add': toks.append(k); edit(p, f"t.places.push(TripApp.C.sanitizePlace(Object.assign({{}},t.places[0],{{id:'q{i}x{n}',name:'{k}',note:'',day:{R.randrange(1, 4)},order:50}})))")
                elif op == 'swap': edit(p, "TripApp.C.dayStops(t,1).reverse().forEach((x,j)=>{x.order=j})")
                elif op == 'deliver': deliver(p)
                elif op == 'reload': p.wait_for_timeout(300); p.reload(); p.wait_for_function("window.TripApp&&TripApp.S.data")
                else: p.evaluate(f"window.__offline={'true' if op == 'offline' else 'false'}")
                p.wait_for_timeout(R.choice([20, 150, 400, 1300]))
            for p in ps: p.evaluate("window.__offline=false;window.dispatchEvent(new Event('online'))")
            for _ in range(6):
                for p in ps:
                    for _k in range(6): p.evaluate("(document.querySelector('#modal [data-mact=close]')||document.querySelector('#modal [data-mact=ok]')||document.body).click()"); p.wait_for_timeout(20)
                    deliver(p)
                ps[0].wait_for_timeout(1500)
            al = everywhere(cl, *ps); lost = [k for k in toks if k not in al]; view = lambda t: json.dumps(sorted([x['id'], x['note'], x['day'], x['order']] for x in t['places']), ensure_ascii=False)
            same = {view(main(p)) for p in ps} | {view(cl.trip())}; incloud = sum(k in json.dumps(cl.trip(), ensure_ascii=False) for k in toks)
            print(f'   亂數合併 {seed}：{len(toks)} 筆修改，{incloud} 筆在正本，副本 {len(copies(A[0]))}/{len(copies(ps[2]))}')
            check(f'亂數合併 {seed}：每筆修改都還在、最後內容一致', not lost and len(same) == 1, str([lost, len(same), log]))
            A[0].context.close(); ps[2].context.close()

    # ---------- 獨立審查重現的情況（12/26） ----------
    opened = lambda p, i='p1': p.evaluate("(i)=>{const b=document.createElement('button');b.dataset.act='edit';b.dataset.id=i;document.body.appendChild(b);b.click();b.remove()}", i)
    st = lambda t: [t['name'], [(x['id'], x['note'], x['day']) for x in t['places']], t['days']]
    @case
    def x1_推送結果遺失後改回來():
        for kind in ('note', 'add'):
            cl, a, b = pair(); a.evaluate("window.__beforeResolve=()=>new Promise(()=>{});0")
            edit(a, "t.places[0].note='打錯'" if kind == 'note' else "t.places.push(TripApp.C.sanitizePlace(Object.assign({},t.places[0],{id:'pnew',name:'誤加',order:9})))"); a.wait_for_timeout(1700)
            a.evaluate("window.__offline=true"); edit(a, "t.places[0].note=''" if kind == 'note' else "t.places=t.places.filter(x=>x.id!=='pnew')"); a.wait_for_timeout(400)
            deliver(b); b.wait_for_timeout(200); edit(b, "t.name='她改名'"); b.wait_for_timeout(1700)
            a.reload(); a.wait_for_timeout(2500); settle_all(cl, a, b)
            bad = main(a)['places'][0]['note'] == '打錯' or any(x['id'] == 'pnew' for x in main(a)['places'])
            check('合併：' + kind + ' 推送後結果遺失、我改回來、她接著改 → 我的還原不能無聲消失', not bad or copies(a))
    @case
    def x2_視窗開著另一分頁推送_前一版是自己推的():
        for own in (False, True):
            cl = Cloud(); cl.put(mk(at=1000), rev='r0'); a, b = device(cl, [linkr()], pages=2)
            if own: edit(a, "t.days=5"); a.wait_for_timeout(2500); deliver(a); deliver(b)
            opened(b, 'p2'); b.fill('#eNote', 'B分頁'); edit(a, "t.places[0].note='A分頁'"); a.wait_for_timeout(2200)
            c0 = note(cl.trip(), 1); deliver(b); sub(b, 'ok'); b.wait_for_timeout(2500); deliver(a); deliver(b); a.wait_for_timeout(1500)
            t = cl.trip()
            check(f'兩個分頁、前一版自己推的={own}：兩分頁都改 → 都還在', 'A分頁' in everywhere(cl, a, b) and 'B分頁' in everywhere(cl, a, b))
    @case
    def x3_舊版整份蓋過後新版接著改():
        cl, a, b = pair(); edit(a, "t.places[0].note='A早先同步的'"); a.wait_for_timeout(1700); deliver(b)
        a.evaluate("window.__offline=true"); edit(a, "t.places[2].note='A離線'"); a.wait_for_timeout(300)
        cl.put(mk(at=tms(), days=5)); deliver(b); b.wait_for_timeout(300); edit(b, "t.name='她'"); b.wait_for_timeout(1700)
        a.evaluate("window.__offline=false"); settle_all(cl, a, b)
        check('合併：舊版 App 蓋掉後、新版接著改 → A 早先的備註不能無聲消失', 'A早先同步的' in everywhere(cl, a, b))
    @case
    def x4_合併後復原與安靜():
        cl, a, b = pair(); a.evaluate("window.__offline=true"); opened(a, 'p1'); sub(a, 'del'); a.wait_for_timeout(300); edit(b, "t.places[1].note='電腦'"); b.wait_for_timeout(1700)
        a.evaluate("window.__offline=false"); deliver(a); a.wait_for_timeout(300); txt = a.inner_text('#toast'); settle_all(cl, a, b); n = [p.evaluate("window.__commits") for p in (a, b)]; settle_all(cl, a, b); n2 = [p.evaluate("window.__commits") for p in (a, b)]
        check('合併：合併後不再互推', n == n2 and st(main(a)) == st(main(b)) == st(cl.trip()) and not copies(a), str([n, n2, txt]))
    @case
    def x5_空間滿():
        cl, a, b = pair(); edit(a, "t.places[0].note='字'.repeat(1900);for(let i=0;i<300;i++)t.places.push(TripApp.C.sanitizePlace(Object.assign({},t.places[1],{id:'z'+i,note:'大'.repeat(1500)})))"); a.wait_for_timeout(3000)
        sz = "Object.fromEntries(Object.keys(localStorage).map(k=>[k,localStorage[k].length]))"; print('   ', a.evaluate(sz))
        a.evaluate("(()=>{let n=6e6;while(n>1000){try{localStorage.setItem('fill',(localStorage.fill||'')+'x'.repeat(n))}catch(e){n=Math.floor(n/2)}}})()")
        edit(a, "t.places[0].note='';t.places[2].note='加長'.repeat(900)"); a.wait_for_timeout(500); print('   ', a.evaluate(sz), a.inner_text('#toast'))
        a.wait_for_timeout(2500); edit(a, "t.places[1].note='最後一筆'"); a.wait_for_timeout(500); a.reload(); a.wait_for_timeout(1500); print('   ', a.evaluate(sz))
        check('空間滿後重開還在', note(main(a), 2) == '最後一筆')
    @case
    def x6_帳號版合併():
        KEN={'uid':'uid_ken','email':'ken@gmail.com','emailVerified':True,'providerData':[{'providerId':'google.com'}]}; ACCT={'acct':{'on':True,'auto':False,'asked':True,'uid':'uid_ken'}}
        MEM=dict(owner='o',ownerEmail='o@x.com',members={'uid_ken':'ken@gmail.com','o':'o@x.com'},memberUids=['o','uid_ken'],memberEmails=['ken@gmail.com','o@x.com'])
        cl=Cloud(); cl.put(mk(at=1000),rev='r',col='userTrips',**MEM); p=device(cl,[{**mk(at=1000),'acct':True,'syncBase':1000,'syncRev':'r','syncVia':'acct'}],settings=ACCT,user=KEN); p.wait_for_timeout(500)
        p.evaluate("window.__offline=true"); edit(p, "t.places[0].note='我'"); p.wait_for_timeout(300); t=mk(at=tms()+5); t['places'][1]['note']='她'; cl.put(t,rev='h',col='userTrips',**MEM); p.evaluate("window.__offline=false"); deliver(p,'userTrips'); p.wait_for_timeout(2500)
        t=cl.trip(col='userTrips'); check('合併：帳號版合併', [note(t,1),note(t,2)]==['我','她'] and not copies(p), str([note(t,1),note(t,2),len(copies(p))]))

    @case
    def x7_首次上傳蓋過後又接著改():
        cl, a, b = pair(); edit(a, "t.places[0].note='A早先同步的'"); a.wait_for_timeout(1700); deliver(b)
        a.evaluate("window.__offline=true"); edit(a, "t.places[2].note='A離線'"); a.wait_for_timeout(300)
        cl.put(mk(at=tms(), name='另一台', line='L9'), rev='z1'); a.evaluate("window.__offline=false"); settle_all(cl, a, b)
        check('合併：別台整份重新上傳後又改 → 早先的備註不能無聲消失', 'A早先同步的' in everywhere(cl, a, b))

    @case
    def y1_合併後接續代碼():
        cl, a, b = pair(); a.evaluate("window.__offline=true"); edit(b, "t.places[1].note='電腦'"); b.wait_for_timeout(300); edit(a, "t.places[0].note='手機'"); a.wait_for_timeout(1700)
        a.evaluate("window.__offline=false"); deliver(a); a.wait_for_timeout(200)
        edit(b, "t.places[2].note='電腦2'"); a.wait_for_timeout(1700); b.wait_for_timeout(100)
        settle_all(cl, a, b)
        t = cl.trip()
        check('合併後對方又改別處 → 照樣合併', not copies(a) and not copies(b) and [note(t, i) for i in (1, 2, 3)] == ['手機', '電腦', '電腦2'])
    @case
    def y3_送出兩項只還原一項():
        cl, a, b = pair(); a.evaluate("window.__beforeResolve=()=>new Promise(()=>{});0")
        edit(a, "t.places[0].note='打錯';t.places[0].day=2;t.places[0].order=0"); a.wait_for_timeout(1700); a.evaluate("window.__offline=true"); edit(a, "t.places[0].note=''"); a.wait_for_timeout(400)
        deliver(b); edit(b, "t.name='她改名'"); b.wait_for_timeout(1700); a.reload(); a.wait_for_timeout(2500); settle_all(cl, a, b)
        check('合併：只還原其中一項 → 不能無聲消失', note(main(a), 1) == '' or copies(a))

    for f in cases:
        if only and only not in f.__name__: continue
        n = len(ctxs)
        try: f()
        except Exception as e: check(f.__name__ + '（測試本身出錯）', False, str(e).split('\n')[0][:300])
        for c in ctxs[n:]:
            es = [e for p in c.pages for e in getattr(p, 'errs', [])]
            if es: check(f.__name__ + '：沒有 JavaScript 錯誤', False, es[0][:200])
            c.close()
        del ctxs[n:]


if __name__ == '__main__':
    import functools, http.server, threading
    from playwright.sync_api import sync_playwright
    ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); OUT = os.path.join(ROOT, 'tests', 'out'); os.makedirs(OUT, exist_ok=True)
    class Q(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Q, directory=ROOT)); threading.Thread(target=srv.serve_forever, daemon=True).start()
    res = []
    def check(n, c, d=''): res.append(bool(c)); print(('✅ ' if c else '❌ ') + n + ('' if c or not d else '  ' + str(d)), flush=True)
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--no-sandbox'])
        run(b, f'http://127.0.0.1:{srv.server_port}/', check, OUT, sys.argv[1] if len(sys.argv) > 1 else ''); b.close()
    print(f'\n{sum(res)}/{len(res)} 通過'); sys.exit(0 if all(res) else 1)
