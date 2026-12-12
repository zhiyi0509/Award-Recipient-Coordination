/* 拉班資料模型：把試算表各分頁的原始值（二維字串陣列）整理成梯次、受獎紀錄、受獎人。
 * 規則（依總表「說明與核對」）：
 *  - 受獎編號 = 獎項代號-梯次-序，例如 B-12-9
 *  - 席位 = 同一人各獎項中最早的編號（椅子上貼的號碼）
 *  - 重複編號欄 = 同一人的其他獎項 → 用來串同一個人
 *  - 領完第一個獎留在授獎區，不回座位 → 只有「第一個要出席的獎」需要從席位請出
 * 瀏覽器與 Node 共用。 */
(function (root) {
  const CODE_RE = /^([A-Z])-(\d+)-(\d+)$/;
  const ABSENT_RE = /(不出席|無法出席|請假|缺席)/;
  const NOTE_LABEL = { B: '協會', D: '接引人數', E: '共修金額', F: '獎別', H: '職稱', I: '植樹' };
  const s = v => (v == null ? '' : String(v).trim());
  const batchOf = c => { const m = CODE_RE.exec(c); return m ? m[1] + '-' + m[2] : null; };
  const codeKey = c => { const m = CODE_RE.exec(c); return m ? [m[1], +m[2], +m[3]] : ['~', 0, 0]; };
  const cmpCode = (a, b) => { const x = codeKey(a), y = codeKey(b); return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1] || x[2] - y[2]; };
  const parseCode = t => { const last = s(t).split('\n').pop().trim(); return CODE_RE.test(last) ? last : null; };
  const seatNo = c => +c.split('-')[2];
  const batchTitle = raw => s(raw).split('\n').map(l => l.trim()).filter(l => l && !/^[A-Z]-\d+梯$/.test(l) && !/\d+人$/.test(l)).join(' ');

  function build(sheets) {
    const awards = [], links = [], pairs = [], issues = [], titles = {}, declared = {};
    const setTitle = (code, raw) => {
      const b = batchOf(code);
      if (raw && b && !(b in titles)) { titles[b] = batchTitle(raw); const m = /(\d+)人/.exec(raw); declared[b] = m ? +m[1] : null; }
    };
    const add = o => {
      if (!CODE_RE.test(o.code)) return;
      const txt = [o.note].concat(o.extra || []).join(' ');
      const am = ABSENT_RE.exec(txt);
      const a = { code: o.code, batch: batchOf(o.code), name: o.name, unit: o.unit, seat: o.seat || o.code,
        note: o.note, noteLabel: o.noteLabel || '', items: o.items || '', role: o.role || '',
        absent: !!am, absentText: am ? am[1] : '', src: o.sheet + '!列' + o.row };
      awards.push(a);
      links.push([a.code, a.seat]);
      (o.repeats || []).forEach(r => links.push([a.code, r]));
    };
    const rowsOf = name => (sheets[name] || []).map(r => r.map(s));

    for (const name of Object.keys(sheets)) {
      const rows = rowsOf(name);
      if (!/^[A-Z]-/.test(name) || rows.length < 2) continue;
      const hdr = rows[1] || [];
      const get = (r, i) => (r[i] == null ? '' : r[i]);
      let titleRaw = '';
      if (name.startsWith('J-K')) {
        rows.slice(2).forEach((r, i) => {
          if (get(r, 2)) titleRaw = get(r, 2);
          const unit = get(r, 5), j = get(r, 4), k = get(r, 18);
          if (CODE_RE.test(j)) {
            setTitle(j, titleRaw);
            const reps = [], extra = [];
            for (let c = 8; c < 14; c++) { const p = parseCode(get(r, c)); if (p) reps.push(p); else if (get(r, c)) extra.push(get(r, c)); }
            const kind = get(r, 7);
            add({ code: j, name: get(r, 6), unit, seat: get(r, 3), repeats: reps, note: get(r, 14), extra,
              noteLabel: kind === '追聘' ? '督導區' : '', items: get(r, 15), sheet: name, row: i + 3,
              role: kind === '追聘' ? '追聘督導' : '現任會長・' + kind });
          }
          if (CODE_RE.test(k)) {
            setTitle(k, titleRaw);
            const reps = [], extra = [];
            for (let c = 20; c < 23; c++) { const p = parseCode(get(r, c)); if (p) reps.push(p); else if (get(r, c)) extra.push(get(r, c)); }
            add({ code: k, name: get(r, 19), unit, seat: get(r, 17), repeats: reps, note: get(r, 23), extra,
              items: get(r, 15), sheet: name, row: i + 3, role: '新任會長' }); // 新任物品與現任同一組
            if (CODE_RE.test(j)) pairs.push([j, k]);
          }
        });
      } else if (name.startsWith('L-M-N')) {
        rows.slice(2).forEach((r, i) => {
          if (get(r, 2)) titleRaw = get(r, 2);
          const area = get(r, 5), l = get(r, 4);
          const repL = [15, 16, 17].map(c => parseCode(get(r, c))).filter(Boolean);
          const repR = [18, 19, 20].map(c => parseCode(get(r, c))).filter(Boolean);
          if (l.startsWith('L-')) {
            setTitle(l, titleRaw);
            add({ code: l, name: get(r, 6), unit: area, seat: get(r, 3), repeats: repL, note: get(r, 7),
              items: get(r, 8), sheet: name, row: i + 3, role: '現任督導長' });
            const m = get(r, 11);
            if (CODE_RE.test(m)) {
              setTitle(m, titleRaw);
              add({ code: m, name: get(r, 12), unit: area, seat: get(r, 10), repeats: repR, note: get(r, 13),
                items: get(r, 14) || get(r, 8), sheet: name, row: i + 3, role: '新任督導長' });
              pairs.push([l, m]);
            }
          } else if (l.startsWith('N-')) {
            setTitle(l, titleRaw);
            add({ code: l, name: get(r, 12), unit: area, seat: get(r, 3), repeats: repR, note: get(r, 13),
              items: get(r, 14), sheet: name, row: i + 3, role: '督導長聘任' });
          }
        });
      } else {
        const iNote = hdr.indexOf('備註'), iItems = hdr.indexOf('頒發物品');
        const iRep = hdr.map((h, i) => (h.startsWith('重複編號') ? i : -1)).filter(i => i >= 0);
        const letter = name[0];
        let lastUnit = '', lastBatch = null;
        rows.slice(2).forEach((r, i) => {
          const code = get(r, 4);
          if (!CODE_RE.test(code)) return;
          if (get(r, 2)) titleRaw = get(r, 2);
          setTitle(code, titleRaw);
          let unit = get(r, 5);
          const bt = batchOf(code);
          if (unit) lastUnit = unit; else if (bt === lastBatch && letter === 'A') unit = lastUnit;
          lastBatch = bt;
          const reps = [], extra = [];
          iRep.forEach(c => { const p = parseCode(get(r, c)); if (p) reps.push(p); else if (get(r, c)) extra.push(get(r, c)); });
          if (iItems >= 0) for (let c = iItems + 1; c < iItems + 4; c++) if (get(r, c)) extra.push(get(r, c));
          add({ code, name: get(r, 6), unit, seat: get(r, 3), repeats: reps, note: iNote >= 0 ? get(r, iNote) : '',
            noteLabel: NOTE_LABEL[letter] || '', items: iItems >= 0 ? get(r, iItems) : '', extra, sheet: name, row: i + 3 });
        });
        if (rows.length <= 2 || !rows.slice(2).some(r => CODE_RE.test(get(r, 4))))
          issues.push({ type: '分頁無資料', detail: name + '（資料待補）' });
      }
    }

    // 串同一個人
    const parent = {};
    const find = x => { if (!(x in parent)) parent[x] = x; while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const known = new Set(awards.map(a => a.code));
    links.forEach(([x, y]) => {
      if (!known.has(y)) { if (y !== x) issues.push({ type: '編號不存在', detail: `${x} 的席位/重複編號指向 ${y}，但找不到這筆受獎紀錄` }); return; }
      parent[find(x)] = find(y);
    });

    // 上台順序：依總表列順序
    const order = [];
    (sheets['總表'] || []).slice(2).forEach(r => { const c = s(r[4]); if (CODE_RE.test(c)) { const b = batchOf(c); if (!order.includes(b)) order.push(b); } });
    [...new Set(awards.map(a => a.batch))].sort((a, b) => cmpCode(a + '-0', b + '-0')).forEach(b => { if (!order.includes(b)) order.push(b); });
    const ordIdx = {}; order.forEach((b, i) => (ordIdx[b] = i));

    const groups = {};
    awards.forEach(a => (groups[find(a.code)] = groups[find(a.code)] || []).push(a));
    const people = Object.values(groups)
      .sort((x, y) => cmpCode(x.map(a => a.code).sort(cmpCode)[0], y.map(a => a.code).sort(cmpCode)[0]))
      .map((aws, i) => {
        const pid = 'p' + (i + 1);
        aws.sort((x, y) => ordIdx[x.batch] - ordIdx[y.batch] || cmpCode(x.code, y.code));
        const names = [...new Set(aws.map(a => a.name).filter(Boolean))];
        const seats = [...new Set(aws.map(a => a.seat))];
        aws.forEach(a => (a.pid = pid));
        // 第一個要出席的獎 → 從席位請出；之後的獎人已在授獎區
        const first = aws.find(a => !a.absent);
        aws.forEach(a => { a.fromSeat = a === first; a.prevCode = ''; });
        let prev = null;
        aws.forEach(a => { if (!a.fromSeat && prev) a.prevCode = prev.code; if (!a.absent) prev = a; });
        if (names.length > 1) issues.push({ type: '同一人姓名不一致', detail: aws.map(a => `${a.code}=${a.name}`).join('、') });
        if (seats.length > 1) issues.push({ type: '同一人席位不一致', detail: aws.map(a => `${a.code}→席位${a.seat}`).join('、') });
        if (!names.length) issues.push({ type: '姓名空白', detail: aws.map(a => a.code).join('、') });
        return { id: pid, name: names.join(' / ') || '（姓名待補）', seat: seats.sort(cmpCode)[0], codes: aws.map(a => a.code) };
      });

    const byName = {};
    awards.forEach(a => { if (a.name) (byName[a.name] = byName[a.name] || new Set()).add(a.pid); });
    Object.entries(byName).forEach(([n, set]) => { if (set.size > 1) issues.push({ type: '同名不同人', detail: `${n}：${set.size} 位（系統已分開，請現場核對單位）` }); });

    const batches = order.map((b, i) => {
      const mem = awards.filter(a => a.batch === b);
      if (declared[b] != null && declared[b] !== mem.length) issues.push({ type: '梯次人數不符', detail: `${b} 梯次欄寫 ${declared[b]} 人，實際 ${mem.length} 筆` });
      return { id: b, order: i + 1, title: titles[b] || b, count: mem.length, absent: mem.filter(a => a.absent).length };
    }).filter(b => b.count);
    batches.forEach((b, i) => (b.order = i + 1));

    awards.sort((x, y) => cmpCode(x.code, y.code));
    return { batches, awards, people, pairs, issues };
  }

  const api = { build, batchOf, cmpCode, seatNo, CODE_RE };
  if (typeof module !== 'undefined') module.exports = api; else root.LBModel = api;
})(this);
