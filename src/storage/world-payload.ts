import { LIFE_DOMAIN_VERSION } from '../life/engine';
import { fnv1a } from '../sim/hash';
import { encodeFields, restore, reproVersionError, stampRepro, SNAPSHOT_FIELDS, type WorldlineRecord } from '../sim/history';
import { normalizeParams } from '../sim/planet';
import { addEvents, addMap, addPoint, emptyTimeline, samplePoint } from '../sim/timeline';
import type { Simulation } from '../sim/simulation';
import type { WorldState } from '../sim/world';
import type { WorldPayload } from './cloud/format';

/**
 * 保存データ（Dropbox の environment 領域）と RAM の地球の変換。ブラウザ（main.ts）と PC 計算エンジン（pc/）で共通。
 * 地球環境の領域（environment）のデータ形式の版。encodeFields の形を変えたら上げる
 * 2: プレート、3: 水蒸気・土壌・降水、4: 陸の水、5: 塩分・海流、6: 大気の CO₂、7: 堆積物、8: 災害の状態、9: 元素・鉱床・気候の見張り、10: 海面の値、11: 大気化学の状態（堆積物の有機炭素・生物の O₂ の放出：chemState）、12: プレートの格子の堆積物（plates.sed）・プレートの再編の状態（plates.meta の pending・reorg）。
 * 古い版の地球は足りない量を生成時の値で補って読み込む
 */
export const ENV_DOMAIN_VERSION = 12;

/** 記録に今の時刻・乱数・最新のスナップショットの見出しを書く（保存の直前に呼ぶ） */
export function stampRecord(record: WorldlineRecord, simTime: number, rng: WorldlineRecord['rng'], fields: Record<string, { type: string; data: Uint8Array }>) {
  record.savedAt = new Date().toISOString();
  record.simTime = simTime;
  record.rng = rng;
  const meta = { time: simTime, hash: fnv1a(SNAPSHOT_FIELDS.map(f => fields[f].data)), fields: [...SNAPSHOT_FIELDS] };
  record.snapshots = [record.snapshots[0], ...(simTime > 0 ? [meta] : [])].filter(Boolean);
  if (record.events.length > 500) record.events = [record.events[0], ...record.events.slice(-499)];
  return record;
}

/**
 * Worker の最新の状態から記録を押す（S12.17）。大気の組成・乾燥大気の質量は world.params の中で計算とともに変わるが、
 * 画面側の記録の params は読み込んだ時（作った時）のままなので、Worker の params で置き換える。以前はこれをしていなかったため、
 * 保存→読み込みのたびに大気の組成が前に読み込んだ時の値へ戻り、続きの計算が保存しなかった計算とずれていた（tests/reflect.test.ts）
 */
export function stampRecordFromWorker(record: WorldlineRecord, snap: { simTime: number; rng: WorldlineRecord['rng']; params: WorldlineRecord['params']; fields: Record<string, { type: string; data: Uint8Array }> }) {
  stampRepro(record, 'app'); // 先に版を確かめる（扱えない記録は何も書き換えずに投げる。S12.20）
  record.params = structuredClone(snap.params);
  return stampRecord(record, snap.simTime, snap.rng, snap.fields);
}

/** 歴史の時系列に今の地球の1点（と大陸の地図）を加える */
export function recordTimeline(record: WorldlineRecord, sim: Simulation, newEvents: WorldlineRecord['events'] = []) {
  const w = sim.world;
  const tl = record.timeline ?? (record.timeline = emptyTimeline());
  const ch = sim.chemistry.stats(), ms = sim.minerals.stats();
  const comp = ch.composition as Record<string, number> | undefined;
  addPoint(tl, samplePoint(w, { co2Ppm: ch.co2Ppm, o2: comp?.O2 ?? 0, precip: sim.atmosphere.stats().precipitation, heatFlowW: sim.thermal.geo * 4 * Math.PI * w.params.planetRadius ** 2, deposits: ms.deposits, cuKg: ms.oreTotals.Cu ?? 0 }));
  addMap(tl, w, Math.max(1e5, w.simTime / 200));
  addEvents(tl, newEvents);
}

type Fields = Record<string, { type: string; data: Uint8Array }>;
/** 保存データ。生命エンジンは独立した保存領域 domains.life（無ければ環境だけ。古い保存データと互換） */
export function payloadOf(name: string, record: WorldlineRecord, fields: Fields, view?: unknown, life?: Fields): WorldPayload {
  return { name, worldlineId: record.worldlineId, simTime: record.simTime, record, view,
    domains: { environment: { version: ENV_DOMAIN_VERSION, fields }, ...(life ? { life: { version: LIFE_DOMAIN_VERSION, fields: life } } : {}) } };
}

/** PC など Worker を使わない場所での保存データ（RAM の地球からそのまま作る） */
export function payloadFromWorld(name: string, record: WorldlineRecord, w: WorldState, view?: unknown, life?: Fields) {
  const fields = encodeFields(w);
  // 計算中の params（大気の組成など）をそのまま書く（RAM の地球の params。S12.18 で再現性の版と由来を記録）
  stampRepro(record, 'pc-longrun'); record.params = w.params; // 先に版を確かめる（S12.20）
  stampRecord(record, w.simTime, w.rng, fields);
  return payloadOf(name, record, fields, view, life);
}

/** 保存データ → RAM の地球 */
export function worldFromPayload(p: WorldPayload) {
  const env = p.domains.environment;
  if (!env) throw new Error('地球環境のデータがありません');
  if (env.version > ENV_DOMAIN_VERSION) throw new Error('新しい版のアプリで保存された地球です。アプリを更新してください');
  const record = p.record as WorldlineRecord;
  // S12.20：扱えない再現性の版・来歴の記録は計算しない（上書きもしない。元の来歴を残す）
  const bad = reproVersionError(record);
  if (bad) throw new Error(bad);
  record.params = normalizeParams(record.params);
  const { world, regeneratedMatches } = restore(record, env.fields);
  const lifeDom = p.domains.life;
  if (lifeDom && lifeDom.version > LIFE_DOMAIN_VERSION) throw new Error('新しい版のアプリで保存された生命のデータです。アプリを更新してください');
  return { world, record, regeneratedMatches, lifeFields: lifeDom?.fields, lifeVersion: lifeDom?.version };
}
