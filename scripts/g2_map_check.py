"""G2-1：地図の確認（iPhone 横画面・タッチ／Proコン）。
・右上のミニマップが出る、家があれば向きと距離の札が出る
・ミニマップをタップ → 全画面の地図（時間が止まる）、＋／－で縮尺、現在地へ
・📍目印 → 地図をタップで目印が増える → 札の「消す」で消える
・「ここを家に」で家が今いる所になる（札は「家」）
・家から 300 m 離れると、札の距離が約 300 m、矢印が家の方を向く
・保存して読み込み直すと、家・目印・探索した範囲が戻る
・Proコンの −（マイナス）で地図が開く
使い方：npm run build → npx vite preview --port 4173 → python3 scripts/g2_map_check.py [URL]"""
import json, sys, os, math
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
FAKE = """
(() => { const pad = { id: 'Pro Controller (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
  axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  window.__padOn = false;
  navigator.getGamepads = () => [window.__padOn ? pad : null, null, null, null];
  window.__pad = { set(i, on) { pad.buttons[i] = { pressed: on, value: on ? 1 : 0 }; } };
})();"""
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    ctx.add_init_script(FAKE)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#startBtn'); pg.wait_for_timeout(1500)
    G = 'window.__g1.game'
    out['mini_visible'] = pg.evaluate("() => { const r = document.getElementById('miniWrap').getBoundingClientRect(); return r.width > 100 && r.right <= innerWidth && r.top >= 0; }")
    out['chip_hidden_without_home'] = pg.evaluate("() => document.getElementById('homeChip').hidden")
    # 全画面の地図
    pg.tap('#miniWrap'); pg.wait_for_timeout(1200)
    t0 = pg.evaluate(f'() => {G}.now'); pg.wait_for_timeout(800); t1 = pg.evaluate(f'() => {G}.now')
    out['map_open'] = pg.evaluate("() => !document.getElementById('scrMap').hidden && !document.getElementById('pouch').hidden")
    out['paused'] = t0 == t1
    s0 = pg.evaluate('() => window.__g1.fullMap.scale'); pg.tap('#mapIn'); s1 = pg.evaluate('() => window.__g1.fullMap.scale'); pg.tap('#mapOut'); pg.tap('#mapOut')
    out['zoom'] = [round(s0, 4), round(s1, 4)]
    pg.tap('#mapHere')
    # 目印
    pg.tap('#mapPin'); pg.tap('#mapIcons button[data-ic="🦌"]')
    box = pg.locator('#mapCanvas').bounding_box()
    pg.tap('#mapCanvas', position={'x': box['width'] * 0.7, 'y': box['height'] * 0.5}); pg.wait_for_timeout(300)
    out['pins_after_add'] = pg.evaluate(f'() => {G}.map.pins.map(p => p.icon)')
    pg.screenshot(path='shots/g2map-01-pin.png')
    pg.tap('#mapSheet button[data-act="unpin"]'); pg.wait_for_timeout(200)
    out['pins_after_remove'] = pg.evaluate(f'() => {G}.map.pins.length')
    pg.tap('#mapPin'); pg.tap('#mapCanvas', position={'x': box['width'] * 0.3, 'y': box['height'] * 0.4})
    # 家
    pg.tap('#mapSetHome'); pg.wait_for_timeout(300)
    out['home_set'] = pg.evaluate(f'() => {{ const h = {G}.map.home, P = {G}.player; return !!h && Math.hypot(h.x - P.x, h.z - P.z) < 1; }}')
    out['home_info'] = pg.evaluate("() => document.getElementById('mapHomeInfo').textContent")
    pg.screenshot(path='shots/g2map-02-home.png')
    pg.tap('#scrMap .phClose'); pg.wait_for_timeout(500)
    out['chip_at_home'] = pg.evaluate("() => document.querySelector('#homeChip span').textContent")
    # 家から東へ 300 m（川などに入らないよう、地図の記録だけ確かめる位置へ移す）
    pg.evaluate(f"() => {{ const P = {G}.player; P.x += 300; P.y = {G}.region.heightAt(P.x, P.z); window.__g1.view.camYaw = Math.PI / 2; }}")  # カメラは東向き → 家は真後ろ
    pg.wait_for_timeout(1200)
    out['chip_far'] = pg.evaluate("() => ({ t: document.querySelector('#homeChip span').textContent, rot: document.querySelector('#homeChip i').style.transform })")
    pg.screenshot(path='shots/g2map-03-chip.png')
    # 保存 → 読み込み
    saved = pg.evaluate(f'() => JSON.stringify({G}.save())')
    pg.evaluate("s => { localStorage.setItem('earthTerrarium.g1.play.v1', s); }", saved)
    pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#resumeBtn'); pg.wait_for_timeout(1000)
    out['after_reload'] = pg.evaluate(f'() => ({{ home: !!{G}.map.home, pins: {G}.map.pins.length, explored: {G}.map.exploredCount() }})')
    # Proコンの −
    pg.evaluate('window.__padOn = true'); pg.wait_for_timeout(300)
    pg.evaluate('window.__pad.set(8, true)'); pg.wait_for_timeout(250); pg.evaluate('window.__pad.set(8, false)'); pg.wait_for_timeout(800)
    out['pad_minus_opens_map'] = pg.evaluate("() => !document.getElementById('scrMap').hidden && !document.getElementById('pouch').hidden")
    pg.screenshot(path='shots/g2map-04-pad.png')
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    o = out; fails = []
    if not o['mini_visible']: fails.append('ミニマップが出ない')
    if not o['chip_hidden_without_home']: fails.append('家が無いのに札が出る')
    if not (o['map_open'] and o['paused']): fails.append('全画面の地図が開かない・時間が止まらない')
    if not o['zoom'][1] > o['zoom'][0]: fails.append('＋で拡大しない')
    if o['pins_after_add'] != ['🦌'] or o['pins_after_remove'] != 0: fails.append('目印を置く・消すができない')
    if not o['home_set']: fails.append('ここを家にできない')
    if o['chip_at_home'] != '家': fails.append('家にいるのに距離が出る')
    t = o['chip_far']['t']
    if not (t.endswith(' m') and 280 <= int(t.split()[0]) <= 320): fails.append(f'家までの距離がおかしい（{t}）')
    rot = float(o['chip_far']['rot'].replace('rotate(', '').replace('rad)', '') or 0)
    if abs(abs(((rot + math.pi) % (2 * math.pi)) - math.pi) - math.pi) > 0.15: fails.append(f'家の向きの矢印が後ろを向かない（{rot}）')
    if o['after_reload'] != {'home': True, 'pins': 1, 'explored': o['after_reload']['explored']} or o['after_reload']['explored'] < 2: fails.append('読み込み直すと家・目印・探索が戻らない')
    if not o['pad_minus_opens_map']: fails.append('Proコンの − で地図が開かない')
    if errors: fails.append('ページのエラー')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
