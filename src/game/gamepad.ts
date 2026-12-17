// コントローラー（Nintendo Switch Proコントローラーなど、ブラウザの Gamepad API で読める物）。
// iPhone（iOS 16 以降）・Mac・PC の Safari / Chrome で、Bluetooth でつないだ Proコン が「standard」配置で読める。
// standard 配置はボタンの「位置」で番号が決まる：0=下(Proコンの B) 1=右(A) 2=左(Y) 3=上(X)。
// 操作はゼルダ（BotW）に近づける：A＝アクション、B＝走る／戻る、X＝しゃがむ、Y＝2番目のアクション、
// L/R＝道具の持ち替え（メニューでは画面の切り替え）、ZR＝攻撃、ZL＝カメラを後ろへ、＋＝ポーチ、−＝図鑑。
// 建築中：左スティックで歩く、L/R で回す、十字キーでボタンを選ぶ、ZR で建てる、B でやめる。
// メニューと建築は「見えているボタンを十字キー／左スティックで選んで A で押す」共通の仕組みで動かす。

export interface PadTarget {
  /** 左スティック（移動） */
  moveX: number; moveZ: number;
  /** B を押している間は走る */
  padRun: boolean;
}
interface PadHooks {
  menuOpen(): boolean;
  closeMenu(): void;
  openMenu(scr?: string): void;
  building(): boolean;
  look(dx: number, dy: number): void;
  camBehind(): void;
  toast(msg: string): void;
}

const B = { B: 0, A: 1, Y: 2, X: 3, L: 4, R: 5, ZL: 6, ZR: 7, MINUS: 8, PLUS: 9, LS: 10, RS: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 } as const;
const DEAD = 0.18;
const dz = (v: number) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

