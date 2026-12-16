"""Phase G1：スマホ横画面（844×390・タッチ）で、ボタンとスティックだけを使って
狩る → 投げた槍を拾う → 解体 → 炉を作る → 火をおこす → 肉を焼く → 食べる を最後まで行う画面テスト。
準備として、道具と炉の材料だけを持たせる（採集と製作のボタンは g1_browser_check.py と単体テストで確認）。
使い方: npm run build && npx vite preview --port 4173 &  →  python3 scripts/g1_hunt_check.py"""
import json, math, sys, os, time
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
log, errors = [], []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=1, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload()
    pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#startBtn'); pg.wait_for_timeout(800)
    pg.evaluate("""() => { const g = window.__g1.game; g.weather.raining = false; g.weather.minutes = 8 * 60;
      for (const [id, n] of [['spear', 1], ['flake', 1], ['hand_drill', 1], ['stone', 3], ['dry_grass', 2], ['dry_branch', 4]]) g.inv.add(id, n); }""")
    pg.wait_for_timeout(400)
    pg.tap('#hotbar button[data-id="spear"]'); pg.wait_for_timeout(300)
    cdp = ctx.new_cdp_session(pg)
    SX, SY = 120, 255
    touching = [False]
    def stick(mx, mz):
        pts = [{'x': SX - mx * 50, 'y': SY - mz * 50, 'id': 1}]
        if not touching[0]:
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': SX, 'y': SY, 'id': 1}]}); touching[0] = True
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': pts})
    def release():
        if touching[0]: cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); touching[0] = False
    def state():
        return pg.evaluate("""() => { const { game: g, view: v } = window.__g1; const t = g.target();
          const prey = g.eco.animals.find(a => a.uid === window.__prey);
          return { px: g.player.x, pz: g.player.z, yaw: v.camYaw, crouch: g.player.crouch, spear: g.inv.count('spear'),
            thrown: g.thrown.map(o => [o.item, o.x, o.z]), acts: g.actions().map(a => [a.id, a.label, !!a.disabled]),
            prey: prey && { x: prey.x, z: prey.z, hp: prey.hp, state: prey.state, butchered: prey.butchered },
            meat: g.inv.count('raw_meat'), cooked: g.inv.count('cooked_meat'), kcal: g.body.kcal }; }""")
    def go(tx, tz, s):
        dx, dz = tx - s['px'], tz - s['pz']
        delta = math.atan2(dx, dz) - s['yaw']
        stick(math.sin(delta), math.cos(delta))
    def tap_action(aid):
        try: pg.tap(f'#actions button[data-id="{aid}"]', timeout=1500)
        except Exception: return False
        pg.wait_for_timeout(250); return True
    # 獲物：いちばん近いシカ
    pg.evaluate("""() => { const g = window.__g1.game; const d = g.eco.living('deer').sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z))[0]; window.__prey = d.uid; g.targetUid = d.uid; }""")
    t0 = time.time(); throws = 0; shot_done = False
    while time.time() - t0 < 300:
        s = state(); pr = s['prey']
        if pr['state'] == 'dead': break
        acts = {a[0]: a for a in s['acts']}
        if s['spear'] and 'attack' in acts and not acts['attack'][2]:
            release()
            if not shot_done:
                pg.screenshot(path='shots/hunt-01-aim.png'); shot_done = True
            tap_action('attack'); throws += 1; log.append(f'throw {throws} hp={pr["hp"]}')
            pg.wait_for_timeout(500)
            if throws == 1: pg.screenshot(path='shots/hunt-02-hit.png')
            continue
        if not s['spear']:
            if 'pick' in acts: release(); tap_action('pick'); log.append('pick spear'); continue
            sp = [t for t in s['thrown'] if t[0] == 'spear']
            if not sp: log.append('spear lost'); break
            if s['crouch']: pg.tap('#crouchBtn')
            go(sp[0][1], sp[0][2], s); pg.wait_for_timeout(120); continue
        d = math.hypot(pr['x'] - s['px'], pr['z'] - s['pz'])
        want_crouch = d < 30
        if want_crouch != s['crouch']: release(); pg.tap('#crouchBtn'); pg.wait_for_timeout(100)
        go(pr['x'], pr['z'], s); pg.wait_for_timeout(120)
    release()
    s = state(); log.append(f'hunt done in {round(time.time() - t0)}s, prey={s["prey"]}, throws={throws}')
    pg.wait_for_timeout(600); pg.screenshot(path='shots/hunt-03-dead.png')
    # 亡がらへ歩いて「解体する」
    for _ in range(400):
        s = state(); acts = {a[0]: a for a in s['acts']}
        if 'butcher' in acts: release(); pg.screenshot(path='shots/hunt-04-butcher.png'); tap_action('butcher'); break
        go(s['prey']['x'], s['prey']['z'], s); pg.wait_for_timeout(100)
    release(); pg.wait_for_timeout(400)
    s = state(); log.append(f'after butcher meat={s["meat"]}')
    # 炉を作る（持ち物 → つくる）
    pg.tap('#bagBtn'); pg.wait_for_timeout(300); pg.tap('#phRail [data-scr="build"]'); pg.wait_for_timeout(300)
    pg.tap('#buList [data-id="campfire"]'); pg.wait_for_timeout(200); pg.tap('#buBtns button'); pg.wait_for_timeout(600)
    pg.screenshot(path='shots/build-01-ghost-campfire.png')
    for k in range(12):
        if not pg.evaluate("() => document.getElementById('bbOk').disabled"): break
        pg.tap('#bbRotL' if k % 2 else '#bbFar'); pg.wait_for_timeout(250)
    pg.tap('#bbOk'); pg.wait_for_timeout(500)
    log.append(f'campfire built={pg.evaluate("() => window.__g1.game.fires.length")}')
    # 火をおこす（何回か）
    for i in range(25):
        if tap_action('ignite'): pg.wait_for_timeout(300)
        if pg.evaluate('() => window.__g1.game.fires[0]?.lit'): break
        pg.evaluate('() => { window.__g1.game.body.stamina = 100; }')
    log.append(f'fire lit={pg.evaluate("() => window.__g1.game.fires[0]?.lit")}')
    tap_action('cook'); pg.wait_for_timeout(600); pg.screenshot(path='shots/hunt-05-cook.png')
    for _ in range(40):
        if tap_action('take'): break
        pg.wait_for_timeout(1000)
    s = state(); log.append(f'cooked={s["cooked"]}')
    kcal0 = s['kcal']
    pg.tap('#bagBtn'); pg.wait_for_timeout(300); pg.tap('#phTabs [data-tab="dish"]'); pg.wait_for_timeout(200)
    if not pg.locator('#phGrid [data-id="cooked_meat"]').count(): print('LOG', log); sys.exit(1)
    pg.tap('#phGrid [data-id="cooked_meat"]'); pg.wait_for_timeout(500); pg.screenshot(path='shots/hunt-06-pouch-dish.png')
    pg.tap('#phBtns [data-act="eat"]'); pg.wait_for_timeout(300); pg.tap('#scrPouch .phClose')
    s = state(); log.append(f'ate: kcal {round(kcal0)} -> {round(s["kcal"])}')
    pg.wait_for_timeout(500); pg.screenshot(path='shots/hunt-06-eat.png')
    print(json.dumps({'log': log, 'errors': errors}, ensure_ascii=False, indent=1))
    b.close()
