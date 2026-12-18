# EARTH TERRARIUM ブラウザ確認（2026-12-17〜18 の作業で使った手順）。先に npx vite preview --port 4173 を起動し、python3 scripts/g2_portrait_check.py。画像は shots/ に出る
# 縦画面の確認：ポーチの各画面と会話
from playwright.sync_api import sync_playwright
scr=['pouch','goals','rest','village','cook','craft','equip','build','zukan','map']
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    ctx=b.new_context(viewport={'width':390,'height':844},device_scale_factor=1,has_touch=True,is_mobile=True)
    pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1',timeout=90000)
    pg.tap('#startBtn'); pg.wait_for_timeout(800)
    pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; g.placeStructure('shelter',P.x+4,P.z,0); g.foundVillage('はじまりの村'); g.inv.add('flake',1); g.inv.add('branch',6); g.inv.add('fig',4);
      for(let k=0;k<40&&g.people.living().length<3;k++) g.people.ensureAround(P.x+k*2000,P.z);
      const ps=g.people.living(); ps.forEach((p,i)=>{p.x=P.x+2+i;p.z=P.z;p.met=true;p.trust=70;p.affection=40; if(i<2){p.role='follow'; g.command(p,'resident','gather');}}); window.__p=ps[0];}""")
    for s in scr:
        pg.evaluate(f"()=>window.__g1.pouch.show(()=>{{}},'{s}')"); pg.wait_for_timeout(700); pg.screenshot(path=f'shots/pt-{s}.png')
        pg.evaluate("()=>window.__g1.pouch.hide()")
    pg.evaluate("()=>window.__g1.game.onTalk(window.__p)"); pg.wait_for_timeout(600); pg.screenshot(path='shots/pt-talk.png')
    print('errs',errs[:3]); b.close()
