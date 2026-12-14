/**
 * 確率的な現象（分かれる・水平伝播で広がる）の起きる割合を、2つの版の計算で比べる（Phase 2-12A S12.2、チャッピーの再レビュー項目4）。
 * 使い方：npx vite-node scripts/compare-evolution-rates.mts -- <比べる版の src の場所（例：別の作業ツリーの src）> [種の数]
 * 事前に決めた基準（結果を見る前に docs/LIFE_ENGINE.md に記録）：
 *   - 種は校正・テストのどれとも別の cmp-0〜cmp-(N−1)（既定 N = 128）。両方の版で同じ種を使う
 *   - 両方の版で同じ種を使うので、結果は種ごとの組（対応あり）。S12.3（チャッピーの S12.2 再レビュー項目3）：以前は独立 2 標本用の
 *     Newcombe の方法 10 を使っていたが、対応のある組には適切でない。種ごとの組の結果を保存し、割合の差（いまの版 − 比べる版）の 90% 信頼区間を
 *     (1) 種の組を単位にしたブートストラップ（10000 回・百分位法・乱数の種は固定）と (2) 対応のある割合の差の Newcombe (1998, Stat Med 17:2635) の方法 10
 *     で出す。主な判定は (1)。区間が ±0.15 に入れば「同等」（TOST、有意水準 5%）。入らなければ「同等とは言えない」と報告する
 *   - ±0.15 は仮の許容差で、科学的な同等性一般を保証しない（この試行の条件で、起きる割合が大きく変わっていないことの確認）
 * 使い方の 4 番目の引数に JSON の場所を渡すと、種ごとの組の結果を保存する
 * テストの tests/phase212a-evolution.test.ts と同じ条件の試行（小さな人工の環境）。
 */
import path from 'node:path';

const otherSrc = path.resolve(process.argv[2] ?? '');
const N = Number(process.argv[3] ?? 128);
const outJson = process.argv[4];
const here = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../src');

type Mods = { bio: Record<string, any>; gen: Record<string, any>; sp: Record<string, any> };
async function load(src: string): Promise<Mods> {
  return {
    bio: await import(/* @vite-ignore */ path.join(src, 'life/biosphere.ts')),
    gen: await import(/* @vite-ignore */ path.join(src, 'life/genome.ts')),
    sp: await import(/* @vite-ignore */ path.join(src, 'life/species.ts'))
  };
}

function makeEnv(m: Mods, n: number, o: { h2?: number; par?: number; connected?: boolean } = {}) {
  const { S_COUNT, SP } = m.sp;
  const neighbors = new Int32Array(n * 4).fill(-1);
  if (o.connected) for (let c = 0; c < n; c++) { if (c > 0) neighbors[c * 4] = c - 1; if (c < n - 1) neighbors[c * 4 + 1] = c + 1; }
  const f = (v: number) => new Float32Array(n).fill(v);
  const amounts = new Float64Array(n * S_COUNT);
  for (let c = 0; c < n; c++) { amounts[c * S_COUNT + SP.aa] = 0.05; amounts[c * S_COUNT + SP.nh3] = 0.05; amounts[c * S_COUNT + SP.h2s] = 0.05; }
  return {
    n, area: new Float64Array(n).fill(1e10), neighbors, center: new Float64Array(n * 3).map((_, i) => i % 3 === 2 ? 1 : 0),
    T: f(293), pH: f(7), salinity: f(1), kind: new Uint8Array(n).fill(2), depth: f(50), soil: f(100), uv: f(0), mineral: f(0.5), phosphate: f(1e-6),
    current: null, riverEnd: new Int32Array(n).fill(-1), amounts,
    prodOrgC: new Float64Array(n), prodN: new Float64Array(n), prodS: new Float64Array(n),
    h2Supply: new Float64Array(n).fill(o.h2 ?? 0), h2Conc: new Float64Array(n).fill(o.h2 ? 1e-6 : 0), h2Cap: (o.h2 ?? 0) * 1e10 * n, atmH2: 1e20,
    par: f(o.par ?? 0), so4Prod: new Float64Array(n), feProd: new Float64Array(n),
    gas: { o2: 0, co2: 0.1, ch4: 1e-5 }, atmO2: 0, seed: 'x',
    chemTake: () => {}, chemGive: () => {}
  } as any;
}

