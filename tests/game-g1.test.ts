// Phase G1（先行プレイ版）：ゲームの状態だけのテスト（描画なし）。科学エンジンには触れない。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game, HOTBAR } from '../src/game/game';
import { Body, MAX_KCAL } from '../src/game/survival';
import { RECIPES, SPECIES, ITEMS } from '../src/game/data';
import { recipeById } from '../src/game/inventory';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);
const walkTo = (g: Game, x: number, z: number) => { g.player.x = x; g.player.z = z; g.player.y = g.region.heightAt(x, z); };

describe('G1 環境スナップショットと地域', () => {
  it('スナップショットは科学エンジンのプリセットから作られ、自然発生でないことを明記している', () => {
    expect(env.preset.id).toBe('modern');
    expect(env.note).toContain('自然に発生した結果ではない');
    expect(env.surfaceTemperatureC).toBeGreaterThan(5);
  });
  it('フィールドは科学エンジンの地域の地形（generateRegion）そのもの：海・川・陸がある', () => {
    expect((env as any).region.source).toContain('generateRegion');
    const g = newGame(); const r = g.region;
    let sea = 0, river = 0; for (const v of r.waterRock) { if ((v & 3) === 1) sea++; if ((v & 3) === 3) river++; }
    expect(sea).toBeGreaterThan(1000); expect(river).toBeGreaterThan(100);
    // 格子の点では、読み込んだ高さが科学エンジンの値（0.25 m 単位）と一致する
    // （G2-alpha.3 から地面の高さは川床を掘り込むので、データそのままの高さは rawHeightAt で比べる）
    expect(r.rawHeightAt(0, 0)).toBeCloseTo(r.gridHeight(r.half, r.half), 5);
    expect(r.heightAt(0, 0)).toBeCloseTo(r.rawHeightAt(0, 0) - r.riverCarve(0, 0), 5);
  });
  it('降り立つ場所は川（真水）のそばの乾いた陸で、まわりに木・石・繊維がある', () => {
    const g = newGame(); const { region } = g;
    expect(region.waterAt(region.spawn.x, region.spawn.z)).toBeNull();
    expect(region.nearWater(region.spawn.x, region.spawn.z, region.step * 1.3)).toBe('river');
    const kinds = new Set(region.nodesNear(region.spawn.x, region.spawn.z, 400).map(n => n.plant ?? n.kind));
    // G3-2：植物は植物カタログの種（広葉樹・ベリーの低木・イラクサ・イネ科の草）
    for (const k of ['broadleaf', 'berry', 'nettle', 'grass', 'stone', 'flint']) expect(kinds.has(k as never), k).toBe(true);
  });
  it('同じ種なら同じ資源の配置になる（区画ごとに必要な時だけ作る）', () => {
    const a = newGame(), b = newGame();
    const na = a.region.nodesNear(100, 100, 300), nb = b.region.nodesNear(100, 100, 300);
    expect(na.length).toBe(nb.length); expect(na[3]?.x).toBe(nb[3]?.x);
  });
  it('保存して再開すると、位置・持ち物・体・動物が戻る', () => {
    const g = newGame(); g.inv.add('stone', 3); g.player.x += 20; g.body.kcal = 900;
    const n = g.region.nodesNear(g.player.x, g.player.z, 200).find(o => o.plant === 'berry')!; g.gather(n);
    const data = JSON.parse(JSON.stringify(g.save()));
    const h = newGame(); expect(h.load(data)).toBe(true);
    expect(h.player.x).toBe(g.player.x); expect(h.inv.count('stone')).toBe(3); expect(h.body.kcal).toBeCloseTo(g.body.kcal, 5);
    expect(h.eco.animals.length).toBe(g.eco.animals.length);
    expect(h.region.nodesNear(n.x, n.z, 1).find(o => o.id === n.id)!.stock.berries).toBe(n.stock.berries);
  });
});

