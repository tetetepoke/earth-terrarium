/**
 * 生命エンジン（Phase 2-1：化学進化）の表示。数値はワーカーの LifeEngine から受け取るだけで、ここでは計算しない。
 * 「実験室で確認された反応」と「仮説」をいつも分けて書く。生命が生まれる確率は仮定 Λ のもとでの値と明記する。
 */
import type { LifeEngine, PointChem } from '../life/engine';

export type LifeStats = ReturnType<LifeEngine['stats']>;
type Row = (label: string, value: string, help?: string) => string;

const fmt = (v: number, d = 2) => !Number.isFinite(v) || v === 0 ? '0' : Math.abs(v) >= 1e4 || Math.abs(v) < 1e-2 ? v.toExponential(d - 1).replace('e+', 'e') : v.toPrecision(d);
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** やさしい言葉での反応の説明 */
const EASY_RX: Record<string, string> = {
  strecker: 'ホルムアルデヒドとシアン化水素から、アミノ酸（タンパク質の部品）ができています',
  formose: 'ホルムアルデヒドがつながって、糖（RNA の部品になるリボースなど）ができています',
  hcnpoly: 'シアン化水素がつながって、核酸塩基（遺伝子の文字になる部品）ができています',
  nucleotide: '核酸塩基・糖・リン酸が結びついて、ヌクレオチド（RNA の1文字ぶん）ができています',
  peptide: '水が蒸発するたびに、アミノ酸どうしがつながってペプチド（短いタンパク質のもと）ができています',
  rnapoly: '粘土の表面などで、ヌクレオチドがつながって RNA の短い鎖ができています'
};
/** 海の中では乾燥しないので、熱水や鉱物の表面で進む */
const EASY_RX_SEA: Record<string, string> = {
  peptide: '海底の熱水や鉱物の表面で、アミノ酸どうしがゆっくりつながってペプチド（短いタンパク質のもと）ができています',
  rnapoly: '海底の鉱物の表面で、ヌクレオチドがゆっくりつながって RNA の短い鎖ができています',
  nucleotide: '海底の熱水のそばで、核酸塩基・糖・リン酸がまれに結びついてヌクレオチドができています'
};
const STAGE_JA = ['材料がほとんどない', '材料の分子がある', 'アミノ酸などの部品がそろい始めた', '部品がつながり始めた（ペプチド・RNA の短い鎖）', '脂肪酸の膜の袋（小胞）ができる', '膜の袋の中に RNA が入る（原始細胞）', '最初の自己複製系がいる（仮説のモデル）'];
const SPECIES_EASY: Record<string, string> = { hcn: 'シアン化水素', hcho: 'ホルムアルデヒド', nh3: 'アンモニア', h2s: '硫化水素', aa: 'アミノ酸', sugar: '糖', base: '核酸塩基', fa: '脂肪酸（膜の材料）', nt: 'ヌクレオチド', pep: 'ペプチド', rna: 'RNA の鎖' };

/** 選べる分子（分子の分布モード） */
export const LIFE_SPECIES = Object.entries(SPECIES_EASY);

