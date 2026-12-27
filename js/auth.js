/* 帳號版：Google 登入（彈出視窗）＋ userTrips 讀寫。
 * 沒登入就完全不載入 Firebase；登入狀態由 Firebase 存在這台（保持登入，直到按登出或清掉 App 資料）。
 * 寫入內容要跟 firestore.rules 一致，欄位與名單的組法集中在下面的 ops（tests/rules 會直接拿來測）。
 * 這個檔案在許願流程保護名單，只能由人改。
 */
(function (root) {
  'use strict';

  /* ---------- 純邏輯：組出要寫進 Firestore 的內容（不碰網路，可單獨測試） ---------- */
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const ID_RE = /^[a-z0-9]{6,40}$/;
  const MAX_PEOPLE = 20;
  const MAX_BYTES = 900000;

  function normEmail(e) {
    const s = String(e == null ? '' : e).trim().toLowerCase();
    return s.length <= 254 && EMAIL_RE.test(s) ? s : '';
  }
  const without = (arr, x) => (arr || []).filter((v) => v !== x);
  const bytes = (s) => new TextEncoder().encode(s).length;

  const ops = {
    normEmail,
    validId: (id) => ID_RE.test(String(id || '')),
    /** 新建：擁有者是自己、成員只有自己 */
    create(dataStr, updatedAt, uid, email, ts) {
      return {
        owner: uid, ownerEmail: email,
        members: { [uid]: email }, memberUids: [uid], memberEmails: [email],
        data: dataStr, updatedAt: Math.round(updatedAt), by: uid, savedAt: ts,
      };
    },
    /** 改內容：只動 data、updatedAt、by、savedAt */
    content(dataStr, updatedAt, uid, ts) {
      return { data: dataStr, updatedAt: Math.round(updatedAt), by: uid, savedAt: ts };
    },
    /** 擁有者邀請一個 email；回傳 null 表示不用寫（已在名單） */
    invite(d, email) {
      const e = normEmail(email);
      if (!e) throw new Error('email 格式不對');
      if ((d.memberEmails || []).includes(e)) return null;
      if ((d.memberEmails || []).length >= MAX_PEOPLE) throw new Error('最多 ' + MAX_PEOPLE + ' 人');
      return { memberEmails: (d.memberEmails || []).concat([e]) };
    },
    /** 擁有者取消還沒加入的邀請 */
    cancelInvite(d, email) {
      const e = normEmail(email);
      if (!e || !(d.memberEmails || []).includes(e)) return null;
      if (Object.values(d.members || {}).includes(e)) throw new Error('對方已經加入，請改用「移除」');
      return { memberEmails: without(d.memberEmails, e) };
    },
    /** 擁有者移除一位成員：uid、members、email 一起拿掉（對方不能自己回來） */
    removeMember(d, uid) {
      if (uid === d.owner) throw new Error('不能移除擁有者');
      if (!(d.memberUids || []).includes(uid)) return null;
      const members = Object.assign({}, d.members); const em = members[uid]; delete members[uid];
      return { members, memberUids: without(d.memberUids, uid), memberEmails: without(d.memberEmails, em) };
    },
    /** 受邀者加入：只把自己的 uid 加進成員 */
    join(d, uid, email) {
      if ((d.memberUids || []).includes(uid)) return null;
      if ((d.memberUids || []).length >= MAX_PEOPLE) throw new Error('這趟旅程已經滿 ' + MAX_PEOPLE + ' 人');
      return { members: Object.assign({}, d.members, { [uid]: email }), memberUids: (d.memberUids || []).concat([uid]) };
    },
    /** 邀請預覽（tripInvites）：只有名稱、邀請人、還沒加入的 email。沒有人待加入就回傳 null */
    preview(d, ts) {
      const s = ops.summary('', d, d.owner, d.ownerEmail);
      return s.pending.length ? { owner: d.owner, ownerEmail: d.ownerEmail, name: s.name, emails: s.pending, savedAt: ts } : null;
    },
    /** 成員退出／受邀者婉拒：只移除自己 */
    leave(d, uid, email) {
      if (uid === d.owner) throw new Error('擁有者不能退出，只能刪除');
      const isMember = (d.memberUids || []).includes(uid);
      if (!isMember && !(d.memberEmails || []).includes(email)) return null;
      const out = { memberEmails: without(d.memberEmails, email) };
      if (isMember) {
        const members = Object.assign({}, d.members); delete members[uid];
        out.members = members; out.memberUids = without(d.memberUids, uid);
      }
      return out;
    },
    /** 給介面用的摘要（不含行程內容） */
    summary(id, d, uid, email) {
      let name = '';
      try { name = String(JSON.parse(d.data).name || '').slice(0, 100); } catch (e) { /* 壞掉就空白 */ }
      const members = d.members || {};
      return {
        id, name, owner: d.owner, ownerEmail: d.ownerEmail || '', isOwner: d.owner === uid,
        isMember: (d.memberUids || []).includes(uid),
        invited: !(d.memberUids || []).includes(uid) && (d.memberEmails || []).includes(email),
        members: (d.memberUids || []).map((u) => ({ uid: u, email: members[u] || '', owner: u === d.owner })),
        pending: (d.memberEmails || []).filter((e) => !Object.values(members).includes(e)),
        updatedAt: d.updatedAt || 0, by: d.by || '',
      };
    },
  };

  if (typeof module !== 'undefined' && module.exports) { module.exports = { ops }; return; }

  /* ---------- Firebase ---------- */
  // 內建的 Firebase 設定（網頁用設定本來就是公開的；安全靠 firestore.rules 和金鑰的網域限制）。
  // 填好後，新手機、朋友不用貼設定就能登入；沒填時用這台設定裡的 Firebase 或邀請連結帶來的設定。
  const BUILTIN = null;
  // 只接受這些 Firebase 專案：避免有人傳一個指向自己專案的假邀請連結，騙你登入後把旅程備份到他那裡
  const PROJECTS = ['trip-map-sync'];
  const allowed = (cfg) => !!(cfg && cfg.projectId && (PROJECTS.includes(cfg.projectId) || (BUILTIN && cfg.projectId === BUILTIN.projectId)));
  let app = null, auth = null, db = null, ready = null, cfgKey = '', isReady = false;
  const userCbs = new Set();

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('載入 ' + src + ' 失敗'));
      document.head.appendChild(s);
    });
  }

  function init(cfg) {
    if (!cfg || !cfg.apiKey || !cfg.projectId) return Promise.reject(new Error('還沒有 Firebase 設定'));
    if (!allowed(cfg)) return Promise.reject(new Error('帳號版不支援這個 Firebase 專案（' + cfg.projectId + '）'));
    // 登入視窗一律開在這個專案自己的網域：連結帶來的設定不能把登入導到別的網站
    const c = { apiKey: String(cfg.apiKey), projectId: cfg.projectId, authDomain: cfg.projectId + '.firebaseapp.com' };
    if (cfg.appId) c.appId = String(cfg.appId);
    const k = JSON.stringify(c);
    if (ready && k === cfgKey) return ready;
    cfgKey = k;
    ready = (async () => {
      if (!root.firebase || !root.firebase.auth || !root.firebase.firestore) {
        if (!root.firebase) await loadScript('vendor/firebase/firebase-app-compat.js');
        if (!root.firebase.auth) await loadScript('vendor/firebase/firebase-auth-compat.js');
        if (!root.firebase.firestore) await loadScript('vendor/firebase/firebase-firestore-compat.js');
      }
      // 跟舊版匿名同步分開的 app：兩邊的登入狀態互不影響
      const name = 'trip-acct-' + c.projectId;
      app = root.firebase.apps.find((a) => a.name === name) || root.firebase.initializeApp(c, name);
      auth = app.auth();
      await auth.setPersistence(root.firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
      db = app.firestore();
      try { await db.enablePersistence({ synchronizeTabs: true }); } catch (e) { /* 已啟用或不支援 */ }
      await new Promise((res) => { const off = auth.onAuthStateChanged(() => { off(); res(); }); });
      auth.onAuthStateChanged(() => { const u = user(); userCbs.forEach((cb) => { try { cb(u); } catch (e) { /* 忽略 */ } }); });
      isReady = true;
      return true;
    })();
    ready.catch(() => { ready = null; cfgKey = ''; isReady = false; });
    return ready;
  }

  /** 目前登入的帳號；只認 Google 且 email 已驗證（規則也這樣檢查） */
  function user() {
    const u = auth && auth.currentUser;
    if (!u || u.isAnonymous) return null;
    const google = (u.providerData || []).some((p) => p && p.providerId === 'google.com');
    const email = normEmail(u.email);
    if (!google || !email || !u.emailVerified) return null;
    return { uid: u.uid, email, name: u.displayName || '' };
  }
  function need() { const u = user(); if (!u || !db) throw new Error('還沒登入'); return u; }

  async function signIn() {
    if (!auth) throw new Error('登入服務尚未載入');
    const prov = new root.firebase.auth.GoogleAuthProvider();
    prov.setCustomParameters({ prompt: 'select_account' });
    await auth.signInWithPopup(prov);
    const u = user();
    if (!u) { await auth.signOut().catch(() => {}); throw new Error('這個 Google 帳號的 email 還沒驗證，無法使用'); }
    return u;
  }
  async function signOut() { stopAll(); if (auth) await auth.signOut(); }
  function onUser(cb) { userCbs.add(cb); return () => userCbs.delete(cb); }

  const col = () => db.collection('userTrips');
  const ts = () => root.firebase.firestore.FieldValue.serverTimestamp();
  const dataStr = (trip) => {
    const s = JSON.stringify(trip);
    if (bytes(s) >= MAX_BYTES) throw new Error('這趟旅程太大（超過 900KB），無法上傳');
    return s;
  };
  const now = () => Date.now();

  /** 上傳一趟新的到帳號。雲端已經有我的這一趟 → 不寫，回傳 { ok: false, remote, updatedAt }。
   *  代碼已被別人用掉時規則會拒絕（permission-denied）。 */
  async function create(trip) {
    const u = need();
    if (!ops.validId(trip.id)) throw new Error('旅程代碼格式不對');
    // 用交易送：斷線時會直接失敗，不會像一般寫入那樣排隊、很久以後才蓋上去
    const body = ops.create(dataStr(trip), trip.updatedAt || now(), u.uid, u.email, ts());
    const ref = col().doc(trip.id);
    try {
      return await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref); // 查和寫在同一筆交易：兩台同時上傳也只有一台寫得進去
        if (snap.exists) { let remote = null; try { remote = JSON.parse(snap.data().data); } catch (e) { /* 讀不出來：不覆蓋 */ } return { ok: false, remote, updatedAt: snap.data().updatedAt || 1 }; }
        tx.set(ref, body); return { ok: true };
      });
    } catch (e) {
      if (!e || e.code !== 'permission-denied') throw e;
      // 新規則還沒發布時，雲端沒有的旅程連查都不行 → 照舊寫法。新規則下走到這裡代表是別人的，規則照樣會擋
      await db.runTransaction(async (tx) => { tx.set(ref, body); });
      return { ok: true };
    }
  }
  /** 推送內容（成員都可以）。updatedAt 照本機的寫（跟 App 記的一致；規則容許比伺服器快 10 分鐘） */
  async function push(trip) {
    const u = need();
    await col().doc(trip.id).update(ops.content(dataStr(trip), trip.updatedAt || now(), u.uid, ts()));
  }
  /** 只在雲端還是「expected 時間＋rev 版本碼」那一版時才推送；不是就不寫，回傳雲端現在的版本 */
  async function pushIf(trip, expected, rev) {
    const u = need();
    const ref = col().doc(trip.id), body = ops.content(dataStr(trip), trip.updatedAt || now(), u.uid, ts());
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('找不到這趟旅程（可能已被刪除）');
      const d = snap.data();
      const cur = d.updatedAt || 1;
      let remote = null; try { remote = JSON.parse(d.data); } catch (e) { /* 讀不出來：回報給 App，不覆蓋 */ }
      if (!remote || cur !== expected || !(typeof rev === 'function' ? rev(remote) : (remote.rev || '') === (rev || ''))) return { ok: false, remote, updatedAt: cur };
      tx.update(ref, body);
      return { ok: true };
    });
  }
  /** 成員名單的修改用交易：以伺服器上最新的名單為準 */
  async function txMembers(id, build) {
    const u = need();
    return db.runTransaction(async (tx) => {
      const ref = col().doc(id);
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('找不到這趟旅程（可能已被刪除）');
      const patch = build(snap.data(), u);
      if (patch) tx.update(ref, patch);
      return patch ? Object.assign({}, snap.data(), patch) : null;
    });
  }
  const inv = () => db.collection('tripInvites');
  /** 擁有者：讓邀請預覽跟成員名單一致。規則還沒發布時會被拒絕，下次開 App 再補 */
  const shown = {};
  async function putPreview(id, d) {
    const p = ops.preview(d, ts()), key = JSON.stringify(p && [p.name, p.emails]);
    if (shown[id] === key) return;
    shown[id] = key;
    try { if (p) await inv().doc(id).set(p); else await inv().doc(id).delete(); } catch (e) { /* 沒有預覽可刪，或規則還沒發布 */ }
  }
  const invite = async (id, email) => { const d = await txMembers(id, (x) => ops.invite(x, email)); if (d) { delete shown[id]; await putPreview(id, d); } return !!d; };
  const cancelInvite = async (id, email) => { const d = await txMembers(id, (x) => ops.cancelInvite(x, email)); if (d) { delete shown[id]; await putPreview(id, d); } return !!d; };
  const removeMember = (id, uid) => txMembers(id, (d) => ops.removeMember(d, uid));
  /** 受邀者讀不到旅程內容，所以加入和婉拒都直接寫，不先讀 */
  const FV = () => root.firebase.firestore.FieldValue;
  const clearMine = (id, u) => inv().doc(id).update({ emails: FV().arrayRemove(u.email) }).catch(() => {}); // 清不掉只是多顯示一次，加入時規則會再擋
  async function join(id) { const u = need(); await col().doc(id).update({ memberUids: FV().arrayUnion(u.uid), ['members.' + u.uid]: u.email }); await clearMine(id, u); }
  async function decline(id) { const u = need(); await col().doc(id).update({ memberEmails: FV().arrayRemove(u.email) }); await clearMine(id, u); }
  const leave = (id) => txMembers(id, (d, u) => ops.leave(d, u.uid, u.email));
  async function remove(id) { need(); await inv().doc(id).delete().catch(() => {}); await col().doc(id).delete(); }
  async function fetchOne(id) {
    need();
    const snap = await col().doc(id).get({ source: 'server' });
    if (!snap.exists) throw new Error('找不到這趟旅程');
    return snap.data();
  }

  /* ---------- 即時監聽 ---------- */
  const subs = {};
  function stopAll() { Object.keys(subs).forEach((k) => { try { subs[k](); } catch (e) { /* 已停 */ } delete subs[k]; }); }
  /** 我是成員的旅程（含擁有的）：cb(list)，每筆 { id, doc, fromCache } */
  function watchMine(cb, onErr) {
    const u = need();
    if (subs.mine) subs.mine();
    subs.mine = col().where('memberUids', 'array-contains', u.uid).limit(100).onSnapshot({ includeMetadataChanges: true }, (qs) => { // 要收到「快取 → 伺服器確認」那一次，才知道這台看到的是不是最新
      cb(qs.docs.map((s) => ({ id: s.id, doc: s.data(), pending: s.metadata.hasPendingWrites })), qs.metadata.fromCache);
      // 自己的旅程有人待加入：補上預覽（以前就送出的邀請、改過旅程名稱、別台改過名單）
      if (!qs.metadata.fromCache) qs.docs.forEach((s) => { const d = s.data(); if (d.owner === u.uid && !s.metadata.hasPendingWrites && (shown[s.id] || ops.preview(d, 0))) putPreview(s.id, d); });
    }, (e) => onErr && onErr(e));
  }
  /** 別人邀請我的（還沒加入）：cb(list)，每筆 { id, name, ownerEmail } */
  function watchInvites(cb, onErr) {
    const u = need();
    if (subs.inv) subs.inv();
    const row = (id, d) => ({ id, name: d.name || '', ownerEmail: d.ownerEmail || '' });
    subs.inv = inv().where('emails', 'array-contains', u.email).limit(100).onSnapshot((qs) => {
      cb(qs.docs.map((s) => row(s.id, s.data())));
    }, () => { // 新規則還沒發布：照舊從旅程名單找
      if (!user() || user().uid !== u.uid) return;
      subs.inv = col().where('memberEmails', 'array-contains', u.email).limit(100).onSnapshot((qs) => {
        cb(qs.docs.filter((s) => !(s.data().memberUids || []).includes(u.uid)).map((s) => row(s.id, ops.summary(s.id, s.data(), u.uid, u.email))));
      }, (e) => onErr && onErr(e));
    });
  }

  root.TripAuth = {
    ops, BUILTIN, allowed, init, user, signIn, signOut, onUser,
    create, push, pushIf, invite, cancelInvite, removeMember, join, decline, leave, remove, fetchOne,
    watchMine, watchInvites, stopAll,
    get loaded() { return isReady; },
  };
})(typeof window !== 'undefined' ? window : globalThis);
