/**
 * 疎なセル × 系統の格納（Phase 2-12A S12.8、チャッピーの S12.7 中間レビュー項目3 (B)）。
 *
 * セルごとに、0 でない（系統の枠 j・値）の短い並びを j の小さい順に持つ。密な配列（セル × 容量）の
 * `arr[c·cap + j]` と同じ値を返し（0 は持たない）、行の中の順番は密な配列の j の順と同じなので、
 * 行を順に回す計算は密な配列を j の順に回して 0 を飛ばす計算と、演算の順番が同じになる。
 *
 * - 値が 0（+0・−0）になった項目は行から除く（読むと +0）。密な配列は −0 を持ちうるが、生物圏の計算では −0 は生じない
 *   （tests/phase212a-sparse.test.ts で密な参照とバイト単位で比べる）
 * - 負・非数の値もそのまま持つ（密な配列と同じ。検証は保存の読み込みで行う）
 * - 資源の上限（S12.9、チャッピーの S12.8 レビュー項目1）：行の領域を広げる前に、共有の予算（pool：同じ生物圏の 9 つの SparseRows
 *   ＝ 3 層 ×（量・増える速さ・適応）の項目の領域の合計）について 2 つを確かめ、超えるなら onLimit(必要な量, 'steady' | 'peak') を呼ぶ（生物圏は CapacityExhausted('memory') を、抵触した予算を付けて投げる）：
 *   - 定常：広げた後の合計（allocated − 旧 + 新）≦ max
 *   - 一時（旧新同時）：広げる間は旧い行の配列が生きたまま新しい配列を確保するので、allocated ＋ 新 ≦ peakMax（保守的：旧い行の配列がすぐ回収されないとみなす）
 *   確保に失敗してから止めるのではない（JavaScript の致命的なメモリ不足は catch できる前提にしない）。
 *   これは「セル×系統の格納」の予算で、メモリ不足（OOM）を防ぐ保証ではない：記録・チェックポイント・作業領域・V8 のヒープと GC の遅れは含まない
 */
export interface SparsePool {
  /** 9 つの格納の項目の領域の合計（定常） */
  allocated: number;
  /** 定常の上限 */
  max: number;
  /** 一時（旧新同時）の上限 */
  peakMax: number;
  /** 定常の合計の最大（計測用） */
  peak: number;
  /** 一時（旧新同時）の合計の最大（計測用） */
  peakTransient: number;
}
export class SparseRows {
  /** 行ごとの系統の枠の番号（j の昇順、長さは cap[c] 以上） */
  idx: Int32Array[];
  /** 行ごとの値（Float64。float32 の行は書くときに Math.fround で丸める） */
  val: Float64Array[];
  /** 行ごとの項目の数 */
  len: Int32Array;
  /** この格納の全行の項目の領域の合計（確保した数） */
  allocated = 0;
  /** 全行の項目の数の合計 */
  entries = 0;
  /** 項目の数の最大（この計算の中の最大。計測用） */
  peakEntries = 0;

  constructor(readonly n: number, readonly f32: boolean, readonly pool: SparsePool, readonly onLimit: (need: number, budget: 'steady' | 'peak') => never) {
    this.idx = new Array(n); this.val = new Array(n);
    this.len = new Int32Array(n);
    const z32 = new Int32Array(0), z64 = new Float64Array(0);
    for (let c = 0; c < n; c++) { this.idx[c] = z32; this.val[c] = z64; }
  }

