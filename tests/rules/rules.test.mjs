// Firestore 安全規則測試（帳號版 userTrips＋舊版 trips）
// 執行：cd tests/rules && npm ci && npm test（需要 Java 11+，會自動啟動 Firestore 模擬器）
import { test, before, after, beforeEach, describe } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, limit, getDocs,
  serverTimestamp, Timestamp, arrayUnion,
} from 'firebase/firestore';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';

const RULES = readFileSync(fileURLToPath(new URL('../../firestore.rules', import.meta.url)), 'utf8');
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');

let env;

// ── 身分 ──
const google = (email, extra = {}) => ({
  email, email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...extra,
});
const USERS = {
  ken: ['uid_ken', google('ken@gmail.com')],
  ana: ['uid_ana', google('ana@gmail.com')], // 已加入的成員
  bob: ['uid_bob', google('bob@gmail.com')], // 受邀、尚未加入
  eve: ['uid_eve', google('eve@gmail.com')], // 陌生人
};
const as = (who) => env.authenticatedContext(...USERS[who]).firestore();

const T = 'trip0000000000ab';
const tripDoc = (db, id = T) => doc(db, 'userTrips', id);

// 種子資料：Ken 擁有、Ana 是成員、Bob 受邀未加入
function seedTrip(over = {}) {
  return {
    owner: 'uid_ken',
    ownerEmail: 'ken@gmail.com',
    members: { uid_ken: 'ken@gmail.com', uid_ana: 'ana@gmail.com' },
    memberUids: ['uid_ken', 'uid_ana'],
    memberEmails: ['ken@gmail.com', 'ana@gmail.com', 'bob@gmail.com'],
    data: '{"name":"假的京都行"}',
    updatedAt: 1,
    by: 'uid_ken',
    savedAt: Timestamp.fromMillis(1000),
    ...over,
  };
}
async function seed(data = seedTrip(), id = T) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'userTrips', id), data);
  });
}
async function read(id = T) {
  let out;
  await env.withSecurityRulesDisabled(async (ctx) => {
    out = (await getDoc(doc(ctx.firestore(), 'userTrips', id))).data();
  });
  return out;
}

// 合法的新建內容（以 Ken 身分）
const newTrip = (over = {}) => ({
  owner: 'uid_ken',
  ownerEmail: 'ken@gmail.com',
  members: { uid_ken: 'ken@gmail.com' },
  memberUids: ['uid_ken'],
  memberEmails: ['ken@gmail.com'],
  data: '{"name":"新旅程"}',
  updatedAt: Date.now(),
  by: 'uid_ken',
  savedAt: serverTimestamp(),
  ...over,
});
const edit = (uid, over = {}) => ({
  data: '{"name":"改過"}', updatedAt: Date.now(), by: uid, savedAt: serverTimestamp(), ...over,
});
// 操作成員名單用的寫法（對應前端會送出的內容）
const KEN = { uid_ken: 'ken@gmail.com' };
const joinBob = { members: { ...KEN, uid_ana: 'ana@gmail.com', uid_bob: 'bob@gmail.com' }, memberUids: ['uid_ken', 'uid_ana', 'uid_bob'] };
const kickAna = { members: KEN, memberUids: ['uid_ken'], memberEmails: ['ken@gmail.com', 'bob@gmail.com'] };

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-trip-map',
    firestore: { rules: RULES, host, port: Number(port) },
  });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); await seed(); });

// ───────────────────────── 身分門檻 ─────────────────────────
describe('身分門檻：只認 Google 登入＋已驗證 email', () => {
  test('未登入：讀、建立都不行', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(tripDoc(db)));
    await assertFails(setDoc(tripDoc(db, 'trip0000000000zz'), newTrip()));
  });
  test('匿名帳號（舊版同步用的）不能碰帳號版資料', async () => {
    const db = env.authenticatedContext('uid_ken', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
    await assertFails(getDoc(tripDoc(db)));
    await assertFails(getDocs(query(collection(db, 'userTrips'), where('memberUids', 'array-contains', 'uid_ken'), limit(50))));
    await assertFails(setDoc(tripDoc(db, 'trip0000000000zz'), newTrip()));
  });
  test('匿名帳號即使 token 帶了別人的 email 也不行', async () => {
    const db = env.authenticatedContext('uid_x', {
      email: 'ana@gmail.com', email_verified: true, firebase: { sign_in_provider: 'anonymous' },
    }).firestore();
    await assertFails(getDoc(tripDoc(db)));
  });
  test('email 未驗證的 Google 帳號不行', async () => {
    const db = env.authenticatedContext('uid_ana', google('ana@gmail.com', { email_verified: false })).firestore();
    await assertFails(getDoc(tripDoc(db)));
  });
  test('密碼登入（即使已驗證）不行：避免有人用別人的 email 註冊', async () => {
    const db = env.authenticatedContext('uid_bobfake', {
      email: 'bob@gmail.com', email_verified: true, firebase: { sign_in_provider: 'password' },
    }).firestore();
    await assertFails(getDoc(tripDoc(db)));
  });
});

