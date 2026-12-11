/**
 * 確率的な現象（分かれる・水平伝播で広がる）の起きる割合を、2つの版の計算で比べる（Phase 2-12A S12.2、チャッピーの再レビュー項目4）。
 * 使い方：npx vite-node scripts/compare-evolution-rates.mts -- <比べる版の src の場所（例：別の作業ツリーの src）> [種の数]
 * 事前に決めた基準（結果を見る前に docs/LIFE_ENGINE.md に記録）：
 *   - 種は校正・テストのどれとも別の cmp-0〜cmp-(N−1)（既定 N = 128）。両方の版で同じ種を使う
 *   - 割合の差（いまの版 − 比べる版）の 90% 信頼区間（Newcombe のハイブリッド・スコア法）が ±0.15 に入れば「同等」（TOST、有意水準 5%）。
 *     入らなければ「同等とは言えない」と報告する（差がある、とも言えない場合を含む）
 * テストの tests/phase212a-evolution.test.ts と同じ条件の試行（小さな人工の環境）。
 */
import path from 'node:path';

const otherSrc = path.resolve(process.argv[2] ?? '');
const N = Number(process.argv[3] ?? 128);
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
  const { Biosphere, LMAX, NT, T } = m.bio, { seed, family, run } = helpers(m);
  const e = makeEnv(m, 2, { h2: 0.1, par: 150, connected: true }); e.T.fill(298); e.seed = sd; const b = new Biosphere(2, e.area);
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
  const { Biosphere, LMAX, BIO_PARAMS } = m.bio, { G, GI } = m.gen, { seed, family, run } = helpers(m);
  const mutBase = m.bio.mutBase ?? ((k: number) => k);
  const P0 = BIO_PARAMS.P_HGT; BIO_PARAMS.P_HGT = 0.5;
  try {
    const e = makeEnv(m, 2, { h2: 0.1, par: 150, connected: true }); e.seed = sd; e.prodN.fill(1e-5); e.T[0] = 328; e.T[1] = 293;
    const b = new Biosphere(2, e.area);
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
/** 2つの割合の差 p1 − p2 の信頼区間（Newcombe 1998 の方法 10：ハイブリッド・スコア） */
function newcombe(k1: number, n1: number, k2: number, n2: number, z: number) {
  const p1 = k1 / n1, p2 = k2 / n2, [l1, u1] = wilson(k1, n1, z), [l2, u2] = wilson(k2, n2, z), d = p1 - p2;
  return [d - Math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2), d + Math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2)];
}

const cur = await load(here), old = await load(otherSrc);
const seeds = Array.from({ length: N }, (_, i) => `cmp-${i}`);
const MARGIN = 0.15, Z90 = 1.645;
for (const [name, fn] of [['分かれる', divTrial], ['水平伝播で広がる', hgtTrial]] as const) {
  const t0 = Date.now();
  const kc = seeds.filter(s => fn(cur, s)).length, ko = seeds.filter(s => fn(old, s)).length;
  const [lo, hi] = newcombe(kc, N, ko, N, Z90);
  const eq = lo > -MARGIN && hi < MARGIN;
  console.log(`${name}：いまの版 ${kc}/${N}（${(kc / N).toFixed(3)}）・比べる版 ${ko}/${N}（${(ko / N).toFixed(3)}）・差 ${((kc - ko) / N).toFixed(3)}・90%区間 [${lo.toFixed(3)}, ${hi.toFixed(3)}]・`
    + `${eq ? `同等（±${MARGIN} の中）` : `同等とは言えない（±${MARGIN} を越える）`}・${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
}
