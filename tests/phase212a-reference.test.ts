import { describe, expect, it } from 'vitest';
import { Biosphere, CapacityExhausted, CAP_HARD, NT, RK, RC, T, type BioEnv } from '../src/life/biosphere';
import { SP, S_COUNT } from '../src/life/species';
import { LongRun, ReferenceStop, type Checkpoint, type RunConfig } from '../src/runner/long-run';

// Phase 2-12A S12.4：統合・除去なしの動的容量の参照計算（チャッピーの容量診断レビュー項目1 (A)・項目4）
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
    gas: { o2: 0, co2: 0.1, ch4: 1e-5 }, atmO2: 0, seed: 'ref-test',
    chemTake: () => {}, chemGive: () => {}
  };
}
function seedL(b: Biosphere, e: BioEnv) { const j = b.found(0, 0, 2, 3, true, e); b.traits[j * NT + T.heat] = 0.3; b.syncGenomeFromTraits(j); return j; }

/** 容量によらない形の、生物圏の全部の状態（系統の枠 j は同じ番号。セル×系統は (層, セル, 枠) → 量）。容量より後ろの枠は空であることも確かめる */
function bioState(b: Biosphere, upTo: number) {
  for (let j = upTo; j < b.cap; j++) expect(b.slot[j]).toBe(-1);
  const lay = b.layers.map(L => {
    const x: number[][] = [];
    for (let c = 0; c < b.n; c++) { x.push(Array.from(L.bio.subarray(c * b.cap, c * b.cap + upTo)), Array.from(L.growth.subarray(c * b.cap, c * b.cap + upTo)), Array.from(L.fit.subarray(c * b.cap, c * b.cap + upTo))); for (let j = upTo; j < b.cap; j++) expect(L.bio[c * b.cap + j]).toBe(0); }
    return { x, necro: Array.from(L.necro), doc: Array.from(L.doc), ace: Array.from(L.ace), so4: Array.from(L.so4), o2: Array.from(L.o2), no3: Array.from(L.no3), fe2: Array.from(L.fe2), fe3: Array.from(L.fe3), h2: Array.from(L.h2loc), amt: L.amt ? Array.from(L.amt) : null };
  });
  return {
    slot: Array.from(b.slot.subarray(0, upTo)), mode: Array.from(b.mode.subarray(0, upTo)), traits: Array.from(b.traits.subarray(0, upTo * NT)), gcp: Array.from(b.gcp.subarray(0, upTo * b.gcp.length / b.cap)), gq: Array.from(b.gq.subarray(0, upTo * b.gq.length / b.cap)),
    reg: Array.from(b.reg.subarray(0, b.regCount * RK)), ledger: Array.from(b.ledger), rng: b.rngState(), inv: b.inventory(), lay
  };
}
/** 長期計算の全部の状態（環境の全フィールド・生命エンジン・乱数）。同じ容量どうしで比べる */
function ckBytes(ck: Checkpoint) {
  const f = (x: Record<string, { data: Uint8Array }>) => Object.keys(x).sort().map(k => [k, Buffer.from(x[k].data).toString('base64')]);
  return { hash: ck.meta.hash, steps: ck.meta.steps, simTime: ck.meta.simTime, rng: ck.meta.rng, fields: f(ck.fields), life: f(ck.life) };
}
const cfg = (over: Partial<RunConfig> = {}): RunConfig => ({ preset: 'prebiotic', seed: 'cap-a', dtYears: 1e6, N: 8, lambda: 1e-14, reference: true, ...over });