// ───────────────────────── 讀取 ─────────────────────────
describe('讀取單一旅程', () => {
  test('擁有者、成員可以讀', async () => {
    await assertSucceeds(getDoc(tripDoc(as('ken'))));
    await assertSucceeds(getDoc(tripDoc(as('ana'))));
  });
  test('受邀者還沒加入前讀不到行程，加入後才讀得到', async () => {
    await assertFails(getDoc(tripDoc(as('bob'))));
    await assertSucceeds(updateDoc(tripDoc(as('bob')), joinBob));
    await assertSucceeds(getDoc(tripDoc(as('bob'))));
  });
  test('陌生人就算知道旅程 id 也讀不到', async () => {
    await assertFails(getDoc(tripDoc(as('eve'))));
  });
  test('不存在的代碼：登入後查得到「沒有」（上傳前要先確認），沒登入不行', async () => {
    assert(!(await assertSucceeds(getDoc(tripDoc(as('eve'), 'trip00000000none')))).exists());
    await assertFails(getDoc(tripDoc(env.unauthenticatedContext().firestore(), 'trip00000000none')));
  });
});

// ───────────────────────── 列表 ─────────────────────────
describe('列出旅程', () => {
  const col = (db) => collection(db, 'userTrips');
  test('成員查「memberUids 包含我」可以', async () => {
    const r = await assertSucceeds(getDocs(query(col(as('ana')), where('memberUids', 'array-contains', 'uid_ana'), limit(100))));
    assert(r.size === 1);
  });
  test('受邀者不能用「memberEmails 包含我」列出整份行程（改看 tripInvites）', async () => {
    await assertFails(getDocs(query(col(as('bob')), where('memberEmails', 'array-contains', 'bob@gmail.com'), limit(100))));
  });
  test('陌生人查自己可以，但結果是空的', async () => {
    const r = await assertSucceeds(getDocs(query(col(as('eve')), where('memberUids', 'array-contains', 'uid_eve'), limit(100))));
    assert(r.size === 0);
  });
  test('查別人的 uid 或 email 不行', async () => {
    await assertFails(getDocs(query(col(as('eve')), where('memberUids', 'array-contains', 'uid_ken'), limit(100))));
    await assertFails(getDocs(query(col(as('eve')), where('memberEmails', 'array-contains', 'ken@gmail.com'), limit(100))));
  });
  test('用 owner == 或 array-contains-any 查不行（前端只能用 array-contains 我自己）', async () => {
    await assertFails(getDocs(query(col(as('ken')), where('owner', '==', 'uid_ken'), limit(100))));
    await assertFails(getDocs(query(col(as('eve')), where('memberUids', 'array-contains-any', ['uid_eve', 'uid_ken']), limit(100))));
  });
  test('不加條件列出全部不行（就算是擁有者）', async () => {
    await assertFails(getDocs(query(col(as('ken')), limit(100))));
  });
  test('沒有 limit 或 limit 超過 100 不行', async () => {
    await assertFails(getDocs(query(col(as('ken')), where('memberUids', 'array-contains', 'uid_ken'))));
    await assertFails(getDocs(query(col(as('ken')), where('memberUids', 'array-contains', 'uid_ken'), limit(101))));
  });
});

