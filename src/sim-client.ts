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
export interface SimSnapshot { fields: Record<string, { type: string; data: Uint8Array }>; life?: Record<string, { type: string; data: Uint8Array }>; simTime: number; rng: RngState; /** 計算とともに変わる大気の組成などを含む、Worker の今の初期条件（S12.17） */ params: import('./sim/planet').PlanetParams; /** 生命エンジンが止まって生命の状態を出せない理由（このときは保存しない。S12.17） */ lifeLost?: string }

type LifeReply = { info?: import('./life/engine').PointChem | null; rows?: number[][]; bio?: number[][]; tree?: import('./life/biosphere').LineageRecord[] };

export class SimClient {
  private worker: Worker;
  private reqId = 0;
  private waiting = new Map<number, (s: SimSnapshot | null) => void>();
  last: SimState | null = null;
  /** 画面が最後に Worker に渡した地球の世代（S12.16）。これと違う世代の知らせ（前の地球の状態・応答）は捨てる */
  private epoch = 0;
  private ready: { epoch: number; resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  /** 最後に準備完了した世代（S12.17）。今の世代と同じなら、Worker は画面に出している地球を計算している */
  private readyEpoch = -1;
  onState: (s: SimState) => void = () => {};
  onTerrain: (t: TerrainUpdate) => void = () => {};
  /** ワーカーの中のエラー（where：'init' 地球の復元、'life' 生命エンジン） */
  onError: (where: string, message: string) => void = () => {};
  onLifeField: (f: Float32Array) => void = () => {};

  constructor() {
    this.worker = new Worker(new URL('./workers/sim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onerror = e => { this.fail(new Error(e.message || 'ワーカーが止まりました')); this.onError('worker', e.message || 'ワーカーが止まりました'); };
    this.worker.onmessage = e => {
      const m = e.data;
      if (m.epoch !== this.epoch) {                       // 前の地球の知らせ：使わない（待っている応答には「無し」を返す）
        if (m.type === 'snapshot') { this.waiting.get(m.reqId)?.(null); this.waiting.delete(m.reqId); }
        else if (m.type === 'lifePoint' || m.type === 'lifeHistory' || m.type === 'lifeTree') { this.lifeWaiting.get(m.reqId)?.(null); this.lifeWaiting.delete(m.reqId); }
        return;
      }
      if (m.type === 'state') { this.settleReady(null); this.last = m; this.onState(m); }
      else if (m.type === 'error' && m.where === 'init') { this.settleReady(new Error(String(m.message).split('\n')[0]), true); this.onError(m.where, m.message); }
      else if (m.type === 'terrain') this.onTerrain(m);
      else if (m.type === 'error') this.onError(m.where, m.message);
      else if (m.type === 'lifeField') this.onLifeField(m.field);
      else if (m.type === 'snapshot') { this.waiting.get(m.reqId)?.(m); this.waiting.delete(m.reqId); }
      else if (m.type === 'lifePoint' || m.type === 'lifeHistory' || m.type === 'lifeTree') { this.lifeWaiting.get(m.reqId)?.(m); this.lifeWaiting.delete(m.reqId); }
    };
  }
  private send(m: SimRequest, transfer: Transferable[] = []) { this.worker.postMessage(m, transfer); }
  setTurbo(on: boolean) { this.send({ type: 'turbo', on }); }
  /**
   * 地球を Worker に渡して計算を始める。返す Promise は、Worker がこの地球を復元して最初の状態を送ったら解決し、
   * 復元に失敗したら（または timeoutMs 以内に返事が無ければ）失敗する（S12.16）。前の start の待ちは失敗にする。
   */
  start(record: WorldlineRecord, fields: Record<string, { type: string; data: Uint8Array }>, life?: Record<string, { type: string; data: Uint8Array }>, timeoutMs = 120_000, lifeVersion?: number): Promise<void> {
    this.last = null;
    this.settleReady(new Error('別の地球の計算が始まりました'));
    const epoch = ++this.epoch;
    const p = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.settleReady(new Error(`計算の準備が ${Math.round(timeoutMs / 1000)} 秒以内に終わりませんでした`), true), timeoutMs);
      this.ready = { epoch, resolve, reject, timer };
    });
    this.send({ type: 'init', epoch, record, fields, life, lifeVersion });
    return p;
  }
  /**
   * 準備の待ちを終える。invalidate（復元の失敗・期限切れ・Worker の停止）なら、その世代を無効にする（S12.17）：
   * 世代の番号を進めて Worker に計算をやめさせ（halt）、失敗した世代の遅れて届いた状態・応答は捨てる。回復は次の start（再初期化）で行う
   */
  private settleReady(err: Error | null, invalidate = false) {
    const r = this.ready; if (!r) return;
    this.ready = null; clearTimeout(r.timer);
    if (err) {
      if (invalidate && r.epoch === this.epoch) this.invalidate();
      r.reject(err);
    } else { this.readyEpoch = r.epoch; r.resolve(); }
  }
  /**
   * Worker の失敗（onerror）。準備の待ちの有無に関係なく今の世代を無効にする（S12.18）：準備の最中なら待ちを失敗にし、
   * 準備完了の後でも last・準備完了の印（readyNow）・待っている保存用の状態を捨てる。回復は次の start（再初期化）で行う
   */
  private fail(err: Error) {
    if (this.ready) { this.settleReady(err, true); return; }
    this.invalidate();
  }
  /** 今の世代を無効にする：世代を進めて Worker に止まるよう伝え（halt）、最後の状態と待っている保存用の状態を捨てる（readyNow は false になる） */
  private invalidate() {
    this.last = null;
    const e = ++this.epoch;
    this.send({ type: 'halt', epoch: e });
    const pending = [...this.waiting.values()]; this.waiting.clear();
    for (const done of pending) done(null);
  }
  /** 地球の準備（Worker の復元）を待っている最中か。この間は速さを変えない（S12.17） */
  get preparing() { return !!this.ready; }
  /** 今の世代の地球が準備完了している（Worker が画面の地球を計算している）か（S12.17） */
  get readyNow() { return !this.ready && this.readyEpoch === this.epoch; }
  /** 今の世代の番号（検査用） */
  get generation() { return this.epoch; }
  private lifeWaiting = new Map<number, (m: LifeReply | null) => void>();
  private lifeAsk<T>(msg: (id: number) => SimRequest, pick: (m: LifeReply) => T): Promise<T | null> {
    const id = ++this.reqId;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.lifeWaiting.delete(id); resolve(null); }, 5000);
      this.lifeWaiting.set(id, m => { clearTimeout(timer); resolve(m ? pick(m) : null); });
      this.send(msg(id));
    });
  }
  lifePoint(cell: number) { return this.lifeAsk(id => ({ type: 'lifePoint', reqId: id, cell }), m => m.info ?? null); }
  lifeHistory() { return this.lifeAsk(id => ({ type: 'lifeHistory', reqId: id }), m => ({ rows: m.rows ?? [], bio: m.bio ?? [] })); }
  lifeTree() { return this.lifeAsk(id => ({ type: 'lifeTree', reqId: id }), m => m.tree ?? []); }
  lifeSelect(s: number) { this.send({ type: 'lifeSelect', s }); }
  lifeLambda(h: number, value: number) { this.send({ type: 'lifeLambda', h, value }); }
  /**
   * 速さを変える。今の世代の準備が終わっていない（準備の最中・失敗の後）ときは止める（null）以外を受けつけず false を返す（S12.17・S12.18）。
   * 準備が終わったら画面が送り直す。世代の番号つきで送り、Worker は今の地球の世代と違う速さの指示を使わない
   */
  setSpeed(id: string | null): boolean {
    if (id !== null && !this.readyNow) return false;
    this.send({ type: 'speed', epoch: this.epoch, id });
    return true;
  }
  /** Worker が持つ最新の物理状態（倍精度）を受け取る。届かなければ、また今の世代の準備が終わっていなければ（保存の拒否。S12.18）null */
  snapshot(timeoutMs = 1500): Promise<SimSnapshot | null> {
    if (!this.readyNow) return Promise.resolve(null);
    const id = ++this.reqId;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve(null); }, timeoutMs);
      this.waiting.set(id, s => { clearTimeout(timer); resolve(s); });
      this.send({ type: 'snapshot', reqId: id });
    });
  }
}
