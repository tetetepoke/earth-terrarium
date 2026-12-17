# 植物カタログ（src/game/catalog/plants.json）と植物の食材を元表から作り、図鑑の対応表に項目を入れる。
# 使い方: python3 scripts/catalog/build_plants.py
import json, os
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
def rows(name):
    for line in open(os.path.join(HERE, name), encoding='utf-8'):
        if line.strip() and not line.startswith('#'): yield line.rstrip('\n').split('\t')
plants = []
for v in rows('plants_table.tsv'):
    assert len(v) == 17, v[0]
    gid, pid, name, sci, form, tC, pMm, elev, realms, ab, colors, parts, label, icon, habitat, features, crop = v
    ps = []
    for p in parts.split(';'):
        f = p.split(':'); d = {'item': f[0], 'stock': float(f[1]), 'regrow': float(f[2]), 'take': int(f[3])}
        for x in f[4:]:
            if x.startswith('axe='): d['axe'] = int(x[4:])
            else: d[x] = True
        ps.append(d)
    c = [('#' + x) if x != '-' else None for x in colors.split(',')]
    plants.append({'gid': gid, 'id': pid, 'name': name, 'sci': sci, 'form': form,
        'habitat': {'tempC': [float(x) for x in tC.split(',')], 'precipMm': [float(x) for x in pMm.split(',')], 'elevMaxM': float(elev), 'realms': realms.split(','), 'text': habitat},
        'abundance': float(ab), 'colors': {'trunk': c[0], 'leaf': c[1], 'fruit': c[2]}, 'parts': ps, 'label': label, 'icon': icon, 'features': features, 'est': True,
        **({'crop': dict(zip(['seed', 'seedN', 'yieldN', 'days'], [crop.split(':')[0]] + [float(x) for x in crop.split(':')[1:]]))} if crop != '-' else {})})
foods = []
for v in rows('foods_table.tsv'):
    assert len(v) == 13, v[0]
    item, fid, name, icon, m, kcal, pr, fat, carb, vc, w, risk, note = v
    foods.append({'item': item, 'id': fid, 'name': name, 'icon': icon, 'massKg': float(m), 'food': {'kcal': float(kcal), 'protein': float(pr), 'fat': float(fat), 'carb': float(carb), 'vitC': float(vc), 'water': float(w)}, 'rawRisk': float(risk), 'note': note})
known = {'walnut', 'berries', 'fiber', 'dry_grass', 'dry_branch', 'branch', 'leaves', 'bark'} | {f['item'] for f in foods}
for p in plants:
    for x in p['parts']: assert x['item'] in known, (p['gid'], x['item'])
json.dump({'kind': 'earth-terrarium/catalog-plants', 'version': 1, 'note': '植物の性質と、植物から取れる食材（ゲーム用の数値）。元表 scripts/catalog/plants_table.tsv・foods_table.tsv から生成（docs/CATALOG_PLANTS.md）', 'plants': plants, 'foods': foods},
          open(os.path.join(ROOT, 'src/game/catalog/plants.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
ap = os.path.join(ROOT, 'public/play/atlas/game-atlas.json'); atlas = json.load(open(ap, encoding='utf-8'))
for p in plants:
    atlas['entries'].setdefault(p['id'], {'name': p['name'], 'kind': 'plant', 'model': None, 'status': 'placeholder', 'source': f"植物カタログ {p['id']}（GLB未入手。形 {p['form']} と色から仮モデル）"})
for f in foods:
    atlas['entries'].setdefault(f['id'], {'name': f['name'], 'kind': 'item', 'model': None, 'status': 'placeholder', 'source': f"植物の食材 {f['id']}（GLB未入手）"})
    atlas['entries'].setdefault(f['id'] + 'C', {'name': '焼いた' + f['name'], 'kind': 'item', 'model': None, 'status': 'placeholder', 'source': f"植物の食材 {f['id']} を焼いた物（GLB未入手）"})
json.dump(atlas, open(ap, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(len(plants), 'plants', len(foods), 'foods')
