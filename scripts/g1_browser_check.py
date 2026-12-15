"""Phase G1 先行プレイ版の画面確認（スマホ横画面 844×390・タッチ）。
使い方: npx vite preview --port 4173 &  →  python3 scripts/g1_browser_check.py [URL]
shots/g1-*.png に画面を保存し、コンソールのエラーと一連の操作の結果を表示する。"""
import json, sys, os
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL)
    pg.wait_for_function('window.__g1', timeout=60000)
    pg.wait_for_timeout(800)
    pg.screenshot(path='shots/g1-01-intro.png')
    pg.click('#startBtn')
    pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/g1-02-start.png')
    # 一連の操作をゲームの状態から行い、画面を確かめる
    res = pg.evaluate('''() => {
      const { game: g, view: v } = window.__g1;
      const near = k => g.region.nodesNear(g.player.x, g.player.z, 400).filter(n => n.kind === k).sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z));
      const go = (x, z) => { g.player.x = x; g.player.z = z; g.player.y = g.region.heightAt(x, z); };
      const visit = (k, t) => { const l = near(k); for (let i = 0; i < t; i++) { const n = l[i % l.length]; go(n.x + 0.6, n.z); g.gather(n); } };
      g.weather.raining = false;
      visit('flint', 2); visit('stone', 5); visit('nettle', 4); visit('tree', 6); visit('grass', 3); visit('bush', 2);
      const out = {};
      for (const id of ['flake', 'cord', 'cord', 'cord', 'hand_drill', 'spear', 'axe', 'campfire', 'bed']) out[id] = g.craft(g.recipes().find(r => r.id === id));
      const f = g.fires[0]; go(f.x + 1.2, f.z + 1.2);
      for (let i = 0; i < 20 && !f.lit; i++) { g.body.stamina = 100; g.ignite(f); }
      out.fireLit = f.lit;
      g.player.facing = Math.atan2(f.x - g.player.x, f.z - g.player.z);
      v.camYaw = g.player.facing + 0.6;
      return out;
    }''')
    pg.wait_for_timeout(1200)
    pg.screenshot(path='shots/g1-03-fire.png')
    # 夜にして火の明かりを見る
    pg.evaluate('() => { const g = window.__g1.game; g.weather.minutes = Math.ceil(g.weather.minutes / 1440) * 1440 - 60 * 3 + 1440 * 0; }')
    pg.wait_for_timeout(1200)
    pg.screenshot(path='shots/g1-04-night.png')
    # 動物の近く・主人公の近景
    res2 = pg.evaluate('''() => {
      const { game: g, view: v } = window.__g1;
      g.weather.minutes = Math.ceil(g.weather.minutes / 1440) * 1440 + 10 * 60;
      const lynx = g.eco.living('lynx')[0] || g.eco.living('deer')[0];
      g.player.x = lynx.x - 7; g.player.z = lynx.z; g.player.y = g.region.heightAt(g.player.x, g.player.z); g.player.crouch = true;
      g.player.facing = Math.PI / 2; v.camYaw = Math.PI / 2 - 0.5; v.camDist = 5;
      return { lynx: lynx.sp.id, counts: g.eco.counts(), placeholders: [...v.placeholderIds] };
    }''')
    pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/g1-05-animal.png')
    pg.evaluate('() => { const { game: g, view: v } = window.__g1; g.player.crouch = false; v.camYaw = g.player.facing + Math.PI; v.camDist = 3; v.camPitch = 0.15; }')
    pg.wait_for_timeout(1200)
    pg.screenshot(path='shots/g1-06-hero.png')
    # 持ち物の画面
    pg.evaluate('() => { const { view: v, game: g } = window.__g1; v.camDist = 6; v.camPitch = .32; }')
    pg.click('#bagBtn'); pg.wait_for_timeout(1200)
    pg.screenshot(path='shots/g1-07-bag.png')
    pg.click('#scrPouch .phClose')
    # タッチのスティックで歩く
    before = pg.evaluate('() => [window.__g1.game.player.x, window.__g1.game.player.z]')
    cdp = ctx.new_cdp_session(pg)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': 150, 'y': 280}]})
    for i in range(1, 15):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': 150, 'y': 280 - i * 4}]})
        pg.wait_for_timeout(60)
    pg.wait_for_timeout(1500)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    after = pg.evaluate('() => [window.__g1.game.player.x, window.__g1.game.player.z]')
    perf = pg.evaluate('''() => new Promise(r => { let n = 0; const t0 = performance.now(); const f = () => { if (++n < 60) requestAnimationFrame(f); else r((performance.now() - t0) / 60); }; requestAnimationFrame(f); })''')
    print(json.dumps({'crafted': res, 'scene': res2, 'touchWalk_m': round(((after[0]-before[0])**2 + (after[1]-before[1])**2) ** .5, 2), 'msPerFrame_swiftshader': round(perf, 1), 'errors': errors}, ensure_ascii=False, indent=1))
    b.close()
