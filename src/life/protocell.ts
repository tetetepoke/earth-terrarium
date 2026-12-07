import type { Conditions } from './environment';
import { WATER } from './environment';

/**
 * 原始細胞（Phase 2-2）：脂肪酸の膜でできた小胞（ベシクル）ができる条件。
 *
 * 脂肪酸は濃さが臨界小胞濃度（CVC）を超えると、自然に二重膜の小胞になる（数秒〜数分：濃さと条件だけで決まる平衡として扱い、状態は持たない）。
 * - CVC：デカン酸（炭素10）とデカノールの混合で約 20 mM（Apel, Deamer & Mautner 2002 のデカン酸 単独 約 40〜100 mM、混合で下がる。仮定）
 * - pH：脂肪酸の膜は、見かけの pKa（デカン酸で約 7）の近くでだけ安定（Morigaki & Walde 2007）。exp(−((pH − 7)/0.8)²)
 * - 塩：海水の濃さの塩（とくに Mg²⁺・Ca²⁺）は脂肪酸の小胞を壊す（Monnard, Apel, Kanavarioti & Deamer 2002；Maurer & Nguyen 2016）。1/(1 + (塩分/5 psu)²)
 * - 温度：混合の脂肪酸の小胞は約 90 ℃ まで保つ（Mansy & Szostak 2008）。90〜110 ℃ で 0 へ。凍った水では 0.3（氷の間の液体の筋：仮定）
 * - 局所的な濃縮（その場所のごく一部の体積で、濃さが何倍になるか。すべて仮定）：
 *     乾湿のくり返し：乾く時に 1 + 1000·乾湿（Damer & Deamer 2015 の「乾いた膜」の考え方）
 *     アルカリ性噴出孔の細孔の熱泳動：1 + 1000·(噴出孔の強さ / 0.1)（Baaske et al. 2007、Mast et al. 2013）
 *     凍結：100 倍（環境の freeze）
 * - 小胞のできやすさ v = x⁴/(1 + x⁴)、x = 局所の濃さ / CVC（自己集合は協同的で急に起こる）
 * - 小胞（半径 50 nm）の脂肪酸の数 ≈ 2·4πr²/0.3 nm² ≈ 2×10⁵ 個、内側の体積 5.2×10⁻¹⁹ L
 */
/** 仮定の値（感度分析のため変更できる：scripts/life-sensitivity.mts） */
export const PROTO_PARAMS = { CVC: 0.02, DRYWET_CONC: 1000, THERMO_CONC: 1000, SALT_HALF: 5 };
export const VESICLE_LIPIDS = 2.1e5;
export const VESICLE_VOLUME = 5.2e-19; // L
const NA = 6.02214076e23;

/** その場所での局所的な濃縮の倍率 */
export function localConcentration(c: number, k: Conditions) {
  const dry = k.kind[c] === WATER.LAKE || k.kind[c] === WATER.DRY ? 1 + PROTO_PARAMS.DRYWET_CONC * k.dryWet[c] : 1;
  const thermo = 1 + PROTO_PARAMS.THERMO_CONC * Math.min(1, k.alkVent[c] / 0.1);
  return Math.max(dry, thermo, k.freeze[c]);
}

export interface VesicleInfo {
  local: number;      // 局所の脂肪酸の濃さ mol/L
  assembly: number;   // 小胞のできやすさ（濃さだけ）
  ph: number; salt: number; temp: number;
  score: number;      // 原始細胞のできやすさ 0〜1（すべての係数の積）
  density: number;    // 小胞の数 /L（局所）
  rnaPerVesicle: number; // 小胞1つに入る RNA の残基の数（平均）
}

export function vesicleInfo(c: number, k: Conditions, faMolL: number, rnaMolL: number): VesicleInfo {
  const F = localConcentration(c, k);
  const local = faMolL * F;
  const x = local / PROTO_PARAMS.CVC, x4 = x * x * x * x;
  const assembly = x4 / (1 + x4);
  const ph = Math.exp(-(((k.pH[c] - 7) / 0.8) ** 2));
  const salt = 1 / (1 + (k.salinity[c] / PROTO_PARAMS.SALT_HALF) ** 2);
  const Tc = k.T[c] - 273.15;
  const temp = k.kind[c] === WATER.ICE || Tc < 0 ? 0.3 : Tc <= 90 ? 1 : Tc >= 110 ? 0 : (110 - Tc) / 20;
  const wet = k.kind[c] !== WATER.DRY || k.dryWet[c] > 0.05 ? 1 : 0;
  const score = assembly * ph * salt * temp * wet;
  const density = Math.max(0, local - PROTO_PARAMS.CVC) * NA / VESICLE_LIPIDS;
  return { local, assembly, ph, salt, temp, score, density, rnaPerVesicle: rnaMolL * F * NA * VESICLE_VOLUME };
}
