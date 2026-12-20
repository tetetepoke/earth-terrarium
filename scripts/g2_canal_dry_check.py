# 川のそばのつながっていない穴に水が見えない・つながった水路には水が見える の画面確認（縦 390×844）
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    for (name, vp), tag in [(('port', (390, 844)), 'dry'), (('port', (390, 844)), 'wet')]:
        ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=2, has_touch=True, is_mobile=True)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
        pg.wait_for_function('window.__g1', timeout=90000); pg.tap('#startBtn'); pg.wait_for_timeout(600)
        pg.evaluate(f"window.__from={2 if tag=='dry' else 0}")
        r = pg.evaluate("""()=>{const g=window.__g1.game,r=g.region,s=r.spawn,P=g.player; let B=null;
          for(let k=0;k<40000&&!B;k++){const x=s.x+((k%200)-100)*7.3,z=s.z+(Math.floor(k/200)-100)*7.3; if(r.naturalWaterAt(x,z)!=='river') continue;
            for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){ let e=-1; for(let t=0;t<30;t++) if(!r.naturalWaterAt(x+dx*t,z+dz*t)){e=t;break;} if(e<0) continue;
              const ex=Math.floor(x+dx*e),ez=Math.floor(z+dz*e); let ok=true; for(let t=0;t<8&&ok;t++){const cx=ex+dx*t+0.5,cz=ez+dz*t+0.5; if(r.naturalWaterAt(cx,cz)||r.nodesNear(cx,cz,3).some(n=>n.r&&Math.hypot(n.x-cx,n.z-cz)<n.r*n.scale+1.5)) ok=false;}
              if(ok&&r.naturalWaterAt(ex-dx+0.5,ez-dz+0.5)){B={ex,ez,dx,dz};break;} } }
          g.inv.add('dig_stick'); g.equip('dig_stick');
          // 陸の奥から川へ向かって、2 ます幅で掘っていく（遊ぶときと同じく前を掘る）
          for(let t=7;t>=(window.__from||0);t--) for(const w of [0,1]){ const cx=B.ex+B.dx*t+0.5+B.dz*w, cz=B.ez+B.dz*t+0.5+B.dx*w; for(let k=0;k<3;k++) r.digCell(cx,cz,-1); }
          g.logsVer++; const n=r.canal.size;
          P.x=B.ex+B.dx*10+0.5+B.dz*3; P.z=B.ez+B.dz*10+0.5+B.dx*3; P.y=r.heightAt(P.x,P.z); P.facing=Math.atan2(-B.dx,-B.dz);
          window.__g1.view.camYaw=P.facing+0.4; window.__g1.view.camPitch=0.7;
          return {canal:n, B}}""")
        print(name, r)
        pg.wait_for_timeout(1800); pg.screenshot(path=f'shots/canal_{name}_{tag}.png')
        print(name, 'errors', errs)
        ctx.close()
    b.close()