// ───────────────────────── 建立 ─────────────────────────
describe('建立旅程', () => {
  const NEW = 'trip0000000000cd';
  test('合法建立：擁有者是自己、成員只有自己', async () => {
    await assertSucceeds(setDoc(tripDoc(as('ken'), NEW), newTrip()));
  });
  const bad = {
    '擁有者寫別人': { owner: 'uid_ana' },
    'ownerEmail 不是自己': { ownerEmail: 'ana@gmail.com' },
    'ownerEmail 大寫': { ownerEmail: 'Ken@gmail.com' },
    '建立時就塞其他成員 uid': { memberUids: ['uid_ken', 'uid_ana'] },
    '建立時就邀請別人': { memberEmails: ['ken@gmail.com', 'ana@gmail.com'] },
    '成員名單沒有自己': { memberUids: ['uid_ana'] },
    'by 寫別人': { by: 'uid_ana' },
    'savedAt 用客戶端時間': { savedAt: Timestamp.fromMillis(Date.now()) },
    'data 不是字串': { data: { name: 'x' } },
    'data 太大（≥ 900KB）': { data: 'x'.repeat(900000) },
    'updatedAt 不是數字': { updatedAt: '2' },
    '多一個欄位': { admin: true },
    'members 塞別人': { members: { uid_ken: 'ken@gmail.com', uid_ana: 'ana@gmail.com' } },
    'members 的 email 不是自己': { members: { uid_ken: 'ana@gmail.com' } },
    'updatedAt 是未來很久以後（卡死同步）': { updatedAt: 9e15 },
    'updatedAt 是小數': { updatedAt: 1.5 },
    'updatedAt 是負數': { updatedAt: -1 },
    '中文 data 超過 900KB（以位元組計）': { data: '京'.repeat(300000) },
  };
  for (const [name, over] of Object.entries(bad)) {
    test('不行：' + name, async () => {
      await assertFails(setDoc(tripDoc(as('ken'), NEW), newTrip(over)));
    });
  }
  test('不行：少一個欄位', async () => {
    const d = newTrip(); delete d.updatedAt;
    await assertFails(setDoc(tripDoc(as('ken'), NEW), d));
  });
  test('不行：旅程 id 格式不對（大寫、太短、含符號）', async () => {
    for (const id of ['TRIP0000000000AB', 'ab12', 'trip-000000000ab']) {
      await assertFails(setDoc(tripDoc(as('ken'), id), newTrip()));
    }
  });
  test('token 沒有 email 不行', async () => {
    const db = env.authenticatedContext('uid_ken', { email_verified: true, firebase: { sign_in_provider: 'google.com' } }).firestore();
    await assertFails(setDoc(tripDoc(db, NEW), newTrip()));
  });
  test('data 剛好在上限內可以', async () => {
    await assertSucceeds(setDoc(tripDoc(as('ken'), NEW), newTrip({ data: 'x'.repeat(899000) })));
  });
  test('不能用「建立」蓋掉別人已存在的旅程', async () => {
    await assertFails(setDoc(tripDoc(as('eve')), newTrip({
      owner: 'uid_eve', ownerEmail: 'eve@gmail.com', memberUids: ['uid_eve'], memberEmails: ['eve@gmail.com'], by: 'uid_eve',
    })));
  });
});

// ───────────────────────── 修改內容 ─────────────────────────
describe('修改行程內容', () => {
  test('擁有者、成員可以改內容', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ken')), edit('uid_ken')));
    await assertSucceeds(updateDoc(tripDoc(as('ana')), edit('uid_ana')));
  });
  test('改內容時 by 必須是自己、savedAt 必須是伺服器時間', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), edit('uid_ken')));
    await assertFails(updateDoc(tripDoc(as('ana')), edit('uid_ana', { savedAt: Timestamp.fromMillis(5) })));
  });
  test('updatedAt 寫未來時間不行（容許 10 分鐘時鐘誤差）', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), edit('uid_ana', { updatedAt: Date.now() + 3600e3 })));
    await assertSucceeds(updateDoc(tripDoc(as('ana')), edit('uid_ana', { updatedAt: Date.now() + 120e3 })));
  });
  test('沒有任何變動的寫入不行（不白白消耗額度）', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), { updatedAt: 1 }));
    await assertFails(updateDoc(tripDoc(as('bob')), { memberEmails: seedTrip().memberEmails }));
  });
  test('受邀但還沒加入的人不能改內容', async () => {
    await assertFails(updateDoc(tripDoc(as('bob')), edit('uid_bob')));
  });
  test('陌生人不能改', async () => {
    await assertFails(updateDoc(tripDoc(as('eve')), edit('uid_eve')));
  });
  test('改內容不能順便超過大小上限', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), edit('uid_ana', { data: 'x'.repeat(900000) })));
  });
  test('成員不能改 owner／ownerEmail', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), { owner: 'uid_ana' }));
    await assertFails(updateDoc(tripDoc(as('ana')), { ownerEmail: 'ana@gmail.com' }));
  });
  test('成員不能踢人、不能拉人、不能邀請', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), { members: { uid_ana: 'ana@gmail.com' }, memberUids: ['uid_ana'] }));
    await assertFails(updateDoc(tripDoc(as('ana')), { members: { ...seedTrip().members, uid_eve: 'eve@gmail.com' }, memberUids: ['uid_ken', 'uid_ana', 'uid_eve'] }));
    await assertFails(updateDoc(tripDoc(as('ana')), { memberEmails: arrayUnion('eve@gmail.com') }));
  });
  test('成員不能在改內容時夾帶成員名單變更', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), { ...edit('uid_ana'), memberEmails: arrayUnion('eve@gmail.com') }));
  });
  test('不能加多餘欄位', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { ...edit('uid_ken'), admin: true }));
  });
});

