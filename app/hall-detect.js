/* 會場圖自動辨識：上傳 Excel 畫的會場席位圖截圖（或照片），找出座位區塊，推算每區幾排、每排幾位、相對位置。
 * 原理：
 *  1. 座位區塊是大片的淡色色塊（椅子區常用淡橘、淡藍；前方長條桌是黃色）→ 用飽和度找出色塊，連通成矩形
 *  2. 舞台、標籤等也是色塊，但座位區通常「好幾塊一樣寬」→ 取寬度相同、數量最多的那一群
 *  3. 緊貼在區塊上方、同寬的黃色長條＝前方桌子，併進區塊（Excel 圖裡桌子畫在第 1 排上）
 *  4. 底圖的格線間距＝一張椅子 → 寬÷格寬＝每排座位、高÷格高＝排數；找不到格線時假設每排 15 位
 * 辨識結果一定要給組長核對（字看不到，「長條桌x5」這類文字要自己補）。 */
(function (root) {
  const hsv = (r, g, b) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return { s: mx ? (mx - mn) / mx : 0, v: mx / 255, h: mx === mn ? 0 : mx === r ? ((g - b) / (mx - mn) * 60 + 360) % 360 : mx === g ? (b - r) / (mx - mn) * 60 + 120 : (r - g) / (mx - mn) * 60 + 240 }; };

  function analyse(img, opt) {
    opt = opt || {};
    const maxW = 2400, k = Math.min(1, maxW / img.naturalWidth || 1);
    const W = Math.round((img.naturalWidth || img.width) * k), H = Math.round((img.naturalHeight || img.height) * k);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, W, H);
    const px = cx.getImageData(0, 0, W, H).data;

    // 1. 色塊遮罩（每 2px 取樣），連通元件
    const f = 2, gw = Math.ceil(W / f), gh = Math.ceil(H / f), mask = new Uint8Array(gw * gh), yel = new Uint8Array(gw * gh);
    const HU = new Float32Array(gw * gh), SA = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const i = ((y * f) * W + x * f) * 4, c = hsv(px[i], px[i + 1], px[i + 2]), q = y * gw + x;
      HU[q] = c.h; SA[q] = c.s;
      if (c.s > 0.12 && c.v > 0.45) { mask[q] = 1; if (c.h > 45 && c.h < 70 && c.s > 0.5) yel[q] = 1; }
    }
    // 只連「顏色相近」的像素：區塊之間的箭頭、邊框顏色不同，不會把整排區塊黏成一塊
    const near = (a, b) => { const d = Math.abs(HU[a] - HU[b]); return Math.min(d, 360 - d) < 14 && Math.abs(SA[a] - SA[b]) < 0.16; };
    const lab = new Int32Array(gw * gh), comps = [];
    for (let s = 0; s < gw * gh; s++) {
      if (!mask[s] || lab[s]) continue;
      const id = comps.length + 1, st = [s]; lab[s] = id;
      let x0 = gw, y0 = gh, x1 = 0, y1 = 0, n = 0, ny = 0;
      while (st.length) {
        const p = st.pop(), x = p % gw, y = (p - x) / gw; n++; if (yel[p]) ny++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const q of [p - 1, p + 1, p - gw, p + gw]) if (q >= 0 && q < gw * gh && mask[q] && !lab[q] && Math.abs((q % gw) - x) <= 1 && near(q, s)) { lab[q] = id; st.push(q); }
      }
      comps.push({ x: x0 * f, y: y0 * f, w: (x1 - x0 + 1) * f, h: (y1 - y0 + 1) * f, n, fill: n / ((x1 - x0 + 1) * (y1 - y0 + 1)), yellow: ny / n });
    }
    const big = Math.max(1, ...comps.map(c => c.w * c.h));
    let rects = comps.filter(c => c.w * c.h > big * 0.08 && c.fill > 0.45 && c.w > 30 && c.h > 15);

    // 2. 桌子（黃色、扁長）併進正下方同寬的區塊
    const sameX = (a, b) => Math.abs(a.x - b.x) < a.w * 0.08 && Math.abs(a.w - b.w) < a.w * 0.1;
    const tables = rects.filter(r => r.yellow > 0.5 && r.w > r.h * 3);
    rects = rects.filter(r => !tables.includes(r));
    const blocks = rects.map(r => ({ ...r, table: false }));
    tables.forEach(t => {
      const b = blocks.find(b => sameX(t, b) && b.y >= t.y && b.y - (t.y + t.h) < t.h * 1.5);
      if (b) { b.tableH = t.h; b.h = b.y + b.h - t.y; b.y = t.y; b.table = true; }
    });

    // 3. 取「同寬、數量最多」的那群當座位區
    const groups = [];
    blocks.sort((a, b) => a.w - b.w).forEach(b => { const g = groups.find(g => Math.abs(g.w - b.w) <= g.w * 0.07); if (g) g.list.push(b); else groups.push({ w: b.w, list: [b] }); });
    groups.sort((a, b) => b.list.length - a.list.length || b.w * b.list.length - a.w * a.list.length);
    let seats = groups.length ? groups[0].list : [];
    if (seats.length < 2) seats = blocks.filter(b => b.w * b.h > big * 0.15);   // 只有一兩塊時就全收（排除不了也交給組長刪）

    // 4. 數格線：Excel 畫的圖，一格＝一張椅子，但每欄寬、每列高不一定相同（例如 12px、14px 混用），
    //    所以不能用「寬÷格寬」，要直接數區塊上下方（或左右側）白底上的格線穿過幾條
    const isLine = (x, y) => { if (x < 0 || y < 0 || x >= W || y >= H) return false; const i = (y * W + x) * 4, r = px[i], g = px[i + 1], b = px[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx - mn < 16 && mx > 170 && mx < 240; };
    const isWhite = (x, y) => { const i = (y * W + x) * 4; return px[i] > 245 && px[i + 1] > 245 && px[i + 2] > 245; };
    const crossings = (from, to, at) => {   // 沿一條線數格線（連續像素算一條），只算內部
      const pos = []; let prev = false, run = 0, white = 0, n = 0;
      for (let t = from; t <= to; t++) { const v = at(t, 'line'); if (v && !prev) pos.push(t); prev = v; if (at(t, 'white')) white++; n++; }
      return { inner: pos.filter(t => t > from + 3 && t < to - 3).length, clean: white / n > 0.6 };
    };
    const vote = list => { const c = {}; list.forEach(v => (c[v] = (c[v] || 0) + 1)); let best = null, bn = 0; for (const k in c) if (c[k] > bn) { bn = c[k]; best = +k; } return best; };
    let gridOK = false;
    seats.forEach(s => {
      const colsV = [], rowsV = [];
      for (const off of [2, 3, 4, 5, 6, 8]) for (const y of [s.y - off, s.y + s.h + off]) {
        if (y < 0 || y >= H) continue;
        const r = crossings(s.x, s.x + s.w, (t, k) => k === 'line' ? isLine(t, y) : isWhite(t, y));
        if (r.clean && r.inner > 0) colsV.push(r.inner + 1);
      }
      for (const off of [2, 3, 4, 5, 6, 8]) for (const x of [s.x - off, s.x + s.w + off]) {
        if (x < 0 || x >= W) continue;
        const r = crossings(s.y, s.y + s.h, (t, k) => k === 'line' ? isLine(x, t) : isWhite(x, t));
        if (r.clean && r.inner > 0) rowsV.push(r.inner + 1);
      }
      s.cols = vote(colsV); s.rows = vote(rowsV);
    });
    // 同寬（同高）的區塊，排數／座位數應該一樣：用多數決修正被箭頭、文字擋到而少數一條的區塊
    const fix = (key, dim) => seats.forEach(s => {
      const peers = seats.filter(o => o[key] && Math.abs(o[dim] - s[dim]) <= s[dim] * 0.04);
      if (peers.length < 2) return;
      const c = {}; peers.forEach(o => (c[o[key]] = (c[o[key]] || 0) + 1));
      const top = Math.max(...Object.values(c)), best = Math.max(...Object.keys(c).filter(k => c[k] === top).map(Number));
      s[key] = best;
    });
    fix('cols', 'w'); fix('rows', 'h');
    const known = seats.filter(s => s.cols && s.rows);
    gridOK = known.length >= Math.ceil(seats.length / 2);
    // 格子平均大小（只用來換算畫圖位置；數不到格線的區塊也用它估）
    let cellW = known.length ? known.map(s => s.w / s.cols).sort((a, b) => a - b)[Math.floor(known.length / 2)] : 0;
    let cellH = known.length ? known.map(s => s.h / s.rows).sort((a, b) => a - b)[Math.floor(known.length / 2)] : 0;
    if (!cellW) { const medW = seats.map(s => s.w).sort((a, b) => a - b)[Math.floor(seats.length / 2)] || 180; cellW = medW / (opt.cols || 15); cellH = cellW; }
    seats.forEach(s => { if (!s.cols) s.cols = Math.max(1, Math.round(s.w / cellW)); if (!s.rows) s.rows = Math.max(1, Math.round(s.h / cellH)); });

    // 5. 換成會場設定：上下分排（y 相近同一排），排內由左到右
    seats.sort((a, b) => a.y - b.y);
    const rowsOf = [];
    seats.forEach(s => { const r = rowsOf.find(r => Math.abs(r.y - s.y) < cellH * 3); if (r) r.list.push(s); else rowsOf.push({ y: s.y, list: [s] }); });
    rowsOf.forEach(r => r.list.sort((a, b) => a.x - b.x));
    const minX = Math.min(...seats.map(s => s.x)), minY = Math.min(...seats.map(s => s.y));
    const names = rowsOf.length === 2 ? ['前', '後'] : rowsOf.length === 3 ? ['前', '中', '後'] : null;
    const out = [];
    rowsOf.forEach((r, ri) => r.list.forEach((s, i) => {
      out.push({
        name: names ? `${names[ri]}${i + 1}區` : rowsOf.length === 1 ? `第${i + 1}區` : `${ri + 1}-${i + 1}區`,
        rows: s.rows, cols: s.cols,
        x: Math.max(0, Math.round((s.x - minX) / cellW)), y: Math.max(0, Math.round((s.y - minY) / cellH)),
        table: s.table ? '長條桌' : '', _r: s,
      });
    }));
    // 6. 保留座：區塊裡用框線框起來的長方形（例如「理監事」框）。找區塊內的長直黑線，上下兩條同寬就是一個框。
    //    圖上桌子畫在第 1 排位置時，往下推一排對應椅子。框裡的字看不到，標示先填「保留」，請組長改。
    const dark = (x, y) => { const i = (y * W + x) * 4; return Math.max(px[i], px[i + 1], px[i + 2]) < 120; };
    const reserved = [];
    out.forEach((b, bi) => {
      const r = b._r, cw = r.w / b.cols, ch = r.h / b.rows;
      const segs = [];
      for (let y = Math.round(r.y); y < Math.min(H, r.y + r.h); y++) {
        let x0 = -1;
        for (let x = Math.round(r.x) - 2; x <= Math.min(W - 1, r.x + r.w + 2); x++) {
          const d = x >= 0 && dark(x, y);
          if (d && x0 < 0) x0 = x;
          if ((!d || x === Math.min(W - 1, r.x + r.w + 2)) && x0 >= 0) { if (x - x0 >= cw * 2.5) segs.push({ y, x0, x1: x }); x0 = -1; }
        }
      }
      // 相鄰像素列的同一條線合併
      const lines = [];
      segs.forEach(g => { const l = lines.find(l => Math.abs(l.x0 - g.x0) <= 3 && Math.abs(l.x1 - g.x1) <= 3 && g.y - l.y1 <= 1); if (l) l.y1 = g.y; else lines.push({ y0: g.y, y1: g.y, x0: g.x0, x1: g.x1 }); });
      // 每條線當「下框」，往上找最近、範圍重疊的線當「上框」（上框可以是更長的線，例如兩個框共用一條邊），
      // 再確認左右兩邊真的有直線，避免把無關的線湊成框
      if (r.table && r.tableH) lines.push({ y0: Math.round(r.y + r.tableH) - 1, y1: Math.round(r.y + r.tableH) - 1, x0: r.x, x1: r.x + r.w, edge: true });   // 桌子下緣當成框的上邊
      const top0 = r.y + (r.tableH || 0);   // 椅子第 1 排從桌子下面開始算
      const vline = (x, y0, y1) => { let n = 0, t = 0; for (let y = y0 + 1; y < y1; y++) { t++; if ([x - 1, x, x + 1].some(xx => xx >= 0 && xx < W && dark(xx, y))) n++; } return t > 0 && n / t > 0.7; };
      const seen = new Set();
      lines.forEach(d => {
        const ups = lines.filter(u => u.y1 < d.y0 - ch * 0.5 && Math.min(u.x1, d.x1) - Math.max(u.x0, d.x0) >= cw * 2.5).sort((p, q) => q.y1 - p.y1);
        for (const u of ups.slice(0, 1)) {
          const x0 = Math.max(u.x0, d.x0), x1 = Math.min(u.x1, d.x1);
          const whole = x0 - r.x < cw * 0.6 && r.x + r.w - x1 < cw * 0.6;   // 整排寬的框：左右邊就是區塊邊緣，不一定看得到線
          if (!whole && (!vline(x0, u.y1, d.y0) || !vline(x1 - 1, u.y1, d.y0))) continue;
          const r0 = Math.round((u.y0 - top0) / ch) + 1, r1 = Math.round((d.y1 - top0) / ch);
          const c0 = Math.max(1, Math.round((x0 - r.x) / cw) + 1), c1 = Math.min(b.cols, Math.round((x1 - r.x) / cw));
          for (let row = Math.max(1, r0); row <= Math.min(b.rows, r1); row++) {
            const k = bi + ':' + row + ':' + c0 + ':' + c1;
            if (c1 >= c0 && !seen.has(k)) { seen.add(k); reserved.push({ b: bi, row, from: c0, to: c1, label: '保留' }); }
          }
        }
      });
    });
    return { blocks: out, reserved, cellW, cellH, gridOK, width: W, height: H, canvas: cv, scale: k };
  }

  /** 在原圖上標出辨識到的區塊（編號＝入座順序），給組長核對 */
  function overlay(res) {
    const cv = document.createElement('canvas'); cv.width = res.width; cv.height = res.height;
    const cx = cv.getContext('2d'); cx.drawImage(res.canvas, 0, 0);
    res.blocks.forEach((b, i) => {
      const r = b._r; cx.lineWidth = Math.max(3, res.width / 400); cx.strokeStyle = '#1565c0'; cx.strokeRect(r.x, r.y, r.w, r.h);
      const fs = Math.max(14, Math.min(r.h * 0.35, r.w * 0.18)); cx.font = `900 ${fs}px "Noto Sans TC",sans-serif`;
      const t = `${i + 1} ${b.name} ${b.cols}×${b.rows}`, tw = cx.measureText(t).width;
      cx.fillStyle = 'rgba(21,101,192,.88)'; cx.fillRect(r.x + 4, r.y + 4, tw + 12, fs * 1.35);
      cx.fillStyle = '#fff'; cx.fillText(t, r.x + 10, r.y + 4 + fs * 1.05);
    });
    return cv;
  }

  const api = { analyse, overlay };
  root.HallDetect = api;
})(this);
