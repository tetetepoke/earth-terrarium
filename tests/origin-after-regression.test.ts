/**
 * S12.39（チャッピー S12.38 項目1）：刻みの終わりの創始（SCIENCE_VERSION S12.4、BIO_DIAG.originOrder = 'after'）の回帰検査。
 * tests/origin-order.test.ts（最初の誕生・誕生より前の絶滅なし・旧順序との区別）に加えて：
 *  1. 全セルの B0 と資源の収支：発生を止めた計算（origin 'off'）と同じ刻みで比べ、誕生したセルだけ有機物（DOC + 化学の有機物の C）が
 *     創始の B0 の和だけ減り、系統の生物量 = B0、ほかのセルの化学の量と DOC はビット単位で同じ
 *  2. 複数創始：同じ刻みに 2 つ以上の発生（種 cap-z3、100 万年の刻み）でも、各系統の生物量 = その B0、セルの合計 = B0 の和
 *  3. 既存の生命がいる状態での創始：新しい系統は誕生の刻みで積分されない（系統の生物量 = B0）、誕生の時刻 = 刻みの終わり
 *  4. 固定の発生列の再生（origin 'replay'）：記録した列を適用すると、自然の発生の計算とビット単位で同じ状態（適用時刻 = 予定時刻）
 *  5. 保存・復元：誕生の直前・直後のチェックポイントから続けても、止めずに進めた計算とビット単位で同じ
 */
import { describe, it, expect } from 'vitest';
import { LongRun, type RunConfig } from '../src/runner/long-run';
import { BIO_DIAG, ORG, type OriginEvent } from '../src/life/biosphere';
import { SPECIES, S_COUNT } from '../src/life/species';

const cfgA: RunConfig = { preset: 'prebiotic', seed: 'subh-a', dtYears: 250000, N: 8, lambda: 1e-14 };

function withDiag<T>(o: Partial<typeof BIO_DIAG>, f: () => T): T {
  const save = { ...BIO_DIAG, originApplied: [...BIO_DIAG.originApplied] };
  Object.assign(BIO_DIAG, o);
  try { return f(); } finally { Object.assign(BIO_DIAG, save); }
}
type Bio = LongRun['life']['bio'];
/** 系統 id のセル c の生物量（全層の和、mol C/m²） */
function lineageIn(bio: Bio, id: number, c: number) {
  for (let j = 0; j < bio.slot.length; j++) if (bio.idOf(j) === id) { let s = 0; for (let l = 0; l < 3; l++) s += bio.bioAt(l, c, j); return s; }
  return NaN;
}
/** セル c の有機物の C（DOC + 化学の有機物の C、mol C/m²）：創始の consumeOrganics が取る在庫 */
function orgC(r: LongRun, c: number) {
  const A = r.life.amounts, doc = (r.life.bio as unknown as { doc: Float64Array }).doc;
  let s = doc[c]; for (const q of ORG) s += A[c * S_COUNT + q] * (SPECIES[q].atoms.C ?? 0);
  return s;
}
/** 丸めの誤差（相対 1e-12）まで等しい：創始の量は層への配分と取り込みで数 ulp ずれる */
const near = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThanOrEqual(1e-12 * Math.abs(want));
const totalBio = (r: LongRun) => { let s = 0; for (let c = 0; c < r.life.n; c++) s += r.life.bio.cellTotal(c); return s; };
/** 比較用の状態（化学の量・DOC・各セルの生物量・系統の記録） */
function state(r: LongRun) {
  const bio = r.life.bio;
  return {
    amounts: Array.from(r.life.amounts), doc: Array.from((bio as unknown as { doc: Float64Array }).doc),
    cells: Array.from({ length: r.life.n }, (_, c) => bio.cellTotal(c)), tree: JSON.stringify(bio.tree()), simTime: r.world.simTime,
  };
}

