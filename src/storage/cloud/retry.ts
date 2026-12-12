import { CloudError, isRetryable } from './backend';

export interface RetryOptions {
  attempts?: number;          // 最初の1回を含む回数
  baseMs?: number;
  maxMs?: number;
  onRetry?: (attempt: number, waitMs: number, error: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;      // テストでジッターを固定するため
}

/** 指数バックオフ（上限つき・ジッターあり）。Retry-After があればそれ以上待つ */
export function backoffMs(attempt: number, base = 800, max = 30_000, rand = Math.random, retryAfterMs?: number) {
  const exp = Math.min(max, base * 2 ** (attempt - 1));
  const jittered = exp / 2 + rand() * exp / 2;
  return Math.max(jittered, retryAfterMs ?? 0);
}

export const defaultSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export async function withRetry<T>(fn: () => Promise<T>, o: RetryOptions = {}): Promise<T> {
  const attempts = o.attempts ?? 5;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= attempts || !isRetryable(e)) throw e;
      const wait = backoffMs(attempt, o.baseMs, o.maxMs, o.random, e instanceof CloudError ? e.retryAfterMs : undefined);
      o.onRetry?.(attempt, wait, e);
      await (o.sleep ?? defaultSleep)(wait);
    }
  }
}

/**
 * 同時実行数を制限して順に処理する。どれか 1 つが失敗したら、まだ始めていない項目は始めない（失敗の後に通信を増やさない）。
 * signal が中止されたら、まだ始めていない項目は始めずに signal の理由で失敗する。limit は 1 以上の整数に丸める（0 で何もせずに成功しないように）。
 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>, opt: { signal?: AbortSignal } = {}): Promise<R[]> {
  const out = new Array<R>(items.length);
  const n = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  let next = 0, stop = false;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (!stop && next < items.length) {
      if (opt.signal?.aborted) { stop = true; throw opt.signal.reason ?? new Error('中止しました'); }
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { stop = true; throw e; }
    }
  });
  await Promise.all(workers);
  return out;
}
