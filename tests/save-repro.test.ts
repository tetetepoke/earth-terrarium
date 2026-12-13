import { describe, expect, it } from 'vitest';
import { newRecord, reproWarning, SAVE_REPRO_VERSION, encodeFields, stampRepro } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { payloadFromWorld, stampRecordFromWorker } from '../src/storage/world-payload';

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
    // 来歴が不正な値：安全側（不明として注意）
    expect(reproWarning({ simTime: 5e8, saveRepro: SAVE_REPRO_VERSION, reproLowest: Number.NaN })).toMatch('大気の組成');
  });
});
