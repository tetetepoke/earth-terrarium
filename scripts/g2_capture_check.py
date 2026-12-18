# EARTH TERRARIUM ブラウザ確認：ひもを手に持って捕まえる・わな（2026-12-18）。先に npx vite preview --port 4173
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    ctx=b.new_context(viewport={'width':844,'height':390},device_scale_factor=2,has_touch=True,is_mobile=True)
    pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1',timeout=90000)
    pg.tap('#startBtn'); pg.wait_for_timeout(800)
    pg.evaluate("()=>{const g=window.__g1.game; g.inv.add('cord',3); g.inv.add('branch',4); g.inv.add('flake',1);}")
    pg.wait_for_timeout(600)
    hot=pg.evaluate("()=>[...document.querySelectorAll('#hotbar button')].map(b=>b.textContent.trim()).join('|')")
    print('hotbar', hot)
    pg.evaluate("()=>{const g=window.__g1.game; g.equip('cord'); const P=g.player; const a=g.eco.living('guineafowl')[0]; a.x=P.x+Math.sin(P.facing)*4; a.z=P.z+Math.cos(P.facing)*4; a.state='graze'; a.timer=99; g.player.crouch=true; a.heading=Math.atan2(Math.cos(P.facing),Math.sin(P.facing));}")
    pg.wait_for_timeout(700); pg.screenshot(path='shots/cap-lasso.png')
    print('acts', pg.evaluate("()=>window.__g1.game.actions().map(x=>x.label+(x.disabled?'('+x.disabled+')':'')).join(' | ')"))
    pg.evaluate("()=>{const g=window.__g1.game,P=g.player; g.player.crouch=false; g.placeStructure('trap',P.x+Math.sin(P.facing)*2,P.z+Math.cos(P.facing)*2,0); const t=g.placed[g.placed.length-1]; const a=g.eco.living('blueduiker')[0]; a.trapped=t.id; a.trappedAt=g.now; a.x=t.x+0.4; a.z=t.z; P.x=t.x-Math.sin(P.facing)*1.5; P.z=t.z-Math.cos(P.facing)*1.5;}")
    pg.wait_for_timeout(900); pg.screenshot(path='shots/cap-trap.png')
    print('trap acts', pg.evaluate("()=>window.__g1.game.actions().map(x=>x.label).join(' | ')"))
    print('errs', errs[:3]); b.close()
