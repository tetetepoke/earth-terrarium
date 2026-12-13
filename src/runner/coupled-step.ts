import type { Simulation } from '../sim/simulation';
import type { LifeEngine } from '../life/engine';
import { lifeInputs } from '../life/adapter';

/**
 * 環境と生命の結合の 1 刻み（S12.19、科学計算 S12.3）。アプリの Worker・PC 計算エンジン・長期計算（LongRun）が同じ関数を使う。
 *
 * 結合の区切りは**計算の時刻**で決まる：環境の 1 刻み（dt）ごとに、
 *   1. 生物の有機物の埋没の有無を環境へ伝える（sim.bioBurial = life.alive）
 *   2. 環境を dt 進める（地質の速さは stepGeo）
 *   3. 生命を同じ dt だけ、進めた後の環境で進める
 *   4. 生命が使った・出した物質を環境へ返す（共通 API：applyLifeExchange）
 * の順に必ず進める。実時間（壁時計）・保存・一時停止・描画・通信は、この区切りの数と中身を変えない（Worker は刻みの間でだけ保存・描画する）。
 * 以前の Worker・PC 計算エンジンは、生命を実時間（約 0.5 秒・計算時間の 4 倍）ごとにまとめて進め、保存の時にもまとめた分を進めていたため、
 * 保存の頻度・端末の速さで結果が変わった（S12.18 で発見。docs/SIMULATION_MODELS.md §36.11）。
 *
 * guard：生命の部分の失敗を環境の計算から切り離すための包み（Worker は生命だけを止める）。止まった後は fallback を返し、生命の部分を呼ばない。
 * dtYears：生命の交換に渡す年数（LongRun は設定の年数をそのまま渡す。dt / YEAR と浮動小数で 1 ulp 違うことがあるため）
 */
export type LifeGuard = <T>(f: () => T, fallback: T) => T;
const direct: LifeGuard = (f) => f();
export const YEAR_SECONDS = 31557600;

export function coupledStep(sim: Simulation, life: LifeEngine | null, dt: number, geo: boolean, guard: LifeGuard = direct, dtYears = dt / YEAR_SECONDS) {
  if (life) guard(() => { sim.bioBurial = life.alive; }, undefined);
  if (geo) sim.stepGeo(dt); else sim.step(dt);
  if (life) guard(() => { life.step(dt, lifeInputs(sim)); sim.applyLifeExchange(life.drainExchange(), dtYears); }, undefined);
}

/**
 * Simulation.advance と同じ時間の配り方（seconds のうち dt の整数倍だけ、処理の予算 maxMs まで）で、1 刻みずつ coupledStep を進める。
 * 処理の予算（実時間）は「この呼び出しで何刻み進めるか」だけを決め、各刻みの中身は変えない。進めた計算の時間（秒）を返す
 */
export function advanceCoupled(sim: Simulation, life: LifeEngine | null, seconds: number, dt: number, maxMs = Infinity, geo = false, guard: LifeGuard = direct) {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const t0 = now();
  let done = 0;
  while (done + dt <= seconds + 1e-9) {
    coupledStep(sim, life, dt, geo, guard);
    done += dt;
    if (now() - t0 > maxMs) break;
  }
  return done;
}
