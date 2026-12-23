# 動物カタログ（src/game/catalog/animals.json）を元表 animals_table.tsv から作る。
# 使い方: python3 scripts/catalog/build_animals.py
import json, os
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
cols = 'id gid name sci cls move body massKg heightM walk run tC pMm elevMax biomes realms guild temper alertM attack group perKm2 birthsY tame water color habitat'.split()
out = []
for line in open(os.path.join(HERE, 'animals_table.tsv'), encoding='utf-8'):
    if not line.strip() or line.startswith('#'): continue
    v = line.rstrip('\n').split('\t')
    assert len(v) == len(cols), (v[0], len(v))
    r = dict(zip(cols, v))
    num = lambda k: float(r[k])
    pair = lambda k: [float(x) for x in r[k].split(',')]
    out.append({
        'id': r['id'], 'gid': r['gid'], 'name': r['name'], 'sci': r['sci'], 'class': r['cls'], 'move': r['move'], 'body': r['body'],
        'massKg': num('massKg'), 'heightM': num('heightM'), 'walk': num('walk'), 'run': num('run'),
        'habitat': {'tempC': pair('tC'), 'precipMm': pair('pMm'), 'elevMaxM': num('elevMax'), 'biomes': r['biomes'].split(','), 'realms': r['realms'].split(','), 'water': int(r['water']), 'text': r['habitat']},
        'diet': r['guild'], 'temperament': r['temper'], 'alertM': num('alertM'), 'attack': num('attack'),
        'group': [int(x) for x in r['group'].split(',')], 'perKm2': num('perKm2'), 'birthsPerYear': num('birthsY'), 'tame': num('tame'),
        'color': ['#' + c for c in r['color'].split(',')], 'est': True,
    })
# G1 で調整した4種の手ごたえ（体力・取れる量）はそのまま残す（docs/GAMEPLAY_G1.md）。ほかの種は体重から共通の式で決める
LEGACY = {'deer': (60, {'raw_meat': 8, 'hide': 1, 'bone': 2}), 'rabbit': (10, {'raw_meat': 2, 'hide': 1}),
          'boar': (90, {'raw_meat': 10, 'hide': 1, 'bone': 2}), 'lynx': (45, {'raw_meat': 3, 'hide': 1, 'bone': 1})}
for a in out:
    if a['gid'] in LEGACY: a['hp'], a['yields'] = LEGACY[a['gid']]
ids = [a['id'] for a in out]; gids = [a['gid'] for a in out]
assert len(set(ids)) == len(ids) and len(set(gids)) == len(gids)
json.dump({'kind': 'earth-terrarium/catalog-animals', 'version': 1,
           'note': '動物の性質（ゲーム用の数値）。元表 scripts/catalog/animals_table.tsv から生成。値は代表値の概数（est）。出典と決め方は docs/CATALOG_ANIMALS.md',
           'animals': out}, open(os.path.join(ROOT, 'src/game/catalog/animals.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'species')

# 図鑑の対応表（public/play/atlas/game-atlas.json）に、カタログの全種の項目を入れる（GLB が無い種は仮モデル）。
# 素材制作室で作った GLB（submissions/CL-xxx）をゲームに入れた種は MODELS に書く
MODELS = {
    'CL-A008': ('models/CL-A008_HoneyBadger.glb', 'earth-terrarium-assets submissions/CL-A008（バッチ制作・正式番号は未採番）'),
    'CL-A028': ('models/CL-A028_Gorilla.glb', 'earth-terrarium-assets submissions/CL-A028（バッチ制作・正式番号は未採番）'),
    # バッチ14（2026-12-17）：この土地の在来種として制作
    'CL-A031': ('models/CL-A031_Bushbuck.glb', 'earth-terrarium-assets submissions/CL-A031（バッチ14・正式番号は未採番）'),
    'CL-A032': ('models/CL-A032_Bushpig.glb', 'earth-terrarium-assets submissions/CL-A032（バッチ14・正式番号は未採番）'),
    'CL-A033': ('models/CL-A033_BlueDuiker.glb', 'earth-terrarium-assets submissions/CL-A033（バッチ14・正式番号は未採番）'),
    'CL-A034': ('models/CL-A034_Guineafowl.glb', 'earth-terrarium-assets submissions/CL-A034（バッチ14・正式番号は未採番）'),
    'CL-A035': ('models/CL-A035_Leopard.glb', 'earth-terrarium-assets submissions/CL-A035（バッチ14・正式番号は未採番）'),
}
# 統合版（2026-12-24）：制作室のほかの種も、取り込み済みの GLB（models/CL-Axxx_名前.glb）があれば自動でつなぐ
import glob, re
for f in sorted(glob.glob(os.path.join(ROOT, 'public/play/atlas/models/CL-A*.glb'))):
    cid = re.match(r'(CL-A\d+)_', os.path.basename(f)).group(1)
    MODELS.setdefault(cid, ('models/' + os.path.basename(f), f'earth-terrarium-assets submissions/{cid}（正式番号は未採番）'))
ap = os.path.join(ROOT, 'public/play/atlas/game-atlas.json')
atlas = json.load(open(ap, encoding='utf-8'))
for a in out:
    e = atlas['entries'].get(a['id'])
    if a['id'] in MODELS:
        m, src = MODELS[a['id']]
        atlas['entries'][a['id']] = {'name': a['name'], 'kind': 'animal', 'model': m, 'status': 'candidate', 'source': src}
    elif e is None:
        atlas['entries'][a['id']] = {'name': a['name'], 'kind': 'animal', 'model': None, 'status': 'placeholder', 'source': f"図鑑 {a['id']}（GLB未入手。動物カタログの体のつくりと色から仮モデル）"}
json.dump(atlas, open(ap, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('atlas entries', len(atlas['entries']))
