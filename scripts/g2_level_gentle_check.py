# ほぼ平らな所で自動整地して建てたときに、まわりに小さな斜面ができないかの画面確認。直す前の版（4174、/tmp/dist_old）と比べる
from playwright.sync_api import sync_playwright
SETUP = """()=>{const g=window.__g1.game,r=g.region,P=g.player; let best=null;
  for(let k=0;k<6400&&!best;k++){const x=r.spawn.x+((k%80)-40)*30+0.5,z=r.spawn.z+(Math.floor(k/80)-40)*30+0.5; if(!r.inBounds(x,z,600)||r.nearWater(x,z,40)) continue; const s=r.slopeAt(x,z); if(s>0.04&&s<0.08) best={x,z,s};}
  for(const n of r.nodesNear(best.x,best.z,30)) if(n.r){ if(n.kind==='boulder') n.r=0; else r.fell(n,0); }
  P.x=best.x; P.z=best.z; P.facing=0; P.y=r.heightAt(P.x,P.z); g.inv.add('stone_shovel'); g.inv.add('soil',100);
  g.inv.add('branch',8); g.inv.add('leaves',6); g.inv.add('cord',2); g.inv.add('flake'); g.beginBuild('shelter'); g.ghost.dist=4.5; g.confirmBuild();
  for(let k=0;k<5&&g.levelJobs.length;k++) g.workLevel(g.levelJobs[0]);
  const s=g.placed.find(o=>o.kind==='shelter'); const a=0.9; P.x=s.x-Math.sin(a)*8; P.z=s.z-Math.cos(a)*8; P.y=r.heightAt(P.x,P.z); P.facing=Math.atan2(s.x-P.x,s.z-P.z);
  return {slope:+best.s.toFixed(3), built:!!s}}"""
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    for port, tag in [(4174, 'old'), (4173, 'new')]:
        ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2)
        pg = ctx.new_page()
        pg.goto(f'http://localhost:{port}/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
        pg.wait_for_function('window.__g1', timeout=90000); pg.click('#startBtn'); pg.wait_for_timeout(800)
        print(tag, pg.evaluate(SETUP))
        pg.add_style_tag(content='body > *:not(canvas):not(#view) { visibility: hidden !important; } canvas { visibility: visible !important; }')
        for k, (y, pi, d) in enumerate([(0.3, 0.3, 12), (1.4, 0.18, 10)]):
            pg.evaluate(f"()=>{{const v=window.__g1.view; v.camYaw=window.__g1.game.player.facing+{y}; v.camPitch={pi}; v.camDist={d};}}")
            pg.wait_for_timeout(1300); pg.screenshot(path=f'/tmp/gen_{tag}_{k}.png')
        ctx.close()
    b.close()
