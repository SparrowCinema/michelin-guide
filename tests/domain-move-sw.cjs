// 换网址后的 service worker：旧网址装着离线缓存的老用户，在 GitHub 把旧网址整站 301 到新网址之后，
// 再打开旧网址应该跟着跳到新网址，而不是一直显示缓存里的旧页面。
// node tests/domain-move-sw.cjs [sw.js 路径，默认本仓库]
// 用本地 https 服务器（临时自签证书，SW_CERT/SW_KEY 指定）+ 浏览器的主机名映射模拟两个网址（请求拦截会绕过 service worker，测不出来）。
// 运行环境有 HTTP(S)_PROXY 时先去掉，否则浏览器连不到本地服务器。传入改前的 sw.js 会失败（停在旧网址），用来证明测试有效。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs'), path = require('path'), https = require('https'), assert = require('assert/strict');
const root = path.resolve(__dirname, '..'), swFile = path.resolve(process.argv[2] || path.join(root, 'sw.js'));
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.webp': 'image/webp' };
(async () => {
  let moved = false;
  const server = https.createServer({ cert: fs.readFileSync(process.env.SW_CERT), key: fs.readFileSync(process.env.SW_KEY) }, (req, res) => {
    const u = new URL(req.url, 'http://' + req.headers.host), host = req.headers.host.split(':')[0];
    let file = null;
    if (host === 'sparrowcinema.github.io' && u.pathname.startsWith('/michelin-guide/')) {
      const rest = u.pathname.slice('/michelin-guide/'.length);
      if (moved) { res.writeHead(301, { location: 'https://michelin.sparrowcinema.org:' + port + '/' + rest + u.search }); return res.end(); }
      file = rest === 'sw.js' ? swFile : path.join(root, decodeURIComponent(rest) || 'index.html');
    } else if (host === 'michelin.sparrowcinema.org') file = path.join(root, decodeURIComponent(u.pathname.slice(1)) || 'index.html');
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(fs.readFileSync(file));
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port, OLD = 'https://sparrowcinema.github.io:' + port, NEW = 'https://michelin.sparrowcinema.org:' + port;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--host-resolver-rules=MAP sparrowcinema.github.io 127.0.0.1, MAP michelin.sparrowcinema.org 127.0.0.1', '--ignore-certificate-errors', '--no-proxy-server'] });
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(OLD + '/michelin-guide/');
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 60000 }).catch(async () => { await page.reload(); await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 60000 }); });
  const before = await page.goto(OLD + '/michelin-guide/?x=1');
  assert(before.fromServiceWorker(), 'page load should go through the service worker');
  moved = true;
  await page.goto(OLD + '/michelin-guide/?restaurant=a%2Fb').catch(e => console.log('nav:', e.message.split('\n')[0]));
  await page.waitForTimeout(3000);
  const where = page.url(), shown = await page.evaluate(() => location.href).catch(() => 'error page');
  await browser.close(); server.close();
  assert(where.startsWith(NEW + '/'), 'stuck on the old address: ' + where + ' / ' + shown);
  console.log('PASS: service worker follows the 301 to the new address (' + where.replace(':' + port, '') + ')');
})().catch(e => { console.error(String(e.message || e)); process.exit(1); });
