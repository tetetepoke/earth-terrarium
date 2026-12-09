/**
 * 地殻・プレートの情報の窓口（Phase 2-8）。描画・UI・将来のゲームが、地質エンジンの計算結果を読むための決まった形。
 * - 読むだけ（状態を変えない）。Three.js・DOM を使わない（Worker・Node.js でも使える）
 * - 計算した量だけを返す。マントルの中の流れなどの計算していない量は返さない
 */
import type { Plates } from '../sim/tectonics';
import { boundaryType, buoyantThickness, H_BUOY } from '../sim/tectonics';
import type { WorldState } from '../sim/world';

export const TECTONICS_QUERY_VERSION = 1;

/** 境界の種類：0 プレートの内部, 1 離れる（海嶺・地溝）, 2 近づく（沈み込み帯・衝突帯）, 3 すれちがう（トランスフォーム断層） */
export const BOUNDARY_NAMES = ['内部', '離れる境界（海嶺・地溝）', '近づく境界（沈み込み帯・衝突帯）', 'すれちがう境界（トランスフォーム断層）'];

/** 近づく境界の役割：0 なし, 1 沈み込む側, 2 上にのる側（火山弧ができる）, 3 大陸どうしの衝突 */
export const CONVERGENT_ROLE_NAMES = ['—', '沈み込む側', '上にのる側（火山弧）', '大陸どうしの衝突'];

export interface TectonicsFields {
  version: number;
  time: number;                  // 年
  /** プレートの速度（地表の座標系のベクトル m/年、セル × 3） */
  velocity: Float32Array;
  boundary: Uint8Array;
  convergentRole: Uint8Array;
  /** マントルへ戻る地殻（沈み込み・前弧の侵食・下部地殻の剥離・衝突帯の沈み込み）[m/年]、なめらかにした値 */
  recycleRate: Float32Array;
  /** 火山弧で加わる地殻 [m/年] */
  arcRate: Float32Array;
  /** 地殻の厚さの変化 [m/年]（正 = 厚くなる：山脈の形成、負 = 薄くなる：剥離・侵食による沈み込み帯の後退） */
  thickenRate: Float32Array;
  /** 浮力を持つ地殻の厚さ [m]（H_BUOY 以上は沈み込まない） */
  buoyant: Float32Array;
}

export interface TectonicsGlobal {
  version: number;
  time: number;
  plates: { id: number; area: number; continentalArea: number; speed: number; pole: [number, number, number] }[];
  splits: number; merges: number;
  budget: { created: number; subducted: number; arc: number; hotspot: number; subductionErosion: number; delamination: number; collisionLoss: number; toMantle: number; unit: string };
  continentalVolume: number;     // m³
  continentalArea: number;       // 地表の割合（大陸らしさ 0.5 以上）
  meanCrustThickness: number;    // m（面積の重みつき）
  /** Phase 2-10：陸の面積の割合・陸の平均の高さ（海面から m）・大陸性の地殻（基盤の大陸らしさ 0.5 以上、堆積物を除く）の平均の厚さ m */
  landFraction: number; meanLandHeight: number; continentalThickness: number;
}

/** セルごとの量（約2回/秒〜地形が変わるたびに作る）。out を渡すと配列を使い回す */
export function tectonicsFields(w: WorldState, pl: Plates, out?: TectonicsFields): TectonicsFields {
  const n = w.grid.cellCount, g = w.grid;
  const f = out ?? { version: TECTONICS_QUERY_VERSION, time: 0, velocity: new Float32Array(n * 3), boundary: new Uint8Array(n), convergentRole: new Uint8Array(n), recycleRate: new Float32Array(n), arcRate: new Float32Array(n), thickenRate: new Float32Array(n), buoyant: new Float32Array(n) };
  f.time = w.simTime;
  const factor = 1; // 速度は回転の速さ（speed × 内部熱の係数）を使う
  void factor;
  for (let c = 0; c < n; c++) {
    const p = w.plateId[c];
    if (p >= 0 && p < pl.count) {
      const v = pl.velocity(p, g.center.subarray(c * 3, c * 3 + 3), pl.lastFactor);
      f.velocity[c * 3] = v[0]; f.velocity[c * 3 + 1] = v[1]; f.velocity[c * 3 + 2] = v[2];
    } else f.velocity.fill(0, c * 3, c * 3 + 3);
    f.boundary[c] = boundaryType(pl, c);
    f.buoyant[c] = buoyantThickness(w.crustThickness[c], w.continentality[c]);
  }
  for (let c = 0; c < n; c++) {
    let role = 0;
    if (f.boundary[c] === 2) {
      // 隣の別のプレートと比べて、浮力の小さい方が沈み込む側
      for (let q = 0; q < 4; q++) {
        const j = g.neighbors[c * 4 + q];
        if (w.plateId[j] === w.plateId[c] || w.plateId[j] < 0) continue;
        const a = f.buoyant[c], b = f.buoyant[j];
        role = a >= H_BUOY && b >= H_BUOY ? 3 : a >= b ? 2 : 1;
        break;
      }
    }
    f.convergentRole[c] = role;
  }
  f.recycleRate.set(pl.recycleRate); f.arcRate.set(pl.arcRate); f.thickenRate.set(pl.thickenRate);
  return f;
}

/** 全球のまとめ */
export function tectonicsGlobal(w: WorldState, pl: Plates): TectonicsGlobal {
  const n = w.grid.cellCount, R = w.params.planetRadius;
  const area = new Float64Array(pl.count), cArea = new Float64Array(pl.count);
  let A = 0, th = 0, ca = 0, la = 0, lh = 0, ct = 0; const sea = w.seaLevel ?? 0;
  for (let c = 0; c < n; c++) {
    const a = w.area[c], p = w.plateId[c];
    A += a; th += w.crustThickness[c] * a;
    if (w.continentality[c] >= 0.5) { ca += a; ct += w.crustThickness[c] * a; }
    if (w.waterDepth[c] <= 0 && w.surfaceState[c] !== 1) { la += a; lh += (w.surfaceHeight[c] - sea) * a; }
    if (p >= 0 && p < pl.count) { area[p] += a; if (w.continentality[c] >= 0.5) cArea[p] += a; }
  }
  const b = pl.budget;
  const plates = [];
  for (let p = 0; p < pl.count; p++) if (area[p] > 0) plates.push({ id: p, area: area[p] / A, continentalArea: cArea[p] / A, speed: pl.speed[p] * pl.lastFactor, pole: [pl.axis[p * 3], pl.axis[p * 3 + 1], pl.axis[p * 3 + 2]] as [number, number, number] });
  void R;
  return {
    version: TECTONICS_QUERY_VERSION, time: w.simTime, plates, splits: pl.reorg.splits, merges: pl.reorg.merges,
    budget: { created: b.created, subducted: b.subducted, arc: b.arc, hotspot: b.hotspot, subductionErosion: b.eroded, delamination: b.delaminated, collisionLoss: b.collisionLoss, toMantle: b.subducted, unit: 'm³（計算の始めからの累計）' },
    continentalVolume: pl.continentalVolume(), continentalArea: ca / A, meanCrustThickness: th / A,
    landFraction: la / A, meanLandHeight: la > 0 ? lh / la : 0, continentalThickness: ca > 0 ? ct / ca : 0
  };
}
