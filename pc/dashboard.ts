/** PC 計算エンジンの操作画面（http://127.0.0.1:8765/）。外部のファイルを読まない1枚の HTML */
export const DASHBOARD_HTML = String.raw`<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EARTH TERRARIUM PC 計算エンジン</title>
<style>
:root{--bg:#10183a;--card:#1b2656;--ink:#f3f6ff;--sub:#a9b6e8;--acc:#ffb347;--ok:#6fe0a0;--bad:#ff6f7f;--line:#2e3d7a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 system-ui,"Yu Gothic UI","Meiryo",sans-serif}
header{padding:16px 20px;background:#0b1130;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
h1{margin:0;font-size:20px;letter-spacing:.04em}h1 b{color:#6fc8ff}h1 i{color:var(--acc);font-style:normal}
main{max-width:1100px;margin:0 auto;padding:16px;display:grid;gap:14px}
.card{background:var(--card);border-radius:14px;padding:14px 16px;border:1px solid var(--line)}
.card h2{margin:0 0 8px;font-size:16px;color:var(--sub)}
.sys{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px}
.meter{background:#0e1640;border-radius:10px;padding:8px 10px}.meter b{font-size:20px}
.bar{height:8px;background:#0b1030;border-radius:6px;overflow:hidden;margin-top:4px}.bar>i{display:block;height:100%;background:linear-gradient(90deg,#4fb0ff,#6fe0a0)}
.job{display:grid;gap:6px;border-top:1px solid var(--line);padding-top:12px;margin-top:12px}.job:first-of-type{border-top:0;margin-top:0;padding-top:0}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.grow{flex:1}
button{background:#2c3c86;color:var(--ink);border:0;border-radius:10px;padding:8px 14px;font:inherit;cursor:pointer}button:hover{background:#3a4fa8}
button.main{background:var(--acc);color:#2a1a00;font-weight:700}button.warn{background:#7a2c3c}
button:disabled{opacity:.4;cursor:default}
input,select{background:#0e1640;color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:inherit}
input[type=text].path{width:100%}
.state{font-weight:700}.running{color:var(--ok)}.error{color:var(--bad)}.paused,.queued{color:var(--acc)}.done{color:#6fc8ff}
.small{font-size:13px;color:var(--sub)}.mono{font-family:ui-monospace,Consolas,monospace;font-size:12px}
.eras{display:flex;flex-wrap:wrap;gap:6px}.eras span{background:#0e1640;border-radius:8px;padding:2px 8px;font-size:12px}
.log{max-height:220px;overflow:auto;background:#0b1030;border-radius:10px;padding:8px}
label.chk{display:flex;gap:6px;align-items:center}
</style></head><body>
<header><h1><b>EARTH</b> <i>TERRARIUM</i>　PC 計算エンジン</h1><div class="small" id="ver"></div>
<div class="row"><button onclick="openFolder()">📂 保存先を開く</button><button class="warn" onclick="exitApp()">⏹ 保存して終了</button></div></header>
<main>
<div class="card" id="update" style="display:none;border-color:var(--acc)"></div>
<div class="card"><h2>このパソコン</h2><div class="sys" id="sys"></div>
<div class="row small" style="margin-top:10px"><b>負荷：</b>
<label class="chk"><input type="radio" name="prof" value="low"> 低負荷（仕事をしながら）</label>
<label class="chk"><input type="radio" name="prof" value="standard"> 標準</label>
<label class="chk"><input type="radio" name="prof" value="max"> 最大性能（使っていない時間）</label>
<label class="chk"><input type="radio" name="prof" value="custom"> 自分で決める</label></div>
<div class="row small"><span>CPU の使用（%／地球ごと）</span><input type="number" id="cpu" min="5" max="100" style="width:70px">
<span>使うコアの数（0＝制限なし）</span><input type="number" id="cores" min="0" max="256" style="width:70px">
<span>メモリの上限（MB・合計）</span><input type="number" id="mem" min="512" max="262144" style="width:90px">
<span>優先度</span><select id="prio"><option value="low">低い</option><option value="belowNormal">通常以下</option><option value="normal">通常</option></select>
<button onclick="saveSettings()">負荷の設定を保存</button></div>
<p class="small">ブラウザ（この画面）を閉じても計算は続きます。黒いウィンドウを閉じると計算が止まります（次に起動したとき、最後の保存から続けます）。</p></div>

<div class="card"><h2>計算する地球</h2>
<div class="row small">選んだ地球を：<label class="chk"><input type="radio" name="mode" value="parallel"> 同時に計算（並列）</label><label class="chk"><input type="radio" name="mode" value="sequential"> 1つずつ計算（順次）</label>
<span>同時に計算する数</span><input type="number" id="conc" min="1" max="16" style="width:70px"></div>
<div id="jobs"></div>
<div class="row" style="margin-top:12px"><button class="main" onclick="startSel()">▶ 選んだ地球の計算を始める・続ける</button></div></div>

<div class="card"><h2>保存先と設定</h2>
<div class="small">保存先のフォルダ（Dropbox のフォルダも指定できます。計算中の途中保存はこのパソコンの中に置き、確定した保存・時代アーカイブ・記録だけをここへ書きます）。
<b>iPhone の Web 版から見るには</b>、Dropbox の「アプリ」（Apps）の中の、EARTH TERRARIUM の Dropbox 接続のアプリのフォルダの中を選んでください（例：Dropbox\アプリ\EARTH TERRARIUM ○○\pc-runs）。</div>
<div class="row"><input type="text" class="path grow" id="out"><button onclick="pick()">フォルダを選ぶ…</button></div>
<div class="row small" style="margin-top:8px">
<span>自動保存の間隔（分）</span><input type="number" id="saveMin" min="2" max="240" style="width:80px">
<label class="chk"><input type="checkbox" id="resume"> 起動したら続きを自動で始める（再起動後の再開）</label></div>
<div class="small" style="margin-top:8px">時代を保存する年代（計算結果から見つける出来事に加えて。例：5e8, 1e9, 2.5e9。空でもよい）</div>
<div class="row"><input type="text" class="path grow" id="eraYears"></div>
<div class="row" style="margin-top:8px"><button onclick="saveSettings()">設定を保存</button><span class="small" id="saved"></span></div></div>

<div class="card"><h2>Dropbox に直接保存（デスクトップアプリは不要）</h2>
<div class="small">確定した保存・時代アーカイブ・経過の記録を、インターネットで Dropbox に直接送ります（Dropbox のデスクトップアプリを入れなくてよい）。
送り先は、EARTH TERRARIUM の Dropbox 接続のアプリのフォルダの中の <span class="mono" id="dbxFolder"></span>（iPhone の Web 版の「🗂️ Dropbox の時代アーカイブを見る」で見られる場所）。手元の保存先にも同じファイルを残します。</div>
<div id="dbx" style="margin-top:8px"></div></div>

<div class="card"><h2>記録</h2><div class="log mono" id="log"></div><div class="small" id="local"></div></div>
</main>
<script>
const $=id=>document.getElementById(id);
const api=(p,b)=>fetch(p,{method:b===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)}).then(r=>r.json());
const yrs=y=>Math.abs(y)>=1e8?(y/1e8).toFixed(2)+'億年':Math.abs(y)>=1e4?(y/1e4).toFixed(1)+'万年':y.toFixed(0)+'年';
const dur=s=>{if(s==null||!isFinite(s))return '計測中';s=Math.round(s);const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return (d?d+'日':'')+(d||h?h+'時間':'')+m+'分'};
const ST={idle:'未開始',queued:'順番待ち',running:'計算中',paused:'一時停止',done:'完了',error:'エラー'};
let S=null,sel=new Set(),edited=false;
function render(){
  if(!S)return; const s=S.sys;
  $('ver').textContent='エンジン '+S.engine+'・科学計算 '+S.science+'（'+S.commit+'）';
  const up=$('update');let uh='';
  if(S.pendingUpdate)uh+='<h2>新しい版が起動を待っています</h2><p>新しい版（'+S.pendingUpdate.engine+'・'+S.pendingUpdate.commit+'）が起動されました。計算中のエンジンは勝手に入れ替えません。「⏹ 保存して終了」を押してから、新しい版の start-earth-pc.bat をダブルクリックしてください。</p>';
  if(LATEST&&LATEST.tag&&LATEST.tag.indexOf(S.commit)<0)uh+='<h2>新しい PC 計算エンジンがあります</h2><p>'+LATEST.name+'　<a style="color:#ffb347" href="'+LATEST.url+'" target="_blank">ダウンロードのページ</a>。更新のしかた：「⏹ 保存して終了」→ 新しい ZIP を別のフォルダに展開 → その start-earth-pc.bat を起動（設定と途中保存は引き継がれます。科学計算の版が変わったときは、理由が表示され、続きからは計算しません）</p>';
  up.style.display=uh?'block':'none';up.innerHTML=uh;
  $('sys').innerHTML=[['CPU（全体）',s.cpuTotal.toFixed(0)+'%',s.cpuTotal],['CPU（この計算）',s.cpuThis.toFixed(0)+'%',s.cpuThis],['メモリ（全体）',(s.memUsedMB/1024).toFixed(1)+' / '+(s.memTotalMB/1024).toFixed(1)+' GB',100*s.memUsedMB/s.memTotalMB],['メモリ（この計算）',s.rssMB+' MB',100*s.rssMB/s.memTotalMB],['コア数',s.cores+'',0]].map(([k,v,p])=>'<div class="meter"><div class="small">'+k+'</div><b>'+v+'</b>'+(p?'<div class="bar"><i style="width:'+Math.min(100,p)+'%"></i></div>':'')+'</div>').join('');
  if(!edited){$('out').value=S.settings.outputDir;$('saveMin').value=S.settings.saveMinutes;$('cpu').value=S.settings.cpuPercent;$('cores').value=S.settings.cores;$('mem').value=S.settings.memoryMB;$('prio').value=S.settings.priority;document.querySelectorAll('input[name=prof]').forEach(r=>r.checked=r.value===S.settings.profile);$('resume').checked=S.settings.resumeOnLaunch;$('eraYears').value=S.settings.eraYears.join(', ');$('conc').value=S.settings.concurrency;document.querySelectorAll('input[name=mode]').forEach(r=>r.checked=r.value===S.settings.mode)}
  $('jobs').innerHTML=S.jobs.map(j=>{const p=Math.min(100,100*j.simTime/j.targetYears),m=j.metrics,busy=j.state==='running'||j.state==='queued';
    return '<div class="job"><div class="row"><label class="chk"><input type="checkbox" '+(sel.has(j.id)?'checked':'')+' onchange="tog(\''+j.id+'\',this.checked)"><b>'+j.label+'</b></label><span class="small">'+j.preset+'・種 '+j.seed+'・刻み '+yrs(j.dtYears)+'・目標 '+yrs(j.targetYears)+'</span><span class="grow"></span><span class="state '+j.state+'">'+ST[j.state]+'</span></div>'+
    '<div class="bar"><i style="width:'+p+'%"></i></div>'+
    '<div class="row small"><span>'+yrs(j.simTime)+'（'+p.toFixed(1)+'%）</span><span>計算した時間 '+dur(j.elapsedSec)+'</span><span>残り '+(j.state==='running'?dur(j.etaSec):'—')+'</span><span>速さ '+(j.rate?yrs(j.rate)+'/秒':'—')+'</span><span>最後の保存 '+(j.lastSavedAt?new Date(j.lastSavedAt).toLocaleTimeString():'まだ')+'</span></div>'+
    (m?'<div class="small">気温 '+m.T.toFixed(1)+' ℃　氷 '+(m.ice*100).toFixed(0)+'%　CO₂ '+m.co2.toExponential(2)+'　O₂ '+m.o2.toExponential(2)+'　CH₄ '+(m.ch4*1e6).toFixed(1)+' ppm　N₂ '+m.n2.toFixed(3)+'　陸 '+(m.landFraction*100).toFixed(1)+'%　生物量 '+m.biomass.toExponential(2)+' mol C</div>':'')+
    '<div class="small">'+(j.message||'')+(j.error?'　<span class="error">'+j.error+'</span>':'')+'</div>'+
    (j.needsRestart?'<div class="small error">再計算が必要：'+j.needsRestart+'</div><div class="row"><button class="main" onclick="reset(\''+j.id+'\',true)">新しい版で最初から計算する</button></div>':'')+
    '<div class="small mono">保存先：'+j.outDir+'</div>'+
    (j.eras.length?'<div class="eras">'+j.eras.map(e=>'<span title="'+e.file+'">'+yrs(e.time)+' '+e.label+'</span>').join('')+'</div>':'')+
    '<div class="row">'+(j.state==='running'?'<button onclick="act(\'pause\',\''+j.id+'\')">⏸ 一時停止</button>':j.state==='paused'?'<button onclick="act(\'resume\',\''+j.id+'\')">▶ 再開</button>':'')+
    '<button '+(j.state==='running'?'':'disabled')+' onclick="act(\'save\',\''+j.id+'\')">💾 いま保存</button><button '+(j.state==='running'?'':'disabled')+' onclick="act(\'era\',\''+j.id+'\')">🗂 いまの時代を保存</button>'+
    '<button '+(busy?'':'disabled')+' onclick="act(\'stop\',\''+j.id+'\')">⏹ 保存して止める</button>'+
    '<button '+(busy?'disabled':'')+' onclick="editJob(\''+j.id+'\')">✏ 条件</button><button class="warn" '+(busy?'disabled':'')+' onclick="reset(\''+j.id+'\')">↺ 最初から</button></div></div>'}).join('');
  const d=S.dropbox;$('dbxFolder').textContent=S.settings.dropboxFolder;
  if(!dbxEditing){let h='';
  const gb=x=>(x/1073741824).toFixed(2)+' GB';
  if(d.connected&&!d.authError){h='<div class="sys">'+[
    ['Dropbox','<span class="state running">接続しています</span>'],
    ['最後に送った日時',d.lastAt?new Date(d.lastAt).toLocaleString():'まだ'],
    ['送ったファイル',d.done+' 個（同じ中身で送らなかった '+d.skipped+'）'],
    ['送る順番待ち',d.queue+' 個'+(d.busy?'（送っています）':'')],
    ['Dropbox の使用容量',d.space?gb(d.space.used)+(d.space.allocated?' / '+gb(d.space.allocated):''):'確認中']
  ].map(([k,v])=>'<div class="meter"><div class="small">'+k+'</div><b style="font-size:15px">'+v+'</b></div>').join('')+'</div>'+
  (d.lastError?'<div class="small error" style="margin-top:6px">通信のエラー（'+(d.lastErrorAt?new Date(d.lastErrorAt).toLocaleString():'')+'）：'+d.lastError+(d.retryAt?'　→ '+new Date(d.retryAt).toLocaleTimeString()+' にもう一度送ります':'')+'</div>':'')+
  '<div class="row" style="margin-top:6px"><label class="chk"><input type="checkbox" '+(S.settings.dropboxUpload?'checked':'')+' onchange="dbxToggle(this.checked)"> 直接保存する</label><button onclick="dbxAll()">今までのファイルもまとめて送る（変わったものだけ）</button><button class="warn" onclick="dbxOff()">接続を解除</button></div>';}
  else if(d.connected&&d.authError){h='<div class="small error">Dropbox の認証が切れました（送る順番は残っています）。もう一度接続してください。</div><div class="row"><button class="main" onclick="dbxBegin()">Dropbox に接続し直す</button></div>';}
  else if(d.waiting){h='<div class="small">開いた Dropbox の画面で「許可」を押し、表示されたコードを貼り付けてください。</div><div class="row"><input type="text" id="dbxCode" class="grow" placeholder="Dropbox に表示されたコード" onfocus="dbxEditing=true"><button class="main" onclick="dbxFinish()">接続する</button></div>';}
  else{h='<div class="row">'+(d.builtKey?'':'<input type="text" id="dbxKey" class="grow" placeholder="Dropbox の App key（Web 版の ☁️ の画面で使っているもの）" value="'+(d.appKey||'')+'" onfocus="dbxEditing=true">')+'<button class="main" onclick="dbxBegin()">Dropbox に接続</button></div>';}
  $('dbx').innerHTML=h;}
  $('log').innerHTML=S.logs.map(l=>'<div>'+l.replace(/</g,'&lt;')+'</div>').join('');$('log').scrollTop=1e9;
  $('local').textContent='途中保存（このパソコンの中）：'+S.local;
}
function tog(id,v){v?sel.add(id):sel.delete(id)}
async function refresh(){try{S=await api('/api/state');render()}catch(e){$('ver').textContent='計算エンジンに接続できません（黒いウィンドウが閉じられた可能性があります）'}}
async function act(a,id){const r=await api('/api/'+a,{id});if(r.error)alert(r.error);refresh()}
async function startSel(){if(!sel.size){alert('計算する地球にチェックを入れてください');return}await saveSettings(true);await api('/api/start',{ids:[...sel]});refresh()}
async function reset(id,ver){if(confirm(ver?'新しい版で最初から計算しますか？（前の版の結果は保存先の前の版のフォルダに残ります。前の版の途中保存は続きには使いません）':'この地球を最初から計算し直しますか？（このパソコンの中の途中保存は1つだけ残して使わなくなります。保存先のファイルは残ります）')){const r=await api('/api/reset',{id});if(r.error)alert(r.error);refresh()}}
async function editJob(id){const j=S.jobs.find(x=>x.id===id);const seed=prompt('乱数の種',j.seed);if(seed===null)return;const t=prompt('目標の年（例：4.6e9）',j.targetYears);if(t===null)return;const dt=prompt('時間刻みの年（例：1e6。変えると前の途中保存は使えません）',j.dtYears);if(dt===null)return;const imp=prompt('引き継ぐ途中保存のファイル（無ければ空のまま）',j.importPath||'');const r=await api('/api/job',{id,seed,targetYears:Number(t),dtYears:Number(dt),importPath:imp||undefined});if(r.error)alert(r.error);refresh()}
async function pick(){const r=await api('/api/pick-folder',{});if(r.path){$('out').value=r.path;edited=true}}
async function saveSettings(quiet){const ey=$('eraYears').value.split(/[,、\s]+/).map(Number).filter(x=>x>0);const mode=document.querySelector('input[name=mode]:checked')?.value||'parallel';
  const prof=document.querySelector('input[name=prof]:checked')?.value||'custom';
  await api('/api/settings',{outputDir:$('out').value.trim(),saveMinutes:Number($('saveMin').value)||10,cpuPercent:Math.min(100,Math.max(5,Number($('cpu').value)||100)),cores:Math.max(0,Number($('cores').value)||0),memoryMB:Math.max(512,Number($('mem').value)||2048),priority:$('prio').value,profile:prof,resumeOnLaunch:$('resume').checked,eraYears:ey,mode,concurrency:Math.max(1,Number($('conc').value)||1)});
  edited=false;if(!quiet){$('saved').textContent='保存しました';setTimeout(()=>$('saved').textContent='',2000)}refresh()}
async function openFolder(){await api('/api/open-folder',{})}
async function exitApp(){if(confirm('計算中の地球を保存して、計算エンジンを終了しますか？')){await api('/api/exit',{});document.body.innerHTML='<main><div class="card"><h2>終了しました</h2><p>もう一度始めるときは start-earth-pc.bat をダブルクリックしてください。</p></div></main>'}}
let dbxEditing=false;
async function dbxBegin(){const k=$('dbxKey')?$('dbxKey').value.trim():undefined;const r=await api('/api/dropbox/begin',{appKey:k});dbxEditing=false;if(r.error){alert(r.error);return}window.open(r.url,'_blank');refresh()}
async function dbxFinish(){const c=$('dbxCode').value.trim();if(!c)return;const r=await api('/api/dropbox/finish',{code:c});dbxEditing=false;if(r.error)alert(r.error);refresh()}
async function dbxToggle(v){await api('/api/settings',{dropboxUpload:v});refresh()}
async function dbxAll(){await api('/api/dropbox/upload-all',{});refresh()}
async function dbxOff(){if(confirm('Dropbox との接続を解除しますか？（Dropbox に送ったファイルは残ります）')){await api('/api/dropbox/disconnect',{});refresh()}}
document.addEventListener('input',e=>{if(e.target.closest('.card')&&!e.target.closest('#jobs'))edited=true;if(e.target.name==='prof'&&e.target.value!=='custom'&&S){const p=S.profiles[e.target.value];$('cpu').value=p.cpuPercent;$('cores').value=p.cores;$('prio').value=p.priority;$('conc').value=p.concurrency}else if(['cpu','cores','prio'].includes(e.target.id)){document.querySelector('input[name=prof][value=custom]').checked=true}});
// 新しい版の確認（GitHub Releases。このパソコンからは読むだけ）
let LATEST=null;fetch('https://api.github.com/repos/tetetepoke/earth-terrarium/releases/latest').then(r=>r.ok?r.json():null).then(j=>{if(j)LATEST={tag:j.tag_name,name:j.name,url:j.html_url};render()}).catch(()=>{});
refresh();setInterval(refresh,2000);
</script></body></html>`;
