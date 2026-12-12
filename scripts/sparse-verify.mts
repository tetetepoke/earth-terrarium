/**
 * Phase 2-12A S12.10：疎な格納 (B) と密な格納の追加の厳密比較（チャッピーの S12.8 レビュー項目2・S12.9 レビュー項目3）。
 *
 * 同じ設定の密な格納・疎な格納の 2 つの計算を同じプロセスで同じ刻みに進め、比べる刻み（毎刻み、または --every k の共通時点）で
 * 格納によらない形の全部の状態（全層のセル×系統の量・表示用の速さ・適応、形質・部品・記録・台帳・乱数・在庫・速さ・
 * 生命エンジンの分子・環境の保存のペイロード）を SHA-256 で比べる（浮動小数点はバイトで比べるので −0 と +0・NaN の違いも区別する）。
 * 保存の比較は checkpoint の meta.hash・steps・simTime・rng と fields・life のバイト（config・savedAt などは除く）＝「保存ペイロードの一致」。
 *
 * 記録すること（刻みごと、密・疎の両方）：
 * - 生物圏の台帳の元素の残差 |在庫 − (入 − 出)| / 入（C・H・N・O・P・S）と鉄の残差、生命エンジンの台帳の残差（C・H・N・O・P・S）
 *   （既存の許容基準：相対 1e-9。tests/biosphere.test.ts など）
 * - 密な格納の −0 の数（全層の量・速さ・適応）・負の値の数（量）、疎な格納の負の項目の数
 * - 見た場面：容量の拡張・自然の絶滅・枠の再利用・深層／堆積物への移動・水平伝播・まとめ・容量による除去・
 *   資源の枯渇と再増殖（セルの量が 0 になった後にまた正になった回数、全球の量の減少→増加）
 * - 途中（--restoreAt k）で保存→復元の交差（密の保存から疎で、疎の保存から密で）を作り、続けた計算を本体と比べる
 * 参照計算が上限で止まったら（ReferenceStop）、そこで打ち切りとして記録する（科学的な結果ではない）。
 *
 * 使い方：npx vite-node scripts/sparse-verify.mts <label> <seed> <ref|fixed> <steps> [N=16] [dtYears=250000] [--every k] [--restoreAt k] > docs/data/sparse-verify-<label>.json
 */
import { createHash } from 'node:crypto';
import { Biosphere, RK, RC } from '../src/life/biosphere';
import { LongRun, ReferenceStop, type Checkpoint, type RunConfig } from '../src/runner/long-run';

const argv = process.argv.slice(2);
const opt = (k: string, d: number) => { const i = argv.indexOf(k); if (i < 0) return d; const v = +argv[i + 1]; argv.splice(i, 2); return v; };
const every = opt('--every', 1), restoreAt = opt('--restoreAt', 0);
const [label = 'x', seed = 'sv-e', kind = 'ref', stepsS = '20', NS = '16', dtS = '250000'] = argv;
const steps = +stepsS, N = +NS, dtYears = +dtS, reference = kind === 'ref';

