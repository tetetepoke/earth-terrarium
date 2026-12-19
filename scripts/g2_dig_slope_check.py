# 斜面に掘った穴の床が水平になるかの画面確認（2026-12-19「斜面に掘ると歪む」）
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
    pg.wait_for_function('window.__g1', timeout=90000); pg.tap('#startBtn'); pg.wait_for_timeout(600)
    r = pg.evaluate("""()=>{const g=window.__g1.game,r=g.region,P=g.player; let best={s:0};
      for(let k=0;k<2500;k++){const x=r.spawn.x+((k%50)-25)*40+0.5,z=r.spawn.z+(Math.floor(k/50)-25)*40+0.5; if(!r.inBounds(x,z,400)||r.nearWater(x,z,6)) continue;
        if(r.nodesNear(x,z,7).some(n=>n.r&&Math.hypot(n.x-x,n.z-z)<6)) continue; const s=r.slopeAt(x,z); if(s>best.s&&s<0.5) best={x,z,s};}
      const i0=Math.floor(best.x), j0=Math.floor(best.z);
      g.inv.add('dig_stick'); g.equip('dig_stick');
      // 最初のますを足もとから 2 回掘り、その穴の底に立って、となりを「足もとと同じ高さ」まで掘っていく（遊ぶときと同じ手順）
      P.x=i0+0.5; P.z=j0-0.6; P.facing=0; g.digHere(-1); g.digHere(-1); g.digHere(-1);
      const order=[[0,1,0,0],[0,2,0,1],[1,0,0,0],[1,1,1,0],[1,2,1,1],[2,0,1,0],[2,1,2,0],[2,2,2,1]];
      for(const [a,c,fa,fc] of order){ P.x=i0+fa+0.5; P.z=j0+fc+0.5; P.facing=Math.atan2(a-fa,c-fc); P.x-=Math.sin(P.facing)*0.05; P.z-=Math.cos(P.facing)*0.05;
        for(let k=0;k<10;k++){ const n=g.actions().find(x=>x.id==='dig'); if(!n||n.disabled||n.note.includes('同じ高さ')) break; g.digHere(-1);} }
      const fl=[]; for(let a=0;a<3;a++) for(let c=0;c<3;c++) fl.push(+r.heightAt(i0+a+0.5,j0+c+0.5).toFixed(2));
      P.x=i0-2; P.z=j0+1.5; P.y=r.heightAt(P.x,P.z); P.facing=Math.PI/2; window.__g1.view.camYaw=P.facing+2.6; window.__g1.view.camPitch=0.55;
      return {slope:+best.s.toFixed(2), floors:fl}}""")
    print(r)
    pg.wait_for_timeout(1800); pg.screenshot(path='shots/dig_slope.png')
    print('errors', errs)
    b.close()
