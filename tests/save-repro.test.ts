import { describe, expect, it } from 'vitest';
import { newRecord, reproWarning, reproVersionError, SAVE_REPRO_VERSION, encodeFields, stampRepro } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { payloadFromWorld, payloadOf, stampRecordFromWorker, worldFromPayload } from '../src/storage/world-payload';

// S12.18（チャッピーの「S12.17 中間レビュー」回答①②）：実行・保存の再現性の版と由来の記録、旧アプリ・不明な由来の保存の注意
const w = generateWorld('repro-ver', { ...presetById('prebiotic')!.params, gridResolution: 8 });

describe('実行・保存の再現性の版と由来（S12.18）', () => {
  it('アプリの保存（Worker の snapshot）は版と由来 app を記録し、注意は出ない', () => {
    const r = newRecord(w);
    stampRecordFromWorker(r, { simTime: 1e6, rng: w.rng, params: w.params, fields: encodeFields(w) });
    expect(r.saveRepro).toBe(SAVE_REPRO_VERSION);
    expect(r.origin).toBe('app');
    expect(reproWarning(r)).toBeNull();
  });
  it('PC の保存は版と由来 pc-longrun を記録し、RAM の地球の params を書く', () => {
    const r = structuredClone(newRecord(w));
    const p = payloadFromWorld('t', r, w);
    expect(p.record).toMatchObject({ saveRepro: SAVE_REPRO_VERSION, origin: 'pc-longrun' });
    expect((p.record as typeof r).params).toBe(w.params);
  });
  it('版の無い保存（0.30.18 より前のアプリ・由来の分からない保存）は、計算が進んでいれば必ず注意する。欠けた量は補わない', () => {
    const old = { simTime: 5e8 } as Parameters<typeof reproWarning>[0];
    expect(reproWarning(old)).toMatch('由来の分からない');
    expect(reproWarning({ simTime: 5e8, origin: 'pc-longrun' })).toMatch('由来の分からない'); // 由来だけで版が無い：安全側
    expect(reproWarning({ simTime: 0 })).toBeNull();                                        // 生成した直後
  });
  it('S12.19：いまより新しい版・不正な版の保存は注意する（以前は >= で黙って通していた）', () => {
    expect(SAVE_REPRO_VERSION).toBe(2);
    expect(reproWarning({ simTime: 5e8, saveRepro: SAVE_REPRO_VERSION + 1 })).toMatch('知らない再現性の版');
    expect(reproWarning({ simTime: 0, saveRepro: 99 })).toMatch('知らない再現性の版');
    expect(reproWarning({ simTime: 5e8, saveRepro: 1.5 })).toMatch('知らない再現性の版');
    expect(reproWarning({ simTime: 5e8, saveRepro: -1 })).toMatch('知らない再現性の版');
  });
  it('S12.19：版 1（生命の区切りが実時間で決まっていた版）の保存は注意する', () => {
    expect(reproWarning({ simTime: 5e8, saveRepro: 1, origin: 'app' })).toMatch('生命の計算の区切り');
    expect(reproWarning({ simTime: 5e8, saveRepro: 1, origin: 'app' })).not.toMatch('大気の組成');
  });
  it('S12.19：来歴は保存し直しても残る（旧版の保存を読んで保存し直しても、注意を消さない）', () => {
    // 版の無い保存（計算が進んでいる）→ 今の版で保存し直す：来歴 0 のまま、大気と生命の両方の注意が残る
    const legacy = structuredClone(newRecord(w)); legacy.simTime = 5e8;
    stampRepro(legacy, 'app');
    expect(legacy).toMatchObject({ saveRepro: SAVE_REPRO_VERSION, reproLowest: 0 });
    expect(reproWarning(legacy)).toMatch('大気の組成');
    expect(reproWarning(legacy)).toMatch('生命の計算の区切り');
    stampRepro(legacy, 'app');                       // もう一度保存し直しても
    expect(legacy.reproLowest).toBe(0);
    // 版 1 → 今の版：来歴 1
    const v1 = structuredClone(newRecord(w)); v1.simTime = 5e8; v1.saveRepro = 1;
    stampRecordFromWorker(v1, { simTime: 6e8, rng: w.rng, params: w.params, fields: encodeFields(w) });
    expect(v1).toMatchObject({ saveRepro: SAVE_REPRO_VERSION, reproLowest: 1 });
    expect(reproWarning(v1)).toMatch('生命の計算の区切り');
    // 新しく作った地球（simTime 0）から今の版だけで保存：来歴は今の版、注意なし
    const fresh = structuredClone(newRecord(w));
    stampRecordFromWorker(fresh, { simTime: 1e6, rng: w.rng, params: w.params, fields: encodeFields(w) });
    expect(fresh.reproLowest).toBe(SAVE_REPRO_VERSION);
    expect(reproWarning(fresh)).toBeNull();
    // 来歴が不正な値：S12.20 から扱えない記録として注意し、計算・上書きを拒否する（下の S12.20 の検査）
    expect(reproWarning({ simTime: 5e8, saveRepro: SAVE_REPRO_VERSION, reproLowest: Number.NaN })).toMatch('知らない再現性の来歴');
  });
});