function helpers(m: Mods) {
  const { NT, T } = m.bio;
  const seed = (b: any, e: any, mode: number, traits: Record<string, number>, cell = 0) => {
    const j = b.found(cell, 0, 2, mode, true, e);
    for (const [k, v] of Object.entries(traits)) b.traits[j * NT + T[k]] = v;
    b.syncGenomeFromTraits(j);
    return { j, id: b.idOf(j) };
  };
  const family = (b: any, rootId: number) => {
    const tree = b.tree(), byId = new Map(tree.map((r: any) => [r.id, r]));
    const isDesc = (id: number) => { let cur = id, g = 0; while (cur > 0 && g++ < 5000) { if (cur === rootId) return true; cur = (byId.get(cur) as any)?.parent ?? 0; } return false; };
    return new Set<number>(tree.filter((r: any) => isDesc(r.id)).map((r: any) => r.id));
  };
  const run = (b: any, e: any, n: number, dt = 1000, t0 = 0) => { for (let i = 0; i < n; i++) b.step(dt, t0 + i * dt, e); return t0 + n * dt; };
  return { seed, family, run };
}

function divTrial(m: Mods, sd: string) {
  const { Biosphere, NT, T } = m.bio, { seed, family, run } = helpers(m);
  const e = makeEnv(m, 2, { h2: 0.1, par: 150, connected: true }); e.T.fill(298); e.seed = sd; const b = new Biosphere(2, e.area); const LMAX: number = b.cap ?? m.bio.LMAX;
  const F = seed(b, e, 3, { heat: 0.3, cold: 0.15 });
  run(b, e, 20);
  e.neighbors.fill(-1);
  let t = 20000;
  for (let k = 1; k <= 100; k++) { e.T[0] = 298 + 45 * k / 100; e.T[1] = 298 - 10 * k / 100; t = run(b, e, 10, 1000, t); }
  run(b, e, 500, 1000, t);
  const heatAt = (c: number) => { let s = 0, w = 0; for (let j = 0; j < LMAX; j++) { if (b.slot[j] < 0) continue; const v = b.bio[c * LMAX + j]; s += v * b.traits[j * NT + T.heat]; w += v; } return s / Math.max(1e-300, w); };
  const top = (c: number) => { let jb = -1, vb = 0; for (let j = 0; j < LMAX; j++) if (b.slot[j] >= 0 && b.bio[c * LMAX + j] > vb) { vb = b.bio[c * LMAX + j]; jb = j; } return jb < 0 ? 0 : b.idOf(jb); };
  const fam = family(b, F.id), t0 = top(0), t1 = top(1);
  return heatAt(0) > 0.4 && heatAt(0) > heatAt(1) && t0 > 0 && t1 > 0 && fam.has(t0) && fam.has(t1) && t0 !== t1 && fam.has(b.commonAncestor([t0, t1]));
}

function hgtTrial(m: Mods, sd: string) {
  const { Biosphere, BIO_PARAMS } = m.bio, { G, GI } = m.gen, { seed, family, run } = helpers(m);
  const mutBase = m.bio.mutBase ?? ((k: number) => k);
  const P0 = BIO_PARAMS.P_HGT; BIO_PARAMS.P_HGT = 0.5;
  try {
    const e = makeEnv(m, 2, { h2: 0.1, par: 150, connected: true }); e.seed = sd; e.prodN.fill(1e-5); e.T[0] = 328; e.T[1] = 293;
    const b = new Biosphere(2, e.area); const LMAX: number = b.cap ?? m.bio.LMAX;
    const D = seed(b, e, 1, { heat: 0.8 }, 0), R = seed(b, e, 3, { heat: 0 }, 1);
    run(b, e, 1500);
    const tree = b.tree(), byId = new Map(tree.map((r: any) => [r.id, r])), fr = family(b, R.id), fd = family(b, D.id);
    const got = tree.filter((r: any) => fr.has(r.id) && mutBase(r.kind ?? 0) === -5 && byId.has(r.parent) && (r.genes?.[GI.hsp] ?? 0) > 0 && ((byId.get(r.parent) as any).genes?.[GI.hsp] ?? 0) === 0);
    let withH = 0, withoutH = 0;
    for (let j = 0; j < LMAX; j++) { if (b.slot[j] < 0 || !fr.has(b.idOf(j))) continue; const v = b.bio[j]; if (b.gcp[j * G + GI.hsp] > 0) withH += v; else withoutH += v; }
    return got.some((r: any) => fd.has(r.donor ?? 0)) && withH > withoutH && withH > 0;
  } finally { BIO_PARAMS.P_HGT = P0; }
}

