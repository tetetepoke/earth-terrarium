import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { physicsHash } from '../src/sim/history';
import { InvalidLifeExchange, LifeExchangeApplyFailed, validateLifeExchange } from '../src/sim/life-exchange';
import { coupledStep } from '../src/runner/coupled-step';
import { LongRun, type RunConfig } from '../src/runner/long-run';
import { EL, RES, RES_COUNT } from '../src/sim/elements';

// S12.24（チャッピーの「S12.23 中間レビュー」項目2）：生命 → 環境の交換は入口で全体を検証し、不正なら状態を 1 つも変えずに拒否する。
// - 部分適用（長さ不正の bury の正の要素だけ動く・orgC の検査が移動の後・無条件の addSedimentOrganic）が起きないこと
// - 拒否は例外として Worker・PC・LongRun へ伝わり、LongRun は続き・保存（checkpoint）を拒否すること
// - 正常な入力は以前と同じ計算（指紋は tests/science-fingerprint.test.ts で一致を確認）
// 注意：異常な経路の安全の修正で、正常な交換の科学計算の式は変えていない。全球の保存の証明ではない。
const YR = 31557600;
const ok7 = () => [1e9, 1.8e9, 2e8, 5e8, 1e7, 5e6, 0];

function setup(seed: string) {
  const w = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: 8 }), sim = new Simulation(w);
  sim.stepGeo(1e6 * YR);
  // 放出の速さ・堆積物の在庫が 0 ばかりだと「変わらない」の検査が弱いので、正常な交換を一度通しておく
  sim.applyLifeExchange({ co2: -1e10, h2: -1e8, p: 1e6, ch4: 1e8, n2: -1e9, o2: 1e7, orgC: 5e8, pyr: 1e6, feox: 1e7, bury: ok7(), crust: [1e6, 1e6], nchem: [1e5, 1e4, 1e4, 1e3] }, 1);
  return { w, sim };
}

/** 環境の関連する在庫・化学の状態のすべて（元素の台帳・w.carbon・chemState・大気の質量・物理のハッシュ・化学の数値の内部状態） */
function snapshot(sim: Simulation) {
  const w = sim.world, chem: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sim.chemistry as unknown as Record<string, unknown>)) {
    if (typeof v === 'number') chem[k] = Object.is(v, -0) ? '-0' : Number.isNaN(v) ? 'NaN' : v;
    else if (ArrayBuffer.isView(v) && !(v instanceof DataView)) chem[k] = Array.from(v as unknown as ArrayLike<number>);
  }
  return {
    elements: Array.from(w.elements), carbon: Array.from(w.carbon), chemState: Array.from(w.chemState), dryAtm: w.params.dryAtmosphereMass,
    hash: physicsHash(w), chem, pScav: sim.pScavenged, n2Short: sim.n2Shortfall, tau: sim.chemistry.tau
  };
}

