/**
 * 生命観察（Phase 2-3）：系統樹と顕微鏡風の模式図。
 * 顕微鏡風の画面は分子の構造を再現したものではなく、計算結果（系統・存在量・膜の有無・代謝の型）を表した模式図。
 */
import type { LineageRecord, CellLineage } from '../life/biosphere';
import { CAUSES, METABOLISMS, TRAIT_JA } from '../life/biosphere';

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

/** 系統樹：横が時間、縦が系統。生きている系統は色つき、絶滅した系統は灰色。共通祖先までつながる */
export function openTree(tree: LineageRecord[]) {
  const body = panel('🌳 生命の系統樹', '横は時間、線は系統（親から子へ）。色つき＝いま生きている、灰色＝絶滅（理由はタップで）。形質の違いが小さい系統は計算の都合でまとめることがあります。');
  if (!tree.length) { body.innerHTML = '<p>まだ系統がありません（最初の自己複製系が生まれると記録されます）。</p>'; return; }
  const byId = new Map(tree.map(x => [x.id, x]));
  const kids = new Map<number, LineageRecord[]>();
  for (const x of tree) { const p = byId.has(x.parent) ? x.parent : 0; if (!kids.has(p)) kids.set(p, []); kids.get(p)!.push(x); }
  // 縦の順番：深さ優先
  const order: LineageRecord[] = [];
  const walk = (p: number) => { for (const k of (kids.get(p) ?? []).sort((a, b) => a.born - b.born)) { order.push(k); walk(k.id); } };
  walk(0);
  const tMax = Math.max(...tree.map(x => x.extinct ?? x.born), ...tree.map(x => x.born)) || 1, tMin = Math.min(...tree.map(x => x.born));
  const rows = order.length, W = 340, rowH = Math.max(6, Math.min(16, 520 / rows)), H = rows * rowH + 20;
  const X = (t: number) => 8 + (t - tMin) / Math.max(1, tMax - tMin) * (W - 16);
  const yOf = new Map(order.map((x, i) => [x.id, 10 + i * rowH]));
  const now = Math.max(tMax, ...tree.filter(x => x.alive).map(x => x.born));
  let svg = '';
  for (const x of order) {
    const y = yOf.get(x.id)!, x0 = X(x.born), x1 = X(x.alive ? now : x.extinct ?? x.born);
    const col = x.alive ? lineageColor(x.id) : '#7d8796';
    const p = byId.get(x.parent);
    if (p) svg += `<path d="M${X(x.born).toFixed(1)},${yOf.get(p.id)!.toFixed(1)}V${y.toFixed(1)}" stroke="${col}" stroke-width="1" fill="none" opacity=".6"/>`;
    svg += `<line x1="${x0.toFixed(1)}" y1="${y}" x2="${Math.max(x0 + 2, x1).toFixed(1)}" y2="${y}" stroke="${col}" stroke-width="${x.alive ? 3 : 2}" stroke-linecap="round" data-id="${x.id}"/>`;
    if (x.mode === 1) svg += `<circle cx="${x0.toFixed(1)}" cy="${y}" r="2.5" fill="${col}"/>`;
  }
  body.innerHTML = `<svg class="lo-tree" viewBox="0 0 ${W} ${H}" width="100%">${svg}</svg>
    <div class="row"><small>${fy(tMin)}</small><small>${fy(now)}</small></div>
    <p class="note">● ＝ 水素で生きる独立栄養（アセトゲン型）、線だけ ＝ 発酵型の従属栄養。記録 ${tree.length} 系統（生きている ${tree.filter(x => x.alive).length}）。</p>
    <div class="lo-detail"></div>`;
  const detail = body.querySelector('.lo-detail') as HTMLElement;
  body.querySelectorAll<SVGLineElement>('line[data-id]').forEach(l => l.addEventListener('click', () => {
    const x = byId.get(Number(l.dataset.id))!;
    detail.innerHTML = lineageHtml(x);
  }));
  detail.innerHTML = lineageHtml(order.find(x => x.alive) ?? order[0]);
}

function lineageHtml(x: LineageRecord) {
  const top = x.traits.map((v, i) => [TRAIT_JA[i], v] as const).sort((a, b) => b[1] - a[1]).slice(0, 4);
  return `<div class="lo-card" style="border-color:${x.alive ? lineageColor(x.id) : '#7d8796'}">
    <b>系統 #${x.id}</b>${x.parent ? `（親 #${x.parent}）` : '（共通祖先・最初の自己複製系）'}<br>
    ${esc(METABOLISMS[x.mode]?.ja ?? '')}・${x.traits[11] >= 0.5 ? '細胞膜のある原始細胞' : '膜のない自己複製系（鉱物の表面）'}<br>
    誕生 ${fy(x.born)}・${x.alive ? `いま ${x.abundance.toExponential(1)} mol C・${x.cells} セル` : `絶滅 ${fy(x.extinct ?? 0)}：${esc(CAUSES[x.cause] ?? '')}`}<br>
    強い形質：${top.map(([n, v]) => `${n} ${(v * 100).toFixed(0)}`).join('・')}
    ${x.mergedInto === -2 ? '<br><small>遺伝情報の欠失で生まれた系統</small>' : x.mergedInto === -3 ? '<br><small>代謝の型が変わって生まれた系統</small>' : ''}
  </div>`;
}

/** 顕微鏡風の模式図：その地点の系統を、存在量（対数）に比例した数のローポリの形で描く */
export function openMicro(lineages: CellLineage[], place: string) {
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
    ${lineages.slice(0, 8).map(L => `<div class="row"><span><i class="lo-dot" style="background:${lineageColor(L.id)}"></i>系統 #${L.id}・${L.traits[11] >= 0.5 ? '原始細胞' : '膜なし'}・${esc(METABOLISMS[L.mode]?.ja ?? '')}</span><b>約 ${L.individuals.toExponential(0).replace('e+', '×10^')} 個</b></div>`).join('')}`;
}