// ───────────────────────── 擁有者管理成員 ─────────────────────────
describe('擁有者管理成員', () => {
  test('邀請一個 email 可以', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ken')), { memberEmails: arrayUnion('eve@gmail.com') }));
  });
  test('一次邀請兩個不行', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { memberEmails: arrayUnion('eve@gmail.com', 'zed@gmail.com') }));
  });
  test('email 格式不對或有大寫不行', async () => {
    for (const e of ['Eve@gmail.com', 'eve', 'eve@gmail', 'a b@gmail.com', 'x'.repeat(250) + '@g.co']) {
      await assertFails(updateDoc(tripDoc(as('ken')), { memberEmails: arrayUnion(e) }), e);
    }
  });
  test('邀請上限 20 個 email', async () => {
    const many = Array.from({ length: 19 }, (_, i) => `p${i}@gmail.com`);
    await seed(seedTrip({ memberEmails: ['ken@gmail.com', ...many] })); // 剛好 20
    await assertFails(updateDoc(tripDoc(as('ken')), { memberEmails: arrayUnion('eve@gmail.com') }));
  });
  test('email 重複不行', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { memberEmails: [...seedTrip().memberEmails, 'bob@gmail.com'] }));
  });
  test('移除成員（uid 和 email 一起）後，對方就讀不到也列不到', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ken')), kickAna));
    await assertFails(getDoc(tripDoc(as('ana'))));
    const r = await getDocs(query(collection(as('ana'), 'userTrips'), where('memberUids', 'array-contains', 'uid_ana'), limit(100)));
    assert(r.size === 0);
  });
  test('被移除的成員不能自己再加入；只拿掉 uid、留下 email 的移除不允許', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { members: KEN, memberUids: ['uid_ken'] }));
    await assertSucceeds(updateDoc(tripDoc(as('ken')), kickAna));
    await assertFails(updateDoc(tripDoc(as('ana')), { members: { ...KEN, uid_ana: 'ana@gmail.com' }, memberUids: ['uid_ken', 'uid_ana'] }));
  });
  test('一次移除兩位成員不行（要一位一位移除）', async () => {
    await seed(seedTrip({ members: { ...seedTrip().members, uid_bob: 'bob@gmail.com' }, memberUids: ['uid_ken', 'uid_ana', 'uid_bob'] }));
    await assertFails(updateDoc(tripDoc(as('ken')), { members: KEN, memberUids: ['uid_ken'], memberEmails: ['ken@gmail.com'] }));
  });
  test('移除成員時 members 和 memberUids 必須一致', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { memberUids: ['uid_ken'], memberEmails: ['ken@gmail.com', 'bob@gmail.com'] }));
  });
  test('取消邀請後受邀者讀不到', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ken')), { memberEmails: ['ken@gmail.com', 'ana@gmail.com'] }));
    await assertFails(getDoc(tripDoc(as('bob'))));
  });
  test('擁有者不能直接把別人的 uid 加進成員（必須對方自己接受）', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { members: { ...seedTrip().members, uid_eve: 'eve@gmail.com' }, memberUids: ['uid_ken', 'uid_ana', 'uid_eve'] }));
  });
  test('擁有者不能把自己移出成員', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { members: { uid_ana: 'ana@gmail.com' }, memberUids: ['uid_ana'] }));
  });
  test('擁有者不能轉移 owner（目前不支援）', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { owner: 'uid_ana' }));
  });
});

// ───────────────────────── 受邀者加入 ─────────────────────────
describe('受邀者接受邀請', () => {
  test('把自己的 uid 加進成員可以，之後就能改內容', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('bob')), joinBob));
    await assertSucceeds(updateDoc(tripDoc(as('bob')), edit('uid_bob')));
    assert((await read()).memberUids.includes('uid_bob'));
  });
  test('陌生人不能自己加入', async () => {
    await assertFails(updateDoc(tripDoc(as('eve')), { members: { ...seedTrip().members, uid_eve: 'eve@gmail.com' }, memberUids: ['uid_ken', 'uid_ana', 'uid_eve'] }));
  });
  test('加入時不能順便加別人、刪別人、改內容、改邀請名單、冒用別的 email', async () => {
    await assertFails(updateDoc(tripDoc(as('bob')), { members: { ...joinBob.members, uid_eve: 'eve@gmail.com' }, memberUids: ['uid_ken', 'uid_ana', 'uid_bob', 'uid_eve'] }));
    await assertFails(updateDoc(tripDoc(as('bob')), { members: { ...KEN, uid_bob: 'bob@gmail.com' }, memberUids: ['uid_ken', 'uid_bob'] }));
    await assertFails(updateDoc(tripDoc(as('bob')), { ...joinBob, ...edit('uid_bob') }));
    await assertFails(updateDoc(tripDoc(as('bob')), { ...joinBob, memberEmails: arrayUnion('eve@gmail.com') }));
    await assertFails(updateDoc(tripDoc(as('bob')), { ...joinBob, members: { ...joinBob.members, uid_bob: 'ken@gmail.com' } }));
    await assertFails(updateDoc(tripDoc(as('bob')), { memberUids: joinBob.memberUids })); // members 沒跟著加
  });
  test('成員已滿 20 人時不能再加入', async () => {
    const uids = Array.from({ length: 19 }, (_, i) => 'uid_p' + i);
    await seed(seedTrip({
      members: Object.fromEntries([['uid_ken', 'ken@gmail.com'], ...uids.map((u) => [u, u.slice(4) + '@gmail.com'])]),
      memberUids: ['uid_ken', ...uids],
      memberEmails: ['ken@gmail.com', 'bob@gmail.com'],
    }));
    const m = (await read()).members;
    await assertFails(updateDoc(tripDoc(as('bob')), { members: { ...m, uid_bob: 'bob@gmail.com' }, memberUids: ['uid_ken', ...uids, 'uid_bob'] }));
  });
});

