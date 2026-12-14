/**
 * 結合の診断の交換の取り出し（S12.21・S12.22、チャッピーの「S12.20 中間レビュー」項目3・「S12.21 中間レビュー」項目2）。
 * 以前は Number(x) || 0 で NaN・Infinity・文字列を 0 に隠していた。
 * S12.22：LifeEngine.drainExchange は co2・h2・p・ch4・n2・o2・bury（7 要素）を必ず返す契約なので、これらは必須キー：
 * 欠落は診断の失敗（例外）。任意キー（呼び出し側が optional で名前を挙げたものだけ）の欠落は、明示的に 0 として回数を記録する。
 * bury は全球の合計（mol、元素 C,H,N,O,P,S,Fe の順のちょうど 7 要素。セルごとではない）。長さが 7 でない・疎（穴あき）・
 * 配列でも型付き配列でもない・要素が有限の数でない・負（S12.23）、のどれも例外。buryC はその C（bury[0]）＝要求の量。
 * 実際に堆積物へ動いた量は applyLifeExchange の applied.buryC（S12.22 から実移動量。要求は applied.buryReqC、未充足は applied.buryShortC）。
 */
export type Ex = Record<string, number>;
export const EX_SCALARS = ['co2', 'h2', 'p', 'ch4', 'o2', 'n2'] as const;
export const BURY_LENGTH = 7;

function value(k: string, v: unknown, optional: boolean, missing: Record<string, number>) {
  if (v === undefined) {
    if (!optional) throw new Error(`交換の必須キー ${k} が欠落`);
    missing[k] = (missing[k] ?? 0) + 1; return 0;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`交換の ${k} が有限の数ではない：${String(v)}`);
  return v;
}

function isArrayLike(b: unknown): b is ArrayLike<unknown> {
  return Array.isArray(b) || (ArrayBuffer.isView(b) && !(b instanceof DataView));
}

export function exchangeRequest(ex: Record<string, unknown>, missing: Record<string, number>, optional: readonly string[] = []): Ex {
  const opt = new Set(optional), req: Ex = {};
  for (const k of EX_SCALARS) req[k] = value(k, ex[k], opt.has(k), missing);
  const b = ex.bury;
  if (b === undefined) req.buryC = value('bury', undefined, opt.has('bury'), missing);
  else {
    if (!isArrayLike(b)) throw new Error('交換の bury が配列ではない');
    if (b.length !== BURY_LENGTH) throw new Error(`交換の bury の長さが ${BURY_LENGTH} ではない：${b.length}`);
    for (let i = 0; i < BURY_LENGTH; i++) {
      if (!(i in (b as object))) throw new Error(`交換の bury[${i}] が欠落（疎配列）`);
      const v = value(`bury[${i}]`, b[i], false, missing);
      // S12.23：埋没は生命 → 堆積物の一方向なので、負の要求は物理的に不正（S12.24 から applyLifeExchange も入口で全体を検証し、不正なら状態を変えずに InvalidLifeExchange を投げる）
      if (v < 0) throw new Error(`交換の bury[${i}] が負：${v}`);
    }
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
