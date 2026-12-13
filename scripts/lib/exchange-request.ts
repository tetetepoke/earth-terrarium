/**
 * 結合の診断の交換の取り出し（S12.21、チャッピーの「S12.20 中間レビュー」項目3）。
 * 以前は Number(x) || 0 で NaN・Infinity・文字列を 0 に隠していた。いまは：キーが無い（undefined）＝欠落として数えて 0、
 * それ以外で有限の数でなければ例外で止める。
 * bury は全球の合計（mol、元素 C,H,N,O,P,S,Fe の順の 7 要素。セルごとではない：LifeEngine.drainExchange と
 * Simulation.applyLifeExchange の f.bury）で、buryC はその C（bury[0]）。applyLifeExchange の applied.buryC と同じ定義。
 * 注意：applied.buryC は要求の bury[0] をそのまま返す（海・大気の炭素が足りずに移せなかった分は引かない）。
 */
export type Ex = Record<string, number>;
const EX_SCALARS = ['co2', 'h2', 'p', 'ch4', 'o2', 'n2'] as const;

function finite(k: string, v: unknown, missing: Record<string, number>) {
  if (v === undefined) { missing[k] = (missing[k] ?? 0) + 1; return 0; }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`交換の ${k} が有限の数ではない：${String(v)}`);
  return v;
}

export function exchangeRequest(ex: Record<string, unknown>, missing: Record<string, number>): Ex {
  const req: Ex = {};
  for (const k of EX_SCALARS) req[k] = finite(k, ex[k], missing);
  const b = ex.bury as ArrayLike<unknown> | undefined;
  if (b === undefined) req.buryC = finite('bury', undefined, missing);
  else {
    if (b === null || typeof b.length !== 'number' || b.length < 1) throw new Error('交換の bury の長さが不正');
    for (let i = 0; i < b.length; i++) finite(`bury[${i}]`, b[i], missing);
    req.buryC = b[0] as number;
  }
  return req;
}

/** applyLifeExchange の戻り値（applied）：全部のキーが有限の数であること（欠落も不正として止める。API は全部のキーを返す） */
export function appliedValues(a: Record<string, unknown>, keys: readonly string[]): Ex {
  const out: Ex = {};
  for (const k of keys) {
    const v = a[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`適用の ${k} が有限の数ではない（または欠落）：${String(v)}`);
    out[k] = v;
  }
  return out;
}
