import { describe, expect, it } from 'vitest';
import { LongRun, compatible, detectEras, newEraState, type Metrics, type RunConfig } from '../src/runner/long-run';
import { physicsHash } from '../src/sim/history';
import { checkpointToJSON, checkpointFromJSON, eraFileJSON, STANDARD_JOBS } from '../pc/earth-pc';
import { parseEraArchive, mergeEraArchives, eraFromFileName } from '../src/storage/era-archive';
import { ENGINE_VERSION } from '../src/sim/version';

const cfg: RunConfig = { preset: 'prebiotic', seed: 'pc1', dtYears: 1e6, N: 8, lambda: 1e-14 };

describe('PC 計算エンジン（Phase 2-11）：共通の長期計算・保存・時代の検出', () => {
  it('同じ版・初期条件・刻み・乱数の種なら同じ結果になり、保存→復元を挟んでも続きが同じ（生命を含む）', () => {
    const a = LongRun.create(cfg, 'test'), b = LongRun.create(cfg, 'test');
    for (let k = 0; k < 6; k++) { a.step(); b.step(); }
    expect(physicsHash(b.world)).toBe(physicsHash(a.world));
    const ck = checkpointFromJSON(checkpointToJSON(b.checkpoint()));
    expect(ck.meta.engineVersion).toBe(ENGINE_VERSION);
    expect(ck.meta.commit).toBe('test');
    expect(ck.meta.config).toEqual(cfg);
    expect(ck.meta.rng.world).toBeTruthy();
    const c = LongRun.restore(ck, 'test');
    for (let k = 0; k < 4; k++) { a.step(); c.step(); }
    expect(physicsHash(c.world)).toBe(physicsHash(a.world));
    expect(c.steps).toBe(a.steps);
    expect(JSON.stringify(c.life.encode().bioLedger.data)).toBe(JSON.stringify(a.life.encode().bioLedger.data));
  }, 240000);

  it('続きから計算してよいかを、エンジンの版・初期条件・刻みで判断する', () => {
    const r = LongRun.create(cfg, 'test'), m = r.checkpoint().meta;
    expect(compatible(m, cfg)).toBeNull();
    expect(compatible(m, { ...cfg, dtYears: 5e5 })).not.toBeNull();
    expect(compatible(m, { ...cfg, seed: 'x' })).not.toBeNull();
    // 科学計算に関係しない更新（エンジンの版だけが違う）は続けてよい。科学計算の版が違えば、理由（変更の一覧）を示して引き継がない
    expect(compatible({ ...m, engineVersion: '0.0.1' }, cfg)).toBeNull();
    const r2 = compatible({ ...m, scienceVersion: 'S10.9' }, cfg);
    expect(r2).toContain('科学計算の版が違います');
    expect(r2).toContain('S11.1');
    expect(compatible({ ...m, scienceVersion: undefined }, cfg)).not.toBeNull();
    // 科学計算の版を記録する前の PC 計算エンジン（1.23.0）のうち、確かめたビルドは S11.1 として扱う（S11.2 からは引き継がず、理由を示す）
    expect(compatible({ ...m, scienceVersion: undefined, engineVersion: '1.23.0', commit: 'f1d87d2' }, cfg)).toContain('保存 S11.1');
    expect(compatible({ ...m, scienceVersion: undefined, engineVersion: '1.23.0', commit: 'aa78b08' }, cfg)).not.toBeNull();
  }, 60000);

  it('時代の検出：計算結果から見つけ、開始時点ですでに満たしている「超えた」出来事は記録しない。全球凍結は解けてから数え直す', () => {
    const base: Metrics = { t: 0, T: 10, ice: 0.1, co2: 0.1, o2: 0, ch4: 2e-4, n2: 0.8, pressure: 1e5, oceanFraction: 0.7, landFraction: 0.1, continentalArea: 0.1, biomass: 0, lineages: 0, oxyphoto: 0 };
    const s = newEraState([5e8]);
    const k0 = detectEras(base, s).map(e => e.key);
    expect(k0).toEqual(['formation', 'ocean']); // CH₄ はすでに 100 ppm を超えているので記録しない
    expect(detectEras({ ...base, t: 1e7, biomass: 1 }, s).map(e => e.key)).toEqual(['life']);
    expect(detectEras({ ...base, t: 2e7, ice: 0.85 }, s).map(e => e.key)).toEqual(['snowball-1']);
    expect(detectEras({ ...base, t: 3e7, ice: 0.9 }, s)).toEqual([]);
    expect(detectEras({ ...base, t: 4e7, ice: 0.3 }, s)).toEqual([]);
    expect(detectEras({ ...base, t: 5e7, ice: 0.82 }, s).map(e => e.key)).toEqual(['snowball-2']);
    expect(detectEras({ ...base, t: 6e8, ice: 0.3, o2: 2e-3, co2: 0.04, landFraction: 0.16, oxyphoto: 1 }, s).map(e => e.key).sort()).toEqual(['co2-half', 'land-15', 'o2-1e-3', 'o2-1e-5', 'photosynthesis', 'user-500000000'].sort());
  });

  it('時代のファイルは Web 版の時代アーカイブとして読め、複数のファイルをまとめられる', () => {
    const r = LongRun.create(cfg, 'test');
    const ck = r.checkpoint();
    const job = STANDARD_JOBS[0];
    const a = parseEraArchive(eraFileJSON(ck, { key: 'life', label: '生命の誕生', time: 5e6, detail: 'x' }, job));
    const b = parseEraArchive(eraFileJSON(ck, { key: 'formation', label: '地球形成期', time: 0, detail: 'y' }, job));
    const m = mergeEraArchives([a, b, a]);
    expect(m.eras.map(e => e.time)).toEqual([0, 5e6]);
    expect(m.eras[0].data.record.seed).toBe('pc1');
    expect(STANDARD_JOBS.map(j => j.label)).toEqual(['原始地球 Seed 1', '原始地球 Seed 2', '初期の海']);
    // Dropbox の一覧（中身を読む前）：ファイル名から時刻と出来事
    expect(eraFromFileName('00500Myr-life.json')).toEqual({ time: 5e8, key: 'life', label: '生命の誕生' });
    expect(eraFromFileName('02400Myr-snowball-2.json')?.label).toBe('全球凍結（2 回目）');
    expect(eraFromFileName('checkpoint.json')).toBeNull();
  }, 60000);
});

