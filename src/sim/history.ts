import { fnv1a } from './hash';
import { normalizeParams, type PlanetParams } from './planet';
import { Plates, type PlateMeta } from './tectonics';
import type { RngState } from './rng';
import { ENGINE_VERSION, SAVE_FORMAT_VERSION } from './version';
import { generateWorld, restoreOceanStats, computeSlope, type WorldState } from './world';

/**
 * 歴史保存の基盤。
 * - 世界線：同じ初期条件から分岐した歴史。分岐元の世界線と分岐時刻を持つ。
 * - スナップショット：ある時刻の物理状態（描画データは含めない。描画は物理状態から再生成する）。
 * - イベント：地質活動・災害などの記録（Phase 1-3 以降で追加される）。
 */
export interface HistoryEvent {
  time: number;          // 年
  kind: string;          // 'generated' など
  cause: string;
  location?: { lat: number; lon: number };
  magnitude?: number;
  detail?: Record<string, unknown>;
}

export interface SnapshotMeta { time: number; hash: string; fields: string[] }

export interface WorldlineRecord {
  format: 'earth-terrarium/worldline';
  formatVersion: number;
  engineVersion: string;
  worldlineId: string;
  parentWorldlineId: string | null;
  branchTime: number | null;
  seed: string;
  params: PlanetParams;
  simTime: number;
  rng: RngState;
  createdAt: string;
  savedAt: string;
  snapshots: SnapshotMeta[];
  events: HistoryEvent[];
  /** 地球の歴史の時系列（sim/timeline.ts。古い保存には無い） */
  timeline?: import('./timeline').Timeline;
  /**
   * 実行・保存の再現性の版（S12.18。科学計算の式の版 SCIENCE_VERSION とは別）。1 = 保存に計算中の params（大気の組成など）を書く手順（アプリ 0.30.18 以降・PC 計算エンジン）。
   * 無い保存は、0.30.18 より前のアプリの保存か由来が分からない（大気の組成が保存した時の計算の値でない場合がある）。旧アプリとの結果の互換性は保証しない
   */
  saveRepro?: number;
  /** 保存の由来（S12.18）：'app' アプリ・'pc-longrun' PC 計算エンジン。無ければ不明 */
  origin?: 'app' | 'pc-longrun';
  /**
   * この世界線がこれまでに通った保存の再現性の版のうち、いちばん古いもの（S12.19。永続的な来歴）。版の古い保存を読み込んで保存し直しても
   * 下がったまま残り、その区間を計算した版の注意を消さない。無ければ saveRepro（それも無く計算が進んでいれば 0 = 不明）
   */
  reproLowest?: number;
}
/**
 * いまの実行・保存の再現性の版。1（S12.18）：保存に計算中の params を書く。2（S12.19）：環境と生命を環境の 1 刻みごとに同じ関数で結合する
 * （1 までのアプリ・PC 計算エンジンは生命を実時間・保存の時にまとめて進めたので、保存の頻度・端末の速さで結果が変わった）
 */
export const SAVE_REPRO_VERSION = 2;
/**
 * 再現性の版・来歴が、このアプリで扱える値かを調べる（S12.20、チャッピーの「S12.19 中間レビュー」項目3）。扱えなければ理由を返す。
 * 扱えない：いまより新しい版（未知の将来版）・整数でない値（NaN・Infinity・小数・文字列など）・負の値・来歴が版より新しい（矛盾）。
 * 以前の stampRepro は Math.min で未知の将来版を今の版へ丸めて上書きしたため、保存し直すだけで注意が消えた。
 * 扱えない記録は計算・上書きしない（読み込みと保存を拒否し、元の記録をそのまま残す）
 */
export function reproVersionError(r: Pick<WorldlineRecord, 'saveRepro' | 'reproLowest'>): string | null {
  const ok = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= SAVE_REPRO_VERSION;
  if (r.saveRepro !== undefined && !ok(r.saveRepro)) return `このアプリが知らない再現性の版（saveRepro = ${String(r.saveRepro)}）の記録です。新しい版のアプリで開いてください（この版では計算も上書きもしません）`;
  if (r.reproLowest !== undefined && !ok(r.reproLowest)) return `このアプリが知らない再現性の来歴（reproLowest = ${String(r.reproLowest)}）の記録です。新しい版のアプリで開いてください（この版では計算も上書きもしません）`;
  if (r.reproLowest !== undefined && r.saveRepro !== undefined && r.reproLowest > r.saveRepro) return `再現性の来歴（reproLowest = ${r.reproLowest}）が版（saveRepro = ${r.saveRepro}）より新しく、矛盾しています（この版では計算も上書きもしません）`;
  if (r.reproLowest !== undefined && r.saveRepro === undefined) return `再現性の来歴（reproLowest = ${r.reproLowest}）があるのに版（saveRepro）がありません（この版では計算も上書きもしません）`;
  return null;
}
/**
 * 保存の時に再現性の版・由来・来歴を記録する（記録の simTime を更新する前に呼ぶ）。来歴（reproLowest）は下がる向きにだけ変わる。
 * S12.20：扱えない版・来歴（reproVersionError）の記録は書き換えずに投げる（保存を拒否する。元の来歴を残す）
 */
