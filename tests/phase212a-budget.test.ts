import { describe, expect, it } from 'vitest';
import { checkRow, parseCli, runBudget, LIMITS, type BudgetOptions, type ElRow } from '../scripts/lib/global-budget';
import { EL, ELEMENTS, RES, RES_COUNT } from '../src/sim/elements';
import type { LongRun } from '../src/runner/long-run';

// Phase 2-12A S12.13（チャッピーの S12.12 レビューの追加修正）：世界全体の元素の収支のスクリプトが、初期行を含む非有限値・負の在庫・
// 初期の全体の不正・1 刻みも進まない停止を失敗にし、容量の停止を部分検証として完走と区別することの短い回帰テスト。
// あわせて、既知量の欠損の注入で検出の能力（と限界）を示す。

const base = (over: Partial<BudgetOptions> = {}): BudgetOptions => ({ label: 't', seed: 'cap-a', reference: false, steps: 2, N: 8, dtYears: 1e6, ...over });
const COLS = RES_COUNT + 1;
/** 環境の台帳の海水から元素 sym を mol だけ取り除く（基準は動かさない＝どこにも行かない欠損） */
const lose = (run: LongRun, sym: 'P' | 'Fe', mol: number) => { const e = EL[sym]; run.world.elements[e * COLS + RES.OCEAN] -= mol * ELEMENTS[e].mass / 1000; };

