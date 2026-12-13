import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { RES, RES_COUNT, EL } from '../src/sim/elements';

// S12.23（チャッピーの「S12.22 中間レビュー」項目1・3）：
// - 負・非有限の埋没の要求は動かさず不正として数える。台帳の初期化前でも要求を記録する（要求 0 に見えない）
// - bury[0]（有機炭素＋菱鉄鉱の炭素）の未充足を比で按分せず、それぞれの取りうる範囲だけを記録する
// - 供給ゼロ・部分不足・十分、海 → 大気のフォールバック、複数刻みで、要求/適用/未充足が閉じること
// - 誤差は全球の在庫ではなく、移動量と浮動小数点の分解能（ulp）を基準に評価する
// 注意：式は変えていない（診断の記録だけ）。全球（生命エンジンを含む）の保存の証明ではない。
const COLS = RES_COUNT + 1;
const YR = 31557600;
const MM_C = 0.012011;
const ulp = (x: number) => { x = Math.abs(x); return x > 0 ? 2 ** (Math.floor(Math.log2(x)) - 52) : Number.MIN_VALUE; };
const ix = (e: number, r: number) => e * COLS + r;

function setup(seed: string) {
  const w = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: 8 }), sim = new Simulation(w);
  sim.stepGeo(1e6 * YR);
  return { w, sim };
}
/** 移動量基準の許容：移動に関わる貯蔵庫の ulp の数倍（丸め）＋ 移動量の 1e-14 */
const tolMove = (movedKg: number, ...inv: number[]) => 4 * Math.max(...inv.map(ulp)) + 1e-14 * Math.abs(movedKg);

describe('S12.23：不正な埋没の要求と未初期化の台帳', () => {
  it('負・NaN・Infinity の要素は動かさず、件数を lastBury.invalid に数える（台帳は変わらない）', () => {
    const { w, sim } = setup('bury23a');
    const before = Float64Array.from(w.elements);
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury: [-1e12, NaN, Infinity, -0, 0, -5, -Infinity] }, 1);
    expect(sim.lastBury.invalid).toBe(5); // −1e12・NaN・Infinity・−5・−Infinity（−0 と 0 は要求 0 で不正ではない）
    for (let k = 0; k < 7; k++) { expect(sim.lastBury.req[k]).toBe(0); expect(sim.lastBury.moved[k]).toBe(0); }
    expect(Array.from(w.elements)).toEqual(Array.from(before));
  }, 120000);

  it('長さが 7 でない・有機炭素が C の要求を超える要求は不正として数える', () => {
    const { sim } = setup('bury23b');
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury: [1, 1, 1] }, 1);
    expect(sim.lastBury.invalid).toBe(1);
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, orgC: 2e9, bury: [1e9, 0, 0, 0, 0, 0, 0] }, 1);
    expect(sim.lastBury.invalid).toBe(1);
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, orgC: 1e9, bury: [1e9, 0, 0, 0, 0, 0, 0] }, 1);
    expect(sim.lastBury.invalid).toBe(0);
  }, 120000);

  it('台帳が未初期化でも要求を記録し、全部を未充足にする（何も動かない）', () => {
    const { w, sim } = setup('bury23c');
    const keep = w.elements[ix(EL.O, RES_COUNT)];
    w.elements[ix(EL.O, RES_COUNT)] = 0; // initialized は酸素の総量の基準で判定する
    expect(sim.minerals.initialized).toBe(false);
    const before = Float64Array.from(w.elements), bury = [1e12, 1e10, 1e9, 1e11, 1e8, 1e8, 1e8];
    const a = sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, orgC: 4e11, bury }, 1);
    expect(sim.lastBury.ledgerReady).toBe(false);
    for (let k = 0; k < 7; k++) { expect(sim.lastBury.req[k]).toBe(bury[k]); expect(sim.lastBury.moved[k]).toBe(0); expect(sim.lastBury.short[k]).toBe(bury[k]); }
    expect(a.buryReqC).toBe(1e12); expect(a.buryC).toBe(0); expect(a.buryShortC).toBe(1e12);
    expect(Array.from(w.elements)).toEqual(Array.from(before));
    w.elements[ix(EL.O, RES_COUNT)] = keep;
  }, 120000);
});

