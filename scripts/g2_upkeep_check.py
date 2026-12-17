"""G2-4：集落の維持の確認（iPhone 横画面・タッチ）。
・集落に住民3人（建築・料理・採集）。物置に資材と食材、焚き火
・住む所が足りない → 建築の係が物置の資材で寝床を建てる → 住む所が増える
・料理の係が焚き火をおこして料理を物置へ
・集落の画面：住む所・何日分・仕事の係（料理・建築）、会話の画面：仕事の腕前（★）と6つの仕事
使い方：npm run build → npx vite preview --port 4173 → python3 scripts/g2_upkeep_check.py [URL]"""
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
    out['setup'] = pg.evaluate(f"""() => {{ const g = {G}, P = g.player, put = (k, dx, dz) => {{ g.placeStructure(k, P.x + dx, P.z + dz, 0); return g.placed[g.placed.length - 1]; }};
      put('shelter', 0, 8); g.foundVillage('ひだまり村'); const box = put('storage', 3, 3); g.placeStructure('campfire', P.x - 3, P.z + 3, 0);
      box.items = [['leaves', 20], ['branch', 20], ['dry_grass', 6], ['dry_branch', 6], ['raw_meat', 3], ['berries', 4], ['walnut', 2], ['cooked_meat', 4]];
      const rs = [];
      for (let k = 0; rs.length < 3 && k < 60; k++) {{ g.people.ensureAround(P.x + k * 2000, P.z + (k % 3) * 2000); for (const q of g.people.living()) if (!rs.includes(q) && rs.length < 3) rs.push(q); }}
      const jobs = ['build', 'cook', 'gather'];
      rs.forEach((q, i) => {{ q.met = true; q.trust = 60; q.role = 'follow'; q.x = P.x + 2 + i; q.z = P.z + 1; q.kcal = 2400; g.command(q, 'resident', jobs[i]); }});
      window.__rs = rs.map(q => q.id); g.people.assignHomes();
      return {{ residents: rs.length, housing: g.people.housing() }}; }}""")
    pg.evaluate("() => window.__g1.pouch.show(() => {}, 'village')"); pg.wait_for_timeout(900)
    out['before'] = pg.evaluate("() => [...document.querySelectorAll('.vgStat')].map(e => e.textContent.trim())")
    pg.screenshot(path='shots/g2up-01-before.png')
    pg.evaluate('() => window.__g1.pouch.hide()'); pg.wait_for_timeout(500)
    pg.wait_for_timeout(40000)
    out['after'] = pg.evaluate(f"""() => {{ const g = {G}, box = g.placed.find(x => x.kind === 'storage');
      return {{ housing: g.people.housing(), beds: g.placed.filter(x => x.kind === 'bed').length, stored: box.items, fireLit: g.fires.some(f => f.lit) }}; }}""")
    pg.screenshot(path='shots/g2up-02-field.png')
    pg.evaluate("() => window.__g1.pouch.show(() => {}, 'village')"); pg.wait_for_timeout(900)
    out['screen'] = pg.evaluate("() => ({ stats: [...document.querySelectorAll('.vgStat')].map(e => e.textContent.trim()), jobs: [...document.querySelectorAll('.vgJobs div')].map(e => e.textContent.trim()) })")
    pg.screenshot(path='shots/g2up-03-village.png')
    pg.evaluate('() => window.__g1.pouch.hide()'); pg.wait_for_timeout(400)
    pg.evaluate(f"() => {{ const q = {G}.people.get(window.__rs[1]), P = {G}.player; q.x = P.x + 2; q.z = P.z; q.doing = 'idle'; q.tx = undefined; }}"); pg.wait_for_timeout(700)
    if pg.locator('#actions button[data-id="talk"]').count():
        pg.tap('#actions button[data-id="talk"]'); pg.wait_for_timeout(500)
        out['talk_jobs'] = pg.evaluate("() => [...document.querySelectorAll('#talk [data-job]')].map(b => b.textContent.trim())")
        pg.screenshot(path='shots/g2up-04-talk.png')
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    o = out; fails = []
    if o['setup']['housing']['unhoused'] < 1: fails.append('最初から住む所が足りている（確認にならない）')
    if o['after']['beds'] < 1 or o['after']['housing']['housed'] <= o['setup']['housing']['housed']: fails.append('建築の係が住む所を建てない')
    ids = [x[0] for x in o['after']['stored']]
    if not any(d in ids for d in ['forest_platter', 'berry_meat', 'walnut_meat']): fails.append('料理の係が料理を物置に入れない')
    if not any('住む所' in s for s in o['screen']['stats']): fails.append('集落の画面に住む所が出ない')
    if not any('料理' in j for j in o['screen']['jobs']) or not any('建築' in j for j in o['screen']['jobs']): fails.append('仕事の係に料理・建築が無い')
    if len(o.get('talk_jobs', [])) != 6 or '★' not in ''.join(o.get('talk_jobs', [])): fails.append('会話の画面の仕事（6つ・腕前の★）が出ない')
    if errors: fails.append('ページのエラー')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
