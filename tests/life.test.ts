import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation, SPEEDS } from '../src/sim/simulation';
import { LifeEngine, LIFE_DOMAIN_VERSION } from '../src/life/engine';
import { lifeInputs } from '../src/life/adapter';
import { ELEMS, REACTIONS, SP, SPECIES, decayRate, type Element } from '../src/life/species';
import { HYPOTHESES } from '../src/life/hypotheses';
import { ELEMENTS } from '../src/sim/elements';
import { DAY } from '../src/sim/constants';
import { payloadFromWorld, worldFromPayload } from '../src/storage/world-payload';
import { newRecord } from '../src/sim/history';

const myr = SPEEDS.find(s => s.id === 'myr')!;

function run(preset: string, seed = 'life', fast = 12, geo = 4) {
  const w = generateWorld(seed, { ...presetById(preset)!.params, gridResolution: 16 });
  const sim = new Simulation(w);
  const life = new LifeEngine(w.grid.cellCount, w.area);
  for (let i = 0; i < fast; i++) { sim.step(10 * DAY); life.step(10 * DAY, lifeInputs(sim)); }
  for (let i = 0; i < geo; i++) { sim.stepGeo(myr.dt); life.step(myr.dt, lifeInputs(sim)); }
  return { w, sim, life };
}

describe('生命エンジン：分子と反応の表（Phase 2-1）', () => {
  it('元素は 118元素の表の記号で、反応の元素がつり合っている', () => {
    for (const e of ELEMS) expect(ELEMENTS.some(x => x.symbol === e)).toBe(true);
    const water: Partial<Record<Element, number>> = { H: 2, O: 1 }, phosphate: Partial<Record<Element, number>> = { H: 3, P: 1, O: 4 };
    for (const r of REACTIONS) {
      const sum = (side: [string, number][], extra?: Partial<Record<Element, number>>) => {
        const out: Record<string, number> = {};
        for (const [k, nu] of side) for (const [e, n] of Object.entries(k === 'H2O' ? water : SPECIES[SP[k]].atoms)) out[e] = (out[e] ?? 0) + nu * (n ?? 0);
        if (extra) for (const [e, n] of Object.entries(extra)) out[e] = (out[e] ?? 0) + (n ?? 0);
        return out;
      };
      const L = sum(r.reactants, r.needs.includes('phosphate') ? phosphate : undefined), R = sum(r.products);
      for (const e of ELEMS) expect(R[e] ?? 0, `${r.key} ${e}`).toBeCloseTo(L[e] ?? 0, 9);
      expect(['lab', 'hypothesis']).toContain(r.status);
      expect(r.ref.length).toBeGreaterThan(5);
    }
  });

  it('分解の速さは文献の半減期を再現する（リボース 100℃で73分・アデニン 100℃で約1年）', () => {
    const rib = SPECIES[SP.sugar], ade = SPECIES[SP.base];
    expect(Math.LN2 / decayRate(rib, 373.15) * 525960).toBeCloseTo(73, 3);
    expect(Math.LN2 / decayRate(rib, 273.15)).toBeCloseTo(44, 6);
    expect(Math.LN2 / decayRate(ade, 373.15)).toBeCloseTo(1, 6);
    // 温度が高いほど速く壊れる
    for (const s of SPECIES) expect(decayRate(s, 350)).toBeGreaterThan(decayRate(s, 300));
  });

  it('仮説はすべて独立したモデルで、出典がある', () => {
    expect(new Set(HYPOTHESES.map(h => h.key)).size).toBe(HYPOTHESES.length);
    expect(HYPOTHESES.length).toBeGreaterThanOrEqual(7);
    for (const h of HYPOTHESES) expect(h.ref.length).toBeGreaterThan(5);
  });
});

