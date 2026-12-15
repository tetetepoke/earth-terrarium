"""Phase G1：料理の画面確認（スマホ横画面 844×390・タッチ）。焚き火のそばで「料理する」→ 食材をタップして組み合わせ →
調理方法を変える → 料理する → ポーチの料理から食べる。旧い保存データの再開も確認。"""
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
    pg.evaluate("""() => { const g = window.__g1.game; for (const [id, n] of [['raw_meat', 5], ['berries', 4], ['walnut', 3], ['branch', 2], ['stone', 2], ['hand_drill', 1]]) g.inv.add(id, n);
      const s = g.save(); delete s.era; delete s.dishFood; delete s.knownDishes; localStorage.setItem('earthTerrarium.g1.play.v1', JSON.stringify(s)); }""")
    pg.reload(); pg.wait_for_function('window.__g1', timeout=60000); pg.tap('#resumeBtn'); pg.wait_for_timeout(800)
    pg.evaluate("() => { const g = window.__g1.game; g.fires.push({ id: 77, x: g.player.x + Math.sin(g.player.facing) * 1.5, z: g.player.z + Math.cos(g.player.facing) * 1.5, lit: true, fuel: 300, cooking: [], cooked: 0 }); }")
    pg.wait_for_timeout(900)
    pg.screenshot(path='shots/cook-00-fire.png')
    pg.tap('#actions button[data-id="cookmenu"]'); pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/cook-01-open.png')
    t0 = pg.evaluate('() => window.__g1.game.weather.minutes')
    for id in ['raw_meat', 'berries', 'walnut']:
        pg.tap(f'#ckIngr [data-id="{id}"]'); pg.wait_for_timeout(300)
    pg.tap('#ckMethods [data-id="stone_bake"]'); pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/cook-02-platter.png')
    out['dish_name'] = pg.inner_text('#ckInfo h3')
    pg.tap('#ckBtns button'); pg.wait_for_timeout(800)
    out['made_platter'] = pg.evaluate("() => window.__g1.game.inv.count('forest_platter')")
    # 串焼き
    pg.tap('#ckClear'); pg.tap('#ckIngr [data-id="raw_meat"]'); pg.tap('#ckIngr [data-id="raw_meat"]'); pg.tap('#ckMethods [data-id="skewer"]'); pg.wait_for_timeout(600)
    pg.tap('#ckBtns button'); pg.wait_for_timeout(600)
    out['made_skewer'] = pg.evaluate("() => [window.__g1.game.inv.count('meat_skewer'), window.__g1.game.inv.count('branch')]")
    # 時代でロックされた方法
    pg.tap('#ckMethods [data-id="boil"]'); pg.wait_for_timeout(300)
    out['locked_method_kept'] = pg.evaluate("() => document.querySelector('#ckMethods .on')?.dataset.id")
    pg.screenshot(path='shots/cook-03-after.png')
    out['paused_extra_min'] = round(pg.evaluate('() => window.__g1.game.weather.minutes') - t0 - 20 - 12, 2)
    # ポーチ（左の列）へ移って食べる
    pg.tap('#phRail [data-scr="pouch"]'); pg.wait_for_timeout(500); pg.tap('#phTabs [data-tab="dish"]'); pg.wait_for_timeout(800)
    pg.tap('#phGrid [data-id="forest_platter"]'); pg.wait_for_timeout(800); pg.screenshot(path='shots/cook-04-pouch-dish.png')
    k = pg.evaluate('() => window.__g1.game.body.kcal'); pg.tap('#phBtns [data-act="eat"]'); pg.wait_for_timeout(300)
    out['ate_kcal'] = round(pg.evaluate('() => window.__g1.game.body.kcal') - k)
    pg.tap('#scrPouch .phClose'); pg.wait_for_timeout(300)
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    b.close()