describe('S12.4：参照計算（まとめ・除去なし・満杯で容量を倍に）', () => {
  it('単体：まとめ・除去・拒否をせず容量を倍にし、上限で CapacityExhausted を投げる', () => {
    const e = makeEnv(1);
    const b = new Biosphere(1, e.area, undefined, 2, { reference: true, capLimit: 8 });
    const caps: number[] = [];
    for (let x = 0; x < 8; x++) { expect(seedL(b, e)).toBe(x); caps.push(b.cap); }
    expect(caps).toEqual([2, 2, 4, 4, 8, 8, 8, 8]);
    for (let x = 0; x < 8; x++) b.bio[x] = 1e-30; // 固定の容量の計算なら除かれる少数の系統
    expect(() => seedL(b, e)).toThrow(CapacityExhausted);
    const s = b.summary(false);
    expect(s.cap.merges + s.cap.drops + s.cap.full).toBe(0);
    expect(s.cap.reference).toBe(true); expect(s.cap.grows).toBe(2);
  });

  it('容量の拡張は並びを移すだけ：容量 32 から倍にしていく計算と、最初から容量 256 の計算の全部の状態が一致', () => {
    const a = LongRun.create(cfg(), 'test'), b = LongRun.create(cfg({ lineageCap: 256 }), 'test');
    let grew = false;
    for (let k = 0; k < 7; k++) {
      a.step(); b.step();
      expect(b.life.bio.cap).toBe(256);
      if (a.life.bio.cap > 32) grew = true;
      expect(bioState(a.life.bio, a.life.bio.cap)).toEqual(bioState(b.life.bio, a.life.bio.cap));
      expect(Array.from(a.life.amounts)).toEqual(Array.from(b.life.amounts));
      expect(a.checkpoint().meta.hash).toBe(b.checkpoint().meta.hash); // 環境の物理状態
    }
    expect(grew).toBe(true); // 実際に容量を広げた
    expect(a.life.bio.summary(false).cap.merges + a.life.bio.summary(false).cap.drops + a.life.bio.summary(false).cap.full).toBe(0);
    expect(a.life.bio.conservationError()).toBeLessThan(1e-9);
  }, 600000);

  it('上限で止まると直前の刻みのチェックポイントを渡し、そこから上限を上げて続けた計算は、最初から上限の高い計算と全部一致（乱数・環境交換・台帳・親の量を二重に使わない）', () => {
    const lo = LongRun.create(cfg({ refCapLimit: 64 }), 'test');
    let stop: ReferenceStop | null = null;
    for (let k = 0; k < 12 && !stop; k++) { try { lo.step(); } catch (err) { if (err instanceof ReferenceStop) stop = err; else throw err; } }
    expect(stop).not.toBeNull();
    expect(lo.stopped).toBe(true);
    expect(() => lo.step()).toThrow(); // 途中の状態からは続けない
    const k0 = stop!.checkpoint.meta.steps;
    expect(stop!.step).toBe(k0);
    const hi = LongRun.create(cfg({ refCapLimit: 256 }), 'test');
    for (let k = 0; k < k0; k++) hi.step();
    expect(ckBytes(stop!.checkpoint)).toEqual(ckBytes(hi.checkpoint())); // 戻した状態 = 上限の高い計算の同じ刻み
    const ck = structuredClone(stop!.checkpoint); ck.meta.config.refCapLimit = 256;
    const re = LongRun.restore(ck, 'test');
    for (let k = 0; k < 2; k++) { re.step(); hi.step(); }
    expect(re.life.bio.cap).toBeGreaterThan(64);
    expect(ckBytes(re.checkpoint())).toEqual(ckBytes(hi.checkpoint()));
  }, 600000);

  it('参照計算は記録を消さない：すべての親・水平伝播の相手の記録が残る（固定の計算の記録の整理との違い）', () => {
    const r = LongRun.create(cfg({ seed: 'ref-reg' }), 'test');
    for (let k = 0; k < 8; k++) r.step();
    const b = r.life.bio, R = b.reg, ids = new Set<number>();
    expect(b.regCount).toBe(b.summary(false).born); // 生まれた系統の数 = 記録の数（1件も消していない）
    for (let i = 0; i < b.regCount; i++) ids.add(R[i * RK]);
    let donors = 0;
    for (let i = 0; i < b.regCount; i++) {
      const p = R[i * RK + RC.PARENT], d = R[i * RK + RC.DONOR];
      if (p > 0) expect(ids.has(p)).toBe(true);
      if (d > 0) { donors++; expect(ids.has(d)).toBe(true); }
    }
    expect(donors).toBeGreaterThan(0);
  }, 600000);
});

describe('S12.4：保存の容量の検証（黙って切り捨てない）・同じ容量の継続と容量を変える実験の区別', () => {
  const make = () => { const e = makeEnv(2); const b = new Biosphere(2, e.area, undefined, 4); for (let x = 0; x < 3; x++) seedL(b, e); return b; };
  it('同じ容量で読むと capChange は null、違う容量を指定すると { from, to } を記録する', () => {
    const b = make(), enc = b.encode();
    expect(new Biosphere(2, b.area, enc).capChange).toBeNull();
    expect(new Biosphere(2, b.area, enc, 4).capChange).toBeNull();
    const big = new Biosphere(2, b.area, enc, 16);
    expect(big.capChange).toEqual({ from: 4, to: 16 });
    expect(big.summary(false).cap.changedFrom).toBe(4);
  });
  it('不正な長さ・範囲外の番号・上限を超える容量はエラー', () => {
    const b = make(), enc = b.encode();
    const bad = (k: string, data: Uint8Array) => () => new Biosphere(2, b.area, { ...enc, [k]: { type: 'Float64Array', data } });
    expect(bad('bioSlot', new Uint8Array(7))).toThrow(/8 の倍数/);
    expect(bad('bioSlot', new Uint8Array(new Float64Array(CAP_HARD + 1).fill(-1).buffer))).toThrow(/上限/);
    expect(bad('bioIdx', new Uint8Array(Float64Array.of(2 * 4).buffer))).toThrow(/範囲外|長さが合わない/);
    expect(bad('bioIdx', new Uint8Array(Float64Array.of(0, 1, 2, 3, 4, 5, 6).buffer))).toThrow(/長さが合わない/);
    expect(bad('bioMode', new Uint8Array(Float64Array.of(1, 2).buffer))).toThrow(/代謝の型の長さ/);
    expect(bad('bioSlot', new Uint8Array(Float64Array.of(0, 1, 99, -1).buffer))).toThrow(/記録の番号/);
    expect(bad('docIdx', new Uint8Array(Float64Array.of(5).buffer))).toThrow();
  });
  it('参照計算の上限より大きい保存の容量はエラー（黙って小さくしない）', () => {
    const e = makeEnv(1); const b = new Biosphere(1, e.area, undefined, 16);
    expect(() => new Biosphere(1, b.area, b.encode(), undefined, { reference: true, capLimit: 8 })).toThrow(/参照計算の上限/);
  });
});
