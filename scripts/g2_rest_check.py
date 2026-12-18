# EARTH TERRARIUM ブラウザ確認（2026-12-17〜18 の作業で使った手順）。先に npx vite preview --port 4173 を起動し、python3 scripts/g2_rest_check.py。画像は shots/ に出る
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    for name,vp in [('land',{'width':844,'height':390}),('portrait',{'width':390,'height':844})]:
        ctx=b.new_context(viewport=vp,device_scale_factor=2,has_touch=True,is_mobile=True)
        pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1',timeout=90000)
        pg.tap('#startBtn'); pg.wait_for_timeout(800)
        pg.evaluate("()=>{const g=window.__g1.game,P=g.player; g.placeStructure('shelter',P.x+4,P.z,0); g.placeStructure('shelter',P.x+300,P.z+40,0); g.placeStructure('bed',P.x-8,P.z+3,0); g.foundVillage('はじまりの村');}")
        pg.wait_for_timeout(600)
        pg.tap('#homeChip'); pg.wait_for_timeout(700); pg.screenshot(path=f'shots/rs2-{name}.png')
        pg.click('#rsBody button[data-go^=p]'); pg.wait_for_timeout(500)
        print(name, pg.evaluate("()=>window.__g1.game.msgs?.slice?.(-1)||''"), errs[:2])
        ctx.close()
    b.close()
