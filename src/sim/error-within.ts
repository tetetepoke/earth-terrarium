/**
 * S12.30（チャッピー S12.29 項目3）：誤差の検査は「有限かつ非負かつ許容以下」のときだけ合格。
 * !(x <= tol) は NaN・+∞ を拒否するが、負の値（−∞ を含む）を通す。誤差はどれも絶対値・最大値で定義されるので、負は計算の不具合を意味する。
 * strict = true は x < tol（従来の厳密な不等号の検査を保つ）。複数の誤差は Math.max でまとめずに別々に検査する（Math.max(−∞, b) は b になり −∞ を隠す）
 */
export function errorWithin(x: number, tol: number, strict = false): boolean {
  return Number.isFinite(x) && x >= 0 && (strict ? x < tol : x <= tol);
}
/** 最初の不合格の誤差（無ければ null） */
export function firstBadError(xs: readonly number[], tol: number, strict = false): number | null {
  for (const x of xs) if (!errorWithin(x, tol, strict)) return x;
  return null;
}
export const fmtErr = (x: number, digits: number) => Number.isFinite(x) ? x.toExponential(digits) : String(x);
