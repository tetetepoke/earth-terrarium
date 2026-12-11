import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { RHO_SED, COLLISION_LOSS } from '../src/sim/tectonics';
import { RES, RES_COUNT, EL } from '../src/sim/elements';
import { newRecord, encodeFields } from '../src/sim/history';
import { tectonicsFields, LANDFORM, TECTONICS_QUERY_VERSION } from '../src/query/tectonics-query';
import { parseEraArchive, ERA_ARCHIVE_KIND } from '../src/storage/era-archive';
import { fromFileJSON, toFileJSON } from '../src/storage/save-store';

const params = (id: string, N = 16) => ({ ...presetById(id)!.params, gridResolution: N });
const COLS = RES_COUNT + 1;
const YR = 31557600;

/** 大陸性の成分の質量：結晶質は ρc、堆積物は RHO_SED（堆積物は大陸性の成分 0.9 として数える） */
function contMass(sim: Simulation) {
  const P = sim.plates as unknown as { n: number; count: number; owned: Uint8Array; thick: Float32Array; cont: Float32Array; sed: Float32Array }, w = sim.world;
  const n = P.n, ρc = w.params.continentalCrustDensity;
  let m = 0;
  for (let i = 0; i < P.count * n; i++) if (P.owned[i]) { const th = P.thick[i], sd = Math.min(P.sed[i], th); m += w.area[i % n] * (Math.max(0, P.cont[i] * th - 0.9 * sd) * ρc + 0.9 * sd * RHO_SED); }
  return m;
}

describe('Phase 2-11：大陸地殻の収支・衝突・剥離・堆積物', () => {
  it('原因別の記録で大陸性の成分の質量の増減が説明でき（10% 以内）、衝突でその場では失わない', () => {
    const w = generateWorld('crust211', params('prebiotic')), sim = new Simulation(w);
    for (let k = 0; k < 20; k++) sim.stepGeo(1e6 * YR); // 立ち上がり
    const m0 = contMass(sim), L0 = { ...sim.plates.budget.crust! };
    for (let k = 0; k < 60; k++) sim.stepGeo(1e6 * YR);
    const L = sim.plates.budget.crust!, d = (k: keyof typeof L) => L[k] - L0[k];
    const ledger = d('arcM') - d('subductedM') - d('forearcM') - d('collisionM') - d('delamOrogenM') - d('delamOtherM');
    const flux = d('arcM') + d('subductedM') + d('forearcM') + d('delamOrogenM') + d('delamOtherM');
    expect(Math.abs(contMass(sim) - m0 - ledger) / flux).toBeLessThan(0.1);
    expect(COLLISION_LOSS).toBe(0);
    expect(d('collisionM')).toBe(0);
    expect(d('erodedM')).toBeGreaterThan(0);
    expect(Math.abs(d('erodedM') - d('depositedM')) / d('erodedM')).toBeLessThan(1e-9);
    // 近づく境界でない所の浮く地殻の重なりは失わずに移す
    expect(L.transferredV).toBeGreaterThan(0);
  }, 240000);

  it('海に出た岩くずの多くは大陸縁（三角州・大陸棚・斜面）にたまる', () => {
    const w = generateWorld('margin211', params('prebiotic')), sim = new Simulation(w);
    for (let k = 0; k < 40; k++) sim.stepGeo(1e6 * YR);
    const e = sim.erosion;
    expect(e.toMargin + e.toDeep).toBeGreaterThan(0);
    expect(e.toMargin / (e.toMargin + e.toDeep)).toBeGreaterThan(0.6);
  }, 240000);
});

