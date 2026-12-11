/**
 * 生命観察（Phase 2-3）：系統樹と顕微鏡風の模式図。
 * 顕微鏡風の画面は分子の構造を再現したものではなく、計算結果（系統・存在量・膜の有無・代謝の型）を表した模式図。
 */
import type { LineageRecord, CellLineage } from '../life/biosphere';
import { CAUSES, METABOLISMS, MUT_KIND, T, kineticsOf, mutBase } from '../life/biosphere';
import { GENES, G, GI, PATH_OF_MODE, dose } from '../life/genome';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fy = (y: number) => y >= 1e8 ? `${(y / 1e8).toFixed(2)}億年` : y >= 1e4 ? `${(y / 1e4).toFixed(1)}万年` : `${Math.round(y)}年`;
/** 系統の色（ID から決める。同じ系統はいつも同じ色） */
export function lineageColor(id: number) { const h = (id * 137.508) % 360; return `hsl(${h.toFixed(0)} 70% 62%)`; }

function panel(title: string, help: string) {
  document.querySelector('.panel.life-observe')?.remove();
  const el = document.createElement('section');
  el.className = 'panel life-observe';
  el.innerHTML = `<div class="tl-head"><h3>${title}</h3><button class="x" aria-label="閉じる">✕</button></div><p class="note">${help}</p><div class="lo-body"></div>`;
  (el.querySelector('.x') as HTMLElement).onclick = () => el.remove();
  document.getElementById('ui')?.appendChild(el) ?? document.body.appendChild(el);
  return el.querySelector('.lo-body') as HTMLElement;
}

/** 変異の種類の印（系統樹の誕生の点）。点変異は印なし */
const KIND_MARK: Record<number, { ch: string; col: string }> = {
  [-2]: { ch: '✕', col: '#ff8a7a' }, [-3]: { ch: '◆', col: '#ffd166' }, [-4]: { ch: '＋', col: '#9be7a0' }, [-5]: { ch: '⇢', col: '#7fd3ff' }, [-6]: { ch: '★', col: '#f4a3ff' }
};

/**
 * 系統樹（Phase 2-12A）：横が時間、縦が系統。生きている系統は色つき、絶滅した系統も灰色で残す。
 * 親子の線（実線）と、水平伝播（破線：部品をくれた系統 → 受け取って生まれた系統）を分けて描く。系統をタップすると観察の画面
 */
