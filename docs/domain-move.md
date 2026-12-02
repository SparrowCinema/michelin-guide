# 换网址：sparrowcinema.github.io/michelin-guide → michelin.sparrowcinema.org

用户 2026-12-02 决定把米其林名录放到观影护照域名 `sparrowcinema.org` 的子域名 `michelin.sparrowcinema.org`，和观影护照（`sparrowcinema.org`，SparrowTribe 仓库）各自独立发布。做法沿用观影护照换域名的方案（SparrowTribe `docs/domain-move.md`）。

## 为什么不能直接绑定

1. **收藏、去过、评分、行程在浏览器本机**（localStorage 的 `mg` / `mg-*`），**用餐照片在 IndexedDB `mg-media`**。浏览器按「源」隔离，换到新网址后读不到，老用户会以为记录没了。
2. **GitHub Pages 绑定自定义域名后会把 `sparrowcinema.github.io/michelin-guide/*` 整站 301 到新网址**，旧页面没有机会运行迁移代码。
3. **service worker**：旧版 `sw.js` 对页面用 `fetch(req.url)`，跟随 301 后拿到的是「跳转过的」响应，浏览器不接受它作为页面导航的结果，老用户会一直停在旧网址（`tests/domain-move-sw.cjs` 用旧 sw.js 复现）。`sw.js` 本身也会被 301，浏览器无法再更新它，所以修好的 sw.js **必须在绑定域名之前**装进老用户的浏览器。

## 方案（第一阶段：这次 PR，在新网址生效前不起作用）

- `domain-move.js`：网站、搬家页、测试共用。
  - **搬家页**放在旧源上一个不会被 301 的位置：仓库 `SparrowCinema/sparrowcinema.github.io`（观影护照搬家页所在仓库，**永远不绑定自定义域名**）的 `michelin-move/` 目录，网址 `https://sparrowcinema.github.io/michelin-move/move.html`。同一个源下的其他仓库页面读得到米其林写下的记录。产物由 `node tools/build_move_bridge.js` 生成在 `move/`，复制到那个仓库即可；和根目录的观影护照搬家页互不相干。
  - **新网址第一次打开**（`index.html` 最前面的加载器，启动先等 `window.MG_MOVE`）：本机没有用户记录、也没搬过 → 先加载 `move-check.js` 确认搬家页可用（打不开就照常启动，下次会话再试）→ 整页跳到搬家页（顶层跳转；iframe 里的存储会被浏览器按顶层网站分区）→ 搬家页读出 `mg` / `mg-*`，gzip 后放进 `#mgmig=` 片段带回（片段不发给服务器；超过 90 万字符分段来回；整份数据有校验）→ 新网址写入、记下 `mg-moved-in-v1`，整页重新载入一次并恢复原来的 `#筛选` 和 `?restaurant=` 链接，轻提示「已把旧网址上的收藏和记录搬到新网址」。
  - **照片**可能有几十 MB，不放进网址：搬家页顺便数一下旧源有几张，新网址底部出现卡片「旧网址上还有 N 张用餐照片」，用户点「搬过来」后在小窗口打开搬家页，搬家页用 `postMessage` 把照片（Blob）直接交给新网址页面，只写入新源还没有的照片，然后重新载入。`postMessage` 的目标源写死为 `https://michelin.sparrowcinema.org`，别的网站打开搬家页也拿不到。
  - 搬家页只会把数据交给 `https://michelin.sparrowcinema.org`；观影护照等同源其他应用的记录不会被带走；旧源的数据不删除，留作备份。
  - 新网址上已经有用户记录时不自动搬，避免旧数据盖掉新数据。手动重搬：网址加 `?move=again`。
  - **旧网址上仍在运行的页面**（新网址生效前的旧版本）：读得到 `https://michelin.sparrowcinema.org/move-ready.json` 时转到新网址（保留 `?restaurant=` 和 `#筛选`）；主屏幕 App 模式不跳（iOS 主屏幕 App 的存储和浏览器分开，跳过去也带不走），改为提示用「我的 › 数据与同步」的同步码带走记录，再重新添加到主屏幕。
- `sw.js`（mg-v71）：页面导航单独处理，拿到 `opaqueredirect` 时交给浏览器跟随跳转。
- 测试：`tests/domain-move.test.js`（往返、分段、白名单、目标源、失败情况，随 CI 运行）；`tests/domain-move.cjs`（真 Chrome，拦截请求模拟两个源：1.2MB 字段分两段完整搬运、路由保留、两张照片经小窗口搬运、第二次不再跳、旧页面转到新网址）；`tests/domain-move-sw.cjs`（本地 https + 主机名映射，验证装着离线缓存的老用户在 301 后跟到新网址；用旧 sw.js 会失败）。

## 第二阶段：上线步骤

1. **合并本 PR**（Claude，经用户同意），确认 Pages 部署成功。
2. **搬家页**（Claude，需要 `sparrowcinema.github.io` 仓库写权限）：把 `move/` 下三个文件放到该仓库的 `michelin-move/`，确认 `https://sparrowcinema.github.io/michelin-move/move-check.js` 能打开。
3. **等老用户装上新的 sw.js**：建议合并后至少等一到两周再做第 5 步，让常用的人打开过一次新版本。没等到的人，绑定后打开旧网址可能停在旧页面（数据还在旧网址上，没丢）。
4. **Porkbun DNS**（用户）：添加 CNAME `michelin` → `sparrowcinema.github.io`。不需要别的记录；`sparrowcinema.org` 已在 GitHub 账户验证过，子域名不会被别人抢用。
5. **绑定域名**（用户）：仓库 michelin-guide → Settings → Pages → Custom domain 填 `michelin.sparrowcinema.org`，等证书签发后勾选 Enforce HTTPS。
6. **第二阶段 PR**（Claude）：`index.html` 的 canonical / og:url、`sitemap.xml`（`tools/build_sitemap.py`）、README 里的网址换成 `https://michelin.sparrowcinema.org/`；如需要，在观影护照里加入口链接。
7. **验收**：新网址正常打开；用一台有旧收藏的手机打开新网址，收藏、去过、照片都在；旧网址（含 `?restaurant=`）跳到新网址同一家餐厅；云同步照常。

## 已知限制

- 只能搬当时这台浏览器里的记录；别的浏览器 / 设备各自第一次打开新网址时分别搬（或用同步码）。
- iOS 主屏幕 App 用户需要用同步码带走记录。
- 照片搬运要用户点一下（小窗口必须由点击打开），浏览器拦截弹窗时会提示允许后再试。
- 浏览器禁用存储（部分无痕模式）时不搬。
