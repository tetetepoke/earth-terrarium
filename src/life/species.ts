/**
 * 化学進化（Phase 2-1）で数える分子と反応。生命エンジン（src/life/）は環境エンジン（src/sim/）を読むだけで、書き換えない。
 *
 * 分子は「代表の分子」で数える（例：アミノ酸 = グリシン C₂H₅NO₂、糖 = リボース C₅H₁₀O₅）。元素の数は 118元素の表（sim/elements.ts）の記号で持つ。
 * 反応はすべて実験室で確認された反応（status: 'lab'）か、仮説の経路（'hypothesis'）。速さの値は文献の範囲をもとにした仮定（assumed: true）で、
 * 原始の地球で実際にこの速さで起きたことが確かめられたものではない。
 */
export type Element = 'C' | 'H' | 'N' | 'O' | 'P' | 'S';
export const ELEMS: Element[] = ['C', 'H', 'N', 'O', 'P', 'S'];

export interface Species {
  key: string; ja: string; formula: string; repr: string; // 代表の分子
  atoms: Partial<Record<Element, number>>;
  category: 'feedstock' | 'block' | 'polymer';
  /** 加水分解などで壊れる速さ：2つの温度での半減期 [年]（アレニウスの式で間をつなぐ） */
  halfLife: [tC: number, years: number, tC2: number, years2: number];
  halfLifeRef: string;
  /** 地表の水での紫外線による分解の速さ [1/年]（現在の太陽の、遮るもののない紫外線のとき。仮定） */
  uvRate: number;
}

export const SPECIES: Species[] = [
  { key: 'hcn', ja: 'シアン化水素', formula: 'HCN', repr: 'HCN', atoms: { H: 1, C: 1, N: 1 }, category: 'feedstock', halfLife: [0, 3000, 100, 0.03], halfLifeRef: 'Miyakawa, Cleaves & Miller 2002 の加水分解の速さの範囲（仮定）', uvRate: 5 },
  { key: 'hcho', ja: 'ホルムアルデヒド', formula: 'HCHO', repr: 'HCHO', atoms: { H: 2, C: 1, O: 1 }, category: 'feedstock', halfLife: [0, 300, 100, 0.01], halfLifeRef: 'Cannizzaro 反応などの分解（仮定）', uvRate: 5 },
  { key: 'nh3', ja: 'アンモニア', formula: 'NH₃', repr: 'NH₃', atoms: { N: 1, H: 3 }, category: 'feedstock', halfLife: [0, 1e6, 100, 1e5], halfLifeRef: '水中のアンモニウムは安定（粘土への吸着などを仮定）', uvRate: 0.5 },
  { key: 'h2s', ja: '硫化水素', formula: 'H₂S', repr: 'H₂S', atoms: { H: 2, S: 1 }, category: 'feedstock', halfLife: [0, 100, 100, 10], halfLifeRef: '鉄と結びついて硫化鉄として沈む（仮定）', uvRate: 1 },
  { key: 'aa', ja: 'アミノ酸', formula: 'C₂H₅NO₂', repr: 'グリシン', atoms: { C: 2, H: 5, N: 1, O: 2 }, category: 'block', halfLife: [25, 1e6, 150, 1], halfLifeRef: 'Vallentyne 1964・Bada の熱分解の範囲（グリシンは安定な方。仮定）', uvRate: 0.2 },
  { key: 'sugar', ja: '糖（リボース）', formula: 'C₅H₁₀O₅', repr: 'リボース', atoms: { C: 5, H: 10, O: 5 }, category: 'block', halfLife: [0, 44, 100, 73 / 525960], halfLifeRef: 'Larralde, Robertson & Miller 1995（pH 7：100℃で73分、0℃で44年）', uvRate: 1 },
  { key: 'base', ja: '核酸塩基（アデニン）', formula: 'C₅H₅N₅', repr: 'アデニン', atoms: { C: 5, H: 5, N: 5 }, category: 'block', halfLife: [0, 1e6, 100, 1], halfLifeRef: 'Levy & Miller 1998（アデニン：100℃で約1年、0℃で約10⁶年）', uvRate: 0.3 },
  { key: 'fa', ja: '脂肪酸', formula: 'C₁₀H₂₀O₂', repr: 'デカン酸', atoms: { C: 10, H: 20, O: 2 }, category: 'block', halfLife: [25, 1e7, 300, 1], halfLifeRef: '脂肪酸は安定（熱水では分解。仮定）', uvRate: 0.05 },
  { key: 'nt', ja: 'ヌクレオチド', formula: 'C₁₀H₁₄N₅O₇P', repr: 'AMP', atoms: { C: 10, H: 14, N: 5, O: 7, P: 1 }, category: 'block', halfLife: [25, 100, 100, 0.01], halfLifeRef: 'リン酸エステル・グリコシド結合の加水分解の範囲（仮定）', uvRate: 0.3 },
  { key: 'pep', ja: 'ペプチド（つながったアミノ酸）', formula: '(C₂H₃NO)ₙ', repr: 'グリシン残基', atoms: { C: 2, H: 3, N: 1, O: 1 }, category: 'polymer', halfLife: [25, 450, 100, 0.5], halfLifeRef: 'Radzicka & Wolfenden 1996（ペプチド結合：25℃で約450年）', uvRate: 0.1 },
  { key: 'rna', ja: 'RNA の短い鎖', formula: '(C₁₀H₁₂N₅O₆P)ₙ', repr: 'ヌクレオチド残基', atoms: { C: 10, H: 12, N: 5, O: 6, P: 1 }, category: 'polymer', halfLife: [25, 4, 100, 0.01], halfLifeRef: 'Li & Breaker 1999 のリン酸ジエステル結合の切れやすさの範囲（仮定）', uvRate: 0.3 }
];
export const SP: Record<string, number> = Object.fromEntries(SPECIES.map((s, i) => [s.key, i]));
export const S_COUNT = SPECIES.length;

