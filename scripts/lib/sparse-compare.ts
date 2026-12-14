/**
 * Phase 2-12A：疎な格納 (B) と密な格納の厳密比較の本体（S12.10、S12.11 で失敗の検出を追加：チャッピーの S12.10 レビュー項目1・2）。
 * scripts/sparse-verify.mts（長い計算・生データ）と tests/phase212a-verify.test.ts（CI 用の短い回帰テスト）から使う。
 *
 * 比べる対象（ハッシュの対象。「全部の状態」はこの対象に限る）：
 * - stateHash：格納によらない形の生物圏の状態（全層のセル×系統の量・表示用の速さ・適応、層ごとの死骸・化学の量、
 *   枠・型・形質・部品・直近の死亡の原因・埋没・出来事・履歴・記録の使用中の行・台帳・在庫・代謝ごとの量・埋没と地殻への一時の量）。
 *   配列は型名・長さ・バイトを入れる。スカラー（容量・乱数の状態・速さ・一時の量）は canon（−0・NaN・±Infinity を区別する直列化）で入れる。
 * - ckHash：checkpoint の meta（config・savedAt を除く全部）・record（createdAt・savedAt・worldlineId を除く全部）を canon で、
 *   fields・life の各配列の名前・型・長さ・バイト。
 * - 生命エンジンの分子の量（amounts）の型・長さ・バイト。
 * どれも浮動小数点はバイトで比べるので −0 と +0、NaN のビットの違いも区別する。比べないもの：表示の画面・記録の時刻・計算時間。
 *
 * 失敗（failures が空でなければ CLI は終了コード 1）：比較の不一致・元素の残差の許容値超過・非有限値・負の在庫（量・資源・在庫）・
 * 想定外の停止（片方だけ止まる、ReferenceStop 以外の例外、停止の内容の不一致）・保存→復元の比較の未完了または不一致。
 * 期待された停止（両方が同じ刻み・同じ種類・同じ上限 limit・同じ予算 budget・同じ必要量 need で ReferenceStop、直前の保存のハッシュも一致）は
 * 打ち切り（truncated）として失敗とは別に記録する（科学的な結果ではない）。
 */
import { createHash } from 'node:crypto';
import { Biosphere, RK, RC } from '../../src/life/biosphere';
import { LongRun, ReferenceStop, type Checkpoint, type RunConfig } from '../../src/runner/long-run';

type Hash = ReturnType<typeof createHash>;
type View = Float64Array | Float32Array | Int32Array | Uint32Array | Int16Array | Uint16Array | Int8Array | Uint8Array | Uint8ClampedArray;

