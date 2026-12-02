// 换网址搬家（domain-move.js）：模拟旧源 → 搬家页 → 新源的完整往返，包括分段、校验、白名单、目标源限制和各种失败情况。
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs'), crypto = require('node:crypto');
const M = require('../domain-move.js');
const root = path.resolve(__dirname, '..');

function store(init) {
  const m = new Map(Object.entries(init || {}));
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), dump: () => Object.fromEntries(m) };
}
function loc(url, log) { const u = new URL(url); return { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, href: u.href, replace: to => log.push(to) }; }
const NEW = M.MOVE.to + '/';
const BIG = crypto.randomBytes(120000).toString('base64'); // 压不动，逼出分段
const oldData = () => ({
  'mg-fav': JSON.stringify(['tokyo/x/restaurant/a']), 'mg-personal': JSON.stringify({ v: { 'tokyo/x/restaurant/a': { d: '2026-11-01', r: 5, photos: ['p-abc123'] } } }),
  'mg': 'c=日本', 'mg-theme': 'dark', 'mg-pp-level': '3', 'mg-sync': JSON.stringify({ code: 'ABCD' }),
  'mg-big': BIG,
  'sparrow-watched-v1': '{"f1":{}}', 'sk-theme': 'light', 'mg-moved-out-v1': '1'
});

async function roundTrip(oldLS, newLS, startURL, chunk, idbCount) {
  const ss = store(), log = [], hist = [];
  M.MOVE.chunk = chunk || 900000;
  const fakeIdb = idbCount ? fakeIDB(idbCount) : undefined;
  const env = u => ({ ls: newLS, ss, location: loc(u, log), history: { replaceState: (a, b, url) => hist.push(url) }, probe: () => Promise.resolve(true) });
  let r = await M.runArrive(env(startURL)), hops = 0;
  while (r === 'leave' && hops++ < 20) {
    const to = log[log.length - 1];
    if (to.startsWith(M.MOVE.bridge)) { await M.runBridge({ ls: oldLS, idb: fakeIdb, location: loc(to, log) }); r = await M.runArrive(env(log[log.length - 1])); }
    else { r = await M.runArrive(env(to)); break; }
  }
  M.MOVE.chunk = 900000;
  return { r, log, hist, ss };
}
/* 只够 photoCount 用的假 IndexedDB */
function fakeIDB(n) {
  return { open() { const q = {}; setTimeout(() => { q.result = { objectStoreNames: { contains: () => true }, close() {}, transaction() { const t = {}; return Object.assign(t, { objectStore: () => ({ count() { const r = {}; setTimeout(() => { r.result = n; r.onsuccess && r.onsuccess(); t.oncomplete && t.oncomplete(); }); return r; } }) }); } }; q.onsuccess(); }); return q; } };
}

test('whitelist and target checks', () => {
  assert(M.keep('mg') && M.keep('mg-fav') && M.keep('mg-pp-level') && M.keep('mg-sync'));
  assert(!M.keep('mgx') && !M.keep('sparrow-watched-v1') && !M.keep('sk-theme') && !M.keep(M.MOVE.flag) && !M.keep(M.MOVE.outFlag) && !M.keep(M.MOVE.photos));
  assert(M.targetOK(NEW) && M.targetOK(NEW + '?restaurant=a%2Fb'));
  for (const bad of ['https://evil.example/', 'https://michelin.sparrowcinema.org.evil.example/', 'http://michelin.sparrowcinema.org/', 'https://a:b@michelin.sparrowcinema.org/', 'https://sparrowcinema.org/', 'javascript:alert(1)']) assert(!M.targetOK(bad), bad);
});

test('encode / decode / pieces', async () => {
  const enc = await M.encode(M.collect(store(oldData())), { p: 7 });
  const back = await M.decodeFull(enc);
  assert.equal(back.p, 7); assert.equal(back.d['mg'], 'c=日本'); assert(!('sparrow-watched-v1' in back.d) && !('mg-moved-out-v1' in back.d));
  await assert.rejects(M.decode('x' + enc.slice(1)));
  const ps = M.pieces('abcdefghij', 4).map(p => M.parse('#mgmig=' + p));
  assert.equal(M.assemble(ps), 'abcdefghij'); assert.equal(M.assemble([ps[0], ps[2], ps[1]]), null);
  assert.equal(M.assemble([ps[0], { ...ps[1], data: 'XXXX' }, ps[2]]), null);
  assert.deepEqual(M.parse('#mgmig=1.0.0.0.'), { empty: true }); assert.equal(M.parse('#spmig=1.0.0.0.'), null); assert.equal(M.parse('#c=日本'), null);
});

