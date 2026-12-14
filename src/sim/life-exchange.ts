/**
 * 生命 → 環境の交換（Simulation.applyLifeExchange）の入口の事前検証（S12.24、チャッピーの「S12.23 中間レビュー」項目2）。
 *
 * 以前（S12.23 まで）は、長さの不正な bury でも Math.min(7, length) の範囲の正の要素を動かし、orgC と bury[0] の整合の検査は
 * 移動の後、さらに無条件の addSedimentOrganic が残っていた（部分適用）。NaN の orgC は比較をすり抜け、Infinity・負の orgC・
 * bury の無い orgC も検証していなかった。
 *
 * S12.24 から：交換の全体を、状態を 1 つも変える前に検証する。1 つでも不正なら InvalidLifeExchange を投げ、環境の状態
 * （元素の台帳・大気化学・w.carbon・放出の速さ・堆積物の有機炭素/黄鉄鉱）は変わらない。例外は呼び出し側へ伝わり、
 * Worker は生命エンジンを止めて保存を拒否し（lifeLost）、LongRun（PC 計算エンジン・scripts）は broken になって
 * 続きの計算と保存（checkpoint）を拒否する。診断だけで続ける経路は作らない。
 *
 * これは異常な経路の安全の修正で、正常な交換の科学計算の式は変えない（正常な入力では検証を通り、以前と同じ計算をする）。
 *
 * 契約（LifeEngine.drainExchange の出力の形）：
 *  - co2・h2・p：必須。有限の数（符号は自由：+ は環境へ、− は環境から）
 *  - ch4・n2・o2：任意。あれば有限の数（符号は自由）
 *  - feox・orgC・pyr：任意。あれば有限で 0 以上（沈む・埋まる量）
 *  - bury：任意。あれば配列か型付き配列で、長さちょうど 7（元素 C,H,N,O,P,S,Fe）、穴（疎配列）無し、各要素は有限で 0 以上
 *  - orgC > 0 なら bury が必要で、orgC ≤ bury[0]（bury[0] は有機炭素＋菱鉄鉱の炭素）。S12.25 から許容なしの厳密な比較
 *    （正常な生成で厳密に成り立つ理由：Biosphere は同じ x を pending.orgC と bury[0] に同じ順で足し、bury[0] には
 *    さらに菱鉄鉱の mol > 0 だけを足す。IEEE 754 の丸めは単調なので a ≤ b なら fl(a+x) ≤ fl(b+x)、fl(b+m) ≥ b（m ≥ 0）。
 *    帰納法で毎回 orgC ≤ bury[0]。以前の相対 1e-12 と 1e-300 の加算は不要で、C = 0 なのに orgC > 0（1e-300 以下）や
 *    bury[0] が大きいときの乗算の overflow（Infinity と比べて何でも通る）を見逃していた）
 *  - crust：任意。あれば長さちょうど 2（Fe・O の mol）、有限で 0 以上
 *  - nchem：任意。あれば長さちょうど 4（mol N）、有限で 0 以上
 *  - dtYears：有限で 0 以上。h2・ch4・o2 は年あたりの速さ（量 / dtYears）に換算して大気化学へ渡すので、
 *    dtYears = 0 でそれらが 0 でない交換は反映できず失われる（S12.25 から拒否）。dtYears > 0 でも、換算した速さが
 *    有限でない（極端に小さい dtYears での overflow）なら拒否する
 *  - feox：P_FE_KD 倍した値が有限であること（吸着の計算の overflow。S12.25）
 * 状態に依存する後続の和（大気の炭素・堆積物の有機炭素/黄鉄鉱・台帳の貯蔵庫）の overflow は、Simulation 側が状態を
 * 変える前に確かめる（lifeExchangeOverflow）。
 */
export interface LifeExchangeInput {
  co2: number; h2: number; p: number; feox?: number; ch4?: number; n2?: number; o2?: number; orgC?: number; pyr?: number;
  bury?: ArrayLike<number>; crust?: ArrayLike<number>; nchem?: ArrayLike<number>;
}

/** 不正な交換（状態を変える前に拒否した）。reasons に不正の理由をすべて持つ */
export class InvalidLifeExchange extends Error {
  readonly reasons: readonly string[];
  constructor(reasons: string[]) {
    super(`生命 → 環境の交換が不正なので反映しません（環境の状態は変えていません）：${reasons.slice(0, 8).join('；')}${reasons.length > 8 ? ` ほか ${reasons.length - 8} 件` : ''}`);
    this.name = 'InvalidLifeExchange';
    this.reasons = Object.freeze([...reasons]);
  }
}

