// 地図の描画（G2-1）：右上のミニマップ、家への向きと距離、全画面の地図。
// 地形は地球シミュレーターの地域（Region の高さ・水）をそのまま色にする。全体図は最初に開いたときに一度だけ描いて覚える。
// 拡大したときと、ミニマップは、その範囲だけ Region.heightAt で細かく描き直す（必要な範囲だけ）。
import type { Game } from './game';
import type { Region } from './world';
import { FOG_N, PIN_ICONS, type PinIcon } from './map';

const $ = (id: string) => document.getElementById(id)!;

/** 高さ m・水・陰影（−1〜1）から色（ポップなローポリの色合い） */
function landColor(h: number, water: number, shade: number): [number, number, number] {
  if (water === 1 || h < 0) { const d = Math.min(1, -h / 400); return [Math.round(78 - 40 * d), Math.round(156 - 50 * d), Math.round(214 - 40 * d)]; }
  if (water) return [86, 170, 226];
  const stops: [number, [number, number, number]][] = [[0, [214, 205, 150]], [40, [128, 190, 96]], [500, [96, 160, 78]], [1200, [150, 150, 96]], [2000, [160, 140, 120]], [3000, [205, 205, 210]], [4200, [250, 250, 252]]];
  let c = stops[stops.length - 1][1];
  for (let k = 1; k < stops.length; k++) if (h < stops[k][0]) { const [h0, a] = stops[k - 1], [h1, b] = stops[k]; const t = (h - h0) / (h1 - h0); c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; break; }
  const f = 1 + shade * 0.35;
  return [Math.min(255, Math.round(c[0] * f)), Math.min(255, Math.round(c[1] * f)), Math.min(255, Math.round(c[2] * f))];
}

/** 地域全体の地図（格子 2 点ごと、約 512×512）。一度だけ作る */
let worldCanvas: HTMLCanvasElement | null = null;
export function worldMap(r: Region): HTMLCanvasElement {
  if (worldCanvas) return worldCanvas;
  const S = 2, W = Math.ceil(r.N / S), c = document.createElement('canvas'); c.width = c.height = W;
  const ctx = c.getContext('2d')!, img = ctx.createImageData(W, W);
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const gi = i * S, gj = j * S, h = r.gridHeight(gi, gj);
    const shade = Math.max(-1, Math.min(1, ((r.gridHeight(gi - S, gj - S) - r.gridHeight(gi + S, gj + S)) / (r.step * S)) * 1.6));
    const [R, G, B] = landColor(h, r.gridWater(gi, gj), shade), o = (j * W + i) * 4;
    img.data[o] = R; img.data[o + 1] = G; img.data[o + 2] = B; img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return (worldCanvas = c);
}

/** 範囲 (x0, z0)〜(x1, z1) を w×h ドットで細かく描く（Region.heightAt と資源の点） */
function detailMap(game: Game, x0: number, z0: number, x1: number, z1: number, w: number, h: number, dots = true): HTMLCanvasElement {
  const r = game.region, c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d')!, img = ctx.createImageData(w, h);
  const sx = (x1 - x0) / w, sz = (z1 - z0) / h, e = Math.max(sx, 6), band = sx < 8 ? 10 : sx < 40 ? 25 : 50;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = x0 + (i + 0.5) * sx, z = z0 + (j + 0.5) * sz, h0 = r.heightAt(x, z), hh = Math.floor(h0 / band) * band;   // 高さを段にする（等高線のような段々）
    const wk = r.waterAt(x, z), water = wk === 'sea' ? 1 : wk ? 2 : 0;
    const shade = Math.max(-1, Math.min(1, ((r.heightAt(x - e, z - e) - r.heightAt(x + e, z + e)) / (2 * e)) * 2.2));
    const [R, G, B] = landColor(hh, water, shade), o = (j * w + i) * 4;
    img.data[o] = R; img.data[o + 1] = G; img.data[o + 2] = B; img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  // 木・やぶ・石（その範囲が広すぎないときだけ）
  if (dots && x1 - x0 < 900) {
    const col: Record<string, string> = { tree: '#2f6b3a', fruit_tree: '#3d5a2a', palm: '#4a7a3a', bush: '#4e8f3d', stone: '#8a8a86', flint: '#5c7fb8', boulder: '#77746e', herb: '#5f9a4a', grass: '#a3b768' };
    for (const n of r.nodesNear((x0 + x1) / 2, (z0 + z1) / 2, (x1 - x0) / 2)) {
      if (n.kind === 'grass') continue;
      ctx.fillStyle = col[n.kind] ?? '#555';
      const px = (n.x - x0) / sx, pz = (n.z - z0) / sz, rr = n.kind === 'tree' || n.kind === 'fruit_tree' ? 1.6 : 1.1;
      ctx.beginPath(); ctx.arc(px, pz, rr, 0, Math.PI * 2); ctx.fill();
    }
  }
  return c;
}

