/**
 * S12.34（チャッピー S12.33 項目1・3）：SUB_H の切り分けの集計（scripts/lib/subh-aggregate.ts）の回帰テスト。
 * 結合の拒否（重複・設定の不一致・+dirty・ソースの木の不一致）、除外の分類、量の状態（未発生・欠測）、
 * 対応のある比較（McNemar・符号検定・信頼区間）、統計の部品の既知の値。
 */
import { describe, it, expect } from 'vitest';
import { mergePart, classifyRun, summarize, QTY, recomputeInputHash, commonHash, mcnemarExact, fisherExact, binomTwoSided, holm, holmFixed, wilson, t975, runKey, type PartFile, type RunRec } from '../scripts/lib/subh-aggregate';

const H = [100, 50, 25];
function run(seed: string, subH: number, salt: string, o: Partial<RunRec> & { bio?: number[]; lin?: number[] } = {}): RunRec {
  const bio = o.bio ?? [1, 2, 3], lin = o.lin ?? [1, 1, 1];
  return {
    seed, subH, salt, status: 'complete', nFailures: 0, onset: { life: 1, co2Starved: null, pBelow1pct: null, h2Limited95: null },
    elements: { C: { biosphere: 1, envTotal: 1 }, H: { envTotal: 1 }, P: { biosphere: 1 }, Fe: { biosphere: 1 }, N: { biosphere: 1 }, S: { biosphere: 1 } },
    series: { biomass: bio, lineages: lin, h2ConsMol: [1, 1, 1], h2AllocMol: [1, 1, 1], mutants: [0, 0, 0], driftKills: [0, 0, 0], birthsMol: [1, 1, 1] },
    maxResidual: { P: 1e-16, Fe: 1e-16 }, ...o,
  };
}
function file(name: string, results: RunRec[], o: Partial<PartFile> = {}, salts = ['']): PartFile {
  return { name, gitSha: 'abc', scienceVersion: 'S12.3', node: 'v22', srcTree: 'T1', lockHash: 'L1',
    config: { preset: 'prebiotic', N: 8, dtYears: 250000, lambda: 1e-14, steps: 3, seeds: [...new Set(results.map(r => r.seed))], salts, subH: H, diag: { mutation: 'off', drift: 'off', fixedRate: 2e-6 } }, results, ...o };
}

describe('S12.34 SUB_H の集計：結合の検査', () => {
  it('同じキーの重複・設定の不一致・+dirty・ソースの木の不一致・設定にない SUB_H を拒否する', () => {
    const a = file('a', H.map(h => run('s', h, '')));
    expect(() => mergePart('A', [a, file('b', [run('s', 100, '')])])).toThrow(/重複/);
    expect(() => mergePart('A', [a, file('b', [run('t', 100, '')], { config: { ...a.config, steps: 4 } })])).toThrow(/設定の不一致/);
    expect(() => mergePart('A', [a, file('b', [run('t', 100, '')], { gitSha: 'abc+dirty' })])).toThrow(/変更のある/);
    expect(() => mergePart('A', [a, file('b', [run('t', 100, '')], { srcTree: 'T2' })])).toThrow(/ソースの木の不一致/);
    expect(() => mergePart('A', [a, file('b', [run('t', 100, '')], { lockHash: 'L2' })])).toThrow(/lockfile/);
    expect(() => mergePart('A', [file('c', [run('s', 33, '')])])).toThrow(/設定にない/);
    expect(() => mergePart('A', [file('d', [run('s', 100, '')], { srcTree: null })])).toThrow(/分からない/);
    // 古い記録：srcTree が無ければ gitSha から引く
    const m = mergePart('A', [a, file('e', [run('t', 100, '')], { srcTree: undefined, gitSha: 'old' })], sha => sha === 'old' ? 'T1' : null);
    expect(m.runs.length).toBe(4);
    expect(m.config.seeds).toEqual(['s', 't']);
  });
});