/**
 * 反応。reactants/products は [分子, 数]。'H2O' は環境の水（数えるが、生命エンジンの中には持たない）。
 * 速さ：rate = k(T)·Π[反応物]^order·（条件の係数）[mol/L/年]。k は 25℃での値（L/mol の次数ぶん）、Ea でアレニウスの温度の依存。
 */
export interface Reaction {
  key: string; ja: string; equation: string;
  reactants: [string, number][]; products: [string, number][];
  k25: number; Ea: number; // kJ/mol
  /** 条件：'alkaline'（アルカリ性ほど速い）・'drywet'（乾燥と湿潤のくり返し・鉱物表面）・'phosphate'（リン酸が必要）・'nh3'（アンモニアが触媒） */
  needs: ('alkaline' | 'drywet' | 'phosphate' | 'nh3' | 'mineral')[];
  status: 'lab' | 'hypothesis';
  ref: string;
  /** 分解（重合体が単量体に戻る）なら true：環境へは戻さず、元の分子へ戻す */
  reverseOf?: string;
}

export const REACTIONS: Reaction[] = [
  { key: 'strecker', ja: 'ストレッカー合成（アミノ酸ができる）', equation: 'HCHO + HCN + H₂O → グリシン（NH₃ が触媒）', reactants: [['hcho', 1], ['hcn', 1], ['H2O', 1]], products: [['aa', 1]], k25: 100, Ea: 50, needs: ['nh3'], status: 'lab', ref: 'Strecker 1850；Miller 1953（放電実験）、速さは仮定' },
  { key: 'formose', ja: 'ホルモース反応（糖ができる）', equation: '5 HCHO → リボース（アルカリ性・鉱物で進む。リボースの割合は小さい）', reactants: [['hcho', 5]], products: [['sugar', 1]], k25: 1, Ea: 60, needs: ['alkaline', 'mineral'], status: 'lab', ref: 'Butlerow 1861；Breslow 1959；Ricardo et al. 2004（ホウ酸で安定）、速さは仮定' },
  { key: 'hcnpoly', ja: 'シアン化水素の重合（核酸塩基ができる）', equation: '5 HCN → アデニン（濃い HCN が必要）', reactants: [['hcn', 5]], products: [['base', 1]], k25: 0.1, Ea: 60, needs: [], status: 'lab', ref: 'Oró 1960；Sanchez, Ferris & Orgel 1967（0.01 M 以上が必要）、速さは仮定' },
  { key: 'nucleotide', ja: 'ヌクレオチドの形成', equation: 'アデニン + リボース + リン酸 → AMP + 2 H₂O（乾燥・加熱で進む）', reactants: [['base', 1], ['sugar', 1]], products: [['nt', 1], ['H2O', 2]], k25: 1e4, Ea: 70, needs: ['phosphate', 'drywet'], status: 'hypothesis', ref: 'Fuller, Sanchez & Orgel 1972（乾燥・加熱で低い収率）；Powner, Gerland & Sutherland 2009（別の経路）。原始の地球で起きたかは仮説' },
  { key: 'peptide', ja: 'ペプチドの形成（アミノ酸がつながる）', equation: 'グリシン → グリシン残基 + H₂O（乾燥・鉱物表面・熱水で進む）', reactants: [['aa', 1]], products: [['pep', 1], ['H2O', 1]], k25: 1e-3, Ea: 60, needs: ['drywet'], status: 'lab', ref: 'Lahav, White & Chang 1978（粘土・乾湿）；Leman, Orgel & Ghadiri 2004（COS）、速さは仮定' },
  { key: 'rnapoly', ja: 'RNA の鎖がのびる', equation: 'ヌクレオチド → RNA 残基 + H₂O（粘土・乾湿で進む）', reactants: [['nt', 1]], products: [['rna', 1], ['H2O', 1]], k25: 1e-2, Ea: 50, needs: ['drywet', 'mineral'], status: 'hypothesis', ref: 'Ferris et al. 1996（モンモリロナイトで50量体）；Da Silva, Maurel & Deamer 2015（乾湿）。RNA ワールドは仮説' }
];

/** 25℃での速さ k25 と活性化エネルギー Ea から、温度 T [K] での速さ */
export function arrhenius(k25: number, EaKJ: number, T: number) {
  return k25 * Math.exp(-EaKJ * 1000 / 8.314 * (1 / T - 1 / 298.15));
}

/** 半減期の2点から、温度 T [K] での分解の速さ [1/年] */
export function decayRate(s: Species, T: number) {
  const [t1, y1, t2, y2] = s.halfLife;
  const T1 = t1 + 273.15, T2 = t2 + 273.15, k1 = Math.LN2 / y1, k2 = Math.LN2 / y2;
  const Ea = Math.log(k2 / k1) / (1 / T1 - 1 / T2); // = Ea/R
  return k1 * Math.exp(-Ea * (1 / T - 1 / T1));
}
