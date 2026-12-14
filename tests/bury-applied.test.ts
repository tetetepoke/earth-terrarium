import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { RES, RES_COUNT, EL } from '../src/sim/elements';

// S12.22（チャッピーの「S12.21 中間レビュー」項目3）：埋没の要求・実移動・未充足を分けて記録し、
// 全 7 元素（C,H,N,O,P,S,Fe）の台帳の前後の在庫で、作られたり消えたりしていないことを確かめる。
// 注意：これは applyLifeExchange の 1 回の呼び出しの中の台帳の収支の確認で、全球（生命エンジンを含む）の保存の証明ではない。
const COLS = RES_COUNT + 1;
const YR = 31557600;
const ELS = [EL.C, EL.H, EL.N, EL.O, EL.P, EL.S, EL.Fe];
const MM = [0.012011, 0.001008, 0.0140067, 0.015999, 0.030974, 0.03206, 0.055845];

function setup(seed: string) {
  const w = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: 8 }), sim = new Simulation(w);
  sim.stepGeo(1e6 * YR);
  return { w, sim };
}
/** 元素ごとの、台帳の貯蔵庫（総量の基準の列を除く）の合計と堆積物 [kg] */
function ledger(w: ReturnType<typeof generateWorld>) {
  return ELS.map(e => { let s = 0; for (let r = 0; r < RES_COUNT; r++) s += w.elements[e * COLS + r]; return { sum: s, sed: w.elements[e * COLS + RES.SEDIMENT] }; });
}
function check(w: ReturnType<typeof generateWorld>, sim: Simulation, before: ReturnType<typeof ledger>, bury: number[]) {
  const after = ledger(w), lb = sim.lastBury;
  for (let k = 0; k < 7; k++) {
    // 要求・実移動・未充足の関係
    expect(lb.req[k]).toBe(bury[k] > 0 ? bury[k] : 0);
    expect(lb.moved[k]).toBeGreaterThanOrEqual(0);
    expect(lb.moved[k]).toBeLessThanOrEqual(lb.req[k] * (1 + 1e-12));
    expect(Math.abs(lb.req[k] - lb.moved[k] - lb.short[k])).toBeLessThanOrEqual(1e-9 * Math.max(1, lb.req[k]));
    // 堆積物は実際に動いた量だけ増える（要求の量ではない）
    const dSed = after[k].sed - before[k].sed, tol = 1e-12 * Math.max(1, Math.abs(before[k].sum));
    expect(Math.abs(dSed - lb.moved[k] * MM[k])).toBeLessThanOrEqual(tol);
    // C・H・N・O・S は台帳の中の移動（海・大気 → 堆積物）なので合計は変わらない。P・Fe は生命 → 堆積物で、台帳は動いた量だけ増える
    const dSum = after[k].sum - before[k].sum;
    if (ELS[k] === EL.P || ELS[k] === EL.Fe) expect(Math.abs(dSum - lb.moved[k] * MM[k])).toBeLessThanOrEqual(tol);
    else expect(Math.abs(dSum)).toBeLessThanOrEqual(tol);
  }
}

describe('S12.22：埋没の要求・実移動・未充足と、全 7 元素の台帳の前後の在庫', () => {
  it('供給が十分：実移動＝要求、未充足 0、applied.buryC＝要求', () => {
    const { w, sim } = setup('bury22a');
    const bury = [1e12, 1.8e12, 2e11, 5e11, 1e10, 5e9, 3e9], before = ledger(w);
    const a = sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury }, 1);
    check(w, sim, before, bury);
    for (const k of [0, 2, 3, 4, 5, 6]) expect(sim.lastBury.short[k]).toBe(0);
    // 水素：元素の台帳の海・大気・堆積物の H は 0（水の H は台帳で数えていない）ので、埋没の H は 1 mol も動かず全部が未充足になる。
    // 現状の記録（S12.22 で見つけた。科学の扱いは別候補としてチャッピーに相談中。変わったらこのテストで気づけるように）
    expect(w.elements[EL.H * COLS + RES.OCEAN]).toBe(0);
    expect(sim.lastBury.moved[1]).toBe(0); expect(sim.lastBury.short[1]).toBe(1.8e12);
    expect(a.buryC).toBe(1e12); expect(a.buryReqC).toBe(1e12); expect(a.buryShortC).toBe(0);
  }, 120000);

  it('炭素・窒素・硫黄が不足：実移動は台帳にあった量まで、未充足を記録、堆積物は実移動の分だけ増える', () => {
    const { w, sim } = setup('bury22b');
    // 台帳の海の炭素 1000 kg・大気の炭素 500 kg・海の窒素 10 kg・海の硫黄 0 kg にする（不足を起こすための試験の状態）
    w.elements[EL.C * COLS + RES.OCEAN] = 1000; w.elements[EL.C * COLS + RES.ATMOSPHERE] = 500;
    w.elements[EL.N * COLS + RES.OCEAN] = 10; w.elements[EL.S * COLS + RES.OCEAN] = 0;
    const bury = [1e12, 1.8e12, 2e11, 5e11, 1e10, 5e9, 3e9], before = ledger(w);
    const a = sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury }, 1);
    check(w, sim, before, bury);
    const lb = sim.lastBury;
    expect(lb.moved[0] * MM[0]).toBeCloseTo(1500, 6); // 海 1000 kg ＋ 大気 500 kg
    expect(lb.moved[2] * MM[2]).toBeCloseTo(10, 9);
    expect(lb.moved[5]).toBe(0); expect(lb.short[5]).toBe(5e9);
    expect(w.elements[EL.C * COLS + RES.OCEAN]).toBe(0); expect(w.elements[EL.C * COLS + RES.ATMOSPHERE]).toBe(0);
    expect(a.buryC).toBeCloseTo(1500 / MM[0], 6);
    expect(a.buryReqC).toBe(1e12);
    expect(a.buryShortC).toBeCloseTo(1e12 - 1500 / MM[0], 0);
    // 台帳に足りなくても P・Fe は生命が持っている分なので要求どおり堆積物へ
    expect(lb.short[4]).toBe(0); expect(lb.short[6]).toBe(0);
  }, 120000);

  it('要求ゼロ（全要素 0）：何も動かず、applied の埋没は 0', () => {
    const { w, sim } = setup('bury22c');
    const bury = [0, 0, 0, 0, 0, 0, 0], before = ledger(w);
    const a = sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury }, 1);
    check(w, sim, before, bury);
    const after = ledger(w);
    for (let k = 0; k < 7; k++) { expect(after[k].sum).toBe(before[k].sum); expect(after[k].sed).toBe(before[k].sed); }
    expect(a.buryC).toBe(0); expect(a.buryReqC).toBe(0); expect(a.buryShortC).toBe(0);
  }, 120000);

  it('前の呼び出しの記録は次の呼び出しで消える（埋没の無い交換でも 0 に戻る）', () => {
    const { sim } = setup('bury22d');
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury: [1e12, 0, 0, 0, 0, 0, 0] }, 1);
    expect(sim.lastBury.req[0]).toBe(1e12);
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0 }, 1);
    expect(sim.lastBury.req[0]).toBe(0); expect(sim.lastBury.moved[0]).toBe(0);
  }, 120000);
});
