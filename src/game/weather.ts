// 時刻・気温・雨（Phase G1）。Three.js と DOM を使わない。
// 平均気温・降水量・雲量は科学エンジンのスナップショットから。1日の気温の変化と雨の降り方は簡単な統計モデル（推定）。
// - 気温 = セルの地表気温 − 気温減率 6.5 ℃/km ×（その場所の標高 − セルの平均の標高） ＋ 日較差（雲が多いほど小さい）×正弦（最高 14時ごろ）− 雨のとき 2 ℃
// - 雨：1時間ごとのマルコフ連鎖。雨の時間の割合 ≈ 年降水量 / 8000 mm（1時間 1 mm 前後の雨を想定）、平均の長さ3時間
import type { EnvSnapshot } from './world';
import { mulberry, hashStr } from './rng';

export const DAY_MIN = 1440;

export class Weather {
  minutes = 6.5 * 60;   // ゲーム内の経過時間（分）。1日目の 6:30 から
  raining = false;
  private hourAcc = 0;
  private rnd: () => number;
  readonly rainFraction: number;
  readonly amplitude: number;

  constructor(readonly env: EnvSnapshot) {
    this.rnd = mulberry(hashStr(env.seed + ':weather'));
    this.rainFraction = Math.max(0.03, Math.min(0.3, env.precipitationMmPerYear / 8000));
    this.amplitude = 6 * (1 - 0.5 * (env.cloud ?? 0.5));
  }
  get day() { return Math.floor(this.minutes / DAY_MIN) + 1; }
  get hour() { return (this.minutes % DAY_MIN) / 60; }
  /** 太陽の高さ（−1〜1、0 が日の出・日の入り）。赤道付近なので 6時に日の出・18時に日の入り。 */
  get sun() { return Math.sin((this.hour - 6) / 24 * Math.PI * 2); }
  get night() { return this.sun < -0.05; }
  airTemp(localHeight = 0) {
    const t = this.env.surfaceTemperatureC - 0.0065 * (localHeight - this.env.elevation) + this.amplitude * Math.sin((this.hour - 8) / 24 * Math.PI * 2);
    return t - (this.raining ? 2 : 0);
  }
  advance(dtMin: number) {
    this.minutes += dtMin;
    this.hourAcc += dtMin;
    const stop = 1 / 3, start = this.rainFraction / (1 - this.rainFraction) * stop;
    while (this.hourAcc >= 60) {
      this.hourAcc -= 60;
      if (this.raining ? this.rnd() < stop : this.rnd() < start) this.raining = !this.raining;
    }
  }
  clock() { const h = Math.floor(this.hour), m = Math.floor((this.hour - h) * 60); return `${this.day}日目 ${h}:${String(m).padStart(2, '0')}`; }
}
