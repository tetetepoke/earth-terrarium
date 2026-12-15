import { describe, expect, it } from 'vitest';
import { LongRun } from '../src/runner/long-run';
import { physicsHash, newRecord, encodeFields } from '../src/sim/history';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { SPEEDS } from '../src/sim/simulation';
import { restoreWorkerWorld } from '../src/workers/world-init';
import { advanceCoupled } from '../src/runner/coupled-step';
import { fnv1a } from '../src/sim/hash';
import { SCIENCE_VERSION, SCIENCE_HISTORY } from '../src/sim/version';

/**
 * 科学計算の指紋（Phase 2-11）：決まった短い計算（環境＋生命）の結果のハッシュを、科学計算の版ごとに記録する。
 * 科学計算の結果が変わる変更をしたのに SCIENCE_VERSION を上げないと、このテストが失敗する。
 * 結果が変わる変更をしたら：SCIENCE_VERSION を上げ、SCIENCE_HISTORY に理由を書き、下の表に新しい版のハッシュを足す
 * （PC 計算エンジンの長期計算は、版が変わると引き継げなくなる。利用者に理由が表示される）
 */
const FINGERPRINTS: Record<string, { prebiotic: string; earlyOcean: string; app?: string }> = {
  'S11.1': { prebiotic: '4f66e32f:171625080101.60754', earlyOcean: '949cc583:511424773685.61444' },
  'S11.2': { prebiotic: 'd4dfb28b:158137589034.90222', earlyOcean: '80bf0969:445812540021.1414' },
  'S11.3': { prebiotic: 'f5bb994e:158329531200.0202', earlyOcean: '92276215:532944183331.1742' },
  'S11.4': { prebiotic: '75d74dd9:1561606014302.5315', earlyOcean: '73764760:309753361811.0828' },
  'S12.0': { prebiotic: '60bdc877:158823248483.6368', earlyOcean: '1d1d4108:448512558336.951' },
  'S12.1': { prebiotic: 'be788fa8:158829852924.06177', earlyOcean: '07e987bb:313377446218.7819' },
  'S12.2': { prebiotic: 'bf6d4cb2:158848106515.73026', earlyOcean: 'a8c2cb54:448537429632.2951' },
  // S12.3：LongRun の結果は S12.2 と同じ。アプリ（Worker）と PC 計算エンジンの結合の区切りが変わった（app の指紋を加えた）
  'S12.3': { prebiotic: 'bf6d4cb2:158848106515.73026', earlyOcean: 'a8c2cb54:448537429632.2951', app: 'be44f397:f424bd4e:0' },
  // S12.4：発生の創始を bio.step の後（刻みの終わりの時刻 t）へ。app の指紋は短い計算で生命が生まれないので同じ
  'S12.4': { prebiotic: '432d647d:183387233608.16852', earlyOcean: '5ef86698:658136277043.6414', app: 'be44f397:f424bd4e:0' }
};

describe('科学計算の指紋', () => {
  it(`科学計算の版 ${SCIENCE_VERSION} の決まった計算の結果が記録と同じ（変えたら SCIENCE_VERSION を上げる）`, () => {
    const h = (preset: string) => { const r = LongRun.create({ preset, seed: 'fingerprint', dtYears: 1e6, N: 8, lambda: 1e-14 }); for (let k = 0; k < 4; k++) r.step(); return physicsHash(r.world) + ':' + JSON.stringify(r.metrics().biomass); };
    // アプリ（Worker）・PC 計算エンジンの経路（S12.3〜）：Worker と同じ復元から、ふつうの速さ（1年/秒）と地質の速さ（100万年/秒）を結合の関数で進める
    const app = () => {
      const w = generateWorld('fingerprint', { ...presetById('prebiotic')!.params, gridResolution: 8 });
      const x = restoreWorkerWorld(newRecord(w), encodeFields(w));
      const year = SPEEDS.find(t => t.id === 'year')!, myr = SPEEDS.find(t => t.id === 'myr')!;
      advanceCoupled(x.sim, x.life, 3 * year.dt, year.dt, Infinity, false);
      advanceCoupled(x.sim, x.life, 3 * myr.dt, myr.dt, Infinity, true);
      const lf = x.life!.encode();
      return physicsHash(x.sim.world) + ':' + fnv1a(Object.keys(lf).sort().map(k => lf[k].data)) + ':' + JSON.stringify(x.life!.bio.summary(false).biomass);
    };
    const got: { prebiotic: string; earlyOcean: string; app?: string } = { prebiotic: h('prebiotic'), earlyOcean: h('early-ocean') };
    if (FINGERPRINTS[SCIENCE_VERSION]?.app !== undefined) got.app = app();
    console.log('fingerprint', SCIENCE_VERSION, JSON.stringify(got));
    expect(SCIENCE_HISTORY[0].version).toBe(SCIENCE_VERSION);
    expect(got).toEqual(FINGERPRINTS[SCIENCE_VERSION]);
  }, 120000);
});
