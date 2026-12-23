# となりあう整地で、前の床の上を斜面が横切らないかの画面確認（横 844×390、HUD を隠す）
from playwright.sync_api import sync_playwright
SETUP = open('scripts/g2_level_check.py').read().split('def setup(lo, hi):')[1].split('\nCAM')[0]
exec('def setup(lo, hi):' + SETUP)
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2)
    pg = ctx.new_page()
    pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
    pg.wait_for_function('window.__g1', timeout=90000); pg.click('#startBtn'); pg.wait_for_timeout(800)
    print(pg.evaluate(setup(0.2, 0.3)))
    print(pg.evaluate("""()=>{const g=window.__g1.game,P=g.player; const run=()=>{for(let k=0;k<8&&g.levelJobs.length;k++) g.workLevel(g.levelJobs[0]);};
      g.beginLevel(); g.setLevelSize(5); g.confirmLevel(); run();
      const f=P.facing; P.x+=Math.cos(f)*5; P.z-=Math.sin(f)*5; g.beginLevel(); g.setLevelSize(5); g.levelGhost.off=3; const ok=g.confirmLevel(); Object.assign(g.body,{water:2.4,kcal:1800,fatigue:10}); run();
      P.x-=Math.cos(f)*2.5+Math.sin(f)*3; P.z+=Math.sin(f)*2.5-Math.cos(f)*3; g.equip(null); return {ok, jobs:g.levelJobs.length}}"""))
    pg.add_style_tag(content='body > *:not(canvas):not(#view) { visibility: hidden !important; } canvas { visibility: visible !important; }')
    for k, (y, pi, d) in enumerate([(0.0, 0.55, 16), (0.8, 0.3, 14)]):
        pg.evaluate(f"()=>{{const v=window.__g1.view; v.camYaw=window.__g1.game.player.facing+{y}; v.camPitch={pi}; v.camDist={d};}}")
        pg.wait_for_timeout(1300); pg.screenshot(path=f'shots/level_adjacent_{k}.png')
    b.close()