/** 地点の化学。expert=false はやさしい文章だけ */
export function lifePointHtml(info: PointChem | null, expert: boolean): string {
  if (!info) return '<p class="note">🧪 化学の計算はまだです（時間を進めると計算します）</p>';
  const active = info.reactions.filter(r => r.ratePerYear > 1e-9);
  const best = [...info.hypotheses].sort((a, b) => b.score - a.score)[0];
  const tag = (s: string) => s.startsWith('実験') ? '<small class="tag lab">実験で確認</small>' : '<small class="tag hyp">仮説</small>';
  const cond = info.conditions;
  const why = active.length ? '' : cond['水'] === '陸（雨水のたまり）' ? 'ここには水がほとんどないので、水の中の反応は起きていません。'
    : typeof cond['温度'] === 'number' && cond['温度'] > 150 ? '熱すぎて、できた分子がすぐに壊れてしまいます。'
      : '材料の分子がうすすぎて、反応はほとんど進んでいません。';
  if (!expert) {
    return `<div class="life-point"><b>🧪 生命の材料の化学</b><small>（生き物はまだいません）</small>
      ${active.length ? `<ul>${active.slice(0, 3).map(r => `<li>${(cond['水'] === '海' || cond['水'] === '凍った水' ? EASY_RX_SEA[r.key] : undefined) ?? EASY_RX[r.key] ?? esc(r.ja)} ${tag(r.status)}</li>`).join('')}</ul>` : `<p>${why}</p>`}
      <p>いまの段階：<b>${STAGE_JA[info.stage]}</b></p>
      ${info.replicator ? `<p>🟢 ${ageAgo(info.replicator.time)}に、ここで最初の${info.replicator.kind === 'rna' ? '自己複製する RNA' : '自分を増やす化学反応の輪（代謝）'}が生まれました <small class="tag hyp">仮説のモデル</small></p>` : ''}
      ${info.vesicle ? `<p>🫧 ${vesicleWords(info.vesicle)}</p>` : ''}
      ${best && best.score > 0.01 ? `<p>「${esc(best.ja)}」説の条件が <b>${Math.round(best.score * 100)}%</b> ぐらいそろっています <small class="tag hyp">仮説</small></p>` : '<p>生命の起源の仮説の条件は、ここではほとんどそろっていません。</p>'}</div>`;
  }
  return `<details class="life-point" open><summary>🧪 化学進化（Phase 2-1）</summary>
    <div class="row"><span>条件</span><b>${Object.entries(cond).map(([k, v]) => `${k} ${typeof v === 'number' ? (k === 'リン酸' ? fmt(v) + ' mol/L' : v) : esc(String(v))}`).join('・')}</b></div>
    <div class="row"><span>段階（仮定のしきい値）</span><b>${info.stage}：${STAGE_JA[info.stage]}</b></div>
    ${info.conc.map(s => `<div class="row"><span>${esc(s.ja)}</span><b>${fmt(s.molL)} mol/L</b></div>`).join('')}
    ${info.reactions.map(r => `<div class="row"><span>${esc(r.ja)} ${tag(r.status)}<small>${esc(r.equation)}・${esc(r.ref)}</small></span><b>${fmt(r.ratePerYear)} mol/m²/年</b></div>`).join('')}
    ${info.hypotheses.map(h => `<div class="row"><span>仮説：${esc(h.ja)}</span><b>${fmt(h.score)}</b></div>`).join('')}
    ${info.vesicle ? `<div class="row"><span>原始細胞（脂肪酸の小胞）</span><b>局所の脂肪酸 ${fmt(info.vesicle.local)} mol/L（臨界小胞濃度 0.02）・集合 ${fmt(info.vesicle.assembly)}・pH ${fmt(info.vesicle.ph)}・塩 ${fmt(info.vesicle.salt)}・温度 ${fmt(info.vesicle.temp)} → ${fmt(info.vesicle.score)}</b></div>
    <div class="row"><span>小胞の数 / 小胞1つの RNA</span><b>${fmt(info.vesicle.density)} /L・${fmt(info.vesicle.rnaPerVesicle)} 残基</b></div>` : ''}
    ${info.replicator ? `<div class="row"><span>自己複製系 <small class="tag hyp">仮説</small></span><b>${fmtYears(info.replicator.time)}に誕生（${esc(info.replicator.ja)}・${info.replicator.kind === 'rna' ? 'RNA' : '代謝'}）</b></div>` : ''}
    ${why ? `<p class="note">${why}</p>` : ''}</details>`;
}

const fmtYears = (y: number) => y >= 1e8 ? `${(y / 1e8).toFixed(2)}億年` : y >= 1e4 ? `${(y / 1e4).toFixed(1)}万年` : `${Math.round(y)}年`;
function ageAgo(t: number) { return `${fmtYears(t)}目`; }
/** 小胞ができない・できる理由をやさしく */
function vesicleWords(v: NonNullable<PointChem['vesicle']>) {
  if (v.score > 0.01) return '脂肪酸が集まって、膜の小さな袋（原始細胞のもと）ができやすい場所です';
  const why = v.assembly < 0.01 ? `脂肪酸がうすすぎます（膜の袋ができる濃さの ${pctSmall(v.local / 0.02)}）` : v.salt < 0.1 ? '塩が多くて、膜の袋がこわれてしまいます' : v.ph < 0.1 ? '酸性・アルカリ性が強くて、膜の袋が安定しません' : v.temp < 0.1 ? '熱すぎて、膜の袋が保てません' : '条件がそろっていません';
  return `膜の袋（原始細胞のもと）はまだできません：${why}`;
}
function pctSmall(x: number) { return x >= 0.01 ? `${Math.round(x * 100)}%` : x > 0 ? `${x.toExponential(0).replace('e', '×10^')}倍` : '0'; }

