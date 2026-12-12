/* 假後端：與 apps-script/Code.gs 相同的 API，資料放記憶體。
 * 用途：本機測試（tools/mock-server.js）與「示範模式」（不連線試用介面）。 */
(function (root) {
  function createBackend(sheets, opts) {
    opts = opts || {};
    const S = Object.assign({ '活動碼': '111111', '管理碼': '22222222', '目前梯次': 'B-3', '提前梯數': '3', '席位圖類型': '無', '席位圖檔案ID': '', '分工模式': '分工' }, opts.settings || {});
    let db = Object.assign({ staff: [], zones: [], points: [], log: [], sv: 1, map: null }, opts.saved || {});
    if (opts.saved && opts.saved.S) Object.assign(S, opts.saved.S);
    if (db.sheets) sheets = Object.assign({}, sheets, db.sheets);   // 示範模式上傳過的受獎資料
    const persist = () => opts.onChange && opts.onChange(Object.assign({}, db, { S }));
    if (db.grid === undefined) db.grid = sheets['席位圖'] || null;
    const state = () => ({ sv: db.sv, dv: db.dv || 0, grid: db.grid, settings: { current: S['目前梯次'], ahead: +S['提前梯數'], mapType: S['席位圖類型'], mapFile: S['席位圖檔案ID'], split: S['分工模式'] || '分工', hall: S['會場設定'] || '', moves: S['席位調整'] || '', movesRev: +(S['席位調整版本'] || 0), pubHall: S['發佈會場設定'] || '', pubMoves: S['發佈席位調整'] || '', pubAt: S['發佈時間'] || '', pubBy: S['發佈人'] || '' }, staff: db.staff, zones: db.zones, points: db.points });
    const awardSheets = () => Object.fromEntries(Object.entries(sheets).filter(([n]) => n === '總表' || /^[A-Z]-/.test(n)));
    const op = r => ({ t: r[0], code: r[1], s: r[2], by: r[3], id: r[4] });
    return function handle(p) {
      const mgr = (opts.managers || [{ name: '組長', code: '33333333' }]).find(m => m.code === p.k);
      const role = mgr || p.k === S['管理碼'] ? 'admin' : p.k === S['活動碼'] ? 'staff' : '';
      if (!role) return { ok: false, err: 'bad_code' };
      const adminName = mgr ? mgr.name : role === 'admin' ? '總管理者' : '';
      if (['admin', 'uploadMap', 'uploadGrid', 'uploadData', 'reset'].includes(p.a) && role !== 'admin') return { ok: false, err: 'admin_only' };
      const log = db.log;
      switch (p.a) {
        case 'boot': return Object.assign({ ok: true, role, adminName, sheets: awardSheets(), ver: log.length, ops: log.map(op) }, state());
        case 'poll': {
          if (Array.isArray(p.ops) && p.ops.length) handle(Object.assign({}, p, { a: 'mark' }));
          const v = +p.v || 0;
          if (v > log.length) return Object.assign({ ok: true, reset: true, ver: log.length, ops: log.map(op) }, state());
          const r = { ok: true, marked: true, ver: log.length, ops: log.slice(v).map(op) };
          return +p.sv !== db.sv ? Object.assign(r, state()) : r;
        }
        case 'mark': {
          const ids = new Set(log.map(r => r[4]));
          (p.ops || []).forEach(o => { if (o && o.id && !ids.has(o.id) && /^[A-Z]-\d+-\d+$/.test(o.code)) { ids.add(o.id); log.push([o.t, o.code, o.s, o.by, o.id]); } });
          persist(); return { ok: true, ver: log.length };
        }
        case 'admin': {
          const x = p.set || {};
          if (x.moves != null) {
            if (+(x.movesRev || 0) !== +(S['席位調整版本'] || 0)) return Object.assign({ ok: false, err: 'moves_conflict' }, state());
            S['席位調整'] = String(x.moves); S['席位調整版本'] = String(+(S['席位調整版本'] || 0) + 1);
          }
          if (x.hall != null) S['會場設定'] = String(x.hall);
          if (x.publish) { S['發佈會場設定'] = S['會場設定'] || ''; S['發佈席位調整'] = S['席位調整'] || ''; S['發佈時間'] = new Date().toISOString(); S['發佈人'] = adminName; S['席位圖類型'] = '自動配位'; }
          if (x.current != null) S['目前梯次'] = x.current;
          if (x.ahead != null) S['提前梯數'] = String(x.ahead);
          if (x.mapType != null) S['席位圖類型'] = x.mapType;
          if (x.data) db.dv = (db.dv || 0) + 1;
          if (x.split != null) S['分工模式'] = x.split === '同一畫面' ? '同一畫面' : '分工';
          ['staff', 'zones', 'points'].forEach(k => { if (x[k]) db[k] = x[k]; });
          db.sv++; persist(); return Object.assign({ ok: true }, state());
        }
        case 'uploadMap': db.map = { mime: p.mime, b64: p.b64 }; S['席位圖檔案ID'] = 'f' + Date.now(); S['席位圖類型'] = '圖片'; db.sv++; persist(); return { ok: true, file: S['席位圖檔案ID'] };
        case 'uploadGrid':
          if (!Array.isArray(p.rows) || !p.rows.length) return { ok: false, err: 'bad_grid' };
          db.grid = p.rows; S['席位圖類型'] = 'Excel'; db.sv++; persist(); return Object.assign({ ok: true }, state());
        case 'uploadData': {
          const names = Object.keys(p.sheets || {}).filter(n => n === '總表' || /^[A-Z]-/.test(n));
          if (!names.length) return { ok: false, err: 'no_award_sheets' };
          db.sheets = db.sheets || {}; names.forEach(n => (sheets[n] = db.sheets[n] = p.sheets[n]));
          db.dv = (db.dv || 0) + 1; db.sv++; persist(); return { ok: true, sheets: names, backup: '' };
        }
        case 'map': return db.map ? Object.assign({ ok: true, file: S['席位圖檔案ID'] }, db.map) : { ok: false, err: 'no_map' };
        case 'reset': { const n = db.log.length; db.log = []; db.sv++; persist(); return { ok: true, ver: 0, cleared: n, backup: n ? '_狀態備份_示範' : '' }; }
      }
      return { ok: false, err: 'bad_action' };
    };
  }
  if (typeof module !== 'undefined') module.exports = { createBackend }; else root.LBFake = { createBackend };
})(this);
