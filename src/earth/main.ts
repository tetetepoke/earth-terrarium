// 統合版（earth.html）：酸素のある、生き物が暮らせる地球 × 動物図鑑 × 食べ物図鑑。
// 地球は取り出したデータを表示するだけで、時間は進まず、シミュレーションは動かない（シミュレーターは index.html）。
import * as THREE from 'three';
import '../style.css';
import './earth.css';
import { PlanetView } from '../render/planet-view';
import { DEFAULT_DISPLAY } from '../render/terrain-sampler';
import type { MapMode } from '../render/palette';
import { parseEarth, type Earth } from './data';
import { floraAt } from './flora';

const canvas = document.getElementById('planet') as HTMLCanvasElement, ui = document.getElementById('ui')!;
const MAPS: [MapMode, string, string][] = [['normal', '🌍', 'ふつう'], ['temperature', '🌡️', '気温'], ['rain', '🌧️', '雨'], ['elevation', '⛰️', '高さ']];
ui.innerHTML = `
  <header class="ea-top"><div class="logo"><span class="logo-earth">EARTH</span><span class="logo-terr">TERRARIUM</span></div><a class="ea-link" href="./play.html">🧍 人として遊ぶ</a></header>
  <div class="ea-zoom" role="group" aria-label="近づく・はなれる"><button data-z="0.55" aria-label="近づく">＋</button><button data-z="1.8" aria-label="はなれる">−</button></div>
  <section class="ea-card hidden" aria-live="polite"></section>
  <nav class="ea-dock"><div class="ea-maps">${MAPS.map(([m, i, l]) => `<button data-map="${m}" class="${m === 'normal' ? 'on' : ''}" aria-pressed="${m === 'normal'}"><span>${i}</span>${l}</button>`).join('')}</div><button class="ea-atlas">🐾 図鑑</button></nav>
  <p class="ea-hint">地球を押すと、その場所に降りられます</p>
  <div class="ea-load">地球を読み込んでいます…</div>`;
const $ = (s: string) => ui.querySelector(s) as HTMLElement;
const card = $('.ea-card'), load = $('.ea-load');

let earth: Earth | null = null, atlas: App | null = null, picked: THREE.Vector3 | null = null, faunaReady = false;
const view = new PlanetView(canvas);
view.sunlight = false; view.showClouds = true;

const cellOf = (d: THREE.Vector3) => earth!.grid.cellAt(d.x, d.y, d.z);
const dirOf = (c: number) => { const g = earth!.grid.center; return new THREE.Vector3(g[c * 3], g[c * 3 + 1], g[c * 3 + 2]); };
/** 場所の呼び名：植生か海の深さ */
function placeName(c: number) { const e = earth!.env(c); return floraAt(e)?.name ?? (e.depthM < 200 ? '浅い海' : e.depthM < 3000 ? '海' : '深い海'); }

function closeCard() { picked = null; view.showMarker(null); card.classList.add('hidden'); document.body.classList.remove('ea-picked'); }
function land(d: THREE.Vector3) { closeCard(); view.setFauna(null); faunaReady = false; view.landAt(d); if (view.stage >= 5) void settle(); }

view.onPick = d => {
  if (!earth || view.stage >= 5) return; // 降りているあいだは、動物だけを押せる
  if (!d) { closeCard(); return; }
  picked = d;
  const c = cellOf(d), e = earth.env(c), sea = e.depthM > 0;
  card.innerHTML = `<div class="ea-card-head"><h2>${placeName(c)}</h2><button data-x aria-label="閉じる">✕</button></div>
    <dl><div><dt>${sea ? '水温' : '気温'}</dt><dd>${Math.round(e.tempC)}℃</dd></div>${sea ? '' : `<div><dt>雨</dt><dd>${Math.round(e.precipMm!).toLocaleString()} mm/年</dd></div>`}<div><dt>${sea ? '深さ' : '標高'}</dt><dd>${Math.round(sea ? e.depthM : e.elevM).toLocaleString()} m</dd></div></dl>
    <div class="ea-acts"><button class="go" data-land>🧍 ここに降りる</button><button data-here>🐾 合う生き物</button></div>`;
  card.classList.remove('hidden'); document.body.classList.add('ea-picked');
  (card.querySelector('[data-x]') as HTMLElement).onclick = closeCard;
  (card.querySelector('[data-land]') as HTMLElement).onclick = () => land(d);
  (card.querySelector('[data-here]') as HTMLElement).onclick = () => void openAtlas(c);
};
view.onPickFigure = id => { void openAtlas(undefined, id); };
view.onStage = st => { document.body.classList.toggle('near', st >= 5); if (st >= 5) void settle(); else { faunaReady = false; view.setFauna(null); atlas?.setLanded(null); } };
view.onFrame = () => { if (faunaReady && earth) atlas!.setLanded(cellOf(view.focusDir())); };

