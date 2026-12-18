// G3-1：動物カタログと生息の判定のテスト（描画なし）。種類ごとのプログラムを書かず、データと気候だけで住む種が決まることを確かめる。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Game } from '../src/game/game';
import { CATALOG, ALL_SPECIES, realmAt, suitability, speciesById } from '../src/game/catalog';
import { regionFromBuffers, type EnvSnapshot } from '../src/game/world';

const env: EnvSnapshot = JSON.parse(readFileSync(new URL('../public/play/env-snapshot.json', import.meta.url), 'utf8'));
const buf = (f: string) => { const b = readFileSync(new URL(`../public/play/${f}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const H = buf('region-height.bin'), WR = buf('region-water-rock.bin');
const newGame = (seed = 1) => new Game(env, regionFromBuffers(env, H, WR), seed);
const atlas = JSON.parse(readFileSync('public/play/atlas/game-atlas.json', 'utf8'));

describe('動物カタログ（データ）', () => {
  it('図鑑の140種と素材制作室の種がそろい、IDは重複せず、すべて図鑑の対応表にある', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(170);
    for (let i = 1; i <= 140; i++) expect(CATALOG.some(a => a.id === `A${String(i).padStart(5, '0')}`), `A${i}`).toBe(true);
    expect(new Set(CATALOG.map(a => a.id)).size).toBe(CATALOG.length);
    expect(new Set(CATALOG.map(a => a.gid)).size).toBe(CATALOG.length);
    for (const a of CATALOG) {
      expect(atlas.entries[a.id], a.id).toBeDefined();
      expect(a.habitat.tempC[0]).toBeLessThan(a.habitat.tempC[1]);
      expect(a.habitat.precipMm[0]).toBeLessThan(a.habitat.precipMm[1]);
      expect(a.massKg).toBeGreaterThan(0);
      expect(a.habitat.realms.length).toBeGreaterThan(0);
    }
  });
  it('体の大きさから体力と取れる量を共通の式で決める（G1 の4種は調整した値のまま）', () => {
    expect(speciesById('deer')!.hp).toBe(60); expect(speciesById('deer')!.yields).toEqual({ raw_meat: 8, hide: 1, bone: 2 });
    const big = speciesById('elephant')!, small = speciesById('blueduiker')!, frog = speciesById('frog')!;
    expect(big.hp).toBeGreaterThan(small.hp * 5);
    expect(big.yields.raw_meat).toBeGreaterThan(small.yields.raw_meat);
    expect(frog.huntable).toBe(false); expect(frog.yields).toEqual({});
    for (const s of ALL_SPECIES) expect(s.yields.raw_meat ?? 0).toBeLessThanOrEqual(24);
  });
});

describe('どこに何が住むか', () => {
  it('生物地理区：緯度・経度から地球の区分を代理に使う', () => {
    expect(realmAt(5.76, 24.6)).toBe('AF');
    expect(realmAt(35.4, 133.3)).toBe('PA');   // 日本
    expect(realmAt(40, -100)).toBe('NA');
    expect(realmAt(-10, -60)).toBe('NT');
    expect(realmAt(-25, 135)).toBe('AU');
    expect(realmAt(20, 80)).toBe('IM');
    expect(realmAt(-19, 46.5)).toBe('MG');
  });
  it('この土地（アフリカ区・年17〜18 ℃・年2,260 mm）：G1 の4種・海・空・家畜はいない。森の種がいる', () => {
    const g = newGame(), ids = new Set(g.eco.local.map(s => s.id));
    for (const no of ['deer', 'rabbit', 'boar', 'lynx', 'whale', 'owl', 'cow', 'kangaroo', 'lion', 'zebra', 'giraffe', 'polarbear']) expect(ids.has(no), no).toBe(false);
    for (const yes of ['elephant', 'bushbuck', 'blueduiker', 'bushpig', 'leopard', 'porcupine', 'monkey', 'guineafowl']) expect(ids.has(yes), yes).toBe(true);
    for (const s of g.eco.local) expect(s.profile.move).toBe('walk');
    expect(g.eco.living().length).toBeGreaterThan(30);
  });
  it('気温は標高で下がる：低地向きの種（オカピ）は高い所では住めない', () => {
    const g = newGame(), okapi = speciesById('okapi')!;
    const c = g.eco.climateAt(g.player.x, g.player.z);
    expect(suitability(okapi.profile, { ...c, tempC: 23, elevM: 300 })).toBeGreaterThan(0);
    expect(suitability(okapi.profile, { ...c, tempC: 16, elevM: 1300 })).toBe(0);
    // 同じ地点で 1,000 m 高いと 6.5 ℃ 低い
    expect(c.tempC - (env.surfaceTemperatureC - 0.0065 * (g.region.heightAt(g.player.x, g.player.z) - env.elevation))).toBeCloseTo(0, 6);
  });
  it('同じ種でも別の土地の気候なら住む：日本（旧北区・年15 ℃・年1,700 mm）ではシカ・イノシシ・タヌキ', () => {
    const jp = { tempC: 15, precipMm: 1700, elevM: 200, realm: 'PA' as const, forest: 0.8 };
    for (const id of ['deer', 'boar', 'tanuki', 'fox']) expect(suitability(speciesById(id)!.profile, jp), id).toBeGreaterThan(0);
    for (const id of ['elephant', 'bushbuck', 'okapi']) expect(suitability(speciesById(id)!.profile, jp), id).toBe(0);
  });
  it('水辺の種（カバ・カワウソ・ワニ）は水場の近くにだけいる', () => {
    const g = newGame();
    for (const a of g.eco.living()) if (a.sp.water) expect(g.eco.nearWater(a.x, a.z, 260), a.sp.name).toBe(true);
  });
});

describe('数と捕食（共通の仕組み）', () => {
  it('肉食の種は、体重が見合う肉食でない種を食べる。食べられた分だけ減り、湧かない', () => {
    const g = newGame(3);
    const before = g.eco.living().length;
    let eaten = 0, born = 0;
    for (let d = 0; d < 30; d++) for (const e of g.eco.daily(g.now)) { if (e.type === 'predation') { eaten++; expect(speciesById(e.sp)!.diet).not.toBe('carnivore'); } if (e.type === 'born') born++; }
    expect(g.eco.living().length).toBe(before + born - eaten);
  });
  it('G3-1 より前のセーブ：この土地に住めない種の生きた個体は除き、この土地の種で置き直す（亡がらは残す）', () => {
    const g = newGame();
    const s = g.save() as unknown as { eco: { ver?: number; animals: { sp: string; state: string; x: number; z: number }[] } };
    delete s.eco.ver;
    s.eco.animals = [
      { ...s.eco.animals[0], sp: 'deer', state: 'graze' },
      { ...s.eco.animals[1], sp: 'rabbit', state: 'dead' },
    ];
    const h = newGame();
    expect(h.load(s as never)).toBe(true);
    h.step(0.1);
    expect(h.eco.living('deer').length).toBe(0);
    expect(h.eco.animals.some(a => a.sp.id === 'rabbit' && a.state === 'dead')).toBe(true);
    expect(h.eco.living().length).toBeGreaterThan(30);
  });
});

describe('植物カタログ（G3-2）', () => {
  it('この土地（アフリカ区の雨の多い高地）：イチジク・エンセーテ・ヤム・ヒユ・コーヒー。クルミ・ドングリ・クリ・バナナは育たない', async () => {
    const { plantSuitability, PLANT_CATALOG } = await import('../src/game/catalog');
    const g = newGame(), ids = new Set(g.region.localPlants.map(p => p.gid));
    for (const yes of ['broadleaf', 'berry', 'nettle', 'grass', 'fig', 'enset', 'yam', 'amaranth', 'coffee']) expect(ids.has(yes), yes).toBe(true);
    for (const no of ['walnut', 'oak', 'chestnut', 'hazel', 'banana', 'mango']) expect(ids.has(no), no).toBe(false);
    // 日本の気候ならクルミ・コナラ・クリ・ヤム（ヤマノイモ）
    const jp = { tempC: 15, precipMm: 1700, elevM: 200, realm: 'PA' as const, forest: 0.8 };
    const jpIds = PLANT_CATALOG.filter(p => plantSuitability(p, jp) > 0).map(p => p.gid);
    for (const yes of ['walnut', 'oak', 'chestnut', 'yam', 'berry']) expect(jpIds, yes).toContain(yes);
    expect(jpIds).not.toContain('fig');
  });
  it('置かれた植物の取れる物はカタログのとおり。採ると減り、日がたつと戻る（石は戻らない）', () => {
    const g = newGame();
    const nodes = g.region.nodesNear(g.player.x, g.player.z, 500);
    const yam = nodes.find(n => n.plant === 'yam')!, fig = nodes.find(n => n.plant === 'fig')!;
    expect(yam).toBeTruthy(); expect(fig).toBeTruthy();
    expect(Object.keys(yam.stock)).toEqual(['wild_yam']);
    expect(fig.stock.fig).toBe(8);
    g.player.x = fig.x + 0.5; g.player.z = fig.z; g.gather(fig);
    expect(g.inv.count('fig')).toBe(3); expect(fig.stock.fig).toBe(5);
    g.region.regrow(1); expect(fig.stock.fig).toBe(7);
  });
  it('野生のヤムは生では危なく、焼くと「焼いた野生のヤム」になって安全', async () => {
    const { ITEMS } = await import('../src/game/data');
    const { resolveDish, cookNutrition, methodById, INGREDIENTS } = await import('../src/game/cooking');
    expect(ITEMS.wild_yam.food!.rawRisk).toBeGreaterThan(0);
    expect(INGREDIENTS).toContain('wild_yam'); expect(INGREDIENTS).toContain('fig');
    expect(resolveDish(['wild_yam'], 'grill')).toEqual({ dish: 'roast_wild_yam', named: true });
    const n = cookNutrition(['wild_yam'], methodById('grill')!);
    expect(n.kcal).toBeGreaterThan(300); expect(n.vitC).toBeLessThan(ITEMS.wild_yam.food!.vitC);
    expect(ITEMS.roast_wild_yam.name).toBe('焼いた野生のヤム');
  });
  it('古いセーブ（G3-2 より前）の採った量は読まない（同じ場所に別の植物が生えるため）', () => {
    const g = newGame();
    const s = g.save() as unknown as { nodesVer?: number; stocks: Record<string, Record<string, number>> };
    const n = g.region.nodesNear(g.player.x, g.player.z, 50)[0];
    s.stocks = { [n.id]: { walnut: 1 } }; delete s.nodesVer;
    const h = newGame(); expect(h.load(s as never)).toBe(true);
    const m = h.region.nodesNear(h.player.x, h.player.z, 50).find(x => x.id === n.id)!;
    expect(m.stock.walnut).toBeUndefined();
  });
  it('図鑑：植物・食材はすべて対応表にある', async () => {
    const { zukanEntries } = await import('../src/game/zukan');
    const g = newGame();
    for (const e of zukanEntries(g.eco.local, g.region.localPlants)) expect(atlas.entries[e.atlasId], e.atlasId).toBeDefined();
  });
});

describe('2026-12-18 の調整', () => {
  it('小さな動物は1区画の上限を低くする（2 kg 未満は4頭、10 kg 未満は6頭）', async () => {
    const { cellCap } = await import('../src/game/ecology');
    expect(cellCap(speciesById('squirrel')!)).toBe(4);
    expect(cellCap(speciesById('blueduiker')!)).toBe(6);
    expect(cellCap(speciesById('bushbuck')!)).toBe(10);
    const g = newGame();
    expect(g.eco.living('squirrel').length).toBeLessThanOrEqual(4 * 9);
    expect(g.eco.living('blueduiker').length).toBeLessThanOrEqual(6 * 9);
  });
});
