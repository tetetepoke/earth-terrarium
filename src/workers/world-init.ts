import { LifeEngine } from '../life/engine';
import { lifeInputs } from '../life/adapter';
import { restore, type WorldlineRecord } from '../sim/history';
import { Simulation } from '../sim/simulation';

/**
 * Worker が地球を受け取ったときの復元（S12.17 で sim.worker.ts から切り出した。DOM に依存しないので、Node.js の検査で同じ手順を確かめられる）。
 *
 * - 環境の復元に失敗したら投げる（画面は「復元の失敗」として扱い、保存を止める）。
 * - 保存された生命のデータ（lifeFields）があるのに、生命を復元できない（データの形が合わない・エンジンが例外を出す）ときも投げる。
 *   生命の復元の失敗を「生命の無い地球」として始めると、画面は復元に成功したと扱い、次の保存で保存済みの生命を消してしまうため。
 * - 生命のデータが無い（新しく作った地球・生命の前の保存）ときに生命エンジンを作れなければ、環境だけで続け、理由を lifeError に返す
 *   （以前と同じ。ただしこのとき保存は生命の領域を持たない。生命のある保存を上書きすることはない）。
 * - 復元の直後に生命の状態を進めない（prime は条件だけを計算する）。保存→復元を挟んでも、続きの計算は挟まない計算と同じになる。
 */
export interface WorkerWorld { sim: Simulation; life: LifeEngine | null; lifeError: string | null }

export function restoreWorkerWorld(record: WorldlineRecord, fields: Record<string, { type: string; data: Uint8Array }>, lifeFields?: Record<string, { type: string; data: Uint8Array }>, lifeVersion?: number): WorkerWorld {
  const { world } = restore(record, fields);
  const sim = new Simulation(world);
  if (lifeFields) {
    const bad = LifeEngine.checkFields(world.grid.cellCount, lifeFields, lifeVersion);
    if (bad) throw new Error(`保存された生命のデータを復元できません：${bad}`);
    let life: LifeEngine;
    try { life = new LifeEngine(world.grid.cellCount, world.area, lifeFields); life.prime(lifeInputs(sim)); }
    catch (e) { throw new Error(`保存された生命のデータを復元できません：${(e as Error)?.message ?? String(e)}`); }
    return { sim, life, lifeError: null };
  }
  try {
    const life = new LifeEngine(world.grid.cellCount, world.area);
    life.prime(lifeInputs(sim));
    return { sim, life, lifeError: null };
  } catch (e) {
    const err = e as Error;
    return { sim, life: null, lifeError: `${err?.message ?? String(e)}\n${(err?.stack ?? '').split('\n').slice(0, 4).join('\n')}` };
  }
}
