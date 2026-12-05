"""Dropbox 保存のブラウザ確認（開発用）。Dropbox API を Playwright の route で模擬する（実際の Dropbox には接続しない）。
使い方: npm run build && npx vite preview --port 4173 & python3 scripts/cloud_smoke.py http://localhost:4173/ /tmp/shots
確認すること：自動保存・手動保存・差分・バックアップ・再読み込みでの復元・オフライン時の未保存表示・競合の検出・ブラウザ内に地球を保存しないこと
"""
import sys, time, json
from playwright.sync_api import sync_playwright

url, out = sys.argv[1], sys.argv[2]
files = {}   # path_lower -> dict(data, rev, at, path)
log = []
state = {'n': 0, 'fail': False}
CORS = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Expose-Headers': 'Dropbox-API-Result'}

def meta(p, f):
    return {'.tag': 'file', 'name': p.split('/')[-1], 'path_display': f['path'], 'path_lower': p, 'rev': f['rev'], 'size': len(f['data']), 'server_modified': f['at']}

def handle(route):
    req = route.request
    if req.method == 'OPTIONS':
        return route.fulfill(status=204, headers=CORS)
    u = req.url
    if state['fail'] and 'content.dropboxapi.com' in u:
        return route.abort('internetdisconnected')
    def j(obj, status=200, extra=None):
        return route.fulfill(status=status, headers={**CORS, 'Content-Type': 'application/json', **(extra or {})}, body=json.dumps(obj))
    if u.endswith('/oauth2/token'):
        return j({'access_token': 'at-' + str(time.time()), 'expires_in': 14400, 'token_type': 'bearer'})
    if 'content.dropboxapi.com/2/files/upload' in u:
        arg = json.loads(req.headers['dropbox-api-arg'])
        p = arg['path'].lower(); mode = arg['mode']; ex = files.get(p)
        if (mode['.tag'] == 'add' and ex) or (mode['.tag'] == 'update' and (not ex or ex['rev'] != mode['update'])):
            return j({'error_summary': 'path/conflict/file/..'}, 409)
        state['n'] += 1
        files[p] = {'data': req.post_data_buffer or b'', 'rev': f"{state['n']:09x}", 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 7200)), 'path': arg['path']}
        log.append(('upload', arg['path']))
        return j(meta(p, files[p]))
    if 'content.dropboxapi.com/2/files/download' in u:
        p = json.loads(req.headers['dropbox-api-arg'])['path'].lower()
        f = files.get(p)
        if not f: return j({'error_summary': 'path/not_found/..'}, 409)
        return route.fulfill(status=200, headers={**CORS, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Result': json.dumps(meta(p, f))}, body=f['data'])
    body = json.loads(req.post_data or 'null')
    if u.endswith('/files/list_folder'):
        base = body['path'].lower().rstrip('/') + '/'
        seen = {}
        for p, f in files.items():
            if not p.startswith(base): continue
            rest = p[len(base):]; name = rest.split('/')[0]
            seen[name] = {'.tag': 'folder', 'name': name, 'path_lower': base + name, 'path_display': base + name} if '/' in rest else meta(p, f)
        if not seen: return j({'error_summary': 'path/not_found/..'}, 409)
        return j({'entries': list(seen.values()), 'cursor': 'c', 'has_more': False})
    if u.endswith('/files/get_metadata'):
        f = files.get(body['path'].lower())
        return j(meta(body['path'].lower(), f)) if f else j({'error_summary': 'path/not_found/'}, 409)
    if u.endswith('/files/delete_v2'):
        files.pop(body['path'].lower(), None); return j({'metadata': {}})
    if u.endswith('/users/get_space_usage'):
        return j({'used': sum(len(f['data']) for f in files.values()), 'allocation': {'.tag': 'individual', 'allocated': 2 * 1024 ** 3}})
    if u.endswith('/auth/token/revoke'):
        return j(None)
    return j({'error_summary': 'unknown'}, 400)

def chip(page): return page.inner_text('#saveChip')
def settle(page, timeout=60):
    t0 = time.time()
    while time.time() - t0 < timeout and '中' in chip(page).replace('接続中', ''): time.sleep(0.5)
    time.sleep(0.5)
def wait_chip(page, text, timeout=40):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if text in chip(page): return True
        time.sleep(0.5)
    return False

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx.add_init_script("localStorage.setItem('earthTerrarium.dropbox.appKey','testkey'); if(!localStorage.getItem('earthTerrarium.dropbox.auth')) localStorage.setItem('earthTerrarium.dropbox.auth', JSON.stringify({refreshToken:'rt', appKey:'testkey'}));")
    ctx.route('https://api.dropboxapi.com/**', handle)
    ctx.route('https://content.dropboxapi.com/**', handle)
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.on('console', lambda m: m.type == 'error' and errs.append(m.text))
    page.goto(url)
    page.wait_for_selector('.setup', timeout=20000)
    page.click('[data-preset="modern"]'); time.sleep(0.3); page.click('#go')
    page.wait_for_selector('.loading.hidden', state='attached', timeout=60000)
    print('1 生成直後:', chip(page))
    print('2 自動保存:', wait_chip(page, '保存済み'), chip(page), '| ファイル数', len(files))
    page.screenshot(path=f'{out}/cloud-1-autosaved.png')

    # 手動保存（変更なし → 送るチャンクは0）
    page.click('#tCloud'); time.sleep(2)
    page.screenshot(path=f'{out}/cloud-2-panel.png')
    n0 = len([l for l in log if '/chunks/' in l[1]])
    page.click('#cSave'); wait_chip(page, '保存済み'); time.sleep(1)
    n1 = len([l for l in log if '/chunks/' in l[1]])
    print('3 変更なしの手動保存で送ったチャンク:', n1 - n0, '|', page.inner_text('.cloud .save-state'))

    # バックアップ
    page.click('#cBackup'); time.sleep(1); settle(page)
    print('4 バックアップ:', [k for k in files if k.startswith('/backups/')])

    # オフライン → 未保存表示 → 復帰で自動保存
    page.click('#cClose')
    state['fail'] = True
    page.click('#tSave'); time.sleep(1); settle(page)
    print('5 通信失敗時:', chip(page))
    page.screenshot(path=f'{out}/cloud-3-offline.png')
    state['fail'] = False
    page.evaluate("window.dispatchEvent(new Event('online'))")
    print('6 復帰後:', wait_chip(page, '保存済み', 30), chip(page))

    # 競合：別の端末が先に保存したことにする
    head = next(k for k in files if k.endswith('/world.json'))
    f = files[head]; d = json.loads(f['data']); d['writer'] = {'deviceId': 'other', 'deviceLabel': 'iPad（テスト）', 'at': d['updatedAt']}
    d['latestSeq'] += 1
    state['n'] += 1; files[head] = {**f, 'data': json.dumps(d).encode(), 'rev': f"{state['n']:09x}"}
    page.click('#tSave'); time.sleep(1); settle(page)
    print('7 競合:', chip(page))
    page.click('#tCloud'); time.sleep(1.5)
    page.screenshot(path=f'{out}/cloud-4-conflict.png')
    print('   競合の選択肢:', page.is_visible('#cOverwrite'), page.is_visible('#cCopyWorld'), page.is_visible('#cReload'))
    page.click('#cCopyWorld'); time.sleep(1); settle(page)
    print('8 複製で解決:', chip(page), '| 地球の数', len({k.split('/')[2] for k in files if k.startswith('/earths/')}))

    # 再読み込み → Dropbox から復元。ブラウザ内に地球を保存していないこと
    page.reload(); time.sleep(3); settle(page); time.sleep(3)
    print('9 再読み込み後:', chip(page), '| 初期設定画面:', page.is_visible('.setup'))
    dbs = page.evaluate("indexedDB.databases ? indexedDB.databases().then(d => d.map(x => x.name)) : []")
    keys = page.evaluate("Object.keys(localStorage)")
    print('10 IndexedDB:', dbs, '| localStorage のキー:', keys)
    page.screenshot(path=f'{out}/cloud-5-reload.png')
    print('ページのエラー:', errs[-10:])
    b.close()
