import { Rng } from './rng';

/**
 * シード付き3次元グラディエントノイズ（Perlin 2002 の改良版と同じ補間関数）。
 * 球面上の点を3次元で評価するため、極や経度境界に継ぎ目ができない。
 * 加減乗除と Math.floor だけを使うので、どのエンジンでも同じ値になる。
 */
const GRAD = new Float64Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0,
  1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
  0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1
]);

export class Noise3 {
  private perm = new Uint8Array(512);
  constructor(seed: string, stream: string) {
    const rng = Rng.fromSeed(seed, 'noise:' + stream);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = rng.int(i + 1);
      const t = p[i]; p[i] = p[j]; p[j] = t;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  /** おおよそ [-1, 1] の値 */
  noise(x: number, y: number, z: number) {
    const P = this.perm;
    const xf = Math.floor(x), yf = Math.floor(y), zf = Math.floor(z);
    const X = xf & 255, Y = yf & 255, Z = zf & 255;
    x -= xf; y -= yf; z -= zf;
    const u = fade(x), v = fade(y), w = fade(z);
    const A = P[X] + Y, AA = P[A] + Z, AB = P[A + 1] + Z;
    const B = P[X + 1] + Y, BA = P[B] + Z, BB = P[B + 1] + Z;
    return lerp(w,
      lerp(v, lerp(u, grad(P[AA], x, y, z), grad(P[BA], x - 1, y, z)),
        lerp(u, grad(P[AB], x, y - 1, z), grad(P[BB], x - 1, y - 1, z))),
      lerp(v, lerp(u, grad(P[AA + 1], x, y, z - 1), grad(P[BA + 1], x - 1, y, z - 1)),
        lerp(u, grad(P[AB + 1], x, y - 1, z - 1), grad(P[BB + 1], x - 1, y - 1, z - 1))));
  }

  /** 非整数ブラウン運動（オクターブ合成）。振幅の合計で正規化する。 */
  fbm(x: number, y: number, z: number, octaves: number, lacunarity = 2, gain = 0.5) {
    let sum = 0, amp = 1, norm = 0, f = 1;
    for (let o = 0; o < octaves; o++) {
      // オクターブごとにずらして格子の整列を避ける
      sum += amp * this.noise(x * f + o * 17.31, y * f - o * 9.17, z * f + o * 3.71);
      norm += amp; amp *= gain; f *= lacunarity;
    }
    return sum / norm;
  }
}

function fade(t: number) { return t * t * t * (t * (t * 6 - 15) + 10); }
function lerp(t: number, a: number, b: number) { return a + t * (b - a); }
function grad(h: number, x: number, y: number, z: number) {
  const i = (h % 12) * 3;
  return GRAD[i] * x + GRAD[i + 1] * y + GRAD[i + 2] * z;
}