export interface Marker { kind: 'home' | 'shelter' | 'cabin' | 'storage' | 'bed' | 'fire' | 'pin' | 'fence' | 'farm' | 'workbench' | 'pen' | 'trap' | 'person'; x: number; z: number; icon: string; id: number }
/** 地図に出す印（家・小屋・物置・寝床・焚き火・目印） */
export function markers(game: Game): Marker[] {
  const m: Marker[] = [];
  for (const p of game.placed) {
    if (p.kind === 'fence') continue;
    const icon = p.kind === 'shelter' ? '🛖' : p.kind === 'cabin' ? '🏠' : p.kind === 'storage' ? '📦' : p.kind === 'bed' ? '🛏️' : p.kind === 'farm' ? (p.crop?.growth && p.crop.growth >= 1 ? '🫐' : '🌱') : p.kind === 'workbench' ? '🪚' : p.kind === 'pen' ? '🐐' : p.kind === 'trap' ? '🪤' : '▪️';
    m.push({ kind: p.kind as Marker['kind'], x: p.x, z: p.z, icon, id: p.id });
  }
  for (const f of game.fires) m.push({ kind: 'fire', x: f.x, z: f.z, icon: f.lit ? '🔥' : '🪵', id: f.id });
  for (const p of game.map.pins) m.push({ kind: 'pin', x: p.x, z: p.z, icon: p.icon, id: p.id });
  for (const p of game.people.people) if (p.met && p.alive) m.push({ kind: 'person', x: p.x, z: p.z, icon: p.role === 'resident' ? '🧑‍🌾' : p.role === 'wild' ? '👤' : '🧑', id: p.id });
  const h = game.map.home; if (h) m.push({ kind: 'home', x: h.x, z: h.z, icon: '🏠', id: h.placedId ?? -1 });
  return m;
}

export function fmtDist(m: number) { return m < 1000 ? `${Math.round(m / 5) * 5} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`; }

