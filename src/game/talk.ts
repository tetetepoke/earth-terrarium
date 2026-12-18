// 会話の画面（G2-3）：話す・食べ物をあげる・仲間に誘う・頼みごと（ついて来て／待って／集落に住んで・仕事）。
// 開いている間はゲームの時間が止まる（main.ts）。文字を読まなくても分かるよう、気分・信頼・個性・欲求は絵とゲージで出す。
import type { Game } from './game';
import { ITEMS, type ItemId } from './data';
import { BOND_LABEL, LOVE, affectionOf, heartLabel, livingBlock, marryBlock } from './romance';
import { JOB_LABEL, skillOf, greeting, moodIcon, topNeed, traitIcons, trustLabel, RECRUIT_TRUST, type Job, type Person } from './people';

const $ = (id: string) => document.getElementById(id)!;
const esc = (t: string) => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);

export class Talk {
  open = false;
  private p: Person | null = null;
  private line = '';
  private picking = false;
  private prevDoing: Person['doing'] = 'idle';
  constructor(private g: Game, private onClose: () => void) {
    $('talk').addEventListener('click', e => this.click(e));
  }
  show(p: Person) {
    this.p = p; this.open = true; this.picking = false;
    this.prevDoing = p.doing; p.doing = 'talk';
    p.facing = Math.atan2(this.g.player.x - p.x, this.g.player.z - p.z);
    this.line = greeting(p, this.g.weather.day);
    $('talk').hidden = false; document.body.classList.add('menu');
    this.render();
  }
  hide() {
    if (!this.open) return;
    this.open = false; $('talk').hidden = true; document.body.classList.remove('menu');
    if (this.p && this.p.doing === 'talk') this.p.doing = this.prevDoing === 'talk' ? 'idle' : this.prevDoing;
    if (this.p) this.p.think = 0;
    this.p = null; this.onClose();
  }
  private render() {
    const p = this.p!, g = this.g, need = topNeed(p);
    const foods = g.inv.list().filter(([id]) => ITEMS[id].food && (ITEMS[id].food!.kcal ?? 0) > 0);
    const opts: string[] = [];
    if (this.picking) {
      opts.push(...foods.map(([id, n]) => `<button data-gift="${id}"><span>${ITEMS[id].icon}</span>${esc(ITEMS[id].name)}<small>${n}個・${ITEMS[id].food!.kcal} kcal</small></button>`));
      if (!foods.length) opts.push('<p class="tkNone">あげられる食べ物を持っていない</p>');
      opts.push('<button data-act="back"><span>↩️</span>もどる</button>');
    } else {
      opts.push('<button data-act="talk"><span>💬</span>話す</button>');
      opts.push(`<button data-act="gift" ${foods.length ? '' : 'disabled'}><span>🎁</span>食べ物をあげる</button>`);
      if (p.role === 'wild') opts.push(`<button data-act="invite" class="${p.trust >= RECRUIT_TRUST ? 'hot' : ''}"><span>🤝</span>仲間に誘う</button>`);
      else {
        if (p.role !== 'follow') opts.push('<button data-act="follow"><span>🚶</span>ついて来て</button>');
        if (p.role !== 'wait') opts.push('<button data-act="wait"><span>✋</span>ここで待って</button>');
        const jobs: [Job, string][] = [[null, '🏡 自由'], ['gather', '🧺 採集'], ['farm', '🌱 畑'], ['hunt', '🏹 狩り'], ['cook', '🍖 料理'], ['build', '🔨 建築'], ['herd', '🐐 牧畜']];
        opts.push(`<div class="tkJobs"><b>🏘️ ${g.village ? esc(g.village.name) + 'に住んで' : '集落に住んで'}</b>${jobs.map(([j, l]) => `<button data-job="${j ?? 'free'}" ${g.village ? '' : 'disabled'} class="${p.role === 'resident' && p.job === j ? 'on' : ''}">${l}${j ? `<small>${stars(skillOf(p, j))}</small>` : ''}</button>`).join('')}${g.village ? '' : '<small>先に集落をつくろう</small>'}</div>`);
      }
      // 恋愛・家族（G2-7）：仲良し（信頼 50 以上）になってから
      const day = g.weather.day;
      if (!p.bond && p.trust >= LOVE.trust) opts.push(`<button data-act="confess" class="${affectionOf(p) >= LOVE.confess ? 'hot' : ''}"><span>💗</span>気持ちを伝える</button>`);
      if (p.bond?.with === 'player' && p.bond.stage === 'dating') opts.push(`<button data-act="live" class="${livingBlock(p, day, g.homeInVillage()) ? '' : 'hot'}"><span>🏠</span>いっしょに暮らそう</button>`);
      if (p.bond?.with === 'player' && p.bond.stage !== 'married') opts.push(`<button data-act="marry" class="${marryBlock(p, day) ? '' : 'hot'}"><span>💍</span>結婚を申し込む</button>`);
      opts.push('<button data-act="bye"><span>👋</span>さようなら</button>');
    }
    const friend = g.people.bestFriend(p);
    const mem = [...p.memories].reverse().slice(0, 3).map(m => `<li>${m.trust > 0 ? '💗' : m.trust < 0 ? '💔' : '・'} ${esc(m.note)}<small>${m.day}日目</small></li>`).join('');
    $('talk').innerHTML = `<div class="tkCard">
      <div class="tkHead">
        <div class="tkFace">${moodIcon(p)}</div>
        <div class="tkWho"><b>${esc(p.name)}</b><small>${p.sex === 'f' ? '女性' : '男性'}・${p.age}歳・${p.role === 'wild' ? '旅の人' : p.role === 'resident' ? (p.job ? JOB_LABEL[p.job] + 'の係' : '住民') : '仲間'}</small>
          <div class="tkTraits">${traitIcons(p.traits).map(t => `<span>${t}</span>`).join('')}${need ? `<span class="need">${need.icon} ${need.text}</span>` : ''}${friend ? `<span>🤝 ${esc(friend.name)}と仲良し</span>` : ''}</div></div>
        <div class="tkTrust" title="あなたへの信頼"><span>💗</span><i><u style="width:${Math.round(p.trust)}%"></u>${p.role === 'wild' ? `<em style="left:${RECRUIT_TRUST}%"></em>` : ''}</i><small>${trustLabel(p.trust)}</small></div>
      </div>
      ${p.trust >= LOVE.trust || affectionOf(p) > 0 || p.bond ? `<div class="tkHeart" title="あなたへの「好き」"><span>💞</span><i><u style="width:${Math.round(affectionOf(p))}%"></u></i><small>${p.bond ? (p.bond.with === 'player' ? 'あなたと' : esc(g.people.partnerName(p) ?? '') + 'と') + BOND_LABEL[p.bond.stage] : heartLabel(affectionOf(p))}</small></div>` : ''}
      <div class="tkSay">「${esc(this.line)}」</div>
      <div class="tkBody"><div class="tkOpts">${opts.join('')}</div>${mem ? `<ul class="tkMem"><b>思い出</b>${mem}</ul>` : ''}</div>
    </div>`;
  }
  private click(e: Event) {
    const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null; if (!b || b.disabled || !this.p) return;
    const g = this.g, p = this.p, act = b.dataset.act;
    if (b.dataset.gift) {
      const d = g.giftTo(p, b.dataset.gift as ItemId);
      this.line = d === null ? '…？' : d >= 8 ? 'わあ、ありがとう！ちょうどおなかがすいていたんだ' : d > 0 ? 'ありがとう、いただくよ' : 'ありがとう。でも今日はもうたくさんもらったよ';
      this.picking = false;
    } else if (b.dataset.job) {
      const job = b.dataset.job === 'free' ? null : b.dataset.job as Exclude<Job, null>;
      const err = g.command(p, 'resident', job);
      this.line = err ?? (job ? `わかった、${JOB_LABEL[job]}をするよ` : 'じゃあ、集落でのんびり暮らすね');
    } else if (act === 'talk') {
      const d = g.talkTo(p);
      this.line = d > 0 ? chat(p) : 'さっきも話したね。また明日も話そう';
    } else if (act === 'gift') { this.picking = true; this.line = 'なにかくれるの？'; }
    else if (act === 'back') { this.picking = false; }
    else if (act === 'invite') {
      const r = g.inviteP(p);
      this.line = r.ok ? (p.traits.brave > 0.5 ? 'よし、いっしょに行こう！' : 'うん…よろしくね') : r.why;
    } else if (act === 'follow') { g.command(p, 'follow'); this.line = 'ついて行くよ'; }
    else if (act === 'wait') { g.command(p, 'wait'); this.line = 'ここで待ってる'; this.prevDoing = 'wait'; }
    else if (act === 'confess') this.line = g.confessTo(p).line;
    else if (act === 'live') this.line = g.moveInWith(p).line;
    else if (act === 'marry') this.line = g.proposeTo(p).line;
    else if (act === 'bye') { this.hide(); return; }
    if (p.role === 'follow') this.prevDoing = 'follow';
    this.render();
  }
}