const H = () => createHash('sha256');
const upd = (h: ReturnType<typeof H>, a: ArrayBufferView) => h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
/** 格納によらない形の全部の状態のハッシュ（密は配列、疎は行を密な形に直す） */
function stateHash(b: Biosphere) {
  const h = H();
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
    if (L.amt) upd(h, L.amt);
  }
  for (const a of [b.slot, b.mode, b.traits, b.gcp, b.gq, b.lastCause, b.buriedC, b.events, b.hist, b.reg.subarray(0, b.regCount * RK), b.ledger, b.inventory(), b.modeBio, b.pending.bury, b.pending.crust]) upd(h, a);
  h.update(JSON.stringify([b.cap, b.rngState(), b.rates, { ...b.pending, bury: 0, crust: 0 }]));
  return h.digest('hex');
}
function ckHash(ck: Checkpoint) {
  const h = H();
  h.update(JSON.stringify([ck.meta.hash, ck.meta.steps, ck.meta.simTime, ck.meta.rng]));
  for (const part of [ck.fields, ck.life]) for (const k of Object.keys(part).sort()) { h.update(k); h.update(part[k].data); }
  return h.digest('hex');
}
type Bx = Biosphere & { ledger: Float64Array };
const LGX = { ENV_TAKE: 0, ENV_GIVE: 6, CHEM_TAKE: 12, CHEM_GIVE: 18 };
/** 生物圏の台帳の元素ごとの残差（相対）。Biosphere.conservationError と同じ式を元素ごとに */
function bioResidual(b: Biosphere) {
  const I = b.inventory(), L = (b as Bx).ledger, out: Record<string, number> = {};
  ['C', 'H', 'N', 'O', 'P', 'S'].forEach((el, e) => {
    const flow = L[LGX.ENV_TAKE + e] - L[LGX.ENV_GIVE + e] + L[LGX.CHEM_TAKE + e] - L[LGX.CHEM_GIVE + e];
    const scale = Math.max(1e-30, L[LGX.ENV_TAKE + e] + L[LGX.CHEM_TAKE + e]);
    out[el] = Math.abs(I[e] - flow) / scale;
  });
  // 鉄：Biosphere.conservationError と同じく、取り込んだ累計（FE_TAKE）で割る（既存の許容基準の量）。
  // 参考に、より厳しい「|在庫 − 正味の流れ| / max(|正味の流れ|, 在庫)」も FeNet として記録する（取り込みと放出がほぼ打ち消すと大きくなる）
  const fe = b.feBalance(), take = L[55];
  out.Fe = take > 0 ? Math.abs(fe.inventory - fe.flow) / Math.max(1e-30, take) : 0;
  out.FeNet = fe.flow > 0 || fe.inventory > 0 ? Math.abs(fe.inventory - fe.flow) / Math.max(1e-30, Math.abs(fe.flow), fe.inventory) : 0;
  return out;
}
type Eng = { amounts: Float64Array; ledger: Float64Array; area: Float64Array; n: number; conservationError(): number };
function engResidual(r: LongRun) { return (r.life as unknown as Eng).conservationError(); }
function zeros(b: Biosphere) {
  let negZero = 0, neg = 0, spNeg = 0;
  if (b.sp) { for (let l = 0; l < 3; l++) for (const S of [b.sB[l], b.sG[l], b.sF[l]]) for (let c = 0; c < b.n; c++) { const vl = S.val[c]; for (let q = 0; q < S.len[c]; q++) if (vl[q] < 0 && S === b.sB[l]) spNeg++; } }
  else for (const L of b.layers) { for (const a of [L.bio, L.growth, L.fit]) for (let i = 0; i < a.length; i++) { const v = a[i]; if (v === 0 && 1 / v < 0) negZero++; } for (let i = 0; i < L.bio.length; i++) if (L.bio[i] < 0) neg++; }
  return { negZero, neg, spNeg };
}
/** セルの量（全層・全系統）。疎・密どちらでも同じ値（比較済み） */
function cellBio(b: Biosphere) {
  const out = new Float64Array(b.n);
  for (let l = 0; l < 3; l++) for (let c = 0; c < b.n; c++) {
    if (b.sp) { const S = b.sB[l]; for (let q = 0; q < S.len[c]; q++) out[c] += S.val[c][q]; }
    else for (let j = 0; j < b.cap; j++) out[c] += b.layers[l].bio[c * b.cap + j];
  }
  return out;
}