export function openTree(tree: LineageRecord[]) {
  const body = panel('🌳 生命の系統樹', '横は時間、線は系統。実線＝親から子へ、水色の破線＝水平伝播（部品をくれた系統から）。色つき＝いま生きている、灰色＝絶滅した系統（消さずに残す）。印：✕欠損 ＋重複 ★新しい機能 ◆代謝の型の変化 ⇢水平伝播（点変異は印なし）。系統をタップすると詳しく見られます。');
  if (!tree.length) { body.innerHTML = '<p>まだ系統がありません（最初の自己複製系が生まれると記録されます）。</p>'; return; }
  const byId = new Map(tree.map(x => [x.id, x]));
  const kids = new Map<number, LineageRecord[]>();
  for (const x of tree) { const p = byId.has(x.parent) ? x.parent : 0; if (!kids.has(p)) kids.set(p, []); kids.get(p)!.push(x); }
  const order: LineageRecord[] = [];
  const walk = (p: number) => { for (const k of (kids.get(p) ?? []).sort((a, b) => a.born - b.born)) { order.push(k); walk(k.id); } };
  walk(0);
  const tMax = Math.max(...tree.map(x => x.extinct ?? x.born), ...tree.map(x => x.born)) || 1, tMin = Math.min(...tree.map(x => x.born));
  const rows = order.length, W = 340, rowH = Math.max(5, Math.min(16, 560 / rows)), H = rows * rowH + 20;
  const X = (t: number) => 10 + (t - tMin) / Math.max(1, tMax - tMin) * (W - 20);
  const yOf = new Map(order.map((x, i) => [x.id, 10 + i * rowH]));
  const now = Math.max(tMax, ...tree.filter(x => x.alive).map(x => x.born));
  let svg = '', hgt = '', hit = '';
  for (const x of order) {
    const y = yOf.get(x.id)!, x0 = X(x.born), x1 = X(x.alive ? now : x.extinct ?? x.born);
    const col = x.alive ? lineageColor(x.id) : '#6f7886';
    const p = byId.get(x.parent);
    if (p) svg += `<path d="M${x0.toFixed(1)},${yOf.get(p.id)!.toFixed(1)}V${y.toFixed(1)}" stroke="${col}" stroke-width="1" fill="none" opacity=".55"/>`;
    svg += `<line x1="${x0.toFixed(1)}" y1="${y}" x2="${Math.max(x0 + 2, x1).toFixed(1)}" y2="${y}" stroke="${col}" stroke-width="${x.alive ? 3 : 1.6}" stroke-linecap="round" opacity="${x.alive ? 1 : 0.7}"/>`;
    const m = KIND_MARK[mutBase(x.kind ?? 0)];
    if (m) svg += `<text x="${x0.toFixed(1)}" y="${(y + 3).toFixed(1)}" font-size="${Math.min(10, rowH + 2)}" fill="${m.col}" text-anchor="middle">${m.ch}</text>`;
    // 水平伝播：部品をくれた系統（記録が残っていれば）から、受け取って生まれた点へ破線
    if (mutBase(x.kind ?? 0) === -5 && x.donor && yOf.has(x.donor)) hgt += `<path d="M${x0.toFixed(1)},${yOf.get(x.donor)!.toFixed(1)}L${x0.toFixed(1)},${y.toFixed(1)}" stroke="#7fd3ff" stroke-width="1.2" stroke-dasharray="3 2" fill="none" opacity=".9"/><circle cx="${x0.toFixed(1)}" cy="${yOf.get(x.donor)!.toFixed(1)}" r="1.8" fill="#7fd3ff"/>`;
    // タップしやすいように、見えない太い線を重ねる
    hit += `<rect x="0" y="${(y - rowH / 2).toFixed(1)}" width="${W}" height="${rowH.toFixed(1)}" fill="transparent" data-id="${x.id}"/>`;
  }
  const nH = tree.filter(x => mutBase(x.kind ?? 0) === -5).length, nExt = tree.filter(x => !x.alive).length;
  body.innerHTML = `<svg class="lo-tree" viewBox="0 0 ${W} ${H}" width="100%">${svg}${hgt}${hit}</svg>
    <div class="row"><small>${fy(tMin)}</small><small>${fy(now)}</small></div>
    <p class="note">記録 ${tree.length} 系統（生きている ${tree.length - nExt}・絶滅 ${nExt}）。水平伝播で生まれた系統 ${nH}。形質と部品の有無が同じ近い系統は、枠が足りないときに計算の都合でまとめることがあります（部品の有無が違う系統・別の場所の系統はまとめません）。</p>
    <div class="lo-detail"></div>`;
  const detail = body.querySelector('.lo-detail') as HTMLElement;
  const show = (x: LineageRecord) => { detail.innerHTML = inspectorHtml(x, tree); body.querySelectorAll('rect.sel').forEach(r => r.classList.remove('sel')); body.querySelector(`rect[data-id="${x.id}"]`)?.classList.add('sel'); };
  body.querySelectorAll<SVGRectElement>('rect[data-id]').forEach(r => r.addEventListener('click', () => show(byId.get(Number(r.dataset.id))!)));
  show(order.filter(x => x.alive).sort((a, b) => b.abundance - a.abundance)[0] ?? order[0]);
}

/** 一つの系統を観察する画面（tree の記録から。系統樹と顕微鏡の両方から開く） */
export function openLineage(id: number, tree: LineageRecord[]) {
  const x = tree.find(r => r.id === id);
  const body = panel('🧬 生物を観察する', '計算の結果だけを表示しています（形は形質から決めた模式図）。');
  body.innerHTML = x ? inspectorHtml(x, tree) : '<p>この系統の記録が見つかりません。</p>';
}