function drawPlayer(ctx: CanvasRenderingContext2D, x: number, y: number, facing: number, size: number, camYaw?: number) {
  // facing・camYaw は x 東・z 南の平面で、0 が南（+z）向き。地図は上が北
  if (camYaw !== undefined) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI - camYaw);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 3.2); g.addColorStop(0, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, size * 3.2, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI - facing);
  ctx.beginPath(); ctx.moveTo(0, -size); ctx.lineTo(size * 0.72, size * 0.8); ctx.lineTo(0, size * 0.4); ctx.lineTo(-size * 0.72, size * 0.8); ctx.closePath();
  ctx.fillStyle = '#ffd34d'; ctx.strokeStyle = '#3a2a10'; ctx.lineWidth = Math.max(1.5, size * 0.18); ctx.fill(); ctx.stroke();
  ctx.restore();
}
function drawIcon(ctx: CanvasRenderingContext2D, icon: string, x: number, y: number, size: number, ring = false) {
  ctx.save();
  if (ring) { ctx.fillStyle = 'rgba(255,248,230,.92)'; ctx.strokeStyle = '#c8962e'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, size * 0.72, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  ctx.font = `${size}px system-ui, "Apple Color Emoji", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(icon, x, y + size * 0.05);
  ctx.restore();
}

/** 集落の範囲（円）と名前 */
function drawVillage(ctx: CanvasRenderingContext2D, game: Game, toPx: (x: number, z: number) => readonly [number, number], k: number, label: boolean, fs: number) {
  const v = game.village; if (!v) return;
  const [x, y] = toPx(v.x, v.z), rr = v.r * k;
  ctx.save();
  ctx.fillStyle = 'rgba(255, 214, 120, .16)'; ctx.strokeStyle = 'rgba(255, 214, 120, .9)'; ctx.lineWidth = Math.max(1.5, fs * 0.12); ctx.setLineDash([fs * 0.5, fs * 0.35]);
  ctx.beginPath(); ctx.arc(x, y, Math.max(rr, fs * 0.6), 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
  if (label) {
    ctx.font = `800 ${fs}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.lineWidth = fs * 0.28; ctx.strokeStyle = 'rgba(40,28,10,.85)'; ctx.fillStyle = '#ffe39a';
    const ty = y - Math.max(rr, fs * 0.6) - fs * 0.2; ctx.strokeText(v.name, x, ty); ctx.fillText(v.name, x, ty);
  }
  ctx.restore();
}