  /** 行 c の中で j を探す（あれば位置、無ければ −(入れる位置) − 1） */
  find(c: number, j: number) {
    const ix = this.idx[c];
    let lo = 0, hi = this.len[c] - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1, v = ix[m];
      if (v < j) lo = m + 1; else if (v > j) hi = m - 1; else return m;
    }
    return -lo - 1;
  }
  get(c: number, j: number) { const p = this.find(c, j); return p >= 0 ? this.val[c][p] : 0; }
  set(c: number, j: number, v: number) {
    if (this.f32) v = Math.fround(v);
    const p = this.find(c, j);
    if (p >= 0) {
      if (v === 0) this.removeAt(c, p); else this.val[c][p] = v;
      return;
    }
    if (v === 0) return;
    this.insertAt(c, -p - 1, j, v);
  }
  /** 行 c の位置 p を除く */
  removeAt(c: number, p: number) {
    const k = --this.len[c], ix = this.idx[c], vl = this.val[c];
    for (let q = p; q < k; q++) { ix[q] = ix[q + 1]; vl[q] = vl[q + 1]; }
    this.entries--;
  }
  private insertAt(c: number, p: number, j: number, v: number) {
    const k = this.len[c];
    if (k >= this.idx[c].length) this.growRow(c, k + 1);
    const ix = this.idx[c], vl = this.val[c];
    for (let q = k; q > p; q--) { ix[q] = ix[q - 1]; vl[q] = vl[q - 1]; }
    ix[p] = j; vl[p] = v;
    this.len[c] = k + 1;
    if (++this.entries > this.peakEntries) this.peakEntries = this.entries;
  }
  /** 広げた行の領域が nc のとき、定常・一時（旧新同時）の両方の上限の中に収まるか */
  private fits(old: number, nc: number) { const P = this.pool; return P.allocated - old + nc <= P.max && P.allocated + nc <= P.peakMax; }
  /** 行 c の領域を need 以上に広げる（確保の前に資源の上限を確かめる） */
  private growRow(c: number, need: number) {
    const old = this.idx[c].length;
    const nc = Math.max(4, need, old * 2), P = this.pool;
    if (!this.fits(old, nc)) {
      // 倍にできなくても、ちょうど必要な分なら上限の中に収まるか
      if (!this.fits(old, need)) {
        // どちらの予算に抵触したかを渡す（S12.10、診断用。両方なら定常を先に報告）
        const steady = P.allocated - old + need;
        if (steady > P.max) this.onLimit(steady, 'steady');
        this.onLimit(P.allocated + need, 'peak');
      }
      return this.resize(c, need);
    }
    this.resize(c, nc);
  }
  private resize(c: number, nc: number) {
    const old = this.idx[c].length;
    // 一時（旧新同時）の合計を記録してから確保する
    if (this.pool.allocated + nc > this.pool.peakTransient) this.pool.peakTransient = this.pool.allocated + nc;
    const ix = new Int32Array(nc), vl = new Float64Array(nc);
    ix.set(this.idx[c].subarray(0, this.len[c])); vl.set(this.val[c].subarray(0, this.len[c]));
    this.idx[c] = ix; this.val[c] = vl;
    this.allocated += nc - old; this.pool.allocated += nc - old;
    if (this.pool.allocated > this.pool.peak) this.pool.peak = this.pool.allocated;
  }
  /** 行 c を空にする（領域は残す） */
  clearRow(c: number) { this.entries -= this.len[c]; this.len[c] = 0; }
  /** 全部の行を空にする（領域は残す） */
  clearAll() { this.len.fill(0); this.entries = 0; }
  /** 行 c の中の、条件 keep を満たさない項目を除く */
  filterRow(c: number, keep: (j: number) => boolean) {
    const ix = this.idx[c], vl = this.val[c], k = this.len[c];
    let w = 0;
    for (let q = 0; q < k; q++) if (keep(ix[q])) { ix[w] = ix[q]; vl[w] = vl[q]; w++; }
    this.entries -= k - w; this.len[c] = w;
  }
  /** 使っているメモリの見積もり（バイト：項目の領域 12 バイト ＋ 行ごとの配列の見出し 約 2×64 バイト） */
  bytes() { return this.allocated * 12 + this.n * 128 + this.len.byteLength; }
  /** 密な配列（セル × cap）に書き出す（テスト・保存の比較用） */
  toDense(cap: number, out: Float64Array | Float32Array) {
    out.fill(0);
    for (let c = 0; c < this.n; c++) { const ix = this.idx[c], vl = this.val[c]; for (let q = 0; q < this.len[c]; q++) out[c * cap + ix[q]] = vl[q]; }
    return out;
  }
}
