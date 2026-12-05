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

const defaultSleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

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

/** 同時実行数を制限して順に処理する */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  });
  await Promise.all(workers);
  return out;
}
