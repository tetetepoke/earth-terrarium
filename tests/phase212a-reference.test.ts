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

/**
 * 容量によらない形の、生物圏の状態（系統の枠 j は同じ番号。セル×系統は (層, セル, 枠) → 量）。容量より後ろの枠は空であることも確かめる。
 * S12.5（レビュー項目3）：状態を2つに分ける。
 * - persistent：保存する（encode に入る）・刻みをまたいで続く状態。系統の枠・型・形質・部品・直近の死亡の原因・層ごとの在庫（生物・死骸・DOC・酢酸・硫酸・O₂・硝酸・鉄・深層と堆積物の化学）・
 *   埋没の累計（buriedC・bif）・出来事・歴史・記録・台帳（乱数の状態を含む）
 * - transient：保存しない（毎刻み計算し直す・刻みの終わりに空にする）状態。層ごとの正味の増える速さ・適応（growth・fit：表示用。S12.5 から刻みごとに 0 から計算する）・その場の H₂（h2loc：刻みの終わりに大気へ）・
 *   直近の速さ（rates）・代謝ごとの生物量（modeBio）・環境へ返す量（pending：drainExchange で 0）
 * 保存→再開の一致は、persistent のバイトの一致（ckBytes）と、再開後の刻みで transient も含めて一致することで確かめる（未保存の状態に頼っていない）
 */
