import { fnv1a } from './hash';
import { normalizeParams, type PlanetParams } from './planet';
import type { RngState } from './rng';
import { ENGINE_VERSION, SAVE_FORMAT_VERSION } from './version';
import { generateWorld, fillOceans, computeSlope, type WorldState } from './world';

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
}

/** スナップショットに含める物理量（すべて TypedArray） */
export const SNAPSHOT_FIELDS = ['surfaceHeight', 'crustThickness', 'crustDensity', 'continentality', 'rockOxides', 'surfaceState', 'waterDepth', 'lastUpdate', 'surfaceTemperature', 'seaIce', 'magmaLatent'] as const;
export type SnapshotField = typeof SNAPSHOT_FIELDS[number];

export function physicsHash(w: WorldState) {
  return fnv1a(SNAPSHOT_FIELDS.map(f => w[f]));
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
  return out;
}

const CTORS: Record<string, new (b: ArrayBuffer) => ArrayBufferView> = { Float32Array, Uint8Array, Float64Array, Int32Array };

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
    world.simTime = record.simTime;
    world.rng = record.rng;
    computeSlope(world);
    const gen = world.stats.generationMs;
    fillOceans(world);
    world.stats.generationMs = gen;
  }
  return { world, regeneratedMatches };
}