// ───────────────────────── 退出／婉拒 ─────────────────────────
describe('成員退出、受邀者婉拒', () => {
  test('成員退出（移除自己的 uid 和 email）後讀不到', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ana')), kickAna));
    await assertFails(getDoc(tripDoc(as('ana'))));
  });
  test('受邀者婉拒（移除自己的 email）可以', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('bob')), { memberEmails: ['ken@gmail.com', 'ana@gmail.com'] }));
    await assertFails(getDoc(tripDoc(as('bob'))));
  });
  test('退出時不能順便移除別人；婉拒時不能順便刪別人的邀請', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), { members: KEN, memberUids: ['uid_ken'], memberEmails: ['ken@gmail.com'] }));
    await assertFails(updateDoc(tripDoc(as('bob')), { memberEmails: ['ken@gmail.com'] }));
  });
  test('只移除 uid、留下 email 不行（避免成員名單不一致）', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), { members: KEN, memberUids: ['uid_ken'] }));
  });
  test('擁有者不能退出（只能刪除旅程）', async () => {
    await assertFails(updateDoc(tripDoc(as('ken')), { members: { uid_ana: 'ana@gmail.com' }, memberUids: ['uid_ana'], memberEmails: ['ana@gmail.com', 'bob@gmail.com'] }));
  });
});

// ───────────────────────── 刪除 ─────────────────────────
describe('刪除旅程', () => {
  test('成員、受邀者、陌生人都不能刪', async () => {
    await assertFails(deleteDoc(tripDoc(as('ana'))));
    await assertFails(deleteDoc(tripDoc(as('bob'))));
    await assertFails(deleteDoc(tripDoc(as('eve'))));
  });
  test('擁有者可以刪', async () => {
    await assertSucceeds(deleteDoc(tripDoc(as('ken'))));
  });
});

// ───────────────────────── 邀請預覽 ─────────────────────────
describe('邀請預覽 tripInvites', () => {
  const invDoc = (db, id = T) => doc(db, 'tripInvites', id);
  const pre = (over = {}) => ({ owner: 'uid_ken', ownerEmail: 'ken@gmail.com', name: '假的京都行', emails: ['bob@gmail.com'], savedAt: serverTimestamp(), ...over });
  const mineQ = (db, e) => query(collection(db, 'tripInvites'), where('emails', 'array-contains', e), limit(100));
  test('擁有者寫、受邀者讀得到也列得到；成員、陌生人、匿名讀不到', async () => {
    await assertSucceeds(setDoc(invDoc(as('ken')), pre()));
    await assertSucceeds(getDoc(invDoc(as('bob'))));
    assert((await assertSucceeds(getDocs(mineQ(as('bob'), 'bob@gmail.com')))).size === 1);
    await assertSucceeds(getDoc(invDoc(env.authenticatedContext('uid_bob', google('Bob@Gmail.com')).firestore())));
    for (const w of ['ana', 'eve']) await assertFails(getDoc(invDoc(as(w))));
    await assertFails(getDocs(mineQ(as('eve'), 'bob@gmail.com')));
    await assertFails(getDocs(query(collection(as('bob'), 'tripInvites'), limit(100))));
    await assertFails(getDoc(invDoc(env.authenticatedContext('uid_x', { email: 'bob@gmail.com', email_verified: true, firebase: { sign_in_provider: 'anonymous' } }).firestore())));
  });
  test('不是擁有者不能寫；不能冒名、夾帶行程、邀請名單外的人', async () => {
    for (const w of ['ana', 'bob', 'eve']) await assertFails(setDoc(invDoc(as(w)), pre({ owner: USERS[w][0], ownerEmail: USERS[w][1].email })));
    for (const over of [{ owner: 'uid_ana' }, { ownerEmail: 'boss@gmail.com' }, { data: '{}' }, { emails: ['eve@gmail.com'] }, { emails: [] }, { name: 'x'.repeat(101) }, { savedAt: Timestamp.fromMillis(5) }]) {
      await assertFails(setDoc(invDoc(as('ken')), pre(over)));
    }
    await assertFails(setDoc(invDoc(as('ken'), 'trip00000000none'), pre()));
  });
  test('受邀者只能拿掉自己的 email；只有擁有者能刪', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ken')), { memberEmails: arrayUnion('eve@gmail.com') }));
    await assertSucceeds(setDoc(invDoc(as('ken')), pre({ emails: ['bob@gmail.com', 'eve@gmail.com'] })));
    await assertFails(updateDoc(invDoc(as('bob')), { emails: ['bob@gmail.com'] }));
    await assertFails(updateDoc(invDoc(as('bob')), { emails: ['eve@gmail.com'], name: '改名' }));
    await assertSucceeds(updateDoc(invDoc(as('bob')), { emails: ['eve@gmail.com'] }));
    await assertFails(getDoc(invDoc(as('bob'))));
    await assertFails(deleteDoc(invDoc(as('eve'))));
    await assertSucceeds(deleteDoc(invDoc(as('ken'))));
  });
});

