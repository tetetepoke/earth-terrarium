/**
 * 生命エンジン（Phase 2-1：化学進化）の表示。数値はワーカーの LifeEngine から受け取るだけで、ここでは計算しない。
 * 「実験室で確認された反応」と「仮説」をいつも分けて書く。生命が生まれる確率は仮定 Λ のもとでの値と明記する。
 */
import type { LifeEngine, PointChem } from '../life/engine';
import { METABOLISMS, TRAIT_JA } from '../life/biosphere';
import { lineageColor } from './life-observe';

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
      ${lifeHere(info, false)}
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
    ${lifeHere(info, true)}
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
function blockWords(z: NonNullable<LifeStats['sensitivity']>) {
  const k = z.limiting;
  if (k === '脂肪酸の濃さ') return `脂肪酸がうすすぎます（膜の袋ができる濃さの ${pctSmall(1 / z.faNeeded)}）`;
  if (k === 'pH') return '水が酸性すぎます（二酸化炭素の多い空気で、雨や水たまりが酸性になる）';
  if (k === '塩分') return '海の塩が膜の袋をこわしてしまいます';
  if (k === '温度') return '熱すぎて膜の袋が保てません';
  return '条件がそろっていません';
}
function pctSmall(x: number) { return x >= 0.01 ? `${Math.round(x * 100)}%` : x > 0 ? `${x.toExponential(0).replace('e', '×10^')}倍` : '0'; }

