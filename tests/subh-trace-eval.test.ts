/**
 * S12.36（チャッピー S12.35 項目1・3）：A_trace の判定（scripts/lib/subh-trace-eval.ts）の回帰テスト。
 * 形式・出どころの独立照合・予定の欠測・実行の検査（step の順序・整数・負・maxResidual の形）・合格の基準（相対 1%・絶対許容値・L1・保存）・次数の分類。
 * S12.37（チャッピー S12.36 項目3・4）：L1 の両側の差と共通範囲の完全性・kStart・maxResidual と系列の整合・再生の必須判定・
 * settings の対象 SHA からの独立照合・分析時の事前登録の hash・設定と事前登録の比較・40 桁の SHA・再生元の hash。
 */
import { describe, it, expect } from 'vitest';
import { evaluateTrace, validateRun, orderClass, seriesL1, recomputeTraceInputHash, auditBirthOrder, type TraceFile, type TraceRun } from '../scripts/lib/subh-trace-eval';

const H = [8, 4, 2, 1];
const STEPS = 3;
function run(seed: string, subH: number, control: string, bio: number[], o: Partial<TraceRun> = {}): TraceRun {
  const mr = o.maxResidual ?? { P: 1e-16, Fe: 1e-16 };
  return {
    seed, subH, control, kStart: 0, status: 'complete', nFailures: 0, maxResidual: mr,
    elements: { C: { biosphere: bio.at(-1)! }, Fe: { biosphere: bio.at(-1)! } }, origins: [], lineages: [], n1ById: {}, lineageSeries: {},
    series: { step: [1, 2, 3], biomass: bio, lineages: [1, 1, 1], n1Kills: [0, 0, 0], n1KillMol: [0, 0, 0], pResid: [0, 0, mr.P], feResid: [0, mr.Fe, 0] }, ...o,
  };
}
const SHA = 'a'.repeat(40), SHA2 = 'b'.repeat(40);
const SET = { packageJson: 'pj', tsconfig: 'ts', prereg: 'pr' };
const DIAG: Record<string, unknown> = { normal: { mutation: 'off', drift: 'off', origin: 'normal' }, fixedInitial: { mutation: 'off', drift: 'off', origin: 'normal→off' }, fixedOrigin: { mutation: 'off', drift: 'off', origin: 'replay' } };
function file(control: string, results: TraceRun[], o: Partial<TraceFile> = {}, cfg: Record<string, unknown> = {}): TraceFile {
  const f: TraceFile = { format: 3, gitSha: SHA, scienceVersion: 'S12.3', srcTree: 'T', lockHash: 'L', inputHash: '', settings: { ...SET }, env: { node: 'v22' },
    config: { preset: 'prebiotic', N: 8, dtYears: 250000, lambda: 1e-14, steps: STEPS, seeds: ['s'], subH: H, control, diag: DIAG[control], ...cfg }, results, ...o };
  if (!o.inputHash) f.inputHash = recomputeTraceInputHash(f);
  return f;
}
const HASH: Record<string, string> = { 'package-lock.json': 'L', 'package.json': 'pj', 'tsconfig.json': 'ts', 'docs/data/subh-prereg-S12.36.json': 'pr' };
const git = { srcTreeOf: (s: string) => s === SHA ? 'T' : null, fileHashOf: (s: string, p: string) => s === SHA ? HASH[p] ?? null : null };
const ctx = { preregHashNow: 'pr' };
const DESIGN = '決定論（BIO_DIAG mutation=off drift=off）。preset prebiotic・N 8・dtYears 250000・Λ 1e-14・120 刻み';
const prereg = (controls = ['normal']) => ({ plannedManifest: { A_trace: { controls, seeds: ['s'], subH: H, steps: STEPS } }, A_trace: { design: DESIGN, endpoints: { biomass: { unit: 'mol C', absFloor: 1e-6 }, lineages_meanLast2_3: { unit: '系統', absFloor: 0.01 } } } });
// 1 次の収束：差が 8,4,2,1 → h/8,h/16 の相対差は 1/1001 程度
const conv = (h: number) => [1000, 1000, 1000 + h * 0.5];

