import { describe, expect, it } from 'vitest';
import { LifeEngine, LIFE_DOMAIN_VERSION, HIST_MAX, HIST_K, EV_MAX, EV_K } from '../src/life/engine';
import { S_COUNT } from '../src/life/species';

// S12.18（チャッピーの「S12.17 中間レビュー」）：LifeEngine.checkFields の版ごとの必須の項目・型・長さ・値域の検証。
// 旧版の fixture は、各版の encode が書いた項目の集まり（git の各版の engine.ts・biosphere.ts の encode から）を、いまの大きさで作ったもの。

type F = Record<string, { type: string; data: Uint8Array }>;
const n = 6;
const f64 = (a: ArrayLike<number>) => ({ type: 'Float64Array', data: new Uint8Array(Float64Array.from(a).buffer) });
const f32 = (a: ArrayLike<number>) => ({ type: 'Float32Array', data: new Uint8Array(Float32Array.from(a).buffer) });
const current = (): F => new LifeEngine(n, new Array(n).fill(1e10)).encode();
const clone = (f: F): F => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { type: v.type, data: v.data.slice() }]));
const amounts = () => f64(Array.from({ length: n * S_COUNT }, (_, i) => (i % 7) * 1e-3));
/** 版1（Phase 2-1）：在庫・台帳（32）・歴史 */
const v1 = (): F => ({ amounts: amounts(), ledger: f64(new Array(32).fill(0)), history: f64(new Array(HIST_MAX * HIST_K).fill(0)) });
/** 版2（Phase 2-2）：台帳 64・自己複製系の記録・セルの自己複製系 */
const v2 = (): F => ({ ...v1(), ledger: f64(new Array(64).fill(0)), events: f64(new Array(EV_MAX * EV_K).fill(0)), rep: f32(new Array(n).fill(0)) });
const setF64 = (f: F, k: string, i: number, v: number) => { const a = new Float64Array(f[k].data.buffer.slice(0)); a[i] = v; f[k] = f64(a); };

describe('LifeEngine.checkFields：版ごとの必須の項目・型・値域（S12.18）', () => {
  it('現行の版の encode はそのまま通り、版を渡さなくても通る', () => {
    expect(LifeEngine.checkFields(n, current(), LIFE_DOMAIN_VERSION)).toBeNull();
    expect(LifeEngine.checkFields(n, current())).toBeNull();
  });
  it('旧版の fixture：版1・版2 はその版として通り、復元もできる。現行の版を名乗ると欠落としてエラー', () => {
    expect(LifeEngine.checkFields(n, v1(), 1)).toBeNull();
    expect(LifeEngine.checkFields(n, v1())).toBeNull();
    expect(LifeEngine.checkFields(n, v2(), 2)).toBeNull();
    expect(LifeEngine.checkFields(n, v2())).toBeNull();
    expect(() => new LifeEngine(n, new Array(n).fill(1e10), v1())).not.toThrow();
    expect(() => new LifeEngine(n, new Array(n).fill(1e10), v2())).not.toThrow();
    expect(LifeEngine.checkFields(n, v1(), 2)).toMatch(/台帳の長さ 32/);
    expect(LifeEngine.checkFields(n, v1(), LIFE_DOMAIN_VERSION)).toMatch(/台帳の長さ|events/);
    expect(LifeEngine.checkFields(n, v2(), LIFE_DOMAIN_VERSION)).toMatch(/evFounder/);
  });
  it('現行の版の項目の欠落は、旧版の補いとして読まずにエラー（版が分からないときも、ある項目から版の下限を推定）', () => {
    for (const k of ['events', 'rep', 'evFounder', 'history', 'bioSlot', 'bioLedger', 'bioNT', 'bioLayers', 'buriedCIdx']) {
      const f = current(); delete f[k];
      expect(LifeEngine.checkFields(n, f, LIFE_DOMAIN_VERSION), k).toMatch(k);
    }
    const f = current(); delete f.evFounder;                 // 版が分からなくても、生物圏があれば版3以降
    expect(LifeEngine.checkFields(n, f)).toMatch('evFounder');
    const g = current(); delete g.bioNT;                     // 層（版6以降）があれば bioNT（版4以降）が必須
    expect(LifeEngine.checkFields(n, g)).toMatch('bioNT');
    const h = v2(); delete h.rep;                            // events があれば版2以降：rep が必須
    expect(LifeEngine.checkFields(n, h)).toMatch('rep');
  });
  it('破損の注入：型・長さ・非有限・負の在庫・整数でない番号・不正な版を拒否する', () => {
    const cases: [string, (f: F) => void, RegExp][] = [
      ['在庫の NaN', f => setF64(f, 'amounts', 5, NaN), /amounts.*数値でない/],
      ['在庫の Infinity', f => setF64(f, 'amounts', 0, Infinity), /amounts.*数値でない/],
      ['負の在庫', f => setF64(f, 'amounts', 3, -1e-9), /負/],
      ['在庫の型', f => { f.amounts = { ...f.amounts, type: 'Float32Array' }; }, /型 Float32Array/],
      ['在庫の長さ', f => { f.amounts = f64(new Array(n * S_COUNT - 1).fill(0)); }, /格子と合いません/],
      ['台帳の NaN', f => setF64(f, 'ledger', 10, NaN), /ledger.*数値でない/],
      ['台帳の長さ', f => { f.ledger = f64(new Array(32).fill(0)); }, /台帳の長さ 32/],
      ['歴史の長さ', f => { f.history = f64(new Array(10).fill(0)); }, /history の長さ/],
      ['記録の Infinity', f => setF64(f, 'events', 2, -Infinity), /events.*数値でない/],
      ['rep の小数', f => { f.rep = f32([0, 1.5, 0, 0, 0, 0]); }, /rep のセル 1/],
      ['rep の範囲外', f => { f.rep = f32([0, 0, EV_MAX + 1, 0, 0, 0]); }, /rep のセル 2/],
      ['rep の長さ', f => { f.rep = f32([0, 0]); }, /rep の長さ/],
      ['rep の型', f => { f.rep = { ...f.rep, type: 'Float64Array' }; }, /rep の型/],
      ['創始の系統の負', f => setF64(f, 'evFounder', 0, -1), /evFounder/],
      ['バイト数の端数', f => { f.events = { type: 'Float64Array', data: new Uint8Array(12) }; }, /8 の倍数でない/]
    ];
    for (const [name, corrupt, msg] of cases) {
      const f = clone(current()); corrupt(f);
      expect(LifeEngine.checkFields(n, f, LIFE_DOMAIN_VERSION), name).toMatch(msg);
    }
    expect(LifeEngine.checkFields(n, current(), LIFE_DOMAIN_VERSION + 1)).toMatch(/版/);
    expect(LifeEngine.checkFields(n, current(), 0)).toMatch(/版/);
  });
  it('生物圏の中の破損（負の生物量）は Biosphere の読み込みが拒否する（checkFields とあわせて復元の失敗になる）', () => {
    const f = current();
    f.docIdx = f64([0]); f.docVal = f64([-1]);
    expect(LifeEngine.checkFields(n, f, LIFE_DOMAIN_VERSION)).toBeNull();
    expect(() => new LifeEngine(n, new Array(n).fill(1e10), f)).toThrow(/負/);
  });
});
