/**
 * 拉班夥伴 — Google 試算表後端（Apps Script Web App）
 *
 * 安裝：試算表 → 擴充功能 → Apps Script → 貼上本檔 → 執行 setup() 一次 →
 *       部署 → 新增部署作業 → 網頁應用程式（執行身分：我；存取權：所有人）
 * 詳見 docs/SETUP.md
 *
 * 試算表分頁：
 *   總表、A-…、B-…（原本的拉班表，照舊維護）
 *   _設定        活動碼、管理碼、目前梯次、提前梯數、席位圖類型、席位圖檔案ID、分工模式（分工／同一畫面）、
 *                會場設定（自動配位的區塊與保留座 JSON）、席位調整（手動調整 JSON）、席位調整版本、
 *                發佈會場設定／發佈席位調整／發佈時間／發佈人（拉班夥伴看到的席位圖；後台按「發佈給拉班夥伴」才更新）
 *   _管理者      姓名 | 管理碼            （組長／管理者，每人一組碼；刪掉那列就停用）
 *   _工作人員    姓名 | 方式(梯次/區域) | 範圍(逗號分隔)
 *   _區域        區域名稱 | 席位群組(逗號分隔，例如 B-1,B-2)
 *   _席位座標    群組 | x1 | y1 | x2 | y2   （圖片席位圖：每排第一個、最後一個座位，0~1）
 *   _狀態        時間 | 編號 | 狀態 | 人員 | opId   （每按一次按鈕記一列，永不刪除，可追溯）
 *   席位圖       （選用）Excel 式座位表：格子填席位號碼，其他文字當標示（舞台、走道…）
 */

const SH = { set: '_設定', mgr: '_管理者', staff: '_工作人員', zone: '_區域', pts: '_席位座標', log: '_狀態', grid: '席位圖' };
const DEFAULTS = [['活動碼', ''], ['管理碼', ''], ['目前梯次', ''], ['提前梯數', '3'], ['席位圖類型', '無'], ['席位圖檔案ID', ''], ['分工模式', '分工']];

/** 第一次安裝時執行：建立後台分頁、產生活動碼與管理碼 */
function setup() {
  const ss = SpreadsheetApp.getActive();
  const mk = (name, head) => { let sh = ss.getSheetByName(name); if (!sh) { sh = ss.insertSheet(name); sh.appendRow(head); sh.setFrozenRows(1); } return sh; };
  const set = mk(SH.set, ['項目', '值']);
  const have = set.getDataRange().getValues().map(r => r[0]);
  DEFAULTS.forEach(([k, v]) => { if (!have.includes(k)) set.appendRow([k, v]); });
  const rnd = n => String(Math.floor(Math.random() * Math.pow(10, n))).padStart(n, '0');
  const s = readSettings_();
  if (!s['活動碼']) writeSetting_('活動碼', rnd(6));
  if (!s['管理碼']) writeSetting_('管理碼', rnd(8));
  const mgr = mk(SH.mgr, ['姓名', '管理碼']);
  if (mgr.getLastRow() < 2) mgr.appendRow(['總管理者', readSettings_()['管理碼']]);
  mgr.getRange('B:B').setNumberFormat('@');
  mk(SH.staff, ['姓名', '方式', '範圍']);
  mk(SH.zone, ['區域名稱', '席位群組']);
  mk(SH.pts, ['群組', 'x1', 'y1', 'x2', 'y2']);
  mk(SH.log, ['時間', '編號', '狀態', '人員', 'opId']).getRange('A:E').setNumberFormat('@');
  bump_('sv'); CacheService.getScriptCache().removeAll(['ver', 'ops']);
  const f = readSettings_();
  Logger.log('活動碼（給工作人員）：' + f['活動碼'] + '　管理碼（後台）：' + f['管理碼']);
}

/* ---------------- HTTP ---------------- */
function doGet(e) { return handle_(e.parameter || {}); }
function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, err: 'bad_json' }); }
  return handle_(body);
}

