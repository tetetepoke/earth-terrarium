import { YEAR } from './constants';
import { LAPSE } from './atmosphere';
import { ROCK } from './tectonics';
import { elevationOf, type WorldState } from './world';

/**
 * 鉱物・資源（Phase 1-8 後半）。鉱床が「できる条件がどれだけそろっているか」を 0〜1 の有望度で表す。
 * 量（何トン）は計算しない。条件はすべてシミュレーションが計算した量から決まり、置いてはいない。
 *
 * - 銅（斑岩銅鉱床）：沈み込み帯の火山弧のマグマが冷えてできる。地下 1〜4 km でできるので、隆起と侵食で地表に出ている必要がある
 *     I = [岩石 = 火山弧]·(0.5 + 0.5·min(1, 火山の活動度/0.6))·min(1, max(0.2, 標高/1500 m))（陸のみ）
 * - 金・すず（漂砂鉱床）：重い鉱物の粒は、川が運んだ岩くずがたまる所（湖・河口・浅い海）に集まる
 *     I = min(1, 堆積物/300 m)·(湖・水深 200 m 未満の海・流量 500 m³/s 以上の川なら 1、それ以外 0.3)
 * - 塩（蒸発岩）：雨の少ない土地の湖や、塩分の高い海が蒸発して塩が残る
 *     陸：I = [湖あり]·min(1, max(0, (400 − 年降水量 mm)/300))、海：I = min(1, max(0, (塩分 − 37)/5))
 * - アルミ（ボーキサイト）：暑く雨の多い土地で、長い時間削られずに風化した土に残る
 *     I = min(1, max(0, (T_a − 295 K)/5))·min(1, max(0, (年降水量 − 1200 mm)/800))·(1 − min(1, 侵食/0.05 mm/年))·[標高 < 1500 m]
 * - 石炭・石油・天然ガス・縞状鉄鉱層：生物の働きが必要なので、生命誕生前の惑星にはできない（生命は Phase 2）
 */
export interface ResourceIndex { copper: number; placer: number; evaporite: number; bauxite: number }
export const RESOURCE_KEYS: (keyof ResourceIndex)[] = ['copper', 'placer', 'evaporite', 'bauxite'];
export const RESOURCE_NAMES: Record<keyof ResourceIndex, string> = {
  copper: '銅（斑岩銅鉱床）', placer: '金・すず（漂砂鉱床）', evaporite: '塩（蒸発岩）', bauxite: 'アルミ（ボーキサイト）'
};

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function resourceIndex(w: WorldState, c: number): ResourceIndex {
  const out: ResourceIndex = { copper: 0, placer: 0, evaporite: 0, bauxite: 0 };
  if (w.surfaceState[c] === 1 || w.derived.molten) return out;
  const land = w.waterDepth[c] <= 0;
  const P = w.precipMean[c] * YEAR; // mm/年
  const elev = elevationOf(w, c);
  if (land) {
    if (w.rockType[c] === ROCK.ARC) out.copper = (0.5 + 0.5 * Math.min(1, w.volcanism[c] / 0.6)) * Math.min(1, Math.max(0.2, elev / 1500));
    const ta = w.surfaceTemperature[c] - LAPSE * Math.max(0, elev);
    const ero = (w.erosionRate?.[c] ?? 0) * 1000; // mm/年
    if (elev < 1500) out.bauxite = clamp01((ta - 295) / 5) * clamp01((P - 1200) / 800) * (1 - Math.min(1, ero / 0.05));
    if (w.lake[c] > 0) out.evaporite = clamp01((400 - P) / 300);
  } else {
    out.evaporite = clamp01((w.salinity[c] - 37) / 5);
  }
  const sed = Math.max(0, w.sediment[c]);
  if (sed > 0) {
    const trap = (land && (w.lake[c] > 0 || w.discharge[c] / 1000 > 500)) || (!land && w.waterDepth[c] < 200) ? 1 : 0.3;
    out.placer = Math.min(1, sed / 300) * trap;
  }
  return out;
}

/** 全セルの有望度（4種）を1つの配列に（セル × 4）。描画と統計に使う */
export function resourceField(w: WorldState, out = new Float32Array(w.grid.cellCount * 4)) {
  for (let c = 0; c < w.grid.cellCount; c++) {
    const r = resourceIndex(w, c);
    out[c * 4] = r.copper; out[c * 4 + 1] = r.placer; out[c * 4 + 2] = r.evaporite; out[c * 4 + 3] = r.bauxite;
  }
  return out;
}

/** 有望度 0.5 以上の面積 [m²]（種類ごと） */
export function resourceAreas(w: WorldState, field = resourceField(w)) {
  const a: ResourceIndex = { copper: 0, placer: 0, evaporite: 0, bauxite: 0 };
  for (let c = 0; c < w.grid.cellCount; c++) RESOURCE_KEYS.forEach((k, q) => { if (field[c * 4 + q] >= 0.5) a[k] += w.area[c]; });
  return a;
}
