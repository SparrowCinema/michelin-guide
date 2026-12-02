// 换网址搬家的真浏览器测试（需要 playwright）：node tests/domain-move.cjs
// 用请求拦截把两个真实的源接到本地文件：https://sparrowcinema.github.io（旧源：/michelin-guide/ 旧网站 + /michelin-move/ 搬家页）
// 和 https://michelin.sparrowcinema.org（新网站）。在旧源写入收藏、去过记录、一个大字段（逼出分段）和两张用餐照片，
// 再打开新网址：检查记录、原路由、提示、照片小窗口搬运、第二次打开不再跳转，以及新网址生效后旧页面自动转过去。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs'), path = require('path'), crypto = require('crypto'), assert = require('assert/strict');
const root = path.resolve(__dirname, '..');
const OLD = 'https://sparrowcinema.github.io', NEW = 'https://michelin.sparrowcinema.org';
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.webp': 'image/webp' };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const ctx = await browser.newContext({ serviceWorkers: 'block', locale: 'zh-CN', viewport: { width: 390, height: 844 } });
  let ready = false;
  const navs = [];
  await ctx.route('**/*', route => {
    const u = new URL(route.request().url());
    let file = null;
    if (u.origin === OLD) {
      if (u.pathname.startsWith('/michelin-move/')) file = path.join(root, 'move', u.pathname.slice('/michelin-move/'.length));
      else if (u.pathname.startsWith('/michelin-guide/')) file = path.join(root, decodeURIComponent(u.pathname.slice('/michelin-guide/'.length)) || 'index.html');
    } else if (u.origin === NEW) {
      if (u.pathname === '/move-ready.json' && !ready) return route.fulfill({ status: 404, body: '' });
      file = path.join(root, decodeURIComponent(u.pathname.slice(1)) || 'index.html');
    }
    if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!file || !fs.existsSync(file)) return (u.origin === OLD || u.origin === NEW) ? route.fulfill({ status: 404, body: 'not found' }) : route.abort();
    return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' } });
  });
  const page = await ctx.newPage();
  page.on('framenavigated', f => { if (f === page.mainFrame()) navs.push(f.url()); });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  const booted = () => page.waitForFunction(() => typeof DB !== 'undefined' && DB && document.querySelector('#list') && document.querySelector('#list').children.length > 0, null, { timeout: 60000 });

  // 1. 旧源：写入记录和两张照片
  await page.goto(OLD + '/michelin-guide/');
  await booted();
  const uid = await page.evaluate(() => DB.R[0] ? DB.R[0].u || DB.R[0][0] : null).catch(() => null);
  const personal = JSON.stringify({ version: 2, trips: [], records: { 'tokyo/x/restaurant/a': { visits: [{ d: '2026-11-01', r: 5, photos: ['p-test-0001', 'p-test-0002'] }] } } });
  const big = crypto.randomBytes(900000).toString('base64'); // 约 1.2MB，压不动 → 至少 2 段
  const seed = { 'mg-fav': JSON.stringify(['tokyo/x/restaurant/a']), 'mg-personal': personal, 'mg-theme': 'dark', 'mg-pp-level': '3', 'mg-zz-big': big, 'sparrow-watched-v1': '{"f":1}' };
  await page.evaluate(s => { for (const k in s) localStorage.setItem(k, s[k]); }, seed);
  await page.evaluate(() => new Promise((res, rej) => {
    const q = indexedDB.open('mg-media', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('photos', { keyPath: 'id' });
    q.onsuccess = () => { const t = q.result.transaction('photos', 'readwrite'), s = t.objectStore('photos');
      for (const id of ['p-test-0001', 'p-test-0002']) s.put({ id, u: 'tokyo/x/restaurant/a', full: new Blob([new Uint8Array(300000).fill(id.length)], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array(20000)], { type: 'image/jpeg' }), w: 1600, h: 1200, at: Date.now() });
      t.oncomplete = () => { q.result.close(); res(); }; t.onerror = () => rej(t.error); };
    q.onerror = () => rej(q.error);
  }));

  // 2. 打开新网址（带筛选路由），等搬家完成、应用启动
  navs.length = 0;
  await page.goto(NEW + '/#c=%E6%97%A5%E6%9C%AC');
  await page.waitForFunction(() => location.origin === 'https://michelin.sparrowcinema.org' && !location.hash.includes('mgmig') && typeof DB !== 'undefined' && DB, null, { timeout: 60000 }).catch(e => { console.error('navs', navs.map(u => u.slice(0, 120))); throw e; });
  await page.waitForSelector('.move-card', { timeout: 20000 });
  const got = await page.evaluate(() => ({ hash: decodeURIComponent(location.hash), fav: localStorage.getItem('mg-fav'), personal: localStorage.getItem('mg-personal'), theme: localStorage.getItem('mg-theme'), bigLen: (localStorage.getItem('mg-zz-big') || '').length, other: localStorage.getItem('sparrow-watched-v1'), flag: localStorage.getItem('mg-moved-in-v1'), pending: localStorage.getItem('mg-moved-photos-v1'), toast: document.getElementById('toast').textContent, card: document.querySelector('.move-card').textContent }));
  const hops = navs.filter(u => u.startsWith(OLD + '/michelin-move/move.html')).length;
  assert(hops >= 2, 'expected multi-part bridge hops, got ' + hops);
  assert(got.hash.startsWith('#c=日本'), 'route restored: ' + got.hash);
  assert.equal(got.fav, seed['mg-fav']); assert.equal(got.personal, personal); assert.equal(got.theme, 'dark');
  assert.equal(got.bigLen, big.length, 'large value intact');
  assert.equal(got.other, null, 'other apps on the old origin are not copied');
  assert(JSON.parse(got.flag).n >= 5, 'moved flag'); assert.equal(JSON.parse(got.pending).n, 2);
  assert(/搬到新网址/.test(got.toast), 'toast: ' + got.toast);
  assert(/2 张用餐照片/.test(got.card), 'photo card: ' + got.card);

  // 3. 点「搬过来」→ 小窗口打开搬家页 → 照片写进新源
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('.move-card [data-go]')]);
  await page.waitForFunction(() => !document.querySelector('.move-card'), null, { timeout: 20000 });
  await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  await page.waitForFunction(() => typeof DB !== 'undefined' && DB, null, { timeout: 60000 });
  const photos = await page.evaluate(() => new Promise(res => { const q = indexedDB.open('mg-media', 1); q.onupgradeneeded = () => q.result.createObjectStore('photos', { keyPath: 'id' }); q.onsuccess = () => { const r = q.result.transaction('photos').objectStore('photos').getAll(); r.onsuccess = () => res(r.result.map(p => ({ id: p.id, full: p.full && p.full.size, thumb: p.thumb && p.thumb.size }))); }; }));
  assert.deepEqual(photos.map(p => p.id).sort(), ['p-test-0001', 'p-test-0002']);
  assert(photos.every(p => p.full === 300000 && p.thumb === 20000), 'photo blobs intact');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mg-moved-photos-v1')).n), 0);
  assert(popup.isClosed() || await popup.evaluate(() => document.body.textContent).then(t => /已经交给/.test(t)).catch(() => true), 'popup done');
  assert.equal(await page.$('.move-card'), null, 'no photo card after moving');

  // 4. 再打开不再跳搬家页
  navs.length = 0;
  await page.goto(NEW + '/');
  await booted();
  assert(!navs.some(u => u.includes('michelin-move')), 'no bounce on second visit');

  // 5. 新网址生效后，旧网址上的旧页面（缓存里的）自动转过去，带上餐厅链接和路由
  ready = true;
  const p2 = await ctx.newPage(); // 新标签页：旧网址每个会话只检查一次
  p2.on('pageerror', e => errors.push(String(e)));
  await p2.goto(OLD + '/michelin-guide/?restaurant=a%2Fb#c=x');
  await p2.waitForFunction(() => location.origin === 'https://michelin.sparrowcinema.org', null, { timeout: 30000 });
  assert(p2.url().endsWith('/?restaurant=a%2Fb#c=x'), 'departure keeps the link: ' + p2.url());

  const real = errors.filter(e => !/Failed to fetch|NetworkError|supabase|Load failed|Leaflet|L is not defined/i.test(e));
  assert(!real.length, 'page errors: ' + real.join(' | '));
  console.log('PASS: browser domain move — ' + hops + ' bridge hops, 1.2MB value intact, route kept, 2 photos moved via the popup, no re-bounce, old page forwards once the new address is live.');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
