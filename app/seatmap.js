/* 自動配位席位圖：把每位受獎人的「席位」配到會場實體座位（區－排－號），選梯次亮位、拖曳調整、逐梯列印。
 * 由 app.js 呼叫：SeatMap.init(opts) → SeatMap.update(data) → SeatMap.render()
 * 拉班人員畫面用唯讀模式＋setMarks（拉班範圍內要請出／已帶出／找不到）；後台用可編輯模式。
 * 座位：b＝區序號（後台區塊表的順序，也是入座順序）、r＝排（1＝靠舞台）、c＝號（1＝最左）。
 */
(function(){
const CW=36,CH=26,TOP=60,LEFT=30;
const CODE=/^([A-Z]+)-(\d+)-(\d+)$/;
const NS='http://www.w3.org/2000/svg';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const key=p=>p.b+':'+p.r+':'+p.c;
const same=(a,b)=>!!a&&!!b&&a.b===b.b&&a.r===b.r&&a.c===b.c;
const sorter=(a,b)=>a.b-b.b||a.r-b.r||a.c-b.c;

const DEFAULT_HALL={   // 2026 會員代表大會（暫排 1740 席）：前排 6 區 15×12，後排 15×8、15×8、15×6、15×6、15×8、15×8；中間走道 3 格地磚
  stage:'舞台',newRow:1,groups:'JK,LMN',
  blocks:[
    {name:'前1區',rows:12,cols:15,x:0,y:0,table:'長條桌x5'},
    {name:'前2區',rows:12,cols:15,x:18,y:0,table:'長條桌x5'},
    {name:'前3區',rows:12,cols:15,x:36,y:0,table:'長條桌x5'},
    {name:'前4區',rows:12,cols:15,x:55,y:0,table:'長條桌x5'},
    {name:'前5區',rows:12,cols:15,x:73,y:0,table:'長條桌x5'},
    {name:'前6區',rows:12,cols:15,x:91,y:0,table:'長條桌x5'},
    {name:'後1區',rows:8,cols:15,x:0,y:14,table:''},
    {name:'後2區',rows:8,cols:15,x:18,y:14,table:''},
    {name:'後3區',rows:6,cols:15,x:36,y:14,table:''},
    {name:'後4區',rows:6,cols:15,x:55,y:14,table:''},
    {name:'後5區',rows:8,cols:15,x:73,y:14,table:''},
    {name:'後6區',rows:8,cols:15,x:91,y:14,table:''}],
  reserved:[{b:2,row:1,from:1,to:15,label:'理監事'},{b:2,row:2,from:11,to:15,label:'理監事'},{b:3,row:1,from:1,to:15,label:'理監事'},{b:3,row:2,from:1,to:5,label:'理監事'}]
};

let O=null;          // init options
let H=null,B=[],RES=[];  // hall, blocks, reserved lookup
let seats=[],seatBy={},batches=[],base={},P={},occ={},stats={},lostMoves=0;
let sel='',editing=false,drag=null,query='',readonly=false,MARKS=null,scrollHit=false;
let zoom=1,userZoom=false,fitBatchNext=false;   // zoom：相對「整張圖剛好塞滿框寬」的倍數
const picked=new Set(),undoStack=[];
let el={};

/* ---------- 配位 ---------- */
function normHall(h){
  const d=JSON.parse(JSON.stringify(DEFAULT_HALL)),o=h&&typeof h==='object'?h:{};
  const hall={...d,...o};
  hall.blocks=(Array.isArray(o.blocks)&&o.blocks.length?o.blocks:d.blocks).map(b=>({name:String(b.name||'區'),rows:Math.max(1,Math.min(60,+b.rows||1)),cols:Math.max(1,Math.min(60,+b.cols||1)),x:Math.max(0,+b.x||0),y:Math.max(0,+b.y||0),table:String(b.table||'')}));
  hall.reserved=(Array.isArray(o.reserved)?o.reserved:d.reserved).map(v=>({b:+v.b||0,row:+v.row||1,from:+v.from||1,to:+v.to||+v.from||1,label:String(v.label||'保留')})).filter(v=>hall.blocks[v.b]);
  return hall;
}
function slotsOf(){
  const out=[];
  B.forEach((b,bi)=>{for(let r=1;r<=b.rows;r++)for(let c=1;c<=b.cols;c++)if(!RES[bi][r+'-'+c])out.push({b:bi,r,c})});
  return out;
}
function allocate(order,newRow){
  const sl=slotsOf(),pos={};let i=0,last=null;
  for(const [s,g] of order){
    if(newRow&&last!==null&&g!==last&&i>0&&i<sl.length){const p=sl[i-1];while(i<sl.length&&sl[i].b===p.b&&sl[i].r===p.r)i++}
    if(i>=sl.length)return null;
    pos[s]=sl[i++];last=g;
  }
  return pos;
}
function build(rows,labelOf){
  B=H.blocks;
  RES=B.map(()=>({}));H.reserved.forEach(v=>{for(let c=v.from;c<=v.to;c++)RES[v.b][v.row+'-'+c]=v.label||'保留'});
  const grp={};String(H.groups||'').split(/[,，\s]+/).filter(Boolean).forEach(g=>{const ls=g.toUpperCase().replace(/[^A-Z]/g,'').split('');ls.forEach(l=>grp[l]=ls[0])});
  const idx={};rows.forEach((r,i)=>{if(!(r.code in idx))idx[r.code]=i});
  const first={};rows.forEach((r,i)=>{if(!(r.seat in first))first[r.seat]=i});
  const uniq=Object.keys(first).sort((a,b)=>(idx[a]??first[a])-(idx[b]??first[b])||(first[a]-first[b]));
  const order=uniq.map(s=>{const L=(s.match(CODE)||[0,s[0]])[1];return [s,grp[L]||L]});
  const cap=slotsOf().length;
  let newRow=!!+H.newRow,pos=allocate(order,newRow);
  if(!pos&&newRow){newRow=false;pos=allocate(order,false)}
  stats={people:uniq.length,rows:rows.length,capacity:cap,newRow,fit:!!pos,batches:0};
  seats=[];seatBy={};base={};batches=[];
  if(!pos)return;
  uniq.forEach(s=>{const own=rows.find(r=>r.code===s)||rows[first[s]];const o={seat:s,name:own.name,unit:own.unit,awards:[]};seats.push(o);seatBy[s]=o;base[s]=pos[s]});
  rows.forEach(r=>seatBy[r.seat].awards.push(r.code));
  const bm=new Map();
  rows.forEach(r=>{const k=r.code.replace(/-\d+$/,'');if(!bm.has(k))bm.set(k,{key:k,label:labelOf(r.code),members:[]});bm.get(k).members.push({code:r.code,seat:r.seat,name:r.name,unit:r.unit,own:r.seat===r.code})});
  batches=[...bm.values()];
  batches.forEach(b=>b.away=b.members.filter(m=>!m.own).length);
  stats.batches=batches.length;
}
function applyMoves(mv){
  // 調整存的是「這個席位現在坐哪裡」的絕對位置。先把有調整的席位全部拿起來，再依序放到目標；
  // 目標上若坐著沒調整的人，他改坐空出來的位子（＝互換）。兩個調整搶同一個位子時，後面那筆略過。
  P={};for(const k in base)P[k]=base[k];
  lostMoves=0;
  const valid=p=>p&&B[p.b]&&p.r>=1&&p.r<=B[p.b].rows&&p.c>=1&&p.c<=B[p.b].cols&&!RES[p.b][p.r+'-'+p.c];
  const list=[];
  for(const s in (mv||{})){if(!P[s])continue;const t={b:+mv[s].b,r:+mv[s].r,c:+mv[s].c};if(valid(t))list.push([s,t]);else lostMoves++}
  occ={};for(const k in P)occ[key(P[k])]=k;
  list.forEach(([s])=>delete occ[key(P[s])]);
  const claimed={},pending=[];
  list.forEach(([s,t])=>{const k=key(t);if(claimed[k]){lostMoves++;pending.push(s);return}claimed[k]=s;const u=occ[k];if(u)pending.push(u);P[s]=t;occ[k]=s});
  const freed=list.map(([s])=>base[s]).filter(p=>!occ[key(p)]).sort(sorter);
  pending.forEach(s=>{const own=base[s];let t=!occ[key(own)]?own:freed.find(p=>!occ[key(p)]);if(!t){lostMoves++;return}P[s]=t;occ[key(t)]=s});
}
const moves=()=>{const o={};for(const k in P)if(!same(P[k],base[k]))o[k]={b:P[k].b,r:P[k].r,c:P[k].c};return o};

/* ---------- 幾何 ---------- */
const bx=b=>LEFT+b.x*CW;
const by=b=>TOP+b.y*CH+(b.y?40:0);
const rowY=(b,r)=>by(b)+CH+16+(r-1)*CH;
const center=p=>{const b=B[p.b];return {x:bx(b)+(p.c-.5)*CW,y:rowY(b,p.r)+CH/2}};
const W=()=>LEFT+Math.max(1,...B.map(b=>b.x+b.cols))*CW+30;
const HH=()=>Math.max(100,...B.map(b=>by(b)+(b.rows+1)*CH+30));
function slotAt(pt){
  for(let bi=0;bi<B.length;bi++){const b=B[bi],c=Math.floor((pt.x-bx(b))/CW)+1,r=Math.floor((pt.y-rowY(b,1))/CH)+1;
    if(c>=1&&c<=b.cols&&r>=1&&r<=b.rows&&!RES[bi][r+'-'+c])return {b:bi,r,c}}
  return null;
}
const locTxt=p=>p?`${B[p.b].name} ${p.r}排${p.c}號`:'—';
function summarize(list){
  const m=new Map();
  list.map(s=>P[s]).filter(Boolean).sort(sorter).forEach(p=>{const k=p.b+'-'+p.r;if(!m.has(k))m.set(k,{p,cs:[]});m.get(k).cs.push(p.c)});
  return [...m.values()].map(({p,cs})=>{const runs=[];let s=cs[0];cs.forEach((c,i)=>{if(cs[i+1]!==c+1){runs.push(s===c?''+s:s+'–'+c);s=cs[i+1]}});return `${B[p.b].name}${p.r}排${runs.join('、')}號`}).join('；');
}
const colorOf=code=>(O.colors()[String(code)[0]])||'#e5e5e5';

/* ---------- 畫圖 ---------- */
function mapSVG(batch,q,ed){
  const w=W(),mark={};
  if(batch)batch.members.forEach((m,i)=>{(mark[m.seat]??=[]).push({i:i+1,m})});
  let o=`<rect x="${LEFT}" y="6" width="${w-LEFT-30}" height="26" rx="4" fill="#37474f"/><text x="${w/2}" y="24" text-anchor="middle" fill="#fff" font-size="15" font-weight="700">▲ ${esc(H.stage||'舞台')}</text>`;
  B.forEach((b,bi)=>{
    const x0=bx(b),y0=by(b);
    o+=`<rect x="${x0}" y="${y0}" width="${b.cols*CW}" height="${CH-4}" rx="3" fill="${b.table?'#fff176':'none'}" stroke="${b.table?'#d32f2f':'#c9c4bc'}"/><text class="bt" data-blk="${bi}" x="${x0+b.cols*CW/2}" y="${y0+16}" text-anchor="middle" font-size="13" font-weight="700" fill="${b.table?'#111':'#6b645b'}">${esc(b.name)}${b.table?'　'+esc(b.table):''}</text>`;
    for(let c=1;c<=b.cols;c++)o+=`<text x="${x0+(c-.5)*CW}" y="${y0+CH+12}" text-anchor="middle" font-size="9" fill="#8a8378">${c}</text>`;
    for(let r=1;r<=b.rows;r++)o+=`<text class="rl" data-blk="${bi}" data-r="${r}" x="${x0-4}" y="${rowY(b,r)+CH/2+4}" text-anchor="end" font-size="${ed?12:9}" fill="#8a8378">${r}</text>`;
    for(let r=1;r<=b.rows;r++)for(let c=1;c<=b.cols;c++)if(!RES[bi][r+'-'+c])o+=`<rect x="${x0+(c-1)*CW+1.5}" y="${rowY(b,r)+1.5}" width="${CW-3}" height="${CH-3}" rx="3" fill="none" stroke="#d9d3ca" stroke-dasharray="3 2"/>`;
  });
  H.reserved.forEach(v=>{const b=B[v.b],x0=bx(b);o+=`<rect x="${x0+(v.from-1)*CW+1}" y="${rowY(b,v.row)+1}" width="${(v.to-v.from+1)*CW-2}" height="${CH-2}" rx="3" fill="#b0bec5"/><text x="${x0+(v.from-1+(v.to-v.from+1)/2)*CW}" y="${rowY(b,v.row)+CH/2+5}" text-anchor="middle" font-size="12" font-weight="700" fill="#263238">${esc(v.label)}</text>`});
  seats.forEach(s=>{
    const p=P[s.seat];if(!p)return;const b=B[p.b],x=bx(b)+(p.c-1)*CW+1,y=rowY(b,p.r)+1;
    const mk=mark[s.seat],hit=q&&(s.name.includes(q)||s.unit.includes(q)||s.awards.some(a=>a.includes(q.toUpperCase())));
    const mv=!same(p,base[s.seat])?`<circle cx="${x+CW-6}" cy="${y+4}" r="3.5" fill="#f59e0b" pointer-events="none"/>`:'';
    if(!batch&&MARKS){const m=MARKS[s.seat];
      if(!m&&!hit){o+=`<rect class="st" data-s="${esc(s.seat)}" x="${x}" y="${y}" width="${CW-2}" height="${CH-2}" rx="3" fill="#eeebe6"/>`;return}
      const f={want:'#ffb547',ok:'#7fd39b',miss:'#ff8a7f'}[m]||colorOf(s.seat);
      o+=`<rect class="st" data-s="${esc(s.seat)}" ${hit?'data-hit="1" ':''}x="${x-1}" y="${y-1}" width="${CW}" height="${CH}" rx="4" fill="${f}" stroke="${hit?'#1565c0':'#111'}" stroke-width="${hit?4:1.2}"/><text x="${x+CW/2-1}" y="${y+CH/2+3}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#111" pointer-events="none">${esc(s.seat)}</text>`;return}
    if(batch&&!mk&&!hit){o+=`<rect class="st" data-s="${esc(s.seat)}" x="${x}" y="${y}" width="${CW-2}" height="${CH-2}" rx="3" fill="#eeebe6"/>`+(ed?`<text x="${x+CW/2-1}" y="${y+CH/2+3}" text-anchor="middle" font-size="8.5" fill="#8a8378" pointer-events="none">${esc(s.seat)}</text>`:'')+mv;return}
    if(mk){const away=!mk[0].m.own;o+=`<rect class="st" data-s="${esc(s.seat)}" ${hit?'data-hit="1" ':''}x="${x-1}" y="${y-1}" width="${CW}" height="${CH}" rx="4" fill="${esc(colorOf(batch.key))}" stroke="${away?'#c62828':'#111'}" stroke-width="${away?3:1.5}"/><text x="${x+CW/2-1}" y="${y+CH/2+5}" text-anchor="middle" font-size="${mk.length>1?13:18}" font-weight="900" fill="#111" pointer-events="none">${mk.map(k=>k.i).join('/')}</text>`+mv;return}
    o+=`<rect class="st" data-s="${esc(s.seat)}" x="${x}" y="${y}" width="${CW-2}" height="${CH-2}" rx="3" fill="${esc(colorOf(s.seat))}" ${hit?'data-hit="1" stroke="#c62828" stroke-width="3"':''}/><text x="${x+CW/2-1}" y="${y+CH/2+3}" text-anchor="middle" font-size="8.5" fill="#222" pointer-events="none">${esc(s.seat)}</text>`+mv;
  });
  if(ed)picked.forEach(k=>{const p=P[k];if(!p)return;const b=B[p.b];o+=`<rect x="${bx(b)+(p.c-1)*CW-1}" y="${rowY(b,p.r)-1}" width="${CW}" height="${CH}" rx="4" fill="rgba(21,101,192,.18)" stroke="#1565c0" stroke-width="3" pointer-events="none"/>`});
  return o;
}

/* ---------- 介面 ---------- */
const TPL=`
<div class="smbar">
  <div class="row">
    <button class="btn sm" data-a="prev" aria-label="上一梯">◀</button>
    <select data-a="sel" aria-label="選擇梯次" style="max-width:min(100%,420px)"></select>
    <button class="btn sm" data-a="next" aria-label="下一梯">▶</button>
    <button class="btn sm" data-a="all">全場總覽</button>
    <button class="btn sm" data-a="edit">✋ 調整席位</button>
  </div>
  <div class="smedit" data-a="editbar" hidden>
    <div class="smmsg"><b>點</b>座位＝選取/取消，空白處<b>拖框</b>＝框選，點<b>排號</b>＝選整排、點<b>區名</b>＝選整區；拖曳選取的座位一起搬，放到有人的位子＝互換。<br>已選 <b class="smpick" data-a="npick">0</b> 席 · 已調整 <b data-a="nmoved">0</b> 席 · <span data-a="status"></span></div>
    <div class="row">
      <button class="btn sm" data-a="swap" disabled>⇄ 互換這兩位</button>
      <button class="btn sm" data-a="clear" disabled>取消選取</button>
      <button class="btn sm" data-a="undo" disabled>↶ 復原</button>
      <button class="btn sm" data-a="reset">全部還原</button>
      <button class="btn sm pri" data-a="save">儲存到試算表</button>
      <button class="btn sm" data-a="done">完成</button>
    </div>
  </div>
  <div class="smhead" data-a="head"></div>
</div>
<div class="smview" data-a="view">
  <div class="smfb"><button data-f="-1" aria-label="上一梯">◀</button><b data-a="fbl"></b><button data-f="1" aria-label="下一梯">▶</button></div>
  <div class="smjump" data-a="jump"></div>
  <div class="smwrap" data-a="wrap"><svg data-a="svg"></svg></div>
  <div class="smzoom" role="group" aria-label="縮放">
    <button data-z="in" aria-label="放大">＋</button><button data-z="out" aria-label="縮小">－</button>
    <button data-z="fit" aria-label="整張圖" title="整張圖">⤢</button><button data-z="full" aria-label="全螢幕" title="全螢幕">⛶</button>
    <span data-a="zl">100%</span>
  </div>
  <div class="smhint" data-a="hint">兩指開合或按 ＋－ 縮放・單指拖曳移動・點兩下放大</div>
</div>
<div class="smlegend" data-a="legend"></div>
<div class="smlist" data-a="list"></div>`;

function init(opts){
  O=opts;readonly=!!opts.readonly;
  O.root.innerHTML=TPL;
  O.root.querySelectorAll('[data-a]').forEach(e=>el[e.dataset.a]=e);
  const a=el;
  a.sel.onchange=()=>{sel=a.sel.value;fitBatchNext=!!sel&&narrow();render()};
  a.prev.onclick=()=>step(-1);a.next.onclick=()=>step(1);
  a.all.onclick=()=>{sel='';render()};
  bindZoom();
  a.edit.onclick=()=>setEdit(!editing);a.done.onclick=()=>setEdit(false);
  a.undo.onclick=undo;a.clear.onclick=()=>{picked.clear();render()};
  a.swap.onclick=()=>{const [x,y]=[...picked];commit({[x]:P[y],[y]:P[x]})};
  let arm=0;a.reset.onclick=()=>{
    if(!arm){arm=setTimeout(()=>{arm=0;a.reset.textContent='全部還原'},3000);a.reset.textContent='再按一次確定還原';return}
    clearTimeout(arm);arm=0;a.reset.textContent='全部還原';const m={};Object.keys(moves()).forEach(s=>m[s]=base[s]);commit(m)};
  a.save.onclick=()=>O.onSave&&O.onSave(moves());
  a.list.addEventListener('click',e=>{const r=e.target.closest('[data-s]');if(r){query=seatBy[r.dataset.s]?.name||'';render();a.wrap.scrollIntoView({block:'nearest'})}});
  bindPointer();
  document.addEventListener('keydown',e=>{
    if(O.root.offsetParent===null||/INPUT|SELECT|TEXTAREA/.test(e.target.tagName))return;
    if(editing&&(e.ctrlKey||e.metaKey)&&e.key==='z'){e.preventDefault();undo();return}
    if(editing&&e.key==='Escape'){picked.clear();render();return}
    if(e.key==='ArrowRight')step(1);if(e.key==='ArrowLeft')step(-1);
  });
}
function step(d){const ks=['',...batches.map(b=>b.key)];let i=ks.indexOf(sel)+d;i=Math.max(0,Math.min(ks.length-1,i));sel=ks[i];fitBatchNext=!!sel&&narrow();render()}
function setEdit(on){if(readonly)on=false;editing=on;if(!on)picked.clear();el.editbar.hidden=!on;el.edit.classList.toggle('pri',on);el.wrap.classList.toggle('editing',on);render()}
function setStatus(t){if(el.status)el.status.textContent=t}

// data: {rows:[{code,seat,unit,name}], labelOf(code), hall, moves, query}
function update(data){
  H=normHall(data.hall);
  build(data.rows,data.labelOf);
  applyMoves(data.moves||{});
  if(data.query!==undefined)query=data.query;
  if(sel&&!batches.some(b=>b.key===sel))sel='';
  if(!sel&&batches[0]&&data.firstBatch)sel=batches[0].key;
  for(const k of [...picked])if(!P[k])picked.delete(k);
  return info();
}
function setMoves(mv){applyMoves(mv||{});undoStack.length=0;render()}
function info(){return {...stats,moved:Object.keys(moves()).length,lost:lostMoves}}

function head(batch){
  if(!batch)return readonly&&MARKS?`<div class="smbig">全場</div><div class="smlbl">拉班範圍內要請出的人</div><div class="smsum">橘＝要請出、綠＝已帶出、紅＝找不到。選上方梯次看那一梯每個人坐哪裡；點座位看是誰。</div>`
    :`<div class="smbig">全場</div><div class="smlbl">依獎項顏色顯示每個席位</div><div class="smsum">點座位看是誰、拿哪些獎。選梯次即亮出該梯次的座位與上台順序${readonly?'':'；按「調整席位」可拖曳換位'}。</div>`;
  return `<div class="smbig">${esc(batch.key)}梯</div><div class="smlbl">${esc(batch.label)} · ${batch.members.length} 人${batch.away?` · <span class="smaway">${batch.away} 人坐他獎席位</span>`:''}</div><div class="smsum">座位：${esc(summarize(batch.members.map(m=>m.seat)))}</div>`;
}
function list(batch){
  if(!batch)return '';
  return batch.members.map((m,i)=>`<div class="smrow ${m.own?'':'away'}" data-s="${esc(m.seat)}"><div class="smn" style="background:${esc(colorOf(batch.key))}">${i+1}</div><div><div class="smnm">${esc(m.name||'（未填）')}</div><div class="smun">${esc(m.code)} · ${esc(m.unit)}</div></div><div class="smloc">${esc(locTxt(P[m.seat]))}<small>席位 ${esc(m.seat)}${m.own?'':' ・他獎席'}${same(P[m.seat],base[m.seat])?'':' ・已調整'}</small></div></div>`).join('');
}
function render(){
  if(!O||drag)return;
  const a=el,batch=batches.find(b=>b.key===sel);
  a.sel.innerHTML=`<option value="">全場總覽</option>`+batches.map(b=>`<option value="${esc(b.key)}">${esc(b.key)}梯　${esc(b.label).slice(0,24)}（${b.members.length}人）</option>`).join('');
  a.sel.value=sel;
  a.svg.setAttribute('viewBox',`0 0 ${W()} ${HH()}`);
  setW();
  {const b=batches.find(x=>x.key===sel);a.fbl.textContent=b?`${b.key}梯 ${b.label}（${b.members.length}人）`:'全場總覽'}
  a.jump.innerHTML=(batches.some(b=>b.key===sel)?'<button data-j="batch" class="on">本梯</button>':'')+'<button data-j="all">全場</button>'+B.map((b,i)=>`<button data-j="${i}">${esc(b.name)}</button>`).join('');
  a.svg.innerHTML=stats.fit?mapSVG(batch,query,editing):`<text x="20" y="40" font-size="16" fill="#a3261b">座位不足：需要 ${stats.people} 席，可用 ${stats.capacity} 席。請到後台增加區塊或排數。</text>`;
  a.head.innerHTML=head(batch);
  a.list.innerHTML=list(batch);
  const ls=[...new Set(seats.map(s=>s.seat[0]))].sort();
  a.legend.innerHTML=ls.map(l=>`<span><i style="background:${esc(colorOf(l))}"></i>${esc(l)}</span>`).join('')+`<span><i style="background:#fff;border:3px solid #c62828"></i>紅框＝坐在他獎席位</span><span><i style="background:#f59e0b;border-radius:50%"></i>已調整過的席位</span>`;
  a.edit.hidden=readonly;
  if(scrollHit){scrollHit=false;if(zoom<readZoom())setZoom(readZoom());const h=a.wrap.querySelector('[data-hit]');if(h)setTimeout(()=>centerOn(h),40)}
  else if(fitBatchNext){fitBatchNext=false;setTimeout(fitBatch,30)}
  a.npick.textContent=picked.size;a.nmoved.textContent=Object.keys(moves()).length;
  a.swap.disabled=picked.size!==2;a.clear.disabled=!picked.size;a.undo.disabled=!undoStack.length;
  if(!a.status.textContent)setStatus(O.statusText?O.statusText():'');
}

/* ---------- 搬移 ---------- */
function rebuildOcc(){occ={};for(const k in P)occ[key(P[k])]=k}
function planMove(group,delta){
  const tgt={},src=new Set(group.map(s=>key(P[s])));
  for(const s of group){const c=center(P[s]),t=slotAt({x:c.x+delta.x,y:c.y+delta.y});if(!t)return null;tgt[s]=t}
  const tk=new Set(Object.values(tgt).map(key));if(tk.size!==group.length)return null;
  const displaced=Object.values(tgt).filter(t=>!src.has(key(t))&&occ[key(t)]).sort(sorter).map(t=>occ[key(t)]);
  const freed=group.map(s=>P[s]).filter(p=>!tk.has(key(p))).sort(sorter);
  const mv={...tgt};displaced.forEach((s,i)=>mv[s]=freed[i]);
  return {moves:mv,displaced};
}
function commit(mv){
  const rec=[];for(const s in mv)if(!same(P[s],mv[s]))rec.push({s,p:P[s]});
  if(!rec.length)return;
  for(const s in mv)P[s]=mv[s];
  rebuildOcc();undoStack.push(rec);changed();render();
}
function undo(){const rec=undoStack.pop();if(!rec)return;rec.forEach(x=>P[x.s]=x.p);rebuildOcc();changed();render()}
function changed(){O.onChange&&O.onChange(moves())}
const mkEl=(t,at)=>{const e=document.createElementNS(NS,t);for(const k in at)e.setAttribute(k,at[k]);return e};
function bindPointer(){
  const svg=el.svg,wrap=el.wrap;
  const pt=e=>{const m=svg.getScreenCTM().inverse();return {x:e.clientX*m.a+e.clientY*m.c+m.e,y:e.clientX*m.b+e.clientY*m.d+m.f}};
  const where=f=>Object.keys(P).filter(k=>f(P[k]));
  const toggleMany=l=>{const all=l.every(k=>picked.has(k));l.forEach(k=>all?picked.delete(k):picked.add(k));render()};
  svg.addEventListener('pointerdown',e=>{
    if(!editing||e.button>0)return;
    const t=e.target;
    if(t.classList.contains('rl')){const bi=+t.dataset.blk,r=+t.dataset.r;toggleMany(where(p=>p.b===bi&&p.r===r));return}
    if(t.classList.contains('bt')){const bi=+t.dataset.blk;toggleMany(where(p=>p.b===bi));return}
    e.preventDefault();
    drag={id:e.pointerId,start:pt(e),seat:t.dataset?.s||null,add:e.shiftKey||e.ctrlKey||e.metaKey,mode:null};
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    const p=pt(e);
    if(!drag.mode){if(Math.hypot(p.x-drag.start.x,p.y-drag.start.y)<6)return;drag.seat?beginMove():beginBand()}
    if(drag.mode==='band'){
      const x=Math.min(p.x,drag.start.x),y=Math.min(p.y,drag.start.y),w=Math.abs(p.x-drag.start.x),h=Math.abs(p.y-drag.start.y);
      Object.entries({x,y,width:w,height:h}).forEach(([k,v])=>drag.layer.setAttribute(k,v));drag.box={x1:x,y1:y,x2:x+w,y2:y+h};
    }else{
      const raw={x:p.x-drag.start.x,y:p.y-drag.start.y};drag.cards.setAttribute('transform',`translate(${raw.x},${raw.y})`);
      const ac=center(drag.anchor),at=slotAt({x:ac.x+raw.x,y:ac.y+raw.y});drag.outl.innerHTML='';drag.plan=null;
      if(at){const tc=center(at),plan=planMove(drag.group,{x:tc.x-ac.x,y:tc.y-ac.y});
        if(plan){drag.plan=plan;drag.group.forEach(s=>{const t=plan.moves[s],b=B[t.b],who=occ[key(t)],sw=who&&!drag.group.includes(who);drag.outl.append(mkEl('rect',{x:bx(b)+(t.c-1)*CW,y:rowY(b,t.r),width:CW,height:CH,rx:4,fill:'none',stroke:sw?'#c62828':'#2e7d32','stroke-width':3}))});
          const n=plan.displaced.length;setStatus(`${drag.group.length} 席搬到 ${locTxt(plan.moves[drag.seat])} 起${n?`，與 ${n} 席互換`:''}`)}
        else setStatus('有座位會超出區域或落在保留座，放不下')}
      else setStatus('放開即取消');
    }
    const r=wrap.getBoundingClientRect(),ed=40;
    if(e.clientX>r.right-ed)wrap.scrollLeft+=12;else if(e.clientX<r.left+ed)wrap.scrollLeft-=12;
    if(e.clientY>r.bottom-ed)wrap.scrollTop+=12;else if(e.clientY<r.top+ed)wrap.scrollTop-=12;
  });
  function beginMove(){
    const group=picked.has(drag.seat)?[...picked]:[drag.seat];
    const layer=mkEl('g',{'pointer-events':'none'}),outl=mkEl('g',{}),cards=mkEl('g',{});
    group.forEach(s=>{const c=center(P[s]),g=mkEl('g',{transform:`translate(${c.x},${c.y})`});g.innerHTML=`<rect x="${-CW/2}" y="${-CH/2}" width="${CW-2}" height="${CH-2}" rx="4" fill="${esc(colorOf(s))}" stroke="#1565c0" stroke-width="2" opacity=".92"/><text y="3" text-anchor="middle" font-size="8.5" font-weight="700" fill="#111">${esc(s)}</text>`;cards.append(g)});
    if(group.length>1){const c=center(P[drag.seat]),g=mkEl('g',{transform:`translate(${c.x+CW/2},${c.y-CH/2})`});g.innerHTML=`<circle r="11" fill="#1565c0"/><text y="4" text-anchor="middle" font-size="11" font-weight="900" fill="#fff">${group.length}</text>`;cards.append(g)}
    layer.append(outl,cards);svg.append(layer);
    Object.assign(drag,{mode:'move',group,layer,outl,cards,anchor:P[drag.seat],plan:null});svg.classList.add('drag');
  }
  function beginBand(){const r=mkEl('rect',{fill:'rgba(21,101,192,.12)',stroke:'#1565c0','stroke-dasharray':'5 3','pointer-events':'none'});svg.append(r);Object.assign(drag,{mode:'band',layer:r})}
  function end(e,cancel){
    if(!drag||e.pointerId!==drag.id)return;
    const d=drag;drag=null;d.layer?.remove();svg.classList.remove('drag');setStatus(O.statusText?O.statusText():'');
    if(cancel)return render();
    if(!d.mode){if(d.seat){picked.has(d.seat)?picked.delete(d.seat):picked.add(d.seat)}else if(!d.add)picked.clear();return render()}
    if(d.mode==='band'&&d.box){const inBox=where(p=>{const c=center(p);return c.x>=d.box.x1&&c.x<=d.box.x2&&c.y>=d.box.y1&&c.y<=d.box.y2});if(!d.add)picked.clear();inBox.forEach(k=>picked.add(k));return render()}
    if(d.mode==='move'&&d.plan)return commit(d.plan.moves);
    render();
  }
  svg.addEventListener('pointerup',e=>end(e,false));
  svg.addEventListener('pointercancel',e=>end(e,true));
  svg.addEventListener('click',e=>{if(editing||panMoved)return;const s=seatBy[e.target.dataset?.s];if(!s)return;if(O.onSeat)return O.onSeat(s.seat);query=query===s.name?'':s.name;render()});
  svg.addEventListener('mousemove',e=>{
    const tip=O.tip;if(!tip)return;if(drag){tip.hidden=true;return}
    const s=seatBy[e.target.dataset?.s];if(!s){tip.hidden=true;return}
    tip.innerHTML=`<b>${esc(s.name)}</b>　${esc(locTxt(P[s.seat]))}<br>${esc(s.unit)}<br>席位 ${esc(s.seat)}｜${esc(s.awards.join('、'))}`;
    tip.hidden=false;tip.style.left=Math.min(e.clientX+12,innerWidth-290)+'px';tip.style.top=(e.clientY+14)+'px';
  });
  svg.addEventListener('mouseleave',()=>{if(O.tip)O.tip.hidden=true});
}

/* ---------- 縮放與移動（像地圖 App） ----------
 * 用原生捲動框＋改變圖的寬度：手機單指拖曳是瀏覽器原生的慣性捲動，最順；兩指開合、Ctrl＋滾輪、點兩下、＋－ 則以手指／游標為中心縮放。
 * 手機與平板預設放大到「一個座位約 40px」，字看得清楚；選梯次時自動對準這一梯的人。 */
let panMoved=false;
const narrow=()=>(el.wrap&&el.wrap.clientWidth||innerWidth)<900;
const fitW=()=>Math.max(200,el.wrap?el.wrap.clientWidth-2:800);   // .smwrap 設 scrollbar-gutter:stable，捲軸位置永遠保留，這個寬度不會因捲軸出現而變
const zoomFor=cellPx=>cellPx*W()/(CW*fitW());          // 讓一個座位寬 cellPx 像素需要的倍數
const readZoom=()=>Math.max(1,zoomFor(narrow()?40:30));
const maxZoom=()=>Math.max(2,zoomFor(96));
function setW(){
  if(!el.svg||!el.wrap)return;
  if(!userZoom&&narrow())zoom=readZoom();
  zoom=Math.max(1,Math.min(maxZoom(),zoom));
  el.svg.style.width=Math.round(fitW()*zoom)+'px';
  if(el.zl)el.zl.textContent=Math.round(zoom*100)+'%';
}
function setZoom(z,fx,fy){   // fx,fy：以框內這一點為中心
  const w=el.wrap;if(!w)return;
  const ow=el.svg.clientWidth||1,oh=el.svg.clientHeight||1;
  if(fx==null){fx=w.clientWidth/2;fy=w.clientHeight/2}
  const px=(w.scrollLeft+fx)/ow,py=(w.scrollTop+fy)/oh;
  zoom=z;userZoom=true;setW();
  w.scrollLeft=px*el.svg.clientWidth-fx;w.scrollTop=py*el.svg.clientHeight-fy;
}
function zoomToBox(x0,y0,x1,y1,pad){   // 單位：圖的座標
  const w=el.wrap;if(!w)return;pad=pad??CW;
  const bw=x1-x0+pad*2,bh=y1-y0+pad*2,vw=w.clientWidth,vh=w.clientHeight||vw*.6;
  const s=Math.min(vw/bw,vh/bh);   // 每個圖單位幾 px
  zoom=Math.max(1,Math.min(maxZoom(),s*W()/fitW()));userZoom=true;setW();
  const k=el.svg.clientWidth/W();
  w.scrollLeft=((x0+x1)/2)*k-vw/2;w.scrollTop=((y0+y1)/2)*k-vh/2;
}
function minCell(px){   // 縮太小字會看不到：至少放大到一個座位 px 像素，中心不變
  const z=zoomFor(px);if(zoom>=z)return;const w=el.wrap;setZoom(z,w.clientWidth/2,w.clientHeight/2)}
function centerOn(node){const w=el.wrap,r=node.getBoundingClientRect(),wr=w.getBoundingClientRect();w.scrollLeft+=r.left+r.width/2-(wr.left+wr.width/2);w.scrollTop+=r.top+r.height/2-(wr.top+wr.height/2)}
function fitBatch(){
  const b=batches.find(x=>x.key===sel);if(!b)return;
  const ps=b.members.map(m=>P[m.seat]).filter(Boolean);if(!ps.length)return;
  const xs=ps.map(p=>bx(B[p.b])+(p.c-1)*CW),ys=ps.map(p=>rowY(B[p.b],p.r));
  zoomToBox(Math.min(...xs),Math.min(...ys),Math.max(...xs)+CW,Math.max(...ys)+CH,CW*1.5);
  minCell(narrow()?22:14);
}
function fitMarks(){   // 手機打開席位圖：對準拉班範圍內要請出的人
  const ks=Object.keys(MARKS||{}).filter(k=>P[k]);if(!ks.length)return;
  const xs=ks.map(k=>bx(B[P[k].b])+(P[k].c-1)*CW),ys=ks.map(k=>rowY(B[P[k].b],P[k].r));
  zoomToBox(Math.min(...xs),Math.min(...ys),Math.max(...xs)+CW,Math.max(...ys)+CH,CW*1.5);
  minCell(32);
}
function bindZoom(){
  const w=el.wrap,view=el.view;
  view.querySelector('.smzoom').addEventListener('click',e=>{
    const z=e.target.dataset.z;if(!z)return;
    if(z==='in')setZoom(zoom*1.5);else if(z==='out')setZoom(zoom/1.5);
    else if(z==='fit'){zoom=1;userZoom=true;setW();w.scrollLeft=0;w.scrollTop=0}
    else if(z==='full'){const on=view.classList.toggle('full');document.body.classList.toggle('smfull',on);e.target.textContent=on?'✕':'⛶';e.target.setAttribute('aria-label',on?'結束全螢幕':'全螢幕');setTimeout(()=>{setW();if(sel)fitBatch()},30)}
  });
  view.querySelector('.smfb').addEventListener('click',e=>{const f=e.target.dataset.f;if(f)step(+f)});
  el.jump.addEventListener('click',e=>{
    const j=e.target.dataset.j;if(j==null)return;
    if(j==='batch')return fitBatch();
    if(j==='all'){zoom=1;userZoom=true;setW();w.scrollLeft=0;w.scrollTop=0;return}
    const b=B[+j];if(b){zoomToBox(bx(b),by(b),bx(b)+b.cols*CW,rowY(b,b.rows)+CH,CW*.8);if(narrow())minCell(26)}
  });
  // Ctrl／⌘＋滾輪、觸控板開合：以游標為中心縮放（一般滾輪照常捲動，不卡住整頁）
  w.addEventListener('wheel',e=>{if(!(e.ctrlKey||e.metaKey))return;e.preventDefault();const r=w.getBoundingClientRect();setZoom(zoom*Math.exp(-e.deltaY*0.0025),e.clientX-r.left,e.clientY-r.top)},{passive:false});
  // 兩指開合
  let pinch=null,lastTap=0,tapPt=null;
  const mid=(t,r)=>({x:(t[0].clientX+t[1].clientX)/2-r.left,y:(t[0].clientY+t[1].clientY)/2-r.top}),dist=t=>Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY);
  w.addEventListener('touchstart',e=>{
    if(e.touches.length===2){
      if(drag){const d=drag;drag=null;d.layer?.remove();el.svg.classList.remove('drag');render()}   // 第二指放下：取消拖曳座位，改成縮放
      const r=w.getBoundingClientRect();pinch={d:dist(e.touches),z:zoom,m:mid(e.touches,r)};e.preventDefault();
    }
  },{passive:false});
  w.addEventListener('touchmove',e=>{
    if(!pinch||e.touches.length!==2)return;e.preventDefault();
    const r=w.getBoundingClientRect(),m=mid(e.touches,r);
    setZoom(pinch.z*dist(e.touches)/pinch.d,m.x,m.y);
    w.scrollLeft-=m.x-pinch.m.x;w.scrollTop-=m.y-pinch.m.y;pinch.m=m;   // 開合時兩指一起移動＝平移
  },{passive:false});
  w.addEventListener('touchend',e=>{
    if(pinch&&e.touches.length<2){pinch=null;return}
    if(e.touches.length||e.changedTouches.length!==1||editing)return;
    const t=e.changedTouches[0],now=Date.now();
    if(now-lastTap<300&&tapPt&&Math.hypot(t.clientX-tapPt.x,t.clientY-tapPt.y)<30){const r=w.getBoundingClientRect();setZoom(zoom*1.8,t.clientX-r.left,t.clientY-r.top);lastTap=0;e.preventDefault();return}
    lastTap=now;tapPt={x:t.clientX,y:t.clientY};
  });
  // 電腦：點兩下放大、按住拖曳移動
  el.svg.addEventListener('dblclick',e=>{if(editing)return;const r=w.getBoundingClientRect();setZoom(zoom*1.8,e.clientX-r.left,e.clientY-r.top)});
  let pan=null;
  w.addEventListener('pointerdown',e=>{if(editing||e.pointerType!=='mouse'||e.button!==0)return;pan={x:e.clientX,y:e.clientY,l:w.scrollLeft,t:w.scrollTop};panMoved=false});
  addEventListener('pointermove',e=>{if(!pan)return;const dx=e.clientX-pan.x,dy=e.clientY-pan.y;if(!panMoved&&Math.hypot(dx,dy)<5)return;panMoved=true;w.classList.add('panning');w.scrollLeft=pan.l-dx;w.scrollTop=pan.t-dy});
  addEventListener('pointerup',()=>{if(!pan)return;pan=null;w.classList.remove('panning');setTimeout(()=>{panMoved=false},0)});
  // 只在框本身變寬窄時重算（offsetWidth 不受捲軸出現／消失影響）；用 clientWidth 會因 Windows 捲軸 17px 進入「出現→縮→消失→放」循環而閃爍
  if(window.ResizeObserver){let lw=0;new ResizeObserver(()=>{const ow=w.offsetWidth;if(ow&&Math.abs(ow-lw)>4){lw=ow;setW()}}).observe(w)}
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&view.classList.contains('full'))view.querySelector('[data-z="full"]').click()});
}

