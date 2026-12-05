/**
 * 再現可能な乱数。
 * - 文字列シード → cyrb128 で 128bit の初期状態
 * - 生成器 sfc32（Small Fast Counter, PractRand を通過する32bit生成器）
 * 整数演算のみで、どのJSエンジンでも同じ列になる。状態は保存できる。
 */
export type RngState = [number, number, number, number];

export function cyrb128(text: string): RngState {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export class Rng {
  private a: number; private b: number; private c: number; private d: number;
  constructor(state: RngState) {
    [this.a, this.b, this.c, this.d] = state;
  }
  static fromSeed(seed: string, stream = '') {
    const r = new Rng(cyrb128(seed + '\u0000' + stream));
    for (let i = 0; i < 12; i++) r.nextUint32();
    return r;
  }
  nextUint32() {
    let { a, b, c, d } = this;
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const t = (a + b | 0) + d | 0;
    d = d + 1 | 0;
    a = b ^ b >>> 9;
    b = c + (c << 3) | 0;
    c = c << 21 | c >>> 11;
    c = c + t | 0;
    this.a = a; this.b = b; this.c = c; this.d = d;
    return t >>> 0;
  }
  /** [0,1) の一様乱数（32bit精度） */
  next() { return this.nextUint32() / 4294967296; }
  int(n: number) { return Math.floor(this.next() * n); }
  state(): RngState { return [this.a >>> 0, this.b >>> 0, this.c >>> 0, this.d >>> 0]; }
}
