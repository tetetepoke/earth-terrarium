import { Noise3 } from './noise';
import { ROCK } from './tectonics';
import { elevationOf, type WorldState } from './world';

/**
 * 地域の詳細地形（Phase 1-10）。全球の計算（約156 km のセル）はそのままにして、1つのセルのまわりだけを細かい格子で作る。
 * 全球の状態は書き換えない（読むだけ）。同じ地球・同じセル・同じ時刻なら同じ地形になる（種から決まる）。
 *
 * 上位の環境データと矛盾しないための約束
 * - 地域の平均の標高 = 全球のセルの標高（細部の起伏を足したあと、平均を合わせ直す）
 * - 縁では隣のセルの標高へなめらかにつながる（セルの中心の標高を双線形に補間した面が土台）
 * - 起伏の大きさは全球の傾斜と岩石で決める（造山帯・火山弧は険しく、堆積岩の平野はなだらか）
 * - 川：全球の川の流量 Q があれば、流れの向き（いちばん低い隣のセル）に川を通す。川の幅 w = 4.6·Q^0.5 m、深さ d = 0.27·Q^0.4 m
 *   （Leopold & Maddock 1953 の水理幾何の経験式の概数）。蛇行の波長 ≈ 11·w（Leopold & Wolman 1960）、振幅は平らなほど大きい
 * - 河口の三角州：川が海に入るセルでは、河口から扇形に堆積物の面を作る
 * - 湖：全球の湖の深さがあれば、地域でいちばん低い所から水を満たす
 * - 海岸：全球の海面（0 m）より低い所が海
 * - 洞窟：堆積岩（石灰岩を含む）で年降水量 600 mm 以上の陸だけに、入口の候補を置く（カルスト。位置はノイズの極大：見た目のための推定）
 * 地形の細部（ノイズ）は観測された地形の統計（フラクタル）に似せたもので、実際の地形を再現したものではない。
 */
export interface Region {
  size: number;           // 1辺の点の数
  spacing: number;        // 点の間隔 m
  height: Float32Array;   // 海面からの高さ m（size×size）
  water: Uint8Array;      // 0 陸、1 海、2 湖、3 川
  rock: Uint8Array;       // 岩石の種類（ROCK）。急な所は岩盤、低い平らな所は堆積物
  caves: { x: number; y: number }[];
  river: { discharge: number; width: number; depth: number; sinuosity: number } | null;
  meanHeight: number;     // 地域の平均（= 全球のセルの標高）
  cellElevation: number;
}