/* ---------- 列印與匯出 ---------- */
function printHTML(title,which){
  const keys=which==='one'&&sel?[sel]:batches.map(b=>b.key),w=W(),h=HH();
  const pages=keys.map(k=>{
    const b=batches.find(x=>x.key===k);
    const rows=b.members.map((m,i)=>`<tr><td><b>${i+1}</b></td><td>${esc(m.code)}</td><td>${esc(m.name)}</td><td>${esc(m.unit)}</td><td><b>${esc(locTxt(P[m.seat]))}</b>${m.own?'':' ★'}</td></tr>`);
    const half=Math.ceil(rows.length/2),th='<tr><th>序</th><th>編號</th><th>姓名</th><th>單位</th><th>座位</th></tr>';
    return `<section class="pg"><h2>${esc(b.key)}梯　${esc(b.label)}（${b.members.length}人）</h2><div class="s">座位：${esc(summarize(b.members.map(m=>m.seat)))}　★＝坐他獎席位</div><svg viewBox="0 0 ${w} ${h}">${mapSVG(b,'',false)}</svg><div class="cols"><table>${th}${rows.slice(0,half).join('')}</table><table>${th}${rows.slice(half).join('')}</table></div></section>`;
  }).join('');
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(title)} 席位圖列印檔</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;700;900&display=swap" rel="stylesheet">
<style>@page{size:A4 landscape;margin:8mm}body{margin:0;font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif;background:#888;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.pg{background:#fff;width:281mm;min-height:194mm;margin:6mm auto;padding:4mm;box-sizing:border-box;break-after:page}
h2{margin:0 0 2px;font-size:20px}.s{font-size:11px;margin-bottom:4px}svg{width:100%;height:auto;max-height:118mm}svg text{font-family:inherit}
table{width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #999;padding:1px 4px;text-align:left}.cols{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.tool{position:sticky;top:0;background:#1d1a16;color:#fff;padding:10px 16px;font-size:15px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}.tool button{font:inherit;font-weight:700;background:#f59a3c;border:0;border-radius:6px;padding:8px 16px;cursor:pointer}
@media print{body{background:#fff}.tool{display:none}.pg{margin:0;width:auto;min-height:0;padding:0}}</style></head><body>
<div class="tool"><button onclick="print()">列印／存成 PDF</button><span>共 ${keys.length} 個梯次，一梯一頁（A4 橫向）。列印時勾選「背景圖形」。</span></div>${pages}</body></html>`;
}
function csv(){
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const L=[['梯次','獎項','上台序','受獎編號','受獎人','名稱/單位','席位','區','排','號','坐他獎席位','已調整'].join(',')];
  batches.forEach(b=>b.members.forEach((m,i)=>{const p=P[m.seat];L.push([b.key,b.label,i+1,m.code,m.name,m.unit,m.seat,B[p.b].name,p.r,p.c,m.own?'':'是',same(p,base[m.seat])?'':'是'].map(q).join(','))}));
  return '﻿'+L.join('\r\n');
}

window.SeatMap={exportData:()=>({fit:stats.fit,stats:{...stats},hall:H,blocks:B,reserved:H?H.reserved:[],
    seats:seats.map(x=>({seat:x.seat,name:x.name,unit:x.unit,awards:x.awards,p:P[x.seat],moved:!same(P[x.seat],base[x.seat])})),
    batches:batches.map(b=>({key:b.key,label:b.label,summary:summarize(b.members.map(m=>m.seat)),members:b.members.map(m=>({...m,p:P[m.seat]}))}))}),
  init,update,render,setMoves,info,moves,printHTML,csv,setStatus,DEFAULT_HALL,normHall,hasSel:()=>!!sel,
  setQuery:(q,scroll)=>{if(q!==query||scroll){query=q;scrollHit=!!scroll&&!!q;render()}},
  setMarks:m=>{const first=!MARKS;MARKS=m;render();if(first&&m&&!sel&&!userZoom&&narrow())setTimeout(fitMarks,30)},setReadonly:on=>{readonly=!!on;if(readonly&&editing)setEdit(false);else render()},
  select:k=>{sel=batches.some(b=>b.key===k)?k:'';render()},isEditing:()=>editing||!!drag,
  loc:s=>stats.fit&&P[s]?locTxt(P[s]):'',selLabel:()=>{const b=batches.find(x=>x.key===sel);return b?b.key+'梯':''}};
})();
