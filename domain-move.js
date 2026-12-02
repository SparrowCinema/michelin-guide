/* 米其林名录 · 换网址时把本机记录带到新网址（docs/domain-move.md）。
   做法和观影护照换域名一样（SparrowTribe shared/domain-move.js），只是键、网址和搬家页位置不同：
   浏览器的 localStorage / IndexedDB 按「源」隔离，sparrowcinema.github.io 上的收藏、去过、评分、用餐照片，换到 michelin.sparrowcinema.org 后读不到；
   GitHub Pages 绑定自定义域名后又会把 sparrowcinema.github.io/michelin-guide/* 直接 301 到新网址，旧页面没机会运行。
   所以在旧源上一个不会被跳转的位置放一张「搬家页」（MOVE.bridge，仓库 sparrowcinema.github.io 的 michelin-move/，由 tools/build_move_bridge.js 生成）：
     · 本机记录（localStorage）：新网址第一次打开 → 整页跳到搬家页（顶层跳转，不用 iframe：浏览器会把 iframe 里的存储按顶层网站分区，读不到真数据）
       → 搬家页读出旧源的 mg / mg-* 记录，压缩后放进网址 #mgmig= 片段带回（片段不会发给服务器；太大时分几段来回）→ 新网址写入、整页重新载入一次。
     · 用餐照片（IndexedDB，可能有几十 MB，不适合放进网址）：搬家页顺便数一下旧源有几张，新网址提示「把照片搬过来」，
       用户点一下后在小窗口打开搬家页，搬家页用 postMessage 把照片直接交给打开它的新网址页面（只交给 MOVE.to 这个源）。
   只认白名单里的键；搬家页只把数据交给 MOVE.targets 里的源；旧源的数据不删除，留作备份。网站、搬家页和测试共用这一份文件（只用 ES5 + Promise）。 */
