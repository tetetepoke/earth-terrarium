"""ブラウザでの動作確認（開発用）。vite preview を起動した状態で実行する。
使い方: python3 scripts/smoke.py http://localhost:4173/ /tmp/shots
"""
import sys, time, json
from playwright.sync_api import sync_playwright

url, out = sys.argv[1], sys.argv[2]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    for name, opts in [('iphone', dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)), ('desktop', dict(viewport={'width': 1280, 'height': 800}))]:
        ctx = b.new_context(**opts)
        page = ctx.new_page()
        logs = []
        page.on('console', lambda m: logs.append(f'{m.type}: {m.text}'))
        page.on('pageerror', lambda e: logs.append(f'PAGEERROR: {e}'))
        t0 = time.time()
        page.goto(url + '?dev')
        page.wait_for_selector('.setup', timeout=20000)
        page.screenshot(path=f'{out}/{name}-setup.png')
        page.click('[data-preset="modern"]'); time.sleep(0.3)
        page.click('#go')
        page.wait_for_selector('.loading.hidden', state='attached', timeout=60000)
        time.sleep(6)
        page.screenshot(path=f'{out}/{name}-globe.png')
        print(name, 'ready in', round(time.time() - t0, 1), 's', json.dumps(page.evaluate('window.__earthTerrarium.summary()')))
        # 回転させながら計測
        vw0 = opts['viewport']['width']; vh0 = opts['viewport']['height']
        page.mouse.move(vw0 / 2, vh0 / 2); page.mouse.down()
        for i in range(30): page.mouse.move(vw0 / 2 + i * 8, vh0 / 2 + i * 3); time.sleep(0.03)
        page.mouse.up(); time.sleep(1)
        print(name, 'globe stats', json.dumps(page.evaluate('window.__earthTerrarium.stats()')))
        # 地点を選ぶ
        vw = opts['viewport']['width']; vh = opts['viewport']['height']
        page.mouse.click(vw / 2, vh / 2)
        time.sleep(1)
        page.screenshot(path=f'{out}/{name}-point.png')
        # 地上へ（最も高い地点）
        page.click('#pClose')
        page.evaluate('window.__earthTerrarium.descendToHighest()'); time.sleep(6)
        page.screenshot(path=f'{out}/{name}-ground.png')
        print(name, 'ground stats', json.dumps(page.evaluate('window.__earthTerrarium.stats()')))
        # モード切替
        page.evaluate('document.querySelector("#tOverview").click()'); time.sleep(2.5)
        page.click('[data-mode="elevation"]'); time.sleep(4)
        page.screenshot(path=f'{out}/{name}-elevation.png')
        page.click('#tMenu'); page.click('#mPerf'); time.sleep(1)
        print(name, page.inner_text('#perf'))
        page.click('#tSave'); time.sleep(1.5)
        print(name, 'toast:', page.inner_text('#toast'))
        # 再読み込み（Dropbox 未接続ならブラウザ内に保存しないので、初期設定画面に戻るのが正しい。Dropbox の確認は cloud_smoke.py）
        page.reload(); time.sleep(6)
        page.screenshot(path=f'{out}/{name}-reload.png')
        print(name, 'after reload toast:', page.inner_text('#toast'), '| setup visible:', page.is_visible('.setup'))
        print('\n'.join(logs[-15:]))
        ctx.close()
    b.close()
