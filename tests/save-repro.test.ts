import { describe, expect, it } from 'vitest';
import { newRecord, reproWarning, SAVE_REPRO_VERSION, encodeFields } from '../src/sim/history';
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
});
