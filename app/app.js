/* 拉班夥伴 — 前端
 * 同步：每 3 秒向 Google 試算表後端拉一次更新；按鈕先存在手機（離線佇列），連線後補傳。
 * 離線：資料、席位圖、佇列都存在手機；service worker 讓沒網路也能開啟。 */
{
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MODE = document.body.dataset.mode === 'admin' ? 'admin' : 'staff';   // admin.html＝後台；index.html＝拉班人員
const LK = k => (MODE === 'admin' && k !== 'lb-demo' ? k.replace(/^lb-/, 'lba-') : k);
const load = k => { try { return JSON.parse(localStorage.getItem(LK(k))); } catch (e) { return null; } };
const save = (k, v) => { try { localStorage.setItem(LK(k), JSON.stringify(v)); return true; } catch (e) { return false; } };
const isAdmin = () => MODE === 'admin' && cfg.role === 'admin';
const norm = s => String(s || '').replace(/臺/g, '台').replace(/[\s　・·\-－]/g, '').toLowerCase();
const hhmm = t => { const d = new Date(t); return isNaN(d) ? '' : String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const M = window.LBModel;

/* ---------- 設定與狀態 ---------- */
const qs = new URLSearchParams(location.search);
let cfg = load('lb-cfg') || {};
if (qs.get('api')) { cfg.api = qs.get('api'); save('lb-cfg', cfg); history.replaceState(null, '', location.pathname + location.hash); }
let boot = null, D = null, A = {}, P = {}, B = {}, BY = {}, PAIR = {}, SEATP = {}, GSEATS = {};
let serverOps = load('lb-ops') || [], ver = load('lb-ver') || 0, queue = load('lb-queue') || [];
let saveSeq = 0, savingAdmin = 0, resetMsg = '';
const showRs = () => { const m = $('#rsmsg'); if (m) m.textContent = resetMsg; };
let st = {}, online = true, lastSync = 0, mapImg = load('lb-map'), dirtyAdmin = false;
let demoSheets = null;

/* ---------- 後端呼叫 ---------- */
async function call(p, post) {
  if (cfg.api === 'demo') {
    const h = LBFake.createBackend(demoSheets, { saved: load('lb-demo'), onChange: d => { if (!save('lb-demo', d)) { d.map = null; save('lb-demo', d); } } });
    return JSON.parse(JSON.stringify(h(p)));
  }
  let r;
  if (post) r = await fetch(cfg.api, { method: 'POST', body: JSON.stringify(p) });   // text/plain：免 CORS 預檢
  else r = await fetch(cfg.api + (cfg.api.includes('?') ? '&' : '?') + new URLSearchParams(p), { cache: 'no-store' });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
}
async function ensureDemo() {
  if (demoSheets) return true;
  try { const r = await fetch('demo-sheets.json'); if (!r.ok) return false; demoSheets = await r.json(); return true; } catch (e) { return false; }
}

/* ---------- 資料整理 ---------- */
function applyBoot(b) {
  boot = b;
  D = M.build(b.sheets);
  A = {}; P = {}; B = {}; BY = {}; PAIR = {}; SEATP = {}; GSEATS = {};
  D.awards.forEach(a => { A[a.code] = a; (BY[a.batch] = BY[a.batch] || []).push(a); });
  D.people.forEach(p => { P[p.id] = p; SEATP[p.seat] = p; const g = M.batchOf(p.seat); (GSEATS[g] = GSEATS[g] || []).push(p.seat); });
  Object.values(GSEATS).forEach(l => l.sort((x, y) => M.seatNo(x) - M.seatNo(y)));
  D.batches.forEach(x => (B[x.id] = x));
  D.pairs.forEach(([x, y]) => { PAIR[x] = y; PAIR[y] = x; });
}
function applyState(r) {
  // 受獎資料改版（後台按了「重新讀取試算表」）→ 背景重抓整份資料
  if (r.dv !== undefined && (boot.dv === undefined ? r.dv > 0 : r.dv !== boot.dv)) setTimeout(reloadData, 50);
  ['sv', 'settings', 'staff', 'zones', 'points', 'grid'].forEach(k => { if (r[k] !== undefined) boot[k] = r[k]; });
  if (r.dv !== undefined && boot.dv === undefined) boot.dv = r.dv;
  saveBoot();
}
let reloading = false;
async function reloadData(quiet) {
  if (reloading) return; reloading = true;
  try {
    const r = await call({ a: 'boot', k: cfg.key });
    if (!r.ok) throw new Error(r.err);
    serverOps = r.ops || []; ver = r.ver || 0; delete r.ops;
    r.role = r.role || cfg.role; applyBoot(r); saveBoot(); save('lb-ops', serverOps); save('lb-ver', ver);
    rebuildStatus(); render(); if (!quiet) toast(`拉班資料已更新（${D.batches.length} 梯、${D.awards.length} 人次）`);
  } catch (e) { /* 下次同步再試 */ } finally { reloading = false; }
}
function saveBoot() { if (!save('lb-boot', boot)) { /* 太大存不下時至少保留設定 */ } }
function rebuildStatus() {
  st = {};
  const put = o => { if (o.s) st[o.code] = { s: o.s, by: o.by, t: o.t }; else delete st[o.code]; };
  serverOps.forEach(put);
  const sent = new Set(serverOps.map(o => o.id));
  queue = queue.filter(o => !sent.has(o.id));
  queue.forEach(put);
}
const S = () => boot.settings || {};
const curIdx = () => { const i = D.batches.findIndex(b => b.id === S().current); return i < 0 ? 0 : i; };
const windowBatches = () => D.batches.slice(curIdx(), curIdx() + 1 + Number(S().ahead ?? 3));
const sameScreen = () => S().split === '同一畫面';
const me = () => (sameScreen() ? null : (boot.staff || []).find(s => s.name === cfg.me));
const groupsOfZones = names => new Set((boot.zones || []).filter(z => names.includes(z.name)).flatMap(z => z.groups));
const isDone = a => st[a.code]?.s === 'out' || a.absent;
const doneCount = id => BY[id].filter(isDone).length;
const seatGroups = () => Object.keys(GSEATS).sort((a, b) => M.cmpCode(a + '-0', b + '-0'));

/* ---------- 同步 ---------- */
function setNet() {
  const n = $('#net'); if (!n) return;
  const q = queue.length;
  n.className = 'net' + (online ? '' : ' off');
  n.textContent = cfg.api === 'demo' ? '示範模式' : online ? (q ? `上傳中 ${q}` : '已同步') : (q ? `離線・${q} 筆待傳` : '離線');
}
async function flush() {
  if (!queue.length) return;
  const ops = queue.slice(0, 50);
  const r = await call({ a: 'mark', k: cfg.key, ops }, true);
  if (!r.ok) throw new Error(r.err);
}
let timer, fails = 0;
async function sync() {
  clearTimeout(timer);
  try {
    // 有待傳的按鈕：和同步合成一次請求（30 人同時用時，請求數少一半）
    const ops = queue.slice(0, 50);
    const r = ops.length ? await call({ a: 'poll', k: cfg.key, v: ver, sv: boot.sv || 0, ops }, true) : await call({ a: 'poll', k: cfg.key, v: ver, sv: boot.sv || 0 });
    if (ops.length && r.ok && !r.marked) await flush();   // 舊版後端不認得合併請求，改用舊方式送
    if (!r.ok) { if (r.err === 'bad_code') return logout('活動碼已更換，請重新輸入'); throw new Error(r.err); }
    online = true; lastSync = Date.now();
    let changed = false;
    if (r.reset) { serverOps = []; changed = true; }
    if (r.ops && r.ops.length) { serverOps = serverOps.concat(r.ops); changed = true; }
    ver = r.ver;
    if (r.settings && !savingAdmin) { const oldMap = S().mapFile; applyState(r); changed = true; if (S().mapFile && S().mapFile !== oldMap) fetchMap(); }
    save('lb-ops', serverOps); save('lb-ver', ver);
    rebuildStatus(); save('lb-queue', queue);
    if (changed) refresh();
    fails = 0;
  } catch (e) { online = false; fails++; }
  setNet();
  // 每台手機錯開一點時間；連不上或後端忙碌時逐步放慢（5→10→20→30 秒），不會一起狂打後端
  const wait = !online ? Math.min(30000, 5000 * 2 ** Math.min(3, fails - 1)) : document.hidden ? 15000 : 3500;
  timer = setTimeout(sync, wait + Math.random() * 1500);
}
addEventListener('online', () => sync());
addEventListener('offline', () => { online = false; setNet(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

function mark(code, s) {
  const cur = st[code]?.s || '';
  const next = cur === s ? '' : s;
  queue.push({ id: uid(), code, s: next, by: cfg.me || '未具名', t: new Date().toISOString() });
  save('lb-queue', queue); rebuildStatus(); refresh(); setNet();
  if (navigator.vibrate) try { navigator.vibrate(15); } catch (e) {}
  clearTimeout(timer); timer = setTimeout(sync, 150);
}
async function fetchMap() {
  try {
    const r = await call({ a: 'map', k: cfg.key });
    if (r.ok) { mapImg = { file: r.file, src: `data:${r.mime};base64,${r.b64}` }; save('lb-map', mapImg); refresh(); }
  } catch (e) {}
}

/* ---------- 路由與外框 ---------- */
const route = () => { const h = decodeURIComponent(location.hash.slice(1)); const [v, arg] = h.split('/'); return { v: v || (MODE === 'admin' ? 'admin' : 'mine'), arg }; };
addEventListener('hashchange', () => { $('#q').value = ''; render(); scrollTo(0, 0); });
function refresh() { const v = route().v; if ((dirtyAdmin && v === 'admin') || v === 'scan' || v === 'qr') return renderStage();
  if (smHost && smHost.isConnected && !$('#q').value.trim()) {   // 席位圖畫面：只更新標示，不重畫（保留捲動位置與拖曳中的狀態）
    if (v === 'seat') { renderStage(); seatStats(); return; }
    if (v === 'map' && isAuto()) { renderStage(); ensureAuto(); SeatMap.setMarks(autoMarks(mapTargets())); return; }
  } const y = scrollY; render(); scrollTo(0, y); }

function renderStage() {
  const w = windowBatches(), cur = D.batches[curIdx()];
  const next = w.slice(1);
  $('#stage').innerHTML = `<span>台上 <b>${esc(cur ? cur.id : '—')}</b></span>` +
    `<span>拉班範圍 <b>${next.length ? esc(next[0].id) + (next.length > 1 ? '～' + esc(next[next.length - 1].id) : '') : '—'}</b></span>` +
    `<span class="muted">${cfg.me ? '我：' + esc(cfg.me) : ''}</span>`;
  const v = route().v;
  const tabs = isAdmin()
    ? [['admin', '後台'], ['seat', '自動配位'], ['scan', '掃描'], ['all', '全部梯次'], ['map', '席位圖'], ['miss', '找不到'], ['qr', '識別證 QR'], ['issues', '資料核對']]
    : [['mine', '我的任務'], ['scan', '掃描'], ['all', '全部梯次'], ['map', '席位圖'], ['miss', '找不到']];
  $('#tabs').innerHTML = tabs.map(([k, t]) => `<a href="#${k}" class="${v === k ? 'on' : ''}">${t}</a>`).join('');
  setNet();
}
function render() {
  if (!D) return;
  $('#hdr').hidden = false;
  renderStage();
  const q = $('#q').value.trim();
  if (q) return renderSearch(q);
  const { v, arg } = route();
  if (v === 'b') return renderBatch(arg);
  if (v === 'all') return renderAll();
  document.body.classList.toggle('wide', v === 'seat' && isAdmin());
  if (v === 'map') return renderMap(arg);
  if (v === 'seat' && isAdmin()) return renderSeatAdmin();
  if (v !== 'scan') stopCam();
  if (v === 'scan') return renderScan();
  if (v === 'qr' && isAdmin()) return renderQR();
  if (v === 'miss') return renderMiss();
  if (v === 'issues' && isAdmin()) return renderIssues();
  if (v === 'admin' && isAdmin()) return renderAdmin();
  if (MODE === 'admin') return renderAdmin();
  return renderMine();
}

/* ---------- 共用元件 ---------- */
function batchRow(b) {
  const i = D.batches.indexOf(b), ci = curIdx(), ah = Number(S().ahead ?? 3);
  const d = doneCount(b.id), miss = BY[b.id].filter(a => st[a.code]?.s === 'miss').length;
  const tag = i === ci ? '<span class="tag now">台上</span>' : i > ci && i <= ci + ah ? '<span class="tag next">要拉班</span>' : d === b.count ? '<span class="tag done">完成</span>' : i < ci ? '<span class="tag">已過</span>' : '<span></span>';
  return `<a class="bi" href="#b/${esc(b.id)}"><span class="bid">${esc(b.id)}</span><span>${esc(b.title)}</span>${tag}
  <span class="bmeta"><span class="bar"><i style="width:${Math.round(d / b.count * 100)}%"></i></span><span class="muted">${d}/${b.count}</span>${miss ? `<span class="tag abs">找不到 ${miss}</span>` : ''}${b.absent ? `<span class="tag">${b.absent} 不出席</span>` : ''}</span></a>`;
}
function card(a) {
  const s = st[a.code], p = P[a.pid];
  const others = p.codes.filter(c => c !== a.code);
  const pr = PAIR[a.code] ? A[PAIR[a.code]] : null;
  const seatBox = a.fromSeat
    ? `<div class="seat" data-seat="${esc(a.seat)}"><small>到席位請出</small><b>${esc(a.seat)}</b>${locOf(a.seat) ? `<small class="loc">${esc(locOf(a.seat))}</small>` : ''}</div>`
    : `<div class="seat onstage" data-p="${esc(a.pid)}"><small>領完 ${esc(a.prevCode || '前一個獎')}</small><b>在授獎區</b><small>不用回座位找</small></div>`;
  return `<div class="card ${s ? s.s : ''} ${a.absent ? 'absent' : ''}" data-c="${esc(a.code)}">
  <span class="no">${esc(a.code)}</span>
  <div><div class="nm" data-p="${esc(a.pid)}">${esc(a.name || '（姓名待補）')}</div><div class="un">${esc(a.unit)}${a.role ? '・' + esc(a.role) : ''}</div></div>
  ${seatBox}
  <div class="info">
    ${a.absent ? `<span class="warn">⚠ ${esc(a.absentText)}</span>` : ''}
    ${a.items ? `<span>🎁 ${esc(a.items)}</span>` : ''}
    ${a.note ? `<span class="muted">${esc(a.noteLabel ? a.noteLabel + '：' : '')}${esc(a.note)}</span>` : ''}
    ${pr ? `<span>交接：<button class="chip" data-p="${esc(pr.pid)}">${esc(pr.code)} ${esc(pr.name)}</button></span>` : ''}
    ${others.length ? '<span class="muted">另領</span>' + others.map(c => `<button class="chip" data-p="${esc(a.pid)}">${esc(c)}</button>`).join('') : ''}
  </div>
  ${a.absent ? '' : `<div class="acts"><button class="a1" data-s="out">${s?.s === 'out' ? '✓ 已到授獎區' : a.fromSeat ? '已帶到授獎區' : '已在隊伍中'}</button><button class="a2" data-s="miss">${s?.s === 'miss' ? '找不到！' : '找不到'}</button></div>`}
  ${s ? `<div class="who">${esc(s.by)} ${hhmm(s.t)}${queue.some(q => q.code === a.code) ? '・待上傳' : ''}</div>` : ''}
  </div>`;
}
function bind() {
  $$('.card').forEach(el => el.querySelectorAll('[data-s]').forEach(btn => btn.onclick = () => {
    const c = el.dataset.c, wasMiss = st[c]?.s === 'miss';
    mark(c, btn.dataset.s);
    if (btn.dataset.s === 'miss' && !wasMiss) openPerson(A[c].pid, c);
  }));
  $$('[data-p]').forEach(el => el.onclick = e => { e.stopPropagation(); openPerson(el.dataset.p); });
  $$('[data-seat]').forEach(el => el.onclick = e => { e.stopPropagation(); location.hash = 'map/' + el.dataset.seat; });
}

/* ---------- 我的任務 ---------- */
function renderMine() {
  const m = me(), w = windowBatches();
  let html = '';
  if (!m || !m.scope.length) {
    const why = sameScreen() ? '全部工作人員看同一個畫面' : cfg.me ? '後台還沒幫你分配任務' : '';
    html = `<h2>接下來要拉的梯次</h2><p class="muted">${why ? why + '，' : ''}顯示「台上＋提前 ${S().ahead ?? 3} 梯」。有人按下「已帶出」，大家的手機會同時更新。</p><div class="blist">${w.map(batchRow).join('')}</div>` +
      w.map(b => `<div class="gh" id="g-${esc(b.id)}"><b>${esc(b.id)} ${esc(b.title)}</b><span class="muted">${doneCount(b.id)}/${b.count}</span></div>` + BY[b.id].map(card).join('')).join('');
  } else if (m.mode === 'batch') {
    const mine = m.scope.map(id => B[id]).filter(Boolean);
    const act = mine.filter(b => w.includes(b));
    html = `<h2>我負責的梯次</h2><p class="muted">共 ${mine.length} 梯。${act.length ? '<b>現在要拉：' + act.map(b => esc(b.id)).join('、') + '</b>' : '目前都還沒輪到。'}</p>` +
      (act.length ? act.map(b => `<div class="gh"><b>${esc(b.id)} ${esc(b.title)}</b><span class="muted">${doneCount(b.id)}/${b.count}</span></div>` + BY[b.id].map(card).join('')).join('') : '') +
      `<h3>全部負責梯次</h3><div class="blist">${mine.map(batchRow).join('')}</div>`;
  } else {
    const groups = groupsOfZones(m.scope);
    const list = w.flatMap(b => BY[b.id].filter(a => a.fromSeat && groups.has(M.batchOf(a.seat))));
    const left = list.filter(a => !isDone(a)).length;
    html = `<h2>我的區域：${esc(m.scope.join('、'))}</h2><p class="muted">只列出「要從你區域席位請出來」的人（已在授獎區的不用找）。還要找 <b>${left}</b> 人。</p>` +
      `<div class="tools"><a class="btn" href="#map">看席位圖</a></div>` +
      (w.map(b => { const l = list.filter(a => a.batch === b.id).sort((x, y) => M.cmpCode(x.seat, y.seat)); return l.length ? `<div class="gh"><b>${esc(b.id)} ${esc(b.title)}</b><span class="muted">${l.filter(isDone).length}/${l.length}</span></div>` + l.map(card).join('') : ''; }).join('') || '<p class="empty">目前範圍內，你的區域沒有要請出的人 🙏</p>');
  }
  $('#main').innerHTML = html; bind();
}

/* ---------- 全部梯次 / 單一梯次 ---------- */
function renderAll() {
  $('#main').innerHTML = `<p class="muted">共 ${D.batches.length} 梯、${D.awards.length} 人次、${D.people.length} 位受獎人，依上台順序。</p><div class="blist">${D.batches.map(batchRow).join('')}</div>`;
  const n = document.querySelector('.tag.now'); if (n) n.closest('.bi').scrollIntoView({ block: 'center' });
}
let sortSeat = false, hideDone = false;
function renderBatch(id) {
  const b = B[id]; if (!b) return renderAll();
  let list = [...BY[id]];
  if (sortSeat) list.sort((x, y) => (y.fromSeat - x.fromSeat) || M.cmpCode(x.seat, y.seat));
  if (hideDone) list = list.filter(a => !isDone(a));
  const d = doneCount(id), k = D.batches.indexOf(b), prev = D.batches[k - 1], next = D.batches[k + 1];
  const fromSeat = BY[id].filter(a => a.fromSeat && !a.absent).length;
  $('#main').innerHTML = `<h2>${esc(b.id)} 梯 <span class="muted" style="font-size:17px;font-weight:500">${esc(b.title)}・第 ${b.order} 梯上台</span></h2>
  <div class="big"><i style="width:${Math.round(d / b.count * 100)}%"></i></div>
  <div class="muted">已就位 ${d}/${b.count}・要到席位請 ${fromSeat} 人・已在授獎區 ${b.count - fromSeat - b.absent} 人${b.absent ? `・${b.absent} 人不出席` : ''}</div>
  <div class="tools"><button class="btn ${sortSeat ? '' : 'on'}" id="s1">依上台順序</button><button class="btn ${sortSeat ? 'on' : ''}" id="s2">依席位（走動路線）</button><button class="btn ${hideDone ? 'on' : ''}" id="hd">只看還沒到的</button></div>
  ${list.map(card).join('') || '<p class="empty">這一梯都到齊了 🙏</p>'}
  <div class="tools">${prev ? `<a class="btn" href="#b/${esc(prev.id)}">← ${esc(prev.id)}</a>` : ''}<a class="btn" href="#all">全部梯次</a>${next ? `<a class="btn" href="#b/${esc(next.id)}">${esc(next.id)} →</a>` : ''}</div>`;
  $('#s1').onclick = () => { sortSeat = false; render(); }; $('#s2').onclick = () => { sortSeat = true; render(); }; $('#hd').onclick = () => { hideDone = !hideDone; render(); };
  bind();
}

/* ---------- 受獎人卡 ---------- */
function whereNow(p) {
  const aw = p.codes.map(c => A[c]);
  const first = aw.find(a => a.fromSeat);
  const out = aw.filter(a => st[a.code]?.s === 'out');
  if (first && st[first.code]?.s === 'out') return { stage: true, text: '授獎區', sub: `${st[first.code].by} ${hhmm(st[first.code].t)} 帶出` };
  if (out.length) return { stage: true, text: '授獎區', sub: '已有獎項報到' };
  return { stage: false, text: p.seat, sub: '應在席位' };
}
function openPerson(pid, hl) {
  const p = P[pid], aw = p.codes.map(c => A[c]), ci = curIdx(), w = whereNow(p);
  $('#sheet').innerHTML = `<button class="x" id="cx" aria-label="關閉">×</button><h3>${esc(p.name)}</h3>
  <div class="muted">${esc([...new Set(aw.map(a => a.unit).filter(Boolean))].join('、'))}</div>
  <div class="where ${w.stage ? 'onstage' : ''}"><div><div>${esc(w.sub)}</div><b>${esc(w.text)}</b></div><div>席位 ${esc(p.seat)}${locOf(p.seat) ? `<br><b style="font-size:inherit">${esc(locOf(p.seat))}</b>` : ''}<br>共 ${aw.length} 個獎，領完第一個就留在授獎區</div></div>
  <div class="tools"><a class="btn" href="#map/${esc(p.seat)}" id="tomap">在席位圖上看 ${esc(p.seat)}</a></div>
  ${aw.map(a => { const s = st[a.code], k = D.batches.indexOf(B[a.batch]);
    const when = k < ci ? '已過' : k === ci ? '台上' : `第 ${k + 1} 梯`;
    return `<div class="aw"><a class="chip ${a.code === hl ? 'on' : ''}" href="#b/${esc(a.batch)}">${esc(a.code)}</a>
    <div><b>${esc(B[a.batch].title)}</b><div class="muted">${esc(a.items)}${a.note ? '・' + esc(a.noteLabel ? a.noteLabel + '：' : '') + esc(a.note) : ''}${a.absent ? ' ・<span class="warn">' + esc(a.absentText) + '</span>' : ''}</div></div>
    <span class="tag ${s?.s === 'out' ? 'done' : s?.s === 'miss' ? 'abs' : k === ci ? 'now' : ''}">${s?.s === 'out' ? '已到' : s?.s === 'miss' ? '找不到' : when}</span></div>`; }).join('')}
  <p class="muted">資料來源：${esc(aw.map(a => a.src).join('、'))}</p>`;
  $('#cx').onclick = () => $('#dlg').close();
  $$('#sheet a').forEach(a => a.addEventListener('click', () => $('#dlg').close()));
  if (!$('#dlg').open) $('#dlg').showModal();
}

/* ---------- 掃描識別證 QR ----------
 * QR 內容＝席位號碼（和識別證上的號碼相同，例如 B-12-9）。也接受任何含有編號的文字或網址。
 * 相機：支援 BarcodeDetector 的手機（Android Chrome）直接用；其他（iPhone）用 jsQR 解碼。
 * 不能開相機時（沒給權限、舊手機）可用「拍照掃描」或手動輸入號碼。 */
const JSQR = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
let cam = null, scanLoop = 0, scanBusy = false, autoMark = load('lb-automark') || false;
const loadScript = src => new Promise((ok, no) => { if ([...document.scripts].some(s => s.src === src)) return ok(); const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('元件載入失敗，請確認網路')); document.head.appendChild(s); });
function codeFromText(text) {
  const m = String(text || '').toUpperCase().replace(/[－–—‐−ー]/g, '-').replace(/\s+/g, '').match(/[A-Z]-\d+-\d+/);
  return m ? m[0] : '';
}
function pidOfCode(c) { return SEATP[c] ? SEATP[c].id : A[c] ? A[c].pid : ''; }
function stopCam() {
  cancelAnimationFrame(scanLoop); scanLoop = 0;
  if (cam) { cam.getTracks().forEach(t => t.stop()); cam = null; }
}
async function decodeFrom(source, w, h) {
  if ('BarcodeDetector' in window) {
    try { const r = await new BarcodeDetector({ formats: ['qr_code'] }).detect(source); if (r.length) return r[0].rawValue; return ''; } catch (e) { /* 改用 jsQR */ }
  }
  await loadScript(JSQR);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(source, 0, 0, w, h);
  const r = jsQR(x.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
  return r ? r.data : '';
}
function renderScan() {
  $('#main').innerHTML = `<h2>掃描識別證</h2>
  <p class="muted">把識別證上的 QR 對準框框。掃到後會顯示這個人要排哪一梯、第幾位，按一下就標記「已到授獎區」。</p>
  <div id="camBox" style="position:relative;border-radius:14px;overflow:hidden;background:#000;aspect-ratio:1/1;max-height:60svh;margin:0 auto" hidden>
    <video id="cam" playsinline muted style="width:100%;height:100%;object-fit:cover"></video>
    <div style="position:absolute;inset:18%;border:4px solid var(--saf);border-radius:18px;box-shadow:0 0 0 999px rgba(0,0,0,.35)"></div>
    <div id="camTip" style="position:absolute;left:0;right:0;bottom:10px;text-align:center;color:#fff;font-size:15px">對準 QR…</div></div>
  <div class="tools"><button class="btn pri" id="camOn" style="flex:1;justify-content:center;min-height:52px;font-size:18px">📷 開始掃描</button>
    <label class="btn" style="cursor:pointer;flex:1;justify-content:center;min-height:52px">拍照掃描<input type="file" id="snap" accept="image/*" capture="environment" hidden></label></div>
  <label style="display:flex;gap:10px;align-items:flex-start;margin:6px 0;cursor:pointer"><input type="checkbox" id="auto" ${autoMark ? 'checked' : ''} style="width:22px;height:22px;flex:none;margin-top:3px"><span><b>連續報到</b>：掃到就直接標記「已到授獎區」<br><span class="muted">授獎區報到用；只對拉班範圍內的梯次有效</span></span></label>
  <form id="manual" class="row" style="margin-top:12px"><input id="mc" placeholder="或輸入識別證號碼，例如 B-12-9" autocomplete="off" style="flex:1;text-transform:uppercase"><button class="btn">查詢</button></form>
  <p class="muted" id="scanMsg"></p>
  <h3>剛剛掃過</h3><div id="recent">${recentHtml()}</div>`;
  $('#camOn').onclick = startCam;
  $('#auto').onchange = e => { autoMark = e.target.checked; save('lb-automark', autoMark); };
  $('#snap').onchange = async e => {
    const f = e.target.files[0]; if (!f) return; $('#scanMsg').textContent = '辨識中…';
    try {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(f); });
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const text = await decodeFrom(img, Math.round(img.width * k), Math.round(img.height * k));
      e.target.value = '';
      if (!text) { $('#scanMsg').textContent = '照片裡找不到 QR，請靠近一點、對準再拍一次。'; return; }
      $('#scanMsg').textContent = ''; onScanned(text);
    } catch (x) { $('#scanMsg').textContent = '辨識失敗：' + (x.message || '請再試一次'); }
  };
  $('#manual').onsubmit = e => { e.preventDefault(); onScanned($('#mc').value); };
  $$('#recent [data-p]').forEach(el => el.onclick = () => openPerson(el.dataset.p));
}
async function startCam() {
  const msg = $('#scanMsg'); msg.textContent = '';
  if (!navigator.mediaDevices?.getUserMedia) { msg.textContent = '這個瀏覽器不能直接開相機，請用「拍照掃描」。'; return; }
  try {
    cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
  } catch (e) { msg.textContent = '無法開啟相機（' + (e.name === 'NotAllowedError' ? '沒有相機權限，請到瀏覽器設定允許' : e.name || e.message) + '）。可以改用「拍照掃描」。'; return; }
  const v = $('#cam'); if (!v) return stopCam();
  $('#camBox').hidden = false; $('#camOn').hidden = true;
  v.srcObject = cam; await v.play().catch(() => {});
  if (!('BarcodeDetector' in window)) await loadScript(JSQR).catch(e => (msg.textContent = e.message));
  let last = 0;
  const tick = async t => {
    if (!cam) return;
    scanLoop = requestAnimationFrame(tick);
    if (scanBusy || $('#dlg').open || t - last < 200 || !v.videoWidth) return;
    last = t; scanBusy = true;
    try {
      const s = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
      const text = await decodeFrom(v, Math.round(v.videoWidth * s), Math.round(v.videoHeight * s));
      if (text) onScanned(text);
    } catch (e) {} finally { scanBusy = false; }
  };
  scanLoop = requestAnimationFrame(tick);
}
let recent = [], lastScan = { c: '', t: 0 };
function recentHtml() {
  return recent.length ? recent.map(r => `<div class="srow row" data-p="${esc(r.pid)}" style="cursor:pointer;justify-content:space-between"><span><b>${esc(P[r.pid].name)}</b> <span class="muted">${esc(r.code)}</span></span><span class="tag ${r.marked ? 'done' : ''}">${r.marked ? '已報到 ' + hhmm(r.t) : hhmm(r.t)}</span></div>`).join('') : '<p class="muted">還沒有。</p>';
}
function targetAward(p) {
  // 這個人「接下來」要領的獎：台上這一梯以後、還沒完成的第一個
  const ci = curIdx();
  return p.codes.map(c => A[c]).filter(a => !a.absent && D.batches.indexOf(B[a.batch]) >= ci && st[a.code]?.s !== 'out')
    .sort((x, y) => B[x.batch].order - B[y.batch].order)[0] || null;
}
function onScanned(text) {
  const code = codeFromText(text), pid = code && pidOfCode(code);
  const msg = $('#scanMsg');
  if (!pid) { if (msg) msg.innerHTML = `<span class="warn">查無此號碼：${esc(code || String(text).slice(0, 40))}</span>`; if (navigator.vibrate) try { navigator.vibrate([60, 60, 60]); } catch (e) {} return; }
  const now = Date.now();
  if (lastScan.c === code && now - lastScan.t < 4000) return;   // 同一張識別證 4 秒內不重複處理
  lastScan = { c: code, t: now };
  if (navigator.vibrate) try { navigator.vibrate(40); } catch (e) {}
  const p = P[pid], tg = targetAward(p);
  const rec = { pid, code, t: new Date().toISOString(), marked: false };
  recent.unshift(rec); recent = recent.slice(0, 15);
  if (autoMark && tg && windowBatches().includes(B[tg.batch])) { mark(tg.code, 'out'); rec.marked = true; }
  openScanResult(pid, tg, rec);
}
function openScanResult(pid, tg, rec) {
  const p = P[pid], w = windowBatches(), cur = D.batches[curIdx()];
  let box;
  if (!tg) box = `<div class="where onstage"><div><div>這位的獎項</div><b>都已完成</b></div><div>沒有接下來要領的獎。</div></div>`;
  else {
    const b = B[tg.batch], line = BY[tg.batch].filter(a => !a.absent), pos = line.indexOf(tg) + 1;
    const inWin = w.includes(b), done = st[tg.code]?.s === 'out';
    box = inWin
      ? `<div class="where onstage"><div><div>請排入 ${esc(b.id)} 梯${b === cur ? '（台上）' : ''}</div><b>第 ${pos} 位</b></div><div>共 ${line.length} 人<br>${esc(tg.code)}・${esc(b.title)}<br>🎁 ${esc(tg.items)}</div></div>`
      : `<div class="where"><div><div>還沒輪到：${esc(b.id)} 梯</div><b>${tg.fromSeat ? '回座位' : '授獎區等'}</b></div><div>${tg.fromSeat ? `座位 <b>${esc(p.seat)}</b><br>` : '已領過獎，留在授獎區<br>'}目前台上 ${esc(cur.id)}，還有 ${D.batches.indexOf(b) - curIdx()} 梯</div></div>`;
    if (done) box += '<p class="muted">已標記到授獎區。</p>';
  }
  $('#sheet').innerHTML = `<button class="x" id="cx" aria-label="關閉">×</button>
    <div class="muted">${esc(rec.code)}</div><h3>${esc(p.name)}</h3><div class="muted">${esc([...new Set(p.codes.map(c => A[c].unit).filter(Boolean))].join('、'))}</div>
    ${box}
    <div class="tools">
      ${tg && w.includes(B[tg.batch]) ? `<button class="btn pri" id="sm" style="flex:2;justify-content:center;min-height:56px;font-size:19px">${st[tg.code]?.s === 'out' ? '✓ 已到授獎區' : '標記已到授獎區'}</button>` : ''}
      <button class="btn" id="sn" style="flex:1;justify-content:center;min-height:56px">繼續掃描</button></div>
    <div class="tools"><button class="btn" id="sall">看全部資料（${p.codes.length} 個獎）</button></div>`;
  const close = () => { $('#dlg').close(); const r = $('#recent'); if (r) { r.innerHTML = recentHtml(); $$('#recent [data-p]').forEach(el => el.onclick = () => openPerson(el.dataset.p)); } };
  $('#cx').onclick = close; $('#sn').onclick = close;
  $('#sall').onclick = () => openPerson(pid);
  const sm = $('#sm'); if (sm) sm.onclick = () => { if (st[tg.code]?.s !== 'out') mark(tg.code, 'out'); rec.marked = true; close(); };
  if (!$('#dlg').open) if (!$('#dlg').open) $('#dlg').showModal();
}

/* ---------- 識別證 QR（後台） ---------- */
const QRLIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
let qrFilter = '';
async function renderQR() {
  const gs = seatGroups();
  $('#main').innerHTML = `<h2>識別證 QR</h2>
    <p class="muted">每位受獎人一個 QR，內容就是席位號碼（和識別證上的號碼一樣）。可以：<br>① 直接列印下面的貼紙，貼在識別證上；或 ② 下載清單交給識別證印刷廠，請他們把「席位」欄做成 QR 印在識別證上。</p>
    <div class="tools"><select id="qf"><option value="">全部 ${D.people.length} 人</option>${gs.map(g => `<option value="${esc(g)}" ${g === qrFilter ? 'selected' : ''}>席位 ${esc(g)}（${GSEATS[g].length} 人）</option>`).join('')}</select>
    <button class="btn pri" id="qp">列印</button><button class="btn" id="qcsv">下載清單（CSV）</button></div>
    <div id="qrs" class="qrs"><p class="empty">產生中…</p></div>`;
  $('#qf').onchange = e => { qrFilter = e.target.value; renderQR(); };
  $('#qp').onclick = () => { try { window.print(); } catch (e) {} };
  $('#qcsv').onclick = () => {
    const rows = [['席位(QR內容)', '姓名', '單位', '獎項編號']].concat(D.people.map(p => [p.seat, p.name, [...new Set(p.codes.map(c => A[c].unit).filter(Boolean))].join('、'), p.codes.join(' ')]));
    const csv = '﻿' + rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = '識別證QR清單.csv'; document.body.appendChild(a); a.click(); a.remove();
  };
  try { await loadScript(QRLIB); } catch (e) { $('#qrs').innerHTML = `<p class="warn">${esc(e.message)}</p>`; return; }
  const list = D.people.filter(p => !qrFilter || M.batchOf(p.seat) === qrFilter).sort((x, y) => M.cmpCode(x.seat, y.seat));
  $('#qrs').innerHTML = list.map(p => { const q = qrcode(0, 'M'); q.addData(p.seat); q.make();
    return `<div class="qrc">${q.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}<b>${esc(p.seat)}</b><span>${esc(p.name)}</span></div>`; }).join('');
}

/* ---------- 搜尋 ---------- */
function renderSearch(q) {
  const n = norm(q);
  const hit = D.people.map(p => {
    const aw = p.codes.map(c => A[c]);
    const hay = [p.name, p.seat, ...p.codes, ...aw.map(a => a.unit)].map(norm);
    const sc = norm(p.name) === n ? 3 : norm(p.name).includes(n) ? 2 : hay.some(h => h.includes(n)) ? 1 : 0;
    return { p, aw, sc };
  }).filter(x => x.sc).sort((a, b) => b.sc - a.sc).slice(0, 60);
  $('#main').innerHTML = `<p class="muted">找到 ${hit.length} 位${hit.length === 60 ? '（只顯示前 60 位）' : ''}</p><ul class="res">` +
    hit.map(({ p, aw }) => { const w = whereNow(p); return `<li data-pp="${esc(p.id)}"><div><b style="font-size:21px">${esc(p.name)}</b> <span class="muted">${esc([...new Set(aw.map(a => a.unit).filter(Boolean))].join('、'))}</span><div class="muted">${esc(p.codes.join('、'))}</div></div>
    <div class="seat ${w.stage ? 'onstage' : ''}"><small>${esc(w.sub)}</small><b>${esc(w.text)}</b></div></li>`; }).join('') + '</ul>' +
    (hit.length ? '' : '<p class="empty">找不到。試試只打姓名的一部分、分會名稱，或編號（例如 B-12-9）。</p>');
  $$('[data-pp]').forEach(el => el.onclick = () => openPerson(el.dataset.pp));
}

/* ---------- 席位圖 ---------- */
function seatPos(seat) {
  const g = M.batchOf(seat), pt = (boot.points || []).find(x => x.g === g);
  if (!pt) return null;
  const l = GSEATS[g] || [seat], i = Math.max(0, l.indexOf(seat)), t = l.length > 1 ? i / (l.length - 1) : 0.5;
  return { x: pt.x1 + (pt.x2 - pt.x1) * t, y: pt.y1 + (pt.y2 - pt.y1) * t };
}
function mapTargets() {
  // 席位圖上標示：拉班範圍內、要從席位請出的人（我的區域優先）
  const m = me(), groups = m && m.mode === 'zone' ? groupsOfZones(m.scope) : null;
  return windowBatches().slice(1).concat(windowBatches().slice(0, 1)).flatMap(b => BY[b.id]).filter(a => a.fromSeat && !a.absent && (!groups || groups.has(M.batchOf(a.seat))));
}
let zoom = 1;
function renderMap(hl) {
  const type = S().mapType, tg = mapTargets();
  const cls = a => st[a.code]?.s || '';
  const legend = `<div class="legend"><span><i style="background:var(--saf)"></i>要請出</span><span><i style="background:var(--ok)"></i>已帶出</span><span><i style="background:var(--bad)"></i>找不到／查詢中</span></div>`;
  const hlP = hl && P[pidOfCode(normSeat(hl))];
  let head = `<h2>席位圖</h2><p class="muted">${hlP ? `正在找：<b>${esc(hlP.name)}</b> 席位 <b>${esc(hlP.seat)}</b>` : `標出拉班範圍內要請出的 ${tg.length} 人${me() && me().mode === 'zone' ? '（只顯示我的區域）' : ''}`}</p>${legend}`;
  if (type === AUTO) return renderAutoMap(hl, tg, head);
  if (type === '圖片' && mapImg) {
    const dots = tg.map(a => { const pos = seatPos(a.seat); return pos ? `<span class="dot ${cls(a)}" style="left:${pos.x * 100}%;top:${pos.y * 100}%" data-p="${esc(a.pid)}" title="${esc(a.seat)}"></span>` : ''; }).join('');
    const hp = hlP && seatPos(hlP.seat);
    $('#main').innerHTML = head + `<div class="tools"><button class="btn" id="zo">－</button><button class="btn" id="zi">＋ 放大</button></div>
      <div class="mapbox" id="mb"><div class="mapin" style="width:${zoom * 100}%"><img src="${esc(mapImg.src)}" alt="席位圖">${dots}${hp ? `<span class="dot hl" id="hl" style="left:${hp.x * 100}%;top:${hp.y * 100}%"></span>` : ''}</div></div>
      ${hl && !hp ? '<p class="warn">這一排還沒在後台標位置。</p>' : ''}`;
    $('#zi').onclick = () => { zoom = Math.min(5, zoom * 1.5); render(); }; $('#zo').onclick = () => { zoom = Math.max(1, zoom / 1.5); render(); };
    const h = $('#hl'); if (h) setTimeout(() => h.scrollIntoView({ block: 'center', inline: 'center' }), 50);
  } else if (type === 'Excel' && boot.grid) {
    return renderGridMap(hl, tg, head);
  } else {
    const hp = hl && pidOfCode(normSeat(hl));
    if (type === '圖片' && !mapImg) fetchMap();
    const why = type === '圖片' ? '席位圖下載中…（第一次要有網路）' : type === 'Excel' ? '後台選了 Excel 座位表，但還沒上傳。' : '後台還沒設定席位圖。';
    $('#main').innerHTML = `<h2>席位圖</h2><p class="empty">${why}${cfg.api === 'demo' ? '<br>示範模式的資料只存在這台裝置的這個瀏覽器，別支手機看不到後台的設定。' : ''}</p>${hp ? `<div class="where"><div><div>${esc(P[hp].name)} 的席位</div><b>${esc(P[hp].seat)}</b></div><div><button class="btn" data-p="${esc(hp)}">看全部資料</button></div></div>` : ''}`;
  }
  bind();
}

/* Excel 座位表：每格顯示完整號碼、自動縮放到畫面寬度、點任何一格都顯示是誰 */
let gridZoom = 1;
function tidyGrid(grid) {
  const rows = grid.map(r => r.map(v => { const n = normSeat(v); return M.CODE_RE.test(n) ? n : String(v ?? '').trim(); }));
  const w = Math.max(0, ...rows.map(r => r.length));
  const used = Array.from({ length: w }, (_, c) => rows.some(r => r[c]));   // 去掉整欄空白
  const out = []; let blank = 0;
  rows.forEach(r => {
    const row = r.filter((_, c) => used[c]);
    if (row.every(v => !v)) { if (out.length && blank++ === 0) out.push(null); }   // 連續空白列只留一條走道
    else { blank = 0; out.push(row); }
  });
  while (out.length && out[out.length - 1] === null) out.pop();
  return { rows: out, cols: used.filter(Boolean).length };
}
function renderGridMap(hl, tg, head) {
  const g = tidyGrid(boot.grid);
  const hp = hl ? pidOfCode(normSeat(hl)) : '';
  // 座位表上可能填席位號碼，也可能填獎項編號：這個人的所有號碼都算
  const hlSet = new Set(hp ? [P[hp].seat, ...P[hp].codes] : hl ? [normSeat(hl)] : []);
  const wantByPid = {}; tg.forEach(a => (wantByPid[a.pid] = st[a.code]?.s || 'want'));
  let found = 0;
  const cell = v => {
    if (!v) return '<td></td>';
    if (!M.CODE_RE.test(v)) return `<td class="l">${esc(v)}</td>`;
    const pid = pidOfCode(v), on = hlSet.has(v);
    if (on) found++;
    const c = on ? 'hl' : pid ? (wantByPid[pid] || '') : 'none';
    return `<td class="s ${c}" data-cell="${esc(v)}"${on && found === 1 ? ' id="hlc"' : ''}>${esc(v)}</td>`;
  };
  const body = g.rows.map(r => r ? '<tr>' + r.map(cell).join('') + '</tr>' : `<tr class="aisle"><td colspan="${g.cols}"></td></tr>`).join('');
  const lost = hl && !found;
  $('#main').innerHTML = head +
    (lost ? `<div class="where" style="background:var(--badbg);color:var(--bad)"><div><div>座位表上找不到</div><b>${esc(hp ? P[hp].seat : hl)}</b></div><div>${hp ? `${esc(P[hp].name)} 的席位與獎項編號（${esc(P[hp].codes.join('、'))}）都不在座位表上，請組長在後台更新座位表。<br><button class="btn" data-p="${esc(hp)}" style="margin-top:6px">看他的全部資料</button>` : '這個號碼不在座位表上。'}</div></div>` : '') +
    `<div class="tools"><button class="btn" id="gzfit">符合畫面</button><button class="btn" id="gzout">－ 縮小</button><button class="btn" id="gzin">＋ 放大</button>${hl ? '<a class="btn" href="#map">清除標示</a>' : ''}</div>
    <div class="mapbox" id="gbox"><table class="grid" id="gtab">${body}</table></div>
    <p class="muted">點任何一個座位，看坐的是誰。虛線框＝拉班表裡沒有這個號碼（來賓席或號碼有誤）。</p>`;
  const fit = () => {
    const box = $('#gbox'), tab = $('#gtab'); if (!box || !tab) return;
    // 先算出剛好塞滿畫面的格寬，再乘上放大倍數；字級跟著格子大小走
    const cw = Math.max(34, Math.floor((box.clientWidth - 8) / Math.max(1, g.cols)) - 2) * gridZoom;
    tab.style.setProperty('--cw', cw + 'px');
    tab.style.setProperty('--cf', Math.max(9, Math.min(16, cw / 5.2)) + 'px');
  };
  fit();
  const gbox = $('#gbox'); if (window.ResizeObserver && gbox) { const gro = new ResizeObserver(fit); gro.observe(gbox); }
  $('#gzfit').onclick = () => { gridZoom = 1; fit(); };
  $('#gzout').onclick = () => { gridZoom = Math.max(1, gridZoom / 1.4); fit(); };
  $('#gzin').onclick = () => { gridZoom = Math.min(4, gridZoom * 1.4); fit(); const h = $('#hlc'); if (h) h.scrollIntoView({ block: 'center', inline: 'center' }); };
  $$('#gtab td[data-cell]').forEach(td => td.onclick = () => seatInfo(td.dataset.cell));
  const h = $('#hlc'); if (h) setTimeout(() => h.scrollIntoView({ block: 'center', inline: 'center' }), 60);
  bind();
}
function seatInfo(code) {
  const pid = pidOfCode(code);
  if (pid) return openPerson(pid, code);
  $('#sheet').innerHTML = `<button class="x" id="cx" aria-label="關閉">×</button><h3>${esc(code)}</h3>
    <p>拉班表裡沒有這個號碼的受獎人。</p><p class="muted">可能是來賓席、預留座位，或座位表上的號碼打錯了。</p>`;
  $('#cx').onclick = () => $('#dlg').close();
  if (!$('#dlg').open) $('#dlg').showModal();
}

/* ---------- 自動配位席位圖 ----------
 * 同一人多獎只坐一個位子（席位＝最早的獎），一梯的人常散在不同區：把每個席位配到會場的實體椅子，
 * 拉班人員一看就知道去哪幾排請人。會場設定、手動調整存在 _設定（會場設定／席位調整／席位調整版本）。 */
const AUTO = '自動配位';
const isAuto = () => S().mapType === AUTO;
const AWARD_COLORS = { A: '#F7C6D9', B: '#FFDF80', C: '#E9D3B5', D: '#BFE0F5', E: '#DACDF3', F: '#CDE8C4', G: '#FFD2AE', H: '#E2E8A2', I: '#B5EADA', J: '#A9CDF2', K: '#C8EFF5', L: '#C7B6EC', M: '#F0C8F2', N: '#F8B9AA' };
let smHost = null, smD = null, smSig = '', smLocal = 0, seatMsg = '', seatDraft = load('lb-seatdraft'), seatConflict = null, hallDraft = null;
const jparse = (v, d) => { try { const o = JSON.parse(v); return o == null ? d : o; } catch (e) { return d; } };
const hallOf = () => jparse(S().hall || 'null', null);
const movesOf = () => jparse(S().moves || '{}', {});
const myDraft = () => (isAdmin() && seatDraft && seatDraft.rev === Number(S().movesRev || 0) ? seatDraft.moves : null);
function seatStatusText() {
  if (seatMsg) return seatMsg;
  if (myDraft()) return '有調整尚未儲存（已暫存在這台裝置）';
  return Number(S().movesRev || 0) ? `已儲存的調整 ${Object.keys(movesOf()).length} 席（第 ${S().movesRev} 版）` : '尚無手動調整';
}
function ensureAuto() {
  if (!window.SeatMap || !D) return null;
  if (!smHost) {
    smHost = document.createElement('div'); smHost.className = 'smhost';
    let tip = $('#smtip'); if (!tip) { tip = document.createElement('div'); tip.id = 'smtip'; tip.hidden = true; document.body.appendChild(tip); }
    SeatMap.init({ root: smHost, tip, readonly: !isAdmin(), colors: () => AWARD_COLORS, statusText: seatStatusText, onSave: saveSeatMoves,
      onChange: m => { seatMsg = ''; seatDraft = { rev: Number(S().movesRev || 0), moves: m }; save('lb-seatdraft', seatDraft); smLocal++; smSig = sigOf(); SeatMap.setStatus(seatStatusText()); seatStats(); } });
  }
  const sig = sigOf();
  if (D !== smD || sig !== smSig) {
    smD = D; smSig = sig;
    const rows = D.batches.flatMap(b => BY[b.id] || []).filter(a => !a.absent).map(a => ({ code: a.code, seat: P[a.pid].seat, unit: a.unit, name: P[a.pid].name || a.name }));
    SeatMap.update({ rows, labelOf: c => (B[M.batchOf(c)] || {}).title || '', hall: hallDraft || hallOf(), moves: myDraft() || movesOf() });
    SeatMap.setStatus(seatStatusText());
  }
  return SeatMap.info();
}
const sigOf = () => [boot.sv, S().movesRev || 0, smLocal, hallDraft ? JSON.stringify(hallDraft) : ''].join('|');
const locOf = seat => (isAuto() && ensureAuto()?.fit ? SeatMap.loc(seat) : '');
function autoMarks(tg) { const m = {}; tg.forEach(a => { const v = st[a.code]?.s, k = P[a.pid].seat; m[k] = v === 'out' ? 'ok' : v === 'miss' ? 'miss' : 'want'; }); return m; }
function renderAutoMap(hl, tg, head) {
  const I = ensureAuto();
  SeatMap.setReadonly(true);
  const hp = hl && pidOfCode(normSeat(hl));
  $('#main').innerHTML = head + `<p class="muted">${I && I.fit ? '全場總覽標出拉班範圍內要請出的人；上方可切換梯次，看那一梯每個人坐哪裡（數字＝上台順序，紅框＝坐在別的獎的席位）。點座位看是誰。' : '後台的會場座位不夠，請組長到「自動配位」調整。'}</p>`;
  $('#main').append(smHost);
  if (hp || innerWidth < 900) {   // 手機或正在找人：用原尺寸，可左右滑動，字才看得清楚
    const wr = smHost.querySelector('[data-a="wrap"]'), zb = smHost.querySelector('[data-a="zoom"]');
    if (wr && !wr.classList.contains('real')) { wr.classList.add('real'); if (zb) zb.textContent = '縮至全寬'; }
  }
  SeatMap.setMarks(autoMarks(tg));
  SeatMap.setQuery(hp ? P[hp].seat : '', !!hp);
  bind();
}
function seatStats() {
  const box = $('#seatstats'); if (!box || !D) return;
  const I = ensureAuto(); if (!I) return;
  const away = D.people.reduce((n, p) => n + Math.max(0, p.codes.filter(c => !A[c].absent).length - 1), 0);
  box.innerHTML = [[I.people + ' 席', '要配座位的受獎人'], [`${I.capacity} 席・空 ${Math.max(0, I.capacity - I.people)}`, '會場可用座位'], [I.batches + ' 梯', '梯次'], [away + ' 人次', '坐在別的獎的席位'], [I.moved + ' 席', '手動調整' + (myDraft() ? '（未儲存）' : '')]]
    .map(([b, t]) => `<div><b>${esc(b)}</b><span>${esc(t)}</span></div>`).join('');
  const w = [];
  if (!I.fit) w.push(`座位不足：需要 ${I.people} 席，會場只有 ${I.capacity} 席。請增加排數或區塊，或減少保留座。`);
  else if (+(hallDraft || hallOf() || {}).newRow !== 0 && !I.newRow) w.push('每個獎項換排會坐不下，已自動改成接著坐。');
  if (I.lost) w.push(`有 ${I.lost} 筆手動調整套不上（席位已不存在、位置超出會場或互相衝突），已略過。`);
  if (seatConflict) w.push(`別的組長在你之前儲存了調整，畫面已換成最新版；你的 ${Object.keys(seatConflict).length} 筆調整還在，按「合併我的調整」後再儲存。`);
  const wb = $('#seatwarn'); if (wb) { wb.hidden = !w.length; wb.innerHTML = w.map(x => `<div>⚠ ${esc(x)}</div>`).join(''); }
  const mg = $('#smmerge'); if (mg) mg.hidden = !seatConflict;
  const p1 = $('#smp1'); if (p1) { p1.disabled = !I.fit || !SeatMap.hasSel(); p1.textContent = SeatMap.hasSel() ? '只印 ' + SeatMap.selLabel() : '只印目前梯次（先選梯次）'; }
}
function hallPanel() {
  const h = SeatMap.normHall(hallDraft || hallOf());
  const blocks = h.blocks.map((b, i) => `<tr><td>${i + 1}</td><td><input data-hb="${i}" data-k="name" value="${esc(b.name)}"></td><td><input type="number" min="1" max="60" data-hb="${i}" data-k="rows" value="${b.rows}"></td><td><input type="number" min="1" max="60" data-hb="${i}" data-k="cols" value="${b.cols}"></td><td><input type="number" min="0" max="200" data-hb="${i}" data-k="x" value="${b.x}"></td><td><input type="number" min="0" max="200" data-hb="${i}" data-k="y" value="${b.y}"></td><td><input data-hb="${i}" data-k="table" value="${esc(b.table)}" placeholder="（無）"></td><td class="nw"><button class="x2" data-bu="${i}" aria-label="上移">↑</button><button class="x2" data-bd="${i}" aria-label="下移">↓</button><button class="x2" data-bx="${i}" aria-label="刪除">×</button></td></tr>`).join('');
  const res = h.reserved.map((v, i) => `<tr><td><select data-hr="${i}" data-k="b">${h.blocks.map((b, j) => `<option value="${j}" ${j === v.b ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></td><td><input type="number" min="1" data-hr="${i}" data-k="row" value="${v.row}"></td><td><input type="number" min="1" data-hr="${i}" data-k="from" value="${v.from}"></td><td><input type="number" min="1" data-hr="${i}" data-k="to" value="${v.to}"></td><td><input data-hr="${i}" data-k="label" value="${esc(v.label)}"></td><td><button class="x2" data-rx="${i}" aria-label="刪除">×</button></td></tr>`).join('');
  return `<details class="panel" id="hallbox" ${hallDraft || !S().hall ? 'open' : ''}><summary><b>會場設定</b>　<span class="muted">${h.blocks.length} 區・保留 ${h.reserved.reduce((n, v) => n + v.to - v.from + 1, 0)} 席${hallDraft ? '・<b style="color:var(--saf)">有變更尚未儲存</b>' : ''}</span></summary>
    <p class="muted">一區一列，<b>由上往下就是入座順序</b>：席位依上台順序，先坐滿第一區再坐下一區。第 1 排靠舞台、1 號在最左邊。「左右／上下位置」只影響畫圖（以座位格計，前排上下＝0、後排約 14）。</p>
    <div class="hscroll"><table class="hall"><thead><tr><th>#</th><th>區名</th><th>排數</th><th>每排</th><th>左右</th><th>上下</th><th>前方桌子</th><th></th></tr></thead><tbody>${blocks}</tbody></table></div>
    <div class="tools"><button class="btn" id="hbadd">＋ 新增區塊</button></div>
    <h4>保留座（不配給受獎人：理監事、貴賓、行動不便者…）</h4>
    <div class="hscroll"><table class="hall"><thead><tr><th>區</th><th>排</th><th>從</th><th>到</th><th>標示</th><th></th></tr></thead><tbody>${res}</tbody></table></div>
    <div class="tools"><button class="btn" id="hradd">＋ 新增保留座</button></div>
    <h4>配位規則</h4>
    <div class="row"><label>舞台文字 <input id="hstage" value="${esc(h.stage)}" style="width:12em"></label>
      <label><input type="checkbox" id="hnew" ${+h.newRow ? 'checked' : ''}> 每個獎項從新的一排開始（引導員好分工）</label>
      <label>同一組代號 <input id="hgroups" value="${esc(h.groups)}" placeholder="JK,LMN" style="width:8em"></label></div>
    <p class="muted">「同一組」的代號當成同一個獎項一起排（交接的現任 J 與新任 K 交錯上台）。座位不夠時自動改成接著坐。不出席的獎不配座位。</p>
    <div class="tools"><button class="btn pri" id="hsave" ${hallDraft ? '' : 'disabled'}>儲存會場設定</button><button class="btn" id="hcancel" ${hallDraft ? '' : 'hidden'}>放棄變更</button></div></details>`;
}
function renderSeatAdmin() {
  const I = ensureAuto();
  SeatMap.setReadonly(false); SeatMap.setMarks(null); SeatMap.setQuery('');
  $('#main').innerHTML = `<h2>自動配位</h2>
  ${isAuto() ? '' : `<div class="panel" style="background:var(--safbg);color:var(--saf)"><b>拉班人員的席位圖目前不是「自動配位」。</b> 這裡可以先排好；確認後按 <button class="btn pri" id="useauto">設為拉班人員的席位圖</button></div>`}
  <div class="sstats" id="seatstats"></div><div class="warnbox" id="seatwarn" hidden></div>
  ${hallPanel()}
  ${stickerPanel()}
  <div class="tools"><button class="btn" id="smpa" ${I && I.fit ? '' : 'disabled'}>開啟列印頁（全部梯次，一梯一頁）</button><button class="btn" id="smp1">只印目前梯次</button><button class="btn" id="smcsv" ${I && I.fit ? '' : 'disabled'}>下載梯次席位表 CSV</button><button class="btn pri" id="smmerge" hidden>合併我的調整</button></div>`;
  $('#main').append(smHost);
  seatStats(); bindHall(); bindSticker();
  const ua = $('#useauto'); if (ua) ua.onclick = () => adminSet({ mapType: AUTO }, '拉班人員的席位圖已改成自動配位');
  const title = () => '拉班席位圖';
  const openHtml = html => { const w = window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank'); if (!w) toast('瀏覽器擋住了新分頁，請允許彈出視窗'); };
  $('#smpa').onclick = () => openHtml(SeatMap.printHTML(title(), 'all'));
  $('#smp1').onclick = () => SeatMap.hasSel() && openHtml(SeatMap.printHTML(title(), 'one'));
  $('#smcsv').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([SeatMap.csv()], { type: 'text/csv' })); a.download = '梯次席位表.csv'; document.body.appendChild(a); a.click(); a.remove(); };
  $('#smmerge').onclick = () => { const m = Object.assign({}, movesOf(), seatConflict); seatConflict = null; seatDraft = { rev: Number(S().movesRev || 0), moves: m }; save('lb-seatdraft', seatDraft); seatMsg = '已合併，有衝突的位置會略過；確認後按「儲存」'; smLocal++; ensureAuto(); SeatMap.setMoves(m); seatStats(); };
  smHost.onclick = e => { if (e.target.closest('[data-a="sel"],[data-a="prev"],[data-a="next"],[data-a="all"]')) setTimeout(seatStats); };
  smHost.onchange = () => setTimeout(seatStats);
  bind();
}
function bindHall() {
  const box = $('#hallbox'); if (!box) return;
  const h = () => (hallDraft = hallDraft || SeatMap.normHall(hallOf()));
  const changed = () => { hallDraft = SeatMap.normHall(hallDraft); smSig = ''; ensureAuto(); SeatMap.render(); seatStats(); const sv = $('#hsave'); if (sv) sv.disabled = false; const c = $('#hcancel'); if (c) c.hidden = false; };
  const redraw = () => { const open = box.open; box.outerHTML = hallPanel(); $('#hallbox').open = open || true; bindHall(); };
  box.oninput = e => {
    const d = e.target.dataset;
    if (d.hb != null) { const b = h().blocks[+d.hb]; b[d.k] = d.k === 'name' || d.k === 'table' ? e.target.value : (+e.target.value || 0); }
    else if (d.hr != null) { const v = h().reserved[+d.hr]; v[d.k] = d.k === 'label' ? e.target.value : (+e.target.value || 0); }
    else if (e.target.id === 'hstage') h().stage = e.target.value;
    else if (e.target.id === 'hgroups') h().groups = e.target.value;
    else if (e.target.id === 'hnew') h().newRow = e.target.checked ? 1 : 0;
    else return;
    changed();
  };
  box.onclick = e => {
    const d = e.target.dataset, x = h(), bl = x.blocks;
    const swap = (i, j) => { if (j < 0 || j >= bl.length) return false; [bl[i], bl[j]] = [bl[j], bl[i]]; x.reserved.forEach(v => { if (v.b === i) v.b = j; else if (v.b === j) v.b = i; }); return true; };
    if (d.bu != null) swap(+d.bu, +d.bu - 1); else if (d.bd != null) swap(+d.bd, +d.bd + 1);
    else if (d.bx != null) { if (bl.length <= 1) return toast('至少要有一區'); const i = +d.bx; bl.splice(i, 1); x.reserved = x.reserved.filter(v => v.b !== i).map(v => Object.assign(v, { b: v.b > i ? v.b - 1 : v.b })); }
    else if (d.rx != null) x.reserved.splice(+d.rx, 1);
    else if (e.target.id === 'hbadd') bl.push({ name: '新區塊', rows: 6, cols: 15, x: 0, y: Math.max(...bl.map(b => b.y + b.rows)) + 2, table: '' });
    else if (e.target.id === 'hradd') x.reserved.push({ b: 0, row: 1, from: 1, to: 1, label: '保留' });
    else if (e.target.id === 'hsave') { const j = JSON.stringify(SeatMap.normHall(hallDraft)); return adminSet({ hall: j }, '會場設定已儲存', () => { hallDraft = null; }); }
    else if (e.target.id === 'hcancel') { hallDraft = null; smSig = ''; return renderSeatAdmin(); }
    else return;
    changed(); redraw();
  };
}
async function adminSet(set, msg, ok) {
  toast('儲存中…');
  try {
    const r = await call({ a: 'admin', k: cfg.key, set }, true);
    if (!r.ok) throw new Error(r.err);
    applyState(r); if (ok) ok(); smSig = ''; render(); toast(msg + '・大家的手機幾秒內更新');
  } catch (e) { toast('儲存失敗：' + (e.message === 'bad_action' ? '試算表上的 Apps Script 是舊版，請部署新版本' : '請確認網路後再按一次')); }
}
async function saveSeatMoves(m) {
  SeatMap.setStatus('儲存中…');
  try {
    const r = await call({ a: 'admin', k: cfg.key, set: { moves: JSON.stringify(m), movesRev: Number(S().movesRev || 0) } }, true);
    if (r.ok) { applyState(r); seatDraft = null; save('lb-seatdraft', null); seatConflict = null; seatMsg = `已儲存 ${Object.keys(m).length} 席調整，拉班人員的手機幾秒內更新`; smSig = ''; ensureAuto(); SeatMap.setStatus(seatStatusText()); seatStats(); return; }
    if (r.err === 'moves_conflict') { applyState(r); seatConflict = m; seatDraft = null; save('lb-seatdraft', null); seatMsg = '別的組長先儲存了，已載入最新版'; smSig = ''; ensureAuto(); SeatMap.setMoves(movesOf()); seatStats(); return; }
    throw new Error(r.err);
  } catch (e) { seatMsg = ''; SeatMap.setStatus('儲存失敗：' + (e.message === 'admin_only' ? '這組碼沒有後台權限' : '請確認網路後再按一次（調整仍暫存在這台裝置）')); }
}

/* ---------- 席位貼：每個席位一張，貼在椅背上；依座位排列，布置組照排貼 ---------- */
const STK_DEF = { w: 90, h: 50, paper: 'A4', margin: 8, gap: 3, sort: 'loc', name: 2, loc: 1, band: 1, reserved: 1 };
let stk = Object.assign({}, STK_DEF, load('lb-sticker') || {});
const PAPERS = { A4: [210, 297], A3: [297, 420], B4: [257, 364], Letter: [216, 279] };
function stickerPanel() {
  const L = SeatMap.layout(), n = L.seats.length + (stk.reserved ? L.reserved.reduce((k, v) => k + v.to - v.from + 1, 0) : 0);
  const pk = stkPack(n), sel = (id, opts) => `<select id="${id}">${opts.map(([v, t]) => `<option value="${v}" ${String(stk[id.slice(3)]) === String(v) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  return `<details class="panel" id="stkbox"><summary><b>席位貼</b>　<span class="muted">每個席位一張，印「前左 3排7號」，${n} 張・${pk ? pk.pages + ' 張 ' + esc(stk.paper) : '紙放不下'}</span></summary>
    <p class="muted">貼在椅背上：大字是席位號碼，色帶是該席位的獎項，下面是座位與受獎人。依座位排列時，列印順序就是「前左第 1 排從左到右、第 2 排…」，布置組拿一疊照排貼。有手動調整的話請先儲存再印。</p>
    <div class="row"><label>寬 <input id="stkw" type="number" min="30" max="300" value="${stk.w}" style="width:5em"> mm</label><label>高 <input id="stkh" type="number" min="20" max="300" value="${stk.h}" style="width:5em"> mm</label>
      <label>紙張 ${sel('stkpaper', Object.keys(PAPERS).map(k => [k, k]))}</label><label>紙邊 <input id="stkmargin" type="number" min="0" max="30" value="${stk.margin}" style="width:4em"> mm</label><label>間距 <input id="stkgap" type="number" min="0" max="20" value="${stk.gap}" style="width:4em"> mm</label></div>
    <div class="row" style="margin-top:8px"><label>順序 ${sel('stksort', [['loc', '依座位（布置路線）'], ['seat', '依席位號碼']])}</label><label>下方 ${sel('stkname', [[2, '分會＋姓名'], [1, '只有姓名'], [0, '不印']])}</label>
      <label><input type="checkbox" id="stkloc" ${stk.loc ? 'checked' : ''}> 印座位（區排號）</label><label><input type="checkbox" id="stkband" ${stk.band ? 'checked' : ''}> 色帶印獎項名稱</label><label><input type="checkbox" id="stkreserved" ${stk.reserved ? 'checked' : ''}> 保留座也印（例如理監事）</label></div>
    <div class="tools"><button class="btn pri" id="stkgo" ${L.fit ? '' : 'disabled'}>開啟席位貼列印頁</button></div></details>`;
}
function stkPack(n) {
  const [a, b] = PAPERS[stk.paper] || PAPERS.A4, m = +stk.margin, g = +stk.gap, w = +stk.w, h = +stk.h;
  let best = null;
  for (const [pw, ph] of [[a, b], [b, a]]) {
    const cols = Math.floor((pw - 2 * m + g) / (w + g)), rows = Math.floor((ph - 2 * m + g) / (h + g));
    if (cols < 1 || rows < 1) continue;
    const per = cols * rows, r = { pw, ph, cols, rows, per, pages: Math.ceil(Math.max(1, n) / per) };
    if (!best || r.per > best.per) best = r;
  }
  return best;
}
function stickerHTML() {
  const L = SeatMap.layout(), w = +stk.w, h = +stk.h;
  let list = L.seats.map(x => ({ code: x.seat, p: x.p, loc: x.loc, name: x.name, unit: x.unit, color: AWARD_COLORS[x.seat[0]] || '#e5e5e5', label: (B[M.batchOf(x.seat)] || {}).title || '' }));
  if (stk.reserved) L.reserved.forEach(v => { for (let c = v.from; c <= v.to; c++) { const p = { b: v.b, r: v.row, c }; list.push({ code: v.label, p, loc: `${L.blocks[v.b].name} ${v.row}排${c}號`, name: '', unit: '', color: '#cfd8dc', label: '保留座', res: true }); } });
  const byLoc = (x, y) => x.p.b - y.p.b || x.p.r - y.p.r || x.p.c - y.p.c;
  list.sort(stk.sort === 'seat' ? (x, y) => (x.res - y.res) || M.cmpCode(x.code, y.code) || byLoc(x, y) : byLoc);
  const pk = stkPack(list.length); if (!pk) return null;
  const fs = (t, max, width, k) => Math.max(2, Math.min(max, width / Math.max(1, [...t].length * k)));
  const band = Math.max(4, h * (stk.band ? .18 : .06)), nameH = +stk.name ? h * .16 : 0, locH = stk.loc ? h * .17 : 0, codeH = h - band - nameH - locH - 2;
  const one = x => { const nm = +stk.name === 2 ? [x.unit, x.name].filter(Boolean).join('　') : +stk.name === 1 ? x.name : '';
    return `<div class="st" style="width:${w}mm;height:${h}mm"><div class="bd" style="height:${band}mm;background:${esc(x.color)};font-size:${fs(x.label, band * .6, w - 4, 1.05)}mm">${stk.band ? esc(x.label) : ''}</div>
      <div class="cd" style="height:${codeH}mm;font-size:${fs(x.code, codeH * .9, w - 6, .62)}mm">${esc(x.code)}</div>
      ${locH ? `<div class="lc" style="height:${locH}mm;font-size:${fs(x.loc, locH * .8, w - 4, 1.02)}mm">${esc(x.loc)}</div>` : ''}
      ${nameH ? `<div class="nm" style="height:${nameH}mm;font-size:${fs(nm || '　', nameH * .72, w - 4, 1.02)}mm">${esc(nm)}</div>` : ''}</div>`; };
  const gw = pk.cols * w + (pk.cols - 1) * stk.gap, gh = pk.rows * h + (pk.rows - 1) * stk.gap;
  let pages = '';
  for (let i = 0; i < list.length; i += pk.per) pages += `<section class="pg"><div class="gd" style="width:${gw}mm;grid-template-columns:repeat(${pk.cols},${w}mm);gap:${stk.gap}mm;margin:${(pk.ph - gh) / 2}mm auto 0">${list.slice(i, i + pk.per).map(one).join('')}</div></section>`;
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>席位貼 列印檔</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@500;700;900&display=swap" rel="stylesheet">
<style>@page{size:${pk.pw}mm ${pk.ph}mm;margin:0}html,body{margin:0;background:#888;font-family:"Noto Sans TC","Microsoft JhengHei",sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.pg{width:${pk.pw}mm;height:${pk.ph}mm;background:#fff;margin:6mm auto;overflow:hidden;break-after:page}.gd{display:grid}
.st{box-sizing:border-box;outline:.2mm dashed #999;outline-offset:-.1mm;display:flex;flex-direction:column;overflow:hidden;background:#fff;color:#111}
.st>div{display:flex;align-items:center;justify-content:center;white-space:nowrap;overflow:hidden;flex:none;line-height:1}
.bd{font-weight:700}.cd{font-weight:900;letter-spacing:-.01em}.lc{font-weight:900}.nm{font-weight:500}
.tool{position:sticky;top:0;background:#1a1712;color:#fff;padding:10px 16px;font-size:15px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}.tool button{font:inherit;font-weight:700;background:#ffb547;border:0;border-radius:8px;padding:8px 16px;cursor:pointer}
@media print{html,body{background:#fff}.tool{display:none}.pg{margin:0}}</style></head><body>
<div class="tool"><button onclick="print()">列印／存成 PDF</button><span>共 ${list.length} 張席位貼、${Math.ceil(list.length / pk.per)} 張 ${esc(stk.paper)}（${pk.pw > pk.ph ? '橫向' : '直向'}，每張紙 ${pk.cols}×${pk.rows}）${stk.sort === 'loc' ? '・依座位排列' : ''}。列印時紙張選 ${esc(stk.paper)}、縮放 100%、邊界「無」、勾選「背景圖形」，沿虛線裁切。</span></div>${pages}</body></html>`;
}
function bindSticker() {
  const box = $('#stkbox'); if (!box) return;
  box.oninput = e => {
    const id = e.target.id; if (!id || !id.startsWith('stk')) return;
    const k = id.slice(3);
    stk[k] = e.target.type === 'checkbox' ? (e.target.checked ? 1 : 0) : ['paper', 'sort'].includes(k) ? e.target.value : (+e.target.value || 0);
    save('lb-sticker', stk);
    const sm = box.querySelector('summary .muted'), L = SeatMap.layout(), n = L.seats.length + (stk.reserved ? L.reserved.reduce((a, v) => a + v.to - v.from + 1, 0) : 0), pk = stkPack(n);
    if (sm) sm.textContent = `每個席位一張，印「前左 3排7號」，${n} 張・${pk ? pk.pages + ' 張 ' + stk.paper : '紙放不下'}`;
  };
  $('#stkgo').onclick = () => { const html = stickerHTML(); if (!html) return toast('席位貼比紙張大，請縮小尺寸或換大一點的紙'); const w = window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank'); if (!w) toast('瀏覽器擋住了新分頁，請允許彈出視窗'); };
}

/* ---------- 資料待確認 ---------- */
function renderMiss() {
  const miss = D.awards.filter(a => st[a.code]?.s === 'miss');
  $('#main').innerHTML = `<h2>找不到的人（${miss.length}）</h2><p class="muted">任何人按了「找不到」都會出現在這裡；找到後按「已帶到授獎區」就會消失。</p>` +
    (miss.map(card).join('') || '<p class="empty">目前沒有找不到的人 🙏</p>') +
    `<div class="tools">${MODE === 'staff' ? `<button class="btn" id="who">切換身分（目前：${esc(cfg.me || '未具名')}）</button>` : ''}<button class="btn" id="out">登出</button></div>`;
  const w = $('#who'); if (w) w.onclick = () => pickName(); $('#out').onclick = () => logout();
  bind();
}
function renderIssues() {
  const g = {}; D.issues.forEach(i => (g[i.type] = g[i.type] || []).push(i.detail));
  $('#main').innerHTML = `<h2>資料核對</h2><p class="muted">讀取試算表時自動核對出來的項目，請在試算表修正後到後台按「重新讀取試算表」。</p>` +
    Object.entries(g).map(([t, l]) => `<h3>${esc(t)}（${l.length}）</h3><ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`).join('');
}

/* ---------- 後台 ---------- */
let draft = null, markG = null, markStep = 0, markP1 = null;
function renderAdmin() {
  if (!draft) draft = { staff: JSON.parse(JSON.stringify(boot.staff || [])), zones: JSON.parse(JSON.stringify(boot.zones || [])), points: JSON.parse(JSON.stringify(boot.points || [])) };
  const ci = curIdx(), cur = D.batches[ci], w = windowBatches();
  const miss = D.awards.filter(a => st[a.code]?.s === 'miss');
  const groups = seatGroups();
  const opt = (v, sel, t) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t || v)}</option>`;
  const staffRow = (s, i) => {
    const pool = s.mode === 'zone' ? draft.zones.map(z => z.name) : D.batches.map(b => b.id);
    return `<div class="srow" data-i="${i}"><div class="row"><input class="sn" value="${esc(s.name)}" placeholder="姓名" style="flex:1;min-width:120px">
      <select class="sm">${opt('batch', s.mode, '負責梯次')}${opt('zone', s.mode, '負責區域')}</select><button class="btn warnb sd">刪除</button></div>
      <div class="chips">${pool.map(x => `<button class="chip ${s.scope.includes(x) ? 'on' : ''}" data-x="${esc(x)}">${esc(x)}</button>`).join('') || '<span class="muted">請先在下方建立區域</span>'}</div></div>`;
  };
  const zoneRow = (z, i) => `<div class="srow" data-z="${i}"><div class="row"><input class="zn" value="${esc(z.name)}" placeholder="區域名稱，例如 第1區" style="flex:1"><button class="btn warnb zd">刪除</button></div>
    <div class="chips">${groups.map(g => { const used = draft.zones.some((o, j) => j !== i && o.groups.includes(g)); return `<button class="chip ${z.groups.includes(g) ? 'on' : ''}" data-g="${esc(g)}" ${used ? 'style="opacity:.4"' : ''}>${esc(g)}</button>`; }).join('')}</div></div>`;
  const unzoned = groups.filter(g => !draft.zones.some(z => z.groups.includes(g)));
  const marked = new Set(draft.points.map(p => p.g));
  $('#main').innerHTML = `<h2>後台</h2>
  ${cfg.api === 'demo' ? '<div class="panel" style="background:var(--safbg);color:var(--saf)"><b>示範模式：這裡的設定只存在這台裝置的這個瀏覽器。</b><br>同一個瀏覽器開「拉班人員畫面」看得到；別支手機、別的瀏覽器看不到。要 20 位工作人員即時同步，請接上 Google 試算表（正式系統）。</div>' : ''}
  <div class="panel"><h3 style="margin-top:0">典禮進行</h3>
    <select id="cb" style="width:100%">${D.batches.map(b => opt(b.id, cur.id, b.id + ' ' + b.title)).join('')}</select>
    <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:8px"><button class="btn" id="pv" style="justify-content:center">◀ 上一梯</button><button class="btn pri" id="nx" style="justify-content:center;font-size:18px">下一梯 ▶</button></div>
    <div class="row" style="margin-top:10px"><label>台上這梯之後，提前 <input id="ah" type="number" min="0" max="20" value="${Number(S().ahead ?? 3)}" style="width:72px"> 梯開始拉班</label></div>
    <p class="muted">目前拉班範圍：${w.slice(1).map(b => esc(b.id)).join('、') || '—'}。按「下一梯」後所有人的手機會自動更新。</p></div>
  <div class="panel"><h3 style="margin-top:0">全場進度</h3><div class="blist">${w.map(batchRow).join('')}</div>
    ${miss.length ? `<p class="warn">找不到 ${miss.length} 人：${miss.map(a => esc(a.code + ' ' + a.name + '（' + a.seat + '）')).join('、')}</p>` : ''}</div>
  <div class="panel"><h3 style="margin-top:0">工作人員畫面</h3>
    <div class="row"><button class="btn ${sameScreen() ? 'on' : ''}" data-split="同一畫面">全部人看同一畫面</button><button class="btn ${sameScreen() ? '' : 'on'}" data-split="分工">依分工（各看各的）</button></div>
    <p class="muted">${sameScreen() ? '現在：每個人的「我的任務」都一樣，列出台上＋提前幾梯的所有受獎人。下面的分工設定會保留，切回「依分工」就生效。' : '現在：每人只看到自己負責的梯次或區域；沒被分配到的人看全部。'}</p></div>
  <div class="panel" ${sameScreen() ? 'style="opacity:.55"' : ''}><h3 style="margin-top:0">工作人員分工（${draft.staff.length} 人）</h3>
    <p class="muted">每人選「負責梯次」或「負責區域」，再點選範圍。工作人員登入時選自己的名字，「我的任務」就只顯示他的部分。</p>
    ${draft.staff.map(staffRow).join('')}
    <div class="tools"><button class="btn" id="sa">＋ 新增工作人員</button><button class="btn" id="auto">自動平均分配梯次</button></div></div>
  <div class="panel"><h3 style="margin-top:0">席位區域（${draft.zones.length} 區）</h3>
    <p class="muted">席位群組＝座位號碼的前兩碼（B-12-9 屬於 B-12）。同一群組的椅子通常排在一起。${unzoned.length ? `<br>還沒分區的群組：${unzoned.map(esc).join('、')}` : ''}</p>
    ${draft.zones.map(zoneRow).join('')}
    <div class="tools"><button class="btn" id="za">＋ 新增區域</button></div></div>
  <div class="tools" id="svbar" style="position:sticky;bottom:calc(10px + env(safe-area-inset-bottom,0px))" ${dirtyAdmin ? '' : 'hidden'}><button class="btn pri" id="sv">儲存分工與區域</button></div>
  <div class="panel"><h3 style="margin-top:0">席位圖</h3>
    <div class="row">${['無', AUTO, 'Excel', '圖片'].map(t => `<button class="btn ${S().mapType === t ? 'on' : ''}" data-mt="${t}">${t === 'Excel' ? 'Excel 座位表' : t === '圖片' ? '圖片／PDF' : t === AUTO ? '自動配位' : '不使用'}</button>`).join('')}</div>
    ${S().mapType === AUTO ? `<p class="muted">依會場區塊自動把每位受獎人的席位配到實體座位（區－排－號），拉班人員的席位圖與拉班單都會顯示「前左 3排7號」。會場、保留座與手動調整請到 <a href="#seat">自動配位</a>。</p>` : ''}
    ${S().mapType === 'Excel' ? gridPanel() : ''}
    ${S().mapType === '圖片' ? `<p class="muted">上傳會場平面圖（JPG、PNG 或 PDF 第一頁）。上傳後，逐排點「第一個座位」和「最後一個座位」，系統會自動推算中間每個座位的位置。已標 ${marked.size}/${groups.length} 排。</p>
      <div class="row"><input type="file" id="mf" accept="image/*,application/pdf"><span class="muted" id="mfs"></span></div>
      ${mapImg ? `<div class="row" style="margin-top:10px"><select id="mg">${groups.map(g => opt(g, markG, g + (marked.has(g) ? ' ✓' : ''))).join('')}</select><button class="btn pri" id="mstart">標這一排</button>${marked.size ? '<button class="btn" id="mclr">清除這排</button>' : ''}</div>
      <p class="${markStep ? 'warn' : 'muted'}" id="mtip">${markStep === 1 ? `請在圖上點 ${esc(markG)} 的「第一個座位」（${esc((GSEATS[markG] || [])[0] || '')}）` : markStep === 2 ? `再點 ${esc(markG)} 的「最後一個座位」（${esc((GSEATS[markG] || []).slice(-1)[0] || '')}）` : '選一排後按「標這一排」。'}</p>
      <div class="mapbox"><div class="mapin" id="mk"><img src="${esc(mapImg.src)}" alt="席位圖">${draft.points.map(p => { const dx = p.x2 - p.x1, dy = p.y2 - p.y1; return `<span class="dot" style="left:${p.x1 * 100}%;top:${p.y1 * 100}%"></span><span class="dot out" style="left:${p.x2 * 100}%;top:${p.y2 * 100}%"></span>`; }).join('')}${markP1 ? `<span class="dot hl" style="left:${markP1.x * 100}%;top:${markP1.y * 100}%"></span>` : ''}</div></div>` : ''}` : ''}
  </div>
  <div class="panel"><h3 style="margin-top:0">資料</h3>
    <p class="muted">給拉班人員的連結（他們看不到後台）：<br><b style="overflow-wrap:anywhere">${esc(staffLink())}</b></p>
    <p class="muted">組長的管理碼在試算表「_管理者」分頁，每人一組；刪掉那一列就停用。</p>
    <p class="muted">受獎資料直接在 Google 試算表修改（例如補上 C 會務輔導有功獎），改完按「重新讀取試算表」：先在這裡核對，沒問題再按「發布給所有手機」，大家的手機幾秒內自動更新，已按的紀錄保留。</p>
    <div class="tools"><button class="btn" id="rl">重新讀取試算表</button><button class="btn pri" id="pub">發布給所有手機</button><button class="btn warnb" id="rs">清除所有勾選（演練後用）</button></div><p class="muted" id="rsmsg" role="status">${esc(resetMsg)}</p>${dataPanel()}</div>
  ${loadPanel()}`;

  // 先改畫面、再背景存到試算表（Apps Script 回應常要好幾秒，不讓組長乾等）
  const post = async (set, msg) => {
    const keys = ['current', 'ahead', 'mapType', 'split'].filter(k => set[k] != null);
    const before = Object.assign({}, boot.settings);
    keys.forEach(k => (boot.settings[k] = set[k]));
    if (set.points) boot.points = set.points;
    const my = ++saveSeq; savingAdmin++; render(); toast('儲存中…');
    try {
      const r = await call({ a: 'admin', k: cfg.key, set }, true); if (!r.ok) throw new Error(r.err);
      if (my === saveSeq) applyState(r); else boot.sv = r.sv;   // 連按好幾次時只採用最後一次的結果
      if (set.staff || set.zones || set.points) { draft = null; dirtyAdmin = false; }
      savingAdmin--; if (!dirtyAdmin || !(set.staff || set.zones)) render(); toast((msg || '已儲存') + '・大家的手機幾秒內更新');
    } catch (e) {
      savingAdmin--; if (my === saveSeq) { keys.forEach(k => (boot.settings[k] = before[k])); render(); }
      toast('儲存失敗，請確認網路後再按一次');
    }
  };
  const setCur = id => post({ current: id }, '目前梯次：' + id);
  $('#pv').onclick = () => ci > 0 && setCur(D.batches[ci - 1].id);
  $('#nx').onclick = () => ci < D.batches.length - 1 && setCur(D.batches[ci + 1].id);
  $('#cb').onchange = e => setCur(e.target.value);
  $('#ah').onchange = e => post({ ahead: Number(e.target.value) }, '提前梯數已更新');
  const dirty = () => { dirtyAdmin = true; $('#svbar').hidden = false; };
  $$('.srow[data-i]').forEach(el => { const s = draft.staff[+el.dataset.i];
    el.querySelector('.sn').oninput = e => { s.name = e.target.value.trim(); dirty(); };
    el.querySelector('.sm').onchange = e => { s.mode = e.target.value; s.scope = []; dirty(); render(); };
    el.querySelector('.sd').onclick = () => { draft.staff.splice(+el.dataset.i, 1); dirty(); render(); };
    el.querySelectorAll('[data-x]').forEach(c => c.onclick = () => { const x = c.dataset.x; s.scope = s.scope.includes(x) ? s.scope.filter(y => y !== x) : s.scope.concat(x); c.classList.toggle('on'); dirty(); }); });
  $$('.srow[data-z]').forEach(el => { const z = draft.zones[+el.dataset.z];
    el.querySelector('.zn').oninput = e => { const old = z.name; z.name = e.target.value.trim(); draft.staff.forEach(s => { if (s.mode === 'zone') s.scope = s.scope.map(x => x === old ? z.name : x); }); dirty(); };
    el.querySelector('.zd').onclick = () => { draft.zones.splice(+el.dataset.z, 1); dirty(); render(); };
    el.querySelectorAll('[data-g]').forEach(c => c.onclick = () => { const g = c.dataset.g; z.groups = z.groups.includes(g) ? z.groups.filter(y => y !== g) : z.groups.concat(g); c.classList.toggle('on'); dirty(); }); });
  $('#sa').onclick = () => { draft.staff.push({ name: '', mode: 'batch', scope: [] }); dirty(); render(); };
  $('#za').onclick = () => { draft.zones.push({ name: '第' + (draft.zones.length + 1) + '區', groups: [] }); dirty(); render(); };
  $('#auto').onclick = () => { const bs = draft.staff.filter(s => s.mode === 'batch' && s.name); if (!bs.length) return toast('先新增「負責梯次」的工作人員');
    bs.forEach(s => (s.scope = [])); D.batches.forEach((b, i) => bs[i % bs.length].scope.push(b.id)); dirty(); render(); toast('已輪流分配，記得按儲存'); };
  $('#sv').onclick = () => { if (draft.staff.some(s => !s.name)) return toast('有工作人員沒填姓名'); post({ staff: draft.staff, zones: draft.zones.filter(z => z.name) }); };
  $$('[data-mt]').forEach(b => b.onclick = () => post({ mapType: b.dataset.mt }, '席位圖設定已更新'));
  $$('[data-split]').forEach(b => b.onclick = () => post({ split: b.dataset.split }, b.dataset.split === '同一畫面' ? '已改成全部人看同一畫面' : '已改成依分工'));
  const mf = $('#mf'); if (mf) mf.onchange = () => uploadMap(mf.files[0]);
  bindGridPanel(post);
  const mg = $('#mg'); if (mg) mg.onchange = e => { markG = e.target.value; };
  const ms = $('#mstart'); if (ms) ms.onclick = () => { markG = $('#mg').value; markStep = 1; markP1 = null; render(); };
  const mc = $('#mclr'); if (mc) mc.onclick = () => { const g = $('#mg').value; draft.points = draft.points.filter(p => p.g !== g); post({ points: draft.points }, g + ' 已清除'); };
  const mk = $('#mk'); if (mk) mk.onclick = e => {
    if (!markStep) return;
    const r = mk.getBoundingClientRect(), pt = { x: +((e.clientX - r.left) / r.width).toFixed(4), y: +((e.clientY - r.top) / r.height).toFixed(4) };
    if (markStep === 1) { markP1 = pt; markStep = 2; render(); return; }
    draft.points = draft.points.filter(p => p.g !== markG).concat({ g: markG, x1: markP1.x, y1: markP1.y, x2: pt.x, y2: pt.y });
    const g = markG, nextG = seatGroups().find(x => !draft.points.some(p => p.g === x));
    markStep = 0; markP1 = null; markG = nextG || markG;
    post({ points: draft.points }, g + ' 已標好' + (nextG ? '，下一排：' + nextG : ''));
  };
  $('#rl').onclick = async () => { await reloadData(true); toast(`已讀取：${D.batches.length} 梯、${D.awards.length} 人次、${D.people.length} 位受獎人；待確認 ${D.issues.length} 項（看「資料核對」）`); };
  $('#pub').onclick = () => post({ data: true }, '受獎資料已發布');
  bindLoad(); bindData();
  $('#rs').onclick = async e => { const b = e.target; if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = '確定清除？再按一次（紀錄會先備份）'; return; }
    b.disabled = true; b.textContent = '清除中…（約 5–15 秒）';
    let r;
    try { r = await call({ a: 'reset', k: cfg.key }, true); } catch (x) { r = { ok: false, err: 'network' }; }
    b.disabled = false; delete b.dataset.sure; b.textContent = '清除所有勾選（演練後用）';
    if (!r.ok) {
      const why = { network: '連不到試算表，請確認網路', admin_only: '這組碼沒有後台權限', bad_code: '管理碼已更換，請重新登入', bad_action: '試算表上的 Apps Script 是舊版，請照說明「部署新版本」' }[r.err] || r.err;
      resetMsg = '清除失敗：' + why; showRs(); toast('清除失敗'); return;
    }
    serverOps = []; ver = 0; queue = []; save('lb-queue', queue); save('lb-ops', []); rebuildStatus();
    resetMsg = r.cleared != null ? `已清除 ${r.cleared} 筆${r.backup ? `，備份在試算表分頁「${r.backup}」` : ''}。所有人的手機幾秒內會歸零。` : '已清除，紀錄已備份在試算表。';
    showRs(); toast('已清除'); sync(); };
}
/* ---------- 壓力測試：從這台電腦模擬 N 支手機，用真正的後端跑一段時間 ---------- */
const lt = { n: 30, sec: 60, marks: true, heavy: false, run: false, stop: false, t0: 0, lat: [], latM: [], ok: 0, bad: 0, errs: {}, marked: 0 };
function loadPanel() {
  return `<div class="panel"><h3 style="margin-top:0">壓力測試（演練時用）</h3>
    <p class="muted">從這台電腦模擬多支手機同時使用：每支每 3.5～5 秒同步一次，並隨機按「已到授獎區」再取消，用的是真正的試算表後端。<b>典禮進行中不要按。</b><br>「接近實際」：每人約 1 分鐘按一次（30 人約每 2 秒有人按）；「加重」：每人約 20 秒按一次，是實際的 3 倍。</p>
    <div class="row"><label>模擬 <input id="ltn" type="number" min="1" max="60" value="${lt.n}" style="width:5em"> 支手機</label>
      <label>跑 <input id="lts" type="number" min="20" max="300" value="${lt.sec}" style="width:5em"> 秒</label>
      <label><input id="ltm" type="checkbox" ${lt.marks ? 'checked' : ''}> 也按按鈕（測完要清除）</label>
      <select id="lth"><option value="0" ${lt.heavy ? '' : 'selected'}>接近實際</option><option value="1" ${lt.heavy ? 'selected' : ''}>加重</option></select></div>
    <div class="tools"><button class="btn pri" id="ltgo" ${lt.run ? 'hidden' : ''}>開始測試</button><button class="btn" id="ltstop" ${lt.run ? '' : 'hidden'}>停止</button></div>
    <div id="ltbox">${loadReport()}</div></div>`;
}
function pct(a, q) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }
function loadReport() {
  if (!lt.t0) return '';
  const n = lt.ok + lt.bad, el = ((lt.run ? Date.now() : lt.t1) - lt.t0) / 1000, okr = n ? lt.ok / n * 100 : 0;
  const all = lt.lat.concat(lt.latM), p50 = pct(lt.lat, .5), p95 = pct(lt.lat, .95), m95 = pct(lt.latM, .95), mx = all.length ? Math.max(...all) : 0;
  const errs = Object.entries(lt.errs).map(([k, v]) => `${esc(k)} ×${v}`).join('、');
  // 判斷標準：同步要穩（別人的更新幾秒內看到）；按按鈕在自己手機上是立即的，背景送出慢一點可以接受
  const good = okr >= 99 && p95 < 4000 && (!lt.latM.length || m95 < 8000), fair = okr >= 97 && p95 < 8000;
  const verdict = lt.run ? `測試中… ${Math.round(el)} / ${lt.sec} 秒` :
    good ? `✓ ${lt.n} 支手機同時使用沒問題。` : fair ? `△ 撐得住，但偶爾會慢：別人的更新可能要多等幾秒才看到。按下的按鈕不會遺失。請截圖給開發者看。` : `✗ 後端太忙或常失敗。請截圖給開發者看。`;
  return `<p><b class="${lt.run ? '' : good ? '' : 'warn'}">${verdict}</b></p>
    <ul><li>請求 ${n} 次（每秒 ${el ? (n / el).toFixed(1) : 0} 次）、成功率 <b>${okr.toFixed(1)}%</b></li>
    <li>同步（看別人的更新）：一般 ${(p50 / 1000).toFixed(1)} 秒、最慢的 5% ${(p95 / 1000).toFixed(1)} 秒</li>
    ${lt.latM.length ? `<li>按按鈕送出（自己手機上是立即變色，這是背景送到試算表的時間）：一般 ${(pct(lt.latM, .5) / 1000).toFixed(1)} 秒、最慢的 5% ${(m95 / 1000).toFixed(1)} 秒</li>` : ''}
    <li>全部請求中最慢 ${(mx / 1000).toFixed(1)} 秒</li>
    ${lt.marks ? `<li>模擬按鈕 ${lt.marked} 次${lt.run ? '' : '。測完請按上面的「清除所有勾選」'}</li>` : ''}
    ${errs ? `<li class="warn">錯誤：${errs}${lt.bad && okr >= 99 ? '（偶發一兩次是正常的網路波動；真正的手機會自動重送，按下的按鈕不會遺失）' : ''}</li>` : ''}</ul>
    ${lt.hid ? '<p class="muted">測試途中切換到別的分頁或縮小了視窗，瀏覽器會放慢計時，所以「每秒幾次」會偏低。想看準確數字，測試時請停在這個分頁。</p>' : ''}`;
}
function showLoad() { const b = $('#ltbox'); if (b) b.innerHTML = loadReport(); }
function bindLoad() {
  const go = $('#ltgo'); if (!go) return;
  $('#ltn').onchange = e => (lt.n = Math.max(1, Math.min(60, +e.target.value || 30)));
  $('#lts').onchange = e => (lt.sec = Math.max(20, Math.min(300, +e.target.value || 60)));
  $('#ltm').onchange = e => (lt.marks = e.target.checked);
  $('#lth').onchange = e => (lt.heavy = e.target.value === '1');
  $('#ltstop').onclick = () => (lt.stop = true);
  go.onclick = () => runLoad();
}
async function runLoad() {
  Object.assign(lt, { run: true, stop: false, t0: Date.now(), t1: 0, lat: [], latM: [], ok: 0, bad: 0, errs: {}, marked: 0, hid: false });
  render();
  const end = lt.t0 + lt.sec * 1000, codes = windowBatches().flatMap(b => BY[b.id].map(a => a.code));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const phone = async i => {
    let v = ver, sv = boot.sv || 0, mine = '';
    await sleep(Math.random() * 4000);
    while (Date.now() < end && !lt.stop) {
      let ops = [];
      if (lt.marks && codes.length && Math.random() < (lt.heavy ? 0.2 : 0.07)) {   // 每支手機約每 60 秒（加重：20 秒）按一次
        if (mine) { ops = [{ id: uid(), code: mine, s: '', by: '壓力測試' + (i + 1), t: new Date().toISOString() }]; mine = ''; }
        else { mine = codes[Math.floor(Math.random() * codes.length)]; ops = [{ id: uid(), code: mine, s: 'out', by: '壓力測試' + (i + 1), t: new Date().toISOString() }]; }
      }
      const t = performance.now();
      try {
        const r = ops.length ? await call({ a: 'poll', k: cfg.key, v, sv, ops }, true) : await call({ a: 'poll', k: cfg.key, v, sv });
        if (!r.ok) throw new Error(r.err || '失敗');
        if (ops.length && !r.marked) { const m = await call({ a: 'mark', k: cfg.key, ops }, true); if (!m.ok) throw new Error(m.err); }
        (ops.length ? lt.latM : lt.lat).push(performance.now() - t); lt.ok++; lt.marked += ops.length; v = r.ver; if (r.sv) sv = r.sv;
      } catch (e) {
        lt.bad++; const k = /Failed to fetch|NetworkError|Load failed/i.test(e.message) ? '連線失敗或被擋（可能是同時太多）' : String(e.message).slice(0, 60); lt.errs[k] = (lt.errs[k] || 0) + 1;
      }
      await sleep(3500 + Math.random() * 1500);
    }
  };
  const onHide = () => { if (document.hidden) lt.hid = true; };
  document.addEventListener('visibilitychange', onHide);
  const tick = setInterval(showLoad, 1000);
  await Promise.all(Array.from({ length: lt.n }, (_, i) => phone(i)));
  clearInterval(tick); document.removeEventListener('visibilitychange', onHide); lt.run = false; lt.t1 = Date.now(); render(); sync();
}

/* ---------- Excel 座位表上傳 ---------- */
let gridDraft = null;   // { file, sheets:{name: rows}, pick, rows, report }
const normSeat = v => String(v ?? '').trim().toUpperCase().replace(/[－–—‐−ー]/g, '-').replace(/\s+/g, '');
function loadXLSX() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; s.onload = ok; s.onerror = () => no(new Error('讀取 Excel 的元件載入失敗，請確認網路')); document.head.appendChild(s); });
}
function checkGrid(rows) {
  // 統一號碼寫法，並核對：哪些受獎人的席位不在座位表上、哪些重複
  const clean = rows.map(r => r.map(v => { const n = normSeat(v); return M.CODE_RE.test(n) ? n : String(v ?? '').trim(); }));
  const seen = {}, dup = new Set();
  clean.flat().forEach(v => { if (M.CODE_RE.test(v)) { if (seen[v]) dup.add(v); seen[v] = 1; } });
  // 座位表上填席位號碼或任何一個獎項編號都算找得到這個人
  const need = D.people;
  const missing = need.filter(p => !seen[p.seat] && !p.codes.some(c => seen[c])).map(p => p.seat).sort(M.cmpCode);
  const extra = Object.keys(seen).filter(s => !pidOfCode(s)).sort(M.cmpCode);
  // 去掉最後面整列、整欄都空白的部分
  let h = clean.length; while (h && clean[h - 1].every(v => !v)) h--;
  let w = Math.max(0, ...clean.slice(0, h).map(r => { let i = r.length; while (i && !r[i - 1]) i--; return i; }));
  const trimmed = clean.slice(0, h).map(r => Array.from({ length: w }, (_, i) => r[i] || ''));
  return { rows: trimmed, seats: Object.keys(seen).length, missing, extra, dup: [...dup].sort(M.cmpCode), need: need.length };
}
async function readGridFile(file) {
  await loadXLSX();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheets = {};
  wb.SheetNames.forEach(n => (sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '', blankrows: true })));
  const count = n => sheets[n].flat().filter(v => M.CODE_RE.test(normSeat(v))).length;
  const pick = wb.SheetNames.slice().sort((a, b) => count(b) - count(a))[0];   // 自動選座位號碼最多的分頁
  return { file: file.name, sheets, counts: Object.fromEntries(wb.SheetNames.map(n => [n, count(n)])), pick };
}
/* ---------- 用 Excel 更新受獎資料：讀檔 → 和現在比對 → 確認後寫入試算表並發布給所有手機 ---------- */
let dataDraft = null;   // { file, sheets, skipped, report }
const isAwardSheet = n => n === '總表' || /^[A-Z]-/.test(n);
async function readDataFile(file) {
  await loadXLSX();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheets = {}, skipped = [];
  wb.SheetNames.forEach(n => {
    const name = n.trim();
    if (isAwardSheet(name)) sheets[name] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '', blankrows: true });
    else skipped.push(n);
  });
  if (!Object.keys(sheets).length) throw new Error('找不到受獎分頁（分頁名稱要是「總表」或英文字母加「-」開頭，例如「B-優秀分會」）');
  return { file: file.name, sheets, skipped, report: compareData(sheets) };
}
function compareData(newSheets) {
  // 和試算表其他（沒上傳的）分頁合起來算，才是更新後的完整樣子
  const merged = Object.assign({}, boot.sheets, newSheets);
  let N;
  try { N = M.build(merged); } catch (e) { return { error: '這份 Excel 的格式讀不懂：' + (e.message || e) }; }
  const oldA = A, newA = {}; N.awards.forEach(a => (newA[a.code] = a));
  const added = Object.keys(newA).filter(c => !oldA[c]).sort(M.cmpCode);
  const removed = Object.keys(oldA).filter(c => !newA[c]).sort(M.cmpCode);
  const changed = [];
  Object.keys(newA).filter(c => oldA[c]).sort(M.cmpCode).forEach(c => {
    const o = oldA[c], n = newA[c], d = [];
    if ((o.name || '') !== (n.name || '')) d.push(`姓名 ${o.name || '（空白）'}→${n.name || '（空白）'}`);
    if ((o.seat || '') !== (n.seat || '')) d.push(`席位 ${o.seat}→${n.seat}`);
    if ((o.unit || '') !== (n.unit || '')) d.push(`單位 ${o.unit || '（空白）'}→${n.unit || '（空白）'}`);
    if (d.length) changed.push(c + '：' + d.join('，'));
  });
  const markedGone = removed.filter(c => st[c]);
  const kept = Object.keys(boot.sheets || {}).filter(n => isAwardSheet(n) && !newSheets[n]);
  return { N, added, removed, changed, markedGone, kept, newSheets: Object.keys(newSheets) };
}
function dataPanel() {
  let h = `<h3>用 Excel 更新受獎資料</h3>
    <p class="muted">上傳最新的拉班總表 Excel（和原本的格式一樣）。系統會先和現在的資料比對，列出新增、刪除、改了什麼；確認後才寫入試算表，所有手機自動更新，已按的紀錄保留。舊資料會先備份成雲端硬碟裡的一份試算表。</p>
    <div class="row"><label class="btn pri" style="cursor:pointer">上傳拉班總表 Excel<input type="file" id="df" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" hidden></label><span class="muted" id="dfs"></span></div>`;
  if (!dataDraft) return h;
  const r = dataDraft.report;
  if (r.error) return h + `<p class="warn">${esc(r.error)}</p><div class="tools"><button class="btn" id="dc">取消</button></div>`;
  const N = r.N, row = (l, t, cls = '') => l.length ? `<li class="${cls}">${t} <b>${l.length}</b>：${listOut(l, 20)}</li>` : '';
  h += `<div class="panel" style="background:var(--bg);border:1px solid var(--line)"><b>${esc(dataDraft.file)}</b>
    <ul>
      <li>讀到 ${r.newSheets.length} 個受獎分頁：${listOut(r.newSheets, 20)}</li>
      ${dataDraft.skipped.length ? `<li class="muted">略過（不是受獎分頁）：${listOut(dataDraft.skipped, 10)}</li>` : ''}
      ${r.kept.length ? `<li class="muted">試算表上這些分頁不在 Excel 裡，會保留不動：${listOut(r.kept, 10)}</li>` : ''}
      <li>更新後：<b>${N.batches.length}</b> 梯、<b>${N.awards.length}</b> 人次、<b>${N.people.length}</b> 位受獎人（現在 ${D.batches.length} 梯、${D.awards.length} 人次、${D.people.length} 位）</li>
      ${row(r.added, '新增人次')}
      ${row(r.removed, '刪除人次', 'warn')}
      ${row(r.changed, '資料有改', '')}
      ${r.markedGone.length ? `<li class="warn">這些人已經按過「已到授獎區／找不到」，但新資料裡沒有他們的編號，紀錄會對不上：${listOut(r.markedGone, 20)}</li>` : ''}
      ${!r.added.length && !r.removed.length && !r.changed.length ? '<li>受獎人的編號、姓名、席位、單位都沒有變動。</li>' : ''}
      <li class="${N.issues.length ? 'warn' : ''}">資料待確認 ${N.issues.length} 項${N.issues.length ? '：' + listOut(N.issues.map(i => i.type + '｜' + i.detail), 8) : ' ✓'}</li>
    </ul>
    <div class="tools"><button class="btn pri" id="du">確認更新並發布給所有手機</button><button class="btn" id="dc">取消</button></div>
    <p class="muted">${N.awards.length < D.awards.length * 0.5 ? '<b class="warn">注意：更新後的人次比現在少一半以上，請確認是不是選錯檔案。</b> ' : ''}典禮進行中請盡量不要更新。</p></div>`;
  return h;
}
function bindData() {
  const df = $('#df'); if (!df) return;
  df.onchange = async () => {
    const f = df.files[0]; if (!f) return;
    const tip = $('#dfs'); if (tip) tip.textContent = '讀取中…';
    try { dataDraft = await readDataFile(f); render(); }
    catch (e) { const m = '讀不到這個檔案：' + (e.message || '請確認是 Excel 檔'); const x = $('#dfs'); if (x) x.textContent = m; toast(m); }
  };
  const dc = $('#dc'); if (dc) dc.onclick = () => { dataDraft = null; render(); };
  const du = $('#du'); if (du) du.onclick = async () => {
    du.disabled = true; du.textContent = '寫入試算表中…（約 10–30 秒）';
    try {
      const r = await call({ a: 'uploadData', k: cfg.key, sheets: dataDraft.sheets }, true);
      if (!r.ok) throw new Error({ admin_only: '這組碼沒有後台權限', bad_action: '試算表上的 Apps Script 是舊版，請部署新版本', no_award_sheets: '找不到受獎分頁' }[r.err] || r.err);
      dataDraft = null; await reloadData(true); render();
      toast(`受獎資料已更新並發布：${D.batches.length} 梯、${D.awards.length} 人次`);
      if (r.backup) resetMsg = '舊資料已備份：雲端硬碟裡的「拉班資料備份_…」試算表。';
      showRs();
    } catch (e) { du.disabled = false; du.textContent = '再試一次'; toast('更新失敗：' + (e.message || '請確認網路')); }
  };
}
const listOut = (l, n = 30) => l.slice(0, n).map(esc).join('、') + (l.length > n ? ` …等 ${l.length} 個` : '');
function gridPanel() {
  const cur = boot.grid ? new Set(boot.grid.flat().map(v => String(v).trim()).filter(v => M.CODE_RE.test(v))).size : 0;
  let h = `<p class="muted">${boot.grid ? `目前的座位表：${cur} 個座位（存在試算表「席位圖」分頁）。` : '還沒有座位表。'}</p>
    <p class="muted">格式：一個格子一張椅子，填座位號碼（例如 B-12-9，和識別證一樣）；舞台、走道、出入口直接打字當標示；空位留白。</p>
    <div class="row"><label class="btn pri" style="cursor:pointer">上傳 Excel 座位表<input type="file" id="gf" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv" hidden></label>
    <button class="btn" id="gt">下載範本（所有席位）</button><span class="muted" id="gfs"></span></div>`;
  if (gridDraft) {
    const r = gridDraft.report, names = Object.keys(gridDraft.sheets);
    h += `<div class="panel" style="background:var(--bg);border:1px solid var(--line)"><b>${esc(gridDraft.file)}</b>
      ${names.length > 1 ? `<div class="row" style="margin-top:6px"><span class="muted">使用分頁</span><select id="gs">${names.map(n => `<option value="${esc(n)}" ${n === gridDraft.pick ? 'selected' : ''}>${esc(n)}（${gridDraft.counts[n]} 個座位）</option>`).join('')}</select></div>` : ''}
      <ul>
        <li>找到 <b>${r.seats}</b> 個座位，${r.rows.length} 列 × ${r.rows[0] ? r.rows[0].length : 0} 欄。</li>
        <li class="${r.missing.length ? 'warn' : ''}">${r.missing.length ? `有 ${r.missing.length} 位受獎人的席位不在座位表上（席位圖上會找不到）：${listOut(r.missing)}` : `${r.need} 位受獎人的席位都在座位表上 ✓`}</li>
        ${r.dup.length ? `<li class="warn">重複的號碼（同一號出現兩次以上）：${listOut(r.dup)}</li>` : ''}
        ${r.extra.length ? `<li class="muted">座位表上有、但拉班表沒有對應受獎人（例如來賓席，不影響）：${listOut(r.extra, 15)}</li>` : ''}
      </ul>
      <div class="mapbox" style="max-height:40svh"><table class="grid" style="--cw:56px;--cf:11px">${r.rows.slice(0, 80).map(row => '<tr>' + row.map(v => M.CODE_RE.test(v) ? `<td class="s ${pidOfCode(v) ? '' : 'none'}" title="${esc(v)}">${esc(v)}</td>` : v ? `<td class="l">${esc(v)}</td>` : '<td></td>').join('') + '</tr>').join('')}</table></div>
      ${r.rows.length > 80 ? '<p class="muted">預覽只顯示前 80 列。</p>' : ''}
      <div class="tools"><button class="btn pri" id="gu" ${r.seats ? '' : 'disabled'}>${r.missing.length || r.dup.length ? '仍要使用這份座位表' : '確認使用這份座位表'}</button><button class="btn" id="gc">取消</button></div>
      <p class="muted">確認後會寫入試算表「席位圖」分頁（舊的會先備份），所有人的手機會自動更新。</p></div>`;
  }
  return h;
}
function bindGridPanel(post) {
  const gf = $('#gf'); if (!gf) return;
  const tip = $('#gfs');
  gf.onchange = async () => {
    const f = gf.files[0]; if (!f) return;
    tip.textContent = '讀取中…'; 
    try { gridDraft = await readGridFile(f); gridDraft.report = checkGrid(gridDraft.sheets[gridDraft.pick]); render(); }
    catch (e) { const m = '讀不到這個檔案：' + (e.message || '請確認是 Excel 檔'); const x = $('#gfs'); if (x) x.textContent = m; toast(m); }
  };
  const gs = $('#gs'); if (gs) gs.onchange = e => { gridDraft.pick = e.target.value; gridDraft.report = checkGrid(gridDraft.sheets[gridDraft.pick]); render(); };
  const gc = $('#gc'); if (gc) gc.onclick = () => { gridDraft = null; render(); };
  const gu = $('#gu'); if (gu) gu.onclick = async () => {
    gu.disabled = true; gu.textContent = '上傳中…';
    try {
      const r = await call({ a: 'uploadGrid', k: cfg.key, rows: gridDraft.report.rows }, true);
      if (!r.ok) throw new Error(r.err);
      applyState(r); gridDraft = null; render(); toast('座位表已更新，所有人的手機會自動同步');
    } catch (e) { gu.disabled = false; gu.textContent = '再試一次'; toast('上傳失敗，請確認網路'); }
  };
  $('#gt').onclick = async () => {
    try {
      await loadXLSX();
      // 範本：每個席位群組一列，照號碼排好；工作人員再依會場實際位置剪貼調整
      const rows = [['', '', '', '舞台'], []].concat(seatGroups().map(g => [g + ' 排'].concat(GSEATS[g])));
      const ws = XLSX.utils.aoa_to_sheet(rows), wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '席位圖');
      const blob = new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '席位圖範本.xlsx'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { toast('範本產生失敗：' + (e.message || '')); }
  };
}
function staffLink() {
  const base = location.href.split('#')[0].split('?')[0].replace(/admin\.html$/, '');
  return cfg.api === 'demo' ? base + '（示範模式）' : base + '?api=' + cfg.api;
}
async function uploadMap(file) {
  if (!file) return;
  const tip = $('#mfs'); tip.textContent = '處理中…';
  try {
    let canvas;
    if (file.type === 'application/pdf') {
      if (!window.pdfjsLib) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise, page = await pdf.getPage(1);
      const vp0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: Math.min(4, 2400 / vp0.width) });
      canvas = document.createElement('canvas'); canvas.width = vp.width; canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    } else {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = URL.createObjectURL(file); });
      const k = Math.min(1, 2400 / Math.max(img.width, img.height));
      canvas = document.createElement('canvas'); canvas.width = img.width * k; canvas.height = img.height * k;
      const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(img, 0, 0, canvas.width, canvas.height);
    }
    const url = canvas.toDataURL('image/jpeg', 0.82);
    tip.textContent = `上傳中（${Math.round(url.length * 0.75 / 1024)} KB）…`;
    const r = await call({ a: 'uploadMap', k: cfg.key, mime: 'image/jpeg', b64: url.split(',')[1] }, true);
    if (!r.ok) throw new Error(r.err);
    mapImg = { file: r.file, src: url }; save('lb-map', mapImg);
    boot.settings.mapType = '圖片'; boot.settings.mapFile = r.file; markG = seatGroups()[0]; render(); toast('席位圖已上傳，開始標位置吧');
  } catch (e) { tip.textContent = '上傳失敗：' + (e.message || '請換一個檔案'); }
}
function toast(msg) {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.style.cssText = 'position:fixed;left:50%;top:calc(84px + env(safe-area-inset-top,0px));transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:10px 18px;border-radius:99px;font-size:15px;z-index:20;max-width:90vw;text-align:center'; document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 2600);
}

/* ---------- 登入 ---------- */
async function showLogin(msg) {
  $('#hdr').hidden = true;
  const demo = await ensureDemo();
  $('#main').innerHTML = `<form class="login" id="lf"><h2>${MODE === 'admin' ? '拉班後台' : '拉班夥伴'}</h2>${MODE === 'admin' ? '<p class="muted">只限組長與管理者。拉班人員請用一般的拉班夥伴連結。</p>' : ''}
    ${msg ? `<p class="warn">${esc(msg)}</p>` : ''}
    ${!cfg.api || cfg.api === 'demo' ? `<label class="muted">系統網址（請向典禮組索取，或直接開啟他們給的連結）<input id="api" style="font-size:15px;letter-spacing:0;text-align:left" value="${esc(cfg.api === 'demo' ? '' : cfg.api || '')}" placeholder="https://script.google.com/macros/s/…/exec"></label>` : ''}
    <label class="muted">${MODE === 'admin' ? '管理碼' : '活動碼'}<input id="key" inputmode="numeric" autocomplete="off" value=""></label>
    <button class="btn pri" style="justify-content:center;min-height:52px;font-size:18px">進入</button>
    ${demo ? `<button type="button" class="btn" id="demo" style="justify-content:center">示範模式（資料只在這台裝置）</button><p class="muted">示範模式${MODE === 'admin' ? '管理碼 22222222' : '活動碼 111111'}。示範資料的受獎人姓名都是假名（例如「王示一」），編號與席位照實際拉班表。</p>${MODE === 'staff' ? '<a class="btn" href="admin.html" style="justify-content:center">示範：開啟組長後台（另一個網址）</a>' : '<a class="btn" href="index.html" style="justify-content:center">示範：回拉班人員畫面</a>'}` : ''}
  </form>`;
  $('#lf').onsubmit = async e => { e.preventDefault();
    const api = $('#api') ? $('#api').value.trim() : cfg.api;
    if (!api) return showLogin('請填系統網址');
    cfg.api = api; cfg.key = $('#key').value.trim(); save('lb-cfg', cfg); start(true); };
  const d = $('#demo'); if (d) d.onclick = () => { cfg.api = 'demo'; cfg.key = $('#key').value.trim() || (MODE === 'admin' ? '22222222' : '111111'); save('lb-cfg', cfg); start(true); };
}
function pickName() {
  const names = (boot.staff || []).map(s => s.name).filter(Boolean);
  $('#sheet').innerHTML = `<h3>你是哪一位？</h3><p class="muted">選自己的名字，按下的按鈕會記上你的名字${sameScreen() ? '' : '；有分工時，「我的任務」只顯示你負責的部分'}。</p>
    <div class="chips" style="max-height:none">${names.map(n => `<button class="btn ${n === cfg.me ? 'on' : ''}" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>
    <form id="nf" class="row" style="margin-top:14px"><input id="nn" placeholder="不在名單上？輸入姓名" style="flex:1"><button class="btn pri">確定</button></form>`;
  $$('[data-n]').forEach(b => b.onclick = () => setMe(b.dataset.n));
  $('#nf').onsubmit = e => { e.preventDefault(); const v = $('#nn').value.trim(); if (v) setMe(v); };
  if (!$('#dlg').open) $('#dlg').showModal();
}
function setMe(n) { cfg.me = n; save('lb-cfg', cfg); $('#dlg').close(); location.hash = 'mine'; render(); }
function logout(msg) { cfg = { api: cfg.api }; save('lb-cfg', cfg); ['lb-boot', 'lb-ops', 'lb-ver', 'lb-map'].forEach(k => localStorage.removeItem(LK(k))); boot = D = null; showLogin(msg); }

async function start(fresh) {
  if (cfg.api === 'demo' && !(await ensureDemo())) { cfg.api = ''; save('lb-cfg', cfg); }
  if (!cfg.api || !cfg.key) return showLogin();
  const cached = load('lb-boot');
  if (cached && !fresh) { applyBoot(cached); cfg.role = cached.role; if (MODE === 'admin' && cfg.role !== 'admin') return logout(); rebuildStatus(); render(); sync(); if (S().mapType === '圖片' && !mapImg) fetchMap(); return; }
  $('#main').innerHTML = '<p class="empty">下載拉班資料中…</p>';
  try {
    const r = await call({ a: 'boot', k: cfg.key });
    if (!r.ok) return showLogin(r.err === 'bad_code' ? '活動碼不正確' : '讀取失敗：' + r.err);
    serverOps = r.ops || []; ver = r.ver || 0; delete r.ops;
    if (MODE === 'admin' && r.role !== 'admin') { cfg.key = ''; save('lb-cfg', cfg); return showLogin('這組碼沒有後台權限，請輸入管理碼'); }
    cfg.role = r.role; if (MODE === 'admin') cfg.me = r.adminName || '管理者'; save('lb-cfg', cfg);
    applyBoot(r); saveBoot(); save('lb-ops', serverOps); save('lb-ver', ver);
    rebuildStatus(); online = true;
    if (S().mapType === '圖片' && (!mapImg || mapImg.file !== S().mapFile)) fetchMap();
    if (!cfg.me && MODE === 'staff') pickName();
    render(); sync();
  } catch (e) {
    if (cached) { applyBoot(cached); rebuildStatus(); online = false; render(); sync(); toast('目前離線，先用手機裡的資料'); }
    else showLogin('連不上系統，請確認網址與網路');
  }
}

let qt; $('#q').oninput = () => { clearTimeout(qt); qt = setTimeout(render, 120); };
$('#q').onsearch = () => render();
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost') && !/claude|claudeusercontent/.test(location.hostname)) navigator.serviceWorker.register('sw.js').catch(() => {});
start(false);
}
