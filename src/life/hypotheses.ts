import type { Conditions } from './environment';
import { WATER } from './environment';
import { SP, S_COUNT } from './species';

/**
 * 生命の起源の仮説（Phase 2-1）。それぞれ独立したモデルとして、セルごとに「その仮説が必要とする条件のそろい具合」（0〜1）を出す。
 * どの仮説が正しいかは分かっていない（すべて仮説）。条件の式は各仮説の論文の主張をもとにした目安で、確率そのものではない。
 *
 * 生命が生まれる速さ（仮定）：λ = Λ·Σ(そろい具合 × 面積 km²) [1/年]。Λ [1/(km²·年)] は科学的に決まっていないので変更できる（既定 10⁻¹⁸）。
 * 生命が生まれる確率は 1 − exp(−∫λ dt) で、これは「仮定 Λ のもとでの値」。
 * Phase 2-2：区画が脂肪酸の小胞の仮説は、そろい具合に (0.01 + 0.99·原始細胞のできやすさ) をかける（膜が無いと自己複製系が保てないという考え：
 * Szostak, Bartel & Luisi 2001。0.01 は膜の無い鉱物表面などでの残りの可能性で、仮定）。∫λ dt が乱数で決めたしきい値を超えると「最初の自己複製系」が生まれる。
 */
export interface Hypothesis {
  key: string; ja: string; place: string; ref: string;
  /** そろい具合と、その内訳（説明用） */
  score(c: number, k: Conditions, conc: (c: number, s: number) => number): number;
  factors: string;
  /** 区画（Phase 2-2）：mineral 鉱物の細孔・表面、vesicle 脂肪酸の膜の小胞、ice 氷の間の液体の筋 */
  compartment: 'mineral' | 'vesicle' | 'ice';
  /** 最初の自己複製系の種類（仮説）：metabolism 自己触媒的な代謝の網、rna 自己複製する RNA */
  replicator: 'metabolism' | 'rna';
}
const sat = (x: number, half: number) => x / (x + half);
const band = (T: number, lo: number, hi: number) => T < lo || T > hi ? 0 : 1;
const AA = SP.aa, NT = SP.nt, HCN = SP.hcn, H2S = SP.h2s, FA = SP.fa, RNA = SP.rna, BASE = SP.base;
void S_COUNT;

export const HYPOTHESES: Hypothesis[] = [
  { key: 'alkvent', compartment: 'mineral', replicator: 'metabolism', ja: 'アルカリ性熱水噴出孔', place: '海底（海嶺から少し離れた所）', ref: 'Russell & Martin 2004；Lane & Martin 2012；Kelley et al. 2001',
    factors: '熱水 × 海との pH の差（噴出孔 約10）× 鉄（海の溶けた鉄）',
    score: (c, k) => k.alkVent[c] * Math.min(1, Math.max(0, (10 - k.pH[c]) / 3)) * (k.o2 < 1e-3 ? 1 : 0.1) },
  { key: 'ironsulfur', compartment: 'mineral', replicator: 'metabolism', ja: '鉄硫黄ワールド（高温の熱水）', place: '海嶺の熱水', ref: 'Wächtershäuser 1988；Huber & Wächtershäuser 1997',
    factors: '高温の熱水 × 硫化水素 × 酸素がないこと',
    score: (c, k, q) => k.hydro[c] * sat(q(c, H2S), 1e-6) * (k.o2 < 1e-3 ? 1 : 0.1) },
  { key: 'soup', compartment: 'vesicle', replicator: 'rna', ja: '原始スープ（浅い海）', place: '水深200 m 未満の海', ref: 'Oparin 1924；Haldane 1929；Miller 1953',
    factors: '浅い海 × 0〜60℃ × アミノ酸と核酸塩基の濃さ',
    score: (c, k, q) => (k.kind[c] === WATER.OCEAN && k.depth[c] < 200 ? 1 : 0) * band(k.T[c], 273, 333) * sat(q(c, AA), 1e-6) * sat(q(c, BASE), 1e-8) },
  { key: 'hotspring', compartment: 'vesicle', replicator: 'rna', ja: '陸の温泉（乾湿のくり返し）', place: '火山のある陸の水たまり・湖', ref: 'Deamer & Damer 2015；Van Kranendonk et al. 2017',
    factors: '陸の水 × 火山 × 乾湿 × リン酸 × 脂肪酸（膜）',
    score: (c, k, q) => (k.kind[c] === WATER.LAKE || k.kind[c] === WATER.DRY ? 1 : 0) * k.volcanic[c] * k.dryWet[c] * sat(k.phosphate[c], 1e-5) * Math.max(0.1, sat(q(c, FA), 1e-4)) },
  { key: 'clay', compartment: 'mineral', replicator: 'rna', ja: '鉱物の表面（粘土）', place: '堆積物・火山灰のある水辺', ref: 'Ferris et al. 1996；Cairns-Smith 1982；Hanczyc, Fujikawa & Szostak 2003',
    factors: '鉱物の表面 × 水 × ヌクレオチド・RNA の濃さ',
    score: (c, k, q) => k.mineral[c] * (k.kind[c] !== WATER.DRY || k.dryWet[c] > 0.2 ? 1 : 0) * sat(q(c, NT) + q(c, RNA), 1e-9) },
  { key: 'cyanosulfidic', compartment: 'vesicle', replicator: 'rna', ja: 'シアノ硫化物の化学（紫外線と乾湿）', place: '紫外線の当たる陸の浅い水', ref: 'Powner, Gerland & Sutherland 2009；Patel et al. 2015',
    factors: '陸の浅い水 × 紫外線 × シアン化水素 × 硫化水素 × リン酸 × 乾湿',
    score: (c, k, q) => (k.kind[c] === WATER.LAKE || k.kind[c] === WATER.DRY ? 1 : 0) * sat(k.uvSurface[c], 1) * sat(q(c, HCN), 1e-6) * sat(q(c, H2S), 1e-6) * sat(k.phosphate[c], 1e-5) * Math.max(0.2, k.dryWet[c]) },
  { key: 'ice', compartment: 'ice', replicator: 'rna', ja: '氷の中（凍結による濃縮）', place: '凍った海・湖', ref: 'Bada, Bigham & Miller 1994；Trinks et al. 2005；Attwater et al. 2013',
    factors: '凍った水 × シアン化水素・アミノ酸の濃さ（凍結で濃縮）',
    score: (c, k, q) => (k.freeze[c] > 1 ? 1 : 0) * sat(k.freeze[c] * (q(c, HCN) + q(c, AA)), 1e-4) }
];
export const H_COUNT = HYPOTHESES.length;
export const DEFAULT_LAMBDA = 1e-18; // 1/(km²·年)（仮定。根拠のある値は無い）
