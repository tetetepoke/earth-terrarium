// スタミナ（息）：数秒〜1分半の短い全力の余力。G1-alpha.13 で体（survival.ts）から分けた。
// ・ゲーム内の時刻（1秒＝1分、眠ると30倍）ではなく「実時間の秒」で進める。時刻の速さを変えても走れる時間は変わらない。
// ・長い時間の疲労（Body.fatigue：起きている時間で増え、眠ると取れる）とは別に管理し、疲労は最大値を少し下げるだけ。
// ・空腹・脱水は段階的に、消費を増やし回復を遅くする。
// 数値は遊びやすさの暫定目標（平地で走り続けて約75秒、立ち止まって約12秒で全回復、歩くと約35秒で全回復）。
// 生理学の検証はしていないゲーム用の近似。

export type StaminaMode = 'rest' | 'walk' | 'jog' | 'run' | 'crouch' | 'swim' | 'swimFast' | 'float' | 'sleep' | 'work';

export const STAMINA = {
  max: 100,
  /** 平地を走ると 1 秒に減る量（100 ÷ 75 秒） */
  runDrain: 100 / 75,
  /** 泳ぐ（ふつう約4分・速く約1分で空。G2-alpha.3 で 150 秒・45 秒から延ばし、川を泳いで渡れるように） */
  swimDrain: 100 / 240,
  swimFastDrain: 100 / 60,
  /** 回復（1 秒あたり）：立ち止まる・眠る／しゃがみ歩き／歩く */
  restRegen: 100 / 12,
  crouchRegen: 100 / 25,
  walkRegen: 100 / 35,
  /** 小走り（スティックを大きく倒す）：息は使わず、ゆっくり戻る（約60秒で全回復） */
  jogRegen: 100 / 60,
  /** 水の中で止まって浮く：ゆっくり息が戻る（約75秒で全回復）。息切れしても、浮いて休めば泳ぎ出せる */
  floatRegen: 100 / 75,
  /** 小走りでも息が上がる坂 */
  jogSteep: 0.12,
  /** 減るのが止まってから回復が始まるまで（秒） */
  regenDelay: 0.6,
  /** 使い切ったら、ここまで戻るまで走れない（息切れ） */
  recoverTo: 35,
  /** 歩きでも息が上がる坂（高さ ÷ 水平距離） */
  walkSteep: 0.2,
} as const;

export interface StaminaInput {
  mode: StaminaMode;
  /** 進む向きの坂（上り＋・下り−、高さ ÷ 水平距離） */
  grade: number;
  /** 持っている重さ kg */
  loadKg: number;
  kcal: number;
  /** 体の水分の余裕 L */
  water: number;
  /** 長い時間の疲労 0〜100 */
  fatigue: number;
}

/** 空腹・脱水の段階（0 ふつう／1 少し／2 かなり／3 尽きた）。どちらか悪い方 */
export function needStage(kcal: number, water: number): 0 | 1 | 2 | 3 {
  const k = kcal <= 0 ? 3 : kcal < 250 ? 2 : kcal < 600 ? 1 : 0;
  const w = water <= 0 ? 3 : water < 0.35 ? 2 : water < 0.8 ? 1 : 0;
  return Math.max(k, w) as 0 | 1 | 2 | 3;
}
const DRAIN_BY_STAGE = [1, 1.15, 1.35, 1.6];
const REGEN_BY_STAGE = [1, 0.85, 0.6, 0.4];

/** 疲労・空腹・脱水を反映した最大値。疲労 70 までは下がらず、100 で 75%。尽きた状態ではさらに 8 割 */
export function staminaMax(fatigue: number, stage: number): number {
  const f = fatigue <= 70 ? 1 : 1 - Math.min(1, (fatigue - 70) / 30) * 0.25;
  return STAMINA.max * f * (stage >= 3 ? 0.8 : 1);
}

/** 1 秒あたりの増減（＋回復・−消費）。回復の待ち時間は含まない */
export function staminaRate(i: StaminaInput): number {
  const stage = needStage(i.kcal, i.water);
  const load = Math.max(0, i.loadKg - 15);
  const loadDrain = 1 + Math.min(0.8, load / 30);           // 15 kg を超えると重くなる（45 kg で 1.8 倍）
  const loadRegen = i.loadKg > 25 ? 0.8 : 1;
  const up = Math.max(0, i.grade);
  let drain = 0;
  if (i.mode === 'run') drain = STAMINA.runDrain * (1 + Math.min(0.6, up) * 2.5) * (i.grade < -0.1 ? 0.85 : 1);
  else if (i.mode === 'swim') drain = STAMINA.swimDrain;
  else if (i.mode === 'swimFast') drain = STAMINA.swimFastDrain;
  else if (i.mode === 'jog' && up > STAMINA.jogSteep) drain = (up - STAMINA.jogSteep) * 6;
  else if ((i.mode === 'walk' || i.mode === 'crouch') && up > STAMINA.walkSteep) drain = (up - STAMINA.walkSteep) * 5;   // 急な上り坂は歩いても息が上がる
  if (drain > 0) return -drain * loadDrain * DRAIN_BY_STAGE[stage];
  const regen = i.mode === 'float' ? STAMINA.floatRegen : i.mode === 'jog' ? STAMINA.jogRegen : i.mode === 'walk' ? STAMINA.walkRegen : i.mode === 'crouch' ? STAMINA.crouchRegen : STAMINA.restRegen;   // rest / sleep / work
  return regen * loadRegen * REGEN_BY_STAGE[stage];
}

/** 体の stamina・winded を持つ物（セーブに入る Body） */
export interface StaminaHolder { stamina: number; winded?: boolean; staminaIdle?: number }

/** 実時間 dt 秒ぶん進める。戻り値はこのフレームの増減（＋回復・−消費・0 変化なし） */
export function stepStamina(b: StaminaHolder, dt: number, i: StaminaInput): number {
  if (dt <= 0) return 0;
  const max = staminaMax(i.fatigue, needStage(i.kcal, i.water));
  const rate = staminaRate(i);
  const before = b.stamina;
  if (rate < 0) {
    b.staminaIdle = 0;
    b.stamina = Math.max(0, b.stamina + rate * dt);
    if (b.stamina <= 0) b.winded = true;
  } else {
    b.staminaIdle = (b.staminaIdle ?? 99) + dt;
    if (b.staminaIdle >= STAMINA.regenDelay) b.stamina = Math.min(max, b.stamina + rate * dt);
    if (b.stamina > max) b.stamina = Math.max(max, b.stamina - 20 * dt);   // 疲れで最大値が下がったときはゆっくり合わせる
  }
  if (b.winded && b.stamina >= STAMINA.recoverTo) b.winded = false;
  return b.stamina - before;
}

/** 走れるか（息切れ中・使い切った直後は走れない） */
export const canRun = (b: StaminaHolder) => !b.winded && b.stamina > 0;

/** 一度に使う（火おこし・攻撃など）。足りなければ 0 まで */
export function spendStamina(b: StaminaHolder, n: number) {
  b.stamina = Math.max(0, b.stamina - n); b.staminaIdle = 0;
  if (b.stamina <= 0) b.winded = true;
}
