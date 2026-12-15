/**
 * S12.37（チャッピー S12.36 項目2）：独立台帳の第 1 段（炭素の試作）の勘定の回帰テスト（scripts/lib/indep-ledger.ts）。
 * 在庫の合計と境界の流れの累積から残差を出すこと、非有限・負の在庫と流れを拒否すること。
 */
import { describe, it, expect } from 'vitest';
import { carbonResidual, sumStocks, netFlow, checkCalls, ledgerStatus, maxResiduals, finiteReplacer, LedgerError, type CStocks } from '../scripts/lib/indep-ledger';

const S = (o: Partial<CStocks> = {}): CStocks => ({ atmCO2: 10, oceanC: 100, atmCH4: 1, atmCO: 0, sedOrgC: 0, lifeEngine: 0, biosphere: 0, ch4InFlight: 0, ...o });
const F0 = { volcanic: 0, weathering: 0, abioticCH4: 0, siderite: 0 };

describe('S12.37 独立台帳（炭素）', () => {
  it('内部の移動だけなら残差 0', () => {
    const r = carbonResidual(S(), S({ atmCO2: 5, biosphere: 3, sedOrgC: 2 }), F0);
    expect(r.abs).toBe(0); expect(r.total0).toBe(111);
  });
  it('境界の流れ（火山 +・風化 −・非生物の CH₄ +・菱鉄鉱 −）を数える', () => {
    const f = { volcanic: 20, weathering: 5, abioticCH4: 2, siderite: 3 };
    expect(netFlow(f)).toBe(14);
    expect(carbonResidual(S(), S({ atmCO2: 24 }), f).abs).toBe(0);
    // 数え漏れの流れは残差に出る
    expect(carbonResidual(S(), S({ atmCO2: 24 }), { ...f, siderite: 0 }).abs).toBe(-3);
  });
  it('流れの途中の CH₄ も在庫に数える', () => {
    expect(sumStocks(S({ ch4InFlight: 4 }))).toBe(115);
  });
  it('非有限・負の在庫と流れを拒否する', () => {
    expect(() => carbonResidual(S(), S({ oceanC: NaN }), F0)).toThrow(/非有限/);
    expect(() => carbonResidual(S(), S({ biosphere: -1 }), F0)).toThrow(/負/);
    expect(() => carbonResidual(S(), S(), { ...F0, weathering: -1 })).toThrow(/流れ/);
  });
  // S12.38（チャッピー S12.37 項目4）：初期在庫の検査の欠陥（{...s0,...s} で s0 が上書きされていた）の回帰
  it('初期の在庫の非有限・負を、現在の在庫が正常でも拒否する', () => {
    expect(() => carbonResidual(S({ oceanC: NaN }), S(), F0)).toThrow(/初期の在庫 の oceanC が非有限/);
    expect(() => carbonResidual(S({ biosphere: -1 }), S(), F0)).toThrow(/初期の在庫 の biosphere が負/);
    expect(() => carbonResidual(S({ atmCO2: Infinity }), S(), F0)).toThrow(/初期の在庫/);
  });
  it('欠損キー・未知のキーを拒否する', () => {
    const { atmCO: _drop, ...rest } = S();
    expect(() => carbonResidual(rest as CStocks, S(), F0)).toThrow(/atmCO が欠損/);
    expect(() => carbonResidual(S(), rest as CStocks, F0)).toThrow(/在庫 のキー atmCO が欠損/);
    expect(() => carbonResidual(S(), { ...S(), extra: 1 } as CStocks, F0)).toThrow(/未知のキー extra/);
    const { siderite: _s, ...f } = F0;
    expect(() => carbonResidual(S(), S(), f as typeof F0)).toThrow(/siderite が欠損/);
  });
  it('合計の overflow を拒否する', () => {
    expect(() => carbonResidual(S({ atmCO2: 1.5e308, oceanC: 1.5e308 }), S(), F0)).toThrow(/overflow/);
    expect(() => carbonResidual(S(), S(), { ...F0, volcanic: 1.7e308, abioticCH4: 1.7e308 })).toThrow(/overflow/);
  });
  it('初期の在庫の合計が 0 なら相対残差は定義しない（絶対残差で見る）', () => {
    const Z = S({ atmCO2: 0, oceanC: 0, atmCH4: 0 });
    const r = carbonResidual(Z, S({ atmCO2: 0, oceanC: 0, atmCH4: 0, biosphere: 2 }), F0);
    expect(r.relDefined).toBe(false); expect(r.rel).toBeNull(); expect(r.abs).toBe(2);
    expect(carbonResidual(S(), S(), F0).relDefined).toBe(true);
  });
  // S12.39（チャッピー S12.38 項目3）
  it('有限の極小の初期合計と大きい残差の相対残差の overflow を拒否する（Infinity → JSON の null にしない）', () => {
    const tiny = S({ atmCO2: 5e-324, oceanC: 0, atmCH4: 0 });
    let err: unknown;
    try { carbonResidual(tiny, S({ atmCO2: 1e300, oceanC: 0, atmCH4: 0 }), F0); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LedgerError);
    expect((err as LedgerError).fault).toBe('overflow');
    expect((err as Error).message).toMatch(/相対残差が overflow/);
  });
  it('relDefined と rel の値が整合する（定義なら有限の数、未定義なら null）', () => {
    for (const r of [carbonResidual(S(), S({ atmCO2: 12 }), F0), carbonResidual(S({ atmCO2: 0, oceanC: 0, atmCH4: 0 }), S(), F0)]) {
      if (r.relDefined) { expect(typeof r.rel).toBe('number'); expect(Number.isFinite(r.rel)).toBe(true); }
      else expect(r.rel).toBeNull();
    }
  });
  it('期待在庫（初期 + 正味の流れ）が負なら異常（fault = negative-expected）', () => {
    let err: unknown;
    try { carbonResidual(S(), S(), { ...F0, weathering: 200 }); } catch (e) { err = e; }
    expect((err as LedgerError).fault).toBe('negative-expected');
    expect((err as Error).message).toMatch(/期待在庫が負/);
    // 0 ちょうどは許す（在庫が尽きた状態）
    expect(carbonResidual(S(), S({ atmCO2: 0, oceanC: 0, atmCH4: 0 }), { ...F0, weathering: 111 }).abs).toBe(0);
  });
  it('入力の欠陥・overflow の fault を区別する', () => {
    const f = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as LedgerError).fault; } return null; };
    expect(f(() => carbonResidual(S({ oceanC: NaN }), S(), F0))).toBe('input');
    expect(f(() => carbonResidual(S({ atmCO2: 1.5e308, oceanC: 1.5e308 }), S(), F0))).toBe('overflow');
  });
  it('呼出しの検査：非有限・years ≤ 0 は停止、years の和の不一致は異常、負の積分量は止めない', () => {
    const c = (o = {}) => ({ years: 250000, weathering: 1, abioticCH4: 0, photoActive: true, ...o });
    expect(checkCalls([c()], 250000)).toMatchObject({ error: null, mismatch: false });
    expect(checkCalls([c({ weathering: NaN })], 250000).error).toMatch(/weathering が非有限/);
    expect(checkCalls([c({ abioticCH4: Infinity })], 250000).error).toMatch(/abioticCH4 が非有限/);
    expect(checkCalls([c({ years: 0 })], 250000).error).toMatch(/years が正でない/);
    expect(checkCalls([c({ years: 125000 })], 250000)).toMatchObject({ error: null, mismatch: true });
    expect(checkCalls([c({ years: 125000 }), c({ years: 125000 })], 250000).mismatch).toBe(false);
    expect(checkCalls([], 250000).mismatch).toBe(true);
    expect(checkCalls([c({ weathering: -5 })], 250000)).toMatchObject({ error: null, mismatch: false });
  });
  it('終わりの状態：個別の負が正の累積に隠れても complete にしない・停止/例外/刻み不足/作業ツリーの変化を区別', () => {
    const base = { halted: null, stepsDone: 10, stepsPlanned: 10, negativeCount: 0, anomalyCount: 0, treeOk: true } as const;
    expect(ledgerStatus(base)).toBe('complete');
    expect(ledgerStatus({ ...base, negativeCount: 1 })).toBe('anomalous');
    expect(ledgerStatus({ ...base, anomalyCount: 1 })).toBe('anomalous');
    expect(ledgerStatus({ ...base, stepsDone: 9 })).toBe('incomplete');
    expect(ledgerStatus({ ...base, halted: 'stopped', stepsDone: 3 })).toBe('stopped');
    expect(ledgerStatus({ ...base, halted: 'error', stepsDone: 3 })).toBe('error');
    expect(ledgerStatus({ ...base, treeOk: false })).toBe('invalid-tree');
    expect(ledgerStatus({ ...base, halted: 'error', treeOk: false })).toBe('invalid-tree');
  });
  it('有効な行が 0 なら最大残差は null（0 にしない）', () => {
    expect(maxResiduals([])).toEqual({ maxAbs: null, maxAbsRel: null, validRows: 0 });
    expect(maxResiduals([{ abs: -3, rel: -0.1, relDefined: true }, { abs: 2, rel: 0.05, relDefined: true }])).toEqual({ maxAbs: 3, maxAbsRel: 0.1, validRows: 2 });
    expect(maxResiduals([{ abs: 1, rel: null, relDefined: false }]).maxAbsRel).toBeNull();
  });
  it('JSON で非有限の数を null にせず文字列で残す', () => {
    expect(JSON.parse(JSON.stringify({ a: NaN, b: Infinity, c: -Infinity, d: 1 }, finiteReplacer))).toEqual({ a: 'non-finite:NaN', b: 'non-finite:Infinity', c: 'non-finite:-Infinity', d: 1 });
  });
});
