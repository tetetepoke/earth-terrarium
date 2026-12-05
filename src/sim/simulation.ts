import { YEAR } from './constants';
import { celestialAt, type CelestialState } from './celestial';
import { dailyMeanInsolation, instantInsolation } from './insolation';
import { ThermalModel } from './thermal';
import type { WorldState } from './world';

/**
 * 時間発展のまとめ役。天体（解析解）→ 日射量 → 熱収支 の順に進める。
 *
 * 速さの段階ごとに時間刻みを固定する（同じ段階の選び方なら同じ結果になる）。
 * 刻みが太陽日の 1/4 より短いときは瞬間の日射量（昼と夜が出る）、長いときは日平均を使う。
 * 倍率は目標値で、処理が追いつかないときは刻みを広げずに遅くなる（実際の速さを表示する）。
 */
export interface SpeedTier { id: string; label: string; rate: number; dt: number }
export const SPEEDS: SpeedTier[] = [
  { id: 'x1', label: '×1', rate: 1, dt: 10 },
  { id: 'x10', label: '×10', rate: 10, dt: 30 },
  { id: 'x100', label: '×100', rate: 100, dt: 120 },
  { id: 'x1000', label: '×1000', rate: 1000, dt: 900 },
  { id: 'day', label: '1日/秒', rate: 86400, dt: 6 * 3600 },
  { id: 'year', label: '1年/秒', rate: YEAR, dt: 10 * 86400 }
];

export class Simulation {
  readonly thermal: ThermalModel;
  readonly insolation: Float32Array;
  celestial: CelestialState;
  /** 経過時間 [s] */
  t: number;

  constructor(readonly world: WorldState) {
    this.thermal = new ThermalModel(world);
    this.insolation = new Float32Array(world.grid.cellCount);
    this.t = world.simTime * YEAR;
    this.celestial = celestialAt(world.params, world.derived, this.t);
    instantInsolation(world.grid, this.celestial, this.insolation);
  }

  /** dt 秒を1ステップ進める */
  step(dt: number) {
    const w = this.world;
    const mid = celestialAt(w.params, w.derived, this.t + dt / 2);
    const solarDay = Math.abs(w.derived.solarDay);
    const daily = !(dt < solarDay / 4);
    if (daily) dailyMeanInsolation(w.grid, mid, this.insolation);
    else instantInsolation(w.grid, mid, this.insolation);
    const err = this.thermal.step(dt, this.insolation);
    this.t += dt;
    w.simTime = this.t / YEAR;
    this.celestial = celestialAt(w.params, w.derived, this.t);
    // 表示用：今の瞬間の日射量（日平均で進めたときも、表示は今の昼夜）
    if (daily) instantInsolation(w.grid, this.celestial, this.insolation);
    return err;
  }

  /** 指定した秒数を、刻み dt で進める（途中で maxMs を超えたら止める）。進めた秒数を返す */
  advance(seconds: number, dt: number, maxMs = Infinity) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let done = 0;
    while (done + dt <= seconds + 1e-9) {
      this.step(dt);
      done += dt;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - t0 > maxMs) break;
    }
    return done;
  }
}