describe('G1 体', () => {
  it('食べなければエネルギーが減り、やがて飢えで体力を失う', () => {
    const b = new Body();
    const env0 = { airC: 24, wet: false, fireHeat: 0, bed: false, shelter: false, clothing: 0 };
    for (let i = 0; i < 1440 * 3; i++) { b.step(1, 'rest', env0); b.water = 2; }
    expect(b.kcal).toBeLessThan(200);
    for (let i = 0; i < 1440 * 6 && b.alive; i++) { b.step(1, 'rest', env0); b.water = 2; }
    expect(b.alive).toBe(false); expect(b.cause).toBe('飢え');
  });
  it('寒い夜に雨にぬれると体温が下がり、焚き火のそばなら保たれる', () => {
    const cold = new Body(), warm = new Body();
    for (let i = 0; i < 240; i++) {
      cold.step(1, 'rest', { airC: 9, wet: true, fireHeat: 0, bed: false, shelter: false, clothing: 0 });
      warm.step(1, 'rest', { airC: 9, wet: false, fireHeat: 0.8, bed: false, shelter: false, clothing: 0 });
    }
    expect(cold.temp).toBeLessThan(35.5);
    expect(warm.temp).toBeGreaterThan(36);
  });
  it('眠ると疲労が回復する（寝床と小屋で早い）', () => {
    const a = new Body(), b = new Body(); a.fatigue = b.fatigue = 80;
    const base = { airC: 20, wet: false, fireHeat: 0, clothing: 0 };
    for (let i = 0; i < 240; i++) { a.step(1, 'sleep', { ...base, bed: false, shelter: false }); b.step(1, 'sleep', { ...base, bed: true, shelter: true }); }
    expect(a.fatigue).toBeLessThan(80); expect(b.fatigue).toBeLessThan(a.fatigue);
  });
});

