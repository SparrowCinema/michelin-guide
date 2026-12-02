#!/usr/bin/env node
/* 生成换网址用的「搬家页」（docs/domain-move.md）：node tools/build_move_bridge.js（加 --check 只检查是否最新）
   产物在 move/，要放到旧源上一个不会被 301 的位置：仓库 SparrowCinema/sparrowcinema.github.io 的 michelin-move/ 目录
   （网址 https://sparrowcinema.github.io/michelin-move/move.html）。本仓库绑定 michelin.sparrowcinema.org 后，
   sparrowcinema.github.io/michelin-guide/* 会被 GitHub 整站跳转，但同一个源下其他仓库的页面不会，而 localStorage / IndexedDB 按源共享，
   所以搬家页读得到旧网址上的收藏、记录和照片。改了 domain-move.js 后重新运行并把 move/ 下的文件同步到那个仓库。 */
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..'), out = path.join(root, 'move');
const lib = fs.readFileSync(path.join(root, 'domain-move.js'), 'utf8');
const M = require('../domain-move.js').MOVE;
const host = M.to.replace('https://', '');

const bridge = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<title>米其林名录 · 正在搬到新网址</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans SC",sans-serif;background:#faf8f6;color:#1f1b1a;text-align:center}p{margin:0 24px}small{color:#7a716e}@media(prefers-color-scheme:dark){body{background:#161312;color:#f1ebe8}small{color:#a39893}}</style>
</head><body>
<p id="msg">正在把本机的收藏和记录搬到新网址…<br><small>只在你的浏览器里搬运，不经过任何服务器。</small></p>
<noscript><p>请开启 JavaScript，或直接打开 <a href="${M.to}/">${host}</a></p></noscript>
<script>
${lib}
</script>
<script>
(function(){
  var go = function(){ location.replace(${JSON.stringify(M.to + '/')}); };
  var msg = document.getElementById('msg');
  var photos = /[?&]photos=1\\b/.test(location.search);
  if (photos) msg.innerHTML = '正在把用餐照片交给米其林名录…<br><small>只在你的浏览器里搬运，不经过任何服务器。</small>';
  try {
    MGMove.runBridge({ ls: localStorage, idb: window.indexedDB, location: location, opener: window.opener }).then(function (r) {
      if (!photos) return;
      msg.innerHTML = r === 'no-opener' ? '请回到米其林名录（<a href="${M.to}/">${host}</a>）点「搬过来」。' : '照片已经交给米其林名录，可以关掉这个窗口了。';
      if (r !== 'no-opener') setTimeout(function(){ try { window.close(); } catch (e) {} }, 800);
    })["catch"](function(){ if (!photos) go(); });
  } catch (e) { if (!photos) go(); }
})();
</script>
</body></html>
`;

const check = `/* 新网址用它确认搬家页已部署（domain-move.js 的 probe） */\nwindow.__mgMoveOK = 1;\n`;

const readme = `# 米其林名录 · 旧网址搬家页

由 SparrowCinema/michelin-guide 仓库的 \`node tools/build_move_bridge.js\` 生成，不要直接改这里的文件。

- \`move.html\`：新网址 ${M.to} 第一次打开时会整页跳到这里，读出旧网址（sparrowcinema.github.io/michelin-guide）浏览器里的收藏和记录，
  通过网址 # 片段带回新网址；用餐照片在用户点「搬过来」后由小窗口用 postMessage 交回。数据只在用户浏览器里传递，不上传服务器；只会交给 ${M.targets.join('、')}。
- \`move-check.js\`：新网址先加载它，确认搬家页可用后才跳转，避免用户停在 404 页。

和根目录的观影护照搬家页（move.html）互不相干，各读各的键。**不要给 sparrowcinema.github.io 仓库绑定自定义域名。**
`;

fs.mkdirSync(out, { recursive: true });
const files = { 'move.html': bridge, 'move-check.js': check, 'README.md': readme };
if (process.argv.includes('--check')) {
  const stale = Object.keys(files).filter(f => !fs.existsSync(path.join(out, f)) || fs.readFileSync(path.join(out, f), 'utf8') !== files[f]);
  if (stale.length) { console.error('move/ 不是最新，请运行 node tools/build_move_bridge.js：' + stale.join(', ')); process.exit(1); }
  console.log('PASS: move/ bridge files are up to date.');
} else {
  for (const f in files) fs.writeFileSync(path.join(out, f), files[f]);
  console.log('wrote move/: ' + Object.keys(files).join(', '));
}