export function stampRepro(r: WorldlineRecord, origin: 'app' | 'pc-longrun') {
  const bad = reproVersionError(r);
  if (bad) throw new Error(bad);
  const prev = r.saveRepro ?? (r.simTime > 0 ? 0 : SAVE_REPRO_VERSION);
  r.reproLowest = Math.min(r.reproLowest ?? prev, prev);
  r.saveRepro = SAVE_REPRO_VERSION; r.origin = origin;
}
/**
 * 保存の由来と再現性の版から、読み込んだ時の注意を返す（無ければ null）。不明な由来は安全側（注意する）。欠けた量は推測で補わない（S12.18）。
 * S12.19：来歴（reproLowest）を見る（保存し直しても古い区間の注意を消さない）。いまより新しい版・不正な版の保存も注意する（以前は >= で黙って通していた）
 */
export function reproWarning(r: Pick<WorldlineRecord, 'saveRepro' | 'origin' | 'simTime' | 'reproLowest'>): string | null {
  const bad = reproVersionError(r);
  if (bad) return bad;
  const cur = r.saveRepro ?? 0;
  if (!(r.simTime > 0)) return null; // 生成した直後の記録：計算で変わった params はまだ無い
  const lowRaw = r.reproLowest ?? cur;
  const low = Number.isInteger(lowRaw) && lowRaw >= 0 ? Math.min(lowRaw, cur) : 0;
  if (low >= SAVE_REPRO_VERSION) return null;
  const life = '生命の計算の区切りが実時間と保存の時期で決まっていた版（アプリ 0.30.19 以前・PC 計算エンジン 1.28.1 以前）で計算した区間を含みます。その区間の結果は保存の頻度・端末の速さに依存し、再現できません';
  if (low === 0) return `0.30.18 より前のアプリ、または由来の分からない保存（の区間）を含みます。大気の組成は保存した時の計算の値でない場合があります（推測で補わず、保存されたまま読みます）。また、${life}`;
  return life;
}

/** スナップショットに含める物理量（すべて TypedArray） */
export const SNAPSHOT_FIELDS = ['surfaceHeight', 'crustThickness', 'crustDensity', 'continentality', 'rockOxides', 'surfaceState', 'waterDepth', 'lastUpdate', 'surfaceTemperature', 'seaIce', 'magmaLatent', 'plateId', 'crustAge', 'rockType', 'volcanism', 'seismicity', 'vapor', 'soilWater', 'precipMean', 'snow', 'glacier', 'groundwater', 'lake', 'waterOffset', 'salinity', 'streamfunction', 'oceanState', 'curlSum', 'carbon', 'sediment', 'disasterState', 'dischargeMean', 'precip90', 'elements', 'geoLatent', 'climateState', 'seaLevelState'] as const;
export type SnapshotField = typeof SNAPSHOT_FIELDS[number];

export function physicsHash(w: WorldState) {
  return fnv1a([...SNAPSHOT_FIELDS.map(f => w[f]), w.deposits]);
}

export function newWorldlineId(seed: string) {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(16).slice(2, 10);
  return `wl-${fnv1a([new TextEncoder().encode(seed)])}-${rand}`;
}

export function newRecord(w: WorldState): WorldlineRecord {
  const now = new Date().toISOString();
  return {
    format: 'earth-terrarium/worldline', formatVersion: SAVE_FORMAT_VERSION, engineVersion: ENGINE_VERSION,
    worldlineId: newWorldlineId(w.seed), parentWorldlineId: null, branchTime: null,
    seed: w.seed, params: w.params, simTime: w.simTime, rng: w.rng, createdAt: now, savedAt: now,
    snapshots: [{ time: 0, hash: physicsHash(w), fields: [...SNAPSHOT_FIELDS] }],
    events: [{ time: 0, kind: 'generated', cause: '初期条件からの惑星生成', detail: { gridResolution: w.params.gridResolution } }]
  };
}

/** 世界線の分岐：元の記録は変えずに、新しい世界線を作る */
export function branch(record: WorldlineRecord, atTime: number): WorldlineRecord {
  const copy: WorldlineRecord = JSON.parse(JSON.stringify(record));
  copy.parentWorldlineId = record.worldlineId;
  copy.branchTime = atTime;
  copy.worldlineId = newWorldlineId(record.seed);
  copy.snapshots = copy.snapshots.filter(s => s.time <= atTime);
  copy.events = copy.events.filter(e => e.time <= atTime);
  copy.simTime = atTime;
  return copy;
}