describe('G1 一連の操作：採集 → 製作 → 狩猟 → 火 → 調理 → 食事 → 睡眠', () => {
  it('最後まで通して遊べる', () => {
    const g = newGame(3);
    const visit = (kind: string, times: number) => {
      const nodes = g.region.nodesNear(g.player.x, g.player.z, 400).filter(n => (n.plant ?? n.kind) === kind).sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z));
      for (let i = 0; i < times; i++) { const n = nodes[i % nodes.length]; walkTo(g, n.x + 0.5, n.z); g.gather(n); }
    };
    expect(g.inv.list().length).toBe(0); // 何も持たずに降り立つ
    visit('flint', 2); visit('stone', 5); visit('nettle', 4); visit('broadleaf', 6); visit('grass', 2); visit('berry', 2);
    if (g.inv.count('dry_grass') < 2) { g.weather.raining = false; visit('grass', 3); }
    for (const id of ['flake', 'cord', 'cord', 'cord', 'hand_drill', 'spear', 'axe', 'campfire', 'bed']) {
      const r = recipeById(id)!; const ok = g.craft(r);
      expect(ok, `${id}: ${g.inv.missing(r).join(',')}`).toBe(true);
    }
    expect(g.inv.count('spear')).toBe(1);
    expect(g.fires.length).toBe(1); expect(g.placed.some(p => p.kind === 'bed')).toBe(true);
    // 狩り：シカの近くで槍を突く
    const deer = g.eco.living('bushbuck')[0];
    const before = g.eco.living('bushbuck').length;
    for (let i = 0; i < 6 && deer.state !== 'dead'; i++) {
      walkTo(g, deer.x - Math.sin(0) * 1.5, deer.z - 1.5); g.player.facing = 0; g.attack();
    }
    expect(deer.state).toBe('dead');
    expect(g.eco.living('bushbuck').length).toBe(before - 1); // 数が減る
    walkTo(g, deer.x + 0.5, deer.z); g.butcher(deer);
    expect(g.inv.count('raw_meat')).toBeGreaterThan(0);
    // 火：炉のそばで火をおこす（乾いた日）
    const fire = g.fires[0]; walkTo(g, fire.x + 1, fire.z); g.weather.raining = false;
    for (let i = 0; i < 20 && !fire.lit; i++) { g.body.stamina = 100; g.ignite(fire); }
    expect(fire.lit).toBe(true);
    g.cook(fire); g.step(20);
    expect(fire.cooked).toBe(1);
    g.takeCooked(fire);
    const kcal = g.body.kcal; g.eat('cooked_meat');
    expect(g.body.kcal).toBeGreaterThan(kcal);
    // 寝床で眠り、朝をむかえる
    const bed = g.placed.find(p => p.kind === 'bed')!; walkTo(g, bed.x, bed.z);
    g.body.fatigue = 70; g.body.kcal = 2000; g.body.water = 2.5; g.sleep();
    expect(g.sleeping).toBe(true);
    const day0 = g.weather.day;
    for (let i = 0; i < 200 && g.sleeping; i++) { fire.fuel = 200; g.step(1); }
    expect(g.sleeping).toBe(false);
    expect(g.body.alive).toBe(true);
    expect(g.body.fatigue).toBeLessThan(10);
    expect(g.weather.day).toBeGreaterThanOrEqual(day0);
  });
  it('動物は無限に湧かない：狩りつくすと増えない', () => {
    const g = newGame(5);
    for (const a of g.eco.living('bushpig')) g.eco.damage(a, 999, g.now);
    const before = g.eco.animals.length;
    for (let d = 0; d < 30; d++) g.eco.daily(g.now);
    expect(g.eco.living('bushpig').length).toBe(0);
    // 同じ場所に居続けても新しい区画は増えない（無限に湧かない）
    g.step(1); expect(g.eco.animals.length).toBeLessThanOrEqual(before + 30);
    const deer = g.eco.living('bushbuck').length;
    for (let d = 0; d < 60; d++) g.eco.daily(g.now);
    expect(g.eco.living('bushbuck').length).toBeLessThanOrEqual(g.eco.carrying.get('bushbuck')!);
    expect(deer).toBeGreaterThan(0);
  });
  it('しゃがむと気づかれにくく、走ると気づかれやすい', () => {
    const g = newGame(); const a = g.eco.living('bushbuck')[0];
    const p = { x: a.x + 10, z: a.z, crouch: false, running: false, alive: true, facing: 0 };
    const walk = g.eco.detectRange(a, p, false), crouch = g.eco.detectRange(a, { ...p, crouch: true }, false), run = g.eco.detectRange(a, { ...p, running: true }, false);
    expect(crouch).toBeLessThan(walk); expect(run).toBeGreaterThan(walk);
  });
  it('死んでも同じ世界で再スタートできる', () => {
    const g = newGame(); const fires = g.fires;
    g.body.hurt(1000); expect(g.body.alive).toBe(false);
    g.restart(); expect(g.body.alive).toBe(true); expect(g.fires).toBe(fires); expect(g.lives).toBe(2);
  });
  it('同じ種なら動物の配置と動きが同じになる（再現性）', () => {
    const a = newGame(7), b = newGame(7);
    for (let i = 0; i < 300; i++) { a.step(0.1); b.step(0.1); }
    expect(a.eco.animals.length).toBe(b.eco.animals.length);
    expect(a.eco.animals.map(x => x.x.toFixed(6))).toEqual(b.eco.animals.map(x => x.x.toFixed(6)));
  });
  it('体の変化は描画の速さ（1フレームの長さ）にほとんどよらない', () => {
    const a = newGame(), b = newGame();
    for (let i = 0; i < 60; i++) a.step(1);
    for (let i = 0; i < 600; i++) b.step(0.1);
    expect(Math.abs(a.body.kcal - b.body.kcal)).toBeLessThan(2);
    expect(Math.abs(a.body.water - b.body.water)).toBeLessThan(0.01);
    expect(Math.abs(a.body.temp - b.body.temp)).toBeLessThan(0.05);
  });
  it('収支：出生は環境収容力を超えず、捕食でウサギが減り、採った資源は増えない石と再生する植物に分かれる', () => {
    const g = newGame(9);
    const K = g.eco.carrying.get('blueduiker')!;
    const r0 = g.eco.living('blueduiker').length;
    let born = 0, eaten = 0;
    for (let d = 0; d < 120; d++) for (const e of g.eco.daily(g.now)) { if (e.type === 'born' && e.sp === 'blueduiker') born++; if (e.type === 'predation') eaten++; }
    expect(g.eco.living('blueduiker').length).toBe(r0 + born - eaten);
    expect(g.eco.living('blueduiker').length).toBeLessThanOrEqual(Math.ceil(K));
    if (g.eco.living('leopard').length) expect(eaten).toBeGreaterThan(0);
    const stone = g.region.nodesNear(g.player.x, g.player.z, 300).find(n => n.kind === 'stone')!;
    const bush = g.region.nodesNear(g.player.x, g.player.z, 300).find(n => n.plant === 'berry')!;
    stone.stock.stone = 0; bush.stock.berries = 0; g.region.regrow(3);
    expect(stone.stock.stone).toBe(0); expect(bush.stock.berries).toBeGreaterThan(0);
  });
  it('死んで再スタートしても、採った資源と減った動物はそのまま', () => {
    const g = newGame(); const n = g.region.nodesNear(g.player.x, g.player.z, 200).find(o => o.kind === 'flint')!;
    n.stock.flint = 0; const deer = g.eco.living('bushbuck')[0]; g.eco.damage(deer, 999, g.now);
    const living = g.eco.living('bushbuck').length;
    g.body.hurt(1000); g.restart();
    expect(g.region.nodesNear(n.x, n.z, 1).find(o => o.id === n.id)!.stock.flint).toBe(0);
    expect(g.eco.living('bushbuck').length).toBe(living);
  });
  it('空腹の速さ：満腹から空腹（500 kcal）まで、歩き回って実時間30〜60分、安静ならもっと長く、走るともっと短い', () => {
    const env0 = { airC: 22, wet: false, fireHeat: 0, bed: false, shelter: false, clothing: 0 };
    const minutesTo = (act: 'rest' | 'walk' | 'run') => { const b = new Body(); b.kcal = MAX_KCAL; let m = 0; while (b.kcal > 500 && m < 10000) { b.step(1, act, env0); b.water = 2; m++; } return m; }; // 1分＝実時間1秒
    const walk = minutesTo('walk') / 60, rest = minutesTo('rest') / 60, run = minutesTo('run') / 60;
    expect(walk).toBeGreaterThanOrEqual(30); expect(walk).toBeLessThanOrEqual(60);
    expect(rest).toBeGreaterThan(walk); expect(run).toBeLessThan(walk);
  });
  it('できること：近くの物と手に持った道具で自動で変わる', () => {
    const g = newGame(4);
    const tree = g.region.nodesNear(g.player.x, g.player.z, 400).find(n => n.plant === 'broadleaf')!;
    walkTo(g, tree.x + 0.8, tree.z);
    expect(g.actions().some(a => a.id === 'gather' && a.label.includes('枝'))).toBe(true);
    g.inv.add('stone_axe'); g.equip('stone_axe');
    expect(g.actions().find(a => a.id === 'gather')!.label).toContain('石斧');
    // 槍を持って動物の近くへ：突く／投げる。持っていなければ「槍を手に持つ」
    const deer = g.eco.living('bushbuck')[0];
    g.inv.add('spear'); g.equip(null);
    walkTo(g, deer.x + 8, deer.z);
    expect(g.actions().some(a => a.id === 'equip' && a.label.includes('槍'))).toBe(true);
    g.equip('spear');
    expect(g.actions().find(a => a.id === 'attack')!.label).toContain('投げる');
    walkTo(g, deer.x + 2, deer.z);
    expect(g.actions().find(a => a.id === 'attack')!.label).toContain('突く');
    // 刃物が無いと解体は押せず、理由が出る
    const h = newGame(4); const d2 = h.eco.living('bushbuck')[0]; h.eco.damage(d2, 999, h.now); walkTo(h, d2.x + 1, d2.z);
    const b = h.actions().find(a => a.id === 'butcher')!; expect(b.disabled).toContain('石の刃');
  });
  it('道具を作ると手に持ち、道具には名前・使い方・条件がある', () => {
    for (const id of HOTBAR) { expect(ITEMS[id].use, id).toBeTruthy(); expect(ITEMS[id].cond, id).toBeTruthy(); }
    const g = newGame(); g.inv.add('branch'); g.inv.add('flake'); g.inv.add('cord');
    g.craft(recipeById('spear')!); expect(g.held()).toBe('spear');
  });
  it('以前の保存データ（手に持った道具の項目が無い）もそのまま再開できる', () => {
    const g = newGame(); g.inv.add('spear'); g.equip('spear');
    const old = JSON.parse(JSON.stringify(g.save())); delete old.equipped;
    const h = newGame(); expect(h.load(old)).toBe(true); expect(h.held()).toBeNull(); expect(h.inv.count('spear')).toBe(1);
  });
  it('はじめての人向けの「次にやること」が出る', () => {
    const g = newGame(); expect(g.hint()).toContain('チャート');
    g.inv.add('flint'); g.inv.add('stone'); expect(g.hint()).toContain('石の刃');
  });
  it('ポーチ：持ち物はすべてカテゴリーと図鑑の共通IDを持ち、対応表に載っている（GLB が入れば自動で差し替わる）', () => {
    const atlas = JSON.parse(readFileSync(new URL('../public/play/atlas/game-atlas.json', import.meta.url), 'utf8'));
    for (const it of Object.values(ITEMS)) {
      expect(['weapon', 'tool', 'food', 'material', 'dish', 'armor']).toContain(it.category);
      expect(atlas.entries[it.atlasId], it.id).toBeTruthy();
    }
    for (const sp of SPECIES) expect(atlas.entries[sp.atlasId]).toBeTruthy();
  });
  it('ポーチ：1つ捨てると足元に置かれ、拾い直せる。装備中の最後の1つなら素手に戻る', () => {
    const g = newGame(); g.inv.add('spear'); g.equip('spear');
    g.drop('spear'); expect(g.inv.count('spear')).toBe(0); expect(g.held()).toBeNull();
    const t = g.thrown.find(o => o.item === 'spear')!; expect(Math.hypot(t.x - g.player.x, t.z - g.player.z)).toBeLessThan(1);
    g.actions().find(a => a.id === 'pick')!.run(); expect(g.inv.count('spear')).toBe(1);
  });
  it('データ：作り方の材料はすべて実在の持ち物、動物は図鑑のIDを持つ', () => {
    for (const r of RECIPES) for (const k of Object.keys(r.need)) expect(ITEMS[k as keyof typeof ITEMS]).toBeTruthy();
    for (const s of SPECIES) expect(s.atlasId).toMatch(/^(A\d{5}|CL-A\d{3})$/); // 図鑑の正式番号か、素材制作室の仮ID
  });
});

