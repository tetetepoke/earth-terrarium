import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { buoyantThickness, H_BUOY, MAX_CRUST, type Plates } from '../src/sim/tectonics';
import { newRecord, encodeFields, restore, physicsHash } from '../src/sim/history';
import { tectonicsFields, tectonicsGlobal, TECTONICS_QUERY_VERSION } from '../src/query/tectonics-query';
import { createWorldQuery, WORLD_QUERY_VERSION } from '../src/query/world-query';

const params = (id: string, N = 16) => ({ ...presetById(id)!.params, gridResolution: N });
const meanCrust = (w: ReturnType<typeof generateWorld>) => { let a = 0, t = 0; for (let c = 0; c < w.grid.cellCount; c++) { a += w.area[c]; t += w.crustThickness[c] * w.area[c]; } return t / a; };

describe('Phase 2-8：地殻が厚くなり続ける問題の修正', () => {
  it('浮力を持つ地殻：堆積物ののった海洋地殻は沈み込み、大陸・島弧の地殻（15 km 以上）は沈み込まない（Cloos 1993）', () => {
    expect(buoyantThickness(9000, 0.2)).toBeLessThan(H_BUOY);    // 7 km の玄武岩＋2 km の堆積物
    expect(buoyantThickness(17000, 0)).toBeLessThan(H_BUOY);     // 玄武岩の海洋台地は沈み込む
    expect(buoyantThickness(30000, 0.9)).toBeGreaterThanOrEqual(H_BUOY);
    expect(buoyantThickness(18000, 0.5)).toBeGreaterThanOrEqual(H_BUOY); // 島弧の地殻
  });

  it('地質の速さで 3億年：全球平均の地殻の厚さが増え続けない（以前は 2億年で 11 → 16 km）、厚さは 95 km 以下（Phase 2-11：浮く珪長質の地殻は沈めないので、広がりきれない所は 75 km を超えうる。既知の問題）', () => {
    const w = generateWorld('crust', params('prebiotic')), sim = new Simulation(w);
    const t0 = meanCrust(w), path: number[] = [];
    for (let k = 0; k < 300; k++) { sim.stepGeo(1e6 * 31557600); if (k % 50 === 49) path.push(meanCrust(w)); }
    for (const t of path) { expect(t).toBeGreaterThan(t0 * 0.6); expect(t).toBeLessThan(t0 * 1.6); }
    for (let c = 0; c < w.grid.cellCount; c++) expect(w.crustThickness[c]).toBeLessThanOrEqual(95000);
    const b = sim.plates.budget;
    // マントルへ戻る流れ（沈み込みの侵食・剥離・衝突帯）が動いている
    expect(b.eroded).toBeGreaterThan(0); expect(b.collisionLoss + b.delaminated).toBeGreaterThan(0);
  }, 240000);

  it('地殻の体積の収支が合う（生成＋火山弧＋ホットスポット − マントルへ戻った量）、再編を含む', () => {
    const w = generateWorld('bud', params('modern')), pl = w.plates!;
    const v0 = pl.totalVolume();
    for (let k = 0; k < 120; k++) pl.step(1e6);
    const b = pl.budget;
    expect(Math.abs(pl.totalVolume() - v0 - (b.created + b.arc + b.hotspot - b.subducted)) / v0).toBeLessThan(1e-4); // 厚さは単精度で持つ
  }, 120000);

  it('火山弧の生産は刻みの長さによらない（沈み込んだ面積あたり）', () => {
    const arcPerMyr = (dt: number) => { const w = generateWorld('arcdt', params('modern')), pl = w.plates!; pl.reorganizeEnabled = false; for (let t = 0; t < 4e7; t += dt) pl.step(dt); return pl.budget.arc / 40; };
    const a = arcPerMyr(250000), b = arcPerMyr(1000000);
    expect(Math.max(a, b) / Math.min(a, b)).toBeLessThan(1.4);
  }, 120000);

  it('プレートの分裂：体積を保ち、2つのプレートが離れはじめ、出来事が記録され、保存→復元しても続きが同じ', () => {
    const w = generateWorld('split', params('modern')), pl = w.plates!;
    pl.step(1e6);
    const v0 = pl.totalVolume(), areas = pl.plateAreas();
    let big = 0; for (let p = 1; p < pl.count; p++) if (areas[p] > areas[big]) big = p;
    const P0 = pl.count;
    (pl as unknown as { split(p: number, q: number, f: number): void; grow(): number }).split(big, (pl as unknown as { grow(): number }).grow(), 1);
    expect(pl.count).toBe(P0 + 1);
    expect(Math.abs(pl.totalVolume() - v0) / v0).toBeLessThan(1e-9);
    expect(pl.events.some(e => e.kind === 'rift')).toBe(true);
    // 新しい境界は離れる向き
    pl.step(1e6);
    const f = tectonicsFields(w, pl);
    let ridges = 0; for (let c = 0; c < w.grid.cellCount; c++) if (f.boundary[c] === 1) ridges++;
    expect(ridges).toBeGreaterThan(0);
    const rec = newRecord(w); rec.simTime = w.simTime;
    const { world: w2 } = restore(rec, encodeFields(w));
    expect(w2.plates!.count).toBe(pl.count);
    for (let k = 0; k < 5; k++) { pl.step(1e6); w2.plates!.step(1e6); }
    expect(physicsHash(w2)).toBe(physicsHash(w));
  }, 120000);

  it('堆積物はプレートとともに動き、沈み込みで消える（地表の堆積物が数十 km にならない）', () => {
    const w = generateWorld('sed', params('prebiotic')), sim = new Simulation(w);
    for (let k = 0; k < 150; k++) sim.stepGeo(1e6 * 31557600);
    let mx = 0; for (let c = 0; c < w.grid.cellCount; c++) mx = Math.max(mx, w.sediment[c]);
    expect(mx).toBeLessThanOrEqual(MAX_CRUST);
    let a = 0, s = 0; for (let c = 0; c < w.grid.cellCount; c++) { a += w.area[c]; s += w.sediment[c] * w.area[c]; }
    expect(s / a).toBeLessThan(5000);
  }, 240000);

  it('描画・UI の窓口：プレートの速度・境界・沈み込み・還流・山脈の形成・地殻の厚さを返す', () => {
    const w = generateWorld('q', params('modern')), sim = new Simulation(w);
    for (let k = 0; k < 20; k++) sim.stepGeo(1e6 * 31557600);
    const pl: Plates = sim.plates, n = w.grid.cellCount;
    const f = tectonicsFields(w, pl), g = tectonicsGlobal(w, pl);
    expect(f.version).toBe(TECTONICS_QUERY_VERSION);
    expect(f.velocity.length).toBe(n * 3); expect(f.boundary.length).toBe(n);
    let sp = 0, conv = 0, sub = 0, rec = 0;
    for (let c = 0; c < n; c++) { sp = Math.max(sp, Math.hypot(f.velocity[c * 3], f.velocity[c * 3 + 1], f.velocity[c * 3 + 2])); if (f.boundary[c] === 2) conv++; if (f.convergentRole[c] === 1) sub++; rec += f.recycleRate[c]; }
    expect(sp).toBeGreaterThan(0.005); expect(sp).toBeLessThan(0.5); // m/年
    expect(conv).toBeGreaterThan(0); expect(sub).toBeGreaterThan(0); expect(rec).toBeGreaterThan(0);
    expect(g.plates.length).toBeGreaterThan(3);
    expect(g.meanCrustThickness).toBeGreaterThan(5000); expect(g.meanCrustThickness).toBeLessThan(40000);
    const q = createWorldQuery(sim).cell(100);
    expect(WORLD_QUERY_VERSION).toBeGreaterThanOrEqual(2);
    expect(q.geology.tectonics.crustThickness.value).toBe(w.crustThickness[100]);
    expect(typeof q.geology.tectonics.boundary.value).toBe('string');
  }, 120000);
});
