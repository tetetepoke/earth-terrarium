"""G2-3：仲間の確認（iPhone 横画面・タッチ）。
・世界に暮らす人のそばへ行く → 「話しかける」→ 会話の画面（時間が止まる）
・話す・食べ物をあげる → 信頼が上がる。信頼が足りないと誘いを断られる → 足りると仲間に
・仲間はついて来る（3D で歩く・名前の札）→ 集落をつくって「住んで（採集）」を頼む
・集落・仲間の画面に住民と仕事、地図に人の印
使い方：npm run build → npx vite preview --port 4173 → python3 scripts/g2_people_check.py [URL]"""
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
    # いちばん近い人のそばへ（遠ければ区画を広げて探す）
    out['person'] = pg.evaluate(f"""() => {{ const g = {G}, P = g.player;
      for (let k = 0; k < 30 && !g.people.living().length; k++) g.people.ensureAround(P.x + k * 2000, P.z);
      const q = g.people.living().sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z))[0];
      P.x = q.x + 2.2; P.z = q.z + 0.5; P.y = g.region.heightAt(P.x, P.z); q.doing = 'idle'; q.tx = undefined; q.think = 30;
      window.__g1.view.camYaw = Math.atan2(q.x - P.x, q.z - P.z) + 0.6; window.__q = q.id;
      return {{ name: q.name, dist: Math.hypot(q.x - P.x, q.z - P.z), all: g.people.people.length }}; }}""")
    pg.wait_for_timeout(2500); pg.screenshot(path='shots/g2pp-01-meet.png')
    out['talk_action'] = pg.evaluate("() => !!document.querySelector('#actions button[data-id=\"talk\"]')")
    pg.tap('#actions button[data-id="talk"]'); pg.wait_for_timeout(600)
    t0 = pg.evaluate(f'() => {G}.now'); pg.wait_for_timeout(800); t1 = pg.evaluate(f'() => {G}.now')
    out['talk_open_paused'] = pg.evaluate("() => !document.getElementById('talk').hidden") and t0 == t1
    Q = f'{G}.people.get(window.__q)'
    tr0 = pg.evaluate(f'() => {Q}.trust')
    pg.tap('#talk button[data-act="talk"]'); pg.wait_for_timeout(300)
    tr1 = pg.evaluate(f'() => {Q}.trust')
    pg.evaluate(f"() => {G}.inv.add('cooked_meat', 2)"); pg.tap('#talk button[data-act="talk"]'); pg.wait_for_timeout(200)
    pg.tap('#talk button[data-act="gift"]'); pg.wait_for_timeout(200); pg.tap('#talk button[data-gift="cooked_meat"]'); pg.wait_for_timeout(300)
    tr2 = pg.evaluate(f'() => {Q}.trust')
    out['trust'] = [tr0, tr1, tr2]
    pg.screenshot(path='shots/g2pp-02-talk.png')
    pg.evaluate(f'() => {{ {Q}.trust = 8; }}'); pg.tap('#talk button[data-act="invite"]'); pg.wait_for_timeout(300)
    out['refused'] = pg.evaluate(f'() => {Q}.role') == 'wild'
    pg.evaluate(f'() => {{ {Q}.trust = 70; {Q}.mood = 0.4; }}'); pg.tap('#talk button[data-act="invite"]'); pg.wait_for_timeout(300)
    out['joined'] = pg.evaluate(f'() => {Q}.role')
    pg.screenshot(path='shots/g2pp-03-joined.png')
    pg.tap('#talk button[data-act="bye"]'); pg.wait_for_timeout(400)
    # ついて来る：主人公を 25 m 動かす
    pg.evaluate(f"() => {{ const P = {G}.player; P.x += 25; P.y = {G}.region.heightAt(P.x, P.z); }}"); pg.wait_for_timeout(9000)
    out['follow_dist'] = pg.evaluate(f'() => {{ const q = {Q}, P = {G}.player; return Math.round(Math.hypot(q.x - P.x, q.z - P.z)); }}')
    pg.screenshot(path='shots/g2pp-04-follow.png')
    # 集落をつくって住んでもらう
    pg.evaluate(f"""() => {{ const g = {G}, P = g.player; g.placeStructure('shelter', P.x, P.z + 7, 0); g.placeStructure('storage', P.x + 3, P.z + 3, 0); g.foundVillage('ひだまり村'); }}""")
    pg.evaluate(f"() => {{ const q = {Q}, P = {G}.player; q.x = P.x + 2; q.z = P.z; }}"); pg.wait_for_timeout(700)
    pg.tap('#actions button[data-id="talk"]'); pg.wait_for_timeout(500)
    pg.tap('#talk button[data-job="gather"]'); pg.wait_for_timeout(300)
    out['resident'] = pg.evaluate(f'() => [{Q}.role, {Q}.job]')
    pg.screenshot(path='shots/g2pp-05-job.png')
    pg.tap('#talk button[data-act="bye"]'); pg.wait_for_timeout(300)
    pg.evaluate("() => window.__g1.pouch.show(() => {}, 'village')"); pg.wait_for_timeout(900)
    out['village_screen'] = pg.evaluate("() => ({ people: document.querySelectorAll('.vgPeople > div').length, gatherOn: !!document.querySelector('.vgJobs div.on'), pop: document.querySelector('.vgStat b').textContent })")
    pg.screenshot(path='shots/g2pp-06-village.png')
    pg.evaluate("() => window.__g1.pouch.go('map')"); pg.wait_for_timeout(600)
    for _ in range(4): pg.tap('#mapIn')
    pg.wait_for_timeout(900); pg.screenshot(path='shots/g2pp-07-map.png')
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    o = out; fails = []
    if not o['talk_action']: fails.append('話しかけるが出ない')
    if not o['talk_open_paused']: fails.append('会話の画面が開かない・時間が止まらない')
    if not (o['trust'][1] > o['trust'][0] and o['trust'][2] > o['trust'][1]): fails.append(f"信頼が上がらない {o['trust']}")
    if not o['refused']: fails.append('信頼が低いのに仲間になる')
    if o['joined'] != 'follow': fails.append('仲間にならない')
    if o['follow_dist'] > 8: fails.append(f"ついて来ない（{o['follow_dist']} m）")
    if o['resident'] != ['resident', 'gather']: fails.append('住民・仕事を頼めない')
    v = o['village_screen']
    if not (v['people'] >= 1 and v['gatherOn'] and v['pop'] == '2'): fails.append(f'集落の画面がおかしい {v}')
    if errors: fails.append('ページのエラー')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
