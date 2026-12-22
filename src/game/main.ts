// EARTH TERRARIUM Phase G1「人類の始まり」先行プレイ版の入口（play.html）。
// 科学シミュレーション（index.html）とは別ページ。科学エンジンの計算は書き換えず、作っておいた環境スナップショットを読むだけ。
import { zukanEntries } from './zukan';
import { Gamepad } from './gamepad';
import type { Screen } from './pouch';
import { Game, HOTBAR, type GameAction } from './game';
import { pushOut } from './logs';
import { sfx, unlockAudio, buzz } from './sfx';
import { Pouch } from './pouch';
import { View } from './view';
import { Atlas } from './atlas';
import { ITEMS, BUILDS, RECIPES, type ItemId, type BuildKind } from './data';
import { MAX_KCAL, MAX_WATER } from './survival';
import { canRun, staminaMax, needStage } from './stamina';
import { gaitFor } from './movement';
import { FullMap, MiniMap } from './map-view';
import { Talk } from './talk';
import { regionFromBuffers, type EnvSnapshot } from './world';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);

async function boot() {
  const env: EnvSnapshot = await (await fetch('play/env-snapshot.json')).json();
  const [hb, wb] = await Promise.all(['region-height.bin', 'region-water-rock.bin'].map(f => fetch('play/' + f).then(r => { if (!r.ok) throw new Error(f); return r.arrayBuffer(); })));
  const atlas = new Atlas('play/atlas/');
  await atlas.load(params.get('atlas'));
  const game = new Game(env, regionFromBuffers(env, hb, wb), Number(params.get('seed') ?? 1));
  const view = new View($('stage'), game, atlas);
  await view.loadModels();
  setupIntro(env, atlas, view, game);
  const input = setupInput(view);
  pouch = new Pouch(game, atlas);
  // 地図：右上のミニマップ（タップで全画面）と、ポーチの「地図」
  fullMap = new FullMap(game); pouch.mapView = fullMap; fullMap.onChange = () => saveGame(game);
  // 眠るとき・メニューの「セーブする」で保存する（2026-12-18）
  game.onSleep = () => { saveGame(game); game.say('💾 自動でセーブした'); }; pouch.onSave = () => saveGame(game);
  // ミニマップの下の「🏠」を押すと、休む・家のメニュー（家に戻る）
  $('homeChip').addEventListener('click', e => { e.stopPropagation(); if (!pouch.open && started) pouch.show(() => { hudT = -1; hotbarKey = ''; }, 'rest'); });
  miniMap = new MiniMap(game, () => { if (!pouch.open && started) pouch.show(() => { hudT = -1; hotbarKey = ''; }, 'map'); });
  game.onOpenCooking = () => pouch.openCooking(() => { hudT = -1; hotbarKey = ''; });
  game.onOpenStorage = box => pouch.openStorage(box, () => { hudT = -1; hotbarKey = ''; });
  talk = new Talk(game, () => { hudT = -1; saveGame(game); });
  game.onTalk = p => { if (!pouch.open) talk.show(p); };
  // 建築：見本の操作（向き・距離・建てる・やめる）
  // 丸太（G2-8）は同じ操作盤で、15° ずつ回し、傾き（寝かせる〜立てる）も変えられる
  const rot = (d: number) => { if (game.logGhost) game.logGhost.rot += Math.sign(d) * Math.PI / 12; else if (game.ghost) game.ghost.rot += d; };
  const dist = (d: number) => { if (game.logGhost) game.logGhost.dist = Math.max(0.8, Math.min(4, game.logGhost.dist + d / 2)); else if (game.ghost) game.ghost.dist = Math.max(1.5, Math.min(8, game.ghost.dist + d)); };
  const tilt = (d: number) => { if (game.logGhost) game.logGhost.pitch = Math.max(0, Math.min(Math.PI / 2, game.logGhost.pitch + d * Math.PI / 12)); };
  $('bbRotL').onclick = () => rot(Math.PI / 8); $('bbRotR').onclick = () => rot(-Math.PI / 8);
  $('bbNear').onclick = () => dist(-0.5); $('bbFar').onclick = () => dist(0.5);
  $('bbTiltUp').onclick = () => tilt(1); $('bbTiltDown').onclick = () => tilt(-1);
  $('bbCancel').onclick = () => { game.cancelBuild(); game.cancelLog(); game.cancelLevel(); };
  $('bbOk').onclick = () => { if (game.levelGhost ? game.confirmLevel() : game.logGhost ? game.placeLog() : game.confirmBuild()) { sfx.butcher(); hudT = -1; } };
  // 整地（G2-10）：広さ・自由な広さ・高さ。建てるときの自動整地の切りかえ
  for (const b of Array.from($('bbLvSize').querySelectorAll('button'))) b.addEventListener('click', () => { const v = (b as HTMLElement).dataset.sz!; game.setLevelSize(v === 'free' ? 'free' : Number(v)); hudT = -1; });
  $('bbWm').onclick = () => { game.resizeLevel(-1, 0); hudT = -1; }; $('bbWp').onclick = () => { game.resizeLevel(1, 0); hudT = -1; };
  $('bbDm').onclick = () => { game.resizeLevel(0, -1); hudT = -1; }; $('bbDp').onclick = () => { game.resizeLevel(0, 1); hudT = -1; };
  $('bbHd').onclick = () => { if (game.levelGhost) game.levelGhost.off--; hudT = -1; }; $('bbHu').onclick = () => { if (game.levelGhost) game.levelGhost.off++; hudT = -1; };
  $('bbAuto').onclick = () => { if (game.ghost) game.ghost.level = !game.ghost.level; hudT = -1; };
  setupHud(game, view);
  // コントローラー（Proコンなど）
  const pad = new Gamepad(input, {
    menuOpen: () => pouch.open || talk.open,
    closeMenu: () => { if (talk.open) talk.hide(); else pouch.hide(); },
    openMenu: scr => { const close = () => { hudT = -1; hotbarKey = ''; }; if (!pouch.open) pouch.show(close, (scr ?? 'pouch') as Screen); else if (scr) pouch.go(scr as Screen); hudT = -1; },
    building: () => !!game.ghost || !!game.logGhost || !!game.levelGhost,
    look: (dx, dy) => { if (!dx && !dy) return; lastLook = performance.now(); view.camYaw -= dx * 0.045; view.camPitch = clamp(view.camPitch + dy * 0.03, -0.1, 1.2); },
    camBehind: () => { view.camYaw = game.player.facing; lastLook = performance.now(); },
    toast: msg => game.say(msg),
  });
  let last = performance.now();
  const P = game.player;
  function loop(t: number) {
    const dt = Math.min(0.1, (t - last) / 1000); last = t;
    pad.poll(dt);
    if (started && !pouch.open && !talk.open) {
      // 移動（カメラの向きに対して）
      const busy = game.now < game.busyUntil || game.sleeping || !game.body.alive;
      const mx = busy ? 0 : input.moveX, mz = busy ? 0 : input.moveZ;
      const mag = Math.min(1, Math.hypot(mx, mz));
      P.moving = mag > 0.12; if (!P.moving) { P.gait = 'idle'; P.speed = 0; }
      // 走るのはスティックを端まで倒したとき（タッチ・Proコンとも。Proコン B・Shift でも走れる）。息切れ中は小走りまで
      if (!P.moving) P.running = false;
      if (P.moving) {
        const ang = view.camYaw + Math.atan2(mx, mz);
        const tired = game.body.fatigue > 85 ? 0.7 : 1;
        const heavy = game.inv.mass() > 30 ? 0.9 : 1;   // 重い荷物は少しだけ遅くなる
        // スティックの倒し具合で速さが変わる：少し＝ゆっくり歩く、半分＝歩く、端まで＝走る（息を使う）
        const g = gaitFor(mag, canRun(game.body), P.crouch, P.swimming, input.run || input.padRun);
        P.gait = g.gait; P.running = g.gait === 'sprint' || g.gait === 'swimFast'; P.speed = g.speed * tired * heavy;
        const speed = P.speed;
        const st = $('stick'); st.classList.toggle('jog', P.gait === 'jog'); st.classList.toggle('sprint', P.gait === 'sprint');
        const nx = P.x + Math.sin(ang) * speed * dt, nz = P.z + Math.cos(ang) * speed * dt;
        const target = turnTo(P.facing, ang, dt * 10); P.facing = target;
        const x0 = P.x, z0 = P.z, h0 = game.region.heightAt(x0, z0);
        move(game, nx, nz);
        // 進んだ向きの坂（スタミナの消費に使う）。少しなめらかにする
        const run = Math.hypot(P.x - x0, P.z - z0);
        if (run > 1e-4) P.grade += ((game.region.heightAt(P.x, P.z) - h0) / run - P.grade) * Math.min(1, dt * 6);
      }
      // 泳ぐ：水深 1.1 m を超えると泳ぎになる（息を使う。息が切れると体力が減る）
      const depth = game.region.depthAt(P.x, P.z);
      P.swimming = depth > 1.1;
      const ground = game.region.heightAt(P.x, P.z);
      const yWant = P.swimming ? game.region.waterSurfaceAt(P.x, P.z)! - 1.05 : ground;
      P.y += (yWant - P.y) * Math.min(1, dt * 12);
      // 狩りの補助：立ち止まっている間、捕捉した獲物の方へカメラをゆっくり向ける（自分で視点を動かした直後は動かさない）
      const tgt = game.target();
      if (tgt && !P.moving && performance.now() - lastLook > 1500) view.camYaw = turnTo(view.camYaw, Math.atan2(tgt.x - P.x, tgt.z - P.z), dt * 1.6);
      // 息が切れたまま泳ぎ続けると、水を飲んで体力が減る。止まって浮けば体力は減らず、息がゆっくり戻る
      if (P.swimming && game.body.stamina < 1 && P.moving) {
        game.body.hurt(dt * 0.4);
        if (!swimHintShown) { swimHintShown = true; game.say('😮‍💨 息が切れた…止まって浮くと息が戻る（スティックをはなす）'); }
      }
      if (!P.swimming) swimHintShown = false;
      game.step(dt);
      saveTimer += dt; if (saveTimer > 20) { saveTimer = 0; saveGame(game); }
    }
    view.frame(dt);
    pouch.frame(dt);
    huntHud(game, view);
    hud(game, view);
    staminaRing(game, view, dt, started && !pouch.open && !talk.open);
    if (!pouch.open && !talk.open) miniMap.draw(view.camYaw);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  (window as any).__g1 = { game, view, atlas, pouch, fullMap, miniMap }; // 画面確認の自動テスト用
}

function turnTo(h: number, t: number, k: number) { const d = ((t - h + Math.PI * 3) % (Math.PI * 2)) - Math.PI; return h + Math.max(-k, Math.min(k, d)); }

/** 木・岩にめり込まない・池に入らない（小川は浅いので歩ける）・地域の外に出ない */
function move(game: Game, nx: number, nz: number) {
  const r = game.region;
  if (!r.inBounds(nx, nz, 300)) return;
  // 柵・物置は通れない（向きのある長方形に押し戻す）
  for (const o of game.solids()) {
    const b = BUILDS[o.kind], rot = o.rot ?? 0, c = Math.cos(rot), s = Math.sin(rot);
    const dx = nx - o.x, dz = nz - o.z; if (Math.abs(dx) > 3 || Math.abs(dz) > 3) continue;
    let lx = dx * c - dz * s, lz = dx * s + dz * c; const hw = b.w / 2 + 0.3, hd = b.d / 2 + 0.3;
    if (Math.abs(lx) < hw && Math.abs(lz) < hd) {
      if (hw - Math.abs(lx) < hd - Math.abs(lz)) lx = Math.sign(lx || 1) * hw; else lz = Math.sign(lz || 1) * hd;
      nx = o.x + lx * c + lz * s; nz = o.z - lx * s + lz * c;
    }
  }
  // 置いた丸太（またげる高さより上は通れない）
  const pl = pushOut(game.logs, nx, nz, game.player.y); if (pl) { nx = pl.x; nz = pl.z; }
  for (const n of r.nodesNear(nx, nz, 3)) {
    if (!n.r) continue;
    const dx = nx - n.x, dz = nz - n.z;
    const d = Math.hypot(dx, dz), min = (n.felled ? 0.3 : n.r * n.scale) + 0.3;
    if (d < min) { nx = n.x + dx / (d || 1) * min; nz = n.z + dz / (d || 1) * min; }
  }
  game.player.x = nx; game.player.z = nz;
}

// ---------- 保存・再開（遊びの進み具合だけ。地球のシミュレーションのデータは保存しない） ----------
const SAVE_KEY = 'earthTerrarium.g1.play.v1';
let saveTimer = 0;
let saveWarned = false;
function saveGame(game: Game) {
  try { if (game.body.alive) localStorage.setItem(SAVE_KEY, JSON.stringify(game.save())); saveWarned = false; }
  catch { // 保存できない（プライベートブラウズ・容量いっぱいなど）。黙って失敗せず、一度だけ知らせる（2026-12-18）
    if (!saveWarned) { saveWarned = true; game.say('⚠️ セーブできなかった（ブラウザの保存領域がいっぱいか、使えない設定です）'); }
  }
}
function loadSave() { try { const s = localStorage.getItem(SAVE_KEY); return s ? JSON.parse(s) : null; } catch { return null; } }

let started = false;
let pouch!: Pouch;
let lastLook = 0; // 自分で視点を動かした時刻
function setupIntro(env: EnvSnapshot, atlas: Atlas, view: View, game: Game) {
  const km = Math.round(env.region.spacing * (env.region.size - 1) / 1000);
  $('envNote').textContent = `フィールドは EARTH TERRARIUM の地球です。科学エンジン（${env.engineVersion}）の「${env.preset.name}」プリセットで生成した地球の1セル（約${km} km 四方、緯度 ${env.lat.toFixed(1)}°・経度 ${env.lon.toFixed(1)}°）の地形・標高・海・川・岩石を、地球シミュレーターの地域の地形（generateRegion）からそのまま使っています。平均気温 ${env.surfaceTemperatureC.toFixed(1)} ℃・年降水量 約${Math.round(env.precipitationMmPerYear)} mm・川の流量 約${Math.round(env.region.river?.discharge ?? 0)} m³/s。この環境は比較・検証用のプリセットで、生命や人類が自然に発生した結果ではありません。木・草・動物の配置はまだ生態系エンジンと同期していない推定です。`;
  const save = loadSave();
  if (save) {
    $('resumeBtn').hidden = false;
    $('resumeBtn').textContent = `続きから（${new Date(save.savedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} の保存）`;
    $('startBtn').textContent = '最初から降り立つ';
    $('resumeBtn').onclick = () => { if (!game.load(save)) game.say('保存した地球と今の地球が違うため、最初から始めます'); $('intro').hidden = true; started = true; };
  }
  addEventListener('visibilitychange', () => { if (document.hidden && started) saveGame(game); });
  addEventListener('pagehide', () => { if (started) saveGame(game); });
  const rows = ['HERO', ...game.eco.local.filter(s => s.huntable).map(s => s.atlasId)].map(id => {
    const e = atlas.entries[id];
    const ph = view.placeholderIds.has(id);
    return `<li><b>${id}</b> ${e?.name ?? ''}：${ph ? '<span class="ph">仮モデル（図鑑のGLB待ち）</span>' : id === 'HERO' ? 'C（冒険者）原始時代の姿・全10動作（制作室の正式データ）' : '図鑑のモデル'}</li>`;
  });
  $('assetList').innerHTML = rows.join('') + (atlas.official ? `<li>図鑑 atlas：${atlas.official}</li>` : '');
  setTimeout(() => { $('moveHint').hidden = true; }, 12000);
  $('startBtn').onclick = () => { if (save && !confirm('保存した続きを消して、最初から始めますか？')) return; try { localStorage.removeItem(SAVE_KEY); } catch { /* */ } $('intro').hidden = true; started = true; saveGame(game); };
  $('infoBtn').onclick = () => { saveGame(game); $('intro').hidden = false; $('resumeBtn').hidden = true; $('startBtn').textContent = 'つづける'; $('startBtn').onclick = () => { $('intro').hidden = true; started = true; }; started = false; };
}

interface InputState { moveX: number; moveZ: number; run: boolean; padRun: boolean }
function setupInput(view: View): InputState {
  const st: InputState = { moveX: 0, moveZ: 0, run: false, padRun: false };
  const keys = new Set<string>();
  const upd = () => {
    st.moveX = (keys.has('KeyD') || keys.has('ArrowRight') ? -1 : 0) + (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    st.moveZ = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) + (keys.has('KeyS') || keys.has('ArrowDown') ? -1 : 0);
    st.run = keys.has('ShiftLeft') || keys.has('ShiftRight');
  };
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    keys.add(e.code); upd();
    if (e.code === 'KeyE' || e.code === 'Space') { (document.querySelector('#actions button.main') as HTMLElement | null)?.click(); e.preventDefault(); }
    if (/^Digit[0-9]$/.test(e.code)) (document.querySelectorAll('#hotbar button')[Number(e.code.slice(5))] as HTMLElement | undefined)?.click();
    if (e.code === 'KeyC' || e.code === 'ControlLeft') $('crouchBtn').click();
    if (e.code === 'Tab' || e.code === 'KeyI') { $('bagBtn').click(); e.preventDefault(); }
    if (e.code === 'Escape' && pouch?.open) pouch.hide();
  });
  window.addEventListener('keyup', (e: KeyboardEvent) => { keys.delete(e.code); upd(); });
  // マウス：ドラッグでカメラ、ホイールで距離
  const canvas = view.renderer.domElement;
  let drag: { x: number; y: number } | null = null;
  canvas.addEventListener('mousedown', e => { drag = { x: e.clientX, y: e.clientY }; });
  addEventListener('mouseup', () => { drag = null; });
  window.addEventListener('mousemove', (e: MouseEvent) => { if (!drag) return; lastLook = performance.now(); view.camYaw -= (e.clientX - drag.x) * 0.006; view.camPitch = clamp(view.camPitch + (e.clientY - drag.y) * 0.004, -0.1, 1.2); drag = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('wheel', e => { view.camDist = clamp(view.camDist + e.deltaY * 0.01, 3, 14); }, { passive: true });
  // タッチ：左半分＝スティック、右半分＝カメラ、ピンチ＝距離
  const stick = $('stick'), knob = $('knob');
  let stickId: number | null = null, camId: number | null = null, sx = 0, sy = 0, cx = 0, cy = 0;
  let pinch: number | null = null;
  canvas.addEventListener('touchstart', e => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.clientX < innerWidth * 0.45 && stickId === null) { stickId = t.identifier; sx = t.clientX; sy = t.clientY; stick.style.left = `${sx - 60}px`; stick.style.top = `${sy - 60}px`; stick.classList.add('on'); }
      else if (camId === null) { camId = t.identifier; cx = t.clientX; cy = t.clientY; }
    }
    if (e.touches.length === 2 && stickId === null) pinch = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('touchmove', e => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === stickId) {
        let dx = t.clientX - sx, dy = t.clientY - sy; const d = Math.hypot(dx, dy), m = 55;
        if (d > m) { dx *= m / d; dy *= m / d; }
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
        st.moveX = -dx / m; st.moveZ = -dy / m;
      } else if (t.identifier === camId && pinch === null) {
        lastLook = performance.now(); view.camYaw -= (t.clientX - cx) * 0.008; view.camPitch = clamp(view.camPitch + (t.clientY - cy) * 0.005, -0.1, 1.2); cx = t.clientX; cy = t.clientY;
      }
    }
    if (pinch !== null && e.touches.length === 2) { const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); view.camDist = clamp(view.camDist - (d - pinch) * 0.03, 3, 14); pinch = d; }
    e.preventDefault();
  }, { passive: false });
  const end = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === stickId) { stickId = null; st.moveX = st.moveZ = 0; knob.style.transform = ''; stick.classList.remove('on'); }
      if (t.identifier === camId) camId = null;
    }
    if (e.touches.length < 2) pinch = null;
  };
  canvas.addEventListener('touchend', end); canvas.addEventListener('touchcancel', end);
  addEventListener('resize', () => view.resize());
  return st;
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