describe('S12.34 SUB_H の集計：除外の分類と量の状態', () => {
  it('途中停止・短い時系列・検査の失敗・残差・非有限値を別に分類し、数と理由を出す', () => {
    expect(classifyRun(run('s', 100, '', { status: '停止' }), 3).cls).toBe('stopped');
    expect(classifyRun(run('s', 100, '', { bio: [1, 2] }), 3).cls).toBe('short');
    expect(classifyRun(run('s', 100, '', { nFailures: 2 }), 3).cls).toBe('failures');
    expect(classifyRun(run('s', 100, '', { maxResidual: { P: 1e-6, Fe: 0 } }), 3).cls).toBe('residual');
    expect(classifyRun(run('s', 100, '', { maxResidual: { P: NaN, Fe: 0 } }), 3).cls).toBe('residualInvalid');
    expect(classifyRun(run('s', 100, '', { bio: [1, NaN, 3] }), 3).cls).toBe('nonFinite');
    expect(classifyRun(run('s', 100, ''), 3).cls).toBe('ok');
    const M = mergePart('A', [file('a', [run('s', 100, ''), run('s', 50, '', { status: '停止' }), run('s', 25, '', { nFailures: 1 })])]);
    const S = summarize(M, false);
    expect(S.exclusion).toMatchObject({ total: 3, used: 1, excluded: 2, byClass: { stopped: 1, failures: 1 } });
  });
  it('未発生（null）・欠測（項目なし）・値を区別する', () => {
    const r = run('s', 100, '');
    expect(QTY.onset_co2Starved(r).state).toBe('notOccurred');
    expect(QTY.onset_life(r)).toEqual({ state: 'value', v: 1 });
    const old = run('s', 100, '', { maxResidual: undefined }); delete (old.series as Record<string, unknown>).birthsMol;
    expect(QTY.birthsMol_cum(old).state).toBe('missing');
    expect(QTY.maxResidual_P(old).state).toBe('missing');
    expect(QTY.onset_life({ ...r, onset: {} }).state).toBe('missing');
  });
  it('決定論：隣り合う SUB_H の差と比、両方未発生は一致', () => {
    const M = mergePart('A', [file('a', [run('s', 100, '', { bio: [1, 1, 4] }), run('s', 50, '', { bio: [1, 1, 2] }), run('s', 25, '', { bio: [1, 1, 1] })])]);
    const rows = summarize(M, false).rows as unknown as { qty: string; pairs: { absD: number | null; relD: number | null; state: string }[]; ratios: unknown[] }[];
    const b = rows.find(x => x.qty === 'biomass')!;
    expect(b.pairs.map(p => p.absD)).toEqual([2, 1]);
    expect(b.ratios).toEqual([2]);
    expect(rows.find(x => x.qty === 'onset_co2Starved')!.pairs[0].state).toBe('bothNotOccurred');
  });
});

describe('S12.34 SUB_H の集計：対応のある比較', () => {
  it('同じ salt の組で対応表・正確 McNemar・符号検定を作る', () => {
    const salts = ['#r0', '#r1', '#r2', '#r3'];
    // diversified（系統数 16 以上）：h では 4 本とも、h/4 では r0 だけ
    const res: RunRec[] = [];
    for (const s of salts) for (const h of H) res.push(run('s', h, s, { lin: h === 25 && s !== '#r0' ? [1, 1, 1] : [1, 20, 1], bio: [1, 1, h === 25 ? 1 : 3] }));
    const M = mergePart('D', [file('d', res, {}, salts)]);
    const S = summarize(M, true) as unknown as { rows: { qty: string; paired: Record<string, unknown>[] }[]; nTests: { mcnemar: number } };
    const dv = S.rows.find(x => x.qty === 'diversified')!.paired[0];
    expect(dv.table).toEqual({ both1: 1, fromOnly: 3, toOnly: 0, both0: 0 });
    expect(dv.mcnemarExactP).toBeCloseTo(0.25, 12);
    expect(dv.nPairs).toBe(4);
    expect(typeof dv.mcnemarHolmP).toBe('number');
    const bm = S.rows.find(x => x.qty === 'biomass')!.paired[0] as { meanDiff: number; ci95: number[] | null; signTest: { pos: number; p: number } };
    expect(bm.meanDiff).toBe(2);
    expect(bm.signTest.pos).toBe(4);
    expect(bm.signTest.p).toBeCloseTo(0.125, 12);
    expect(S.nTests.mcnemar).toBe(4); // 二値 2 つ × 比較 2 つ（h と h/4・h/2 と h/4）
  });
  it('統計の部品の既知の値', () => {
    expect(binomTwoSided(0, 5)).toBeCloseTo(0.0625, 12);
    expect(binomTwoSided(2, 4)).toBe(1);
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(9, 0)).toBeCloseTo(2 / 512, 12);
    // Fisher：16/16 と 7/16（行の和が等しく分布が対称なので、両側 p = 2 × C(16,7)/C(32,23) = 2 × 11440/28048800 ≈ 8.157e-4）
    expect(fisherExact(16, 0, 7, 9)).toBeCloseTo(2 * 11440 / 28048800, 9);
    expect(fisherExact(3, 1, 1, 3)).toBeCloseTo(0.4857143, 6);
    holm([0.01, 0.04, 0.03]).forEach((p, i) => expect(p).toBeCloseTo([0.03, 0.06, 0.06][i], 12));
    const w = wilson(7, 16)!; expect(w[0]).toBeCloseTo(0.2312, 3); expect(w[1]).toBeCloseTo(0.6680, 3);
    expect(t975(7)).toBe(2.365);
  });
});

