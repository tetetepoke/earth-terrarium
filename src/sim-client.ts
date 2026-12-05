import type { WorldlineRecord } from './sim/history';
import type { EnergyAudit, ThermalStats } from './sim/thermal';
import type { RngState } from './sim/rng';
import type { SimRequest } from './workers/sim.worker';

/** シミュレーションWorkerとのやりとり（メインスレッド側） */
export interface SimState {
  t: number; simTime: number; speed: string | null; actualRate: number;
  temp: Float32Array; ice: Float32Array; insol: Float32Array;
  sunDir: [number, number, number]; moonDir: [number, number, number]; moonPhase: number;
  solarLongitude: number; declination: number; flux: number;
  stats: ThermalStats; audit: EnergyAudit; sweeps: number;
}
export interface SimSnapshot { fields: Record<string, { type: string; data: Uint8Array }>; simTime: number; rng: RngState }

export class SimClient {
  private worker: Worker;
  private reqId = 0;
  private waiting = new Map<number, (s: SimSnapshot) => void>();
  last: SimState | null = null;
  onState: (s: SimState) => void = () => {};

  constructor() {
    this.worker = new Worker(new URL('./workers/sim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'state') { this.last = m; this.onState(m); }
      else if (m.type === 'snapshot') { this.waiting.get(m.reqId)?.(m); this.waiting.delete(m.reqId); }
    };
  }
  private send(m: SimRequest, transfer: Transferable[] = []) { this.worker.postMessage(m, transfer); }
  start(record: WorldlineRecord, fields: Record<string, { type: string; data: Uint8Array }>) {
    this.last = null;
    this.send({ type: 'init', record, fields });
  }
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