// 一次請求只向快取讀一次（版本號、設定、紀錄版本、最近紀錄一起拿），省下好幾次來回
let PRE_ = null;
function cget_(k) {
  if (PRE_) return k in PRE_ ? PRE_[k] : null;
  return CacheService.getScriptCache().get(k);
}
function handle_(p) {
  try {
    PRE_ = CacheService.getScriptCache().getAll(['sv', 'auth', 'ver', 'ops']);
    // 設定與管理碼放快取 30 秒：30 支手機每幾秒同步一次，不必每次都去讀試算表
    const a = auth_(), s = a.s;   // auth_ 先讀版本號再讀設定，避免拿到「新版本號＋舊設定」
    const k = String(p.k || '').trim();
    // 管理碼：_設定 的總管理碼，或 _管理者 分頁裡任何一位組長的碼
    const mgr = k ? a.mgrs.find(r => String(r[1]).trim() === k) : null;
    const isMaster = k && k === String(s['管理碼']).trim();
    const role = mgr || isMaster ? 'admin' : k && k === String(s['活動碼']).trim() ? 'staff' : '';
    if (!role) return out_({ ok: false, err: 'bad_code' });
    const adminName = mgr ? mgr[0] : isMaster ? '總管理者' : '';
    const need = r => { if (r === 'admin' && role !== 'admin') throw new Error('admin_only'); };
    switch (p.a) {
      case 'boot': return out_(Object.assign({ ok: true, role, adminName, sheets: readAwardSheets_() }, state_(s, a.sv), statusAll_()));
      case 'poll': {   // 有待傳的按鈕就順便寫入，一次來回完成「送出＋同步」
        let ops = p.ops; if (typeof ops === 'string') { try { ops = JSON.parse(ops); } catch (e) { ops = null; } }
        if (Array.isArray(ops) && ops.length) { mark_(ops); PRE_ = null; }   // 剛寫入，快取已變，改為直接讀
        return out_(Object.assign(poll_(Number(p.v || 0), Number(p.sv || 0), s, a.sv), { marked: true }));
      }
      case 'mark': return out_(mark_(p.ops || []));
      case 'map': return out_(mapImage_(s));
      case 'admin': need('admin'); return out_(adminSave_(p.set || {}, adminName));
      case 'uploadMap': need('admin'); return out_(uploadMap_(p.mime, p.b64));
      case 'uploadGrid': need('admin'); return out_(uploadGrid_(p.rows, adminName));
      case 'uploadData': need('admin'); return out_(uploadData_(p.sheets, adminName));
      case 'reset': need('admin'); return out_(reset_());
      default: return out_({ ok: false, err: 'bad_action' });
    }
  } catch (err) { return out_({ ok: false, err: String(err.message || err) }); }
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------------- 讀取 ---------------- */
function readAwardSheets_() {
  const o = {};
  SpreadsheetApp.getActive().getSheets().forEach(sh => {
    const n = sh.getName();
    if (n === '總表' || /^[A-Z]-/.test(n)) o[n] = sh.getDataRange().getDisplayValues();
  });
  return o;
}
function readGrid_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SH.grid);
  return sh ? sh.getDataRange().getDisplayValues() : null;
}
function readSettings_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SH.set);
  const o = {}; if (sh) sh.getDataRange().getDisplayValues().slice(1).forEach(r => (o[r[0]] = r[1]));
  return o;
}
function auth_() {
  const sv = sv_(), c = CacheService.getScriptCache(), hit = cget_('auth');
  if (hit) { const a = JSON.parse(hit); if (a.sv === sv) return a; }
  // 設定改過（版本號變了）就重讀；版本號在讀試算表「之前」取得，所以快取裡的設定一定不比版本號舊
  const a = { sv, s: readSettings_(), mgrs: rows_(SH.mgr).map(r => [r[0], r[1]]) };
  try { c.put('auth', JSON.stringify(a), 30); } catch (e) { /* 會場設定很大、超過快取上限（100KB）時就不快取，改為每次讀試算表 */ }
  return a;
}
function sv_() {
  const c = CacheService.getScriptCache(), hit = cget_('sv');
  if (hit !== null) return Number(hit);
  const v = Number(PropertiesService.getScriptProperties().getProperty('sv') || 0);
  c.put('sv', String(v), 21600); return v;
}
function writeSetting_(k, v) {
  const sh = SpreadsheetApp.getActive().getSheetByName(SH.set);
  const rows = sh.getDataRange().getValues();
  // 以純文字寫入：時間、JSON、數字碼都原樣保存（不被試算表自動轉成日期或科學記號）
  for (let i = 1; i < rows.length; i++) if (rows[i][0] === k) { sh.getRange(i + 1, 2).setNumberFormat('@').setValue(String(v)); return; }
  sh.appendRow([k, '']); sh.getRange(sh.getLastRow(), 2).setNumberFormat('@').setValue(String(v));
}
function rows_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  return sh ? sh.getDataRange().getDisplayValues().slice(1).filter(r => r[0]) : [];
}
const list_ = v => String(v || '').split(/[,，、\s]+/).filter(Boolean);
function state_(s, svIn) {
  // 後台一改設定，30 支手機會在幾秒內同時來拿新設定：分工、區域、座位表這些較大的資料同一版只讀一次試算表
  const c = CacheService.getScriptCache(), sv = svIn == null ? sv_() : svIn, key = 'heavy_' + sv;
  let heavy = null;
  const hit = c.get(key);
  if (hit) heavy = JSON.parse(hit);
  else {
    heavy = {
      staff: rows_(SH.staff).map(r => ({ name: r[0], mode: r[1] === '區域' ? 'zone' : 'batch', scope: list_(r[2]) })),
      zones: rows_(SH.zone).map(r => ({ name: r[0], groups: list_(r[1]) })),
      grid: readGrid_(),
      points: rows_(SH.pts).map(r => ({ g: r[0], x1: +r[1], y1: +r[2], x2: +r[3], y2: +r[4] })),
    };
    try { c.put(key, JSON.stringify(heavy), 600); } catch (e) { /* 超過快取大小就不存 */ }
  }
  return Object.assign({
    sv,
    dv: Number(PropertiesService.getScriptProperties().getProperty('dv') || 0),   // 受獎資料版本：後台按「重新讀取試算表」就 +1，手機自動重抓
    settings: { current: s['目前梯次'] || '', ahead: Number(s['提前梯數'] || 3), mapType: s['席位圖類型'] || '無', mapFile: s['席位圖檔案ID'] || '', split: s['分工模式'] === '同一畫面' ? '同一畫面' : '分工',
      hall: s['會場設定'] || '', moves: s['席位調整'] || '', movesRev: Number(s['席位調整版本'] || 0),
      pubHall: s['發佈會場設定'] || '', pubMoves: s['發佈席位調整'] || '', pubAt: s['發佈時間'] || '', pubBy: s['發佈人'] || '' },
  }, heavy);
}
function bump_(key) {
  PRE_ = null;
  const p = PropertiesService.getScriptProperties();
  const v = Number(p.getProperty(key) || 0) + 1; p.setProperty(key, String(v));
  CacheService.getScriptCache().putAll({ [key]: String(v) }, 21600); CacheService.getScriptCache().remove('auth');
  return v;
}

