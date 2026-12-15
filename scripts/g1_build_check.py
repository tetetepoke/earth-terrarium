"""Phase G1：建築の画面確認（スマホ横画面 844×390・タッチ）。建築の画面 → 物置・柵・簡易住居・寝床を配置（半透明の見本、
向き・距離、置けない所は赤）→ 建てる → 物置にしまう → 保存して再開しても残る。"""
import json, sys, os
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e) + ' ' + (e.stack or '')[:300])); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#startBtn'); pg.wait_for_timeout(600)
    pg.evaluate("() => { const g = window.__g1.game; for (const [id, n] of [['branch', 20], ['cord', 6], ['bark', 4], ['flake', 1], ['leaves', 12], ['stone', 3], ['dry_grass', 2], ['dry_branch', 3]]) g.inv.add(id, n); }")
    pg.evaluate("() => { const { view: v, game: g } = window.__g1; v.camDist = 9; v.camPitch = 0.55; }")
    def place(rid, shot):
        pg.tap('#bagBtn'); pg.wait_for_timeout(300); pg.tap('#phRail [data-scr="build"]'); pg.wait_for_timeout(300)
        pg.tap(f'#buList [data-id="{rid}"]'); pg.wait_for_timeout(300)
        if shot == 1: pg.screenshot(path='shots/build-00-screen.png')
        pg.tap('#buBtns button'); pg.wait_for_timeout(700)
        bad_shot = False
        for k in range(16):
            if not pg.evaluate("() => document.getElementById('bbOk').disabled"): break
            if not bad_shot: pg.screenshot(path=f'shots/build-{shot:02d}-red.png'); bad_shot = True
            pg.tap(['#bbFar', '#bbRotL', '#bbNear', '#bbRotR'][k % 4]); pg.evaluate("() => { window.__g1.game.player.facing += 0.6; }"); pg.wait_for_timeout(300)
        pg.tap('#bbRotL'); pg.wait_for_timeout(500)
        pg.screenshot(path=f'shots/build-{shot:02d}-ghost-{rid}.png')
        if not pg.evaluate("() => document.getElementById('bbOk').disabled"): pg.tap('#bbOk')
        else: pg.tap('#bbCancel')
        pg.wait_for_timeout(600)
        if rid == 'fence' and pg.evaluate("() => !!window.__g1.game.ghost"): pg.tap('#bbCancel')
    for i, rid in enumerate(['campfire', 'storage', 'fence', 'shelter', 'bed']): place(rid, i + 1)
    out['placed'] = pg.evaluate("() => ({ fires: window.__g1.game.fires.length, placed: window.__g1.game.placed.map(p => p.kind) })")
    pg.evaluate("() => { const { view: v, game: g } = window.__g1; g.player.facing += Math.PI; v.camYaw = g.player.facing + Math.PI * 0.8; }"); pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/build-10-base.png')
    # 物置を開いてしまう
    pg.evaluate("() => { const g = window.__g1.game; const b = g.placed.find(p => p.kind === 'storage'); if (b) { g.player.x = b.x + Math.sin(b.rot) * 1.3; g.player.z = b.z + Math.cos(b.rot) * 1.3; } }"); pg.wait_for_timeout(800)
    try:
        pg.tap('#actions button[data-id="storage"]', timeout=3000); pg.wait_for_timeout(800)
        pg.tap('#stInv button.cell >> nth=0'); pg.wait_for_timeout(300); pg.tap('#stInv button.cell >> nth=0'); pg.wait_for_timeout(300)
        pg.tap('#stBox button.cell >> nth=0'); pg.wait_for_timeout(500)
        pg.screenshot(path='shots/build-11-storage.png')
        out['stored'] = pg.evaluate("() => window.__g1.game.placed.find(p => p.kind === 'storage').items")
        pg.tap('#scrStore .phClose')
    except Exception as e: out['storage_err'] = str(e)[:120]
    # 保存して再開
    pg.evaluate("() => localStorage.setItem('earthTerrarium.g1.play.v1', JSON.stringify(window.__g1.game.save()))")
    pg.reload(); pg.wait_for_function('window.__g1', timeout=60000); pg.tap('#resumeBtn'); pg.wait_for_timeout(800)
    out['after_resume'] = pg.evaluate("() => ({ fires: window.__g1.game.fires.length, placed: window.__g1.game.placed.map(p => p.kind) })")
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    fails = []
    if errors: fails.append('ページのエラー')
    if out['placed']['fires'] < 1 or sorted(out['placed']['placed']) != ['bed', 'fence', 'shelter', 'storage']: fails.append('5種類を建てられない')
    if not out.get('stored'): fails.append('物置にしまえない')
    if out['after_resume'] != out['placed']: fails.append('再開で建物が戻らない')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