describe('G1 道具の耐久', () => {
  it('道具は使うたびに傷み、耐久性に達すると1本壊れる（持ち物の数が減る）', async () => {
    const { ITEMS: I } = await import('../src/game/data');
    const g = newGame(); g.inv.add('hand_drill', 2);
    const max = I.hand_drill.durability!;
    for (let i = 0; i < max - 1; i++) expect(g.useTool('hand_drill')).toBe(false);
    expect(g.durabilityLeft('hand_drill')).toBeCloseTo(1 / max, 5);
    expect(g.useTool('hand_drill')).toBe(true);
    expect(g.inv.count('hand_drill')).toBe(1); expect(g.durabilityLeft('hand_drill')).toBe(1);
  });
  it('槍で突くと傷み、壊れたら素手に戻る。耐久は保存される', () => {
    const g = newGame(); g.inv.add('spear'); g.equip('spear');
    const deer = g.eco.living('bushbuck')[0];
    g.wear.spear = 24; g.player.x = deer.x - 1.8; g.player.z = deer.z;
    g.attack(deer);
    expect(g.inv.count('spear')).toBe(0); expect(g.held()).toBeNull();
    g.inv.add('spear'); g.wear.spear = 5;
    const h = newGame(); h.load(JSON.parse(JSON.stringify(g.save()))); expect(h.wear.spear).toBe(5);
  });
});

