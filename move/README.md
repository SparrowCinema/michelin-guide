# 米其林名录 · 旧网址搬家页

由 SparrowCinema/michelin-guide 仓库的 `node tools/build_move_bridge.js` 生成，不要直接改这里的文件。

- `move.html`：新网址 https://michelin.sparrowcinema.org 第一次打开时会整页跳到这里，读出旧网址（sparrowcinema.github.io/michelin-guide）浏览器里的收藏和记录，
  通过网址 # 片段带回新网址；用餐照片在用户点「搬过来」后由小窗口用 postMessage 交回。数据只在用户浏览器里传递，不上传服务器；只会交给 https://michelin.sparrowcinema.org。
- `move-check.js`：新网址先加载它，确认搬家页可用后才跳转，避免用户停在 404 页。

和根目录的观影护照搬家页（move.html）互不相干，各读各的键。**不要给 sparrowcinema.github.io 仓库绑定自定义域名。**
