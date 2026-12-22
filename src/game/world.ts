// G1 のフィールド＝EARTH TERRARIUM の地球（Three.js と DOM を使わない）。
// 地形・標高・水域（海・湖・川）・岩石は、科学エンジンの地域の詳細地形 generateRegion（src/sim/regional.ts）を
// scripts/build-g1-snapshot.mts でそのまま書き出したもの（public/play/region-*.bin）を読む。ゲーム専用の地形は作らない。
// 地域は全球の1セル（約156 km 四方）。格子の間隔は約153 m で、その間は双線形補間する。
// 木・草・石などの置き場所は、まだ生態系エンジンと同期していないため、気候（降水・気温）・岩石・傾斜・水辺から
// 種で決める推定（将来は生態系・資源の分布と同期させる）。
// G3-2 から、木・草の種類は植物カタログ（catalog/plants.json）と、その場所の気候（気温は標高で下がる）・生物地理区で決める。
import { mulberry, hashStr } from './rng';
import { PLANT_CATALOG, plantById, plantSuitability, realmAt, type Climate, type PlantDef, type PlantForm, type Realm } from './catalog';

export interface RegionMeta {
  size: number; spacing: number; heightScale: number;
  river: { discharge: number; width: number; depth: number; sinuosity: number } | null;
  lakeLevel: number | null; meanHeight: number;
}
export interface EnvSnapshot {
  seed: string; elevation: number; slope: number; rock: string; rockId: number;
  surfaceTemperatureC: number; precipitationMmPerYear: number; soilWaterMm: number;
  cloud: number | null; windMs: number | null; lat: number; lon: number;
  preset: { id: string; name: string; era: string }; note: string; engineVersion: string; cell: number;
  region: RegionMeta;
}

/** 資源の形：植物の形（tree・fruit_tree・bush・herb・grass・palm）と石の種類。植物の種類は ResourceNode.plant */
export type NodeKind = PlantForm | 'stone' | 'flint' | 'boulder';
/** 木・草を置く区画の版（植物の決め方を変えたら上げる。古いセーブの「採った量」は版が違えば読まない） */
export const NODES_VERSION = 2;
export type WaterKind = 'sea' | 'lake' | 'river';
export interface ResourceNode {
  id: string; kind: NodeKind; x: number; z: number; r: number;
  /** 植物カタログの種（石には無い） */
  plant?: string;
  stock: Record<string, number>; max: Record<string, number>; regrowPerDay: Record<string, number>;
  scale: number; rot: number;
  /** 切り倒されて切り株になっている（G2-8）。しばらくすると若木が育ち、また木になる */
  felled?: boolean;
}

/** 川：岸の始まり・最も深くなる所（川の濃さ）、水面がもとの地面より低い分 m */
export const RIVER_BANK = 0.5, RIVER_FULL = 0.85, RIVER_FREEBOARD = 0.3;
/** 掘る・埋める：1 回で変わる高さ・掘れる深さ・盛れる高さ（m） */
export const DIG = { step: 0.5, maxDown: 3, maxUp: 1.5 } as const;
/** 整地で変えられる高さ（もとの地面から）：削る 4 m・盛る 3 m まで（G2-10） */
export const LEVEL_LIMIT = { maxCut: 4, maxFill: 3 } as const;
/** 掘ったますのまわりで川・湖を探す点（ますの左下が 0,0。ふちから 1.2 m 以内） */
const CANAL_PROBE: [number, number][] = [];
for (const d of [-1.2, -0.6, 0.2, 0.5, 0.8, 1.6, 2.2]) for (const e of [-1.2, -0.6, 0.2, 0.5, 0.8, 1.6, 2.2]) if (d < 0 || d > 1 || e < 0 || e > 1) CANAL_PROBE.push([d, e]);
const DIG_OFF = 1_000_000, DIG_SPAN = 2_000_001;
/** 切り株から若木が育ち、また木になるまでの日数（G2-8） */
export const FELL_REGROW_DAYS = 40;
export const CHUNK = 128;          // 木・石などを置く区画 m
export const ROCK = { BASALT: 0, GRANITE: 1, ARC: 2, METAMORPHIC: 3, SEDIMENT: 4 };

