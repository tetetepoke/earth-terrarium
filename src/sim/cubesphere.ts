/**
 * キューブスフィア格子。
 *
 * 立方体の6面それぞれを N×N の格子に分け、球面へ投影する。
 * 面上の一様座標 s∈[-1,1] を、tan(πs/4) を近似する3次式 w(s) で立方体座標へ変換してから
 * 正規化する（近似等角投影）。単純な正規化よりセル面積のばらつきが小さく、
 * Math.tan を使わないためエンジン間で同じ結果になる。
 *
 * 座標系：+Y が北極（自転軸）、経度0は +Z 方向、東経は +X 方向へ増える。
 * （+Y 軸まわりの右ねじ回転で +Z が +X へ動くので、順行自転で東へ進む向きと一致する）
 */

export type Vec3 = [number, number, number];

/** 面ごとの法線 n・U軸・V軸。点は n + a·U + b·V */
export const FACES: { n: Vec3; u: Vec3; v: Vec3 }[] = [
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] }
];

// tan(πs/4) ≈ s(A + B s² + C s⁴)。A = π/4（原点の傾き）、A+B+C = 1（s=1で一致）、s=0.5 で tan(π/8) に一致
const A = 0.7853981633974483, C = 0.05664, B = 1 - A - C;

/** 一様座標 → 立方体座標（tan(πs/4) の5次近似、最大誤差 約0.1%） */
export function warp(s: number) { const s2 = s * s; return s * (A + s2 * (B + C * s2)); }
/** warp の逆関数（ニュートン法、単調なので8回で倍精度まで収束） */
export function unwarp(a: number) {
  let s = a;
  for (let i = 0; i < 8; i++) {
    const s2 = s * s;
    const f = s * (A + s2 * (B + C * s2)) - a;
    s -= f / (A + s2 * (3 * B + 5 * C * s2));
  }
  return s;
}

/** 面 f の一様座標 (s,t) → 単位ベクトル */
export function faceToDir(f: number, s: number, t: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const F = FACES[f];
  const a = warp(s), b = warp(t);
  const x = F.n[0] + a * F.u[0] + b * F.v[0];
  const y = F.n[1] + a * F.u[1] + b * F.v[1];
  const z = F.n[2] + a * F.u[2] + b * F.v[2];
  const inv = 1 / Math.sqrt(x * x + y * y + z * z);
  out[0] = x * inv; out[1] = y * inv; out[2] = z * inv;
  return out;
}

/** 単位ベクトル → 面と一様座標 */
export function dirToFace(x: number, y: number, z: number): { f: number; s: number; t: number } {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let f: number;
  if (ax >= ay && ax >= az) f = x >= 0 ? 0 : 1;
  else if (ay >= az) f = y >= 0 ? 2 : 3;
  else f = z >= 0 ? 4 : 5;
  const F = FACES[f];
  const dn = x * F.n[0] + y * F.n[1] + z * F.n[2];
  const a = (x * F.u[0] + y * F.u[1] + z * F.u[2]) / dn;
  const b = (x * F.v[0] + y * F.v[1] + z * F.v[2]) / dn;
  return { f, s: clamp1(unwarp(a)), t: clamp1(unwarp(b)) };
}
function clamp1(v: number) { return v < -1 ? -1 : v > 1 ? 1 : v; }

/** 緯度経度（度）→ 単位ベクトル */
export function latLonToDir(latDeg: number, lonDeg: number): Vec3 {
  const la = latDeg * Math.PI / 180, lo = lonDeg * Math.PI / 180;
  const c = Math.cos(la);
  return [c * Math.sin(lo), Math.sin(la), c * Math.cos(lo)];
}
/** 単位ベクトル → 緯度経度（度）。経度は (-180, 180] */
export function dirToLatLon(x: number, y: number, z: number): { lat: number; lon: number } {
  const lat = Math.asin(Math.max(-1, Math.min(1, y))) * 180 / Math.PI;
  let lon = Math.atan2(x, z) * 180 / Math.PI;
  if (lon <= -180) lon += 360;
  return { lat, lon };
}