/** Wilson のスコア区間（両側、z） */
function wilson(k: number, n: number, z: number) { const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d; return [c - h, c + h]; }
/**
 * 対応のある 2 つの割合の差 p1 − p2 の信頼区間（Newcombe 1998, Stat Med 17:2635 の方法 10）。
 * a：両方で起きた、b：いまの版だけ、c：比べる版だけ、d：どちらも起きない（種の組の数）
 */
function newcombePaired(a: number, b: number, c: number, d: number, z: number) {
  const n = a + b + c + d, p1 = (a + b) / n, p2 = (a + c) / n, D = p1 - p2;
  const [l1, u1] = wilson(a + b, n, z), [l2, u2] = wilson(a + c, n, z);
  // 相関の補正 φ（周辺の積が 0 のときは 0）
  const den = (a + b) * (c + d) * (a + c) * (b + d);
  let phi = den > 0 ? (a * d - b * c) / Math.sqrt(den) : 0;
  if (a * d - b * c > 0) phi = Math.max(0, a * d - b * c - n / 2) / Math.sqrt(den || 1);
  const dl = Math.sqrt(Math.max(0, (p1 - l1) ** 2 - 2 * phi * (p1 - l1) * (u2 - p2) + (u2 - p2) ** 2));
  const du = Math.sqrt(Math.max(0, (u1 - p1) ** 2 - 2 * phi * (u1 - p1) * (p2 - l2) + (p2 - l2) ** 2));
  return [D - dl, D + du];
}
/** 種の組を単位にしたブートストラップの百分位区間（決まった乱数：mulberry32） */
function pairedBootstrap(x: boolean[], y: boolean[], reps: number, alpha: number) {
  let st = 0x9e3779b9; const rnd = () => { st = (st + 0x6d2b79f5) | 0; let t = Math.imul(st ^ (st >>> 15), 1 | st); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const n = x.length, ds: number[] = [];
  for (let r = 0; r < reps; r++) { let s = 0; for (let i = 0; i < n; i++) { const k = Math.floor(rnd() * n); s += (x[k] ? 1 : 0) - (y[k] ? 1 : 0); } ds.push(s / n); }
  ds.sort((p, q) => p - q);
  return [ds[Math.floor(alpha / 2 * reps)], ds[Math.ceil((1 - alpha / 2) * reps) - 1]];
}

const cur = await load(here), old = await load(otherSrc);
const seeds = Array.from({ length: N }, (_, i) => `cmp-${i}`);
const MARGIN = 0.15, Z90 = 1.645;
const saved: Record<string, { seed: string; current: boolean; other: boolean }[]> = {};
for (const [name, fn] of [['分かれる', divTrial], ['水平伝播で広がる', hgtTrial]] as const) {
  const t0 = Date.now();
  const xc = seeds.map(s => fn(cur, s)), xo = seeds.map(s => fn(old, s));
  saved[name] = seeds.map((s, i) => ({ seed: s, current: xc[i], other: xo[i] }));
  let a = 0, b = 0, c = 0, d = 0; for (let i = 0; i < N; i++) { if (xc[i] && xo[i]) a++; else if (xc[i]) b++; else if (xo[i]) c++; else d++; }
  const kc = a + b, ko = a + c;
  const [lo, hi] = pairedBootstrap(xc, xo, 10000, 0.10), [nl, nh] = newcombePaired(a, b, c, d, Z90);
  const eq = lo > -MARGIN && hi < MARGIN;
  console.log(`${name}：いまの版 ${kc}/${N}（${(kc / N).toFixed(3)}）・比べる版 ${ko}/${N}（${(ko / N).toFixed(3)}）・差 ${((kc - ko) / N).toFixed(3)}・`
    + `組の内訳 両方 ${a}／いまの版だけ ${b}／比べる版だけ ${c}／どちらも無し ${d}・90%区間（組のブートストラップ）[${lo.toFixed(3)}, ${hi.toFixed(3)}]・`
    + `（対応ありの Newcombe 法10）[${nl.toFixed(3)}, ${nh.toFixed(3)}]・${eq ? `同等（±${MARGIN} の中）` : `同等とは言えない（±${MARGIN} を越える）`}・${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
}
if (outJson) { const { writeFileSync } = await import('node:fs'); writeFileSync(outJson, JSON.stringify({ N, margin: MARGIN, other: otherSrc, pairs: saved }, null, 1)); }