export class Region {
  readonly N: number; readonly step: number; readonly half: number; readonly extent: number;
  readonly forest: number;
  readonly riverDepth: number;
  readonly spawn: { x: number; z: number };
  /** 生物地理区（catalog.realmAt：現実の地球の緯度・経度を代理に使う推定） */
  readonly realm: Realm;
  /** 降り立った時の向き（川の方を向く） */
  spawnFacing = 0;
  private chunks = new Map<string, ResourceNode[]>();
  private seed: number;
  /** 一度でも生成した区画の資源（採った量を覚えておく） */
  get chunkCount() { return this.chunks.size; }

  constructor(readonly env: EnvSnapshot, readonly height: Int16Array, readonly waterRock: Uint8Array) {
    this.N = env.region.size; this.step = env.region.spacing; this.half = (this.N - 1) / 2;
    this.extent = this.half * this.step;
    this.seed = hashStr(env.seed + ':g1');
    this.forest = Math.max(0.08, Math.min(0.8, (env.precipitationMmPerYear - 350) / 1300)) * (env.surfaceTemperatureC < 3 ? 0.3 : 1);
    this.riverDepth = env.region.river?.depth ?? 2;
    this.realm = realmAt(env.lat, env.lon);
    this.spawn = this.findSpawn();
    const c = this.climateAt(this.spawn.x, this.spawn.z);
    this.localPlants.push(...PLANT_CATALOG.filter(p => [-1500, -800, 0, 800, 1500].some(dh => plantSuitability(p, { ...c, tempC: c.tempC - 0.0065 * dh, elevM: Math.max(0, c.elevM + dh) }) > 0)));
  }

  /** (x, z) の気候。気温は科学エンジンの地表気温（降り立った地点の標高の値）から、標高 1,000 m あたり 6.5 ℃ 下がる（気温減率） */
  climateAt(x: number, z: number): Climate {
    const e = this.env, h = this.heightAt(x, z);
    return { tempC: e.surfaceTemperatureC - 0.0065 * (h - e.elevation), precipMm: e.precipitationMmPerYear, elevM: Math.max(0, h), realm: this.realm, forest: this.forest };
  }
  /** この地域のどこかで育つ植物（標高の幅 −1,500〜+1,500 m の気温で判定） */
  readonly localPlants: PlantDef[] = [];
  private plantsFor(form: PlantForm, c: Climate) {
    return this.localPlants.filter(p => p.form === form).map(p => ({ p, w: p.abundance * plantSuitability(p, c) })).filter(o => o.w > 0);
  }

