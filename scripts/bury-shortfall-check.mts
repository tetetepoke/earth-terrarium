/**
 * S12.22（チャッピーの「S12.21 中間レビュー」項目3）：実際の計算で、埋没の要求・実移動・未充足を元素ごとに集計する。
 * あわせて、大気化学の「堆積物の有機炭素」（chemState[0]：酸化的風化の O₂ の消費の元）に足された量 orgC と、
 * 元素の台帳で実際に堆積物へ動いた炭素を比べる（読むだけ。計算は変えない）。
 * S12.23（「S12.22 中間レビュー」項目3）：炭素を有機炭素と菱鉄鉱に分けた未充足の範囲（按分しない）、台帳の大気から動いた炭素
 * （大気化学の w.carbon[0] は減らない）、不正な要求の件数、移動量基準の誤差（堆積物の増え方 − 実移動）と浮動小数点の分解能（ulp）を記録する。
 * 使い方：npx vite-node scripts/bury-shortfall-check.mts -- [seed] [grid] [steps]
 */
import { generateWorld } from '../src/sim/world';
import { presetById, } from '../src/sim/planet';
import { SPEEDS } from '../src/sim/simulation';
import { encodeFields, newRecord } from '../src/sim/history';
import { HYPOTHESES } from '../src/life/hypotheses';
import { coupledStep } from '../src/runner/coupled-step';
import { restoreWorkerWorld } from '../src/workers/world-init';
import { RES, RES_COUNT, EL } from '../src/sim/elements';

const args = process.argv.slice(2).filter(a => a !== '--');
const seed = args[0] ?? 'cap-a', grid = Number(args[1] ?? 8), steps = Number(args[2] ?? 40);
const myr = SPEEDS.find(s => s.id === 'myr')!;
const w = generateWorld(seed, { ...presetById('prebiotic')!.params, gridResolution: grid });
const x = restoreWorkerWorld(newRecord(w), encodeFields(w));
for (let h = 0; h < HYPOTHESES.length; h++) x.life!.setLambda(h, 1e-14);
const sim = x.sim;
const NAMES = ['C', 'H', 'N', 'O', 'P', 'S', 'Fe'];
const req = new Float64Array(7), moved = new Float64Array(7), short = new Float64Array(7), callsShort = new Int32Array(7);
let orgC = 0, calls = 0, invalid = 0, notReady = 0;
const C = { orgReq: 0, sidReq: 0, fromOcean: 0, fromAtm: 0, orgShortMin: 0, orgShortMax: 0, sidShortMin: 0, sidShortMax: 0, orgToChem: 0 };
const COLS = RES_COUNT + 1, ELS = [EL.C, EL.H, EL.N, EL.O, EL.P, EL.S, EL.Fe], MM = [0.012011, 0.001008, 0.0140067, 0.015999, 0.030974, 0.03206, 0.055845];
const ulp = (x: number) => { x = Math.abs(x); return x > 0 ? 2 ** (Math.floor(Math.log2(x)) - 52) : Number.MIN_VALUE; };
// maxErrUlp：誤差を堆積物の在庫の ulp で割った値（1 前後なら浮動小数点の分解能の範囲）。移動量基準の誤差：|堆積物の増え方 − 台帳の関数が返した移動量の合計| [kg] の最大と、それを実移動で割った値の最大。分解能：実移動 / ulp(堆積物) の最小（1 未満なら移動が丸めで消える）
const err = ELS.map(() => ({ maxAbsKg: 0, maxRel: 0, maxErrUlp: 0, minMovedOverUlp: Infinity, belowUlp: 0 }));
// 堆積物へのすべての移動（埋没のほか、化学進化の窒素・鉄の酸化物とともに沈むリン）を、台帳の関数の戻り値で数える（期待される増え方）
const exp = new Float64Array(64);
const mn = sim.minerals as unknown as { moveElement: (e: number, f: number, t: number, kg: number) => number; addSediment: (e: number, kg: number) => number };
const mv0 = mn.moveElement.bind(mn), as0 = mn.addSediment.bind(mn);
mn.moveElement = (e, f, t, kg) => { const m = mv0(e, f, t, kg); if (t === RES.SEDIMENT) exp[e] += m; if (f === RES.SEDIMENT) exp[e] -= m; return m; };
mn.addSediment = (e, kg) => { const m = as0(e, kg); exp[e] += m; return m; };
const orig = sim.applyLifeExchange.bind(sim);
(sim as unknown as { applyLifeExchange: typeof orig }).applyLifeExchange = (f, dt) => {
  const W = sim.world.elements, sed0 = ELS.map(e => W[e * COLS + RES.SEDIMENT]); exp.fill(0);
  const a = orig(f, dt); calls++;
  const lb = sim.lastBury; invalid += lb.invalid; if (!lb.ledgerReady) notReady++;
  for (const key of Object.keys(C) as (keyof typeof C)[]) C[key] += lb.carbon[key];
  for (let k = 0; k < 7; k++) {
    const mk = exp[ELS[k]]; if (!(mk > 0)) continue;
    const d = Math.abs(W[ELS[k] * COLS + RES.SEDIMENT] - sed0[k] - mk), e = err[k];
    e.maxAbsKg = Math.max(e.maxAbsKg, d); e.maxRel = Math.max(e.maxRel, d / mk);
    const u = ulp(Math.max(sed0[k], W[ELS[k] * COLS + RES.SEDIMENT])); e.maxErrUlp = Math.max(e.maxErrUlp, d / u);
    const r = mk / u; e.minMovedOverUlp = Math.min(e.minMovedOverUlp, r); if (r < 1) e.belowUlp++;
  }
  orgC += f.orgC && f.orgC > 0 ? f.orgC : 0;
  for (let k = 0; k < 7; k++) { req[k] += sim.lastBury.req[k]; moved[k] += sim.lastBury.moved[k]; short[k] += sim.lastBury.short[k]; if (sim.lastBury.short[k] > 0) callsShort[k]++; }
  return a;
};
for (let k = 0; k < steps; k++) coupledStep(sim, x.life, myr.dt, true);
const rows = NAMES.map((n, k) => ({ element: n, requestedMol: req[k], movedMol: moved[k], shortMol: short[k], callsWithShort: callsShort[k], moveError: err[k] }));
console.log(JSON.stringify({ seed, grid, steps, years: steps * myr.dt / 31557600, calls, invalidRequests: invalid, callsLedgerNotReady: notReady, rows, carbonSplitMol: C, orgCAddedToChemistryMol: orgC, ledgerCMovedMol: moved[0] }, null, 1));