/** 単位球面上の三角形の立体角（Van Oosterom & Strackee 1983） */
export function triangleSolidAngle(a: Vec3, b: Vec3, c: Vec3) {
  const cx = b[1] * c[2] - b[2] * c[1], cy = b[2] * c[0] - b[0] * c[2], cz = b[0] * c[1] - b[1] * c[0];
  const triple = a[0] * cx + a[1] * cy + a[2] * cz;
  const den = 1 + (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) + (b[0] * c[0] + b[1] * c[1] + b[2] * c[2]) + (c[0] * a[0] + c[1] * a[1] + c[2] * a[2]);
  return 2 * Math.atan2(Math.abs(triple), den);
}

/** 2つの単位ベクトルのなす角 [rad]（数値的に安定な atan2 形） */
export function angleBetween(a: Vec3, b: Vec3) {
  const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
  return Math.atan2(Math.sqrt(cx * cx + cy * cy + cz * cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
}

/**
 * セル格子。セル番号 = f·N² + j·N + i（i は U 方向、j は V 方向）。
 * 物理計算用のデータはすべてこの番号で並ぶ TypedArray に置く（データ指向設計）。
 */
export class CubeSphereGrid {
  readonly N: number;
  readonly cellCount: number;
  /** セル中心の単位ベクトル (x,y,z) */
  readonly center: Float64Array;
  /** 単位球上のセル面積（立体角）[sr] */
  readonly solidAngle: Float64Array;
  /** 4近傍（+i, -i, +j, -j）。面の境界をまたいでも正しい隣を指す */
  readonly neighbors: Int32Array;
  /** 頂点（セルの角）。面ごとに (N+1)² 個の局所番号 → 全体で一意な頂点番号 */
  readonly cornerIndex: Int32Array;
  readonly cornerCount: number;
  /** 頂点ごとに接するセル（最大4）。-1 は無し */
  readonly cornerCells: Int32Array;

  constructor(N: number) {
    if (!Number.isInteger(N) || N < 2) throw new Error('grid resolution must be an integer >= 2');
    this.N = N;
    this.cellCount = 6 * N * N;
    this.center = new Float64Array(this.cellCount * 3);
    this.solidAngle = new Float64Array(this.cellCount);
    this.neighbors = new Int32Array(this.cellCount * 4);
    const d: Vec3 = [0, 0, 0];
    for (let f = 0; f < 6; f++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const c = this.cell(f, i, j);
      faceToDir(f, -1 + (i + 0.5) * 2 / N, -1 + (j + 0.5) * 2 / N, d);
      this.center.set(d, c * 3);
      const p00 = faceToDir(f, -1 + i * 2 / N, -1 + j * 2 / N);
      const p10 = faceToDir(f, -1 + (i + 1) * 2 / N, -1 + j * 2 / N);
      const p11 = faceToDir(f, -1 + (i + 1) * 2 / N, -1 + (j + 1) * 2 / N);
      const p01 = faceToDir(f, -1 + i * 2 / N, -1 + (j + 1) * 2 / N);
      this.solidAngle[c] = triangleSolidAngle(p00, p10, p11) + triangleSolidAngle(p00, p11, p01);
    }
    for (let f = 0; f < 6; f++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const c = this.cell(f, i, j);
      this.neighbors[c * 4] = this.step(f, i, j, 1, 0);
      this.neighbors[c * 4 + 1] = this.step(f, i, j, -1, 0);
      this.neighbors[c * 4 + 2] = this.step(f, i, j, 0, 1);
      this.neighbors[c * 4 + 3] = this.step(f, i, j, 0, -1);
    }
    // 頂点の共有：同じ3次元位置になる面の角を1つの番号にまとめる
    const M = N + 1;
    this.cornerIndex = new Int32Array(6 * M * M);
    const keyToId = new Map<string, number>();
    const cells: number[][] = [];
    for (let f = 0; f < 6; f++) for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      const p = faceToDir(f, -1 + i * 2 / N, -1 + j * 2 / N);
      const key = `${Math.round(p[0] * 1e9)},${Math.round(p[1] * 1e9)},${Math.round(p[2] * 1e9)}`;
      let id = keyToId.get(key);
      if (id === undefined) { id = cells.length; keyToId.set(key, id); cells.push([]); }
      this.cornerIndex[f * M * M + j * M + i] = id;
      for (const [di, dj] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
        const ci = i + di, cj = j + dj;
        if (ci >= 0 && cj >= 0 && ci < N && cj < N) {
          const c = this.cell(f, ci, cj);
          if (!cells[id].includes(c)) cells[id].push(c);
        }
      }
    }
    this.cornerCount = cells.length;
    this.cornerCells = new Int32Array(this.cornerCount * 4).fill(-1);
    cells.forEach((list, id) => list.forEach((c, k) => { this.cornerCells[id * 4 + k] = c; }));
  }

  cell(f: number, i: number, j: number) { return f * this.N * this.N + j * this.N + i; }
  faceOf(c: number) { return Math.floor(c / (this.N * this.N)); }
  ijOf(c: number) { const r = c % (this.N * this.N); return { i: r % this.N, j: Math.floor(r / this.N) }; }

  /** 単位ベクトルが含まれるセル番号 */
  cellAt(x: number, y: number, z: number) {
    const { f, s, t } = dirToFace(x, y, z);
    const N = this.N;
    const i = Math.min(N - 1, Math.max(0, Math.floor((s + 1) / 2 * N)));
    const j = Math.min(N - 1, Math.max(0, Math.floor((t + 1) / 2 * N)));
    return this.cell(f, i, j);
  }

  /** 隣のセル。面の外へ出る場合は、共有する辺の中点を隣の面へ少しだけ押し出して探す */
  private step(f: number, i: number, j: number, di: number, dj: number) {
    const N = this.N;
    const ni = i + di, nj = j + dj;
    if (ni >= 0 && nj >= 0 && ni < N && nj < N) return this.cell(f, ni, nj);
    const s = di !== 0 ? (di > 0 ? 1 : -1) : -1 + (i + 0.5) * 2 / N;
    const t = dj !== 0 ? (dj > 0 ? 1 : -1) : -1 + (j + 0.5) * 2 / N;
    const m = faceToDir(f, s, t);
    const F = FACES[f];
    const out = di !== 0 ? F.u.map(v => v * di) : F.v.map(v => v * dj);
    const e = 1e-7;
    const x = m[0] + out[0] * e, y = m[1] + out[1] * e, z = m[2] + out[2] * e;
    const inv = 1 / Math.hypot(x, y, z);
    return this.cellAt(x * inv, y * inv, z * inv);
  }

  /**
   * 面 f の一様座標 (s,t) でのセル値の双線形補間（頂点値を使う）。
   * 頂点値は面をまたいで共有されるため、面の境界でも値が連続する。
   */
  interpolate(cornerValues: Float32Array | Float64Array, f: number, s: number, t: number) {
    const N = this.N, M = N + 1;
    const x = (s + 1) / 2 * N, y = (t + 1) / 2 * N;
    let i = Math.floor(x), j = Math.floor(y);
    if (i >= N) i = N - 1; if (j >= N) j = N - 1;
    if (i < 0) i = 0; if (j < 0) j = 0;
    const fx = x - i, fy = y - j;
    const base = f * M * M;
    const ci = this.cornerIndex;
    const v00 = cornerValues[ci[base + j * M + i]], v10 = cornerValues[ci[base + j * M + i + 1]];
    const v01 = cornerValues[ci[base + (j + 1) * M + i]], v11 = cornerValues[ci[base + (j + 1) * M + i + 1]];
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }

  /** セル値 → 頂点値（接するセルの面積加重平均） */
  toCorners(cellValues: ArrayLike<number>): Float32Array {
    const out = new Float32Array(this.cornerCount);
    for (let k = 0; k < this.cornerCount; k++) {
      let sum = 0, w = 0;
      for (let q = 0; q < 4; q++) {
        const c = this.cornerCells[k * 4 + q];
        if (c < 0) continue;
        sum += cellValues[c] * this.solidAngle[c]; w += this.solidAngle[c];
      }
      out[k] = sum / w;
    }
    return out;
  }
}
