import * as THREE from 'three';
import { DISPLAY_RADIUS } from '../sim/constants';
import type { Vec3 } from '../sim/cubesphere';

/**
 * 地球儀カメラ。宇宙から地上付近まで連続してズームできる。
 *
 * 状態：注視点の局所座標系（四元数 Q：Y=鉛直上、-Z=前方、X=右）、注視点からの距離 d、傾き tilt。
 * 緯度経度ではなく四元数で回すため、極や経度180度でも特異点が無い。
 * 遠景では真上から見下ろし、近づくほど自動で地平線側へ傾く（地上視点への移行）。
 * 重力方向は球の中心向き（局所座標系の -Y）。
 */
export class GlobeCamera {
  readonly camera: THREE.PerspectiveCamera;
  q = new THREE.Quaternion();
  distance = DISPLAY_RADIUS * 2.6;
  tilt = 0;
  /** ユーザーが傾きを手動で変えたか（遠くへズームアウトすると自動に戻る） */
  manualTilt = false;
  readonly minDistance = 0.012;
  readonly maxDistance = DISPLAY_RADIUS * 5;
  /** 地表の表示半径を返す関数（めり込み防止と注視点の高さに使う） */
  surfaceRadius: (d: Vec3) => number = () => DISPLAY_RADIUS;
  private anim: null | { q0: THREE.Quaternion; q1: THREE.Quaternion; d0: number; d1: number; t0: number; tilt0: number; tilt1: number; ms: number } = null;
  changed = true;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.01, DISPLAY_RADIUS * 20);
    // 初期位置：緯度20度・経度0度あたりを正面に
    this.q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2 + THREE.MathUtils.degToRad(20));
  }

  /** 惑星全体が画面に収まる距離（縦長の画面でも横幅に収める） */
  fitDistance() {
    const half = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const halfMin = Math.min(half, Math.atan(Math.tan(half) * this.camera.aspect));
    return DISPLAY_RADIUS * 1.06 / Math.sin(halfMin) - DISPLAY_RADIUS;
  }

  /** 距離に応じた最大の傾き（遠いと0、地表付近で約74度） */
  maxTilt(d = this.distance) {
    const t = THREE.MathUtils.clamp(1 - Math.log(d / 0.3) / Math.log(DISPLAY_RADIUS * 1.4 / 0.3), 0, 1);
    return 1.32 * t ** 0.8;
  }

  up() { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.q); }
  forward() { return new THREE.Vector3(0, 0, -1).applyQuaternion(this.q); }
  right() { return new THREE.Vector3(1, 0, 0).applyQuaternion(this.q); }

  /** 画面のドラッグで惑星を回す（指の下の地面がついてくる程度の速さ） */
  pan(dx: number, dy: number, viewportHeight: number) {
    this.anim = null;
    const visible = 2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const k = visible / viewportHeight / DISPLAY_RADIUS;
    const rx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -dy * k);
    const rz = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), dx * k);
    this.q.multiply(rx).multiply(rz).normalize();
    this.changed = true;
  }
  rotateHeading(angle: number) {
    this.anim = null;
    this.q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle)).normalize();
    this.changed = true;
  }
  addTilt(delta: number) {
    this.anim = null;
    this.manualTilt = true;
    this.tilt = THREE.MathUtils.clamp(this.tilt + delta, 0, this.maxTilt());
    this.changed = true;
  }
  /** いちばん近い距離でさらに近づこうとしたとき（顕微鏡の視点へ進むため） */
  onPastMin: () => void = () => {};
  private pastMin = 1;
  zoom(factor: number) {
    this.anim = null;
    if (factor < 1 && this.distance <= this.minDistance * 1.02) { this.pastMin *= factor; if (this.pastMin < 0.5) { this.pastMin = 1; this.onPastMin(); } }
    else if (factor > 1) this.pastMin = 1;
    this.distance = THREE.MathUtils.clamp(this.distance * factor, this.minDistance, this.maxDistance);
    if (this.distance > DISPLAY_RADIUS * 1.2) this.manualTilt = false;
    this.changed = true;
  }

  /** 北を画面の上へ（極の真上では北が定まらないので何もしない） */
  northUp() {
    const u = this.up(), f = this.forward();
    const north = new THREE.Vector3(0, 1, 0).addScaledVector(u, -u.y);
    if (north.lengthSq() < 1e-6) return;
    north.normalize();
    const angle = Math.atan2(f.clone().cross(north).dot(u), f.dot(north));
    this.flyTo(u, this.distance, this.tilt, this.q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle)));
  }

  /** 方向 dir の地点へ移動する */
  flyTo(dir: THREE.Vector3, distance: number, tilt: number, target?: THREE.Quaternion) {
    let q1 = target;
    if (!q1) {
      // 今の向きのまま、注視点が dir に来るように最短回転
      const r = new THREE.Quaternion().setFromUnitVectors(this.up(), dir.clone().normalize());
      q1 = r.multiply(this.q.clone());
    }
    this.anim = { q0: this.q.clone(), q1: q1.normalize(), d0: this.distance, d1: distance, t0: performance.now(), tilt0: this.tilt, tilt1: tilt, ms: 1100 };
    this.manualTilt = tilt > 0;
  }
  animating() { return this.anim !== null; }

  /** 毎フレーム：カメラの位置と向きを計算する。変化があれば true */
  update(): boolean {
    if (this.anim) {
      const a = this.anim;
      const t = Math.min(1, (performance.now() - a.t0) / a.ms);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      this.q.slerpQuaternions(a.q0, a.q1, e);
      this.distance = Math.exp(Math.log(a.d0) + (Math.log(a.d1) - Math.log(a.d0)) * e);
      this.tilt = a.tilt0 + (a.tilt1 - a.tilt0) * e;
      if (t >= 1) this.anim = null;
      this.changed = true;
    }
    if (!this.changed) return false;
    const max = this.maxTilt();
    if (!this.manualTilt) this.tilt = max * 0.85;
    this.tilt = Math.min(this.tilt, max);
    const u = this.up(), f = this.forward();
    const ud: Vec3 = [u.x, u.y, u.z];
    const pivotR = Math.max(DISPLAY_RADIUS, this.surfaceRadius(ud));
    const pivot = u.clone().multiplyScalar(pivotR);
    // めり込み防止：カメラ位置の地表より上に保つ（足りなければ距離を伸ばす）
    let pos = new THREE.Vector3();
    for (let i = 0; i < 6; i++) {
      pos = pivot.clone().addScaledVector(u, this.distance * Math.cos(this.tilt)).addScaledVector(f, -this.distance * Math.sin(this.tilt));
      const dir = pos.clone().normalize();
      const ground = this.surfaceRadius([dir.x, dir.y, dir.z]);
      const clearance = pos.length() - ground;
      const need = 0.006 + this.distance * 0.05;
      if (clearance >= need) break;
      this.distance = Math.min(this.maxDistance, this.distance + (need - clearance) * 1.2);
    }
    this.camera.position.copy(pos);
    this.camera.up.copy(f.clone().multiplyScalar(Math.cos(this.tilt)).addScaledVector(u, Math.sin(this.tilt)));
    this.camera.lookAt(pivot);
    // 近クリップ面は地表からの高さに合わせて動かす（深度バッファの精度を保つ）
    const alt = Math.max(0.005, pos.length() - pivotR);
    this.camera.near = Math.max(0.0005, Math.min(alt * 0.3, this.distance * 0.2));
    this.camera.far = pos.length() + DISPLAY_RADIUS * 2.5;
    this.camera.updateProjectionMatrix();
    this.changed = false;
    return true;
  }

  /** 保存用の状態 */
  toJSON() { return { q: this.q.toArray(), distance: this.distance, tilt: this.tilt, manualTilt: this.manualTilt }; }
  fromJSON(v: { q: number[]; distance: number; tilt: number; manualTilt: boolean } | undefined) {
    if (!v || !Array.isArray(v.q) || v.q.length !== 4 || !v.q.every(Number.isFinite)) return;
    this.q.fromArray(v.q).normalize();
    this.distance = THREE.MathUtils.clamp(v.distance, this.minDistance, this.maxDistance);
    this.tilt = v.tilt; this.manualTilt = v.manualTilt; this.changed = true;
  }
}

