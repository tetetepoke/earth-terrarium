import { describe, expect, it } from 'vitest';
import { MemoryBackend } from './memory-backend';
import { healthCheck, runJob, type Job, type PcConfig, type JobStatus } from '../pc/earth-pc-dropbox';
import { CloudSaveEngine } from '../src/storage/cloud/save-engine';
import { worldFromPayload } from '../src/storage/world-payload';
import { generateWorld } from '../src/sim/world';
import { presetById } from '../src/sim/planet';
import { Simulation } from '../src/sim/simulation';

const cfg: PcConfig = { appKey: 'test', deviceId: 'pc-test', cpuPercent: 100, memoryMB: 8192, autosaveMinutes: 1e9, snapshotEvery: 6, maxUnsavedMinutes: 60, jobs: [] };

describe('PC 計算エンジン', () => {
  it('新しい地球を目標の年代まで計算して Dropbox（模擬）に保存し、別の端末から同じ地球を開ける。歴史の時系列も保存される', async () => {
    const b = new MemoryBackend();
    const job: Job = { name: 'テスト', worldId: null, preset: 'prebiotic', seed: 'pc1', targetYears: 1.5e6, speed: 'myr' };
    const statuses: JobStatus[] = [];
    let newId = '';
    const st = await runJob({ ...job }, cfg, b, s => statuses.push(s), { next: () => null }, id => { newId = id; });
    expect(st.state).toBe('done');
    expect(newId).not.toBe('');
    expect(statuses.some(s => s.state === 'saving')).toBe(true);
    // iPhone など別の端末：読むだけで開く
    const viewer = new CloudSaveEngine({ deviceId: 'phone', deviceLabel: 'iPhone' });
    viewer.setBackend(b);
    const r = await viewer.openReadOnly(newId);
    const { world, record } = worldFromPayload(r.payload);
    expect(world.simTime).toBeGreaterThanOrEqual(1.5e6);
    expect(record.timeline?.points.length).toBeGreaterThanOrEqual(2);
    expect(record.timeline?.maps.length).toBeGreaterThanOrEqual(1);
  }, 300000);

  it('保存した地球の続きから再開できる（再起動後の復元）', async () => {
    const b = new MemoryBackend();
    let id = '';
    await runJob({ name: 'a', worldId: null, preset: 'prebiotic', seed: 'pc2', targetYears: 5e5, speed: 'myr' }, cfg, b, () => {}, { next: () => null }, x => { id = x; });
    const st = await runJob({ name: 'a', worldId: id, preset: 'prebiotic', seed: 'pc2', targetYears: 1e6, speed: 'myr' }, cfg, b, () => {}, { next: () => null }, () => {});
    expect(st.state).toBe('done');
    expect(st.simTime).toBeGreaterThanOrEqual(1e6);
    expect(st.simTime).toBeLessThan(1.3e6);
  }, 300000);

  it('一時停止・保存・終了の操作に応じる', async () => {
    const b = new MemoryBackend();
    const q: ({ type: 'pause' } | { type: 'resume' } | { type: 'save' } | { type: 'quit' })[] = [{ type: 'pause' }, { type: 'resume' }, { type: 'save' }, { type: 'quit' }];
    const st = await runJob({ name: 'c', worldId: null, preset: 'prebiotic', seed: 'pc3', targetYears: 1e9, speed: 'myr' }, cfg, b, () => {}, { next: () => q.shift() ?? null }, () => {});
    expect(st.state).toBe('done');
    expect(st.simTime).toBeLessThan(1e9);
  }, 300000);

  it('健康診断：温度が数値でなくなったら異常を知らせる（異常な状態は保存しない）', () => {
    const w = generateWorld('h', { ...presetById('prebiotic')!.params, gridResolution: 16 });
    const sim = new Simulation(w);
    expect(healthCheck(sim)).toBeNull();
    w.surfaceTemperature[3] = NaN;
    expect(healthCheck(sim)).toContain('温度');
  });
});
