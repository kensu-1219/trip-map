/* 旅遊地圖 — 介面 */
(function () {
  'use strict';
  const C = window.TripCore, SV = window.TripServices, SY = window.TripSync, LS = SV.LS;
  const I = (n, c) => window.TripIcons.ic(n, c);
  const MODE_IC = { walk: 'walk', bike: 'bike', drive: 'car', transit: 'transit', taxi: 'taxi' };
  const catIc = (c) => I('c_' + (C.CATS[c] ? c : 'other'));
  const dc = (d) => { const pal = (THEME_PAL[activeTheme()] || C.PALETTE); return d > 0 ? pal[(d - 1) % pal.length] : 'var(--muted)'; };
  const stepIc = (e) => I(/🚌|🚎/.test(e) ? 'bus' : /⛴/.test(e) ? 'ferry' : 'transit');
  const VERSION = '1.39.0';
  const STORE_KEY = 'tripmap.v1';
  const $ = (s, el) => (el || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const WEEK = '日一二三四五六';

  /* ================= 資料 ================= */
  const S = {
    data: null,
    ui: { tab: 'plan', dayFilter: 0, pick: null, measure: { a: '', b: '' }, search: '', results: null, addMsg: '', geo: null, me: null },
    legs: {}, requested: new Set(),
  };

  /** 只存在這台的旗標（sanitizeTrip 不認得，也不上傳）：同步方式、同步基準、衝突副本 */
  const TRAIL_MAX = 400;
  const SYNC_FLAGS = ['synced', 'acct', 'localOnly', 'syncBase', 'syncRev', 'syncVia', 'syncSent', 'syncTrail', 'modeAt', 'conflictOf'];
  function carryFlags(s, t) {
    s.synced = !!t.synced; if (t.acct) s.acct = true; if (t.localOnly) s.localOnly = true;
    if (typeof t.syncBase === 'number') s.syncBase = t.syncBase; else if (s.synced || s.acct) s.syncBase = -1; // 舊版存的：不知道根據雲端哪一版，內容不同就另存副本
    ['syncRev', 'syncVia', 'conflictOf'].forEach((k) => { if (t[k] && typeof t[k] === 'string') s[k] = t[k].slice(0, 40); });
    if (Number.isFinite(t.modeAt)) s.modeAt = t.modeAt;
    if (Array.isArray(t.syncTrail)) s.syncTrail = t.syncTrail.filter((x) => Number.isFinite(x)).slice(0, TRAIL_MAX);
    if (Array.isArray(t.syncSent)) s.syncSent = t.syncSent.filter((x) => typeof x === 'string' && x.length < 60).slice(0, 5);
    return s;
  }
  function loadData() {
    const d = LS.get(STORE_KEY, null);
    let data = { trips: [], current: '', settings: { gkey: '', fbConfig: null, tiles: 'auto' }, flags: {} };
    if (d && Array.isArray(d.trips)) {
      data.settings = Object.assign(data.settings, d.settings || {});
      data.trips = d.trips.map((t) => { try { return carryFlags(C.sanitizeTrip(t), t); } catch (e) { return null; } }).filter(Boolean);
      data.current = d.current;
      data.flags = d.flags || {};
      const del = data.flags.deleted || {}; data.trips = data.trips.filter((t) => !(del[t.id] > 0 && (t.updatedAt || 0) <= del[t.id])); // 已刪除，但別的分頁關掉前還沒清掉的
    }
    data.settings.acct = data.settings.acct || {}; data.flags.acctHidden = data.flags.acctHidden || {}; // 先建好，才不會看起來像這個分頁改過，把別的分頁的登入蓋掉
    if (!data.trips.length) data.trips.push(C.newTrip('我的第一趟旅程')); else data.trips.forEach((t) => { G.disk[t.id] = t.updatedAt; });
    if (!data.trips.find((t) => t.id === data.current)) data.current = data.trips[0].id;
    S.data = data;
    G.raw = localStorage.getItem(STORE_KEY); keyBase(); data.trips.forEach((t) => { G.mode[t.id] = modeOf(t); });
  }
  let saveT = null, sweepT = null;
  /** opts.trip＝改的是哪一趟（預設目前這趟；跑很久的工作中途可能已切到別趟） */
  function save(opts) {
    const t = (opts && opts.trip) || trip();
    if (!opts || !opts.silent) {
      // 只記寫進儲存過的版本（別的分頁只看得到那些），改很多次也記得住
      if (!t.syncTrail) t.syncTrail = []; if (G.disk[t.id] === t.updatedAt) t.syncTrail = [t.updatedAt || 0].concat(t.syncTrail).slice(0, TRAIL_MAX); // 這份內容是從哪幾版改來的：分得出兩個分頁是接著改還是各改各的
      t.updatedAt = Math.max(Date.now(), (t.updatedAt || 0) + 1); // 舊版 App 靠時間認新舊：對方時鐘比較快時也要比較大
    }
    stampModes();
    clearTimeout(saveT);
    S.data.trips.forEach((x) => { if (!G.bury[x.id]) revive(x.id); }); // 還在清單裡＝匯入或復原回來的
    saveT = setTimeout(() => {
      if (!writeStore()) { try { localStorage.removeItem('tripmap.last'); if (writeStore()) return; localStorage.removeItem('tripmap.hist'); } catch (e) { /* 照樣再試 */ } if (!writeStore()) toast('手機儲存空間不足，資料可能沒有存到。請匯出備份。', 6000); } // 空間不夠：先犧牲版本紀錄，行程優先
    }, 200);
    if (!opts || (!opts.fromRemote && !opts.localOnly)) {
      if (!opts || !opts.silent) histTick(t);
      pushSoon(t);
      if (A.user && acctSettings().auto) { clearTimeout(sweepT); sweepT = setTimeout(acctSweep, 3000); }
    }
  }
  const trip = () => S.data.trips.find((t) => t.id === S.data.current);
  const settings = () => S.data.settings;
  const hotels = (t) => { const out = t.base ? [t.base] : []; Object.values(t.dayBase || {}).forEach((h) => { if (h && !out.some((x) => x.name === h.name && C.haversine(x, h) < 50)) out.push(h); }); return out; };
  const airports = (t) => [t.arrive, t.depart].filter((a, i, arr) => a && !(i === 1 && arr[0] && arr[0].name === a.name && C.haversine(arr[0], a) < 200));
  const allPoints = (t) => hotels(t).concat(airports(t), t.places);
  const flightApt = (t, code) => { const f = t.flights; if (!f) return null; for (const sg of f.out.concat(f.ret)) for (const a of [sg.from, sg.to]) if (a.code === code) return aptPoint(a); return null; };
  const aptPoint = (a) => ({ id: 'fl-' + a.code, name: aptName(a), lat: a.lat, lng: a.lng, cat: 'airport' });
  const aptName = (a) => (window.TripTicket && window.TripTicket.ZH[a.code] ? window.TripTicket.ZH[a.code] + '機場' : a.name);
  const homePoint = () => { const h = settings().home; return h && Number.isFinite(h.lat) ? { id: 'home', name: h.name || '家', lat: h.lat, lng: h.lng } : null; };
  const findPoint = (t, id) => (id === 'home' ? homePoint() : /^fl-[A-Z]{3}$/.test(id || '') ? flightApt(t, id.slice(3)) : id === 'base' ? t.base : id === 'arrive' ? t.arrive : id === 'depart' ? t.depart : /^base-\d+$/.test(id || '') ? (t.dayBase || {})[id.slice(5)] : id === 'me' ? S.ui.me : t.places.find((p) => p.id === id));

  /* ================= 地圖 ================= */
  let map, markerLayer, routeLayer, tileLayer, meLayer, nearbyLayer;
  const TILES = {
    osm: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attr: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>', max: 19 },
    carto: { url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', attr: '&copy; OpenStreetMap &copy; CARTO', max: 20 },
    dark: { url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', attr: '&copy; OpenStreetMap &copy; CARTO', max: 20 },
  };
  const darkMQ = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function initMap() {
    map = L.map('map', { zoomControl: false, worldCopyJump: true }).setView([25.04, 121.56], 4);
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
    setTiles();
    routeLayer = L.layerGroup().addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    meLayer = L.layerGroup().addTo(map);
    nearbyLayer = L.layerGroup().addTo(map);
    map.on('click', onMapClick);
    const lbl = () => document.getElementById('map').classList.toggle('show-labels', map.getZoom() >= 15);
    map.on('zoomend', lbl); lbl();
    map.on('zoomend', drawRoutes);
  }
  /* ---------- 向量底圖（日系插畫、NieR 主題才載入） ---------- */
  let vecLayer = null, vecTheme = '', mlReady = null, rasterKey = '';
  const loadJS = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('載入失敗 ' + src)); document.head.appendChild(s); });
  function loadMapLibre() {
    if (mlReady) return mlReady;
    mlReady = (async () => {
      const t0 = performance.now();
      if (!document.getElementById('mlcss')) { const l = document.createElement('link'); l.id = 'mlcss'; l.rel = 'stylesheet'; l.href = 'vendor/maplibre/maplibre-gl.css'; document.head.appendChild(l); }
      if (!window.maplibregl) await loadJS('vendor/maplibre/maplibre-gl-csp.js');
      window.maplibregl.setWorkerUrl(new URL('vendor/maplibre/maplibre-gl-csp-worker.js', location.href).href);
      if (!L.maplibreGL) await loadJS('vendor/maplibre/leaflet-maplibre-gl.js');
      window.__mlLoadMs = Math.round(performance.now() - t0);
    })();
    mlReady.catch(() => { mlReady = null; });
    return mlReady;
  }
  function removeVector() {
    document.documentElement.classList.remove('vec-ready');
    if (vecLayer) { map.removeLayer(vecLayer); vecLayer = null; vecTheme = ''; if (map.attributionControl) map.attributionControl.removeAttribution(window.TripMapStyle.ATTR); }
  }
  function setRaster(k) {
    if (tileLayer && rasterKey === k) return;
    const t = TILES[k];
    if (tileLayer) map.removeLayer(tileLayer);
    rasterKey = k;
    tileLayer = L.tileLayer(t.url, { attribution: t.attr, maxZoom: t.max, subdomains: 'abcd', crossOrigin: true }).addTo(map);
  }
  async function setVector(th) {
    if (vecLayer && vecTheme === th) return;
    const V = window.TripMapStyle;
    if (!tileLayer && !vecLayer) setRaster('osm'); // 載入向量前先有底圖可看
    const t0 = performance.now();
    try {
      await loadMapLibre();
      if (activeTheme() !== th || !map) return;
      removeVector();
      const layer = L.maplibreGL({ style: V.build(th), attribution: V.ATTR, interactive: false, pane: 'tilePane', attributionControl: false });
      layer.addTo(map); vecLayer = layer; vecTheme = th;
      if (map.attributionControl) map.attributionControl.addAttribution(V.ATTR);
      const ml = layer.getMaplibreMap();
      const pats = V.patterns(th);
      ml.on('styleimagemissing', (e) => { if (pats[e.id] && !ml.hasImage(e.id)) ml.addImage(e.id, pats[e.id], { pixelRatio: 2 }); });
      let ok = false, failed = false;
      const fail = (why) => {
        if (ok || failed || vecLayer !== layer) return;
        failed = true; clearTimeout(giveUp);
        removeVector(); setRaster(isDarkTheme() ? 'dark' : 'osm');
        window.__vecFail = why; toast('風格底圖暫時載不到，先用一般地圖');
      };
      const giveUp = setTimeout(() => fail('timeout'), 15000);
      ml.on('error', (e) => { (window.__vecErrs = window.__vecErrs || []).push(String(e.error && (e.error.message || e.error.status) || e.sourceId || '?').slice(0, 120)); if (!ok && (e.sourceId === 'omt' || /tiles\.openfreemap|Failed to fetch|AJAXError/i.test(String(e.error && (e.error.message || e.error.url) || '')))) fail('error'); });
      ml.once('idle', () => {
        let loaded = false; try { loaded = ml.isSourceLoaded('omt'); } catch (e) { loaded = false; }
        if (!loaded || failed) { fail('noload'); return; }
        ok = true; clearTimeout(giveUp);
        window.__vecFirstMs = Math.round(performance.now() - t0);
        if (vecLayer === layer && tileLayer) { map.removeLayer(tileLayer); tileLayer = null; rasterKey = ''; }
        document.documentElement.classList.add('vec-ready');
      });
    } catch (e) {
      removeVector(); setRaster(isDarkTheme() ? 'dark' : 'osm');
    }
  }
  function setTiles() {
    let k = settings().tiles;
    const th = activeTheme();
    const V = window.TripMapStyle;
    if ((k === 'auto' || !TILES[k]) && V && V.VECTOR.includes(th) && navigator.onLine !== false) { setVector(th); return; }
    removeVector();
    if (k === 'auto' || !TILES[k]) k = isDarkTheme() ? 'dark' : 'osm';
    setRaster(k);
  }

  function pinIcon(color, label, cls, html) {
    return L.divIcon({ className: 'pin-wrap', html: '<div class="pin ' + (cls || '') + '" style="--c:' + color + '"><span>' + (html || esc(label)) + '</span></div>',
      iconSize: [32, 40], iconAnchor: [16, 40], popupAnchor: [0, -40] });
  }

  /** 沒有實際路線時畫一條微彎的弧線（看起來是「示意」而不是道路） */
  function arcCoords(a, b) {
    const lat0 = (a.lat + b.lat) / 2, k = Math.cos(lat0 * Math.PI / 180);
    const ax = a.lng * k, ay = a.lat, bx = b.lng * k, by = b.lat;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, dx = bx - ax, dy = by - ay;
    const bend = 0.18; // 弧度：線段長度的 18%
    const cx = mx - dy * bend, cy = my + dx * bend;
    const out = [];
    for (let i = 0; i <= 24; i++) {
      const u = i / 24, v = 1 - u;
      const x = v * v * ax + 2 * v * u * cx + u * u * bx, y = v * v * ay + 2 * v * u * cy + u * u * by;
      out.push([y, x / k]);
    }
    return out;
  }
  /** 在線段中點放一個小箭頭表示方向 */
  function addArrow(coords, col) {
    if (coords.length < 2) return;
    const pts = coords.map((c) => map.latLngToLayerPoint(c));
    let total = 0; const seg = [];
    for (let i = 1; i < pts.length; i++) { const d = pts[i].distanceTo(pts[i - 1]); seg.push(d); total += d; }
    if (total < 46) return; // 太短不放
    let acc = 0, i = 0;
    while (i < seg.length && acc + seg[i] < total / 2) acc += seg[i++];
    i = Math.min(i, seg.length - 1);
    const p0 = pts[i], p1 = pts[i + 1], t = seg[i] ? (total / 2 - acc) / seg[i] : 0;
    const mid = L.point(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t);
    const ang = Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180 / Math.PI;
    L.marker(map.layerPointToLatLng(mid), { interactive: false, keyboard: false, zIndexOffset: -500,
      icon: L.divIcon({ className: 'route-arrow', iconSize: [14, 14], iconAnchor: [7, 7],
        html: '<svg viewBox="0 0 14 14" style="transform:rotate(' + ang.toFixed(1) + 'deg)"><path d="M3 2.5L10 7L3 11.5" fill="none" stroke="' + col + '" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' }) }).addTo(routeLayer);
  }

  const markers = {};
  function renderMap(fit) {
    const t = trip();
    markerLayer.clearLayers();
    for (const k in markers) delete markers[k];
    const f = S.ui.dayFilter;
    const visible = t.places.filter((p) => !f || p.day === f);
    const dim = (p) => f && p.day !== f;
    for (const p of t.places) {
      if (dim(p) && t.places.length > 300) continue;
      const num = p.day ? String(p.order + 1) : '';
      const cls = dim(p) ? 'dim' : '';
      const m = L.marker([p.lat, p.lng], { icon: pinIcon(C.CAT_COLOR[p.cat] || C.CAT_COLOR.other, '', cls, catIc(p.cat)), title: p.name, zIndexOffset: dim(p) ? -100 : 0 });
      m.bindPopup(() => popupHtml(p), { maxWidth: 260 });
      if (!dim(p) && t.places.length <= 300) m.bindTooltip((num ? '<b style="--lc:' + dc(p.day) + '">' + num + '</b>' : '') + esc(p.name.length > 14 ? p.name.slice(0, 13) + '…' : p.name), { permanent: true, direction: 'right', offset: [16, -18], className: 'plabel' });
      m.on('click', () => syncListTo(p.id));
      markers[p.id] = m;
      m.addTo(markerLayer);
    }
    if (hlId && markers[hlId]) highlightMarker(hlId, false);
    for (const h of hotels(t)) {
      L.marker([h.lat, h.lng], { icon: pinIcon('#2f2c25', '', 'base', I('hotel')), title: h.name, zIndexOffset: 500 })
        .bindPopup(() => popupHtml(h)).addTo(markerLayer);
    }
    for (const a of airports(t)) {
      L.marker([a.lat, a.lng], { icon: pinIcon('#2f2c25', '', 'base', catIc('airport')), title: a.name, zIndexOffset: 500 })
        .bindPopup(() => popupHtml(a)).addTo(markerLayer);
    }
    drawRoutes();
    if (fit) {
      let pts = visible.length ? visible.concat(f ? [C.dayEnds(t, f).start, C.dayEnds(t, f).end].filter(Boolean) : hotels(t)) : allPoints(t);
      if (f && visible.length) {
        // 單天：連路線彎出去的部分也一起框進畫面
        for (const [a, b] of dayLegs(t, f)) {
          const c = legInfo(t, a, b).res.coords;
          if (c && c.length > 2) for (let i = 0; i < c.length; i += Math.max(1, Math.floor(c.length / 12))) pts.push({ lat: c[i][0], lng: c[i][1] });
        }
      }
      fitTo(pts);
    }
  }
  /* ---------- 地圖 ⇄ 清單連動 ---------- */
  let hlId = '';
  function highlightMarker(id, pan) {
    if (hlId && markers[hlId] && hlId !== id) {
      const el = markers[hlId].getElement(); if (el) el.classList.remove('hl');
      markers[hlId].setZIndexOffset(0);
    }
    hlId = id;
    const m = markers[id]; if (!m) return;
    const el = m.getElement(); if (el) el.classList.add('hl');
    m.setZIndexOffset(1000);
    if (pan) {
      // 標記不在「地圖可見區」（扣掉底部面板）時才移動
      const pt = map.latLngToContainerPoint(m.getLatLng()), size = map.getSize(), pad = 40;
      const bottom = size.y - sheetPad();
      if (pt.x < pad || pt.x > size.x - pad || pt.y < pad || pt.y > bottom - pad) {
        map.panBy(pt.subtract(L.point(size.x / 2, bottom / 2)), { animate: true, duration: 0.35 });
      }
    }
  }
  /** 點地圖標記 → 清單捲到那張卡片 */
  function syncListTo(id) {
    if (S.ui.tab !== 'plan' && S.ui.tab !== 'places') return;
    if (isMobile() && $('#panel').classList.contains('mini')) return;
    const row = $('#tabBody .stop[data-id="' + id + '"]');
    if (!row) return;
    S.ui.syncLock = Date.now();
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
    highlightMarker(id, false);
  }
  function bindListSync() {
    const body = $('#tabBody');
    let tm = null;
    body.addEventListener('scroll', () => {
      if (S.ui.tab !== 'plan' && S.ui.tab !== 'places') return;
      if (S.ui.syncLock && Date.now() - S.ui.syncLock < 900) return; // 剛剛是程式捲動
      clearTimeout(tm);
      tm = setTimeout(() => {
        const top = body.getBoundingClientRect().top + 8;
        let rows = [...body.querySelectorAll('.stop[data-id]')];
        // 行程分頁：只跟著「已排入某天」的地點走；捲到下面未排入的清單時地圖不動
        if (S.ui.tab === 'plan') { const t = trip(); const dayOf = new Map(t.places.map((p) => [p.id, p.day])); rows = rows.filter((r) => { const d = dayOf.get(r.dataset.id); return d > 0 && d <= t.days; }); }
        let pick = null;
        for (const r of rows) { const b = r.getBoundingClientRect(); if (b.bottom > top + 12) { pick = r; break; } }
        body.querySelectorAll('.stop.active').forEach((r) => r.classList.remove('active'));
        if (!pick) return;
        pick.classList.add('active');
        highlightMarker(pick.dataset.id, true);
      }, 140);
    }, { passive: true });
  }

  // 各主題的路線筆觸：日系＝粗圓、白邊；NieR＝細直角、虛點方塊
  const ROUTE_STYLE = {
    def: { k: 1, halo: 4, cap: 'round', join: 'round' },
    illust: { k: 1.25, halo: 6, cap: 'round', join: 'round' },
    nier: { k: 0.6, halo: 4, cap: 'butt', join: 'miter', realDash: null, estDash: (w) => '4 ' + (w + 5) },
  };
  /** 只重畫路線（縮放、路線結果回來時用；不會關掉打開中的地點視窗） */
  function drawRoutes() {
    const t = trip(), f = S.ui.dayFilter;
    routeLayer.clearLayers();
    const days = f ? [f] : range(t.days);
    if (t.places.length <= 400) {
      const halo = cssVar('--paper') || '#f4efdf';
      for (const d of days) {
        const col = dc(d);
        for (const [a, b] of dayLegs(t, d)) {
          const leg = legInfo(t, a, b);
          const real = !leg.res.estimated && leg.res.coords && leg.res.coords.length > 2;
          const coords = real ? leg.res.coords : arcCoords(a, b);
          if (S.ui.dayFilter && coords.length) {
            const mid = coords[Math.floor(coords.length / 2)];
            L.marker(mid, { interactive: false, zIndexOffset: 800, icon: L.divIcon({ className: 'leg-badge-wrap', html: '<span class="leg-badge" style="--c:' + col + '">' + I(MODE_IC[leg.mode]) + C.fmtDur(leg.res.duration) + '</span>', iconSize: [0, 0] }) }).addTo(routeLayer);
          }
          const rs = ROUTE_STYLE[activeTheme()] || ROUTE_STYLE.def;
          const w = (f ? 4.5 : 3.5) * rs.k;
          if (real) {
            L.polyline(coords, { color: halo, weight: w + rs.halo, opacity: 0.9, lineCap: rs.cap, lineJoin: rs.join, interactive: false, smoothFactor: 1.5, className: 'rt-halo' }).addTo(routeLayer);
            L.polyline(coords, { color: col, weight: w, opacity: 0.95, lineCap: rs.cap, lineJoin: rs.join, interactive: false, smoothFactor: 1.5, dashArray: rs.realDash, className: 'rt-line' }).addTo(routeLayer);
          } else {
            const da = rs.estDash ? rs.estDash(w) : '0.1 ' + (w + 7);
            L.polyline(coords, { color: halo, weight: w + rs.halo - 0.5, opacity: 0.9, lineCap: rs.cap, dashArray: da, interactive: false }).addTo(routeLayer);
            L.polyline(coords, { color: col, weight: w + 1, opacity: 1, lineCap: rs.cap, dashArray: da, interactive: false, className: 'rt-est' }).addTo(routeLayer);
          }
          addArrow(coords, col);
        }
      }
    }
    // 量距離
    const ma = findPointAny(t, S.ui.measure.a), mb = findPointAny(t, S.ui.measure.b);
    if (S.ui.tab === 'measure' && ma && mb) {
      L.polyline(arcCoords(ma, mb), { color: cssVar('--accent'), weight: 3, dashArray: '0.1 8', lineCap: 'round' }).addTo(routeLayer);
    }
  }
  function sheetPad() {
    if (window.innerWidth >= 900) return 0;
    const p = $('#panel');
    return p.classList.contains('full') ? 0 : p.getBoundingClientRect().height || 0;
  }
  function fitTo(pts) {
    if (!pts.length) return;
    const bottom = sheetPad();
    const opt = { paddingTopLeft: [40, 40], paddingBottomRight: [56, bottom + 30], maxZoom: 16 };
    if (pts.length === 1) pts = [pts[0], pts[0]];
    map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng])), opt);
  }

  function popupHtml(p) {
    const isBase = /^base/.test(p.id);
    const u = photoOf(p);
    if (!u && !isBase) ensurePhotos([p]);
    return '<div class="pop">' + (u ? '<div class="pop-photo" style="background-image:' + cssUrl(u) + '">' +
      (p.photo.src === 'wiki' && p.photo.link ? '<a class="credit" href="' + esc(p.photo.link) + '" target="_blank" rel="noopener">圖片：Wikipedia</a>' : '<span class="credit">圖片：Google</span>') + '</div>' : '') +
      '<b>' + esc(p.name) + '</b>' +
      '<div class="pop-meta">' + (isBase ? '<span class="pop-chip">住宿</span>' : (p.day ? '<span class="pop-chip" style="--c:' + dc(p.day) + '">第 ' + p.day + ' 天 · 第 ' + (p.order + 1) + ' 站</span>' : '<span class="pop-chip">未排入</span>') + '<span class="muted">' + catIc(p.cat) + ' ' + C.CATS[p.cat].label + '</span>') + '</div>' +
      (isBase ? '' : (p.hours ? '<div class="muted small">' + I('clock') + ' ' + esc(p.hours) + '</div>' : '') +
        (!p.hours && p.hoursWeek ? '<div class="muted small">' + I('clock') + ' ' + esc(C.weekSummary(p.hoursWeek)) + '</div>' : '')) +
      (p.note ? '<div class="note">' + esc(p.note) + '</div>' : '') +
      '<div class="pop-grid">' +
      placeA(p, 'pg-btn', I('nav') + '<span>導航</span>') +
      '<button class="pg-btn" data-act="nearbyFrom" data-id="' + p.id + '">' + I('search') + '<span>附近</span></button>' +

      (isBase ? '' : '<button class="pg-btn' + (p.day ? '' : ' accent') + '" data-act="toDay" data-id="' + p.id + '">' + I(p.day ? 'swap' : 'add') + '<span>' + (p.day ? '換一天' : '加到行程') + '</span></button>') +
      (isBase ? '' : '<button class="pg-btn" data-act="edit" data-id="' + p.id + '">' + I('edit') + '<span>編輯</span></button>') +
      '</div></div>';
  }

  function onMapClick(e) {
    const pick = S.ui.pick;
    if (!pick) return;
    const pt = { lat: e.latlng.lat, lng: ((e.latlng.lng + 540) % 360) - 180 };
    setPick(null);
    if (pick === 'add') {
      askText('新增地點', '名稱', '地圖上的點', (name) => { addPlaces([{ name, ...pt }]); });
    } else if (/^air:/.test(pick)) {
      const k = pick.slice(4);
      askText(k === 'arrive' ? '抵達機場' : '回程機場', '名稱', '機場', (name) => { setAirport(trip(), k, { name, ...pt }, true); save(); renderAll(); });
    } else if (/^base/.test(pick)) {
      const d = +(pick.split(':')[1] || 0);
      askText(d ? 'Day ' + d + ' 晚上的住宿' : '設定住宿', '住宿名稱', '飯店', (name) => { setHotel(trip(), d, { name, ...pt }); save(); renderAll(); });
    } else if (pick === 'a' || pick === 'b') {
      const id = 'mp' + pick;
      S.ui.mpoints = S.ui.mpoints || {};
      S.ui.mpoints[id] = { id, name: '地圖上的點', ...pt };
      S.ui.measure[pick] = id;
      switchTab('measure');
    }
  }
  const origFind = findPoint;
  function findPointAny(t, id) { return (S.ui.mpoints && S.ui.mpoints[id]) || origFind(t, id); }

  function setPick(mode) {
    S.ui.pick = mode; if (!mode) settleSoon();
    const h = $('#pickHint');
    const text = { add: '點地圖新增地點', base: '點地圖設定住宿位置', a: '點地圖選起點', b: '點地圖選終點' }[mode] || (/^base:/.test(mode || '') ? '點地圖設定 Day ' + mode.split(':')[1] + ' 晚上的住宿' : /^air:/.test(mode || '') ? '點地圖設定機場位置' : '');
    h.hidden = !mode;
    h.innerHTML = mode ? I('pin') + ' ' + text + ' <button class="btn sm" data-act="cancelPick">取消</button>' : '';
    document.body.classList.toggle('picking', !!mode);
    if (mode && isMobile()) setSheet('mini');
  }

  /* ================= 行程計算 ================= */
  const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
  function dayLegs(t, d) {
    const stops = C.dayStops(t, d);
    const e = C.dayEnds(t, d);
    // 只有一端（例如只設了機場、沒設住宿）也要把那一端接上
    // 沒排地點的日子：只要起點、終點不同（例如回程日：旅館 → 機場）也要算那一段
    const seq = stops.length ? (e.start ? [e.start] : []).concat(stops, e.end ? [e.end] : []) : e.start && e.end && !C.samePlace(e.start, e.end) ? [e.start, e.end] : [];
    const out = [];
    for (let i = 0; i < seq.length - 1; i++) out.push([seq[i], seq[i + 1]]);
    return out;
  }
  function legInfo(t, a, b) {
    const key = C.legKey(a, b);
    const dist = C.haversine(a, b);
    const mode = t.legModes[key] || C.suggestMode(dist);
    const sk = mode + '|' + a.lat + ',' + a.lng + '|' + b.lat + ',' + b.lng;
    let res = S.legs[sk];
    if (!res) {
      res = SV.peekLeg(a, b, mode);
      if (res.estimated && !S.requested.has(sk) && t.places.length <= 400) {
        S.requested.add(sk);
        SV.getLeg(a, b, mode, settings()).then((r) => { S.legs[sk] = r; scheduleRender(); });
      } else if (!res.estimated) S.legs[sk] = res;
    }
    return { key, mode, res, dist, auto: !t.legModes[key] };
  }
  let rT = null;
  function scheduleRender() { clearTimeout(rT); rT = setTimeout(() => { if (S.ui.dragging) return scheduleRender(); renderPanel(true); drawRoutes(); }, 120); }

  function dayDateShort(t, d) {
    const dt = new Date(t.startDate + 'T00:00:00'); dt.setDate(dt.getDate() + d - 1);
    return (dt.getMonth() + 1) + '/' + dt.getDate() + ' 週' + WEEK[dt.getDay()];
  }
  function dayDate(t, d) {
    if (!t.startDate) return '';
    const dt = new Date(t.startDate + 'T00:00:00');
    dt.setDate(dt.getDate() + d - 1);
    return (dt.getMonth() + 1) + '/' + dt.getDate() + '（' + WEEK[dt.getDay()] + '）';
  }

  /* ================= 面板 ================= */
  function switchTab(tab) {
    S.ui.tab = tab;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab || (tab === 'measure' && b.dataset.tab === 'places')));
    if (isMobile() && ($('#panel').classList.contains('peek') || $('#panel').classList.contains('mini'))) setSheet('half');
    renderPanel(); renderMap(false);
  }

  function renderPanel(keepScroll) {
    const body = $('#tabBody');
    const st = body.scrollTop;
    // 排序模式只在當下這趟的行程頁有效：換旅程、換分頁就自動關掉
    if (S.ui.reorder && (S.ui.tab !== 'plan' || (S.ui.reorderTrip && S.ui.reorderTrip !== S.data.current))) S.ui.reorder = false;
    S.ui.reorderTrip = S.ui.reorder ? S.data.current : null;
    const fn = { plan: renderPlan, places: renderPlaces, add: renderAdd, measure: renderMeasure, list: renderList }[S.ui.tab];
    body.innerHTML = copyBar() + fn();
    if (S.ui.tab === 'plan' || S.ui.tab === 'places') {
      const t = trip(); const f = S.ui.dayFilter;
      ensurePhotos((f ? t.places.filter((p) => p.day === f) : t.places).slice(0, 120));
    }
    if (keepScroll) body.scrollTop = st;
    if (S.ui.tab === 'places') { const i = $('#placeSearch'); if (i && S.ui.focusSearch) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  }

  // 區段標題：經典主題顯示「// English · 中文」，清爽主題只顯示中文
  const sec = (t) => { const i = t.indexOf(' · '); return '<div class="sec">' + (i > 0 ? '<span class="en">' + t.slice(0, i) + ' · </span>' + t.slice(i + 3) : t) + '</div>'; };
  const dayLabel = (d) => '<span class="en">DAY ' + String(d).padStart(2, '0') + '</span><span class="zh">第 ' + d + ' 天</span>';
  function renderPlan() {
    const t = trip();
    const f = S.ui.dayFilter;
    const setOpen = planSetupOpen(t);
    if (!setOpen) {
      const bits = [t.days + ' 天'];
      if (t.startDate) bits.push(t.startDate.slice(5).replace('-', '/') + ' 出發');
      const hs = [t.base].concat(Object.values(t.dayBase || {})).filter(Boolean).map((b) => b.name).filter((v, i, a) => a.indexOf(v) === i);
      const sum = '<div class="setup-sum" data-act="setupToggle" role="button" tabindex="0" title="展開行程設定">' +
        '<span class="grow"><b class="sum-t">' + bits.map(esc).join(' · ') + '</b>' +
        '<span class="muted small">' + I('hotel') + ' ' + (hs.length ? esc(hs[0]) + (hs.length > 1 ? ' 等 ' + hs.length + ' 間' : '') : '未設定住宿') +
        (t.arrive || t.depart ? ' · ' + catIc('airport') + ' ' + esc([t.arrive ? (t.arrive.name + (t.arriveTime ? ' ' + t.arriveTime : '')) : '', t.depart ? (t.depart.name + (t.departTime ? ' ' + t.departTime : '')) : ''].filter(Boolean).join(' → ')) : '') + '</span></span>' +
        '<span class="setup-btns"><button class="btn sm" data-act="autoplan" title="重新依遠近分天">' + I('auto') + ' 重排</button>' +
        (t.prevPlan ? '<button class="btn sm" data-act="restorePlan" title="回到按「自動排行程」之前">' + I('undo') + '</button>' : '') +
        '<button class="btn sm ghost" data-act="setupToggle" title="修改行程設定">' + I('edit') + ' 修改</button></span></div>';
      return renderPlanBody(t, f, sum + installBanner());
    }
    let h = '<div class="sec-row">' + sec('// Itinerary · 行程設定') + (t.places.length ? '<button class="btn sm setup-close" data-act="setupToggle">' + I('collapse') + ' 收起</button>' : '') + '</div><div class="row wrap gap">' +
      '<label class="field">天數 <span class="stepper"><button data-act="days" data-d="-1">−</button><b>' + t.days + '</b><button data-act="days" data-d="1">＋</button></span></label>' +
      '<label class="field">出發日 <input type="date" id="startDate" value="' + esc(t.startDate) + '"></label>' +
      '<label class="field">每天 <input type="time" id="dayStart" value="' + esc(t.dayStart || '09:00') + '" step="900"> 出門</label>' +
      '</div>' + installBanner() +
      '<div class="row gap base-row">' + I('hotel') + ' <span class="grow">' + (t.base ? '<b>' + esc(t.base.name) + '</b> <span class="muted">預設住宿</span>' : C.multiHotel(t) ? '<b>住宿</b>' : '<span class="muted">還沒設定住宿</span>') + '</span>' +
        '<button class="btn sm" data-act="setBase" title="每天從這裡出發、回來（個別晚上的設定優先）">' + (t.base ? '更換' : C.multiHotel(t) ? '預設住宿' : '設定') + '</button></div>' +
      nightsRow(t) + airportRow(t, 'arrive') + airportRow(t, 'depart') +
      '<div class="row gap"><button class="btn sm grow" data-act="ticket">' + catIc('airport') + ' 匯入機票</button><button class="btn sm" data-act="setHome">' + I('house') + (settings().home ? ' 住家：' + esc(settings().home.name.slice(0, 10)) : ' 設定住家') + '</button></div>' +
      '<div class="row gap"><button class="btn primary grow" data-act="autoplan"' + (t.places.length ? '' : ' disabled') + '>' + I('auto') + ' 自動排行程</button>' +
      (t.prevPlan ? '<button class="btn" data-act="restorePlan" title="回到按「自動排行程」之前的分天與順序">' + I('undo') + ' 復原</button>' : '') + '</div>' +
      (t.places.length ? '<button class="btn block ghost setup-done" data-act="setupToggle">' + I('collapse') + ' 收起行程設定</button>' : '');
    if (!t.places.length && !t.flights) return h + welcomeHtml();
    return renderPlanBody(t, f, h);
  }
  /** 行程設定要不要展開：設定好、排過行程後預設收起，可自己切換（每趟旅程記住） */
  function planSetupOpen(t) {
    let v = null;
    try { v = localStorage.getItem('tripmap.setup.' + t.id); } catch (e) { v = null; }
    if (v === '1') return true;
    if (v === '0') return !t.places.length;
    return !t.places.length || !t.places.some((p) => p.day >= 1 && p.day <= t.days);
  }
  function renderPlanBody(t, f, h) {
    h += todayCard(t);
    const td = todayIndex(t);
    h += '<div class="sec-row">' + sec('// Route · 每日路線') + '<button class="btn sm' + (S.ui.reorder ? ' primary' : '') + '" data-act="reorder" title="換天、上下移動">' + I('swap') + (S.ui.reorder ? ' 完成' : ' 排序') + '</button></div><div class="route-bar"><div class="chips daychips">' + (td ? '<button class="chip today' + (f === td ? ' on' : '') + '" data-act="filter" data-d="' + td + '" style="--c:' + dc(td) + '"><span class="en">TODAY</span><span class="zh">今天</span></button>' : '') + '<button class="chip' + (f ? '' : ' on') + '" data-act="filter" data-d="0"><span class="en">ALL</span><span class="zh">全部</span></button>' +
      range(t.days).map((d) => '<button class="chip dchip' + (f === d ? ' on' : '') + '" data-act="filter" data-d="' + d + '" style="--c:' + dc(d) + '"><b>' + d + '</b>' + (t.startDate ? '<small>' + dayDateShort(t, d).split(' ')[0] + '</small>' : '') + '</button>').join('') + '</div></div>';
    const days = f ? [f] : range(t.days);
    const big = t.places.length > 120 && !f;
    S.ui.open = S.ui.open || {};
    for (const d of days) {
      if (big && !S.ui.open[t.id + ':' + d]) {
        const n = C.dayStops(t, d).length;
        h += '<div class="day collapsed" style="--c:' + dc(d) + '"><div class="day-h"><b>' + dayLabel(d) + '</b> <span>' + dayDate(t, d) + '</span><span class="day-tools"><button class="btn sm" data-act="openDay" data-d="' + d + '">' + I('expand') + ' 展開 ' + n + ' 站</button></span></div></div>';
      } else h += dayBlock(t, d);
    }
    const un = t.places.filter((p) => !p.day || p.day > t.days);
    if (un.length && !f) {
      h += '<div class="day"><div class="day-h" style="--c:#888"><b>未排入（' + un.length + '）</b><span class="muted">按「自動排行程」或在地點上選天數</span></div>' +
        un.map((p) => stopRow(t, p, true)).join('') + '</div>';
    }
    return h;
  }

  function dayBlock(t, d) {
    const stops = C.dayStops(t, d);
    const legs = dayLegs(t, d);
    let move = 0, dist = 0, est = false;
    const infos = legs.map(([a, b]) => { const li = legInfo(t, a, b); move += li.res.duration; dist += li.res.distance; est = est || li.res.estimated; return li; });
    const ends = C.dayEnds(t, d), hasS = !!ends.start, hasE = !!ends.end;
    const st = C.dayStartTime(t, d);
    const tl = C.timeline(st, infos.map((x) => x.res.duration), stops.map(stayOf), hasS, hasE, stops.map(fixOf));
    const late = d === t.days && C.departDeadline(t) != null && hasE && stops.length > 0 && tl.end > C.departDeadline(t);
    const transfer = !stops.length && legs.length === 1; // 沒排地點，只有「住宿 → 機場」這種移動
    const seq = stops.length ? (hasS ? [ends.start] : []).concat(stops, hasE ? [ends.end] : []) : transfer ? [ends.start, ends.end] : [];
    const mainMode = mostCommonMode(infos);
    const onlyThis = S.ui.dayFilter === d;
    let h = '<div class="day" data-day="' + d + '"><div class="day-h" style="--c:' + dc(d) + '"><button class="day-pick" data-act="filter" data-d="' + (onlyThis ? 0 : d) + '" title="' + (onlyThis ? '回到全部天數' : '只看這天，地圖放大到這天的路線') + '"><b>' + dayLabel(d) + '</b>' + (t.startDate ? '<span class="day-date">' + dayDateShort(t, d) + '</span>' : '') + '</button>' +
      '<span class="day-tools">' + (seq.length >= 2 ? '<a class="icon-btn sm ghost" target="_blank" rel="noopener" href="' + esc(C.gmapsDayUrl(seq, mainMode)) + '" title="整天路線在 Google 地圖開啟" aria-label="整天導航">' + I('nav') + '</a>' : '') +
      '<button class="icon-btn sm ghost" data-act="dayMenu" data-d="' + d + '" title="清空或刪除這一天">' + I('trash') + '</button></span>' +
      weatherChip(t, d) +
      '<span class="muted">' + stops.length + ' 站' + (stops.length ? ' · ' + C.hm(C.toMin(st)) + '–' + C.hm(tl.end) + ' · 移動 ' + (est ? '約 ' : '') + C.fmtDur(move) + ' · ' + C.fmtDist(dist) : '') +
      (late ? ' <b class="warn">· 趕不上飛機：' + C.hm(tl.end) + ' 才到機場，建議 ' + C.hm(C.departDeadline(t)) + ' 前到（起飛前 2 小時）</b>' : '') +
      '</span>' + dayBookings(t, d) + '</div>';
    const fOut = d === 1 ? flightOutRows(t) : '', fRet = d === t.days ? flightRetRows(t) : '';
    h += fOut;
    const addBtn = '<div class="add-day-row"><button class="linkbtn add-day" data-act="pickForDay" data-d="' + d + '">' + I('list') + ' 從清單加入</button>' +
      '<button class="linkbtn add-day" data-act="addToDay" data-d="' + d + '">' + I('add') + ' 搜尋加入</button></div>';
    const isAir = (x) => x && x.cat === 'airport' && (x === t.arrive || x === t.depart);
    const same = C.samePlace(ends.start, ends.end);
    const startRow = (tm) => baseRow(ends.start, C.hm(tm != null ? tm : C.toMin(st)) + (isAir(ends.start) ? ' 出關' : ' 出發'), isAir(ends.start) ? (t.arriveTime ? t.arriveTime + ' 落地' : '抵達') : d > 1 && ends.end && !same ? '退房' : '');
    const endRow = (tm) => isAir(ends.end) ? baseRow(ends.end, C.hm(tm) + ' 到機場', t.departTime ? t.departTime + ' 起飛' : '回程')
      : baseRow(ends.end, C.hm(tm) + (d > 1 && same ? ' 回到住宿休息' : ' 入住休息'), '', d);
    if (!stops.length) {
      // 空的一天也顯示從哪出發、晚上住哪（可以按「今晚」設定），回程日顯示到機場那段
      if (transfer) {
        // 只有「住宿 → 機場」：有起飛時間就倒推幾點要出門（起飛前 2 小時到機場）
        const dur = Math.round(infos[0].res.duration / 60), dl = isAir(ends.end) ? C.departDeadline(t) : null;
        const leave = Math.max(0, dl != null ? dl - dur - 15 : C.toMin(st));
        return h + startRow(leave) + legRow(t, infos[0]) + endRow(leave + dur) + addBtn + fRet + '</div>';
      }
      return h + '<div class="empty sm">這天沒有安排</div>' + (hasE && !isAir(ends.end) ? baseRow(ends.end, '', '今晚住宿', d) : '') + addBtn + fRet + '</div>';
    }
    let li = 0;
    if (hasS) h += startRow() + legRow(t, infos[li++]);
    stops.forEach((p, i) => {
      h += stopRow(t, p, false, i, stops.length, tl.stops[i]);
      if (i < stops.length - 1 || hasE) h += legRow(t, infos[li++]);
    });
    if (hasE) h += endRow(tl.end);
    return h + addBtn + fRet + '</div>';
  }
  /* ---------- 機票：出門、報到、航班 ---------- */
  const clock = (m) => (m < 0 ? '前一天 ' + C.hm(m + 1440) : m >= 1440 ? '隔天 ' + C.hm(m - 1440) : C.hm(m));
  const termTxt = (a) => (window.TripTicket ? window.TripTicket.termShort(a.terminal) : a.terminal);
  function flightRow(s) {
    const T = window.TripTicket;
    const nm = (a) => esc(T && T.ZH[a.code] ? T.ZH[a.code] : a.code) + (a.terminal ? ' ' + esc(termTxt(a)) : '');
    return '<div class="stop flight"><span class="num base">' + catIc('airport') + '</span><span class="grow"><b>' + esc(s.flight) + '</b> ' +
      esc(s.depTime || '?') + ' ' + nm(s.from) + ' → ' + esc(s.arrTime || '?') + ' ' + nm(s.to) +
      '<br><small class="muted">' + [s.depDate ? s.depDate.slice(5).replace('-', '/') : '', s.durationMin ? '飛行 ' + C.fmtDur(s.durationMin * 60) : '', s.seat ? '座位 ' + esc(s.seat) : ''].filter(Boolean).join(' · ') + '</small></span></div>';
  }
  const homeRow = (label, time) => '<div class="stop base"><span class="num base">' + I('house') + '</span><span class="grow">' + esc(label) + '</span><span class="time">' + time + '</span></div>';
  function flightOutRows(t) {
    const f = t.flights; if (!f || !f.out.length) return '';
    const s0 = f.out[0], ck = settings().checkin || 150, hp = homePoint(), apt = aptPoint(s0.from);
    let h = '<div class="flight-block">';
    if (hp && s0.depTime) {
      const li = legInfo(t, hp, apt);
      h += homeRow(hp.name, clock(C.leaveHomeMin(s0.depTime, ck, li.res.duration)) + ' 出門') + legRow(t, li);
    } else if (!hp) {
      h += '<div class="stop base"><span class="num base">' + I('house') + '</span><span class="grow muted">設定住家位置，算出幾點要出門</span><button class="btn sm" data-act="setHome">設定</button></div>';
    }
    if (s0.depTime) h += '<div class="stop base"><span class="num base">' + catIc('airport') + '</span><span class="grow">' + esc(apt.name) + (s0.from.terminal ? ' ' + esc(termTxt(s0.from)) : '') + ' <small class="muted">起飛前 ' + C.fmtDur(ck * 60) + '</small></span><span class="time">' + clock(C.toMin(s0.depTime) - ck) + ' 報到</span></div>';
    h += f.out.map(flightRow).join('');
    return h + '</div>';
  }
  function flightRetRows(t) {
    const f = t.flights; if (!f || !f.ret.length) return '';
    const last = f.ret[f.ret.length - 1], hp = homePoint();
    let h = '<div class="flight-block">' + f.ret.map(flightRow).join('');
    if (hp && last.arrTime) {
      const li = legInfo(t, aptPoint(last.to), hp);
      h += legRow(t, li) + homeRow(hp.name, '約 ' + clock(C.toMin(last.arrTime) + C.CLEAR_MIN + Math.round(li.res.duration / 60)) + ' 到家');
    }
    return h + '</div>';
  }
  function setHomeModal() {
    const s = settings();
    let found = [];
    openModal('<h3>住家位置</h3><p class="muted">用來算出國那天幾點要出門、回國幾點到家。只存在這支手機，不會同步給旅伴。</p>' +
      (s.home ? '<p>目前：<b>' + esc(s.home.name) + '</b></p>' : '') +
      '<label class="lbl">搜尋地址或地標</label><div class="row gap"><input id="hQ" class="grow" placeholder="例：台北車站、新北市板橋區…"><button class="btn" data-mact="search">搜尋</button></div><div id="hRes"></div>' +
      '<label class="lbl">國際線起飛前幾分鐘到機場報到</label><input id="hCk" type="number" min="30" max="300" step="10" value="' + (s.checkin || 150) + '">' +
      '<div class="row gap wrap" style="margin-top:12px"><button class="btn primary" data-mact="ok">儲存</button>' + (s.home ? '<button class="btn danger" data-mact="clear">清除住家</button>' : '') + '<button class="btn" data-mact="close">取消</button></div>', {
      search: async () => {
        const q = $('#hQ').value.trim(); if (!q) return;
        const box = $('#hRes'); box.innerHTML = '<div class="muted small">搜尋中…</div>';
        try { found = await SV.geocode(q, { settings: settings(), near: { lat: 25.04, lng: 121.55 } }); } catch (e) { found = []; }
        box.innerHTML = found.length ? found.slice(0, 6).map((r, i) => '<label class="result"><input type="radio" name="hPick" value="' + i + '"' + (i ? '' : ' checked') + '> <b>' + esc(r.name) + '</b><br><span class="muted">' + esc(r.address || '') + '</span></label>').join('') : '<div class="empty sm">找不到，換個關鍵字</div>';
      },
      ok: () => {
        const r = document.querySelector('input[name=hPick]:checked');
        if (r && found[+r.value]) { const p = found[+r.value]; s.home = { name: String(p.name).slice(0, 60), lat: +p.lat, lng: +p.lng }; }
        const ck = parseInt($('#hCk').value, 10); s.checkin = ck >= 30 && ck <= 300 ? ck : 150;
        if (!s.home) { toast('先搜尋並選一個位置'); return; }
        closeModal(); save(); renderAll(true);
      },
      clear: () => { s.home = null; closeModal(); save(); renderAll(true); },
    });
    const q = $('#hQ'); if (q) q.addEventListener('keydown', (e) => { if (e.key === 'Enter') modalActs.search(); });
  }

  /* ---------- 機票匯入（不用 AI：條碼標準＋訂位系統範本） ---------- */
  let pdfjsP = null, zxP = null, apP = null;
  const absUrl = (p) => new URL(p, location.href).href;
  function loadPdf() {
    if (!pdfjsP) { pdfjsP = import(absUrl('vendor/pdfjs/pdf.min.mjs')).then((m) => { m.GlobalWorkerOptions.workerSrc = absUrl('vendor/pdfjs/pdf.worker.min.mjs'); return m; }); pdfjsP.catch(() => { pdfjsP = null; }); }
    return pdfjsP;
  }
  function loadZX() {
    if (!zxP) { zxP = (window.ZXing ? Promise.resolve() : loadJS('vendor/zxing/zxing.min.js')).then(() => window.ZXing); zxP.catch(() => { zxP = null; }); }
    return zxP;
  }
  function loadAirportDB() {
    if (!apP) { apP = fetch('data/airports.json').then((r) => r.json()).then((rows) => { window.TripTicket.loadAirports(rows); return true; }); apP.catch(() => { apP = null; }); }
    return apP;
  }
  async function decodeBarcodes(canvas) {
    const ZX = await loadZX();
    const hints = new Map();
    hints.set(ZX.DecodeHintType.POSSIBLE_FORMATS, [ZX.BarcodeFormat.PDF_417, ZX.BarcodeFormat.AZTEC, ZX.BarcodeFormat.QR_CODE, ZX.BarcodeFormat.DATA_MATRIX]);
    hints.set(ZX.DecodeHintType.TRY_HARDER, true);
    const rd = new ZX.MultiFormatReader(); rd.setHints(hints);
    try { return [rd.decode(new ZX.BinaryBitmap(new ZX.HybridBinarizer(new ZX.HTMLCanvasElementLuminanceSource(canvas)))).getText()]; } catch (e) { return []; }
  }
  async function readTicketFile(file) {
    await loadAirportDB();
    let text = '', meta = {}, codes = [];
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      const pdfjs = await loadPdf();
      const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, cMapUrl: absUrl('vendor/pdfjs/cmaps/'), cMapPacked: true }).promise;
      try { const info = (await doc.getMetadata()).info || {}; meta = { producer: info.Producer || '', creator: info.Creator || '' }; } catch (e) { /* 沒有中繼資料 */ }
      const pages = [];
      for (let i = 1; i <= Math.min(doc.numPages, 8); i++) { const pg = await doc.getPage(i); pages.push(pg); text += window.TripTicket.itemsToText((await pg.getTextContent()).items) + '\n\n'; }
      // 文字讀不到航班，或是登機證：把頁面畫出來找條碼
      if (!window.TripTicket.parseTicketText(text, meta).segments.length || /BOARDING PASS|登機證|搭乗券/i.test(text)) {
        for (const pg of pages.slice(0, 3)) {
          const vp = pg.getViewport({ scale: 2 }); const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
          await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
          codes.push(...await decodeBarcodes(cv));
        }
      }
    } else if (/^image\//.test(file.type) || /\.(png|jpe?g|heic|webp)$/i.test(file.name)) {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      codes = await decodeBarcodes(cv);
    } else text = await file.text();
    return { text, meta, codes };
  }
  function parseTicketInput(inp) {
    const T = window.TripTicket;
    const res = inp.text ? T.parseTicketText(inp.text, inp.meta) : { segments: [], pnr: '', system: '' };
    for (const c of inp.codes || []) {
      const b = T.parseBCBP(c); if (!b) continue;
      for (const sg of b.segments) { const m = res.segments.find((x) => x.flight === sg.flight); if (m) m.seat = m.seat || sg.seat; else res.segments.push(sg); }
      res.pnr = res.pnr || b.pnr; res.system = res.system || 'bcbp';
    }
    return res;
  }
  async function importTicket(file) {
    toast('讀取機票中…', 8000);
    let res;
    try { res = parseTicketInput(await readTicketFile(file)); } catch (e) { $('#toast').hidden = true; modalMsg('讀不到這個檔案', esc(String(e && e.message || e)).slice(0, 200) + '<br>可以改用貼上確認信文字，或把檔案傳給 Claude。'); return; }
    $('#toast').hidden = true;
    showTicketConfirm(res);
  }
  function ticketPasteModal() {
    openModal('<h3>貼上機票或確認信內容</h3><p class="muted">從航空公司確認信複製整段文字貼進來（要有航班號、日期、時間）。</p><textarea id="tkTxt" rows="8" placeholder="例：CI 130 TPE 2027/05/01 08:00 → NRT 12:20"></textarea>' +
      '<div class="row gap end"><button class="btn primary" data-mact="ok">讀取</button><button class="btn" data-mact="close">取消</button></div>', {
      ok: async () => { const txt = $('#tkTxt').value; closeModal(); await loadAirportDB(); showTicketConfirm(parseTicketInput({ text: txt, codes: [] })); },
    });
  }
  function segToStore(sg) {
    const T = window.TripTicket;
    const ap = (code, term) => { const a = T.airportByCode(code); return a ? { code, name: a.name, lat: a.lat, lng: a.lng, terminal: term || '' } : null; };
    return { flight: sg.flight, from: ap(sg.from, sg.fromTerminal), to: ap(sg.to, sg.toTerminal), depDate: sg.depDate, depTime: sg.depTime, arrDate: sg.arrDate, arrTime: sg.arrTime, seat: sg.seat, durationMin: sg.durationMin };
  }
  function showTicketConfirm(res) {
    const T = window.TripTicket, t = trip();
    if (!res.segments.length) { modalMsg('沒有讀到航班', '這份檔案裡找不到航班號、時間或登機證條碼。<br>可以：① 改用「貼上確認信文字」 ② 把檔案傳給 Claude 幫你看 ③ 在「清單 → 預訂」手動新增。'); return; }
    const j = T.splitJourney(res.segments);
    const zh = (c) => (T.ZH[c] || c);
    const bad = (sg) => !sg.from || !sg.to || !sg.depDate || !sg.depTime || !sg.arrTime;
    const row = (sg, lab) => '<div class="tk-seg' + (bad(sg) ? ' warn' : '') + '"><span class="tk-lab">' + lab + '</span><b>' + esc(sg.flight) + '</b> ' + esc(sg.depDate ? sg.depDate.slice(5).replace('-', '/') : '日期？') +
      '<br>' + esc(sg.depTime || '？') + ' ' + esc(zh(sg.from) || '？') + (sg.fromTerminal ? ' ' + esc(T.termShort(sg.fromTerminal)) : '') + ' → ' + esc(sg.arrTime || '？') + ' ' + esc(zh(sg.to) || '？') + (sg.toTerminal ? ' ' + esc(T.termShort(sg.toTerminal)) : '') +
      (sg.seat ? ' · 座位 ' + esc(sg.seat) : '') + (sg.termGuess ? ' <small class="muted">（航廈依航空公司推定）</small>' : '') + (bad(sg) ? '<br><small class="warn">有欄位沒讀到，匯入後請到預訂裡補</small>' : '') + '</div>';
    const start = j.out[0] && j.out[0].depDate, endD = j.ret.length ? j.ret[0].depDate : '';
    const nd = start && endD ? T.daysBetween(start, endD) + 1 : 0;
    const sysName = { amadeus: 'Amadeus 範本', sabre: 'Sabre 範本', navitaire: 'Navitaire 範本', bcbp: '登機證條碼', generic: '通用規則' }[res.system] || '通用規則';
    openModal('<h3>' + catIc('airport') + ' 讀到 ' + res.segments.length + ' 段航班</h3><p class="muted small">辨識方式：' + sysName + (res.pnr ? ' · 訂位代號 ' + esc(res.pnr) : '') + '</p>' +
      j.out.map((sg, i) => row(sg, j.ret.length ? (j.out.length > 1 ? '去程 ' + (i + 1) : '去程') : '航段')).join('') + j.ret.map((sg, i) => row(sg, j.ret.length > 1 ? '回程 ' + (i + 1) : '回程')).join('') +
      '<label class="check"><input type="checkbox" id="tkAir" checked> 第 1 天從 ' + esc(zh(j.out.length ? j.out[j.out.length - 1].to : '')) + ' 出發' + (j.ret.length ? '、最後一天到 ' + esc(zh(j.ret[0].from)) + ' 搭機' : '') + '，並排出國前「幾點出門、報到」</label>' +
      '<label class="check"><input type="checkbox" id="tkBook" checked> 加到「預訂」</label>' +
      (start ? '<label class="check"><input type="checkbox" id="tkDate"' + (t.startDate !== start || (nd && t.days !== nd) ? ' checked' : '') + '> 出發日設為 ' + esc(start.slice(5).replace('-', '/')) + (nd ? '、共 ' + nd + ' 天' : '') + (t.startDate && t.startDate !== start ? '（目前 ' + esc(t.startDate) + '）' : '') + '</label>' : '') +
      '<div class="row gap end"><button class="btn primary" data-mact="ok">匯入</button><button class="btn" data-mact="close">取消</button></div>', {
      ok: () => {
        snapshot();
        const ok = (x) => x && x.from && x.to;
        const out = j.out.map(segToStore).filter(ok), ret = j.ret.map(segToStore).filter(ok);
        if ($('#tkAir').checked && (out.length || ret.length)) {
          t.flights = C.sanitizeFlights({ out, ret, pnr: res.pnr });
          if (out.length) { const a = out[out.length - 1]; setAirport(t, 'arrive', { name: aptName(a.to), lat: a.to.lat, lng: a.to.lng }); t.arriveTime = a.arrTime || ''; }
          if (ret.length) { const a = ret[0]; setAirport(t, 'depart', { name: aptName(a.from), lat: a.from.lat, lng: a.from.lng }); t.departTime = a.depTime || ''; }
        }
        if ($('#tkBook').checked) {
          t.bookings = t.bookings || [];
          for (const sg of out.concat(ret)) {
            const b = C.sanitizeBooking({
              type: 'flight', title: sg.flight + ' ' + zh(sg.from.code) + ' → ' + zh(sg.to.code), date: sg.depDate, time: sg.depTime, endDate: sg.arrDate, endTime: sg.arrTime,
              from: sg.from.code + (sg.from.terminal ? ' ' + T.termShort(sg.from.terminal) : ''), to: sg.to.code + (sg.to.terminal ? ' ' + T.termShort(sg.to.terminal) : ''),
              code: res.pnr, note: [sg.seat ? '座位 ' + sg.seat : '', sg.durationMin ? '飛行 ' + C.fmtDur(sg.durationMin * 60) : ''].filter(Boolean).join(' · '),
            });
            const i = t.bookings.findIndex((x) => x.type === 'flight' && x.title.split(' ')[0] === sg.flight && x.date === sg.depDate);
            if (b) { if (i >= 0) { b.id = t.bookings[i].id; b.cost = t.bookings[i].cost; t.bookings[i] = b; } else t.bookings.push(b); }
          }
        }
        if ($('#tkDate') && $('#tkDate').checked && start) { t.startDate = start; if (nd) t.days = Math.max(1, Math.min(60, nd)); }
        closeModal(); save(); S.ui.tab = 'plan'; renderAll();
        toast('已匯入 ' + (out.length + ret.length) + ' 段航班' + (homePoint() ? '' : '；設定住家就能算幾點出門'), 6000, undoAct);
      },
    });
  }

  const dayCost = (stops) => stops.reduce((a, p) => a + (p.cost || 0), 0);
  function mostCommonMode(infos) {
    const c = {}; infos.forEach((i) => { c[i.mode] = (c[i.mode] || 0) + 1; });
    return Object.keys(c).sort((a, b) => c[b] - c[a])[0] || 'transit';
  }
  const baseRow = (b, time, tag, d) => '<div class="stop base"><span class="num base">' + (b.cat === 'airport' ? catIc('airport') : I('hotel')) + '</span><span class="grow">' + esc(b.name) + (tag ? ' <small class="muted">' + tag + '</small>' : '') + '</span>' + (time ? '<span class="time">' + time + '</span>' : '') +
    (d ? '<button class="btn sm ghost" data-act="dayHotel" data-d="' + d + '" title="這天晚上住哪">' + I('hotel') + ' 今晚</button>' : '') + '</div>';

  const isHotel = (p) => p.cat === 'hotel';
  /** 旅宿當站點：到了就是休息，不算停留時間 */
  const stayOf = (p) => (isHotel(p) ? 0 : p.stay || 0);
  const fixOf = (p) => p.fixTime || '';
  function stopRow(t, p, unassigned, i, n, tm) {
    const reorder = S.ui.reorder && !unassigned;
    const drag = reorder; // 只有按「排序」進入排序模式才能拖曳，平常捲動時不會誤拖到行程（12/25 Ken）
    const hrs = C.hoursFor(p, dayISO(t, p.day));
    const warn = tm && hrs ? C.hoursWarning(hrs, tm.arrive, tm.depart) : null;
    return '<div class="stop' + (drag ? ' can-drag' : '') + '" data-id="' + p.id + '">' +
      (drag ? '<span class="grip" title="按住上下拖曳，調整前後順序">' + I('grip') + '</span>' : '') +
      '<span class="num" style="--c:' + dc(unassigned ? 0 : p.day) + '"><span>' + (unassigned ? '·' : i + 1) + '</span></span>' +
      thumb(p) +
      '<span class="grow"><a href="#" data-act="focus" data-id="' + p.id + '">' + esc(p.name) + '</a>' + (p.meal ? ' <span class="mealtag">' + (p.meal === 'lunch' ? '午餐' : '晚餐') + '</span>' : '') + (p.locked ? ' <span title="已鎖定在這天" class="muted">' + I('lock') + '</span>' : '') +
      '<br>' + (tm ? '<span class="time">' + C.hm(tm.arrive) + (isHotel(p) ? ' 到旅宿休息' : p.fixTime ? ' 已訂位' : ' 抵達') + '</span> ' : '') +
      (p.note ? '<span class="muted">' + esc(p.note.slice(0, 40)) + '</span>' : '') +
      (warn ? '<br><span class="warnline">' + I('warn') + ' ' + esc(warn) + '</span>' : '') + '</span>' +
      (reorder ? '<button class="icon-btn sm updown" data-act="up" data-id="' + p.id + '"' + (i === 0 ? ' disabled' : '') + ' title="往前">' + I('up') + '</button>' +
        '<button class="icon-btn sm updown" data-act="down" data-id="' + p.id + '"' + (i === n - 1 ? ' disabled' : '') + ' title="往後">' + I('down') + '</button>' : '') +
      (unassigned ? '<button class="btn sm primary to-day" data-act="toDay" data-id="' + p.id + '">' + I('add') + ' 加到行程</button>' : '') +
      (reorder ? '<select class="daysel" data-act="moveDay" data-id="' + p.id + '" title="移到哪一天"><option value="0"' + (p.day ? '' : ' selected') + '>未排</option>' +
        range(t.days).map((d) => '<option value="' + d + '"' + (p.day === d ? ' selected' : '') + '>D' + d + '</option>').join('') + '</select>' : '') +
      '<button class="icon-btn sm" data-act="edit" data-id="' + p.id + '" title="編輯">' + I('edit') + '</button></div>';
  }
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || '#b0533b';
  /* ---------- 導航連結（Apple 地圖／Google 地圖） ---------- */
  function navA(a, b, mode, cls, inner, title) {
    return '<a class="navlink ' + (cls || '') + '" target="_blank" rel="noopener" href="' + esc(C.gmapsDirUrl(a, b, mode)) + '" data-apple="' + esc(C.appleDirUrl(a, b, mode)) + '"' + (title ? ' title="' + title + '"' : '') + '>' + inner + '</a>';
  }
  function placeA(p, cls, inner, title) {
    return '<a class="navlink ' + (cls || '') + '" target="_blank" rel="noopener" href="' + esc(C.gmapsPlaceUrl(p)) + '" data-apple="' + esc(C.applePlaceUrl(p)) + '"' + (title ? ' title="' + title + '"' : '') + '>' + inner + '</a>';
  }
  function bindNavLinks() {
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a.navlink');
      if (!a || !a.dataset.apple) return;
      const pref = settings().navApp || 'ask';
      if (pref === 'google') return;
      if (pref === 'apple') { a.href = a.dataset.apple; return; }
      e.preventDefault(); e.stopPropagation();
      const g = a.getAttribute('href'), ap = a.dataset.apple;
      openModal('<h3>用哪個地圖開啟？</h3>' +
        '<div class="navpick"><a class="btn block" target="_blank" rel="noopener" href="' + esc(ap) + '" data-pick="apple">' + I('map') + ' Apple 地圖</a>' +
        '<a class="btn block" target="_blank" rel="noopener" href="' + esc(g) + '" data-pick="google">' + I('map') + ' Google 地圖</a></div>' +
        '<label class="check"><input type="checkbox" id="navRemember"> 記住我的選擇（之後可在「設定」更改）</label>' +
        '<p class="muted small">Apple 地圖的「整天導航」不支援多個中途點，那個按鈕會固定用 Google 地圖。</p>' +
        '<div class="row end"><button class="btn" data-mact="close">取消</button></div>');
      $('#modalBody .navpick').addEventListener('click', (ev) => {
        const k = ev.target.closest('[data-pick]'); if (!k) return;
        if ($('#navRemember').checked) { settings().navApp = k.dataset.pick; save({ silent: true }); }
        setTimeout(closeModal, 50);
      });
    }, true);
  }

  /* ---------- 照片 ---------- */
  const photoOn = () => settings().photos !== false;
  const photoOf = (p) => (photoOn() ? SV.photoSrc(p.photo, settings()) : '');
  const cssUrl = (u) => "url('" + String(u).replace(/['"\\()\s]/g, encodeURIComponent) + "')";
  /** 縮圖：有照片顯示照片＋右下分類小徽章，沒有就顯示分類圖示 */
  function thumb(p, cls) {
    const u = photoOf(p);
    if (!u) return '<span class="cat" style="color:' + C.CAT_COLOR[p.cat] + '" title="' + C.CATS[p.cat].label + '">' + catIc(p.cat) + '</span>';
    return '<span class="thumb ' + (cls || '') + '" style="background-image:' + cssUrl(u) + '" title="' + C.CATS[p.cat].label + '"><i style="background:' + C.CAT_COLOR[p.cat] + '">' + catIc(p.cat) + '</i></span>';
  }
  const photoBusy = new Set();
  let photoBudget = 40; // 每次開啟最多查 40 個地點，避免大量請求
  function ensurePhotos(list) {
    if (!photoOn() || navigator.onLine === false) return;
    for (const p of list) {
      if (!p || p.photo || photoBusy.has(p.id) || photoBudget <= 0) continue;
      if (p.photoTry && Date.now() - p.photoTry < 7 * 864e5 && !(settings().gkey && p.photoTry < (settings().gkeyAt || 0))) continue;
      photoBusy.add(p.id); photoBudget--;
      SV.findPhoto(p, settings()).then((ph) => {
        p.photoTry = Date.now();
        if (ph) { p.photo = ph; scheduleRender(); }
        save({ silent: true });
      }).catch(() => { /* 離線或服務忙：下次再試 */ }).finally(() => photoBusy.delete(p.id));
    }
  }
  const fmtMoney = (n) => Math.round(n).toLocaleString('en-US');

  function legRow(t, li) {
    if (!li) return '';
    const r = li.res;
    const [aId, bId] = li.key.split('>');
    const a = findPointAny(t, aId), b = findPointAny(t, bId);
    let detail = '';
    if (r.steps && r.steps.length) {
      detail = '<div class="steps">' + r.steps.map((s) => s.walk ? I('walk') + Math.max(1, Math.round(s.sec / 60)) + '分' :
        '<span class="line" style="--lc:' + esc(s.color || '#555') + '">' + stepIc(s.icon) + ' ' + esc(s.line) + '</span> ' + esc(s.from) + '→' + esc(s.to) + (s.stops ? '（' + s.stops + '站）' : '')).join(' › ') + '</div>';
    }
    const note = (t.legNotes || {})[li.key] || '';
    const tag = r.estimated && r.note ? esc(r.note) : '';
    return '<div class="leg">' +
      '<button class="leg-mode' + (li.auto ? ' auto' : '') + '" data-act="legEdit" data-key="' + esc(li.key) + '" title="改交通方式、加備註">' + I(MODE_IC[li.mode]) + '<span>' + C.MODES[li.mode].label + '</span></button>' +
      '<div class="leg-info"><span class="leg-t"><b>' + (r.estimated ? '約 ' : '') + C.fmtDur(r.duration) + '</b> · ' + C.fmtDist(r.distance) + (r.fare ? ' · <b>' + esc(C.fmtFare(r.fare)) + '</b>' : '') + '</span>' + (tag ? '<div class="muted small">' + tag + '</div>' : '') +
      (note ? '<div class="leg-note">' + I('edit') + ' ' + esc(note) + '</div>' : '') + detail + '</div>' +
      (a && b ? navA(a, b, li.mode, 'icon-btn sm ghost', I('nav'), '導航') : '') +
      '</div>';
  }

  /** 這段怎麼移動：選方式（含計程車）＋備註 */
  function legEditModal(key) {
    const t = trip();
    const [aId, bId] = key.split('>');
    const a = findPointAny(t, aId), b = findPointAny(t, bId);
    if (!a || !b) return;
    const cur = legInfo(t, a, b);
    let pick = cur.mode;
    const opts = ['walk', 'transit', 'taxi', 'drive', 'bike'].map((k) => {
      const r = S.legs[k + '|' + a.lat + ',' + a.lng + '|' + b.lat + ',' + b.lng] || SV.peekLeg(a, b, k);
      return '<button class="mode-opt' + (k === pick ? ' on' : '') + '" data-mact="m_' + k + '">' + I(MODE_IC[k]) + '<b>' + C.MODES[k].label + '</b><small>' + (r.estimated ? '約' : '') + C.fmtDurShort(r.duration) + '</small></button>';
    }).join('');
    const acts = {
      ok: () => {
        t.legModes[key] = pick;
        t.legNotes = t.legNotes || {};
        const n = $('#legNote').value.trim().slice(0, 200);
        if (n) t.legNotes[key] = n; else delete t.legNotes[key];
        closeModal(); save(); renderPanel(true); renderMap(false);
      },
    };
    ['walk', 'transit', 'taxi', 'drive', 'bike'].forEach((k) => { acts['m_' + k] = () => { pick = k; document.querySelectorAll('.mode-opt').forEach((x) => x.classList.toggle('on', x.dataset.mact === 'm_' + k)); }; });
    openModal('<h3>這段怎麼移動</h3><p class="muted small">' + esc(a.name) + ' → ' + esc(b.name) + ' · 直線 ' + C.fmtDist(cur.dist) + '</p>' +
      '<div class="mode-grid">' + opts + '</div>' +
      '<label class="lbl">備註（路線、月台、票價…）</label><textarea id="legNote" rows="2" maxlength="200" placeholder="例：JR 快速エアポート 往札幌，3 號月台，¥1,150">' + esc((t.legNotes || {})[key] || '') + '</textarea>' +
      '<div class="row gap end"><button class="btn primary" data-mact="ok">儲存</button><button class="btn" data-mact="close">取消</button></div>', acts);
  }

  function renderPlaces() {
    const t = trip();
    const q = S.ui.search.trim().toLowerCase();
    const cf = S.ui.catFilter || '';
    const counts = {};
    t.places.forEach((p) => { counts[p.cat] = (counts[p.cat] || 0) + 1; });
    const list = t.places.filter((p) => (!cf || p.cat === cf) && (!q || (p.name + ' ' + p.note + ' ' + p.address).toLowerCase().includes(q)));
    let h = sec('// Locations · ' + t.places.length) + '<div class="row gap"><input id="placeSearch" type="search" placeholder="篩選 ' + t.places.length + ' 個地點…" value="' + esc(S.ui.search) + '" class="grow"><button class="btn" data-act="measureOpen" title="量任兩點的距離與交通時間">' + I('measure') + ' 量距離</button></div>';
    if (!t.places.length) return h + '<div class="empty">還沒有地點。</div>';
    h += '<div class="chips catchips"><button class="chip' + (cf ? '' : ' on') + '" data-act="catFilter" data-c="">全部 ' + t.places.length + '</button>' +
      Object.keys(C.CATS).filter((k) => counts[k]).map((k) => '<button class="chip ic-chip' + (cf === k ? ' on' : '') + '" data-act="catFilter" data-c="' + k + '" title="' + C.CATS[k].label + '">' + catIc(k) + ' ' + counts[k] + '</button>').join('') + '</div>';
    // 依天數分組：第 1 天、第 2 天…最後是未排入；同一天照行程順序
    const dk = (p) => (p.day >= 1 && p.day <= t.days ? p.day : 999);
    const shown = list.slice().sort((a, b) => dk(a) - dk(b) || (a.order || 0) - (b.order || 0)).slice(0, 300);
    let lastG = null;
    const grp = (p) => { const g = dk(p); if (g === lastG) return ''; lastG = g; return '<div class="pl-group" style="--c:' + dc(g === 999 ? 0 : g) + '">' + (g === 999 ? '未排入' : '第 ' + g + ' 天' + (t.startDate ? '<small>' + dayDateShort(t, g) + '</small>' : '')) + '</div>'; };
    h += shown.map((p) => grp(p) + '<div class="stop" data-id="' + p.id + '">' +
      thumb(p) +
      '<span class="grow"><a href="#" data-act="focus" data-id="' + p.id + '">' + esc(p.name) + '</a><br><span class="muted">' + C.CATS[p.cat].label + (p.hours ? ' · ' + esc(p.hours) : '') + (p.note || p.address ? ' · ' + esc((p.note || p.address || '').slice(0, 50)) : '') + '</span></span>' +
      (dk(p) !== 999 ? '<button class="btn sm day-chip" data-act="toDay" data-id="' + p.id + '" style="--c:' + dc(p.day) + '" title="改到別天">改天</button>'
        : '<button class="btn sm primary to-day" data-act="toDay" data-id="' + p.id + '" title="加到哪天行程">' + I('add') + ' 行程</button>') +
      '<button class="icon-btn sm" data-act="edit" data-id="' + p.id + '">' + I('edit') + '</button></div>').join('');
    if (!list.length) h += '<div class="empty">找不到符合' + (q ? '「' + esc(S.ui.search.trim()) + '」' : '') + '的地點。</div>';
    if (list.length > shown.length) h +='<div class="muted center">還有 ' + (list.length - shown.length) + ' 個，請用上方篩選</div>';
    h += '<div class="center"><button class="clear-link" data-act="clearPlaces">刪除全部地點</button></div>';
    return h;
  }

  /** 清單式選項列：左邊圖示、標題、一行說明、右箭頭 */
  const optRow = (act, ic, title, sub, extra) => '<button class="opt-row" data-act="' + act + '"' + (extra || '') + '><span class="opt-ic">' + ic + '</span><span class="opt-t"><b>' + title + '</b><small>' + sub + '</small></span><span class="opt-go">' + I('next') + '</span></button>';
  function renderAdd() {
    const geo = S.ui.geo;
    let h = sec('// Add · 新增地點') + (S.ui.addDay ? '<div class="msg add-day-banner" style="--c:' + dc(S.ui.addDay) + '">要加到 <b>第 ' + S.ui.addDay + ' 天</b> 的最後，加完自動回行程。<button class="linkbtn" data-act="addDayCancel">改成只加到清單</button></div>' : '') +
      '<div class="add-box"><textarea id="addInput" rows="1" placeholder="地名、Google Maps 連結或座標"></textarea>' +
      '<button class="btn primary" data-act="addGo">' + I('search') + ' 搜尋</button></div>' +
      '<div class="add-tools"><button class="linkbtn" data-act="pasteAdd">' + I('copy') + ' 貼上剛複製的連結</button><button class="linkbtn" data-act="pickAdd">' + I('map') + ' 在地圖上點</button></div>';
    if (S.ui.addMsg) h += '<div class="msg">' + S.ui.addMsg + '</div>';
    if (S.ui.results) {
      h += '<div class="results"><div class="muted small">搜尋結果（' + (S.ui.results.source || '') + '）· 點一下加入</div>' +
        (S.ui.results.list.length ? S.ui.results.list.map((r, i) => '<button class="result" data-act="pickResult" data-i="' + i + '"><span class="r-ic">' + catIc(r.cat || C.guessCat(r.name)) + '</span><span class="r-t"><b>' + esc(r.name) + '</b><small>' + esc(r.address) + '</small></span></button>').join('') : '<div class="empty sm">找不到，換個關鍵字（加上城市名通常有幫助）</div>') + '</div>';
    }
    if (geo) {
      h += '<div class="msg">' + I('search') + ' 正在查詢沒有座標的地點：' + geo.done + ' / ' + geo.total + (geo.failed.length ? '，找不到 ' + geo.failed.length + ' 個' : '') + (geo.done < geo.total ? '（每秒約 1 個）' : ' — 完成') + '</div>';
      if (geo.done >= geo.total && geo.failed.length) h += '<div class="msg warn">找不到座標：' + geo.failed.map(esc).join('、') + '<br>可以在上方用地名＋城市重新搜尋。</div>';
    }
    h += nearbyHtml();
    h += sec('// More · 其他加入方式') + '<div class="opt-list">' +
      optRow('itinToggle', I('text'), '貼上行程文字', 'ChatGPT、部落格的行程，自動分天並標上地圖') +
      optRow('import', I('folder'), '匯入檔案', 'Google 已儲存清單 .csv、My Maps .kml、備份 .json') + '</div>';
    if (S.ui.itinOpen || S.ui.itin) h += itinHtml();
    const bm = "javascript:(()=>{window.open('" + baseUrl() + "?add='+encodeURIComponent(location.href),'_blank')})()";
    h += '<details class="help-d"><summary>從 Google 地圖一鍵加入</summary><ol class="help">' +
      '<li><b>iPhone</b>：在 Google 地圖點開地點 → 分享 →「複製連結」→ 切回這個 App，按畫面下方跳出的「貼上加入」（或上面的「貼上剛複製的連結」）。</li>' +
      '<li><b>電腦</b>：把這顆 <a class="bm-link" href="' + esc(bm) + '" data-act="bmHint" draggable="true">' + I('add') + ' 加到行程</a> 拖到瀏覽器書籤列。之後在 Google 地圖網頁點開地點，按書籤列的「加到行程」就好。</li>' +
      '<li>先在行程頁按某天的「加地點到這天」再貼，就會直接排進那天。</li></ol></details>';
    h += '<details class="help-d"><summary>怎麼把 Google Maps 存的地點整批匯出？</summary><ol class="help">' +
      '<li>電腦開 <a href="https://takeout.google.com/" target="_blank" rel="noopener">takeout.google.com</a>，先按「取消全選」。</li>' +
      '<li>只勾「<b>已儲存</b>」（各清單 .csv）和「<b>地圖（你的地點）</b>」（已加星號 .json）。</li>' +
      '<li>建立匯出 → 下載 zip → 解壓縮，把 .csv 或 .json 選進來。</li>' +
      '<li>.csv 沒有座標，工具會自動用地名查（填了 Google 金鑰會更準）。</li>' +
      '<li>Google 我的地圖（My Maps）可用「匯出為 KML」，選「KML」而不是 KMZ。</li></ol></details>' +
      '<details class="help-d"><summary>手機分享出來的 maps.app.goo.gl 短網址？</summary><p class="help">短網址看不到座標，工具會改用連結前面的店名／地址搜尋。想要最準：在 Safari 打開短網址，等它跳到完整網址，再從網址列複製貼上。</p></details>';
    return h;
  }

  function renderMeasure() {
    const t = trip();
    const back = '<button class="linkbtn" data-act="measureBack">' + I('up') + ' 回到地點</button>';
    const pts = allPoints(t);
    const extra = Object.values(S.ui.mpoints || {});
    const opts = (sel) => '<option value="">— 選擇 —</option>' +
      (S.ui.me ? '<option value="me"' + (sel === 'me' ? ' selected' : '') + '>◎ 我的位置</option>' : '') +
      extra.map((p) => '<option value="' + p.id + '"' + (sel === p.id ? ' selected' : '') + '>⌖ ' + esc(p.name) + '（' + p.lat.toFixed(4) + ',' + p.lng.toFixed(4) + '）</option>').join('') +
      pts.map((p) => '<option value="' + p.id + '"' + (sel === p.id ? ' selected' : '') + '>' + (/^base/.test(p.id) ? '■ 住宿 ' : p.day ? 'D' + p.day + ' ' : '') + esc(p.name) + '</option>').join('');
    let h = back + sec('// Measure · 量兩點距離') + '<div class="measure">' +
      '<label class="lbl">起點</label><div class="row gap"><select id="mA" class="grow">' + opts(S.ui.measure.a) + '</select><button class="btn sm" data-act="pickA" title="在地圖上點">' + I('map') + '</button></div>' +
      '<div class="center"><button class="icon-btn" data-act="swap" title="對調">' + I('swap') + '</button></div>' +
      '<label class="lbl">終點</label><div class="row gap"><select id="mB" class="grow">' + opts(S.ui.measure.b) + '</select><button class="btn sm" data-act="pickB" title="在地圖上點">' + I('map') + '</button></div></div>';
    const a = findPointAny(t, S.ui.measure.a), b = findPointAny(t, S.ui.measure.b);
    if (a && b) {
      const straight = C.haversine(a, b);
      h += '<div class="big">直線距離 <b>' + C.fmtDist(straight) + '</b></div><div class="mtable">';
      for (const [k, m] of Object.entries(C.MODES)) {
        const sk = 'M|' + k + '|' + a.lat + ',' + a.lng + '|' + b.lat + ',' + b.lng;
        let r = S.legs[sk];
        if (!r) {
          r = SV.peekLeg(a, b, k);
          if (r.estimated && !S.requested.has(sk)) { S.requested.add(sk); SV.getLeg(a, b, k, settings()).then((x) => { S.legs[sk] = x; if (S.ui.tab === 'measure') renderPanel(true); }); }
          else if (!r.estimated) S.legs[sk] = r;
        }
        const steps = r.steps && r.steps.length ? '<div class="steps">' + r.steps.map((s) => s.walk ? I('walk') + Math.max(1, Math.round(s.sec / 60)) + '分' : stepIc(s.icon) + ' ' + esc(s.line) + ' ' + esc(s.from) + '→' + esc(s.to)).join(' › ') + '</div>' : '';
        const tag = r.estimated ? (k === 'transit' && !settings().gkey ? '估算' : r.error ? '估算' : '查詢中…') : (r.source === 'google' ? 'Google' : '實際路線');
        h += '<div class="mrow"><span class="micon">' + I(MODE_IC[k]) + '</span><span class="grow"><b>' + m.label + '</b> ' + (r.estimated ? '約 ' : '') + C.fmtDur(r.duration) + ' · ' + C.fmtDist(r.distance) + (r.fare ? ' · ' + esc(C.fmtFare(r.fare)) : '') +
          ' <span class="muted">(' + tag + ')</span>' + (r.note ? '<br><span class="muted">' + esc(r.note) + '</span>' : '') + steps + '</span>' +
          navA(a, b, k, 'btn sm ghost', I('nav') + ' 導航') + '</div>';
      }
      h += '</div>';
      if (!settings().gkey) h += '<div class="muted small">大眾運輸目前是估算值。按「導航」在地圖 App 看實際班次，或到「設定」填入 Google 金鑰自動查詢。</div>';
    } else {
      h += '<div class="empty">選兩個地點（或點地圖上的標記 →「從這裡量」），會同時算出步行、單車、開車、大眾運輸的時間和距離。</div>';
    }
    return h;
  }


  /* ================= 主題（每趟旅程各自設定） ================= */
  const THEME_INFO = {
    auto: { name: '自動', desc: '跟隨手機：淺色＝清爽、深色＝清爽深色', sw: ['#ffffff', '#e8553a', '#0f1115', '#ff7a5c'] },
    clean: { name: '清爽', desc: '白底圓角卡片、主流 App 風格', sw: ['#f5f6f8', '#ffffff', '#1d2433', '#e8553a'], dark: false },
    night: { name: '清爽深色', desc: '深灰底、柔和對比', sw: ['#0f1115', '#181b21', '#e8eaed', '#ff7a5c'], dark: true },
    parchment: { name: '羊皮紙終端', desc: '米灰紙張、墨褐細線、方角反白', sw: ['#d4cfb8', '#dcd8c3', '#47443a', '#b0533b'], dark: false },
    relic: { name: '暗金遺跡', desc: '炭黑底、古金細線、暖白文字', sw: ['#13120f', '#1b1915', '#c9a85a', '#d26a42'], dark: true },
    neon: { name: '霓虹街頭', desc: '黑底螢光黃、粗框貼紙感', sw: ['#101012', '#f2e600', '#ff3d7f', '#2de2e6'], dark: true },
    washi: { name: '和紙朱印', desc: '米白和紙、墨黑、朱紅印章', sw: ['#f5f0e6', '#2a2a2a', '#c8102e', '#264a7a'], dark: false },
    tide: { name: '海島晴空', desc: '白沙、海藍、珊瑚橘、圓角', sw: ['#f4f7f6', '#0a7ea4', '#ff7a59', '#ffd166'], dark: false },
    illust: { name: '觀光繪地圖', desc: '日系插畫：和紙、波浪海、緞帶與朱印（風格底圖）', sw: ['#f6efdc', '#a8d5e2', '#d9542c', '#6b9a5b'], dark: false, vec: true },
    nier: { name: '機械紀錄', desc: 'NieR 風：米褐、髮絲線、菱形、反白（風格底圖）', sw: ['#d6d0b8', '#4a463b', '#b8b29b', '#c45a3c'], dark: false, vec: true },
  };
  const THEME_PAL = {
    clean: ['#e8553a', '#2f7ae5', '#1f9d6b', '#9b51e0', '#f2a516', '#e0457b', '#00a3bf', '#5b6bd6', '#7cb518', '#8a8f98'],
    night: ['#ff7a5c', '#5aa2ff', '#3ccf91', '#b884ff', '#ffc14d', '#ff6fa0', '#3fd0e8', '#8c9bff', '#a3e04a', '#a5abb4'],
    parchment: ['#b0533b', '#3f6e78', '#6b7a35', '#7d4f7a', '#b4862f', '#9a4558', '#3c5a86', '#5f7f68', '#8a6a4b', '#6e6a5c'],
    relic: ['#d26a42', '#5e9ca8', '#a3b26b', '#b98ab6', '#d9b45a', '#cf7186', '#7d9bd1', '#8fb59c', '#c39b73', '#a39a82'],
    neon: ['#f2e600', '#ff3d7f', '#2de2e6', '#9b5cff', '#ff8a00', '#3dff8f', '#ff5c5c', '#5c9dff', '#ffffff', '#c0c0c0'],
    washi: ['#c8102e', '#264a7a', '#3f7a4a', '#7a3f6e', '#c47b12', '#1f6f78', '#8c5a2b', '#5a5a9c', '#a33a5c', '#555555'],
    tide: ['#ff7a59', '#0a7ea4', '#2a9d8f', '#e9a400', '#7b5ea7', '#e05780', '#3a86ff', '#43aa8b', '#f3722c', '#6c757d'],
    illust: ['#d9542c', '#2f7fa3', '#5f9a4c', '#c0607e', '#e0a020', '#7a5aa8', '#1f9a8a', '#b8742e', '#4f6fbf', '#8a7a66'],
    nier: ['#4a463b', '#8a3f2c', '#3f5a5f', '#6b5a3a', '#5e4a63', '#40593a', '#7a6a4a', '#2f4a6a', '#6a3f4a', '#8f8a76'],
  };
  const darkMQ2 = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function activeTheme(name) {
    const th = name || (trip() ? trip().theme : 'auto') || 'auto';
    if (th !== 'auto' && THEME_INFO[th]) return th;
    return darkMQ2 && darkMQ2.matches ? 'night' : 'clean';
  }
  const isDarkTheme = (name) => !!THEME_INFO[activeTheme(name)].dark;
  let lastTheme = '';
  function themeFx(th) {
    const old = document.getElementById('themeFx'); if (old) old.remove();
    const d = document.createElement('div'); d.id = 'themeFx'; d.className = th;
    const label = th === 'nier' ? 'SYSTEM // 機械紀錄' : th === 'illust' ? '〜 觀光繪地圖 〜' : THEME_INFO[th].name;
    d.innerHTML = '<span class="fx-t">' + esc(label) + '</span>';
    document.body.appendChild(d);
    requestAnimationFrame(() => d.classList.add('go'));
    setTimeout(() => d.remove(), 900);
  }
  function applyTheme(preview) {
    const th = activeTheme(preview);
    if (lastTheme && lastTheme !== th && (THEME_INFO[th].vec || THEME_INFO[lastTheme].vec)) themeFx(th);
    lastTheme = th;
    document.documentElement.dataset.theme = th;
    document.documentElement.dataset.style = th === 'clean' || th === 'night' || th === 'illust' ? 'modern' : 'classic';
    const meta = document.querySelectorAll('meta[name="theme-color"]');
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() || '#d4cfb8';
    meta.forEach((m) => { m.setAttribute('content', bg); m.removeAttribute('media'); });
    if (map) { setTiles(); if (preview) renderMap(false); }
  }
  function themePicker(current) {
    return '<div class="themepick">' + Object.entries(THEME_INFO).map(([k, v]) => '<button type="button" class="themeopt' + (current === k ? ' on' : '') + '" data-theme="' + k + '">' +
      '<span class="sw">' + v.sw.map((c) => '<i style="background:' + c + '"></i>').join('') + '</span><b>' + v.name + '</b><small>' + v.desc + '</small></button>').join('') + '</div>';
  }

  /* ================= 天氣（Open-Meteo，免金鑰，16 天內） ================= */
  const WX_KEY = 'tripmap.wx.v1';
  let wx = LS.get(WX_KEY, {});
  const wxPending = new Set();
  function wxIcon(code) {
    if (code == null) return 'cloudy';
    if (code <= 1) return 'sun';
    if (code <= 3) return 'cloudy';
    if (code <= 48) return 'fog';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
    if (code >= 95) return 'storm';
    return 'rain';
  }
  function dayISO(t, d) {
    if (!t.startDate) return '';
    const dt = new Date(t.startDate + 'T00:00:00'); dt.setDate(dt.getDate() + d - 1);
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  }
  function weatherChip(t, d) {
    const iso = dayISO(t, d);
    if (!iso) return '';
    const days = (new Date(iso + 'T12:00:00') - Date.now()) / 864e5;
    if (days > 15.5 || days < -1) return '';
    const stops = C.dayStops(t, d);
    const pts = stops.length ? stops : C.nightHotel(t, d) ? [C.nightHotel(t, d)] : t.places.slice(0, 1);
    if (!pts.length) return '';
    const c = C.centroid(pts);
    const key = iso + '@' + c.lat.toFixed(1) + ',' + c.lng.toFixed(1);
    const w = wx[key];
    if (w && Date.now() - w.t < 3 * 3600e3) {
      return '<span class="wx" title="天氣預報（Open-Meteo）">' + I(wxIcon(w.code)) + ' ' + Math.round(w.lo) + '°/' + Math.round(w.hi) + '°' + (w.pop != null ? ' · ' + w.pop + '%' : '') + '</span>';
    }
    if (!wxPending.has(key) && navigator.onLine !== false) {
      wxPending.add(key);
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + c.lat.toFixed(3) + '&longitude=' + c.lng.toFixed(3) +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&start_date=' + iso + '&end_date=' + iso;
      SV.fetchJSON(url, {}, 10000).then((j) => {
        const dd = j && j.daily;
        if (dd && dd.time && dd.time.length) {
          wx[key] = { t: Date.now(), code: dd.weather_code[0], hi: dd.temperature_2m_max[0], lo: dd.temperature_2m_min[0], pop: dd.precipitation_probability_max ? dd.precipitation_probability_max[0] : null };
          const keys = Object.keys(wx); if (keys.length > 200) keys.slice(0, keys.length - 150).forEach((k) => delete wx[k]);
          LS.set(WX_KEY, wx); scheduleRender();
        }
      }).catch(() => {}).finally(() => setTimeout(() => wxPending.delete(key), 60000));
    }
    return '';
  }

  /* ================= 今天模式（旅行中） ================= */
  function todayIndex(t) {
    if (!t.startDate) return 0;
    const now = new Date(); now.setHours(12, 0, 0, 0);
    const st = new Date(t.startDate + 'T12:00:00');
    const d = Math.round((now - st) / 864e5) + 1;
    return d >= 1 && d <= t.days ? d : 0;
  }
  function todayCard(t) {
    const d = todayIndex(t);
    if (!d) return '';
    const stops = C.dayStops(t, d);
    // 沒有打卡：依排好的時間表，現在之後要去的第一站就是下一站
    const ends = C.dayEnds(t, d);
    const tl = C.timeline(C.dayStartTime(t, d), dayLegs(t, d).map(([a, b]) => legInfo(t, a, b).res.duration), stops.map(stayOf), !!ends.start, !!ends.end, stops.map(fixOf));
    const nowD = new Date(), nowM = nowD.getHours() * 60 + nowD.getMinutes();
    const ni = stops.findIndex((p, i) => tl.stops[i] && tl.stops[i].depart > nowM);
    const next = ni >= 0 ? stops[ni] : null;
    let h = '<div class="today"><div class="today-h">' + I('today') + ' <b>今天是' + dayLabel(d) + '</b><span class="muted">' + stops.length + ' 站</span>' +
      (S.ui.dayFilter !== d ? '<button class="btn sm" data-act="gotoToday" data-d="' + d + '">只看今天</button>' : '') + '</div>';
    if (next) {
      const from = S.ui.me || (ni > 0 ? stops[ni - 1] : ends.start);
      const mode = from ? (t.legModes[C.legKey(from, next)] || C.suggestMode(C.haversine(from, next))) : 'transit';
      h += '<div class="today-next">' + thumb(next, 'big') + '<span class="grow"><small class="muted">下一站</small><br><b>' + esc(next.name) + '</b>' +
        (C.hoursFor(next, dayISO(t, d)) ? '<br><span class="muted">' + I('clock') + ' ' + esc(C.hoursFor(next, dayISO(t, d)) === 'off' ? '今天公休' : C.hoursFor(next, dayISO(t, d))) + '</span>' : '') + '</span>' +
        (from ? navA(from, next, mode, 'btn sm primary', I('nav') + ' 導航') : '') + '</div>';
    } else if (stops.length) h += '<div class="muted small">今天排的站都走完了，辛苦了！</div>';
    return h + '</div>';
  }

  /* ================= 貼上文字變行程 ================= */
  function itinHtml() {
    const it = S.ui.itin;
    let h = sec('// Paste · 貼上行程文字');
    if (!it) {
      return h + '<div class="itin-box"><textarea id="itinInput" rows="6" placeholder="例如：&#10;Day 1：淺草・上野&#10;- 上午：淺草寺&#10;- 下午：東京晴空塔&#10;Day 2&#10;- 明治神宮"></textarea>' +
        '<div class="row gap"><button class="btn primary grow" data-act="itinParse">' + I('auto') + ' 解析行程</button><button class="btn" data-act="itinToggle">收起</button></div></div>';
    }
    if (it.running || it.done) {
      const all = it.days.reduce((a, d) => a + d.items.filter((x) => x.on).length, 0);
      h += '<div class="msg">' + (it.done ? I('check') + ' 完成：' : I('search') + ' 查詢位置中… ') + it.ok + ' / ' + all + ' 個找到位置' + (it.fail.length ? '，' + it.fail.length + ' 個找不到' : '') + '</div>';
      if (it.done && it.fail.length) h += '<div class="msg warn">找不到：' + it.fail.map(esc).join('、') + '<br>可以在下方「新增地點」用地名＋城市再搜尋一次。</div>';
      if (it.done) h += '<div class="row gap"><button class="btn primary grow" data-act="itinView">' + I('plan') + ' 看行程</button><button class="btn" data-act="itinReset">再貼一份</button></div>';
      return h;
    }
    h += '<div class="muted small">找到 ' + it.days.length + ' 天、' + it.days.reduce((a, d) => a + d.items.length, 0) + ' 個地點。可以改名稱或取消勾選，再按「建立行程」。</div>';
    for (const d of it.days) {
      h += '<div class="itin-day"><b>' + dayLabel(d.day) + '</b>' + (d.title ? ' <span class="muted">' + esc(d.title) + '</span>' : '') +
        d.items.map((x, i) => '<label class="itin-item"><input type="checkbox" data-itin="' + d.day + ':' + i + '"' + (x.on ? ' checked' : '') + '><input type="text" class="grow" data-itin-name="' + d.day + ':' + i + '" value="' + esc(x.name) + '"></label>').join('') + '</div>';
    }
    const t = trip();
    h += '<label class="lbl">加到哪裡</label><select id="itinTarget"><option value="new">建立新旅程</option><option value="cur"' + (t.places.length ? '' : ' selected') + '>加到目前旅程「' + esc(t.name) + '」</option></select>' +
      '<label class="lbl">城市或國家（選填，讓搜尋更準，例如：東京、京都、Seoul）</label><input id="itinCity" placeholder="東京" value="' + esc(it.city || '') + '">' +
      '<div class="row gap" style="margin-top:12px"><button class="btn primary grow" data-act="itinRun">' + I('map') + ' 查詢位置並建立行程</button><button class="btn" data-act="itinReset">取消</button></div>';
    return h;
  }
  function itinParse() {
    const txt = ($('#itinInput') && $('#itinInput').value) || '';
    const days = C.parseItineraryText(txt);
    if (!days.length) { modalMsg('看不出行程', '找不到「Day 1／第一天／1日目」這類分天標題，或標題下沒有條列的地點。<br>請確認每一天有標題，地點用「- 」或「1.」條列。'); return; }
    days.forEach((d) => d.items.forEach((x) => { x.on = true; }));
    // 猜城市：常見的「XX三天兩夜」「Kyoto itinerary」
    const m = txt.match(/([\u4e00-\u9fff]{2,4})(?:[一二三四五六七八九十\d]+天|自由行|行程)|(?:in|to)\s+([A-Z][a-z]+)|([A-Z][a-z]+)\s+itinerary/);
    const city = m ? (m[1] || m[2] || m[3] || '').replace(/^.*(?:是|的|去|到|在|遊|游|玩|趟|個|个|為|为|了|份)/, '') : '';
    S.ui.itin = { days, city: city.length >= 2 ? city : '', ok: 0, fail: [] };
    renderPanel();
  }
  const doneWork = (t) => { if (--G.work[t.id] <= 0) delete G.work[t.id]; settleSoon(); };
  async function itinRun() {
    const it = S.ui.itin; if (!it || it.running) return;
    it.city = ($('#itinCity').value || '').trim().slice(0, 40);
    const target = $('#itinTarget').value;
    if (target === 'new') {
      const n = C.newTrip(it.city ? it.city + ' ' + Math.max(...it.days.map((d) => d.day)) + ' 天' : '貼上的行程');
      S.data.trips.push(n); S.data.current = n.id;
    } else snapshot();
    const t = trip();
    t.days = Math.max(t.days, ...it.days.map((d) => d.day));
    G.work[t.id] = (G.work[t.id] || 0) + 1; it.running = true; it.ok = 0; it.fail = []; it.err = false;
    renderAll();
    try { await itinFill(t, it); } catch (e) { it.err = true; }
    finally { it.running = false; it.done = true; save({ trip: t }); doneWork(t); renderAll(true); }
    toast((it.err ? '查詢中途出錯，只建立一部分：' : '已建立行程：') + it.ok + ' 個地點' + (it.fail.length ? '，' + it.fail.length + ' 個找不到' : ''), 6000, target === 'new' ? null : undoAct);
  }
  async function itinFill(t, it) {
    let anchor = t.places.length ? C.centroid(t.places) : null;
    for (const d of it.days) {
      let order = C.dayStops(t, d.day).length;
      for (const x of d.items) {
        if (!x.on) continue;
        const q = it.city && !x.name.includes(it.city) ? x.name + ' ' + it.city : x.name;
        let res = [];
        try { res = await SV.geocode(q, { settings: settings(), near: anchor, silent: true }); } catch (e) { res = []; }
        if (!res.length && q !== x.name) { try { res = await SV.geocode(x.name, { settings: settings(), near: anchor, silent: true }); } catch (e) { res = []; } }
        const pick = anchor ? res.find((r) => C.haversine(r, anchor) < 300000) : res[0];
        if (pick) {
          const r = addPlaces([{ name: x.name, lat: pick.lat, lng: pick.lng, address: pick.address || '', cat: pick.cat || '', hoursWeek: pick.hoursWeek || null, url: pick.url || '' }], { silent: true, fit: false, trip: t });
          const p = r.added[0] || r.places.find((pp) => C.haversine(pp, pick) < 80);
          if (p) { p.day = d.day; p.order = order++; p.locked = true; }
          it.ok++;
          if (!anchor) anchor = { lat: pick.lat, lng: pick.lng };
        } else it.fail.push(x.name);
        save({ trip: t }); if (S.ui.tab === 'add') renderPanel(true);
      }
    }
    for (let k = 1; k <= t.days; k++) C.dayStops(t, k).forEach((s2, i) => { s2.order = i; });
  }

  /* ================= 附近搜尋 ================= */
  function nearbyHtml() {
    const nb = S.ui.nearby;
    if (!nb) return '<div class="opt-list">' + optRow('nearbyCenter', I('search'), '找附近', '地圖中心附近的餐廳、咖啡、便利商店、車站…（也可在地點視窗按「附近」）') + '</div>';
    let h = sec('// Nearby · ' + esc(nb.origin.name) + ' 附近') +
      '<div class="chips catchips">' + Object.entries(C.NEARBY).map(([k, v]) => '<button class="chip ic-chip' + (nb.kind === k ? ' on' : '') + '" data-act="nearbyKind" data-k="' + k + '">' + catIc(v.cat === 'other' ? (k === 'toilet' ? 'other' : 'other') : v.cat) + ' ' + v.label + '</button>').join('') +
      '<button class="chip ic-chip" data-act="nearbyClose" title="關閉">' + I('close') + '</button></div>';
    if (nb.loading) h += '<div class="msg">' + I('search') + ' 搜尋中…</div>';
    else if (nb.error) h += '<div class="msg warn">' + I('warn') + ' ' + esc(nb.error) + '</div>';
    else if (nb.list) {
      if (!nb.list.length) h += '<div class="empty sm">步行範圍內沒找到。可以把地圖移到別處，再按「搜尋地圖中心附近」。</div>';
      else h += '<div class="results">' + nb.list.map((r, i) => '<div class="nrow"><span class="cat">' + catIc(r.cat) + '</span><span class="grow"><b>' + esc(r.name) + '</b><br><span class="muted">' +
        I('walk') + ' ' + C.fmtDist(r.dist * 1.25) + ' · 約 ' + C.fmtDur(C.estimateLeg(r.dist, 'walk').duration) + (r.sub ? ' · ' + esc(r.sub.slice(0, 50)) : '') + '</span></span>' +
        navA(nb.origin, r, 'walk', 'icon-btn sm', I('nav'), '步行導航') +
        (r.added ? '<span class="icon-btn sm tick on" title="已加入">' + I('check') + '</span>' : '<button class="icon-btn sm" data-act="nearbyAdd" data-i="' + i + '" title="加入行程地點">' + I('add') + '</button>') + '</div>').join('') + '</div>' +
        '<div class="muted small">資料來源：' + (nb.source === 'google' ? 'Google 地圖' : 'OpenStreetMap 社群（可能不完整）') + (nb.cached ? '・剛查過的結果，不另計額度' : '') + '</div>';
    }
    return h;
  }
  async function runNearby(kind) {
    const nb = S.ui.nearby; if (!nb) return;
    nb.kind = kind; nb.loading = true; nb.error = ''; nb.list = null; renderPanel(true);
    // 同一地點同一類別 6 小時內重點不再打 API（Google 每點一次算一次額度）
    const ck = 'nb|' + kind + '|' + nb.origin.lat.toFixed(4) + ',' + nb.origin.lng.toFixed(4) + '|' + (settings().gkey ? 'g' : 'o');
    const cache = SV.LS.get('tm-nbCache', {}) || {};
    const hit = cache[ck];
    try {
      if (hit && Date.now() - hit.at < 6 * 3600e3) { nb.list = hit.list; nb.source = hit.source; nb.cached = true; }
      else {
        const r = await SV.nearby(kind, nb.origin, kind === 'station' || kind === 'sight' ? 1200 : 700, settings());
        nb.list = r.list; nb.source = r.source; nb.cached = false;
        cache[ck] = { at: Date.now(), list: r.list, source: r.source };
        const keys = Object.keys(cache).sort((a, b) => cache[b].at - cache[a].at).slice(0, 40);
        SV.LS.set('tm-nbCache', Object.fromEntries(keys.map((k) => [k, cache[k]])));
      }
    } catch (e) {
      const why = e && (e.name === 'AbortError' || /abort|timeout/i.test(e.message || '')) ? '伺服器太久沒回應' : (e && e.message) || '連線失敗';
      nb.error = '附近搜尋暫時連不上（' + why + '），稍後再試。' + (settings().gkey ? '' : '填了 Google 金鑰會改用 Google，比較穩。');
    }
    nb.loading = false;
    nearbyLayer.clearLayers();
    if (nb.list) {
      L.circle([nb.origin.lat, nb.origin.lng], { radius: kind === 'station' || kind === 'sight' ? 1200 : 700, color: cssVar('--accent'), weight: 1.5, dashArray: '3 6', fill: false }).addTo(nearbyLayer);
      nb.list.forEach((r) => L.marker([r.lat, r.lng], { icon: L.divIcon({ className: 'pin-wrap', html: '<div class="npin">' + catIc(r.cat) + '</div>', iconSize: [24, 24], iconAnchor: [12, 12] }), title: r.name })
        .bindPopup('<div class="pop"><b>' + esc(r.name) + '</b><div class="muted">' + C.fmtDist(r.dist) + (r.sub ? ' · ' + esc(r.sub) : '') + '</div></div>').addTo(nearbyLayer));
      if (nb.list.length) fitTo(nb.list.slice(0, 15).concat([nb.origin]));
    }
    if (S.ui.tab === 'add') renderPanel(true);
  }

  /* ================= 行事曆匯出 ================= */
  async function exportICS(t) {
    if (!t.startDate) { modalMsg('需要出發日', '請先在「行程」設定出發日，才能把每站的時間放進行事曆。'); return; }
    const events = [];
    for (let d = 1; d <= t.days; d++) {
      const stops = C.dayStops(t, d); if (!stops.length) continue;
      const infos = dayLegs(t, d).map(([a, b]) => legInfo(t, a, b));
      const e0 = C.dayEnds(t, d);
      const tl = C.timeline(C.dayStartTime(t, d), infos.map((x) => x.res.duration), stops.map(stayOf), !!e0.start, !!e0.end, stops.map(fixOf));
      stops.forEach((p, i) => events.push({
        date: dayISO(t, d), start: tl.stops[i].arrive, end: tl.stops[i].depart, uid: t.id + '-' + p.id,
        title: 'D' + d + ' ' + C.CATS[p.cat].emoji + ' ' + p.name, location: p.address || p.name, lat: p.lat, lng: p.lng,
        desc: [p.note, C.hoursFor(p, dayISO(t, d)) ? '營業時間 ' + C.hoursFor(p, dayISO(t, d)) : '', C.gmapsPlaceUrl(p)].filter(Boolean).join('\n'),
      }));
    }
    if (!events.length) { modalMsg('沒有可匯出的行程', '先把地點排進每一天（自動排行程）。'); return; }
    const ics = C.buildICS(t.name, events);
    const fname = (t.name.replace(/[\\/:*?"<>|]/g, '_') || 'trip') + '.ics';
    const file = new File([ics], fname, { type: 'text/calendar' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: t.name }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = fname;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('已匯出 ' + events.length + ' 個行程到 ' + fname + '，打開檔案即可加入行事曆', 6000);
    S.ui.lastIcs = ics;
  }

  /* ================= 預訂 ================= */
  const curr = () => (trip().currency ? esc(trip().currency) + ' ' : '');
  function bookingWhen(b) {
    const d = (x) => { if (!x) return ''; const dt = new Date(x + 'T00:00:00'); return (dt.getMonth() + 1) + '/' + dt.getDate() + '（' + WEEK[dt.getDay()] + '）'; };
    let w = d(b.date) + (b.time ? ' ' + b.time : '');
    if (b.endDate || b.endTime) w += ' → ' + (b.endDate && b.endDate !== b.date ? d(b.endDate) + ' ' : '') + (b.endTime || '');
    return w || '未設定日期';
  }
  function renderBookings() {
    const t = trip();
    let h = sec('// Bookings · 機票、住宿、交通、票券') +
      '<div class="opt-list">' + optRow('ticket', catIc('airport'), '匯入機票', '電子機票 PDF 或登機證截圖，自動填機場、時間與出門時間') +
      optRow('ticketPaste', I('text'), '貼上確認信文字', '從航空公司確認信複製整段貼上') + '</div>';
    if (!t.bookings.length) h += '<div class="empty sm">還沒有預訂。把機票、飯店、車票、門票的時間和確認碼記在這裡，會自動出現在當天的行程裡。</div>';
    const list = t.bookings.slice().sort((a, b) => ((a.date || '9') + (a.time || '')).localeCompare((b.date || '9') + (b.time || '')));
    h += list.map((b) => {
      const ty = C.BOOK_TYPES[b.type];
      return '<div class="bk"><span class="bk-ic">' + I(ty.icon) + '</span><span class="grow"><b>' + esc(b.title || ty.label) + '</b>' +
        '<br><span class="time">' + esc(bookingWhen(b)) + '</span>' + (b.from || b.to ? '<br><span class="muted">' + esc(b.from) + (b.from && b.to ? ' → ' : '') + esc(b.to) + '</span>' : '') +
        (b.code ? '<br><span class="bk-code">確認碼 <b>' + esc(b.code) + '</b> <button class="linkbtn" data-act="copyCode" data-code="' + esc(b.code) + '">' + I('copy') + '</button></span>' : '') +
        (b.cost ? '<br><span class="muted">' + curr() + fmtMoney(b.cost) + '</span>' : '') +
        (b.note ? '<br><span class="muted">' + esc(b.note.slice(0, 120)) + '</span>' : '') + '</span>' +
        (b.link ? '<a class="icon-btn sm" href="' + esc(b.link) + '" target="_blank" rel="noopener" title="開啟連結">' + I('ext') + '</a>' : '') +
        '<button class="icon-btn sm" data-act="bkEdit" data-id="' + b.id + '">' + I('edit') + '</button></div>';
    }).join('');
    h += '<button class="btn primary block" data-act="bkEdit" data-id="">' + I('add') + ' 新增預訂</button>';
    const tot = t.bookings.reduce((a, b) => a + (b.cost || 0), 0);
    if (tot) h += '<div class="muted small">' + I('money') + ' 預訂合計 ' + curr() + fmtMoney(tot) + '</div>';
    return h;
  }
  function bookingModal(id) {
    const t = trip();
    const b = t.bookings.find((x) => x.id === id) || { type: 'flight', date: t.startDate || '' };
    const f = (k, label, type, ph) => '<label class="lbl">' + label + '</label><input id="bk_' + k + '" type="' + (type || 'text') + '" value="' + esc(b[k] || '') + '" placeholder="' + (ph || '') + '">';
    openModal('<h3>' + (id ? '編輯預訂' : '新增預訂') + '</h3>' +
      '<div class="catpick" id="bkType">' + Object.entries(C.BOOK_TYPES).map(([k, v]) => '<button type="button" class="catopt' + (b.type === k ? ' on' : '') + '" data-cat="' + k + '">' + I(v.icon) + '<small>' + v.label + '</small></button>').join('') + '</div>' +
      f('title', '名稱', 'text', '例：BR198 桃園→成田、新宿華盛頓飯店') +
      '<div class="row gap"><div class="grow">' + f('date', '開始日期', 'date') + '</div><div style="width:120px">' + f('time', '時間', 'time') + '</div></div>' +
      '<div class="row gap"><div class="grow">' + f('endDate', '結束日期（住宿退房、還車）', 'date') + '</div><div style="width:120px">' + f('endTime', '時間', 'time') + '</div></div>' +
      '<div class="row gap"><div class="grow">' + f('from', '出發地', 'text', '桃園 T2') + '</div><div class="grow">' + f('to', '目的地', 'text', '成田 T1') + '</div></div>' +
      f('code', '確認碼／訂位代號', 'text', 'ABC123') +
      '<div class="row gap"><div class="grow">' + f('cost', '金額' + (t.currency ? '（' + esc(t.currency) + '）' : ''), 'number') + '</div></div>' +
      f('link', '連結（訂單頁、電子票）', 'url', 'https://') +
      '<label class="lbl">備註</label><textarea id="bk_note" rows="2">' + esc(b.note || '') + '</textarea>' +
      '<div class="row gap end">' + (id ? '<button class="btn danger" data-mact="del">' + I('trash') + ' 刪除</button><span class="grow"></span>' : '') + '<button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">儲存</button></div>', {
      ok: () => {
        const sel = $('#bkType .catopt.on');
        const nb = C.sanitizeBooking({ id: id || undefined, type: sel ? sel.dataset.cat : 'other', title: $('#bk_title').value, date: $('#bk_date').value, time: $('#bk_time').value,
          endDate: $('#bk_endDate').value, endTime: $('#bk_endTime').value, from: $('#bk_from').value, to: $('#bk_to').value, code: $('#bk_code').value,
          cost: $('#bk_cost').value, link: $('#bk_link').value.trim(), note: $('#bk_note').value });
        if (!nb) { $('#bk_title').focus(); toast('請至少填名稱'); return; }
        snapshot();
        const i = t.bookings.findIndex((x) => x.id === id);
        if (i >= 0) t.bookings[i] = nb; else t.bookings.push(nb);
        let msg = '';
        if (!t.startDate && nb.date) { t.startDate = nb.date; msg = '旅程還沒設出發日，已設為 ' + nb.date + '（可在「行程」修改）'; }
        closeModal(); save(); renderPanel(true);
        if (msg) toast(msg, 6000);
      },
      del: () => { snapshot(); t.bookings = t.bookings.filter((x) => x.id !== id); closeModal(); save(); renderPanel(true); toast('已刪除預訂', 5000, undoAct); },
    });
  }
  /** 每天標題下方顯示當天的預訂 */
  function dayBookings(t, d) {
    const list = C.bookingsOn(t, dayISO(t, d));
    if (!list.length) return '';
    return '<div class="day-bk">' + list.map(({ b, kind }) => '<button class="bkchip" data-act="bkOpen" data-id="' + b.id + '">' + I(C.BOOK_TYPES[b.type].icon) +
      '<span>' + esc((kind === 'out' ? b.endTime : b.time) || '') + ' ' + (kind === 'in' ? '入住 ' : kind === 'out' ? (b.type === 'hotel' ? '退房 ' : '還車 ') : '') + esc(b.title || C.BOOK_TYPES[b.type].label) + '</span></button>').join('') + '</div>';
  }

  /* ================= 分帳 ================= */
  function renderSplit() {
    const t = trip();
    const r = C.settle(t.members, t.expenses);
    let h = sec('// Members · 旅伴') + '<div class="chips catchips">' + t.members.map((m) => '<span class="chip member">' + esc(m) + (t.members.length > 1 ? ' <button class="linkbtn" data-act="memDel" data-name="' + esc(m) + '" title="移除">' + I('close') + '</button>' : '') + '</span>').join('') + '</div>' +
      '<div class="row gap"><input id="memInput" placeholder="新增旅伴名字" maxlength="20" class="grow"><button class="btn" data-act="memAdd">' + I('add') + ' 加入</button></div>';
    h += sec('// Expense · 記一筆') +
      '<div class="row gap"><input id="exTitle" placeholder="項目，例：晚餐" class="grow" maxlength="80"><input id="exAmount" type="number" inputmode="decimal" placeholder="金額" style="width:110px"></div>' +
      '<div class="row gap" style="margin-top:8px"><label class="field grow">誰付的 <select id="exPayer">' + t.members.map((m) => '<option>' + esc(m) + '</option>').join('') + '</select></label></div>' +
      '<div class="lbl">誰要分（預設全部）</div><div class="chips catchips" id="exSplit">' + t.members.map((m) => '<label class="chip member pick"><input type="checkbox" checked value="' + esc(m) + '"> ' + esc(m) + '</label>').join('') + '</div>' +
      '<button class="btn primary block" data-act="exAdd">' + I('add') + ' 記一筆</button>';
    if (t.expenses.length) {
      h += sec('// Settle · 結算') + '<div class="settle">' +
        '<div class="muted small">總支出 ' + curr() + fmtMoney2(r.total) + '</div>' +
        t.members.map((m) => '<div class="srow"><b>' + esc(m) + '</b><span class="muted">付 ' + fmtMoney2(r.paid[m]) + '・分攤 ' + fmtMoney2(r.share[m]) + '</span><span class="' + (r.balance[m] >= 0 ? 'pos' : 'neg') + '">' + (r.balance[m] >= 0 ? '+' : '−') + fmtMoney2(Math.abs(r.balance[m])) + '</span></div>').join('') +
        (r.transfers.length ? '<div class="lbl">怎麼還最省事</div>' + r.transfers.map((x) => '<div class="xfer"><b>' + esc(x.from) + '</b> ' + I('next') + ' <b>' + esc(x.to) + '</b><span class="grow"></span><b>' + curr() + fmtMoney2(x.amount) + '</b></div>').join('') : '<div class="muted small">' + I('check') + ' 已經結清</div>') + '</div>';
      h += sec('// History · 明細') + t.expenses.slice().reverse().map((e) => '<div class="clitem"><span class="grow"><b>' + esc(e.title) + '</b> <span class="muted">' + esc(e.payer) + ' 付' + (e.split.length < t.members.length ? '・' + e.split.map(esc).join('、') + ' 分' : '・全部分') + '</span></span><b>' + curr() + fmtMoney2(e.amount) + '</b><button class="icon-btn sm ghost-btn" data-act="exDel" data-id="' + e.id + '" title="刪除">' + I('close') + '</button></div>').join('');
      h += '<button class="btn block" data-act="exShare">' + I('text') + ' 複製結算文字（貼到 LINE）</button>';
    }
    return h;
  }
  const fmtMoney2 = (n) => (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
  function exAdd() {
    const t = trip();
    const amt = parseFloat($('#exAmount').value);
    if (!Number.isFinite(amt) || amt <= 0) { $('#exAmount').focus(); toast('請輸入金額'); return; }
    const split = [...document.querySelectorAll('#exSplit input:checked')].map((x) => x.value);
    const e = C.sanitizeExpense({ title: $('#exTitle').value.trim() || '支出', amount: amt, payer: $('#exPayer').value, split, date: new Date().toISOString().slice(0, 10) }, t.members);
    t.expenses.push(e); save(); renderPanel(true); toast('已記一筆：' + e.title + ' ' + curr() + fmtMoney2(e.amount));
  }
  function settleText(t) {
    const r = C.settle(t.members, t.expenses);
    const c = t.currency ? t.currency + ' ' : '';
    return ['💰 ' + t.name + ' 分帳', '總支出 ' + c + fmtMoney2(r.total), ''].concat(
      t.members.map((m) => m + '：付 ' + fmtMoney2(r.paid[m]) + '，分攤 ' + fmtMoney2(r.share[m])), '',
      r.transfers.length ? r.transfers.map((x) => x.from + ' → ' + x.to + ' ' + c + fmtMoney2(x.amount)) : ['已經結清 ✅']).join('\n');
  }

  /* ================= 行前清單 ================= */
  const CL_TEMPLATE = {
    '證件': ['護照（效期 6 個月以上）', '機票／登機證', '住宿確認信', '旅遊保險資料', '駕照與國際駕照（要開車才需要）'],
    '金錢': ['外幣現金', '信用卡（兩張以上）', '交通卡（Suica 等）'],
    '電子': ['手機充電器', '行動電源（放隨身行李）', '轉接頭', '網卡／eSIM', '耳機'],
    '衣物': ['換洗衣物', '睡衣', '好走的鞋', '外套／雨具'],
    '其他': ['常備藥品', '盥洗用品', '環保袋', '筆（填入境卡）'],
  };
  function renderList() {
    const t = trip();
    const seg = ['split', 'wish'].includes(S.ui.listSeg) ? S.ui.listSeg : 'book';
    const bar = '<div class="segbar">' + [['book', I('ticket') + ' 預訂 ' + (t.bookings.length || '')], ['split', I('users') + ' 分帳'], ['wish', I('wish') + ' 許願']]
      .map(([k, l]) => '<button class="' + (seg === k ? 'on' : '') + '" data-act="listSeg" data-k="' + k + '">' + l + '</button>').join('') + '</div>';
    return bar + (seg === 'book' ? renderBookings() : seg === 'split' ? renderSplit() : renderWish());
  }
  function renderPack() {
    const t = trip();
    const items = t.checklist || [];
    const done = items.filter((c) => c.done).length;
    let h = sec('// Checklist · 行前清單 ' + done + '/' + items.length) +
      '<div class="row gap"><input id="clInput" placeholder="新增項目，例如：轉接頭" class="grow" maxlength="200"><input id="clGroup" placeholder="分類" style="width:86px" maxlength="30" value="' + esc(S.ui.clGroup || '') + '"><button class="btn primary" data-act="clAdd">' + I('add') + '</button></div>';
    if (!items.length) {
      return h + '<div class="empty">清單是空的。可以自己新增，或先載入常用的行李清單再刪改。<br><button class="btn block" data-act="clTemplate">' + I('list') + ' 載入常用行李清單</button></div>';
    }
    const groups = {};
    items.forEach((c, i) => { (groups[c.g || '未分類'] = groups[c.g || '未分類'] || []).push([c, i]); });
    for (const [g, arr] of Object.entries(groups)) {
      h += '<div class="clgroup"><div class="cl-h">' + esc(g) + ' <span class="muted">' + arr.filter(([c]) => c.done).length + '/' + arr.length + '</span></div>' +
        arr.map(([c, i]) => '<div class="clitem' + (c.done ? ' is-done' : '') + '"><button class="icon-btn sm tick' + (c.done ? ' on' : '') + '" data-act="clToggle" data-i="' + i + '">' + I(c.done ? 'done' : 'undone') + '</button>' +
          '<span class="grow">' + esc(c.t) + '</span><button class="icon-btn sm ghost-btn" data-act="clDel" data-i="' + i + '" title="刪除">' + I('close') + '</button></div>').join('') + '</div>';
    }
    h += '<div class="row gap wrap" style="margin-top:12px">' + (done ? '<button class="btn sm" data-act="clClearDone">' + I('trash') + ' 清除已勾選</button>' : '') + '<button class="btn sm" data-act="clTemplate">' + I('list') + ' 補上常用項目</button></div>';
    return h;
  }
  function clAdd() {
    const inp = $('#clInput'); const v = (inp && inp.value || '').trim();
    if (!v) return;
    const g = ($('#clGroup').value || '').trim().slice(0, 30);
    S.ui.clGroup = g;
    trip().checklist.push({ t: v.slice(0, 200), done: false, g });
    save(); renderPanel(true);
    const ni = $('#clInput'); if (ni) ni.focus();
  }
  function clTemplate() {
    const t = trip(); const have = new Set(t.checklist.map((c) => c.t));
    let n = 0;
    for (const [g, arr] of Object.entries(CL_TEMPLATE)) for (const x of arr) if (!have.has(x)) { t.checklist.push({ t: x, done: false, g }); n++; }
    save(); renderPanel(true); toast(n ? '已加入 ' + n + ' 個常用項目' : '常用項目都已經在清單裡了');
  }

  function helpModal() {
    const row = (ic, title, body) => '<div class="help-row"><span class="cat">' + I(ic) + '</span><span class="grow"><b>' + title + '</b><br><span class="muted">' + body + '</span></span></div>';
    openModal('<h3>使用說明</h3>' +
      row('add', '加地點', '「新增」貼 Google Maps 連結（可多行）、搜尋地名、在地圖上點，或匯入 Google Takeout 的 .csv／.json、My Maps 的 .kml。') +
      row('search', '找附近', '點地圖上的地點 →「附近」，找步行範圍的餐廳、咖啡、超商、車站、廁所、ATM。') +
      row('auto', '排行程', '設天數、出發日、住宿 →「自動排行程」。換城市時，在每天最後一列按「今晚」設當晚住宿。') +
      row('grip', '排序', '按「排序」後，按住 ⠿ 上下拖曳；用天數選單換到別天（會自動鎖定）。排完按「完成」。') +
      row('transit', '交通方式', '每段路可切換步行／單車／開車／大眾運輸；「導航」直接開 Google Maps。') +
      row('fit', '面板大小', '拖曳面板上方的橫條或分頁列，往下拉就能看大地圖；快速甩動也可以。') +
      row('today', '旅行中', '設定出發日後，旅行當天會自動只看今天，顯示下一站與導航；營業時間不合會提醒。') +
      row('share', '分享與備份', '「分享」產生連結、文字行程（貼 LINE）、加入行事曆、下載備份檔。') +
      row('theme', '主題', '「設定」裡每趟旅程可選不同風格。') +
      '<p class="muted small">資料存在這台裝置；iPhone 請「加入主畫面」並定期備份。版本 ' + VERSION + '</p>' +
      '<div class="row end"><button class="btn primary" data-mact="close">知道了</button></div>');
  }

  /* ---------- 歡迎畫面、範例、安裝提醒 ---------- */
  function welcomeHtml() {
    return '<div class="welcome"><svg class="art" viewBox="0 0 300 150" aria-hidden="true" fill="none" stroke="currentColor">' +
      '<g stroke-opacity=".25" stroke-width="1">' + Array.from({ length: 13 }, (_, i) => '<path d="M' + (i * 25) + ' 0V150"/>').join('') + Array.from({ length: 7 }, (_, i) => '<path d="M0 ' + (i * 25) + 'H300"/>').join('') + '</g>' +
      '<path d="M40 30 L110 18 L190 30 L260 18 L260 122 L190 134 L110 122 L40 134 Z" fill="var(--card)" stroke-width="1.5"/>' +
      '<path d="M110 18 V122 M190 30 V134" stroke-width="1" stroke-opacity=".5"/>' +
      '<path d="M62 112 C 90 90, 120 104, 146 80 S 196 52, 228 46" stroke="var(--accent)" stroke-width="2" stroke-dasharray="1 7" stroke-linecap="square"/>' +
      '<rect x="56" y="106" width="12" height="12" transform="rotate(45 62 112)" fill="currentColor" stroke="none"/>' +
      '<rect x="140" y="74" width="12" height="12" transform="rotate(45 146 80)" fill="var(--card)" stroke-width="2"/>' +
      '<rect x="218" y="36" width="20" height="20" transform="rotate(45 228 46)" fill="var(--accent)" stroke="none"/>' +
      '<rect x="224" y="42" width="8" height="8" transform="rotate(45 228 46)" fill="var(--card)" stroke="none"/>' +
      '<path d="M228 16 V28 M228 64 V76 M198 46 H210 M246 46 H258" stroke-width="1.5"/>' +
      '<text x="44" y="146" font-size="8" font-family="monospace" fill="currentColor" stroke="none" letter-spacing="2" opacity=".6">LAT 35.68 / LNG 139.76</text></svg>' +
      '<div class="sub">TRIP · MAP · SYSTEM</div><h3>開始規劃你的旅程</h3><ol>' +
      '<li><span>到「新增」貼上 Google Maps 連結、搜尋地名，或匯入 Google 已儲存清單</span></li>' +
      '<li><span>設定天數和住宿，按「自動排行程」</span></li>' +
      '<li><span>每段路切換步行／單車／開車／大眾運輸看時間，按導航直接開 Google Maps</span></li></ol>' +
      '<button class="btn accent block" data-act="sample">' + I('eye') + ' 先看範例：東京 3 天</button>' +
      '<button class="btn block" data-act="help">' + I('text') + ' 使用說明</button></div>';
  }
  function installBanner() {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    const standalone = navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (!ios || standalone) return '';
    const f = S.data.flags.installDismissed;
    if (f && Date.now() - f < 7 * 864e5) return '';
    return '<div class="banner">' + I('phone') + '<span>請按 Safari 的「分享 → <b>加入主畫面</b>」。沒加的話，iPhone 可能在一週沒使用後清掉資料。</span><button data-act="dismissBanner" aria-label="關閉">' + I('close') + '</button></div>';
  }
  function loadSample() {
    const n = C.newTrip('範例：東京 3 天');
    n.startDate = ''; n.days = 3;
    n.base = C.sanitizePlace({ id: 'base', name: '新宿站附近飯店', lat: 35.6896, lng: 139.7006 });
    const pts = [
      ['淺草寺', 35.7148, 139.7967, '雷門拍照，早上人少'], ['東京晴空塔', 35.7101, 139.8107, '展望台建議先上網買票'], ['上野公園', 35.7156, 139.7745, ''], ['阿美橫丁', 35.7101, 139.7745, '小吃、藥妝'],
      ['明治神宮', 35.6764, 139.6993, ''], ['原宿竹下通', 35.6716, 139.7031, ''], ['澀谷十字路口', 35.6595, 139.7005, 'SHIBUYA SKY 看夜景'], ['表參道', 35.6652, 139.7123, ''],
      ['築地場外市場', 35.6655, 139.7707, '早餐吃海鮮'], ['teamLab Planets', 35.6491, 139.7898, '需預約'], ['台場', 35.6251, 139.7756, ''], ['東京鐵塔', 35.6586, 139.7454, ''],
    ];
    n.currency = '¥';
    const extra = { '淺草寺': ['06:00-17:00', 0], '東京晴空塔': ['10:00-21:00', 3100], 'teamLab Planets': ['09:00-22:00', 3800], '築地場外市場': ['05:00-14:00', 2500], '明治神宮': ['06:00-16:30', 0], '阿美橫丁': ['10:00-20:00', 1500] };
    n.places = pts.map(([name, lat, lng, note]) => C.sanitizePlace({ name, lat, lng, note, hours: (extra[name] || [])[0], cost: (extra[name] || [])[1] }));
    n.places = C.planDays(n);
    S.data.trips.push(n); S.data.current = n.id; save(); renderAll(true);
    toast('已載入範例，可以隨意修改或在設定裡刪除');
  }

  /* ================= 動作 ================= */
  function addPlaces(list, opts) {
    const t = (opts && opts.trip) || trip();
    if (t !== trip()) { const r = C.mergePlaces(t.places, list); t.places = r.places; save({ trip: t }); return r; } // 查到一半已經切到別趟：加回原本那趟
    const r = C.mergePlaces(t.places, list);
    t.places = r.places;
    const toDay = S.ui.addDay && S.ui.addDay <= t.days ? S.ui.addDay : 0;
    if (toDay && r.added.length) {
      let n = C.dayStops(t, toDay).filter((p) => !r.added.includes(p)).length;
      r.added.forEach((p) => { p.day = toDay; p.order = n++; p.locked = true; });
      S.ui.addDay = 0; S.ui.dayFilter = toDay;
      save(); switchTab('plan'); renderMap(true);
      toast('已加到第 ' + toDay + ' 天');
      return r;
    }
    if (S.ui.extAdd && (r.added.length || r.dup.length)) {
      S.ui.extAdd = false;
      // 重複的就拿清單裡原本那個點來排
      const target = r.added.length ? r.added : r.dup.map((p) => t.places.find((e) => C.haversine(e, p) < 80 && (e.name === p.name || C.haversine(e, p) < 15))).filter(Boolean);
      save(); renderAll(); fitTo(target);
      askDayFor(target, !r.added.length);
      return r;
    }
    save(); renderAll();
    if (!opts || !opts.silent) {
      if (r.added.length) toast('已加入 ' + r.added.length + ' 個地點' + (r.dup.length ? '（' + r.dup.length + ' 個重複略過）' : ''));
      else if (r.dup.length) toast('這個地點已經在清單裡了');
    }
    if (r.added.length && (!opts || opts.fit !== false)) fitTo(r.added.length === 1 ? r.added : t.places);
    return r;
  }

  /** 第 d 天：從所有地點勾選要去哪些（勾掉的移回未排入），順序之後用拖曳調 */
  function pickForDayModal(d) {
    const t = trip();
    const pool = t.places.filter((p) => !C.isLodging(p) || p.day === d);
    const groups = [
      ['這天已排', pool.filter((p) => p.day === d).sort((a, b) => a.order - b.order)],
      ['未排入', pool.filter((p) => !p.day || p.day > t.days)],
      ['其他天', pool.filter((p) => p.day && p.day !== d && p.day <= t.days).sort((a, b) => a.day - b.day || a.order - b.order)],
    ];
    const row = (p) => '<label class="pick-row" data-name="' + esc(p.name.toLowerCase()) + '"><input type="checkbox" value="' + p.id + '"' + (p.day === d ? ' checked' : '') + '>' +
      '<span class="pick-box"></span>' + thumb(p) + '<span class="grow"><b>' + esc(p.name) + '</b>' + (p.note ? '<br><small class="muted">' + esc(p.note.slice(0, 40)) + '</small>' : '') + '</span>' +
      (p.day && p.day !== d ? '<span class="day-tag" style="--c:' + dc(p.day) + '">第 ' + p.day + ' 天</span>' : '') + '</label>';
    const count = () => { const n = document.querySelectorAll('.pick-list input:checked').length; const b = $('#pickCount'); if (b) b.textContent = n; };
    openModal('<h3>第 ' + d + ' 天 · 從清單加入</h3>' +
      '<input id="pickQ" type="search" placeholder="篩選地點…" autocomplete="off">' +
      '<div class="pick-list">' + groups.filter((g) => g[1].length).map((g) => '<div class="pick-h">' + g[0] + '（' + g[1].length + '）</div>' + g[1].map(row).join('')).join('') + '</div>' +
      '<div class="row gap end"><span class="muted grow">已勾 <b id="pickCount">0</b> 個</span><button class="btn primary" data-mact="ok">確定</button><button class="btn" data-mact="close">取消</button></div>', {
      ok: () => {
        const on = new Set([...document.querySelectorAll('.pick-list input:checked')].map((x) => x.value));
        snapshot();
        let n = 0;
        // 先排原本就在這天且還勾著的（保留順序），再接新勾的
        const keep = C.dayStops(t, d).filter((p) => on.has(p.id));
        keep.forEach((p) => { p.order = n++; });
        t.places.forEach((p) => {
          if (p.day === d && !on.has(p.id)) { p.day = 0; p.locked = false; p.order = 0; }
          else if (on.has(p.id) && p.day !== d) { p.day = d; p.order = n++; p.locked = true; }
        });
        for (let k = 1; k <= t.days; k++) C.dayStops(t, k).forEach((x, i) => { x.order = i; });
        closeModal(); save(); renderAll();
        toast('第 ' + d + ' 天：' + on.size + ' 個地點', 4000, undoAct);
      },
    });
    count();
    $('.pick-list').addEventListener('change', count);
    $('#pickQ').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      document.querySelectorAll('.pick-row').forEach((r) => { r.hidden = q && !r.dataset.name.includes(q); });
    });
  }

  /** 一鍵加入之後：問要排進哪一天 */
  function askDayFor(list, existed, title) {
    const t = trip();
    const nm = list.length === 1 ? '「' + esc(list[0].name) + '」' : list.length + ' 個地點';
    // 第一個選項：只放進地點清單，之後再決定哪天（已排在某天的，就是移出行程）
    const inDay = !existed && list.some((p) => p.day >= 1);
    const acts = {
      later: () => {
        if (inDay) { snapshot(); list.forEach((p) => { p.day = 0; p.locked = false; p.order = 0; }); for (let k = 1; k <= t.days; k++) C.dayStops(t, k).forEach((s2, i) => { s2.order = i; }); save(); }
        closeModal(); switchTab('places'); renderMap(false);
        toast(inDay ? '已移出行程，留在地點清單' : existed ? '維持原樣' : '已加入地點清單，之後在「地點」按「行程」排進某天', 5000, inDay ? undoAct : undefined); doneHint();
      },
    };
    range(t.days).forEach((d) => {
      acts['d' + d] = () => {
        snapshot();
        let n = C.dayStops(t, d).filter((p) => !list.includes(p)).length;
        list.forEach((p) => { p.day = d; p.order = n++; p.locked = true; });
        for (let k = 1; k <= t.days; k++) C.dayStops(t, k).forEach((s2, i) => { s2.order = i; });
        closeModal(); S.ui.dayFilter = d; save(); switchTab('plan'); renderMap(true);
        toast('已加到第 ' + d + ' 天最後', 5000, undoAct); doneHint();
      };
    });
    openModal('<h3>' + (title || nm + (existed ? '已經在清單裡' : '已加入')) + '</h3>' +
      '<button class="btn block list-only" data-mact="later">' + I('list') + (inDay ? ' 移出行程，只留在地點清單' : existed ? ' 維持原樣' : ' 只加入地點清單（之後再排）') + '</button>' +
      '<div class="lbl">或排進某一天（放在那天最後）</div><div class="daygrid">' + range(t.days).map((d) => '<button class="btn" data-mact="d' + d + '" style="--c:' + dc(d) + '"><b>第 ' + d + ' 天</b>' + (t.startDate ? '<small>' + dayDateShort(t, d) + '</small>' : '') + '<small>' + C.dayStops(t, d).length + ' 站</small></button>').join('') + '</div>', acts);
  }
  /** 從書籤按鈕開的分頁：加完可以直接關掉回 Google 地圖 */
  function doneHint() {
    if (window.opener && !isMobile()) setTimeout(() => toast('完成。其他開著的旅遊地圖分頁也會自動更新', 8000, { label: '關閉這個分頁', fn: () => window.close() }), 5200);
  }

  /** 讀剪貼簿（要在點擊裡呼叫，iPhone 會跳「貼上」確認） */
  async function pasteAdd() {
    let txt = '';
    try { txt = await navigator.clipboard.readText(); } catch (e) { txt = ''; }
    if (!txt || !txt.trim()) { if (S.ui.tab !== 'add') switchTab('add'); toast('剪貼簿是空的，或沒允許貼上；也可以在搜尋框長按貼上', 4500); const ai = $('#addInput'); if (ai) ai.focus(); return; }
    if (S.ui.tab !== 'add') switchTab('add');
    const ai = $('#addInput'); if (!ai) return;
    ai.value = txt.trim().slice(0, 4000);
    if (!S.ui.addDay) S.ui.extAdd = true;
    handleAddInput();
  }
  async function handleAddInput() {
    const text = ($('#addInput').value || '').trim();
    if (!text) return;
    S.ui.results = null; S.ui.addMsg = '';
    const lines = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    const hasLinkLines = lines.filter((l) => /https?:\/\/|^-?\d+\.\d+\s*,/.test(l));
    const chunks = hasLinkLines.length > 1 ? lines : [text];
    const direct = [], queries = [], msgs = [];
    for (const c of chunks) {
      const g = C.parseGoogleMapsUrl(c);
      if (g && g.lat != null) direct.push({ name: g.name || '地點 ' + g.lat.toFixed(4) + ',' + g.lng.toFixed(4), lat: g.lat, lng: g.lng, url: g.url || '' });
      else if (g && g.short) {
        if (g.name) { queries.push({ q: g.name, url: g.url }); msgs.push('短網址沒有座標，改用「' + esc(g.name) + '」搜尋。'); }
        else msgs.push('短網址 ' + esc(g.url) + ' 沒有附店名，看不到座標。請在 Safari 打開它，再複製跳轉後的完整網址；或直接輸入地名。');
      } else if (g && g.nameOnly) queries.push({ q: g.nameOnly, url: g.url });
      else if (!/https?:\/\//.test(c)) queries.push({ q: c.replace(/\s+/g, ' ').slice(0, 200) });
      else msgs.push('看不懂這個網址：' + esc(c.slice(0, 80)));
    }
    if (direct.length) { addPlaces(direct); $('#addInput') && ($('#addInput').value = ''); }
    if (queries.length) {
      const q = queries[0];
      S.ui.addMsg = msgs.join('<br>') + (msgs.length ? '<br>' : '') + I('search') + ' 搜尋「' + esc(q.q) + '」中…';
      renderPanel();
      try {
        const c = map.getCenter();
        const near = trip().places.length || map.getZoom() > 8 ? { lat: c.lat, lng: c.lng } : null;
        const list = await SV.geocode(q.q, { settings: settings(), near });
        list.forEach((r) => { if (!r.url && q.url) r.url = q.url; });
        S.ui.results = { list, source: list[0] && list[0].source === 'google' ? 'Google' : 'OpenStreetMap' };
        S.ui.addMsg = msgs.join('<br>');
        if (list.length) fitTo(list);
      } catch (e) {
        S.ui.addMsg = msgs.join('<br>') + '<br>' + I('warn') + ' 搜尋失敗：' + esc(e.message) + '（沒有網路？）';
      }
      renderPanel();
    } else if (msgs.length) { S.ui.addMsg = msgs.join('<br>'); renderPanel(); }
  }

  async function importFiles(files) {
    for (const f of files) {
      if (f.size > 30 * 1024 * 1024) { toast('「' + f.name + '」超過 30 MB，太大了', 5000); continue; }
      let text;
      try { text = await f.text(); } catch (e) { toast('讀不到檔案「' + f.name + '」', 5000); continue; }
      let r;
      try { r = C.parseImport(f.name, text); } catch (e) { modalMsg('無法匯入「' + esc(f.name) + '」', esc(e.message)); continue; }
      if (r.kind === 'trip') {
        const exists = S.data.trips.find((t) => t.id === r.trip.id);
        // 這台原本就有這趟（自己的備份）才沿用主題；別人傳來的用預設配色
        r.trip.theme = exists ? exists.theme || 'auto' : 'auto';
        if (exists) r.trip.id = C.uid();
        S.data.trips.push(r.trip); S.data.current = r.trip.id;
        save(); renderAll(true); toast('已匯入旅程「' + r.trip.name + '」');
        continue;
      }
      const withC = r.places.filter((p) => p.lat != null);
      const t0 = trip();
      const known = new Set(t0.places.map((p) => p.name.trim()).concat(t0.base ? [t0.base.name.trim()] : []));
      const noCAll = r.places.filter((p) => p.lat == null);
      const noC = noCAll.filter((p) => !known.has(p.name.trim()));
      const dupNames = noCAll.length - noC.length;
      const tg = C.applyNoteTags(t0, withC);
      const res = addPlaces(tg.places, { silent: true });
      const dupN = res.dup.length + dupNames;
      const extra = [tg.hotels ? tg.hotels + ' 間住宿已設定晚數' : '', tg.meals ? tg.meals + ' 個標了午／晚餐' : '', tg.days ? tg.days + ' 個指定了天' : ''].filter(Boolean).join('、');
      if (tg.hotels) { save(); renderAll(); }
      toast('「' + f.name + '」：加入 ' + res.added.length + ' 個' + (dupN ? '，重複 ' + dupN + ' 個略過' : '') + (noC.length ? '，' + noC.length + ' 個查座標中' : '') + (extra ? '；' + extra + '（按「自動排行程」就會照著排）' : ''), 8000);
      if (noC.length) geocodeBatch(noC);
    }
  }

  async function geocodeBatch(list) {
    const geo = S.ui.geo && S.ui.geo.done < S.ui.geo.total ? S.ui.geo : { total: 0, done: 0, failed: [] };
    geo.total += list.length; S.ui.geo = geo;
    if (S.ui.tab !== 'add') switchTab('add'); else renderPanel();
    const t = trip();
    const center = t.places.length ? C.centroid(t.places) : null;
    G.work[t.id] = (G.work[t.id] || 0) + 1;
    try { for (const p of list) {
      try {
        const q = p.address ? p.name + ' ' + p.address : p.name;
        let res = await SV.geocode(q, { settings: settings(), near: center, silent: true });
        if (!res.length && p.address) res = await SV.geocode(p.name, { settings: settings(), near: center, silent: true });
        if (res.length) {
          // 有已知地點時，排除距離中心 300km 以外的同名結果
          const ok = center ? res.find((r) => C.haversine(r, center) < 300000) || null : res[0];
          if (ok) addPlaces([{ ...p, lat: ok.lat, lng: ok.lng, address: p.address || ok.address }], { silent: true, fit: false, trip: t });
          else geo.failed.push(p.name);
        } else geo.failed.push(p.name);
      } catch (e) { geo.failed.push(p.name); }
      geo.done++;
      if (S.ui.tab === 'add') renderPanel(true);
    } } finally { doneWork(t); }
    renderMap(true);
  }

  function moveInDay(id, dir) {
    snapshot();
    const t = trip();
    const p = t.places.find((x) => x.id === id);
    const stops = C.dayStops(t, p.day);
    const i = stops.indexOf(p), j = i + dir;
    if (j < 0 || j >= stops.length) return;
    [stops[i], stops[j]] = [stops[j], stops[i]];
    stops.forEach((s, k) => { s.order = k; });
    save(); renderAll();
  }
  function moveToDay(id, d) {
    snapshot();
    const t = trip();
    const p = t.places.find((x) => x.id === id);
    p.day = d; p.locked = d > 0;
    p.order = d ? C.dayStops(t, d).filter((x) => x !== p).length : 0;
    // 重新編號原本那天
    for (let k = 1; k <= t.days; k++) C.dayStops(t, k).forEach((s, i) => { s.order = i; });
    save(); renderAll();
    if (d) toast('已移到 Day ' + d + ' 並鎖定', 5000, undoAct);
  }

  function autoplan() {
    const t = trip();
    const run = () => {
      snapshot();
      t.prevPlan = t.places.map((p) => ({ id: p.id, day: p.day, order: p.order, locked: p.locked }));
      t.places = C.planDays(t);
      save(); S.ui.dayFilter = 0; renderAll(true);
      toast('已排成 ' + t.days + ' 天，手動移動的會被鎖定', 6000, undoAct);
    };
    if (t.places.some((p) => p.day)) {
      openModal('<h3>重新排行程？</h3><p>會重新安排所有<b>沒有鎖定</b>的地點。鎖定的地點維持在原本那天。</p>' +
        '<div class="row gap end"><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">重新排</button></div>', { ok: () => { closeModal(); run(); } });
    } else run();
  }

  function dayMenu(d) {
    const t = trip();
    const n = C.dayStops(t, d).length;
    openModal('<h3>第 ' + d + ' 天</h3><p class="muted">這天有 ' + n + ' 個地點。兩種做法地點都不會被刪掉，會回到「未排入」。</p>' +
      '<button class="btn block" data-mact="clear"' + (n ? '' : ' disabled') + '>' + I('undo') + ' 清空這天（保留這一天，地點移回未排入）</button>' +
      '<button class="btn danger block" data-mact="remove" style="margin-top:8px"' + (t.days > 1 ? '' : ' disabled') + '>' + I('trash') + ' 刪除這一天（天數 −1，後面的天往前移）</button>' +
      '<div class="row gap end"><button class="btn" data-mact="close">取消</button></div>', {
      clear: () => { snapshot(); C.clearDay(t, d); closeModal(); save(); renderAll(); toast('第 ' + d + ' 天已清空', 6000, undoAct); },
      remove: () => {
        snapshot(); C.removeDay(t, d);
        if (S.ui.dayFilter > t.days || S.ui.dayFilter === d) S.ui.dayFilter = 0;
        closeModal(); save(); renderAll(); toast('已刪除第 ' + d + ' 天，現在共 ' + t.days + ' 天', 6000, undoAct);
      },
    });
  }

  function restorePlan() {
    const t = trip();
    if (!t.prevPlan) return;
    snapshot();
    const m = new Map(t.prevPlan.map((x) => [x.id, x]));
    t.places.forEach((p) => { const x = m.get(p.id); if (x) { p.day = x.day; p.order = x.order; p.locked = x.locked; } });
    t.prevPlan = null;
    save(); renderAll(true); toast('已回到自動排程之前的安排', 5000, undoAct);
  }

  function editPlace(id) {
    const t = trip();
    const p = t.places.find((x) => x.id === id);
    if (!p) return;
    openModal('<h3>編輯地點</h3>' +
      '<label class="lbl">名稱</label><input id="eName" value="' + esc(p.name) + '">' +
      '<label class="lbl">分類</label><div class="catpick" id="eCat">' + Object.entries(C.CATS).map(([k, c]) => '<button type="button" class="catopt' + (p.cat === k ? ' on' : '') + '" data-cat="' + k + '" title="' + c.label + '">' + catIc(k) + '<small>' + c.label + '</small></button>').join('') + '</div>' +
      '<label class="lbl">備註</label><textarea id="eNote" rows="3">' + esc(p.note) + '</textarea>' +
      '<div class="row gap"><label class="field grow">' + I('clock') + ' 營業時間<input id="eHours" placeholder="' + (p.hoursWeek ? '留空＝用下方每週時間' : '10:00-18:00') + '" value="' + esc(p.hours) + '"></label></div>' +
      (p.hoursWeek ? '<div class="muted small">每週：' + esc(C.weekSummary(p.hoursWeek)) + '（自動帶入；上面填了就以上面為準）</div>' : '') +
      '<div class="row gap"><label class="field grow">' + I('clock') + ' 指定抵達時間（例如訂好位的餐廳）<input type="time" id="eFix" step="300" value="' + esc(p.fixTime || '') + '"></label></div>' +
      '<div class="muted small">填了，行程就用這個時間，後面的地點接著往後排；清空＝照車程自動推算。</div>' +
      '<label class="check"><input type="checkbox" id="eLock"' + (p.locked ? ' checked' : '') + '> 鎖定在這天（自動排行程不會移動）</label>' +
      '<div class="muted small">座標 ' + p.lat.toFixed(6) + ', ' + p.lng.toFixed(6) + '</div>' +
      '<div class="row gap end"><button class="btn danger" data-mact="del">刪除</button><span class="grow"></span><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">儲存</button></div>', {
      ok: () => {
        p.name = $('#eName').value.trim().slice(0, 200) || p.name;
        p.note = $('#eNote').value.slice(0, 2000);
        p.locked = $('#eLock').checked && p.day > 0;
        p.fixTime = /^\d{2}:\d{2}$/.test($('#eFix').value) ? $('#eFix').value : '';
        const sel = $('#eCat .catopt.on'); if (sel) p.cat = sel.dataset.cat;
        p.hours = $('#eHours').value.trim().slice(0, 60);
        closeModal(); save(); renderAll();
      },
      del: () => {
        snapshot();
        t.places = t.places.filter((x) => x !== p);
        for (let k = 1; k <= t.days; k++) C.dayStops(t, k).forEach((s, i) => { s.order = i; });
        closeModal(); save(); renderAll(); toast('已刪除「' + p.name + '」', 6000, undoAct);
      },
    });
  }

  function setHotel(t, d, src) {
    if (d) { t.dayBase = t.dayBase || {}; t.dayBase[d] = C.sanitizePlace({ ...src, id: 'base-' + d, day: 0, cat: 'hotel' }); }
    else t.base = C.sanitizePlace({ ...src, id: 'base', day: 0, cat: 'hotel' });
  }
  /** 每晚住哪一覽：連住同一間合成一格（第 1–3 晚 ○○），點了可改 */
  function nightsRow(t) {
    const nights = Math.max(1, t.days - (t.depart ? 1 : 0));
    if (!t.base && !C.multiHotel(t)) return '';
    const runs = [];
    for (let n = 1; n <= nights; n++) {
      const h = C.nightHotel(t, n);
      const last = runs[runs.length - 1];
      if (last && C.samePlace(last.h, h)) last.b = n; else runs.push({ a: n, b: n, h });
    }
    return '<div class="nights-row">' + runs.map((r) => '<button class="night-run" data-act="dayHotel" data-d="' + r.a + '" style="--c:' + dc(r.a) + '"><small>第 ' + r.a + (r.b > r.a ? '–' + r.b : '') + ' 晚</small><b>' + (r.h ? esc(r.h.name) : '未設定') + '</b></button>').join('') + '</div>';
  }
  function airportRow(t, k) {
    const a = t[k], tm = t[k + 'Time'];
    const lab = k === 'arrive' ? '去程抵達' : '回程出發';
    const warn = a && looksStation(a.name) ? ' <b class="warn">這看起來是車站不是機場，請按「更換」重新選機場</b>'
      : a && !AIR_RE.test(a.name) ? ' <b class="warn">「' + esc(a.name) + '」看起來是城市或地址，不是機場，路線會停在市區。請按「更換」選機場</b>' : '';
    return '<div class="row gap base-row">' + catIc('airport') + ' <span class="grow">' + (a ? '<b>' + esc(a.name) + '</b>' + warn + ' <span class="muted">' + lab + (tm ? ' ' + tm + (k === 'arrive' ? ' 落地' : ' 起飛') : '') + '</span>' : '<span class="muted">' + lab + '機場：未設定（' + (k === 'arrive' ? '第 1 天從機場出發' : '最後一天結束在機場') + '）</span>') + '</span><button class="btn sm" data-act="setAirport" data-k="' + k + '">' + (a ? '更換' : '設定') + '</button></div>';
  }
  /** exact：使用者在地圖上點的、或 Google 給的機場本身 → 位置已經準，不再校正 */
  function setAirport(t, k, src, exact) {
    const precise = exact || (src && src.source === 'google' && !looksStation(src.name) && /airport/.test(src.cat || '') );
    t[k] = C.sanitizePlace({ ...src, id: k, day: 0, cat: 'airport', spot: !!precise });
    if (!precise) setTimeout(() => fixAirportSpots(t), 50);
  }
  const looksStation = (n) => /(駅|車站|站|Station)\s*$/i.test(String(n || '').trim()) || (/駅|車站|Station/i.test(n || '') && !/機場|空港|Airport|航廈|ターミナル/i.test(n || ''));
  const AIR_RE = /機場|机场|空港|Airport|航廈|ターミナル|Terminal/i;
  /**
   * 機場座標校正：機票資料庫（OurAirports）給的是跑道中間的「機場參考點」，
   * 路線會被接到附近別的車站或路口，時間和地址都不對。用 Google（沒金鑰用 OpenStreetMap）
   * 找航廈的位置換掉，每個機場只查一次。
   */
  const airFixing = new Set();
  async function fixAirportSpots(t) {
    for (const k of ['arrive', 'depart']) {
      // 舊資料只寫了城市或車站（例如「Sapporo」）：從機場清單找附近同名城市的機場換掉
      const b0 = t[k];
      if (b0 && (looksStation(b0.name) || !AIR_RE.test(b0.name))) {
        try {
          await loadAirportDB();
          const q = b0.name.replace(/駅|車站|站|Station/gi, '').trim();
          const hit = searchAirports(q).find((x) => C.haversine(x, b0) < 100000);
          if (hit && t[k] === b0) {
            const old = b0.name;
            setAirport(t, k, { name: aptLabel(hit), lat: hit.lat, lng: hit.lng, address: hit.name });
            save({ trip: t }); renderAll();
            toast((k === 'arrive' ? '去程' : '回程') + '機場「' + old + '」不是機場，已改成「' + aptLabel(hit) + '」，不對的話到行程設定更換', 8000);
            continue; // setAirport 會再排一次航廈校正
          }
        } catch (e) { /* 載不到機場資料就維持提醒 */ }
      }
      const a = t[k];
      if (!a || a.spot || looksStation(a.name) || !AIR_RE.test(a.name) || airFixing.has(t.id + k)) continue;
      airFixing.add(t.id + k);
      try {
        const qs = settings().gkey ? [a.name] : [a.name + ' terminal', a.name];
        let best = null;
        for (const q of qs) {
          const list = await SV.geocode(q, { settings: settings(), near: a, silent: true }).catch(() => []);
          best = list.filter((r) => C.haversine(r, a) < 12000 && AIR_RE.test(r.name + ' ' + (r.address || '')) && !looksStation(r.name))
            .sort((x, y) => (/terminal|航廈|ターミナル/i.test(y.name) ? 1 : 0) - (/terminal|航廈|ターミナル/i.test(x.name) ? 1 : 0))[0];
          if (best) break;
        }
        const cur = t[k];
        if (!cur || cur.name !== a.name) continue;
        if (best) { cur.lat = best.lat; cur.lng = best.lng; if (best.address && !cur.address) cur.address = best.address; }
        cur.spot = true; // 查過就不再查（找不到也是）
        save({ silent: true }); renderAll();
      } finally { airFixing.delete(t.id + k); }
    }
  }
  /** 從內建機場資料庫找機場（不用網路、不花 Google 額度）：代號、中文名、英文名、城市都可以 */
  function searchAirports(q) {
    const T = window.TripTicket, AP = T && T.allAirports ? T.allAirports() : null;
    if (!AP) return [];
    const s = String(q || '').trim(); if (!s) return [];
    const up = s.toUpperCase(), low = s.toLowerCase().replace(/機場|机场|空港|airport/gi, '').trim();
    const out = [];
    for (const a of AP) {
      const zh = T.ZH[a.code] || '';
      let sc = 0;
      if (a.code === up) sc = 100;
      else if (low && zh && (zh.includes(low) || low.includes(zh))) sc = 60;
      else if (low && a.city && a.city.toLowerCase() === low) sc = 50;
      else if (low && (a.name.toLowerCase().includes(low) || (a.alias || '').toLowerCase().includes(low))) sc = 30;
      else if (low && a.city && a.city.toLowerCase().includes(low)) sc = 20;
      if (sc) out.push({ a, sc: sc + (a.big ? 5 : 0) });
    }
    if (!out.length) { const m = T.matchAirport(s); if (m.airport && m.score > 1) out.push({ a: m.airport, sc: 1 }); }
    return out.sort((x, y) => y.sc - x.sc).slice(0, 8).map((x) => x.a);
  }
  const aptLabel = (a) => (window.TripTicket.ZH[a.code] ? window.TripTicket.ZH[a.code] + '機場' : a.name);
  /** 去程抵達／回程出發機場與班機時間：只能從機場清單選 */
  function setAirportModal(k) {
    const t = trip();
    const cur = t[k], other = t[k === 'arrive' ? 'depart' : 'arrive'];
    const lab = k === 'arrive' ? '去程抵達機場' : '回程出發機場';
    let found = [], picked = null;
    const bad = cur && (looksStation(cur.name) || !AIR_RE.test(cur.name));
    openModal('<h3>' + lab + '</h3><p class="muted">' + (k === 'arrive' ? '落地 1 小時後開始第 1 天。' : '起飛前 2 小時到機場。') + '</p>' +
      (cur ? '<p>目前：<b>' + esc(cur.name) + '</b>' + (bad ? ' <b class="warn">（不是機場）</b>' : '') + '</p>' : '') +
      '<label class="lbl">' + (k === 'arrive' ? '落地時間' : '起飛時間') + '（可不填）</label><input type="time" id="aTime" step="300" value="' + esc(t[k + 'Time'] || '') + '">' +
      (other && !cur ? '<button class="btn block" data-mact="same" style="margin-top:10px">用同一個機場：' + esc(other.name) + '</button>' : '') +
      '<label class="lbl">機場</label><input id="aQ" autocomplete="off" placeholder="代號或城市，例：CTS、札幌"><div id="aRes" class="apt-res"></div>' +
      '<div class="row gap wrap" style="margin-top:12px"><button class="btn primary" data-mact="ok">儲存</button>' +
      (cur ? '<button class="btn danger" data-mact="clear">不設機場</button>' : '') + '<button class="btn" data-mact="close">取消</button></div>', {
      same: () => { setAirport(t, k, other); const tm = $('#aTime').value; t[k + 'Time'] = tm; closeModal(); save(); renderAll(); },
      ok: () => {
        const tm = /^\d{2}:\d{2}$/.test($('#aTime').value) ? $('#aTime').value : '';
        if (picked) setAirport(t, k, { name: aptLabel(picked), lat: picked.lat, lng: picked.lng, address: picked.name });
        else if (!cur || bad) { toast('從清單選一個機場'); return; }
        t[k + 'Time'] = tm;
        closeModal(); save(); renderAll();
        toast('已設定' + lab + '，可以重新「自動排行程」', 5000);
      },
      clear: () => { t[k] = null; t[k + 'Time'] = ''; closeModal(); save(); renderAll(); },
    });
    const q = $('#aQ'), box = $('#aRes');
    const show = () => {
      found = searchAirports(q.value);
      picked = found[0] || null;
      box.innerHTML = found.length ? found.map((a, i) => '<label class="result"><input type="radio" name="aPick" value="' + i + '"' + (i ? '' : ' checked') + '> <b>' + esc(aptLabel(a)) + '</b> <span class="muted">' + esc(a.code) + '</span><br><span class="muted small">' + esc(a.name + ' · ' + a.city + ', ' + a.country) + '</span></label>').join('')
        : q.value.trim() ? '<div class="empty sm">找不到機場，換個寫法（代號或英文城市名）</div>' : '';
    };
    box.addEventListener('change', (e) => { if (e.target.name === 'aPick') picked = found[+e.target.value] || null; });
    q.addEventListener('input', show);
    loadAirportDB().then(() => {
      if (cur && bad) q.value = cur.name.replace(/駅|車站|站|Station/gi, '').trim();
      else if (!cur && other) q.value = '';
      show();
    }).catch(() => { box.innerHTML = '<div class="empty sm">機場資料載入失敗，請確認網路後再試</div>'; });
  }

  /** d=0：預設住宿（每天）；d>0：第 d 天晚上的住宿 */
  function setBaseModal(d) {
    d = d || 0;
    const t = trip();
    const cur = d ? (t.dayBase || {})[d] : t.base;
    const known = hotels(t);
    const nights = Math.max(1, t.days - (t.depart ? 1 : 0));
    const nowH = d ? C.nightHotel(t, d) : null;
    // 連住：預設勾「這晚」以及後面目前住同一間的晚上
    const pre = new Set(d ? [d] : []);
    // 後面「明確設成同一間」的晚上一起勾（沒設的晚上本來就會沿用，不用勾）
    const db = t.dayBase || {};
    if (d && db[d]) for (let n = d + 1; n <= nights && db[n] && C.samePlace(db[n], db[d]); n++) pre.add(n);
    const nightChips = d ? '<label class="lbl">住哪幾晚</label><div class="night-chips">' +
      range(nights).map((n) => '<button class="chip' + (pre.has(n) ? ' on' : '') + '" data-mact="n' + n + '" style="--c:' + dc(n) + '">第 ' + n + ' 晚</button>').join('') + '</div>' : '';
    const acts0 = {};
    range(nights).forEach((n) => { acts0['n' + n] = () => { const b = document.querySelector('[data-mact="n' + n + '"]'); if (b) b.classList.toggle('on'); }; });
    const picked = () => d ? [...document.querySelectorAll('.night-chips .chip.on')].map((b) => +b.dataset.mact.slice(1)) : [0];
    openModal('<h3>' + (d ? '第 ' + d + ' 晚住哪' : '設定住宿') + '</h3><p class="muted">' +
      (d ? (nowH ? '目前：<b>' + esc(nowH.name) + '</b>' : '還沒設定') : '每天從這裡出發、回到這裡。') + '</p>' + nightChips +
      '<label class="lbl">換成</label><select id="hSel"><option value="">' + (d && nowH ? '— 維持「' + esc(nowH.name) + '」—' : '— 選擇住宿 —') + '</option>' +
        (known.length ? '<optgroup label="已設定的住宿">' + known.map((h, i) => '<option value="h' + i + '">' + esc(h.name) + '</option>').join('') + '</optgroup>' : '') +
        (t.places.length ? '<optgroup label="地點清單">' + t.places.slice().sort((a, b) => (C.isLodging(b) ? 1 : 0) - (C.isLodging(a) ? 1 : 0)).map((p) => '<option value="p' + p.id + '">' + esc(p.name) + '</option>').join('') + '</optgroup>' : '') + '</select>' +
      '<button class="linkbtn" data-mact="pick" style="margin-top:6px">' + I('map') + ' 或在地圖上點</button>' +
      '<div class="row gap" style="margin-top:12px">' + (cur ? '<button class="btn danger" data-mact="clear">' + (d ? '清除這晚' : '不設住宿') + '</button>' : '') + '<span class="grow"></span><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">使用</button></div>' +
      '', Object.assign(acts0, {
      ok: () => {
        const v = $('#hSel').value;
        const hi = v[0] === 'h' ? v.slice(1) : '';
        const id = v[0] === 'p' ? v.slice(1) : '';
        const ns = picked();
        let src = null;
        if (hi !== '') src = known[+hi];
        else if (id) src = t.places.find((x) => x.id === id);
        else if (d && nowH && ns.length) src = nowH; // 只改勾選的晚上：沿用目前這間
        if (!src) { toast('先選一間住宿'); return; }
        if (d && !ns.length) { toast('至少勾一晚'); return; }
        snapshot();
        if (id && hi === '') t.places = t.places.filter((x) => x !== src);
        ns.forEach((n) => setHotel(t, n, src));
        closeModal(); save(); renderAll();
        toast(d ? '第 ' + ns.join('、') + ' 晚住「' + src.name + '」' : '已設定住宿', 4000, undoAct);
      },
      pick: () => { closeModal(); setPick(d ? 'base:' + d : 'base'); },
      clear: () => { if (d) delete t.dayBase[d]; else t.base = null; closeModal(); save(); renderAll(); },
    }));
  }

  /* ---------- 分享 / 匯出 ---------- */
  async function compress(str) {
    const bytes = new TextEncoder().encode(str);
    if (window.CompressionStream) {
      const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return 'z' + C.b64urlEncode(new Uint8Array(await new Response(cs).arrayBuffer()));
    }
    return 'j' + C.b64urlEncode(bytes);
  }
  async function decompress(s) {
    const kind = s[0], bytes = C.b64urlDecode(s.slice(1));
    if (kind === 'z') {
      const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const buf = await new Response(ds).arrayBuffer();
      if (buf.byteLength > 5 * 1024 * 1024) throw new Error('too big');
      return new TextDecoder().decode(buf);
    }
    return new TextDecoder().decode(bytes);
  }
  const baseUrl = () => location.origin + location.pathname;

  async function shareModal() {
    const t = trip();
    const link = baseUrl() + '#t=' + (await compress(JSON.stringify(C.packTrip(t))));
    const fb = settings().fbConfig;
    let syncPart;
    if (!fb) syncPart = '<p class="muted small">想讓同行的人一起即時編輯？到「設定」貼上 Firebase 設定（README 有教學）。</p>';
    else if (t.acct) syncPart = '';
    else if (!t.synced) syncPart = '<button class="btn block" data-mact="enableSync">' + I('cloud') + ' 開啟這趟旅程的即時同步</button>';
    else {
      const join = baseUrl() + '?join=' + t.id + '#fb=' + C.b64urlEncode(new TextEncoder().encode(JSON.stringify(fb)));
      syncPart = '<label class="lbl">共同編輯連結（拿到的人修改也會同步給你）</label><div class="row gap"><input readonly value="' + esc(join) + '" class="grow" id="joinLink"><button class="btn sm" data-mact="copyJoin">複製</button></div>' +
        '<button class="btn sm ghost" data-mact="disableSync">停止同步（保留本機資料）</button> <button class="btn sm" data-mact="pair">' + I('cloud') + ' 配對其他裝置（QR code）</button>';
    }
    openModal('<h3>分享與備份</h3>' +
      '<label class="lbl">行程快照連結（對方點開即可匯入一份副本）</label>' +
      '<div class="row gap"><input readonly value="' + esc(link) + '" class="grow" id="shareLink"><button class="btn sm" data-mact="copy">複製</button>' + (navigator.share ? '<button class="btn sm" data-mact="native">分享…</button>' : '') + '</div>' +
      '<div class="muted small">連結長度 ' + link.length + ' 字元' + (link.length > 8000 ? '（很長，部分通訊軟體可能截斷，建議改用備份檔）' : '') + '</div>' +
      '<hr>' + acctSharePart(t) + (syncPart ? syncPart + '<hr>' : '') +
      '<label class="lbl">文字行程與行事曆</label><div class="row gap wrap"><button class="btn" data-mact="text">' + I('text') + ' 文字行程（貼 LINE）</button><button class="btn" data-mact="ics">' + I('today') + ' 加入行事曆（.ics）</button></div><hr>' +
      '<label class="lbl">備份檔 <span class="muted">' + (t.lastBackup ? '上次備份：' + new Date(t.lastBackup).toLocaleDateString('zh-TW') : '還沒備份過') + '</span></label><div class="row gap wrap"><button class="btn" data-mact="download">' + I('download') + ' 下載 .json 備份</button><button class="btn" data-mact="import">' + I('folder') + ' 匯入備份</button><button class="btn" data-mact="hist">' + I('undo') + ' 版本紀錄（' + ((histAll()[t.id] || []).length) + '）</button></div>' +
      '<div class="row end"><button class="btn" data-mact="close">關閉</button></div>', {
      copy: () => copyText(link),
      copyJoin: () => copyText($('#joinLink').value),
      native: () => navigator.share({ title: t.name, text: '旅遊行程：' + t.name, url: link }).catch(() => {}),
      download: () => {
        const blob = new Blob([JSON.stringify({ app: 'trip-map', version: VERSION, trip: t }, null, 1)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = (t.name.replace(/[\\/:*?"<>|]/g, '_') || 'trip') + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        t.lastBackup = Date.now(); save({ silent: true });
      },
      ics: () => exportICS(t),
      text: () => {
        const txt = tripText(t);
        openModal('<h3>文字行程</h3><textarea class="textout" readonly id="txtOut">' + esc(txt) + '</textarea><div class="row gap end">' + (navigator.share ? '<button class="btn" data-mact="native">分享…</button>' : '') + '<button class="btn" data-mact="close">關閉</button><button class="btn primary" data-mact="copy">複製</button></div>', {
          copy: () => copyText(txt), native: () => navigator.share({ title: t.name, text: txt }).catch(() => {}),
        });
      },
      import: () => { closeModal(); $('#fileInput').click(); },
      hist: () => histModal(),
      enableSync: async () => {
        try { await SY.init(fb); t.synced = true; if (typeof t.syncBase !== 'number') t.syncBase = -1; watchTrip(t); save({ silent: true }); updateBadge(); shareModal(); toast('已開啟同步'); } // syncBase -1：雲端已有不同內容時不蓋掉，另存副本
        catch (e) { modalMsg('同步失敗', esc(e.message) + '<br>請檢查 Firebase 設定與 README 的安全規則步驟。'); }
      },
      disableSync: () => { t.synced = false; SY.stop(t.id); save({ silent: true }); updateBadge(); shareModal(); },
      pair: () => { closeModal(); pairModal(); },
      ...acctShareActs(t),
    });
    acctPreload();
  }
  function tripText(t) {
    const lines = ['🗺️ ' + t.name + '（' + t.days + ' 天）'];
    if (t.arrive) lines.push('🛬 抵達：' + t.arrive.name + (t.arriveTime ? ' ' + t.arriveTime : ''));
    if (t.depart) lines.push('🛫 回程：' + t.depart.name + (t.departTime ? ' ' + t.departTime : ''));
    if (t.base) lines.push('🏨 住宿：' + t.base.name);
    Object.entries(t.dayBase || {}).forEach(([d, h]) => lines.push('🏨 Day ' + d + ' 晚上住：' + h.name));
    for (let d = 1; d <= t.days; d++) {
      const stops = C.dayStops(t, d);
      if (!stops.length) continue;
      const infos = dayLegs(t, d).map(([a, b]) => legInfo(t, a, b));
      const e0 = C.dayEnds(t, d), hb = !!e0.start, he = !!e0.end;
      const tl = C.timeline(C.dayStartTime(t, d), infos.map((x) => x.res.duration), stops.map(stayOf), hb, he, stops.map(fixOf));
      lines.push('', '【Day ' + d + (dayDate(t, d) ? ' ' + dayDate(t, d) : '') + '】');
      let li = 0;
      const legTxt = (x) => '   ↓ ' + C.MODES[x.mode].icon + ' ' + (x.res.estimated ? '約' : '') + C.fmtDur(x.res.duration) + '（' + C.fmtDist(x.res.distance) + '）' + ((t.legNotes || {})[x.key] ? ' ' + t.legNotes[x.key] : '');
      if (hb) { lines.push(C.hm(C.toMin(C.dayStartTime(t, d))) + (e0.start.cat === 'airport' ? ' 從機場出發（' : ' 從住宿出發（') + e0.start.name + '）'); lines.push(legTxt(infos[li++])); }
      stops.forEach((p, i) => {
        lines.push(C.hm(tl.stops[i].arrive) + ' ' + C.CATS[p.cat].emoji + ' ' + p.name + (p.note ? '（' + p.note.replace(/\s+/g, ' ').slice(0, 60) + '）' : ''));
        lines.push('   ' + C.gmapsPlaceUrl(p));
        if (i < stops.length - 1 || he) lines.push(legTxt(infos[li++]));
      });
      if (he) lines.push(C.hm(tl.end) + (e0.end.cat === 'airport' ? ' 抵達機場 ' + e0.end.name : e0.start && e0.start !== e0.end ? ' 入住 ' + e0.end.name : ' 回到住宿'));
    }
    return lines.join('\n');
  }
  function copyText(s) {
    (navigator.clipboard ? navigator.clipboard.writeText(s) : Promise.reject()).then(() => toast('已複製'), () => {
      const i = document.createElement('textarea'); i.value = s; document.body.appendChild(i); i.select();
      try { document.execCommand('copy'); toast('已複製'); } catch (e) { toast('請手動長按複製'); }
      i.remove();
    });
  }

  /* ---------- 同步 ---------- */
  // 主題配色是各台自己的設定：推上雲端的版本一律用預設主題
  const cloudCopy = (t) => { const c = Object.assign({}, t, { theme: 'auto' }); SYNC_FLAGS.forEach((k) => delete c[k]); return c; };
  function watchTrip(t) {
    SY.watch(t.id, (remote, updatedAt, meta) => {
      const local = S.data.trips.find((x) => x.id === t.id);
      if (!local || !local.synced) return;
      reconcile(local, remote, updatedAt, !!(meta && meta.fromCache));
    }, () => setBadge('同步中斷', 'warn'));
  }
  function setBadge(text, cls) { const b = $('#syncBadge'); b.hidden = false; b.textContent = text; b.className = 'badge ' + cls; }
  function updateBadge() { const t = trip(); if (t.acct) { if (A.user) setBadge(A.invites.length ? '已備份 · 邀請 ' + A.invites.length : '已備份', 'ok'); else setBadge('未登入', 'warn'); return; } if (A.user && A.invites.length) { setBadge('邀請 ' + A.invites.length, 'ok'); return; } if (t.synced) setBadge(SY.connected ? (A.user ? '連結同步' : '已同步') : '連線中…', 'ok'); /* 登入時標明這趟走連結、不在帳號裡 */ else $('#syncBadge').hidden = true; }
  async function startSync() {
    const fb = settings().fbConfig;
    const synced = S.data.trips.filter((t) => t.synced);
    if (!fb || !synced.length) return;
    try { await SY.init(fb); synced.forEach(watchTrip); updateBadge(); } catch (e) { setBadge('同步離線', 'warn'); }
  }

  /* ---------- 同步保護：任何情況都不能沒提示就蓋掉別人的修改 ----------
   * 不靠時間判斷誰比較新（每台時鐘不同、兩台也可能算出同一個時間）。每次推送都帶一個唯一版本碼 rev（放在行程 JSON 裡），
   * 每趟在本機記：syncBase＋syncRev＝這台內容是根據雲端哪一版改來的；syncVia＝那一版在哪個雲端（連結／帳號）；
   *              syncSent＝這份內容推出去過的版本（時間＋版本碼）（回音比結果先到、推完就關掉 App 時用來認得自己）。
   * - 推送用交易：雲端還是「這份內容自己的基準」那一版才寫入，所以分頁之間交換內容也不會蓋掉別人。
   * - 雲端換成別的版本：這台沒改過就換成雲端的；兩邊改到不同地方就合成一份（autoMerge）；
   *   改到同一處、或分不出誰改了哪裡，就兩份都留（這台的另存衝突副本）。
   * - 打開後還沒收到伺服器確認的版本之前，不推。 */
  const G = { seen: new Set(), timer: {}, inflight: {}, hold: {}, past: {}, gen: {}, later: {}, tab: {}, work: {}, fail: {}, born: {}, mode: {}, disk: {}, bury: {}, tabAt: {}, redo: [], ime: false, redraw: false, raw: null, base: { settings: {}, flags: {} } };
  const modeOf = (t) => (t.acct ? 'acct' : t.synced ? 'link' : t.localOnly ? 'only' : '');
  /** 有人正在編輯這趟（視窗開著、拖曳中、在地圖選點、批次查地點）：別處來的內容先放著，結束後再合併。
   *  不然視窗裡的舊內容按儲存會蓋掉對方剛改的，或改到已經被換掉的物件而遺失 */
  const busy = (t) => !!G.work[t.id] || (t.id === S.data.current && ((!$('#modal').hidden && !modalSticky) || !!S.ui.dragging || !!S.ui.pick));
  /** 注音等輸入法正在選字：這時重畫會打斷輸入 */
  const composing = () => G.ime && !!document.activeElement && $('#tabBody').contains(document.activeElement);
  /** 別處來的更新要重畫：打到一半的字、游標、捲動位置都留著 */
  function renderExt() {
    if (composing()) { G.redraw = true; return; }
    G.redraw = false;
    const body = $('#tabBody'), st = body.scrollTop, act = document.activeElement;
    const list = () => { const n = {}; return [...body.querySelectorAll('input, textarea, select')].map((el) => { const k = el.tagName + '|' + (el.id || JSON.stringify(el.dataset) + el.name + (/^(checkbox|radio)$/.test(el.type) ? '|' + el.value + (el.closest('[id]') || {}).id : '')); n[k] = (n[k] || 0) + 1; return [k + '|' + n[k], el]; }); };
    const isDirty = (el) => (el.type === 'checkbox' || el.type === 'radio' ? el.checked !== el.defaultChecked : el.tagName === 'SELECT' ? [...el.options].some((o) => o.selected !== o.defaultSelected) : el.value !== el.defaultValue);
    const old = list().filter(([, el]) => el.type !== 'file' && (el === act || isDirty(el))).map(([k, el]) => {
      let sel = null; try { sel = [el.selectionStart, el.selectionEnd]; } catch (e) { /* 日期等欄位沒有游標 */ }
      return { k, value: el.value, checked: el.checked, dirty: isDirty(el), focus: el === act, sel };
    });
    renderAll();
    body.scrollTop = st;
    const now = new Map(list());
    old.forEach((o) => {
      const el = now.get(o.k); if (!el) return;
      if (o.dirty) { if (el.type === 'checkbox' || el.type === 'radio') el.checked = o.checked; else if (el.tagName !== 'SELECT' || [...el.options].some((x) => x.value === o.value)) el.value = o.value; }
      if (!o.focus) return;
      el.focus({ preventScroll: true });
      if (o.sel && o.sel[0] != null) try { el.setSelectionRange(o.sel[0], o.sel[1]); } catch (e) { /* 同上 */ }
      if (o.dirty && el.tagName !== 'SELECT') { // 還原的字離開欄位時瀏覽器不會發 change，要補，才會照平常那樣存起來
        let sent = false; el.addEventListener('change', () => { sent = true; }, { once: true });
        el.addEventListener('blur', () => { if (!sent && el.isConnected) el.dispatchEvent(new Event('change', { bubbles: true })); }, { once: true });
      }
    });
  }
  const kindOf = (t) => (t.acct ? 'acct' : t.synced ? 'link' : '');
  const ver = (at, rev) => (at || 0) + '|' + (rev || '');
  const baseOf = (t) => (typeof t.syncBase === 'number' && (!t.syncVia || t.syncVia === kindOf(t)) ? t.syncBase : -1); // -1＝不知道根據哪一版
  const baseVer = (t) => ver(baseOf(t), t.syncRev);
  const dirty = (t) => (t.updatedAt || 0) !== baseOf(t);
  /** 版本碼；舊版 App 推的沒有，用內容算一個 */
  const revOf = (remote) => (remote ? (typeof remote.rev === 'string' && remote.rev) || '~' + hash(canon(remote)) : '');
  const hash = (str) => [2166136261, 3339675911].map((seed) => { let x = seed; for (let i = 0; i < str.length; i++) x = Math.imul(x ^ str.charCodeAt(i), 16777619) >>> 0; return x.toString(36).padStart(7, '0'); }).join('');
  const didSend = (t, v) => (t.syncSent || []).includes(v); // v＝時間＋版本碼，兩個都要對
  /** 上次跟雲端一致的內容（每趟一份，只存這台）：兩邊都改過時拿來比誰改了哪裡。存不下或對不上版本就不自動合併。
   *  v＝哪一版、j＝內容、w＝送出去過但還沒確認寫進雲端的項目 */
  const LAST_KEY = 'tripmap.last', LAST = {};
  const lastEntry = (t) => { // 另一個分頁記的也算
    const v = baseVer(t), hit = [LAST[t.id], (LS.get(LAST_KEY, null) || {})[t.id]].filter((x) => x && x.v === v);
    return hit.length && baseOf(t) > 0 ? { v, j: hit[0].j, w: [...new Set(hit.flatMap((x) => x.w || []))] } : null;
  };
  function putLast(t, e) {
    LAST[t.id] = e;
    const all = LS.get(LAST_KEY, null) || {}, o = {};
    Object.keys(all).forEach((id) => { if (S.data.trips.some((x) => x.id === id && kindOf(x))) o[id] = all[id]; });
    o[t.id] = e;
    if (!LS.set(LAST_KEY, o)) try { localStorage.removeItem(LAST_KEY); } catch (x) { /* 留著舊的會對不上版本，不會被拿來用 */ }
  }
  function keepLast(t, doc) {
    try {
      if (lastEntry(t) || (t.syncSent || []).some((v) => parseInt(v, 10) > baseOf(t))) return; // 已經送過東西出去、卻沒記到送了什麼：等下一版
      const d = Object.assign({}, doc); ['prevPlan', 'rev', 'fresh'].forEach((k) => delete d[k]);
      const slim = (p) => { const q = Object.assign({}, p); ['photo', 'photoTry', 'hoursWeek', 'spot'].forEach((k) => delete q[k]); return q; };
      d.places = (d.places || []).map(slim);
      putLast(t, { v: baseVer(t), j: JSON.stringify(d), w: [] });
    } catch (e) { /* 沒記到就照舊另存副本 */ }
  }
  /** 推送前：記下這次送了哪些項目。回傳接續的線（見 autoMerge） */
  function noteSend(t, body) {
    try {
      const e = lastEntry(t); if (!e) return C.uid();
      const last = JSON.parse(e.j), w = [...new Set(e.w.concat(C.partsDiff(C.tripParts(last), C.tripParts(body))))];
      if (w.length !== e.w.length) putLast(t, { v: e.v, j: e.j, w });
      return last.line || C.uid();
    } catch (x) { delete LAST[t.id]; return C.uid(); }
  }
  /** 兩邊改到不同地方 → 合成一份、接在雲端那版後面再推。做不到就回傳 false（照舊兩份都留） */
  function autoMerge(t, remote, R) {
    if (!remote.rev || !dirty(t)) return false;
    // line：新版 App 接著改時一直沿用同一個代碼。中間有舊版 App 或「第一次上傳」整份蓋過，代碼就會換掉或不見，
    // 那時分不出少掉的東西是誰刪的，不合併
    let m = null;
    try {
      const e = lastEntry(t), last = e && JSON.parse(e.j); if (!last || !last.line || last.line !== remote.line) return false;
      m = C.mergeTrips(last, t, remote, e.w).trip;
    } catch (e) { return false; }
    if (!m) return false;
    const was = t.updatedAt || 0, trail = t.syncTrail || [], same = sameTrip(m, remote);
    histAdd(t, '合併同行者的修改前', true);
    cancelPush(t);
    putContent(t, m, Object.assign(keepFlags(t), { theme: t.theme || 'auto', updatedAt: same ? R : Math.max(Date.now(), R + 1, was + 1) }));
    delete t.syncSent; setBase(t, R, revOf(remote), remote); t.syncTrail = [was, R].concat(trail).slice(0, TRAIL_MAX); G.gen[t.id] = (G.gen[t.id] || 0) + 1;
    if (t.acct) A.remoteAt[t.id] = R;
    save({ silent: true, fromRemote: true });
    if (t.id === S.data.current) { renderExt(); toast('已合併：同行者改的和這台改的都留著', 5000); } else renderTripSelect();
    pushSoon(t); return true;
  }
  /** doc＝雲端那一版的內容（有的話順便記下來，之後自動合併用） */
  function setBase(t, at, rev, doc) {
    if (baseOf(t) >= 0 && baseVer(t) !== ver(at, rev)) (G.past[t.id] = G.past[t.id] || {})[baseVer(t)] = Date.now();
    t.syncBase = at || 0; t.syncRev = rev || ''; t.syncVia = kindOf(t);
    if (doc) keepLast(t, doc);
  }
  const keepFlags = (t) => { const o = {}; SYNC_FLAGS.concat('lastBackup').forEach((k) => { if (t[k] !== undefined) o[k] = t[k]; }); return o; };
  /** 換掉內容但保留同一個物件（排隊中的推送、監聽都認物件） */
  function putContent(t, s, flags) {
    const id = t.id;
    Object.keys(t).forEach((k) => delete t[k]);
    Object.assign(t, s); SYNC_FLAGS.forEach((k) => delete t[k]); Object.assign(t, flags, { id });
  }
  const cancelPush = (t) => { clearTimeout(G.timer[t.id]); delete G.timer[t.id]; };
  const pushBadge = (t, kind, ok) => { if (t.id === S.data.current) setBadge(kind === 'acct' ? (ok ? '已備份' : '未備份') : (ok ? '已同步' : '未同步'), ok ? 'ok' : 'warn'); };
  function pushSoon(t) {
    if (!kindOf(t) || !G.seen.has(t.id) || !dirty(t) || G.timer[t.id]) return; // 已排隊：到時推的是當下最新內容
    G.timer[t.id] = setTimeout(() => pushNow(t), 1200);
  }
  async function pushNow(t) {
    const id = t.id; delete G.timer[id];
    writeStore(); // 先把另一個分頁剛存的併進來，推的才是最新的
    const kind = kindOf(t);
    if (!kind || !S.data.trips.includes(t) || (kind === 'acct' && !A.user) || !dirty(t)) return;
    if (G.inflight[id]) return; // 一次只推一個，推完會再看一次
    const at = t.updatedAt || 0, rev = C.uid(), base = baseOf(t), baseRev = t.syncRev || '';
    const isBase = (remote) => (baseRev ? revOf(remote) === baseRev : !remote.rev);
    t.syncSent = [ver(at, rev)].concat(t.syncSent || []).slice(0, 5);
    writeStore(); // 先記下版本碼再推：推完馬上關掉、或回音先到別的分頁，也認得是自己的
    const body = JSON.parse(JSON.stringify(Object.assign(cloudCopy(t), { rev }))); // 整份複製：推送途中再改，不能混進這一版
    body.line = noteSend(t, body);
    G.inflight[id] = rev; let again = false;
    try {
      const r = await within(kind === 'link' ? SY.init(settings().fbConfig).then(() => SY.pushIf(body, base, isBase)) : TA().pushIf(body, base, isBase));
      delete G.inflight[id]; delete G.fail[id];
      if (r.ok) {
        if (didSend(t, ver(at, rev))) { setBase(t, at, rev, body); if (kind === 'acct') A.remoteAt[id] = at; } // 途中內容被換掉的話，基準跟著新內容走
        save({ silent: true, localOnly: true }); pushBadge(t, kind, true); again = true;
      } else reconcile(t, r.remote, r.updatedAt, false, true); // 雲端已經是別的版本：照規則處理
    } catch (e) {
      delete G.inflight[id]; pushBadge(t, kind, false);
      const n = (G.fail[id] = (G.fail[id] || 0) + 1); // 失敗自動再試（間隔拉長，最多 6 次；之後等下次修改、上線或重開）
      if (n <= 6) setTimeout(() => { if (S.data.trips.includes(t)) pushSoon(t); }, Math.min(60000, 1500 * 2 ** n));
    }
    const h = G.hold[id]; delete G.hold[id];
    if (h) reconcile(t, h[0], h[1], false);
    if (again) pushSoon(t);
  }
  const within = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('連線逾時')), 30000))]);
  /** 收到雲端的版本。remote＝行程物件（null＝雲端沒有）、R＝雲端 updatedAt；sure＝交易剛讀到的，一定是現況 */
  function reconcile(t, remote, R, fromCache, sure) {
    R = R || 0;
    if (remote ? typeof remote !== 'object' : R) { pushBadge(t, kindOf(t), false); return; } // 雲端那份讀不出來：不動它
    if (fromCache) { if (remote && !busy(t) && !dirty(t) && R > (t.updatedAt || 0)) applyRemote(t, remote, R); return; }
    if (G.inflight[t.id] && !sure) { G.hold[t.id] = [remote, R]; return; } // 正在推：等結果出來再一起看，才分得清是不是自己的回音
    G.seen.add(t.id);
    if (!remote) { delete G.later[t.id]; setBase(t, 0, ''); pushSoon(t); return; } // 雲端沒有這趟：補上去（交易會確認真的沒有）
    const rev = revOf(remote), v = ver(R, rev), base = baseOf(t);
    const old = (G.past[t.id] || {})[v];
    if (!sure && old && v !== baseVer(t) && Date.now() - old < 15000) return; // 剛被取代的那一版，快照遲到而已
    if (!sure && v !== baseVer(t) && !didSend(t, v) && Date.now() - (G.tabAt[t.id] || 0) < 15000) { recheck(t, remote, R); return; } // 基準剛從另一個分頁接過來：這可能是遲到的舊快照，問伺服器現況
    delete G.later[t.id];
    if (base >= 0 && base === R && (t.syncRev ? t.syncRev === rev : !remote.rev && (dirty(t) || sameTrip(t, remote)))) { // 雲端還是我根據的那一版
      if (!t.syncRev && !dirty(t)) t.syncRev = rev;
      if (t.syncRev === rev) keepLast(t, remote);
      pushSoon(t); return;
    }
    if (didSend(t, v)) { setBase(t, R, rev, remote); save({ silent: true, localOnly: true }); pushSoon(t); return; } // 自己推的那一版
    if (sameTrip(t, remote)) {
      cancelPush(t); if (t.updatedAt !== R) t.syncTrail = [t.updatedAt || 0].concat(t.syncTrail || []).slice(0, TRAIL_MAX);
      t.updatedAt = R; setBase(t, R, rev, remote); save({ silent: true, localOnly: true }); return;
    }
    if (busy(t)) { G.later[t.id] = [remote, R, baseVer(t)]; return; }
    const oldApp = !remote.rev && t.syncRev && t.syncRev[0] !== '~';
    const over = remote.fresh && t.syncRev; // 別台「第一次上傳」蓋過我已經在雲端的那份（兩台同時上傳）：不是接著我的改
    if (!over && autoMerge(t, remote, R)) return;
    if (dirty(t) || R <= base || over) { addCopy(t); histAdd(t, '衝突時這台的版本'); }
    applyRemote(t, remote, R);
    if (oldApp && t.id === S.data.current) toast('同行者的 App 是舊版，請他更新，才不會蓋掉你的修改', 8000);
  }
  /** 向伺服器讀一次現況再處理；讀不到就用手上這份 */
  async function recheck(t, remote, R, n) {
    const kind = kindOf(t), was = baseVer(t) + '/' + t.updatedAt; let sure = false;
    try {
      const d = await within(kind === 'link' ? SY.init(settings().fbConfig).then(() => SY.fetchOnce(t.id)) : TA().fetchOne(t.id));
      const r = kind === 'link' ? d : JSON.parse(d.data);
      if (r && typeof r === 'object') { remote = r; R = (kind === 'link' ? r.updatedAt : d.updatedAt) || 0; sure = true; }
    } catch (e) { /* 離線或沒權限 */ }
    if (!kind || !S.data.trips.includes(t) || kindOf(t) !== kind) return; // 讀的途中停止同步或刪掉了
    if (sure && baseVer(t) + '/' + t.updatedAt !== was && (n || 0) < 3) return recheck(t, remote, R, (n || 0) + 1); // 讀的途中這台又變了：讀到的可能已經舊了
    if (!sure) delete G.tabAt[t.id];
    reconcile(t, remote, R, false, sure && !G.inflight[t.id]);
  }
  /** 編輯結束：把剛才先放著的內容合併進來 */
  function settle() {
    let ch = false;
    for (const id of Object.keys(G.bury)) { // 編輯途中被別的分頁刪掉
      const t = S.data.trips.find((x) => x.id === id); if (t && busy(t)) continue;
      const { del, at } = G.bury[id]; delete G.bury[id]; if (!t) continue;
      tomb()[id] = del; ch = true;
      if (t.updatedAt !== at) { revive(id); toast('「' + t.name + '」在另一個分頁被刪除；這裡剛改過，所以先留著', 8000); } else dropTrip(t);
    }
    for (const id of Object.keys(G.tab)) {
      const t = S.data.trips.find((x) => x.id === id); if (t && busy(t)) continue;
      const it = G.tab[id].it; delete G.tab[id];
      if (t && mergeTab(t, it)) ch = true;
    }
    if (ch) { save({ silent: true, localOnly: true }); afterPull(); }
    for (const id of Object.keys(G.later)) {
      const t = S.data.trips.find((x) => x.id === id); if (t && busy(t)) continue;
      const [remote, R, bv] = G.later[id]; delete G.later[id];
      if (t && kindOf(t)) { if (baseVer(t) === bv) reconcile(t, remote, R, false, !G.inflight[id]); else recheck(t, remote, R); } // 期間基準已經往前走：手上這份可能舊了
    }
  }
  const settleSoon = () => setTimeout(settle, 0); // 等按鈕的處理（含存檔）跑完再合併
  function applyRemote(t, remote, R) {
    const s = C.sanitizeTrip(remote);
    histAdd(t, '收到同行者更新前', !didSend(t, baseVer(t))); // 這台自己推過的內容一定留一版（舊版 App 會整份蓋過去）
    cancelPush(t);
    putContent(t, s, Object.assign(keepFlags(t), { theme: t.theme || 'auto', updatedAt: R })); // 主題各台用自己的
    delete t.syncSent; setBase(t, R, revOf(remote), remote); t.syncTrail = []; G.gen[t.id] = (G.gen[t.id] || 0) + 1;
    if (t.acct) A.remoteAt[t.id] = R;
    save({ silent: true, fromRemote: true });
    if (t.id === S.data.current) { renderExt(); toast('同行者更新了行程'); } else renderTripSelect();
    showConflicts();
  }
  /** 內容的標準寫法：只拿掉各台自己查的、各台自己選的，其他欄位（含以後新增的）全部要比 */
  function canon(x) {
    const t = C.sanitizeTrip(JSON.parse(JSON.stringify(x)));
    ['id', 'updatedAt', 'theme', 'lastBackup', 'prevPlan'].forEach((k) => delete t[k]);
    const pl = (p) => { if (!p) return null; const q = Object.assign({}, p); ['photo', 'photoTry', 'hoursWeek', 'spot'].forEach((k) => delete q[k]); return q; };
    const air = (p) => (p ? { name: p.name, note: p.note } : null); // 機場只能從清單選，座標與地址是各台自動校正的
    t.places = t.places.map(pl).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    t.base = pl(t.base); t.arrive = air(t.arrive); t.depart = air(t.depart);
    Object.keys(t.dayBase || {}).forEach((k) => { t.dayBase[k] = pl(t.dayBase[k]); });
    const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { o[k] = sorted(v[k]); return o; }, {}) : v);
    return JSON.stringify(sorted(t));
  }
  const sameTrip = (a, b) => canon(a) === canon(b);
  /** 把這台的內容另存成衝突副本（只在這台）。代碼由內容算出來：兩個分頁各自處理同一個衝突時不會多一份 */
  function addCopy(t) {
    const id = 'cf' + hash(t.id + '|' + t.updatedAt + '|' + canon(t));
    if (!S.data.trips.some((x) => x.id === id)) {
      const d = new Date(t.updatedAt || Date.now()), p2 = (n) => String(n).padStart(2, '0');
      const copy = C.sanitizeTrip(JSON.parse(JSON.stringify(cloudCopy(t))));
      copy.id = id; copy.localOnly = true; copy.conflictOf = t.id; copy.theme = t.theme || 'auto'; copy.updatedAt = t.updatedAt;
      copy.name = t.name.replace(/（衝突副本 [^）]*）$/, '').slice(0, 70) + '（衝突副本 ' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + '）';
      S.data.trips.push(copy); revive(id);
    }
    const q = (S.data.flags.conflicts = S.data.flags.conflicts || []);
    if (!q.includes(id)) q.push(id);
  }
  /** 衝突提醒：要按了才關；正在用別的視窗就等它關掉，沒按過就關 App 也會再提醒 */
  function showConflicts() {
    const q = (S.data.flags.conflicts || []).filter((id) => S.data.trips.some((t) => t.id === id));
    if (!q.length || !$('#modal').hidden) return;
    const copy = S.data.trips.find((t) => t.id === q[0]), org = S.data.trips.find((t) => t.id === copy.conflictOf);
    const done = () => { S.data.flags.conflicts = (S.data.flags.conflicts || []).filter((id) => id !== copy.id); save({ silent: true, localOnly: true }); closeModal(); };
    openModal('<h3>行程有衝突</h3><p>「' + esc(org ? org.name : copy.name) + '」同時在別處也改過，兩份都留著。</p><p>這台改的另存成：<br><b>' + esc(copy.name) + '</b></p><p class="muted small">副本只在這台，不會同步。</p>' +
      '<div class="row gap end"><button class="btn" data-mact="see">看副本</button><button class="btn primary" data-mact="ok">知道了</button></div>', {
      ok: done, see: () => { done(); S.data.current = copy.id; save({ silent: true, localOnly: true }); renderAll(true); },
    }, true);
  }
  function copyBar() {
    const t = trip(); if (!t.conflictOf || kindOf(t)) return '';
    return '<div class="banner copybar">' + I('warn') + '<span>衝突副本，只在這台，不會同步</span>' + (S.data.trips.some((x) => x.id === t.conflictOf) ? '<button data-act="goMain">看正本</button>' : '') + '</div>';
  }
  /** 同步方式：最後切換的為準（跟內容分開看，不然舊分頁一存檔就把同步關掉或打開）。回傳有沒有不同 */
  function mergeMode(cur, it) {
    if (modeOf(cur) === modeOf(it)) return false;
    const d = (it.modeAt || 0) - (cur.modeAt || 0) || (it.updatedAt || 0) - (cur.updatedAt || 0);
    const itWins = d ? d > 0 : modeOf(it) > modeOf(cur); // 完全分不出先後也要兩邊算出同一個答案，才不會互相改來改去
    const src = itWins ? it : cur, dst = itWins ? cur : it;
    if (!dst.syncVia && kindOf(dst)) dst.syncVia = kindOf(dst); // 換了雲端，原本的基準就不算數
    MODE_KEYS.forEach((k) => { if (src[k] === undefined) delete dst[k]; else dst[k] = src[k]; });
    if (itWins) {
      G.mode[cur.id] = modeOf(cur); cancelPush(cur); G.seen.delete(cur.id);
      if (cur.synced && !cur.acct) watchSoon(cur); else SY.stop(cur.id);
      if (cur.acct) setTimeout(acctRefetch, 0);
    }
    return true;
  }
  const MODE_KEYS = ['synced', 'acct', 'localOnly', 'modeAt'], BASE_KEYS = ['syncBase', 'syncRev', 'syncVia', 'syncSent'];
  /** 另一個分頁存了資料（it）→ 併進這個分頁的 cur。回傳要不要再存一次 */
  function mergeTab(cur, it) {
    const before = baseVer(cur), known = baseOf(cur) >= 0;
    let ch = mergeMode(cur, it);
    if (mergeBody(cur, it)) ch = true;
    if (baseVer(cur) !== before) { G.tabAt[cur.id] = Date.now(); if (known) (G.past[cur.id] = G.past[cur.id] || {})[before] = Date.now(); }
    return ch;
  }
  function mergeBody(cur, it) {
    const a = cur.updatedAt || 0, b = it.updatedAt || 0, from = (x, at) => (x.syncTrail || []).includes(at), kind = kindOf(cur);
    let fwd = from(it, a), back = from(cur, b);
    if (fwd && back) { fwd = b > a; back = a > b; }
    const baseFlags = (x) => { const o = {}; ['syncBase', 'syncRev', 'syncVia'].forEach((k) => { if (x[k] !== undefined) o[k] = x[k]; }); return o; };
    const take = (flags) => {
      if (!fwd && (!kind || dirty(cur))) histAdd(cur, '另一個分頁更新前', true);
      cancelPush(cur); putContent(cur, it, Object.assign(keepFlags(it), flags)); G.gen[cur.id] = (G.gen[cur.id] || 0) + 1; G.disk[cur.id] = cur.updatedAt;
      return true;
    };
    const keep = () => a !== b; // 留這個分頁的：儲存裡那份不一樣就再寫一次
    const sameLine = a === b || fwd || back, sameBase = baseVer(it) === baseVer(cur) || (baseOf(it) > baseOf(cur) ? didSend(cur, baseVer(it)) : didSend(it, baseVer(cur))); // 只有基準比較新的那一版是對方推的，才算接著改
    if (sameLine || sameBase || !kind) {
      const flags = baseFlags(baseOf(it) > baseOf(cur) ? it : cur); // 同一條線上，基準走得比較前面的為準
      const sent = [...new Set((it.syncSent || []).concat(cur.syncSent || []))].slice(0, 5); if (sent.length) flags.syncSent = sent;
      let useIt = fwd || (!back && b > a), ch = false;
      if (!sameLine) { // 兩個分頁各改各的
        if (kind && dirty(cur) !== dirty(it)) useIt = dirty(it); // 只有一邊改過
        else if (cur.syncTrail && it.syncTrail && (!kind || dirty(cur)) && !sameTrip(cur, it)) { addCopy(useIt ? cur : it); ch = true; }
      }
      if (useIt) return take(flags);
      Object.assign(cur, flags); return ch || keep();
    }
    // 根據雲端不同的版本：基準較舊的那份改過就另存副本，留基準較新的
    const d = baseOf(it) - baseOf(cur);
    if (d ? d < 0 : baseVer(it) < baseVer(cur)) { if (dirty(it) && !sameTrip(it, cur)) addCopy(it); return true; }
    if (dirty(cur) && !sameTrip(it, cur)) addCopy(cur);
    return take();
  }
  const watchSoon = (t) => { const fb = settings().fbConfig; if (fb) SY.init(fb).then(() => { if (t.synced && !t.acct) watchTrip(t); }).catch(() => {}); };

  /* ---------- 多個分頁共用一份儲存：寫入前先讀回來合併 ---------- */
  const keyBase = () => ['settings', 'flags'].forEach((w) => { G.base[w] = {}; Object.keys(S.data[w]).forEach((k) => { G.base[w][k] = JSON.stringify(S.data[w][k]); }); });
  /** 記下同步方式什麼時候換的 */
  function stampModes() { S.data.trips.forEach((t) => { const m = modeOf(t); if (G.mode[t.id] !== undefined && G.mode[t.id] !== m) t.modeAt = Math.max(Date.now(), (t.modeAt || 0) + 1); G.mode[t.id] = m; }); }
  /** 刪除紀錄 flags.deleted：正＝刪除時間、負＝又加回來的時間。不記的話，開著的另一個分頁會把刪掉的旅程存回來 */
  const tomb = () => (S.data.flags.deleted = S.data.flags.deleted || {});
  // 時間只會往前：行程時間可能比這台時鐘快（對方時鐘快），刪除時間也要比它晚才算數
  const bury = (ts) => ts.forEach((t) => { tomb()[t.id] = Math.max(Date.now(), t.updatedAt || 0, Math.abs(tomb()[t.id] || 0) + 1); delete G.disk[t.id]; });
  function revive(id) { if (tomb()[id] > 0) tomb()[id] = -Math.max(Date.now(), tomb()[id] + 1); }
  /** 把一趟從這個分頁的清單拿掉（刪除紀錄已經有了） */
  function dropTrip(t) {
    cancelPush(t); SY.stop(t.id); delete G.disk[t.id]; S.data.trips = S.data.trips.filter((x) => x !== t);
    if (!S.data.trips.length) S.data.trips.push(C.newTrip('我的旅程'));
    if (!trip()) S.data.current = S.data.trips[0].id;
  }
  /** 把儲存裡（別的分頁寫的）內容併進來。回傳有沒有變 */
  function pullTabs(raw) {
    if (!raw || raw === G.raw) return false;
    let inc; try { inc = JSON.parse(raw); } catch (e) { return false; }
    if (!inc || !Array.isArray(inc.trips)) return false;
    G.raw = raw; let ch = false;
    // 設定與旗標逐項看：這個分頁沒動過、別的分頁改了的，用別的分頁的
    for (const w of ['settings', 'flags']) {
      for (const k of Object.keys(inc[w] || {})) {
        if (w === 'flags' && k === 'deleted') continue;
        const theirs = JSON.stringify(inc[w][k]), was = G.base[w][k];
        if (theirs !== was && JSON.stringify(S.data[w][k]) === was) { S.data[w][k] = inc[w][k]; if (w === 'settings') ch = true; }
        G.base[w][k] = theirs;
      }
    }
    const del = tomb();
    Object.entries((inc.flags || {}).deleted || {}).forEach(([id, at]) => { if (Number.isFinite(at) && Math.abs(at) > Math.abs(del[id] || 0)) del[id] = at; });
    Object.keys(del).sort((x, y) => Math.abs(del[y]) - Math.abs(del[x])).slice(200).forEach((id) => delete del[id]);
    const gone = [];
    S.data.trips.forEach((t) => {
      if (!(del[t.id] > 0)) return;
      if ((t.updatedAt || 0) > del[t.id]) revive(t.id); // 刪除之後這個分頁又改過：留著
      else if (busy(t)) { G.bury[t.id] = G.bury[t.id] || { del: del[t.id], at: t.updatedAt }; delete del[t.id]; } // 正在編輯：關掉視窗再決定
      else gone.push(t);
    });
    for (const x of inc.trips) {
      let it; try { it = carryFlags(C.sanitizeTrip(x), x); } catch (e) { continue; }
      const cur = S.data.trips.find((t) => t.id === it.id);
      if (!cur) {
        if (del[it.id] > 0) { if ((it.updatedAt || 0) <= del[it.id]) continue; revive(it.id); }
        // 兩個分頁各自建了一趟空白旅程：還沒存過的那趟不要了
        const blank = S.data.trips.find((t) => G.disk[t.id] === undefined && S.data.trips.length === 1 && !t.places.length && !kindOf(t) && !t.syncTrail && /^我的(第一趟)?旅程$/.test(t.name) && !busy(t));
        if (blank) { S.data.trips = []; S.data.current = it.id; }
        S.data.trips.push(it); G.disk[it.id] = it.updatedAt; G.mode[it.id] = modeOf(it); ch = true; if (it.synced && !it.acct) watchSoon(it);
      } else if (busy(cur)) { mergeMode(cur, it); G.tab[it.id] = { it, at: cur.updatedAt, base: baseVer(cur) }; }
      else if (mergeTab(cur, it)) ch = true;
    }
    if (gone.length) { gone.forEach(dropTrip); ch = true; }
    return ch;
  }
  function afterPull() { renderTripSelect(); renderExt(); S.data.trips.forEach(pushSoon); showConflicts(); }
  function writeStore() {
    let raw = null; try { raw = localStorage.getItem(STORE_KEY); } catch (e) { /* 讀不到就直接寫 */ }
    if (pullTabs(raw)) setTimeout(afterPull, 0);
    // 還沒合併（視窗開著）而這邊也沒改過的，寫別的分頁那份，不要用舊的蓋掉
    const trips = S.data.trips.map((t) => {
      const w = G.tab[t.id]; if (!w || w.at !== t.updatedAt) return t;
      const o = Object.assign({}, w.it); // 內容用對方的；同步開關、基準這邊動過就用這邊的
      MODE_KEYS.concat(w.base === baseVer(t) ? [] : BASE_KEYS).forEach((k) => { if (t[k] === undefined) delete o[k]; else o[k] = t[k]; });
      return o;
    });
    const flags = Object.assign({}, S.data.flags, { deleted: Object.assign({}, S.data.flags.deleted) });
    Object.keys(G.bury).forEach((id) => { flags.deleted[id] = G.bury[id].del; }); // 還沒處理完的刪除也要留紀錄
    const str = JSON.stringify(Object.assign({}, S.data, { trips, flags }));
    try { localStorage.setItem(STORE_KEY, str); } catch (e) { return false; }
    S.data.trips.forEach((t, i) => { if (trips[i] === t) G.disk[t.id] = t.updatedAt; });
    G.raw = str; keyBase(); return true;
  }

  /* ---------- 版本紀錄：每趟在這台留最近 10 個版本，可以一鍵回去 ---------- */
  const HIST_KEY = 'tripmap.hist', HIST_MAX = 10, HIST_PIN = 5, HIST_BYTES = 1000000; // iPhone 的 localStorage 約 5MB（UTF-16 約 250 萬字），行程本身優先
  const histAll = () => { const h = LS.get(HIST_KEY, null); return h && typeof h === 'object' ? h : {}; };
  const lastHistAt = {};
  const PINNED = ['衝突時這台的版本', '回到舊版前'];
  /** burst：同行者連續更新時（上一版也是 2 分鐘內收到的更新）只留第一版，好版本不會被一連串更新擠掉 */
  function histAdd(t, why, burst) {
    try {
      const h = histAll();
      Object.keys(h).forEach((id) => { if (!S.data.trips.some((x) => x.id === id)) delete h[id]; }); // 刪掉的旅程不留
      const list = Array.isArray(h[t.id]) ? h[t.id] : [];
      const json = JSON.stringify(cloudCopy(t));
      if (list.length && list[0].json === json) return;
      if (burst && list.length && list[0].why === why && Date.now() - list[0].at < 120000) return;
      list.unshift({ at: Date.now(), why, name: t.name, n: t.places.length, json });
      // 一般版本留 10 個；衝突與還原前的版本另外留 5 個，不會被一連串更新擠掉
      const pin = list.filter((v) => PINNED.includes(v.why)).slice(0, HIST_PIN), norm = list.filter((v) => !PINNED.includes(v.why)).slice(0, HIST_MAX);
      h[t.id] = pin.concat(norm).sort((a, b) => b.at - a.at);
      // 太大就從最舊的開始丟（所有旅程一起算，每趟至少留最新一版）
      const mainLen = (localStorage.getItem(STORE_KEY) || '').length;
      const cap = Math.max(200000, Math.min(HIST_BYTES, 2200000 - mainLen));
      let size = JSON.stringify(h).length;
      while (size > cap) {
        let oldest = null;
        Object.keys(h).forEach((id) => { const l = h[id]; if (l.length > 1 && (!oldest || l[l.length - 1].at < h[oldest][h[oldest].length - 1].at)) oldest = id; });
        if (!oldest) break; h[oldest].pop(); size = JSON.stringify(h).length;
      }
      if (size > cap) return; // 單一版本就太大：不記
      if (LS.set(HIST_KEY, h)) lastHistAt[t.id] = Date.now();
    } catch (e) { /* 存不下就算了，不影響行程 */ }
  }
  /** 這台修改：最多每 20 分鐘記一版 */
  function histTick(t) { if (Date.now() - (lastHistAt[t.id] || 0) > 20 * 60000) histAdd(t, '這台的修改'); }
  function histModal() {
    const t = trip(), list = (histAll()[t.id] || []);
    const fmt = (ms) => { const d = new Date(ms), p2 = (n) => String(n).padStart(2, '0'); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); };
    openModal('<h3>版本紀錄</h3><p class="muted small">這台幫「' + esc(t.name) + '」留的最近 ' + HIST_MAX + ' 個版本。回到某一版後，同步中的旅程會推給大家。</p>' +
      (list.length ? '<div class="sync-list">' + list.map((v, i) => '<div class="sync-row"><span class="sync-t"><b>' + fmt(v.at) + ' · ' + v.n + ' 個地點</b><small>' + esc(v.why) + (v.name !== t.name ? ' · 當時名稱「' + esc(v.name) + '」' : '') + '</small></span><button class="btn sm" data-mact="r' + i + '">回到這版</button></div>').join('') + '</div>'
        : '<p class="muted">還沒有版本紀錄。之後這台改過、或收到同行者的更新時就會開始記。</p>') +
      '<div class="row end" style="margin-top:10px"><button class="btn" data-mact="close">關閉</button></div>',
    Object.fromEntries(list.map((v, i) => ['r' + i, () => {
      openModal('<h3>回到 ' + fmt(v.at) + ' 的版本？</h3><p>「' + esc(t.name) + '」會變回那時的 ' + v.n + ' 個地點與安排。現在的內容會先存進版本紀錄，隨時可以再回來。</p><div class="row gap end"><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">回到這版</button></div>', {
        ok: () => {
          let s; try { s = C.sanitizeTrip(JSON.parse(v.json)); } catch (e) { toast('這個版本讀不出來'); return; }
          histAdd(t, '回到舊版前'); snapshot();
          putContent(t, s, Object.assign(keepFlags(t), { theme: t.theme || 'auto', updatedAt: t.updatedAt }));
          closeModal(); save(); renderAll(true); toast('已回到 ' + fmt(v.at) + ' 的版本', 6000, undoAct);
        },
      });
    }])));
  }

  /* ---------- 帳號版：Google 登入、雲端備份、分享給朋友（js/auth.js） ---------- */
  // 本機優先：不登入也能完整用；登入只負責雲端備份、換手機找回、分享。trip.acct = 這趟有放在帳號裡。
  const TA = () => window.TripAuth;
  const A = { user: null, docs: {}, invites: [], remoteAt: {}, started: false, firstMine: true };
  const acctSettings = () => (settings().acct = settings().acct || {});
  const acctCfg = () => [TA().BUILTIN, settings().fbConfig, acctSettings().cfg].find((c) => TA().allowed(c)) || null;
  const acctHidden = () => (S.data.flags.acctHidden = S.data.flags.acctHidden || {});
  const isPerm = (e) => /permission|insufficient/i.test(((e && e.code) || '') + ' ' + ((e && e.message) || ''));
  function acctErrText(e) {
    const c = (e && e.code) || '';
    if (/popup-closed|cancelled-popup/.test(c)) return '登入視窗被關掉了';
    if (/popup-blocked/.test(c)) return '登入視窗被擋住，請再按一次';
    if (/network/.test(c)) return '網路連不上，請稍後再試';
    if (/unauthorized-domain/.test(c)) return '這個網址還沒加進 Firebase 的授權網域';
    if (/operation-not-allowed/.test(c)) return 'Firebase 還沒開啟 Google 登入';
    if (isPerm(e)) return '沒有權限（可能已被移除或旅程已刪除）';
    return (e && e.message) || String(e);
  }
  /** 先在背景載入登入服務：iPhone 的彈出視窗必須在按下的當下開，不能等載入 */
  function acctPreload() { const cfg = acctCfg(); if (cfg && !TA().loaded) TA().init(cfg).catch(() => {}); }
  async function acctLogin() {
    const cfg = acctCfg();
    if (!cfg) { modalMsg('還不能登入', '這台還沒有 Firebase 設定。請用朋友傳來的邀請連結打開，或在設定貼上 Firebase 設定。'); return; }
    if (!TA().loaded) { toast('登入服務載入中，請再按一次', 4000); try { await TA().init(cfg); } catch (e) { toast('載入失敗：' + acctErrText(e), 6000); } return; }
    try {
      const u = await TA().signIn();
      acctSettings().on = true; save({ silent: true, localOnly: true });
      closeModal(); acctBegin(u); toast('已登入 ' + u.email, 4000);
    } catch (e) { toast('登入失敗：' + acctErrText(e), 6000); }
  }
  function acctStart() { A.startP = acctStart0(); return A.startP; }
  async function acctStart0() {
    const cfg = acctCfg();
    TA().onUser((u) => { if (A.user && (!u || u.uid !== A.user.uid)) { acctEnd(); if (u) acctBegin(u); } }); // 別的分頁登出或換帳號
    if (!acctSettings().on || !cfg) return;
    try {
      await TA().init(cfg);
      const u = TA().user();
      if (u) acctBegin(u); else { acctSettings().on = false; save({ silent: true, localOnly: true }); }
    } catch (e) { /* 離線：下次開啟再試，本機照常用 */ }
  }
  function acctBegin(u) {
    // 換了另一個帳號：前一個帳號的旅程留在這台當本機旅程，不會被當成「被移除」也不會備份到新帳號
    if (acctSettings().uid && acctSettings().uid !== u.uid) {
      S.data.trips.forEach((t) => { if (t.acct) { t.acct = false; t.localOnly = true; } });
      S.data.flags.acctHidden = {}; acctSettings().asked = false;
    }
    acctSettings().uid = u.uid; acctSettings().on = true; save({ silent: true, localOnly: true });
    A.user = u; A.firstMine = true; A.started = true;
    TA().watchMine(onAcctMine, (e) => { setBadgeIfAcct('雲端中斷', 'warn'); console.warn('watchMine', e && e.code); });
    TA().watchInvites(onAcctInvites, () => {});
    updateBadge(); refreshAcctBox();
  }
  function acctEnd() {
    A.user = null; A.docs = {}; A.invites = []; A.remoteAt = {}; A.started = false;
    updateBadge(); renderTripSelect(); refreshAcctBox();
  }
  function setBadgeIfAcct(text, cls) { if (trip().acct) setBadge(text, cls); }

  function onAcctMine(list, fromCache) {
    const u = A.user; if (!u) return;
    const seen = new Set(); let added = 0;
    for (const { id, doc, pending } of list) {
      seen.add(id);
      A.docs[id] = TA().ops.summary(id, doc, u.uid, u.email);
      if (!pending) A.remoteAt[id] = doc.updatedAt || 0;
      let local = S.data.trips.find((x) => x.id === id);
      if (!local) {
        if (acctHidden()[id]) continue;
        try {
          const t = C.sanitizeTrip(JSON.parse(doc.data)); t.id = id; t.acct = true; t.theme = 'auto'; t.updatedAt = doc.updatedAt || 0;
          setBase(t, t.updatedAt, revOf(JSON.parse(doc.data)), JSON.parse(doc.data)); revive(id); if (!fromCache) G.seen.add(id);
          S.data.trips.push(t); added++;
        } catch (e) { /* 壞掉的就略過 */ }
        continue;
      }
      if (!local.acct) { // 同一趟原本用舊版同步，或退出後又加入：改由帳號同步
        if (local.synced) { local.synced = false; SY.stop(local.id); local.syncBase = -1; } // 內容不同就另存副本，不蓋掉雲端
        // 退出／被移除後又加入：基準還在，離開後沒改過就直接換成雲端的，改過就另存副本
        local.acct = true; delete local.localOnly;
      }
      if (pending) continue;
      let remote = null; try { remote = JSON.parse(doc.data); } catch (e) { continue; }
      reconcile(local, remote, doc.updatedAt || 0, fromCache);
    }
    // 伺服器確認過的清單裡沒有的：被移除、退出或刪除了。副本留在這台，不再同步
    if (!fromCache && list.length < 100) {
      const gone = S.data.trips.filter((x) => x.acct && !seen.has(x.id) && !G.inflight[x.id] && Date.now() - (G.born[x.id] || 0) > 10000); // 剛上傳的，清單可能還沒跟上
      gone.forEach((x) => { x.acct = false; x.localOnly = true; delete A.docs[x.id]; }); // localOnly：不要再被自動備份成自己的
      if (gone.length) toast('「' + gone[0].name + '」' + (gone.length > 1 ? '等 ' + gone.length + ' 趟' : '') + '已不在你的帳號裡（被移除或已刪除），這台的副本保留著', 7000);
      Object.keys(A.docs).forEach((id) => { if (!seen.has(id)) delete A.docs[id]; });
    }
    if (added) toast('已從帳號載入 ' + added + ' 趟旅程', 4000);
    save({ silent: true, fromRemote: true });
    renderTripSelect(); updateBadge();
    refreshAcctBox();
    if ($('#acctLoading')) shareModal();
    if (A.firstMine && !fromCache) { A.firstMine = false; acctOfferBackup(); acctSweep(); }
  }
  function onAcctInvites(list) {
    const u = A.user; if (!u) return;
    const before = A.invites.map((x) => x.id).join();
    A.invites = list.filter((x) => !(A.docs[x.id] || {}).isMember);
    refreshAcctBox(); updateBadge();
    if (A.invites.length && A.invites.map((x) => x.id).join() !== before && !$('#acctBox')) toast(A.invites.length + ' 個旅程邀請等你回覆', 7000, { label: '查看', fn: acctModal });
  }

  /** 等第一份伺服器確認過的雲端清單：沒有它就不知道這趟是不是已經在雲端 */
  async function acctListReady() { for (let i = 0; i < 50 && A.user && A.firstMine; i++) await new Promise((r) => setTimeout(r, 200)); return !!A.user && !A.firstMine; }
  async function acctUpload(t, quiet) {
    if (!A.user) { acctLogin(); return false; }
    if (A.firstMine) {
      if (!quiet) toast('正在讀取雲端清單，請稍候…', 10000);
      if (!(await acctListReady())) { if (!quiet) toast('還沒讀到雲端清單，請稍後再按', 5000); return false; }
    }
    if (t.acct) return true; // 清單回來時已經接上了
    const wasSynced = t.synced, wasOnly = t.localOnly, oldId = t.id, wasCur = S.data.current === t.id;
    const reId = () => { bury([t]); t.id = C.uid(); G.mode[t.id] = modeOf(t); if (wasCur) S.data.current = t.id; };
    const offline = (e) => navigator.onLine === false || /unavailable|offline|network|deadline/i.test(((e && e.code) || '') + ' ' + ((e && e.message) || ''));
    const on = () => { if (wasSynced) { t.synced = false; cancelPush(t); SY.stop(t.id); } t.acct = true; delete t.localOnly; delete acctHidden()[t.id]; };
    const send = async () => { // 回傳前又改過的話，基準只算到送出的那一版
      const at = t.updatedAt || 0, rev = C.uid(), id = t.id, body = JSON.parse(JSON.stringify(Object.assign(cloudCopy(t), { rev, fresh: 1, line: C.uid() })));
      t.syncSent = [ver(at, rev)].concat(t.syncSent || []).slice(0, 5); G.inflight[id] = rev;
      let r = null; try { r = await within(TA().create(body)); } finally { delete G.inflight[id]; }
      if (r && r.ok === false) { reconcile(t, r.remote, r.updatedAt, false, true); return; } // 別台剛好先傳了同一趟：照規則合併或另存副本
      if (didSend(t, ver(at, rev))) setBase(t, at, rev, body);
      A.remoteAt[id] = at; G.seen.add(id); G.born[id] = Date.now(); delete G.hold[id]; pushSoon(t);
    };
    try {
      if (!TA().ops.validId(t.id)) reId(); // 舊資料可能有大寫代碼
      let d = null;
      try { d = await TA().fetchOne(t.id); } catch (e) { if (offline(e) || !(isPerm(e) || /not-found|找不到/.test((e.code || '') + e.message))) throw e; } // 沒權限讀＝雲端沒有我的這一趟
      if (t.acct) return true;
      if (d && (d.memberUids || []).includes(A.user.uid)) { // 雲端已經有我的這一趟：接回去，內容不同就另存副本，不蓋雲端
        let remote = null; try { remote = JSON.parse(d.data); } catch (e) { /* 讀不出來：不動雲端 */ }
        on(); reconcile(t, remote, d.updatedAt || 1, false);
      } else {
        on();
        try { await send(); }
        catch (e) {
          if (!isPerm(e)) throw e;
          reId(); await send(); // 這個代碼在雲端已被別人用掉（例如舊版共用過的同一趟）：換一個新代碼再試一次
        }
      }
      save({ silent: true }); renderTripSelect(); updateBadge();
      if (!quiet) toast('已上傳「' + t.name + '」到你的帳號');
      return true;
    } catch (e) {
      delete t.acct; if (wasOnly) t.localOnly = true; if (t.id !== oldId) { t.id = oldId; revive(oldId); } if (wasCur) S.data.current = oldId;
      if (wasSynced) { t.synced = true; watchTrip(t); }
      save({ silent: true }); renderTripSelect(); updateBadge();
      if (!quiet) toast('上傳失敗：' + acctErrText(e), 6000);
      return false;
    }
  }
  /** 自動備份：有內容、沒用舊版同步、沒被設成「只放這台」的旅程 */
  let sweeping = false;
  async function acctSweep() {
    if (!A.user || !acctSettings().auto || sweeping || A.firstMine) return; // 等雲端清單到了再備份，才知道哪些已經在雲端
    sweeping = true;
    try {
      for (const t of S.data.trips.slice()) {
        if (t.acct || t.synced || t.localOnly || !(t.places.length || t.flights || t.base)) continue;
        if (!(await acctUpload(t, true)) && !navigator.onLine) break; // 離線就等下次；其他失敗（太大等）只跳過這一趟，不擋住後面的
      }
    } finally { sweeping = false; refreshAcctBox(); }
  }
  function acctOfferBackup() {
    if (acctSettings().asked) return;
    const off = S.data.trips.filter((t) => !t.acct && !t.synced && !t.localOnly && (t.places.length || t.flights || t.base));
    acctSettings().asked = true; save({ silent: true, localOnly: true });
    if (!off.length) { acctSettings().auto = true; save({ silent: true, localOnly: true }); toast('之後新旅程會自動備份到帳號（設定裡可以關）', 5000); return; }
    openModal('<h3>備份到帳號？</h3><p>這台有 ' + off.length + ' 趟旅程還沒放進帳號：' + off.map((t) => '「' + esc(t.name) + '」').join('') + '。備份後換手機登入就能找回，也能分享給朋友。</p>' +
      '<p class="muted small">用舊版「共同編輯連結」同步中的旅程不會自動搬，要到「分享」裡個別上傳。</p>' +
      '<div class="row gap end"><button class="btn" data-mact="no">先不要</button><button class="btn primary" data-mact="yes">全部備份</button></div>', {
      yes: () => { acctSettings().auto = true; save({ silent: true, localOnly: true }); closeModal(); acctSweep().then(() => toast('已備份到帳號')); },
      no: () => { acctSettings().auto = false; save({ silent: true, localOnly: true }); closeModal(); },
    });
  }

  /* --- 帳號視窗：登入／登出、邀請、雲端裡的旅程 --- */
  function acctBoxHtml() {
    const cfg = acctCfg();
    if (!A.user) {
      if (!cfg) return '';
      return '<button class="opt-row" data-mact="login"><span class="opt-ic">' + I('cloud') + '</span><span class="opt-t"><b>用 Google 帳號登入</b><small>雲端備份、換手機找回、分享給朋友；不登入也能用<br>只會用到 email 和名字，拿不到密碼或信件</small></span><span class="opt-go">' + I('next') + '</span></button>';
    }
    let h = '<div class="acct-head"><span class="acct-ic">' + I('cloud') + '</span><span class="sync-t"><b>' + esc(A.user.email) + '</b><small>已登入 · 旅程會備份到帳號</small></span><button class="btn sm ghost" data-mact="logout">登出</button></div>';
    if (A.invites.length) {
      h += '<label class="lbl">分享給你的旅程（' + A.invites.length + '）</label><div class="sync-list">' + A.invites.map((v) =>
        '<div class="sync-row"><span class="sync-t"><b>' + esc(v.name || '（沒有名稱）') + '</b><small>' + esc(v.ownerEmail) + ' 邀請你</small></span>' +
        '<button class="btn sm ghost" data-mact="decline" data-id="' + esc(v.id) + '">婉拒</button><button class="btn sm primary" data-mact="accept" data-id="' + esc(v.id) + '">加入</button></div>').join('') +
        '</div><div class="muted small">不認識寄件人就按婉拒；按加入後行程才會存進這台。</div>';
    }
    const hidden = Object.values(A.docs).filter((d) => !S.data.trips.some((t) => t.id === d.id));
    if (hidden.length) {
      h += '<label class="lbl">只在雲端、不在這台（' + hidden.length + '）</label><div class="sync-list">' + hidden.map((d) =>
        '<div class="sync-row"><span class="sync-t"><b>' + esc(d.name || '（沒有名稱）') + '</b><small>' + (d.isOwner ? '我的' : esc(d.ownerEmail) + ' 分享') + '</small></span><button class="btn sm" data-mact="fetch" data-id="' + esc(d.id) + '">下載到這台</button></div>').join('') + '</div>';
    }
    // 有內容但沒放進帳號的旅程：說明原因，可一鍵上傳（每趟只走一種同步：帳號或連結）
    const out = S.data.trips.filter((t) => !t.acct && (t.places.length || t.flights || t.base));
    if (out.length) {
      const why = (t) => t.synced ? '用連結同步中' : t.conflictOf ? '衝突副本，不會同步' : t.localOnly ? '退出或換帳號後留下的副本' : !acctSettings().auto ? '自動備份已關' : '等待備份';
      h += '<label class="lbl">沒在帳號裡（' + out.length + '）</label><div class="sync-list">' + out.map((t) =>
        '<div class="sync-row"><span class="sync-t"><b>' + esc(t.name) + '</b><small>' + why(t) + '</small></span><button class="btn sm" data-mact="up" data-id="' + esc(t.id) + '">' + (t.synced ? '改用帳號' : t.localOnly ? '存成我的' : '上傳') + '</button></div>').join('') + '</div>' +
        (out.some((t) => t.synced) ? '<div class="muted small">改用帳號後，原本用連結一起編輯的人要改用邀請。</div>' : '');
    }
    h += '<label class="check"><input type="checkbox" id="acctAuto"' + (acctSettings().auto ? ' checked' : '') + '> 新旅程自動備份到帳號</label>';
    return h;
  }
  function refreshAcctBox() { const b = $('#acctBox'); if (b) b.innerHTML = acctBoxHtml(); }
  /** 帳號相關按鈕（設定視窗、帳號視窗共用） */
  function acctActs() {
    return {
      login: () => acctLogin(),
      logout: () => acctLogoutModal(),
      accept: (b) => acctAccept(b.dataset.id),
      decline: (b) => acctDecline(b.dataset.id),
      fetch: (b) => { delete acctHidden()[b.dataset.id]; acctRefetch(); },
      up: (b) => {
        const t = S.data.trips.find((x) => x.id === b.dataset.id); if (!t || t.acct || b.disabled) return;
        const go = async () => {
          b.disabled = true; const oldId = t.id, wasSynced = t.synced;
          const ok = await acctUpload(t);
          refreshAcctBox(); if (typeof refreshSyncList === 'function') refreshSyncList();
          if (ok && wasSynced && t.id !== oldId) toast('這趟換了新代碼：其他還用連結同步的裝置，請停止這趟的同步，改從帳號下載', 8000);
        };
        if (t.localOnly) confirmModal('存成我的？', '「' + esc(t.name) + '」是退出或換帳號後留下的副本。會在你的帳號另存一份，跟原本那趟分開，之後的修改不會傳給原本的成員。', '存成我的', go);
        else go();
      },
    };
  }
  function acctModal() {
    acctPreload();
    openModal('<h3>帳號</h3><div id="acctBox">' + (acctBoxHtml() || '<p class="muted">這台還沒有 Firebase 設定，暫時不能登入。</p>') + '</div><div class="row end" style="margin-top:10px"><button class="btn" data-mact="close">關閉</button></div>', acctActs());
  }
  function acctRefetch() { if (A.user) { TA().watchMine(onAcctMine, () => {}); } }
  async function acctAccept(id) {
    const v = A.invites.find((x) => x.id === id); if (!v) return;
    try { await TA().join(id); A.invites = A.invites.filter((x) => x.id !== id); delete acctHidden()[id]; toast('已加入「' + (v.name || '旅程') + '」，下載中…', 4000); refreshAcctBox(); }
    catch (e) { toast('加入失敗：' + acctErrText(e), 6000); }
  }
  function acctDecline(id) {
    const v = A.invites.find((x) => x.id === id); if (!v) return;
    confirmModal('婉拒這個邀請？', '「' + esc(v.name || '旅程') + '」（' + esc(v.ownerEmail) + ' 邀請）。婉拒後對方要重新邀請你才看得到。', '婉拒', async () => {
      try { await TA().decline(id); A.invites = A.invites.filter((x) => x.id !== id); toast('已婉拒'); } catch (e) { toast('失敗：' + acctErrText(e), 6000); }
    });
  }
  function acctLogoutModal() {
    const mine = S.data.trips.filter((t) => t.acct);
    const unsent = mine.filter((t) => dirty(t) || !G.seen.has(t.id));
    openModal('<h3>登出 ' + esc(A.user.email) + '？</h3><p>雲端的旅程不會刪除，之後登入就會回來。' + (mine.length ? (unsent.length ? '有 ' + unsent.length + ' 趟的修改還沒傳上雲端（可能是離線），這台的旅程會留著。' : '這台上的 ' + mine.length + ' 趟帳號旅程要留著嗎？') : '') + '</p>' +
      '<div class="row gap end wrap">' + (mine.length && !unsent.length ? '<button class="btn danger" data-mact="wipe">登出並移除這台的帳號旅程</button>' : '') + '<button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">登出</button></div>', {
      ok: () => acctLogout(false), wipe: () => acctLogout(true),
    });
  }
  async function acctLogout(wipe) {
    try { await TA().signOut(); } catch (e) { /* 照樣登出本機狀態 */ }
    acctSettings().on = false; acctSettings().asked = false;
    if (wipe) {
      bury(S.data.trips.filter((t) => t.acct)); S.data.trips = S.data.trips.filter((t) => !t.acct);
      if (!S.data.trips.length) S.data.trips.push(C.newTrip('我的旅程'));
      if (!S.data.trips.some((t) => t.id === S.data.current)) S.data.current = S.data.trips[0].id;
    }
    acctEnd(); closeModal(); save({ silent: true, localOnly: true }); renderAll(true); toast('已登出');
  }
  function confirmModal(title, html, okLabel, fn, danger) {
    openModal('<h3>' + title + '</h3><p>' + html + '</p><div class="row gap end"><button class="btn" data-mact="close">取消</button><button class="btn ' + (danger ? 'danger' : 'primary') + '" data-mact="ok">' + okLabel + '</button></div>', {
      ok: () => { closeModal(); fn(); },
    });
  }

  /* --- 分享視窗裡的帳號區：成員、邀請、退出 --- */
  const inviteUrl = () => {
    const cfg = acctCfg();
    return baseUrl() + '?invite=1' + (cfg && !TA().BUILTIN ? '#fb=' + C.b64urlEncode(new TextEncoder().encode(JSON.stringify(cfg))) : '');
  };
  function acctSharePart(t) {
    if (!acctCfg()) return '';
    if (!A.user) return '<label class="lbl">' + I('cloud') + ' 分享給朋友</label><p class="muted small">登入 Google 帳號後，可以把這趟分享給朋友的 Gmail：對方登入後才看得到，你可以隨時移除。</p><button class="btn block" data-mact="acctLogin">用 Google 帳號登入</button><p class="muted small">只會用到 email 和名字，拿不到密碼或信件。</p><hr>';
    if (!t.acct) return '<label class="lbl">' + I('cloud') + ' 分享給朋友</label><p class="muted small">先把這趟放進你的帳號（' + esc(A.user.email) + '），才能邀請朋友。</p><button class="btn primary block" data-mact="acctUp">上傳到我的帳號</button>' + (t.synced ? '<div class="muted small">這趟目前用舊版共同編輯連結同步；上傳後改用帳號同步，舊連結的人要改用邀請。</div>' : '') + '<hr>';
    const d = A.docs[t.id];
    if (!d) return '<label class="lbl">' + I('cloud') + ' 分享給朋友</label><p class="muted small" id="acctLoading">讀取成員名單中…</p><hr>';
    let h = '<label class="lbl">' + I('cloud') + ' 一起編輯的人（' + d.members.length + '）</label><div class="sync-list">' +
      d.members.map((m) => '<div class="sync-row"><span class="sync-t"><b>' + esc(m.email || '（未知）') + '</b><small>' + (m.owner ? '擁有者' : '成員') + (m.uid === A.user.uid ? ' · 我' : '') + '</small></span>' +
        (d.isOwner && !m.owner ? '<button class="btn sm ghost" data-mact="acctKick" data-uid="' + esc(m.uid) + '">移除</button>' : '') + '</div>').join('') +
      d.pending.map((e) => '<div class="sync-row pending"><span class="sync-t"><b>' + esc(e) + '</b><small>已邀請，等對方登入加入</small></span>' +
        (d.isOwner ? '<button class="btn sm ghost" data-mact="acctUninvite" data-email="' + esc(e) + '">取消邀請</button>' : '') + '</div>').join('') + '</div>';
    if (d.isOwner) {
      h += '<label class="lbl">邀請朋友（對方的 Google 帳號 email）</label><div class="row gap"><input id="acctInv" type="email" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="friend@gmail.com" class="grow"><button class="btn" data-mact="acctInvite">邀請</button></div>' +
        (d.pending.length ? '<button class="btn sm" data-mact="acctLink">' + I('copy') + ' 複製邀請連結（傳給對方）</button>' : '');
    } else {
      h += '<div class="muted small">由 ' + esc(d.ownerEmail) + ' 分享。</div><button class="btn sm ghost" data-mact="acctLeave">退出這趟（這台保留副本）</button>';
    }
    return h + '<hr>';
  }
  function acctShareActs(t) {
    const again = () => { if (!$('#modal').hidden) shareModal(); };
    return {
      acctLogin: () => acctLogin(),
      acctUp: async () => { if (await acctUpload(t)) again(); },
      acctInvite: () => {
        const raw = ($('#acctInv') || {}).value || '';
        const e = TA().ops.normEmail(raw);
        if (!e) { toast('email 格式不對'); return; }
        const d = A.docs[t.id];
        if (d && d.members.some((m) => m.email === e)) { toast('對方已經是成員'); return; }
        // 打錯 email 的話，擁有那個 email 的人會看到這趟：一定要確認
        openModal('<h3>確認邀請</h3><p>要把「' + esc(t.name) + '」分享給</p><p class="acct-email">' + esc(e) + '</p><p class="muted small">請確認 email 沒打錯（要跟對方登入 Google 的 email 一模一樣，Gmail 的「.」也要一樣）：擁有這個 email 的人登入後就能看到並編輯這趟行程（地點、住宿、航班、備註）。之後可以隨時移除。</p>' +
          '<div class="row gap end"><button class="btn" data-mact="back">返回修改</button><button class="btn primary" data-mact="ok">邀請</button></div>', {
          back: () => shareModal(),
          ok: async () => {
            try { await TA().invite(t.id, e); toast('已邀請 ' + e); acctInvitedModal(e); }
            catch (err) { toast('邀請失敗：' + acctErrText(err), 6000); shareModal(); }
          },
        });
      },
      acctLink: () => copyText(inviteUrl()),
      acctKick: (b) => {
        const m = (A.docs[t.id] || { members: [] }).members.find((x) => x.uid === b.dataset.uid); if (!m) return;
        confirmModal('移除 ' + esc(m.email) + '？', '對方之後看不到這趟的更新（他手機上已下載的副本會留著）。要再分享得重新邀請。', '移除', async () => {
          try { await TA().removeMember(t.id, m.uid); toast('已移除'); } catch (e) { toast('移除失敗：' + acctErrText(e), 6000); }
          shareModal();
        }, true);
      },
      acctUninvite: (b) => {
        const e = b.dataset.email;
        confirmModal('取消邀請？', esc(e) + ' 將看不到這個邀請。', '取消邀請', async () => {
          try { await TA().cancelInvite(t.id, e); toast('已取消邀請'); } catch (err) { toast('失敗：' + acctErrText(err), 6000); }
          shareModal();
        }, true);
      },
      acctLeave: () => {
        confirmModal('退出「' + esc(t.name) + '」？', '退出後不再收到更新，也不能再改雲端的這趟；這台上的副本會留著，變成只在這台的旅程。', '退出', async () => {
          try { await TA().leave(t.id); t.acct = false; t.localOnly = true; save({ silent: true }); toast('已退出，副本留在這台'); renderTripSelect(); updateBadge(); }
          catch (e) { toast('退出失敗：' + acctErrText(e), 6000); }
        }, true);
      },
    };
  }
  function acctInvitedModal(e) {
    const link = inviteUrl();
    openModal('<h3>已邀請 ' + esc(e) + '</h3><p>把這個連結傳給對方，請他用 <b>' + esc(e) + '</b> 這個 Google 帳號登入，就會看到邀請。</p>' +
      '<div class="row gap"><input readonly value="' + esc(link) + '" class="grow" id="invLink"><button class="btn sm" data-mact="copy">複製</button>' + (navigator.share ? '<button class="btn sm" data-mact="native">分享…</button>' : '') + '</div>' +
      '<div class="row end" style="margin-top:10px"><button class="btn primary" data-mact="back">完成</button></div>', {
      copy: () => copyText(link),
      native: () => navigator.share({ title: '旅遊地圖邀請', text: '我把旅程分享給你了，用 ' + e + ' 登入就看得到：', url: link }).catch(() => {}),
      back: () => shareModal(),
    });
  }
  /** 打開邀請連結：記下 Firebase 設定，請對方登入 */
  async function acctFromInviteLink(hash) {
    const hm = (hash || '').match(/^#fb=([A-Za-z0-9_-]+)/);
    if (hm && !acctCfg()) {
      try { const cfg = SY.parseConfig(JSON.parse(new TextDecoder().decode(C.b64urlDecode(hm[1])))); if (cfg && TA().allowed(cfg)) { acctSettings().cfg = cfg; save({ silent: true, localOnly: true }); } } catch (e) { /* 壞掉就照常 */ }
    }
    acctPreload();
    if (A.startP) await A.startP.catch(() => {});
    if (A.user) { acctModal(); return; }
    if (!acctCfg()) { modalMsg('邀請連結不完整', '連結缺少登入設定，請對方重新複製邀請連結。'); return; }
    openModal('<h3>有人分享旅程給你</h3><p>用被邀請的那個 Google 帳號登入，就會看到邀請，按「加入」後下載行程。</p><p class="muted small">不登入也能照常使用這個 App；行程存在這台。只會用到 email 和名字，拿不到密碼或信件。</p>' +
      '<div class="row gap end"><button class="btn" data-mact="close">稍後</button><button class="btn primary" data-mact="login">用 Google 帳號登入</button></div>', { login: () => acctLogin() });
  }

  /* ---------- 設定 ---------- */
  /** 手動更新：問伺服器有沒有新版，有就換新、沒有也重新載入一次（資料不會掉） */
  async function checkUpdate(manual) {
    if (manual) toast('檢查更新中…', 3000);
    try {
      const r = await fetch('sw.js?ts=' + Date.now(), { cache: 'no-store' });
      const m = (await r.text()).match(/VERSION = 'v([\d.]+)'/);
      const latest = m ? m[1] : '';
      const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
      if (reg) await reg.update().catch(() => {});
      if (latest && latest !== VERSION) {
        if (manual) { toast('更新到 ' + latest + '…', 3000); setTimeout(() => location.reload(), 600); }
        else toast('有新版 ' + latest, 20000, { label: '更新', fn: () => location.reload() });
      }
      else if (manual) { toast('已是最新版 ' + VERSION + '，重新整理畫面', 2500); setTimeout(() => location.reload(), 800); }
    } catch (e) { if (manual) toast('連不到伺服器，稍後再試', 4000); }
  }
  /* ---------- 許願給 Claude（寫需求 → GitHub issue → 自動修改上線） ---------- */
  const W = () => window.TripWish;
  const WISH_KINDS = [['feat', '想要新功能'], ['bug', '有東西壞了'], ['look', '看起來怪怪的']];
  function renderWish() {
    const a = W().load();
    const kind = S.ui.wishKind || 'feat';
    let h = sec('// Wish · 許願給 Claude') +
      '<p class="muted small wish-lead">寫下想改的地方，Claude 會自動修改、測試、審查，通過後約 10 分鐘上線。</p>' +
      (a ? '<div class="wish-who">' + I('check') + ' 以 <b>' + esc(a.login) + '</b> 送出' + (a.allowed === false ? ' <b class="warn">（這個帳號不在允許名單，需求不會被處理）</b>' : '') + '<button class="linkbtn" data-act="wishToken">更換</button></div>'
        : '<button class="opt-row" data-act="wishToken"><span class="opt-ic">' + I('lock') + '</span><span class="opt-t"><b>第一次用：連結 GitHub（約 2 分鐘）</b><small>連好之後在這裡寫完按送出就好；沒連也能送，會跳到 GitHub 再按一次送出</small></span><span class="opt-go">' + I('next') + '</span></button>') +
      '<div class="chips wish-kinds">' + WISH_KINDS.map(([k, l]) => '<button class="chip' + (kind === k ? ' on' : '') + '" data-act="wishKind" data-k="' + k + '">' + l + '</button>').join('') + '</div>' +
      '<label class="lbl">一句話說明</label><input id="wTitle" maxlength="80" placeholder="' + (kind === 'bug' ? '例：按「從清單加入」沒反應' : kind === 'look' ? '例：深色主題的按鈕看不清楚' : '例：每天的行程可以匯出成圖片') + '" value="' + esc(S.ui.wishTitle || '') + '">' +
      '<label class="lbl">詳細一點（在哪個畫面、現在怎樣、希望怎樣）</label><textarea id="wWhat" rows="4" maxlength="3000">' + esc(S.ui.wishWhat || '') + '</textarea>' +
      '<p class="muted small">' + I('warn') + ' 需求會公開在 GitHub，不要寫訂位代號、地址、電話。這裡只收文字；需要看圖才說得清楚的，請直接拿截圖找 Ken。</p>' +
      '<button class="btn primary block" data-act="wishSend">' + I('wish') + (a ? ' 送出' : ' 到 GitHub 送出') + '</button>' +
      '<div class="sec-row" style="margin-top:18px">' + sec('// Recent · 最近的許願') + '<button class="btn sm" data-act="wishRefresh">' + I('undo') + ' 重新整理</button></div>' +
      '<div id="wishList"><div class="muted small">讀取中…</div></div>';
    // 面板常常重畫：45 秒內查過就沿用結果，不重打 GitHub（沒連結時每小時只能查 60 次）
    const c = S.ui.wishCache;
    if (c && Date.now() - c.at < 45000) setTimeout(() => drawWishList(c.items), 0); else setTimeout(loadWishList, 0);
    return h;
  }
  let wishPoll = null;
  async function loadWishList() {
    const box = $('#wishList'); if (!box) return;
    clearTimeout(wishPoll);
    let items;
    try { items = await W().list(8); } catch (e) {
      box.innerHTML = '<div class="muted small">讀不到（' + esc(e.status === 403 || e.status === 429 ? 'GitHub 暫時限制查詢次數，等一下再按重新整理；連結 GitHub 後就不會' : e.message) + '）</div>'; return;
    }
    S.ui.wishCache = { at: Date.now(), items };
    drawWishList(items);
  }
  function drawWishList(items) {
    if (!$('#wishList')) return;
    clearTimeout(wishPoll);
    // 剛按「再試一次」的：在機器人回「收到」前先顯示排隊中
    const loc = S.ui.wishLocal || {};
    items = items.map((x) => (loc[x.number] && Date.parse(x.st.at || 0) < loc[x.number] ? { ...x, st: { key: 'queued', label: '排隊中', at: new Date(loc[x.number]).toISOString(), text: '' } } : x));
    const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? '剛剛' : m < 60 ? m + ' 分鐘前' : m < 1440 ? Math.round(m / 60) + ' 小時前' : Math.round(m / 1440) + ' 天前'; };
    $('#wishList').innerHTML = items.length ? items.map((x) => '<div class="wish-item st-' + x.st.key + '">' +
      '<div class="row gap"><span class="wish-st">' + x.st.label + '</span><b class="grow">' + esc(x.title) + '</b></div>' +
      '<div class="muted small">' + esc(x.by || '') + ' · ' + ago(x.created) + (x.st.text ? ' · ' + esc(x.st.text) : '') + '</div>' +
      '<div class="row gap wish-acts"><a class="linkbtn" href="' + esc(x.url) + '" target="_blank" rel="noopener">' + I('ext') + ' 詳情</a>' +
      (x.st.key === 'done' && x.st.at && Date.now() - Date.parse(x.st.at) < 86400e3 ? '<button class="linkbtn" data-act="wishUpdate">' + I('download') + ' 更新 App 看看</button>' : '') +
      (['check', 'fail', 'nochange'].includes(x.st.key) && W().load() ? '<button class="linkbtn" data-act="wishRetry" data-n="' + x.number + '">' + I('edit') + ' 補充說明再試一次</button>' : '') + '</div></div>').join('')
      : '<div class="empty sm">還沒有許願</div>';
    // 有在處理的就每 30 秒自己更新
    if (items.limited) $('#wishList').insertAdjacentHTML('beforeend', '<div class="muted small">GitHub 暫時限制查詢次數，部分狀態看不到；連結 GitHub 後就不會。</div>');
    const busy = items.some((x) => ['queued', 'working'].includes(x.st.key) && Date.now() - Date.parse(x.st.at || x.created) < 3 * 3600e3);
    if (busy && !items.limited) wishPoll = setTimeout(function tick() { if (!$('#wishList')) return; if (document.visibilityState === 'visible') loadWishList(); else wishPoll = setTimeout(tick, 90000); }, W().load() ? 60000 : 120000);
  }
  function wishTokenModal() {
    const a = W().load();
    openModal('<h3>連結 GitHub</h3>' +
      '<ol class="help wish-steps">' +
      '<li>手機瀏覽器先登入 GitHub（帳號要在允許名單裡）。</li>' +
      '<li>按下面「產生鑰匙」，頁面已經幫你勾好權限、填好名稱。</li>' +
      '<li><b>Expiration</b> 選 <b>No expiration</b>（或 1 年），拉到最下面按綠色 <b>Generate token</b>。</li>' +
      '<li>複製 <code>ghp_</code> 開頭那一串，回來貼在這裡。</li></ol>' +
      '<a class="btn block" href="' + W().TOKEN_URL + '" target="_blank" rel="noopener">' + I('ext') + ' 產生鑰匙（開 GitHub）</a>' +
      '<label class="lbl">貼上鑰匙</label><input id="wTok" type="password" autocomplete="off" placeholder="ghp_…">' +
      '<p class="muted small">鑰匙只存在這支手機，不會放進行程、備份或同步；權限只能開需求、留言。</p><div id="wTokMsg" class="small"></div>' +
      '<div class="row gap">' + (a ? '<button class="btn danger" data-mact="forget">移除鑰匙</button>' : '') + '<span class="grow"></span><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">連結</button></div>', {
      ok: async () => {
        const msg = $('#wTokMsg'); msg.textContent = '確認中…';
        try {
          const r = await W().verify($('#wTok').value);
          W().store(r);
          if (!r.allowed) { msg.innerHTML = '<b class="warn">已連結 ' + esc(r.login) + '，但這個帳號不在允許名單，送出的需求不會被處理。請 Ken 把它加進名單。</b>'; return; }
          closeModal(); toast('已連結 ' + r.login); renderPanel(true);
        } catch (e) { msg.innerHTML = '<b class="warn">' + esc(e.message) + '</b>'; }
      },
      forget: () => { W().store(null); closeModal(); toast('已移除這支手機上的 GitHub 鑰匙'); renderPanel(true); },
    });
  }
  async function wishSend() {
    const title = ($('#wTitle').value || '').trim(), what = ($('#wWhat').value || '').trim();
    if (title.length < 2) { toast('先寫一句話說明'); $('#wTitle').focus(); return; }
    const kind = (WISH_KINDS.find((k) => k[0] === (S.ui.wishKind || 'feat')) || WISH_KINDS[0])[1];
    const full = '【' + kind + '】' + (what || title);
    const info = 'v' + VERSION + ' · ' + innerWidth + '×' + innerHeight + ' · 主題 ' + (trip().theme || 'auto') + (isMobile() ? ' · 手機' : ' · 電腦');
    const a = W().load();
    if (!a) { window.open(W().newIssueUrl(title, full, info), '_blank', 'noopener'); S.ui.wishTitle = ''; S.ui.wishWhat = ''; return; }
    const b = $('[data-act=wishSend]'); if (b) { b.disabled = true; b.textContent = '送出中…'; }
    try {
      const it = await W().create(title, full, '', info);
      S.ui.wishTitle = ''; S.ui.wishWhat = ''; S.ui.wishCache = null;
      // GitHub 對沒有權限的人會默默忽略標籤 → 流程不會啟動，要講清楚
      if (!(it.labels || []).some((l) => (l.name || l) === 'claude')) {
        openModal('<h3>需求已建立，但還不會被處理</h3><p>你的 GitHub 帳號還不是這個專案的協作者，加不上「claude」標籤，Claude 不會開始改。</p><p class="muted small">請 Ken 到 GitHub 專案的 Settings → Collaborators 邀請你，你接受邀請後，在下面清單按「補充說明再試一次」就會開始。</p>' +
          '<div class="row gap"><a class="btn" href="' + esc(it.html_url) + '" target="_blank" rel="noopener">' + I('ext') + ' 看這則需求</a><span class="grow"></span><button class="btn primary" data-mact="close">知道了</button></div>', {});
      } else toast('已送出 #' + it.number + '，大約 5–15 分鐘，進度看下面', 6000);
      renderPanel(true);
    } catch (e) {
      if (b) { b.disabled = false; b.innerHTML = I('wish') + ' 送出'; }
      toast(e.status === 401 ? 'GitHub 鑰匙失效了，請重新連結' : e.status === 403 || e.status === 404 ? '這個帳號沒有權限開需求（要在允許名單、也是協作者）' : '送不出去：' + e.message, 7000);
    }
  }
  function wishRetryModal(n) {
    openModal('<h3>補充說明再試一次</h3><p class="muted small">寫下哪裡不對、希望怎麼改，Claude 會帶著這段再做一次。</p><textarea id="wMore" rows="4" maxlength="2000"></textarea>' +
      '<div class="row gap"><span class="grow"></span><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">送出</button></div>', {
      ok: async () => {
        const v = $('#wMore').value.trim(); if (!v) { toast('先寫一下要補充什麼'); return; }
        try {
          await W().retry(n, v);
          S.ui.wishLocal = { ...(S.ui.wishLocal || {}), [n]: Date.now() };
          closeModal(); toast('已請 Claude 再試一次'); setTimeout(loadWishList, 1500);
        } catch (e) { toast(e.status === 403 || e.status === 404 ? '沒有權限重跑（要是專案協作者）' : '送不出去：' + e.message, 6000); }
      },
    });
  }
  /* ---------- 配對其他裝置：一個 QR code 帶走所有同步中的旅程 ---------- */
  /** 解析共同編輯連結（?join=）或配對連結（?pair=），回傳 { ids, cfg } */
  function parseSyncLink(text) {
    const m = String(text || '').match(/https?:\/\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/);
    if (!m) return null;
    let u; try { u = new URL(m[0]); } catch (e) { return null; }
    const ids = (u.searchParams.get('pair') || u.searchParams.get('join') || '').split(',').map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_-]{6,40}$/.test(x)).slice(0, 30);
    if (!ids.length) return null;
    let cfg = null;
    const hm = u.hash.match(/^#fb=([A-Za-z0-9_-]+)/);
    try { if (hm) cfg = JSON.parse(new TextDecoder().decode(C.b64urlDecode(hm[1]))); } catch (e) { /* 壞掉就用本機設定 */ }
    return { ids, cfg: SY.parseConfig(cfg) || settings().fbConfig };
  }
  async function joinFromLink(text) {
    const r = parseSyncLink(text);
    if (!r) { modalMsg('看不懂這個連結', '請用電腦「分享 → 配對其他裝置」的 QR code，或「共同編輯連結」。'); return false; }
    if (!r.cfg) { modalMsg('無法加入', '連結缺少同步設定。'); return false; }
    const mine = settings().fbConfig;
    if (mine && mine.projectId !== r.cfg.projectId) { modalMsg('同步設定不同', '這個連結用的是另一個 Firebase 專案（' + esc(r.cfg.projectId) + '），跟這台的設定（' + esc(mine.projectId) + '）不一樣。請先在設定裡改成同一組。'); return false; }
    toast('正在載入共用行程…', 8000);
    try { await SY.init(r.cfg); } catch (e) { modalMsg('連不上同步服務', esc(e.message)); return false; }
    if (!settings().fbConfig) settings().fbConfig = r.cfg;
    const got = [], bad = [];
    for (const id of r.ids) {
      try {
        const cur = S.data.trips.find((x) => x.id === id);
        if (cur && cur.acct) { got.push(cur); continue; } // 這趟已用帳號同步：每趟只走一種
        const raw = await SY.fetchOnce(id);
        if (cur) { // 這台已經有這一趟：交給 reconcile，兩邊不同就都留著
          cur.synced = true; delete cur.localOnly; got.push(cur); watchTrip(cur); reconcile(cur, raw, raw.updatedAt, false); continue;
        }
        const remote = C.sanitizeTrip(raw);
        remote.id = id; remote.synced = true; remote.theme = 'auto'; setBase(remote, remote.updatedAt, revOf(raw), raw); // 不沿用對方的主題配色
        S.data.trips.push(remote); revive(id); watchTrip(remote); got.push(remote);
      } catch (e) { bad.push(id); }
    }
    if (!got.length) { modalMsg('無法加入共用行程', bad.length ? '找不到這些旅程，可能電腦那邊已停止同步。' : ''); return false; }
    S.data.current = got[0].id; save({ silent: true, fromRemote: true }); renderAll(true);
    toast(got.length === 1 ? '已加入共用行程「' + got[0].name + '」' : '已配對 ' + got.length + ' 趟旅程' + (bad.length ? '（' + bad.length + ' 趟找不到）' : ''), 6000);
    return true;
  }
  function pairUrl() {
    const ids = S.data.trips.filter((x) => x.synced).map((x) => x.id);
    return baseUrl() + '?pair=' + ids.join(',') + '#fb=' + C.b64urlEncode(new TextEncoder().encode(JSON.stringify(settings().fbConfig)));
  }
  async function pairModal() {
    const fb = settings().fbConfig;
    if (!fb) { modalMsg('還沒設定同步', '先到「設定」貼上 Firebase 設定，這台才能配對其他裝置。'); return; }
    const off = S.data.trips.filter((x) => !x.synced && !x.acct && !x.conflictOf && (x.places.length || x.flights)); // 帳號旅程不走連結同步
    const on = S.data.trips.filter((x) => x.synced);
    const draw = async () => {
      const box = $('#pairQR'); if (!box) return;
      if (!S.data.trips.some((x) => x.synced)) { box.innerHTML = '<div class="empty sm">還沒有旅程開啟同步</div>'; return; }
      try {
        const Z = await loadZX();
        const svg = new Z.BrowserQRCodeSvgWriter().write(pairUrl(), 240, 240);
        svg.setAttribute('class', 'qr'); box.innerHTML = ''; box.appendChild(svg);
      } catch (e) { box.innerHTML = '<div class="empty sm">產生 QR code 失敗，改用「複製配對連結」</div>'; }
    };
    openModal('<h3>配對其他裝置</h3>' +
      '<p class="muted small">在手機的旅遊地圖 App 裡：設定 →「掃描配對 QR code」，對準下面的圖。同步中的旅程會一次帶過去，之後兩邊即時更新。</p>' +
      '<div id="pairQR" class="pair-qr"></div>' +
      '<div class="muted small">會帶過去：' + (on.length ? on.map((x) => esc(x.name)).join('、') : '（無）') + '</div>' +
      (off.length ? '<button class="btn block" data-mact="all" style="margin-top:8px">' + I('cloud') + ' 先把其他 ' + off.length + ' 趟也開啟同步</button>' : '') +
      '<div class="row gap" style="margin-top:10px"><button class="btn" data-mact="copy">' + I('copy') + ' 複製配對連結</button><span class="grow"></span><button class="btn primary" data-mact="close">完成</button></div>', {
      copy: () => { if (!S.data.trips.some((x) => x.synced)) { toast('還沒有旅程開啟同步'); return; } copyText(pairUrl()); },
      all: async () => {
        try {
          await SY.init(fb);
          for (const x of off) { x.synced = true; if (typeof x.syncBase !== 'number') x.syncBase = -1; watchTrip(x); }
          save({ silent: true }); updateBadge(); toast('已開啟 ' + off.length + ' 趟旅程的同步'); pairModal();
        } catch (e) { modalMsg('同步失敗', esc(e.message)); }
      },
    });
    draw();
  }
  /** 用相機掃配對 QR code（主畫面的 App 裡也能用，不會跑去 Safari） */
  let scanStop = null; // 關視窗時（任何方式）都要停掉相機和解碼迴圈
  async function scanPairModal() {
    let reader = null, cancelled = false;
    const stop = () => { cancelled = true; try { if (reader) reader.reset(); } catch (e) { /* 已停止 */ } reader = null; scanStop = null; };
    scanStop = stop;
    openModal('<h3>掃描配對 QR code</h3><p class="muted small">在電腦上按「分享 → 配對其他裝置」，把手機對準畫面上的 QR code。</p>' +
      '<div class="scan-box"><video id="scanV" playsinline muted></video></div><div id="scanMsg" class="muted small">開啟相機中…</div>' +
      '<label class="lbl">或貼上配對連結／共同編輯連結</label><div class="row gap"><input id="pairTxt" class="grow" placeholder="https://…?pair=…"><button class="btn" data-mact="paste">加入</button></div>' +
      '<div class="row end" style="margin-top:10px"><button class="btn" data-mact="close">取消</button></div>', {
      paste: async () => { const v = $('#pairTxt').value.trim(); if (!v) return; stop(); closeModal(); await joinFromLink(v); },
      close: () => { stop(); closeModal(); },
    });
    try {
      const Z = await loadZX();
      if (!$('#scanV')) return;
      if (cancelled || !$('#scanV')) return;
      reader = new Z.BrowserQRCodeReader();
      let done = false;
      await reader.decodeFromConstraints({ video: { facingMode: 'environment' } }, $('#scanV'), async (res) => {
        if (!res || done) return;
        if (!parseSyncLink(res.getText())) { const m = $('#scanMsg'); if (m) m.textContent = '這不是配對用的 QR code'; return; }
        done = true; stop(); closeModal(); await joinFromLink(res.getText());
      });
      if (cancelled || !$('#scanV')) { try { reader && reader.reset(); } catch (e) { /* */ } return; }
      const m = $('#scanMsg'); if (m) m.textContent = '對準 QR code…';
    } catch (e) {
      const m = $('#scanMsg'); if (m) m.innerHTML = '<b class="warn">開不了相機（' + esc(e.name === 'NotAllowedError' ? '沒有允許使用相機' : e.message || e.name) + '）。可以改貼連結。</b>';
    }
  }
  /* ---------- 設定裡的「這台同步中的旅程」：可個別停止同步 ---------- */
  function syncListHtml() {
    const on = S.data.trips.filter((x) => x.synced);
    if (!on.length) return settings().fbConfig ? '<div class="muted small sync-none">這台還沒有旅程開啟同步</div>' : '';
    return '<label class="lbl">' + I('cloud') + ' 這台同步中的旅程（' + on.length + '）</label><div class="sync-list">' +
      on.map((x) => '<div class="sync-row"><span class="sync-t"><b>' + esc(x.name) + '</b><small>' + x.places.length + ' 個地點' + (x.id === S.data.current ? ' · 目前這趟' : '') + '</small></span>' +
        '<button class="btn sm ghost" data-mact="unsync" data-id="' + esc(x.id) + '">停止同步</button></div>').join('') +
      '</div><div class="muted small">停止後只留在這台，資料不會刪除；其他裝置不再收到這台的修改。</div>';
  }
  function refreshSyncList() { const box = $('#syncList'); if (box) box.innerHTML = syncListHtml(); }
  function stopTripSync(id) {
    const x = S.data.trips.find((t) => t.id === id); if (!x || !x.synced) return;
    x.synced = false; cancelPush(x); SY.stop(x.id); save({ silent: true }); updateBadge(); renderTripSelect(); refreshSyncList();
    toast('已停止「' + x.name + '」的同步', 6000, { label: '復原', fn: async () => {
      if (!S.data.trips.includes(x)) { toast('這趟旅程已刪除，無法恢復同步'); return; }
      if (!settings().fbConfig) { toast('還沒設定 Firebase，無法恢復同步'); return; }
      try { await SY.init(settings().fbConfig); x.synced = true; if (typeof x.syncBase !== 'number') x.syncBase = -1; watchTrip(x); save({ silent: true }); updateBadge(); renderTripSelect(); refreshSyncList(); toast('已恢復同步'); }
      catch (e) { x.synced = false; toast('恢復同步失敗：' + e.message); }
    } });
  }
  function settingsModal() {
    const s = settings(), t = trip();
    const nPl = t.places.length, nIn = t.places.filter((p) => p.day > 0).length;
    const form = () => ({ name: $('#sName').value, cur: $('#sCur').value, key: $('#sKey').value, fb: $('#sFb').value, nav: $('#sNav').value, photos: $('#sPhotos').checked, tiles: $('#sTiles').value, theme: ($('#modalBody .themeopt.on') || { dataset: {} }).dataset.theme });
    openModal('<h3>設定</h3>' +
      '<div id="sSummary" class="muted" style="font-size:13px;margin:4px 0 -4px">' + (t.days | 0) + ' 天 · ' + nPl + ' 個地點 · 已排入 ' + nIn + ' 個</div>' +
      '<button class="opt-row" data-act="openWish" style="margin-top:10px"><span class="opt-ic">' + I('wish') + '</span><span class="opt-t"><b>許願給 Claude</b><small>想改什麼直接寫，自動修改上線</small></span><span class="opt-go">' + I('next') + '</span></button>' +
      '<div class="row gap" style="margin-top:8px"><button class="btn grow" data-act="scanPair">' + I('camera') + ' 掃描配對 QR code</button>' + (s.fbConfig ? '<button class="btn grow" data-act="pairOpen">' + I('cloud') + ' 配對其他裝置</button>' : '') + '</div>' +
      '<div id="acctBox" style="margin-top:8px">' + acctBoxHtml() + '</div>' +
      '<div id="syncList">' + syncListHtml() + '</div>' +
      '<label class="lbl">旅程名稱</label><div class="row gap"><input id="sName" value="' + esc(t.name) + '" class="grow"></div>' +
      '<label class="lbl">' + I('theme') + ' 這趟旅程的主題風格（點一下預覽）</label>' + themePicker(t.theme || 'auto') +
      '<label class="lbl">' + I('money') + ' 花費幣別（顯示用，例如 ¥、JPY、NT$）</label><input id="sCur" value="' + esc(t.currency || '') + '" maxlength="5" placeholder="¥" style="width:120px">' +
      '<div class="row gap wrap" style="margin:8px 0"><button class="btn sm" data-mact="newTrip">＋ 新旅程</button><button class="btn sm" data-mact="dupTrip">複製這趟</button><button class="btn sm danger" data-mact="delTrip">刪除這趟</button></div><hr>' +
      '<label class="lbl">Google Maps API 金鑰（選填：大眾運輸實際班次＋更準的地名搜尋）</label>' +
      '<div class="row gap"><input id="sKey" type="password" autocomplete="off" placeholder="AIza…" value="' + esc(s.gkey) + '" class="grow"><button class="btn sm" data-mact="testKey">測試</button></div>' +
      '<div class="muted small" id="keyMsg">需啟用 Routes API 與 Places API (New)。請在 Google Cloud 限制「網站」為本工具網址並設每日上限，步驟見 <a href="https://github.com/kensu-1219/trip-map#google-金鑰選填" target="_blank" rel="noopener">README</a>。</div><hr>' +
      '<label class="lbl">Firebase 設定（選填：多人即時同步）</label>' +
      '<textarea id="sFb" rows="4" placeholder="把 Firebase 主控台的 const firebaseConfig = { … } 整段貼上">' + esc(s.fbConfig ? JSON.stringify(s.fbConfig, null, 1) : '') + '</textarea>' +
      '<div class="muted small" id="fbMsg">教學見 <a href="https://github.com/kensu-1219/trip-map#firebase-同步選填" target="_blank" rel="noopener">README</a>。</div><hr>' +
      '<label class="lbl">' + I('nav') + ' 導航用哪個地圖 App</label><select id="sNav">' + [['ask', '每次詢問'], ['apple', 'Apple 地圖'], ['google', 'Google 地圖']].map(([v, l]) => '<option value="' + v + '"' + ((s.navApp || 'ask') === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
      '<label class="check"><input type="checkbox" id="sPhotos"' + (s.photos !== false ? ' checked' : '') + '> 顯示地點照片（維基百科；有 Google 金鑰時用 Google 補）</label>' +
      '<label class="lbl">地圖樣式</label><select id="sTiles">' + [['auto', '自動（跟隨深色模式）'], ['osm', 'OpenStreetMap 標準（當地文字）'], ['carto', 'CARTO 清爽版'], ['dark', 'CARTO 深色']].map(([v, l]) => '<option value="' + v + '"' + (s.tiles === v ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
      '<div class="row gap wrap" style="margin-top:10px"><button class="btn sm" data-mact="help">' + I('text') + ' 使用說明</button>' + '<button class="btn sm" data-mact="clearCache">清除路線快取</button><button class="btn sm" data-mact="update">' + I('undo') + ' 檢查更新並重新整理</button><a class="btn sm" href="https://github.com/kensu-1219/trip-map/issues/new?template=claude-request.yml" target="_blank" rel="noopener">' + I('text') + ' 請 Claude 修改</a></div>' +
      '<div class="muted small">版本 ' + VERSION + ' · <a href="https://github.com/kensu-1219/trip-map/blob/main/CHANGELOG.md" target="_blank" rel="noopener">更新紀錄</a> · 資料存在這台裝置的瀏覽器' + (t.acct && A.user ? '＋你的帳號' : t.synced ? '＋Firebase' : '') + '</div>' +
      '<div class="row gap end"><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">儲存</button></div>', {
      ...acctActs(),
      update: () => checkUpdate(true),
      unsync: (b) => b && stopTripSync(b.dataset.id),
      testKey: async () => {
        const k = C.cleanKey($('#sKey').value); $('#sKey').value = k; const m = $('#keyMsg');
        if (!k) { m.textContent = '請先貼上金鑰'; return; }
        m.textContent = '測試中…';
        const r = await SV.testGoogleKey(k);
        const line = (ok, txt) => (ok ? I('check') : I('warn')) + ' ' + txt;
        const rt = r.routes.ok
          ? (r.routes.empty ? 'Routes API 可用（測試路段無班次資料）' : 'Routes API 可用：台北車站→台北101 大眾運輸 ' + C.fmtDur(r.routes.duration))
          : 'Routes API 失敗：' + esc(r.routes.error);
        const pl = r.places.ok ? 'Places API 可用' + (r.places.name ? '：找到「' + esc(r.places.name) + '」' : '') : 'Places API 失敗：' + esc(r.places.error);
        let html = line(r.routes.ok, rt) + '<br>' + line(r.places.ok, pl);
        if (!r.routes.ok || !r.places.ok) html += '<br>請確認兩個 API 都已啟用，且網站限制包含 ' + esc(location.origin) + '/*（設定後最多 5 分鐘生效）';
        html += '<br><small>註：Google 不提供日本的大眾運輸 API 資料，日本行程的大眾運輸會用估算。</small>';
        m.innerHTML = html;
      },
      ok: async () => {
        const f = form(), chg = (k) => f[k] !== f0[k]; // 只寫這次改過的欄位：視窗開著時別的分頁或同行者可能改了其他的
        const tripKey = () => JSON.stringify([t.name, t.currency || '']); // 設定視窗裡會改到行程本身的欄位（主題除外）
        const before = tripKey();
        if (chg('name')) t.name = f.name.trim().slice(0, 100) || t.name;
        const thSel = $('#modalBody .themeopt.on'); if (thSel && chg('theme')) t.theme = thSel.dataset.theme;
        if (chg('cur')) t.currency = ($('#sCur').value || '').trim().slice(0, 5);
        const newKey = C.cleanKey($('#sKey').value);
        if (chg('key') && newKey !== s.gkey) { s.gkey = newKey; s.gkeyAt = Date.now(); S.requested.clear(); S.legs = {}; }
        if (chg('photos')) s.photos = f.photos;
        if (chg('nav')) s.navApp = f.nav;
        const fbText = $('#sFb').value.trim();
        if (!chg('fb')) { /* 沒動過 */ } else if (fbText) {
          const cfg = SY.parseConfig(fbText);
          if (!cfg) { $('#fbMsg').innerHTML = I('warn') + ' 看不懂這段設定，需要包含 apiKey 和 projectId'; return; }
          s.fbConfig = cfg;
        } else s.fbConfig = null;
        if (chg('tiles') && s.tiles !== f.tiles) { s.tiles = $('#sTiles').value; setTiles(); }
        // 只換主題：存在這台就好，不更新時間、不推給同行者
        closeModal(); save(tripKey() === before ? { silent: true, localOnly: true } : undefined); renderAll(); startSync();
      },
      newTrip: () => { askText('新旅程', '旅程名稱', '', (name) => { const n = C.newTrip(name || '新旅程'); S.data.trips.push(n); S.data.current = n.id; save(); renderAll(true); }); },
      dupTrip: () => { const n = C.sanitizeTrip(JSON.parse(JSON.stringify(t))); n.id = C.uid(); n.name = t.name + '（副本）'; S.data.trips.push(n); S.data.current = n.id; closeModal(); save(); renderAll(); },
      delTrip: () => {
        const d = t.acct && A.user ? A.docs[t.id] : null;
        const gone = () => {
          SY.stop(t.id); cancelPush(t);
          bury([t]); S.data.trips = S.data.trips.filter((x) => x !== t);
          if (!S.data.trips.length) S.data.trips.push(C.newTrip('我的旅程'));
          S.data.current = S.data.trips[0].id; closeModal(); save({ silent: true }); renderAll(true); // silent：不要把切過去的那趟當成有修改推上去
        };
        const others = d ? d.members.length - 1 + d.pending.length : 0;
        openModal('<h3>刪除「' + esc(t.name) + '」？</h3><p>這趟旅程的 ' + t.places.length + ' 個地點會從這台裝置刪除。建議先到「分享」下載備份。</p>' +
          (d ? '<p class="muted small">這趟有放在你的帳號' + (others ? '，跟 ' + others + ' 人共用' : '') + '。只刪這台的話，雲端保留，之後可在設定的帳號區再下載。</p>' : '') +
          '<div class="row gap end wrap"><button class="btn" data-mact="close">取消</button>' +
          (d && d.isOwner ? '<button class="btn danger" data-mact="cloud">連雲端一起刪除</button>' : '') +
          '<button class="btn danger" data-mact="ok">' + (d ? '只刪這台' : '刪除') + '</button></div>', {
          ok: () => { if (t.acct) acctHidden()[t.id] = Date.now(); gone(); },
          cloud: () => {
            confirmModal('從帳號永久刪除？', '「' + esc(t.name) + '」會從雲端刪除' + (others ? '，共用的 ' + others + ' 人之後收不到更新（他們手機上已下載的副本會留著）' : '') + '。無法復原。', '永久刪除', async () => {
              try { await TA().remove(t.id); t.acct = false; gone(); toast('已刪除'); } catch (e) { toast('刪除失敗：' + acctErrText(e), 6000); }
            }, true);
          },
        });
      },
      help: () => helpModal(),
      clearCache: () => { SV.clearRouteCache(); S.legs = {}; S.requested.clear(); toast('已清除'); renderAll(); },
    });
    const f0 = form();
    acctPreload();
  }

  /* ---------- Modal / Toast ---------- */
  let modalActs = {};
  let modalSticky = false; // 重要提醒：點旁邊或 Esc 不關，要按按鈕
  function openModal(html, acts, sticky) {
    modalActs = acts || {}; modalSticky = !!sticky;
    $('#modalBody').innerHTML = html;
    $('#modal').hidden = false;
    const f = $('#modalBody input:not([readonly]), #modalBody textarea');
    if (f && window.innerWidth >= 900) f.focus();
  }
  function closeModal() {
    if (scanStop) scanStop();
    // 視窗裡有相機畫面（掃 QR code）就先把相機關掉
    document.querySelectorAll('#modalBody video').forEach((v) => { try { (v.srcObject && v.srcObject.getTracks ? v.srcObject.getTracks() : []).forEach((tr) => tr.stop()); v.srcObject = null; } catch (e) { /* 已關 */ } });
    const hadTheme = !!$('#modalBody .themepick'); $('#modal').hidden = true; $('#modalBody').innerHTML = ''; modalActs = {}; modalSticky = false; setTimeout(() => { settle(); showConflicts(); }, 0); if (hadTheme) { applyTheme(); renderMap(false); } }
  function modalMsg(title, html) { openModal('<h3>' + title + '</h3><p>' + html + '</p><div class="row end"><button class="btn primary" data-mact="close">好</button></div>'); }
  function askText(title, label, def, cb) {
    openModal('<h3>' + esc(title) + '</h3><label class="lbl">' + esc(label) + '</label><input id="askIn" value="' + esc(def) + '"><div class="row gap end"><button class="btn" data-mact="close">取消</button><button class="btn primary" data-mact="ok">確定</button></div>',
      { ok: () => { const v = $('#askIn').value.trim(); closeModal(); cb(v || def); } });
    const i = $('#askIn'); if (i) { i.focus(); i.select(); i.addEventListener('keydown', (e) => { if (e.key === 'Enter') modalActs.ok(); }); }
  }
  let toastT = null;
  function toast(msg, ms, action) {
    const el = $('#toast'); el.textContent = ''; const sp = document.createElement('span'); sp.textContent = msg; el.appendChild(sp); el.hidden = false;
    el.classList.toggle('has-btn', !!action);
    if (action) {
      const b = document.createElement('button'); b.textContent = action.label;
      b.addEventListener('click', () => { el.hidden = true; action.fn(); });
      el.appendChild(b);
    }
    clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, ms || (action ? 6000 : 2600));
  }

  /* ---------- 復原 ---------- */
  const undoStack = [];
  function snapshot() {
    const t = trip();
    undoStack.push({ id: t.id, json: JSON.stringify(t), gen: G.gen[t.id] || 0 });
    if (undoStack.length > 15) undoStack.shift();
  }
  function undo() {
    const u = undoStack.pop(); if (!u) return;
    const i = S.data.trips.findIndex((x) => x.id === u.id);
    const restored = JSON.parse(u.json);
    // 之後收到過同行者（或另一個分頁）的內容：整份復原會把對方的修改一起拿掉，改請他用版本紀錄
    if (i >= 0 && (G.gen[u.id] || 0) !== u.gen) { toast('同行者剛更新過，不能直接復原。可到「分享 → 版本紀錄」找回', 7000); return; }
    if (i >= 0) { const c = S.data.trips[i]; putContent(c, restored, Object.assign(keepFlags(c), { updatedAt: c.updatedAt })); } else { S.data.trips.push(restored); revive(restored.id); }
    S.data.current = u.id; save(); renderAll(); toast('已復原');
  }
  const undoAct = { label: '復原', fn: undo };

  /* ---------- 底部面板 ---------- */
  /* 手機：可拖曳的底部面板。狀態名稱：mini（只剩分頁列）、peek、half、full */
  const isMobile = () => window.innerWidth < 900;
  function sheetSnaps() {
    const vh = window.innerHeight, top = $('#topbar').getBoundingClientRect().height;
    return { mini: 74, peek: Math.round(vh * 0.3), half: Math.round(vh * 0.52), full: vh - top - 8 };
  }
  function applySheetH(h, animate) {
    const p = $('#panel');
    const sn = sheetSnaps();
    h = Math.max(sn.mini, Math.min(sn.full, Math.round(h)));
    p.classList.toggle('dragging', !animate);
    p.style.height = h + 'px';
    const state = Object.entries(sn).reduce((a, b) => (Math.abs(b[1] - h) < Math.abs(a[1] - h) ? b : a))[0];
    p.classList.remove('mini', 'peek', 'half', 'full'); p.classList.add(state);
    document.documentElement.style.setProperty('--sheet-h', h + 'px');
    return state;
  }
  function setSheet(state) {
    if (!isMobile()) return;
    const sn = sheetSnaps();
    applySheetH(sn[state] || sn.half, true);
    S.data.flags.sheet = state; save({ silent: true });
    clearTimeout(setSheet.t); setSheet.t = setTimeout(() => map.invalidateSize(), 280);
  }
  function bindSheetDrag() {
    const p = $('#panel');
    let startY = 0, startH = 0, dragging = false, moved = false, lastY = 0, lastT = 0, vel = 0, pid = null;
    const down = (e) => {
      if (!isMobile()) return;
      if (e.target.closest('#tabs') && e.pointerType === 'mouse' && e.button !== 0) return;
      startY = lastY = e.clientY; startH = p.getBoundingClientRect().height; lastT = performance.now();
      dragging = true; moved = false; vel = 0; pid = e.pointerId;
    };
    const move = (e) => {
      if (!dragging || e.pointerId !== pid) return;
      const dy = e.clientY - startY;
      if (!moved && Math.abs(dy) < 8) return;
      if (!moved) moved = true;
      const now = performance.now();
      vel = (e.clientY - lastY) / Math.max(1, now - lastT); lastY = e.clientY; lastT = now;
      applySheetH(startH - dy, false);
      e.preventDefault();
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      if (!moved) return;
      const sn = sheetSnaps();
      const h = p.getBoundingClientRect().height;
      // 甩動：往上快速 → 下一個較高的段，往下快速 → 較低的段
      const order = ['mini', 'peek', 'half', 'full'];
      let target = order.reduce((a, b) => (Math.abs(sn[b] - h) < Math.abs(sn[a] - h) ? b : a));
      if (Math.abs(vel) > 0.6) {
        const sorted = order.filter((k) => (vel < 0 ? sn[k] > h : sn[k] < h));
        target = vel < 0 ? (sorted[0] || 'full') : (sorted[sorted.length - 1] || 'mini');
      }
      setSheet(target);
      p._justDragged = Date.now();
    };
    for (const el of [$('#sheetHandle'), $('#tabs')]) {
      el.addEventListener('pointerdown', down);
      el.style.touchAction = 'none';
    }
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    // 拖曳完不要觸發分頁點擊
    $('#tabs').addEventListener('click', (e) => { if (p._justDragged && Date.now() - p._justDragged < 350) e.stopImmediatePropagation(); }, true);
    window.addEventListener('resize', () => { if (isMobile()) setSheet(S.data.flags.sheet || 'half'); else { p.style.height = ''; map.invalidateSize(); } });
  }

  /* ---------- 站點拖曳排序（排序模式） ---------- */
  function bindStopDrag() {
    const body = $('#tabBody');
    let dg = null;
    body.addEventListener('pointerdown', (e) => {
      const g = e.target.closest('.grip'); if (!g) return;
      const row = g.closest('.stop'); const day = row.closest('.day');
      const rows = [...day.querySelectorAll('.stop.can-drag')];
      dg = { row, rows, id: row.dataset.id, y0: e.clientY, s0: body.scrollTop, rects: rows.map((r) => r.getBoundingClientRect()), from: rows.indexOf(row), to: rows.indexOf(row), pid: e.pointerId };
      row.classList.add('dragging'); S.ui.dragging = true;
      try { g.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
      e.preventDefault();
    });
    const mark = () => {
      dg.rows.forEach((r) => r.classList.remove('drop-before', 'drop-after'));
      if (dg.to === dg.from) return;
      const tgt = dg.rows[dg.to];
      tgt.classList.add(dg.to > dg.from ? 'drop-after' : 'drop-before');
    };
    window.addEventListener('pointermove', (e) => {
      if (!dg || e.pointerId !== dg.pid) return;
      const scrollD = body.scrollTop - dg.s0;
      const dy = e.clientY - dg.y0 + scrollD;
      dg.row.style.transform = 'translateY(' + dy + 'px)';
      const r0 = dg.rects[dg.from];
      const mid = r0.top + r0.height / 2 + dy;
      // 新位置＝其他站中「中線在拖曳列中線之上」的數量
      let to = 0;
      dg.rects.forEach((r, i) => { if (i !== dg.from && r.top + r.height / 2 < mid) to++; });
      dg.to = to; mark();
      // 靠近邊緣自動捲動
      // 只在手指往邊緣移動時捲，上緣要扣掉黏在上面的分頁列
      const br = body.getBoundingClientRect(), tb = $('#tabs').getBoundingClientRect();
      const top = Math.max(br.top, tb.bottom <= br.top + 80 ? tb.bottom : br.top);
      const goingUp = e.clientY < (dg.lastY == null ? e.clientY + 1 : dg.lastY), goingDown = e.clientY > (dg.lastY == null ? e.clientY - 1 : dg.lastY);
      dg.lastY = e.clientY;
      if (goingUp && e.clientY < top + 36) body.scrollTop -= 12; else if (goingDown && e.clientY > br.bottom - 40) body.scrollTop += 12;
      e.preventDefault();
    }, { passive: false });
    const end = () => {
      S.ui.dragging = false; settleSoon();
      if (!dg) return;
      const { from, to, id } = dg;
      dg.row.style.transform = ''; dg.row.classList.remove('dragging');
      dg.rows.forEach((r) => r.classList.remove('drop-before', 'drop-after'));
      dg = null;
      if (from === to) return;
      snapshot();
      const t = trip(); const p = t.places.find((x) => x.id === id);
      const stops = C.dayStops(t, p.day);
      stops.splice(from, 1); stops.splice(to, 0, p);
      stops.forEach((s2, k) => { s2.order = k; });
      save(); renderPanel(true); renderMap(false);
      toast('已調整順序', 4000, undoAct);
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  /* ================= 綁定事件 ================= */
  function renderTripSelect() {
    $('#tripSelect').innerHTML = S.data.trips.map((t) => '<option value="' + t.id + '"' + (t.id === S.data.current ? ' selected' : '') + '>' + (t.acct ? '☁ ' : t.synced ? '⟲ ' : '') + esc(t.name) + '（' + t.places.length + '）</option>').join('') + '<option value="__new">＋ 新增旅程…</option>';
  }
  let lastTripId = '';
  function renderAll(fit) {
    if (lastTripId && lastTripId !== S.data.current) { S.ui.nearby = null; if (nearbyLayer) nearbyLayer.clearLayers(); S.ui.results = null; S.ui.addMsg = ''; }
    lastTripId = S.data.current;
    { const t0 = trip(); const n = C.hotelsToNights(t0); if (n) { save(); toast('已把 ' + n + ' 間排進行程的住宿改成「那晚住這裡」，隔天會從這裡出發', 6000); } }
    applyTheme(); renderTripSelect(); renderPanel(true); renderMap(!!fit); updateBadge();
    clearTimeout(airT); airT = setTimeout(() => fixAirportSpots(trip()), 800); }
  let airT = null;

  function bind() {
    $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (!b) return; switchTab(b.dataset.tab); });
    $('#sheetHandle').addEventListener('click', () => {
      const p = $('#panel');
      if (p._justDragged && Date.now() - p._justDragged < 350) return;
      setSheet(p.classList.contains('mini') || p.classList.contains('peek') ? 'half' : p.classList.contains('half') ? 'full' : 'mini');
    });
    bindSheetDrag();
    bindStopDrag();
    bindNavLinks();
    bindListSync();
    $('#tripSelect').addEventListener('change', (e) => {
      if (e.target.value === '__new') { renderTripSelect(); askText('新旅程', '旅程名稱', '', (name) => { const n = C.newTrip(name || '新旅程'); S.data.trips.push(n); S.data.current = n.id; save(); renderAll(true); }); return; }
      S.data.current = e.target.value; S.ui.dayFilter = todayIndex(trip()) || 0; S.ui.measure = { a: '', b: '' }; S.ui.catFilter = ''; save({ silent: true }); renderAll(true); fixAirportSpots(trip());
    });
    $('#btnSettings').addEventListener('click', settingsModal);
    $('#syncBadge').addEventListener('click', () => { if (trip().acct || A.invites.length) acctModal(); });
    document.addEventListener('change', (e) => { if (e.target && e.target.id === 'acctAuto') { acctSettings().auto = e.target.checked; save({ silent: true, localOnly: true }); if (e.target.checked) acctSweep(); } });
    $('#btnShare').addEventListener('click', shareModal);
    $('#btnFit').addEventListener('click', () => fitTo(allPoints(trip())));
    $('#btnLocate').addEventListener('click', locate);
    $('#fileInput').addEventListener('change', (e) => { const fs = Array.from(e.target.files || []); e.target.value = ''; importFiles(fs); });
    $('#ticketInput').addEventListener('change', (e) => { const f = (e.target.files || [])[0]; e.target.value = ''; if (f) importTicket(f); });
    $('#modal').addEventListener('click', (e) => {
      if (e.target.id === 'modal') { if (!modalSticky) closeModal(); return; }
      const co = e.target.closest('.catopt');
      if (co) { co.parentElement.querySelectorAll('.catopt').forEach((x) => x.classList.toggle('on', x === co)); return; }
      const th = e.target.closest('.themeopt');
      if (th) { th.parentElement.querySelectorAll('.themeopt').forEach((x) => x.classList.toggle('on', x === th)); applyTheme(th.dataset.theme); return; }
      const b = e.target.closest('[data-mact]'); if (!b) return;
      const a = b.dataset.mact;
      if (a === 'close' && !modalActs.close) closeModal(); else if (modalActs[a]) modalActs[a](b);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('#modal').hidden) { if (!modalSticky) closeModal(); } else if (S.ui.pick) setPick(null); } });
    // 拖放匯入
    document.addEventListener('dragover', (e) => { e.preventDefault(); });
    // 另一個分頁（例如書籤按鈕開的）改了資料 → 這個分頁跟著更新，避免舊分頁之後存檔把它蓋掉
    window.addEventListener('storage', (e) => {
      if (e.key !== STORE_KEY) return;
      if (!pullTabs(e.newValue)) return;
      const now = Date.now(); G.redo = (G.redo || []).filter((x) => now - x < 10000); // 保險：10 秒內最多回寫 10 次，兩個分頁不會互相寫個不停
      if (G.redo.length < 10) { G.redo.push(now); save({ silent: true, localOnly: true }); }
      afterPull();
    });
    const imeEnd = () => { G.ime = false; if (G.redraw) setTimeout(renderExt, 0); };
    $('#tabBody').addEventListener('compositionstart', () => { G.ime = true; });
    $('#tabBody').addEventListener('compositionend', imeEnd);
    $('#tabBody').addEventListener('focusout', imeEnd);
    window.addEventListener('online', () => { G.fail = {}; S.data.trips.forEach(pushSoon); });
    // 許願表單：打字當下就記住（面板重畫也不會清掉）
    document.addEventListener('input', (e) => {
      if (e.target.id === 'wTitle') S.ui.wishTitle = e.target.value;
      else if (e.target.id === 'wWhat') S.ui.wishWhat = e.target.value;
    });
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      // 只在離開前停在「新增」頁時提示，避免每次切回來都跳
      if (hiddenAt && Date.now() - hiddenAt > 2000 && S.ui.tab === 'add' && $('#modal').hidden) toast('剛從 Google 地圖複製了連結？', 8000, { label: '貼上加入', fn: pasteAdd });
    });
    document.addEventListener('drop', (e) => { e.preventDefault(); const fs = Array.from(e.dataTransfer.files || []); if (fs.length) importFiles(fs); });

    const onAct = (e) => {
      const el = e.target.closest('[data-act]'); if (!el) return;
      const act = el.dataset.act, id = el.dataset.id, t = trip();
      if (el.tagName === 'SELECT' && e.type === 'click') return;
      if (el.tagName === 'A' && act !== 'focus') return;
      if (act === 'focus') { e.preventDefault(); }
      switch (act) {
        case 'days': t.days = Math.max(1, Math.min(60, t.days + +el.dataset.d)); if (S.ui.dayFilter > t.days) S.ui.dayFilter = 0; save(); renderAll(); break;
        case 'filter': {
          S.ui.dayFilter = +el.dataset.d; renderPanel(true); renderMap(true);
          if (el.classList.contains('day-pick')) { const dy = document.querySelector('.day[data-day="' + S.ui.dayFilter + '"]'); if (dy) dy.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
          break;
        }
        case 'autoplan': autoplan(); break;
        case 'restorePlan': restorePlan(); break;
        case 'setHome': setHomeModal(); break;
        case 'itinToggle': S.ui.itinOpen = !S.ui.itinOpen; if (!S.ui.itinOpen) S.ui.itin = null; renderPanel(true); if (S.ui.itinOpen) setTimeout(() => { const x = $('#itinInput'); if (x) x.focus(); }, 50); break;
        case 'ticket': $('#ticketInput').click(); break;
        case 'ticketPaste': ticketPasteModal(); break;
        case 'setupToggle': { const t = trip(); try { localStorage.setItem('tripmap.setup.' + t.id, planSetupOpen(t) ? '0' : '1'); } catch (e) { /* 私密模式 */ } renderAll(true); break; }
        case 'setBase': setBaseModal(0); break;
        case 'setAirport': setAirportModal(el.dataset.k); break;
        case 'dayHotel': setBaseModal(+el.dataset.d); break;
        case 'dayMenu': dayMenu(+el.dataset.d); break;
        case 'up': moveInDay(id, -1); break;
        case 'down': moveInDay(id, 1); break;
        case 'edit': map.closePopup(); editPlace(id); break;
        case 'focus': { const p = findPoint(t, id); if (p) { if (window.innerWidth < 900) setSheet('peek'); setTimeout(() => { map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15)); markerLayer.eachLayer((m) => { if (m.options.title === p.name) m.openPopup(); }); }, 280); } break; }
        case 'mode': t.legModes[el.dataset.key] = el.dataset.mode; save(); renderPanel(true); renderMap(false); break;
        case 'legEdit': legEditModal(el.dataset.key); break;
        case 'toDay': {
          const p = t.places.find((x) => x.id === el.dataset.id); if (!p) break;
          if (map) map.closePopup();
          askDayFor([p], false, p.day ? '「' + esc(p.name) + '」改到哪一天' : '把「' + esc(p.name) + '」加到哪一天');
          break;
        }
        case 'pasteAdd': pasteAdd(); break;
        case 'bmHint': e.preventDefault(); toast('請按住這顆拖到瀏覽器的書籤列', 4000); break;
        case 'pickForDay': pickForDayModal(+el.dataset.d); break;
        case 'addToDay': S.ui.addDay = +el.dataset.d; S.ui.results = null; S.ui.addMsg = ''; switchTab('add'); setTimeout(() => { const ai = $('#addInput'); if (ai) ai.focus(); }, 60); break;
        case 'addDayCancel': S.ui.addDay = 0; renderPanel(true); break;
        case 'measureOpen': switchTab('measure'); break;
        case 'measureBack': switchTab('places'); break;
        case 'addGo': handleAddInput(); break;
        case 'pickAdd': setPick('add'); break;
        case 'pickResult': {
          const r = S.ui.results.list[+el.dataset.i];
          addPlaces([{ name: r.name, lat: r.lat, lng: r.lng, address: r.address, url: r.url || '', cat: r.cat || '', hoursWeek: r.hoursWeek || null }]);
          S.ui.results = null; S.ui.addMsg = ''; const ai = $('#addInput'); if (ai) ai.value = ''; renderPanel(); break;
        }
        case 'import': $('#fileInput').click(); break;
        case 'clearPlaces':
          openModal('<h3>刪除全部 ' + t.places.length + ' 個地點？</h3><p>無法復原。</p><div class="row gap end"><button class="btn" data-mact="close">取消</button><button class="btn danger" data-mact="ok">全部刪除</button></div>',
            { ok: () => { snapshot(); t.places = []; t.legModes = {}; closeModal(); save(); renderAll(); toast('已刪除全部地點', 8000, undoAct); } });
          break;
        case 'pickA': setPick('a'); break;
        case 'pickB': setPick('b'); break;
        case 'swap': S.ui.measure = { a: S.ui.measure.b, b: S.ui.measure.a }; renderPanel(); renderMap(false); break;
        case 'measureFrom': S.ui.measure.a = id; map.closePopup(); switchTab('measure'); break;
        case 'measureTo': S.ui.measure.b = id; map.closePopup(); switchTab('measure'); break;
        case 'cancelPick': setPick(null); break;
        case 'sample': loadSample(); break;
        case 'help': helpModal(); break;
        case 'itinParse': itinParse(); break;
        case 'itinRun': itinRun(); break;
        case 'itinReset': S.ui.itin = null; S.ui.itinOpen = true; renderPanel(); break;
        case 'itinView': S.ui.itin = null; S.ui.dayFilter = 0; switchTab('plan'); renderMap(true); break;
        case 'nearbyFrom': { const p = findPoint(t, id); if (p) { map.closePopup(); S.ui.nearby = { origin: { id: p.id, name: p.name, lat: p.lat, lng: p.lng }, kind: '', list: null }; switchTab('add'); } break; }
        case 'nearbyCenter': { const c = map.getCenter(); S.ui.nearby = { origin: { id: '', name: '地圖中心', lat: c.lat, lng: c.lng }, kind: '', list: null }; renderPanel(); break; }
        case 'nearbyKind': runNearby(el.dataset.k); break;
        case 'nearbyAdd': { const r = S.ui.nearby.list[+el.dataset.i]; addPlaces([{ name: r.name, lat: r.lat, lng: r.lng, cat: r.cat, hoursWeek: r.hoursWeek || null, note: r.sub }], { fit: false }); r.added = true; renderPanel(true); break; }
        case 'nearbyClose': S.ui.nearby = null; nearbyLayer.clearLayers(); renderPanel(); break;
        case 'goMain': S.data.current = t.conflictOf; save({ silent: true, localOnly: true }); renderAll(true); break;
        case 'reorder': S.ui.reorder = !S.ui.reorder; renderPanel(true); break;
        case 'openDay': S.ui.open = S.ui.open || {}; S.ui.open[t.id + ':' + el.dataset.d] = true; renderPanel(true); break;
        case 'catFilter': S.ui.catFilter = el.dataset.c; renderPanel(true); break;
        case 'gotoToday': S.ui.dayFilter = +el.dataset.d; renderPanel(true); renderMap(true); break;
        case 'clAdd': clAdd(); break;
        case 'listSeg': S.ui.listSeg = el.dataset.k; renderPanel(); break;
        case 'wishKind': S.ui.wishTitle = ($('#wTitle') || {}).value || ''; S.ui.wishWhat = ($('#wWhat') || {}).value || ''; S.ui.wishKind = el.dataset.k; renderPanel(true); break;
        case 'wishToken': S.ui.wishTitle = ($('#wTitle') || {}).value || ''; S.ui.wishWhat = ($('#wWhat') || {}).value || ''; wishTokenModal(); break;
        case 'wishSend': wishSend(); break;
        case 'wishRefresh': S.ui.wishCache = null; loadWishList(); break;
        case 'wishRetry': wishRetryModal(+el.dataset.n); break;
        case 'wishUpdate': checkUpdate(true); break;
        case 'scanPair': closeModal(); scanPairModal(); break;
        case 'pairOpen': closeModal(); pairModal(); break;
        case 'openWish': closeModal(); S.ui.listSeg = 'wish'; switchTab('list'); break;
        case 'bkEdit': bookingModal(el.dataset.id); break;
        case 'bkOpen': S.ui.listSeg = 'book'; switchTab('list'); setTimeout(() => bookingModal(el.dataset.id), 50); break;
        case 'copyCode': copyText(el.dataset.code); break;
        case 'memAdd': { const v = ($('#memInput').value || '').trim().slice(0, 20); if (v && !t.members.includes(v) && t.members.length < 20) { t.members.push(v); save(); renderPanel(true); const mi = $('#memInput'); if (mi) mi.focus(); } break; }
        case 'memDel': { const n = el.dataset.name; if (t.expenses.some((e) => e.payer === n || e.split.includes(n))) { modalMsg('無法移除', esc(n) + ' 已經有支出紀錄，請先刪除相關的帳。'); break; } t.members = t.members.filter((m) => m !== n); save(); renderPanel(true); break; }
        case 'exAdd': exAdd(); break;
        case 'exDel': { snapshot(); t.expenses = t.expenses.filter((e) => e.id !== el.dataset.id); save(); renderPanel(true); toast('已刪除', 4000, undoAct); break; }
        case 'exShare': copyText(settleText(t)); break;
        case 'clToggle': { const c = t.checklist[+el.dataset.i]; if (c) { c.done = !c.done; save(); renderPanel(true); } break; }
        case 'clDel': { snapshot(); t.checklist.splice(+el.dataset.i, 1); save(); renderPanel(true); toast('已刪除', 4000, undoAct); break; }
        case 'clTemplate': clTemplate(); break;
        case 'clClearDone': snapshot(); t.checklist = t.checklist.filter((c) => !c.done); save(); renderPanel(true); toast('已清除勾選的項目', 4000, undoAct); break;
        case 'dismissBanner': S.data.flags.installDismissed = Date.now(); save({ silent: true }); renderPanel(true); break;
      }
    };
    document.addEventListener('click', onAct);
    $('#tabBody').addEventListener('change', (e) => {
      const el = e.target;
      if (el.id === 'startDate') { trip().startDate = el.value; save(); renderPanel(true); }
      else if (el.id === 'dayStart') { if (/^\d{2}:\d{2}$/.test(el.value)) { trip().dayStart = el.value; save(); renderPanel(true); } }
      else if (el.dataset.act === 'moveDay') moveToDay(el.dataset.id, parseInt(el.value, 10) || 0);
      else if (el.dataset.itin && S.ui.itin) { const [d, i] = el.dataset.itin.split(':').map(Number); const day = S.ui.itin.days.find((x) => x.day === d); if (day) day.items[i].on = el.checked; }
      else if (el.dataset.itinName && S.ui.itin) { const [d, i] = el.dataset.itinName.split(':').map(Number); const day = S.ui.itin.days.find((x) => x.day === d); if (day) day.items[i].name = el.value.trim().slice(0, 60) || day.items[i].name; }
      else if (el.id === 'mA' || el.id === 'mB') {
        S.ui.measure[el.id === 'mA' ? 'a' : 'b'] = el.value; renderPanel(); renderMap(false);
        const t = trip(), a = findPointAny(t, S.ui.measure.a), b = findPointAny(t, S.ui.measure.b);
        if (a && b) fitTo([a, b]);
      }
    });
    $('#tabBody').addEventListener('input', (e) => {
      if (e.target.id === 'placeSearch') { S.ui.search = e.target.value; S.ui.focusSearch = true; renderPanel(true); S.ui.focusSearch = false; }
    });
    $('#tabBody').addEventListener('keydown', (e) => {
      if (e.target.id === 'addInput' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleAddInput();
      if ((e.target.id === 'clInput' || e.target.id === 'clGroup') && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); clAdd(); }
      if (e.target.id === 'memInput' && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); document.querySelector('[data-act=memAdd]').click(); }
      if ((e.target.id === 'exAmount' || e.target.id === 'exTitle') && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); exAdd(); }
    });
  }

  function locate() {
    if (!navigator.geolocation) { toast('這個瀏覽器不支援定位'); return; }
    navigator.geolocation.getCurrentPosition((pos) => {
      S.ui.me = { id: 'me', name: '我的位置', lat: pos.coords.latitude, lng: pos.coords.longitude };
      meLayer.clearLayers();
      L.circleMarker([S.ui.me.lat, S.ui.me.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#1f6feb', fillOpacity: 1 }).addTo(meLayer);
      L.circle([S.ui.me.lat, S.ui.me.lng], { radius: pos.coords.accuracy, color: '#1f6feb', weight: 1, fillOpacity: 0.08 }).addTo(meLayer);
      map.setView([S.ui.me.lat, S.ui.me.lng], 16);
      if (S.ui.tab === 'measure') renderPanel();
    }, (err) => toast('無法定位：' + (err.code === 1 ? '請允許位置權限' : err.message)), { enableHighAccuracy: true, timeout: 10000 });
  }

  /* ---------- 開啟分享 / 加入連結 ---------- */
  async function handleIncoming() {
    const hash = location.hash || '';
    const params = new URLSearchParams(location.search);
    if (hash.length > 300000) { history.replaceState(null, '', baseUrl()); modalMsg('連結太大', '這個分享連結異常地大，已拒絕開啟。'); return; }
    if (hash.startsWith('#t=')) {
      try {
        const t = C.unpackTrip(JSON.parse(await decompress(hash.slice(3))));
        history.replaceState(null, '', baseUrl());
        openModal('<h3>收到一份行程</h3><p>「<b>' + esc(t.name) + '</b>」共 ' + t.places.length + ' 個地點、' + t.days + ' 天。要加入到你的旅程清單嗎？</p><div class="row gap end"><button class="btn" data-mact="close">不要</button><button class="btn primary" data-mact="ok">加入</button></div>', {
          ok: () => { S.data.trips.push(t); S.data.current = t.id; closeModal(); save(); renderAll(true); toast('已加入「' + t.name + '」'); },
        });
      } catch (e) { history.replaceState(null, '', baseUrl()); modalMsg('分享連結壞掉了', '可能被通訊軟體截斷。請對方改傳備份檔。'); }
    } else if (params.get('add') || params.get('text') || params.get('url')) {
      // 外部一鍵加入：iOS 捷徑、書籤按鈕、Android 分享都會帶 ?add=（或 text/url）
      // Android 分享常是「店名\nhttps://maps.app.goo.gl/…」放在 text；title 也可能是店名
      const parts = [params.get('add'), params.get('text'), params.get('url')].filter(Boolean);
      const ttl = params.get('title');
      if (ttl && !parts.join(' ').includes(ttl) && parts.some((x) => /https?:\/\//.test(x)) && !parts.some((x) => /\S+\s*\n\s*https?:/.test(x))) parts.unshift(ttl);
      const txt = parts.join('\n').slice(0, 4000);
      history.replaceState(null, '', baseUrl());
      S.ui.extAdd = true;
      switchTab('add');
      setTimeout(() => { const ai = $('#addInput'); if (ai) { ai.value = txt; handleAddInput(); } }, 50);
    } else if (params.get('invite')) {
      const h = location.hash;
      history.replaceState(null, '', baseUrl());
      acctFromInviteLink(h);
    } else if (params.get('join') || params.get('pair')) {
      const link = location.href;
      history.replaceState(null, '', baseUrl());
      await joinFromLink(link);
    }
  }

  /* ================= 啟動 ================= */
  function start() {
    loadData();
    initMap();
    bind();
    if (isMobile()) setSheet(S.data.flags.sheet || 'half');
    renderAll(true);
    acctStart();
    handleIncoming();
    showConflicts();
    startSync();
    setTimeout(() => fixAirportSpots(trip()), 1500);
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
        // 從背景叫回來時檢查有沒有新版
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { reg.update().catch(() => {}); checkUpdate(false); } });
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (nw) nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) toast('有新版本', 15000, { label: '重新整理', fn: () => location.reload() });
          });
        });
      }).catch(() => {});
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if (darkMQ && darkMQ.addEventListener) darkMQ.addEventListener('change', () => { renderAll(); });
    // 旅行中：預設只看今天
    { const d = todayIndex(trip()); if (d) { S.ui.dayFilter = d; renderAll(true); } }
    window.addEventListener('online', () => { S.requested.clear(); scheduleRender(); });
    window.TripApp = { S, A, G, trip, save, undo, reconcile, sameTrip, renderAll, watchTrip, C, tripText: () => tripText(trip()), undo, get map() { return map; } }; // 方便除錯與測試
  }
  start();
})();
