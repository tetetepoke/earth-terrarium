// 持ち物と作り方の判定（Three.js と DOM を使わない）。
import { ITEMS, RECIPES, type ItemId, type Recipe } from './data';

/** 重さの目安 kg。これを超えると歩くのが少し遅くなり、走ると息が早く減る（持てる量の上限は無い。2026-12-17 ユーザーの要望で上限をなくした） */
export const CARRY_KG = 25;

export class Inventory {
  items = new Map<ItemId, number>();
  count(id: ItemId) { return this.items.get(id) ?? 0; }
  add(id: ItemId, n = 1): number {
    // 持てる量に上限は無い（重さは移動の速さと息の減り方にだけ効く）
    const k = Math.max(0, Math.floor(n));
    if (k > 0) this.items.set(id, this.count(id) + k);
    return k;
  }
  remove(id: ItemId, n = 1) {
    const c = this.count(id);
    if (c < n) return false;
    if (c === n) this.items.delete(id); else this.items.set(id, c - n);
    return true;
  }
  mass() { let m = 0; for (const [id, n] of this.items) m += ITEMS[id].massKg * n; return m; }
  list() { return [...this.items.entries()].filter(([, n]) => n > 0); }
  /** 作れるか。足りない物の一覧を返す（空なら作れる）。 */
  missing(r: Recipe): string[] {
    const out: string[] = [];
    for (const [id, n] of Object.entries(r.need) as [ItemId, number][]) if (this.count(id) < n) out.push(`${ITEMS[id].name}×${n - this.count(id)}`);
    for (const t of r.tools ?? []) if (this.count(t) < 1) out.push(`道具：${ITEMS[t].name}`);
    return out;
  }
  craft(r: Recipe): boolean {
    if (this.missing(r).length) return false;
    for (const [id, n] of Object.entries(r.need) as [ItemId, number][]) this.remove(id, n);
    if (!r.place) this.add(r.out as ItemId, r.n);
    return true;
  }
  /** いちばん強い武器（攻撃に使う道具）。 */
  bestWeapon(): ItemId | null {
    let best: ItemId | null = null, dmg = 0;
    for (const [id] of this.items) { const t = ITEMS[id].tool; if (t && t.damage > dmg) { dmg = t.damage; best = id; } }
    return best;
  }
  /** 解体・樹皮はぎに使える刃物。 */
  hasBlade() { return this.count('flake') > 0 || this.count('stone_axe') > 0 || this.count('spear') > 0; }
}

export const recipeById = (id: string) => RECIPES.find(r => r.id === id);