const base = { co2: 0, h2: 0, p: 0 };
const sparse = (): number[] => { const a = ok7(); delete (a as unknown as Record<number, number>)[3]; return a; };
const INVALID: [string, unknown, number?][] = [
  ['bury の長さが 3（以前は先頭 3 要素を動かした）', { ...base, bury: [1e9, 1e9, 1e9] }],
  ['bury の長さが 6（以前は先頭 6 要素を動かした）', { ...base, bury: [1e12, 1.8e12, 2e11, 5e11, 1e10, 5e9] }],
  ['bury の長さが 8', { ...base, bury: [...ok7(), 1] }],
  ['bury が疎配列', { ...base, bury: sparse() }],
  ['bury が配列ではない', { ...base, bury: { 0: 1, length: 7 } }],
  ['bury に負', { ...base, bury: [1e9, -1, 0, 0, 0, 0, 0] }],
  ['bury に NaN', { ...base, bury: [1e9, NaN, 0, 0, 0, 0, 0] }],
  ['bury に Infinity', { ...base, bury: [Infinity, 0, 0, 0, 0, 0, 0] }],
  ['bury に文字列', { ...base, bury: [1e9, '1', 0, 0, 0, 0, 0] }],
  ['orgC が NaN（以前は比較をすり抜けた）', { ...base, orgC: NaN, bury: ok7() }],
  ['orgC が Infinity', { ...base, orgC: Infinity, bury: ok7() }],
  ['orgC が負', { ...base, orgC: -1, bury: ok7() }],
  ['orgC が bury[0] を超える（以前は移動の後で検査）', { ...base, orgC: 2e9, bury: ok7() }],
  ['orgC があるのに bury が無い（以前は未検査で addSedimentOrganic）', { ...base, orgC: 1e9 }],
  ['co2 が NaN', { ...base, co2: NaN, bury: ok7() }],
  ['h2 が欠落', { co2: 0, p: 0, bury: ok7() }],
  ['ch4 が Infinity', { ...base, ch4: Infinity }],
  ['o2 が NaN', { ...base, o2: NaN }],
  ['n2 が文字列', { ...base, n2: '1' }],
  ['feox が負', { ...base, feox: -1 }],
  ['pyr が NaN', { ...base, pyr: NaN }],
  ['crust の長さが 1', { ...base, crust: [1] }],
  ['crust に負', { ...base, crust: [1, -1] }],
  ['nchem の長さが 3', { ...base, nchem: [1, 1, 1] }],
  ['nchem に NaN', { ...base, nchem: [1, NaN, 0, 0] }],
  ['dtYears が NaN', { ...base, bury: ok7() }, NaN],
  ['dtYears が負', { ...base, bury: ok7() }, -1],
  ['交換が null', null],
  // S12.25（チャッピー S12.24 項目2）
  ['orgC が bury[0] を相対 1e-13 超える（以前の許容 1e-12 では通り、超過分が大気化学の埋没有機炭素へ入った）', { ...base, orgC: 1e9 * (1 + 1e-13), bury: ok7() }],
  ['C = 0 なのに orgC > 0（以前は 1e-300 の加算で通った）', { ...base, orgC: 1e-301, bury: [0, 0, 0, 0, 0, 0, 0] }],
  ['bury[0] が MAX_VALUE 付近で orgC > bury[0]（以前は bury[0]×(1+1e-12) が Infinity になり何でも通った）', { ...base, orgC: Number.MAX_VALUE, bury: [Number.MAX_VALUE * (1 - 1e-14), 0, 0, 0, 0, 0, 0] }],
  ['dtYears = 0 で h2 が 0 でない（速さに換算できず失われていた）', { ...base, h2: -1e8 }, 0],
  ['dtYears = 0 で ch4 が 0 でない', { ...base, ch4: 1e8 }, 0],
  ['dtYears = 0 で o2 が 0 でない', { ...base, o2: 1e7 }, 0],
  ['極端に小さい dtYears で h2 / dtYears が overflow', { ...base, h2: -1e10 }, 1e-310],
  ['feox × P_FE_KD が overflow', { ...base, feox: 1e305 }],
  ['正常な部分と不正な部分の混在（正常な co2・bury も反映しない）', { co2: -1e12, h2: -1e9, p: 1e6, ch4: 1e9, n2: -1e10, o2: 1e9, orgC: 5e8, pyr: 1e6, feox: 1e7, bury: ok7(), crust: [1e6, 1e6], nchem: [1, 1, 1, NaN] }],
];