let toastTimer = 0, logSeen = 0;
function setupHud(game: Game, view: View) {
  // できること（右下）：押した時点の一覧から実行する
  // iPhone で押し損じないように、指を離した瞬間に実行する（ボタンは同じ物なら作り直さない）
  let lastTap = 0;
  const fire = (e: Event) => {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    e.preventDefault();
    if (performance.now() - lastTap < 250) return; lastTap = performance.now();
    unlockAudio();
    const a = game.actions().find(x => x.id === b.dataset.id) ?? currentActions[Number(b.dataset.i)]; if (!a) return;
    if (a.disabled) { game.say(`${a.icon} ${a.label}：${a.disabled}`); return; }
    if (a.id === 'pick') sfx.pick(); if (a.id === 'butcher') sfx.butcher();
    a.run(); hudT = -1; actionsKey = '';
  };
  $('actions').addEventListener('pointerup', fire);
  $('actions').addEventListener('click', e => e.preventDefault());
  addEventListener('touchstart', unlockAudio, { once: true, passive: true });
  // 道具スロット（下）：タップで手に持つ。もう一度タップすると素手
  $('hotbar').addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    const id = (b.dataset.id || null) as ItemId | null;
    game.equip(id && game.held() === id ? null : id);
    showToolInfo(game.held()); hudT = -1;
  });
  $('crouchBtn').onclick = () => { game.player.crouch = !game.player.crouch; $('crouchBtn').classList.toggle('on', game.player.crouch); };
  $('bagBtn').onclick = () => { pouch.toggle(() => { hudT = -1; hotbarKey = ''; }); hudT = -1; };
  $('restartBtn').onclick = () => { game.restart(); $('dead').hidden = true; saveGame(game); };
  $('wakeBtn').onclick = () => game.wake('目を覚ました');
  void view;
}

