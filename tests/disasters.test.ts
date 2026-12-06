import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { encodeFields, newRecord, physicsHash, restore } from '../src/sim/history';
import { resourceIndex, resourceField, RESOURCE_KEYS } from '../src/sim/resources';
import { createEnvironmentAPI } from '../src/sim/api';
import { ROCK } from '../src/sim/tectonics';
import { DAY, YEAR } from '../src/sim/constants';

const modern = { ...presetById('modern')!.params, gridResolution: 32 };
const meanT = (w: ReturnType<typeof generateWorld>) => { let s = 0, a = 0; for (let c = 0; c < w.grid.cellCount; c++) { s += w.surfaceTemperature[c] * w.area[c]; a += w.area[c]; } return s / a; };

describe('鉱物・資源（有望度）', () => {
  it('すべてのセルで 0〜1、マグマの惑星では 0、化石燃料は生命が必要（未計算）', () => {
    const w = generateWorld('res', modern);
    new Simulation(w);
    const f = resourceField(w);
    for (const v of f) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
    const m = generateWorld('res', { ...presetById('molten')!.params, gridResolution: 16 });
    for (let c = 0; c < m.grid.cellCount; c += 97) for (const k of RESOURCE_KEYS) expect(resourceIndex(m, c)[k]).toBe(0);
    const s = createEnvironmentAPI(w).sample(0, 0);
    expect(s.fossilFuels.value).toBeNull(); expect(s.fossilFuels.phase).toContain('Phase 2');
  });
  it('条件がそろうと有望度が上がる：火山弧の高い山は銅、乾いた土地の湖と塩辛い海は塩', () => {
    const w = generateWorld('res2', modern);
    const land = Array.from({ length: w.grid.cellCount }, (_, c) => c).find(c => w.waterDepth[c] <= 0)!;
    const sea = Array.from({ length: w.grid.cellCount }, (_, c) => c).find(c => w.waterDepth[c] > 0)!;
    w.rockType[land] = ROCK.ARC; w.volcanism[land] = 0.8; w.surfaceHeight[land] = (w.seaLevel ?? 0) + 2500;
    expect(resourceIndex(w, land).copper).toBeGreaterThan(0.9);
    w.lake[land] = 2000; w.precipMean[land] = 100 / YEAR;
    expect(resourceIndex(w, land).evaporite).toBeGreaterThan(0.9);
    w.salinity[sea] = 40;
    expect(resourceIndex(w, sea).evaporite).toBeCloseTo(0.6, 6);
  });
});

describe('災害', () => {
  const w = generateWorld('dis', modern);
  const sim = new Simulation(w);
  const counts: Record<string, number> = {};
  let maxMw = 0, minMw = 99;
  const audit: number[] = [];
  while (w.simTime < 20) { audit.push(sim.step(10 * DAY)); for (const e of sim.disasters.drainEvents()) { counts[e.kind] = (counts[e.kind] ?? 0) + 1; if (e.kind === 'earthquake') { maxMw = Math.max(maxMw, e.magnitude!); minMw = Math.min(minMw, e.magnitude!); } } }
  it('地震：プレート境界のモーメント率と釣り合う頻度（M6.5 以上が年に数回〜100回）、規模は M7〜9.5', () => {
    const st = sim.disasters.stats();
    expect(st.momentRate).toBeGreaterThan(1e20);
    expect(st.rateM65).toBeGreaterThan(2); expect(st.rateM65).toBeLessThan(150);
    expect(counts.earthquake).toBeGreaterThan(5);
    expect(minMw).toBeGreaterThanOrEqual(7); expect(maxMw).toBeLessThanOrEqual(9.5);
  });
  it('災害が起きてもエネルギー収支の誤差は 1e-4 未満', () => {
    expect(Math.max(...audit)).toBeLessThan(1e-4);
  });
  it('津波：海岸の高さは震源から遠いほど低く（Abe 1981）、M9 なら近くの海岸で数 m 以上', () => {
    const ocean = Array.from({ length: w.grid.cellCount }, (_, c) => c).filter(c => w.waterDepth[c] > 0);
    // 海岸に近い海のセル
    const src = ocean.find(c => { for (let q = 0; q < 4; q++) if (w.waterDepth[w.grid.neighbors[c * 4 + q]] <= 0) return true; return false; })!;
    const H = sim.disasters.tsunami(src, 9.0, 'テスト');
    expect(H).toBeGreaterThan(3);
    const f = w.disasterField;
    let near = 0, far = 0, nN = 0, nF = 0;
    for (let c = 0; c < w.grid.cellCount; c++) if (f[c * 4] > 0) {
      const d = Math.acos(Math.min(1, w.grid.center[c * 3] * w.grid.center[src * 3] + w.grid.center[c * 3 + 1] * w.grid.center[src * 3 + 1] + w.grid.center[c * 3 + 2] * w.grid.center[src * 3 + 2]));
      if (d < 0.3) { near += f[c * 4]; nN++; } else if (d > 1) { far += f[c * 4]; nF++; }
    }
    if (nN && nF) expect(near / nN).toBeGreaterThan(far / nF);
  });
  it('大きな噴火のエアロゾルで全球が冷える（τ_a = 1 で1年後に同じ条件より低い）', () => {
    const a = generateWorld('cool', modern), b = generateWorld('cool', modern);
    const sa = new Simulation(a), sb = new Simulation(b);
    while (a.simTime < 2) { sa.step(10 * DAY); sb.step(10 * DAY); }
    a.disasterState[0] = 1; // 大噴火の直後
    while (a.simTime < 3) { sa.step(10 * DAY); sb.step(10 * DAY); }
    expect(meanT(a)).toBeLessThan(meanT(b) - 0.2);
    expect(a.disasterState[0]).toBeLessThan(0.5); // 時定数1年で減る
  });
  it('天体の衝突：陸ではクレーターを掘って周りに積み、地殻の体積は変わらない', () => {
    const v = generateWorld('imp', modern), s = new Simulation(v), pl = v.plates!;
    const land = Array.from({ length: v.grid.cellCount }, (_, c) => c).find(c => v.waterDepth[c] <= 0 && v.crustThickness[c] > 20000)!;
    const v0 = pl.totalVolume();
    s.disasters.impact(land, 8, true);
    const e = s.disasters.drainEvents().find(x => x.kind === 'impact')!;
    expect((e.detail as { craterKm: number }).craterKm).toBeGreaterThan(80);
    expect(Math.abs(pl.totalVolume() - v0) / v0).toBeLessThan(1e-9);
  });
  it('保存して復元しても、同じ地震・噴火が起きて続きが同じ（乱数は種と刻みの番号から）', () => {
    const a = generateWorld('det', { ...modern, gridResolution: 16 });
    const sa = new Simulation(a);
    while (a.simTime < 1) sa.step(10 * DAY);
    const rec = newRecord(a); rec.simTime = a.simTime;
    const { world: b } = restore(JSON.parse(JSON.stringify(rec)), encodeFields(a));
    const sb = new Simulation(b);
    sa.disasters.drainEvents();
    for (let i = 0; i < 30; i++) { sa.step(10 * DAY); sb.step(10 * DAY); }
    expect(physicsHash(b)).toBe(physicsHash(a));
    const ea = sa.disasters.drainEvents().map(e => `${e.kind}${e.magnitude}`), eb = sb.disasters.drainEvents().map(e => `${e.kind}${e.magnitude}`);
    expect(eb).toEqual(ea);
  });
});
