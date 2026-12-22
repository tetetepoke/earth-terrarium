# G2-10 整地・建築時の自動整地の画面確認（傾斜地で：整地前・プレビュー・整地後・住宅建築前後。縦 390×844・横 844×390）
from playwright.sync_api import sync_playwright
def setup(lo, hi):
    return """()=>{const g=window.__g1.game,r=g.region,P=g.player; let best={s:0};
  for(let k=0;k<6400;k++){const x=r.spawn.x+((k%%80)-40)*30+0.5,z=r.spawn.z+(Math.floor(k/80)-40)*30+0.5; if(!r.inBounds(x,z,600)||r.nearWater(x,z,40)) continue; const s=r.slopeAt(x,z); if(s>best.s&&s>=%s&&s<%s) best={x,z,s};}
  for(const n of r.nodesNear(best.x,best.z,30)) if(n.r){ if(n.kind==='boulder') n.r=0; else r.fell(n,0); }
  // 斜面の下り方向を向く（横から見ると傾きがわかる）
  const gx=r.heightAt(best.x+1,best.z)-r.heightAt(best.x-1,best.z), gz=r.heightAt(best.x,best.z+1)-r.heightAt(best.x,best.z-1);
  P.x=best.x; P.z=best.z; P.facing=Math.atan2(-gx,-gz); P.y=r.heightAt(P.x,P.z); g.inv.add('stone_shovel'); g.equip('stone_shovel'); g.inv.add('soil',400);
  return {slope:+best.s.toFixed(2)}}""" % (lo, hi)
CAM = "(y,p,d)=>{const v=window.__g1.view; v.camYaw=window.__g1.game.player.facing+y; v.camPitch=p; v.camDist=d;}"
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    for name, vp in [('port', (390, 844)), ('land', (844, 390))]:
        for part in ['area', 'house']:
            ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=2, has_touch=True, is_mobile=True)
            pg = ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
            pg.wait_for_function('window.__g1', timeout=90000); pg.tap('#startBtn'); pg.wait_for_timeout(800)
            cam = lambda y, pi, d=13: pg.evaluate(f"({CAM})({y},{pi},{d})")
            if part == 'area':
                print(name, part, pg.evaluate(setup(0.25, 0.35)))
                cam(1.57, 0.32); pg.wait_for_timeout(1500); pg.screenshot(path=f'shots/level_{name}_1before.png')
                pg.evaluate("()=>{const g=window.__g1.game; g.actions().find(a=>a.id==='level').run();}")
                cam(1.2, 0.6); pg.wait_for_timeout(1500); pg.screenshot(path=f'shots/level_{name}_2preview.png')
                print(name, pg.evaluate("()=>{const g=window.__g1.game,p=g.levelPlan(); return {why:g.levelProblem(p), info:g.planInfo(p).text}}"))
                pg.tap('#bbOk'); pg.wait_for_timeout(300)
                pg.evaluate("()=>{const g=window.__g1.game; for(let k=0;k<5&&g.levelJobs.length;k++) g.workLevel(g.levelJobs[0]); const P=g.player; P.x-=Math.sin(P.facing)*1; P.z-=Math.cos(P.facing)*1;}")
                cam(1.57, 0.32); pg.wait_for_timeout(1500); pg.screenshot(path=f'shots/level_{name}_3after.png')
            else:
                print(name, part, pg.evaluate(setup(0.15, 0.22)))
                pg.evaluate("()=>{const g=window.__g1.game; g.inv.add('branch',8); g.inv.add('leaves',6); g.inv.add('cord',2); g.inv.add('flake'); g.beginBuild('shelter'); g.ghost.dist=4.5; g.ghost.level=false;}")
                cam(1.57, 0.32, 14); pg.wait_for_timeout(1500); pg.screenshot(path=f'shots/level_{name}_4house_before.png')
                print(name, 'auto off:', pg.evaluate("()=>document.getElementById('bbWhy').textContent"))
                pg.tap('#bbAuto'); pg.wait_for_timeout(600); pg.screenshot(path=f'shots/level_{name}_5house_preview.png')
                print(name, 'auto on:', pg.evaluate("()=>document.getElementById('bbWhy').textContent"))
                pg.tap('#bbOk'); pg.wait_for_timeout(300)
                r = pg.evaluate("()=>{const g=window.__g1.game; for(let k=0;k<5&&g.levelJobs.length;k++) g.workLevel(g.levelJobs[0]); const s=g.placed.find(o=>o.kind==='shelter'); const P=g.player; const a=P.facing+0.9; P.x=s.x-Math.sin(a)*7; P.z=s.z-Math.cos(a)*7; P.y=g.region.heightAt(P.x,P.z); P.facing=Math.atan2(s.x-P.x,s.z-P.z); return {built:!!s, flat: s?g.isLevelUnder(s):null, time:document.getElementById('clock')?.textContent}}")
                print(name, r)
                cam(0.35, 0.42, 11); pg.wait_for_timeout(1800); pg.screenshot(path=f'shots/level_{name}_6house_after.png')
            print(name, part, 'errors', errs)
            ctx.close()
    b.close()
