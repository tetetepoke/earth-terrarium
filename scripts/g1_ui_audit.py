"""Phase G1：全画面の共通デザイン・操作性の点検（iPhone 横画面 844×390・タッチ）。
各画面を開いて撮影し、(1) 押せるボタンの大きさ（44×44 pt 未満を数える）(2) 開いている間のゲーム時間の停止
(3) 画面ごとの見出し・閉じるボタン・背景の色の統一 (4) フィールドのフレームの時間 を調べる。
使い方：npm run build → npx vite preview --port 4173 → python3 scripts/g1_ui_audit.py [URL]"""
import json, sys, os
from playwright.sync_api import sync_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4173/play.html'
MIN = 44
os.makedirs('shots', exist_ok=True)
SCREENS = ['pouch', 'cook', 'craft', 'equip', 'build', 'zukan']
MEASURE = """(min) => {
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  const els = [...document.querySelectorAll('button, [role=button], .cell, .slot, select, input')].filter(vis)
    .filter(e => !e.closest('[hidden]') && getComputedStyle(e).pointerEvents !== 'none');
  const small = els.map(e => { const r = e.getBoundingClientRect();
    return { id: e.id, cls: e.className && String(e.className).slice(0, 30), t: (e.textContent || '').trim().slice(0, 14), w: Math.round(r.width), h: Math.round(r.height),
             p: (e.closest('[id]') || {}).id }; })
    .filter(x => x.w < min || x.h < min);
  const panel = document.querySelector('.phScr:not([hidden])') || document.querySelector('[id^=scr]:not([hidden])');
  const cs = panel ? getComputedStyle(panel) : null;
  const title = panel ? panel.querySelector('h2,h3,.phTitle') : null;
  const fonts = [...new Set(els.map(e => getComputedStyle(e).fontSize))];
  return { total: els.length, small, panel: panel && panel.id, bg: cs && cs.backgroundColor, radius: cs && cs.borderRadius,
           title: title && { tag: title.tagName, size: getComputedStyle(title).fontSize, text: title.textContent.trim().slice(0, 20) },
           close: !!(panel && panel.querySelector('.phClose')), fonts };
}"""
out, errors = {}, []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.evaluate('localStorage.clear()'); pg.reload(); pg.wait_for_function('window.__g1', timeout=60000)
    out['start'] = pg.evaluate(MEASURE, MIN); pg.screenshot(path='shots/ui-00-start.png')
    pg.tap('#startBtn'); pg.wait_for_timeout(2500)
    # 持ち物を少し持たせる（どの画面にも中身が出るように）
    pg.evaluate("""() => { const g = window.__g1.game; for (const [k, n] of [['stone',3],['chert',2],['flake',1],['fiber',6],['cord',3],['branch',4],['berry',5],['walnut',4],['meat',2],['hide',3],['bark',3],['grass',6]]) { try { g.inv.add(k, n); } catch (e) {} } }""")
    pg.wait_for_timeout(500)
    out['field'] = pg.evaluate(MEASURE, MIN); pg.screenshot(path='shots/ui-01-field.png')
    # 左半分（歩くスティック）をなぞり始める所が、文字や帯にふさがれていないか（G2-alpha.3 で時刻の文字がふさいでいたのを修正）
    out['left_blocked'] = pg.evaluate("""() => { const bad = [];
      for (let y = 120; y <= innerHeight - 90; y += 20) for (let x = 100; x <= innerWidth * 0.45; x += 30) {
        const e = document.elementFromPoint(x, y); if (!e) continue;
        if (!e.closest('#stage') && !e.closest('button') && !e.closest('#stick')) bad.push([x, y, e.id || e.className]); }
      return bad.slice(0, 8); }""")
    # フレームの時間（ソフトウェア描画なので参考値）
    out['frame_ms'] = pg.evaluate("""() => new Promise(res => { const ts = []; let n = 0; const f = t => { ts.push(t); if (++n < 61) requestAnimationFrame(f); else { const d = ts.slice(1).map((x, i) => x - ts[i]).sort((a, b) => a - b); res({ median: +d[30].toFixed(1), p90: +d[54].toFixed(1) }); } }; requestAnimationFrame(f); })""")
    pg.tap('#bagBtn'); pg.wait_for_timeout(600)
    for i, s in enumerate(SCREENS):
        pg.tap(f'#phRail [data-scr="{s}"]'); pg.wait_for_timeout(1400)
        t0 = pg.evaluate("() => window.__g1.game.now")
        pg.wait_for_timeout(1500)
        t1 = pg.evaluate("() => window.__g1.game.now")
        m = pg.evaluate(MEASURE, MIN); m['paused'] = (t0 == t1); m['t'] = [t0, t1]
        out[s] = m
        pg.screenshot(path=f'shots/ui-{i + 2:02d}-{s}.png')
    print(json.dumps({'out': out, 'errors': errors}, ensure_ascii=False, indent=1))
    fails = []
    if errors: fails.append('ページのエラー')
    for s in SCREENS:
        if not out[s]['paused']: fails.append(f'{s}：時間が止まらない')
        if out[s]['small']: fails.append(f"{s}：{MIN}pt 未満のボタン {len(out[s]['small'])} 個")
    if out['left_blocked']: fails.append(f"左半分の歩く所がふさがれている {out['left_blocked']}")
    if out['field']['small']: fails.append(f"フィールド：{MIN}pt 未満のボタン {len(out['field']['small'])} 個")
    print('FAIL: ' + ' / '.join(fails) if fails else 'OK')
    b.close()
    sys.exit(1 if fails else 0)
