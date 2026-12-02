// End-to-end verification of global i18n, performance, map clustering/split-view,
// active filters, sorting, search autocomplete, route customization, and sync QR/privacy.
const assert=require('node:assert/strict'),http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {chromium}=require('playwright');

(async()=>{
  const base=path.resolve(__dirname,'..');
  const swText=fs.readFileSync(path.join(base,'sw.js'),'utf8');
  const ver=swText.match(/const ASSET_VER = "([^"]+)"/)[1];
  const cssText=fs.readFileSync(path.join(base,'upgrade.css'),'utf8');
  const htmlText=fs.readFileSync(path.join(base,'index.html'),'utf8');
  // Font preload and @font-face must share the exact same asset version; only the small Latin slice is preloaded.
  assert(htmlText.includes('passport-editorial-latin.woff2?v='+ver),'index.html preload font version mismatch');
  assert(!htmlText.includes('passport-editorial-cjk.woff2'),'the large CJK slice must not be preloaded');
  assert(cssText.includes('passport-editorial-latin.woff2?v='+ver)&&cssText.includes('passport-editorial-cjk.woff2?v='+ver),'upgrade.css @font-face version mismatch');

  const server=http.createServer((req,res)=>{
    let p=path.resolve(base,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
    if(p===base)p=path.join(base,'index.html');
    if(!p.startsWith(base+path.sep)){res.writeHead(403);return res.end();}
    res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.ttf':'font/ttf'})[path.extname(p)]||'text/plain');
    try{res.end(fs.readFileSync(p));}catch(e){res.writeHead(404);res.end('');}
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const url='http://127.0.0.1:'+server.address().port,shots=process.env.SCREENSHOT_DIR;
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});

  try{
    const leaflet=path.dirname(require.resolve(process.env.LEAFLET_MODULE||'leaflet'));
    const stubRoutes=async ctx=>{
      await ctx.route(/^https:\/\/(?!127\.0\.0\.1|dclxhxxjktegyiwafmsv).*/,r=>r.fulfill({status:404,body:''}));
      await ctx.route(/https:\/\/.*(autonavi|arcgisonline|tile\.openstreetmap).*$/,r=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':'*'},contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=','base64')}));
      await ctx.route(/https:\/\/.*leaflet.*\.(js|css)$/,r=>r.fulfill({path:path.join(leaflet,r.request().url().endsWith('.css')?'leaflet.css':'leaflet.js')}));
    };

    const assertCenteredMapLabels=async (page,selector)=>{
      const geometry=await page.locator('#map '+selector).evaluateAll(labels=>labels.map(label=>{
        const range=document.createRange();
        range.selectNodeContents(label);
        const text=range.getBoundingClientRect(),circle=label.getBoundingClientRect();
        return {label:label.textContent,x:text.left+text.width/2-circle.left-circle.width/2,
          y:text.top+text.height/2-circle.top-circle.height/2,width:text.width,diameter:circle.width,height:circle.height};
      }));
      assert(geometry.length>0,'map should render '+selector);
      for(const {label,x,y,width,diameter,height} of geometry){
        assert(Math.abs(x)<=1&&Math.abs(y)<=2,`map label ${label} should be centered inside its circle (${x}, ${y})`);
        assert(width<diameter&&Math.abs(diameter-height)<=1,`map label ${label} should fit a circular marker`);
      }
    };

    // ---- 1. Desktop zh UX: autocomplete, active filters, sort, saved filters, map clustering + split-view ----
    const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1280,height:900}});
    await stubRoutes(ctx);
    const page=await ctx.newPage(),errors=[];
    page.on('pageerror',e=>errors.push('zh: '+e.message));
    const fontReqs=[];
    page.on('request',req=>{if(req.url().includes('passport-editorial-latin.woff2'))fontReqs.push(req.url());});

    await page.goto(url+'/?lang=zh');
    await page.waitForFunction(()=>typeof DB!=='undefined'&&DB&&document.getElementById('mePassport'));
    assert.equal(new Set(fontReqs).size<=1,true,'editorial font should not be requested with two different versions: '+fontReqs.join(', '));

    // Search autocomplete
    await page.locator('#q').click();
    await page.locator('#q').type('Paris');
    await page.waitForSelector('#searchSuggest:not([hidden]) .sg-item');
    assert((await page.locator('#searchSuggest .sg-item').count())>=3,'autocomplete should list matching suggestions');
    await page.locator('#searchSuggest [data-sg-city]').first().click();
    await page.waitForFunction(()=>!document.getElementById('activeFilters').hidden);
    assert((await page.locator('#activeFilters .af-pill').count())>=2,'active filter chips should show country & city');
    if(shots)await page.screenshot({path:path.join(shots,'zh-desktop-filtered.png')});

    // Directory sort
    await page.selectOption('#dirSort','level');
    await page.waitForFunction(()=>S.so==='level');
    assert.equal(await page.locator('#list .lv').first().innerText(),'★★★');
    await page.selectOption('#dirSort','region');

    // Remove one active filter pill
    await page.locator('#activeFilters [data-rm-filter="ci"]').click();
    await page.waitForFunction(()=>S.ci==='');
    assert.equal(await page.locator('#activeFilters .af-pill').count(),1);
    await page.locator('#activeFilters [data-rm-filter="co"]').click();
    assert(await page.locator('#activeFilters').isHidden());

    // Saved status filter
    await page.evaluate(()=>{const [a,b]=DB.rows;FAV[a.u]=[1,Date.now()];FAV[b.u]=[2,Date.now()];saveFav();render();});
    await page.locator('#filterBtn').click();
    await page.locator('#savedFlags [data-sv="want"]').click();
    await page.locator('#doneSheet').click();
    assert.equal(await page.locator('#list .restaurant-title').count(),1);
    await page.locator('#activeFilters [data-rm-filter="sv"]').click();

    // Desktop Map split-view + Marker Clustering + List->Map locate
    await page.locator('#tabbar [data-tab="map"]').click();
    await page.waitForFunction(()=>MAP.ready&&MAP.layer);
    assert.equal(await page.locator('#browseStage').evaluate(el=>getComputedStyle(el).display),'grid','desktop map tab should use 2-column split view');
    assert((await page.locator('.map-cluster').count())>0,'overview map with >80 points should render clusters');
    await assertCenteredMapLabels(page,'.map-cluster-badge');
    if(shots)await page.screenshot({path:path.join(shots,'zh-desktop-map-split.png')});
    await page.locator('[data-map-focus]').first().click();
    await page.waitForFunction(()=>!!document.querySelector('.leaflet-popup-content'));

    // Detail: booking platform detection + hours link + Apple Maps on Mainland China
    const bookingU=await page.evaluate(()=>DB.rows.find(r=>/tablecheck\.com|resy\.com|opentable\.|exploretock\.com/i.test(r.w||''))?.u);
    if(bookingU){
      await page.evaluate(u=>upOpenDetail(u),bookingU);
      await page.waitForSelector('#detailDlg[open]');
      assert((await page.locator('#detailDlg .detail-plan-actions').innerText()).includes('在线订位'),'booking platform should be detected');
      await page.evaluate(()=>closeAppDialog(document.getElementById('detailDlg')));
    }
    const mlU=await page.evaluate(()=>DB.rows.find(r=>r.ml)?.u);
    await page.evaluate(u=>upOpenDetail(u),mlU);
    assert((await page.locator('#detailDlg .address-tools').innerText()).includes('Apple 地图'));
    await page.evaluate(()=>closeAppDialog(document.getElementById('detailDlg')));

    // Me page: inline summary + 4-language selector + interactive route editing
    await page.locator('#tabbar [data-tab="me"]').click();
    assert(await page.locator('#meSummary').isVisible(),'Me page header should display inline personal summary');
    await page.locator('#meSettings>summary').click();
    assert.equal(await page.locator('#langSeg button').count(),4,'language selector should offer 4 locales');
    if(shots)await page.screenshot({path:path.join(shots,'zh-desktop-me.png')});

    // Interactive route editing (reorder + slot cycle + reset)
    const tripId=await page.evaluate(()=>{
      const tk=DB.rows.filter(r=>DB.T[r.ci][2]==='Tokyo'&&r.lat!=null&&r.l<=2).slice(0,3);
      const t=upNewTrip('Tokyo Edit');
      upSave({...PERSONAL,trips:PERSONAL.trips.map(x=>x.id===t.id?{...x,items:tk.map(r=>r.u)}:x)});
      render();return t.id;
    });
    await page.locator('#meTrips>summary').click();
    await page.locator(`[data-trip-route="${tripId}"]`).first().click();
    await page.waitForSelector('#routeDlg[open] .route-stop');
    const firstBefore=await page.locator('.route-stop .route-name b').first().innerText();
    await page.locator('.route-mv[data-route-move="1"]').first().click();
    const firstAfter=await page.locator('.route-stop .route-name b').first().innerText();
    assert.notEqual(firstBefore,firstAfter,'moving first stop down should reorder the itinerary');
    assert(await page.locator('[data-route-reset]').isVisible(),'reset optimal order button should appear');
    await page.locator('[data-route-slot]').first().click();
    await page.locator('[data-route-reset]').click();
    assert.equal(await page.locator('.route-stop .route-name b').first().innerText(),firstBefore);
    await page.evaluate(()=>closeAppDialog(document.getElementById('routeDlg')));

    // Sync QR pairing + privacy notice + cloud delete
    const cloudDb=new Map();
    const kOf=code=>crypto.createHash('sha256').update(code).digest('hex');
    await ctx.route(/^https:\/\/dclxhxxjktegyiwafmsv\.supabase\.co\/rest\/v1\/rpc\/(\w+)$/,async route=>{
      const fn=route.request().url().split('/').pop(),body=route.request().postDataJSON();
      if(fn==='mg_pull'){const r=cloudDb.get(kOf(body.code));return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(r?{rev:r.rev,data:r.data,photos:[]}:{rev:0,data:null})});}
      if(fn==='mg_push'){const k=kOf(body.code),r=cloudDb.get(k)||{rev:0};cloudDb.set(k,{rev:r.rev+1,data:body.data});return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,rev:r.rev+1})});}
      if(fn==='mg_delete'){cloudDb.delete(kOf(body.code));return route.fulfill({status:200,contentType:'application/json',body:'true'});}
      return route.fulfill({status:200,contentType:'application/json',body:'true'});
    });
    await page.locator('#meSync>summary').click();
    assert(await page.locator('.sync-privacy').isVisible(),'privacy disclosure should be present');
    await page.locator('[data-sync="start"]').click();
    await page.waitForFunction(()=>MGSync._status().state==='ok');
    await page.locator('[data-sync="qr"]').click();
    assert(await page.locator('.sync-qr-svg').isVisible(),'QR pairing SVG should render');
    assert.equal(cloudDb.size,1);
    await page.locator('[data-sync="wipe"]').click();
    assert(await page.locator('[data-sync="wipe"].is-armed').isVisible(),'cloud delete requires two taps');
    await page.locator('[data-sync="wipe"]').click();
    await page.waitForFunction(()=>MGSync.state()===null);
    assert.equal(cloudDb.size,0,'cloud record should be deleted');
    await ctx.close();

    // ---- 2. Mobile Nearby location denied fallback ----
    const denyCtx=await browser.newContext({locale:'zh-CN',viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    await stubRoutes(denyCtx);
    const denyPage=await denyCtx.newPage();
    denyPage.on('pageerror',e=>errors.push('near: '+e.message));
    await denyPage.addInitScript(()=>{navigator.geolocation.getCurrentPosition=(ok,err)=>err({code:1,message:'denied'});});
    await denyPage.goto(url+'/?lang=zh');
    await denyPage.waitForFunction(()=>typeof DB!=='undefined'&&DB);
    await denyPage.locator('#tabbar [data-tab="near"]').click();
    await denyPage.waitForSelector('.near-fallback');
    assert(await denyPage.locator('#retryNear').isVisible());
    assert(await denyPage.locator('#browseNearRegion').isVisible());
    await denyPage.locator('#browseNearRegion').click();
    await denyPage.waitForFunction(()=>document.activeElement.id==='placeFind');
    await denyPage.locator('#placeFind').fill('雅典');
    await denyPage.locator('#placeFind').press('Enter');
    await denyPage.locator('#doneSheet').click();
    await denyPage.locator('#cityBib').click();
    assert.equal(await denyPage.locator('#cityBib').getAttribute('aria-pressed'),'true');
    await denyPage.locator('#cityPrice').selectOption('2');
    const zohos=denyPage.locator('#list a[data-restaurant$="/zohos"]');
    await zohos.click();
    const zhPlan=denyPage.locator('#detailDlg [data-detail-plan]');
    await zhPlan.locator('a', {hasText:'看菜单'}).waitFor();
    assert((await zhPlan.innerText()).includes('EUR 7–24'));
    assert((await zhPlan.innerText()).includes('Electra Palace Athens'));
    assert.match(await zhPlan.getByRole('link',{name:'在线订位'}).getAttribute('href'),/i-host\.gr/);
    await denyPage.evaluate(()=>closeAppDialog(document.getElementById('detailDlg')));
    assert.equal(await denyPage.locator('#cityPrice').inputValue(),'2');
    assert(await zohos.isVisible());
    await denyPage.locator('#cityView').click();
    await denyPage.waitForFunction(()=>MAP.ready&&MAP.layer);
    await denyPage.waitForSelector('#map .restaurant-pin-face',{state:'attached'});
    await assertCenteredMapLabels(denyPage,'.restaurant-pin-face');
    await denyPage.locator('#mapInteract').click();
    await denyPage.evaluate(()=>MAP.m.panBy([24,20],{animate:false}));
    await denyPage.waitForFunction(()=>$('list').querySelector('a[data-restaurant$="/zohos"]')&&MAP.m.getBounds().contains([DB.byU['attica/athens/restaurant/zohos'].lat,DB.byU['attica/athens/restaurant/zohos'].lng]));
    const mapState=()=>denyPage.evaluate(()=>[MAP.m.getCenter().lat,MAP.m.getCenter().lng,MAP.m.getZoom(),window.scrollY]);
    const mapLink=denyPage.locator('#list a[data-restaurant$="/zohos"]');
    await mapLink.scrollIntoViewIfNeeded();
    const beforeRestaurant=await mapState();
    await mapLink.click();
    await denyPage.evaluate(()=>closeAppDialog(document.getElementById('detailDlg')));
    await denyPage.waitForFunction(()=>!document.querySelector('#detailDlg').open);
    assert.deepEqual(await mapState(),beforeRestaurant,'closing details restores map and list position');
    const weakPage=await denyCtx.newPage();
    const leafletRequests=/https:\/\/.*leaflet.*\.(js|css)$/;
    await weakPage.route(leafletRequests,route=>route.abort());
    await weakPage.goto(url+'/?lang=zh#v=map&co=%E5%B8%8C%E8%85%8A&ci=Athens');
    await weakPage.locator('[data-retry-map]').waitFor();
    await weakPage.locator('#list a[data-restaurant$="/zohos"]').click();
    assert(await weakPage.locator('#detailDlg [data-copy-address]').isVisible());
    assert(await weakPage.locator('#detailDlg .detail-plan-actions a[href*="google.com/maps"]').isVisible());
    await weakPage.evaluate(()=>closeAppDialog(document.getElementById('detailDlg')));
    await weakPage.unroute(leafletRequests);
    await weakPage.locator('[data-retry-map]').click();
    await weakPage.waitForFunction(()=>MAP.ready&&MAP.layer);
    await denyCtx.close();

    // ---- 3. International checks (en / ja / fr) ----
    const enCtx=await browser.newContext({locale:'en-US',viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    await stubRoutes(enCtx);
    const enPage=await enCtx.newPage();
    enPage.on('pageerror',e=>errors.push('en: '+e.message));
    await enPage.goto(url+'/?lang=en');
    await enPage.waitForFunction(()=>typeof DB!=='undefined'&&DB&&document.getElementById('meInstall'));

    const zohosU='attica/athens/restaurant/zohos';
    await enPage.locator('#q').fill('zohos');
    await enPage.locator('#searchSuggest [data-sg-u="'+zohosU+'"]').click();
    const enPlan=enPage.locator('#detailDlg [data-detail-plan]');
    await enPlan.getByRole('link',{name:'View menu'}).waitFor();
    assert((await enPlan.innerText()).includes('Savoury à la carte dishes'));
    assert(await enPlan.getByRole('link',{name:'Book a table'}).isVisible());
    assert(await enPage.locator('#detailDlg [data-copy-address]').isVisible());
    const photoInput=enPage.locator('#detailDlg [data-photo-input]');
    await photoInput.setInputFiles({name:'unreadable.heic',mimeType:'image/heic',buffer:Buffer.from('not an image')});
    await enPage.locator('#toast').getByText(/cannot read HEIC|HEIC photo/i).waitFor();
    const photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=','base64');
    await photoInput.setInputFiles(['one.png','two.png'].map(name=>({name,mimeType:'image/png',buffer:photo})));
    await enPage.waitForFunction(()=>document.querySelectorAll('#detailDlg [data-photo-tile]').length===2);
    const secondPhoto=enPage.locator('#detailDlg [data-photo-tile]').nth(1);
    const coverID=await secondPhoto.getAttribute('data-photo-tile');
    await secondPhoto.locator('[data-photo-open]').click();
    await enPage.getByRole('button',{name:'Set as cover'}).click();
    assert.equal(await enPage.locator('#detailDlg [data-photo-tile]').first().getAttribute('data-photo-tile'),coverID);
    await enPage.locator('#photoDlg [data-photo-close]').click();
    await enPage.evaluate(()=>closeAppDialog(document.getElementById('detailDlg'),true));
    await enPage.locator('#q').fill('');

    // China should NOT be pinned first in Asia in English mode (Japan has more restaurants)
    const firstAsia=await enPage.evaluate(()=>DB.C.filter(c=>c[2]==='亚洲').sort((a,b)=>DB.crank[DB.C.indexOf(a)]-DB.crank[DB.C.indexOf(b)])[0][1]);
    assert.equal(firstAsia,'Japan','English mode should rank Asian countries by restaurant count rather than pinning China');
    // Black Pearl filter hidden outside China in English mode
    await enPage.locator('#filterBtn').click();
    assert(await enPage.locator('#flags [data-f="bp"]').isHidden(),'Black Pearl filter should be hidden in English mode outside China');
    await enPage.keyboard.press('Escape');
    // Share URL preserves ?lang=en and uses English country/cuisine names
    const shared=await enPage.evaluate(()=>{S.co=String(DB.coByName['France']);S.cu=DB.cuByEn['French']||DB.cuisines[0];return shareURL();});
    assert(shared.includes('?lang=en'),'shareURL should preserve ?lang=en');
    assert(shared.includes('co=France'),'shareURL should use English country name in English mode');
    // Google Maps links use hl=en (never zh-CN)
    const frU=await enPage.evaluate(()=>DB.rows.find(r=>DB.C[r.co][1]==='France')?.u);
    await enPage.evaluate(u=>upOpenDetail(u),frU);
    const gHref=await enPage.locator('#detailDlg a[href*="google.com/maps"]').first().getAttribute('href');
    assert(gHref.includes('hl=en')&&!gHref.includes('hl=zh-CN'),'Google Maps should use hl=en in English mode: '+gHref);
    // Detail intro title should NOT duplicate "About About"
    assert.equal((await enPage.locator('#introTitle').innerText()).trim(),'About','#introTitle should be "About" without duplication');
    await enPage.evaluate(()=>closeAppDialog(document.getElementById('detailDlg')));

    // Mainland China restaurant detail in EN mode: Apple Maps, Google Maps, and REAL AMap link (no duplicate Apple Maps)
    const enMlU=await enPage.evaluate(()=>DB.rows.find(r=>r.ml&&r.lat!=null)?.u);
    await enPage.evaluate(u=>upOpenDetail(u),enMlU);
    const mlLinks=await enPage.evaluate(()=>[...document.querySelectorAll('#detailDlg .address-tools a')].map(a=>({text:a.textContent.trim(),href:a.href})));
    assert.equal(mlLinks.length,3,'Mainland China EN detail should have Apple, Google, and AMap links');
    assert(mlLinks[0].href.includes('maps.apple.com')&&mlLinks[0].text.includes('Apple'));
    assert(mlLinks[1].href.includes('google.com/maps')&&mlLinks[1].text.includes('Google'));
    assert(mlLinks[2].href.includes('uri.amap.com')&&mlLinks[2].text.includes('AMap'),'AMap link must point to uri.amap.com, not Apple Maps');
    await enPage.evaluate(()=>closeAppDialog(document.getElementById('detailDlg')));

    // Filter sheet + filter change + doneSheet preserves history.state (no history leak)
    await enPage.locator('#filterBtn').click();
    await enPage.waitForFunction(()=>document.body.classList.contains('sheet'));
    await enPage.locator('#flags [data-f="green"]').click();
    assert.equal(await enPage.evaluate(()=>history.state?.mgSheet),1,'writeHash must preserve history.state while filter sheet is open');
    await enPage.locator('#doneSheet').click();
    await enPage.waitForFunction(()=>!document.body.classList.contains('sheet'));
    await enPage.evaluate(()=>clearAll());

    // Ranked search autocomplete: "pa" puts Paris first, "to" puts Tokyo first; "/" focuses search
    await enPage.fill('#q','pa');
    await enPage.waitForTimeout(80);
    const firstPaCity=await enPage.locator('#searchSuggest [data-sg-city] b').first().innerText();
    assert.equal(firstPaCity,'Paris','Autocomplete for "pa" should rank Paris first');
    await enPage.fill('#q','to');
    await enPage.waitForTimeout(80);
    const firstToCity=await enPage.locator('#searchSuggest [data-sg-city] b').first().innerText();
    assert.equal(firstToCity,'Tokyo','Autocomplete for "to" should rank Tokyo first');
    await enPage.fill('#q','');
    await enPage.evaluate(()=>document.activeElement?.blur());
    await enPage.keyboard.press('/');
    assert.equal(await enPage.evaluate(()=>document.activeElement?.id),'q','Pressing / should focus search input');

    // Header 4-language menu popover
    await enPage.locator('#langMenuBtn').click();
    assert(await enPage.locator('#langMenu').isVisible(),'Header 4-language dropdown should open');
    assert.equal(await enPage.locator('#langMenu [data-lang-pick]').count(),4);
    await enPage.keyboard.press('Escape');
    assert(await enPage.locator('#langMenu').isHidden(),'Escape should close language menu');

    // Trip route in EN mode: no duplicate meal slot, Apple Maps for Mainland China, localized clipboard text
    const routeEN=await enPage.evaluate(()=>{
      const pts=DB.rows.filter(r=>r.ml&&r.lat!=null).slice(0,2);
      const t=upNewTrip('Shanghai Hop');t.items=pts.map(x=>x.u);upSave(PERSONAL);
      MGRouteUI.open(t.id,String(pts[0].ci));
      return {
        small:document.querySelector('#routeDlg .route-name small')?.textContent||'',
        slotVisible:getComputedStyle(document.querySelector('#routeDlg .route-slot-btn')).display!=='none',
        legHref:document.querySelector('#routeDlg .route-leg a')?.href||'',
        text:MGRouteUI.text()
      };
    });
    assert(!/Lunch|Dinner|午餐|晚餐/.test(routeEN.small),'Meal slot should not be duplicated inside .route-name small');
    assert(routeEN.slotVisible,'Clickable meal slot button should remain visible at 390px');
    assert(routeEN.legHref.includes('maps.apple.com'),'Mainland China route nav in EN mode should use Apple Maps');
    assert(!/[㐀-鿿]/.test(routeEN.text),'Copied itinerary text in EN mode should not contain Chinese: '+routeEN.text);
    await enPage.evaluate(()=>closeAppDialog(document.getElementById('routeDlg')));

    // Guide editions dialog rows jump to the guide region
    await enPage.evaluate(()=>MGUpdates.guidesDialog());
    await enPage.waitForSelector('#guidesDlg[open] [data-guide-jump]');
    await enPage.locator('#guidesDlg [data-guide-jump]').first().click();
    await enPage.waitForFunction(()=>!document.getElementById('guidesDlg').open&&S.co!=='');
    await enPage.evaluate(()=>clearAll());

    // WeChat install guide hidden in English non-WeChat UA
    await enPage.locator('#tabbar [data-tab="me"]').click();
    await enPage.locator('#meInstall>summary').click();
    assert(!(await enPage.locator('#meInstall').innerText()).includes('WeChat · Floating'));
    if(shots)await enPage.screenshot({path:path.join(shots,'en-mobile-me.png')});

    // Japanese & French smoke check
    for(const [code,expected] of [['ja','ミシュラン'],['fr','MICHELIN']]){
      await enPage.goto(url+'/?lang='+code);
      await enPage.waitForFunction(()=>typeof DB!=='undefined'&&DB);
      assert.equal(await enPage.evaluate(()=>document.documentElement.lang),code);
      assert((await enPage.locator('#intro h1').innerText()).includes(expected),code+' heading should localize');
    }

    // Overflow check across 320..1600
    await enPage.goto(url+'/?lang=en');
    await enPage.waitForFunction(()=>typeof DB!=='undefined'&&DB);
    for(const width of [320,390,744,1024,1280,1600]){
      await enPage.setViewportSize({width,height:900});
      await enPage.waitForTimeout(80);
      assert(await enPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow at width '+width);
    }
    // Mobile Me-page layout checks across 320 / 360 / 390: full-width sync code, no vertical text breaks, single-accordion focus
    await enPage.goto(url+'/?lang=zh#v=me');
    await enPage.waitForFunction(()=>typeof DB!=='undefined'&&DB&&document.getElementById('meSync'));
    for(const w of [320,360,390]){
      await enPage.setViewportSize({width:w,height:800});
      await enPage.waitForTimeout(80);
      if(!await enPage.evaluate(()=>document.getElementById('meSync').open))await enPage.locator('#meSync>summary').click();
      if(!await enPage.evaluate(()=>!!MGSync.state()?.code)){await enPage.locator('[data-sync="start"]').click();await enPage.waitForFunction(()=>!!MGSync.state()?.code);}
      const codeBox=await enPage.locator('#syncCard .sync-code code').boundingBox();
      assert(codeBox.width>=190,`sync code should span full card width at ${w}px, got ${codeBox.width}`);
      assert(codeBox.height<=60,`sync code should stay within 1-2 tidy lines at ${w}px, got height ${codeBox.height}`);
      await enPage.locator('#meSettings>summary').click();
      await enPage.waitForTimeout(60);
      assert(await enPage.evaluate(()=>!document.getElementById('meSync').open),`mobile accordion should auto-close sibling meSync at ${w}px`);
      const maxSegH=await enPage.evaluate(()=>Math.max(...[...document.querySelectorAll('#themeSeg button,#langSeg button')].map(b=>b.getBoundingClientRect().height)));
      assert(maxSegH<=42,`theme/lang segment buttons should not wrap vertically at ${w}px, got ${maxSegH}`);
      assert(await enPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no overflow in Me settings at '+w);
    }
    await enCtx.close();

    // ---- 4. Android geolocation: high-accuracy first, fallback chain, watchPosition rescue, immediate stop on denial & map AMap switch ----
    const androidUA='Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    const andCtx=await browser.newContext({locale:'zh-CN',userAgent:androidUA,viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    await stubRoutes(andCtx);
    const andPage=await andCtx.newPage();
    andPage.on('pageerror',e=>errors.push('android-geo: '+e.message));
    await andPage.addInitScript(()=>{
      window.__geoCalls=[];window.__geoMode='fallback-low';window.__clearedWatches=[];
      const fakePos={coords:{latitude:31.2304,longitude:121.4737,accuracy:25}};
      navigator.geolocation.getCurrentPosition=(ok,err,opt)=>{
        window.__geoCalls.push({fn:'get',hi:!!opt?.enableHighAccuracy});
        if(window.__geoMode==='deny'){err({code:1,message:'denied'});return;}
        if(window.__geoMode==='fallback-low'){
          if(opt?.enableHighAccuracy){err({code:2,message:'gps unavailable'});return;}
          ok(fakePos);return;
        }
        if(window.__geoMode==='watch-rescue'){err({code:3,message:'timeout'});return;}
        ok(fakePos);
      };
      navigator.geolocation.watchPosition=(ok,err,opt)=>{
        window.__geoCalls.push({fn:'watch',hi:!!opt?.enableHighAccuracy});
        setTimeout(()=>ok(fakePos),30);
        return 77;
      };
      navigator.geolocation.clearWatch=id=>{window.__clearedWatches.push(id);};
    });
    await andPage.goto(url+'/?lang=zh');
    await andPage.waitForFunction(()=>typeof DB!=='undefined'&&DB);
    // Case A: Android tries highAccuracy:true first, falls back to highAccuracy:false on code 2
    await andPage.locator('#tabbar [data-tab="near"]').click();
    await andPage.waitForFunction(()=>!!ME&&document.querySelectorAll('#list ul.rl li').length>0);
    const callsA=await andPage.evaluate(()=>window.__geoCalls);
    assert.deepEqual(callsA,[{fn:'get',hi:true},{fn:'get',hi:false}],'Android should try high-accuracy first then low-accuracy fallback');
    // Case B: Both getCurrentPosition attempts time out -> watchPosition rescues and clears watch
    await andPage.evaluate(()=>{ME=null;S.near=false;window.__geoCalls=[];window.__clearedWatches=[];window.__geoMode='watch-rescue';});
    await andPage.locator('#tabbar [data-tab="near"]').click();
    await andPage.waitForFunction(()=>!!ME&&document.querySelectorAll('#list ul.rl li').length>0);
    const callsB=await andPage.evaluate(()=>({calls:window.__geoCalls,cleared:window.__clearedWatches}));
    assert.deepEqual(callsB.calls,[{fn:'get',hi:true},{fn:'get',hi:false},{fn:'watch',hi:true}],'Android should rescue cold GPS via watchPosition');
    assert.deepEqual(callsB.cleared,[77],'watchPosition should clear watch immediately after first fix');
    // Case C: PERMISSION_DENIED stops on first attempt without retrying and shows Android permission guidance
    await andPage.evaluate(()=>{ME=null;S.near=false;window.__geoCalls=[];window.__geoMode='deny';});
    await andPage.locator('#tabbar [data-tab="near"]').click();
    await andPage.waitForSelector('.near-fallback');
    const denyInfo=await andPage.evaluate(()=>({calls:window.__geoCalls,txt:document.querySelector('.near-fallback')?.innerText||''}));
    assert.deepEqual(denyInfo.calls,[{fn:'get',hi:true}],'PERMISSION_DENIED must stop immediately without retrying');
    assert(denyInfo.txt.includes('安卓')&&denyInfo.txt.includes('位置权限'),'Android denial fallback should show Android-specific guidance');
    // Case D: Map #locate switches to China AMap GCJ-02 tiles and draws blue user dot
    await andPage.evaluate(()=>{ME=null;window.__geoMode='ok';});
    await andPage.locator('#tabbar [data-tab="map"]').click();
    await andPage.waitForFunction(()=>MAP.ready&&MAP.layer);
    await andPage.locator('#locate').click();
    await andPage.waitForFunction(()=>!!MAP.me&&MAP.amap===true);
    await andCtx.close();

    // ---- 5. Top update banner default-expanded for unseen updates + direct #q= search with lazy indexing ----
    const ubCtx=await browser.newContext({locale:'zh-CN',viewport:{width:1280,height:900}});
    await stubRoutes(ubCtx);
    const ubPage=await ubCtx.newPage();
    ubPage.on('pageerror',e=>errors.push('ub: '+e.message));
    await ubPage.goto(url+'/?lang=zh#q=新荣记');
    await ubPage.waitForSelector('#updateBanner:not([hidden]) .ub-stats');
    assert((await ubPage.locator('#list .restaurant-title').count())>0,'direct #q= link should lazily index and match restaurants immediately');
    await ubPage.locator('#updateBanner .ub-close').click();
    await ubPage.waitForSelector('#updateBanner.ub-compact .ub-bar');
    await ubPage.reload();
    await ubPage.waitForSelector('#updateBanner.ub-compact .ub-bar');
    await ubPage.locator('#updateBanner .ub-bar').click();
    await ubPage.waitForSelector('#updateBanner:not(.ub-compact) .ub-stats');
    await ubCtx.close();

    assert.deepEqual(errors,[]);
    console.log('PASS: global-ux — font version parity, ranked autocomplete, / shortcut, 4-lang header menu, clickable guides, active filter chips, directory sort, saved filters, desktop map split-view & clustering, list->map locate, booking/hours/Apple+Google+AMap links, nearby fallback, Android high-accuracy/watchPosition geolocation + map AMap switch, expanded top update banner & lazy #q= search, route reorder/slot/localized text, sync QR/privacy/cloud-delete, mobile Me 320–390 typography/sync-code/settings/accordion, en/ja/fr i18n, 320–1600 zero overflow.');
  }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e.stack||e);process.exit(1);});
