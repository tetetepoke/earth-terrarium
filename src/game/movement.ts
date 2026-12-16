// 歩き方（G1-alpha.15）：スティックの倒し具合だけで速さを決める（走るボタンは無い）。
// 少し倒す＝ゆっくり歩く → 半分ほど＝歩く → 端まで倒す＝走る（息を使う）。
// 息切れ中は端まで倒しても小走り（息を使わない）までにとどめ、息が戻るとまた走れる。

export type Gait = 'idle' | 'walk' | 'jog' | 'sprint' | 'crouch' | 'swim' | 'swimFast';

export const MOVE = {
  /** 倒しはじめ（これより小さいと止まる） */
  dead: 0.12,
  /** ここまでが歩き（ゆっくり → ふつう）。ここから小走りへ */
  walkTilt: 0.7,
  /** ここから先は走る（息があるとき） */
  jogTilt: 0.92,
  slow: 0.7, walk: 1.9, jog: 3.6, sprint: 5.2,
  crouch: 0.9, swim: 0.8, swimFast: 1.3,
} as const;

const lerp = (a: number, b: number, t: number) => a + (b - a) * Math.max(0, Math.min(1, t));

/** 倒し具合 mag（0〜1）から速さ m/s と歩き方。canRun＝息切れしていない、sprint＝Proコン B・Shift で倒し具合に関係なく走る */
export function gaitFor(mag: number, canRun: boolean, crouch: boolean, swimming: boolean, sprint = false): { speed: number; gait: Gait } {
  if (mag <= MOVE.dead) return { speed: 0, gait: 'idle' };
  const k = 0.4 + 0.6 * mag;
  if (swimming) return sprint && canRun ? { speed: MOVE.swimFast * k, gait: 'swimFast' } : { speed: MOVE.swim * k, gait: 'swim' };
  if (crouch) return { speed: MOVE.crouch * k, gait: 'crouch' };
  if (sprint && canRun) return { speed: MOVE.sprint * (0.6 + 0.4 * mag), gait: 'sprint' };
  if (mag >= MOVE.jogTilt && canRun) return { speed: MOVE.sprint, gait: 'sprint' };
  if (mag <= MOVE.walkTilt) return { speed: lerp(MOVE.slow, MOVE.walk, (mag - MOVE.dead) / (MOVE.walkTilt - MOVE.dead)), gait: 'walk' };
  const t = Math.min(1, (mag - MOVE.walkTilt) / (MOVE.jogTilt - MOVE.walkTilt));
  const speed = lerp(MOVE.walk, MOVE.jog, t * t * (3 - 2 * t));
  return { speed, gait: speed > 2.6 ? 'jog' : 'walk' };
}