describe('S12.23：炭素の埋没を有機炭素と菱鉄鉱に分けた記録（按分しない）', () => {
  const orgC = 3e11, sidC = 7e11, bury = [orgC + sidC, 0, 0, 0, 0, 0, sidC];

  function run(oceanKg: number, atmKg: number, seed: string) {
    const { w, sim } = setup(seed);
    w.elements[ix(EL.C, RES.OCEAN)] = oceanKg; w.elements[ix(EL.C, RES.ATMOSPHERE)] = atmKg;
    const sed0 = w.elements[ix(EL.C, RES.SEDIMENT)], co2Atm0 = w.carbon[0], chemOrg0 = w.chemState[0];
    const a = sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, orgC, bury }, 1);
    const lb = sim.lastBury, lc = lb.carbon;
    // 要求の内訳
    expect(lc.orgReq).toBe(orgC); expect(lc.sidReq).toBeCloseTo(sidC, 0);
    // 台帳の海・大気から動いた量の合計＝実移動。未充足＝要求 − 実移動
    expect(lc.fromOcean + lc.fromAtm).toBeCloseTo(lb.moved[0], 0);
    expect(Math.abs(lb.req[0] - lb.moved[0] - lb.short[0])).toBeLessThanOrEqual(1e-9 * lb.req[0]);
    // 範囲：下限 ≤ 上限、有機炭素と菱鉄鉱の下限・上限の和が未充足をはさむ
    expect(lc.orgShortMin).toBeLessThanOrEqual(lc.orgShortMax); expect(lc.sidShortMin).toBeLessThanOrEqual(lc.sidShortMax);
    expect(lc.orgShortMin + lc.sidShortMax).toBeCloseTo(lb.short[0], 0); expect(lc.orgShortMax + lc.sidShortMin).toBeCloseTo(lb.short[0], 0);
    // 移動量基準：堆積物の増え方＝実移動（全球の在庫ではなく移動量と ulp で比べる）
    const dSed = w.elements[ix(EL.C, RES.SEDIMENT)] - sed0, mk = lb.moved[0] * MM_C;
    expect(Math.abs(dSed - mk)).toBeLessThanOrEqual(tolMove(mk, sed0, sed0 + mk));
    // 大気化学の埋没有機炭素（O₂ を使う元）には、台帳の不足に関係なく要求の orgC が足される（現行の式。候補は別実験で比べる）
    expect(lc.orgToChem).toBe(orgC); expect(w.chemState[0] - chemOrg0).toBeCloseTo(orgC, -1);
    // 台帳の大気から動いても、大気化学の CO₂（w.carbon[0]）は減らない（既知の不一致の記録）
    expect(w.carbon[0]).toBe(co2Atm0);
    return { lb, lc, a };
  }

  it('供給が十分：未充足 0、範囲も 0、海からだけ動く', () => {
    const { lb, lc } = run(1e20, 1e18, 'bury23d');
    expect(lb.short[0]).toBe(0); expect(lc.fromAtm).toBe(0);
    expect(lc.orgShortMin).toBe(0); expect(lc.orgShortMax).toBe(0); expect(lc.sidShortMin).toBe(0); expect(lc.sidShortMax).toBe(0);
  }, 120000);

  it('部分不足（海 → 大気のフォールバックあり）：未充足がどちらの分かは範囲でだけ示す', () => {
    // 海 1.2e9 kg ＋ 大気 0.6e9 kg ＝ 1.8e9 kg ≈ 1.5e11 mol。要求 1e12 mol → 未充足 ≈ 8.5e11 mol（菱鉄鉱 7e11 より大きい）
    const { lb, lc } = run(1.2e9, 0.6e9, 'bury23e');
    expect(lc.fromOcean * MM_C).toBeCloseTo(1.2e9, -1); expect(lc.fromAtm * MM_C).toBeCloseTo(0.6e9, -1);
    const s = lb.short[0];
    expect(s).toBeCloseTo(1e12 - 1.8e9 / MM_C, -2);
    expect(lc.orgShortMin).toBeCloseTo(s - sidC, -2); expect(lc.orgShortMax).toBeCloseTo(orgC, 0); // 有機炭素の未充足は 1.5e11〜3e11 mol
    expect(lc.sidShortMin).toBeCloseTo(s - orgC, -2); expect(lc.sidShortMax).toBeCloseTo(sidC, 0);
  }, 120000);

  it('部分不足（未充足が有機炭素の要求より小さい）：有機炭素の未充足の下限は 0', () => {
    const need = 1e12 * MM_C; // 1.2e10 kg
    const { lb, lc } = run(need - 1e9, 0, 'bury23f'); // 不足 1e9 kg ≈ 8.3e10 mol
    expect(lb.short[0]).toBeCloseTo(1e9 / MM_C, -2);
    expect(lc.orgShortMin).toBe(0); expect(lc.orgShortMax).toBeCloseTo(lb.short[0], 0);
    expect(lc.sidShortMin).toBe(0); expect(lc.sidShortMax).toBeCloseTo(lb.short[0], 0);
  }, 120000);

  it('供給ゼロ：何も動かず全部が未充足、範囲は要求の全体', () => {
    const { lb, lc, a } = run(0, 0, 'bury23g');
    expect(lb.moved[0]).toBe(0); expect(lb.short[0]).toBe(orgC + sidC); expect(a.buryC).toBe(0);
    expect(lc.orgShortMin).toBe(orgC); expect(lc.orgShortMax).toBe(orgC); expect(lc.sidShortMin).toBeCloseTo(sidC, 0); expect(lc.sidShortMax).toBeCloseTo(sidC, 0);
    // 鉄は生命が持っている分なので、炭素が無くても要求どおり堆積物へ（菱鉄鉱の Fe と C の比はここで崩れる：記録として残す）
    expect(lb.moved[6]).toBe(sidC);
  }, 120000);
});