// ───────── S12.35（チャッピー S12.34 項目1）：新形式の厳密な検査 ─────────
const FULL = () => Object.fromEntries(['step', 'biomass', 'lineages', 'driftKills', 'birthsMol', 'h2SupplyMol', 'h2AllocMol', 'h2ConsMol', 'co2StarvedSub', 'pLeftFrac', 'mutants', 'fixedEvents'].map(k => [k, k === 'pLeftFrac' ? [1, 0.5, 0.25] : [1, 2, 3]]));
function v2run(seed: string, subH: number, salt: string, o: Partial<RunRec> = {}): RunRec { return run(seed, subH, salt, { series: FULL(), ...o }); }
function v2file(name: string, results: RunRec[], o: Partial<PartFile> = {}, salts = [''], seeds?: string[]): PartFile {
  const f = file(name, results, { format: 2, ...o }, salts);
  if (seeds) f.config = { ...f.config, seeds };
  f.inputHash = o.inputHash ?? recomputeInputHash(f);
  return f;
}

describe('S12.35 SUB_H の集計：新形式の実行の分類', () => {
  it('必須系列の欠け・どれかの系列が短い・残差の欠け/負/非有限・nFailures の欠け/NaN/小数/負を除外する', () => {
    const r = v2run('s', 100, '');
    expect(classifyRun(r, 3, true).cls).toBe('ok');
    const noMut = v2run('s', 100, ''); delete (noMut.series as Record<string, unknown>).mutants;
    expect(classifyRun(noMut, 3, true)).toMatchObject({ cls: 'seriesMissing', detail: 'mutants' });
    expect(classifyRun(noMut, 3, false).cls).toBe('ok'); // 旧形式では欠測（量の状態 missing）
    expect(classifyRun(v2run('s', 100, '', { series: { ...FULL(), h2ConsMol: [1, 2] } }), 3, true)).toMatchObject({ cls: 'short' });
    expect(classifyRun(run('s', 100, '', { series: { biomass: [1, 2, 3], lineages: [1] } }), 3, false).cls).toBe('short'); // 旧形式でも、ある系列は全長
    expect(classifyRun(v2run('s', 100, '', { maxResidual: undefined }), 3, true).cls).toBe('residualMissing');
    expect(classifyRun(v2run('s', 100, '', { maxResidual: {} }), 3, true).cls).toBe('residualMissing');
    expect(classifyRun(v2run('s', 100, '', { maxResidual: { P: 0 } }), 3, true)).toMatchObject({ cls: 'residualMissing', detail: 'Fe' });
    expect(classifyRun(v2run('s', 100, '', { maxResidual: { P: -1e-12, Fe: 0 } }), 3, true).cls).toBe('residualInvalid');
    expect(classifyRun(v2run('s', 100, '', { maxResidual: { P: Infinity, Fe: 0 } }), 3, true).cls).toBe('residualInvalid');
    expect(classifyRun(v2run('s', 100, '', { maxResidual: { P: 1e-6, Fe: 0 } }), 3, true).cls).toBe('residual');
    for (const nf of [undefined, NaN, 1.5, -1, '0']) expect(classifyRun(v2run('s', 100, '', { nFailures: nf as unknown as number }), 3, true).cls).toBe('failuresInvalid');
  });
});

