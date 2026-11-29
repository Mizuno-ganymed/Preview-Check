/* 構図ガイドの描画
 * drawCompositionGuides(ctx, rect, opts)
 *   rect: {x, y, w, h} 画面（出力フレーム）の描画先矩形（ctx のピクセル座標）
 *   opts: { thirds, phi, diagonals, center, triangles, spiral, spiralOrient,
 *           grid, gridCols, gridRows, safe, maskRatio, color, opacity, width }
 */
(function () {
  const PHI = (1 + Math.sqrt(5)) / 2;

  function line(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // フレーム内に指定アスペクト比で収まる最大の矩形（中央寄せ）
  function fitRatio(rect, ratio) {
    const r = rect.w / rect.h;
    if (ratio > r) {
      const h = rect.w / ratio;
      return { x: rect.x, y: rect.y + (rect.h - h) / 2, w: rect.w, h };
    }
    const w = rect.h * ratio;
    return { x: rect.x + (rect.w - w) / 2, y: rect.y, w, h: rect.h };
  }

  // 黄金螺旋の点列（単位黄金長方形 [0,PHI]x[0,1] の座標系）
  function spiralPoints() {
    const pts = [];
    const squares = [];
    let x = 0, y = 0, w = PHI, h = 1;
    for (let i = 0; i < 12; i++) {
      const d = i % 4;
      let s, cx, cy, a0;
      if (d === 0) { s = h; squares.push([x, y, s, s]); cx = x + s; cy = y + s; a0 = Math.PI; x += s; w -= s; }
      else if (d === 1) { s = w; squares.push([x, y, s, s]); cx = x; cy = y + s; a0 = 1.5 * Math.PI; y += s; h -= s; }
      else if (d === 2) { s = h; squares.push([x + w - s, y, s, s]); cx = x + w - s; cy = y; a0 = 0; w -= s; }
      else { s = w; squares.push([x, y + h - s, s, s]); cx = x + w; cy = y + h - s; a0 = 0.5 * Math.PI; h -= s; }
      const steps = 24;
      for (let k = 0; k <= steps; k++) {
        const a = a0 + (k / steps) * (Math.PI / 2);
        pts.push([cx + s * Math.cos(a), cy + s * Math.sin(a)]);
      }
    }
    return { pts, squares };
  }
  const SPIRAL = spiralPoints();

  function drawSpiral(ctx, r, orient) {
    // orient: 0 左下→右上（標準） 1 左右反転 2 上下反転 3 両方反転
    const flipX = orient === 1 || orient === 3;
    const flipY = orient === 2 || orient === 3;
    const portrait = r.h > r.w;
    const map = (px, py) => {
      // 単位座標を 0..1 に正規化
      let u = px / PHI, v = py;
      if (portrait) { const t = u; u = v; v = t; }
      if (flipX) u = 1 - u;
      if (flipY) v = 1 - v;
      return [r.x + u * r.w, r.y + v * r.h];
    };
    // 分割線（薄く）
    ctx.save();
    ctx.globalAlpha *= 0.45;
    for (const [sx, sy, s] of SPIRAL.squares.slice(0, 8)) {
      const p1 = map(sx, sy), p2 = map(sx + s, sy + s);
      ctx.strokeRect(Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.abs(p2[0] - p1[0]), Math.abs(p2[1] - p1[1]));
    }
    ctx.restore();
    ctx.beginPath();
    SPIRAL.pts.forEach(([px, py], i) => {
      const [X, Y] = map(px, py);
      if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
    });
    ctx.stroke();
  }

  // 黄金三角形：対角線と、残りの頂点からの垂線
  function drawTriangles(ctx, r) {
    const A = [r.x, r.y + r.h], B = [r.x + r.w, r.y];
    line(ctx, A[0], A[1], B[0], B[1]);
    const dx = B[0] - A[0], dy = B[1] - A[1];
    const len2 = dx * dx + dy * dy;
    for (const P of [[r.x, r.y], [r.x + r.w, r.y + r.h]]) {
      const t = ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / len2;
      line(ctx, P[0], P[1], A[0] + t * dx, A[1] + t * dy);
    }
  }

  // ダイナミックシンメトリー
  //   対角線 2 本と、残りの角から対角線へ直角に引いた逆対角線 4 本（画面の端まで伸ばす）。
  //   対角線と逆対角線の交点 4 つが「アイ」。dsGrid ならアイを通る縦線・横線も引く。
  function dynamicGeometry(r) {
    const TL = [r.x, r.y], TR = [r.x + r.w, r.y], BL = [r.x, r.y + r.h], BR = [r.x + r.w, r.y + r.h];
    const foot = (P, A, B) => {
      const dx = B[0] - A[0], dy = B[1] - A[1];
      const t = ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / (dx * dx + dy * dy);
      return [A[0] + t * dx, A[1] + t * dy];
    };
    // 角 P から点 Q の方向へ、枠に当たるまで伸ばした端点
    const toEdge = (P, Q) => {
      const dx = Q[0] - P[0], dy = Q[1] - P[1];
      let t = Infinity;
      if (dx > 1e-9) t = Math.min(t, (r.x + r.w - P[0]) / dx);
      if (dx < -1e-9) t = Math.min(t, (r.x - P[0]) / dx);
      if (dy > 1e-9) t = Math.min(t, (r.y + r.h - P[1]) / dy);
      if (dy < -1e-9) t = Math.min(t, (r.y - P[1]) / dy);
      return [P[0] + dx * t, P[1] + dy * t];
    };
    const pairs = [[TL, BL, TR], [BR, BL, TR], [BL, TL, BR], [TR, TL, BR]];
    const recips = pairs.map(([P, A, B]) => { const e = foot(P, A, B); return { from: P, eye: e, to: toEdge(P, e) }; });
    return { diagonals: [[TL, BR], [BL, TR]], recips, eyes: recips.map((q) => q.eye) };
  }
  function drawDynamicSymmetry(ctx, r, o) {
    const g = dynamicGeometry(r);
    for (const [A, B] of g.diagonals) line(ctx, A[0], A[1], B[0], B[1]);
    ctx.save();
    ctx.setLineDash([10, 5]);
    for (const q of g.recips) line(ctx, q.from[0], q.from[1], q.to[0], q.to[1]);
    ctx.restore();
    if (o.dsGrid) {
      ctx.save();
      ctx.globalAlpha *= 0.55;
      ctx.setLineDash([3, 5]);
      const xs = [...new Set(g.eyes.map((e) => Math.round(e[0] * 10) / 10))];
      const ys = [...new Set(g.eyes.map((e) => Math.round(e[1] * 10) / 10))];
      for (const x of xs) line(ctx, x, r.y, x, r.y + r.h);
      for (const y of ys) line(ctx, r.x, y, r.x + r.w, y);
      ctx.restore();
    }
    // アイ（主役を置く候補）
    ctx.save();
    const rad = Math.max(3, o.width * 3.2);
    for (const e of g.eyes) {
      ctx.beginPath();
      ctx.arc(e[0], e[1], rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(e[0], e[1], rad * 0.35, 0, Math.PI * 2);
      ctx.fillStyle = o.color;
      ctx.fill();
    }
    ctx.restore();
  }
  // 黄金螺旋の渦の中心（説明ページで使う）
  function spiralEye(r, orient) {
    let x = 0, y = 0, w = PHI, h = 1;
    for (let i = 0; i < 40; i++) {
      const d = i % 4;
      if (d === 0) { x += h; w -= h; } else if (d === 1) { y += w; h -= w; } else if (d === 2) { w -= h; } else { h -= w; }
    }
    let u = (x + w / 2) / PHI, v = y + h / 2;
    if (r.h > r.w) { const t = u; u = v; v = t; }
    if (orient === 1 || orient === 3) u = 1 - u;
    if (orient === 2 || orient === 3) v = 1 - v;
    return [r.x + u * r.w, r.y + v * r.h];
  }

  function drawCompositionGuides(ctx, frame, o) {
    ctx.save();
    let r = frame;

    if (o.maskRatio > 0) {
      r = fitRatio(frame, o.maskRatio);
      ctx.fillStyle = 'rgba(0,0,0,0.62)';
      ctx.beginPath();
      ctx.rect(frame.x, frame.y, frame.w, frame.h);
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.fill('evenodd');
    }

    ctx.strokeStyle = o.color;
    ctx.globalAlpha = o.opacity;
    ctx.lineWidth = o.width;
    ctx.lineJoin = 'round';

    // 影を付けて明るい映像の上でも見やすく
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 2;

    if (o.maskRatio > 0) ctx.strokeRect(r.x, r.y, r.w, r.h);

    if (o.grid) {
      ctx.save();
      ctx.globalAlpha *= 0.6;
      for (let i = 1; i < o.gridCols; i++) { const x = r.x + (r.w * i) / o.gridCols; line(ctx, x, r.y, x, r.y + r.h); }
      for (let i = 1; i < o.gridRows; i++) { const y = r.y + (r.h * i) / o.gridRows; line(ctx, r.x, y, r.x + r.w, y); }
      ctx.restore();
    }
    if (o.thirds) {
      for (const f of [1 / 3, 2 / 3]) {
        line(ctx, r.x + r.w * f, r.y, r.x + r.w * f, r.y + r.h);
        line(ctx, r.x, r.y + r.h * f, r.x + r.w, r.y + r.h * f);
      }
      // 交点（パワーポイント）
      ctx.save();
      ctx.fillStyle = o.color;
      for (const fx of [1 / 3, 2 / 3]) for (const fy of [1 / 3, 2 / 3]) {
        ctx.beginPath();
        ctx.arc(r.x + r.w * fx, r.y + r.h * fy, Math.max(2.5, o.width * 2.2), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    if (o.phi) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      const a = 1 / PHI / PHI; // 0.382
      for (const f of [a, 1 - a]) {
        line(ctx, r.x + r.w * f, r.y, r.x + r.w * f, r.y + r.h);
        line(ctx, r.x, r.y + r.h * f, r.x + r.w, r.y + r.h * f);
      }
      ctx.restore();
    }
    if (o.diagonals) {
      line(ctx, r.x, r.y, r.x + r.w, r.y + r.h);
      line(ctx, r.x + r.w, r.y, r.x, r.y + r.h);
    }
    if (o.center) {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      const s = Math.min(r.w, r.h) * 0.05;
      line(ctx, cx - s, cy, cx + s, cy);
      line(ctx, cx, cy - s, cx, cy + s);
      ctx.save();
      ctx.setLineDash([3, 6]);
      ctx.globalAlpha *= 0.5;
      line(ctx, cx, r.y, cx, r.y + r.h);
      line(ctx, r.x, cy, r.x + r.w, cy);
      ctx.restore();
    }
    if (o.triangles) drawTriangles(ctx, r);
    if (o.dynamic) drawDynamicSymmetry(ctx, r, o);
    if (o.spiral) drawSpiral(ctx, r, o.spiralOrient | 0);
    if (o.safe) {
      ctx.save();
      ctx.setLineDash([8, 5]);
      for (const [p, label] of [[0.05, 'ACTION SAFE 90%'], [0.1, 'TITLE SAFE 80%']]) {
        const sx = r.x + r.w * p, sy = r.y + r.h * p, sw = r.w * (1 - 2 * p), sh = r.h * (1 - 2 * p);
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.save();
        ctx.setLineDash([]);
        ctx.fillStyle = o.color;
        ctx.font = `${Math.max(9, Math.round(r.h * 0.022))}px system-ui, sans-serif`;
        ctx.fillText(label, sx + 4, sy + Math.max(10, r.h * 0.025));
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  window.drawCompositionGuides = drawCompositionGuides;
  window.CompositionGeometry = { dynamicGeometry, spiralEye, fitRatio, PHI };
})();
