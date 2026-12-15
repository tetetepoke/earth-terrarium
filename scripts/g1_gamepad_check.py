"""Phase G1：コントローラー（Switch Proコンなど・Gamepad API の standard 配置）の確認。
本物のコントローラーの代わりに navigator.getGamepads を差し替え、ボタンとスティックを押して、
はじめの画面 → 移動・走る → 道具の持ち替え → ポーチ（十字キーで選ぶ・A・B）→ 図鑑 → 建築（ZR）まで動くか見る。"""
import json, sys, os
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
FAKE = """
(() => { const pad = { id: 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
  axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  navigator.getGamepads = () => [pad, null, null, null];
  window.__pad = { pad, set(i, on) { pad.buttons[i] = { pressed: on, value: on ? 1 : 0 }; }, axis(i, v) { pad.axes[i] = v; } };
})();"""
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    ctx.add_init_script(FAKE)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    def press(i, hold=120):
        pg.evaluate(f'window.__pad.set({i}, true)'); pg.wait_for_timeout(hold); pg.evaluate(f'window.__pad.set({i}, false)'); pg.wait_for_timeout(150)
    pg.wait_for_timeout(500)
    out['intro_focus'] = pg.evaluate("() => document.querySelector('.padFocus')?.id")
    press(1)  # A：はじめる
    out['started'] = pg.evaluate("() => document.getElementById('intro').hidden")
    x0 = pg.evaluate("() => [window.__g1.game.player.x, window.__g1.game.player.z]")
    pg.evaluate('window.__pad.axis(1, -1)'); pg.wait_for_timeout(1500)
    pg.evaluate('window.__pad.set(0, true)'); pg.wait_for_timeout(300)
    out['running'] = pg.evaluate("() => window.__g1.game.player.running")
    pg.evaluate('window.__pad.set(0, false); window.__pad.axis(1, 0)'); pg.wait_for_timeout(300)
    x1 = pg.evaluate("() => [window.__g1.game.player.x, window.__g1.game.player.z]")
    out['moved_m'] = round(((x1[0] - x0[0]) ** 2 + (x1[1] - x0[1]) ** 2) ** 0.5, 2)
    yaw0 = pg.evaluate("() => window.__g1.view.camYaw"); pg.evaluate('window.__pad.axis(2, 1)'); pg.wait_for_timeout(500); pg.evaluate('window.__pad.axis(2, 0)')
    out['cam_turned'] = abs(pg.evaluate("() => window.__g1.view.camYaw") - yaw0) > 0.3
    pg.evaluate("() => { const g = window.__g1.game; g.inv.add('spear'); g.inv.add('flake'); g.inv.add('berries', 3); for (const [id, n] of [['stone', 3], ['dry_grass', 2], ['dry_branch', 3]]) g.inv.add(id, n); }"); pg.wait_for_timeout(600)
    press(5); out['held_after_R'] = pg.evaluate("() => window.__g1.game.held()")
    press(3); out['crouch_after_X'] = pg.evaluate("() => window.__g1.game.player.crouch"); press(3)
    pg.screenshot(path='shots/pad-01-field.png')
    press(9)  # ＋：ポーチ
    out['pouch_open'] = pg.evaluate("() => window.__g1.pouch?.open ?? !document.getElementById('pouch').hidden")
    for _ in range(3): press(15)
    out['menu_focus'] = pg.evaluate("() => { const f = document.querySelector('.padFocus'); return f ? (f.dataset.id || f.id || f.textContent.trim().slice(0, 12)) : null; }")
    pg.screenshot(path='shots/pad-02-pouch.png')
    press(5); out['rail_after_R'] = pg.evaluate("() => document.querySelector('#phRail button.on')?.dataset.scr")
    press(8); out['zukan'] = not pg.evaluate("() => document.getElementById('scrZukan').hidden")
    pg.screenshot(path='shots/pad-03-zukan.png')
    press(0); out['closed_by_B'] = pg.evaluate("() => document.getElementById('pouch').hidden")
    # 建築：ポーチ → 建築画面 → 焚き火 → A で配置 → ZR で建てる
    pg.evaluate("() => { const g = window.__g1.game; g.beginBuild('campfire'); }"); pg.wait_for_timeout(500)
    out['build_focus'] = pg.evaluate("() => document.querySelector('.padFocus')?.id")
    for k in range(10):
        if not pg.evaluate("() => document.getElementById('bbOk').disabled"): break
        # 左スティックで歩いて見本を動かす
        pg.evaluate(f'window.__pad.axis({k % 2}, {0.9 if k % 4 < 2 else -0.9})'); pg.wait_for_timeout(700); pg.evaluate('window.__pad.axis(0, 0); window.__pad.axis(1, 0)'); press(5)
    out['build_why'] = pg.evaluate("() => document.getElementById('bbWhy').textContent")
    pg.screenshot(path='shots/pad-04-build.png')
    press(7)
    out['fires'] = pg.evaluate("() => window.__g1.game.fires.length")
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    fails = []
    if errors: fails.append('ページのエラー')
    if not out['started']: fails.append('A で始まらない')
    if out['moved_m'] < 1: fails.append('左スティックで動かない')
    if not out['running']: fails.append('B で走らない')
    if not out['cam_turned']: fails.append('右スティックで視点が回らない')
    if not out['held_after_R']: fails.append('R で道具を持ち替えない')
    if not out['crouch_after_X']: fails.append('X でしゃがまない')
    if not out['pouch_open'] or not out['menu_focus']: fails.append('＋でポーチ・十字キーで選べない')
    if out['rail_after_R'] == 'pouch': fails.append('R で画面が切り替わらない')
    if not out['zukan']: fails.append('− で図鑑が開かない')
    if not out['closed_by_B']: fails.append('B で閉じない')
    if out['fires'] < 1: fails.append('ZR で建てられない')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close(); sys.exit(1 if fails else 0)