describe('S12.35 SUB_H の集計：新形式の結合', () => {
  it('node・srcTree・lockHash・inputHash の欠け、inputHash の不一致、node の不一致、共通条件の不一致、形式の混在を拒否する', () => {
    const a = v2file('a', H.map(h => v2run('s', h, '')));
    expect(() => mergePart('A', [v2file('b', H.map(h => v2run('s', h, '')), { lockHash: undefined })])).toThrow(/lockHash/);
    expect(() => mergePart('A', [v2file('b', H.map(h => v2run('s', h, '')), { node: undefined })])).toThrow(/node/);
    expect(() => mergePart('A', [{ ...a, inputHash: 'x'.repeat(64) }])).toThrow(/inputHash の不一致/);
    expect(() => mergePart('A', [{ ...a, config: { ...a.config, lambda: 2e-14 } }])).toThrow(/inputHash の不一致/); // 記録の設定を書き換えると検出
    expect(() => mergePart('A', [a, v2file('b', H.map(h => v2run('t', h, '')), { node: 'v20' })])).toThrow(/node/);
    expect(() => mergePart('A', [a, file('c', H.map(h => run('t', h, '')))])).toThrow(/混在/);
    // lockHash が両方欠落でも、新形式では通さない（旧形式は従来どおり）
    const noLock = (n: string, sd: string) => { const f = v2file(n, H.map(h => v2run(sd, h, '')), { lockHash: null }); return f; };
    expect(() => mergePart('A', [noLock('x', 's'), noLock('y', 't')])).toThrow(/lockHash/);
    expect(() => mergePart('A', [file('x', [run('s', 100, '')], { lockHash: null }), file('y', [run('t', 100, '')], { lockHash: null })])).not.toThrow();
  });
  it('分割実験は seed・salt の違いだけを許し、共通条件の指紋が一致する。結果の seed・salt はファイルの設定に属すること', () => {
    const s1 = ['#r0', '#r1'], s2 = ['#r2', '#r3'];
    const d1 = v2file('d1', s1.flatMap(sl => H.map(h => v2run('s', h, sl))), {}, s1);
    const d2 = v2file('d2', s2.flatMap(sl => H.map(h => v2run('s', h, sl))), {}, s2);
    expect(commonHash(d1)).toBe(commonHash(d2));
    expect(d1.inputHash).not.toBe(d2.inputHash);
    const M = mergePart('D', [d1, d2]);
    expect(M.runs.length).toBe(12); expect(M.planned.length).toBe(12); expect(M.provenance.commonHash).toBe(commonHash(d1));
    expect(() => mergePart('D', [d1, v2file('d3', s2.flatMap(sl => H.map(h => v2run('s', h, sl))), { config: { ...d2.config, steps: 4 } }, s2)])).toThrow(/設定の不一致|共通条件/);
    expect(() => mergePart('D', [v2file('e', [v2run('s', 100, '#r9')], {}, s1)])).toThrow(/設定にない salt/);
    expect(() => mergePart('D', [v2file('e', [v2run('zz', 100, '#r0')], {}, s1, ['s'])])).toThrow(/設定にない種/);
    // 予定のキーが 2 つのファイルで重なる（同じ salt を二度予定）は拒否
    expect(() => mergePart('D', [d1, v2file('d4', [], {}, s1, ['s'])])).toThrow(/予定のキーの重複/);
  });
  it('予定の実行の欠けは除外と別に「欠測」として出す', () => {
    const f = v2file('a', [v2run('s', 100, ''), v2run('s', 50, '')], {}, [''], ['s']);
    const S = summarize(mergePart('A', [f]), false);
    expect(S.exclusion).toMatchObject({ planned: 3, missing: 1, missingPlanned: ['A|s||25'], total: 2, excluded: 0 });
  });
});

describe('S12.35 SUB_H の集計：検定不能', () => {
  it('組が 0 のときは p を 1 にせず検定不能とし、Holm の族に入れない。全部同点は allTies', () => {
    const salts = ['#r0', '#r1'];
    // h/4（25）の実行を全部除外（途中停止）にして組を 0 にする
    const res = salts.flatMap(sl => H.map(h => v2run('s', h, sl, h === 25 ? { status: '停止' } : {})));
    const S = summarize(mergePart('D', [v2file('d', res, {}, salts)]), true) as unknown as { rows: { qty: string; paired: Record<string, unknown>[] }[]; nTests: { mcnemar: number; sign: number } };
    const dv = S.rows.find(x => x.qty === 'diversified')!.paired[0];
    expect(dv).toMatchObject({ nPairs: 0, testable: false, mcnemarExactP: null });
    const bm = S.rows.find(x => x.qty === 'biomass')!.paired[0];
    expect(bm).toMatchObject({ nPairs: 0, testable: false, signTest: null, meanDiff: null });
    expect(S.nTests).toEqual({ mcnemar: 0, sign: 0 });
    const res2 = salts.flatMap(sl => H.map(h => v2run('s', h, sl)));
    const S2 = summarize(mergePart('D', [v2file('d', res2, {}, salts)]), true) as unknown as { rows: { qty: string; paired: Record<string, unknown>[] }[] };
    expect(S2.rows.find(x => x.qty === 'biomass')!.paired[0].signTest).toMatchObject({ pos: 0, neg: 0, p: 1, allTies: true });
    expect(S2.rows.find(x => x.qty === 'diversified')!.paired[0]).toMatchObject({ testable: true, allTies: true });
  });
});