/** 地面に降りた：その場所で暮らせる動物を出す */
async function settle() {
  const a = await loadAtlas(); if (!a || view.stage < 5) return;
  view.setFauna(a.fauna); faunaReady = true; closeCard();
}

type App = import('../atlas/atlas-app').AtlasApp;
let loading: Promise<App | null> | null = null;
function loadAtlas(): Promise<App | null> {
  return loading ??= import('../atlas/atlas-app').then(({ AtlasApp }) => atlas = new AtlasApp({
    root: ui,
    planet: () => earth && { cells: earth.cells, centers: earth.grid.center, env: c => earth!.env(c), air: earth.air },
    show: h => { view.showClouds = !h; view.setHabitat(h); },
    land: c => land(dirOf(c)),
    leave: () => view.flyToStage(1),
    openHere: () => void openAtlas(cellOf(view.focusDir())),
    look: c => view.flyToStage(1, c === undefined ? undefined : dirOf(c)),
    pause: on => view.setPaused(on)
  })).catch(e => { console.error(e); loading = null; hint('図鑑を読み込めませんでした。通信を確かめて、もう一度押してください'); return null; });
}
async function openAtlas(cell?: number, id?: string) {
  const a = await loadAtlas(); if (!a || !earth) return;
  a.open({ here: cell === undefined ? null : { cell, name: placeName(cell) }, id });
  if (picked) closeCard();
}
let hintTimer = 0;
function hint(t: string) { const h = $('.ea-hint'); h.textContent = t; h.classList.remove('gone'); clearTimeout(hintTimer); hintTimer = window.setTimeout(() => h.classList.add('gone'), 7000); }

$('.ea-atlas').onclick = () => void openAtlas(view.stage >= 5 ? cellOf(view.focusDir()) : undefined);
ui.querySelectorAll<HTMLElement>('[data-map]').forEach(b => b.onclick = () => {
  view.setMode(b.dataset.map as MapMode);
  ui.querySelectorAll<HTMLElement>('[data-map]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
});
ui.querySelectorAll<HTMLElement>('[data-z]').forEach(b => b.onclick = () => { const c = view.cam, d = THREE.MathUtils.clamp(c.distance * Number(b.dataset.z), 0.2, c.maxDistance); c.flyTo(c.up(), d, c.maxTilt(d) * 0.9); });

async function start() {
  load.classList.remove('hidden');
  try {
    const res = await fetch(new URL('./earth/earth-data.bin', location.href)); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = new Uint8Array(await res.arrayBuffer());
    // サーバーが gzip をほどいて届けることもある
    const buf = raw[0] === 0x1f && raw[1] === 0x8b ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : raw.buffer;
    const e = earth = parseEarth(buf), f = e.f, n = e.cells;
    view.setPlanet(e.renderSource(), DEFAULT_DISPLAY, e.head.surfacePressurePa);
    const zero = new Float32Array(n), v3 = new Float32Array(n * 3);
    view.setSimState(f.tempC.map(t => t + 273.15), f.seaIce, zero, { sunDir: [0, 0, 1], moonDir: [0, 0, 1], moonPhase: 0, hasMoon: false });
    view.updateAtmosphere(f.precipMm.map(p => p / 3.15576e7), f.cloud.map(c => Math.max(0, c - 0.45) * 0.55), zero, v3, 0, e.grid.center);
    view.updateWater(f.snow, f.glacier, f.lake, f.discharge, f.soil);
    const flora = Array.from({ length: n }, (_, c) => floraAt(e.env(c)));
    view.setFlora(c => flora[c]);
    // はじめは、緑の陸がいちばん多く見える向き
    let best = 0, dir = 0; const g = e.grid.center;
    for (let k = 0; k < n; k += 97) { let s = 0; for (let c = 0; c < n; c += 7) { const v = flora[c]; if (v && v.trees > 0.1) { const d = g[k * 3] * g[c * 3] + g[k * 3 + 1] * g[c * 3 + 1] + g[k * 3 + 2] * g[c * 3 + 2]; if (d > 0.5) s += d; } } if (s > best) { best = s; dir = k; } }
    view.flyToStage(1, dirOf(dir));
    view.start();
    load.classList.add('hidden');
    hint('地球を押すと、その場所に降りられます');
  } catch (err) {
    console.error(err);
    load.innerHTML = '地球を読み込めませんでした。<button>もう一度読み込む</button>';
    (load.querySelector('button') as HTMLElement).onclick = () => { load.textContent = '地球を読み込んでいます…'; void start(); };
  }
}
void start();
(window as unknown as Record<string, unknown>).__earth = { earth: () => earth, stage: () => view.stage, fauna: () => view.faunaCount, atlas: () => atlas };
