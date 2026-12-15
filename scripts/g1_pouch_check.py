"""Phase G1：ポーチ（持ち物）の画面確認（スマホ横画面 844×390・タッチ）。
カテゴリーの切り替え、選んだ物の3Dプレビューを指で回す、装備・食べる・捨てる・つくる、開いている間の時間停止、旧い保存データの再開。
使い方: npm run build && npx vite preview --port 4173 &  →  python3 scripts/g1_pouch_check.py"""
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
    pg.goto(URL); pg.wait_for_function('window.__g1', timeout=60000)
    # 以前の形式の保存データ（今回のポーチより前）を入れて再開する
    pg.evaluate("""() => { const g = window.__g1.game;
      for (const [id, n] of [['spear', 1], ['stone_axe', 1], ['flake', 2], ['hand_drill', 1], ['bark_container', 1], ['stone', 4], ['flint', 2], ['branch', 3], ['dry_branch', 5], ['fiber', 6], ['cord', 2], ['bark', 2], ['dry_grass', 3], ['leaves', 6], ['berries', 5], ['walnut', 3], ['raw_meat', 4], ['cooked_meat', 2], ['hide', 1], ['bone', 2], ['water_bark', 1]]) g.inv.add(id, n);
      g.equip('spear'); const s = g.save(); localStorage.setItem('earthTerrarium.g1.play.v1', JSON.stringify(s)); }""")
    pg.reload(); pg.wait_for_function('window.__g1', timeout=60000); pg.tap('#resumeBtn'); pg.wait_for_timeout(1200)
    out['resumed'] = pg.evaluate("() => ({ items: window.__g1.game.inv.list().length, held: window.__g1.game.held() })")
    pg.screenshot(path='shots/pouch-00-hotbar.png')
    pg.tap('#bagBtn'); pg.wait_for_timeout(2500)
    t0 = pg.evaluate('() => window.__g1.game.weather.minutes')
    pg.screenshot(path='shots/pouch-01-weapon.png')
    for tab in ['tool', 'food', 'dish', 'material', 'armor']:
        pg.tap(f'#phTabs [data-tab="{tab}"]'); pg.wait_for_timeout(1800)
        pg.screenshot(path=f'shots/pouch-02-{tab}.png')
    # 食材：生肉を選んで3Dを指で回す
    pg.tap('#phTabs [data-tab="food"]'); pg.wait_for_timeout(600); pg.tap('#phGrid [data-id="raw_meat"]'); pg.wait_for_timeout(600)
    box = pg.query_selector('#phView canvas').bounding_box()
    cdp = ctx.new_cdp_session(pg); cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': cx, 'y': cy}]})
    for i in range(10): cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': cx + i * 12, 'y': cy + i * 3}]}); pg.wait_for_timeout(30)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); pg.wait_for_timeout(400)
    pg.screenshot(path='shots/pouch-03-meat-rotated.png')
    # 食べる・捨てる・装備
    kc = pg.evaluate('() => window.__g1.game.body.kcal')
    pg.tap('#phGrid [data-id="berries"]'); pg.wait_for_timeout(300); pg.tap('#phBtns [data-act="eat"]'); pg.wait_for_timeout(300)
    out['eat_berries_kcal'] = round(pg.evaluate('() => window.__g1.game.body.kcal') - kc)
    pg.tap('#phTabs [data-tab="material"]'); pg.wait_for_timeout(300); pg.tap('#phGrid [data-id="bone"]'); pg.wait_for_timeout(300); pg.tap('#phBtns [data-act="drop"]'); pg.wait_for_timeout(300)
    out['bone_after_drop'] = pg.evaluate("() => [window.__g1.game.inv.count('bone'), window.__g1.game.thrown.length]")
    pg.tap('#phTabs [data-tab="weapon"]'); pg.wait_for_timeout(300); pg.tap('#phGrid [data-id="stone_axe"]'); pg.wait_for_timeout(300); pg.tap('#phBtns [data-act="equip"]'); pg.wait_for_timeout(500)
    out['held_after_equip'] = pg.evaluate('() => window.__g1.game.held()')
    pg.screenshot(path='shots/pouch-04-axe-equipped.png')
    pg.tap('#phRail [data-scr="craft"]'); pg.wait_for_timeout(600); pg.tap('#crList [data-id="spear"]'); pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/craft-01-spear.png')
    pg.tap('#crList [data-id="fur_vest"]'); pg.wait_for_timeout(800); pg.screenshot(path='shots/craft-02-missing.png')
    pg.tap('#crList [data-id="spear"]'); pg.wait_for_timeout(300); pg.tap('#crBtns button'); pg.wait_for_timeout(600)
    pg.tap('#phRail [data-scr="pouch"]'); pg.wait_for_timeout(300)
    out['spears_after_craft'] = pg.evaluate("() => window.__g1.game.inv.count('spear')")
    out['paused_minutes'] = round(pg.evaluate('() => window.__g1.game.weather.minutes') - t0, 2)
    pg.tap('#scrPouch .phClose'); pg.wait_for_timeout(1500)
    out['running_after_close'] = round(pg.evaluate('() => window.__g1.game.weather.minutes') - t0, 2)
    out['hotbar_imgs'] = pg.evaluate("() => [...document.querySelectorAll('#hotbar img')].filter(i => i.src.startsWith('data:')).length")
    pg.screenshot(path='shots/pouch-05-after.png')
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    b.close()