/** 話したときの話題（個性・欲求・まわりの様子から） */
function chat(p: Person): string {
  const t = p.traits, need = topNeed(p);
  if (need) return need.icon === '🍖' ? 'じつは、もう何日もちゃんと食べていないんだ' : need.icon === '💤' ? '昨日はあまり眠れなくて…' : '話せてうれしい。ひとりは寂しいから';
  const top = (Object.entries(t) as [keyof typeof t, number][]).sort((a, b) => b[1] - a[1])[0][0];
  const L: Record<string, string[]> = {
    kind: ['ケガをしたら言ってね。薬草のことなら少しわかる', 'みんなでごはんを食べるのが好きなんだ'],
    brave: ['イノシシは正面から行くと危ない。横から投げるんだ', '山の向こうに何があるか、いつか見に行きたい'],
    curious: ['川の向こうで見たことのない木を見つけたよ', 'あの光る石、何でできているんだろう'],
    diligent: ['朝のうちに枝を集めておくと、夜が楽なんだ', '道具は手入れすると長く使えるよ'],
    social: ['あなたの話も聞かせて', '前に会った人たちは、川を下っていったよ'],
  };
  const list = L[top]; return list[(p.lastTalkDay + p.id) % list.length];
}

/** 腕前を★で（0〜1 → ★1〜5） */
function stars(v: number) { const n = Math.max(1, Math.min(5, Math.round(v * 5))); return '★'.repeat(n) + '☆'.repeat(5 - n); }
