/**
 * メモリの見張り。未保存のデータが RAM に溜まったままメモリが足りなくなる前に、
 * シミュレーションの一時停止を求める（実際に止めるのはアプリ側）。
 *
 * - Chrome 系は performance.memory（JS ヒープの使用量と上限）を使う
 * - Safari など測れない端末では、アプリが申告する「RAM 上のシミュレーションデータの大きさ」と
 *   端末の上限の目安（budgetBytes、iPhone を基準に既定 256 MB）で判断する
 */
export interface MemoryReading { usedBytes: number; limitBytes: number; ratio: number; measured: boolean }

export interface MemoryPolicy {
  /** 未保存（通信できない等）のとき、この割合で一時停止を求める */
  pauseWhenUnsaved: number;
  /** 保存できていても、この割合を超えたら一時停止を求める */
  pauseAlways: number;
  /** この割合まで下がったら再開してよい */
  resumeBelow: number;
  budgetBytes: number;
}

export const DEFAULT_MEMORY_POLICY: MemoryPolicy = { pauseWhenUnsaved: 0.7, pauseAlways: 0.9, resumeBelow: 0.6, budgetBytes: 256 * 1024 * 1024 };

type PerfMemory = { usedJSHeapSize: number; jsHeapSizeLimit: number };

export function readMemory(estimatedBytes: number, policy = DEFAULT_MEMORY_POLICY): MemoryReading {
  const pm = (globalThis.performance as unknown as { memory?: PerfMemory } | undefined)?.memory;
  if (pm && pm.jsHeapSizeLimit > 0) return { usedBytes: pm.usedJSHeapSize, limitBytes: pm.jsHeapSizeLimit, ratio: pm.usedJSHeapSize / pm.jsHeapSizeLimit, measured: true };
  return { usedBytes: estimatedBytes, limitBytes: policy.budgetBytes, ratio: estimatedBytes / policy.budgetBytes, measured: false };
}

/** 一時停止すべきか（ヒステリシスつき）。理由の文を返す。止めなくてよければ null */
export function pauseDecision(r: MemoryReading, unsaved: boolean, currentlyPaused: boolean, policy = DEFAULT_MEMORY_POLICY): string | null {
  if (currentlyPaused && r.ratio > policy.resumeBelow && unsaved) return pauseText(r, true);
  if (r.ratio >= policy.pauseAlways) return pauseText(r, unsaved);
  if (unsaved && r.ratio >= policy.pauseWhenUnsaved) return pauseText(r, true);
  return null;
}

function pauseText(r: MemoryReading, unsaved: boolean) {
  const mb = (b: number) => `${Math.round(b / 1048576)} MB`;
  return `メモリ使用量が多いため一時停止しました（${mb(r.usedBytes)} / ${mb(r.limitBytes)}${r.measured ? '' : '・推定'}）${unsaved ? '。未保存のデータがあります。Dropbox に保存すると再開できます' : ''}`;
}