/** 惑星カード（かんたん表示）の行 */
export function lifeCardEasy(s: LifeStats | undefined, row: (icon: string, label: string, v: string, help?: string) => string): string {
  if (!s) return '';
  const t = s.totals;
  const blocks = (t.aa ?? 0) + (t.base ?? 0) + (t.sugar ?? 0) + (t.nt ?? 0);
  const chains = (t.pep ?? 0) + (t.rna ?? 0);
  const v = blocks < 1 ? 'まだほとんどできていません' : `アミノ酸 ${tonsOf(t.aa ?? 0, 75)}・核酸塩基 ${tonsOf(t.base ?? 0, 135)}${chains >= 1 ? `・つながった鎖 ${tonsOf(t.pep ?? 0, 57)}` : ''}`;
  const best = [...s.hypotheses].sort((a, b) => b.rate - a.rate)[0];
  const reps = s.replicators ?? [];
  const alive = reps.filter(r => r.alive).length;
  return `${row('🧬', '生命の材料（有機物）', v, 'organics')}${best && best.rate > 0 ? row('🌱', '生命誕生の条件がいちばんそろう説', `${best.ja}（仮説）`, 'origin') : ''}
    ${row('🫧', '原始細胞（膜の小さな袋）', (s.protocellArea ?? 0) > 0 ? `できやすい場所が ${Math.round(s.protocellArea / 1e6).toLocaleString()} km²` : 'まだできる場所がありません', 'protocells')}
    ${row('🟢', '最初の自己複製系', reps.length ? `${reps.length}回生まれた（いま ${alive}つ）・最初は${fmtYears(reps[0].time)}目の「${reps[0].ja}」（仮説のモデル）` : 'まだ生まれていません', 'replicator')}`;
}
/** mol → 分かりやすい重さ（分子量 g/mol） */
function tonsOf(mol: number, gPerMol: number) {
  const t = mol * gPerMol / 1e6;
  return t >= 1e8 ? `${(t / 1e8).toFixed(1)}億トン` : t >= 1e4 ? `${(t / 1e4).toFixed(1)}万トン` : t >= 1 ? `${t.toFixed(0)}トン` : t * 1e6 >= 1 ? `${(t * 1e6).toFixed(0)}グラム` : 'ごくわずか';
}

/** 専門表示の行（Λ の選択つき） */
export function lifeCardExpert(s: LifeStats | undefined, row: Row): string {
  if (!s) return row('化学進化', '時間を進めると計算', 'organics');
  const t = s.totals, e = s.extent;
  const lam = s.hypotheses[0]?.lambda ?? 1e-18;
  const opts = [-24, -22, -20, -18, -16, -14, -12].map(x => `<option value="${x}" ${Math.round(Math.log10(lam)) === x ? 'selected' : ''}>10^${x}</option>`).join('');
  return `${row('有機物の総量（mol）', Object.entries(t).map(([k, v]) => `${SPECIES_EASY[k] ?? k} ${fmt(v)}`).join('・'), 'organics')}
    ${row('反応の量（mol/年）', Object.entries(e).map(([k, v]) => `${k} ${fmt(v)}`).join('・'), 'reactions')}
    ${row('大気の還元度 / O₂', `${fmt(s.reducing)} / ${fmt(s.o2)}`, 'organics')}
    ${row('段階ごとの面積（0〜6）', s.stageArea.map(a => fmt(a / 1e6)).join(' / ') + ' km²', 'organics')}
    ${row('元素の保存の誤差', fmt(s.error), 'organics')}
    <div class="row"><span>生命誕生の速さの係数 Λ（仮定・1/(km²·年)）</span><b><select id="lifeLambda">${opts}</select></b></div>
    ${s.hypotheses.map(h => row(`仮説：${h.ja}`, `λ ${fmt(h.rate)} /年・P ${fmt(h.probability)}・∫λdt ${fmt(h.hazard)} / しきい値 ${fmt(h.next)}`, 'origin')).join('')}
    ${row('原始細胞：できやすさの最大 / 0.01 を超える面積', `${fmt(s.protocellBest ?? 0)} / ${fmt((s.protocellArea ?? 0) / 1e6)} km²`, 'protocells')}
    ${(s.replicators ?? []).map(r => row(`🟢 自己複製系（${r.kind === 'rna' ? 'RNA' : '代謝'}）`, `${fmtYears(r.time)}・${esc(r.ja)}・セル #${r.cell}・${r.alive ? '生存' : `途絶（${fmtYears(r.extinctAt ?? 0)}）`}`, 'replicator')).join('') || row('自己複製系', 'まだ生まれていない', 'replicator')}
    <p class="note">P は「その仮説の条件 × 仮定の Λ」から計算した目安で、生命が生まれる本当の確率ではありません。∫λdt が乱数で決めたしきい値を超えると、その仮説の「最初の自己複製系」が生まれます（Phase 2-2。増える・進化するのは Phase 2-3 以降）。</p>`;
}

/** 化学進化の歴史（タイムライン用の系列）：historyRows の列番号 */
export const LIFE_SERIES: { key: string; label: string; col: number; unit: string; log: boolean }[] = [
  { key: 'orgC', label: '有機物の炭素', col: 1, unit: 'mol', log: true },
  { key: 'aa', label: 'アミノ酸', col: 2, unit: 'mol', log: true },
  { key: 'base', label: '核酸塩基', col: 4, unit: 'mol', log: true },
  { key: 'pep', label: 'ペプチド', col: 7, unit: 'mol', log: true },
  { key: 'rna', label: 'RNA の鎖', col: 8, unit: 'mol', log: true },
  { key: 'best', label: '仮説の条件のそろい具合（最大）', col: 11, unit: '', log: false },
  { key: 'pAny', label: '生命誕生の起こりやすさ（仮定 Λ）', col: 13, unit: '', log: false },
  { key: 'stage', label: '最も進んだ段階（0〜6）', col: 14, unit: '', log: false }
];