// ───────────────────────── 舊版同步與其他路徑 ─────────────────────────
describe('舊版 trips（維持原行為）與其他路徑', () => {
  const legacy = (db, id = 'abcdef1234567890') => doc(db, 'trips', id);
  const anon = () => env.authenticatedContext('uid_anon', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
  test('匿名可用代碼讀寫單一行程', async () => {
    await assertSucceeds(setDoc(legacy(anon()), { data: '{}', updatedAt: 1, by: 'uid_anon' }));
    await assertSucceeds(getDoc(legacy(anon())));
  });
  test('舊版不能列出、不能刪除、不能多欄位、未登入不能讀', async () => {
    await assertFails(getDocs(query(collection(anon(), 'trips'), limit(10))));
    await assertFails(deleteDoc(legacy(anon())));
    await assertFails(setDoc(legacy(anon()), { data: '{}', updatedAt: 1, by: 'x', owner: 'x' }));
    await assertFails(getDoc(legacy(env.unauthenticatedContext().firestore())));
    await assertFails(setDoc(legacy(anon(), 'BAD-ID'), { data: '{}', updatedAt: 1, by: 'x' }));
    await assertFails(setDoc(legacy(anon()), { data: 'x'.repeat(900000), updatedAt: 1, by: 'x' }));
  });
  test('其他集合一律拒絕', async () => {
    await assertFails(setDoc(doc(as('ken'), 'users', 'uid_ken'), { a: 1 }));
    await assertFails(getDoc(doc(as('ken'), 'users', 'uid_ken')));
    await assertFails(setDoc(doc(as('ken'), 'userTrips', T, 'notes', 'n1'), { a: 1 }));
  });
});

// ───────────────────────── 前端 js/auth.js 實際送出的內容 ─────────────────────────
// 用前端的 ops 組出寫入內容（跟 App 的交易一樣：先讀最新的文件再組），確定規則都放行、該擋的也擋
const OPS = createRequire(import.meta.url)('../../js/auth.js').ops;
describe('前端送出的寫入（js/auth.js ops）', () => {
  const me = (who) => ({ uid: USERS[who][0], email: USERS[who][1].email });
  test('新建、改內容', async () => {
    const id = 'opsnew000000ab';
    await assertSucceeds(setDoc(tripDoc(as('ken'), id), OPS.create('{"name":"新"}', Date.now(), 'uid_ken', 'ken@gmail.com', serverTimestamp())));
    await assertSucceeds(updateDoc(tripDoc(as('ken'), id), OPS.content('{"name":"改"}', Date.now(), 'uid_ken', serverTimestamp())));
    await assertSucceeds(updateDoc(tripDoc(as('ana')), OPS.content('{"name":"改"}', Date.now(), 'uid_ana', serverTimestamp())));
  });
  test('擁有者邀請、取消邀請、移除成員', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ken')), OPS.invite(await read(), 'Eve@Gmail.com')));
    await assertSucceeds(updateDoc(tripDoc(as('ken')), OPS.cancelInvite(await read(), 'bob@gmail.com')));
    await assertFails(getDoc(tripDoc(as('bob'))));
    await assertSucceeds(updateDoc(tripDoc(as('ken')), OPS.removeMember(await read(), 'uid_ana')));
    await assertFails(getDoc(tripDoc(as('ana'))));
  });
  test('成員用同樣的內容邀請、移除都不行', async () => {
    await assertFails(updateDoc(tripDoc(as('ana')), OPS.invite(await read(), 'eve@gmail.com')));
    await seed(seedTrip({ members: { ...seedTrip().members, uid_bob: 'bob@gmail.com' }, memberUids: ['uid_ken', 'uid_ana', 'uid_bob'] }));
    await assertFails(updateDoc(tripDoc(as('ana')), OPS.removeMember(await read(), 'uid_bob')));
  });
  test('受邀者加入後可以改內容；婉拒後讀不到', async () => {
    const b = me('bob');
    await assertSucceeds(updateDoc(tripDoc(as('bob')), OPS.join(await read(), b.uid, b.email)));
    await assertSucceeds(updateDoc(tripDoc(as('bob')), OPS.content('{}', Date.now(), b.uid, serverTimestamp())));
    await seed();
    await assertSucceeds(updateDoc(tripDoc(as('bob')), OPS.leave(await read(), b.uid, b.email)));
    await assertFails(getDoc(tripDoc(as('bob'))));
  });
  test('成員退出後讀不到，也不能用加入的內容回來', async () => {
    const a = me('ana');
    await assertSucceeds(updateDoc(tripDoc(as('ana')), OPS.leave(await read(), a.uid, a.email)));
    await assertFails(getDoc(tripDoc(as('ana'))));
    const d = seedTrip({ members: { uid_ken: 'ken@gmail.com' }, memberUids: ['uid_ken'], memberEmails: ['ken@gmail.com', 'bob@gmail.com'] });
    await assertFails(updateDoc(tripDoc(as('ana')), OPS.join(d, a.uid, a.email)));
  });
  test('被移除的成員不能用加入的內容自己回來', async () => {
    await assertSucceeds(updateDoc(tripDoc(as('ken')), OPS.removeMember(await read(), 'uid_ana')));
    const a = me('ana');
    await assertFails(updateDoc(tripDoc(as('ana')), OPS.join(await read(), a.uid, a.email)));
  });
  test('陌生人用加入的內容不行', async () => {
    const e = me('eve');
    await assertFails(updateDoc(tripDoc(as('eve')), OPS.join(seedTrip(), e.uid, e.email)));
  });
});

