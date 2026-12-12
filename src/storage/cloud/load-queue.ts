/**
 * 画面の読み込み（Dropbox から開く・観察・別の世界線・観察の更新・新しく作る・ファイルから読む）を 1 つずつ行う世代の管理（S12.15 → S12.16 で
 * main.ts から切り出した。DOM・Three.js に依存しないので、決定的に検査できる。tests/load-queue.test.ts）。
 *
 * - 新しい読み込みを始めると、前の読み込みを中止（signal）し、前の読み込みが終わる（反映まで含めて）のを待ってから始める。
 *   これで、古い読み込みの後始末が新しい読み込みの表示を消す・古い結果や知らせが新しい操作に混ざる・Worker への反映の順が入れ替わることが無い。
 * - 待っている間にさらに新しい読み込みが始まったら、待っていた読み込みは fn を呼ばずに fallback を返す（A→B→C なら B は始まらない）。
 * - current() は、この読み込みが最後に始めた読み込みか。置き換えられた読み込みは、結果を反映せず知らせも出さない
 *   （呼び出し側の約束。例外：使用中の印をつけ終えた open は反映してから次へ進む）。
 * - base（読み込みの表示の 1 行目）が null の読み込み（観察の更新）は、表示を変えない。
 *   表示を消すのは、その読み込みが最後の読み込みのまま終わったときだけ（古い読み込みの後始末が新しい表示を消さない）。
 * - fn が失敗しても、待ちは必ず解かれる（次の読み込みが止まらない）。失敗は呼び出し側へそのまま投げる。
 */
export type LoadKind = 'open' | 'observe' | 'branch' | 'poll' | 'create' | 'file';
export interface LoadCtx { g: number; kind: LoadKind; signal: AbortSignal; current: () => boolean }
export interface LoadQueueUi { setLoading(text: string | null): void }

export class LoadQueue {
  private slot: { g: number; kind: LoadKind; ac: AbortController; done: Promise<void> } | null = null;
  private gen = 0;
  /** 読み込みの表示の 1 行目（null なら、保存エンジンの進み具合で表示を書き換えない） */
  private baseText: string | null = null;

  constructor(private ui: LoadQueueUi) {}

  /** 読み込みの最中か（観察の更新は、利用者の読み込みの最中には始めない） */
  get busy() { return !!this.slot; }
  get busyKind(): LoadKind | null { return this.slot?.kind ?? null; }
  get base() { return this.baseText; }
  /** 今の世代の番号（検査用） */
  get generation() { return this.gen; }

  /** Dropbox からの取得が終わり、画面への反映（惑星の復元）に移ったら、進み具合の表示をやめる。置き換えられた読み込みからは変えない */
  endFetch(c: LoadCtx) { if (c.current()) this.baseText = null; }

  async run<T>(kind: LoadKind, base: string | null, fn: (c: LoadCtx) => Promise<T>, fallback: T): Promise<T> {
    const prev = this.slot;
    prev?.ac.abort();
    const ac = new AbortController();
    const g = ++this.gen;
    let release!: () => void;
    const done = new Promise<void>(r => { release = r; });
    this.slot = { g, kind, ac, done };
    if (base !== null) { this.baseText = base; this.ui.setLoading(base); }
    const current = () => g === this.gen;
    try {
      if (prev) await prev.done;
      if (!current() || ac.signal.aborted) return fallback; // 待っている間に、さらに新しい読み込みが始まった
      return await fn({ g, kind, signal: ac.signal, current });
    } finally {
      release();
      if (this.slot?.g === g) {
        this.slot = null;
        if (base !== null) { this.baseText = null; this.ui.setLoading(null); }
      }
    }
  }
}
