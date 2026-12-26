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
          set:(ref,d)=>writes.push([ref.path,d,false]),update:(ref,d)=>writes.push([ref.path,d,true])});
        if(window.__txDelay)await new Promise((z)=>setTimeout(z,window.__txDelay));
        let ok=true;for(const [p,d,m] of writes)ok=ok&&await window.__cc(p,reads[p]==null?0:reads[p],d,m);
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
        if rev: t['rev'] = rev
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
        cl.put(mk(name='她改的', at=at), rev='her1'); edit(p, "t.days=5"); p.wait_for_timeout(1700)
        check('同步 4：推送前雲端被換成時間相同的別人版本 → 交易擋下', cl.trip()['name'] == '她改的' and len(copies(p)) == 1, str([cl.trip()['name'], len(copies(p))]))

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
        deliver(p, 'userTrips'); p.wait_for_timeout(1700); names = [t['name'] for t in trips(p)]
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
