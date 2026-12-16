"""G2-alpha.3：川の見た目と、川を泳いで渡れることの確認（iPhone 横画面・タッチ）。
・降り立った所の近くで、川を横切る線（東西か南北、泳ぐ所が 60〜160 m）を探す
・岸に立って川の方を向き、スティックを端まで倒し続ける → 向こう岸の乾いた陸まで泳いで渡れること（体力が残る）
・岸・川の中・向こう岸で撮影
使い方：npm run build → npx vite preview --port 4173 → python3 scripts/g2_river_check.py [URL]"""
import json, sys, os, time
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
os.makedirs('shots', exist_ok=True)
TOUCH = """([phase, x, y]) => { const c = document.querySelector('#stage canvas');
  const t = new Touch({ identifier: 7, target: c, clientX: x, clientY: y });
  c.dispatchEvent(new TouchEvent('touch' + phase, { touches: phase === 'end' ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true })); }"""
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    pg.tap('#startBtn'); pg.wait_for_timeout(1200)
    G = 'window.__g1.game'
    # 横切る線を探す
    out['crossing'] = pg.evaluate(f"""() => {{ const g = {G}, r = g.region, s = g.player;
      let best = null;
      for (let k = 0; k < 900 && !best; k++) {{
        const x = s.x + (k % 30 - 15) * 200, z = s.z + (Math.floor(k / 30) - 15) * 200;
        for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {{
          // 乾いた陸 → 泳ぐ所 → 乾いた陸 の並び
          let t = 0; while (t < 260 && r.depthAt(x + dx * t, z + dz * t) <= 0) t += 2;
          if (t < 20 || t >= 260) continue;
          const start = t - 12; let swim = 0, u = t;
          while (u < t + 400 && r.depthAt(x + dx * u, z + dz * u) > 0) {{ if (r.depthAt(x + dx * u, z + dz * u) > 1.1) swim += 2; u += 2; }}
          if (u >= t + 400 || swim < 60 || swim > 160) continue;
          if (r.slopeAt(x + dx * start, z + dz * start) > 0.3) continue;
          best = {{ x: x + dx * start, z: z + dz * start, dx, dz, swim, wet: u - t, far: {{ x: x + dx * (u + 6), z: z + dz * (u + 6) }} }};
          break;
        }}
      }}
      if (!best) return null;
      const P = g.player; P.x = best.x; P.z = best.z; P.y = r.heightAt(P.x, P.z);
      window.__g1.view.camYaw = Math.atan2(best.dx, best.dz); P.facing = window.__g1.view.camYaw;
      return best; }}""")
    if not out['crossing']:
        print(json.dumps({'out': out}, ensure_ascii=False)); print('FAIL: 横切る川が見つからない'); sys.exit(1)
    pg.wait_for_timeout(1500); pg.screenshot(path='shots/river-01-bank.png')
    pg.evaluate(TOUCH, ['start', 150, 280]); pg.evaluate(TOUCH, ['move', 150, 200])
    t0 = time.time(); swam = False; shot = False; hp_min = 100; sta_min = 100
    c = out['crossing']
    while time.time() - t0 < 420:
        s = pg.evaluate(f"() => {{ const g = {G}, P = g.player; return {{ x: P.x, z: P.z, swim: P.swimming, depth: g.region.depthAt(P.x, P.z), hp: g.body.hp ?? g.body.health, sta: g.body.stamina, now: g.now }}; }}")
        hp_min = min(hp_min, s['hp'] if s['hp'] is not None else 100); sta_min = min(sta_min, s['sta'])
        if s['swim']: swam = True
        if s['swim'] and not shot: pg.wait_for_timeout(2500); pg.screenshot(path='shots/river-02-swim.png'); shot = True
        prog = (s['x'] - c['x']) * c['dx'] + (s['z'] - c['z']) * c['dz']
        if swam and not s['swim'] and s['depth'] <= 0 and prog > c['wet']: break
        pg.wait_for_timeout(1000)
    pg.evaluate(TOUCH, ['end', 150, 200])
    out['real_s'] = round(time.time() - t0)
    out['swam'] = swam; out['hp_min'] = round(hp_min, 1); out['stamina_min'] = round(sta_min, 1)
    out['end'] = pg.evaluate(f"() => {{ const g = {G}, P = g.player; return {{ depth: g.region.depthAt(P.x, P.z), swim: P.swimming, alive: g.body.alive }}; }}")
    pg.wait_for_timeout(1500); pg.screenshot(path='shots/river-03-far.png')
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    fails = []
    if not swam: fails.append('泳がなかった')
    if not (out['end']['alive'] and out['end']['depth'] <= 0 and not out['end']['swim']): fails.append('向こう岸に着けない')
    if out['hp_min'] < 60: fails.append(f"渡る途中で体力が大きく減る（{out['hp_min']}）")
    if errors: fails.append('ページのエラー')
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