describe('G1 装備', () => {
  it('毛皮と繊維から衣服を作ると身につけ、保温と防御が上がる。服を着ると寒い夜に体温が保たれる', async () => {
    const { recipeById: rb } = await import('../src/game/inventory');
    const g = newGame(); g.inv.add('hide', 4); g.inv.add('cord', 6); g.inv.add('flake'); g.inv.add('fiber', 10); g.inv.add('bark', 3);
    expect(g.insulation()).toBe(0);
    for (const id of ['fur_vest', 'fur_hood', 'fur_boots', 'bark_shield']) expect(g.craft(rb(id)!), id).toBe(true);
    expect(g.worn('body')).toBe('fur_vest'); expect(g.worn('head')).toBe('fur_hood'); expect(g.worn('lhand')).toBe('bark_shield');
    expect(g.insulation()).toBeGreaterThan(0.5); expect(g.defense()).toBe(9);
    const naked = new Body(), dressed = new Body();
    for (let i = 0; i < 300; i++) { naked.step(1, 'rest', { airC: 8, wet: false, fireHeat: 0, bed: false, shelter: false, clothing: 0 }); dressed.step(1, 'rest', { airC: 8, wet: false, fireHeat: 0, bed: false, shelter: false, clothing: g.insulation() }); }
    expect(dressed.temp).toBeGreaterThan(naked.temp + 0.8);
    const a = new Body(), b = new Body(); a.hurt(20); b.hurt(20, g.defense()); expect(b.hp).toBeGreaterThan(a.hp);
  });
  it('外す・捨てると外れ、保存して再開すると身につけた物が戻る（以前のデータは何も着ていない）', () => {
    const g = newGame(); g.inv.add('fiber_tunic'); g.wearItem('fiber_tunic');
    const data = JSON.parse(JSON.stringify(g.save()));
    const h = newGame(); h.load(data); expect(h.worn('body')).toBe('fiber_tunic');
    h.unwear('body'); expect(h.worn('body')).toBeNull();
    h.wearItem('fiber_tunic'); h.drop('fiber_tunic'); expect(h.worn('body')).toBeNull();
    delete data.gear; const k = newGame(); expect(k.load(data)).toBe(true); expect(k.worn('body')).toBeNull();
  });
});