function bioState(b: Biosphere, upTo: number) {
  for (let j = upTo; j < b.cap; j++) expect(b.slot[j]).toBe(-1);
  const cut = (a: ArrayLike<number>, c: number) => Array.from((a as Float64Array).subarray(c * b.cap, c * b.cap + upTo));
  const per = b.layers.map(L => {
    const x: number[][] = [];
    for (let c = 0; c < b.n; c++) { x.push(cut(L.bio, c)); for (let j = upTo; j < b.cap; j++) expect(L.bio[c * b.cap + j]).toBe(0); }
    return { x, necro: Array.from(L.necro), doc: Array.from(L.doc), ace: Array.from(L.ace), so4: Array.from(L.so4), o2: Array.from(L.o2), no3: Array.from(L.no3), fe2: Array.from(L.fe2), fe3: Array.from(L.fe3), bif: Array.from(L.bif), amt: L.amt ? Array.from(L.amt) : null };
  });
  const tra = b.layers.map(L => {
    const g: number[][] = [];
    for (let c = 0; c < b.n; c++) g.push(cut(L.growth, c), cut(L.fit, c));
    return { g, h2: Array.from(L.h2loc) };
  });
  return {
    persistent: {
      slot: Array.from(b.slot.subarray(0, upTo)), mode: Array.from(b.mode.subarray(0, upTo)), traits: Array.from(b.traits.subarray(0, upTo * NT)), gcp: Array.from(b.gcp.subarray(0, upTo * b.gcp.length / b.cap)), gq: Array.from(b.gq.subarray(0, upTo * b.gq.length / b.cap)),
      lastCause: Array.from(b.lastCause.subarray(0, upTo)), buriedC: Array.from(b.buriedC), events: Array.from(b.events), hist: Array.from(b.hist),
      reg: Array.from(b.reg.subarray(0, b.regCount * RK)), ledger: Array.from(b.ledger), rng: b.rngState(), inv: b.inventory(), lay: per
    },
    transient: { lay: tra, rates: { ...b.rates }, modeBio: Array.from(b.modeBio), pending: JSON.parse(JSON.stringify({ ...b.pending, bury: Array.from(b.pending.bury), crust: Array.from(b.pending.crust) })) }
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

// ───────── S12.5：チャッピーの動的容量参照計算レビュー（対象 661373b）項目2・3・4 ─────────
describe('S12.5：止まった・壊れた計算の保存の拒否（項目2）', () => {
  it('参照計算が容量の上限で止まった後は、通常の checkpoint も step も拒否し、ReferenceStop.checkpoint だけを再開に使える。止まる直前の保存は後の操作で変わらない', () => {
    const lo = LongRun.create(cfg({ refCapLimit: 64 }), 'test');
    let stop: ReferenceStop | null = null;
    for (let k = 0; k < 12 && !stop; k++) { try { lo.step(); } catch (err) { if (err instanceof ReferenceStop) stop = err; else throw err; } }
    expect(stop).not.toBeNull();
    expect(stop!.cause.what).toBe('lineage');
    const frozen = ckBytes(stop!.checkpoint);
    expect(() => lo.checkpoint()).toThrow(/保存できません/);
    expect(() => lo.step()).toThrow(/続きを計算できません/);
    const ck = structuredClone(stop!.checkpoint); ck.meta.config.refCapLimit = 256;
    const re = LongRun.restore(ck, 'test'); re.step();
    expect(ckBytes(stop!.checkpoint)).toEqual(frozen); // 再開・続きの計算をしても、取っておいた保存は変わらない
  }, 600000);

  it('CapacityExhausted 以外の刻みの途中の例外でも、壊れた状態を保存・継続に使わない', () => {
    for (const reference of [false, true]) {
      const r = LongRun.create(cfg({ reference }), 'test');
      r.step();
      const goodCk = r.checkpoint(), good = ckBytes(goodCk);
      const orig = r.life.step.bind(r.life);
      r.life.step = () => { throw new Error('模擬の失敗（配列の確保など）'); };
      expect(() => r.step()).toThrow(/模擬の失敗/);
      r.life.step = orig;
      expect(r.broken).toMatch(/模擬の失敗/);
      expect(() => r.checkpoint()).toThrow(/状態が壊れています/);
      expect(() => r.step()).toThrow(/状態が壊れています/);
      expect(good.steps).toBe(1);
      // S12.6（項目4）：印は外から解除できない（読み取りだけ。代入は TypeError）
      expect(() => { (r as unknown as { broken: string | null }).broken = null; }).toThrow(TypeError);
      expect(() => { (r as unknown as { stopped: boolean }).stopped = false; }).toThrow(TypeError);
      expect(r.broken).toMatch(/模擬の失敗/);
      // 最後の正常な保存から再開した計算は、例外の無い計算と一致する（保存→再開→1刻み、永続・一時の状態の全部）
      const re = LongRun.restore(structuredClone(goodCk), 'test'); re.step();
      const ref = LongRun.create(cfg({ reference }), 'test'); ref.step(); ref.step();
      expect(bioState(re.life.bio, re.life.bio.cap)).toEqual(bioState(ref.life.bio, re.life.bio.cap));
      expect(ckBytes(re.checkpoint())).toEqual(ckBytes(ref.checkpoint()));
    }
  }, 600000);

  it('記録の上限による停止（小さい上限で検証）：直前の刻みの保存から上限を上げて続けた計算は、最初から上限の高い計算と全部一致', () => {
    const lo = LongRun.create(cfg({ seed: 'ref-reg', refRegLimit: 12 }), 'test');
    let stop: ReferenceStop | null = null;
    for (let k = 0; k < 12 && !stop; k++) { try { lo.step(); } catch (err) { if (err instanceof ReferenceStop) stop = err; else throw err; } }
    expect(stop).not.toBeNull();
    expect(stop!.cause.what).toBe('registry');
    expect(() => lo.checkpoint()).toThrow();
    const k0 = stop!.checkpoint.meta.steps;
    const hi = LongRun.create(cfg({ seed: 'ref-reg' }), 'test');
    for (let k = 0; k < k0; k++) hi.step();
    expect(ckBytes(stop!.checkpoint)).toEqual(ckBytes(hi.checkpoint()));
    const ck = structuredClone(stop!.checkpoint); ck.meta.config.refRegLimit = undefined;
    const re = LongRun.restore(ck, 'test');
    for (let k = 0; k < 2; k++) { re.step(); hi.step(); }
    expect(re.life.bio.regCount).toBeGreaterThan(12);
    expect(ckBytes(re.checkpoint())).toEqual(ckBytes(hi.checkpoint()));
    expect(bioState(re.life.bio, re.life.bio.cap)).toEqual(bioState(hi.life.bio, re.life.bio.cap));
  }, 600000);
});

describe('S12.5：永続の状態と一時の状態の比較・複数のシード（項目3）', () => {
  it('2つ目のシードでも、容量 32 から倍にする計算と容量 256 の計算の永続・一時の状態がすべて一致', () => {
    const a = LongRun.create(cfg({ seed: 'cap-b' }), 'test'), b = LongRun.create(cfg({ seed: 'cap-b', lineageCap: 256 }), 'test');
    for (let k = 0; k < 6; k++) {
      a.step(); b.step();
      expect(bioState(a.life.bio, a.life.bio.cap)).toEqual(bioState(b.life.bio, a.life.bio.cap));
      expect(Array.from(a.life.amounts)).toEqual(Array.from(b.life.amounts));
      expect(a.checkpoint().meta.hash).toBe(b.checkpoint().meta.hash);
    }
  }, 600000);

  it('保存→再開の後の刻みで、一時の状態も含めて一致する（未保存の状態に頼っていない）。2つのシードで、止まる直前の保存も同じ', () => {
    for (const seed of ['cap-a', 'cap-c']) {
      const lo = LongRun.create(cfg({ seed, refCapLimit: 64 }), 'test');
      let stop: ReferenceStop | null = null;
      for (let k = 0; k < 14 && !stop; k++) { try { lo.step(); } catch (err) { if (err instanceof ReferenceStop) stop = err; else throw err; } }
      const hi = LongRun.create(cfg({ seed, refCapLimit: 256 }), 'test');
      const k0 = stop ? stop.checkpoint.meta.steps : 3;
      for (let k = 0; k < k0; k++) hi.step();
      const ck = structuredClone(stop ? stop.checkpoint : hi.checkpoint()); ck.meta.config.refCapLimit = 256;
      if (stop) expect(ckBytes(stop.checkpoint)).toEqual(ckBytes(hi.checkpoint()));
      const re = LongRun.restore(ck, 'test');
      re.step(); hi.step();
      expect(bioState(re.life.bio, re.life.bio.cap)).toEqual(bioState(hi.life.bio, re.life.bio.cap));
      expect(ckBytes(re.checkpoint())).toEqual(ckBytes(hi.checkpoint()));
    }
  }, 600000);
});

describe('S12.5：現行の形式の保存の検証（項目4）', () => {
  const make = () => { const e = makeEnv(2); const b = new Biosphere(2, e.area, undefined, 4); for (let x = 0; x < 3; x++) seedL(b, e); b.necro[1] = 0.5; return b; };
  const f64 = (...v: number[]) => ({ type: 'Float64Array', data: new Uint8Array(Float64Array.from(v).buffer) });
  const f32 = (a: Float32Array) => ({ type: 'Float32Array', data: new Uint8Array(a.buffer.slice(0)) });
  const read = (enc: Record<string, { type: string; data: Uint8Array }>, k: string) => new Float64Array(enc[k].data.buffer.slice(enc[k].data.byteOffset, enc[k].data.byteOffset + enc[k].data.byteLength));
  it('正常な現行の保存は読める', () => { const b = make(); expect(() => new Biosphere(2, b.area, b.encode())).not.toThrow(); });
  it('必須の項目の欠落はエラー（旧形式の欠落の許容とは別）', () => {
    const b = make(), enc = b.encode();
    for (const k of ['bioGenCp', 'bioCause', 'bioLedger', 'bioReg', 'necroIdx', 'L1bioVal', 'L2amtIdx', 'bioLayers', 'bioHist']) {
      const x = { ...enc }; delete (x as Record<string, unknown>)[k];
      expect(() => new Biosphere(2, b.area, x), k).toThrow(/必須の項目が無い/);
    }
  });
  it('疎な格納の番号の重複・数値でない量・負の在庫はエラー', () => {
    const b = make(), enc = b.encode();
    const bi = read(enc, 'bioIdx'), bv = read(enc, 'bioVal');
    expect(bi.length).toBeGreaterThan(1);
    expect(() => new Biosphere(2, b.area, { ...enc, bioIdx: f64(bi[0], ...Array.from(bi.subarray(0, bi.length - 1))) })).toThrow(/重複/);
    expect(() => new Biosphere(2, b.area, { ...enc, bioVal: f64(NaN, ...Array.from(bv.subarray(1))) })).toThrow(/数値でない/);
    expect(() => new Biosphere(2, b.area, { ...enc, bioVal: f64(Infinity, ...Array.from(bv.subarray(1))) })).toThrow(/数値でない/);
    expect(() => new Biosphere(2, b.area, { ...enc, necroVal: f64(-0.5) })).toThrow(/負/);
    const t0 = new Float32Array(enc.bioTraits.data.buffer.slice(enc.bioTraits.data.byteOffset, enc.bioTraits.data.byteOffset + enc.bioTraits.data.byteLength)); t0[3] = NaN;
    expect(() => new Biosphere(2, b.area, { ...enc, bioTraits: f32(t0) })).toThrow(/数値でない/);
  });
  it('不正な部品のコピー数・質、代謝の型、層の形の不一致はエラー', () => {
    const b = make(), enc = b.encode();
    const cp = read(enc, 'bioGenCp');
    expect(() => new Biosphere(2, b.area, { ...enc, bioGenCp: f64(5, ...Array.from(cp.subarray(1))) })).toThrow(/コピー数/);
    expect(() => new Biosphere(2, b.area, { ...enc, bioGenCp: f64(1.5, ...Array.from(cp.subarray(1))) })).toThrow(/コピー数/);
    const q = new Float32Array(enc.bioGenQ.data.buffer.slice(enc.bioGenQ.data.byteOffset, enc.bioGenQ.data.byteOffset + enc.bioGenQ.data.byteLength)); q[0] = 1.2;
    expect(() => new Biosphere(2, b.area, { ...enc, bioGenQ: f32(q) })).toThrow(/質/);
    const md = read(enc, 'bioMode');
    expect(() => new Biosphere(2, b.area, { ...enc, bioMode: f64(99, ...Array.from(md.subarray(1))) })).toThrow(/代謝の型/);
    expect(() => new Biosphere(2, b.area, { ...enc, bioLayers: f64(2, S_COUNT) })).toThrow(/層の形/);
    expect(() => new Biosphere(2, b.area, { ...enc, bioLayers: f64(3, S_COUNT - 1) })).toThrow(/層の形/);
  });
  /** 旧形式（遺伝の部品の無い保存）に直す：記録の行から部品・相手・種類の列を除く */
  const toOld = (enc: Record<string, { type: string; data: Uint8Array }>) => {
    const rg = read(enc, 'bioReg'), rows = rg.length / RK, k0 = NT + 12, out: number[] = [];
    for (let i = 0; i < rows; i++) out.push(...Array.from(rg.subarray(i * RK, i * RK + k0)));
    const o: Record<string, { type: string; data: Uint8Array }> = { ...enc, bioNT: f64(NT, 48), bioReg: f64(...out) };
    delete o.bioGenCp; delete o.bioGenQ;
    return o;
  };
  it('旧形式（遺伝の部品の無い保存）は、無い項目を補って読める（現行の形式の検証と分ける）', () => {
    const b = make(), enc = b.encode();
    const old = toOld(enc);
    for (const k of ['bioCause', 'bioHist', 'L1amtIdx', 'L1amtVal']) delete old[k];
    const o = new Biosphere(2, b.area, old);
    expect(o.alive).toBe(3);
  });
  it('自然の絶滅の数の完全性は別のフラグ：新しい計算は完全、台帳が古い版・累計 0 なのに絶滅の記録がある保存は不完全', () => {
    const b = make(), enc = b.encode();
    expect(new Biosphere(2, b.area, enc).summary(false).extinctNaturalComplete).toBe(true);
    const lg = read(enc, 'bioLedger');
    const oldLg = { ...toOld(enc), bioLedger: f64(...Array.from(lg.subarray(0, 74))) };
    expect(new Biosphere(2, b.area, oldLg).summary(false).extinctNaturalComplete).toBe(false);
    // 累計 0 で EXT_BASE も 0 だが、記録に絶滅した系統がある（旧版の自然の絶滅を数えていない）
    const rg = read(enc, 'bioReg'); rg[RC.EXT] = 5;
    const withExt = { ...enc, bioReg: f64(...Array.from(rg)) };
    expect(new Biosphere(2, b.area, withExt).summary(false).extinctNaturalComplete).toBe(false);
  });
});

describe('S12.6：破損した保存の回帰テスト（S12.5 中間レビュー項目2）', () => {
  const make = () => { const e = makeEnv(2); const b = new Biosphere(2, e.area, undefined, 4); for (let x = 0; x < 3; x++) seedL(b, e); return b; };
  const f64 = (...v: number[]) => ({ type: 'Float64Array', data: new Uint8Array(Float64Array.from(v).buffer) });
  const read = (enc: Record<string, { type: string; data: Uint8Array }>, k: string) => new Float64Array(enc[k].data.buffer.slice(enc[k].data.byteOffset, enc[k].data.byteOffset + enc[k].data.byteLength));
  const load = (x: Record<string, { type: string; data: Uint8Array }>) => () => new Biosphere(2, make().area, x);
  it('bioNT の欠落・部品の数 0・負・長さ違いで旧形式へ落ちない（部品があればエラー）', () => {
    const enc = make().encode(), nt = read(enc, 'bioNT');
    const noNT = { ...enc }; delete (noNT as Record<string, unknown>).bioNT;
    expect(load(noNT)).toThrow(/bioNT に部品の数が無い/);
    expect(load({ ...enc, bioNT: f64(nt[0], nt[1], 0) })).toThrow(/形式の大きさ/);
    expect(load({ ...enc, bioNT: f64(nt[0], nt[1], -3) })).toThrow(/形式の大きさ/);
    expect(load({ ...enc, bioNT: f64(nt[0], nt[1]) })).toThrow(/bioNT に部品の数が無い/);
    expect(load({ ...enc, bioNT: f64(nt[0], nt[1], nt[2], 1) })).toThrow(/bioNT の長さ/);
    const onlyQ = { ...enc, bioNT: f64(nt[0], nt[1]) }; delete (onlyQ as Record<string, unknown>).bioGenCp;
    expect(load(onlyQ)).toThrow(/bioNT に部品の数が無い/);
  });
  it('同じ記録の行を指す2つの枠・空きの枠の正の生物量はエラー', () => {
    const enc = make().encode(), sl = read(enc, 'bioSlot');
    expect(sl[0]).toBeGreaterThanOrEqual(0); expect(sl[3]).toBe(-1);
    expect(load({ ...enc, bioSlot: f64(sl[0], sl[0], sl[2], -1) })).toThrow(/重複/);
    // 枠 3（空き）・セル 0 に正の生物量（番号 c·c0 + j = 3）
    const bi = read(enc, 'bioIdx'), bv = read(enc, 'bioVal');
    const ix = [...Array.from(bi), 3].sort((a, b) => a - b), vals = ix.map(x => x === 3 ? 0.1 : bv[Array.from(bi).indexOf(x)]);
    expect(load({ ...enc, bioIdx: f64(...ix), bioVal: f64(...vals) })).toThrow(/空きの枠/);
  });
  it('記録の ID の重複・範囲外、台帳のカウンタ・乱数の状態・フラグの範囲外はエラー', () => {
    const b = make(); const enc = b.encode();
    const rg = read(enc, 'bioReg'), lg = read(enc, 'bioLedger');
    const rg2 = Float64Array.from(rg); rg2[RK] = rg2[0];
    expect(load({ ...enc, bioReg: f64(...Array.from(rg2)) })).toThrow(/ID 1 が重複/);
    const rg3 = Float64Array.from(rg); rg3[0] = 0;
    expect(load({ ...enc, bioReg: f64(...Array.from(rg3)) })).toThrow(/ID 0 が範囲外/);
    const rg4 = Float64Array.from(rg); rg4[0] = 1e6;
    expect(load({ ...enc, bioReg: f64(...Array.from(rg4)) })).toThrow(/範囲外/);
    const L = (k: number, v: number, init = false) => { const x = Float64Array.from(lg); if (init) x[29] = 1; x[k] = v; return { ...enc, bioLedger: f64(...Array.from(x)) }; };
    expect(load(L(31, 2.5))).toThrow(/NEXT_ID/); // NEXT_ID
    expect(load(L(40, -1))).toThrow(/MERGES/);
    expect(load(L(79, 0.5))).toThrow(/EXT_UNKNOWN/);
    expect(load(L(29, 2))).toThrow(/RNG_INIT/);
    expect(load(L(25, 2 ** 32, true))).toThrow(/乱数の状態/); // 乱数を使い始めた（RNG_INIT = 1）保存の状態
    expect(load(L(26, -1, true))).toThrow(/乱数の状態/);
    expect(load(L(26, 7, true))).not.toThrow();
    expect(load(L(78, 1e6))).toThrow(/EXT_BASE/);
  });
  it('台帳の無い旧形式は、自然の絶滅の数を完全と表示しない', () => {
    const enc = make().encode();
    const rg = read(enc, 'bioReg'), rows = rg.length / RK, k0 = NT + 12, out: number[] = [];
    for (let i = 0; i < rows; i++) out.push(...Array.from(rg.subarray(i * RK, i * RK + k0)));
    const old: Record<string, { type: string; data: Uint8Array }> = { ...enc, bioNT: f64(NT, 48), bioReg: f64(...out) };
    delete old.bioGenCp; delete old.bioGenQ; delete old.bioLedger;
    expect(new Biosphere(2, make().area, old).summary(false).extinctNaturalComplete).toBe(false);
  });
});
