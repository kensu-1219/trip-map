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
  let app = null, auth = null, db = null, ready = null, cfgKey = '';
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
    const c = Object.assign({}, cfg);
    if (!c.authDomain) c.authDomain = c.projectId + '.firebaseapp.com';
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
      return true;
    })();
    ready.catch(() => { ready = null; cfgKey = ''; });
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

  /** 上傳一趟新的到帳號 */
  async function create(trip) {
    const u = need();
    if (!ops.validId(trip.id)) throw new Error('旅程代碼格式不對');
    await col().doc(trip.id).set(ops.create(dataStr(trip), Math.min(trip.updatedAt || now(), now()), u.uid, u.email, ts()));
  }
  /** 推送內容（成員都可以）；updatedAt 不寫未來時間（規則容許 10 分鐘誤差） */
  async function push(trip) {
    const u = need();
    await col().doc(trip.id).update(ops.content(dataStr(trip), Math.min(trip.updatedAt || now(), now() + 60000), u.uid, ts()));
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
      return !!patch;
    });
  }
  const invite = (id, email) => txMembers(id, (d) => ops.invite(d, email));
  const cancelInvite = (id, email) => txMembers(id, (d) => ops.cancelInvite(d, email));
  const removeMember = (id, uid) => txMembers(id, (d) => ops.removeMember(d, uid));
  const join = (id) => txMembers(id, (d, u) => ops.join(d, u.uid, u.email));
  const leave = (id) => txMembers(id, (d, u) => ops.leave(d, u.uid, u.email));
  async function remove(id) { need(); await col().doc(id).delete(); }
  async function fetchOne(id) {
    need();
    const snap = await col().doc(id).get();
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
    subs.mine = col().where('memberUids', 'array-contains', u.uid).limit(100).onSnapshot((qs) => {
      cb(qs.docs.map((s) => ({ id: s.id, doc: s.data(), pending: s.metadata.hasPendingWrites })), qs.metadata.fromCache);
    }, (e) => onErr && onErr(e));
  }
  /** 別人邀請我的（email 在名單、還沒加入）：cb(list) */
  function watchInvites(cb, onErr) {
    const u = need();
    if (subs.inv) subs.inv();
    subs.inv = col().where('memberEmails', 'array-contains', u.email).limit(100).onSnapshot((qs) => {
      cb(qs.docs.map((s) => ({ id: s.id, doc: s.data() })).filter((x) => !(x.doc.memberUids || []).includes(u.uid)));
    }, (e) => onErr && onErr(e));
  }

  root.TripAuth = {
    ops, BUILTIN, init, user, signIn, signOut, onUser,
    create, push, invite, cancelInvite, removeMember, join, leave, remove, fetchOne,
    watchMine, watchInvites, stopAll,
    get loaded() { return !!auth; },
  };
})(typeof window !== 'undefined' ? window : globalThis);
