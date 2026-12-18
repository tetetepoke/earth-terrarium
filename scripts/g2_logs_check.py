# G2-8 丸太の建築の画面確認（横 844×390・縦 390×844）
from playwright.sync_api import sync_playwright
import sys
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    for name, vp in [('land', (844, 390)), ('port', (390, 844))]:
        ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=2, has_touch=True, is_mobile=True)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
        pg.wait_for_function('window.__g1', timeout=90000); pg.tap('#startBtn'); pg.wait_for_timeout(600)
        # 木の横へ行って石斧で切り倒す
        r = pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; const t=g.region.nodesNear(P.x,P.z,300).find(n=>n.kind==='tree');
          P.x=t.x+1.3;P.z=t.z;P.facing=Math.atan2(t.x-P.x,t.z-P.z); P.y=g.region.heightAt(P.x,P.z); g.inv.add('stone_axe'); g.equip('stone_axe');
          window.__g1.view.camYaw=P.facing+0.9; return g.actions().map(a=>a.label).slice(0,3)}""")
        print(name, 'actions', r)
        pg.wait_for_timeout(1200); pg.screenshot(path=f'shots/logs_{name}_0tree.png')
        pg.evaluate("()=>{const g=window.__g1.game; g.actions().find(a=>a.id==='fell').run()}")
        pg.wait_for_timeout(900); pg.screenshot(path=f'shots/logs_{name}_1falling.png')
        pg.wait_for_timeout(1500)
        # 少し離れた平らな所で小屋を組む（途中まで）→ 見本の操作盤
        pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; P.x+=8; P.y=g.region.heightAt(P.x,P.z); g.inv.add('log',60);
          const cx=P.x+3.2, cz=P.z; for(let k=0;k<7;k++) for(const [dx,dz,y] of [[0,1.5,Math.PI/2],[0,-1.5,Math.PI/2],[1.5,0,0],[-1.5,0,0]]) { if(k>=1&&dx===-1.5) continue; g.placeLogAt('log',cx+dx,cz+dz,y); }
          P.facing=Math.PI/2; window.__g1.view.camYaw=P.facing+0.6; g.equip('log'); g.beginLog('log'); g.logGhost.pitch=Math.PI/4; }""")
        pg.wait_for_timeout(1200); pg.screenshot(path=f'shots/logs_{name}_2ghost.png')
        # 屋根をかける → 家
        res = pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; g.cancelLog(); const cx=P.x+3.2, cz=P.z; for(let i=0;i<12;i++) g.placeLogAt('log',cx-1.54+i*0.28,cz,0);
          return {cabin: g.placed.some(p=>p.kind==='cabin'), logs: g.logs.length, msg: g.log.slice(-2)}}""")
        print(name, res)
        pg.evaluate("()=>{const v=window.__g1.view; v.camYaw+=0.5; v.camPitch=0.6}")
        pg.wait_for_timeout(1200); pg.screenshot(path=f'shots/logs_{name}_3cabin.png')
        print(name, 'errors', errs)
        ctx.close()
    b.close()