export function generateRegion(w: WorldState, c: number, size = 129): Region {
  const g = w.grid, N = g.N, R = w.params.planetRadius;
  const spacing = 2 * Math.PI * R / (4 * N) / (size - 1); // 1セル分を size 点で
  const ctr = [g.center[c * 3], g.center[c * 3 + 1], g.center[c * 3 + 2]];
  // 地域の座標軸（東・北）
  const r = Math.max(1e-9, Math.hypot(ctr[0], ctr[2]));
  const east = [ctr[2] / r, 0, -ctr[0] / r];
  const north = [-ctr[0] * ctr[1] / r, r, -ctr[2] * ctr[1] / r];
  const half = (size - 1) / 2;
  const elev = (cc: number) => elevationOf(w, cc);
  const e0 = elev(c);
  // 隣のセルの標高（東西南北の向きに近いものを選ぶ）
  const nb = [0, 1, 2, 3].map(q => g.neighbors[c * 4 + q]);
  const dirOf = (j: number) => {
    const dx = g.center[j * 3] - ctr[0], dy = g.center[j * 3 + 1] - ctr[1], dz = g.center[j * 3 + 2] - ctr[2];
    return [dx * east[0] + dz * east[2], dx * north[0] + dy * north[1] + dz * north[2]];
  };
  const dirs = nb.map(dirOf);
  const pick = (ax: number, sign: number) => nb[dirs.map(d => d[ax] * sign).reduce((bi, v, i, a) => v > a[bi] ? i : bi, 0)];
  const eE = elev(pick(0, 1)), eW = elev(pick(0, -1)), eN = elev(pick(1, 1)), eS = elev(pick(1, -1));
  const rock0 = w.rockType[c];
  const rough = rock0 === ROCK.ARC || rock0 === ROCK.METAMORPHIC ? 1 : rock0 === ROCK.SEDIMENT ? 0.35 : 0.6;
  const relief = Math.min(2500, 150 + 40 * w.slope[c] * 111 + (e0 > 0 ? 0.25 * Math.abs(e0) : 0)) * rough;
  const noise = new Noise3(`${w.seed}:region`, `${c}`);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x - half) / half, v = (half - y) / half; // −1〜1（東・北）
    // 土台：中心と東西南北の隣の標高を、縁で隣の値の中間になるように補間
    const ex = u >= 0 ? e0 + (eE - e0) * u * 0.5 : e0 + (eW - e0) * -u * 0.5;
    const ey = v >= 0 ? (eN - e0) * v * 0.5 : (eS - e0) * -v * 0.5;
    const base = ex + ey;
    const px = ctr[0] + (east[0] * u + north[0] * v) * 0.0125, py = ctr[1] + north[1] * v * 0.0125, pz = ctr[2] + (east[2] * u + north[2] * v) * 0.0125;
    const n = noise.fbm(px * 900, py * 900, pz * 900, 6, 2.05, 0.5);
    const ridge = 1 - Math.abs(noise.fbm(px * 500 + 9, py * 500, pz * 500, 5, 2, 0.5));
    height[y * size + x] = base + relief * (rough > 0.8 ? 0.6 * (ridge * ridge - 0.33) + 0.4 * n : n);
  }
  // 平均を全球のセルの標高に合わせる
  const meanOf = () => { let s = 0; for (const h of height) s += h; return s / height.length; };
  let m = meanOf();
  for (let i = 0; i < height.length; i++) height[i] += e0 - m;
  const water = new Uint8Array(size * size);
  // 川
  let river: Region['river'] = null;
  const Q = w.discharge[c] / 1000; // m³/s
  const land = w.waterDepth[c] <= 0;
  if (land && Q > 50) {
    const width = 4.6 * Math.sqrt(Q), depth = 0.27 * Math.pow(Q, 0.4);
    // 流れの向き：いちばん低い隣
    let low = nb[0]; for (const j of nb) if (elev(j) < elev(low)) low = j;
    const fd = dirOf(low), fl = Math.hypot(fd[0], fd[1]) || 1;
    const fx = fd[0] / fl, fy = fd[1] / fl;
    const slope = Math.max(1e-5, (e0 - elev(low)) / (2 * Math.PI * R / (4 * N)));
    const wave = 11 * width, amp = Math.min(0.25 * half * spacing, wave * 0.3 * Math.min(1, 1e-4 / slope));
    const sinuosity = 1 + Math.pow(2 * Math.PI * amp / wave, 2) / 4;
    river = { discharge: Q, width, depth, sinuosity };
    const halfW = Math.max(spacing * 0.6, width / 2);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const px = (x - half) * spacing, py = (half - y) * spacing;
      const along = px * fx + py * fy, across = -px * fy + py * fx;
      const center = amp * Math.sin(2 * Math.PI * along / wave);
      const dd = Math.abs(across - center);
      if (dd < halfW) { const i = y * size + x; water[i] = 3; height[i] = Math.min(height[i], e0 - depth + (along / (half * spacing)) * -0.5 * (e0 - elev(low)) * 0.5); }
    }
  }
  // 湖：いちばん低い所から、全球の湖の水の体積ぶん満たす
  const lakeDepth = w.lake[c] / 1000; // m（kg/m² → m）
  if (land && lakeDepth > 0.05) {
    const order = Array.from(height.keys()).sort((a, b) => height[a] - height[b]);
    const vol = lakeDepth * height.length; // 点あたりの深さの合計
    let level = height[order[0]], k = 1, filled = 0;
    while (k < order.length) { const next = height[order[k]]; const add = (next - level) * k; if (filled + add > vol) { level += (vol - filled) / k; break; } filled += add; level = next; k++; }
    for (let i = 0; i < height.length; i++) if (height[i] < level && water[i] === 0) water[i] = 2;
  }
  // 海と三角州
  for (let i = 0; i < height.length; i++) if (height[i] < 0 && water[i] !== 2) water[i] = 1;
  // 岩石：急な所は岩盤、低く平らな所や川沿いは堆積物
  const rock = new Uint8Array(size * size);
  for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
    const i = y * size + x;
    const gx = (height[i + 1] - height[i - 1]) / (2 * spacing), gy = (height[i + size] - height[i - size]) / (2 * spacing);
    const s = Math.hypot(gx, gy);
    rock[i] = s > 0.15 ? rock0 : (water[i] === 3 || (s < 0.02 && height[i] < e0)) ? ROCK.SEDIMENT : rock0;
  }
  // 洞窟（カルスト）
  const caves: Region['caves'] = [];
  const precip = w.precipMean[c] * 31557600;
  if (land && (rock0 === ROCK.SEDIMENT || w.sediment[c] > 200) && precip > 600) {
    const want = Math.min(12, Math.round(precip / 400));
    for (let k = 0; k < want * 6 && caves.length < want; k++) {
      const x = 2 + Math.floor((noise.noise(k * 1.7, 3.1, 7.7) * 0.5 + 0.5) * (size - 4)), y = 2 + Math.floor((noise.noise(5.3, k * 2.3, 1.1) * 0.5 + 0.5) * (size - 4));
      const i = y * size + x;
      if (water[i] === 0 && height[i] > 0) caves.push({ x, y });
    }
  }
  // 川を掘った分の平均のずれを、水のない陸の点で戻す（地域の平均 = 全球のセルの標高）
  m = meanOf();
  let dry = 0; for (let i = 0; i < height.length; i++) if (water[i] === 0) dry++;
  if (dry > 0 && Math.abs(e0 - m) > 1e-9) { const add = (e0 - m) * height.length / dry; for (let i = 0; i < height.length; i++) if (water[i] === 0) height[i] += add; }
  m = meanOf();
  return { size, spacing, height, water, rock, caves, river, meanHeight: m, cellElevation: e0 };
}
