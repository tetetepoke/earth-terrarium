# EARTH TERRARIUM ブラウザ確認（2026-12-17〜18 の作業で使った手順）。先に npx vite preview --port 4173 を起動し、python3 scripts/g3_zukan_models_check.py。画像は shots/ に出る
from playwright.sync_api import sync_playwright
ids=['CL-A031','CL-A032','CL-A033','CL-A034','CL-A035','CL-A008']
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    ctx=b.new_context(viewport={'width':844,'height':390},device_scale_factor=1,has_touch=True,is_mobile=True)
    pg=ctx.new_page()
    pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1',timeout=90000)
    pg.tap('#startBtn'); pg.wait_for_timeout(1000)
    pg.evaluate("(ids)=>{const g=window.__g1.game; ids.forEach(i=>g.discovered.add(i));}", ids)
    pg.evaluate("()=>window.__g1.pouch.show(()=>{},'zukan')"); pg.wait_for_timeout(800)
    for i in ids:
        pg.evaluate("(i)=>{const p=window.__g1.pouch;p.zkCat='animal';p.zkSel=i;p.renderZukan();}", i); pg.wait_for_timeout(1200)
        pg.screenshot(path=f'shots/zk-{i}.png')
    b.close()