describe('S12.36 A_trace の判定', () => {
  it('収束する入力は合格、次数は 1 次に近い', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', conv(h)))) }, prereg(), git, ctx);
    expect(out.decision.converged).toBe(true);
    const ep = (out.results[0].endpoints as Record<string, { order: { cls: string } }>).biomass;
    expect(ep.order.cls).toBe('1 次に近い');
  });
  it('h/8・h/16 の相対差が 1% を超えると不合格', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', [1, 1, h === 1 ? 2 : 1]))) }, prereg(), git, ctx);
    expect(out.decision.converged).toBe(false);
    expect(out.decision.fails.join()).toMatch(/biomass/);
  });
  it('未知の形式・+dirty・inputHash・srcTree/lockHash の対象 SHA との不一致を拒否する', () => {
    const rs = H.map(h => run('s', h, 'normal', conv(h)));
    expect(() => evaluateTrace({ normal: file('normal', rs, { format: 2 }) }, prereg(), git, ctx)).toThrow(/未知の形式/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { gitSha: SHA + '+dirty' }) }, prereg(), git, ctx)).toThrow(/変更のある/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { inputHash: 'bad' }) }, prereg(), git, ctx)).toThrow(/inputHash/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { srcTree: 'T2' }) }, prereg(), git, ctx)).toThrow(/srcTree/);
    expect(() => evaluateTrace({ normal: file('normal', rs, { lockHash: 'L2' }) }, prereg(), git, ctx)).toThrow(/lockHash/);
  });
  it('予定の対照のファイルが丸ごと無いときは欠測として不合格', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', conv(h)))) }, prereg(['normal', 'fixedOrigin']), git, ctx);
    expect(out.decision.converged).toBe(false);
    expect(out.decision.missing.length).toBe(H.length);
  });
  it('実行の検査：step の重複・整数でない系統数・負の量・maxResidual の形・1e-9 超', () => {
    const base = run('s', 1, 'normal', [1, 1, 1]);
    expect(validateRun({ ...base, series: { ...base.series, step: [1, 1, 3] } }, STEPS)).toMatch(/step/);
    expect(validateRun({ ...base, series: { ...base.series, lineages: [1, 1.5, 1] } }, STEPS)).toMatch(/整数/);
    expect(validateRun({ ...base, series: { ...base.series, biomass: [1, -1, 1] } }, STEPS)).toMatch(/負/);
    expect(validateRun({ ...base, maxResidual: 3 as unknown as Record<string, number> }, STEPS)).toMatch(/オブジェクト/);
    expect(validateRun({ ...base, maxResidual: { P: 1e-8, Fe: 0 }, series: { ...base.series, pResid: [0, 0, 1e-8], feResid: [0, 0, 0] } }, STEPS)).toMatch(/有効性/);
    expect(validateRun({ ...base, nFailures: 0.5 }, STEPS)).toMatch(/整数/);
    expect(validateRun(base, STEPS)).toBeNull();
  });
  it('保存の基準 1e-12 は集計の有効性 1e-9 と別に判定する', () => {
    const out = evaluateTrace({ normal: file('normal', H.map(h => run('s', h, 'normal', conv(h), { maxResidual: { P: 1e-11, Fe: 0 } }))) }, prereg(), git, ctx);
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

describe('S12.37 判定漏れの修正（チャッピー S12.36 項目3）', () => {
  it('L1：細かい側が 0 近くでも粗い側が大きければ不合格（以前は L1 = 0 で合格した）', () => {
    const a = run('s', 2, 'normal', [5, 5, 5]), b = run('s', 1, 'normal', [0, 0, 0]);
    const L = seriesL1(a, b, 1e-6, 3);
    expect(L.pass).toBe(false); expect(L.L1).toBeNull(); expect(L.withinAbs).toBe(false);
    const L2 = seriesL1(run('s', 2, 'normal', [1e-7, 0, 0]), b, 1e-6, 3);
    expect(L2.pass).toBe(true); expect(L2.withinAbs).toBe(true);
    // 粗い側が小さく細かい側が大きい場合も、両側の差で判定（分母は細かい側）
    expect(seriesL1(b, a, 1e-6, 3).pass).toBe(false);
  });
  it('L1：共通の時刻が 0 件・不完全なら不合格', () => {
    const a = run('s', 2, 'normal', [1, 1, 1]);
    const b = run('s', 1, 'normal', [1, 1, 1], { series: { ...a.series, step: [4, 5, 6] } });
    expect(seriesL1(a, b, 1e-6, 3)).toMatchObject({ n: 0, complete: false, pass: false });
    const c = run('s', 1, 'normal', [1, 1, 1], { series: { ...a.series, step: [1, 2, 4] } });
    expect(seriesL1(a, c, 1e-6, 3)).toMatchObject({ n: 2, complete: false, pass: false });
  });
  it('validateRun：kStart の整数・範囲・対照の予定との一致、maxResidual と系列の最大の一致', () => {
    const base = run('s', 1, 'normal', [1, 1, 1]);
    expect(validateRun({ ...base, kStart: 0.5 }, STEPS)).toMatch(/kStart/);
    expect(validateRun({ ...base, kStart: -1 }, STEPS)).toMatch(/kStart/);
    expect(validateRun({ ...base, kStart: 1, series: { ...base.series, step: [2, 3] } }, STEPS, 0)).toMatch(/kStart 1 が対照の予定 0/);
    expect(validateRun(base, STEPS, 'fixedInitial の s のスナップショットの k が無いか範囲外')).toMatch(/スナップショット/);
    expect(validateRun({ ...base, maxResidual: { P: 1e-15, Fe: 1e-16 } }, STEPS)).toMatch(/系列 pResid の最大/);
  });
  it('fixedInitial：config.snapshots と違う kStart は無効', () => {
    const fi = (h: number, k: number) => { const r = run('s', h, 'fixedInitial', [1, 1], { kStart: k }); r.series = { ...r.series, step: [2, 3], biomass: [1, 1], lineages: [1, 1], n1Kills: [0, 0], n1KillMol: [0, 0], pResid: [0, 1e-16], feResid: [0, 1e-16] }; return r; };
    const out = evaluateTrace({ fixedInitial: file('fixedInitial', H.map(h => fi(h, h === 1 ? 1 : 1)), {}, { snapshots: { s: { k: 1 } } }) }, prereg(['fixedInitial']), git, ctx);
    expect(out.decision.invalid.length).toBe(0);
    const bad = evaluateTrace({ fixedInitial: file('fixedInitial', H.map(h => fi(h, 1)), {}, { snapshots: { s: { k: 2 } } }) }, prereg(['fixedInitial']), git, ctx);
    expect(bad.decision.invalid.length).toBe(H.length);
  });
  it('再生の必須判定：自己照合の不一致・列の違い・時刻誤差・創始の失敗・h の B0 の差は不合格', () => {
    const o = (x: Partial<TraceRun['origins'][number]> = {}) => [{ t: 1, cell: 2, hyp: 0, metabolism: 1, vesicle: false, b0: 1e-12, id: 5, ...x }];
    const nrm = file('normal', H.map(h => run('s', h, 'normal', conv(h), { origins: o() })));
    const fo = (f: (h: number) => Partial<TraceRun>) => file('fixedOrigin', H.map(h => run('s', h, 'fixedOrigin', conv(h), { origins: o({ applied: 1 }), ...f(h) })));
    expect(evaluateTrace({ normal: nrm, fixedOrigin: fo(() => ({})) }, prereg(['normal', 'fixedOrigin']), git, ctx).decision.converged).toBe(true);
    const cases: [string, (h: number) => Partial<TraceRun>, RegExp][] = [
      ['自己照合', h => h === 8 ? { series: { ...run('s', h, 'n', [1000, 1000, 1001]).series } } : {}, /自己照合/],
      ['列', () => ({ origins: o({ cell: 3, applied: 1 }) }), /再生の失敗/],
      ['時刻', () => ({ origins: o({ applied: 2 }) }), /再生の失敗/],
      ['創始', () => ({ origins: o({ applied: 1, id: 0 }) }), /再生の失敗/],
      ['B0', h => h === 8 ? { origins: o({ applied: 1, b0: 2e-12 }) } : {}, /再生の失敗/],
    ];
    for (const [, f, re] of cases) {
      const d = evaluateTrace({ normal: nrm, fixedOrigin: fo(f) }, prereg(['normal', 'fixedOrigin']), git, ctx).decision;
      expect(d.converged).toBe(false); expect(d.fails.join()).toMatch(re);
    }
    // h 以外の B0 の差は記録だけ（再生する側のセルの状態で決まる）
    expect(evaluateTrace({ normal: nrm, fixedOrigin: fo(h => h !== 8 ? { origins: o({ applied: 1, b0: 2e-12 }) } : {}) }, prereg(['normal', 'fixedOrigin']), git, ctx).decision.converged).toBe(true);
  });
  it('誕生より前の絶滅を監査する（記録だけ）', () => {
    const r = run('s', 1, 'normal', [1, 1, 1], { lineages: [{ id: 2, parent: 0, born: 3e6, extinct: 2.78e6, cause: 1, abundance: 0, cells: 0, alive: false }] });
    expect(auditBirthOrder(r).nExtinctBeforeBirth).toBe(1);
  });
});

describe('S12.37 出どころの照合（チャッピー S12.36 項目4）', () => {
  const rs = () => H.map(h => run('s', h, 'normal', conv(h)));
  it('gitSha は 40 桁の 16 進だけ', () => {
    expect(() => evaluateTrace({ normal: file('normal', rs(), { gitSha: 'abc1234' }) }, prereg(), git, ctx)).toThrow(/40 桁/);
    expect(() => evaluateTrace({ normal: file('normal', rs(), { gitSha: 'HEAD; rm -rf x' + 'a'.repeat(26) }) }, prereg(), git, ctx)).toThrow(/40 桁/);
  });
  it('settings を対象 SHA の内容から独立に照合する（自己 hash だけでは通らない）', () => {
    expect(() => evaluateTrace({ normal: file('normal', rs(), { settings: { ...SET, tsconfig: 'x' } }) }, prereg(), git, ctx)).toThrow(/settings.tsconfig/);
    const git2 = { ...git, fileHashOf: (s: string, p: string) => p === 'package.json' ? 'other' : git.fileHashOf(s, p) };
    expect(() => evaluateTrace({ normal: file('normal', rs()) }, prereg(), git2, ctx)).toThrow(/settings.packageJson/);
  });
  it('実行時の事前登録の hash と分析時のファイルを照合する', () => {
    expect(() => evaluateTrace({ normal: file('normal', rs()) }, prereg(), git, { preregHashNow: 'changed' })).toThrow(/分析時の事前登録/);
  });
  it('preset・N・dtYears・lambda・diag・種を事前登録と比べる', () => {
    expect(() => evaluateTrace({ normal: file('normal', rs(), {}, { N: 16 }) }, prereg(), git, ctx)).toThrow(/N が事前登録/);
    expect(() => evaluateTrace({ normal: file('normal', rs(), {}, { lambda: 1e-13 }) }, prereg(), git, ctx)).toThrow(/lambda/);
    expect(() => evaluateTrace({ normal: file('normal', rs(), {}, { diag: { mutation: 'normal', drift: 'off', origin: 'normal' } }) }, prereg(), git, ctx)).toThrow(/diag/);
    expect(() => evaluateTrace({ normal: file('normal', rs(), {}, { seeds: ['t'] }) }, prereg(), git, ctx)).toThrow(/種が事前登録/);
    // S12.39：originOrder は対照の定義の外で照合（after/before のどちらか、ファイルの間で同じ）
    expect(() => evaluateTrace({ normal: file('normal', rs(), {}, { diag: { mutation: 'off', drift: 'off', origin: 'normal', originOrder: 'after' } }) }, prereg(), git, ctx)).not.toThrow();
    expect(() => evaluateTrace({ normal: file('normal', rs(), {}, { diag: { mutation: 'off', drift: 'off', origin: 'normal', originOrder: 'middle' } }) }, prereg(), git, ctx)).toThrow(/originOrder が不明/);
    expect(() => evaluateTrace({ normal: file('normal', rs(), {}, { diag: { mutation: 'off', drift: 'off', origin: 'normal', originOrder: 'after' } }), fixedInitial: file('fixedInitial', rs()) }, prereg(['normal', 'fixedInitial']), git, ctx)).toThrow(/originOrder がファイルの間で違う/);
    const p = prereg(); p.A_trace.design = 'preset prebiotic・N 16';
    expect(() => evaluateTrace({ normal: file('normal', rs()) }, p, git, ctx)).toThrow(/設計の文/);
  });
  it('format 4 の fixedOrigin は再生元の hash を照合し、format 3 は互換（内容の照合だけ）と記録する', () => {
    const o = [{ t: 1, cell: 2, hyp: 0, metabolism: 1, vesicle: false, b0: 1e-12, id: 5 }];
    const nrm = file('normal', H.map(h => run('s', h, 'normal', conv(h), { origins: o })));
    const fo = (fmt: number, hash?: string) => file('fixedOrigin', H.map(h => run('s', h, 'fixedOrigin', conv(h), { origins: o.map(x => ({ ...x, applied: 1 })) })), { format: fmt, ...(hash ? { replaySourceHash: hash } : {}) });
    const P = prereg(['normal', 'fixedOrigin']);
    expect(evaluateTrace({ normal: nrm, fixedOrigin: fo(4, 'h1') }, P, git, { ...ctx, rawHash: { normal: 'h1' } }).decision.compat).toEqual([]);
    expect(() => evaluateTrace({ normal: nrm, fixedOrigin: fo(4, 'h1') }, P, git, { ...ctx, rawHash: { normal: 'h2' } })).toThrow(/再生元/);
    expect(() => evaluateTrace({ normal: nrm, fixedOrigin: fo(4) }, P, git, { ...ctx, rawHash: { normal: 'h1' } })).toThrow(/再生元の hash が無い/);
    expect(evaluateTrace({ normal: nrm, fixedOrigin: fo(3) }, P, git, ctx).decision.compat.length).toBe(1);
    void SHA2;
  });
});