(function (root) {
  'use strict';
  var MOVE = {
    from: 'https://sparrowcinema.github.io',
    to: 'https://michelin.sparrowcinema.org',
    targets: ['https://michelin.sparrowcinema.org'],
    bridge: 'https://sparrowcinema.github.io/michelin-move/move.html',
    ready: '/move-ready.json',           // 新网址上线后才读得到：旧网址据此判断新网址已经生效
    flag: 'mg-moved-in-v1',              // 新源：已经搬过（或确认没有可搬的）
    outFlag: 'mg-moved-out-v1',          // 旧源：记录被读出过的时间（只做记录，旧数据不删除）
    photos: 'mg-moved-photos-v1',        // 新源：旧源还有几张照片没搬 {n, t}；搬完或用户说不用了就改成 {n:0,...}
    db: 'mg-media', store: 'photos',     // 与 meal-photos.js 一致
    frag: 'mgmig',
    chunk: 900000                        // 每段网址片段的字符数；各浏览器的网址上限都在 2MB 左右或以上
  };
  var SKIP = { 'mg-moved-in-v1': 1, 'mg-moved-out-v1': 1, 'mg-moved-photos-v1': 1, 'mg-heal': 1 };
  /* 新源上只要有这些键之一，就说明用户已经在新网址用过，不再自动搬（避免旧数据盖掉新数据） */
  var USER = ['mg-fav', 'mg-personal', 'mg-sync'];

  function keep(k) {
    if (typeof k !== 'string' || SKIP[k]) return false;
    return k === 'mg' || k.indexOf('mg-') === 0;
  }
  function collect(ls) {
    var out = {}, n = 0;
    for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (keep(k)) { var v = ls.getItem(k); if (v !== null) { out[k] = v; n++; } } }
    return n ? out : null;
  }
  function emptyVal(v) { return !v || v === '{}' || v === '[]' || v === 'null' || v === '{"v":{},"p":{}}'; }
  function hasUserData(ls) {
    for (var i = 0; i < USER.length; i++) { var v = ls.getItem(USER[i]); if (!emptyVal(v)) { if (USER[i] !== 'mg-personal' || personalHasData(v)) return true; } }
    return false;
  }
  function personalHasData(v) {
    /* 默认值 {version:2,trips:[],records:{}} 不算用户数据；只看有没有餐厅记录或行程 */
    try {
      var o = JSON.parse(v); if (!o || typeof o !== 'object') return false;
      for (var k in o) { if (k === 'version') continue; var x = o[k]; if (x && (typeof x !== 'object' || Object.keys(x).length)) return true; }
      return false;
    } catch (e) { return true; }
  }
  /* FNV-1a，校验各段拼回来的是同一份数据 */
  function hash(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8) + s.length.toString(36);
  }
  function b64u(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64u(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function utf8(s) { return new TextEncoder().encode(s); }
  function unutf8(b) { return new TextDecoder().decode(b); }
  function pipe(bytes, Stream, kind) {
    var stream = new Blob([bytes]).stream().pipeThrough(new Stream(kind));
    return new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  }
  /* 编码：g=gzip（有 CompressionStream 时），u=不压缩。meta.p = 旧源上的照片张数 */
  function encode(obj, meta) {
    var body = { v: 1, d: obj || {} }; if (meta && meta.p) body.p = meta.p;
    var raw = utf8(JSON.stringify(body));
    if (typeof CompressionStream === 'function') {
      return pipe(raw, CompressionStream, 'gzip').then(function (z) { return 'g' + b64u(z); }, function () { return 'u' + b64u(raw); });
    }
    return Promise.resolve('u' + b64u(raw));
  }
  function decodeFull(str) {
    var kind = str.charAt(0), bytes = unb64u(str.slice(1));
    var p = kind === 'g' ? pipe(bytes, DecompressionStream, 'gzip') : kind === 'u' ? Promise.resolve(bytes) : Promise.reject(new Error('bad kind'));
    return p.then(function (b) {
      var o = JSON.parse(unutf8(b));
      if (!o || o.v !== 1 || !o.d || typeof o.d !== 'object') throw new Error('bad payload');
      return { d: o.d, p: Math.max(0, Math.min(100000, +o.p || 0)) };
    });
  }
  function decode(str) { return decodeFull(str).then(function (o) { return o.d; }); }
  /* 片段格式：#mgmig=1.<id>.<第几段>.<共几段>.<数据>；没有可搬的数据时 #mgmig=1.0.0.0. */
  function pieces(str, size) {
    size = size || MOVE.chunk;
    var id = hash(str), n = Math.max(1, Math.ceil(str.length / size)), out = [];
    for (var i = 0; i < n; i++) out.push('1.' + id + '.' + i + '.' + n + '.' + str.slice(i * size, (i + 1) * size));
    return out;
  }
  function parse(fragment) {
    var m = new RegExp('^#?' + MOVE.frag + '=1\\.([0-9a-z]+)\\.(\\d+)\\.(\\d+)\\.([A-Za-z0-9_-]*)$').exec(fragment || '');
    if (!m) return null;
    var i = +m[2], n = +m[3];
    if (m[1] === '0') return { empty: true };
    if (!(n >= 1 && n <= 64 && i < n)) return null;
    return { id: m[1], i: i, n: n, data: m[4] };
  }
  function assemble(parts) {
    if (!parts || !parts.length) return null;
    var id = parts[0].id, n = parts[0].n, s = '';
    for (var i = 0; i < n; i++) { var p = parts[i]; if (!p || p.id !== id || p.i !== i || p.n !== n) return null; s += p.data; }
    return hash(s) === id ? s : null;
  }
  /* 写入新源。只在新源还没有用户数据时调用，所以按旧源覆盖（新源里最多只有启动时写下的默认设置） */
  function apply(ls, obj) {
    var n = 0;
    for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj, k) && keep(k) && typeof obj[k] === 'string') { try { ls.setItem(k, obj[k]); n++; } catch (e) {} }
    return n;
  }
  function targetOK(url) {
    try {
      var u = new URL(url);
      return MOVE.targets.indexOf(u.origin) >= 0 && u.username === '' && u.password === '';
    } catch (e) { return false; }
  }
  function bridgeURL(to, part) {
    return MOVE.bridge + '?to=' + encodeURIComponent(to) + '&part=' + (part || 0);
  }

  /* ——— IndexedDB（照片）——— */
  function idbOpen(idb, create) {
    return new Promise(function (res, rej) {
      if (!idb) { rej(new Error('no indexedDB')); return; }
      var q, made = false;
      try { q = idb.open(MOVE.db, 1); } catch (e) { rej(e); return; }
      q.onupgradeneeded = function () { made = true; if (create) q.result.createObjectStore(MOVE.store, { keyPath: 'id' }); };
      q.onsuccess = function () {
        var db = q.result;
        if (!db.objectStoreNames.contains(MOVE.store)) { db.close(); if (made && !create) { try { idb.deleteDatabase(MOVE.db); } catch (e) {} } res(null); return; }
        res(db);
      };
      q.onerror = function () { rej(q.error); };
    });
  }
  function idbAll(idb, what) {
    return idbOpen(idb, false).then(function (db) {
      if (!db) return what === 'count' ? 0 : [];
      return new Promise(function (res, rej) {
        var t = db.transaction(MOVE.store, 'readonly'), s = t.objectStore(MOVE.store);
        var r = what === 'count' ? s.count() : what === 'keys' ? s.getAllKeys() : s.getAll();
        r.onsuccess = function () { res(r.result); }; t.oncomplete = function () { db.close(); };
        t.onerror = t.onabort = function () { db.close(); rej(t.error); };
      });
    });
  }
  function photoCount(idb) { return idbAll(idb, 'count')["catch"](function () { return 0; }); }
  /* 只写入新源还没有的照片（按 id），返回写入张数 */
  function savePhotos(idb, records) {
    var list = [];
    for (var i = 0; i < (records || []).length; i++) { var r = records[i]; if (r && typeof r.id === 'string' && /^p-[a-z0-9-]{4,60}$/.test(r.id)) list.push(r); }
    if (!list.length) return Promise.resolve(0);
    return idbOpen(idb, true).then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction(MOVE.store, 'readwrite'), s = t.objectStore(MOVE.store), n = 0;
        list.forEach(function (rec) { var g = s.getKey ? s.getKey(rec.id) : s.get(rec.id); g.onsuccess = function () { if (g.result === undefined) { s.put(rec); n++; } }; });
        t.oncomplete = function () { db.close(); res(n); }; t.onerror = t.onabort = function () { db.close(); rej(t.error); };
      });
    });
  }

  /* ——— 搬家页（旧源）———
     env: {ls, idb, location:{search, replace}, opener?, close?}；返回 Promise */
  function runBridge(env) {
    if (/[?&]photos=1\b/.test(env.location.search)) return runPhotoBridge(env);
    var q = /[?&]to=([^&#]*)/.exec(env.location.search), pm = /[?&]part=(\d+)/.exec(env.location.search);
    var to = q ? decodeURIComponent(q[1]) : '', part = pm ? +pm[1] : 0;
    if (!targetOK(to)) to = MOVE.to + '/';
    to = to.split('#')[0];
    var data = null;
    try { data = collect(env.ls); } catch (e) {}
    /* 每一段都要按同一份数据切，所以每次都数照片（各段的校验码要对得上） */
    return photoCount(env.idb).then(function (p) {
      if (!data && !p) { env.location.replace(to + '#' + MOVE.frag + '=1.0.0.0.'); return to; }
      return encode(data || {}, { p: p }).then(function (str) {
        var list = pieces(str), piece = list[Math.min(part, list.length - 1)];
        try { env.ls.setItem(MOVE.outFlag, String(Date.now())); } catch (e) {}
        var url = to + '#' + MOVE.frag + '=' + piece;
        env.location.replace(url);
        return url;
      });
    });
  }
  /* 照片搬家（小窗口）：读出旧源 IndexedDB 里的全部照片，交给打开它的新网址页面。targetOrigin 写死为 MOVE.to，别的网站打开它也拿不到 */
  function runPhotoBridge(env) {
    var op = env.opener;
    if (!op) return Promise.resolve('no-opener');
    var send = function (msg) { try { op.postMessage(msg, MOVE.to); } catch (e) {} };
    return idbAll(env.idb, 'all').then(function (all) {
      var batch = [], size = 0, sent = 0;
      for (var i = 0; i < all.length; i++) {
        batch.push(all[i]); size += recSize(all[i]);
        if (size > 8e6 || batch.length >= 40) { send({ type: 'mg-move-photos', part: batch, done: false }); sent += batch.length; batch = []; size = 0; }
      }
      send({ type: 'mg-move-photos', part: batch, done: true, total: all.length }); sent += batch.length;
      try { env.ls.setItem(MOVE.outFlag, String(Date.now())); } catch (e) {}
      return sent;
    }, function () { send({ type: 'mg-move-photos', part: [], done: true, total: 0, error: 1 }); return 0; });
  }
  function recSize(r) { var n = 0; for (var k in r) { var v = r[k]; if (v && typeof v.size === 'number') n += v.size; else if (typeof v === 'string') n += v.length; } return n; }

  /* ——— 新网址（新源）———
     在页面最前面调用，返回 Promise：'leave' 表示页面正在跳走（启动直接跳过），否则 null，照常启动。
     写入记录后整页重新载入一次（各脚本有的在载入时就把本机记录读进内存），之后网址里不再带 #mgmig。
     env: {ls, ss, location:{origin, pathname, search, hash, replace, reload?}, history, probe:()=>Promise<bool>} */
  function runArrive(env) {
    var ls = env.ls, ss = env.ss, loc = env.location, R = function (v) { return Promise.resolve(v); };
    if (MOVE.targets.indexOf(loc.origin) < 0 && !env.force) return R(null);
    try { ls.getItem(MOVE.flag); ss.getItem('x'); } catch (e) { return R(null); } // 无痕模式等存储不可用：不搬
    var again = /[?&]move=again\b/.test(loc.search);
    var base = loc.origin + loc.pathname + loc.search.replace(/([?&])move=again\b&?/, '$1').replace(/[?&]$/, '');
    if (again) { ls.removeItem(MOVE.flag); ls.removeItem(MOVE.photos); ss.removeItem('mg-mig-tried'); }
    var got = parse(loc.hash);
    if (got) {
      var ret = function () { var r = ss.getItem('mg-mig-ret') || ''; ss.removeItem('mg-mig-ret'); ss.removeItem('mg-mig-parts'); return r; };
      var clean = function () { try { env.history.replaceState(null, '', base + ret()); } catch (e) {} return R(null); };
      if (got.empty) { ls.setItem(MOVE.flag, JSON.stringify({ t: Date.now(), n: 0 })); return clean(); }
      var parts = [];
      try { parts = JSON.parse(ss.getItem('mg-mig-parts') || '[]'); } catch (e) {}
      if (got.i === 0) parts = [];
      parts[got.i] = got;
      if (got.i + 1 < got.n) {
        try { ss.setItem('mg-mig-parts', JSON.stringify(parts)); } catch (e) { return clean(); }
        loc.replace(bridgeURL(base, got.i + 1));
        return R('leave');
      }
      var str = assemble(parts);
      if (!str) return clean(); // 各段对不上：不设标记，下次会话再试
      return decodeFull(str).then(function (o) {
        var n = hasUserData(ls) ? 0 : apply(ls, o.d);
        ls.setItem(MOVE.flag, JSON.stringify({ t: Date.now(), n: n }));
        if (o.p) ls.setItem(MOVE.photos, JSON.stringify({ n: o.p, t: Date.now() }));
        if (n) ss.setItem('mg-mig-done', String(n));
        /* 目标网址和当前只差 # 片段时 replace 不会重新载入，所以先改网址再整页 reload */
        var target = base + ret();
        try { env.history.replaceState(null, '', target); } catch (e) {}
        if (typeof loc.reload === 'function') loc.reload(); else loc.replace(target);
        return 'leave';
      }, clean);
    }
    if (ls.getItem(MOVE.flag)) return R(null);
    if (hasUserData(ls)) { ls.setItem(MOVE.flag, JSON.stringify({ t: Date.now(), n: 0, skip: 'has-data' })); return R(null); }
    if (ss.getItem('mg-mig-tried')) return R(null); // 本次会话已经试过（搬家页打不开等），不再来回跳
    ss.setItem('mg-mig-tried', '1');
    /* 先确认搬家页打得开，打不开（还没部署、网络不通）就照常启动，下次会话再试，不让用户停在 404 页 */
    return (env.probe ? env.probe() : R(true)).then(function (ok) {
      if (!ok) return null;
      ss.setItem('mg-mig-ret', loc.hash || '');
      loc.replace(bridgeURL(base, 0));
      return 'leave';
    }, function () { return null; });
  }

  /* 新网址：用户点「把照片搬过来」后调用（必须在点击里同步调用，否则小窗口会被拦截）。
     env: {ls, idb, open:(url)=>Window, addEventListener, removeEventListener, timeout?}；返回 Promise<{saved,total}> */
  function pullPhotos(env) {
    var win = env.open(MOVE.bridge + '?photos=1');
    if (!win) return Promise.reject(new Error('blocked'));
    return new Promise(function (res, rej) {
      var saved = 0, chain = Promise.resolve(), timer = null;
      var arm = function () { clearTimeout(timer); timer = setTimeout(function () { stop(); rej(new Error('timeout')); }, env.timeout || 60000); };
      var stop = function () { clearTimeout(timer); env.removeEventListener('message', on); try { win.close(); } catch (e) {} };
      var on = function (e) {
        if (e.origin !== MOVE.from || e.source !== win || !e.data || e.data.type !== 'mg-move-photos') return;
        arm();
        var d = e.data;
        chain = chain.then(function () { return savePhotos(env.idb, d.part); }).then(function (n) { saved += n; });
        if (d.done) chain.then(function () {
          stop();
          if (d.error) { rej(new Error('bridge')); return; }
          try { env.ls.setItem(MOVE.photos, JSON.stringify({ n: 0, t: Date.now(), saved: saved, total: d.total || 0 })); } catch (x) {}
          res({ saved: saved, total: d.total || 0 });
        }, function (err) { stop(); rej(err); });
      };
      env.addEventListener('message', on);
      arm();
    });
  }
  function pendingPhotos(ls) {
    try { var o = JSON.parse(ls.getItem(MOVE.photos) || 'null'); return o && o.n > 0 ? o.n : 0; } catch (e) { return 0; }
  }
  function dismissPhotos(ls) {
    try { ls.setItem(MOVE.photos, JSON.stringify({ n: 0, t: Date.now(), skip: 1 })); } catch (e) {}
  }

  /* 旧网址上运行的页面（新网址生效前的旧版本、被 service worker 缓存的旧页面）：
     新网址已上线（MOVE.ready 读得到）时转到新网址；添加到主屏幕的 App 模式不自动跳（iOS 主屏幕 App 的存储和浏览器分开，跳过去也带不走），返回 'banner' 提示用户。 */
  function runDepart(env) {
    var loc = env.location;
    if (loc.origin !== MOVE.from) return Promise.resolve(null);
    try { if (env.ss.getItem('mg-depart-checked')) return Promise.resolve(null); env.ss.setItem('mg-depart-checked', '1'); } catch (e) {}
    return env.fetch(MOVE.to + MOVE.ready + '?t=' + Date.now(), { cache: 'no-store' }).then(function (r) {
      if (!r || !r.ok) return null;
      if (env.standalone) return 'banner';
      loc.replace(MOVE.to + '/' + loc.search + loc.hash);
      return 'leave';
    }, function () { return null; });
  }

  var api = {
    MOVE: MOVE, keep: keep, collect: collect, hasUserData: hasUserData, hash: hash, encode: encode, decode: decode, decodeFull: decodeFull,
    pieces: pieces, parse: parse, assemble: assemble, apply: apply, targetOK: targetOK, bridgeURL: bridgeURL,
    photoCount: photoCount, savePhotos: savePhotos, pendingPhotos: pendingPhotos, dismissPhotos: dismissPhotos,
    runBridge: runBridge, runPhotoBridge: runPhotoBridge, runArrive: runArrive, runDepart: runDepart, pullPhotos: pullPhotos
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MGMove = api;
})(typeof self !== 'undefined' ? self : this);