  // ---------- 地形 ----------
  private idx(i: number, j: number) { return Math.max(0, Math.min(this.N - 1, j)) * this.N + Math.max(0, Math.min(this.N - 1, i)); }
  /** 格子の点 (i, j) の高さ m。i は東向き、j は南向き（j=0 が北の端）。 */
  gridHeight(i: number, j: number) { return this.height[this.idx(i, j)] * this.env.region.heightScale; }
  gridWater(i: number, j: number) { return this.waterRock[this.idx(i, j)] & 3; }
  gridRock(i: number, j: number) { return this.waterRock[this.idx(i, j)] >> 2; }
  /** 地形データそのままの高さ（双線形補間、川の掘り込みなし）。x は東、z は南向き（m、地域の中心が原点）。 */
  rawHeightAt(x: number, z: number) {
    const fx = (x + this.extent) / this.step, fz = (z + this.extent) / this.step;
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
    const a = this.gridHeight(i, j), b = this.gridHeight(i + 1, j), c = this.gridHeight(i, j + 1), d = this.gridHeight(i + 1, j + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  /** 川の「濃さ」0〜1：格子の川の点を双線形補間（格子の角ばりをなめらかにして、川の流れの形にする） */
  riverMask(x: number, z: number) {
    const fx = (x + this.extent) / this.step, fz = (z + this.extent) / this.step;
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
    const w = (ii: number, jj: number) => this.gridWater(ii, jj) === 3 ? 1 : 0;
    const a = w(i, j), b = w(i + 1, j), c = w(i, j + 1), d = w(i + 1, j + 1);
    if (!(a | b | c | d)) return 0;
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  /** 川床の掘り込み m（G2-alpha.3）。濃さ 0.5 から岸が始まり、0.85 で最も深い（水深＝地域データの川の深さ）。
   *  以前は格子 1 マス（約 150 m）全体を同じ水深にしていたため、岸が無く、四角い水が段々に浮き、渡れなかった */
  riverCarve(x: number, z: number) {
    const m = this.riverMask(x, z); if (m <= RIVER_BANK) return 0;
    const t = Math.min(1, (m - RIVER_BANK) / (RIVER_FULL - RIVER_BANK)), s = t * t * (3 - 2 * t);
    return s * (this.riverDepth + RIVER_FREEBOARD);
  }
  /** 地面の高さ（川は川床まで掘り込む）。 */
  heightAt(x: number, z: number) {
    if (this.dig.size) { const i = Math.floor(x), j = Math.floor(z), d = this.dig.get(this.digKey(i, j)); if (d !== undefined) return this.digLevel(i, j) + d; }
    if (this.ramp.size) { const i = Math.floor(x), j = Math.floor(z), c = this.ramp.get(this.digKey(i, j)); if (c) { const u = x - i, v = z - j; return (c[0] * (1 - u) + c[1] * u) * (1 - v) + (c[2] * (1 - u) + c[3] * u) * v; } }
    return this.rawHeightAt(x, z) - this.riverCarve(x, z);
  }
  /** 整地の外周の斜面（G2-10）：ます → 4 すみの高さ [左下, 右下, 左上, 右上]（x が右、z が上）。ますの中はなめらかに傾く。
   *  となりのますと同じすみの高さを使うので、平らにした所ともとの地面に、段なしでつながる */
  ramp = new Map<number, [number, number, number, number]>();
  /** 掘った・盛った・斜面にしたますか */
  isShaped(i: number, j: number) { const k = this.digKey(i, j); return this.dig.has(k) || this.ramp.has(k); }
  /** 掘った・盛ったますの床の高さの基準：ますの真ん中のもとの高さを 50 cm 刻みにそろえた高さ。
   *  ます全体を水平にするので、斜面でも床が傾かず、となりのますとも同じ高さでつながりやすい（2026-12-19「斜面に掘ると歪む」） */
  digLevel(i: number, j: number) { const b = this.baseHeightAt(i + 0.5, j + 0.5); return Math.floor((b - DIG.step / 2) / DIG.step + 1e-9) * DIG.step + DIG.step; }
  /** 掘る前の地面の高さ（描画の粗い網・掘れる深さの基準） */
  baseHeightAt(x: number, z: number) { return this.rawHeightAt(x, z) - this.riverCarve(x, z); }

  // ---------- 掘る・埋める（G2-8）：遊び用の地面の上書き。地球のシミュレーションのデータは変えない ----------
  /** 1 m 四方のます（x, z の整数部）ごとの、掘った（負）・盛った（正）量 m。ますの床は digLevel＋この量で水平 */
  dig = new Map<number, number>();
  /** 掘った・埋めたたびに増える（描画の作り直しの合図） */
  digVer = 0;
  digKey(i: number, j: number) { return (i + DIG_OFF) * DIG_SPAN + (j + DIG_OFF); }
  digAt(x: number, z: number) { return this.dig.get(this.digKey(Math.floor(x), Math.floor(z))) ?? 0; }
  /** (x, z) のますを 1 回掘る（dir=-1）・埋める（dir=+1）。変わった量 m を返す（0 ならできない） */
  digCell(x: number, z: number, dir: -1 | 1): number {
    const i = Math.floor(x), j = Math.floor(z), k = this.digKey(i, j);
    // 斜面のますを掘る・埋めるときは、真ん中の高さ（50 cm 刻み）の水平な床にしてから
    if (this.ramp.has(k)) { const h = this.cellHeight(i, j); this.ramp.delete(k); this.dig.set(k, Math.round((h - this.digLevel(i, j)) / DIG.step) * DIG.step); }
    const old = this.dig.get(k) ?? 0;
    const v = old + dir * DIG.step;
    if ((dir < 0 && v < -DIG.maxDown - 1e-6) || (dir > 0 && v > DIG.maxUp + 1e-6)) return 0;
    if (Math.abs(v - old) < 1e-6) return 0;
    if (Math.abs(v) < 1e-6) this.dig.delete(k); else this.dig.set(k, v);
    this.digVer++;
    this.updateCanals();
    return v - old;
  }
  // ---------- 水路（G2-8、2026-12-19「穴を掘って川の水をひきたい」） ----------
  /** 水の入った掘ったます → 水面の高さ m。掘るたびに作り直す（保存しない） */
  canal = new Map<number, number>();
  /** 掘ったますのうち、川・湖のふち（1 m 以内）に接し、床が水面より低いますから水が入り、
   *  となりの掘ったますへ、床が水面より低い間つながって広がる（水面は入り口の川の水面）。掘っていない地面で止まる */
  updateCanals() {
    this.canal.clear();
    if (!this.dig.size) return;
    const floor = (k: number) => { const i = Math.floor(k / DIG_SPAN) - DIG_OFF, j = (k % DIG_SPAN) - DIG_OFF; return this.digLevel(i, j) + this.dig.get(k)!; };
    // 入り口：川・湖（海は塩水なので引かない）に接するます
    const q: [number, number][] = [];
    for (const [k, d] of this.dig) {
      if (d >= 0) continue;
      const i = Math.floor(k / DIG_SPAN) - DIG_OFF, j = (k % DIG_SPAN) - DIG_OFF, f = floor(k);
      let best: number | null = null;
      for (const [dx, dz] of CANAL_PROBE) {
        const x = i + dx, z = j + dz, w = this.naturalWaterAt(x, z);
        if (w !== 'river' && w !== 'lake') continue;
        const sf = w === 'lake' ? (this.env.region.lakeLevel ?? this.baseHeightAt(x, z) + 1) : this.rawHeightAt(x, z) - RIVER_FREEBOARD;
        if (sf > f + 0.05 && (best === null || sf > best)) best = sf;
      }
      if (best !== null) q.push([k, best]);
    }
    // 水面の高いものから広げる（低い水面で上書きしない）
    q.sort((a, b) => b[1] - a[1]);
    while (q.length) {
      const [k, lv] = q.shift()!;
      if ((this.canal.get(k) ?? -Infinity) >= lv) continue;
      this.canal.set(k, lv);
      const i = Math.floor(k / DIG_SPAN) - DIG_OFF, j = (k % DIG_SPAN) - DIG_OFF;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nk = this.digKey(i + di, j + dj), nd = this.dig.get(nk);
        if (nd === undefined || floor(nk) >= lv - 0.05 || (this.canal.get(nk) ?? -Infinity) >= lv) continue;
        q.push([nk, lv]); q.sort((a, b) => b[1] - a[1]);
      }
    }
  }
  /** 掘ったます (x, z) のそば（1.2 m 以内）の川・湖の水面の高さ（無ければ null）。水をひくための目安 */
  waterNearCell(x: number, z: number): number | null {
    const i = Math.floor(x), j = Math.floor(z); let best: number | null = null;
    for (const [dx, dz] of CANAL_PROBE) {
      const px = i + dx, pz = j + dz, w = this.naturalWaterAt(px, pz);
      if (w !== 'river' && w !== 'lake') continue;
      const sf = w === 'lake' ? (this.env.region.lakeLevel ?? this.baseHeightAt(px, pz) + 1) : this.rawHeightAt(px, pz) - RIVER_FREEBOARD;
      if (best === null || sf > best) best = sf;
    }
    return best;
  }
  /** ます (i, j) の今の高さ（掘った・盛ったますは水平な床、ほかはますの真ん中のもとの高さ） */
  cellHeight(i: number, j: number) { return this.heightAt(i + 0.5, j + 0.5); }
  /** 整地：ますの床を level（50 cm 刻み）にする。まとめて変えてから水路を一度だけ作り直す。変えたますの数 */
  setLevels(list: readonly (readonly number[])[]): number {
    let n = 0;
    for (const e of list) {
      const [i, j, level] = e, k = this.digKey(i, j);
      if (e.length >= 7) { this.ramp.set(k, [e[3], e[4], e[5], e[6]]); this.dig.delete(k); n++; continue; }
      this.ramp.delete(k);
      const d = Math.max(-LEVEL_LIMIT.maxCut, Math.min(LEVEL_LIMIT.maxFill, Math.round((level - this.digLevel(i, j)) / DIG.step) * DIG.step));
      // 量が 0 のますも「水平な床」として残す（消すと、ますの中がもとの斜面に戻る）
      if (this.dig.has(k) && Math.abs(this.dig.get(k)! - d) < 1e-6) continue;
      this.dig.set(k, d);
      n++;
    }
    if (n) { this.digVer++; this.updateCanals(); }
    return n;
  }
  /** 掘った所の一覧（保存用：[i, j, 高さの差]） */
  rampSave() { return [...this.ramp].map(([k, c]) => [Math.floor(k / DIG_SPAN) - DIG_OFF, (k % DIG_SPAN) - DIG_OFF, ...c.map(v => +v.toFixed(3))]); }
  rampLoad(a: unknown) {
    this.ramp.clear();
    if (Array.isArray(a)) for (const e of a) if (Array.isArray(e) && e.length === 6 && e.every(n => Number.isFinite(n)) && Math.abs(e[0]) < DIG_OFF && Math.abs(e[1]) < DIG_OFF) {
      const k = this.digKey(e[0], e[1]); if (!this.dig.has(k)) this.ramp.set(k, [e[2], e[3], e[4], e[5]]);
    }
    this.digVer++;
  }
  digSave(): [number, number, number][] { return [...this.dig].map(([k, v]) => [Math.floor(k / DIG_SPAN) - DIG_OFF, (k % DIG_SPAN) - DIG_OFF, +v.toFixed(2)]); }
  digLoad(a: unknown) {
    this.dig.clear();
    if (Array.isArray(a)) for (const e of a) if (Array.isArray(e) && e.length === 3 && e.every(n => Number.isFinite(n)) && Math.abs(e[0]) < DIG_OFF && Math.abs(e[1]) < DIG_OFF) {
      const v = Math.max(-LEVEL_LIMIT.maxCut, Math.min(LEVEL_LIMIT.maxFill, Math.round(e[2] / DIG.step) * DIG.step)); this.dig.set(this.digKey(e[0], e[1]), v); // 0 は「もとの高さのまま水平にした床」（整地）
    }
    this.digVer++;
    this.updateCanals();
  }
  slopeAt(x: number, z: number) {
    const e = 4; return Math.hypot(this.heightAt(x + e, z) - this.heightAt(x - e, z), this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
  }
  rockAt(x: number, z: number) { return this.gridRock(Math.round((x + this.extent) / this.step), Math.round((z + this.extent) / this.step)); }
  /** 水面の高さ（その場所に水が無ければ null）。海は 0 m、川は川底＋水深、湖は湖面。 */
  waterSurfaceAt(x: number, z: number): number | null {
    if (this.canal.size) { const c = this.canal.get(this.digKey(Math.floor(x), Math.floor(z))); if (c !== undefined) return c; }
    const w = this.naturalWaterAt(x, z);
    if (!w) return null;
    if (w === 'sea') return 0;
    if (w === 'lake') return this.env.region.lakeLevel ?? this.heightAt(x, z) + 1;
    return this.rawHeightAt(x, z) - RIVER_FREEBOARD;   // 川の水面：もとの地面より少し低い（下流へなめらかに下がる）
  }
  /** その場所の水。格子の最も近い点で判定し、海は高さ 0 m 未満も海とみなす。 */
  waterAt(x: number, z: number): WaterKind | null {
    if (this.canal.size && this.canal.has(this.digKey(Math.floor(x), Math.floor(z)))) return 'river';
    return this.naturalWaterAt(x, z);
  }
  /** 掘った水路を除いた、もとからある水（海・湖・川） */
  naturalWaterAt(x: number, z: number): WaterKind | null {
    const i = Math.round((x + this.extent) / this.step), j = Math.round((z + this.extent) / this.step);
    const w = this.gridWater(i, j);
    if (w === 1 || this.rawHeightAt(x, z) < 0) return 'sea';
    if (w === 2) return 'lake';
    return this.riverCarve(x, z) > RIVER_FREEBOARD ? 'river' : null;
  }
  /** 水の深さ m（陸は 0）。 */
  depthAt(x: number, z: number) { const s = this.waterSurfaceAt(x, z); return s === null ? 0 : Math.max(0, s - this.heightAt(x, z)); }
  /** 近くの水（半径 r m）。真水（川・湖）を優先して返す。 */
  nearWater(x: number, z: number, r = 4): WaterKind | null {
    let found: WaterKind | null = null;
    for (let a = 0; a < 8; a++) for (const d of [0, r * 0.5, r]) {
      const w = this.waterAt(x + Math.cos(a * Math.PI / 4) * d, z + Math.sin(a * Math.PI / 4) * d);
      if (w === 'river' || w === 'lake') return w;
      if (w) found = w;
    }
    return found;
  }
  inBounds(x: number, z: number, m = 500) { return Math.abs(x) < this.extent - m && Math.abs(z) < this.extent - m; }

  /** 降り立つ場所：地域の中心に近い、川（真水）のそばの乾いたなだらかな陸 */
  private findSpawn() {
    let best = { x: 0, z: 0 }, bd = Infinity;
    const st = this.step;
    for (let j = 1; j < this.N - 1; j += 2) for (let i = 1; i < this.N - 1; i += 2) {
      if (this.gridWater(i, j) !== 3) continue;
      const x = i * st - this.extent, z = j * st - this.extent;
      const d = Math.hypot(x, z);
      if (d >= bd) continue;
      // 川の中心から外へ 6 m ずつ進み、最初の乾いたなだらかな陸（岸から 8 m）を降り立つ場所にする
      for (let a = 0; a < 16 && d < bd; a++) {
        const ux = Math.cos(a * Math.PI / 8), uz = Math.sin(a * Math.PI / 8);
        for (let t = 6; t < st * 2; t += 6) {
          const px = x + ux * t, pz = z + uz * t;
          if (this.waterAt(px, pz)) continue;
          const qx = px + ux * 8, qz = pz + uz * 8;
          if (!this.waterAt(qx, qz) && this.heightAt(qx, qz) > 1 && this.slopeAt(qx, qz) < 0.15) { best = { x: qx, z: qz }; bd = d; this.spawnFacing = Math.atan2(-ux, -uz); }
          break;
        }
      }
    }
    if (bd === Infinity) {
      for (let r = 0; r < this.extent; r += 50) for (let a = 0; a < 12; a++) { const x = Math.cos(a) * r, z = Math.sin(a) * r; if (!this.waterAt(x, z) && this.heightAt(x, z) > 1) return { x, z }; }
    }
    return best;
  }

  // ---------- 資源（区画ごとに必要な時だけ作る） ----------
  chunkKey(cx: number, cz: number) { return `${cx},${cz}`; }
  /** (x, z) のまわり半径 r m の区画を用意し、その中の資源を返す。 */
  nodesNear(x: number, z: number, r: number): ResourceNode[] {
    const out: ResourceNode[] = [];
    const c0x = Math.floor((x - r) / CHUNK), c1x = Math.floor((x + r) / CHUNK), c0z = Math.floor((z - r) / CHUNK), c1z = Math.floor((z + r) / CHUNK);
    for (let cz = c0z; cz <= c1z; cz++) for (let cx = c0x; cx <= c1x; cx++) {
      for (const n of this.chunk(cx, cz)) if (Math.abs(n.x - x) <= r && Math.abs(n.z - z) <= r) out.push(n);
    }
    return out;
  }
  chunk(cx: number, cz: number): ResourceNode[] {
    const key = this.chunkKey(cx, cz);
    let list = this.chunks.get(key);
    if (list) return list;
    list = [];
    const rnd = mulberry(this.seed ^ Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663));
    const area = CHUNK * CHUNK;
    const f = this.forest;
    // 形ごとの数（G1 の量を引きつぐ）。どの種類にするかは、区画の中心の気候で育つ植物から、多さ×育ちやすさの重みで選ぶ
    const counts: Record<NodeKind, number> = {
      tree: area / 170 * f, fruit_tree: area / 170 * f * 0.06, bush: 14 * (0.4 + f), herb: 18 * (0.4 + f), palm: 4 * f, grass: 22 * (1.1 - f * 0.6),
      stone: 14, flint: 2.5, boulder: 3,
    };
    const clim = this.climateAt((cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK);
    let k = 0;
    for (const kind of Object.keys(counts) as NodeKind[]) {
      const isPlant = kind !== 'stone' && kind !== 'flint' && kind !== 'boulder';
      const choices = isPlant ? this.plantsFor(kind as PlantForm, clim) : [];
      if (isPlant && !choices.length) continue;
      const total = choices.reduce((a, o) => a + o.w, 0);
      const want = Math.floor(counts[kind]) + (rnd() < counts[kind] % 1 ? 1 : 0);
      for (let n = 0, tries = 0; n < want && tries < want * 8; tries++) {
        const x = (cx + rnd()) * CHUNK, z = (cz + rnd()) * CHUNK;
        if (!this.inBounds(x, z, 50) || this.waterAt(x, z) || this.heightAt(x, z) < 0.5) continue;
        const slope = this.slopeAt(x, z), h = this.heightAt(x, z), rock = this.rockAt(x, z);
        // 木：急斜面・高すぎる所（森林限界の目安 2,800 m）・海辺には生えにくい。森は区画内でまとまる
        if ((kind === 'tree' || kind === 'fruit_tree' || kind === 'palm') && (slope > 0.6 || h > 2800 || this.nearWater(x, z, 6) === 'sea' || rnd() > 0.85)) continue;
        if ((kind === 'bush' || kind === 'herb') && slope > 0.7) continue;
        // チャート（フリント）は堆積岩・川原に多い（そのほかでは少ない）
        if (kind === 'flint' && !(rock === ROCK.SEDIMENT || this.nearWater(x, z, 40) === 'river') && rnd() > 0.25) continue;
        // 岩の塊は急な所・岩盤の所に多い
        if (kind === 'boulder' && slope < 0.15 && rnd() > 0.3) continue;
        let plant: PlantDef | undefined;
        if (isPlant) { let t = rnd() * total; plant = choices.find(o => (t -= o.w) <= 0)?.p ?? choices[choices.length - 1].p; }
        const r = kind === 'tree' || kind === 'fruit_tree' ? 0.45 : kind === 'palm' ? 0.35 : kind === 'boulder' ? 1.3 : 0;
        list.push(makeNode(`${key}:${k++}`, kind, x, z, r, rnd, plant));
        n++;
      }
    }
    for (const n of list) if (this.felled.has(n.id)) { n.felled = true; for (const k2 in n.stock) n.stock[k2] = 0; }
    this.chunks.set(key, list);
    return list;
  }
  /** 切り倒した木（id → 倒した日）。FELL_REGROW_DAYS たつと若木が育ってまた木になる（G2-8） */
  felled = new Map<string, number>();
  fell(n: ResourceNode, day: number) { this.felled.set(n.id, day); n.felled = true; for (const k in n.stock) n.stock[k] = 0; }
  /** 保存データから（[id, 日] の並び）。すでに作った区画にも反映する */
  restoreFelled(a: unknown) {
    this.felled.clear();
    if (Array.isArray(a)) for (const v of a) if (Array.isArray(v) && typeof v[0] === 'string' && Number.isFinite(v[1])) this.felled.set(v[0], v[1]);
    for (const list of this.chunks.values()) for (const n of list) { const f = this.felled.has(n.id); if (f) { n.felled = true; for (const k in n.stock) n.stock[k] = 0; } else if (n.felled) { n.felled = false; n.stock = { ...n.max }; } }
  }
  /** 倒してから日数のたった木を元に戻す */
  regrowFelled(today: number) {
    for (const [id, d] of this.felled) {
      if (today - d < FELL_REGROW_DAYS) continue;
      this.felled.delete(id);
      const [cx, cz] = id.split(':')[0].split(',').map(Number), key = this.chunkKey(cx, cz);
      const n = this.chunks.get(key)?.find(o => o.id === id);
      if (n) { n.felled = false; n.stock = { ...n.max }; }
    }
  }
  /** 植物の再生（日数ぶん、生成済みの区画すべて）。石は増えない。 */
  regrow(days: number) {
    for (const list of this.chunks.values()) for (const n of list) if (!n.felled) for (const k in n.regrowPerDay) n.stock[k] = Math.min(n.max[k], (n.stock[k] ?? 0) + n.regrowPerDay[k] * days);
  }
  /** 保存用：最初の量から変わった資源だけ */
  changedStocks(): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = {};
    for (const list of this.chunks.values()) for (const n of list) if (Object.keys(n.max).some(k => Math.abs((n.stock[k] ?? 0) - n.max[k]) > 1e-6)) out[n.id] = { ...n.stock };
    return out;
  }
  restoreStocks(s: Record<string, Record<string, number>>) {
    for (const [id, stock] of Object.entries(s)) {
      const [cx, cz] = id.split(':')[0].split(',').map(Number);
      const n = this.chunk(cx, cz).find(o => o.id === id);
      if (n) n.stock = { ...stock };
    }
  }
}

function makeNode(id: string, kind: NodeKind, x: number, z: number, r: number, rnd: () => number, plant?: PlantDef): ResourceNode {
  const stock: Record<string, number> = {}, regrow: Record<string, number> = {};
  if (plant) for (const p of plant.parts) { stock[p.item] = p.stock; if (p.regrow) regrow[p.item] = p.regrow; }
  else if (kind === 'stone' || kind === 'flint') stock[kind] = 2; // 石は増えない
  return { id, kind, x, z, r, plant: plant?.gid, stock: { ...stock }, max: { ...stock }, regrowPerDay: regrow, scale: 0.75 + rnd() * 0.6, rot: rnd() * Math.PI * 2 };
}
/** 資源の植物（石は undefined） */
export const nodePlant = (n: ResourceNode) => n.plant ? plantById(n.plant) : undefined;

/** 地域のデータを読む（ブラウザ：fetch、テスト：Buffer を渡す） */
export function regionFromBuffers(env: EnvSnapshot, height: ArrayBuffer, waterRock: ArrayBuffer) {
  return new Region(env, new Int16Array(height), new Uint8Array(waterRock));
}
