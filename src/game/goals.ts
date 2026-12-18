// やること（2026-12-18）：できることの一覧と、達成の記録。描画・DOM なし。
// - 強制のストーリーではない（順番どおりでなくてよい）。新しい仕組みに気づけるよう、何ができるかと最初の一歩を示す
// - 達成は一度したら残る（Game.achieved に保存）。状態で分かるものは状態から、出来事で分かるものは Game.mark で記録
import type { Game } from './game';

export interface Goal { id: string; title: string; hint: string; test?: (g: Game) => boolean }
export interface GoalGroup { id: string; icon: string; name: string; goals: Goal[] }

const has = (g: Game, id: string) => g.inv.count(id) > 0;
const built = (g: Game, k: string) => g.placed.some(p => p.kind === k);

export const GOALS: GoalGroup[] = [
  { id: 'live', icon: '🔥', name: '生きる', goals: [
    { id: 'flake', title: '石の刃を作る', hint: '石を2つ拾い、製作で「石の刃」（石を打ち割る）', test: g => has(g, 'flake') },
    { id: 'fire', title: '火をおこす', hint: '炉（石と枯れ枝）を置き、きりもみ式の火おこし道具で火をつける', test: g => g.fires.some(f => f.lit) },
    { id: 'meat', title: '狩りをして肉を手に入れる', hint: '石を投げるか槍で動物をしとめ、石の刃で解体する', test: g => has(g, 'raw_meat') },
    { id: 'cook', title: '料理を作る', hint: '火のそばで「料理」。肉や実を焼くと安全で栄養も取りやすい' },
    { id: 'sleep', title: '眠る', hint: 'ポーチの「休む・家」から。寝床の上だとよく休める（自動でセーブ）', test: g => g.sleeping },
  ] },
  { id: 'village', icon: '🏘️', name: '集落', goals: [
    { id: 'shelter', title: '簡易住居を建てる', hint: '建築 → 簡易住居（最初の1軒が家になる）', test: g => built(g, 'shelter') },
    { id: 'cabin', title: '丸太で家を建てる', hint: '石斧を持って木を切り倒し、丸太を1本ずつ置いて壁を作り、上に渡して屋根をかける', test: g => built(g, 'cabin') },
    { id: 'village', title: '集落をつくる', hint: 'ポーチの「集落・仲間」で名前を付けて「集落をつくる」', test: g => !!g.village },
    { id: 'storage', title: '物置を建てる', hint: '建築 → 物置。食べ物や資材をしまうと住民も使える', test: g => built(g, 'storage') },
    { id: 'friend', title: '仲良しを作る', hint: '旅の人に話しかけ、食べ物を贈る（信頼 50 で仲良し）', test: g => g.people.living().some(p => p.met && p.trust >= 50) },
    { id: 'resident', title: '住民を迎える', hint: '仲良しを「集落に誘う」。住む所（寝床・小屋）が要る', test: g => g.people.residents().length > 0 },
    { id: 'job', title: '住民に仕事を頼む', hint: '住民に話しかけて「仕事を頼む」（採集・狩り・畑・料理・建築・牧畜）', test: g => g.people.residents().some(p => !!p.job) },
  ] },
  { id: 'farm', icon: '🌱', name: '農業', goals: [
    { id: 'farm', title: '畑をつくる', hint: '建築 → 畑（枝4・石2）', test: g => built(g, 'farm') },
    { id: 'plant', title: '作物を植える', hint: '畑で、この土地で育つ実・芋・青菜を植える', test: g => g.placed.some(p => !!p.crop) },
    { id: 'harvest', title: '収穫する', hint: '雨か水やりで土を湿らせて育て、実ったら収穫' },
  ] },
  { id: 'herd', icon: '🐐', name: '牧畜', goals: [
    { id: 'capture', title: '動物を捕まえる', hint: 'ひもを手に持ち、しゃがんで後ろから近づいて投げる（5 m）。または建築の「わな」を仕掛けて待つ（ブッシュピッグ・ダイカー・ホロホロチョウなど）', test: g => g.eco.animals.some(a => !!a.kept) },
    { id: 'pen', title: '囲いで飼う', hint: '建築 → 囲い。捕まえた動物を連れて行って入れ、えさを入れる', test: g => g.eco.animals.some(a => a.kept?.pen != null) },
    { id: 'born', title: '囲いで子が生まれる', hint: '同じ種を2頭以上入れ、えさを切らさない', test: g => g.eco.animals.some(a => (a.kept?.gen ?? 0) > 1) },
    { id: 'egg', title: '卵を集める', hint: '鳥（ホロホロチョウ）を飼うと、えさを食べた日にときどき卵を産む', test: g => has(g, 'egg') },
  ] },
  { id: 'love', icon: '💞', name: '恋愛・家族', goals: [
    { id: 'dating', title: '気持ちを伝えて付き合う', hint: '仲良しの人と話し・贈り物をして「好き」を育て、会話で「気持ちを伝える」', test: g => g.people.living().some(p => p.bond?.with === 'player') },
    { id: 'living', title: 'いっしょに暮らす', hint: '付き合って2日・「好き」75。集落の中のあなたの家で', test: g => g.people.living().some(p => p.bond?.with === 'player' && p.bond.stage !== 'dating') },
    { id: 'married', title: '結婚する', hint: '付き合って5日・「好き」90', test: g => g.people.living().some(p => p.bond?.with === 'player' && p.bond.stage === 'married') },
  ] },
];
export const ALL_GOALS = GOALS.flatMap(gr => gr.goals.map(x => ({ ...x, group: gr })));

/** 状態から分かる達成を調べ、新しく達成したものを返す */
export function checkGoals(g: Game): Goal[] {
  const out: Goal[] = [];
  for (const x of ALL_GOALS) if (!g.achieved.has(x.id) && x.test?.(g)) { g.achieved.add(x.id); out.push(x); }
  return out;
}
/** 各分野の、次にやること（まだの最初の1つ） */
export const nextIn = (g: Game, gr: GoalGroup) => gr.goals.find(x => !g.achieved.has(x.id));
