# G2-9 群れ・ナワバリ・空腹の肉食の動物の画面確認（横 844×390・縦 390×844）
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'])
    for name, vp in [('land', (844, 390)), ('port', (390, 844))]:
        ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=2, has_touch=True, is_mobile=True)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://localhost:4173/play.html'); pg.evaluate('localStorage.clear()'); pg.reload()
        pg.wait_for_function('window.__g1', timeout=90000); pg.tap('#startBtn'); pg.wait_for_timeout(600)
        r = pg.evaluate("""()=>{const g=window.__g1.game,P=g.player,e=g.eco;
          const pigs=e.living('bushpig'); const groups=new Map(); for(const a of pigs) groups.set(a.gid,(groups.get(a.gid)||0)+1);
          // ブッシュピッグの群れのナワバリに入る
          const h=[...e.groups.values()].find(x=>x.sp==='bushpig'); const m=e.animals.filter(a=>a.gid===h.id);
          P.x=h.x-3; P.z=h.z-3; P.y=g.region.heightAt(P.x,P.z); window.__g1.view.camYaw=Math.atan2(h.x-P.x,h.z-P.z)+Math.PI;
          for(const a of m){a.x=h.x+(Math.random()-0.5)*8; a.z=h.z+(Math.random()-0.5)*8;}
          return {pigs:pigs.length, groupSizes:[...groups.values()], herdR:h.r}}""")
        print(name, r)
        pg.wait_for_timeout(2500); pg.screenshot(path=f'shots/terr_{name}_1warn.png')
        pg.wait_for_timeout(5000); pg.screenshot(path=f'shots/terr_{name}_2charge.png')
        print(name, pg.evaluate("()=>window.__g1.game.log.slice(-4)"), 'hp', pg.evaluate("()=>Math.round(window.__g1.game.body.hp)"))
        print(name, 'errors', errs)
        ctx.close()
    b.close()
