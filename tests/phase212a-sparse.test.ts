import { describe, expect, it } from 'vitest';
import { Biosphere, CapacityExhausted, RK, RC } from '../src/life/biosphere';
import { SparseRows, type SparsePool } from '../src/life/sparse-rows';
import { LongRun, ReferenceStop, type Checkpoint, type RunConfig } from '../src/runner/long-run';

// Phase 2-12A S12.8：疎なセル×系統の格納 (B)（チャッピーの S12.7 中間レビュー項目3）。
// 密な格納（既定）との厳密な一致を、統計的な同等性で代えずにバイト単位で確かめる：
// 全層の各セルの系統ごとの量・表示用の増える速さ・適応、形質・部品・記録・台帳・乱数・資源、生命エンジンの分子、環境の物理状態のハッシュ、保存のバイト。

/** 浮動小数点の配列をバイトで（−0 と +0、NaN の違いも区別する） */
const bytes = (a: Float64Array | Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
/** 格納によらない形の全部の状態（密：配列、疎：行を密な形に直す） */
function state(b: Biosphere) {
  const lay = [0, 1, 2].map(l => {
    const x = new Float64Array(b.n * b.cap), g = new Float32Array(b.n * b.cap), f = new Float32Array(b.n * b.cap);
    for (let c = 0; c < b.n; c++) for (let j = 0; j < b.cap; j++) { x[c * b.cap + j] = b.bioAt(l, c, j); g[c * b.cap + j] = b.growthAt(l, c, j); f[c * b.cap + j] = b.fitAt(l, c, j); }
    const L = b.layers[l];
    return { bio: bytes(x), growth: bytes(g), fit: bytes(f), necro: bytes(L.necro), doc: bytes(L.doc), ace: bytes(L.ace), so4: bytes(L.so4), o2: bytes(L.o2), no3: bytes(L.no3), fe2: bytes(L.fe2), fe3: bytes(L.fe3), bif: bytes(L.bif), h2loc: bytes(L.h2loc), amt: L.amt ? bytes(L.amt) : null };
  });
  return {
    cap: b.cap, slot: Array.from(b.slot), mode: Array.from(b.mode), traits: bytes(b.traits), gcp: Array.from(b.gcp), gq: bytes(b.gq), lastCause: Array.from(b.lastCause),
    buriedC: bytes(b.buriedC), events: bytes(b.events), hist: bytes(b.hist), reg: bytes(b.reg.subarray(0, b.regCount * RK)), ledger: bytes(b.ledger), rng: b.rngState(), inv: bytes(b.inventory()),
    rates: JSON.stringify(b.rates), modeBio: bytes(b.modeBio), pending: JSON.stringify({ ...b.pending, bury: Array.from(b.pending.bury), crust: Array.from(b.pending.crust) }), lay
  };
}
function ckBytes(ck: Checkpoint) {
  const f = (x: Record<string, { data: Uint8Array }>) => Object.keys(x).sort().map(k => [k, Buffer.from(x[k].data).toString('base64')]);
  return { hash: ck.meta.hash, steps: ck.meta.steps, simTime: ck.meta.simTime, rng: ck.meta.rng, fields: f(ck.fields), life: f(ck.life) };
}
const cfg = (over: Partial<RunConfig> = {}): RunConfig => ({ preset: 'prebiotic', seed: 'cap-a', dtYears: 1e6, N: 8, lambda: 1e-14, ...over });
/** 密な格納と疎な格納の 2 つの計算を同じ刻みで進め、毎刻み全部の状態を比べる。見たこと（容量の拡張・自然の絶滅・枠の再利用・層の間の移動・水平伝播）を返す */
function lockstep(over: Partial<RunConfig>, steps: number) {
  const d = LongRun.create(cfg(over), 'test'), s = LongRun.create(cfg({ ...over, sparse: true }), 'test');
  const seen = { grew: false, natural: 0, reused: false, deep: false, sed: false, hgt: 0, merges: 0, drops: 0, maxAlive: 0 };
  const cap0 = d.life.bio.cap;
  for (let k = 0; k < steps; k++) {
    d.step(); s.step();
    const D = d.life.bio, S = s.life.bio;
    expect(S.sp).toBe(true); expect(D.sp).toBe(false);
    expect(state(S)).toEqual(state(D));
    expect(bytes(s.life.amounts)).toBe(bytes(d.life.amounts));
    expect(ckBytes(s.checkpoint())).toEqual(ckBytes(d.checkpoint())); // 保存のバイト・環境のハッシュ
    const sm = D.summary(false);
    if (D.cap > cap0) seen.grew = true;
    seen.natural = sm.extinctNatural; seen.merges = sm.cap.merges; seen.drops = sm.cap.drops;
    if (sm.born > D.cap) seen.reused = true; // 生まれた系統の数が容量より多い＝空いた枠を使い直した
    seen.maxAlive = Math.max(seen.maxAlive, D.alive);
    for (let c = 0; c < D.n; c++) for (let j = 0; j < D.cap; j++) { if (D.bioAt(1, c, j) > 0) seen.deep = true; if (D.bioAt(2, c, j) > 0) seen.sed = true; }
    let h = 0; for (let i = 0; i < D.regCount; i++) if (D.reg[i * RK + RC.DONOR] > 0) h++;
    seen.hgt = h;
  }
  return { d, s, seen };
}

describe('S12.8：疎な格納の部品（SparseRows）', () => {
  const pool = (): SparsePool => ({ allocated: 0, max: 1e9, peak: 0 });
  it('密な配列と同じ値・j の昇順・0 は持たない', () => {
    const S = new SparseRows(3, false, pool(), () => { throw new Error('limit'); });
    const D = new Float64Array(3 * 10);
    const r = (k: number) => (Math.sin(k * 12.9898) * 43758.5453) % 1;
    for (let k = 0; k < 400; k++) {
      const c = Math.floor(Math.abs(r(k)) * 3), j = Math.floor(Math.abs(r(k + 1000)) * 10), v = r(k + 2000) < -0.3 ? 0 : r(k + 3000);
      S.set(c, j, v); D[c * 10 + j] = v;
    }
    for (let c = 0; c < 3; c++) {
      for (let j = 0; j < 10; j++) expect(S.get(c, j)).toBe(D[c * 10 + j] === 0 ? 0 : D[c * 10 + j]);
      const ix = Array.from(S.idx[c].subarray(0, S.len[c]));
      expect(ix).toEqual([...ix].sort((a, b) => a - b));
      for (let q = 0; q < S.len[c]; q++) expect(S.val[c][q]).not.toBe(0);
    }
    let e = 0; for (let i = 0; i < D.length; i++) if (D[i] !== 0) e++;
    expect(S.entries).toBe(e);
  });
  it('float32 の行は密な Float32Array と同じに丸める', () => {
    const S = new SparseRows(1, true, pool(), () => { throw new Error('limit'); });
    const D = new Float32Array(4);
    S.set(0, 2, 0.1); D[2] = 0.1; S.set(0, 1, 1e-50); D[1] = 1e-50; // 1e-50 は float32 で 0
    expect(S.get(0, 2)).toBe(D[2]); expect(S.get(0, 1)).toBe(0); expect(S.len[0]).toBe(1);
  });
  it('資源の上限：行の領域を広げる前に止める（共有の予算を超えて確保しない）', () => {
    const P: SparsePool = { allocated: 0, max: 6, peak: 0 };
    const A = new SparseRows(2, false, P, (need) => { throw new CapacityExhausted('memory', need); });
    const B = new SparseRows(2, true, P, (need) => { throw new CapacityExhausted('memory', need); });
    for (let j = 0; j < 4; j++) A.set(0, j, 1); // 行 0：領域 4
    expect(P.allocated).toBe(4);
    B.set(1, 0, 1); B.set(1, 1, 1); // 予算の残り 2：最小の 4 は取れないので、ちょうど必要な分（1、2）だけ広げる
    expect(P.allocated).toBe(6);
    const before = P.allocated;
    expect(() => { for (let j = 0; j < 8; j++) A.set(1, j, 1); }).toThrow(CapacityExhausted);
    expect(P.allocated).toBe(before); // 上限を超える確保はしていない
  });
});

describe('S12.8：疎な格納と密な格納の厳密な一致（参照計算）', () => {
  it('種 cap-a・cap-b：容量の拡張・自然の絶滅・枠の再利用・層の間の移動・水平伝播を含む 8 刻みで全部の状態・保存のバイトが一致', () => {
    for (const seed of ['cap-a', 'cap-b']) {
      const { seen } = lockstep({ seed, reference: true }, 8);
      expect(seen.grew).toBe(true);
      expect(seen.natural).toBeGreaterThan(0);
      expect(seen.reused).toBe(true);
      expect(seen.deep).toBe(true); expect(seen.sed).toBe(true);
      expect(seen.hgt).toBeGreaterThan(0);
    }
  }, 900000);
});

describe('S12.8：疎な格納と密な格納の厳密な一致（固定の容量 32：まとめ・容量による除去）', () => {
  it('種 cap-c：まとめ・容量による除去・枠の再利用を含む 12 刻みで全部の状態・保存のバイトが一致', () => {
    const { seen } = lockstep({ seed: 'cap-c' }, 12);
    expect(seen.merges).toBeGreaterThan(0);
    expect(seen.drops).toBeGreaterThan(0);
    expect(seen.reused).toBe(true);
  }, 900000);
});

describe('S12.8：保存→再開・上限での停止', () => {
  it('疎な格納の保存から密な格納で、密な格納の保存から疎な格納で続けても一致する', () => {
    const d = LongRun.create(cfg({ seed: 'cap-a', reference: true }), 'test');
    for (let k = 0; k < 5; k++) d.step();
    const ck = d.checkpoint();
    const s = LongRun.restore({ ...structuredClone(ck), meta: { ...structuredClone(ck.meta), config: { ...ck.meta.config, sparse: true } } }, 'test');
    expect(s.life.bio.sp).toBe(true);
    expect(state(s.life.bio)).toEqual(state(LongRun.restore(structuredClone(ck), 'test').life.bio)); // 読み込み直後（一時の状態は 0）
    for (let k = 0; k < 2; k++) { d.step(); s.step(); }
    expect(state(s.life.bio)).toEqual(state(d.life.bio));
    const ck2 = s.checkpoint();
    expect(ckBytes(ck2)).toEqual(ckBytes(d.checkpoint()));
    const d2 = LongRun.restore({ ...structuredClone(ck2), meta: { ...structuredClone(ck2.meta), config: { ...ck2.meta.config, sparse: false } } }, 'test');
    d2.step(); d.step();
    expect(state(d2.life.bio)).toEqual(state(d.life.bio));
  }, 900000);

  it('容量の上限で止まった疎な格納の計算は、密な格納と同じ刻み・同じチェックポイントで止まる', () => {
    const run = (sparse: boolean) => {
      const r = LongRun.create(cfg({ seed: 'cap-a', reference: true, refCapLimit: 64, sparse }), 'test');
      for (let k = 0; k < 12; k++) { try { r.step(); } catch (err) { if (err instanceof ReferenceStop) return err; throw err; } }
      return null;
    };
    const a = run(false), b = run(true);
    expect(a).not.toBeNull(); expect(b).not.toBeNull();
    expect(b!.step).toBe(a!.step);
    expect(b!.cause.what).toBe('lineage');
    expect(ckBytes(b!.checkpoint)).toEqual(ckBytes(a!.checkpoint));
  }, 900000);

  it('資源（格納の項目の領域）の上限：確保の前に CapacityExhausted("memory") で止まり、直前の刻みから上限を上げて続けた計算は止まらない計算と一致', () => {
    const lim = 20000; // 1 刻み目の後の領域 約 1.1 万・2 刻み目の後 約 3.4 万（scripts/sparse-bench.mts の cap-a）
    const lo = LongRun.create(cfg({ seed: 'cap-a', reference: true, sparse: true, sparseMaxEntries: lim }), 'test');
    let stop: ReferenceStop | null = null;
    for (let k = 0; k < 10 && !stop; k++) { try { lo.step(); } catch (err) { if (err instanceof ReferenceStop) stop = err; else throw err; } }
    expect(stop).not.toBeNull();
    expect(stop!.cause.what).toBe('memory');
    expect(stop!.checkpoint.meta.steps).toBeGreaterThanOrEqual(1);
    expect(lo.life.bio.spPool.allocated).toBeLessThanOrEqual(lim); // 上限を超えて確保していない
    const k0 = stop!.checkpoint.meta.steps;
    const hi = LongRun.create(cfg({ seed: 'cap-a', reference: true }), 'test');
    for (let k = 0; k < k0; k++) hi.step();
    expect(ckBytes(stop!.checkpoint)).toEqual(ckBytes(hi.checkpoint()));
    const ck = structuredClone(stop!.checkpoint); ck.meta.config.sparseMaxEntries = undefined;
    const re = LongRun.restore(ck, 'test');
    for (let k = 0; k < 2; k++) { re.step(); hi.step(); }
    expect(state(re.life.bio)).toEqual(state(hi.life.bio));
  }, 900000);

  it('密な格納の容量の拡張は、確保の前の見積もりが上限（memLimit）を超えると止まる', () => {
    const area = new Float64Array(4).fill(1);
    const b = new Biosphere(4, area, undefined, 2, { reference: true, memLimit: 3 * 16 * 4 * 2 });
    expect(b.cap).toBe(2);
    expect(() => (b as unknown as { grow(nc: number): void }).grow(4)).toThrow(CapacityExhausted);
    expect(b.cap).toBe(2); // 確保していない
  });
});
