# EARTH TERRARIUM ブラウザ確認（2026-12-17〜18 の作業で使った手順）。先に npx vite preview --port 4173 を起動し、python3 scripts/g2_romance_check.py。画像は shots/ に出る
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    for name,vp in [('land',{'width':844,'height':390}),('portrait',{'width':390,'height':844})]:
        ctx=b.new_context(viewport=vp,device_scale_factor=2,has_touch=True,is_mobile=True)
        pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1',timeout=90000)
        pg.tap('#startBtn'); pg.wait_for_timeout(1000)
        pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; for(let k=0;k<40&&!g.people.living().length;k++) g.people.ensureAround(P.x+k*2000,P.z);
          const p=g.people.living()[0]; p.x=P.x+2; p.z=P.z; p.met=true; p.trust=85; p.affection=72; p.role='follow'; window.__p=p; g.onTalk(p);}""")
        pg.wait_for_timeout(600); pg.screenshot(path=f'shots/rm-{name}-1.png')
        pg.click('#talk button[data-act=confess]'); pg.wait_for_timeout(500); pg.screenshot(path=f'shots/rm-{name}-2.png')
        print(name, pg.evaluate("()=>JSON.stringify(window.__p.bond)+' '+document.querySelector('#talk .tkSay').textContent"), errs[:2])
        ctx.close()
    b.close()
