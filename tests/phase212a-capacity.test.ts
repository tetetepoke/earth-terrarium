import { describe, expect, it } from 'vitest';
import { Biosphere, LMAX, NT, RK, T, CAUSE_CAPDROP, type BioEnv } from '../src/life/biosphere';
import { SP, S_COUNT } from '../src/life/species';
import { LongRun } from '../src/runner/long-run';

// Phase 2-12A S12.3：系統の容量（チャッピーの S12.2 再レビュー項目1・2・4）
function makeEnv(n: number): BioEnv {
  const f = (v: number) => new Float32Array(n).fill(v);
  const amounts = new Float64Array(n * S_COUNT);
  for (let c = 0; c < n; c++) { amounts[c * S_COUNT + SP.aa] = 5; amounts[c * S_COUNT + SP.nh3] = 0.05; amounts[c * S_COUNT + SP.h2s] = 0.05; }
  return {
    n, area: new Float64Array(n).fill(1e10), neighbors: new Int32Array(n * 4).fill(-1), center: new Float64Array(n * 3).map((_, i) => i % 3 === 2 ? 1 : 0),
    T: f(293), pH: f(7), salinity: f(1), kind: new Uint8Array(n).fill(2), depth: f(50), soil: f(100), uv: f(0), mineral: f(0.5), phosphate: f(1e-6),
    current: null, riverEnd: new Int32Array(n).fill(-1), amounts,
    prodOrgC: new Float64Array(n), prodN: new Float64Array(n), prodS: new Float64Array(n),
    h2Supply: new Float64Array(n).fill(0.1), h2Conc: new Float64Array(n).fill(1e-6), h2Cap: 0.1 * 1e10 * n, atmH2: 1e20,
    par: f(150), so4Prod: new Float64Array(n), feProd: new Float64Array(n),
    gas: { o2: 0, co2: 0.1, ch4: 1e-5 }, atmO2: 0, seed: 'cap-test',
    chemTake: () => {}, chemGive: () => {}
  };
}
function seedL(b: Biosphere, e: BioEnv) { const j = b.found(0, 0, 2, 3, true, e); b.traits[j * NT + T.heat] = 0.3; b.syncGenomeFromTraits(j); return j; }

describe('S12.3：系統の容量を 32 より大きくできる', () => {
  it('容量 64 では 32 を超える系統を、まとめ・除去なしで持てる。容量 32 では 33 番目で枠の不足として数える', () => {
    const e = makeEnv(1);
    const b64 = new Biosphere(1, e.area, undefined, 64);
    expect(b64.cap).toBe(64);
    for (let x = 0; x < 40; x++) expect(seedL(b64, e)).toBe(x);
    expect(b64.alive).toBe(40);
    const s = b64.summary(false);
    expect(s.cap.size).toBe(64); expect(s.cap.merges + s.cap.drops + s.cap.full).toBe(0);
    expect(s.extinctCompute).toBe(0);
    const b32 = new Biosphere(1, e.area);
    expect(b32.cap).toBe(LMAX);
    for (let x = 0; x < LMAX; x++) seedL(b32, e);
    for (let x = 0; x < LMAX; x++) b32.bio[x] = 1e-30; // 少数（除かれる確率 ≈ 1）
    seedL(b32, e);
    const s32 = b32.summary(false);
    expect(s32.cap.drops).toBe(1);
    // 自然の絶滅と、計算の都合の除去・まとめは別に数える（EXT_TOTAL はどちらも含む）
    expect(s32.extinctCompute).toBe(1); expect(s32.extinctNatural).toBe(0); expect(s32.extinctTotal).toBe(1);
    expect(b32.tree().filter(r => r.cause === CAUSE_CAPDROP).length).toBe(1);
  });

  it('容量の既定（32）の長期計算は、容量を指定しない計算と完全に同じ（科学計算の結果を変えない）', () => {
    const cfg = { preset: 'prebiotic', seed: 'cap-same', dtYears: 1e6, N: 8, lambda: 1e-14 };
    const a = LongRun.create(cfg, 'test'), b = LongRun.create({ ...cfg, lineageCap: 32 }, 'test');
    for (let k = 0; k < 15; k++) { a.step(); b.step(); }
    expect(Array.from(b.life.bio.ledger)).toEqual(Array.from(a.life.bio.ledger));
    expect(Array.from(b.life.bio.layers[0].bio)).toEqual(Array.from(a.life.bio.layers[0].bio));
  }, 300000);

  it('容量 64 の保存→復元：容量・乱数・枠の不足の数・自然の絶滅・各層の各セルの量が一致し、続きも同じ', () => {
    const cfg = { preset: 'prebiotic', seed: 'cap-ck', dtYears: 1e6, N: 8, lambda: 1e-14, lineageCap: 64 };
    const r = LongRun.create(cfg, 'test');
    for (let k = 0; k < 20; k++) r.step();
    const b1 = r.life.bio;
    expect(b1.cap).toBe(64);
    const r2 = LongRun.restore(r.checkpoint(), 'test'), b2 = r2.life.bio;
    expect(b2.cap).toBe(64);
    const snap = (b: Biosphere) => {
      const n = b.n, s = b.summary(false);
      for (const L of b.layers) { expect(L.bio.length).toBe(n * b.cap); }
      return { slot: Array.from(b.slot), gcp: Array.from(b.gcp), gq: Array.from(b.gq), reg: Array.from(b.reg.subarray(0, b.regCount * RK)), ledger: Array.from(b.ledger), rng: b.rngState(),
        cap: s.cap, nat: s.extinctNatural, comp: s.extinctCompute, layers: b.layers.map(L => [Array.from(L.bio), Array.from(L.necro), Array.from(L.doc), Array.from(L.o2), Array.from(L.so4)]) };
    };
    expect(snap(b2)).toEqual(snap(b1));
    for (let k = 0; k < 3; k++) { r.step(); r2.step(); }
    expect(snap(b2)).toEqual(snap(b1));
    expect(b1.conservationError()).toBeLessThan(1e-9);
  }, 300000);

  it('容量 32 の保存を容量 64 で読むと、系統は同じ枠に入り、各層の各セルの量・記録・台帳が同じ（並びの変換）。逆に小さい容量を指定しても保存の容量より小さくしない', () => {
    const cfg = { preset: 'prebiotic', seed: 'cap-mig', dtYears: 1e6, N: 8, lambda: 1e-14 };
    const r = LongRun.create(cfg, 'test');
    for (let k = 0; k < 12; k++) r.step();
    const b = r.life.bio, enc = b.encode();
    const big = new Biosphere(b.n, b.area, enc, 64);
    expect(big.cap).toBe(64);
    expect(Array.from(big.slot.subarray(0, 32))).toEqual(Array.from(b.slot));
    for (let j = 32; j < 64; j++) expect(big.slot[j]).toBe(-1);
    for (let l = 0; l < 3; l++) for (let c = 0; c < b.n; c++) for (let j = 0; j < 32; j++) expect(big.layers[l].bio[c * 64 + j]).toBe(b.layers[l].bio[c * 32 + j]);
    expect(Array.from(big.ledger)).toEqual(Array.from(b.ledger));
    expect(big.inventory()).toEqual(b.inventory());
    const small = new Biosphere(b.n, b.area, enc, 16);
    expect(small.cap).toBe(32); // 保存の系統を失わない
  }, 300000);
});