/** 形質から決める模式図（実際の細胞の写真ではない）：膜の有無・大きさ（部品のコピーの総数）・外側の厚さ（分解されにくさ）・べん毛（運動の部品）・内側の粒（経路の部品の数）・とげ（ストレスへの耐性の部品の数） */
export function organismSvg(x: LineageRecord, size = 120) {
  const tr = x.traits, cp = x.genes ?? [], col = x.alive ? lineageColor(x.id) : '#7d8796';
  const copies = cp.reduce((a, b) => a + b, 0) || 14;
  const c = size / 2, r = Math.min(size * 0.34, 14 + copies * 0.9);
  let s = '';
  if (tr[T.mem] >= 0.5) {
    const stress = cp.length ? [GI.hsp, GI.csp, GI.acid, GI.alk, GI.osmo, GI.uvr, GI.ros].filter(g => cp[g] > 0).length : 0;
    const sides = 7 + stress;
    const pts = Array.from({ length: sides }, (_, q) => { const t = q / sides * Math.PI * 2, rr = r * (q % 2 ? 0.93 : 1); return `${(c + Math.cos(t) * rr).toFixed(1)},${(c + Math.sin(t) * rr).toFixed(1)}`; }).join(' ');
    if (cp.length && cp[GI.mot] > 0) {
      const L = r * (0.6 + 0.9 * (x.geneQuality?.[GI.mot] ?? 0.5));
      s += `<path d="M${(c + r).toFixed(1)},${c} q${(L * 0.35).toFixed(1)},${(-L * 0.3).toFixed(1)} ${(L * 0.6).toFixed(1)},0 t${(L * 0.6).toFixed(1)},0" stroke="${col}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    }
    s += `<polygon points="${pts}" fill="${col}" fill-opacity=".25" stroke="${col}" stroke-width="${(1.5 + 4 * tr[T.dur]).toFixed(1)}" stroke-linejoin="round"/>`;
    const nPath = cp.length ? PATH_OF_MODE.filter((g, i, a) => a.indexOf(g) === i).filter(g => cp[g] > 0).length : 1;
    for (let k = 0; k < Math.max(1, nPath) + (cp[GI.nif] > 0 ? 1 : 0) + (cp[GI.woc] > 0 ? 1 : 0); k++) {
      const t = k * 2.4, rr = r * 0.45 * Math.sqrt((k + 0.5) / 4);
      s += `<circle cx="${(c + Math.cos(t) * rr).toFixed(1)}" cy="${(c + Math.sin(t) * rr).toFixed(1)}" r="${(r * 0.13).toFixed(1)}" fill="${col}"/>`;
    }
  } else {
    s += `<path d="M${(c - r).toFixed(1)},${c} q${(r * 0.5).toFixed(1)},${(-r * 0.6).toFixed(1)} ${r.toFixed(1)},0 t${r.toFixed(1)},0" stroke="${col}" stroke-width="${(2 + 3 * tr[T.dur]).toFixed(1)}" fill="none" stroke-linecap="round"/>`;
  }
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="lo-org">${s}</svg>`;
}

/** 祖先をたどる（記録が消えていたらそこまで） */
function ancestry(x: LineageRecord, byId: Map<number, LineageRecord>) {
  const out: LineageRecord[] = []; let cur: LineageRecord | undefined = x, g = 0;
  while (cur && g++ < 5000) { out.push(cur); cur = cur.parent ? byId.get(cur.parent) : undefined; }
  return out;
}

export function inspectorHtml(x: LineageRecord, tree: LineageRecord[]) {
  const byId = new Map(tree.map(r => [r.id, r]));
  const col = x.alive ? lineageColor(x.id) : '#7d8796';
  const tr = x.traits, has = !!x.genes && x.genes.length === G;
  const cp = Uint8Array.from(has ? x.genes! : new Array(G).fill(0)), q = Float32Array.from(has ? x.geneQuality! : new Array(G).fill(0));
  const k = kineticsOf(Float32Array.from(tr), 0, x.mode, cp, q, 0);
  const Tup = 40 + 80 * tr[T.heat], Tlo = 10 - 40 * tr[T.cold], pHlo = 6 - 4 * tr[T.acid], pHhi = 8 + 3 * tr[T.alk], Smax = 5 + 60 * tr[T.salt];
  // 部品：コピー数（●の数）と質（棒）
  const kindJa: Record<string, string> = { core: '基本', struct: '構造', stress: '耐性', meta: '特別な代謝', path: '代謝の経路' };
  let lastKind = '';
  const rows = GENES.map((g, i) => {
    const n = cp[i], qq = q[i];
    const head = g.kind !== lastKind ? `<tr><th colspan="3">${kindJa[g.kind]}</th></tr>` : ''; lastKind = g.kind;
    const main = PATH_OF_MODE[x.mode] === i ? '（いまの代謝）' : g.kind === 'path' && n > 0 ? '（潜在）' : '';
    return `${head}<tr class="${n ? '' : 'off'}"><td>${esc(g.ja)}${main}</td><td>${n ? '●'.repeat(n) : '－'}</td><td>${n ? `<i class="lo-bar"><b style="width:${(qq * 100).toFixed(0)}%;background:${col}"></b></i>${qq.toFixed(2)}${n > 1 ? `<small>×${dose(n).toFixed(2)}</small>` : ''}` : ''}</td></tr>`;
  }).join('');
  // 共通祖先・変異と水平伝播の歴史（自分から祖先へ）
  const anc = ancestry(x, byId), root = anc[anc.length - 1];
  const broken = root.parent > 0; // 祖先の記録が消えている（古い記録を整理した）
  const hist = anc.slice(0, -1).map(r => {
    const p = byId.get(r.parent), kd = r.kind ?? 0;
    let what = MUT_KIND[kd] ?? '（記録なし）';
    if (p && r.genes && p.genes) {
      const ch: string[] = [];
      for (let i = 0; i < G; i++) { const d = r.genes[i] - p.genes[i]; if (d !== 0) ch.push(`${GENES[i].ja.split('（')[0]} ${d > 0 ? '+' : ''}${d}`); else if (r.genes[i] > 0 && Math.abs((r.geneQuality![i] ?? 0) - (p.geneQuality![i] ?? 0)) > 0.02) ch.push(`${GENES[i].ja.split('（')[0]} 質${(r.geneQuality![i] - p.geneQuality![i]) > 0 ? '↑' : '↓'}`); }
      if (r.mode !== p.mode) ch.push(`${METABOLISMS[p.mode]?.ja} → ${METABOLISMS[r.mode]?.ja}`);
      if (ch.length) what += `：${ch.slice(0, 3).join('・')}${ch.length > 3 ? ' ほか' : ''}`;
    }
    if (mutBase(kd) === -5) what += `（相手 #${r.donor ?? 0}${r.donor && byId.has(r.donor) ? `・${esc(METABOLISMS[byId.get(r.donor)!.mode]?.ja ?? '')}` : ''}）`;
    return `<li><b>#${r.id}</b> ${fy(r.born)}：${what}</li>`;
  });
  const nH = anc.filter(r => mutBase(r.kind ?? 0) === -5).length;
  return `<div class="lo-card" style="border-color:${col}">
    <div class="lo-insp"><div>${organismSvg(x)}</div><div>
      <b>系統 #${x.id}</b>${x.alive ? '' : '（絶滅）'}<br>
      ${esc(METABOLISMS[x.mode]?.ja ?? '')}・${tr[T.mem] >= 0.5 ? '細胞膜のある原始細胞' : '膜のない自己複製系（鉱物の表面）'}<br>
      誕生 ${fy(x.born)}${x.kind ? `（${MUT_KIND[x.kind] ?? ''}で）` : x.parent ? '' : '（創始）'}<br>
      ${x.alive ? `数 約 ${x.abundance.toExponential(1)} mol C・${x.cells} セル` : `絶滅 ${fy(x.extinct ?? 0)}：${esc(CAUSES[x.cause] ?? '')}`}<br>
      ${x.peak > 0 ? `<small>最大のとき ${x.peak.toExponential(1)} mol C</small>` : ""}
    </div></div>
    <table class="lo-kin">
      <tr><td>最大の増える速さ</td><td>${k.rmax.toFixed(2)} /年</td></tr>
      <tr><td>収率</td><td>${k.Y.toFixed(2)}</td></tr>
      <tr><td>維持のエネルギー</td><td>${k.maint.toFixed(3)} /年（部品のコスト ×${k.genomeCost.toFixed(2)}）</td></tr>
      <tr><td>基本の死亡</td><td>${k.death.toFixed(3)} /年</td></tr>
      <tr><td>有害な変異の割合</td><td>${(k.mut * 100).toFixed(0)}%（複製1回あたり）</td></tr>
      <tr><td>生きられる温度</td><td>${Tlo.toFixed(0)}〜${Tup.toFixed(0)} ℃</td></tr>
      <tr><td>pH</td><td>${pHlo.toFixed(1)}〜${pHhi.toFixed(1)}</td></tr>
      <tr><td>塩分</td><td>〜${Smax.toFixed(0)} ‰</td></tr>
      <tr><td>紫外線・酸素への耐性</td><td>${(tr[T.uv] * 100).toFixed(0)}・${(tr[T.o2tol] * 100).toFixed(0)}</td></tr>
    </table>
    ${has ? `<details open><summary>遺伝の部品（26）：コピー数 ● と質</summary><table class="lo-genes">${rows}</table>
      <p class="note">コピーの総数 ${cp.reduce((a, b) => a + b, 0)}。重複で効きが増えます（2コピーで×1.5、頭打ち）が、部品ごとに維持のエネルギーがかかります。（潜在）＝持っているが、いまの代謝では使っていない経路（2-12B で使う予定）。</p></details>` : '<p class="note">この記録には遺伝の部品がありません（古い記録）。</p>'}
    <details><summary>祖先と変異の歴史（${anc.length - 1} 回・水平伝播 ${nH} 回）</summary>
      <p>共通祖先（たどれる最も古い系統）：<b>#${root.id}</b>（${fy(root.born)}・${esc(METABOLISMS[root.mode]?.ja ?? '')}）${broken ? '<br><small>それより前の記録は、記録の上限のため整理されました</small>' : ''}</p>
      <ol class="lo-hist">${hist.join('') || '<li>創始の系統（変異の記録なし）</li>'}</ol>
    </details>
  </div>`;
}

/** 顕微鏡風の模式図：その地点の系統を、存在量（対数）に比例した数のローポリの形で描く */
export function openMicro(lineages: CellLineage[], place: string, getTree?: () => Promise<LineageRecord[] | null>) {
  const body = panel('🔬 顕微鏡で見る（模式図）', `${esc(place)}。計算結果を表した模式図で、実際の分子や細胞の形ではありません。丸い膜＝原始細胞、ひも＝膜のない自己複製系。数は存在量の対数に比例。`);
  if (!lineages.length) { body.innerHTML = '<p>ここには生命がいません。</p>'; return; }
  const W = 320, H = 240;
  let svg = `<defs><radialGradient id="lens" cx=".5" cy=".5" r=".55"><stop offset="0" stop-color="#1d3550"/><stop offset="1" stop-color="#0c1726"/></radialGradient></defs><circle cx="${W / 2}" cy="${H / 2}" r="${H / 2 - 4}" fill="url(#lens)" stroke="#2a4a6e" stroke-width="4"/>`;
  let seed = 1;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const total = lineages.reduce((a, b) => a + Math.max(1, Math.log10(Math.max(10, b.individuals))), 0);
  for (const L of lineages.slice(0, 8)) {
    const count = Math.max(1, Math.round(28 * Math.log10(Math.max(10, L.individuals)) / total));
    const col = lineageColor(L.id), mem = L.traits[11] >= 0.5;
    for (let k = 0; k < count; k++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * (H / 2 - 24), cx = W / 2 + Math.cos(a) * r, cy = H / 2 + Math.sin(a) * r, s = 6 + 5 * rnd(), rot = rnd() * 360;
      if (mem) {
        const pts = Array.from({ length: 6 }, (_, q) => { const t = q / 6 * Math.PI * 2; return `${(cx + Math.cos(t) * s).toFixed(1)},${(cy + Math.sin(t) * s).toFixed(1)}`; }).join(' ');
        svg += `<g class="lo-cell" style="animation-delay:${(rnd() * 3).toFixed(2)}s"><polygon points="${pts}" fill="${col}" fill-opacity=".35" stroke="${col}" stroke-width="1.6" transform="rotate(${rot.toFixed(0)} ${cx.toFixed(1)} ${cy.toFixed(1)})"/><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(s * 0.35).toFixed(1)}" fill="${col}"/></g>`;
      } else {
        svg += `<path class="lo-cell" d="M${cx.toFixed(1)},${cy.toFixed(1)} l${(s * 0.8).toFixed(1)},${(-s * 0.4).toFixed(1)} l${(s * 0.6).toFixed(1)},${(s * 0.5).toFixed(1)} l${(s * 0.7).toFixed(1)},${(-s * 0.3).toFixed(1)}" stroke="${col}" stroke-width="2.4" fill="none" stroke-linecap="round" transform="rotate(${rot.toFixed(0)} ${cx.toFixed(1)} ${cy.toFixed(1)})" style="animation-delay:${(rnd() * 3).toFixed(2)}s"/>`;
      }
    }
  }
  body.innerHTML = `<svg class="lo-micro" viewBox="0 0 ${W} ${H}" width="100%">${svg}</svg>
    ${lineages.slice(0, 8).map(L => `<div class="row lo-pick" data-id="${L.id}"><span><i class="lo-dot" style="background:${lineageColor(L.id)}"></i>系統 #${L.id}・${L.traits[11] >= 0.5 ? '原始細胞' : '膜なし'}・${esc(METABOLISMS[L.mode]?.ja ?? '')}</span><b>約 ${L.individuals.toExponential(0).replace('e+', '×10^')} 個</b></div>`).join('')}
    ${getTree ? '<p class="note">系統をタップすると、遺伝の部品・祖先・変異の歴史を見られます。</p>' : ''}`;
  if (getTree) body.querySelectorAll<HTMLElement>('.lo-pick').forEach(r => r.addEventListener('click', () => { void getTree().then(t => openLineage(Number(r.dataset.id), t ?? [])); }));
}
