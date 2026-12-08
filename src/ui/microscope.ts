/**
 * 🔬 顕微鏡の視点（Visual Phase 1・視点の段階 6）。
 * 生命エンジンが計算したその場所の系統（代謝の型・存在量・膜の有無・層）を、動く模式図で見せる。
 * 形は代謝の型ごとの表示用の形で、実際の細胞の形の再現ではない。生命がいなければ微生物は描かない。
 */
import type { PointChem } from '../life/engine';
import { METABOLISMS } from '../life/biosphere';
import { METAB_COLORS } from '../render/scenery';
import { escapeHtml } from './format';

const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
/** 代謝の型ごとの表示の形：0 球, 1 棒, 2 らせん, 3 糸（つながった細胞） */
const SHAPE = [0, 1, 0, 1, 2, 3, 1, 1, 0, 2];

interface Cell { x: number; y: number; a: number; s: number; vx: number; vy: number; va: number; mode: number; mem: boolean; color: string; phase: number }

let raf = 0;
export function closeMicroscope() { cancelAnimationFrame(raf); document.querySelector('.micro-view')?.remove(); }

export function openMicroscope(info: PointChem | null, place: string, waterKind: string) {
  closeMicroscope();
  const el = document.createElement('section');
  el.className = 'micro-view';
  const lineages = info?.life?.lineages ?? [];
  const total = lineages.reduce((a, L) => a + L.biomass, 0);
  const rows = lineages.slice(0, 8).map(L => {
    const m = METABOLISMS[L.mode];
    const lay = L.layers ?? [0, 0, 0];
    const where = ['表層', '深層', '堆積物'].filter((_, i) => lay[i] > 0.05 * (lay[0] + lay[1] + lay[2])).join('・');
    return `<div class="mv-row"><i style="background:${hex(METAB_COLORS[L.mode] ?? 0xffffff)}"></i><span>${escapeHtml(m?.short ?? '?')}<small>系統 #${L.id}・${escapeHtml(where || '—')}</small></span><b>${(L.biomass / Math.max(1e-30, total) * 100).toFixed(0)}%</b></div>`;
  }).join('');
  const chem = !lineages.length && info ? info.conc.filter(c => c.molL > 1e-12).sort((a, b) => b.molL - a.molL).slice(0, 5) : [];
  el.innerHTML = `<div class="mv-head"><h3>🔬 顕微鏡（模式図）</h3><button class="x" aria-label="閉じる">✕</button></div>
    <p class="mv-place">${escapeHtml(place)}・${escapeHtml(waterKind)}</p>
    <canvas class="mv-lens" width="640" height="640"></canvas>
    <div class="mv-list">${lineages.length ? rows : info ? `<p><b>ここにはまだ生命がいません。</b>見えているのは水に溶けた分子の模式です。</p>${chem.map(c => `<div class="mv-row"><i style="background:#9fd8ff"></i><span>${escapeHtml(c.ja)}</span><b>${c.molL.toExponential(1)} mol/L</b></div>`).join('')}` : '<p>生命エンジンの情報を待っています…</p>'}</div>
    <p class="note">生命エンジンが計算した系統（代謝の型・量・膜の有無）を表した模式図です。形は代謝の型ごとの表示用の形で、実際の細胞の形や大きさの再現ではありません。数は存在量の対数に比例します。</p>`;
  document.getElementById('ui')?.appendChild(el);
  (el.querySelector('.x') as HTMLElement).onclick = closeMicroscope;
  const cv = el.querySelector('canvas') as HTMLCanvasElement, g = cv.getContext('2d')!;
  const W = cv.width, R = W / 2 - 14;
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const cells: Cell[] = [];
  if (lineages.length) {
    const wts = lineages.slice(0, 8).map(L => Math.max(1, Math.log10(Math.max(10, L.individuals))));
    const sum = wts.reduce((a, b) => a + b, 0);
    lineages.slice(0, 8).forEach((L, i) => {
      const n = Math.max(2, Math.round(70 * wts[i] / sum));
      for (let k = 0; k < n; k++) {
        const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * (R - 30);
        cells.push({ x: W / 2 + Math.cos(a) * r, y: W / 2 + Math.sin(a) * r, a: rnd() * 6.28, s: 9 + rnd() * 7, vx: (rnd() - 0.5) * 0.25, vy: (rnd() - 0.5) * 0.25, va: (rnd() - 0.5) * 0.01, mode: L.mode, mem: (L.traits?.[11] ?? 1) >= 0.5, color: hex(METAB_COLORS[L.mode] ?? 0xffffff), phase: rnd() * 6.28 });
      }
    });
  } else if (chem.length) {
    for (let k = 0; k < 90; k++) { const a = rnd() * 6.28, r = Math.sqrt(rnd()) * (R - 20); cells.push({ x: W / 2 + Math.cos(a) * r, y: W / 2 + Math.sin(a) * r, a: 0, s: 2 + rnd() * 2, vx: (rnd() - 0.5) * 0.6, vy: (rnd() - 0.5) * 0.6, va: 0, mode: -1, mem: false, color: '#bfe6ff', phase: 0 }); }
  }
  const bg = waterKind.includes('海') ? ['#1e4a7a', '#0b1d38'] : waterKind.includes('湖') ? ['#1f5a6a', '#0b2430'] : ['#4a3a2a', '#1d150e'];
  const draw = (t: number) => {
    g.clearRect(0, 0, W, W);
    g.save(); g.beginPath(); g.arc(W / 2, W / 2, R, 0, Math.PI * 2); g.clip();
    const grd = g.createRadialGradient(W / 2, W / 2, R * 0.1, W / 2, W / 2, R); grd.addColorStop(0, bg[0]); grd.addColorStop(1, bg[1]);
    g.fillStyle = grd; g.fillRect(0, 0, W, W);
    for (const c of cells) {
      c.x += c.vx; c.y += c.vy; c.a += c.va;
      const dx = c.x - W / 2, dy = c.y - W / 2; if (dx * dx + dy * dy > (R - 20) ** 2) { c.vx = -c.vx; c.vy = -c.vy; }
      g.save(); g.translate(c.x, c.y); g.rotate(c.a);
      if (c.mode < 0) { g.fillStyle = c.color; g.globalAlpha = 0.7; g.beginPath(); g.arc(0, 0, c.s, 0, 6.28); g.fill(); g.restore(); continue; }
      const sh = SHAPE[c.mode] ?? 0, wob = Math.sin(t / 600 + c.phase) * 0.08;
      g.fillStyle = c.color + '88'; g.strokeStyle = c.color; g.lineWidth = 2.2;
      g.beginPath();
      if (sh === 0) g.ellipse(0, 0, c.s * (1 + wob), c.s * (0.9 - wob), 0, 0, 6.28);
      else if (sh === 1) g.roundRect(-c.s * 1.5, -c.s * 0.55, c.s * 3, c.s * 1.1, c.s * 0.55);
      else if (sh === 2) { g.moveTo(-c.s * 1.6, 0); for (let k = 0; k <= 12; k++) { const x = -c.s * 1.6 + k * c.s * 0.27; g.lineTo(x, Math.sin(k * 1.1 + t / 400) * c.s * 0.35); } }
      else { for (let k = 0; k < 4; k++) { g.moveTo(k * c.s * 1.25 + c.s * 0.6, 0); g.arc(k * c.s * 1.25, 0, c.s * 0.6, 0, 6.28); } }
      if (sh === 2) { g.lineWidth = c.s * 0.5; g.stroke(); }
      else { if (!c.mem) g.fillStyle = c.color + '33'; g.fill(); g.setLineDash(c.mem ? [] : [4, 3]); g.stroke(); g.setLineDash([]); }
      g.restore();
    }
    g.restore();
    g.lineWidth = 14; g.strokeStyle = '#26384f'; g.beginPath(); g.arc(W / 2, W / 2, R + 4, 0, 6.28); g.stroke();
    raf = requestAnimationFrame(draw);
  };
  raf = requestAnimationFrame(draw);
}