describe('S12.24：交換の入口での全体の事前検証', () => {
  it('validateLifeExchange：正常な入力は理由なし、drainExchange の形（型付き配列）も通る', () => {
    expect(validateLifeExchange({ ...base, bury: ok7() }, 1)).toEqual([]);
    expect(validateLifeExchange({ ...base, orgC: 1e9, bury: Float64Array.from(ok7()), crust: new Float64Array(2), nchem: [0, 0, 0, 0] }, 1)).toEqual([]);
    expect(validateLifeExchange({ ...base, bury: [-0, 0, 0, 0, 0, 0, 0] }, 0)).toEqual([]); // −0 と 0 は要求 0
    expect(validateLifeExchange({ ...base, orgC: 1e9, bury: ok7() }, 1)).toEqual([]); // orgC = bury[0] はちょうど通る
    expect(validateLifeExchange({ ...base, orgC: 1e9 * (1 + 1e-13), bury: ok7() }, 1).length).toBe(1); // S12.25：丸めの許容は無い
    expect(validateLifeExchange({ ...base, h2: 0, ch4: 0, o2: 0, bury: ok7() }, 0)).toEqual([]); // dtYears = 0 でも速さの量が 0 なら通る
    expect(validateLifeExchange({ ...base, orgC: 0 }, 1)).toEqual([]); // orgC 0 なら bury は要らない
  });

  for (const [name, f, dt] of INVALID) {
    it(`不正：${name} → 例外、環境の在庫・化学の状態は 1 ビットも変わらない`, () => {
      const { sim } = setup('xval');
      const before = snapshot(sim);
      let err: unknown = null;
      try { sim.applyLifeExchange(f as never, dt ?? 1); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(InvalidLifeExchange);
      expect((err as InvalidLifeExchange).reasons.length).toBeGreaterThan(0);
      expect(sim.lastBury.rejected).toEqual((err as InvalidLifeExchange).reasons);
      expect(snapshot(sim)).toEqual(before);
    }, 120000);
  }

  it('拒否の後の正常な交換は、拒否の無い場合と同じ結果（拒否が状態を残さない）', () => {
    const a = setup('xval-seq'), b = setup('xval-seq');
    expect(() => a.sim.applyLifeExchange({ ...base, orgC: 2e9, bury: ok7() }, 1)).toThrow(InvalidLifeExchange);
    const ex = () => ({ co2: -1e10, h2: -1e8, p: 1e6, orgC: 5e8, bury: ok7() });
    const ra = a.sim.applyLifeExchange(ex(), 1), rb = b.sim.applyLifeExchange(ex(), 1);
    expect(ra).toEqual(rb);
    expect(a.sim.lastBury.rejected).toBeNull();
    expect(snapshot(a.sim)).toEqual(snapshot(b.sim));
  }, 120000);

  it('coupledStep：不正な交換は guard の無い呼び出し（PC・LongRun）へ例外として伝わる', () => {
    const run = LongRun.create(cfg('xval-run'), 'test');
    (run.life as unknown as { drainExchange: () => unknown }).drainExchange = () => ({ ...base, orgC: NaN, bury: ok7() });
    expect(() => coupledStep(run.sim, run.life, 1e6 * YR, true)).toThrow(InvalidLifeExchange);
  }, 240000);

  it('LongRun：不正な交換で broken になり、続きの step と保存（checkpoint）を拒否する', () => {
    const run = LongRun.create(cfg('xval-run2'), 'test');
    run.step(); // 正常な 1 刻み
    expect(() => run.checkpoint()).not.toThrow();
    (run.life as unknown as { drainExchange: () => unknown }).drainExchange = () => ({ ...base, bury: [1, 1, 1] });
    expect(() => run.step()).toThrow(InvalidLifeExchange);
    expect(run.broken).toMatch(/交換が不正/);
    expect(() => run.step()).toThrow(/状態が壊れています/);
    expect(() => run.checkpoint()).toThrow(/保存できません/);
  }, 240000);

  it('Worker 型の guard（生命だけ止める）：例外は guard に届き、交換は反映されない', () => {
    const run = LongRun.create(cfg('xval-run3'), 'test');
    (run.life as unknown as { drainExchange: () => unknown }).drainExchange = () => ({ ...base, co2: -1e12, bury: [1e9, 0, 0, 0, 0, 0] });
    const caught: unknown[] = [];
    const guard = <T>(f: () => T, fb: T): T => { try { return f(); } catch (e) { caught.push(e); return fb; } };
    // 交換の状態不変は上の不正の各ケースで確かめた。ここでは例外が guard に届くこと（Worker はここで生命を止め、保存を lifeLost で拒否する）
    coupledStep(run.sim, run.life, 1e6 * YR, true, guard);
    expect(caught.length).toBe(1);
    expect(caught[0]).toBeInstanceOf(InvalidLifeExchange);
    expect(run.sim.lastBury.rejected?.some(r => r.includes('bury の長さ'))).toBe(true);
  }, 240000);
});


describe('S12.25：状態との和の overflow・診断の区別（チャッピー S12.24 項目2）', () => {
  const COLS = RES_COUNT + 1;
  const STATE: [string, (sim: Simulation) => void, Record<string, unknown>][] = [
    ['大気の炭素が MAX_VALUE 付近 + 正の co2', sim => { sim.world.carbon[0] = Number.MAX_VALUE; }, { ...base, co2: 1e300 }],
    ['堆積物の有機炭素が MAX_VALUE 付近 + orgC', sim => { sim.world.chemState[0] = Number.MAX_VALUE; }, { ...base, orgC: 1e300, bury: [1e300, 0, 0, 0, 0, 0, 0] }],
    ['堆積物の黄鉄鉱が MAX_VALUE 付近 + pyr', sim => { sim.world.chemState[3] = Number.MAX_VALUE; }, { ...base, pyr: 1e300 }],
    ['台帳の堆積物の P が MAX_VALUE 付近 + bury[4]', sim => { sim.world.elements[EL.P * COLS + RES.SEDIMENT] = Number.MAX_VALUE; }, { ...base, bury: [0, 0, 0, 0, 1e305, 0, 0] }],
  ];
  for (const [name, prep, f] of STATE) {
    it(`有限の入力でも状態との和が有限でない：${name} → 例外、状態は変わらない`, () => {
      const { sim } = setup('xval-ovf');
      prep(sim);
      const before = snapshot(sim);
      expect(() => sim.applyLifeExchange(f as never, 1)).toThrow(/有限でない/);
      expect(snapshot(sim)).toEqual(before);
    }, 120000);
  }

  it('拒否したとき、診断の値は直前に反映した交換のまま（0 で上書きしない）で、番号と状態で拒否と区別できる', () => {
    const { sim } = setup('xval-diag');
    const lb = sim.lastBury;
    expect(lb.status).toBe('applied');
    const okSeq = lb.seq;
    expect(lb.appliedSeq).toBe(okSeq);
    const req = Array.from(lb.req), moved = Array.from(lb.moved), carbon = { ...lb.carbon };
    expect(req[0]).toBeGreaterThan(0);
    expect(() => sim.applyLifeExchange({ ...base, orgC: 2e9, bury: ok7() }, 1)).toThrow(InvalidLifeExchange);
    expect(lb.status).toBe('rejected');
    expect(lb.seq).toBe(okSeq + 1);
    expect(lb.appliedSeq).toBe(okSeq);                 // 値は番号 okSeq の交換のもの
    expect(lb.rejected?.length).toBeGreaterThan(0);
    expect(Array.from(lb.req)).toEqual(req);           // 0 で上書きしていない
    expect(Array.from(lb.moved)).toEqual(moved);
    expect({ ...lb.carbon }).toEqual(carbon);
    sim.applyLifeExchange({ ...base }, 1);
    expect(lb.status).toBe('applied');
    expect(lb.appliedSeq).toBe(okSeq + 2);
    expect(lb.rejected).toBeNull();
  }, 120000);
});

describe('S12.26：同じ貯蔵庫への複数フラックスの累積の overflow・確定の順序（チャッピー S12.25 項目2）', () => {
  const COLS = RES_COUNT + 1, MAX = Number.MAX_VALUE;
  // 個々のフラックスは元の在庫に足しても有限（S12.25 の個別の検査は通る）が、同じ貯蔵庫へ順に足すと有限でない。
  // しかも実際に動く量が要求量どおり（元の在庫が十分）なので、検査が無ければ本当に Infinity になるケース
  const CASES: [string, (sim: Simulation) => void, Record<string, unknown>, [number, number, number][]][] = [
    ['総量の基準の P へ p（addOcean）と bury[4]（addSediment）', sim => { sim.world.elements[EL.P * COLS + RES_COUNT] = MAX * (1 - 2e-4); },
      { ...base, p: 1e306, bury: [0, 0, 0, 0, 1e306, 0, 0] }, [[EL.P, RES_COUNT, 1e306 * 0.030974]]],
    ['堆積物の N へ bury[2] と nchem[1]（どちらも海 → 堆積物、海の N は十分）', sim => { sim.world.elements[EL.N * COLS + RES.SEDIMENT] = MAX * (1 - 1e-4); sim.world.elements[EL.N * COLS + RES.OCEAN] = 1e305; },
      { ...base, bury: [0, 0, 1e306, 0, 0, 0, 0], nchem: [0, 1e306, 0, 0] }, [[EL.N, RES.SEDIMENT, 1e306 * 0.0140067]]],
  ];
  for (const [name, prep, f, singles] of CASES) {
    it(`個別では有限・累積では有限でない：${name} → 例外、状態は変わらない（検査を外すと本当に Infinity になる）`, () => {
      const { sim } = setup('xval-cum');
      prep(sim);
      const M = sim.world.elements;
      for (const [e, r, kg] of singles) expect(Number.isFinite(M[e * COLS + r] + kg)).toBe(true); // 1 本ずつなら有限
      const before = snapshot(sim), lb = sim.lastBury, applied0 = lb.appliedSeq;
      expect(() => sim.applyLifeExchange(f as never, 1)).toThrow(/累積.*有限でない/);
      expect(snapshot(sim)).toEqual(before);
      expect(lb.status).toBe('rejected'); expect(lb.appliedSeq).toBe(applied0);
      // 対照：検査を外して適用すると、台帳に有限でない値が入る（＝この検査が無ければ見逃していた）
      (sim as unknown as { lifeExchangeOverflow: () => string[] }).lifeExchangeOverflow = () => [];
      sim.applyLifeExchange(f as never, 1);
      expect(Array.from(M).some(v => !Number.isFinite(v))).toBe(true);
    }, 120000);
  }

  it('正常な交換（現実の大きさ）は累積の検査を通る', () => {
    const { sim } = setup('xval-cum-ok');
    expect(() => sim.applyLifeExchange({ co2: -1e10, h2: -1e8, p: 1e6, n2: 1e9, orgC: 5e8, feox: 1e7, bury: ok7(), nchem: [1e5, 1e4, 1e4, 1e3] }, 1)).not.toThrow();
    expect(sim.lastBury.status).toBe('applied');
  }, 120000);

  it('適用の途中で例外が出たら status は failed、appliedSeq は前のまま（成功の表示を残さない）', () => {
    const { sim } = setup('xval-fail');
    const lb = sim.lastBury, applied0 = lb.appliedSeq;
    const chem = sim.chemistry as unknown as { updateTau: () => void };
    chem.updateTau = () => { throw new Error('注入した失敗'); };
    expect(() => sim.applyLifeExchange({ ...base, orgC: 5e8, bury: ok7() }, 1)).toThrow('注入した失敗');
    expect(lb.status).toBe('failed');
    expect(lb.seq).toBe(applied0 + 1);
    expect(lb.appliedSeq).toBe(applied0);
    expect(lb.rejected?.[0]).toMatch(/適用の途中の例外/);
  }, 120000);
});

describe('S12.27：適用の途中の失敗での診断の値（チャッピー S12.26 項目1）', () => {
  const diag = (sim: Simulation) => {
    const lb = sim.lastBury;
    return { req: Array.from(lb.req), moved: Array.from(lb.moved), short: Array.from(lb.short), carbon: { ...lb.carbon }, ledgerReady: lb.ledgerReady, n2Short: sim.n2Shortfall, pScav: sim.pScavenged };
  };
  it('正常な交換 → 適用の途中の失敗：診断の値は前に成功した交換のまま（appliedSeq と一致）、status は failed', () => {
    const { sim } = setup('xval-fail-diag');
    // 正常な交換（窒素の台帳の不足と吸着が出る大きさ）
    sim.applyLifeExchange({ ...base, orgC: 5e8, n2: 1e9, feox: 1e7, bury: ok7() }, 1);
    const lb = sim.lastBury, okSeq = lb.appliedSeq, before = diag(sim);
    expect(lb.status).toBe('applied'); expect(okSeq).toBe(lb.seq);
    expect(before.req[0]).toBe(1e9);
    // 次の交換は要求の値が違う（失敗の途中まで書いた値が残れば検出できる）。適用の最後（updateTau）で例外を注入
    const chem = sim.chemistry as unknown as { updateTau: () => void };
    const orig = chem.updateTau; chem.updateTau = () => { throw new Error('注入した途中の失敗'); };
    const f2 = { ...base, orgC: 2e9, n2: -3e9, feox: 3e7, bury: [3e9, 5e9, 7e8, 2e9, 4e7, 2e7, 0] };
    expect(() => sim.applyLifeExchange(f2, 1)).toThrow(LifeExchangeApplyFailed);
    // 置き場には今回の途中までの値が入っている（＝以前の実装なら lastBury がこの値になっていた）
    const stage = (sim as unknown as { exchangeStage: { req: Float64Array } }).exchangeStage;
    expect(stage.req[0]).toBe(3e9);
    expect(lb.status).toBe('failed'); expect(lb.seq).toBe(okSeq + 1); expect(lb.appliedSeq).toBe(okSeq);
    expect(lb.rejected?.[0]).toMatch(/適用の途中の例外.*注入した途中の失敗/);
    expect(diag(sim)).toEqual(before);
    // 同じ交換が成功すれば、その値で確定する
    chem.updateTau = orig;
    sim.applyLifeExchange(f2, 1);
    expect(lb.status).toBe('applied'); expect(lb.appliedSeq).toBe(okSeq + 2); expect(lb.req[0]).toBe(3e9);
  }, 120000);
  it('理由が空の例外でも、失敗の理由は空にならない', () => {
    const { sim } = setup('xval-fail-empty');
    (sim.chemistry as unknown as { updateTau: () => void }).updateTau = () => { throw new Error(''); };
    let err: unknown;
    try { sim.applyLifeExchange({ ...base }, 1); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LifeExchangeApplyFailed);
    expect((err as Error).message).toMatch(/理由の無い例外/);
    expect(sim.lastBury.rejected?.[0]).toMatch(/理由の無い例外/);
  }, 120000);
  it('LongRun：理由が空の例外で止まっても broken は空でなく、続き・保存を拒否する', () => {
    const run = LongRun.create(cfg('xval-lr-empty'), 'test');
    (run.sim as unknown as { applyLifeExchange: () => void }).applyLifeExchange = () => { throw new Error(''); };
    expect(() => run.step()).toThrow();
    expect(run.broken).toMatch(/理由の無い例外/);
    expect(() => run.step()).toThrow(/状態が壊れています/);
    expect(() => run.checkpoint()).toThrow(/状態が壊れています/);
  }, 120000);
});

function cfg(seed: string): RunConfig { return { preset: 'prebiotic', seed, dtYears: 1e6, N: 8, lambda: 1e-14 }; }

// S12.28（チャッピー S12.27 項目1）：途中の失敗の注入を、最後の updateTau だけでなく「最初の台帳の移動の直後」と「複数の貯蔵庫の移動の途中」でも行う。
// 状態が実際に途中まで変わったこと（部分変更）・診断の値が前の成功のまま・保存（LongRun の checkpoint）の拒否・最後の正常な保存からの復元の一致を確かめる。
// あわせて、診断の値が「どの交換のものか」の読み出し（exchangeDiagnostics）と、pScavenged が前の交換の値のまま残る既存の動作の明示を確かめる。
type Ledger = { addOcean: (...a: unknown[]) => number; addSediment: (...a: unknown[]) => number; moveElement: (...a: unknown[]) => number; addReservoir: (...a: unknown[]) => unknown };
const LEDGER_FNS = ['addOcean', 'addSediment', 'moveElement', 'addReservoir'] as const;
/** 台帳を変える呼び出し（addOcean・addSediment・moveElement・addReservoir）を数え、pred が真になった呼び出しで例外を投げる（それまでの呼び出しは本当に反映される）。戻り値で元に戻す */
function armLedgerFailure(sim: Simulation, pred: (fn: string, args: unknown[], n: number) => boolean, message = '注入した台帳の移動の失敗') {
  const m = sim.minerals as unknown as Ledger, keep: Partial<Ledger> = {}, log: string[] = [];
  let n = 0;
  for (const k of LEDGER_FNS) {
    const orig = m[k].bind(m) as (...a: unknown[]) => never;
    keep[k] = m[k] as never;
    (m as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { n++; if (pred(k, a, n)) { log.push(`${k}#${n}:throw`); throw new Error(message); } log.push(`${k}#${n}`); return orig(...a); };
  }
  return { log, restore: () => { for (const k of LEDGER_FNS) (m as unknown as Record<string, unknown>)[k] = keep[k]; } };
}
const fullEx = () => ({ co2: -2e10, h2: -2e8, p: 2e6, ch4: 2e8, n2: -2e9, o2: 2e7, orgC: 1e9, pyr: 2e6, feox: 2e7, bury: [2e9, 3.6e9, 4e8, 1e9, 2e7, 1e7, 0], crust: [2e6, 2e6], nchem: [2e5, 2e4, 2e4, 2e3] });

describe('S12.28：台帳の移動の途中の失敗の注入（チャッピー S12.27 項目1）', () => {
  const diag = (sim: Simulation) => {
    const lb = sim.lastBury;
    return { req: Array.from(lb.req), moved: Array.from(lb.moved), short: Array.from(lb.short), carbon: { ...lb.carbon }, ledgerReady: lb.ledgerReady, n2Short: sim.n2Shortfall, pScav: sim.pScavenged, pSeq: sim.pScavengedSeq };
  };
  const POINTS: [string, (fn: string, a: unknown[], n: number) => boolean, (log: string[]) => void][] = [
    ['最初の台帳の移動の直後（2 回目の台帳の呼び出しで失敗）', (_f, _a, n) => n === 2, log => expect(log).toEqual(['addOcean#1', expect.stringMatching(/#2:throw$/)])],
    ['複数の貯蔵庫の移動の途中（埋没の N：C・H を堆積物へ動かした後）', (f, a) => f === 'moveElement' && a[0] === EL.N && a[2] === RES.SEDIMENT && (a[1] as number) === RES.OCEAN && (a[3] as number) === 4e8 * 0.0140067,
      log => { expect(log.filter(s => s.endsWith(':throw'))).toHaveLength(1); expect(log.length).toBeGreaterThan(5); }],
  ];
  for (const [name, pred, checkLog] of POINTS) it(`${name}：状態は途中まで変わり、診断の値は前の成功のまま、status は failed、exchangeDiagnostics は前回成功の値と示す`, () => {
    const { sim } = setup('xval-mid-' + name.length);
    const okSeq = sim.lastBury.appliedSeq, before = diag(sim), s0 = snapshot(sim);
    expect(sim.exchangeDiagnostics().valuesFrom).toBe('latest');
    const arm = armLedgerFailure(sim, pred);
    let err: unknown;
    try { sim.applyLifeExchange(fullEx(), 1); } catch (e) { err = e; } finally { arm.restore(); }
    expect(err).toBeInstanceOf(LifeExchangeApplyFailed);
    checkLog(arm.log);
    // 部分変更：元素の台帳は途中まで変わっている（注入より前の移動は本当に反映された）
    const s1 = snapshot(sim);
    expect(s1.elements).not.toEqual(s0.elements);
    expect(s1.carbon).not.toEqual(s0.carbon); // CO₂ は台帳の移動より前に反映される
    // 診断の値は前の成功のまま
    expect(sim.lastBury.status).toBe('failed'); expect(sim.lastBury.appliedSeq).toBe(okSeq); expect(sim.lastBury.seq).toBe(okSeq + 1);
    expect(diag(sim)).toEqual(before);
    const d = sim.exchangeDiagnostics();
    expect(d.valuesFrom).toBe('previous-success');
    expect(d.label).toMatch(new RegExp(`#${okSeq + 1}）は適用の途中で失敗。表示は前回成功した交換（#${okSeq}）の値`));
  }, 120000);

  it('LongRun：複数の貯蔵庫の移動の途中の失敗で broken、checkpoint を拒否。最後の正常な checkpoint から続けると注入しない対照と同じ', () => {
    const c = cfg('xval-mid-lr');
    const A = LongRun.create(c, 'test'); for (let i = 0; i < 4; i++) A.step();
    const B = LongRun.create(c, 'test'); B.step(); B.step();
    const ck = structuredClone(B.checkpoint());
    // 3 刻み目の交換で、埋没の H（C の後）の移動の所で失敗させる
    const sim = B.sim, orig = sim.applyLifeExchange.bind(sim);
    let fired = 0, partial = false;
    (sim as unknown as { applyLifeExchange: typeof orig }).applyLifeExchange = (f, dt) => {
      const e0 = Array.from(sim.world.elements);
      const arm = armLedgerFailure(sim, (fn, a) => fn === 'moveElement' && a[0] === EL.H && a[2] === RES.SEDIMENT);
      try { return orig(f, dt); } catch (e) { if (arm.log.some(s => s.endsWith(':throw'))) { fired++; partial = Array.from(sim.world.elements).some((v, i) => v !== e0[i]); } throw e; } finally { arm.restore(); }
    };
    expect(() => B.step()).toThrow(LifeExchangeApplyFailed);
    expect(fired).toBe(1); expect(partial).toBe(true);
    expect(B.broken).toMatch(/注入した台帳の移動の失敗/);
    expect(() => B.checkpoint()).toThrow(/保存できません/);
    expect(() => B.step()).toThrow(/状態が壊れています/);
    const C = LongRun.restore(ck, 'test'); C.step(); C.step();
    expect(C.steps).toBe(A.steps);
    expect(physicsHash(C.sim.world)).toBe(physicsHash(A.sim.world));
    expect(JSON.stringify(C.checkpoint().life)).toBe(JSON.stringify(A.checkpoint().life));
  }, 600000);

  it('pScavenged：feox があり吸着が 0 の交換では前の値のまま残り、pScavengedSeq と exchangeDiagnostics で前の交換の値と分かる', () => {
    const { sim } = setup('xval-pscav');
    sim.applyLifeExchange({ ...base, feox: 1e7 }, 1);
    const seq1 = sim.lastBury.appliedSeq, v1 = sim.pScavenged;
    expect(v1).toBeGreaterThan(0);
    expect(sim.pScavengedSeq).toBe(seq1);
    expect(sim.exchangeDiagnostics().pScavengedFrom).toBe('this-exchange');
    // 海のリンを 0 にして、feox はあるが吸着が 0 の交換（take = 0）
    const pKg = sim.minerals.mass(EL.P, RES.OCEAN);
    sim.minerals.moveElement(EL.P, RES.OCEAN, RES.SEDIMENT, pKg);
    expect(sim.minerals.mass(EL.P, RES.OCEAN)).toBe(0);
    sim.applyLifeExchange({ ...base, feox: 1e7 }, 1);
    expect(sim.lastBury.appliedSeq).toBe(seq1 + 1);
    expect(sim.pScavenged).toBe(v1);            // 既存の動作（数値は変えていない）
    expect(sim.pScavengedSeq).toBe(seq1);       // その値は前の交換のもの
    const d = sim.exchangeDiagnostics();
    expect(d.valuesFrom).toBe('latest'); expect(d.pScavengedFrom).toBe('earlier-exchange');
    expect(d.pLabel).toMatch(new RegExp(`交換 #${seq1} の値（その後の交換では吸着が 0`));
    // feox の無い交換では 0 に決め直す（今回の値）
    sim.applyLifeExchange({ ...base }, 1);
    expect(sim.pScavenged).toBe(0); expect(sim.pScavengedSeq).toBe(seq1 + 2); expect(sim.exchangeDiagnostics().pScavengedFrom).toBe('this-exchange');
  }, 120000);

  it('拒否・成功前：exchangeDiagnostics の区別', () => {
    const w = generateWorld('xval-diag0', { ...presetById('prebiotic')!.params, gridResolution: 8 }), sim = new Simulation(w);
    expect(sim.exchangeDiagnostics().valuesFrom).toBe('none');
    expect(() => sim.applyLifeExchange({ ...base, bury: [1, 1, 1] }, 1)).toThrow(InvalidLifeExchange);
    expect(sim.exchangeDiagnostics().valuesFrom).toBe('none');
    sim.applyLifeExchange({ ...base }, 1);
    expect(sim.exchangeDiagnostics().valuesFrom).toBe('latest');
    expect(() => sim.applyLifeExchange({ ...base, bury: [1, 1, 1] }, 1)).toThrow(InvalidLifeExchange);
    const d = sim.exchangeDiagnostics();
    expect(d.valuesFrom).toBe('previous-success'); expect(d.label).toMatch(/は拒否。表示は前回成功した交換/);
  }, 120000);
});

describe('S12.28：例外の理由の文字列化の失敗（チャッピー S12.27 項目2）', () => {
  const evil = () => { const e = new Error('x'); Object.defineProperty(e, 'message', { get() { throw new Error('getter の失敗'); } }); return e; };
  it('failureReason：message の getter・toString が例外を投げても、空でない文字列を返し例外を出さない', async () => {
    const { failureReason } = await import('../src/sim/failure-reason');
    expect(failureReason(evil())).toMatch(/理由を文字列にできない例外（Error）/);
    expect(failureReason(Object.create(null))).toMatch(/理由を文字列にできない例外（object）/);
    expect(failureReason({ toString() { throw new Error('t'); } })).toMatch(/理由を文字列にできない例外/);
    expect(failureReason(new Error(''))).toMatch(/理由の無い例外（Error）/);
    expect(failureReason('  ')).toMatch(/理由の無い例外（string）/);
    expect(failureReason(new Error('ふつう'))).toBe('ふつう');
  });
  it('LongRun：文字列化できない例外でも broken が立ち、続き・保存を拒否する', () => {
    const run = LongRun.create(cfg('xval-lr-evil'), 'test');
    (run.sim as unknown as { applyLifeExchange: () => void }).applyLifeExchange = () => { throw evil(); };
    let threw = false; try { run.step(); } catch { threw = true; } // toThrow は message を読むので使わない
    expect(threw).toBe(true);
    expect(run.broken).toMatch(/理由を文字列にできない例外/);
    expect(() => run.checkpoint()).toThrow(/状態が壊れています/);
  }, 120000);
  it('Simulation：文字列化できない例外でも status は failed、理由は空でない', () => {
    const { sim } = setup('xval-sim-evil');
    (sim.chemistry as unknown as { updateTau: () => void }).updateTau = () => { throw evil(); };
    expect(() => sim.applyLifeExchange({ ...base }, 1)).toThrow(LifeExchangeApplyFailed);
    expect(sim.lastBury.status).toBe('failed');
    expect(sim.lastBury.rejected?.[0]).toMatch(/理由を文字列にできない例外/);
  }, 120000);
});
