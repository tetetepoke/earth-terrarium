// 図鑑と地球をつなぐ判定（統合版）。Three.js・DOM を使わない。状態は読むだけで、書き換えない。
// 「いまの地球のこの場所に、この動物を放ったら暮らせそうか／この作物を植えたら育ちそうか」を、
// 地球シミュレーターが計算した気温・降水・標高・水深・大気の酸素と二酸化炭素だけで調べる。
// - 図鑑の種が生まれた・進化したという意味ではない。シミュレーションの中には何も置かない
// - 大陸のちがい（生物地理区）・食べ物・天敵・土の質・深い海の水温は見ていない
// 決め方と限界：docs/ATLAS_INTEGRATION.md
export interface CellEnv {
  /** 陸は地上の気温、海は表面の水温 [℃] */
  tempC: number;
  /** 年降水 [mm]。水の循環が計算されていない大気では null */
  precipMm: number | null;
  elevM: number; depthM: number;
  /** 川か湖がある */ fresh: boolean;
  /** 海に面した陸 */ coast: boolean;
  /** 厚い氷河におおわれた陸 */ ice: boolean;
}
/** 大気の酸素と二酸化炭素の分圧 [Pa] */
export interface Air { pO2: number; pCO2: number }

export type Need =
  | { kind: 'land'; tempC: [number, number]; precipMm: [number, number]; elevMaxM: number; breath: Breath; fresh?: boolean; coastOnly?: boolean }
  | { kind: 'sea'; tempC: [number, number] | null; depthM: [number, number]; breath: Breath }
  | { kind: 'river'; tempC: [number, number]; precipMm: [number, number]; elevMaxM: number; breath: Breath; seaToo: boolean };
export type Breath = 'land' | 'small' | 'plant';

/**
 * 必要な酸素の分圧の目安 [Pa]。いまの地球は約 21,000 Pa。
 * land：陸の鳥・けもの等 10,000（いまの地球の標高 約5,800 m の空気に当たる。人が住み続けている最も高い町は約 5,100 m）
 * small・plant：水の生き物・小さな生き物・植物の根の呼吸 2,000（いまの約1/10。種による差が大きいおおまかな仮定）
 */
export const O2_MIN: Record<Breath, number> = { land: 10000, small: 2000, plant: 2000 };
/** 動物が長く耐えられる二酸化炭素の分圧の上限の目安 [Pa]（いまの地球の気圧で約 5%） */
export const CO2_MAX = 5000;

export type Block = 'o2' | 'co2';
export function airBlock(b: Breath, air: Air): Block | null {
  if (air.pO2 < O2_MIN[b]) return 'o2';
  if (b !== 'plant' && air.pCO2 > CO2_MAX) return 'co2';
  return null;
}

/** 台形の合いやすさ：範囲の中で 1、端の 15% で 0 へ下がる（動物カタログと同じ形） */
export function fit(v: number, [lo, hi]: [number, number]) {
  if (!(v >= lo && v <= hi)) return 0;
  const m = Math.max(1.5, (hi - lo) * 0.15);
  return Math.min(1, Math.max(0.05, Math.min((v - lo) / m, (hi - v) / m)));
}

const PRECIP_ANY = 9999;
/** 降水の合いやすさ。上限が 9999 のものは「多くてもよい」、下限が 0 のものは「降らなくてもよい」 */
function wet(p: number, [lo, hi]: [number, number]) {
  if (p < lo || p > hi) return 0;
  const m = Math.max(50, ((hi >= PRECIP_ANY ? lo * 3 : hi) - lo) * 0.15);
  return Math.min(1, Math.max(0.05, Math.min(lo <= 0 ? 1 : (p - lo) / m, hi >= PRECIP_ANY ? 1 : (hi - p) / m)));
}

/** その場所の気候・水が合うか 0〜1（空気は見ない。空気は airBlock で惑星ごとに1回だけ見る） */
export function suits(n: Need, e: CellEnv): number {
  if (n.kind === 'sea') {
    if (e.depthM <= 0 || e.depthM < n.depthM[0] || e.depthM > n.depthM[1]) return 0;
    return n.tempC ? fit(e.tempC, n.tempC) : 1;
  }
  if (e.depthM > 0) return n.kind === 'river' && n.seaToo && e.depthM < 3000 ? fit(e.tempC, n.tempC) : 0;
  if (e.ice || e.precipMm === null || e.elevM > n.elevMaxM) return 0;
  if ((n.kind === 'river' || n.fresh) && !e.fresh) return 0;
  if (n.kind === 'land' && n.coastOnly && !e.coast) return 0;
  return Math.min(fit(e.tempC, n.tempC), wet(e.precipMm, n.precipMm));
}

/** 離れた場所から順に選ぶ（点の多い所にかたまらないように）。centers は単位ベクトル×セル */
export function spread(cells: ArrayLike<number>, scores: ArrayLike<number>, centers: ArrayLike<number>, max: number, minAngle: number, taken: number[] = []): number[] {
  const out: number[] = [], cosMin = Math.cos(minAngle);
  const order = Array.from({ length: cells.length }, (_, i) => i);
  // 合いやすさを 0.2 きざみにまとめ、同じ段の中はセル番号のかき混ぜ順（同じ地球なら同じ結果）
  const mix = (c: number) => (Math.imul(c + 1, 2654435761) >>> 0) / 4294967296;
  order.sort((a, b) => Math.round(scores[b] * 5) - Math.round(scores[a] * 5) || mix(cells[a]) - mix(cells[b]));
  for (const i of order) {
    if (out.length >= max) break;
    const c = cells[i];
    let ok = true;
    for (const o of taken.concat(out)) if (centers[c * 3] * centers[o * 3] + centers[c * 3 + 1] * centers[o * 3 + 1] + centers[c * 3 + 2] * centers[o * 3 + 2] > cosMin) { ok = false; break; }
    if (ok) out.push(c);
  }
  return out;
}
