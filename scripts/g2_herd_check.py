# EARTH TERRARIUM ブラウザ確認（2026-12-17〜18 の作業で使った手順）。先に npx vite preview --port 4173 を起動し、python3 scripts/g2_herd_check.py。画像は shots/ に出る
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    ctx=b.new_context(viewport={'width':844,'height':390},device_scale_factor=2,has_touch=True,is_mobile=True)
    pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1',timeout=90000)
    pg.tap('#startBtn'); pg.wait_for_timeout(1200)
    # 捕まえる
    r=pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; P.x-=30; P.z-=30; const a=g.eco.living('bushpig')[0]; a.x=P.x+Math.sin(P.facing)*1.8; a.z=P.z+Math.cos(P.facing)*1.8; a.hp=a.sp.hp*0.5; g.targetUid=a.uid; g.inv.add('cord',2); return g.actions().map(x=>x.label).join('|')}""")
    print('acts', r); pg.wait_for_timeout(800); pg.screenshot(path='shots/hd-capture.png')
    pg.evaluate("""()=>{const g=window.__g1.game; const c=g.actions().find(x=>x.id==='capture'); if(c) c.run(); else {const a=g.eco.living('bushpig')[0]; a.kept={pen:null,tame:0.2,hunger:0,gen:1};} const a2=g.eco.living('guineafowl')[0]; a2.kept={pen:null,tame:0.4,hunger:0,gen:1}; const a3=g.eco.living('guineafowl')[0]; a3.kept={pen:null,tame:0.4,hunger:0,gen:1};}""")
    pg.wait_for_timeout(2500)
    pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; g.placeStructure('pen',P.x+Math.sin(P.facing)*7,P.z+Math.cos(P.facing)*7,0); const pen=g.placed[g.placed.length-1]; P.x=pen.x-Math.sin(P.facing)*4.2; P.z=pen.z-Math.cos(P.facing)*4.2; }""")
    pg.wait_for_timeout(800)
    print('pen acts', pg.evaluate("()=>window.__g1.game.actions().map(x=>x.label).join('|')"))
    pg.evaluate("()=>{const g=window.__g1.game; g.actions().find(x=>x.id==='penin').run(); g.inv.add('leaves',10);}")
    pg.wait_for_timeout(3000); pg.screenshot(path='shots/hd-pen.png')
    print('pen acts2', pg.evaluate("()=>window.__g1.game.actions().map(x=>x.label+(x.disabled?'('+x.disabled+')':'')).join('|')"))
    pg.evaluate("()=>{const g=window.__g1.game,P=g.player; g.placeStructure('farm',P.x+2,P.z-5,0); const f=g.placed[g.placed.length-1]; P.x=f.x-1.5; P.z=f.z; g.inv.add('wild_yam',1);}")
    pg.wait_for_timeout(500)
    print('farm acts', pg.evaluate("()=>window.__g1.game.actions().filter(x=>x.id.startsWith('plant')).map(x=>x.label+(x.disabled?'('+x.disabled+')':'')).join('|')"))
    pg.evaluate("()=>window.__g1.pouch.show(()=>{},'build')"); pg.wait_for_timeout(900); pg.screenshot(path='shots/hd-build.png')
    print('errs',errs[:3]); b.close()