describe('S12.39 刻みの終わりの創始の回帰検査', () => {
  it('全セルの B0 と資源の収支（発生を止めた計算と同じ刻みで比べる）', () => {
    const log: OriginEvent[] = [];
    const res = withDiag({ originOrder: 'after' }, () => {
      const on = LongRun.create(cfgA, 'test'), off = LongRun.create(cfgA, 'test');
      for (let k = 0; k < 80; k++) {
        const n0 = log.length;
        BIO_DIAG.origin = 'normal'; BIO_DIAG.originLog = log; on.step();
        BIO_DIAG.origin = 'off'; BIO_DIAG.originLog = null; off.step();
        BIO_DIAG.origin = 'normal';
        const born = log.slice(n0).filter(e => (e.id ?? 0) > 0);
        if (born.length) return { on, off, born };
        expect(state(on)).toEqual(state(off)); // 誕生の前は同じ
      }
      return null;
    });
    expect(res).not.toBeNull();
    const { on, off, born } = res!;
    const b0ByCell = new Map<number, number>();
    for (const e of born) {
      b0ByCell.set(e.cell, (b0ByCell.get(e.cell) ?? 0) + e.b0!);
      expect(e.b0!).toBeGreaterThan(0);
      near(lineageIn(on.life.bio, e.id!, e.cell), e.b0!); // 系統の生物量 = B0（誕生の刻みで積分しない）
      expect(e.t).toBe(on.world.simTime);
    }
    const n = on.life.n, A1 = on.life.amounts, A0 = off.life.amounts;
    const d1 = (on.life.bio as unknown as { doc: Float64Array }).doc, d0 = (off.life.bio as unknown as { doc: Float64Array }).doc;
    for (let c = 0; c < n; c++) {
      const want = b0ByCell.get(c) ?? 0;
      if (want === 0) expect(on.life.bio.cellTotal(c)).toBe(0); else near(on.life.bio.cellTotal(c), want); // 生物量はこの刻みの創始の分だけ（ほかのセルは 0）
      if (want === 0) {
        // 誕生の無いセル：化学の量・DOC はビット単位で同じ
        for (let q = 0; q < S_COUNT; q++) expect(A1[c * S_COUNT + q]).toBe(A0[c * S_COUNT + q]);
        expect(d1[c]).toBe(d0[c]);
      } else {
        // 誕生のセル：有機物の C が B0 の和だけ減る（丸めは有機物の大きさの 1e-14 まで）
        const dOrg = orgC(off, c) - orgC(on, c);
        expect(Math.abs(dOrg - want)).toBeLessThanOrEqual(1e-14 * orgC(off, c) + 1e-9 * want);
      }
    }
  }, 120000);

  it('複数創始：同じ刻みに 2 つ以上の発生でも各系統の生物量 = その B0', () => {
    const log: OriginEvent[] = [];
    const r = withDiag({ originOrder: 'after', originLog: log }, () => {
      const run = LongRun.create({ preset: 'prebiotic', seed: 'cap-z3', dtYears: 1e6, N: 8, lambda: 1e-14 }, 'test');
      run.step();
      return run;
    });
    const born = log.filter(e => (e.id ?? 0) > 0);
    expect(born.length).toBeGreaterThanOrEqual(2);
    const byCell = new Map<number, number>();
    for (const e of born) {
      near(lineageIn(r.life.bio, e.id!, e.cell), e.b0!);
      byCell.set(e.cell, (byCell.get(e.cell) ?? 0) + e.b0!);
    }
    for (const [c, b] of byCell) near(r.life.bio.cellTotal(c), b);
  }, 120000);

  it('既存の生命がいる状態での創始：新しい系統は誕生の刻みで積分されない', () => {
    const log: OriginEvent[] = [];
    const found = withDiag({ originOrder: 'after', originLog: log }, () => {
      const r = LongRun.create(cfgA, 'test');
      for (let k = 0; k < 400; k++) {
        const had = totalBio(r) > 0, n0 = log.length;
        r.step();
        const born = log.slice(n0).filter(e => (e.id ?? 0) > 0);
        if (had && born.length) return { r, born };
      }
      return null;
    });
    expect(found).not.toBeNull();
    const { r, born } = found!;
    for (const e of born) {
      expect(e.t).toBe(r.world.simTime);
      near(lineageIn(r.life.bio, e.id!, e.cell), e.b0!);
      const rec = r.life.bio.tree().find(x => x.id === e.id)!;
      expect(rec.born).toBe(r.world.simTime);
      expect(rec.extinct).toBeNull();
    }
  }, 240000);

  it('固定の発生列の再生：自然の発生の計算とビット単位で同じ（適用時刻 = 予定時刻）', () => {
    const log: OriginEvent[] = [];
    const STEPS = 70;
    const a = withDiag({ originOrder: 'after', originLog: log }, () => { const r = LongRun.create(cfgA, 'test'); for (let k = 0; k < STEPS; k++) r.step(); return state(r); });
    expect(log.filter(e => (e.id ?? 0) > 0).length).toBeGreaterThan(0);
    const applied: OriginEvent[] = [];
    const b = withDiag({ originOrder: 'after', origin: 'replay', originLog: log.map(e => ({ ...e })), originApplied: applied }, () => {
      const r = LongRun.create(cfgA, 'test'); for (let k = 0; k < STEPS; k++) r.step(); return state(r);
    });
    expect(applied.length).toBe(log.length);
    for (const e of applied) expect(e.applied).toBe(e.t);
    expect(b).toEqual(a);
  }, 240000);

  it('保存・復元：誕生の直前・直後のチェックポイントから続けても同じ', () => {
    const log: OriginEvent[] = [];
    const STEPS = 70;
    const { ref, birthStep } = withDiag({ originOrder: 'after', originLog: log }, () => {
      const r = LongRun.create(cfgA, 'test'); let birthStep = -1;
      for (let k = 0; k < STEPS; k++) { const n0 = log.length; r.step(); if (birthStep < 0 && log.length > n0) birthStep = k; }
      return { ref: state(r), birthStep };
    });
    expect(birthStep).toBeGreaterThan(0);
    for (const cut of [birthStep, birthStep + 1]) { // cut 刻み進めて保存（birthStep：誕生の刻みの直前、+1：直後）
      const got = withDiag({ originOrder: 'after' }, () => {
        const r = LongRun.create(cfgA, 'test');
        for (let k = 0; k < cut; k++) r.step();
        const r2 = LongRun.restore(r.checkpoint(), 'test');
        for (let k = cut; k < STEPS; k++) r2.step();
        return state(r2);
      });
      expect(got).toEqual(ref);
    }
  }, 300000);
});
