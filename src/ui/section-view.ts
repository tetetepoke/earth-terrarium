/**
 * 🔎 この場所の内部（Visual Phase 1・海中モードと地下モード）。
 * 選んだ地点の縦の断面を、科学エンジンの計算値から描く。
 * - 海中：海面・表層（0〜200 m）・深層・海底・堆積物、層ごとの生物量と溶けた酸素（生命エンジン）
 * - 地下：堆積物・地殻（種類と厚さ）・モホ面・マントル・火山の活動度・鉱床の深さ
 * 計算していない部分（マントルの中の様子など）は「模式」と書いて区別する。
 */
import type { PointChem } from '../life/engine';
import { METABOLISMS } from '../life/biosphere';
import { METAB_COLORS } from '../render/scenery';
import { escapeHtml } from './format';

export interface SectionData {
  place: string;
  elevation: number;        // m（海面基準）
  waterDepth: number;       // m（0 = 陸）
  seaIce: number;           // m
  sediment: number;         // m（侵食エンジンの堆積物の厚さ）
  crustThickness: number;   // m
  continentality: number;   // 0〜1
  rockName: string;
  rockType: number;
  volcanism: number;        // 0〜1
  seismicity: number;       // N·m/年
  crustAge: number;         // 年
  temperature: number;      // K
  deposits: { name: string; depth: number }[];
  life: PointChem | null;
}

