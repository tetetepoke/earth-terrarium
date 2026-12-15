// 人の体（Phase G1）。Three.js と DOM を使わない。時間はゲーム内の分（1分 = 60秒）で進める。
// 数値は成人の生理の代表値の概数を、遊べる速さに合わせた【ゲーム用の近似】（医学的なモデルではない。詳しくは docs/GAMEPLAY_G1.md）。
// - エネルギー（2026-12-14 iPhone の先行プレイを受けて調整）：ゲームの1日は実時間24分と短いので、実際の1日の消費量
//   （約2,000〜2,500 kcal）をそのまま当てると、満腹から空腹まで10分足らずになってしまう。遊びやすさを優先し、
//   消費は「ゲーム内の1分あたり」で 安静 0.55・しゃがむ 0.7・歩く 0.8・作業 0.9・走る／泳ぐ 1.4・眠る 0.6 kcal とする。
//   満腹 2,500 → 空腹の目安 500 kcal まで、安静で約60分・歩き回って約40分・走り続けて約24分（実時間）。行動で消費が変わる
// - 水分：同じ考え方で、満タン 3 L から空まで安静で約60分（汗をかく行動・暑さ・食あたりで速くなる）
// - 体温：37℃に戻ろうとするが、外気・雨・風・火・寝床・毛皮で熱の出入りが変わる。35℃未満は低体温症、39.5℃超は熱中症
// - 疲労：起きている間は1時間あたり約6%たまる（16時間で限界）。眠ると戻る。寝床・小屋があると早く戻る
// - 栄養：たんぱく質・脂質・炭水化物・ビタミンCの7日間の充足（0〜1）。足りないとけがの治りが遅い
import type { Nutrition } from './data';

export type Activity = 'rest' | 'walk' | 'run' | 'crouch' | 'work' | 'sleep';
export interface Surroundings {
  airC: number;          // 気温 ℃
  wet: boolean;          // 雨にぬれている（屋根の下でない）
  fireHeat: number;      // 焚き火の暖かさ 0〜1（近いほど大きい）
  bed: boolean;          // 寝床の上
  shelter: boolean;      // 小屋の中
  clothing: number;      // 服の保温（0〜0.9。装備した衣服の合計）
}

export const MAX_KCAL = 2500, MAX_WATER = 3.0;
/** ゲーム内の1分あたりの消費 kcal（行動ごと）。ゲーム用の近似 */
export const KCAL_PER_MIN: Record<Activity, number> = { rest: 0.55, crouch: 0.7, walk: 0.8, work: 0.9, run: 1.4, sleep: 0.6 };
const WATER_PER_MIN = 3.0 / 60 / 60;

export class Body {
  hp = 100;               // 体力
  kcal = 1800;            // エネルギー（満腹度）
  water = 2.4;            // 体の水分の余裕 L
  temp = 37;              // 体温 ℃
  fatigue = 10;           // 疲労 0〜100
  stamina = 100;          // 短い全力の余力
  injury = 0;             // けが 0〜100（出血で体力が減る）
  sick = 0;               // 食あたり（分）
  nutr = { protein: 0.7, fat: 0.7, carb: 0.7, vitC: 0.7 };
  alive = true;
  cause = '';
  awakeMinutes = 0;

