# 食べ物図鑑（src/atlas/foods.json）を元表 atlas_foods.tsv から作る。使い方: python3 scripts/catalog/build_atlas_foods.py
# ID は行の順に CL-F0001〜（制作中の仮ID）。行の順は変えず、足すときは最後に足す
import json, os
H = os.path.dirname(os.path.abspath(__file__)); R = os.path.join(H, '..', '..')
rows = [l.rstrip('\n').split('\t') for l in open(os.path.join(H, 'atlas_foods.tsv'), encoding='utf-8') if l.strip() and l[0] != '#']
ids = {}
for i, r in enumerate(rows):
    assert len(r) == 9, r
    assert r[0] not in ids, r[0]
    ids[r[0]] = f'CL-F{i + 1:04d}'
animals = {a['id'] for a in json.load(open(os.path.join(R, 'src/game/catalog/animals.json'), encoding='utf-8'))['animals']}
rng = lambda s: [float(x) for x in s.split(',')]
out = []
for n, icon, cat, shape, c1, c2, cond, kcal, note in rows:
    k, _, v = cond.partition(':')
    if k == 'crop':
        t, p, e = v.split('/'); src = {'kind': 'crop', 'tempC': rng(t), 'precipMm': rng(p), 'elevMaxM': float(e)}
    elif k == 'sea':
        t, d = v.split('/'); src = {'kind': 'sea', 'tempC': rng(t), 'depthM': rng(d)}
    elif k == 'animal':
        assert v in animals, v; src = {'kind': 'animal', 'animal': v}
    elif k == 'made': src = {'kind': 'made', 'from': [ids[x] for x in v.split(',')]}
    else: src = {'kind': 'none'}
    out.append({'id': ids[n], 'name': n, 'icon': icon, 'cat': cat, 'shape': shape, 'colors': ['#' + c1, '#' + c2], 'source': src, 'kcal': float(kcal), 'note': note, 'est': True})
json.dump({'kind': 'earth-terrarium/atlas-foods', 'version': 1, 'foods': out}, open(os.path.join(R, 'src/atlas/foods.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'foods')
