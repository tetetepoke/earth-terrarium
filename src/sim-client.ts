import type { HistoryEvent, WorldlineRecord } from './sim/history';
import type { Plates, TectonicBudget } from './sim/tectonics';
import type { WorldStats } from './sim/world';
import type { EnergyAudit, ThermalStats } from './sim/thermal';
import type { RngState } from './sim/rng';
import type { Atmosphere, WaterBudget } from './sim/atmosphere';
import type { Hydrology } from './sim/hydrology';
import type { Ocean } from './sim/ocean';
import type { Chemistry } from './sim/chemistry';
import type { Erosion } from './sim/erosion';
import type { Disasters } from './sim/disasters';
import type { Minerals } from './sim/minerals';
import type { SimRequest } from './workers/sim.worker';

/** シミュレーションWorkerとのやりとり（メインスレッド側） */
export interface SimState {
  t: number; simTime: number; speed: string | null; actualRate: number;
  temp: Float32Array; ice: Float32Array; insol: Float32Array;
  sunDir: [number, number, number]; moonDir: [number, number, number]; moonPhase: number;
  solarLongitude: number; declination: number; flux: number;
  stats: ThermalStats; audit: EnergyAudit; sweeps: number;
  geo: { budget: TectonicBudget; last: Plates['last']; plates: number; heatFlow: number; kin: { axis: number[]; speed: number[]; factor: number } };
  /** 大気の量（約2回/秒だけ入る） */
  atm?: { precipMean: Float32Array; cloud: Float32Array; pressure: Float32Array; wind: Float32Array; vapor: Float32Array; soilWater: Float32Array; snow: Float32Array; glacier: Float32Array; lake: Float32Array; groundwater: Float32Array; discharge: Float32Array; current: Float32Array; salinity: Float32Array; sediment: Float32Array; erosion: Float32Array; disaster: Float32Array; deposits: Float32Array; life: Float32Array };
  lifeStats?: ReturnType<import('./life/engine').LifeEngine['stats']>;
  /** Phase 2-10：酸素の収支（mol O₂/年） */
  oxygen?: import('./query/oxygen-query').OxygenBudget;
  mineralStats: ReturnType<Minerals['stats']>;
  tlPoint?: import('./sim/timeline').TimelinePoint;
  mocPsi: [number, number];
  disasterStats: ReturnType<Disasters['stats']>;
  events: HistoryEvent[];
  erosionStats: ReturnType<Erosion['stats']>;
  oceanStats: ReturnType<Ocean['stats']>;
  chemStats: ReturnType<Chemistry['stats']>;
  hydroStats: ReturnType<Hydrology['stats']>;
  waterOffset: number;
  atmStats: ReturnType<Atmosphere['stats']> & { budget: WaterBudget };
}
export interface TerrainUpdate {
  seaLevel: number | null; stats: WorldStats;
  surfaceHeight: Float32Array; continentality: Float32Array; crustThickness: Float32Array; crustDensity: Float32Array;
  slope: Float32Array; waterDepth: Float32Array; plateId: Int16Array; crustAge: Float32Array; rockType: Uint8Array;
  volcanism: Float32Array; seismicity: Float32Array; rockOxides: Float32Array; surfaceState: Uint8Array;
  events: HistoryEvent[];
  /** Phase 2-8：地殻・プレートの量（src/query/tectonics-query.ts） */
  tectonics?: import('./query/tectonics-query').TectonicsFields;
  tectonicsGlobal?: import('./query/tectonics-query').TectonicsGlobal;
}
export interface SimSnapshot { fields: Record<string, { type: string; data: Uint8Array }>; life?: Record<string, { type: string; data: Uint8Array }>; simTime: number; rng: RngState }

type LifeReply = { info?: import('./life/engine').PointChem | null; rows?: number[][]; bio?: number[][]; tree?: import('./life/biosphere').LineageRecord[] };

export class SimClient {
  private worker: Worker;
  private reqId = 0;
  private waiting = new Map<number, (s: SimSnapshot) => void>();
  last: SimState | null = null;
  onState: (s: SimState) => void = () => {};
  onTerrain: (t: TerrainUpdate) => void = () => {};
  /** ワーカーの中のエラー（where：'init' 地球の復元、'life' 生命エンジン） */
  onError: (where: string, message: string) => void = () => {};
  onLifeField: (f: Float32Array) => void = () => {};

  constructor() {
    this.worker = new Worker(new URL('./workers/sim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onerror = e => this.onError('worker', e.message || 'ワーカーが止まりました');
    this.worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'state') { this.last = m; this.onState(m); }
      else if (m.type === 'terrain') this.onTerrain(m);
      else if (m.type === 'error') this.onError(m.where, m.message);
      else if (m.type === 'lifeField') this.onLifeField(m.field);
      else if (m.type === 'snapshot') { this.waiting.get(m.reqId)?.(m); this.waiting.delete(m.reqId); }
      else if (m.type === 'lifePoint' || m.type === 'lifeHistory' || m.type === 'lifeTree') { this.lifeWaiting.get(m.reqId)?.(m); this.lifeWaiting.delete(m.reqId); }
    };
  }
  private send(m: SimRequest, transfer: Transferable[] = []) { this.worker.postMessage(m, transfer); }
  setTurbo(on: boolean) { this.send({ type: 'turbo', on }); }
  start(record: WorldlineRecord, fields: Record<string, { type: string; data: Uint8Array }>, life?: Record<string, { type: string; data: Uint8Array }>) {
    this.last = null;
    this.send({ type: 'init', record, fields, life });
  }
  private lifeWaiting = new Map<number, (m: LifeReply) => void>();
  private lifeAsk<T>(msg: (id: number) => SimRequest, pick: (m: LifeReply) => T): Promise<T | null> {
    const id = ++this.reqId;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.lifeWaiting.delete(id); resolve(null); }, 5000);
      this.lifeWaiting.set(id, m => { clearTimeout(timer); resolve(pick(m)); });
      this.send(msg(id));
    });
  }
  lifePoint(cell: number) { return this.lifeAsk(id => ({ type: 'lifePoint', reqId: id, cell }), m => m.info ?? null); }
  lifeHistory() { return this.lifeAsk(id => ({ type: 'lifeHistory', reqId: id }), m => ({ rows: m.rows ?? [], bio: m.bio ?? [] })); }
  lifeTree() { return this.lifeAsk(id => ({ type: 'lifeTree', reqId: id }), m => m.tree ?? []); }
  lifeSelect(s: number) { this.send({ type: 'lifeSelect', s }); }
  lifeLambda(h: number, value: number) { this.send({ type: 'lifeLambda', h, value }); }
  setSpeed(id: string | null) { this.send({ type: 'speed', id }); }
  /** Worker が持つ最新の物理状態（倍精度）を受け取る。届かなければ null */
  snapshot(timeoutMs = 1500): Promise<SimSnapshot | null> {
    const id = ++this.reqId;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve(null); }, timeoutMs);
      this.waiting.set(id, s => { clearTimeout(timer); resolve(s); });
      this.send({ type: 'snapshot', reqId: id });
    });
  }
}