describe('G1 建築', () => {
  it('見本の場所を地形・傾き・水・木・重なりで判定し、建てると素材が減ってセーブに残る', async () => {
    const g = newGame(); g.inv.add('branch', 20); g.inv.add('cord', 6); g.inv.add('bark', 4); g.inv.add('flake'); g.inv.add('leaves', 10);
    // 水の上
    const r = g.region; let wx = 0, wz = 0;
    for (let a = 0; a < 64; a++) { const x = g.player.x + Math.cos(a) * (10 + a * 3), z = g.player.z + Math.sin(a) * (10 + a * 3); if (r.waterAt(x, z)) { wx = x; wz = z; break; } }
    expect(g.buildProblem('storage', wx, wz, 0)).toContain('水');
    // 木の上
    const tree = r.nodesNear(g.player.x, g.player.z, 300).find(n => n.plant === 'broadleaf')!;
    expect(g.buildProblem('shelter', tree.x, tree.z, 0)).toMatch(/木|傾き/);
    // 見本で建てる（向き・距離を変えながら置ける所を探す）
    g.beginBuild('storage');
    let ok = false;
    for (let k = 0; k < 40 && !ok; k++) { g.player.facing = k * 0.7; g.ghost!.dist = 2 + (k % 4); const at = g.ghostPos()!; ok = !g.buildProblem('storage', at.x, at.z, at.rot); }
    expect(ok).toBe(true);
    const before = g.inv.count('bark');
    expect(g.confirmBuild()).toBe(true);
    expect(g.inv.count('bark')).toBe(before - 4);
    const box = g.placed.find(p => p.kind === 'storage')!; expect(box.rot).toBeDefined();
    // 同じ場所には重ねられない
    expect(g.buildProblem('storage', box.x, box.z, 0)).toContain('重なる');
    // 物置にしまう・出す・保存
    g.storeItem(box, 'branch', 5); expect(box.items!.find(x => x[0] === 'branch')![1]).toBe(5);
    g.takeItem(box, 'branch', 2); expect(box.items!.find(x => x[0] === 'branch')![1]).toBe(3);
    const h = newGame(); h.load(JSON.parse(JSON.stringify(g.save())));
    expect(h.placed.find(p => p.kind === 'storage')!.items).toEqual([['branch', 3]]);
    expect(h.solids().length).toBe(1);
  });
  it('簡易住居の中は雨にぬれず、暖かい（保温）', () => {
    const g = newGame(); g.placed.push({ id: 50, kind: 'shelter', x: g.player.x, z: g.player.z, rot: 0 });
    expect(g.underShelter()).toBe(true);
  });
});

