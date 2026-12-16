"""G1-alpha.13：スタミナと走る判定の確認（iPhone 横画面・タッチ／Proコン）。
・タッチ：スティックを端まで倒しても歩き（走りにならない）、🏃 を押すと走る、止まると 🏃 が切れる
・Proコン（getGamepads を差し替え）：スティックを端まで倒しても歩き、B を押している間だけ走る
・コントローラーがつながっていても、タッチのスティックが効く
・スタミナの輪：歩いている満タンの間は出ない、走ると出る、立ち止まって満タンになると消える
使い方：npm run build → npx vite preview --port 4173 → python3 scripts/g1_stamina_check.py [URL]"""
import json, sys, os
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
FAKE = """
(() => { const pad = { id: 'Pro Controller (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
  axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  window.__padOn = false;
  navigator.getGamepads = () => [window.__padOn ? pad : null, null, null, null];
  window.__pad = { pad, set(i, on) { pad.buttons[i] = { pressed: on, value: on ? 1 : 0 }; }, axis(i, v) { pad.axes[i] = v; } };
})();"""
TOUCH = """([phase, x, y]) => { const c = document.querySelector('#stage canvas');
  const t = new Touch({ identifier: 7, target: c, clientX: x, clientY: y });
  c.dispatchEvent(new TouchEvent('touch' + phase, { touches: phase === 'end' ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true })); }"""
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    ctx.add_init_script(FAKE)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#startBtn'); pg.wait_for_timeout(1500)
    G = "window.__g1.game"
    # 川に入らないよう、前方 60 m まで乾いた陸が続く向きにカメラを向ける（泳ぐと息が減るのは正しい動きなので、ここでは陸で確かめる）
    out['yaw'] = pg.evaluate("""() => { const g = window.__g1.game, v = window.__g1.view, P = g.player;
      for (let k = 0; k < 16; k++) { const a = k / 16 * Math.PI * 2; let ok = true;
        for (let d = 2; d <= 60; d += 2) if (g.region.depthAt(P.x + Math.sin(a) * d, P.z + Math.cos(a) * d) > 0.3) { ok = false; break; }
        if (ok) { v.camYaw = a; return a; } } return null; }""")
    st = lambda: pg.evaluate(f"() => ({{ running: {G}.player.running, moving: {G}.player.moving, sta: Math.round({G}.body.stamina * 10) / 10, ring: !document.getElementById('staRing').hidden, swim: {G}.player.swimming, grade: Math.round({G}.player.grade*100)/100, kg: {G}.inv.mass(), gait: {G}.player.gait, speed: Math.round({G}.player.speed * 100) / 100 }})")
    # タッチ：スティックを端より外まで倒す（以前はこれで走りになっていた）
    pg.evaluate(TOUCH, ['start', 150, 280]); pg.evaluate(TOUCH, ['move', 150, 260]); pg.wait_for_timeout(1200)
    out['touch_small_tilt'] = st()
    pg.evaluate(TOUCH, ['move', 150, 245]); pg.wait_for_timeout(1200)
    out['touch_half_tilt'] = st()
    pg.evaluate(TOUCH, ['move', 150, 180]); pg.wait_for_timeout(2500)
    out['touch_full_tilt'] = st(); pg.screenshot(path='shots/sta-01-walk.png')
    pg.tap('#runBtn'); pg.wait_for_timeout(4000)
    out['touch_run_button'] = st(); pg.screenshot(path='shots/sta-02-run.png')
    pg.evaluate(TOUCH, ['end', 150, 180]); pg.wait_for_timeout(1500)
    out['run_toggle_after_stop'] = pg.evaluate("() => document.getElementById('runBtn').classList.contains('on')")
    out['after_stop'] = st()
    pg.wait_for_timeout(8000)
    out['after_rest_8s'] = st()
    # Proコン：つなぐ → スティックを端まで → 歩き、B を押す → 走る
    pg.evaluate('window.__padOn = true'); pg.wait_for_timeout(300)
    pg.evaluate('window.__pad.axis(1, -1)'); pg.wait_for_timeout(1500)
    out['pad_full_tilt'] = st()
    pg.evaluate('window.__pad.set(0, true)'); pg.wait_for_timeout(1500)
    out['pad_B'] = st()
    pg.evaluate('window.__pad.set(0, false); window.__pad.axis(1, 0)'); pg.wait_for_timeout(500)
    # コントローラーがつながったままタッチのスティック
    pg.evaluate(TOUCH, ['start', 150, 280]); pg.evaluate(TOUCH, ['move', 150, 220]); pg.wait_for_timeout(800)
    out['touch_with_pad_connected'] = st()
    pg.evaluate(TOUCH, ['end', 150, 220])
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    o = out; fails = []
    if not (o['touch_full_tilt']['moving'] and not o['touch_full_tilt']['running'] and o['touch_full_tilt']['gait'] == 'jog'): fails.append('タッチの端まで倒しが小走りにならない（または全力の走りになる）')
    if o['touch_full_tilt']['sta'] < 100: fails.append('小走りで息が減る')
    if not (0 < o['touch_small_tilt']['speed'] < o['touch_half_tilt']['speed'] < o['touch_full_tilt']['speed'] < o['touch_run_button']['speed']): fails.append('倒し具合で速さが変わらない')
    if o['touch_full_tilt']['ring']: fails.append('歩いている満タンの間に輪が出る')
    if not o['touch_run_button']['running']: fails.append('🏃 で走らない')
    if not o['touch_run_button']['ring']: fails.append('走っても輪が出ない')
    if o['run_toggle_after_stop']: fails.append('止まっても 🏃 が切れない')
    if o['after_rest_8s']['ring'] or o['after_rest_8s']['sta'] < 99.9: fails.append('立ち止まっても満タンに戻らない・輪が消えない')
    if not (o['pad_full_tilt']['moving'] and not o['pad_full_tilt']['running'] and o['pad_full_tilt']['gait'] == 'jog'): fails.append('Proコンの端まで倒しが小走りにならない')
    if not o['pad_B']['running']: fails.append('Proコン B で走らない')
    if not o['touch_with_pad_connected']['moving']: fails.append('コントローラー接続中にタッチのスティックが効かない')
    if errors: fails.append('ページのエラー')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