const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
const m = (v: number) => Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} km` : `${Math.round(v)} m`;

export function openSection(d: SectionData, initial: 'ocean' | 'ground') {
  document.querySelector('.section-view')?.remove();
  const el = document.createElement('section');
  el.className = 'panel section-view';
  const hasSea = d.waterDepth > 0;
  el.innerHTML = `<div class="tl-head"><h3>🔎 この場所の内部</h3><button class="x" aria-label="閉じる">✕</button></div>
    <p class="note">${escapeHtml(d.place)}</p>
    <div class="sv-tabs"><button data-t="ocean" ${hasSea ? '' : 'disabled'}>🌊 海の中</button><button data-t="ground">⛏️ 地下</button></div>
    <div class="sv-body"></div>`;
  document.getElementById('ui')?.appendChild(el);
  (el.querySelector('.x') as HTMLElement).onclick = () => el.remove();
  const body = el.querySelector('.sv-body') as HTMLElement;
  const show = (t: 'ocean' | 'ground') => {
    el.querySelectorAll<HTMLButtonElement>('[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    body.innerHTML = t === 'ocean' ? oceanSvg(d) : groundSvg(d);
  };
  el.querySelectorAll<HTMLButtonElement>('[data-t]').forEach(b => b.onclick = () => show(b.dataset.t as 'ocean' | 'ground'));
  show(hasSea && initial === 'ocean' ? 'ocean' : 'ground');
}

/** 海の中：深さ方向は2つの区間（0〜200 m を大きく、その下を縮めて）で描く */
function oceanSvg(d: SectionData) {
  const W = 330, H = 360, top = 30, z200 = 140, floorY = 300, sedH = 26;
  const depth = d.waterDepth, deep = depth > 200;
  const info = d.life?.life;
  const lay = info?.layers ?? [];
  const lineages = info?.lineages ?? [];
  // 層ごとの生物量 [mol C/m²] と代謝の型の内訳
  const per = [0, 1, 2].map(i => lineages.reduce((a, L) => a + (L.layers?.[i] ?? 0), 0));
  const dots = (i: number, y0: number, y1: number) => {
    const tot = per[i]; if (!(tot > 0)) return '';
    const n = Math.round(60 * Math.max(0, Math.min(1, (Math.log10(tot) + 14) / 14)));
    let s = '', seed = 11 + i * 97;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let k = 0; k < n; k++) {
      let u = rnd() * tot, mode = lineages[0].mode;
      for (const L of lineages) { u -= L.layers?.[i] ?? 0; if (u <= 0) { mode = L.mode; break; } }
      s += `<circle cx="${(70 + rnd() * 160).toFixed(1)}" cy="${(y0 + 4 + rnd() * (y1 - y0 - 8)).toFixed(1)}" r="${(2 + rnd() * 2).toFixed(1)}" fill="${hex(METAB_COLORS[mode] ?? 0xffffff)}" opacity=".9"/>`;
    }
    return s;
  };
  const o2 = (i: number) => lay[i] ? `O₂ ${lay[i].o2 > 0 ? lay[i].o2.toExponential(1) : '0'} mol/m²` : '';
  const bio = (i: number) => !d.life ? '生命：情報待ち' : per[i] > 0 ? `生物量 ${per[i].toExponential(1)} mol C/m²` : '生命なし';
  const yDeepBottom = deep ? floorY : top + (z200 - top) * Math.min(1, depth / 200);
  const ice = d.seaIce > 0.01 ? `<rect x="40" y="${top - 8}" width="220" height="8" fill="#e8f6ff" stroke="#fff"/><text x="265" y="${top - 1}" class="sv-l">海氷 ${d.seaIce.toFixed(1)} m</text>` : '';
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" class="sv-svg">
    <rect x="40" y="${top}" width="220" height="${(Math.min(z200, yDeepBottom) - top).toFixed(1)}" fill="#3a9be0"/>
    ${deep ? `<rect x="40" y="${z200}" width="220" height="${floorY - z200}" fill="#1f4f9a"/>` : ''}
    <path d="M40 ${yDeepBottom} L260 ${yDeepBottom} L260 ${yDeepBottom + sedH} L40 ${yDeepBottom + sedH}Z" fill="#c9a46a"/>
    <rect x="40" y="${yDeepBottom + sedH}" width="220" height="${H - yDeepBottom - sedH - 6}" fill="${d.continentality > 0.5 ? '#b47f6e' : '#6f6a86'}"/>
    ${ice}
    ${dots(0, top, Math.min(z200, yDeepBottom))}${deep ? dots(1, z200, floorY) : ''}${dots(2, yDeepBottom + 2, yDeepBottom + sedH)}
    <text x="4" y="${top + 4}" class="sv-l">0 m</text>
    ${deep ? `<text x="4" y="${z200 + 4}" class="sv-l">200 m</text>` : ''}
    <text x="4" y="${yDeepBottom + 4}" class="sv-l">${m(depth)}</text>
    <text x="265" y="${top + 16}" class="sv-l">表層</text><text x="265" y="${top + 30}" class="sv-s">${escapeHtml(bio(0))}</text><text x="265" y="${top + 42}" class="sv-s">${escapeHtml(o2(0))}</text>
    ${deep ? `<text x="265" y="${z200 + 18}" class="sv-l">深層</text><text x="265" y="${z200 + 32}" class="sv-s">${escapeHtml(bio(1))}</text><text x="265" y="${z200 + 44}" class="sv-s">${escapeHtml(o2(1))}</text>` : ''}
    <text x="265" y="${yDeepBottom + 14}" class="sv-l">堆積物</text><text x="265" y="${yDeepBottom + 27}" class="sv-s">${escapeHtml(bio(2))}</text>
    <text x="45" y="${H - 12}" class="sv-l" fill="#fff">${escapeHtml(d.rockName)}</text>
  </svg>`;
  const legend = [...new Set(lineages.map(L => L.mode))].map(k => `<span><i style="background:${hex(METAB_COLORS[k] ?? 0xffffff)}"></i>${escapeHtml(METABOLISMS[k]?.short ?? '')}</span>`).join('');
  return `${svg}<div class="sv-legend">${legend || (d.life ? '<span>この場所の海にはまだ生命がいません</span>' : '<span>生命エンジンの答えが来ませんでした（計算が忙しいときは、時間を止めてからもう一度開いてください）</span>')}</div>
    <p class="note">水深・海氷は環境エンジン、層ごとの生物量・酸素は生命エンジンの計算値（表層は水深 200 m まで、堆積物は海底の 10 cm）。点の位置は模式で、数は生物量の対数に比例。深さの目盛りは 200 m を境に縮めています。堆積物の厚さ（侵食エンジン）：${m(d.sediment)}。</p>`;
}

