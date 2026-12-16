"""G2-2：集落・畑の確認（iPhone 横画面・タッチ）。
・家が無いと「集落をつくる」は押せない → 小屋を建てる（家になる）→ 名前を入れて集落をつくる
・集落の画面：名前・段階・建物・畑・物置の在庫（物置の中だけ）・仕事（住民がいないので押せない）
・名前を変える
・畑の前で「ベリーを植える」→ 育つ → 「収穫する」で持ち物に入る
・地図に集落の範囲と名前、畑の印
使い方：npm run build → npx vite preview --port 4173 → python3 scripts/g2_village_check.py [URL]"""
import json, sys, os
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#startBtn'); pg.wait_for_timeout(1200)
    G = 'window.__g1.game'
    def menu(scr):
        pg.evaluate(f"() => {{ const p = window.__g1.pouch; if (!p.open) p.show(() => {{}}, '{scr}'); else p.go('{scr}'); }}"); pg.wait_for_timeout(700)
    def close():
        pg.evaluate('() => window.__g1.pouch.hide()'); pg.wait_for_timeout(400)
    menu('village')
    out['found_disabled_without_home'] = pg.evaluate("() => document.getElementById('vgFound').disabled")
    pg.screenshot(path='shots/g2vg-01-nohome.png'); close()
    # 小屋・物置・畑・作業台を建てる（建てる場所の判定は建築のテストで確認済み。ここでは置くだけ）
    pg.evaluate(f"""() => {{ const g = {G}, P = g.player, put = (k, dx, dz) => g.placeStructure(k, P.x + dx, P.z + dz, 0);
      put('shelter', 0, 7); put('storage', 3, 3); put('farm', -3, 2.2); put('workbench', 4, -2);
      const box = g.placed.find(o => o.kind === 'storage'); box.items = [['berries', 8], ['walnut', 6], ['branch', 5], ['hide', 1]];
      g.inv.add('berries', 6); }}""")
    out['home_from_shelter'] = pg.evaluate(f'() => !!{G}.map.home')
    menu('village')
    pg.fill('#vgNameIn', 'かわべの里'); pg.tap('#vgFound'); pg.wait_for_timeout(600)
    out['village'] = pg.evaluate(f'() => {G}.village && {G}.village.name')
    out['screen'] = pg.evaluate("""() => ({ name: document.getElementById('vgName').textContent, stock: document.querySelectorAll('.vgStock .cell').length,
      jobsDisabled: [...document.querySelectorAll('.vgJobs button')].every(b => b.disabled), farms: document.querySelectorAll('.vgFarm').length,
      builds: [...document.querySelectorAll('.vgBuilds div:not(.none) b')].map(b => +b.textContent).reduce((a, b) => a + b, 0) })""")
    pg.wait_for_timeout(800); pg.screenshot(path='shots/g2vg-02-village.png')
    pg.tap('#vgRename'); pg.fill('#vgNameIn', 'アーチ村'); pg.tap('#vgNameOk'); pg.wait_for_timeout(300)
    out['renamed'] = pg.evaluate(f'() => {G}.village.name')
    close()
    # 畑の前へ
    pg.evaluate(f"() => {{ const g = {G}, f = g.placed.find(o => o.kind === 'farm'); g.player.x = f.x + 1.6; g.player.z = f.z; }}"); pg.wait_for_timeout(900)
    out['farm_actions'] = pg.evaluate("() => [...document.querySelectorAll('#actions button')].map(b => b.dataset.id)")
    pg.screenshot(path='shots/g2vg-03-farm.png')
    pg.tap('#actions button[data-id="plant_berries"]'); pg.wait_for_timeout(600)
    out['planted'] = pg.evaluate(f"() => {G}.placed.find(o => o.kind === 'farm').crop")
    pg.evaluate(f"() => {{ {G}.placed.find(o => o.kind === 'farm').crop.growth = 1; }}"); pg.wait_for_timeout(900)
    pg.screenshot(path='shots/g2vg-04-ripe.png')
    n0 = pg.evaluate(f"() => {G}.inv.count('berries')")
    pg.tap('#actions button[data-id="harvest"]'); pg.wait_for_timeout(500)
    out['harvested'] = pg.evaluate(f"() => {G}.inv.count('berries')") - n0
    # 地図
    menu('map'); pg.wait_for_timeout(600)
    for _ in range(3): pg.tap('#mapIn')
    pg.wait_for_timeout(900); pg.screenshot(path='shots/g2vg-05-map.png'); close()
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    o = out; fails = []
    if not o['found_disabled_without_home']: fails.append('家が無いのに集落をつくれる')
    if not o['home_from_shelter']: fails.append('小屋が家にならない')
    if o['village'] != 'かわべの里': fails.append('集落をつくれない')
    s = o['screen']
    if not ('かわべの里' in s['name'] and s['stock'] == 4 and s['jobsDisabled'] and s['farms'] == 1 and s['builds'] >= 4): fails.append(f'集落の画面がおかしい {s}')
    if o['renamed'] != 'アーチ村': fails.append('名前を変えられない')
    if 'plant_berries' not in o['farm_actions']: fails.append('畑で植えるが出ない')
    if not (o['planted'] and o['planted']['kind'] == 'berries'): fails.append('植えられない')
    if o['harvested'] != 25: fails.append(f"収穫の数がおかしい（{o['harvested']}）")
    if errors: fails.append('ページのエラー')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