/**
 * 検証を通った交換の適用の途中で起きた例外（S12.27）。InvalidLifeExchange と違い、環境の状態は途中まで変わっている。
 * 呼び出し側は拒否と同じく保存・続きの計算をしない（Worker は生命を止めて lifeLost、LongRun・PC は broken）。cause に元の例外
 */
export class LifeExchangeApplyFailed extends Error {
  constructor(reason: string, cause?: unknown) {
    super(`生命 → 環境の交換の適用の途中で失敗しました（環境の状態は途中まで変わっています）：${reason || '理由の無い例外'}`, { cause });
    this.name = 'LifeExchangeApplyFailed';
  }
}

const SIGNED_REQUIRED = ['co2', 'h2', 'p'] as const;
const SIGNED_OPTIONAL = ['ch4', 'n2', 'o2'] as const;
const NONNEG_OPTIONAL = ['feox', 'orgC', 'pyr'] as const;
const ARRAYS = [['bury', 7], ['crust', 2], ['nchem', 4]] as const;

const fmt = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v);
function isArrayLike(b: unknown): b is ArrayLike<unknown> {
  return Array.isArray(b) || (ArrayBuffer.isView(b) && !(b instanceof DataView));
}

/** 交換の全体を検証し、不正の理由の一覧を返す（空なら正常）。何も変えない */
export function validateLifeExchange(f: unknown, dtYears: unknown, feKd = 1e5): string[] {
  const r: string[] = [];
  if (typeof dtYears !== 'number' || !Number.isFinite(dtYears) || dtYears < 0) r.push(`dtYears が有限の 0 以上の数ではない：${fmt(dtYears)}`);
  if (f === null || typeof f !== 'object') { r.push(`交換がオブジェクトではない：${f === null ? 'null' : typeof f}`); return r; }
  const o = f as Record<string, unknown>;
  for (const k of SIGNED_REQUIRED) {
    const v = o[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) r.push(`${k} が有限の数ではない（必須）：${fmt(v)}`);
  }
  for (const k of SIGNED_OPTIONAL) {
    const v = o[k];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) r.push(`${k} が有限の数ではない：${fmt(v)}`);
  }
  for (const k of NONNEG_OPTIONAL) {
    const v = o[k];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) r.push(`${k} が有限の 0 以上の数ではない：${fmt(v)}`);
  }
  for (const [k, len] of ARRAYS) {
    const b = o[k];
    if (b === undefined) continue;
    if (!isArrayLike(b)) { r.push(`${k} が配列でも型付き配列でもない：${typeof b}`); continue; }
    if (b.length !== len) r.push(`${k} の長さが ${len} ではない：${b.length}`);
    for (let i = 0; i < b.length; i++) {
      if (!(i in (b as object))) { r.push(`${k}[${i}] が欠落（疎配列）`); continue; }
      const v = b[i];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) r.push(`${k}[${i}] が有限の 0 以上の数ではない：${fmt(v)}`);
    }
  }
  // 有機炭素と bury[0] の整合（bury[0]＝有機炭素＋菱鉄鉱の炭素）。上の検査で不正なら比べない（理由は既に記録した）
  const orgC = o.orgC;
  if (typeof orgC === 'number' && Number.isFinite(orgC) && orgC > 0) {
    const b = o.bury;
    if (b === undefined) r.push(`orgC（${orgC}）があるのに bury が無い`);
    else if (isArrayLike(b) && b.length >= 1 && typeof b[0] === 'number' && Number.isFinite(b[0]) && b[0] >= 0) {
      if (orgC > (b[0] as number)) r.push(`orgC（${orgC}）が bury[0]（${b[0]}）を超える`);
    }
  }
  // 速さへの換算（S12.25）：dtYears = 0 では換算できず失われる。dtYears > 0 でも換算の overflow を拒否する
  if (typeof dtYears === 'number' && Number.isFinite(dtYears) && dtYears >= 0) {
    for (const k of ['h2', 'ch4', 'o2'] as const) {
      const v = o[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v === 0) continue;
      if (dtYears === 0) r.push(`dtYears = 0 なのに ${k}（${v}）が 0 でない（年あたりの速さに換算できず、反映されずに失われる）`);
      else if (!Number.isFinite(v / dtYears)) r.push(`${k} / dtYears が有限でない（${v} / ${dtYears}）`);
    }
  }
  const feox = o.feox;
  if (typeof feox === 'number' && Number.isFinite(feox) && feox > 0 && !Number.isFinite(feox * feKd)) r.push(`feox × P_FE_KD が有限でない（${feox}）`);
  return r;
}