// ───────── S12.36（チャッピー S12.35 項目3・4） ─────────
describe('S12.36 SUB_H の集計：形式・独立の予定・対象 SHA の照合・実行の検査・固定の族', () => {
  it('未知の format を拒否し、format の無い inputHash だけの記録は互換経路だけ', () => {
    const a = v2file('a', H.map(h => v2run('s', h, '')));
    expect(() => mergePart('A', [{ ...a, format: 3 }])).toThrow(/未知の形式/);
    const legacy = { ...a, format: undefined }; legacy.inputHash = recomputeInputHash(legacy);
    expect(() => mergePart('A', [legacy])).toThrow(/互換経路/);
    expect(mergePart('A', [legacy], () => null, { allowCompat: true }).provenance.compat).toBe(true);
  });
  it('事前登録の manifest と照合：分割ファイルが丸ごと無い欠落を欠測として出し、manifest にない実行は拒否', () => {
    const d1 = v2file('d1', H.map(h => v2run('s', h, '#r0')), {}, ['#r0']);
    const planned = ['#r0', '#r1'].flatMap(sl => H.map(h => runKey('D', { seed: 's', salt: sl, subH: h })));
    const M = mergePart('D', [d1], () => null, { planned });
    expect(M.provenance.plannedSource).toBe('manifest');
    expect(summarize(M, true).exclusion).toMatchObject({ planned: 6, missing: 3 });
    expect(() => mergePart('D', [d1], () => null, { planned: planned.slice(3) })).toThrow(/manifest にない/);
  });
  it('srcTree・lockHash を対象 SHA の木と lockfile から独立に照合する', () => {
    const a = v2file('a', H.map(h => v2run('s', h, '')));
    expect(() => mergePart('A', [a], () => 'T1', { lockOf: () => 'L1' })).not.toThrow();
    expect(() => mergePart('A', [a], () => 'T9', { lockOf: () => 'L1' })).toThrow(/srcTree/);
    expect(() => mergePart('A', [a], () => 'T1', { lockOf: () => 'L9' })).toThrow(/lockHash/);
  });
  it('step の順序・重複・範囲、負の物理量、整数でないカウント、オブジェクトでない maxResidual', () => {
    expect(classifyRun(v2run('s', 100, '', { series: { ...FULL(), step: [1, 1, 3] } }), 3, true).cls).toBe('stepInvalid');
    expect(classifyRun(v2run('s', 100, '', { series: { ...FULL(), step: [0, 1, 2] } }), 3, true).cls).toBe('stepInvalid');
    expect(classifyRun(v2run('s', 100, '', { series: { ...FULL(), h2ConsMol: [1, -1, 1] } }), 3, true)).toMatchObject({ cls: 'negative', detail: 'h2ConsMol' });
    expect(classifyRun(v2run('s', 100, '', { series: { ...FULL(), pLeftFrac: [1, 1.5, 1] } }), 3, true)).toMatchObject({ cls: 'negative', detail: 'pLeftFrac' });
    expect(classifyRun(v2run('s', 100, '', { series: { ...FULL(), lineages: [1, 2.5, 3] } }), 3, true)).toMatchObject({ cls: 'notInteger', detail: 'lineages' });
    for (const mr of [3, 'x', null, [1, 2]]) expect(classifyRun(v2run('s', 100, '', { maxResidual: mr as unknown as Record<string, number> }), 3, true).cls).toBe('residualInvalid');
  });
  it('固定の族の Holm：検定不能は補正の上で p = 1、表示は null。族の大きさは縮まない', () => {
    expect(holmFixed([0.01, null], 2)).toEqual([0.02, null]);
    const a = holmFixed([0.01], 14)[0]!; expect(a).toBeCloseTo(0.14, 12);
    expect(() => holmFixed([0.1, 0.2, 0.3], 2)).toThrow(/族の大きさ/);
    const salts = ['#r0', '#r1'];
    const res = salts.flatMap(sl => H.map(h => v2run('s', h, sl, h === 25 ? { status: '停止' } : {})));
    const S = summarize(mergePart('D', [v2file('d', res, {}, salts)]), true, { family: { size: 14, include: (_s, q) => q === 'biomass' || q === 'diversified' } }) as unknown as { family: { size: number; present: number; untestable: number }; rows: { qty: string; paired: Record<string, unknown>[] }[] };
    expect(S.family).toMatchObject({ size: 14, present: 4, untestable: 4 });
    expect(S.rows.find(x => x.qty === 'biomass')!.paired[0].familyHolmP).toBeNull();
  });
});
