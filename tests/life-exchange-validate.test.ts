import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';
import { physicsHash } from '../src/sim/history';
import { InvalidLifeExchange, validateLifeExchange } from '../src/sim/life-exchange';
import { coupledStep } from '../src/runner/coupled-step';
import { LongRun, type RunConfig } from '../src/runner/long-run';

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
  ['正常な部分と不正な部分の混在（正常な co2・bury も反映しない）', { co2: -1e12, h2: -1e9, p: 1e6, ch4: 1e9, n2: -1e10, o2: 1e9, orgC: 5e8, pyr: 1e6, feox: 1e7, bury: ok7(), crust: [1e6, 1e6], nchem: [1, 1, 1, NaN] }],
];

describe('S12.24：交換の入口での全体の事前検証', () => {
  it('validateLifeExchange：正常な入力は理由なし、drainExchange の形（型付き配列）も通る', () => {
    expect(validateLifeExchange({ ...base, bury: ok7() }, 1)).toEqual([]);
    expect(validateLifeExchange({ ...base, orgC: 1e9, bury: Float64Array.from(ok7()), crust: new Float64Array(2), nchem: [0, 0, 0, 0] }, 1)).toEqual([]);
    expect(validateLifeExchange({ ...base, bury: [-0, 0, 0, 0, 0, 0, 0] }, 0)).toEqual([]); // −0 と 0 は要求 0
    expect(validateLifeExchange({ ...base, orgC: 1e9 * (1 + 1e-13), bury: ok7() }, 1)).toEqual([]); // 丸めの差は許す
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

function cfg(seed: string): RunConfig { return { preset: 'prebiotic', seed, dtYears: 1e6, N: 8, lambda: 1e-14 }; }