// ───────────────────────── App 的推送交易（真正的 js/sync.js、js/auth.js 跑在模擬器上） ─────────────────────────
// 雲端還是「這台根據的那一版（時間＋版本碼）」才寫得進去；兩台同時推只能有一台成功
describe('推送交易 pushIf（js/sync.js、js/auth.js）', () => {
  const src = (f) => readFileSync(fileURLToPath(new URL('../../js/' + f, import.meta.url)), 'utf8');
  /** 一台裝置：把 App 的檔案原封不動載入，Firebase 換成模擬器連線 */
  async function device(file, uid, token) {
    const db = env.authenticatedContext(uid, token).firestore();
    const user = { uid, email: token.email, emailVerified: true, providerData: [{ providerId: 'google.com' }] };
    const auth = { currentUser: user, setPersistence: async () => {}, onAuthStateChanged: (cb) => { setTimeout(cb, 0); return () => {}; }, signInAnonymously: async () => {} };
    const app = { auth: () => auth, firestore: () => ({ collection: (c) => db.collection(c), runTransaction: (f) => db.runTransaction(f), enablePersistence: async () => {} }) };
    const fbAuth = () => auth; fbAuth.Auth = { Persistence: { LOCAL: 'local' } };
    const win = { firebase: { apps: [], initializeApp: () => app, auth: fbAuth, firestore: { FieldValue: firebase.firestore.FieldValue } } };
    new Function('window', 'firebase', 'module', src(file))(win, win.firebase, undefined);
    const api = win.TripSync || win.TripAuth;
    await api.init({ apiKey: 'x', projectId: 'trip-map-sync' });
    return api;
  }
  const anon = (uid) => device('sync.js', uid, { firebase: { sign_in_provider: 'anonymous' } });
  const trip = (name, updatedAt, rev, id = 'linktrip00000001') => ({ id, name, updatedAt, rev });
  const acct = (who) => device('auth.js', ...USERS[who]);

  test('帳號版：第一次上傳不會蓋掉雲端已有的同一趟，兩台同時傳也只有一台成功', async () => {
    const a = await acct('ken'), b = await acct('ken'), id = 'accttrip00000001';
    assert((await a.create(trip('先到', 100, 'r1', id))).ok, '第一次要成功');
    const r = await b.create(trip('後到', 200, 'r2', id));
    assert(!r.ok && r.remote.name === '先到' && r.updatedAt === 100, JSON.stringify(r));
    const id2 = 'accttrip00000002', two = await Promise.all([a.create(trip('A', 100, 'ra', id2)), b.create(trip('B', 100, 'rb', id2))]);
    assert(two.filter((x) => x.ok).length === 1, JSON.stringify(two));
    await assertFails((await acct('eve')).create(trip('搶', 300, 'r3', id)));
  });
  test('帳號版：邀請 → 受邀者只看到名稱與邀請人 → 加入後才讀得到；婉拒後邀請消失', async () => {
    const ken = await acct('ken'), eve = await acct('eve'), id = 'accttrip00000003';
    const invites = (api, want) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('等不到邀請清單 ' + want)), 8000); api.watchInvites((l) => { const x = l.filter((v) => v.id === id); if (x.length === want) { clearTimeout(t); res(x); } }, rej); });
    await ken.create(trip('秘密行程', 100, 'r1', id)); await ken.invite(id, 'Eve@gmail.com');
    const got = await invites(eve, 1);
    assert(JSON.stringify(got) === JSON.stringify([{ id, name: '秘密行程', ownerEmail: 'ken@gmail.com' }]), JSON.stringify(got));
    await assertFails(eve.fetchOne(id));
    await eve.join(id); assert(JSON.parse((await eve.fetchOne(id)).data).name === '秘密行程', '加入後讀得到'); await invites(eve, 0);
    await eve.leave(id); await ken.invite(id, 'eve@gmail.com'); await invites(eve, 1);
    await eve.decline(id); await invites(eve, 0); await assertFails(eve.join(id));
    [ken, eve].forEach((x) => x.stopAll());
  });

  test('連結同步：雲端沒有才建立、版本對才更新、時間相同但版本碼不同就擋下', async () => {
    const a = await anon('anonA'), b = await anon('anonB');
    assert((await a.pushIf(trip('一', 100, 'r1'), 0, '')).ok, '新建要成功');
    const dup = await b.pushIf(trip('B 新建', 100, 'r2'), 0, '');
    assert(!dup.ok && dup.remote.name === '一', '已存在時不能當新建蓋掉');
    const same = await b.pushIf(trip('B', 200, 'r3'), 100, 'other');
    assert(!same.ok && same.remote.rev === 'r1' && same.updatedAt === 100, '時間相同、版本碼不同要擋下並回傳雲端那份');
    assert(!(await b.pushIf(trip('B', 200, 'r3'), -1, '')).ok, '不知道基準時不能寫');
    assert((await b.pushIf(trip('B', 200, 'r3'), 100, 'r1')).ok, '基準正確要成功');
    assert((await a.fetchOnce('linktrip00000001')).name === 'B', '讀回來是 B');
  });
  test('連結同步：兩台同時根據同一版推送，只有一台成功', async () => {
    const a = await anon('anonA'), b = await anon('anonB'), id = 'linktrip00000002';
    await a.pushIf(trip('起點', 100, 'r0', id), 0, '');
    const r = await Promise.all([a.pushIf(trip('A', 200, 'ra', id), 100, 'r0'), b.pushIf(trip('B', 200, 'rb', id), 100, 'r0')]);
    assert(r.filter((x) => x.ok).length === 1, '只能有一台成功：' + JSON.stringify(r));
    const lose = r.find((x) => !x.ok), win = r[0].ok ? 'A' : 'B';
    assert(lose.remote.name === win && (await a.fetchOnce(id)).name === win, '輸的那台要拿到贏的內容');
  });
  test('帳號同步：讀不到不存在的旅程、上傳後成員各自推送也擋得住', async () => {
    const ken = await device('auth.js', ...USERS.ken), ana = await device('auth.js', ...USERS.ana), id = 'accttrip00000001', now = Date.now();
    assert(/找不到/.test(await ken.fetchOne(id).then(() => '', (e) => e.message)), '不存在的旅程要回報找不到');
    await ken.create(trip('Ken 建的', now, 'k1', id));
    assert((await ken.fetchOne(id)).memberUids[0] === 'uid_ken', '自己的讀得到');
    await ken.invite(id, 'ana@gmail.com'); await ana.join(id);
    const r = await Promise.all([ken.pushIf(trip('Ken', now + 1, 'k2', id), now, 'k1'), ana.pushIf(trip('Ana', now + 1, 'a2', id), now, 'k1')]);
    assert(r.filter((x) => x.ok).length === 1, '只能有一台成功：' + JSON.stringify(r));
    const cur = await read(id), name = JSON.parse(cur.data).name;
    assert(name === (r[0].ok ? 'Ken' : 'Ana') && r.find((x) => !x.ok).remote.name === name, '輸的那台要拿到贏的內容');
  });
});

function assert(cond, msg = 'assertion failed') { if (!cond) throw new Error(msg); }