/** 今いちばん手前にある画面（メニュー・はじめの画面・建築のバー・倒れた画面） */
function activeLayer(menuOpen: boolean, building: boolean): HTMLElement | null {
  const vis = (id: string) => { const e = document.getElementById(id); return e && !e.hidden && e.getClientRects().length > 0 ? e : null; };
  return vis('intro') ?? vis('dead') ?? vis('talk') ?? (menuOpen ? vis('pouch') : null) ?? (building ? vis('buildBar') : null);
}
function buttonsIn(layer: HTMLElement): HTMLElement[] {
  return Array.from(layer.querySelectorAll<HTMLElement>('button')).filter(b => {
    if ((b as HTMLButtonElement).disabled || b.closest('[hidden]') || !b.getClientRects().length || getComputedStyle(b).visibility === 'hidden') return false;
    const r = b.getBoundingClientRect(); return r.width > 4 && r.height > 4;
  });
}
/** ボタンを後で探し直すための手がかり（画面を描き直すとボタンが作り直されるため） */
function keyOf(b: HTMLElement): string {
  const ds = Object.entries(b.dataset).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}="${CSS.escape(v ?? '')}"]`).join('');
  const holder = b.closest('[id]');
  return `${holder ? '#' + CSS.escape(holder.id) + ' ' : ''}${b.id ? '#' + CSS.escape(b.id) : 'button' + ds}`;
}

export class Gamepad {
  connected = false;
  private stickHeld = false;
  private prev: boolean[] = [];
  private focus: HTMLElement | null = null;
  private focusKey = '';
  private navHeld = 0; private navDir = '';
  constructor(private st: PadTarget, private h: PadHooks) {
    addEventListener('gamepadconnected', e => { this.connected = true; document.body.classList.add('pad'); this.h.toast(`🎮 コントローラーをつなぎました（${(e as GamepadEvent).gamepad.id.split('(')[0].trim() || 'ゲームパッド'}）`); });
    addEventListener('gamepaddisconnected', () => { this.connected = !!this.pad(); if (!this.connected) { document.body.classList.remove('pad'); this.setFocus(null); this.st.moveX = this.st.moveZ = 0; this.st.padRun = false; } });
  }
  private pad(): globalThis.Gamepad | null {
    const list = navigator.getGamepads?.() ?? [];
    for (const g of list) if (g && g.connected) return g;
    return null;
  }

  /** 毎フレーム呼ぶ */
  poll(dt: number) {
    const g = this.pad(); if (!g) return;
    if (!this.connected) { this.connected = true; document.body.classList.add('pad'); }
    const btn = (i: number) => !!g.buttons[i]?.pressed;
    const down = (i: number) => btn(i) && !this.prev[i];
    const ax = (i: number) => dz(g.axes[i] ?? 0);
    const menu = this.h.menuOpen(), building = this.h.building();
    const layer = activeLayer(menu, building);

    if (layer) {
      // メニュー・はじめの画面・建築：十字キー／左スティックでボタンを選び、A で押す
      this.st.moveX = this.st.moveZ = 0; this.st.padRun = false;
      if (this.focus && !this.focus.isConnected) this.focus = this.focusKey ? layer.querySelector<HTMLElement>(this.focusKey) : null;
      const list = buttonsIn(layer);
      if (!this.focus || !list.includes(this.focus) || !layer.contains(this.focus)) this.setFocus(list.find(b => b.classList.contains('main') || b.id === 'startBtn' || b.id === 'resumeBtn' || b.id === 'bbOk') ?? list.find(b => b.matches('.cell, [data-id]')) ?? list[0] ?? null);
      const lx = ax(0), ly = ax(1);
      // 建築中は左スティックで歩いて見本を動かす（ボタン選びは十字キーだけ）
      const useStick = !building;
      const dir = btn(B.UP) || useStick && ly < -0.6 ? 'up' : btn(B.DOWN) || useStick && ly > 0.6 ? 'down' : btn(B.LEFT) || useStick && lx < -0.6 ? 'left' : btn(B.RIGHT) || useStick && lx > 0.6 ? 'right' : '';
      if (dir) {
        // 押した瞬間に1つ、押し続けると 0.35 秒後から 0.12 秒ごとに進む
        if (dir !== this.navDir) { this.navHeld = 0; this.move(list, dir); } else { this.navHeld += dt; if (this.navHeld > 0.35) { this.navHeld -= 0.12; this.move(list, dir); } }
      }
      this.navDir = dir;
      if (down(B.A) && this.focus) { const f = this.focus; this.focusKey = keyOf(f); f.click(); }
      if (building) {
        if (down(B.L)) document.getElementById('bbRotL')?.click();
        if (down(B.R)) document.getElementById('bbRotR')?.click();
        if (down(B.B)) document.getElementById('bbCancel')?.click();
        if (down(B.ZR)) document.getElementById('bbOk')?.click();
        // 左スティックで歩く（見本は目の前についてくる）、右スティックでカメラ
        this.st.moveX = -ax(0); this.st.moveZ = -ax(1);
        this.h.look(ax(2), ax(3));
      } else if (menu) {
        if (down(B.B) || down(B.PLUS)) this.h.closeMenu();
        if (down(B.L) || down(B.R)) this.railStep(down(B.R) ? 1 : -1);
        if (down(B.MINUS)) this.h.openMenu('map');
      }
    } else {
      this.setFocus(null);
      // フィールド：左スティックで移動、右スティックでカメラ。
      // スティックを倒していない間は書き込まない（コントローラーがつながったままでも、画面のタッチのスティックが効くように）
      const lx = ax(0), ly = ax(1);
      if (lx || ly || this.stickHeld) { this.st.moveX = -lx; this.st.moveZ = -ly; }
      this.stickHeld = !!(lx || ly);
      // 走るのは B を押している間だけ（スティックを端まで倒しても歩き）
      this.st.padRun = btn(B.B);
      this.h.look(ax(2), ax(3));
      const actions = Array.from(document.querySelectorAll<HTMLElement>('#actions button'));
      const press = (b?: HTMLElement | null) => { if (!b) return; b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); };
      if (down(B.A)) press(document.querySelector<HTMLElement>('#actions button.main') ?? actions[0]);
      if (down(B.Y)) press(actions.filter(b => !b.classList.contains('main'))[0]);
      if (down(B.ZR)) press(document.querySelector<HTMLElement>('#actions button[data-id="attack"]') ?? document.querySelector<HTMLElement>('#actions button.main'));
      if (down(B.X) || down(B.LS)) document.getElementById('crouchBtn')?.click();
      if (down(B.ZL) || down(B.RS)) this.h.camBehind();
      if (down(B.L) || down(B.R)) this.hotbarStep(down(B.R) ? 1 : -1);
      if (down(B.PLUS)) this.h.openMenu();
      if (down(B.MINUS)) this.h.openMenu('map');
      if (down(B.UP)) document.getElementById('infoBtn')?.click();
    }
    this.prev = g.buttons.map(b => b.pressed);
  }

  private setFocus(b: HTMLElement | null) {
    if (this.focus === b) return;
    this.focus?.classList.remove('padFocus');
    this.focus = b;
    if (b) { b.classList.add('padFocus'); b.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); this.focusKey = keyOf(b); }
  }
  /** 選んでいるボタンから、指定の方向にいちばん近いボタンへ移る */
  private move(list: HTMLElement[], dir: string) {
    if (!this.focus) { this.setFocus(list[0] ?? null); return; }
    const c = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    const from = c(this.focus.getBoundingClientRect());
    const v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir as 'up']!;
    let best: HTMLElement | null = null, bestS = Infinity;
    for (const b of list) {
      if (b === this.focus) continue;
      const p = c(b.getBoundingClientRect()), dx = p.x - from.x, dy = p.y - from.y;
      const along = dx * v[0] + dy * v[1]; if (along < 4) continue;
      const across = Math.abs(dx * v[1] - dy * v[0]);
      const s = along + across * 2.2; if (s < bestS) { bestS = s; best = b; }
    }
    // 持ち物・図鑑などのマス目は、選ぶだけで詳しい説明が出る（ゼルダと同じ）。決定ボタンは A で押す
    if (best) { this.setFocus(best); if (best.classList.contains('cell')) { this.focusKey = keyOf(best); best.click(); } }
  }
  private hotbarStep(d: number) {
    const bs = Array.from(document.querySelectorAll<HTMLElement>('#hotbar button'));
    if (!bs.length) return;
    const i = bs.findIndex(b => b.classList.contains('on'));
    bs[((i < 0 ? 0 : i + d) % bs.length + bs.length) % bs.length].click();
  }
  private railStep(d: number) {
    const bs = Array.from(document.querySelectorAll<HTMLElement>('#phRail button'));
    const i = bs.findIndex(b => b.classList.contains('on'));
    bs[((i + d) % bs.length + bs.length) % bs.length]?.click();
    this.setFocus(null);
  }
}