/** 地下：地表から地殻の底（モホ面）とその下のマントルの上部まで */
function groundSvg(d: SectionData) {
  const W = 330, H = 380, top = 40;
  const total = Math.max(d.crustThickness * 1.35, 20000);
  const y = (z: number) => top + (H - top - 10) * Math.min(1, z / total);
  const sed = Math.min(d.sediment, d.crustThickness * 0.5);
  const water = d.waterDepth > 0 ? Math.min(d.waterDepth, total * 0.25) : 0;
  const crustCol = d.continentality > 0.5 ? '#c98f72' : '#6f6a86';
  const magma = d.volcanism > 0.15;
  const arc = d.rockType === 2;
  const deps = d.deposits.filter(x => x.depth < d.crustThickness).slice(0, 6);
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" class="sv-svg">
    ${water ? `<rect x="40" y="${top - 18}" width="220" height="18" fill="#3a9be0"/><text x="265" y="${top - 6}" class="sv-s">海 ${m(d.waterDepth)}</text>` : `<rect x="40" y="${top - 4}" width="220" height="4" fill="#9fd36a" opacity="0"/>`}
    <rect x="40" y="${top}" width="220" height="${(y(sed) - top).toFixed(1)}" fill="#d9b77a"/>
    <rect x="40" y="${y(sed)}" width="220" height="${(y(d.crustThickness) - y(sed)).toFixed(1)}" fill="${crustCol}"/>
    <rect x="40" y="${y(d.crustThickness)}" width="220" height="${(H - 10 - y(d.crustThickness)).toFixed(1)}" fill="#7a3b4a" opacity=".85"/>
    <line x1="40" y1="${y(d.crustThickness)}" x2="260" y2="${y(d.crustThickness)}" stroke="#fff" stroke-dasharray="4 3"/>
    ${arc ? `<path d="M40 ${y(d.crustThickness * 0.9)} Q140 ${y(d.crustThickness * 1.05)} 250 ${H - 14}" stroke="#2f3b66" stroke-width="16" fill="none" opacity=".75"/><text x="60" y="${y(d.crustThickness * 1.15)}" class="sv-s">沈み込むプレート（模式）</text>` : ''}
    ${magma ? `<path d="M150 ${H - 12} C140 ${y(d.crustThickness)} 160 ${y(d.crustThickness * 0.5)} 150 ${top}" stroke="#ff6a2a" stroke-width="${(3 + d.volcanism * 9).toFixed(1)}" fill="none" opacity=".9"/><circle cx="150" cy="${y(d.crustThickness * 0.6)}" r="${(6 + d.volcanism * 10).toFixed(1)}" fill="#ff8a3a" opacity=".85"/>` : ''}
    ${deps.map((x, i) => `<g><polygon points="${(60 + i * 30)},${y(x.depth) - 6} ${(66 + i * 30)},${y(x.depth)} ${(60 + i * 30)},${y(x.depth) + 6} ${(54 + i * 30)},${y(x.depth)}" fill="#ffd34a" stroke="#fff"/></g>`).join('')}
    <text x="4" y="${top + 4}" class="sv-l">地表</text>
    <text x="265" y="${(top + y(sed)) / 2 + 4}" class="sv-s">堆積物 ${m(d.sediment)}</text>
    <text x="265" y="${(y(sed) + y(d.crustThickness)) / 2}" class="sv-l">地殻 ${m(d.crustThickness)}</text>
    <text x="265" y="${(y(sed) + y(d.crustThickness)) / 2 + 14}" class="sv-s">${escapeHtml(d.continentality > 0.5 ? '大陸地殻' : '海洋地殻')}</text>
    <text x="4" y="${y(d.crustThickness) + 4}" class="sv-l">モホ面</text>
    <text x="265" y="${H - 30}" class="sv-l">マントル</text><text x="265" y="${H - 17}" class="sv-s">（模式）</text>
  </svg>`;
  const age = d.crustAge > 0 ? `地殻の年齢 ${(d.crustAge / 1e6).toFixed(0)} 百万年・` : '';
  return `${svg}
    <div class="sv-legend"><span><i style="background:#d9b77a"></i>堆積物</span><span><i style="background:${crustCol}"></i>${escapeHtml(d.rockName)}</span>${magma ? '<span><i style="background:#ff6a2a"></i>マグマの通り道（模式）</span>' : ''}${deps.length ? '<span><i style="background:#ffd34a"></i>鉱床</span>' : ''}</div>
    ${deps.length ? `<p class="note">鉱床：${deps.map(x => `${escapeHtml(x.name)}（${m(x.depth)}）`).join('・')}</p>` : ''}
    <p class="note">堆積物の厚さ・地殻の厚さと種類・岩石・${age}火山の活動度 ${(d.volcanism * 100).toFixed(0)}%・鉱床の深さは科学エンジンの計算値。マントルの中、マグマの通り道の形、沈み込むプレートの形は計算していない模式です（マグマは火山の活動度が高い所、沈み込むプレートは火山弧の岩のある所だけに描きます）。深さの目盛りは一様です。</p>`;
}
