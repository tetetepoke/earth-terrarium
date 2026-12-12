import { CloudError, isRetryable } from './backend';

export interface RetryOptions {
  attempts?: number;          // 最初の1回を含む回数
  baseMs?: number;
  maxMs?: number;
  onRetry?: (attempt: number, waitMs: number, error: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;      // テストでジッターを固定するため
  /** 中止：各試行の前と待ちの間に確かめ、中止されていれば abortReason() で失敗する（待ちの途中でもすぐ失敗する） */
  signal?: AbortSignal;
  abortReason?: () => unknown;
}

/** 指数バックオフ（上限つき・ジッターあり）。Retry-After があればそれ以上待つ */
export function backoffMs(attempt: number, base = 800, max = 30_000, rand = Math.random, retryAfterMs?: number) {
  const exp = Math.min(max, base * 2 ** (attempt - 1));
  const jittered = exp / 2 + rand() * exp / 2;
  return Math.max(jittered, retryAfterMs ?? 0);
}

export const defaultSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** 中止できる待ち：signal が中止されたら、待ちの途中でも reason で失敗する（待ちそのものは裏で終わるのを放っておく） */
export function abortableSleep(ms: number, sleep: (ms: number) => Promise<void> = defaultSleep, signal?: AbortSignal, reason: () => unknown = () => signal?.reason): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(reason());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(reason());
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(() => { signal.removeEventListener('abort', onAbort); resolve(); }, err => { signal.removeEventListener('abort', onAbort); reject(err); });
  });
}

export async function withRetry<T>(fn: () => Promise<T>, o: RetryOptions = {}): Promise<T> {
  const attempts = o.attempts ?? 5;
  const reason = o.abortReason ?? (() => o.signal?.reason ?? new Error('中止しました'));
  for (let attempt = 1; ; attempt++) {
    if (o.signal?.aborted) throw reason();
    let r: T;
    try {
      r = await fn();
    } catch (e) {
      if (o.signal?.aborted) throw reason(); // 中止の後の失敗は再試行しない（再試行の知らせも出さない）
      if (attempt >= attempts || !isRetryable(e)) throw e;
      const wait = backoffMs(attempt, o.baseMs, o.maxMs, o.random, e instanceof CloudError ? e.retryAfterMs : undefined);
      o.onRetry?.(attempt, wait, e);
      await abortableSleep(wait, o.sleep, o.signal, reason);
      continue;
    }
    if (o.signal?.aborted) throw reason(); // 成功しても、中止の後に届いた結果は使わない（S12.15）
    return r;
  }
}

/**
 * 同時実行数を制限して順に処理する。どれか 1 つが失敗したら、まだ始めていない項目は始めない（失敗の後に通信を増やさない）。
 * signal が中止されたら、まだ始めていない項目は始めずに signal の理由で失敗する。limit は 1 以上の整数に丸める（0 で何もせずに成功しないように）。
 * 失敗・中止のときも、すでに始めた項目が全部終わる（settle する）のを待ってから最初の失敗で返す。返った後に、残っていた項目の
 * 進み具合・再試行の知らせ・書き込みが呼び出し元の次の操作に混ざらないようにするため（S12.14）。
 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>, opt: { signal?: AbortSignal } = {}): Promise<R[]> {
  const out = new Array<R>(items.length);
  const n = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  let next = 0, stop = false, failed: { e: unknown } | null = null;
  const fail = (e: unknown) => { stop = true; failed ??= { e }; };  // 時刻の順で最初の失敗を返す
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (!stop && next < items.length) {
      if (opt.signal?.aborted) { fail(opt.signal.reason ?? new Error('中止しました')); return; }
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { fail(e); return; }
    }
  });
  await Promise.all(workers);
  if (failed) throw (failed as { e: unknown }).e;
  // 最後の項目が終わる間に中止された場合も、成功で返さない（S12.15）
  if (opt.signal?.aborted) throw opt.signal.reason ?? new Error('中止しました');
  return out;
}