/** かんたん表示の代謝の説明 */
const EASY_LIFE = [
  'まわりの有機物を食べて（発酵して）生きています。',
  '水素と二酸化炭素からエネルギーと体をつくり、酢酸を出しています。',
  '水素や酢酸を使って生き、メタン（温室効果ガス）を出しています。',
  '光のエネルギーで二酸化炭素から体をつくっています（酸素は出しません。硫化水素・鉄・水素を使い、硫酸やさびを出します）。',
  '酢酸などの有機物を硫酸で分解して生き、硫化水素を出しています。',
  '光のエネルギーで水を分解して体をつくり、酸素を出しています。',
  '酢酸などの有機物を、さび（酸化鉄）で分解して生きています。',
  '酸素で有機物を分解して（呼吸して）生きています。',
  'アンモニアを酸素で硝酸に変えて、そのエネルギーで二酸化炭素から体をつくっています（硝化）。',
  '酸素の少ない所で、硝酸を使って有機物を分解し、窒素ガスを空気へ返しています（脱窒）。'
];
/** その地点の生命（Phase 2-3・2-4） */
function lifeHere(info: PointChem, expert: boolean) {
  const L = info.life?.lineages ?? [];
  const btns = `<div class="lo-btns"><button class="mini" data-lo="micro" ${L.length ? '' : 'disabled'}>🔬 顕微鏡で見る</button><button class="mini" data-lo="tree">🌳 系統樹</button></div>`;
  if (!L.length) return `<p>🦠 ここには生命はいません。</p>${btns}`;
  const tot = L.reduce((a, b) => a + b.biomass, 0);
  if (!expert) {
    const top = L[0], grow = top.growth > 1e-6 ? '増えています' : top.growth < -1e-6 ? '減っています' : '増えも減りもしていません';
    return `<div class="life-here"><b>🦠 ここにいる生命（${L.length}系統）</b>
      <p>いちばん多いのは<b style="color:${lineageColor(top.id)}">系統 #${top.id}</b>：${top.traits[11] >= 0.5 ? '膜でつつまれた小さな袋（原始細胞）' : '膜のない、鉱物の表面にくっついた自己複製する分子'}で、${EASY_LIFE[top.mode] ?? ''}${(top.traits[12] ?? 0) >= 0.5 ? '空気の窒素を自分で取りこめます（窒素固定）。' : ''}いまは${grow}。環境への合い方 ${Math.round(top.fit * 100)}%</p>
      ${L.slice(0, 5).map(x => `<div class="row"><span><i class="lo-dot" style="background:${lineageColor(x.id)}"></i>#${x.id} ${METABOLISMS[x.mode]?.short ?? ''}</span><b>食べる：${METABOLISMS[x.mode]?.eats ?? ''}${(x.traits[12] ?? 0) >= 0.5 ? '・N₂' : ''} → 出す：${METABOLISMS[x.mode]?.makes ?? ''}</b></div>`).join('')}
      <small>生命の量 約 ${(tot * 12).toExponential(1).replace('e', '×10^')} g C/m²（計算は個体群のまとまり。1つずつは数えていません）</small>${btns}</div>`;
  }
  return `<details class="life-here" open><summary>🦠 生命（Phase 2-7）：${L.length} 系統・${fmt(tot)} mol C/m²</summary>
    ${L.slice(0, 6).map(x => `<div class="row"><span><i class="lo-dot" style="background:${lineageColor(x.id)}"></i>#${x.id} ${METABOLISMS[x.mode]?.short ?? ''}（${METABOLISMS[x.mode]?.eats ?? ''}${(x.traits[12] ?? 0) >= 0.5 ? '・N₂' : ''} → ${METABOLISMS[x.mode]?.makes ?? ''}）・${x.traits[11] >= 0.5 ? '膜あり' : '膜なし'}<small>${x.traits.map((v, i) => [TRAIT_JA[i], v] as const).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, v]) => `${n}${(v * 100).toFixed(0)}`).join('・')}</small></span><b>${fmt(x.biomass)} mol C/m²・増える速さ ${fmt(x.growth)}/年・適応 ${fmt(x.fit)}</b></div>`).join('')}
    <div class="row"><span>溶けた有機物（分解しやすい / 酢酸）・死骸</span><b>${fmt(info.life.doc)} / ${fmt(info.life.ace)} / ${fmt(info.life.necro)} mol C/m²</b></div>
    <div class="row"><span>硫酸</span><b>${fmt(info.life.so4 ?? 0)} mol S/m²</b></div>
    <div class="row"><span>溶けた O₂ / 二価鉄 / 酸化鉄 / 埋没した酸化鉄（累計）</span><b>${fmt(info.life.o2 ?? 0)} / ${fmt(info.life.fe2 ?? 0)} / ${fmt(info.life.fe3 ?? 0)} / ${fmt(info.life.bif ?? 0)} mol/m²</b></div>
    ${info.life.layers ? `<div class="row"><span>層ごと（表層 / 深層 / 堆積物）：生命・O₂・硝酸・NH₃</span><b>${L.length ? ['表', '深', '底'].map((_, k) => fmt(L.reduce((a, x) => a + (x.layers?.[k] ?? 0), 0))).join(' / ') : '—'} mol C・${info.life.layers.map(x => fmt(x.o2)).join(' / ')}・${info.life.layers.map(x => fmt(x.no3)).join(' / ')}・${info.life.layers.map(x => Number.isFinite(x.nh3) ? fmt(x.nh3) : '—').join(' / ')} mol/m²</b></div>` : ''}${btns}</details>`;
}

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
    ${row('🟢', '最初の自己複製系', reps.length ? `${reps.length}回生まれた（いま ${alive}つ）・最初は${fmtYears(reps[0].time)}目の「${reps[0].ja}」（仮説のモデル）` : 'まだ生まれていません', 'replicator')}
    ${s.bio && s.bio.lineages > 0 ? row('🦠', 'いま生きている生命', `${s.bio.lineages} 系統・${s.bio.cells.toLocaleString()} か所・自然に絶滅した系統 ${extinctWords(s.bio)}`, 'biosphere') : s.bio && s.bio.recorded > 0 ? row('🦠', '生命', `いまはいません（これまでに ${s.bio.born ?? s.bio.recorded} 系統が生まれ、自然に絶滅した系統 ${extinctWords(s.bio)}。生きている系統はありません）`, 'biosphere') : ''}
    ${s.bio && s.bio.lineages > 0 ? row('🧫', '生きかたの種類', s.bio.byMode.map((b, k) => b > 0 ? `${METABOLISMS[k].short} ${Math.round(100 * b / Math.max(1e-30, s.bio!.biomass))}%` : '').filter(Boolean).join('・'), 'ecosystem') : ''}
    ${s.bio && (s.bio.rates.oxy ?? 0) > 0 ? row('🫧', '酸素を出す生命', `年に ${tonsOf(s.bio.rates.oxy, 32)} の酸素（多くは鉄・メタンなどとの反応で消える）`, 'oxygen') : ''}
    ${s.bio && (s.bio.totals.bif ?? 0) > 0 ? row('🟥', '海の底にたまった酸化鉄', tonsOf(s.bio.totals.bif, 80), 'iron') : ''}
    ${s.bio && ((s.bio.rates.nitr ?? 0) > 0 || (s.bio.rates.denit ?? 0) > 0) ? row('🧪', '窒素の循環', `硝酸をつくる（硝化）年に ${tonsOf(s.bio.rates.nitr ?? 0, 14)}・空気へ返す（脱窒）年に ${tonsOf(s.bio.rates.denit ?? 0, 14)}（窒素として）`, 'nitrogen') : ''}
    ${s.bio && s.bio.byLayer && s.bio.biomass > 0 ? row('🌊', '生命のいる層', `表層 ${Math.round(100 * s.bio.byLayer[0] / s.bio.biomass)}%・深い海 ${Math.round(100 * s.bio.byLayer[1] / s.bio.biomass)}%・海底の泥 ${Math.round(100 * s.bio.byLayer[2] / s.bio.biomass)}%`, 'ocean3') : ''}
    ${s.bio && (s.bio.rates.ch4 > 0 || s.bio.rates.nfix > 0) ? row('🌍', '生命が惑星を変えている', [s.bio.rates.ch4 > 0 ? `メタンを年に ${tonsOf(s.bio.rates.ch4, 16)}` : '', s.bio.rates.nfix > 0 ? `空気の窒素を年に ${tonsOf(s.bio.rates.nfix, 14)} 取りこむ` : '', s.bio.rates.bury > 0 ? `炭素を年に ${tonsOf(s.bio.rates.bury, 12)} 海の底に埋める` : ''].filter(Boolean).join('・'), 'ecosystem') : ''}
    ${s.sensitivity && !(s.protocellArea > 0) ? row('🔎', '原始細胞ができない、いちばんの理由', blockWords(s.sensitivity), 'protocells') : ''}`;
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
    ${s.sensitivity ? row('原始細胞を妨げている係数（いちばん高い場所：' + (s.sensitivity.vesicle ? '' : '—') + '）', `${Object.entries(s.sensitivity.factors).map(([k, v]) => `${k} ${fmt(v)}`).join('・')}　→ いちばん効いている：${s.sensitivity.limiting ?? '—'}・脂肪酸はあと ${fmt(s.sensitivity.faNeeded)} 倍`, 'protocells') : ''}
    ${s.sensitivity ? row('仮説ごとの最大のそろい具合', s.sensitivity.hypotheses.map(h => `${h.ja} ${fmt(h.best)}（${h.kind}）`).join('・'), 'origin') : ''}
    ${s.bio ? row('生物圏：系統（生存 / 記録 / 絶滅）・独立栄養・膜あり', `${s.bio.lineages} / ${s.bio.recorded} / ${s.bio.extinct}・${s.bio.autotrophs}・${s.bio.protocells}`, 'biosphere') : ''}
    ${s.bio ? row('バイオマス / 生息セル / 増える・死ぬ速さ', `${fmt(s.bio.biomass)} mol C / ${s.bio.cells} / ${fmt(s.bio.rates.growth)}・${fmt(s.bio.rates.death)} mol C/年`, 'biosphere') : ''}
    ${s.bio ? row('環境との交換（累計、+ は環境へ）CO₂・H₂・CH₄・N₂・リン酸', `${fmt(s.bio.exchange.co2)}・${fmt(s.bio.exchange.h2)}・${fmt(s.bio.exchange.ch4)}・${fmt(s.bio.exchange.n2)}・${fmt(s.bio.exchange.p)} mol（環境から借りた N ${fmt(s.bio.exchange.fallbackN)}・S ${fmt(s.bio.exchange.fallbackS)}：近似の誤差）`, 'biosphere') : ''}
    ${s.bio ? row('代謝ごとのバイオマス（mol C）・系統数', s.bio.byMode.map((b, k) => `${METABOLISMS[k].short} ${fmt(b)}（${s.bio!.linMode[k]}）`).join('・'), 'ecosystem') : ''}
    ${s.bio ? row('生命による流れ（/年）', `CH₄ ${fmt(s.bio.rates.ch4)}・窒素固定 ${fmt(s.bio.rates.nfix)} mol N・埋没 ${fmt(s.bio.rates.bury)} mol C・硫黄の酸化 ${fmt(s.bio.rates.sox)}・硫酸の還元 ${fmt(s.bio.rates.sred)} mol S`, 'ecosystem') : ''}
    ${s.bio ? row('累計：埋没した有機炭素・海の硫酸・酢酸', `${fmt(s.bio.exchange.buriedC)} mol C・${fmt(s.bio.pools.so4)} mol S・${fmt(s.bio.pools.ace)} mol C`, 'ecosystem') : ''}
    ${s.bio ? row('酸素・鉄（/年）：光合成の O₂・鉄の酸化・酸化鉄の埋没・黄鉄鉱・菱鉄鉱・鉄還元・好気呼吸', `${fmt(s.bio.rates.oxy ?? 0)}・${fmt(s.bio.rates.feox ?? 0)}・${fmt(s.bio.rates.bif ?? 0)}・${fmt(s.bio.rates.pyr ?? 0)}・${fmt(s.bio.rates.sid ?? 0)}・${fmt(s.bio.rates.fered ?? 0)}・${fmt(s.bio.rates.resp ?? 0)} mol`, 'oxygen') : ''}
    ${s.bio ? row('海の O₂・二価鉄・酸化鉄（mol）／鉄の保存（生物圏の中・台帳）', `${fmt(s.bio.pools.o2)}・${fmt(s.bio.pools.fe2)}・${fmt(s.bio.pools.fe3)}／${fmt(s.bio.iron.inventory)}・${fmt(s.bio.iron.flow)}`, 'iron') : ''}
    ${s.bio ? row('窒素（/年）：固定・アンモニア化・硝化・脱窒（mol N）／硝酸の総量', `${fmt(s.bio.rates.nfix)}・${fmt(s.bio.rates.amm ?? 0)}・${fmt(s.bio.rates.nitr ?? 0)}・${fmt(s.bio.rates.denit ?? 0)}／${fmt(s.bio.pools.no3 ?? 0)} mol N`, 'nitrogen') : ''}
    ${s.bio && s.bio.layerO2 ? row('海の3層（表層 / 深層 / 堆積物）：O₂・硝酸・有機物・生命（mol）', `${s.bio.layerO2.map(v => fmt(v)).join(' / ')}・${(s.bio.layerNO3 ?? []).map(v => fmt(v)).join(' / ')}・${(s.bio.layerOrg ?? []).map(v => fmt(v)).join(' / ')}・${(s.bio.byLayer ?? []).map(v => fmt(v)).join(' / ')}`, 'ocean3') : ''}
    ${s.bio ? row(`系統の容量（${s.bio.cap.size ?? 32}）の影響：まとめた / 容量で除いた / 作れなかった（回）`, `${s.bio.cap.merges} / ${s.bio.cap.drops} / ${s.bio.cap.full}`, 'biosphere') : ''}
    ${s.bio ? row('化学エネルギーの利用（累計・熱として散逸）/ 元素の保存の誤差', `${fmt(s.bio.energy)} kJ / ${fmt(s.bio.error)}`, 'biosphere') : ''}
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

/**
 * 自然の絶滅と計算の都合（まとめた・容量で除いた）を分けた文（Phase 2-12A S12.4、チャッピーの容量診断レビュー項目4：
 * 以前は全系統が消えると一律「すべて絶滅」と表示し、計算の都合で閉じた系統も絶滅に見えた）。旧版の保存から続けた計算は、それ以前の自然の絶滅を数えていないことを示す
 */
function extinctWords(b: { extinctNatural?: number; extinctNaturalComplete?: boolean; extinctTotal?: number; extinct?: number; extinctCompute?: number }) {
  const nat = b.extinctNatural ?? b.extinctTotal ?? b.extinct ?? 0;
  return `${nat}${b.extinctNaturalComplete === false ? '（Phase 2-6 より前の保存から続けた計算で、それ以前の自然の絶滅は数えていません）' : ''}${b.extinctCompute ? `（ほかに計算の都合でまとめた・除いた系統 ${b.extinctCompute}）` : ''}`;
}