// S12.20（チャッピーの「S12.19 中間レビュー」項目3）：未知の将来版・不正な値・矛盾した来歴は、丸めて上書きせず、計算・保存を拒否して元の来歴を残す
describe('扱えない再現性の版・来歴の拒否（S12.20）', () => {
  const bads: [string, Partial<{ saveRepro: unknown; reproLowest: unknown }>, RegExp][] = [
    ['未知の将来版', { saveRepro: SAVE_REPRO_VERSION + 1 }, /知らない再現性の版/],
    ['大きすぎる版', { saveRepro: 1e9 }, /知らない再現性の版/],
    ['NaN の版', { saveRepro: Number.NaN }, /知らない再現性の版/],
    ['Infinity の版', { saveRepro: Number.POSITIVE_INFINITY }, /知らない再現性の版/],
    ['小数の版', { saveRepro: 1.5 }, /知らない再現性の版/],
    ['負の版', { saveRepro: -1 }, /知らない再現性の版/],
    ['文字列の版', { saveRepro: '2' }, /知らない再現性の版/],
    ['null の版', { saveRepro: null }, /知らない再現性の版/],
    ['未知の将来の来歴', { saveRepro: SAVE_REPRO_VERSION, reproLowest: SAVE_REPRO_VERSION + 1 }, /知らない再現性の来歴/],
    ['NaN の来歴', { saveRepro: SAVE_REPRO_VERSION, reproLowest: Number.NaN }, /知らない再現性の来歴/],
    ['負の来歴', { saveRepro: 1, reproLowest: -3 }, /知らない再現性の来歴/],
    ['小数の来歴', { saveRepro: 2, reproLowest: 0.5 }, /知らない再現性の来歴/],
    ['来歴が版より新しい（矛盾）', { saveRepro: 1, reproLowest: 2 }, /矛盾/],
    ['来歴だけで版が無い（欠落）', { reproLowest: 1 }, /版（saveRepro）がありません/]
  ];
  for (const [name, f, re] of bads) it(`${name}：注意し、保存（stampRepro）を拒否して記録を書き換えない`, () => {
    const r = structuredClone(newRecord(w)) as ReturnType<typeof newRecord> & Record<string, unknown>;
    r.simTime = 5e8; Object.assign(r, f);
    const before = structuredClone(r);
    expect(reproVersionError(r)).toMatch(re);
    expect(reproWarning(r)).toMatch(re);
    expect(() => stampRepro(r, 'app')).toThrow(re);
    expect(() => stampRecordFromWorker(r, { simTime: 6e8, rng: w.rng, params: w.params, fields: encodeFields(w) })).toThrow(re);
    expect(() => payloadFromWorld('t', r, w)).toThrow(re);
    // 元の来歴・時刻・由来はそのまま（以前は Math.min で今の版へ丸め、注意が消えた）
    expect(Object.is(r.saveRepro, before.saveRepro)).toBe(true);
    expect(Object.is(r.reproLowest, before.reproLowest)).toBe(true);
    expect(r.simTime).toBe(before.simTime);
    expect(r.origin).toBe(before.origin);
    expect(r.params).toEqual(before.params);
  });
  it('PC の読み込み（worldFromPayload）も扱えない版の記録を開かない', () => {
    const r = structuredClone(newRecord(w)); r.simTime = 5e8; r.saveRepro = SAVE_REPRO_VERSION + 1;
    expect(() => worldFromPayload(payloadOf('t', r, encodeFields(w)))).toThrow(/知らない再現性の版/);
  });
  it('扱える組み合わせは拒否しない（版の無い旧保存・版 0〜今の版・来歴 ≤ 版）', () => {
    expect(reproVersionError({})).toBeNull();
    for (let v = 0; v <= SAVE_REPRO_VERSION; v++) for (let lo = 0; lo <= v; lo++) expect(reproVersionError({ saveRepro: v, reproLowest: lo })).toBeNull();
    const r = structuredClone(newRecord(w)); r.simTime = 5e8; r.saveRepro = 1; r.reproLowest = 0;
    stampRepro(r, 'app');
    expect(r).toMatchObject({ saveRepro: SAVE_REPRO_VERSION, reproLowest: 0 });
  });
  it('PC の読み込みは生命の領域の版を返す（PC の生命エンジンの作成の前の checkFields に渡す）', () => {
    const r = structuredClone(newRecord(w));
    const p = payloadOf('t', r, encodeFields(w), undefined, {});
    expect(worldFromPayload(p).lifeVersion).toBeTypeOf('number');
  });
});