describe('生命エンジン：計算', () => {
  it('元素 C・H・N・O・P・S が保存され、化学進化が進み、生命は作らない', () => {
    const { life } = run('prebiotic');
    expect(life.conservationError()).toBeLessThan(1e-9);
    const s = life.stats();
    expect(s.totals.aa).toBeGreaterThan(0);
    for (const v of Object.values(s.totals)) expect(Number.isFinite(v) && v >= 0).toBe(true);
    // 化学進化の段階は 0〜4 まで（生命の段階は無い）
    expect(s.stageArea.length).toBe(5);
    for (const h of s.hypotheses) { expect(h.probability).toBeGreaterThanOrEqual(0); expect(h.probability).toBeLessThan(1); }
  }, 120000);

  it('陸の流出は川の終点（海か、出口のない窪地）へ運ばれる', () => {
    const { w, sim, life } = run('prebiotic', 'river', 4, 1);
    const rec = sim.hydrology.receiver, end = life.riverEnds(rec, w.waterDepth);
    let land = 0;
    for (let c = 0; c < w.grid.cellCount; c++) {
      if (w.waterDepth[c] > 0) { expect(end[c]).toBe(c); continue; }
      land++;
      const e = end[c];
      if (e >= 0) expect(w.waterDepth[e] > 0 || rec[e] === -2).toBe(true);
    }
    expect(land).toBeGreaterThan(0);
  }, 120000);

  it('マグマの惑星では有機物はできない', () => {
    const { life } = run('molten', 'life', 6, 0);
    const s = life.stats();
    expect((s.totals.aa ?? 0) + (s.totals.base ?? 0) + (s.totals.pep ?? 0)).toBe(0);
    for (const h of s.hypotheses) expect(h.rate).toBe(0);
  }, 120000);

  it('惑星ごとに結果が違う（決まった年齢で生命を出すしくみが無い）', () => {
    const a = run('prebiotic', 'a').life.stats(), b = run('early-ocean', 'a').life.stats(), c = run('prebiotic', 'b').life.stats();
    expect(a.totals.aa).not.toBeCloseTo(b.totals.aa, 0);
    expect(a.totals.aa).not.toBe(c.totals.aa);
  }, 120000);

  it('Λ は変更でき、起こりやすさは Λ に比例して変わる', () => {
    const { life, sim } = run('prebiotic', 'lam', 4, 1);
    const r0 = life.stats().hypotheses[0].rate;
    life.setLambda(0, 1e-15);
    life.step(DAY, lifeInputs(sim));
    const r1 = life.stats().hypotheses[0].rate;
    expect(life.lambda(0)).toBe(1e-15);
    if (r0 > 0) expect(r1 / r0).toBeGreaterThan(100);
  }, 120000);

  it('保存（独立した生命の保存領域）→ 読み込みで同じ計算が再現される', () => {
    const { w, sim, life } = run('prebiotic', 'save', 6, 1);
    const record = newRecord(w);
    const p = payloadFromWorld('t', record, w, undefined, life.encode());
    expect(p.domains.life?.version).toBe(LIFE_DOMAIN_VERSION);
    expect(Object.keys(p.domains.environment.fields).some(k => k === 'amounts')).toBe(false); // 環境のデータとは別
    const r = worldFromPayload(JSON.parse(JSON.stringify(p, (_, v) => v instanceof Uint8Array ? { __u8: Array.from(v) } : v), (_, v) => v && v.__u8 ? Uint8Array.from(v.__u8) : v));
    const sim2 = new Simulation(r.world);
    const life2 = new LifeEngine(r.world.grid.cellCount, r.world.area, r.lifeFields);
    expect(Array.from(life2.amounts)).toEqual(Array.from(life.amounts));
    for (let i = 0; i < 3; i++) { sim.step(10 * DAY); life.step(10 * DAY, lifeInputs(sim)); sim2.step(10 * DAY); life2.step(10 * DAY, lifeInputs(sim2)); }
    expect(Array.from(life2.amounts)).toEqual(Array.from(life.amounts));
    // 古い保存データ（生命の領域なし）は化学進化を最初から
    const old = { ...p, domains: { environment: p.domains.environment } };
    expect(worldFromPayload(old).lifeFields).toBeUndefined();
  }, 120000);

  it('地点の説明は実験と仮説を分けて返す', () => {
    const { life, w } = run('prebiotic', 'pt', 6, 1);
    let c = 0; for (let i = 0; i < w.grid.cellCount; i++) if (life.activity[i] > life.activity[c]) c = i;
    const info = life.pointInfo(c)!;
    expect(info.reactions.length).toBe(REACTIONS.length);
    expect(info.reactions.every(r => r.status === '実験室で確認された反応' || r.status === '仮説の経路')).toBe(true);
    expect(info.hypotheses.length).toBe(HYPOTHESES.length);
    const f = life.displayField(SP.aa);
    expect(f.length).toBe(w.grid.cellCount * 4);
    expect(Array.from(f).every(v => v >= 0 && v <= 1)).toBe(true);
  }, 120000);
});