function bar(id: string, ratio: number, text: string, warn: boolean) {
  const el = $(id); (el.firstElementChild as HTMLElement).style.width = `${Math.max(0, Math.min(1, ratio)) * 100}%`;
  el.classList.toggle('warn', warn); (el.lastElementChild as HTMLElement).textContent = text;
}
// ---------- 狩りの表示：捕捉した獲物の頭上のマーカーと体力、届く範囲、命中の反応、投げた槍の目印 ----------
function huntHud(game: Game, view: View) {
  const t = game.body.alive && !game.sleeping ? game.target() : null;
  const lock = $('lock');
  if (t) {
    const p = game.player, d = Math.hypot(t.x - p.x, t.z - p.z), r = game.reachFor(d);
    const y = game.region.heightAt(t.x, t.z) + t.sp.heightM * 1.4 + 0.35;
    view.setRange(r.range, r.kind !== 'none', { x: t.x, z: t.z, y: y - 0.3 });
    const s = view.project(t.x, y, t.z);
    lock.hidden = false;
    // 画面の外にいるときは、画面の端に矢印で方向を出す
    const edge = !s.front;
    lock.classList.toggle('edge', edge);
    if (edge) {
      const right = (s.nx ?? 0) > 0;
      lock.style.left = `${right ? innerWidth - 60 : 60}px`; lock.style.top = `${innerHeight * 0.45}px`;
      $('lockRet').textContent = right ? '▶' : '◀';
    } else { lock.style.left = `${s.x}px`; lock.style.top = `${s.y}px`; $('lockRet').textContent = ''; }
    lock.classList.toggle('in', r.kind !== 'none');
    $('lockName').textContent = `${t.sp.name}　${r.kind === 'melee' ? '届く' : r.kind === 'throw' ? `投げられる ${Math.round(d)} m` : `${Math.round(d)} m`}`;
    ($('lockHp').firstElementChild as HTMLElement).style.width = `${Math.max(0, t.hp / t.sp.hp) * 100}%`;
  } else { lock.hidden = true; view.setRange(1, false, null); }
  // 投げた槍・石の目印
  const marks = game.thrown.filter(o => Math.hypot(o.x - game.player.x, o.z - game.player.z) < 120);
  const box = $('throwMarks');
  while (box.children.length < marks.length) { const e = document.createElement('div'); e.className = 'tmark'; box.append(e); }
  [...box.children].forEach((el, i) => {
    const o = marks[i], e = el as HTMLElement;
    if (!o) { e.style.display = 'none'; return; }
    const s = view.project(o.x, game.region.heightAt(o.x, o.z) + 0.9, o.z);
    e.style.display = s.front ? 'block' : 'none'; e.style.left = `${s.x}px`; e.style.top = `${s.y}px`;
    e.textContent = ITEMS[o.item].icon;
  });
  // 命中などの出来事
  for (const e of game.huntEvents.splice(0)) {
    if (e.type === 'throw') { sfx.throw(); const last = game.thrown[game.thrown.length - 1]; if (last) view.fly(last.item, game.player, last); continue; }
    if (e.type === 'hit' || e.type === 'kill') { if (e.uid) view.flash(e.uid); e.type === 'kill' ? sfx.kill() : sfx.hit(); buzz(e.type === 'kill' ? 80 : 40); }
    if (e.type === 'miss') sfx.miss();
    const a = game.eco.animals.find(x => x.uid === e.uid);
    const s = view.project(e.x, game.region.heightAt(e.x, e.z) + (a ? a.sp.heightM * 1.6 : 1) + 0.2, e.z);
    if (!s.front) continue;
    const f = document.createElement('div');
    f.className = `fx ${e.type}`; f.textContent = e.type === 'kill' ? 'しとめた！' : e.type === 'hit' ? `命中！ −${e.damage}` : 'はずれ';
    f.style.left = `${s.x}px`; f.style.top = `${s.y}px`;
    $('fx').append(f); setTimeout(() => f.remove(), 1200);
  }
}