describe('S12.13：世界全体の元素の収支の検査', () => {
  it('壊していない計算は完走・失敗なし（P・Fe の残差は許容値以下）', () => {
    const r = runBudget(base());
    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.status).toBe('complete');
    expect(r.ranSteps).toBe(2);
    expect(r.worst.P.rel).toBeLessThan(1e-12);
    expect(r.worst.Fe.rel).toBeLessThan(1e-12);
    expect(r.judged.recordedOnly.length).toBeGreaterThan(0);
  }, 300000);
  it('初期行の非有限値（NaN・Infinity）を失敗にする（以前は後の行が有限なら NaN の比較が通っていた）', () => {
    const nan = runBudget(base({ injectRow: (k, row) => { if (k === 0) (row.P as ElRow).total = NaN; } }));
    expect(nan.ok).toBe(false);
    expect(nan.failures.some(f => f.startsWith('非有限値：P の全体（刻み 0'))).toBe(true);
    expect(nan.failures.some(f => f.startsWith('初期の全体が正の有限値ではない：P'))).toBe(true);
    const inf = runBudget(base({ injectRow: (k, row) => { if (k === 0) (row.Fe as ElRow).env['堆積物'] = Infinity; } }));
    expect(inf.ok).toBe(false);
    expect(inf.failures.some(f => f.startsWith('非有限値：Fe の 堆積物（刻み 0'))).toBe(true);
    // 判定しない元素（C など）の貯蔵庫・診断の非有限値も失敗にする
    const c = runBudget(base({ injectRow: (k, row) => { if (k === 1) (row.C as ElRow).biosphere = NaN; if (k === 2) (row.diag as Record<string, unknown>).nMismatchKg = -Infinity; } }));
    expect(c.failures.some(f => f.startsWith('非有限値：C の生物圏（刻み 1'))).toBe(true);
    expect(c.failures.some(f => f.startsWith('非有限値：診断 nMismatchKg（刻み 2'))).toBe(true);
  }, 300000);
  it('物理在庫の負の値を失敗にする（初期行を含む）', () => {
    const r = runBudget(base({ injectRow: (k, row) => { if (k === 0) (row.N as ElRow).env['大気'] = -1; if (k === 2) (row.S as ElRow).lifeEngine = -1e-3; } }));
    expect(r.failures.some(f => f.startsWith('負の在庫：N の 大気'))).toBe(true);
    expect(r.failures.some(f => f.startsWith('負の在庫：S の生命エンジン'))).toBe(true);
    expect(checkRow({ step: 5, ...Object.fromEntries(['C', 'H', 'N', 'O', 'P', 'S'].map(s => [s, undefined])) }).some(f => f.startsWith('行の欠落'))).toBe(true);
  }, 300000);
  it('既知量の欠損の注入：全体の 1e-6 は検出、生命の在庫と同じ量は 1e-9 の相対許容値では検出できない（検出の限界）', () => {
    const ref = runBudget(base({ steps: 1 }));
    const P0 = (ref.rows[0].P as ElRow).total!;
    const big = runBudget(base({ inject: (k, run) => { if (k === 1) lose(run, 'P', P0 * 1e-6); } }));
    expect(big.ok).toBe(false);
    expect(big.failures.some(f => f.startsWith('許容値超過：P の全体の相対残差'))).toBe(true);
    expect(big.worst.P.rel).toBeGreaterThan(9e-7);
    // 生命の P の在庫（生命エンジン＋生物圏）は全体の 1e-13 程度なので、生命の在庫をまるごと失っても相対残差は 1e-9 に届かない。
    // ただし生命の在庫に対する残差（relToLife）には現れる。独立した照合はチャッピーの S12.12 ②として別に設計する。
    const x = ref.rows[1].P as ElRow, lifeP = x.lifeEngine + x.biosphere;
    expect(lifeP / P0).toBeLessThan(1e-9);
    const small = runBudget(base({ steps: 1, inject: (k, run) => { if (k === 1) lose(run, 'P', lifeP); } }));
    expect(small.ok).toBe(true);
    expect(small.worst.P.relToLife).toBeGreaterThan(0.5);
  }, 300000);
  it('容量の停止：1 刻みも進まなければ失敗（status none）、途中なら部分検証（status partial）で完走と区別する', () => {
    const none = runBudget(base({ reference: true, steps: 12, over: { refCapLimit: 1 } }));
    expect(none.status).toBe('none');
    expect(none.ranSteps).toBe(0);
    expect(none.ok).toBe(false);
    expect(none.failures.some(f => f.startsWith('1 刻みも進まなかった'))).toBe(true);
    const part = runBudget(base({ reference: true, steps: 12, over: { refCapLimit: 64 } }));
    expect(part.status).toBe('partial');
    expect(part.ranSteps).toBeGreaterThan(0);
    expect(part.ranSteps).toBeLessThan(12);
    expect(part.stopped).toMatch(/^打ち切り/);
    expect(part.ok).toBe(true);
  }, 300000);
  it('引数の検証：安全な整数・実用上の上限・有限の正の dt', () => {
    expect(parseCli(['a', 'gb-a', 'fixed', '3', '8', '1e6'])).toMatchObject({ steps: 3, N: 8, dtYears: 1e6, reference: false });
    for (const args of [['a', 'gb-a', 'fixed', '0'], ['a', 'gb-a', 'fixed', '2.5'], ['a', 'gb-a', 'fixed', 'Infinity'], ['a', 'gb-a', 'fixed', 'NaN'], ['a', 'gb-a', 'fixed', ''],
      ['a', 'gb-a', 'fixed', String(LIMITS.steps + 1)], ['a', 'gb-a', 'fixed', '9007199254740993'], ['a', 'gb-a', 'fixed', '3', String(LIMITS.N + 1)], ['a', 'gb-a', 'fixed', '3', '1'],
      ['a', 'gb-a', 'fixed', '3', '8', '0'], ['a', 'gb-a', 'fixed', '3', '8', '1e10'], ['a', 'gb-a', 'x', '3'], ['', 'gb-a', 'fixed', '3'], ['a', 'gb-a', 'fixed', '3', '8', '1e6', 'extra'], ['a', 'gb-a', 'fixed', '3', '--x']])
      expect(() => parseCli(args)).toThrow(RangeError);
    expect(() => runBudget(base({ tolerance: NaN }))).toThrow(RangeError);
    expect(() => runBudget(base({ steps: 2 ** 53 }))).toThrow(RangeError);
  });
});
