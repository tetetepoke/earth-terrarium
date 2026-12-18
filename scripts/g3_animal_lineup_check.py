# EARTH TERRARIUM ブラウザ確認（2026-12-17〜18 の作業で使った手順）。先に npx vite preview --port 4173 を起動し、python3 scripts/g3_animal_lineup_check.py。画像は shots/ に出る
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist'])
    ctx=b.new_context(viewport={'width':844,'height':390},device_scale_factor=2,has_touch=True,is_mobile=True)
    pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1',timeout=90000)
    pg.tap('#startBtn'); pg.wait_for_timeout(1500)
    pg.evaluate("""()=>{const g=window.__g1.game,P=g.player,v=window.__g1.view; P.x-=60; P.z-=60; P.facing=Math.PI*0.75; v.camYaw=P.facing;
      const ids=['bushbuck','bushpig','blueduiker','guineafowl','leopard'];
      const fx=Math.sin(P.facing), fz=Math.cos(P.facing), rx=Math.cos(P.facing), rz=-Math.sin(P.facing);
      ids.forEach((id,i)=>{const a=g.eco.living(id)[0]; a.sp.alert=0; a.x=P.x+fx*8+rx*(i-2)*2.4; a.z=P.z+fz*8+rz*(i-2)*2.4; a.state='graze'; a.timer=999; a.speed=0; a.heading=Math.atan2(-fz,-fx);});}""")
    pg.wait_for_timeout(3500); pg.screenshot(path='shots/glb-line.png'); print('errs',errs[:3]); b.close()
