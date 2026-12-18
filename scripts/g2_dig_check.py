# G2-8 地面を掘る・穴の家の画面確認（横 844×390・縦 390×844）
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    for name, vp in [('land', (844, 390)), ('port', (390, 844))]:
        ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=2, has_touch=True, is_mobile=True)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
        pg.wait_for_function('window.__g1', timeout=90000); pg.tap('#startBtn'); pg.wait_for_timeout(600)
        r = pg.evaluate("""()=>{const g=window.__g1.game,P=g.player;
          let spot=null; for(let k=0;k<1600&&!spot;k++){const x=Math.floor(P.x)+0.5+((k%40)-20)*15, z=Math.floor(P.z)+0.5+(Math.floor(k/40)-20)*15;
            if(g.region.nodesNear(x,z,7).some(n=>n.r&&Math.hypot(n.x-x,n.z-z)<6)||g.region.nearWater(x,z,8)) continue; spot={x,z};}
          P.x=spot.x;P.z=spot.z;P.facing=0;P.y=g.region.heightAt(P.x,P.z); g.inv.add('dig_stick'); g.equip('dig_stick');
          const ox=Math.floor(P.x)+2, oz=Math.floor(P.z)+2;
          const dig=(x,z,n)=>{P.x=x+0.5;P.z=z+0.5-1.1;P.facing=0;for(let k=0;k<n;k++)g.digHere(-1)};
          for(const [i,j] of [[0,0],[1,0],[0,1],[1,1]]) dig(ox+i,oz+j,4);
          P.x=ox-1.5; P.z=oz+1; P.y=g.region.heightAt(P.x,P.z); P.facing=Math.PI/2; window.__g1.view.camYaw=P.facing+2.4; window.__g1.view.camPitch=0.75;
          window.__ox=ox; window.__oz=oz;
          return {soil:g.inv.count('soil'), acts:g.actions().map(a=>a.label+(a.disabled?'('+a.disabled+')':''))}}""")
        print(name, r)
        pg.wait_for_timeout(1500); pg.screenshot(path=f'shots/dig_{name}_1pit.png')
        # 掘る所の枠（緑＝掘れる・赤＝掘れない）
        pg.evaluate("()=>{const g=window.__g1.game,P=g.player; P.x=window.__ox-1.5; P.z=window.__oz-2.5; P.facing=0; window.__g1.view.camYaw=Math.PI; window.__g1.view.camPitch=0.5;}")
        pg.wait_for_timeout(1200); pg.screenshot(path=f'shots/dig_{name}_0marker.png')
        print(name, 'marker', pg.evaluate("()=>{const m=window.__g1.view.digMarker; return m&&m.visible}"))
        r = pg.evaluate("""()=>{const g=window.__g1.game; g.inv.add('log',8); let ok=0; for(let k=0;k<8;k++) ok+=g.placeLogAt('log',window.__ox+1,window.__oz-0.05+k*0.28,Math.PI/2)?1:0;
          return {ok, cabin:g.placed.some(p=>p.kind==='cabin'), msg:g.log.slice(-1)}}""")
        print(name, r)
        pg.wait_for_timeout(1200); pg.screenshot(path=f'shots/dig_{name}_2roof.png')
        # 穴の中に入る
        pg.evaluate("()=>{const g=window.__g1.game,P=g.player; g.equip(null); P.x=window.__ox+1;P.z=window.__oz+0.3;P.facing=0; window.__g1.view.camYaw=0;}")
        pg.wait_for_timeout(1500); pg.screenshot(path=f'shots/dig_{name}_3inside.png')
        print(name, 'inside shelter', pg.evaluate("()=>window.__g1.game.underShelter()"), 'errors', errs)
        ctx.close()
    b.close()
