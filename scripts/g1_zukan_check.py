"""Phase G1：立体図鑑の画面確認（844×390・タッチ）。近づいた植物・見かけた動物・拾った物が登録され、知らせが出る →
図鑑で未発見は「？」、発見済みは3D（指で回す・＋－で拡大）と説明 → 保存して再開しても残る。"""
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
    pg.tap('#startBtn'); pg.wait_for_timeout(1500)
    # 動物を目の前に、木の近くへ
    pg.evaluate("""() => { const g = window.__g1.game; g.eco.ensureAround(g.player.x, g.player.z);
      const t = g.region.nodesNear(g.player.x, g.player.z, 300).find(n => n.kind === 'tree'); g.player.x = t.x + 2.5; g.player.z = t.z;
      const a = g.eco.living('deer')[0] ?? g.eco.living()[0]; a.x = g.player.x + 6; a.z = g.player.z + 3; a.state = 'idle'; }""")
    pg.wait_for_timeout(900)
    pg.screenshot(path='shots/zukan-01-toast.png')
    out['toast'] = pg.evaluate("() => document.querySelector('#zukanToast span').textContent")
    pg.wait_for_timeout(6000)
    pg.tap('#bagBtn'); pg.wait_for_timeout(300); pg.tap('#phRail [data-scr="zukan"]'); pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/zukan-02-animals.png')
    pg.tap('#zkIn'); pg.tap('#zkIn'); pg.wait_for_timeout(600)
    box = pg.locator('#zkView canvas').bounding_box()
    if box:
        pg.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2); pg.mouse.down(); pg.mouse.move(box['x'] + box['width'] / 2 + 80, box['y'] + box['height'] / 2, steps=5); pg.mouse.up()
    pg.wait_for_timeout(500)
    pg.screenshot(path='shots/zukan-03-zoom.png')
    pg.tap('#zkTabs [data-cat="plant"]'); pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/zukan-04-plants.png')
    pg.tap('#zkGrid .cell.unk >> nth=0'); pg.wait_for_timeout(500)
    out['unknown_info'] = pg.evaluate("() => document.getElementById('zkInfo').innerText")[:80]
    pg.screenshot(path='shots/zukan-05-unknown.png')
    out['count'] = pg.evaluate("() => document.getElementById('zkCount').textContent")
    pg.tap('#scrZukan .phClose'); pg.wait_for_timeout(300)
    pg.evaluate("() => localStorage.setItem('earthTerrarium.g1.play.v1', JSON.stringify(window.__g1.game.save()))")
    pg.reload(); pg.wait_for_function('window.__g1', timeout=60000); pg.tap('#resumeBtn'); pg.wait_for_timeout(800)
    out['after_resume'] = pg.evaluate("() => [...window.__g1.game.discovered]")
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    fails = []
    if errors: fails.append('ページのエラー')
    if '図鑑に登録' not in out['toast']: fails.append('登録の知らせが出ない')
    if not {'G1-P001'} <= set(out['after_resume']) or not any(x.startswith('A') for x in out['after_resume']): fails.append('木・動物が登録されない／再開で消える')
    if 'ヒント' not in out['unknown_info']: fails.append('未発見のヒントが出ない')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