describe('S12.23：複数の刻みでの要求・実移動・未充足の累積（移動量基準の誤差）', () => {
  it('海の炭素が途中で尽きる 6 回：累積の req − moved = short、堆積物の増え方＝累積の実移動（ulp の範囲）', () => {
    const { w, sim } = setup('bury23h');
    w.elements[ix(EL.C, RES.OCEAN)] = 2.5e10; w.elements[ix(EL.C, RES.ATMOSPHERE)] = 5e9;
    const bury = [1e12, 0, 0, 0, 0, 0, 0]; // 1 回 1.2e10 kg
    let req = 0, moved = 0, short = 0, atm = 0, tolSum = 0;
    const sed0 = w.elements[ix(EL.C, RES.SEDIMENT)];
    for (let i = 0; i < 6; i++) {
      const s0 = w.elements[ix(EL.C, RES.SEDIMENT)];
      sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, orgC: 1e12, bury }, 1);
      const lb = sim.lastBury;
      req += lb.req[0]; moved += lb.moved[0]; short += lb.short[0]; atm += lb.carbon.fromAtm;
      const mk = lb.moved[0] * MM_C, s1 = w.elements[ix(EL.C, RES.SEDIMENT)];
      const t = tolMove(mk, s0, s1); tolSum += t;
      expect(Math.abs(s1 - s0 - mk)).toBeLessThanOrEqual(t);
    }
    expect(req).toBe(6e12);
    expect(moved * MM_C).toBeCloseTo(3e10, -1); // 海 2.5e10 ＋ 大気 5e9 kg を使い切る
    expect(atm * MM_C).toBeCloseTo(5e9, -1);
    expect(Math.abs(req - moved - short)).toBeLessThanOrEqual(1e-9 * req);
    expect(Math.abs(w.elements[ix(EL.C, RES.SEDIMENT)] - sed0 - moved * MM_C)).toBeLessThanOrEqual(tolSum + 1e-12 * moved * MM_C);
    expect(w.elements[ix(EL.C, RES.OCEAN)]).toBe(0); expect(w.elements[ix(EL.C, RES.ATMOSPHERE)]).toBe(0);
  }, 120000);

  it('浮動小数点の分解能：堆積物の在庫の ulp より小さい移動は丸めで消える（全球の在庫基準の許容誤差では見逃す例）', () => {
    const { w, sim } = setup('bury23i');
    const sed = w.elements[ix(EL.C, RES.SEDIMENT)];
    expect(sed).toBeGreaterThan(0);
    const u = ulp(sed), tiny = 0.25 * u / MM_C; // ulp の 1/4 の kg に当たる mol
    sim.applyLifeExchange({ co2: 0, h2: 0, p: 0, bury: [tiny, 0, 0, 0, 0, 0, 0] }, 1);
    // 台帳の記録では動いたことになる（海から引いた量は海の在庫で丸められる）が、堆積物の在庫は 1 ulp 未満なので変わらないことがある
    expect(sim.lastBury.moved[0]).toBe(tiny);
    const d = w.elements[ix(EL.C, RES.SEDIMENT)] - sed;
    expect(Math.abs(d - tiny * MM_C)).toBeLessThanOrEqual(u); // 誤差は ulp 以内（移動量に比べると最大 100%）
  }, 120000);
});