/** −0・NaN・±Infinity を区別する直列化（JSON.stringify は −0 を 0 に、非有限値を null にしてしまうので使わない） */
export function canon(v: unknown): string {
  if (typeof v === 'number') return Object.is(v, -0) ? 'n:-0' : `n:${String(v)}`;
  if (typeof v === 'bigint') return `b:${v}`;
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'boolean') return String(v);
  if (ArrayBuffer.isView(v)) { const a = v as View; return `${a.constructor.name}[${a.length}]:${Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')}`; }
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (typeof v === 'object') return `{${Object.keys(v as object).sort().map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return `?${typeof v}`;
}
/** 配列を型名・長さ・バイトで入れる */
function upd(h: Hash, a: ArrayBufferView) { h.update(`${a.constructor.name}[${a.byteLength}]`); h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)); }

/** 格納によらない形の生物圏の状態のハッシュ（密は配列、疎は行を密な形に直す） */
export function stateHash(b: Biosphere) {
  const h = createHash('sha256');
  const x = new Float64Array(b.cap), g = new Float32Array(b.cap), f = new Float32Array(b.cap);
  for (let l = 0; l < 3; l++) {
    for (let c = 0; c < b.n; c++) {
      if (b.sp) {
        x.fill(0); g.fill(0); f.fill(0);
        for (const [S, A] of [[b.sB[l], x], [b.sG[l], g], [b.sF[l], f]] as const) { const ix = S.idx[c], vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) A[ix[q]] = vl[q]; }
      } else { const L = b.layers[l]; x.set(L.bio.subarray(c * b.cap, c * b.cap + b.cap)); g.set(L.growth.subarray(c * b.cap, c * b.cap + b.cap)); f.set(L.fit.subarray(c * b.cap, c * b.cap + b.cap)); }
      upd(h, x); upd(h, g); upd(h, f);
    }
    const L = b.layers[l];
    for (const a of [L.necro, L.doc, L.ace, L.so4, L.o2, L.no3, L.fe2, L.fe3, L.bif, L.h2loc]) upd(h, a);
    h.update(L.amt ? 'amt' : 'no-amt'); if (L.amt) upd(h, L.amt);
  }
  for (const a of [b.slot, b.mode, b.traits, b.gcp, b.gq, b.lastCause, b.buriedC, b.events, b.hist, b.reg.subarray(0, b.regCount * RK), b.ledger, b.inventory(), b.modeBio, b.pending.bury, b.pending.crust]) upd(h, a);
  h.update(canon([b.cap, b.regCount, b.rngState(), b.rates, { ...b.pending, bury: 0, crust: 0 }]));
  return h.digest('hex');
}
/** checkpoint のハッシュ（config・savedAt と record の createdAt・savedAt・worldlineId は意図的に除く） */
export function ckHash(ck: Checkpoint) {
  const h = createHash('sha256');
  const { config: _c, savedAt: _s, ...meta } = ck.meta;
  const { createdAt: _a, savedAt: _b, worldlineId: _w, ...rec } = ck.record;
  h.update(canon([ck.format, ck.version, meta, rec]));
  for (const [name, part] of [['fields', ck.fields], ['life', ck.life]] as const) for (const k of Object.keys(part).sort()) { h.update(`${name}/${k}/${part[k].type}/${part[k].data.byteLength}`); upd(h, part[k].data); }
  return h.digest('hex');
}
const amountsHash = (r: LongRun) => { const h = createHash('sha256'); upd(h, r.life.amounts); return h.digest('hex'); };

type Bx = Biosphere & { ledger: Float64Array };
const LGX = { ENV_TAKE: 0, ENV_GIVE: 6, CHEM_TAKE: 12, CHEM_GIVE: 18 };
/** 生物圏の台帳の元素ごとの残差（相対）。Biosphere.conservationError と同じ式を元素ごとに。FeNet は基準外の参考（分母と絶対残差も返す） */
export function bioResidual(b: Biosphere) {
  const I = b.inventory(), L = (b as Bx).ledger, out: Record<string, number> = {};
  ['C', 'H', 'N', 'O', 'P', 'S'].forEach((el, e) => {
    const flow = L[LGX.ENV_TAKE + e] - L[LGX.ENV_GIVE + e] + L[LGX.CHEM_TAKE + e] - L[LGX.CHEM_GIVE + e];
    const scale = Math.max(1e-30, L[LGX.ENV_TAKE + e] + L[LGX.CHEM_TAKE + e]);
    out[el] = Math.abs(I[e] - flow) / scale;
  });
  const fe = b.feBalance(), take = L[55];
  // Biosphere.conservationError は鉄の取り込みの累計が 0 なら鉄の残差を 0 とする。その場合の在庫と正味の流れの差は FeTake0Abs として別に返し、
  // 比較の側で 0 でなければ失敗にする（隠さない。S12.11 レビュー）
  out.Fe = take > 0 ? Math.abs(fe.inventory - fe.flow) / Math.max(1e-30, take) : 0;
  out.FeTake0Abs = take > 0 ? 0 : Math.abs(fe.inventory - fe.flow);
  out.FeNetAbs = Math.abs(fe.inventory - fe.flow);
  out.FeNetDenom = Math.max(Math.abs(fe.flow), fe.inventory);
  out.FeNet = out.FeNetDenom > 0 ? out.FeNetAbs / out.FeNetDenom : 0;
  return out;
}
const STANDARD = ['C', 'H', 'N', 'O', 'P', 'S', 'Fe'];
type Eng = { conservationError(): number };
const engResidual = (r: LongRun) => (r.life as unknown as Eng).conservationError();

/**
 * 検査する状態（非有限値・負の値）：全層の量（負も）・速さ・適応、死骸と化学の量・縞状鉄鉱（負も）、深層・堆積物の化学の量 amt（負も）、
 * 形質 traits・部品の質 gq・記録の使用中の行 reg・履歴 hist・出来事 events・台帳（非有限）、埋没 buriedC・代謝ごとの量 modeBio・
 * 埋没と地殻への一時の量（非有限）、在庫・生命エンジンの分子（負も）。
 * 検査しないもの（明記）：整数の配列（slot・mode・gcp・lastCause：非有限値になり得ない。値の範囲は見ない）、速さ・一時の量のスカラー（rates・pending）、乱数の状態。
 * これらもハッシュの比較の対象には入っている。
 */
const POOLS = ['necro', 'doc', 'ace', 'so4', 'o2', 'no3', 'fe2', 'fe3', 'h2loc'] as const;
/** 非有限値・負の値の検査（量・速さ・適応・資源・在庫・分子）。見つかったものを文字列で返す */
export function scan(r: LongRun) {
  const b = r.life.bio, bad: string[] = [];
  let negZero = 0, negBio = 0, nonFinite = 0;
  const chk = (name: string, a: ArrayLike<number>, neg: boolean) => {
    let nf = 0, ng = 0;
    for (let i = 0; i < a.length; i++) { const v = a[i]; if (!Number.isFinite(v)) nf++; else if (neg && v < 0) ng++; }
    if (nf) { nonFinite += nf; bad.push(`非有限値 ${name}：${nf}`); }
    if (ng) bad.push(`負の値 ${name}：${ng}`);
  };
  for (let l = 0; l < 3; l++) {
    if (b.sp) {
      for (const [nm, S, neg] of [['bio', b.sB[l], true], ['growth', b.sG[l], false], ['fit', b.sF[l], false]] as const) {
        let nf = 0, ng = 0;
        for (let c = 0; c < b.n; c++) { const vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) { const v = vl[q]; if (!Number.isFinite(v)) nf++; else if (neg && v < 0) ng++; } }
        if (nf) { nonFinite += nf; bad.push(`非有限値 ${nm}[${l}]：${nf}`); }
        if (ng) { negBio += ng; bad.push(`負の値 ${nm}[${l}]：${ng}`); }
      }
    } else {
      const L = b.layers[l];
      for (const a of [L.bio, L.growth, L.fit]) for (let i = 0; i < a.length; i++) { const v = a[i]; if (v === 0 && 1 / v < 0) negZero++; }
      let ng = 0; for (let i = 0; i < L.bio.length; i++) if (L.bio[i] < 0) ng++;
      if (ng) { negBio += ng; bad.push(`負の値 bio[${l}]：${ng}`); }
      chk(`bio[${l}]`, L.bio, false); chk(`growth[${l}]`, L.growth, false); chk(`fit[${l}]`, L.fit, false);
    }
    const L = b.layers[l];
    for (const p of POOLS) chk(`${p}[${l}]`, L[p], true);
    chk(`bif[${l}]`, L.bif, true);
    if (L.amt) chk(`amt[${l}]`, L.amt, true);
  }
  chk('traits', b.traits, false); chk('gq', b.gq, false); chk('reg', b.reg.subarray(0, b.regCount * RK), false);
  chk('hist', b.hist, false); chk('events', b.events, false);
  chk('buriedC', b.buriedC, true); chk('modeBio', b.modeBio, true);
  chk('pending.bury', b.pending.bury, false); chk('pending.crust', b.pending.crust, false);
  chk('inventory', b.inventory(), true);
  chk('ledger', (b as Bx).ledger, false);
  chk('amounts', r.life.amounts, true);
  return { bad, negZero, negBio, nonFinite };
}

/** セルの量（全層・全系統） */
function cellBio(b: Biosphere) {
  const out = new Float64Array(b.n);
  for (let l = 0; l < 3; l++) for (let c = 0; c < b.n; c++) {
    if (b.sp) { const S = b.sB[l]; for (let q = 0; q < S.len[c]; q++) out[c] += S.val[c][q]; }
    else for (let j = 0; j < b.cap; j++) out[c] += b.layers[l].bio[c * b.cap + j];
  }
  return out;
}

export interface CompareOptions {
  label: string; seed: string; reference: boolean; steps: number; N: number; dtYears: number;
  every?: number; restoreAt?: number;
  /** 両方の計算に加える設定（例：refCapLimit） */
  over?: Partial<RunConfig>;
  /** 疎な計算だけに加える設定（例：sparseMaxEntries） */
  overSparse?: Partial<RunConfig>;
  tolerance?: number;
  /** 回帰テスト用：刻みの後に状態を変える（失敗が検出されることを確かめる） */
  inject?: (k: number, d: LongRun, s: LongRun) => void;
  log?: (line: string) => void;
}
export interface StopInfo { step: number; what: string; limit: number; budget: string | null; need: number | null; ck: string }

/** 設定の検証：刻みの数・比べる間隔・格子・復元の刻みは有限の適切な整数、dt は有限の正の値、許容値は有限の非負の値。違えば RangeError */
export function validateOptions(o: CompareOptions) {
  const int = (name: string, v: unknown, min: number) => { if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new RangeError(`${name} は ${min} 以上の整数（${String(v)}）`); };
  int('steps', o.steps, 1); int('N', o.N, 2); int('every', o.every ?? 1, 1); int('restoreAt', o.restoreAt ?? 0, 0);
  if (!(typeof o.dtYears === 'number' && Number.isFinite(o.dtYears) && o.dtYears > 0)) throw new RangeError(`dtYears は有限の正の値（${String(o.dtYears)}）`);
  const tol = o.tolerance ?? 1e-9;
  if (!(typeof tol === 'number' && Number.isFinite(tol) && tol >= 0)) throw new RangeError(`tolerance は有限の非負の値（${String(tol)}）`);
  if (!o.seed) throw new RangeError('seed が空');
}
/** CLI の引数を読む（数は有限の整数・正の値だけ。Infinity・NaN・小数・空を受け付けない）。誤りは RangeError */
export function parseCli(args: string[]): CompareOptions {
  const a = [...args];
  const num = (s: string | undefined, name: string) => { if (s === undefined || s.trim() === '' || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s.trim())) throw new RangeError(`${name} が数ではない（${String(s)}）`); return Number(s); };
  const opt = (k: string): number | undefined => { const i = a.indexOf(k); if (i < 0) return undefined; const v = num(a[i + 1], k); a.splice(i, 2); return v; };
  const every = opt('--every'), restoreAt = opt('--restoreAt'), refCapLimit = opt('--refCapLimit');
  if (a.some(x => x.startsWith('--'))) throw new RangeError(`知らないオプション：${a.filter(x => x.startsWith('--')).join(' ')}`);
  const [label, seed, kind, stepsS, NS = '16', dtS = '250000', ...rest] = a;
  if (rest.length) throw new RangeError(`余分な引数：${rest.join(' ')}`);
  if (!label || !seed) throw new RangeError('label・seed が必要');
  if (kind !== 'ref' && kind !== 'fixed') throw new RangeError(`種類は ref か fixed（${String(kind)}）`);
  if (refCapLimit !== undefined && !(Number.isInteger(refCapLimit) && refCapLimit >= 1)) throw new RangeError(`--refCapLimit は 1 以上の整数（${refCapLimit}）`);
  const o: CompareOptions = { label, seed, reference: kind === 'ref', steps: num(stepsS, 'steps'), N: num(NS, 'N'), dtYears: num(dtS, 'dtYears'), every: every ?? 1, restoreAt: restoreAt ?? 0, over: refCapLimit ? { refCapLimit } : undefined };
  validateOptions(o);
  return o;
}

export function compareRun(o: CompareOptions) {
  validateOptions(o);
  const every = o.every ?? 1, restoreAt = o.restoreAt ?? 0, tol = o.tolerance ?? 1e-9;
  const cfg: RunConfig = { preset: 'prebiotic', seed: o.seed, dtYears: o.dtYears, N: o.N, lambda: 1e-14, ...(o.reference ? { reference: true } : {}), ...o.over };
  const d = LongRun.create(cfg, 'verify'), s = LongRun.create({ ...cfg, sparse: true, ...o.overSparse }, 'verify');
  const failures: string[] = [], rows: Record<string, unknown>[] = [], crosses: Record<string, unknown>[] = [];
  const fail = (m: string) => { if (failures.length < 50) failures.push(m); };
  const n = d.life.bio.n, cap0 = d.life.bio.cap;
  const seen = {
    grew: 0, natural: 0, reused: false, maxDeepOccupiedCells: 0, maxSedOccupiedCells: 0, hgt: 0, merges: 0, drops: 0, maxAlive: 0,
    /** セルの生物量（全層・全系統）が正→0 になった回数と、0→正（再占有）の回数。資源の枯渇そのものではない */
    cellEmptied: 0, cellReoccupied: 0,
    /** 資源のプール（層ごとのセルの量）がちょうど 0 になった回数と、0 から正に戻った回数（再供給）。プール別・全層の合計 */
    poolEmptied: Object.fromEntries(POOLS.map(p => [p, 0])) as Record<string, number>,
    poolResupplied: Object.fromEntries(POOLS.map(p => [p, 0])) as Record<string, number>,
    globalDecline: 0, globalRegrowth: 0,
  };
  const worst = { bioResidual: 0, bioResidualEl: '', bioResidualFeNet: 0, bioResidualFeNetAbs: 0, bioResidualFeNetDenom: 0, engResidual: 0, tolerance: tol, negZeroDense: 0, negBio: 0, nonFinite: 0 };
  const wasPos = new Uint8Array(n), wasEmpty = new Uint8Array(n);
  const poolPos = POOLS.map(() => [0, 1, 2].map(() => new Uint8Array(n))), poolEmpty = POOLS.map(() => [0, 1, 2].map(() => new Uint8Array(n)));
  let prevGlobal = 0, declining = false, compared = 0, mismatch: string | null = null, truncated: StopInfo | null = null, stop: { dense: StopInfo | string | null; sparse: StopInfo | string | null } | null = null;
  let pend: { ds: LongRun; sd: LongRun; until: number; at: number; perStep: { step: number; ok: boolean }[] } | null = null;
  const info = (e: unknown): StopInfo | string => e instanceof ReferenceStop
    ? { step: e.step, what: e.cause.what, limit: e.cause.limit, budget: e.cause.budget ?? null, need: e.cause.need ?? null, ck: ckHash(e.checkpoint) }
    : `${(e as Error)?.name ?? 'Error'}: ${(e as Error)?.message ?? String(e)}`;
  const T0 = performance.now();
  for (let k = 1; k <= o.steps; k++) {
    const t0 = performance.now();
    let ed: unknown = null, es: unknown = null;
    try { d.step(); } catch (e) { ed = e; }
    try { s.step(); } catch (e) { es = e; }
    if (ed || es) {
      stop = { dense: ed ? info(ed) : null, sparse: es ? info(es) : null };
      const a = stop.dense, b = stop.sparse;
      if (a && b && typeof a === 'object' && typeof b === 'object' && a.step === b.step && a.what === b.what && a.limit === b.limit && a.budget === b.budget && a.need === b.need && a.ck === b.ck) truncated = a;
      else fail(`想定外の停止（刻み ${k}）：密 ${canon(a && typeof a === 'object' ? { ...a, ck: a.ck.slice(0, 12) } : a)}・疎 ${canon(b && typeof b === 'object' ? { ...b, ck: b.ck.slice(0, 12) } : b)}`);
      break;
    }
    o.inject?.(k, d, s);
    const D = d.life.bio, S = s.life.bio;
    const cmp = k % every === 0 || k <= 3 || (restoreAt > 0 && Math.abs(k - restoreAt) <= 3) || k === o.steps;
    let ok: boolean | null = null;
    if (cmp) {
      const hs = stateHash(S), hd = stateHash(D), ha = amountsHash(s), hb = amountsHash(d), cs = ckHash(s.checkpoint()), cd = ckHash(d.checkpoint());
      ok = hs === hd && ha === hb && cs === cd;
      compared++;
      if (!ok && !mismatch) { mismatch = `刻み ${k}：状態 ${hs === hd}・分子 ${ha === hb}・保存 ${cs === cd}`; fail(`比較の不一致：${mismatch}`); }
    }
    const rbD = bioResidual(D), rbS = bioResidual(S), reD = engResidual(d), reS = engResidual(s);
    for (const [who, rb] of [['密', rbD], ['疎', rbS]] as const) for (const el of STANDARD) {
      const v = rb[el];
      if (!Number.isFinite(v)) fail(`非有限値：生物圏の台帳の残差 ${el}（${who}、刻み ${k}）`);
      else if (v > tol) fail(`許容値超過：生物圏の台帳の残差 ${el} = ${v.toExponential(2)} > ${tol}（${who}、刻み ${k}）`);
      if (v > worst.bioResidual) { worst.bioResidual = v; worst.bioResidualEl = el; }
    }
    for (const [who, v] of [['密', reD], ['疎', reS]] as const) {
      if (!Number.isFinite(v)) fail(`非有限値：生命エンジンの台帳の残差（${who}、刻み ${k}）`);
      else if (v > tol) fail(`許容値超過：生命エンジンの台帳の残差 = ${v.toExponential(2)} > ${tol}（${who}、刻み ${k}）`);
      worst.engResidual = Math.max(worst.engResidual, v);
    }
    for (const [who, rb] of [['密', rbD], ['疎', rbS]] as const) if (rb.FeTake0Abs > 0) fail(`鉄：取り込みの累計が 0 なのに在庫と正味の流れが ${rb.FeTake0Abs.toExponential(2)} mol 違う（${who}、刻み ${k}）`);
    if (rbD.FeNet > worst.bioResidualFeNet) { worst.bioResidualFeNet = rbD.FeNet; worst.bioResidualFeNetAbs = rbD.FeNetAbs; worst.bioResidualFeNetDenom = rbD.FeNetDenom; }
    const cErr = D.conservationError(), mine = Math.max(...STANDARD.map(el => rbD[el]));
    for (const [who, bb] of [['密', D], ['疎', S]] as const) { const v = bb.conservationError(); if (!Number.isFinite(v)) fail(`非有限値：Biosphere.conservationError（${who}、刻み ${k}）`); }
    if (Number.isFinite(cErr) && Math.abs(cErr - mine) > 1e-6 * Math.max(mine, 1e-300)) fail(`残差の式が Biosphere.conservationError と合いません（刻み ${k}）`);
    const zD = scan(d), zS = scan(s);
    for (const [who, z] of [['密', zD], ['疎', zS]] as const) for (const m of z.bad) fail(`${m}（${who}、刻み ${k}）`);
    worst.negZeroDense = Math.max(worst.negZeroDense, zD.negZero); worst.negBio = Math.max(worst.negBio, zD.negBio, zS.negBio); worst.nonFinite = Math.max(worst.nonFinite, zD.nonFinite, zS.nonFinite);
    const sm = D.summary(false);
    if (!Number.isFinite(sm.biomass)) fail(`非有限値：全球の生物量（刻み ${k}）`);
    if (D.cap > cap0) seen.grew = D.grows;
    seen.natural = sm.extinctNatural; seen.merges = sm.cap.merges; seen.drops = sm.cap.drops;
    if (sm.born > D.cap) seen.reused = true;
    seen.maxAlive = Math.max(seen.maxAlive, D.alive);
    let deep = 0, sed = 0;
    for (let c = 0; c < D.n; c++) { let a = false, z = false; for (let j = 0; j < D.cap && !(a && z); j++) { if (!a && D.bioAt(1, c, j) > 0) a = true; if (!z && D.bioAt(2, c, j) > 0) z = true; } if (a) deep++; if (z) sed++; }
    seen.maxDeepOccupiedCells = Math.max(seen.maxDeepOccupiedCells, deep); seen.maxSedOccupiedCells = Math.max(seen.maxSedOccupiedCells, sed);
    let hg = 0; for (let i = 0; i < D.regCount; i++) if (D.reg[i * RK + RC.DONOR] > 0) hg++; seen.hgt = hg;
    const cb = cellBio(D); let occ = 0;
    for (let c = 0; c < n; c++) {
      if (cb[c] > 0) { occ++; if (wasEmpty[c]) { seen.cellReoccupied++; wasEmpty[c] = 0; } wasPos[c] = 1; }
      else if (wasPos[c]) { seen.cellEmptied++; wasEmpty[c] = 1; wasPos[c] = 0; }
    }
    const poolZero: Record<string, number> = {};
    POOLS.forEach((p, pi) => {
      let z = 0;
      for (let l = 0; l < 3; l++) {
        const a = D.layers[l][p], P = poolPos[pi][l], E = poolEmpty[pi][l];
        for (let c = 0; c < n; c++) {
          if (a[c] > 0) { if (E[c]) { seen.poolResupplied[p]++; E[c] = 0; } P[c] = 1; }
          else { z++; if (P[c]) { seen.poolEmptied[p]++; E[c] = 1; P[c] = 0; } }
        }
      }
      poolZero[p] = z;
    });
    const glob = sm.biomass;
    if (prevGlobal > 0 && glob < prevGlobal * 0.9) { if (!declining) seen.globalDecline++; declining = true; }
    else if (declining && glob > prevGlobal * 1.1) { seen.globalRegrowth++; declining = false; }
    prevGlobal = glob;
    // 保存→復元の交差（直後と、続けた 3 刻みの各刻み）
    if (restoreAt && k === restoreAt) {
      const ckD = d.checkpoint(), ckS = s.checkpoint();
      const ds = LongRun.restore({ ...structuredClone(ckD), meta: { ...structuredClone(ckD.meta), config: { ...ckD.meta.config, sparse: true } } }, 'verify');
      const sd = LongRun.restore({ ...structuredClone(ckS), meta: { ...structuredClone(ckS.meta), config: { ...ckS.meta.config, sparse: false } } }, 'verify');
      // 読み込み直後は表示用の速さ・適応などの一時の量が 0 なので、同じ保存を元の格納で読み込んだ状態と比べる
      const dd = LongRun.restore(structuredClone(ckD), 'verify'), ss = LongRun.restore(structuredClone(ckS), 'verify');
      const r0 = { at: k, savedPayloadDenseEqSparse: ckHash(ckD) === ckHash(ckS), afterRestore: { denseCkToSparse: stateHash(ds.life.bio) === stateHash(dd.life.bio), sparseCkToDense: stateHash(sd.life.bio) === stateHash(ss.life.bio) }, continued: [] as { step: number; ok: boolean }[], completed: false };
      if (!(r0.savedPayloadDenseEqSparse && r0.afterRestore.denseCkToSparse && r0.afterRestore.sparseCkToDense)) fail(`保存→復元の直後（刻み ${k}）の不一致`);
      crosses.push(r0);
      pend = { ds, sd, until: k + 3, at: k, perStep: r0.continued };
    } else if (pend) {
      pend.ds.step(); pend.sd.step();
      const hd = stateHash(D), cd = ckHash(d.checkpoint());
      const okc = stateHash(pend.ds.life.bio) === hd && stateHash(pend.sd.life.bio) === hd && ckHash(pend.ds.checkpoint()) === cd && ckHash(pend.sd.checkpoint()) === cd
        && amountsHash(pend.ds) === amountsHash(d) && amountsHash(pend.sd) === amountsHash(d);
      pend.perStep.push({ step: k, ok: okc });
      if (!okc) fail(`保存→復元の交差の後（刻み ${k}）の不一致`);
      if (k === pend.until) { (crosses[crosses.length - 1] as { completed: boolean }).completed = true; pend = null; }
    }
    const sec = +((performance.now() - t0) / 1000).toFixed(2);
    rows.push({ step: k, years: k * o.dtYears, compared: ok, alive: D.alive, cap: D.cap, born: sm.born, biomass: glob, occupiedCells: occ, deepOccupiedCells: deep, sedOccupiedCells: sed, poolZeroCells: poolZero, hgt: hg, natural: sm.extinctNatural, merges: sm.cap.merges, drops: sm.cap.drops,
      bioResidualDense: rbD, bioResidualSparse: rbS, engResidualDense: reD, engResidualSparse: reS, negZeroDense: zD.negZero, negBio: Math.max(zD.negBio, zS.negBio), sec });
    o.log?.(`${o.label} ${k} ok=${ok} alive=${D.alive} cap=${D.cap} bio=${glob.toExponential(2)} resB=${worst.bioResidual.toExponential(1)} resE=${worst.engResidual.toExponential(1)} -0=${zD.negZero} fail=${failures.length} ${sec}s`);
    if (mismatch) break;
  }
  if (rows.length === 0 && !truncated) fail('空の実行（比べた刻みが無い）');
  if (compared === 0 && !truncated) fail('比べた刻みが 0');
  if (restoreAt > 0) {
    const c = crosses[0] as { completed?: boolean } | undefined;
    if (!c) fail(`保存→復元の比較が未完了（刻み ${restoreAt} に届かなかった）`);
    else if (!c.completed) fail(`保存→復元の比較が未完了（続けた 3 刻みの比較の途中で終わった）`);
  }
  return { label: o.label, config: cfg, steps: o.steps, every, restoreAt, ranSteps: rows.length, compared, ok: failures.length === 0, failures, mismatch, truncated, stop, crosses, seen, worst, totalSec: +((performance.now() - T0) / 1000).toFixed(1), rows };
}
export type CompareResult = ReturnType<typeof compareRun>;