// ================= ミニマップ（右上、北が上） =================
export class MiniMap {
  readonly canvas = $('miniMap') as HTMLCanvasElement;
  private ctx = this.canvas.getContext('2d')!;
  private bg: HTMLCanvasElement | null = null;
  private bgAt = { x: 1e9, z: 1e9, rev: -1 };
  /** ミニマップの半径 m */
  range = 260;
  private dpr = Math.min(2, devicePixelRatio || 1);
  constructor(private game: Game, onOpen: () => void) {
    const css = 112; this.canvas.width = this.canvas.height = Math.round(css * this.dpr);
    $('miniWrap').addEventListener('click', onOpen);
  }
  draw(camYaw: number) {
    const g = this.game, P = g.player, W = this.canvas.width, ctx = this.ctx, R = this.range, k = W / (2 * R);
    // 地形は 15 m 動いたときだけ描き直す（周囲を少し広めに描いておく）
    if (!this.bg || Math.hypot(P.x - this.bgAt.x, P.z - this.bgAt.z) > 15 || this.bgAt.rev !== g.map.rev) {
      const RR = R * 1.25, N = 72;
      this.bg = detailMap(g, P.x - RR, P.z - RR, P.x + RR, P.z + RR, N, N);
      this.bgAt = { x: P.x, z: P.z, rev: g.map.rev };
    }
    ctx.save(); ctx.clearRect(0, 0, W, W);
    ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2, 0, Math.PI * 2); ctx.clip();
    const RR = R * 1.25, sz = 2 * RR * k;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.bg, W / 2 + (this.bgAt.x - RR - P.x) * k, W / 2 + (this.bgAt.z - RR - P.z) * k, sz, sz);
    const toPx = (x: number, z: number) => [W / 2 + (x - P.x) * k, W / 2 + (z - P.z) * k] as const;
    const isz = 15 * this.dpr;
    drawVillage(ctx, g, toPx, k, false, 10 * this.dpr);
    for (const m of markers(g)) {
      if (m.kind === 'home') continue;
      const [x, y] = toPx(m.x, m.z); if (Math.hypot(x - W / 2, y - W / 2) > W / 2 - 4) continue;
      drawIcon(ctx, m.icon, x, y, isz * (m.kind === 'pin' ? 0.95 : 0.85));
    }
    // 家：範囲の外なら縁に出す
    const h = g.map.home;
    if (h) {
      let [x, y] = toPx(h.x, h.z); const d = Math.hypot(x - W / 2, y - W / 2), lim = W / 2 - isz * 0.62;
      if (d > lim) { x = W / 2 + (x - W / 2) / d * lim; y = W / 2 + (y - W / 2) / d * lim; }
      drawIcon(ctx, '🏠', x, y, isz * 0.85, true);
    }
    drawPlayer(ctx, W / 2, W / 2, P.facing, 8 * this.dpr, camYaw);
    ctx.restore();
    // 北の印
    ctx.fillStyle = '#fff'; ctx.font = `bold ${10 * this.dpr}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 3 * this.dpr; ctx.strokeText('N', W / 2, 3 * this.dpr); ctx.fillText('N', W / 2, 3 * this.dpr);
    // 家への向きと距離（矢印は画面の上＝カメラの前）
    const hv = g.map.homeVector(P.x, P.z), chip = $('homeChip');
    if (!hv) chip.hidden = true;
    else {
      chip.hidden = false;
      const near = hv.dist < 6;
      // カメラの前（camYaw：0 が南）から見た家の向き
      const rel = hv.dir - (Math.PI - camYaw);
      (chip.querySelector('i') as HTMLElement).style.transform = `rotate(${rel}rad)`;
      chip.querySelector('i')!.textContent = near ? '' : '⬆';
      chip.querySelector('span')!.textContent = near ? '家' : fmtDist(hv.dist);
    }
  }
}

// ================= 全画面の地図（ポーチの「地図」） =================
type Sel = { kind: 'marker'; m: Marker } | { kind: 'point'; x: number; z: number } | null;
export class FullMap {
  private cv = $('mapCanvas') as HTMLCanvasElement;
  private ctx = this.cv.getContext('2d')!;
  /** 中心（m）と縮尺（ドット/m、CSS ドット） */
  cx = 0; cz = 0; scale = 0.05;
  private dpr = Math.min(2, devicePixelRatio || 1);
  private detail: { c: HTMLCanvasElement; x0: number; z0: number; x1: number; z1: number; s: number } | null = null;
  private detailTimer = 0;
  private fog: HTMLCanvasElement | null = null; private fogRev = -1;
  private sel: Sel = null;
  pinMode = false;
  pinIcon: PinIcon = '📍';
  /** 家・目印が変わったとき（main.ts で保存する） */
  onChange: () => void = () => {};
  private raf = 0;
  constructor(private game: Game) {
    this.bindGestures();
    $('mapHere').onclick = () => { this.center(game.player.x, game.player.z); };
    $('mapHomeGo').onclick = () => { const h = game.map.home; if (h) { this.center(h.x, h.z); this.sel = { kind: 'marker', m: markers(game).find(m => m.kind === 'home')! }; this.panel(); } };
    $('mapIn').onclick = () => this.zoomAt(1.6, this.w / 2, this.h / 2);
    $('mapOut').onclick = () => this.zoomAt(1 / 1.6, this.w / 2, this.h / 2);
    $('mapPin').onclick = () => { this.pinMode = !this.pinMode; this.sel = null; this.panel(); this.ui(); };
    $('mapSetHome').onclick = () => { game.map.setHome(game.player.x, game.player.z); game.say('🏠 今いる場所を家にした'); this.onChange(); this.sel = null; this.panel(); this.request(); };
    $('mapIcons').innerHTML = PIN_ICONS.map(i => `<button data-ic="${i}">${i}</button>`).join('');
    $('mapIcons').addEventListener('click', e => { const b = (e.target as HTMLElement).closest('button'); if (!b) return; this.pinIcon = b.dataset.ic as PinIcon; this.ui(); });
    $('mapSheet').addEventListener('click', e => this.sheetAction(e));
  }
  private get w() { return this.cv.clientWidth; } private get h() { return this.cv.clientHeight; }
  /** 開いたとき：今いる所を中心に、まわり 1.5 km ほどが見える縮尺 */
  open() {
    if (!this.cv.clientWidth) { requestAnimationFrame(() => this.open()); return; }
    this.resize(); this.detail = null;
    this.center(this.game.player.x, this.game.player.z);
    this.scale = Math.min(this.w, this.h) / 3000;
    this.sel = null; this.pinMode = false; this.panel(); this.ui(); this.request();
  }
  resize() { const w = this.cv.clientWidth, h = this.cv.clientHeight; this.cv.width = Math.round(w * this.dpr); this.cv.height = Math.round(h * this.dpr); this.request(); }
  center(x: number, z: number) { this.cx = x; this.cz = z; this.request(); }
  private clampView() {
    const e = this.game.region.extent; this.cx = Math.max(-e, Math.min(e, this.cx)); this.cz = Math.max(-e, Math.min(e, this.cz));
    const minS = Math.min(this.w, this.h) / (2 * e) * 0.9; this.scale = Math.max(minS, Math.min(2.5, this.scale));
  }
  zoomAt(f: number, px: number, py: number) {
    const [x, z] = this.toWorld(px, py); this.scale *= f; this.clampView();
    const [x2, z2] = this.toWorld(px, py); this.cx += x - x2; this.cz += z - z2; this.request();
  }
  toWorld(px: number, py: number) { return [this.cx + (px - this.w / 2) / this.scale, this.cz + (py - this.h / 2) / this.scale] as const; }
  toPx(x: number, z: number) { return [this.w / 2 + (x - this.cx) * this.scale, this.h / 2 + (z - this.cz) * this.scale] as const; }
  request() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }

  private bindGestures() {
    const pts = new Map<number, { x: number; y: number }>();
    let moved = 0, pinch = 0, last: { x: number; y: number } | null = null;
    const cv = this.cv;
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY }); moved = 0; last = { x: e.offsetX, y: e.offsetY }; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); } });
    cv.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return;
      const p = pts.get(e.pointerId)!, dx = e.offsetX - p.x, dy = e.offsetY - p.y; p.x = e.offsetX; p.y = e.offsetY;
      if (pts.size === 1) { this.cx -= dx / this.scale; this.cz -= dy / this.scale; moved += Math.abs(dx) + Math.abs(dy); this.clampView(); this.request(); }
      else if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch > 0) this.zoomAt(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2); pinch = d; moved += 99; }
    });
    const up = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId);
      if (pts.size === 0 && moved < 8 && last) this.tap(last.x, last.y);
      if (pts.size < 2) pinch = 0;
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', e => { e.preventDefault(); this.zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.offsetX, e.offsetY); }, { passive: false });
  }
  private tap(px: number, py: number) {
    const [x, z] = this.toWorld(px, py);
    if (this.pinMode) { const p = this.game.map.addPin(x, z, this.pinIcon); this.pinMode = false; this.onChange(); this.sel = { kind: 'marker', m: { kind: 'pin', x: p.x, z: p.z, icon: p.icon, id: p.id } }; this.ui(); this.panel(); this.request(); return; }
    // 近い印を選ぶ（指の太さぶん 26 ドット以内）
    let best: Marker | null = null, bd = 26;
    for (const m of markers(this.game)) { const [mx, my] = this.toPx(m.x, m.z), d = Math.hypot(mx - px, my - py); if (d < bd) { bd = d; best = m; } }
    this.sel = best ? { kind: 'marker', m: best } : { kind: 'point', x, z };
    this.panel(); this.request();
  }
  /** 下の小さな札：選んだ所の名前・距離と、できること */
  private panel() {
    const el = $('mapSheet'), g = this.game, P = g.player, s = this.sel;
    if (!s) { el.hidden = true; return; }
    const x = s.kind === 'marker' ? s.m.x : s.x, z = s.kind === 'marker' ? s.m.z : s.z;
    const d = Math.hypot(x - P.x, z - P.z), explored = g.map.isExplored(x, z);
    const name = s.kind === 'point' ? (explored ? this.placeName(x, z) : 'まだ行ったことのない所') :
      (s.m.kind === 'person' ? game_name(g, s.m.id) : ({ home: '家', shelter: '小屋', cabin: '丸太の家', storage: '物置', bed: '寝床', fire: '焚き火', pin: '目印', fence: '柵', farm: '畑', workbench: '作業台', pen: '囲い', trap: 'わな' } as const)[s.m.kind]);
    const btns: string[] = [];
    if (s.kind === 'marker' && s.m.kind === 'pin') btns.push(`<button data-act="unpin" data-id="${s.m.id}">🗑️ 消す</button>`);
    if (s.kind === 'marker' && (s.m.kind === 'shelter' || s.m.kind === 'cabin' || s.m.kind === 'bed') && g.map.home?.placedId !== s.m.id) btns.push(`<button data-act="home" data-id="${s.m.id}">🏠 家にする</button>`);
    if (s.kind === 'point') btns.push(`<button data-act="pin">📍 目印</button>`);
    el.hidden = false;
    el.innerHTML = `<b>${s.kind === 'marker' ? s.m.icon + ' ' : ''}${name}</b><span>${d < 6 ? 'ここ' : fmtDist(d)}・高さ ${Math.round(g.region.heightAt(x, z))} m</span>${btns.join('')}<button data-act="close" aria-label="閉じる">✕</button>`;
  }
  private placeName(x: number, z: number) {
    const w = this.game.region.waterAt(x, z); if (w) return w === 'sea' ? '海' : w === 'river' ? '川' : '湖';
    const h = this.game.region.heightAt(x, z); return h > 2500 ? '高い山' : h > 1200 ? '山地' : h > 300 ? '丘' : '平地';
  }
  private sheetAction(e: Event) {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    const g = this.game, s = this.sel, act = b.dataset.act;
    if (act === 'close') this.sel = null;
    else if (act === 'unpin') { g.map.removePin(+b.dataset.id!); this.sel = null; }
    else if (act === 'home' && s?.kind === 'marker') { g.map.setHome(s.m.x, s.m.z, s.m.id); g.say(`🏠 この${s.m.kind === 'bed' ? '寝床' : '小屋'}を家にした`); this.sel = { kind: 'marker', m: markers(g).find(m => m.kind === 'home')! }; }
    else if (act === 'pin' && s?.kind === 'point') { const p = g.map.addPin(s.x, s.z, this.pinIcon); this.sel = { kind: 'marker', m: { kind: 'pin', x: p.x, z: p.z, icon: p.icon, id: p.id } }; }
    if (act !== 'close') this.onChange();
    this.panel(); this.request();
  }
  private ui() {
    $('mapPin').classList.toggle('on', this.pinMode);
    $('mapIcons').hidden = !this.pinMode;
    for (const b of Array.from($('mapIcons').children) as HTMLElement[]) b.classList.toggle('on', b.dataset.ic === this.pinIcon);
    $('mapHint').textContent = this.pinMode ? '目印を置く所をタップ' : '';
    ($('mapHomeGo') as HTMLButtonElement).disabled = !this.game.map.home;
    const hv = this.game.map.homeVector(this.game.player.x, this.game.player.z);
    $('mapHomeInfo').innerHTML = hv ? `🏠 ${hv.dist < 6 ? 'ここが家' : fmtDist(hv.dist)}<small>直線の距離（川・海・崖は考えない）</small>` : '🏠 家はまだ無い<small>小屋を建てるか「ここを家に」</small>';
  }

  private fogCanvas() {
    if (this.fog && this.fogRev === this.game.map.rev) return this.fog;
    const c = this.fog ?? document.createElement('canvas'); c.width = c.height = FOG_N;
    const ctx = c.getContext('2d')!, img = ctx.createImageData(FOG_N, FOG_N), ex = this.game.map.explored;
    for (let n = 0; n < ex.length; n++) { const o = n * 4; img.data[o] = 236; img.data[o + 1] = 230; img.data[o + 2] = 214; img.data[o + 3] = ex[n] ? 0 : 140; }
    ctx.putImageData(img, 0, 0);
    this.fog = c; this.fogRev = this.game.map.rev; return c;
  }

  draw() {
    const ctx = this.ctx, g = this.game, r = g.region, e = r.extent, d = this.dpr;
    this.clampView();
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = '#2b3a4a'; ctx.fillRect(0, 0, this.w, this.h);
    const [ax, ay] = this.toPx(-e, -e), size = 2 * e * this.scale;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(worldMap(r), ax, ay, size, size);
    // 拡大しているとき（1 ドットが 40 m より細かい）：見えている所だけ細かく描き直す（指を止めて 0.15 秒後）
    if (this.scale > 1 / 40) {
      const [x0, z0] = this.toWorld(0, 0), [x1, z1] = this.toWorld(this.w, this.h);
      const dt = this.detail;
      if (dt && dt.s === this.scale && dt.x0 <= x0 && dt.z0 <= z0 && dt.x1 >= x1 && dt.z1 >= z1) {
        const [px, py] = this.toPx(dt.x0, dt.z0); ctx.drawImage(dt.c, px, py, (dt.x1 - dt.x0) * this.scale, (dt.z1 - dt.z0) * this.scale);
      } else {
        if (dt && dt.s === this.scale) { const [px, py] = this.toPx(dt.x0, dt.z0); ctx.drawImage(dt.c, px, py, (dt.x1 - dt.x0) * this.scale, (dt.z1 - dt.z0) * this.scale); }
        clearTimeout(this.detailTimer);
        this.detailTimer = window.setTimeout(() => {
          const pad = 0.25, wx = x1 - x0, wz = z1 - z0, X0 = x0 - wx * pad, Z0 = z0 - wz * pad, X1 = x1 + wx * pad, Z1 = z1 + wz * pad;
          const res = 3;   // 3 ドットに 1 点（スマホでも軽く）
          this.detail = { c: detailMap(g, X0, Z0, X1, Z1, Math.ceil(this.w * (1 + 2 * pad) / res), Math.ceil(this.h * (1 + 2 * pad) / res), this.scale > 0.15), x0: X0, z0: Z0, x1: X1, z1: Z1, s: this.scale };
          this.request();
        }, 150);
      }
    }
    // まだ行ったことのない所は薄く
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.fogCanvas(), ax, ay, size, size);
    // 印
    const P = g.player;
    if (g.map.home) { const [hx, hy] = this.toPx(g.map.home.x, g.map.home.z), [px, py] = this.toPx(P.x, P.z); ctx.setLineDash([6, 6]); ctx.strokeStyle = 'rgba(255,240,200,.85)'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(hx, hy); ctx.stroke(); ctx.setLineDash([]); }
    drawVillage(ctx, g, (x, z) => this.toPx(x, z), this.scale, true, 15);
    const near = this.scale > 0.02;
    for (const m of markers(g)) {
      if (!near && m.kind !== 'home' && m.kind !== 'pin') continue;
      const [x, y] = this.toPx(m.x, m.z); if (x < -30 || y < -30 || x > this.w + 30 || y > this.h + 30) continue;
      const sel = this.sel?.kind === 'marker' && this.sel.m.kind === m.kind && this.sel.m.id === m.id;
      drawIcon(ctx, m.icon, x, y, m.kind === 'home' ? 26 : 22, m.kind === 'home' || sel);
    }
    if (this.sel?.kind === 'point') { const [x, y] = this.toPx(this.sel.x, this.sel.z); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.stroke(); }
    const [px, py] = this.toPx(P.x, P.z); drawPlayer(ctx, px, py, P.facing, 13);
    // 縮尺の線
    const target = 120 / this.scale, pow = Math.pow(10, Math.floor(Math.log10(target))), len = [1, 2, 5, 10].map(k => k * pow).filter(v => v <= target).pop()!;
    const bw = len * this.scale + 70, bx = this.w - bw - 12;
    ctx.fillStyle = 'rgba(20,24,30,.7)'; ctx.fillRect(bx, this.h - 34, bw, 24);
    ctx.fillStyle = '#fff'; ctx.fillRect(bx + 6, this.h - 24, len * this.scale, 4);
    ctx.font = 'bold 13px system-ui'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText(fmtDist(len), bx + 12 + len * this.scale, this.h - 22);
    this.ui();
  }
}

function game_name(g: Game, id: number) { return g.people.get(id)?.name ?? '人'; }