test('full round trip with several parts keeps the route and copies only mg keys', async () => {
  const oldLS = store(oldData()), newLS = store({ 'mg-theme': 'light', 'mg-fav': '[]' });
  const { r, log, hist, ss } = await roundTrip(oldLS, newLS, NEW + '?restaurant=a%2Fb#c=法国', 60000, 4);
  assert.equal(r, null);
  assert(log.filter(u => u.startsWith(M.MOVE.bridge)).length >= 3, 'multi-part hops');
  for (const u of log.filter(u => u.startsWith(M.MOVE.bridge))) assert(u.includes('to=' + encodeURIComponent(NEW + '?restaurant=a%2Fb')));
  const got = newLS.dump(), want = oldData();
  for (const k of ['mg', 'mg-fav', 'mg-personal', 'mg-theme', 'mg-pp-level', 'mg-sync', 'mg-big']) assert.equal(got[k], want[k], k);
  assert(!('sparrow-watched-v1' in got) && !('sk-theme' in got));
  assert.equal(JSON.parse(got[M.MOVE.flag]).n, 7);
  assert.equal(M.pendingPhotos(newLS), 4);
  assert.equal(decodeURI(hist[hist.length - 1]), decodeURI(NEW + '?restaurant=a%2Fb#c=法国'));
  assert.equal(ss.getItem('mg-mig-done'), '7');
  assert(oldLS.getItem(M.MOVE.outFlag) && oldLS.getItem('mg-fav'), 'old data kept as a backup');
  M.dismissPhotos(newLS); assert.equal(M.pendingPhotos(newLS), 0);
  // 第二次打开不再跳
  const again = await roundTrip(oldLS, newLS, NEW, 0);
  assert.equal(again.r, null); assert.equal(again.log.length, 0);
});

test('nothing to move, existing data, failures', async () => {
  // 旧源什么都没有
  let newLS = store();
  let t = await roundTrip(store({ 'sparrow-x': '1' }), newLS, NEW + '#c=日本');
  assert.equal(JSON.parse(newLS.getItem(M.MOVE.flag)).n, 0); assert.equal(decodeURI(t.hist.pop()), NEW + '#c=日本');
  // 新源已经有用户数据：不跳、不覆盖
  newLS = store({ 'mg-fav': JSON.stringify(['x']) });
  t = await roundTrip(store(oldData()), newLS, NEW);
  assert.equal(t.log.length, 0); assert.equal(newLS.getItem('mg-fav'), JSON.stringify(['x'])); assert.equal(JSON.parse(newLS.getItem(M.MOVE.flag)).skip, 'has-data');
  // 空的个人记录不算用户数据
  assert(!M.hasUserData(store({ 'mg-personal': '{"version":2,"trips":[],"records":{}}', 'mg-fav': '[]' })));
  assert(M.hasUserData(store({ 'mg-personal': '{"version":2,"trips":[],"records":{"a":{"visits":[]}}}' })));
  // 搬家页打不开：照常启动，本次会话不再试
  const ss = store(), log = [];
  const env = { ls: store(), ss, location: loc(NEW, log), history: { replaceState() {} }, probe: () => Promise.resolve(false) };
  assert.equal(await M.runArrive(env), null); assert.equal(log.length, 0);
  assert.equal(await M.runArrive({ ...env, probe: () => Promise.resolve(true) }), null, 'tried once per session');
  // 旧网址和别的网址上不运行
  assert.equal(await M.runArrive({ ...env, location: loc('https://sparrowcinema.github.io/michelin-guide/', log) }), null);
  // 搬家页不把数据交给别的网站
  const blog = []; await M.runBridge({ ls: store(oldData()), location: loc(M.MOVE.bridge + '?to=' + encodeURIComponent('https://evil.example/') + '&part=0', blog) });
  assert(blog[0].startsWith(NEW + '#mgmig=1.'));
  // 拼接校验失败：不设标记
  newLS = store();
  const bad = await M.runArrive({ ls: newLS, ss: store(), location: loc(NEW + '#mgmig=1.abcd.0.1.AAAA', []), history: { replaceState() {} } });
  assert.equal(bad, null); assert.equal(newLS.getItem(M.MOVE.flag), null);
});

test('departure from the old address', async () => {
  const log = [];
  const env = (ok, standalone) => ({ ss: store(), standalone, location: loc('https://sparrowcinema.github.io/michelin-guide/?restaurant=a#c=x', log), fetch: () => Promise.resolve({ ok }) });
  assert.equal(await M.runDepart(env(false)), null);
  assert.equal(await M.runDepart(env(true, true)), 'banner');
  assert.equal(await M.runDepart(env(true)), 'leave'); assert.equal(log.pop(), NEW + '?restaurant=a#c=x');
  assert.equal(await M.runDepart({ ...env(true), location: loc(NEW, log) }), null);
});

test('bridge files are up to date and asset versions match', () => {
  const r = require('node:child_process').spawnSync(process.execPath, [path.join(root, 'tools/build_move_bridge.js'), '--check']);
  assert.equal(r.status, 0, String(r.stderr));
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8'), ver = sw.match(/const ASSET_VER = "(\d+)"/)[1];
  assert(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('domain-move.js?v=' + ver));
  assert(sw.includes('"domain-move.js?v=" + ASSET_VER'));
});