/* ---------------- 狀態（勾選紀錄） ---------------- */
function logRows_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SH.log);
  const n = sh.getLastRow() - 1;
  return n > 0 ? sh.getRange(2, 1, n, 5).getDisplayValues() : [];
}
const op_ = r => ({ t: r[0], code: r[1], s: r[2], by: r[3], id: r[4] });
function statusAll_() {
  const rows = logRows_();
  return { ver: rows.length, ops: rows.map(op_) };
}
function poll_(v, sv, s, curSv) {
  const c = CacheService.getScriptCache();
  const cv = cget_('ver');
  let ver, ops;
  if (cv === null) { const all = logRows_(); ver = all.length; c.put('ver', String(ver), 21600); ops = all.slice(Math.min(v, ver)).map(op_); }
  else ver = Number(cv);
  if (v > ver) {   // 後台清除過狀態（演練後重設）→ 要求手機整批重來
    return Object.assign({ ok: true, reset: true }, statusAll_(), state_(s, curSv));
  }
  if (ops) { /* 已讀 */ }
  else if (ver === v) ops = [];
  else {
    const cached = JSON.parse(cget_('ops') || 'null');   // {from, ops}
    if (cached && cached.from <= v) ops = cached.ops.slice(v - cached.from);
    else ops = logRows_().slice(v).map(op_);
  }
  const res = { ok: true, ver, ops };
  if (curSv !== sv) Object.assign(res, state_(s, curSv));
  return res;
}
function mark_(ops) {
  // 寫入要排隊（加鎖）。鎖裡面不碰試算表的讀取：用快取裡的「已寫到第幾列」分配列號，
  // 每筆一定寫到不同列（不會互相蓋掉），鎖只佔用零點幾秒，50 支手機同時按也不會排隊逾時。
  const valid = (ops || []).filter(o => o && o.id && /^[A-Z]-\d+-\d+$/.test(o.code) && ['out', 'miss', ''].includes(o.s));
  const c = CacheService.getScriptCache();
  if (!valid.length) { const v = c.get('ver'); return { ok: true, ver: v === null ? logRows_().length : Number(v) }; }
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const got = c.getAll(['ids', 'ops', 'ver', 'fmt']);
    const sh = SpreadsheetApp.getActive().getSheetByName(SH.log);
    if (!got.fmt) { sh.getRange('A:E').setNumberFormat('@'); c.put('fmt', '1', 21600); }   // 時間、編號存成文字，不被轉成日期
    let base;   // 目前已有幾筆紀錄（不含標題列）
    if (got.ver != null) base = Number(got.ver);
    else { SpreadsheetApp.flush(); base = sh.getLastRow() - 1; }   // 快取不見了才讀試算表
    // 防重送：離線補傳可能送兩次，以 opId 去重
    let seen;
    if (got.ids) seen = new Set(JSON.parse(got.ids));
    else {
      seen = new Set(); const n = Math.min(2000, base);
      if (n > 0) sh.getRange(base - n + 2, 5, n, 1).getDisplayValues().forEach(r => seen.add(r[0]));
    }
    const fresh = valid.filter(o => !seen.has(o.id));
    const rows = fresh.map(o => [String(o.t || new Date().toISOString()), o.code, o.s, String(o.by || '').slice(0, 30), o.id]);
    if (rows.length) { sh.getRange(base + 2, 1, rows.length, 5).setValues(rows); fresh.forEach(o => seen.add(o.id)); }
    const ver = base + rows.length;
    // 最近 400 筆放快取，讓 poll 不必讀試算表：快取接得上就直接接，接不上才讀最後 400 列
    const cached = got.ops ? JSON.parse(got.ops) : null;
    let tail;
    if (cached && cached.from + cached.ops.length === base) tail = cached.ops.concat(rows.map(op_)).slice(-400);
    else { SpreadsheetApp.flush(); const n = Math.min(400, ver); tail = n > 0 ? sh.getRange(ver - n + 2, 1, n, 5).getDisplayValues().map(op_) : []; }
    c.putAll({ ver: String(ver), ops: JSON.stringify({ from: ver - tail.length, ops: tail }), ids: JSON.stringify([...seen].slice(-2000)) }, 21600);
    return { ok: true, ver };
  } finally { lock.releaseLock(); }
}