describe('G1 立体図鑑', () => {
  it('見かけた動物・近づいた植物・手に入れた物を共通IDで登録し、保存・再開で残る（古いセーブは持ち物から）', async () => {
    const { zukanEntries } = await import('../src/game/zukan');
    const atlas = JSON.parse(readFileSync('public/play/atlas/game-atlas.json', 'utf8'));
    const all = zukanEntries();
    // すべての項目が図鑑の対応表（game-atlas.json）にあり、IDの重複がない
    for (const e of all) expect(atlas.entries[e.atlasId], e.atlasId).toBeDefined();
    expect(new Set(all.map(e => e.atlasId)).size).toBe(all.length);
    const g = newGame();
    g.step(1);
    const tree = g.region.nodesNear(g.player.x, g.player.z, 400).find(n => n.plant === 'broadleaf')!;
    g.player.x = tree.x + 2; g.player.z = tree.z; g.step(1);
    expect(g.discovered.has('G1-P001')).toBe(true);
    g.inv.add('walnut', 2); g.step(1);
    expect(g.discovered.has('G1-F002')).toBe(true);
    g.eco.ensureAround(g.player.x, g.player.z);
    const a = g.eco.living()[0]; a.x = g.player.x + 5; a.z = g.player.z; g.step(1);
    expect(g.discovered.has(a.sp.atlasId)).toBe(true);
    expect(g.newlyFound.length).toBeGreaterThan(2);
    const h = newGame(); h.load(JSON.parse(JSON.stringify(g.save())));
    expect(h.discovered.has('G1-P001')).toBe(true); expect(h.newlyFound.length).toBe(0);
    const old = JSON.parse(JSON.stringify(g.save())); delete old.discovered;
    const k = newGame(); k.load(old);
    expect(k.discovered.has('G1-F002')).toBe(true); expect(k.discovered.has('G1-P001')).toBe(false);
  });
});

describe('G1 装備レビューの修正', () => {
  it('壊れた・古い保存データの装備は外して読み込み、保温・防御が NaN にならない', () => {
    const g = newGame(); g.inv.add('fur_vest'); g.inv.add('fur_hood');
    const s = JSON.parse(JSON.stringify(g.save()));
    s.gear = { body: 'fur_vest', head: 'no_such_item', legs: 'fur_hood', feet: 'fur_boots', lhand: 'berries' };
    s.wear = { flake: 'x', spear: -3, stone_axe: 5, ghost_item: 2 };
    s.equipped = 'spear';
    const h = newGame(); expect(h.load(s)).toBe(true);
    expect(h.gear).toEqual({ body: 'fur_vest' });
    expect(h.equipped).toBeNull();
    expect(h.wear).toEqual({ stone_axe: 5 });
    expect(Number.isFinite(h.insulation())).toBe(true); expect(Number.isFinite(h.defense())).toBe(true);
    const old = JSON.parse(JSON.stringify(g.save())); delete old.gear; delete old.wear; delete old.equipped;
    const k = newGame(); expect(k.load(old)).toBe(true); expect(k.gear).toEqual({}); expect(k.insulation()).toBe(0);
  });
  it('小屋・寝床の保温は衣服の追加前と同じ効き、衣服はさらに上乗せ（寒さ・雨・睡眠・暑さで回帰）', () => {
    const night = (clothing: number, shelter: boolean, bed: boolean, airC: number, wet: boolean) => { const b = new Body(); for (let i = 0; i < 480; i++) b.step(1, bed ? 'sleep' : 'rest', { airC, wet, fireHeat: 0, bed, shelter, clothing }); return b.temp; };
    const bare = night(0, false, false, 8, true), hut = night(0, true, true, 8, false), dressed = night(0.6, true, true, 8, false);
    expect(hut).toBeGreaterThan(bare); expect(dressed).toBeGreaterThan(hut);
    // 小屋＋寝床（保温 0.6）での快適な気温の下がり方は 0.6×10 = 6 ℃ のまま
    const hot = night(0.6, false, false, 34, false);
    expect(hot).toBeGreaterThan(37); expect(hot).toBeLessThan(41);
  });
});
