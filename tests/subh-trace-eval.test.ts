/**
 * S12.36（チャッピー S12.35 項目1・3）：A_trace の判定（scripts/lib/subh-trace-eval.ts）の回帰テスト。
 * 形式・出どころの独立照合・予定の欠測・実行の検査（step の順序・整数・負・maxResidual の形）・合格の基準（相対 1%・絶対許容値・L1・保存）・次数の分類。
 */
import { describe, it, expect } from 'vitest';
import { evaluateTrace, validateRun, orderClass, seriesL1, recomputeTraceInputHash, type TraceFile, type TraceRun } from '../scripts/lib/subh-trace-eval';

const H = [8, 4, 2, 1];
const STEPS = 3;
function run(seed: string, subH: number, control: string, bio: number[], o: Partial<TraceRun> = {}): TraceRun {
  return {
    seed, subH, control, kStart: 0, status: 'complete', nFailures: 0, maxResidual: { P: 1e-16, Fe: 1e-16 },
    elements: { C: { biosphere: bio.at(-1)! }, Fe: { biosphere: bio.at(-1)! } }, origins: [], lineages: [], n1ById: {}, lineageSeries: {},
    series: { step: [1, 2, 3], biomass: bio, lineages: [1, 1, 1], n1Kills: [0, 0, 0], n1KillMol: [0, 0, 0], pResid: [0, 0, 0], feResid: [0, 0, 0] }, ...o,
  };
}
function file(control: string, results: TraceRun[], o: Partial<TraceFile> = {}): TraceFile {
  const f: TraceFile = { format: 3, gitSha: 'sha1', scienceVersion: 'S12.3', srcTree: 'T', lockHash: 'L', inputHash: '', settings: { a: 'x' }, env: { node: 'v22' },
    config: { preset: 'prebiotic', N: 8, dtYears: 1, lambda: 1, steps: STEPS, seeds: ['s'], subH: H, control }, results, ...o };
  if (!o.inputHash) f.inputHash = recomputeTraceInputHash(f);
  return f;
}
const git = { srcTreeOf: (s: string) => s === 'sha1' ? 'T' : null, lockOf: (s: string) => s === 'sha1' ? 'L' : null };
const prereg = (controls = ['normal']) => ({ plannedManifest: { A_trace: { controls, seeds: ['s'], subH: H, steps: STEPS } }, A_trace: { endpoints: { biomass: { unit: 'mol C', absFloor: 1e-6 }, lineages_meanLast2_3: { unit: '系統', absFloor: 0.01 } } } });
// 1 次の収束：差が 8,4,2,1 → h/8,h/16 の相対差は 1/1001 程度
const conv = (h: number) => [1000, 1000, 1000 + h * 0.5];

describe('S12.36 A_trace の判定', () => {
  it('収束する入力は合格、次数は 1 次に近い', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', conv(h)))) }, prereg(), git);
    expect(out.decision.converged).toBe(true);
    const ep = (out.results[0].endpoints as Record<string, { order: { cls: string } }>).biomass;
    expect(ep.order.cls).toBe('1 次に近い');
  });
  it('h/8・h/16 の相対差が 1% を超えると不合格', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', [1, 1, h === 1 ? 2 : 1]))) }, prereg(), git);
    expect(out.decision.converged).toBe(false);
    expect(out.decision.fails.join()).toMatch(/biomass/);
  });
  it('未知の形式・+dirty・inputHash・srcTree/lockHash の対象 SHA との不一致を拒否する', () => {
    const rs = H.map(h => run('s', h, 'normal', conv(h)));
    expect(() => evaluateTrace({ normal: file('normal', rs, { format: 2 }) }, prereg(), git)).toThrow(/未知の形式/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { gitSha: 'sha1+dirty' }) }, prereg(), git)).toThrow(/変更のある/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { inputHash: 'bad' }) }, prereg(), git)).toThrow(/inputHash/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { srcTree: 'T2' }) }, prereg(), git)).toThrow(/srcTree/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { lockHash: 'L2' }) }, prereg(), git)).toThrow(/lockHash/);
  });
  it('予定の対照のファイルが丸ごと無いときは欠測として不合格', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', conv(h)))) }, prereg(['normal', 'fixedOrigin']), git);
    expect(out.decision.converged).toBe(false);
    expect(out.decision.missing.length).toBe(H.length);
  });
  it('実行の検査：step の重複・整数でない系統数・負の量・maxResidual の形・1e-9 超', () => {
    const base = run('s', 1, 'normal', [1, 1, 1]);
    expect(validateRun({ ...base, series: { ...base.series, step: [1, 1, 3] } }, STEPS)).toMatch(/step/);
    expect(validateRun({ ...base, series: { ...base.series, lineages: [1, 1.5, 1] } }, STEPS)).toMatch(/整数/);
    expect(validateRun({ ...base, series: { ...base.series, biomass: [1, -1, 1] } }, STEPS)).toMatch(/負/);
    expect(validateRun({ ...base, maxResidual: 3 as unknown as Record<string, number> }, STEPS)).toMatch(/オブジェクト/);
    expect(validateRun({ ...base, maxResidual: { P: 1e-8, Fe: 0 } }, STEPS)).toMatch(/有効性/);
    expect(validateRun({ ...base, nFailures: 0.5 }, STEPS)).toMatch(/整数/);
    expect(validateRun(base, STEPS)).toBeNull();
  });
  it('保存の基準 1e-12 は集計の有効性 1e-9 と別に判定する', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', conv(h), { maxResidual: { P: 1e-11, Fe: 0 } }))) }, prereg(), git);
    expect(out.decision.invalid.length).toBe(0);
    expect(out.decision.converged).toBe(false);
    expect(out.decision.fails.join()).toMatch(/保存/);
  });
  it('次数の分類と L1（分母は細かい方）', () => {
    expect(orderClass(4, 1, 1e-9).cls).toMatch(/高次/);
    expect(orderClass(1, 1, 1e-9).cls).toMatch(/漸近域でない/);
    expect(orderClass(0, 0, 1e-9).cls).toMatch(/絶対許容値/);
    const a = run('s', 2, 'normal', [2, 2, 2]), b = run('s', 1, 'normal', [1, 1, 1]);
    expect(seriesL1(a, b, 1e-9).L1).toBeCloseTo(1);
  });
});