/* ---------------- 後台 ---------------- */
function adminSave_(set, who) {
  const ss = SpreadsheetApp.getActive();
  if (set.moves != null) {
    // 自動配位的手動調整：用版本號擋住「兩位組長同時調整、後存的蓋掉先存的」
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      const cur = Number(readSettings_()['席位調整版本'] || 0);
      if (Number(set.movesRev || 0) !== cur) return Object.assign({ ok: false, err: 'moves_conflict' }, state_(readSettings_()));
      let mv = {}; try { mv = JSON.parse(String(set.moves || '{}')); } catch (e) { throw new Error('bad_moves'); }
      const clean = {};
      Object.keys(mv || {}).forEach(k => { const v = mv[k]; if (/^[A-Z]-\d+-\d+$/.test(k) && v) clean[k] = { b: Math.max(0, v.b | 0), r: Math.max(1, v.r | 0), c: Math.max(1, v.c | 0) }; });
      writeSetting_('席位調整', JSON.stringify(clean));
      writeSetting_('席位調整版本', cur + 1);
    } finally { lock.releaseLock(); }
  }
  if (set.hall != null) { try { JSON.parse(String(set.hall)); } catch (e) { throw new Error('bad_hall'); } writeSetting_('會場設定', String(set.hall)); }
  if (set.publish) {
    // 把後台目前的會場與席位調整複製成「發佈版」，拉班夥伴的席位圖改看這一版
    const cur = readSettings_();
    writeSetting_('發佈會場設定', cur['會場設定'] || '');
    writeSetting_('發佈席位調整', cur['席位調整'] || '');
    writeSetting_('發佈時間', new Date().toISOString());
    writeSetting_('發佈人', who);
    writeSetting_('席位圖類型', '自動配位');
    ss.toast('席位圖由「' + who + '」發佈給拉班夥伴', '拉班夥伴', 5);
  }
  ss.toast('後台設定由「' + who + '」更新', '拉班夥伴', 5);
  if (set.current != null) writeSetting_('目前梯次', set.current);
  if (set.ahead != null) writeSetting_('提前梯數', Math.max(0, Math.min(20, Number(set.ahead) || 0)));
  if (set.mapType != null) writeSetting_('席位圖類型', set.mapType);
  if (set.split != null) writeSetting_('分工模式', set.split === '同一畫面' ? '同一畫面' : '分工');
  if (set.data) { bump_('dv'); ss.toast('受獎資料由「' + who + '」重新發布，所有手機會自動更新', '拉班夥伴', 5); }
  const replace = (name, head, rows) => {
    const sh = ss.getSheetByName(name); sh.clearContents(); sh.appendRow(head);
    if (rows.length) sh.getRange(2, 1, rows.length, head.length).setNumberFormat('@').setValues(rows);
  };
  if (set.staff) replace(SH.staff, ['姓名', '方式', '範圍'], set.staff.map(x => [x.name, x.mode === 'zone' ? '區域' : '梯次', (x.scope || []).join(',')]));
  if (set.zones) replace(SH.zone, ['區域名稱', '席位群組'], set.zones.map(z => [z.name, (z.groups || []).join(',')]));
  if (set.points) replace(SH.pts, ['群組', 'x1', 'y1', 'x2', 'y2'], set.points.map(p => [p.g, p.x1, p.y1, p.x2, p.y2].map(String)));
  bump_('sv');
  return Object.assign({ ok: true }, state_(readSettings_()));
}
/** 後台上傳拉班總表 Excel：先把現在的受獎分頁備份成一份新試算表，再整頁換成 Excel 的內容，最後通知所有手機重抓 */
function uploadData_(sheets, who) {
  const isAward = n => n === '總表' || /^[A-Z]-/.test(n);
  const names = Object.keys(sheets || {}).filter(n => isAward(n) && Array.isArray(sheets[n]));
  if (!names.length) throw new Error('no_award_sheets');
  if (names.length > 40) throw new Error('too_many_sheets');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActive();
    const stamp = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd_HHmm');
    // 1. 備份：舊的受獎分頁複製到雲端硬碟裡的一份新試算表（不放在這份裡，避免分頁越來越多）
    const olds = ss.getSheets().filter(sh => isAward(sh.getName()));
    let backupUrl = '';
    if (olds.length) {
      const bk = SpreadsheetApp.create('拉班資料備份_' + stamp);
      olds.forEach(sh => sh.copyTo(bk).setName(sh.getName()));
      bk.deleteSheet(bk.getSheets()[0]);   // 新試算表預設的空白分頁
      backupUrl = bk.getUrl();
    }
    // 2. 逐頁換成新內容：先建新分頁寫好，再刪舊的、改名，位置不變
    names.forEach(n => {
      const rows = sheets[n].slice(0, 5000).map(r => (r || []).slice(0, 80).map(v => (v == null ? '' : String(v))));
      while (rows.length && rows[rows.length - 1].every(v => !v)) rows.pop();
      const w = Math.max(1, ...rows.map(r => r.length));
      const data = rows.length ? rows.map(r => r.concat(Array(w - r.length).fill(''))) : [['']];
      const old = ss.getSheetByName(n);
      const tmp = ss.insertSheet(n + '__上傳中', old ? old.getIndex() - 1 : ss.getNumSheets());
      tmp.getRange(1, 1, data.length, w).setNumberFormat('@').setValues(data);
      if (old) ss.deleteSheet(old);
      tmp.setName(n);
    });
    SpreadsheetApp.flush();
    ss.toast('受獎資料由「' + who + '」用 Excel 更新（' + names.length + ' 個分頁）', '拉班夥伴', 8);
    bump_('dv'); bump_('sv');
    return { ok: true, sheets: names, backup: backupUrl };
  } finally { lock.releaseLock(); }
}
function uploadMap_(mime, b64) {
  if (!/^image\//.test(mime || '')) throw new Error('only_image');
  const old = readSettings_()['席位圖檔案ID'];
  const blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, '拉班席位圖');
  const f = DriveApp.createFile(blob);   // 只存在管理者自己的雲端硬碟，不公開分享
  if (old) try { DriveApp.getFileById(old).setTrashed(true); } catch (e) {}
  writeSetting_('席位圖檔案ID', f.getId());
  writeSetting_('席位圖類型', '圖片');
  bump_('sv');
  return { ok: true, file: f.getId() };
}
function uploadGrid_(rows, who) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new Error('bad_grid');
  const w = Math.min(300, Math.max(...rows.map(r => (Array.isArray(r) ? r.length : 0))));
  if (!w) throw new Error('bad_grid');
  const data = rows.map(r => Array.from({ length: w }, (_, i) => String((r && r[i]) ?? '').slice(0, 50)));
  const ss = SpreadsheetApp.getActive();
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    let sh = ss.getSheetByName(SH.grid);
    if (sh && sh.getLastRow()) sh.copyTo(ss).setName('席位圖備份_' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'MMdd_HHmm'));
    if (!sh) sh = ss.insertSheet(SH.grid);
    sh.clear();
    sh.getRange(1, 1, data.length, w).setNumberFormat('@').setValues(data).setHorizontalAlignment('center');
    writeSetting_('席位圖類型', 'Excel');
    ss.toast('座位表由「' + who + '」上傳', '拉班夥伴', 5);
  } finally { lock.releaseLock(); }
  bump_('sv');
  return Object.assign({ ok: true }, state_(readSettings_()));
}
function mapImage_(s) {
  const id = s['席位圖檔案ID'];
  if (!id) return { ok: false, err: 'no_map' };
  const b = DriveApp.getFileById(id).getBlob();
  return { ok: true, file: id, mime: b.getContentType(), b64: Utilities.base64Encode(b.getBytes()) };
}
function reset_() {
  // 演練後清除：先把紀錄抄到一個新的備份分頁，再清空 _狀態（只清內容，不刪列，避免「無法刪除所有未凍結的列」）
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);   // 不和工作人員正在送出的按鈕打架
  try {
    const ss = SpreadsheetApp.getActive();
    const head = [['時間', '編號', '狀態', '人員', 'opId']];
    const sh = ss.getSheetByName(SH.log) || ss.insertSheet(SH.log);
    const last = sh.getLastRow();
    let backup = '';
    if (last > 1) {
      const data = sh.getRange(1, 1, last, 5).getDisplayValues();
      const base = '_狀態備份_' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'MMdd_HHmm');
      backup = base; for (let i = 2; ss.getSheetByName(backup); i++) backup = base + '_' + i;   // 同一分鐘按兩次也不會撞名
      const bk = ss.insertSheet(backup, ss.getNumSheets());
      bk.getRange(1, 1, data.length, 5).setNumberFormat('@').setValues(data);
      sh.getRange(2, 1, last - 1, Math.max(5, sh.getLastColumn())).clearContent();
    }
    sh.getRange(1, 1, 1, 5).setValues(head);
    CacheService.getScriptCache().removeAll(['ver', 'ops', 'ids']);
    bump_('sv');
    SpreadsheetApp.flush();
    return { ok: true, ver: 0, backup, cleared: Math.max(0, last - 1) };
  } finally { lock.releaseLock(); }
}
