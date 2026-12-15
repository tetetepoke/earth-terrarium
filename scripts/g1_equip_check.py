"""Phase G1：装備の画面確認（スマホ横画面 844×390・タッチ）。毛皮の上着などを製作 → 装備画面で全身3Dを指で回す →
部位を選んで身につける・外す → 世界の主人公の見た目 → 保温・防御。"""
import json, sys, os
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#startBtn'); pg.wait_for_timeout(600)
    pg.evaluate("() => { const g = window.__g1.game; for (const [id, n] of [['hide', 5], ['cord', 8], ['flake', 1], ['bark', 3], ['dry_grass', 6], ['spear', 1]]) g.inv.add(id, n); g.equip('spear'); }")
    pg.tap('#bagBtn'); pg.wait_for_timeout(400); pg.tap('#phRail [data-scr="equip"]'); pg.wait_for_timeout(2500)
    pg.screenshot(path='shots/equip-00-empty.png')
    # 胴：作るボタン → 製作 → つくる（自動で身につける）
    pg.tap('#eqLeft [data-slot="body"]'); pg.wait_for_timeout(300)
    pg.tap('#eqPick [data-make="fur_vest"]'); pg.wait_for_timeout(800); pg.tap('#crBtns button'); pg.wait_for_timeout(500)
    for rid in ['fur_hood', 'fur_leggings', 'fur_boots', 'bark_shield']:
        pg.tap(f'#crList [data-id="{rid}"]'); pg.wait_for_timeout(200); pg.tap('#crBtns button'); pg.wait_for_timeout(300)
    pg.tap('#phRail [data-scr="equip"]'); pg.wait_for_timeout(3000)
    pg.screenshot(path='shots/equip-01-dressed.png')
    box = pg.query_selector('#eqView canvas').bounding_box(); cdp = ctx.new_cdp_session(pg)
    cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': cx, 'y': cy}]})
    for i in range(14): cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': cx + i * 14, 'y': cy}]}); pg.wait_for_timeout(30)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); pg.wait_for_timeout(500)
    pg.screenshot(path='shots/equip-02-rotated.png')
    out['worn'] = pg.evaluate("() => { const g = window.__g1.game; return ['head','body','legs','feet','lhand','rhand'].map(s => g.worn(s)); }")
    out['ins_def'] = pg.evaluate("() => [window.__g1.game.insulation(), window.__g1.game.defense()]")
    # 脚を外す
    pg.tap('#eqLeft [data-slot="legs"]'); pg.wait_for_timeout(300); pg.tap('#eqPick [data-off="1"]'); pg.wait_for_timeout(1500)
    out['legs_after_off'] = pg.evaluate("() => window.__g1.game.worn('legs')")
    pg.tap('#scrEquip .phClose'); pg.wait_for_timeout(500)
    pg.evaluate("() => { const { game: g, view: v } = window.__g1; v.camYaw = g.player.facing + Math.PI; v.camDist = 3.2; v.camPitch = 0.15; }")
    pg.wait_for_timeout(1500); pg.screenshot(path='shots/equip-03-world.png')
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    b.close()
