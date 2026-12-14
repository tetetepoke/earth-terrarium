/**
 * 画面への反映（惑星の復元と Worker の準備）の間は保存しない。失敗したら、次に反映が成功するまで保存を止めたままにする
 * （S12.16 で main.ts に入れ、S12.17 で DOM に依存しない形に切り出した。tests/reflect.test.ts で保存エンジンと合わせて検査する）。
 *
 * - 保留（holdSaves）は、すでに始まった保存を止めない。そこで反映の前に、始まっている保存の終わりを待つ（waitSaves）。
 *   待たないと、前の地球の保存が、閉じた・開いた・新しく作った後の保存先の状態（cur）へ書き込まれる・新しい保存先として採用される。
 * - 反映（apply）に失敗する・確かめ（verify）が理由を返すと、保存を止めたままにする（自動でも手動でも保存しない）。
 *   同じ保存先の開き直しでも、途中まで復元した状態（生命の復元の失敗など）を保存すると保存データを壊すので同じに扱う。
 */
export interface ReflectEngine {
  holdSaves(reason: string, show?: boolean): symbol;
  releaseSaves(k: symbol | null | undefined): void;
  waitSaves(): Promise<void>;
}

export const REFLECT_HOLD = '地球を画面に反映しています';
export const REFLECT_FAILED = '地球を画面に反映できなかったため、保存を止めています（地球を開き直すか、新しく作ってください）';

export class Reflector {
  private failHold: symbol | null = null;
  constructor(private e: ReflectEngine) {}
  /** 前の反映に失敗して、保存を止めたままか */
  get failed() { return this.failHold !== null; }

  async run(apply: () => Promise<void>, verify?: () => string | null): Promise<void> {
    const hold = this.e.holdSaves(REFLECT_HOLD);
    try {
      await this.e.waitSaves();
      await apply();
      const bad = verify?.();
      if (bad) throw new Error(bad);
    } catch (err) {
      this.e.releaseSaves(this.failHold);
      this.failHold = this.e.holdSaves(REFLECT_FAILED, true);
      throw err;
    } finally { this.e.releaseSaves(hold); }
    this.e.releaseSaves(this.failHold); this.failHold = null;
  }
}
