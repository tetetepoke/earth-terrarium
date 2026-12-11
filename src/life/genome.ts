/**
 * 遺伝の部品（Phase 2-12A）：系統の遺伝情報を、機能の部品（遺伝子のまとまり）ごとの「コピー数」（0〜4）と「質」（0〜1）で表す。
 * 形質（表現型）は部品から計算する。1つの遺伝子ではなく働きの単位で、実在する機能を簡略化したもの（docs/PHASE_2_12_DESIGN.md §2）。
 *
 * - 量の効果：コピー数 1 で 1、2 で 1.5、3 で 1.75、4 で 1.875（重複で効きが増えるが頭打ち。簡略化）。形質は 1 で切る
 * - 構造のコスト：コピーの総数に比例して維持のエネルギーが増え、複製が遅くなる（遺伝子のエネルギーのコスト：Lynch & Marinov 2015, PNAS 112:15690。係数は仮定）
 * - 経路の部品（代謝）：2-12A では、いまの代謝の型（主な型は1つ）と対応させる。水平伝播などで得た別の経路の部品は「潜在」（2-12B で使う）
 */
/** 形質の番号（biosphere.ts の T・NT と同じ。循環の import を避けて写す。一致はテストで確かめる） */
export const NT_G = 15;
const T = { rate: 0, fid: 1, heat: 2, cold: 3, acid: 4, alk: 5, salt: 6, uv: 7, eff: 8, upt: 9, dur: 10, mem: 11, nfix: 12, ox: 13, o2tol: 14 } as const;
export const T_G = T;
const NT = NT_G;

