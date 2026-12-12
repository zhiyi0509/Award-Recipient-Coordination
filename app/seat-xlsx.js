/* 席位圖 Excel 下載：不靠外部元件（離線也能用），直接產生 .xlsx（含顏色、合併儲存格、凍結窗格、列印設定）。
 * 工作表：說明／梯次席位表／席位圖／席位對照。用法：SeatXLSX.build(SeatMap.exportData(), {title, colors, noteOf}) → Blob */
(function (root) {
  const enc = new TextEncoder();
  const X = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const colL = n => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
  const ref = (r, c) => colL(c) + r;
  const argb = h => 'FF' + String(h || '#ffffff').replace('#', '').toUpperCase().padEnd(6, '0').slice(0, 6);

  /* ---------- ZIP（不壓縮） ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = b => { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (~c) >>> 0; };
  function zip(files) {
    const u16 = v => [v & 255, (v >> 8) & 255], u32 = v => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    const parts = [], central = []; let off = 0;
    for (const f of files) {
      const nm = enc.encode(f.name), d = enc.encode(f.data), c = crc32(d);
      const lh = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(c), ...u32(d.length), ...u32(d.length), ...u16(nm.length), ...u16(0)]);
      parts.push(lh, nm, d);
      central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(c), ...u32(d.length), ...u32(d.length), ...u16(nm.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nm);
      off += lh.length + nm.length + d.length;
    }
    const cd = central.reduce((n, a) => n + a.length, 0);
    const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cd), ...u32(off), ...u16(0)]);
    return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  /* ---------- 樣式 ---------- */
  function Styles() {
    const FONT = '<name val="Microsoft JhengHei"/><family val="2"/>';
    const fonts = [`<font><sz val="11"/>${FONT}</font>`], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>', '<border><left style="thin"><color rgb="FF999999"/></left><right style="thin"><color rgb="FF999999"/></right><top style="thin"><color rgb="FF999999"/></top><bottom style="thin"><color rgb="FF999999"/></bottom><diagonal/></border>'];
    const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], fmap = {}, fimap = {}, xmap = {};
    const font = s => { const x = `<font>${s.b ? '<b/>' : ''}<sz val="${s.sz || 11}"/>${s.color ? `<color rgb="${argb(s.color)}"/>` : ''}${FONT}</font>`; if (!(x in fmap)) { fmap[x] = fonts.length; fonts.push(x); } return fmap[x]; };
    const fill = h => { if (!h) return 0; const x = `<fill><patternFill patternType="solid"><fgColor rgb="${argb(h)}"/><bgColor indexed="64"/></patternFill></fill>`; if (!(x in fimap)) { fimap[x] = fills.length; fills.push(x); } return fimap[x]; };
    return {
      get(s) {
        if (!s) return 0;
        const k = JSON.stringify(s); if (k in xmap) return xmap[k];
        const al = s.h || s.v || s.wrap ? `<alignment${s.h ? ` horizontal="${s.h}"` : ''} vertical="${s.v || 'center'}"${s.wrap ? ' wrapText="1"' : ''}/>` : '';
        xmap[k] = xfs.length;
        xfs.push(`<xf numFmtId="0" fontId="${font(s)}" fillId="${fill(s.fill)}" borderId="${s.border ? 1 : 0}" xfId="0" applyFont="1" applyFill="1" applyBorder="1"${al ? ' applyAlignment="1">' + al + '</xf>' : '/>'}`);
        return xmap[k];
      },
      xml: () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    };
  }

  /* ---------- 工作表 ---------- */
  function Sheet(name, st) {
    const rows = {}, hts = {}, wds = {}, merges = [];
    const sh = {
      name, freeze: 0, filter: '', page: null, titles: '',
      set(r, c, v, s) { (rows[r] = rows[r] || {})[c] = { v, s: st.get(s) }; return sh; },
      style(r, c, s) { const o = (rows[r] = rows[r] || {}); o[c] = { v: o[c] ? o[c].v : null, s: st.get(s) }; },
      merge(r1, c1, r2, c2) { merges.push(`${ref(r1, c1)}:${ref(r2, c2)}`); },
      height(r, h) { hts[r] = h; }, width(c, w) { wds[c] = w; },
      maxRow: () => Math.max(0, ...Object.keys(rows).map(Number)),
      xml() {
        const rs = Object.keys(Object.assign({}, rows, hts)).map(Number).sort((a, b) => a - b);
        const body = rs.map(r => {
          const cs = Object.keys(rows[r] || {}).map(Number).sort((a, b) => a - b).map(c => {
            const { v, s } = rows[r][c], a = `r="${ref(r, c)}"${s ? ` s="${s}"` : ''}`;
            if (v === null || v === undefined || v === '') return `<c ${a}/>`;
            if (typeof v === 'number' && isFinite(v)) return `<c ${a}><v>${v}</v></c>`;
            return `<c ${a} t="inlineStr"><is><t xml:space="preserve">${X(v)}</t></is></c>`;
          }).join('');
          return `<row r="${r}"${hts[r] ? ` ht="${hts[r]}" customHeight="1"` : ''}>${cs}</row>`;
        }).join('');
        const cols = Object.keys(wds).map(Number).sort((a, b) => a - b).map(c => `<col min="${c}" max="${c}" width="${wds[c]}" customWidth="1"/>`).join('');
        const p = sh.page || {};
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
          + `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">${sh.freeze ? `<pane ySplit="${sh.freeze - 1}" topLeftCell="A${sh.freeze}" activePane="bottomLeft" state="frozen"/>` : ''}</sheetView></sheetViews>`
          + `<sheetFormatPr defaultRowHeight="16.5"/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${body}</sheetData>`
          + `${sh.filter ? `<autoFilter ref="${sh.filter}"/>` : ''}${merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}`
          + `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="${p.paper || 9}" orientation="${p.orient || 'portrait'}" fitToWidth="${p.fitW ?? 1}" fitToHeight="${p.fitH ?? 0}"/></worksheet>`;
      },
    };
    return sh;
  }

  function workbook(sheets, st) {
    const files = [];
    files.push({ name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` });
    files.push({ name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    const dn = sheets.map((s, i) => s.titles ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${X(s.name)}'!${s.titles}</definedName>` : '').join('') + sheets.map((s, i) => s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${X(s.name)}'!${s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')}</definedName>` : '').join('');
    files.push({ name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="1"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${X(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${dn ? `<definedNames>${dn}</definedNames>` : ''}</workbook>` });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` });
    sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml() }));
    files.push({ name: 'xl/styles.xml', data: st.xml() });
    return zip(files);
  }

  /* ---------- 席位圖內容（與先前的 Excel 版面相同） ---------- */
  function build(d, opt) {
    opt = opt || {};
    const title = opt.title || '拉班席位圖', colors = opt.colors || {}, noteOf = opt.noteOf || (() => '');
    const col = code => colors[String(code)[0]] || '#E5E5E5';
    const B = d.blocks, bn = p => (p && B[p.b] ? B[p.b].name : '');
    const st = Styles();
    const HEAD = { b: 1, color: '#FFFFFF', fill: '#455A64', border: 1 }, BOX = { border: 1 };

    // 說明
    const n = Sheet('說明', st), S0 = d.stats;
    [[title + '－席位圖說明', { b: 1, sz: 14 }],
      [`席位數 ${S0.people}（同一人多獎只坐一個位子）；受獎筆數 ${S0.rows}；梯次 ${S0.batches}；可用座位 ${S0.capacity}，剩 ${S0.capacity - S0.people}。`],
      ['配位規則：依上台順序，每個「席位」配一張實體椅；入座順序 ' + B.map(b => b.name).join('→') + '；每區由第 1 排（靠舞台）起、每排由 1 號（左）到右。'],
      ['每個獎項' + (S0.newRow ? '從新的一排開始坐，方便引導員以獎項找人。' : '接著坐（座位不夠換排）。')],
      ['保留座：' + (d.reserved.map(v => `${B[v.b] ? B[v.b].name : ''}${v.row}排${v.from}–${v.to}號 ${v.label || ''}`).join('；') || '無')],
      ['「梯次席位表」紅字＝這個人是多獎得主，坐在前一個獎的席位（要到別區找）。'],
      [`手動調整 ${d.seats.filter(s => s.moved).length} 席（已反映在本檔的座位）。產生時間：${new Date().toLocaleString('zh-TW')}`]].forEach(([t, s], i) => n.set(i + 1, 1, t, s));
    n.width(1, 120);

    // 梯次席位表
    const t = Sheet('梯次席位表', st);
    t.set(1, 1, title + '－梯次席位表', { b: 1, sz: 14 });
    ['梯次', '受獎編號', '受獎人', '名稱/單位', '席位', '區', '排', '號', '坐他獎席位', '備註'].forEach((h, i) => t.set(2, i + 1, h, HEAD));
    let r = 3;
    for (const b of d.batches) {
      const bs = { b: 1, fill: col(b.key), wrap: 1, v: 'center' };
      t.set(r, 1, `${b.key}梯  ${b.label}`, bs).set(r, 3, `共${b.members.length}人`, bs).set(r, 6, '座位：' + b.summary, bs);
      [2, 4, 5, 7, 8, 9, 10].forEach(c => t.style(r, c, bs));
      t.merge(r, 1, r, 2); t.merge(r, 6, r, 10);
      t.height(r, Math.max(18, 15 * (1 + Math.floor(b.summary.length / 60))));
      r++;
      b.members.forEach(m => {
        const away = !m.own, red = { border: 1, b: 1, color: '#C62828' };
        t.set(r, 1, b.key, BOX).set(r, 2, m.code, BOX).set(r, 3, m.name, BOX).set(r, 4, m.unit, BOX)
          .set(r, 5, m.seat, away ? red : BOX).set(r, 6, bn(m.p), away ? red : BOX).set(r, 7, m.p ? m.p.r : '', away ? red : BOX)
          .set(r, 8, m.p ? m.p.c : '', away ? red : BOX).set(r, 9, away ? '✓' : '', away ? red : BOX).set(r, 10, noteOf(m.code), BOX);
        r++;
      });
    }
    [10, 10, 16, 22, 10, 6, 5, 5, 9, 14].forEach((w, i) => t.width(i + 1, w));
    t.freeze = 3; t.titles = '$2:$2'; t.page = { paper: 9, orient: 'portrait', fitW: 1, fitH: 0 };

    // 席位圖（格子圖，仿場地圖）
    const g = Sheet('席位圖', st), seatAt = {};
    d.seats.forEach(s => { if (s.p) seatAt[s.p.b + ':' + s.p.r + ':' + s.p.c] = s; });
    const OX = 2, OY = 4, GAP = 3, maxx = Math.max(...B.map(b => b.x + b.cols));
    g.set(1, 1, title + '－席位圖', { b: 1, sz: 14 });
    g.set(2, OX, '▲ ' + (d.hall.stage || '舞台'), { b: 1, sz: 12, color: '#FFFFFF', fill: '#37474F', h: 'center' });
    for (let c = OX + 1; c <= OX + maxx; c++) g.style(2, c, { fill: '#37474F' });
    g.merge(2, OX, 2, OX + maxx);
    let last = 0;
    B.forEach((b, bi) => {
      const top = OY + b.y + (b.y ? GAP : 0), x0 = OX + b.x + 1, hs = { b: 1, fill: b.table ? '#FFF176' : '#ECEFF1', h: 'center' };
      g.set(top, x0, `【${b.name}】` + (b.table ? '  ' + b.table : ''), hs);
      for (let c = x0 + 1; c < x0 + b.cols; c++) g.style(top, c, hs);
      g.merge(top, x0, top, x0 + b.cols - 1);
      for (let c = 1; c <= b.cols; c++) g.set(top + 1, x0 + c - 1, c, { sz: 8, color: '#666666', h: 'center' });
      const res = {}; d.reserved.filter(v => v.b === bi).forEach(v => { for (let c = v.from; c <= v.to; c++) res[v.row + '-' + c] = v.label || '保留'; });
      for (let rr = 1; rr <= b.rows; rr++) {
        const y = top + 1 + rr; last = Math.max(last, y);
        g.set(y, x0 - 1, rr, { sz: 8, color: '#666666', h: 'right' });
        g.height(y, 24);
        for (let c = 1; c <= b.cols; c++) {
          const s = seatAt[bi + ':' + rr + ':' + c], base = { border: 1, sz: 7, h: 'center', wrap: 1 };
          if (res[rr + '-' + c]) g.set(y, x0 + c - 1, res[rr + '-' + c], Object.assign({ fill: '#B0BEC5' }, base));
          else if (s) g.set(y, x0 + c - 1, s.seat + '\n' + String(s.name || '').slice(0, 4), Object.assign({ fill: col(s.seat) }, base));
          else g.set(y, x0 + c - 1, '', base);
        }
      }
    });
    for (let c = 1; c <= OX + maxx + 2; c++) g.width(c, 6.2);
    const lr = last + 2, letters = [...new Set(d.seats.map(s => s.seat[0]))].sort();
    g.set(lr, OX, '圖例：', { b: 1 });
    letters.forEach((L, i) => g.set(lr, OX + 1 + i * 2, L, { fill: col(L), h: 'center', border: 1 }));
    g.page = { paper: 8, orient: 'landscape', fitW: 1, fitH: 1 };

    // 席位對照
    const m = Sheet('席位對照', st);
    ['席位', '區', '排', '號', '受獎人', '名稱/單位', '本席位所有受獎編號', '獎項數', '已手動調整'].forEach((h, i) => m.set(1, i + 1, h, HEAD));
    d.seats.forEach((s, i) => {
      const y = i + 2;
      m.set(y, 1, s.seat).set(y, 2, bn(s.p)).set(y, 3, s.p ? s.p.r : '').set(y, 4, s.p ? s.p.c : '').set(y, 5, s.name).set(y, 6, s.unit)
        .set(y, 7, s.awards.join('、')).set(y, 8, s.awards.length).set(y, 9, s.moved ? '是' : '');
    });
    [10, 6, 5, 5, 16, 22, 40, 7, 10].forEach((w, i) => m.width(i + 1, w));
    m.freeze = 2; m.filter = `A1:I${d.seats.length + 1}`;

    return workbook([n, t, g, m], st);
  }

  const api = { build };
  if (typeof module !== 'undefined') module.exports = api; else root.SeatXLSX = api;
})(this);