describe('Phase 2-11：窒素・炭素の長期循環', () => {
  it('大気の N₂ の増減は、元素の貯蔵領域の大気の窒素の増減と一致する（窒素はつくられず、消えない）', () => {
    const w = generateWorld('n211', params('prebiotic')), sim = new Simulation(w);
    sim.stepGeo(1e6 * YR);
    const nMol = () => ((w.params.atmosphereComposition as Record<string, number>).N2 ?? 0) * w.params.dryAtmosphereMass / w.derived.meanMolarMass;
    const a0 = w.elements[EL.N * COLS + RES.ATMOSPHERE], n0 = nMol(), tot0 = w.elements[EL.N * COLS + RES_COUNT];
    for (let k = 0; k < 30; k++) sim.stepGeo(1e6 * YR);
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, n2: -1e14 }, 1); // 窒素固定
    const dLedger = (w.elements[EL.N * COLS + RES.ATMOSPHERE] - a0) / 0.0280134, dChem = nMol() - n0;
    expect(Math.abs(dLedger - dChem) / Math.max(1e10, Math.abs(dChem))).toBeLessThan(1e-3);
    expect(w.elements[EL.N * COLS + RES_COUNT]).toBe(tot0);
    let sum = 0; for (let r = 0; r < RES_COUNT; r++) sum += w.elements[EL.N * COLS + r];
    expect(Math.abs(sum - tot0) / tot0).toBeLessThan(1e-9);
    // 沈み込みで火山弧から戻る・マントルへ入る流れが動いている
    expect(sim.minerals.ncFlux.nMantle).toBeGreaterThan(0);
  }, 240000);

  it('初期の大気の CO は OH との反応で CO₂ になる（CO の量は減り、炭素は CO₂ として残る）', () => {
    const w = generateWorld('co211', params('early-ocean')), sim = new Simulation(w);
    const co = () => (w.params.atmosphereComposition as Record<string, number>).CO ?? 0;
    const c0 = co();
    expect(c0).toBeGreaterThan(1e-3);
    for (let k = 0; k < 3; k++) sim.stepGeo(1e6 * YR);
    expect(co()).toBeLessThan(c0 * 0.01);
    expect(sim.chemistry.photo.coOx).toBeGreaterThanOrEqual(0);
  }, 240000);

  it('埋没した有機物の元素は海（炭素・窒素）または生命（リン）から堆積物へ移る', () => {
    const w = generateWorld('bury211', params('prebiotic', 8)), sim = new Simulation(w);
    sim.stepGeo(1e6 * YR);
    const tot = [EL.C, EL.N, EL.P].map(e => w.elements[e * COLS + RES_COUNT]);
    const pOcean = w.elements[EL.P * COLS + RES.OCEAN];
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury: [1e12, 1.8e12, 2e11, 5e11, 1e10, 5e9, 0] }, 1);
    // 炭素・窒素は元素の台帳の海に生物の分も含めて数えているので、海 → 堆積物（台帳の総量は同じ）
    [EL.C, EL.N].forEach((e, k) => expect(w.elements[e * COLS + RES_COUNT]).toBe(tot[k]));
    // S11.3：リンは取り込んだときに台帳から出ている（生命エンジンが持つ）ので、埋没は生命 → 堆積物（台帳の総量が埋没の分だけ増え、海のリンは減らない）
    expect(Math.abs(w.elements[EL.P * COLS + RES_COUNT] - tot[2] - 1e10 * 0.030974)).toBeLessThan(1e-3 * 1e10 * 0.030974); // 総量（約 10²¹ kg）の丸めの範囲で
    expect(w.elements[EL.P * COLS + RES.OCEAN]).toBe(pOcean);
  }, 120000);
});

describe('Phase 2-11：地形の分類と時代アーカイブ', () => {
  it('地形の分類は地質の計算から決まり、陸と海の主な地形が現れる', () => {
    const w = generateWorld('lf211', params('modern')), sim = new Simulation(w);
    for (let k = 0; k < 5; k++) sim.stepGeo(1e6 * YR);
    const f = tectonicsFields(w, sim.plates);
    expect(f.version).toBe(TECTONICS_QUERY_VERSION);
    const seen = new Set(f.landform);
    for (const k of [LANDFORM.ABYSS, LANDFORM.SHELF, LANDFORM.PLAIN]) expect(seen.has(k)).toBe(true);
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (f.landform[c] === LANDFORM.TRENCH) { expect(w.waterDepth[c]).toBeGreaterThan(3000); expect(f.convergentRole[c]).toBe(1); }
      if (f.landform[c] === LANDFORM.MOUNTAIN || f.landform[c] === LANDFORM.PLAIN) expect(w.waterDepth[c] > 0).toBe(false);
    }
  }, 120000);

  it('時代アーカイブは観察専用の別の形式で、ふつうの保存ファイルと取り違えない', async () => {
    const w = generateWorld('arc211', params('prebiotic', 8));
    const rec = newRecord(w);
    const fields = Object.fromEntries(Object.entries(encodeFields(w)).map(([k, v]) => [k, { type: v.type, data: v.data, encoding: 'raw' as const }]));
    const file = JSON.parse(toFileJSON({ record: rec, fields }));
    delete file.app;
    const text = JSON.stringify({ app: 'EARTH TERRARIUM', kind: ERA_ARCHIVE_KIND, observationOnly: true, version: 1, source: { preset: 'prebiotic', seed: 'arc211', dtYears: 1e6, engineVersion: 'x', generatedAt: '' }, eras: [{ time: 2e9, label: 'b', file }, { time: 1e9, label: 'a', file }] });
    const a = parseEraArchive(text);
    expect(a.eras.map(e => e.time)).toEqual([1e9, 2e9]);
    expect(a.eras[0].data.record.seed).toBe('arc211');
    expect(() => fromFileJSON(text)).toThrow();                       // ふつうの読み込みでは開けない
    expect(() => parseEraArchive(toFileJSON({ record: rec, fields }))).toThrow(); // ふつうの保存ファイルは時代アーカイブではない
  });
});