export interface GeneDef { key: string; ja: string; kind: 'core' | 'struct' | 'stress' | 'meta' | 'path'; trait: number; status: string }
/** trait：対応する形質の番号（−1 = 形質に直接は対応しない） */
export const GENES: GeneDef[] = [
  { key: 'div', ja: '細胞分裂（FtsZ 型）', kind: 'core', trait: -1, status: '実在（ほぼすべての細菌・古細菌）。無いと増えられない' },
  { key: 'pol', ja: '複製の装置（DNA ポリメラーゼ）', kind: 'core', trait: T.fid, status: '実在。質が複製の精度' },
  { key: 'trl', ja: 'たんぱく質合成（リボソーム・翻訳）', kind: 'core', trait: T.rate, status: '実在。リボソームの量と増殖の速さの比例（Scott et al. 2010）' },
  { key: 'atp', ja: 'エネルギーの変換（ATP 合成酵素）', kind: 'core', trait: T.eff, status: '実在' },
  { key: 'memb', ja: '細胞膜（脂質の合成）', kind: 'struct', trait: T.mem, status: '実在。原始の膜の起源は仮説' },
  { key: 'trans', ja: '物質の輸送（輸送体）', kind: 'struct', trait: T.upt, status: '実在' },
  { key: 'repair', ja: '修復（DNA の修復・細胞壁）', kind: 'struct', trait: T.dur, status: '実在' },
  { key: 'mot', ja: '運動（べん毛など）', kind: 'struct', trait: -1, status: '実在。2-12A では隣の場所への広がりの速さに効かせる（仮定）' },
  { key: 'hsp', ja: '熱ショックたんぱく質', kind: 'stress', trait: T.heat, status: '実在' },
  { key: 'csp', ja: '低温ショックたんぱく質', kind: 'stress', trait: T.cold, status: '実在' },
  { key: 'acid', ja: '酸への耐性（プロトンの汲み出しなど）', kind: 'stress', trait: T.acid, status: '実在' },
  { key: 'alk', ja: 'アルカリへの耐性（Na⁺/H⁺ 交換輸送体など）', kind: 'stress', trait: T.alk, status: '実在' },
  { key: 'osmo', ja: '浸透圧への耐性（適合溶質）', kind: 'stress', trait: T.salt, status: '実在' },
  { key: 'uvr', ja: '紫外線への耐性（光回復酵素・色素）', kind: 'stress', trait: T.uv, status: '実在' },
  { key: 'ros', ja: '活性酸素の防御（SOD・カタラーゼ）', kind: 'stress', trait: T.o2tol, status: '実在' },
  { key: 'nif', ja: '窒素固定（ニトロゲナーゼ）', kind: 'meta', trait: T.nfix, status: '実在。水平伝播で広がった例が多い（Raymond et al. 2004）' },
  { key: 'woc', ja: '水の酸化（Mn₄CaO₅ クラスター・光化学系 II）', kind: 'meta', trait: T.ox, status: '実在。2-12A では連続の形質 ox のまま（光合成の系統でだけ効く）。2-12B で部品の組み合わせに' },
  { key: 'p_ferm', ja: '経路：発酵', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_wl', ja: '経路：ウッド・リュングダール（酢酸生成）', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_mcr', ja: '経路：メタン生成（メチル補酵素 M 還元酵素）', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_rc2', ja: '経路：光合成の反応中心 Type II', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_dsr', ja: '経路：異化型硫酸還元', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_fer', ja: '経路：鉄還元', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_cox', ja: '経路：好気呼吸（末端酸化酵素）', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_amo', ja: '経路：硝化（アンモニア酸化）', kind: 'path', trait: -1, status: '実在の経路を簡略化' },
  { key: 'p_nar', ja: '経路：脱窒（硝酸還元）', kind: 'path', trait: -1, status: '実在の経路を簡略化' }
];
export const G = GENES.length;
export const GI = Object.fromEntries(GENES.map((g, i) => [g.key, i])) as Record<string, number>;
/** 代謝の型（METABOLISMS の順）ごとの主な経路の部品。酸素を出す光合成は反応中心 Type II（＋水の酸化 woc） */
export const PATH_OF_MODE = [GI.p_ferm, GI.p_wl, GI.p_mcr, GI.p_rc2, GI.p_dsr, GI.p_rc2, GI.p_fer, GI.p_cox, GI.p_amo, GI.p_nar];
export const MAX_COPY = 4;
/** 構造のコスト：コピー1つあたりの維持のエネルギー・複製の遅れの割合（仮定。Lynch & Marinov 2015 の桁：細菌で遺伝子1つの発現のコストは全体の 10⁻⁴〜10⁻² 程度） */
export const GENE_COST = 0.01;
/** 創始の系統のコピーの総数の目安（コストの基準。いまの計算の校正を保つ） */
export const COPY_REF = 14;

/** コピー数 n の量の効果 */
export function dose(n: number) { return n <= 0 ? 0 : 2 - Math.pow(0.5, n - 1); }

/** 部品 → 形質（out[outOff..outOff+NT]）。光合成の系統でないとき水の酸化は効かない（いまの規則） */
export function phenotype(cp: Uint8Array, q: Float32Array, off: number, mode: number, out: Float32Array, outOff: number) {
  for (let x = 0; x < NT; x++) out[outOff + x] = 0;
  for (let g = 0; g < G; g++) {
    const t = GENES[g].trait; if (t < 0) continue;
    out[outOff + t] = Math.min(1, q[off + g] * dose(cp[off + g]));
  }
  if (mode !== 3 && mode !== 5) out[outOff + T.ox] = 0;
}

/** 形質から部品を作る（創始・古い保存の読み込み）：形質 > 0 の部品と必須の部品（core）はコピー 1・質 = 形質。分裂・運動は 1・0.5、主な経路は 1・0.5 */
export function genomeFromTraits(tr: ArrayLike<number>, trOff: number, mode: number, cp: Uint8Array, q: Float32Array, off: number) {
  for (let g = 0; g < G; g++) { cp[off + g] = 0; q[off + g] = 0; }
  for (let g = 0; g < G; g++) {
    const t = GENES[g].trait; if (t < 0) continue;
    const v = tr[trOff + t] ?? 0;
    if (v > 0 || GENES[g].kind === 'core') { cp[off + g] = 1; q[off + g] = Math.min(1, Math.max(0, v)); } // 必須の部品は形質が 0 でもコピー 1（質 0）で持つ
  }
  cp[off + GI.div] = 1; q[off + GI.div] = 0.5;
  const p = PATH_OF_MODE[mode] ?? GI.p_ferm; cp[off + p] = 1; q[off + p] = 0.5;
}

/** コピーの総数 */
export function copyCount(cp: Uint8Array, off: number) { let s = 0; for (let g = 0; g < G; g++) s += cp[off + g]; return s; }
/** 構造のコストの係数（1 = 創始の系統と同じ） */
export function genomeCost(cp: Uint8Array, off: number) { return 1 + GENE_COST * (copyCount(cp, off) - COPY_REF); }
/** 2つの系統の部品の有無が同じか（系統をまとめる条件） */
export function samePresence(cp: Uint8Array, a: number, b: number) { for (let g = 0; g < G; g++) if ((cp[a + g] > 0) !== (cp[b + g] > 0)) return false; return true; }
/** 2つの系統の部品のコピー数がすべて同じか（系統をまとめる条件。Phase 2-12A の修正：有無だけでなく重複の数も同じときだけまとめ、重複の情報を失わない） */
export function sameCopies(cp: Uint8Array, a: number, b: number) { for (let g = 0; g < G; g++) if (cp[a + g] !== cp[b + g]) return false; return true; }
/**
 * 代謝の型ごとの必須の部品（Phase 2-12A の再修正 S12.2）。どの型でも細胞分裂・複製・たんぱく質合成・いまの代謝の主な経路は必須。
 * ATP 合成酵素は、膜の電気化学的な勾配（化学浸透）で ATP を作る型（発酵以外のすべて：酢酸生成・メタン生成・光合成・硫酸還元・鉄還元・好気呼吸・硝化・脱窒）でだけ必須。
 * 発酵は基質レベルのリン酸化で ATP を得るので ATP 合成酵素を ATP の生産に必要としない（Thauer, Jungermann & Decker 1977。発酵菌の F 型 ATP アーゼは
 * 逆向きに働いて膜の勾配・細胞内の pH を保つ：Kobayashi 1985。「膜のエネルギーの維持」の役割で、2-12A では維持のエネルギーの計算に含めて別には扱わない＝簡略化）
 */
export function essentialGenes(mode: number): number[] {
  const p = PATH_OF_MODE[mode] ?? GI.p_ferm;
  return mode === 0 ? [GI.div, GI.pol, GI.trl, p] : [GI.div, GI.pol, GI.trl, GI.atp, p];
}
/** 必須の部品がそろっているか（コピー数だけ）。1つでもコピー 0 なら増えられない */
export function hasEssentials(cp: Uint8Array, off: number, mode: number) {
  for (const g of essentialGenes(mode)) if (cp[off + g] === 0) return false;
  return true;
}
/** 部品の働きの量（質 × 量の効果。1 で切る） */
export function geneFunction(cp: Uint8Array, q: Float32Array, off: number, g: number) { return Math.min(1, q[off + g] * dose(cp[off + g])); }
/**
 * 機能を保つのに要る最低限の働き（仮定）：働きがこれより小さいと、その機能は比例して失われる（機能の喪失）。これ以上では形質のトレードオフ
 * （速さと収率など）だけが効く（効率の違い）。値は仮定（変異の大きさ MUT_SD 0.07 より小さく、創始の値 0.3〜0.6 より十分小さい）
 */
export const F_FUNC = 0.05;
/**
 * 必須の機能の働きによる増殖の係数（0〜1）。細胞分裂は別の式（kineticsOf の dv）で質を直接反映するのでここでは除く。
 * 複製・たんぱく質合成・（化学浸透の型の）ATP 合成酵素・主な経路の働きが F_FUNC 未満なら比例して下がり、0 で増えられない
 */
export function essentialFactor(cp: Uint8Array, q: Float32Array, off: number, mode: number) {
  let f = 1;
  for (const g of essentialGenes(mode)) {
    if (g === GI.div) continue;
    f *= Math.min(1, geneFunction(cp, q, off, g) / F_FUNC);
  }
  return f;
}
/** 系統をまとめてよい質の差の上限（部品ごとの質の差の最大。仮定：点変異の大きさ MUT_SD 0.07 の 3 分の 1 より小さい差は区別しない） */
export const Q_MERGE = 0.02;
/** 2つの系統の部品の質の差の最大 */
export function maxQualityDiff(q: Float32Array, a: number, b: number) { let m = 0; for (let g = 0; g < G; g++) m = Math.max(m, Math.abs(q[a + g] - q[b + g])); return m; }