let hudT = 0;
let swimHintShown = false;
let miniMap: MiniMap;
let talk: Talk;
let fullMap: FullMap;
/** スタミナの輪（ゼルダのように主人公の横）：減っている間と戻っている間だけ出す。満タンで止まると 1 秒で消える */
let ringShow = 0;
function staminaRing(game: Game, view: View, dt: number, active: boolean) {
  const el = $('staRing'), b = game.body;
  const max = staminaMax(b.fatigue, needStage(b.kcal, b.water));
  const changing = Math.abs(game.staminaDelta) > 1e-6 || b.stamina < max - 0.5;
  ringShow = active && changing ? 1 : Math.max(0, ringShow - dt);
  if (ringShow <= 0) { if (!el.hidden) el.hidden = true; return; }
  const P = game.player, sp = view.project(P.x, P.y + 1.25, P.z);
  if (!sp.front) { el.hidden = true; return; }
  el.hidden = false;
  el.style.transform = `translate(${Math.round(sp.x + 34)}px, ${Math.round(sp.y - 30)}px)`;
  el.style.opacity = String(Math.min(1, ringShow * 2));
  const C = 2 * Math.PI * 17;
  ($('staVal') as unknown as SVGCircleElement).style.strokeDasharray = `${(b.stamina / 100) * C} ${C}`;
  ($('staCap') as unknown as SVGCircleElement).style.strokeDasharray = `${(max / 100) * C} ${C}`;
  el.classList.toggle('low', b.winded || b.stamina < 20);
  el.classList.toggle('up', game.staminaDelta > 0);
}
let zkT = 0, zkLast = 0;
let currentActions: GameAction[] = [];
let actionsKey = '', hotbarKey = '';
function renderActions(game: Game, view: View) {
  const list = game.actions().slice(0, 3);
  currentActions = list;
  // 見出しが変わった時だけボタンを作り直す（距離などの補足は中身だけ書き換える：押している最中にボタンが消えないように）
  const key = list.map(a => a.id + a.label + (a.disabled ? 'x' : '')).join('|');
  if (key !== actionsKey) {
    actionsKey = key;
    $('actions').innerHTML = list.map((a, i) => `<button data-i="${i}" data-id="${a.id}" class="${i === 0 && !a.disabled ? 'main' : ''} ${a.disabled ? 'off' : ''}"><span class="ic">${a.icon}</span><span>${a.label}<small></small></span></button>`).join('');
  }
  $('actions').querySelectorAll('button').forEach((b, i) => { const a = list[i]; const sm = b.querySelector('small'); const t = a ? (a.disabled ?? a.note ?? '') : ''; if (sm && sm.textContent !== t) sm.textContent = t; });
  // 対象の上に目印
  const top = list.filter(a => a.id !== 'attack' && a.id !== 'equip').find(a => !a.disabled && a.at); // 獲物は捕捉マーカーで示す
  const m = $('marker');
  if (top?.at) {
    const y = game.region.heightAt(top.at.x, top.at.z) + top.at.h;
    const s = view.project(top.at.x, y, top.at.z);
    if (s.front) { m.style.display = 'block'; m.style.left = `${s.x}px`; m.style.top = `${s.y}px`; $('markerIcon').textContent = top.icon; } else m.style.display = 'none';
  } else m.style.display = 'none';
}
function renderHotbar(game: Game) {
  const owned = HOTBAR.filter(id => game.inv.count(id) > 0);
  const held = game.held();
  const key = owned.map(id => id + game.inv.count(id) + ':' + (game.wear[id] ?? 0)).join(',') + '|' + held;
  if (key === hotbarKey) return;
  hotbarKey = key;
  $('hotbar').innerHTML = `<button data-id="" class="${held ? '' : 'on'}" aria-label="素手">✊<small>素手</small></button>` + owned.map(id => `<button data-id="${id}" class="${held === id ? 'on' : ''}" aria-label="${ITEMS[id].name}"><img alt="${ITEMS[id].icon}"><small>${ITEMS[id].name.replace(/（.*）/, '')}</small>${game.inv.count(id) > 1 ? `<i>${game.inv.count(id)}</i>` : ''}${durBar(game, id)}</button>`).join('');
  // 道具の絵も図鑑の3Dモデルから（ポーチと同じ画像）
  owned.forEach((id, i) => void pouch.stage.icon(ITEMS[id].atlasId).then(r => { const img = $('hotbar').children[i + 1]?.querySelector('img'); if (img) (img as HTMLImageElement).src = r.url; }));
}
function durBar(game: Game, id: ItemId) { const d = game.durabilityLeft(id); return d === null ? '' : `<u><s class="${d < 0.25 ? 'low' : ''}" style="width:${Math.round(d * 100)}%"></s></u>`; }
let infoTimer = 0;
function showToolInfo(id: ItemId | null) {
  const it = id ? ITEMS[id] : null;
  $('tiName').textContent = it ? `${it.icon} ${it.name}` : '✊ 素手';
  $('tiUse').textContent = it ? (it.use ?? it.note) : '木の実を摘む・枝や石を拾う・動物を弱くたたく';
  $('tiCond').textContent = it ? (it.cond ? `条件：${it.cond}` : '') : '道具をタップすると手に持てる';
  $('toolInfo').hidden = false;
  clearTimeout(infoTimer); infoTimer = window.setTimeout(() => { $('toolInfo').hidden = true; }, 4000);
}
function hud(game: Game, view: View) {
  const b = game.body, w = game.weather;
  hudT++;
  if (hudT < 0 || hudT % 6 === 0) {
    bar('bHp', b.hp / 100, `${Math.round(b.hp)}`, b.hp < 30);
    bar('bFood', b.kcal / MAX_KCAL, `${Math.round(b.kcal)} kcal`, b.kcal < 400);
    bar('bWater', b.water / MAX_WATER, `${b.water.toFixed(1)} L`, b.water < 0.6);
    bar('bTemp', (b.temp - 33) / 7, `${b.temp.toFixed(1)} ℃`, b.temp < 35.5 || b.temp > 38.8);
    bar('bTired', 1 - b.fatigue / 100, `${Math.round(100 - b.fatigue)}`, b.fatigue > 80);
    const nutr = b.nutr, low = Object.entries(nutr).filter(([, v]) => v < 0.3).map(([k]) => ({ protein: 'たんぱく質', fat: '脂質', carb: '炭水化物', vitC: 'ビタミン' }[k]));
    $('status').textContent = [b.injury > 5 ? `🩸けが ${Math.round(b.injury)}` : '', b.sick > 0 ? '🤢食あたり' : '', low.length ? `栄養不足：${low.join('・')}` : '', game.player.crouch ? '🫥しゃがみ中' : ''].filter(Boolean).join('　');
    $('clock').textContent = `${w.clock()}　${w.night ? '🌙' : '☀️'}${w.raining ? '🌧️' : ''}　${w.airTemp(game.player.y).toFixed(1)} ℃`;
    // 動物の種類と数は画面に出さない（2026-12-18 ユーザーの要望）
    // 図鑑に新しく登録されたら上に知らせる（1件ずつ 2.4 秒）
    const nowT = performance.now() / 1000; zkT -= Math.min(0.5, nowT - (zkLast || nowT)); zkLast = nowT;
    if (zkT <= 0 && game.newlyFound.length) {
      const id = game.newlyFound.shift()!, e = zukanEntries().find(x => x.atlasId === id);
      if (e) {
        zkT = 2.4; const el = $('zukanToast'); el.hidden = false; (el.querySelector('span') as HTMLElement).textContent = `📖 図鑑に登録：${e.name}`;
        const img = el.querySelector('img') as HTMLImageElement; img.removeAttribute('src');
        void pouch.stage.icon(id).then(r => { img.src = r.url; });
        sfx.pick();
      }
    }
    if (zkT <= 0) $('zukanToast').hidden = true;
    const building = !!game.ghost || !!game.logGhost || !!game.levelGhost;
    $('buildBar').hidden = !building; $('actions').hidden = building; $('toolInfo').hidden = building || $('toolInfo').hidden;
    $('bbTilt').hidden = !game.logGhost;
    const lv = game.levelGhost;
    $('bbLvSize').hidden = !lv; $('bbLvFree').hidden = !lv || lv.size !== 'free'; $('bbLvH').hidden = !lv; $('bbMove').hidden = !!lv;
    const autoable = !!game.ghost && !['campfire', 'fence', 'trap'].includes(RECIPES.find(x => x.id === game.ghost!.recipe)?.out ?? '');
    $('bbAutoRow').hidden = !autoable;
    if (autoable) { $('bbAuto').textContent = game.ghost!.level ? '⛰️ 自動整地：する' : '⛰️ 自動整地：しない'; $('bbAuto').classList.toggle('off', !game.ghost!.level); }
    if (lv) {
      const p = game.levelPlan()!, why = game.levelProblem(p), info = game.planInfo(p);
      for (const b of Array.from($('bbLvSize').querySelectorAll('button'))) b.classList.toggle('on', String(lv.size) === (b as HTMLElement).dataset.sz);
      $('bbWD').textContent = `${lv.w}×${lv.d} m`;
      const dz = p.target - game.region.heightAt(game.player.x, game.player.z);
      $('bbHVal').textContent = `${lv.off === 0 ? 'おすすめ' : `${lv.off > 0 ? '+' : ''}${(lv.off * 0.5).toFixed(1)} m`}・足もと${dz >= 0 ? '+' : '−'}${Math.abs(dz).toFixed(1)} m`;
      $('bbName').textContent = `⛰️ ${lv.w}×${lv.d} m を整地する（緑の高さで水平に）`;
      ($('bbOk') as HTMLButtonElement).textContent = '✓ 整地する';
      ($('bbOk') as HTMLButtonElement).disabled = !!why && why !== 'もう平ら' ? true : why === 'もう平ら';
      $('bbWhy').textContent = why ? `${why}${p.blocked.length ? '：赤います' : ''}` : `${info.text}（歩いて場所を動かす）`;
    } else if (game.logGhost) {
      const lg = game.ghostLog()!, why = game.logProblem(lg) ?? (game.inv.count(game.logGhost.item) < 1 ? '丸太がない' : '');
      const deg = Math.round(game.logGhost.pitch * 180 / Math.PI);
      $('bbName').textContent = `🪵 ${game.logGhost.item === 'log' ? '丸太' : '短い丸太'}を置く（残り${game.inv.count(game.logGhost.item)}本）`;
      ($('bbOk') as HTMLButtonElement).textContent = '✓ 置く';
      $('bbTiltVal').textContent = deg === 0 ? '寝かせる' : deg === 90 ? '立てる' : `${deg}°`;
      ($('bbOk') as HTMLButtonElement).disabled = !!why; $('bbWhy').textContent = why || `高さ ${(lg.y - game.player.y).toFixed(1)} m（下の丸太・地面に載る）`;
    } else if (building) {
      ($('bbOk') as HTMLButtonElement).textContent = '✓ 建てる';
      const r = RECIPES.find(x => x.id === game.ghost!.recipe)!, kind = r.out as BuildKind, gp = game.ghostPos()!;
      const why = game.buildProblem(kind, gp.x, gp.z, gp.rot) ?? (game.inv.missing(r).length ? '素材が足りない' : '');
      $('bbName').textContent = `${BUILDS[kind].icon} ${BUILDS[kind].name}を建てる`;
      let ok = '緑の場所に建てられる（歩いて動かせる）';
      if (game.ghost!.level && autoable && !why) { const lp = game.buildLevelPlan(kind, gp.x, gp.z, gp.rot); if (lp.cells.length) ok = `自動整地してから建てる：${game.planInfo(lp).text}`; }
      ($('bbOk') as HTMLButtonElement).disabled = !!why; $('bbWhy').textContent = why || ok;
    }
    renderActions(game, view);
    renderHotbar(game);
    $('goal').textContent = game.hint();
    const craftable = game.recipes().filter(r => !game.inv.missing(r).length).length;
    $('craftBadge').hidden = !craftable; $('craftBadge').textContent = String(craftable);
    if (game.player.moving) $('moveHint').hidden = true;
    $('sleepOv').hidden = !game.sleeping;
    if (hudT < 0) hudT = 0;
    if (!b.alive && $('dead').hidden) { $('dead').hidden = false; $('deadCause').textContent = `${b.cause}で命を落とした（${w.clock()}）`; }
  }
  // 出来事の表示（新しい3件まで）
  if (game.logCount !== logSeen) {
    const fresh = game.log.slice(-Math.min(3, game.logCount - logSeen));
    logSeen = game.logCount;
    $('toast').innerHTML = fresh.map(m => `<div>${m}</div>`).join(''); $('toast').classList.add('on'); toastTimer = 4.5 * 60;
  }
  if (toastTimer > 0 && --toastTimer === 0) $('toast').classList.remove('on');
  void view;
}

boot().catch(e => { console.error(e); $('loading').textContent = '読み込みに失敗しました：' + (e?.message ?? e); });
