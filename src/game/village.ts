// 集落と畑（G2-2）。描画・DOM なし（テストできる計算だけ）。
// 食べ物・資材は無から作らない：畑は植えた種と時間・気温・水から育ち、集落の在庫は物置に実際にしまってある物を数えるだけ。
import { ITEMS, type BuildKind, type ItemId } from './data';
import { PLANT_CATALOG, type PlantDef } from './catalog';

// ---------------- 畑 ----------------
// G2-5：作物は植物カタログ（catalog/plants.json の crop）から作る。種類ごとのプログラムは書かない
export type CropKind = string;
export interface CropDef { name: string; icon: string; seed: ItemId; seedN: number; yieldN: number; days: number; note: string; plant: PlantDef }
/** 作物（ゲーム用の近似。実際の栽培期間より短く、遊べる長さにしている） */
export const CROPS: Record<CropKind, CropDef> = Object.fromEntries(PLANT_CATALOG.filter(p => p.crop).map(p => {
  const c = p.crop!, seed = ITEMS[c.seed];
  return [p.gid, { name: p.name.replace(/（.*）$/, ''), icon: seed?.icon ?? p.icon, seed: c.seed, seedN: c.seedN, yieldN: c.yieldN, days: c.days, plant: p, note: `${seed?.name ?? c.seed}${c.seedN}個を植える → 約${c.days}日で${c.yieldN}個` }];
}));
/** 古いセーブの作物の名前（G2-2 は食材の名前だった） */
export const LEGACY_CROP: Record<string, CropKind> = { berries: 'berry' };
export interface Crop { kind: CropKind; growth: number; moist: number; /** 荷物がいっぱいで取りきれなかった残り */ left?: number }

/** 気温による育ちやすさ（0〜1）：5 ℃以下は育たず、15〜28 ℃がいちばん育つ、38 ℃で止まる */
export function tempFactor(t: number) {
  if (t <= 5 || t >= 38) return 0;
  if (t < 15) return (t - 5) / 10;
  if (t <= 28) return 1;
  return (38 - t) / 10;
}
/** 畑の作物を dtMin 分進める。雨で土が湿り、晴れが続くと約1日半で乾く。乾いた土ではほとんど育たない */
/** climate：その畑の場所の年の気候で、その植物が育つか（0〜1、plantSuitability）。0 なら育たない */
export function growCrop(c: Crop, dtMin: number, airTemp: number, raining: boolean, climate = 1) {
  if (dtMin <= 0) return;
  c.moist = raining ? 1 : Math.max(0, c.moist - dtMin / (1.5 * 1440));
  const water = c.moist > 0.15 ? 1 : 0.15;
  const cl = climate <= 0 ? 0 : 0.5 + 0.5 * climate;
  c.growth = Math.min(1, c.growth + dtMin / (CROPS[c.kind].days * 1440) * tempFactor(airTemp) * water * cl);
  if (c.growth > 1 - 1e-6) c.growth = 1;   // 足し算の誤差で 99.99…% のまま収穫できない、を防ぐ
}
export function cropStage(c: Crop) { return c.growth >= 1 ? '実った' : c.growth > 0.6 ? '花が咲いた' : c.growth > 0.25 ? '育っている' : '芽が出た'; }

// ---------------- 集落 ----------------
export interface Village { name: string; x: number; z: number; r: number; founded: number }
export const VILLAGE_R = 45;
export const DEFAULT_VILLAGE_NAME = 'はじまりの村';

/** 名前の決まり：前後の空白を取り、1〜16文字。だめなら null */
export function cleanVillageName(s: string): string | null {
  const t = s.replace(/[\u0000-\u001f<>]/g, '').trim();
  return t.length >= 1 && [...t].length <= 16 ? t : null;
}

/** 集落の仕事（住民に任せる）。住民は仲間の段階（G2-3）から */
export const JOBS = [
  { id: 'hunt', icon: '🏹', name: '狩り', note: '動物を狩って肉と毛皮を物置に入れる' },
  { id: 'gather', icon: '🧺', name: '採集', note: '枝・草・木の実を集めて物置に入れる' },
  { id: 'farm', icon: '🌱', name: '畑仕事', note: '畑に種をまき、水をやり、収穫する' },
  { id: 'cook', icon: '🍖', name: '料理', note: '物置の生の食材を集落の焚き火で料理して物置に入れる（たきぎ・火口も物置から）' },
  { id: 'build', icon: '🔨', name: '建築', note: '物置の資材を使って、足りない寝床・小屋・物置を建てる' },
  { id: 'herd', icon: '🐐', name: '牧畜', note: '物置のえさを囲いに入れ、囲いの卵を物置に運ぶ' },
] as const;
export type JobId = typeof JOBS[number]['id'];

/** 集落の発展の段階（住民の数と建物から）。住民は今はあなた一人 */
export const STAGES = [
  { name: 'キャンプ', icon: '⛺', pop: 1, builds: 0 },
  { name: '小さな集落', icon: '🛖', pop: 1, builds: 4 },
  { name: '集落', icon: '🏘️', pop: 3, builds: 8 },
  { name: '村', icon: '🏡', pop: 6, builds: 14 },
] as const;
export function villageStage(pop: number, builds: number) {
  let k = 0;
  for (let i = 0; i < STAGES.length; i++) if (pop >= STAGES[i].pop && builds >= STAGES[i].builds) k = i;
  const next = STAGES[k + 1];
  return { k, ...STAGES[k], next: next ? { ...next, needPop: Math.max(0, next.pop - pop), needBuilds: Math.max(0, next.builds - builds) } : null };
}

interface PlacedLike { id: number; kind: Exclude<BuildKind, 'campfire'>; x: number; z: number; items?: [ItemId, number][]; crop?: Crop }
interface FireLike { x: number; z: number; lit: boolean }
/** 集落の中の建物・在庫・食べ物の合計（物置にしまってある物だけを数える） */
export function villageStats(v: Village, placed: PlacedLike[], fires: FireLike[], kcalOf: (id: ItemId) => number = id => ITEMS[id].food?.kcal ?? 0) {
  const inside = <T extends { x: number; z: number }>(o: T) => Math.hypot(o.x - v.x, o.z - v.z) <= v.r;
  const ps = placed.filter(inside), fs = fires.filter(inside);
  const builds: Partial<Record<BuildKind, number>> = {};
  for (const p of ps) builds[p.kind] = (builds[p.kind] ?? 0) + 1;
  if (fs.length) builds.campfire = fs.length;
  const stock = new Map<ItemId, number>();
  for (const p of ps) if (p.kind === 'storage') for (const [id, n] of p.items ?? []) if (ITEMS[id]) stock.set(id, (stock.get(id) ?? 0) + n);
  let kcal = 0;
  for (const [id, n] of stock) kcal += kcalOf(id) * n;
  const farms = ps.filter(p => p.kind === 'farm');
  const nBuild = ps.filter(p => p.kind !== 'fence').length + fs.length;
  return { builds, stock: [...stock.entries()].sort((a, b) => b[1] - a[1]), kcal, farms, nBuild };
}