const cfg: RunConfig = { preset: 'prebiotic', seed, dtYears, N, lambda: 1e-14, ...(reference ? { reference: true } : {}) };
const d = LongRun.create(cfg, 'verify'), s = LongRun.create({ ...cfg, sparse: true }, 'verify');
const rows: Record<string, unknown>[] = [];
const seen = { grew: 0, natural: 0, reused: false, deepCells: 0, sedCells: 0, hgt: 0, merges: 0, drops: 0, maxAlive: 0, depleted: 0, regrown: 0, globalDecline: 0, globalRegrowth: 0 };
let worstFeNet = 0; const b2n = (x: number) => x;
let mismatch: string | null = null, stopped: string | null = null, compared = 0, worstBio = 0, worstEng = 0, negZeroMax = 0, negMax = 0, spNegMax = 0;
const cap0 = d.life.bio.cap;
let prevCell: Float64Array | null = null; const wasPos = new Uint8Array(d.life.bio.n), wasDepleted = new Uint8Array(d.life.bio.n);
let prevGlobal = 0, declining = false;
const crosses: Record<string, unknown>[] = [];
let pend: { ds: LongRun; sd: LongRun; until: number; at: number } | null = null;
const T0 = performance.now();
for (let k = 1; k <= steps; k++) {
  const t0 = performance.now();
  let ed: unknown = null, es: unknown = null;
  try { d.step(); } catch (e) { ed = e; }
  try { s.step(); } catch (e) { es = e; }
  if (ed || es) {
    const a = ed instanceof ReferenceStop ? ed : null, b = es instanceof ReferenceStop ? es : null;
    if (!a || !b) throw ed ?? es;
    const same = a.step === b.step && a.cause.what === b.cause.what && ckHash(a.checkpoint) === ckHash(b.checkpoint);
    stopped = `${a.cause.what}（${k} 刻み目、上限 ${a.cause.limit}）。密・疎が同じ刻み・同じ種類で止まり、直前のチェックポイントの保存ペイロードが${same ? '一致' : '不一致'}`;
    if (!same) mismatch = `停止の不一致（刻み ${k}）`;
    break;
  }
  const D = d.life.bio, S = s.life.bio;
  const cmp = k % every === 0 || k <= 3 || (restoreAt && Math.abs(k - restoreAt) <= 3);
  let ok: boolean | null = null;
  if (cmp) {
    const hs = stateHash(S), hd = stateHash(D);
    const ha = createHash('sha256').update(new Uint8Array(s.life.amounts.buffer)).digest('hex'), hb = createHash('sha256').update(new Uint8Array(d.life.amounts.buffer)).digest('hex');
    const cs = ckHash(s.checkpoint()), cd = ckHash(d.checkpoint());
    ok = hs === hd && ha === hb && cs === cd;
    compared++;
    if (!ok && !mismatch) mismatch = `刻み ${k}：状態 ${hs === hd}・分子 ${ha === hb}・保存 ${cs === cd}`;
  }
  const rbD = bioResidual(D), rbS = bioResidual(S), reD = engResidual(d), reS = engResidual(s);
  const std = (r: Record<string, number>) => Object.entries(r).filter(([k]) => k !== 'FeNet').map(([, v]) => v);
  const wb = Math.max(...std(rbD), ...std(rbS)); worstFeNet = Math.max(worstFeNet, rbD.FeNet, rbS.FeNet);
  if (Math.abs(b2n(D.conservationError()) - Math.max(...std(rbD))) > 1e-6 * Math.max(...std(rbD))) throw new Error('残差の式が Biosphere.conservationError と合いません'); worstBio = Math.max(worstBio, wb); worstEng = Math.max(worstEng, reD, reS);
  const zD = zeros(D), zS = zeros(S); negZeroMax = Math.max(negZeroMax, zD.negZero); negMax = Math.max(negMax, zD.neg); spNegMax = Math.max(spNegMax, zS.spNeg);
  const sm = D.summary(false);
  if (D.cap > cap0) seen.grew = D.grows;
  seen.natural = sm.extinctNatural; seen.merges = sm.cap.merges; seen.drops = sm.cap.drops;
  if (sm.born > D.cap) seen.reused = true;
  seen.maxAlive = Math.max(seen.maxAlive, D.alive);
  let deep = 0, sed = 0;
  for (let c = 0; c < D.n; c++) { let a = false, z = false; for (let j = 0; j < D.cap && !(a && z); j++) { if (!a && D.bioAt(1, c, j) > 0) a = true; if (!z && D.bioAt(2, c, j) > 0) z = true; } if (a) deep++; if (z) sed++; }
  seen.deepCells = Math.max(seen.deepCells, deep); seen.sedCells = Math.max(seen.sedCells, sed);
  let hg = 0; for (let i = 0; i < D.regCount; i++) if (D.reg[i * RK + RC.DONOR] > 0) hg++; seen.hgt = hg;
  const cb = cellBio(D); let occ = 0;
  for (let c = 0; c < D.n; c++) {
    if (cb[c] > 0) { occ++; if (wasDepleted[c]) { seen.regrown++; wasDepleted[c] = 0; } wasPos[c] = 1; }
    else if (wasPos[c]) { seen.depleted++; wasDepleted[c] = 1; wasPos[c] = 0; }
  }
  const glob = sm.biomass;
  if (prevGlobal > 0 && glob < prevGlobal * 0.9) { if (!declining) seen.globalDecline++; declining = true; }
  else if (declining && glob > prevGlobal * 1.1) { seen.globalRegrowth++; declining = false; }
  prevGlobal = glob; prevCell = cb;
  // 保存→復元の交差
  if (restoreAt && k === restoreAt) {
    const ckD = d.checkpoint(), ckS = s.checkpoint();
    const ds = LongRun.restore({ ...structuredClone(ckD), meta: { ...structuredClone(ckD.meta), config: { ...ckD.meta.config, sparse: true } } }, 'verify');
    const sd = LongRun.restore({ ...structuredClone(ckS), meta: { ...structuredClone(ckS.meta), config: { ...ckS.meta.config, sparse: false } } }, 'verify');
    // 読み込み直後は表示用の速さ・適応などの一時の量が 0 なので、同じ保存を元の格納で読み込んだ状態と比べる
    const dd = LongRun.restore(structuredClone(ckD), 'verify'), ss = LongRun.restore(structuredClone(ckS), 'verify');
    const r0 = { at: k, savedPayloadDenseEqSparse: ckHash(ckD) === ckHash(ckS), afterRestore: { denseCkToSparse: stateHash(ds.life.bio) === stateHash(dd.life.bio), sparseCkToDense: stateHash(sd.life.bio) === stateHash(ss.life.bio) } };
    if (!(r0.savedPayloadDenseEqSparse && r0.afterRestore.denseCkToSparse && r0.afterRestore.sparseCkToDense) && !mismatch) mismatch = `保存→復元の直後（刻み ${k}）の不一致`;
    crosses.push(r0);
    pend = { ds, sd, until: k + 3, at: k };
  } else if (pend) {
    pend.ds.step(); pend.sd.step();
    if (k === pend.until) {
      const hd = stateHash(D);
      const okc = stateHash(pend.ds.life.bio) === hd && stateHash(pend.sd.life.bio) === hd && ckHash(pend.ds.checkpoint()) === ckHash(d.checkpoint()) && ckHash(pend.sd.checkpoint()) === ckHash(d.checkpoint());
      (crosses[crosses.length - 1] as Record<string, unknown>).continued3 = okc;
      if (!okc && !mismatch) mismatch = `保存→復元の交差の後（刻み ${k}）の不一致`;
      pend = null;
    }
  }
  const row = { step: k, years: k * dtYears, compared: ok, alive: D.alive, cap: D.cap, born: sm.born, biomass: glob, occupiedCells: occ, deepCells: deep, sedCells: sed, hgt: hg, natural: sm.extinctNatural, merges: sm.cap.merges, drops: sm.cap.drops,
    bioResidualDense: rbD, bioResidualSparse: rbS, engResidualDense: reD, engResidualSparse: reS, negZeroDense: zD.negZero, negDense: zD.neg, negSparse: zS.spNeg, sec: +((performance.now() - t0) / 1000).toFixed(2) };
  rows.push(row);
  process.stderr.write(`${label} ${k} ok=${ok} alive=${D.alive} cap=${D.cap} bio=${glob.toExponential(2)} resB=${wb.toExponential(1)} resE=${Math.max(reD, reS).toExponential(1)} -0=${zD.negZero} ${row.sec}s\n`);
  if (mismatch) break;
}
void prevCell;
const out = { label, config: { ...cfg }, steps, every, restoreAt, ranSteps: rows.length, compared, mismatch, stopped, crosses, seen, worst: { bioResidual: worstBio, bioResidualFeNet: worstFeNet, engResidual: worstEng, tolerance: 1e-9, negZeroDense: negZeroMax, negDense: negMax, negSparse: spNegMax }, totalSec: +((performance.now() - T0) / 1000).toFixed(1), rows };
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
