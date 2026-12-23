# 整地した所の見え方（ガタガタしない）を、直す前の版（4174）と比べる画面確認。直す前の版は /tmp/dist_old に作っておく
from playwright.sync_api import sync_playwright
import sys
SETUP = open('scripts/g2_level_check.py').read().split('def setup(lo, hi):')[1].split('\nCAM')[0]
exec('def setup(lo, hi):' + SETUP)
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    for port, tag in [(4174, 'old'), (4173, 'new')]:
        ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2)
        pg = ctx.new_page()
        pg.goto(f'http://localhost:{port}/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
        pg.wait_for_function('window.__g1', timeout=90000); pg.click('#startBtn'); pg.wait_for_timeout(800)
        pg.evaluate(setup(0.25, 0.35))
        pg.evaluate("()=>{const g=window.__g1.game; g.beginLevel(); g.setLevelSize(10); g.confirmLevel(); for(let k=0;k<8&&g.levelJobs.length;k++) g.workLevel(g.levelJobs[0]); const P=g.player; P.x-=Math.sin(P.facing)*2; P.z-=Math.cos(P.facing)*2; g.equip(null);}")
        pg.add_style_tag(content='body > *:not(canvas):not(#view) { visibility: hidden !important; } canvas { visibility: visible !important; }')
        for k, (y, pi, d) in enumerate([(1.57, 0.35, 18), (0.6, 0.6, 22), (3.0, 0.25, 14)]):
            pg.evaluate(f"()=>{{const v=window.__g1.view; v.camYaw=window.__g1.game.player.facing+{y}; v.camPitch={pi}; v.camDist={d};}}")
            pg.wait_for_timeout(1300); pg.screenshot(path=f'/tmp/cmp_{tag}_{k}.png')
        ctx.close()
    b.close()