/** 物理状態を量ごとのバイト列にする（保存用） */
export function encodeFields(w: WorldState): Record<string, { type: string; data: Uint8Array }> {
  const out: Record<string, { type: string; data: Uint8Array }> = {};
  for (const f of SNAPSHOT_FIELDS) {
    const a = w[f];
    out[f] = { type: a.constructor.name, data: new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)) };
  }
  // プレートの状態（プレート座標系の地殻と回転）。物理状態のハッシュには含めない（地表の量から決まるため）
  out['chemState'] = { type: 'Float64Array', data: new Uint8Array(w.chemState.buffer.slice(w.chemState.byteOffset, w.chemState.byteOffset + w.chemState.byteLength)) };
  out['deposits'] = { type: 'Float64Array', data: new Uint8Array(w.deposits.buffer.slice(w.deposits.byteOffset, w.deposits.byteOffset + w.deposits.byteLength)) };
  const pl = w.plates;
  if (pl) {
    for (const [k, a] of [['plates.owned', pl.owned], ['plates.thick', pl.thick], ['plates.cont', pl.cont], ['plates.age', pl.age], ['plates.rock', pl.rock], ['plates.claimP', pl.claimP], ['plates.claimL', pl.claimL], ['plates.sed', pl.sed]] as const) {
      out[k] = { type: a.constructor.name, data: new Uint8Array(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)) };
    }
    out['plates.meta'] = { type: 'json', data: new TextEncoder().encode(JSON.stringify(pl.meta())) };
  }
  return out;
}

const CTORS: Record<string, new (b: ArrayBuffer) => ArrayBufferView> = { Float32Array, Uint8Array, Float64Array, Int32Array, Int16Array };

/**
 * 記録とスナップショットから状態を復元する。
 * 格子・面積などの幾何は初期条件から再生成し、物理量はスナップショットで上書きする。
 * 初期スナップショットは再生成結果とハッシュが一致することを確認する（エンジンの不一致を検出）。
 */
export function restore(record: WorldlineRecord, fields?: Record<string, { type: string; data: Uint8Array }>): { world: WorldState; regeneratedMatches: boolean } {
  record = { ...record, params: normalizeParams(record.params) };
  const world = generateWorld(record.seed, record.params);
  const initialHash = physicsHash(world);
  const regeneratedMatches = record.snapshots[0]?.hash === initialHash;
  if (fields) {
    for (const f of SNAPSHOT_FIELDS) {
      const src = fields[f];
      if (!src) continue;
      const Ctor = CTORS[src.type];
      const target = world[f];
      if (!Ctor || src.data.byteLength !== target.byteLength) throw new Error(`保存データの ${f} の大きさが一致しません`);
      const view = new Ctor(src.data.buffer.slice(src.data.byteOffset, src.data.byteOffset + src.data.byteLength)) as typeof target;
      (target as Float32Array).set(view as Float32Array);
    }
    // プレート：保存があれば復元、なければ（古い保存）初期配置のまま
    const meta = fields['plates.meta'];
    if (meta && fields['plates.owned']) {
      const m = JSON.parse(new TextDecoder().decode(meta.data)) as PlateMeta;
      const n = world.grid.cellCount;
      const arr = <T extends ArrayBufferView>(k: string, C: new (b: ArrayBuffer) => T, bytes: number) => {
        const f = fields[k];
        if (!f || f.data.byteLength !== m.count * n * bytes) throw new Error(`保存データの ${k} の大きさが一致しません`);
        return new C(f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength));
      };
      const claim = (k: string) => { const f = fields[k]; return f && f.data.byteLength === n * 4 ? new Int32Array(f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength)) : undefined; };
      world.plates = new Plates(world, m, { owned: arr('plates.owned', Uint8Array, 1), thick: arr('plates.thick', Float32Array, 4), cont: arr('plates.cont', Float32Array, 4), age: arr('plates.age', Float32Array, 4), rock: arr('plates.rock', Uint8Array, 1), claimP: claim('plates.claimP'), claimL: claim('plates.claimL'), sed: fields['plates.sed'] && fields['plates.sed'].data.byteLength === m.count * n * 4 ? arr('plates.sed', Float32Array, 4) : undefined });
    }
    const cs = fields['chemState']; if (cs && cs.data.byteLength === world.chemState.byteLength) world.chemState.set(new Float64Array(cs.data.buffer.slice(cs.data.byteOffset, cs.data.byteOffset + cs.data.byteLength)));
    const dep = fields['deposits'];
    if (dep && dep.data.byteLength % 8 === 0) world.deposits = new Float64Array(dep.data.buffer.slice(dep.data.byteOffset, dep.data.byteOffset + dep.data.byteLength));
    world.simTime = record.simTime;
    world.rng = record.rng;
    computeSlope(world);
    const gen = world.stats.generationMs;
    restoreOceanStats(world);
    world.stats.generationMs = gen;
  }
  return { world, regeneratedMatches };
}