/** ポインター（タッチ・マウス）操作を GlobeCamera へ渡す */
export function attachControls(el: HTMLElement, cam: GlobeCamera, onTap: (x: number, y: number) => void) {
  const pts = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number; t: number; moved: number } | null = null;
  let mouseButton = -1;
  let prevPinch: { dist: number; angle: number; cx: number; cy: number } | null = null;

  const pinchState = () => {
    const [a, b] = [...pts.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), angle: Math.atan2(b.y - a.y, b.x - a.x), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  };

  el.addEventListener('pointerdown', e => {
    el.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    mouseButton = e.pointerType === 'mouse' ? e.button : -1;
    if (pts.size === 1) start = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
    else start = null;
    if (pts.size === 2) prevPinch = pinchState();
  });
  el.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (start) start.moved += Math.abs(dx) + Math.abs(dy);
    if (pts.size === 1) {
      const rotateMode = e.pointerType === 'mouse' && (mouseButton === 2 || mouseButton === 1 || e.ctrlKey || e.shiftKey);
      if (rotateMode) { cam.rotateHeading(-dx * 0.006); cam.addTilt(dy * 0.006); }
      else cam.pan(dx, dy, el.clientHeight);
    } else if (pts.size === 2 && prevPinch) {
      const now = pinchState();
      if (now.dist > 0 && prevPinch.dist > 0) cam.zoom(prevPinch.dist / now.dist);
      let da = now.angle - prevPinch.angle;
      if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
      cam.rotateHeading(da);
      cam.addTilt((now.cy - prevPinch.cy) * 0.005);
      cam.pan(now.cx - prevPinch.cx, 0, el.clientHeight);
      prevPinch = now;
    }
  });
  const end = (e: PointerEvent) => {
    if (start && pts.size === 1 && start.moved < 8 && performance.now() - start.t < 450) onTap(e.clientX, e.clientY);
    pts.delete(e.pointerId);
    if (pts.size < 2) prevPinch = null;
    if (pts.size === 1) { start = null; }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', e => { pts.delete(e.pointerId); prevPinch = null; start = null; });
  el.addEventListener('wheel', e => { e.preventDefault(); cam.zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });
  el.addEventListener('contextmenu', e => e.preventDefault());
  // iOS Safari のページ拡大を止める
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) el.addEventListener(ev, e => e.preventDefault());
}