  /** dtMin 分だけ体を進める。死んだら false。 */
  step(dtMin: number, act: Activity, env: Surroundings): boolean {
    if (!this.alive) return false;
    // エネルギー
    let burn = KCAL_PER_MIN[act];
    // 寒いと震えて熱を作る（エネルギーを使う）
    if (this.temp < 36.5) burn += 0.3 * (36.5 - this.temp);
    this.kcal = Math.max(0, this.kcal - burn * dtMin);
    // 水分（汗：走る・暑い・熱）
    let wLoss = WATER_PER_MIN * (act === 'run' ? 2 : act === 'walk' || act === 'work' ? 1.4 : act === 'sleep' ? 0.6 : 1);
    if (env.airC > 28) wLoss *= 1 + (env.airC - 28) * 0.08;
    if (this.sick > 0) wLoss *= 2.2;
    this.water = Math.max(0, this.water - wLoss * dtMin);
    // 体温：熱の出入り（ニュートンの冷却の簡単な形）。服を着ていない人は 28℃ 前後が快適
    // 服（G1-alpha.8 で追加）は係数 18、小屋・寝床は追加前と同じ係数 10 のまま（衣服の追加で小屋・寝床の効きが変わらないように分ける）
    const cloth = Math.min(0.9, env.clothing), cover = (env.shelter ? 0.35 : 0) + (env.bed && act === 'sleep' ? 0.25 : 0);
    const insulation = cloth + cover;
    const comfort = 28 - (act === 'run' ? 12 : act === 'walk' || act === 'work' ? 6 : 0) - cloth * 18 - cover * 10 - env.fireHeat * 16; // 保温で快適な気温が下がる（服0.9で約16 ℃。ゲーム用の近似で、生理学的な検証はしていない）
    let k = 0.004 * (env.wet ? 2.4 : 1) * (1 - Math.min(0.7, insulation));
    const target = 37 + (env.airC - comfort) * 0.12;
    this.temp += (Math.min(41, Math.max(32, target)) - this.temp) * Math.min(1, k * dtMin * 6);
    // 疲労
    if (act === 'sleep') {
      const rate = 100 / (8 * 60) * (env.shelter ? 1.25 : 1) * (env.bed ? 1.2 : 0.8) * (this.temp < 35.5 ? 0.4 : 1);
      this.fatigue = Math.max(0, this.fatigue - rate * dtMin);
      this.awakeMinutes = 0;
    } else {
      this.fatigue = Math.min(100, this.fatigue + (100 / (16 * 60)) * (act === 'run' ? 1.6 : 1) * dtMin);
      this.awakeMinutes += dtMin;
    }
    // スタミナ（ゲーム内の分ではなく、短い動作の余力。1分で大きく変わる）
    if (act === 'run') this.stamina = Math.max(0, this.stamina - 9 * dtMin);
    else this.stamina = Math.min(100 - this.fatigue * 0.4, this.stamina + (act === 'sleep' || act === 'rest' ? 12 : 6) * dtMin);
    // 栄養の充足は7日でゆっくり下がる
    const decay = dtMin / (7 * 1440);
    for (const key of ['protein', 'fat', 'carb', 'vitC'] as const) this.nutr[key] = Math.max(0, this.nutr[key] - decay);
    if (this.sick > 0) this.sick = Math.max(0, this.sick - dtMin);
    // 体力の増減
    let dmg = 0;
    if (this.kcal <= 0) dmg += 100 / (4 * 1440);               // 飢え（遊びやすく4日で尽きる程度）
    if (this.water <= 0) dmg += 100 / (1.5 * 1440);            // 脱水
    if (this.temp < 35) dmg += (35 - this.temp) * 0.08;        // 低体温症
    if (this.temp > 39.5) dmg += (this.temp - 39.5) * 0.08;    // 熱中症
    if (this.fatigue >= 100) dmg += 0.02;
    if (this.injury > 0) dmg += this.injury * 0.0015;          // 出血
    if (this.sick > 0) dmg += 0.01;
    // 回復：食べて水があり、体温が保たれ、けががなく、休んでいる
    const nutrOK = Math.min(1, (this.nutr.protein + this.nutr.fat + this.nutr.carb + this.nutr.vitC) / 3);
    if (this.kcal > 300 && this.water > 0.3 && this.temp > 35.5 && this.temp < 39 && this.sick <= 0) {
      const heal = (act === 'sleep' ? 0.12 : 0.03) * nutrOK;
      this.hp = Math.min(100, this.hp + heal * dtMin);
      this.injury = Math.max(0, this.injury - (act === 'sleep' ? 0.08 : 0.02) * nutrOK * dtMin);
    }
    this.hp -= dmg * dtMin;
    if (this.hp <= 0) {
      this.hp = 0; this.alive = false;
      this.cause = this.water <= 0 ? '脱水' : this.kcal <= 0 ? '飢え' : this.temp < 35 ? '低体温症' : this.temp > 39.5 ? '熱中症' : this.injury > 0 ? 'けが' : this.sick > 0 ? '食あたり' : '疲労';
      return false;
    }
    return true;
  }

  /** 食べる・飲む。rng は 0〜1 の乱数（食あたりの判定）。食あたりになったら true。 */
  eat(f: Nutrition & { rawRisk?: number }, rng: number): boolean {
    this.kcal = Math.min(MAX_KCAL, this.kcal + f.kcal);
    this.water = Math.min(MAX_WATER, this.water + f.water);
    // 1日に必要な量の概数：たんぱく質60 g・脂質60 g・炭水化物300 g・ビタミンC 100 mg（ここでは mg を g と同じ桁で扱う）
    this.nutr.protein = Math.min(1, this.nutr.protein + f.protein / 60 / 7 * 3);
    this.nutr.fat = Math.min(1, this.nutr.fat + f.fat / 60 / 7 * 3);
    this.nutr.carb = Math.min(1, this.nutr.carb + f.carb / 300 / 7 * 3);
    this.nutr.vitC = Math.min(1, this.nutr.vitC + f.vitC / 100 / 7 * 3);
    if (f.rawRisk && rng < f.rawRisk) { this.sick = Math.max(this.sick, 240); return true; }
    return false;
  }

  drink(liters: number, risk: number, rng: number): boolean {
    this.water = Math.min(MAX_WATER, this.water + liters);
    if (rng < risk) { this.sick = Math.max(this.sick, 180); return true; }
    return false;
  }

  /** けが。defense（服・盾の防御の合計）で受ける量が減る（1 につき 6%、最大 60%） */
  hurt(amount: number, defense = 0) {
    amount *= 1 - Math.min(0.6, defense * 0.06);
    this.hp -= amount * 0.6;
    this.injury = Math.min(100, this.injury + amount * 0.8);
    if (this.hp <= 0) { this.hp = 0; this.alive = false; this.cause = 'けが'; }
  }
}