describe('PC 計算エンジン：Dropbox への直接のアップロード', () => {
  it('同じ中身は二度送らず、変わったファイルだけ上書きで送る。通信の失敗は順番を残して送り直し、認証切れは再接続を求める', async () => {
    const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'etpc-'));
    process.env.EARTH_PC_HOME = home;
    const { Manager } = await import('../pc/earth-pc');
    const { MemoryBackend } = await import('./memory-backend');
    const mgr = new Manager('/nonexistent');
    const out = path.join(home, 'out'); fs.mkdirSync(path.join(out, 'A', 'S11.1', 'eras'), { recursive: true });
    mgr.state.settings.outputDir = out; mgr.state.settings.dropboxUpload = true; mgr.state.settings.dropboxFolder = '/pc-runs';
    const mem = new MemoryBackend();
    let uploads = 0, fail: string | null = null;
    mgr.makeBackend = () => ({ upload: async (p: string, d: Uint8Array, m: never) => { if (fail) { const e = new Error(fail) as Error & { code: string }; e.code = fail; throw e; } uploads++; return mem.upload(p, d, m); }, spaceUsage: async () => ({ used: 1, allocated: 2 }) }) as never;
    (mgr.dbx as { auth: unknown }).auth = { token: async () => 't', appKey: 'k' };
    const f1 = path.join(out, 'A', 'S11.1', '最新の保存.json'), f2 = path.join(out, 'A', 'S11.1', 'eras', '00005Myr-life.json');
    fs.writeFileSync(f1, 'v1'); fs.writeFileSync(f2, 'era');
    mgr.queueUpload(f1); mgr.queueUpload(f2); mgr.queueUpload(f1);
    await (mgr as unknown as { upload(): Promise<void> }).upload();
    expect(uploads).toBe(2);
    expect(new TextDecoder().decode((await mem.download('/pc-runs/A/S11.1/eras/00005Myr-life.json')).data)).toBe('era');
    mgr.queueAll(); await (mgr as unknown as { upload(): Promise<void> }).upload();
    expect(uploads).toBe(2); // 変わっていないので送らない
    fs.writeFileSync(f1, 'v2'); mgr.queueUpload(f1);
    fail = 'offline'; await (mgr as unknown as { upload(): Promise<void> }).upload();
    expect(mgr.state.uploads!.length).toBe(1); expect(mgr.dbx.lastError).toBe('offline');
    fail = null; mgr.dbx.retryAt = 0; await (mgr as unknown as { upload(): Promise<void> }).upload();
    expect(uploads).toBe(3);
    expect(new TextDecoder().decode((await mem.download('/pc-runs/A/S11.1/最新の保存.json')).data)).toBe('v2');
    fs.writeFileSync(f1, 'v3'); mgr.queueUpload(f1); fail = 'auth';
    await (mgr as unknown as { upload(): Promise<void> }).upload();
    expect(mgr.dbx.authError).toBe(true); expect(mgr.state.uploads!.length).toBe(1);
    // 認証の情報（トークン）は記録に書かない
    const logText = fs.existsSync(path.join(home, 'pc-log.txt')) ? fs.readFileSync(path.join(home, 'pc-log.txt'), 'utf8') : '';
    expect(logText).not.toContain('refresh_token');
  });
});

describe('異常の自動検出（Phase 2-11）', () => {
  it('プログラムの誤りの疑い（台帳と大気化学の窒素の不一致）と、大きな環境の変化（気圧の急な低下）を区別して見つける', async () => {
    const { diagnose, newDiagState } = await import('../src/runner/long-run');
    const r = LongRun.create(cfg, 'test');
    for (let k = 0; k < 3; k++) r.step();
    const s = newDiagState();
    expect(diagnose(r, s)).toEqual([]); // 正常
    // 5000万年前に気圧が高かったことにする（環境の変化）
    s.hist.unshift({ ...s.hist[0], t: r.world.simTime - 6e7, pressure: s.hist[0].pressure * 2 });
    const a = diagnose(r, s);
    expect(a.map(x => [x.key, x.kind])).toContainEqual(['pressure-drop', 'environment']);
    // 大気化学の N₂ だけを台帳を通さずに減らす（プログラムの誤りの再現）
    r.world.params.dryAtmosphereMass *= 0.5;
    const b = diagnose(r, s);
    expect(b.map(x => [x.key, x.kind])).toContainEqual(['n-mismatch', 'program']);
    expect(diagnose(r, s).find(x => x.key === 'n-mismatch')).toBeUndefined(); // 同じ種類は間をあけて記録
  }, 120000);
});
