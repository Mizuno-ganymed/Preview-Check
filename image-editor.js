// 画像編集（image-editor.html）の処理。
//   絵を外に送るのは、「生成塗りつぶし」を使ったときだけ（送り先は、Google の Gemini API か、設定した ComfyUI の URL）。このパソコンの ComfyUI と「このブラウザの中」なら、外には出ない
//   本体から：window.ImageEditor.open(canvas, info)。準備ができたら 'imageeditor-ready' を出す
//     info = { time, timeText, fps, label, stamp }（openLayoutCamera が渡すものと同じ形。ほかの項目があってもよい）
//   戻すとき：host.ClipJoiner.placeReference → host.ClipJoiner.closeImageEditor
//   受け取った絵は写しを取って使い、元の絵（orig）は最後まで変えない
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const host = (() => { try { return window.parent !== window && window.parent.ClipJoiner ? window.parent : null; } catch { return null; } })();
  const CJ = host && host.ClipJoiner;
  const MAX_LAYERS = 20, MAX_UNDO = 60, MAX_UNDO_BYTES = 600e6, MAX_SIDE = 8192, MAX_PIXELS = 40e6, MEMO = '画像編集';

  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.flat().filter((k) => k != null)); return e; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------- 状態 ----------
  let W = 0, H = 0, orig = null, back = null, baseName = 'image';
  let layers = [], active = null, seqNo = 0; // layers は下から順
  let sel = null;                            // { mask, bounds, path }
  let scratch = null, before = null, buffer = null; // 描いている間に使う、絵と同じ大きさのキャンバス
  let undoList = [], redoList = [], rev = 0, savedRev = 0;
  let tool = 'brush', comparing = false, opening = 0;
  const brush = { size: 12, soft: 0, op: 100, color: '#000000', pressure: true };
  const erase = { size: 30, soft: 0, op: 100 };
  const stamp = { size: 40, soft: 40, op: 100 };
  const recent = ['#000000', '#ffffff'];
  let stampSrc = null, stampOff = null;
  let selMode = 'new', wandTol = 24, wandNear = true;
  let guides = [];                           // ガイド線：{ v: 縦線か, p: 位置（絵の px） }。書き換えずに、配列ごと入れ替える
  let guideDrag = null, crop = null, cropGrab = null, srcLabel = '', inSize = null;
  const RULER = 20, VIEW_KEY = 'imageEditor.view';
  const show = { rulers: true, lines: true, snap: true, comp: false }; // 表示の設定（このブラウザに覚える）
  const comp = { thirds: true, phi: false, diagonals: false, center: false, triangles: false, dynamic: false, dsGrid: false, spiral: false, spiralOrient: 0, grid: false, gridCols: 4, gridRows: 4, safe: false, maskRatio: 0, color: '#ffffff', opacity: 0.7, width: 1 };
  let compSaved = false;
  try { const o = JSON.parse(localStorage.getItem(VIEW_KEY)); if (o) { Object.assign(show, o.show); if (o.comp) { Object.assign(comp, o.comp); compSaved = true; } } } catch { /* 覚えた設定が読めないときは、はじめの設定で使う */ }
  const keepView = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify({ show, comp })); } catch { /* 覚えられなくても、使える */ } };
  const paintOf = (t) => ({ brush, erase, stamp })[t] || null;

  // ---------- 表示 ----------
  const view = $('view'), vg = view.getContext('2d'), stage = $('stage');
  const V = { s: 1, x: 0, y: 0 }; // 画面（CSS px）= 絵 × s + (x, y)
  let pointer = null, drawReq = false;
  const request = () => { if (!drawReq) { drawReq = true; requestAnimationFrame(draw); } };
  const toImg = (e) => { const r = stage.getBoundingClientRect(); return { x: (e.clientX - r.left - V.x) / V.s, y: (e.clientY - r.top - V.y) / V.s }; };
  function fit() {
    if (!W) return;
    const o = show.rulers ? RULER : 0, w = stage.clientWidth - o, h = stage.clientHeight - o;
    V.s = Math.max(0.01, Math.min((w - 30) / W, (h - 30) / H));
    V.x = o + (w - W * V.s) / 2; V.y = o + (h - H * V.s) / 2; request();
  }
  function zoomTo(s, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
    s = clamp(s, 0.02, 40);
    V.x = cx - (cx - V.x) * s / V.s; V.y = cy - (cy - V.y) * s / V.s; V.s = s; request();
  }
  let checker = null;
  function draw() {
    drawReq = false;
    const dpr = window.devicePixelRatio || 1, w = Math.round(stage.clientWidth * dpr), h = Math.round(stage.clientHeight * dpr);
    if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
    const g = vg;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, w, h);
    $('zoomText').textContent = Math.round(V.s * dpr * 100) + '%';
    if (!W) return;
    if (!checker) { const c = mk(16, 16), q = c.getContext('2d'); q.fillStyle = '#5a5d66'; q.fillRect(0, 0, 16, 16); q.fillStyle = '#74777f'; q.fillRect(0, 0, 8, 8); q.fillRect(8, 8, 8, 8); checker = g.createPattern(c, 'repeat'); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = checker; g.fillRect(V.x, V.y, W * V.s, H * V.s);
    const k = V.s * dpr;
    g.setTransform(k, 0, 0, k, V.x * dpr, V.y * dpr);
    g.imageSmoothingEnabled = k < 2; g.imageSmoothingQuality = 'high';
    if (comparing) { g.drawImage(orig, 0, 0); drawRulers(g, dpr); return; }
    paintLayers(g);
    drawGuides(g, dpr);
    g.setTransform(k, 0, 0, k, V.x * dpr, V.y * dpr);
    // 選択範囲・枠・カーソル
    const two = (path, a = 3, b = 1) => { g.lineWidth = a * dpr / k; g.strokeStyle = '#000'; g.stroke(path); g.lineWidth = b * dpr / k; g.strokeStyle = '#fff'; g.stroke(path); };
    if (sel && !float) two(sel.path);
    if (draft) two(draftPath());
    if (float) {
      const b = floatBox(), p = new Path2D();
      b.corners.forEach((c, i) => (i ? p.lineTo(c.x, c.y) : p.moveTo(c.x, c.y))); p.closePath();
      p.moveTo(b.top.x, b.top.y); p.lineTo(b.rot.x, b.rot.y); two(p);
      for (const c of [...b.corners, b.rot]) { const q = new Path2D(); q.arc(c.x, c.y, 5 / V.s, 0, 7); g.fillStyle = '#4f8cff'; g.fill(q); two(q); }
    }
    const P = paintOf(tool);
    if (P && pointer && !panning && !guideDrag && !overRuler(pointer)) {
      const p = new Path2D(); p.arc(pointer.x, pointer.y, Math.max(P.size / 2, 1.5 / V.s), 0, 7); two(p, 2.5, 1);
      if (tool === 'stamp' && stampSrc) {
        const o = stampOff ? { x: pointer.x - stampOff.x, y: pointer.y - stampOff.y } : stampSrc, r = 8 / V.s, q = new Path2D();
        q.moveTo(o.x - r, o.y); q.lineTo(o.x + r, o.y); q.moveTo(o.x, o.y - r); q.lineTo(o.x, o.y + r); two(q);
      }
    }
    drawRulers(g, dpr);
  }
  // 切り出しの枠・構図ガイド・ガイド線（画面の px で描くので、拡大しても線の太さは変わらない）
  function drawGuides(g, dpr) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = stage.clientWidth, h = stage.clientHeight, b = crop || all(), box = { x: V.x + b.x * V.s, y: V.y + b.y * V.s, w: b.w * V.s, h: b.h * V.s };
    if (crop) { g.fillStyle = 'rgba(0,0,0,.6)'; g.beginPath(); g.rect(V.x, V.y, W * V.s, H * V.s); g.rect(box.x, box.y, box.w, box.h); g.fill('evenodd'); }
    if (show.comp && window.drawCompositionGuides) window.drawCompositionGuides(g, box, comp);
    if (crop) {
      g.lineWidth = 3; g.strokeStyle = '#000'; g.strokeRect(box.x, box.y, box.w, box.h); g.lineWidth = 1; g.strokeStyle = '#fff'; g.strokeRect(box.x, box.y, box.w, box.h);
      for (const q of cropHandles()) { g.fillStyle = '#4f8cff'; g.fillRect(V.x + q.x * V.s - 5, V.y + q.y * V.s - 5, 10, 10); g.strokeRect(V.x + q.x * V.s - 5, V.y + q.y * V.s - 5, 10, 10); }
    }
    const list = show.lines ? guides.filter((q) => !guideDrag || q !== guideDrag.old) : [];
    if (guideDrag) list.push(guideDrag);
    for (const q of list) {
      const a = Math.round((q.v ? V.x : V.y) + q.p * V.s) + 0.5;
      g.lineWidth = 1; g.strokeStyle = '#27d3ff'; g.beginPath(); if (q.v) { g.moveTo(a, 0); g.lineTo(a, h); } else { g.moveTo(0, a); g.lineTo(w, a); } g.stroke();
      if (q === guideDrag) { g.font = '12px system-ui, sans-serif'; const t = q.p + ' px', x = q.v ? a + 8 : RULER + 8, y = q.v ? RULER + 20 : a - 8; g.fillStyle = '#000c'; g.fillRect(x - 4, y - 13, g.measureText(t).width + 8, 18); g.fillStyle = '#fff'; g.fillText(t, x, y); }
    }
  }
  function drawRulers(g, dpr) {
    if (!show.rulers) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = stage.clientWidth, h = stage.clientHeight, raw = 60 / V.s, e = 10 ** Math.floor(Math.log10(raw)), big = Math.max(1, [1, 2, 5, 10].find((n) => n * e >= raw) * e), sub = big >= 10 || big === 5 ? big / 5 : 1;
    g.fillStyle = '#252932'; g.fillRect(0, 0, w, RULER); g.fillRect(0, 0, RULER, h);
    g.strokeStyle = '#8c93a3'; g.fillStyle = '#c9ceda'; g.lineWidth = 1; g.font = '10px system-ui, sans-serif';
    for (const v of [true, false]) {
      const o = v ? V.x : V.y, end = v ? w : h;
      g.save(); g.beginPath(); if (v) g.rect(RULER, 0, w, RULER); else g.rect(0, RULER, RULER, h); g.clip(); g.beginPath();
      for (let i = Math.floor((RULER - o) / V.s / big) * big / sub, n = Math.ceil((end - o) / V.s / sub); i <= n; i++) {
        const p = i * sub, a = Math.round(o + p * V.s) + 0.5, main = Math.abs(p / big - Math.round(p / big)) < 1e-6, t = main ? 0 : RULER - 5;
        if (v) { g.moveTo(a, t); g.lineTo(a, RULER); } else { g.moveTo(t, a); g.lineTo(RULER, a); }
        if (main) { if (v) g.fillText(Math.round(p), a + 3, 9); else { g.save(); g.translate(9, a + 3); g.rotate(Math.PI / 2); g.fillText(Math.round(p), 0, 0); g.restore(); } }
      }
      g.stroke();
      if (pointer) { const a = o + (v ? pointer.x : pointer.y) * V.s; g.strokeStyle = '#ff6b9a'; g.beginPath(); if (v) { g.moveTo(a, 0); g.lineTo(a, RULER); } else { g.moveTo(0, a); g.lineTo(RULER, a); } g.stroke(); g.strokeStyle = '#8c93a3'; }
      g.restore();
    }
    g.fillStyle = '#252932'; g.fillRect(0, 0, RULER, RULER); g.strokeStyle = '#333845'; g.strokeRect(-0.5, -0.5, RULER, RULER);
  }

  // ---------- ガイド線 ----------
  // 絵の位置 p が、ルーラーの上か（'h'：上のルーラー、'v'：左のルーラー）
  function overRuler(p) { if (!show.rulers) return ''; const x = V.x + p.x * V.s, y = V.y + p.y * V.s; return x < RULER && y < RULER ? 'corner' : y < RULER ? 'h' : x < RULER ? 'v' : ''; }
  const guideNear = (p) => (show.lines ? guides.find((q) => Math.abs((q.v ? p.x : p.y) - q.p) * V.s < 5) : null);
  // ガイド線をつかめるとき（移動・手のひらの道具、または Ctrl を押している間）の、つかむ線
  const guideGrabbable = (p, e) => (tool === 'move' || tool === 'hand' || e.ctrlKey || e.metaKey ? guideNear(p) : null);
  function setGuides(list) { record({ k: 'gd', g: guides }); guides = list; refresh(); }
  function moveGuide(p) { guideDrag.p = Math.round(guideDrag.v ? p.x : p.y); }
  function endGuide() {
    const d = guideDrag, z = pointer && overRuler(pointer), rest = guides.filter((q) => q !== d.old); guideDrag = null;
    const gone = d.p < 0 || d.p > (d.v ? W : H) || z === (d.v ? 'v' : 'h') || z === 'corner'; // ルーラーに戻す・絵の外で離す：消す
    if (gone) { if (d.old) setGuides(rest); return; }
    if (d.old && d.old.p === d.p) return;
    if (!show.lines) { show.lines = true; keepView(); viewButtons(); }
    if (rest.some((q) => q.v === d.v && q.p === d.p)) { if (d.old) setGuides(rest); return; }
    setGuides([...rest, { v: d.v, p: d.p }]);
  }
  // ガイド線の近くなら、その位置にそろえる
  function snapTo(v, a) { if (!show.lines || !show.snap) return a; let best = 7 / V.s, o = a; for (const q of guides) if (q.v === v && Math.abs(q.p - a) < best) { best = Math.abs(q.p - a); o = q.p; } return o; }
  const snapPt = (p) => ({ x: snapTo(true, p.x), y: snapTo(false, p.y) });
  function paintLayers(g) {
    for (const L of layers) if (L.visible) { g.globalAlpha = L.op / 100; g.drawImage(L.c, 0, 0); }
    g.globalAlpha = 1;
  }
  function composite() { const c = mk(W, H); paintLayers(c.getContext('2d')); return c; }
  let toastT = 0;
  function toast(t, ms = 3500) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, ms); }
  function ask(text, yes, no) {
    $('askText').textContent = text; $('askYes').textContent = yes; $('askNo').textContent = no;
    const d = $('ask');
    return new Promise((res) => {
      let ok = false;
      $('askYes').onclick = () => { ok = true; d.close(); }; $('askNo').onclick = () => d.close();
      d.onclose = () => res(ok);
      d.showModal();
    });
  }

  // ---------- 元に戻す（どの記録も、いまの状態と入れ替えるだけで、戻す・やり直すの両方に使える） ----------
  const clipRect = (r) => { const x = clamp(Math.floor(r.x), 0, W), y = clamp(Math.floor(r.y), 0, H); return { x, y, w: clamp(Math.ceil(r.x + r.w), 0, W) - x, h: clamp(Math.ceil(r.y + r.h), 0, H) - y }; };
  const all = () => ({ x: 0, y: 0, w: W, h: H });
  function cutOut(c, r) { const o = mk(Math.max(1, r.w), Math.max(1, r.h)); o.getContext('2d').drawImage(c, -r.x, -r.y); return o; }
  const pxPart = (L, r, from = L.c) => ({ k: 'px', L, r, c: cutOut(from, r) });
  const stSnap = () => ({ list: layers.map((L) => ({ L, visible: L.visible, op: L.op })), active });
  const stPart = () => ({ k: 'st', s: stSnap() });
  const selPart = () => ({ k: 'sel', sel });
  function swap(p) {
    if (p.k === 'px') {
      const cur = cutOut(p.L.c, p.r), g = p.L.c.getContext('2d');
      g.clearRect(p.r.x, p.r.y, p.r.w, p.r.h); g.drawImage(p.c, p.r.x, p.r.y); p.c = cur; p.L.thumb = null;
    } else if (p.k === 'st') {
      const cur = stSnap();
      layers = p.s.list.map((o) => Object.assign(o.L, { visible: o.visible, op: o.op })); active = p.s.active; p.s = cur;
    } else if (p.k === 'gd') { const cur = guides; guides = p.g; p.g = cur; } else if (p.k === 'doc') {
      const cur = docPart(p.cs.map(([L]) => L));
      for (const [L, c] of p.cs) { L.c = c; L.thumb = null; }
      ({ W, H, orig, sel, guides } = p); Object.assign(p, cur); sizeChanged();
    } else { const cur = sel; sel = p.sel; p.sel = cur; }
  }
  // 絵の大きさごと変わる操作（切り出し・解像度変更）の記録
  const docPart = (list = layers) => ({ k: 'doc', W, H, orig, sel, guides, cs: list.map((L) => [L, L.c]) });
  function sizeChanged() { scratch = mk(W, H); before = mk(W, H); buffer = mk(W, H); stampSrc = stampOff = crop = null; size.w = W; size.h = H; if (tool === 'crop') resetCrop(); fit(); options(); }
  // 絵が変わる記録だけを、「まだ置いていない・保存していない」と数える（ガイド線や選択範囲だけなら、数えない）
  const bump = (e) => { if (e.some((p) => p.k !== 'gd' && p.k !== 'sel')) rev++; };
  const docBytes = (p) => p.W * p.H * 4 * (p.cs.length + 1);
  const bytes = (e) => e.reduce((n, p) => n + (p.k === 'doc' ? docBytes(p) : p.k === 'px' ? p.r.w * p.r.h * 4 : p.k === 'sel' && p.sel ? W * H * 4 : 0), 0);
  function record(...parts) {
    undoList.push(parts); redoList = []; bump(parts);
    let sum = undoList.reduce((n, e) => n + bytes(e), 0);
    while (undoList.length > 1 && (undoList.length > MAX_UNDO || sum > MAX_UNDO_BYTES)) sum -= bytes(undoList.shift());
  }
  function step(from, to) {
    const e = from.pop();
    if (!e) return;
    for (const p of e) swap(p);
    to.push(e); bump(e);
    refresh();
  }
  const undo = () => { settle(); step(undoList, redoList); }; // settle で redoList が作り直されることがあるので、先に呼ぶ
  const redo = () => { settle(); step(redoList, undoList); };
  // 途中の操作（変形・色の補正）を、決定する。ほかの操作を始める前に呼ぶ
  function settle() { endFloat(true); endAdjust(true); }

  // ---------- レイヤー ----------
  const newLayer = (name, src) => { const L = { name, c: mk(W, H), visible: true, op: 100, thumb: null }; if (src) L.c.getContext('2d').drawImage(src, 0, 0); return L; };
  const touched = (L) => { L.thumb = null; };
  function insertLayer(L) { layers.splice(layers.indexOf(active) + 1, 0, L); active = L; }
  const roomForLayer = () => { if (layers.length < MAX_LAYERS) return true; toast(`レイヤーは ${MAX_LAYERS} 枚までです`); return false; };
  // 絵のある範囲（m があれば、その選択範囲の中だけ）。何もなければ null
  function contentBounds(L, m) {
    const r = m ? m.bounds : all(), d = L.c.getContext('2d').getImageData(r.x, r.y, r.w, r.h).data;
    const md = m && m.mask.getContext('2d').getImageData(r.x, r.y, r.w, r.h).data;
    let x0 = r.w, y0 = r.h, x1 = -1, y1 = -1;
    for (let y = 0, i = 3; y < r.h; y++) for (let x = 0; x < r.w; x++, i += 4) if (d[i] && (!md || md[i])) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    return x1 < 0 ? null : { x: r.x + x0, y: r.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }
  // 直す相手のレイヤー。選んでいるレイヤーのその場所が空なら、絵のあるいちばん手前のレイヤーに切り替える（切り替えたことは知らせる）
  function target() {
    if (!active.visible) { toast(`「${active.name}」は、非表示です。表示してから操作してください`); return null; }
    let b = contentBounds(active, sel);
    if (b) return { L: active, b };
    for (const L of layers.slice().reverse()) if (L.visible && L !== active && (b = contentBounds(L, sel))) {
      active = L; toast(`選んでいたレイヤーのその場所は空なので、「${L.name}」を直します`); refresh(); return { L, b };
    }
    toast('その場所には、絵がありません'); return null;
  }
  function refresh() {
    const box = $('layers'); box.replaceChildren();
    for (const L of layers.slice().reverse()) {
      if (!L.thumb) { L.thumb = mk(96, 54); const g = L.thumb.getContext('2d'), k = Math.min(96 / W, 54 / H); g.imageSmoothingQuality = 'high'; g.drawImage(L.c, (96 - W * k) / 2, (54 - H * k) / 2, W * k, H * k); }
      const eye = el('button', { className: 'eye', textContent: '表示', title: '表示 / 非表示', onclick: () => { settle(); record(stPart()); L.visible = !L.visible; refresh(); } });
      eye.setAttribute('aria-pressed', L.visible); eye.setAttribute('aria-label', `${L.name} の表示`);
      const pick = el('button', { className: 'pick', title: 'このレイヤーを選ぶ', onclick: () => { settle(); active = L; refresh(); } }, L.thumb, el('span', { textContent: L.name }));
      box.append(el('div', { className: 'layer' + (L === active ? ' active' : '') }, eye, pick));
    }
    const i = layers.indexOf(active), none = !W;
    if (active) { $('lOp').value = active.op; $('lOpO').textContent = active.op + '%'; }
    $('lOp').disabled = $('lAdd').disabled = $('lDup').disabled = none;
    $('lUp').disabled = none || i === layers.length - 1; $('lDown').disabled = none || i <= 0;
    $('lMerge').disabled = none || i <= 0 || !active.visible || !layers[i - 1].visible; $('lDel').disabled = layers.length < 2;
    $('undo').disabled = !undoList.length && !adj && !float; $('redo').disabled = !redoList.length;
    $('saveBtn').disabled = $('compare').disabled = $('backBtn').disabled = none;
    $('srcInfo').textContent = none ? '' : `${W}×${H}　${srcLabel}`;
    if (back && $('backTrack').value) checkBack();
    genStatus();
    request();
  }
  const nextName = (s) => `${s} ${++seqNo}`;
  $('lAdd').onclick = () => { settle(); if (!roomForLayer()) return; record(stPart()); insertLayer(newLayer(nextName('レイヤー'))); refresh(); };
  $('lDup').onclick = () => { settle(); if (!roomForLayer()) return; record(stPart()); const L = newLayer(active.name + ' の写し', active.c); L.op = active.op; L.gen = active.gen; insertLayer(L); refresh(); };
  const shift = (d) => () => { settle(); const i = layers.indexOf(active); if (!layers[i + d]) return; record(stPart()); layers.splice(i, 1); layers.splice(i + d, 0, active); refresh(); };
  $('lUp').onclick = shift(1); $('lDown').onclick = shift(-1);
  $('lDel').onclick = () => { settle(); if (layers.length < 2) return; record(stPart()); const i = layers.indexOf(active); layers.splice(i, 1); active = layers[Math.max(0, i - 1)]; refresh(); };
  $('lMerge').onclick = () => {
    settle();
    const i = layers.indexOf(active), up = active, low = layers[i - 1];
    if (!low || !up.visible || !low.visible) return;
    record(pxPart(low, all()), stPart());
    const m = mk(W, H), g = m.getContext('2d');
    for (const L of [low, up]) { g.globalAlpha = L.op / 100; g.drawImage(L.c, 0, 0); }
    const lg = low.c.getContext('2d'); lg.clearRect(0, 0, W, H); lg.drawImage(m, 0, 0);
    low.op = 100; low.gen = [...new Set([...(low.gen || []), ...(up.gen || [])])]; touched(low); layers.splice(i, 1); active = low; refresh();
  };
  let opHeld = false;
  $('lOp').oninput = () => { if (!opHeld) { settle(); record(stPart()); opHeld = true; } active.op = +$('lOp').value; $('lOpO').textContent = active.op + '%'; request(); };
  $('lOp').onchange = () => { opHeld = false; refresh(); };

  // ---------- 選択範囲 ----------
  function makeSel(mask) {
    const d = mask.getContext('2d').getImageData(0, 0, W, H).data, path = new Path2D();
    const on = (x, y) => x >= 0 && y >= 0 && x < W && y < H && d[(y * W + x) * 4 + 3] > 127;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0, i = 3; y < H; y++) for (let x = 0; x < W; x++, i += 4) if (d[i]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    if (x1 < 0) return null;
    // 輪郭：となり合う点で、内と外が変わる所を、線でつなぐ
    for (let y = y0; y <= y1 + 1; y++) for (let x = x0, s = -1; x <= x1 + 1; x++) { const e = x <= x1 && on(x, y) !== on(x, y - 1); if (e && s < 0) s = x; else if (!e && s >= 0) { path.moveTo(s, y); path.lineTo(x, y); s = -1; } }
    for (let x = x0; x <= x1 + 1; x++) for (let y = y0, s = -1; y <= y1 + 1; y++) { const e = y <= y1 && on(x, y) !== on(x - 1, y); if (e && s < 0) s = y; else if (!e && s >= 0) { path.moveTo(x, s); path.lineTo(x, y); s = -1; } }
    return { mask, path, bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
  }
  function setSel(mask) { settle(); if (!mask && !sel) return; record(selPart()); sel = mask ? makeSel(mask) : null; refresh(); }
  function combine(shape, mode) { // shape：選んだ形（不透明な所が、選んだ所）
    if (mode === 'new' || (!sel && mode === 'add')) return setSel(shape);
    if (!sel) return;
    const m = mk(W, H), g = m.getContext('2d'); g.drawImage(sel.mask, 0, 0);
    g.globalCompositeOperation = mode === 'add' ? 'source-over' : 'destination-out'; g.drawImage(shape, 0, 0);
    setSel(m);
  }
  const full = () => { const m = mk(W, H), g = m.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); return m; };
  function inverted(mask) { const m = full(), g = m.getContext('2d'); g.globalCompositeOperation = 'destination-out'; g.drawImage(mask, 0, 0); return m; }
  function grown(mask) { const m = mk(W, H), g = m.getContext('2d'); for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) g.drawImage(mask, x, y); return m; }
  function wand(p, mode) {
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const d = composite().getContext('2d').getImageData(0, 0, W, H).data, s = (y * W + x) * 4, c = [d[s], d[s + 1], d[s + 2], d[s + 3]];
    const same = (i) => { i *= 4; return Math.abs(d[i + 3] - c[3]) <= wandTol && (!d[i + 3] && !c[3] || Math.abs(d[i] - c[0]) <= wandTol && Math.abs(d[i + 1] - c[1]) <= wandTol && Math.abs(d[i + 2] - c[2]) <= wandTol); };
    const out = new ImageData(W, H), o = new Uint32Array(out.data.buffer), N = W * H;
    if (!wandNear) { for (let i = 0; i < N; i++) if (same(i)) o[i] = 0xffffffff; } else {
      const st = new Int32Array(N); let n = 0; st[n++] = y * W + x; o[y * W + x] = 0xffffffff;
      const go = (i) => { if (!o[i] && same(i)) { o[i] = 0xffffffff; st[n++] = i; } };
      while (n) { const i = st[--n], ix = i % W; if (ix) go(i - 1); if (ix < W - 1) go(i + 1); if (i >= W) go(i - W); if (i < N - W) go(i + W); }
    }
    const m = mk(W, H); m.getContext('2d').putImageData(out, 0, 0); combine(m, mode);
  }
  const masked = (src) => { const c = mk(W, H), g = c.getContext('2d'); g.drawImage(src, 0, 0); g.globalCompositeOperation = 'destination-in'; g.drawImage(sel.mask, 0, 0); return c; };
  function punch(L, mask) { const g = L.c.getContext('2d'); g.save(); g.globalCompositeOperation = 'destination-out'; g.drawImage(mask, 0, 0); g.restore(); touched(L); }
  const needSel = () => { settle(); if (sel) return true; toast('先に、範囲を選んでください（四角・なげなわ・自動選択）'); return false; };
  const usesGen = () => [...new Set(layers.flatMap((L) => (L.visible && L.gen) || []))]; // 見えている絵に使った、生成塗りつぶしの AI
  const selActs = {
    copy() { if (!needSel() || !roomForLayer()) return; const c = masked(composite()), ai = usesGen(); record(stPart()); insertLayer(newLayer(nextName('写し'), c)); active.gen = ai; refresh(); },
    cut() { if (!needSel() || !roomForLayer()) return; const t = target(); if (!t) return; const c = masked(t.L.c); record(pxPart(t.L, sel.bounds), stPart()); punch(t.L, sel.mask); const L = newLayer(nextName('切り抜き'), c); L.op = t.L.op; L.gen = t.L.gen; insertLayer(L); refresh(); },
    clear() { if (!needSel()) return; const t = target(); if (!t) return; record(pxPart(t.L, sel.bounds)); punch(t.L, sel.mask); refresh(); },
    keep() { if (!needSel()) return; const t = target(); if (!t) return; record(pxPart(t.L, all())); punch(t.L, inverted(sel.mask)); refresh(); },
    fill() {
      if (!needSel()) return;
      if (!active.visible) { toast('非表示のレイヤーには、塗れません'); return; }
      record(pxPart(active, sel.bounds));
      const c = mk(W, H), g = c.getContext('2d'); g.fillStyle = brush.color; g.fillRect(0, 0, W, H);
      active.c.getContext('2d').drawImage(masked(c), 0, 0); touched(active); refresh();
    },
  };
  let draft = null; // 選んでいる途中：{ kind, pts, mode }
  function draftPath() {
    const p = new Path2D(), a = draft.pts;
    if (draft.kind === 'rect') { const r = draftRect(); p.rect(r.x, r.y, r.w, r.h); } else { a.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y))); p.closePath(); }
    return p;
  }
  function draftRect() { const a = draft.pts[0], b = draft.pts[draft.pts.length - 1], x = clamp(Math.round(Math.min(a.x, b.x)), 0, W), y = clamp(Math.round(Math.min(a.y, b.y)), 0, H); return { x, y, w: clamp(Math.round(Math.max(a.x, b.x)), 0, W) - x, h: clamp(Math.round(Math.max(a.y, b.y)), 0, H) - y }; }
  function endDraft() {
    const d = draft, xs = d.pts.map((p) => p.x), ys = d.pts.map((p) => p.y), path = draftPath();
    draft = null;
    if (Math.max(...xs) - Math.min(...xs) < 1.5 && Math.max(...ys) - Math.min(...ys) < 1.5) { if (d.mode === 'new') setSel(null); request(); return; }
    const m = mk(W, H), g = m.getContext('2d'); g.fillStyle = '#fff'; g.fill(path); combine(m, d.mode); request();
  }

  // ---------- 描く（ブラシ・消しゴム・コピースタンプ） ----------
  let stroke = null;
  function startStroke(p, pr) {
    settle();
    if (!active.visible) { toast(`「${active.name}」は、非表示です。表示してから描いてください`); return false; }
    if (tool === 'stamp') {
      if (!stampSrc) { toast('先に、写し元を Alt を押しながらクリックしてください'); return false; }
      if (!stampOff) stampOff = { x: Math.round(p.x - stampSrc.x), y: Math.round(p.y - stampSrc.y) };
    }
    if (tool === 'brush') useColor(brush.color);
    const P = paintOf(tool);
    for (const c of [before, buffer]) c.getContext('2d').clearRect(0, 0, W, H);
    before.getContext('2d').drawImage(active.c, 0, 0);
    stroke = { tool, L: active, P: { ...P }, color: tool === 'brush' ? brush.color : '#000000', last: null, rest: 0, dirty: null, box: null, tip: null, snap: tool === 'stamp' ? composite() : null };
    if (P.soft > 0) {
      // 中心から端へ、なめらかに薄くなる筆先
      const n = Math.max(2, Math.ceil(P.size) + 2), t = mk(n, n), g = t.getContext('2d'), gr = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, P.size / 2);
      const a = (v) => stroke.color + Math.round(v * 255).toString(16).padStart(2, '0'), h = 1 - P.soft / 100;
      gr.addColorStop(0, a(1)); for (let i = 0; i <= 8; i++) { const q = i / 8; gr.addColorStop(h + (1 - h) * q, a(0.5 + 0.5 * Math.cos(Math.PI * q))); }
      g.fillStyle = gr; g.fillRect(0, 0, n, n); stroke.tip = t;
    }
    moveStroke(p, pr); return true;
  }
  const grow = (r, x, y, w, h) => (r ? { x: Math.min(r.x, x), y: Math.min(r.y, y), w: Math.max(r.x + r.w, x + w) - Math.min(r.x, x), h: Math.max(r.y + r.h, y + h) - Math.min(r.y, y) } : { x, y, w, h });
  function moveStroke(p, pr) {
    const S = stroke, g = buffer.getContext('2d'), size = Math.max(0.5, S.P.size * pr), a = S.last || { ...p, size };
    g.fillStyle = g.strokeStyle = S.color;
    if (!S.tip) {
      if (!S.last) { g.beginPath(); g.arc(p.x, p.y, size / 2, 0, 7); g.fill(); } else { g.lineCap = 'round'; g.lineWidth = (a.size + size) / 2; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(p.x, p.y); g.stroke(); }
    } else {
      const dot = (x, y, s) => { const n = S.tip.width * s / S.P.size; g.drawImage(S.tip, x - n / 2, y - n / 2, n, n); };
      const L = Math.hypot(p.x - a.x, p.y - a.y), gap = Math.max(1, size * 0.12);
      if (!S.last) { dot(p.x, p.y, size); S.rest = gap; } else {
        let t = S.rest;
        for (; t <= L; t += gap) { const q = t / L; dot(a.x + (p.x - a.x) * q, a.y + (p.y - a.y) * q, a.size + (size - a.size) * q); }
        S.rest = t - L;
      }
    }
    const m = Math.max(a.size, size) / 2 + 3, x = Math.min(a.x, p.x) - m, y = Math.min(a.y, p.y) - m, w = Math.abs(a.x - p.x) + m * 2, h = Math.abs(a.y - p.y) + m * 2;
    S.dirty = grow(S.dirty, x, y, w, h); S.box = grow(S.box, x, y, w, h);
    S.last = { x: p.x, y: p.y, size };
  }
  // 変わった所だけ、「描く前の絵」に、いまの線を重ね直す
  function flushStroke() {
    const S = stroke, r = clipRect(S.dirty); S.dirty = null;
    if (r.w <= 0 || r.h <= 0) return;
    const region = (c, fn) => { const g = c.getContext('2d'); g.save(); g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip(); g.clearRect(r.x, r.y, r.w, r.h); fn(g); g.restore(); };
    region(scratch, (g) => {
      g.drawImage(buffer, 0, 0);
      if (S.snap) { g.globalCompositeOperation = 'source-in'; g.drawImage(S.snap, stampOff.x, stampOff.y); }
      if (sel) { g.globalCompositeOperation = 'destination-in'; g.drawImage(sel.mask, 0, 0); }
    });
    region(S.L.c, (g) => {
      g.drawImage(before, 0, 0);
      g.globalAlpha = S.P.op / 100; if (S.tool === 'erase') g.globalCompositeOperation = 'destination-out';
      g.drawImage(scratch, 0, 0);
    });
  }
  function endStroke() {
    if (stroke.dirty) flushStroke();
    const S = stroke, r = clipRect(S.box); stroke = null;
    if (r.w > 0 && r.h > 0) { record(pxPart(S.L, r, before)); touched(S.L); }
    refresh();
  }
  function pickColor(p) {
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const c = mk(1, 1), g = c.getContext('2d');
    for (const L of layers) if (L.visible) { g.globalAlpha = L.op / 100; g.drawImage(L.c, x, y, 1, 1, 0, 0, 1, 1); }
    const d = g.getImageData(0, 0, 1, 1).data;
    if (!d[3]) { toast('透明な所です'); return; }
    brush.color = '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    useColor(brush.color); options();
  }
  function useColor(c) { const i = recent.indexOf(c); if (i === 0) return; if (i > 0) recent.splice(i, 1); recent.unshift(c); recent.length = Math.min(recent.length, 8); }

  // ---------- 移動・変形 ----------
  let float = null; // { L, img, mask, b, x, y（中心）, sx, sy, a, base, before, sel }
  function startFloat() {
    if (float) return true;
    const t = target(); if (!t) return false;
    const { L, b } = t, keep = cutOut(L.c, all()), img = sel ? masked(L.c) : keep;
    if (sel) punch(L, sel.mask); else L.c.getContext('2d').clearRect(0, 0, W, H);
    float = { L, b, img: cutOut(img, b), mask: sel ? cutOut(sel.mask, b) : null, base: cutOut(L.c, all()), before: keep, x: b.x + b.w / 2, y: b.y + b.h / 2, sx: 1, sy: 1, a: 0 };
    float.x0 = float.x; float.y0 = float.y;
    drawFloat(); refresh(); return true;
  }
  const floatMoved = () => float.x !== float.x0 || float.y !== float.y0 || float.sx !== 1 || float.sy !== 1 || float.a !== 0;
  function stampFloat(g, img) { const f = float; g.save(); g.translate(f.x, f.y); g.rotate(f.a); g.scale(f.sx, f.sy); g.imageSmoothingQuality = 'high'; g.drawImage(img, -f.b.w / 2, -f.b.h / 2); g.restore(); }
  function drawFloat() { const g = float.L.c.getContext('2d'); g.clearRect(0, 0, W, H); g.drawImage(float.base, 0, 0); stampFloat(g, float.img); request(); }
  function endFloat(ok) {
    if (!float) return;
    const f = float;
    if (ok && floatMoved()) {
      const parts = [pxPart(f.L, all(), f.before)];
      if (f.mask) { parts.push(selPart()); const m = mk(W, H); stampFloat(m.getContext('2d'), f.mask); sel = makeSel(m); }
      record(...parts);
    } else { const g = f.L.c.getContext('2d'); g.clearRect(0, 0, W, H); g.drawImage(f.before, 0, 0); }
    float = null; touched(f.L); refresh();
  }
  function floatBox() {
    const f = float, c = Math.cos(f.a), s = Math.sin(f.a), at = (x, y) => ({ x: f.x + x * c - y * s, y: f.y + x * s + y * c }), w = f.b.w / 2 * f.sx, h = f.b.h / 2 * f.sy;
    return { corners: [at(-w, -h), at(w, -h), at(w, h), at(-w, h)], top: at(0, -h), rot: at(0, -h - Math.sign(h || 1) * 28 / V.s) };
  }
  let grab = null;
  // 動かしている物の、左・中央・右（上・中央・下）を、近いガイド線にそろえる
  function snapFloat() {
    const c = floatBox().corners;
    for (const v of [true, false]) {
      const a = c.map((q) => (v ? q.x : q.y)), lo = Math.min(...a), hi = Math.max(...a);
      const d = [lo, hi, (lo + hi) / 2].map((q) => snapTo(v, q) - q).filter(Boolean).sort((m, n) => Math.abs(m) - Math.abs(n))[0];
      if (d) float[v ? 'x' : 'y'] += d;
    }
  }
  function startGrab(p) {
    if (!startFloat()) return false;
    const b = floatBox(), near = (q) => Math.hypot(q.x - p.x, q.y - p.y) < 11 / V.s, i = b.corners.findIndex(near);
    grab = { kind: near(b.rot) ? 'rot' : i >= 0 ? 'size' : 'move', p, f: { x: float.x, y: float.y, sx: float.sx, sy: float.sy, a: float.a }, fix: i >= 0 ? b.corners[(i + 2) % 4] : null, i };
    return true;
  }
  function moveGrab(p, free) {
    const f = float, o = grab.f;
    if (grab.kind === 'move') { f.x = o.x + Math.round(p.x - grab.p.x); f.y = o.y + Math.round(p.y - grab.p.y); snapFloat(); }
    else if (grab.kind === 'rot') { f.a = o.a + Math.atan2(p.y - f.y, p.x - f.x) - Math.atan2(grab.p.y - f.y, grab.p.x - f.x); if (free) f.a = Math.round(f.a / (Math.PI / 12)) * Math.PI / 12; }
    else {
      // 反対の角を止めたまま、伸び縮みさせる
      const c = Math.cos(f.a), s = Math.sin(f.a), dx = p.x - grab.fix.x, dy = p.y - grab.fix.y, u = dx * c + dy * s, v = -dx * s + dy * c;
      let sx = Math.max(0.01, u * (grab.i === 1 || grab.i === 2 ? 1 : -1) / f.b.w), sy = Math.max(0.01, v * (grab.i >= 2 ? 1 : -1) / f.b.h);
      if (!free) { const k = Math.max(0.01, (sx / o.sx + sy / o.sy) / 2); sx = o.sx * k; sy = o.sy * k; }
      f.sx = sx; f.sy = sy;
      const hx = f.b.w * sx / 2 * (grab.i === 1 || grab.i === 2 ? 1 : -1), hy = f.b.h * sy / 2 * (grab.i >= 2 ? 1 : -1);
      f.x = grab.fix.x + hx * c - hy * s; f.y = grab.fix.y + hx * s + hy * c;
    }
    drawFloat();
  }

  // ---------- 切り出し ----------
  const RATIOS = [['', '自由'], ['src', 'いまの比率'], ['16:9', '16:9'], ['4:3', '4:3'], ['2.39:1', '2.39:1'], ['1.85:1', '1.85:1'], ['1:1', '1:1'], ['9:16', '9:16']];
  let cropRatio = '';
  const ratio = () => { if (!cropRatio) return 0; if (cropRatio === 'src') return W / H; const [a, b] = cropRatio.split(':'); return a / b; };
  function resetCrop() { crop = W ? { ...(sel ? sel.bounds : all()) } : null; if (crop && ratio()) shapeCrop(); }
  // いまの枠の中に収まる、選んだ比率のいちばん大きい枠にする
  function shapeCrop() { const k = ratio(); if (!k) return; const w = clamp(Math.round(Math.min(crop.w, crop.h * k)), 1, W), h = clamp(Math.round(w / k), 1, H); crop = { x: clamp(Math.round(crop.x + (crop.w - w) / 2), 0, W - w), y: clamp(Math.round(crop.y + (crop.h - h) / 2), 0, H - h), w, h }; }
  function cropHandles() {
    const { x, y, w, h } = crop, out = [];
    for (const j of [0, 1, 2]) for (const i of [0, 1, 2]) if ((i !== 1 || j !== 1) && (!ratio() || (i !== 1 && j !== 1))) out.push({ i, j, x: x + w * i / 2, y: y + h * j / 2 }); // 比率を決めたときは、角だけ
    return out;
  }
  function startCrop(p) {
    if (!crop) resetCrop();
    const q = cropHandles().find((o) => Math.hypot(o.x - p.x, o.y - p.y) < 11 / V.s), c = crop, inside = p.x > c.x && p.y > c.y && p.x < c.x + c.w && p.y < c.y + c.h, whole = c.w === W && c.h === H;
    if (q) cropGrab = { i: q.i, j: q.j, c: { ...c } };
    else if (inside && !whole) cropGrab = { move: p, c: { ...c } };
    else { const s = snapPt(p); cropGrab = { i: 2, j: 2, fresh: p, c: { x: clamp(s.x, 0, W), y: clamp(s.y, 0, H), w: 0, h: 0 } }; } // 枠の外から（はじめの、全体の枠のときは中からでも）：新しく囲む
  }
  function moveCrop(raw) {
    const G = cropGrab, c = G.c, k = ratio();
    if (G.move) {
      let x = c.x + raw.x - G.move.x, y = c.y + raw.y - G.move.y;
      const a = snapTo(true, x), b = snapTo(true, x + c.w), d = snapTo(false, y), e = snapTo(false, y + c.h);
      x = a !== x ? a : b - c.w; y = d !== y ? d : e - c.h;
      crop = { ...c, x: clamp(Math.round(x), 0, W - c.w), y: clamp(Math.round(y), 0, H - c.h) }; return;
    }
    if (G.fresh && Math.hypot(raw.x - G.fresh.x, raw.y - G.fresh.y) * V.s < 4) return; // 押しただけでは、枠を変えない
    const p = snapPt(raw), px = clamp(p.x, 0, W), py = clamp(p.y, 0, H);
    let x0 = c.x, x1 = c.x + c.w, y0 = c.y, y1 = c.y + c.h;
    const ax = G.i === 0 ? x1 : x0, ay = G.j === 0 ? y1 : y0; // 止めておく側
    if (G.i !== 1) { x0 = Math.min(ax, px); x1 = Math.max(ax, px); }
    if (G.j !== 1) { y0 = Math.min(ay, py); y1 = Math.max(ay, py); }
    if (k) {
      const right = px >= ax, down = py >= ay, w = Math.min(Math.max(x1 - x0, (y1 - y0) * k), right ? W - ax : ax, (down ? H - ay : ay) * k), h = w / k;
      x0 = right ? ax : ax - w; x1 = x0 + w; y0 = down ? ay : ay - h; y1 = y0 + h;
    }
    const w = clamp(Math.round(x1 - x0), 1, W), h = clamp(Math.round(y1 - y0), 1, H);
    crop = { x: clamp(Math.round(x0), 0, W - w), y: clamp(Math.round(y0), 0, H - h), w, h };
  }
  function cropSizeText() { const a = $('cropW'), b = $('cropH'); if (a && crop) { a.value = crop.w; b.value = crop.h; } }
  // すべてのレイヤー・編集前の絵・選択範囲・ガイド線を、まとめて作り直す
  function rebuild(w, h, paint, moveGuideTo) {
    const part = docPart(), old = sel;
    const make = (c) => { const o = mk(w, h); paint(o.getContext('2d'), c); return o; };
    for (const L of layers) { L.c = make(L.c); L.thumb = null; }
    orig = make(orig); const m = old && make(old.mask);
    W = w; H = h; guides = guides.map(moveGuideTo).filter((q) => q.p >= 0 && q.p <= (q.v ? W : H)); sel = m ? makeSel(m) : null;
    record(part); sizeChanged(); refresh();
  }
  function applyCrop() {
    settle();
    if (!crop || (crop.w === W && crop.h === H)) { toast('切り出す範囲を、ドラッグで囲んでください'); return; }
    const c = crop; rebuild(c.w, c.h, (g, src) => g.drawImage(src, -c.x, -c.y), (q) => ({ v: q.v, p: q.p - (q.v ? c.x : c.y) }));
    toast(`${W}×${H} に切り出しました（Ctrl+Z で戻せます）`);
  }

  // ---------- 解像度変更 ----------
  const size = { w: 0, h: 0, lock: true, sharp: false };
  function applySize() {
    settle();
    const w = Math.round(size.w), h = Math.round(size.h);
    if (!(w >= 1 && h >= 1)) { toast('幅と高さを、1 以上で入れてください'); return; }
    if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) { toast(`大きすぎます（1 辺 ${MAX_SIDE} px・全体で ${MAX_PIXELS / 1e6} 百万画素まで）`); return; }
    if (w === W && h === H) { toast('いまと同じ大きさです'); return; }
    const kx = w / W, ky = h / H;
    rebuild(w, h, (g, src) => {
      // 小さくするときは、半分ずつ縮めて、線がとぎれないようにする
      let c = src; if (!size.sharp) while (c.width >= w * 2 && c.height >= h * 2) { const n = mk(Math.ceil(c.width / 2), Math.ceil(c.height / 2)), q = n.getContext('2d'); q.imageSmoothingQuality = 'high'; q.drawImage(c, 0, 0, n.width, n.height); c = n; }
      g.imageSmoothingEnabled = !size.sharp; g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, w, h);
    }, (q) => ({ v: q.v, p: Math.round(q.p * (q.v ? kx : ky)) }));
    toast(`${W}×${H} に変えました（Ctrl+Z で戻せます）`);
  }
  function sizePanel() {
    const num = (key) => el('input', { id: 'size' + key.toUpperCase(), type: 'number', min: 1, max: MAX_SIDE, value: size[key], onkeydown: (e) => { if (e.key === 'Enter') applySize(); }, oninput: () => { size[key] = +e(key).value; if (size.lock && size[key] > 0) { const o = key === 'w' ? 'h' : 'w'; size[o] = Math.max(1, Math.round(key === 'w' ? size.w * H / W : size.h * W / H)); e(o).value = size[o]; } } });
    const e = (key) => $('size' + key.toUpperCase()), set = (w, h) => () => { size.w = w; size.h = h; options(); };
    size.w = size.w || W; size.h = size.h || H;
    const pc = (k) => btn(`${k}%`, set(Math.max(1, Math.round(W * k / 100)), Math.max(1, Math.round(H * k / 100))));
    return [note(`いまの大きさ：${W}×${H}`), el('div', { className: 'row' }, '幅', num('w'), '高さ', num('h')), check('縦横の比率を保つ', size, 'lock'), el('div', { className: 'row' }, pc(50), pc(200), pc(400), inSize && (inSize.w !== W || inSize.h !== H) ? btn(`開いたとき（${inSize.w}×${inSize.h}）`, set(inSize.w, inSize.h)) : null),
      check('くっきり（点のまま拡大・縮小する）', size, 'sharp'), el('div', { className: 'row' }, btn('大きさを変える', applySize, 'small primary')), note('すべてのレイヤーを、まとめて変えます。拡大しても、細かい所が描き足されるわけではありません。')];
  }
  function cropPanel() {
    const num = (id, k) => el('input', { id, type: 'number', min: 1, value: crop ? crop[k] : '', onkeydown: (e) => { if (e.key === 'Enter') { e.target.blur(); applyCrop(); } }, onchange: (e) => {
      const v = Math.round(+e.target.value), q = ratio(); if (!crop || !(v >= 1)) return cropSizeText();
      let w = k === 'w' ? v : q ? v * q : crop.w, h = k === 'h' ? v : q ? v / q : crop.h; if (q) { const f = Math.min(1, W / w, H / h); w *= f; h *= f; }
      w = clamp(Math.round(w), 1, W); h = clamp(Math.round(h), 1, H); crop = { x: clamp(crop.x, 0, W - w), y: clamp(crop.y, 0, H - h), w, h }; cropSizeText(); request();
    } });
    const s = el('select', { id: 'cropRatio', onchange: () => { cropRatio = s.value; if (crop) { if (cropRatio) shapeCrop(); cropSizeText(); request(); } } }, RATIOS.map(([v, t]) => el('option', { value: v, textContent: t }))); s.value = cropRatio;
    return [el('label', { className: 'row' }, '比率', s), el('div', { className: 'row' }, '幅', num('cropW', 'w'), '高さ', num('cropH', 'h')), el('div', { className: 'row' }, btn('切り出す', applyCrop, 'small primary', 'Enter'), btn('枠を全体に戻す', () => { crop = all(); shapeCrop(); cropSizeText(); request(); }, 'small', 'Esc')),
      note('残したい所を、ドラッグで囲みます。枠の点で大きさ、枠の中で位置を変えられます。明るい所だけが残ります。')];
  }

  // ---------- 生成塗りつぶし（Google の Nano Banana 3、自分のパソコンの ComfyUI で動く Qwen-Image-Edit、またはこのブラウザの中の LaMa） ----------
  // 選んだ所の周りを切り取った絵と、「変えてよい所だけ白」のマスクを渡し、返ってきた絵を、選んだ所だけの新しいレイヤーにする。作る所ごとの違いは、GEN_BY にまとめる。
  //   ・絵をこのパソコンの外に送るときは、毎回、送る絵そのものを見せて、「送って作る」を押したときだけ送る（このパソコンの ComfyUI なら、すぐ作り始める）
  //   ・選んだ所の外は、返ってきた絵を使わない（AI が外を少し変えてしまっても、元の絵のまま）
  //   ・API キーなどの設定は、レイアウトカメラ（layout-camera.html の nb）と同じ所に置き、共通にする。ほかの項目は、書き換えずに残す
  //   ・マスクの決まり（Google の文書）：base_image と同じ大きさの白黒の PNG。白（127 より上）だけが変わる。絵は 512×512 以上、2K の枠まで、縦横比は 8:1 まで
  const NB_KEY = 'checkEditor.layoutCamera.nanoBanana', GEN_KEY = 'imageEditor.gen';
  const NB_DEFAULT = { key: '', thinking: 'medium', api: 'interactions', model: 'gemini-nano-banana-3', url: 'https://generativelanguage.googleapis.com', timeout: 300, consent: false };
  const stored = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
  const nbConf = () => { const c = { ...NB_DEFAULT, ...stored(NB_KEY) }; c.model = String(c.model || '').trim() || NB_DEFAULT.model; c.url = String(c.url || '').trim().replace(/\/+$/, '') || NB_DEFAULT.url; return c; };
  const gen = { prompt: '', by: 'google', keepIn: false, size: 'auto', soft: 2, ...stored(GEN_KEY) };
  let genGroup = null; // 同じ範囲で作った案：{ sel, list: [レイヤー] }
  let genStop = null;  // 作っている間の AbortController
  const keepGen = () => store(GEN_KEY, { by: gen.by, size: gen.size, soft: gen.soft });
  const GEN_RATIOS = [[1, 1], [2, 3], [3, 2], [3, 4], [4, 3], [4, 5], [5, 4], [9, 16], [16, 9], [21, 9], [1, 4], [4, 1]], GEN_PATCH = 32, GEN_PATCHES = 2048;
  // 送る範囲：選んだ所に、周りの様子がわかるだけの余白を付ける。返ってくる絵の比率がずれないように、受け付ける比率に合わせる
  function genArea(b) {
    if (genBy().area) return genBy().area(b);
    const pad = Math.max(64, Math.max(b.w, b.h) / 2), w = Math.min(W, Math.max(512, b.w + pad * 2)), h = Math.min(H, Math.max(512, b.h + pad * 2));
    let best = null;
    for (const k of [...GEN_RATIOS.map(([x, y]) => x / y), W / H]) { const x = Math.round(Math.max(w, h * k)), y = Math.round(Math.max(h, w / k)); if (x <= W && y <= H && (!best || x * y < best.w * best.h)) best = { w: x, h: y }; }
    const a = best || { w: Math.round(w), h: Math.round(h) };
    a.x = clamp(Math.round(b.x + b.w / 2 - a.w / 2), 0, W - a.w); a.y = clamp(Math.round(b.y + b.h / 2 - a.h / 2), 0, H - a.h);
    genBy().scale(a);
    return a;
  }
  // 送る大きさ（Google）：短い辺は 512 以上、32×32 のます目で 2048 個まで（1920×1080 が、ちょうど入る）
  function googleScale(a) {
    let k = Math.max(1, 512 / Math.min(a.w, a.h));
    const patches = (q) => Math.ceil(Math.round(a.w * q) / GEN_PATCH) * Math.ceil(Math.round(a.h * q) / GEN_PATCH);
    while (patches(k) > GEN_PATCHES) k *= 0.985;
    a.sw = Math.round(a.w * k); a.sh = Math.round(a.h * k);
  }
  const genOutSize = (a) => (gen.size !== 'auto' ? gen.size : Math.max(a.sw, a.sh) > 1100 ? '2K' : '1K');
  // 同じ範囲のまま、もう一度作るとき：前の案を外した絵から作り直して、案を足す
  const genAgain = () => (genGroup && genGroup.sel === sel ? genGroup.list.filter((L) => layers.includes(L)) : []);
  function genInput() {
    const a = genArea(sel.bounds), skip = genAgain(), base = mk(a.sw, a.sh), g = base.getContext('2d'), src = mk(W, H), sg = src.getContext('2d');
    sg.fillStyle = '#fff'; sg.fillRect(0, 0, W, H); // 透明な所は、白にして送る
    for (const L of layers) if (L.visible && !skip.includes(L)) { sg.globalAlpha = L.op / 100; sg.drawImage(L.c, 0, 0); }
    g.imageSmoothingQuality = 'high'; g.drawImage(src, a.x, a.y, a.w, a.h, 0, 0, a.sw, a.sh);
    const mask = mk(a.sw, a.sh), m = mask.getContext('2d'); m.drawImage(sel.mask, a.x, a.y, a.w, a.h, 0, 0, a.sw, a.sh);
    const d = m.getImageData(0, 0, a.sw, a.sh); let any = false;
    for (let i = 0; i < d.data.length; i += 4) { const v = d.data[i + 3] > (genBy().eraseOnly ? 0 : 127) ? 255 : 0; any = any || !!v; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; }
    m.putImageData(d, 0, 0);
    return { a, base, mask, any };
  }
  function genPrompt(t) {
    const blend = 'Match the surrounding art style, line weight, coloring, shading, lighting, grain and perspective exactly, so that the edit blends in seamlessly. Do not add borders, frames, captions or watermarks.';
    return t ? `Edit only the masked area as follows: ${t}\n${blend}` : `Remove the object inside the masked area completely, and fill the area by naturally continuing the surrounding background. Do not add any new object.\n${blend}`;
  }
  const b64 = (c) => c.toDataURL('image/png').split(',')[1];
  function genRequest(q, c, text, size) {
    const base = b64(q.base), mask = b64(q.mask), think = ['minimal', 'medium', 'high'].includes(c.thinking) ? c.thinking : 'medium';
    if (c.api === 'generate') {
      const part = (data, t) => ({ inlineData: { mimeType: 'image/png', data }, imageMetadata: { referenceType: t } });
      return { url: `${c.url}/v1beta/models/${encodeURIComponent(c.model)}:generateContent`, body: { contents: [{ parts: [part(base, 'BASE_IMAGE'), part(mask, 'MASK'), { text }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], thinkingConfig: { thinkingLevel: think.toUpperCase() }, imageConfig: { imageSize: size } } } };
    }
    const im = (data, t) => ({ type: 'image', mime_type: 'image/png', data, annotations: [{ type: 'image_metadata', reference_type: t }] });
    // store: false … Google 側に、やりとりの履歴を残さない
    return { url: `${c.url}/v1beta/interactions`, body: { model: c.model, input: [im(base, 'base_image'), im(mask, 'mask'), { type: 'text', text }], response_modalities: ['text', 'image'], generation_config: { thinking_level: think }, response_format: { type: 'image', mime_type: 'image/png', image_size: size }, store: false } };
  }
  const nbFetch = (url, init) => fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', ...init });
  const said = (msg) => Object.assign(new Error(msg), { said: true });
  const genErrText = (e) => (e && e.said ? e.message : e instanceof TypeError ? 'Google の API につながりませんでした。ネットワークを確認してください' : (e && e.message) || String(e));
  function apiError(j, status, c) {
    const er = ((Array.isArray(j) ? j[0] : j) || {}).error || {};
    let raw = String(er.message || '').replace(/\s+/g, ' ').trim(); if (c.key) raw = raw.split(c.key).join('（キー）'); // キーそのものは、画面に出さない
    const tail = raw ? `（Google からの返事：${raw.slice(0, 220)}）` : `（${status}）`;
    if (/api key not valid|API_KEY_INVALID/i.test(raw + JSON.stringify(er.details || ''))) return 'API キーが正しくありません' + tail;
    if (status === 401 || status === 403) return 'この API キーでは使えませんでした。キーが正しいか、有料枠（課金）が有効かを確認してください' + tail;
    if (status === 404) return `モデル「${c.model}」が見つかりませんでした` + tail;
    if (status === 429) return '利用の上限に達しています。少し待つか、有料枠（課金）の設定を確認してください' + tail;
    return (status >= 500 ? 'Google 側でエラーが起きました。少し待って、もう一度お試しください' : 'Google の API が受け付けませんでした') + tail;
  }
  // 返事から、できた絵と文章を取り出す（考えている途中の絵は、使わない）
  function genParse(j) {
    const imgs = [], texts = [], root = (Array.isArray(j) ? j[0] : j) || {};
    const put = (o) => { const d = o && (o.inlineData || o.inline_data || ((o.type === 'image' || !o.type) && typeof o.data === 'string' && o)); if (d && d.data) imgs.push({ data: d.data, mime: d.mimeType || d.mime_type || 'image/png' }); else if (o && typeof o.text === 'string' && o.text.trim()) texts.push(o.text.trim()); };
    for (const st of root.steps || []) if (st && st.type === 'model_output') (st.content || []).forEach(put);
    (root.outputs || []).forEach(put); if (root.output_image) put(root.output_image);
    for (const q of root.candidates || []) for (const p of (q.content && q.content.parts) || []) if (!p.thought) put(p);
    return { image: imgs[imgs.length - 1] || null, text: texts.join(' ') };
  }
  async function genCall(q, c, text, size, signal) {
    const rq = genRequest(q, c, text, size), res = await nbFetch(rq.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': c.key }, body: JSON.stringify(rq.body), signal });
    const body = await res.text(); let j = null; try { j = JSON.parse(body); } catch { /* JSON ではない返事 */ }
    if (!res.ok) throw said(apiError(j, res.status, c));
    const out = genParse(j);
    if (!out.image) throw said('絵が返ってきませんでした。言葉を変えて、もう一度お試しください' + (out.text ? `（Google からの返事：${out.text.slice(0, 220)}）` : ''));
    try { return await createImageBitmap(new Blob([Uint8Array.from(atob(out.image.data.replace(/\s+/g, '')), (ch) => ch.charCodeAt(0))], { type: out.image.mime })); } catch { throw said('返ってきた絵を読めませんでした'); }
  }

  // ---- 自分のパソコンの ComfyUI（Qwen-Image-Edit）。設定は、レイアウトカメラ（layout-camera.html の qw）と共通 ----
  const QW_KEY = 'checkEditor.layoutCamera.qwen', QW_DEFAULT = { url: 'http://127.0.0.1:8188', unet: '', clip: '', vae: '', lightning: '', steps: '', cfg: '', timeout: 600, consent: false };
  const qwUrl = (u) => String(u || '').trim().replace(/\/+$/, '');
  const qwConf = () => { const c = { ...QW_DEFAULT, ...stored(QW_KEY) }; c.url = qwUrl(c.url); return c; };
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };
  const isLocal = (u) => { const h = hostOf(u); return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '::1'; }; // このパソコン自身（絵が外に出ない）か
  const isLan = (u) => { const h = hostOf(u); return /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(h) || h.endsWith('.local'); };
  const qwFetch = (base, path, init = {}) => fetch(base + path, isLan(base) && location.protocol === 'https:' ? { ...init, targetAddressSpace: 'local' } : init);
  const qwJson = (base, path, body, signal) => qwFetch(base, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const QW_CORS = '起動オプション --enable-cors-header を付けて、ComfyUI を起動し直してください';
  const qwErrText = (e) => (e && e.said ? e.message : e instanceof TypeError ? 'ComfyUI につながりませんでした。ComfyUI が起動しているか、起動オプション --enable-cors-header を付けているか、URL、ブラウザの「このデバイスのほかのアプリやサービスへのアクセス」の許可を確認してください' : (e && e.message) || String(e));
  // 約 100 万画素・縦横とも 16 の倍数（Qwen-Image-Edit が扱う大きさ）
  function qwScale(a) { const k = Math.sqrt(1024 * 1024 / (a.w * a.h)); a.sw = Math.max(256, Math.round(a.w * k / 16) * 16); a.sh = Math.max(256, Math.round(a.h * k / 16) * 16); }
  // この AI は、マスクの場所を絵として見られない。中身を使わないときは、変える所を単色で塗りつぶした絵を見せて、「この色の所を…」と伝える
  const QW_MARK = '#ff00ff';
  function qwPrompt(t, keepIn) {
    const blend = 'Keep everything else exactly the same. Match the surrounding art style, line weight, coloring, shading, lighting and perspective, so that the result looks like one seamless original picture.';
    if (keepIn && t) return `${t}\n${blend}`;
    return (t ? `The flat magenta area is a hole in the picture. Fill the whole magenta area with: ${t}` : 'The flat magenta area is a hole in the picture. Fill the whole magenta area by naturally continuing the surrounding background, without adding any new object or character.') + `\nNo magenta may remain. ${blend}`;
  }
  // ComfyUI の標準ノードだけのワークフロー（API 形式）。絵と文の渡し方は、レイアウトカメラの qwGraph と同じ。角度の LoRA は使わず、マスクの所だけを描き直す
  function qwGraph(img, prompt, seed, c) {
    const v2511 = !/2509/.test(c.unet), fast = !!c.lightning, steps = +c.steps > 0 ? Math.round(+c.steps) : fast ? (/8.?steps/i.test(c.lightning) ? 8 : 4) : 20;
    const cfg = c.cfg !== '' && c.cfg != null && isFinite(+c.cfg) ? +c.cfg : fast ? 1 : v2511 ? 4 : 2.5;
    const node = (class_type, inputs) => ({ class_type, inputs }), text = (prompt) => node('TextEncodeQwenImageEditPlus', { clip: ['2', 0], vae: ['3', 0], image1: ['5', 0], prompt });
    const g = {
      1: node('UNETLoader', { unet_name: c.unet, weight_dtype: 'default' }), 2: node('CLIPLoader', { clip_name: c.clip, type: 'qwen_image' }), 3: node('VAELoader', { vae_name: c.vae }),
      4: node('LoadImage', { image: img.base }), 5: node('LoadImage', { image: img.ref }), 6: node('LoadImageMask', { image: img.mask, channel: 'red' }),
      7: node('ModelSamplingAuraFlow', { model: [fast ? '17' : '1', 0], shift: v2511 ? 3.1 : 3 }), 8: node('CFGNorm', { model: ['7', 0], strength: 1 }),
      9: text(prompt), 10: text(''),
      12: node('VAEEncode', { pixels: ['4', 0], vae: ['3', 0] }), 13: node('SetLatentNoiseMask', { samples: ['12', 0], mask: ['6', 0] }),
      14: node('KSampler', { model: ['8', 0], seed, steps, cfg, sampler_name: 'euler', scheduler: 'simple', positive: [v2511 ? '18' : '9', 0], negative: [v2511 ? '19' : '10', 0], latent_image: ['13', 0], denoise: 1 }),
      15: node('VAEDecode', { samples: ['14', 0], vae: ['3', 0] }), 16: node('PreviewImage', { images: ['15', 0] }), // できた絵は、ComfyUI の一時フォルダに置く（保存フォルダには、ためない）
    };
    if (fast) g[17] = node('LoraLoaderModelOnly', { model: ['1', 0], lora_name: c.lightning, strength_model: 1 });
    if (v2511) for (const [to, from] of [[18, '9'], [19, '10']]) g[to] = node('FluxKontextMultiReferenceLatentMethod', { conditioning: [from, 0], reference_latents_method: 'index_timestep_zero' });
    return g;
  }
  function qwPromptError(j, status) {
    const names = { unet_name: '拡散モデル', clip_name: 'テキストエンコーダー', vae_name: 'VAE', lora_name: 'Lightning LoRA', image: '送った絵' }, miss = [], top = j && j.error;
    for (const ne of Object.values((j && j.node_errors) || {})) for (const e of ne.errors || []) { const inp = e.extra_info && e.extra_info.input_name; miss.push(e.type === 'value_not_in_list' && inp ? `${names[inp] || inp}「${e.extra_info.received_value}」が、ComfyUI にありません。設定の「つないで、モデルを調べる」で選び直してください` : `${ne.class_type || ''}：${e.message || e.type}${e.details ? `（${e.details}）` : ''}`); }
    if (top && top.type === 'missing_node_type') return `ComfyUI に、必要なノードがありません（${top.message || ''}）。ComfyUI を新しい版に更新してください`;
    return 'ComfyUI が受け付けませんでした：' + (miss.length ? [...new Set(miss)].join('、') : (top && top.message) || status);
  }
  const wait = (ms, signal) => new Promise((ok, no) => { const stop = () => { clearTimeout(t); no(new DOMException('aborted', 'AbortError')); }, t = setTimeout(() => { signal.removeEventListener('abort', stop); ok(); }, ms); if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true }); });
  const QW_ID = 'motioncheck-ie-' + Math.random().toString(36).slice(2, 10);
  async function qwCall(q, c, words, signal) {
    const base = c.url, keepIn = gen.keepIn && !!words, up = async (cv, name) => {
      const fd = new FormData(), blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      fd.append('image', blob, `${QW_ID}_${name}.png`); fd.append('type', 'input'); fd.append('overwrite', 'true'); // 同じ名前で上書きして、ためない
      const r = await qwFetch(base, '/upload/image', { method: 'POST', body: fd, signal });
      if (!r.ok) throw said(`ComfyUI に絵を渡せませんでした（${r.status}）${r.status === 403 ? '。' + QW_CORS : ''}`);
      const j = await r.json(); return (j.subfolder ? j.subfolder + '/' : '') + j.name;
    };
    const img = { base: await up(q.base, 'base'), mask: await up(q.mask, 'mask') };
    if (keepIn) img.ref = img.base; else {
      const m = mk(q.a.sw, q.a.sh), g = m.getContext('2d'), d = q.mask.getContext('2d').getImageData(0, 0, q.a.sw, q.a.sh), n = parseInt(QW_MARK.slice(1), 16);
      for (let i = 0; i < d.data.length; i += 4) { const on = d.data[i]; d.data[i] = n >> 16; d.data[i + 1] = (n >> 8) & 255; d.data[i + 2] = n & 255; d.data[i + 3] = on; }
      const o = mk(q.a.sw, q.a.sh); o.getContext('2d').putImageData(d, 0, 0); g.drawImage(q.base, 0, 0); g.drawImage(o, 0, 0); img.ref = await up(m, 'ref');
    }
    let r = await qwJson(base, '/prompt', { prompt: qwGraph(img, qwPrompt(words, keepIn), Math.floor(Math.random() * 2 ** 48), c), client_id: QW_ID }, signal);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.prompt_id) throw said(qwPromptError(j, r.status));
    const id = j.prompt_id;
    try {
      for (;;) { // できあがるのを待つ（/history に載ったら終わり）
        await wait(1000, signal);
        r = await qwFetch(base, '/history/' + encodeURIComponent(id), { signal }); if (!r.ok) continue;
        const h = (await r.json().catch(() => ({})))[id]; if (!h) continue;
        const st = h.status || {}, ms = st.messages || [];
        if (st.status_str === 'error') {
          if (ms.some((x) => x[0] === 'execution_interrupted')) throw said('ComfyUI 側で中止されました');
          const e = (ms.find((x) => x[0] === 'execution_error') || [])[1] || {}, t = String(e.exception_message || '');
          throw said(`ComfyUI で作れませんでした${e.node_type ? `（${e.node_type}）` : ''}：${t.trim().split('\n')[0].slice(0, 200)}${/out of memory|OOM|CUDA|allocat/i.test(t) ? '。GPU のメモリが足りない可能性があります（軽いモデルに替えるか、ほかの処理を止めてください）' : ''}`);
        }
        const im = Object.values(h.outputs || {}).flatMap((o) => o.images || [])[0];
        if (!im) { if (st.completed === false) continue; throw said('ComfyUI の結果に、絵がありません'); }
        r = await qwFetch(base, '/view?' + new URLSearchParams({ filename: im.filename, subfolder: im.subfolder || '', type: im.type || 'temp' }), { signal });
        if (!r.ok) throw said(`できた絵を受け取れませんでした（${r.status}）`);
        try { return await createImageBitmap(await r.blob()); } catch (e) { if (signal.aborted) throw e; throw said('できた絵を読めませんでした'); }
      }
    } catch (e) {
      // 中止・時間切れのときは、ComfyUI 側の処理も止める
      if (signal.aborted) { qwJson(base, '/queue', { delete: [id] }).catch(() => {}); qwJson(base, '/interrupt', { prompt_id: id }).catch(() => {}); }
      throw e;
    }
  }
  async function qwList(base, folder, cls, input, signal) { // 新しい版：/models/フォルダ名。古い版：/object_info/ノード名
    let r = await qwFetch(base, '/models/' + folder, { signal }); if (r.ok) { const j = await r.json().catch(() => null); if (Array.isArray(j)) return j.map(String); }
    r = await qwFetch(base, '/object_info/' + cls, { signal }); const j = r.ok ? await r.json().catch(() => null) : null, sp = j && j[cls] && j[cls].input && j[cls].input.required && j[cls].input.required[input];
    const list = sp && (Array.isArray(sp[0]) ? sp[0] : sp[1] && sp[1].options); return Array.isArray(list) ? list.map(String) : [];
  }
  // 設定画面の欄：[id, 設定の名前, 表示名, フォルダ, ノード, 入力, 選ぶ順]
  const QW_FILES = [['qwUnet', 'unet', '拡散モデル', 'diffusion_models', 'UNETLoader', 'unet_name', () => [/qwen.*edit.*2511/i, /qwen.*edit.*2509/i, /qwen.*image.*edit/i]], ['qwClip', 'clip', 'テキストエンコーダー', 'text_encoders', 'CLIPLoader', 'clip_name', () => [/qwen.*2\.5.*vl.*7b/i, /qwen.*vl/i]],
    ['qwVae', 'vae', 'VAE', 'vae', 'VAELoader', 'vae_name', () => [/qwen.*image.*vae/i, /qwen.*vae/i]], ['qwLight', 'lightning', 'Lightning LoRA', 'loras', 'LoraLoaderModelOnly', 'lora_name', (v) => [new RegExp(v + '.*lightning.*4steps', 'i'), new RegExp(v + '.*lightning', 'i')]]];
  function qwSettings(why = '') {
    const c = qwConf(), d = $('qwSet'), msg = (t, bad) => { $('qwMsg').textContent = t; $('qwMsg').classList.toggle('warn', !!bad); }, first = !c.unet;
    const sync = () => { const u = qwUrl($('qwUrl').value); $('qwOut').hidden = !u || isLocal(u); };
    $('qwUrl').value = c.url; $('qwTime').value = c.timeout; $('qwOk').checked = !!c.consent; for (const f of QW_FILES) $(f[0]).value = c[f[1]] || '';
    sync(); $('qwUrl').oninput = sync; msg(why, !!why);
    $('qwGo').onclick = async () => {
      const base = qwUrl($('qwUrl').value); if (!hostOf(base)) { msg('ComfyUI の URL を、http:// から入れてください', true); return; }
      msg('つないでいます…'); const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 15000);
      try {
        const r = await qwFetch(base, '/system_stats', { signal: ctl.signal }); if (!r.ok) throw said(`ComfyUI がエラーを返しました（${r.status}）。${r.status === 403 ? QW_CORS : 'URL を確認してください'}`);
        const lists = await Promise.all(QW_FILES.map((f) => qwList(base, f[3], f[4], f[5], ctl.signal)));
        QW_FILES.forEach((f, i) => {
          const v = $(f[0]).value.trim(), l = lists[i]; $(f[0] + 'List').replaceChildren(...l.map((n) => el('option', { value: n })));
          // 空欄と、ComfyUI にない名前だけ、それらしいファイルを入れる。Lightning は、空欄も選択のうちなので、はじめてのときだけ
          if (f[1] === 'lightning' ? (first && !v) || (v && !l.includes(v)) : !l.includes(v)) { const tests = f[6](/2509/.test($('qwUnet').value) ? '2509' : '2511'); $(f[0]).value = tests.map((t) => l.find((n) => t.test(n))).find(Boolean) || ''; }
        });
        const need = QW_FILES.slice(0, 3).filter((f) => !$(f[0]).value).map((f) => `${f[2]}（models/${f[3]}）`);
        msg(need.length ? `つながりましたが、見つからないファイルがあります：${need.join('、')}` : 'つながりました。モデルを選びました（違うときは、選び直してください）', need.length > 0);
      } catch (e) { msg(e.name === 'AbortError' ? 'つながりませんでした：時間切れ' : qwErrText(e), true); } finally { clearTimeout(tm); }
    };
    $('qwSave').onclick = () => {
      const n = { url: qwUrl($('qwUrl').value), timeout: clamp(Math.round(+$('qwTime').value) || 600, 30, 3600), consent: $('qwOk').checked }; for (const f of QW_FILES) n[f[1]] = $(f[0]).value.trim();
      const bad = qwNotReady(n); if (bad) { msg(bad, true); return; }
      if (!store(QW_KEY, { ...stored(QW_KEY), ...n })) { msg('このブラウザに保存できませんでした', true); return; }
      d.close(); toast('設定を保存しました');
    };
    $('qwNo').onclick = () => d.close();
    if (!d.open) d.showModal();
  }
  function qwNotReady(c) {
    if (!hostOf(c.url)) return 'ComfyUI の URL を、http:// から入れてください';
    if (!c.unet || !c.clip || !c.vae) return '「つないで、モデルを調べる」を押して、モデルを選んでください';
    return !isLocal(c.url) && !c.consent ? '「このパソコンの外に絵を送ることを確認しました」に、チェックを入れてください' : '';
  }

  // ---- このブラウザの中（LaMa）。消して、周りになじませるだけ。絵は、どこにも送らない。計算は image-editor-worker.js ----
  let lama = null, lamaRest = 0; // 使い終わって 3 分たったら、メモリを空ける
  const lamaEnd = () => { clearTimeout(lamaRest); if (lama) lama.terminate(); lama = null; };
  const lamaArea = (b) => { const m = Math.max(512, Math.ceil(Math.max(b.w, b.h) / 2)), a = clipRect({ x: b.x - m, y: b.y - m, w: b.w + m * 2, h: b.h + m * 2 }); a.sw = a.w; a.sh = a.h; return a; }; // 縮めずに渡す
  function lamaCall(q, signal, say) {
    return new Promise((ok, no) => {
      if (location.protocol === 'file:') { no(said('ファイルとして直接開いているときは使えません。サイトで開いてください')); return; }
      clearTimeout(lamaRest);
      const stop = () => { lamaEnd(); no(new DOMException('aborted', 'AbortError')); }, fail = (t) => { signal.removeEventListener('abort', stop); lamaEnd(); no(said(t)); }; // 計算の途中では止められないので、中止は、ワーカーごと終わらせる
      signal.addEventListener('abort', stop, { once: true });
      if (!lama) lama = new Worker('image-editor-worker.js');
      lama.onerror = (e) => fail('計算の部品を読み込めませんでした。ページを読み込み直してください' + (e.message ? `（${e.message}）` : ''));
      lama.onmessage = ({ data: m }) => {
        if (m.step) { say(m.step); return; }
        if (m.error) { fail(m.error); return; }
        signal.removeEventListener('abort', stop); lamaRest = setTimeout(lamaEnd, 180000);
        createImageBitmap(new ImageData(new Uint8ClampedArray(m.px), q.a.sw, q.a.sh)).then(ok, no);
      };
      const get = (c) => c.getContext('2d').getImageData(0, 0, q.a.sw, q.a.sh).data.buffer, px = get(q.base), mask = get(q.mask);
      lama.postMessage({ px, mask, w: q.a.sw, h: q.a.sh }, [px, mask]);
    });
  }

  // 作る所ごとの違い。conf：設定、notReady：足りない設定（あれば理由）、out：絵がこのパソコンの外に出るか、make：作る
  const GEN_BY = {
    google: {
      name: 'Google（Nano Banana 3）', mark: 'Nano Banana 3', scale: googleScale, conf: nbConf, notReady: (c) => (!c.key || !c.consent ? '設定' : ''), settings: () => genSettings(), out: () => true, limit: (c) => clamp(+c.timeout || 300, 30, 1800),
      title: 'この絵を Google に送って、作ります', about: (c, size) => `送り先：Google（Gemini API）。料金のめやす：約 ${size === '2K' ? '0.05' : '0.03'} ドル（${size}。ほかに、送る絵などの分が少しかかります）`, busy: '1 分ほどかかることがあります', stopped: '中止しました（Google 側で作り終えていると、料金がかかることがあります）',
      make: (q, c, words, size, signal) => genCall(q, c, genPrompt(words), size, signal), errText: (e) => genErrText(e),
      note: '絵を Google に送って作ります。送る前に、送る絵を見せて確かめます。契約上、外に出してよい絵だけに使ってください。選んだ所の外は、変わりません。',
    },
    comfy: {
      name: '自分のパソコン（ComfyUI）', mark: 'Qwen-Image-Edit', scale: qwScale, conf: qwConf, notReady: qwNotReady, settings: (why) => qwSettings(why), out: (c) => !isLocal(c.url), limit: (c) => clamp(+c.timeout || 600, 30, 3600),
      title: 'ComfyUI（Qwen-Image-Edit）で作ります', about: (c) => (isLocal(c.url) ? 'このパソコンの中で作ります。絵は外に出ません。' : `送り先：${hostOf(c.url)}（このパソコンの外です）`), busy: 'はじめの 1 回は、モデルの読み込みに数分かかることがあります', stopped: '中止しました',
      make: (q, c, words, size, signal) => qwCall(q, c, words, signal), errText: qwErrText,
      keepIn: true, note: '自分のパソコンで動いている ComfyUI で作ります。料金はかからず、絵は外に出ません（設定で、ほかのパソコンの URL を入れたときは、そこに送ります）。選んだ所の外は、変わりません。',
    },
    local: {
      name: 'このブラウザの中（消すだけ）', mark: 'LaMa', area: lamaArea, eraseOnly: true, conf: () => ({}), notReady: () => '', settings: null, out: () => false, limit: () => 900,
      title: '選んだ所の物を消します', about: () => 'このブラウザの中で作ります。絵は、どこにも送りません。料金もかかりません。', busy: '準備しています', stopped: '中止しました',
      make: (q, c, words, size, signal, say) => lamaCall(q, signal, say), errText: (e) => (e && e.message) || String(e),
      note: '選んだ所にある物を消して、周りになじませます（新しい物は描けません）。絵はどこにも送らず、料金もかかりません。はじめの 1 回は、約 37MB の AI モデルを読み込みます。広い範囲ほど、ぼけやすくなります。離れた所は、分けて消すときれいです。同じ範囲なら、何度作っても同じ絵になります。',
    },
  };
  const genBy = () => GEN_BY[gen.by] || GEN_BY.google;
  // 選んだ所の形に切り抜く。soft：境目を、内側へ向かってぼかす幅（px）。外側には、はみ出さない
  function genCut(img, a, S, soft) {
    const c = mk(W, H), g = c.getContext('2d'), b = S.bounds;
    g.imageSmoothingQuality = 'high'; g.drawImage(img, a.x, a.y, a.w, a.h);
    const m = mk(W, H), mg = m.getContext('2d'); mg.drawImage(S.mask, 0, 0);
    if (soft > 0) {
      // 選んだ所の少し外まで見て、内側だけを薄くする。絵の端は、薄くしない
      const r = Math.round(soft), q = clipRect({ x: b.x - r, y: b.y - r, w: b.w + r * 2, h: b.h + r * 2 }), d = mg.getImageData(q.x, q.y, q.w, q.h), n = q.w * q.h;
      let f = new Float32Array(n); for (let i = 0; i < n; i++) f[i] = d.data[i * 4 + 3];
      const pass = (src, len, lines, step, jump) => { const o = new Float32Array(n), at = (l, i) => src[l * jump + clamp(i, 0, len - 1) * step]; for (let l = 0; l < lines; l++) { let t = 0; for (let i = -r; i <= r; i++) t += at(l, i); for (let i = 0; i < len; i++) { o[l * jump + i * step] = t / (2 * r + 1); t += at(l, i + r + 1) - at(l, i - r); } } return o; };
      f = pass(pass(f, q.w, q.h, 1, q.w), q.h, q.w, q.w, 1);
      for (let i = 0; i < n; i++) d.data[i * 4 + 3] = Math.min(d.data[i * 4 + 3], Math.max(0, (f[i] / 255 - 0.5) * 2) * 255); // 境目で 0、soft だけ内側で 1
      mg.putImageData(d, q.x, q.y);
    }
    g.globalCompositeOperation = 'destination-in'; g.drawImage(m, 0, 0);
    return c;
  }
  async function genRun() {
    if (genStop || $('genDlg').open) return;
    settle();
    if (!sel) { toast('先に、描き足す・消す範囲を囲んでください'); return; }
    if (!roomForLayer()) return;
    const by = genBy(), c = by.conf(), why = by.notReady(c);
    if (why) { by.settings(why); return; }
    if (!by.eraseOnly && Math.max(W / H, H / W) > 8) { toast('細長すぎる絵（8:1 より長い）では、使えません'); return; }
    const q = genInput(), S = sel, size = genOutSize(q.a), words = by.eraseOnly ? '' : gen.prompt.trim();
    if (!q.any) { toast('選んだ範囲が小さすぎます。もう少し広く囲んでください'); return; }
    // 送る絵を、そのまま見せる（変わる所に、色を付ける）
    const p = $('genPic'), pg = p.getContext('2d'), t = mk(q.a.sw, q.a.sh), tg = t.getContext('2d');
    p.width = q.a.sw; p.height = q.a.sh; pg.drawImage(q.base, 0, 0);
    tg.drawImage(sel.mask, q.a.x, q.a.y, q.a.w, q.a.h, 0, 0, q.a.sw, q.a.sh); tg.globalCompositeOperation = 'source-in'; tg.fillStyle = '#ff3d6e'; tg.fillRect(0, 0, t.width, t.height);
    pg.globalAlpha = 0.45; pg.drawImage(t, 0, 0);
    $('genWords').textContent = words ? `指示：${words}` : '指示：なし（選んだ所にある物を消して、周りになじませます）';
    $('genTitle').textContent = by.title; $('genCost').textContent = by.about(c, size);
    const ui = (state, msg = '') => { $('genGo').hidden = state === 'busy'; $('genGo').textContent = state === 'error' ? 'もう一度送る' : '送って作る'; $('genNo').textContent = state === 'busy' ? '中止' : 'やめる'; $('genMsg').textContent = msg; $('genMsg').classList.toggle('warn', state === 'error'); };
    ui('ask');
    const d = $('genDlg');
    $('genNo').onclick = () => d.close(); d.onclose = () => { if (genStop) genStop.abort(); };
    $('genGo').onclick = async () => {
      if (genStop) return;
      const ctl = genStop = new AbortController(), t0 = Date.now(), limit = by.limit(c); let late = false, step = by.busy;
      const show = () => ui('busy', `作っています… ${Math.round((Date.now() - t0) / 1000)} 秒（${step}）`);
      show(); const tick = setInterval(show, 500), tm = setTimeout(() => { late = true; ctl.abort(); }, limit * 1000);
      try {
        const img = await by.make(q, c, words, size, ctl.signal, (t) => { step = t; });
        if (ctl.signal.aborted) return; // 中止と行きちがいに届いた絵は、使わない
        genPut(img, q.a, S, words, by); d.close();
      } catch (e) {
        if (!d.open) toast(by.stopped, 5000);
        else ui('error', late ? `${limit} 秒待っても終わらないので、やめました` : by.errText(e));
      } finally { clearInterval(tick); clearTimeout(tm); if (genStop === ctl) genStop = null; }
    };
    d.showModal(); $('genGo').focus();
    if (!by.out(c)) $('genGo').click(); // 絵が外に出ないときは、確かめずに、すぐ作り始める
  }
  function genPut(img, a, S, words, by) {
    const off = Math.abs((img.width / img.height) / (a.w / a.h) - 1) > 0.03, old = genAgain(), cut = genCut(img, a, S, by.eraseOnly ? 0 : gen.soft); // 「消すだけ」は、境目の色を合わせてあるので、ぼかさない
    if (img.close) img.close();
    record(stPart());
    for (const L of old) L.visible = false;
    if (old.length) active = old[old.length - 1]; else { genGroup = { sel: S, list: [] }; active = layers[layers.length - 1]; } // 見えている絵から作ったので、いちばん手前に置く
    const L = newLayer(nextName('生成') + (words ? `：${words.slice(0, 12)}` : '：消去'), cut); L.gen = [by.mark];
    insertLayer(L); genGroup.list = [...old, L]; refresh();
    toast(off ? '返ってきた絵の縦横の比率が違ったので、少しずれているかもしれません' : old.length ? `別の案を足しました（${old.length + 1} 案め）` : '新しいレイヤーに入れました', 5000);
  }
  // 案を切り替える：1 つだけ見せる
  function genSwitch(d) { settle(); const list = genAgain(), i = Math.max(0, list.findIndex((L) => L.visible)); if (list.length < 2) return; record(stPart()); const n = list[(i + d + list.length) % list.length]; for (const L of list) L.visible = L === n; active = n; refresh(); }
  function genStatus() {
    if (!$('genInfo')) return;
    const list = genAgain(), i = list.findIndex((L) => L.visible);
    $('genInfo').textContent = !sel ? '1. 描き足したい所・消したい所を、ドラッグで囲みます（ほかの選ぶ道具で選んだ範囲も使えます）' : list.length ? '同じ範囲のまま、もう一度作ると、別の案が足されます' : `選んだ範囲：${sel.bounds.w}×${sel.bounds.h}`;
    $('genNav').hidden = list.length < 2; $('genN').textContent = `案 ${i < 0 ? '−' : i + 1} / ${list.length}`;
    $('genMake').textContent = list.length ? '別の案を作る…' : '作る…'; $('genMake').disabled = !sel;
  }
  function genPanel() {
    const t = el('textarea', { id: 'genText', rows: 3, value: gen.prompt, placeholder: '例：窓の外に、夕焼けの街\n（空欄なら、消して周りになじませます）', ariaLabel: '作りたい物の指示', oninput: () => { gen.prompt = t.value; } });
    const s = el('select', { id: 'genSize', onchange: () => { gen.size = s.value; keepGen(); } }, [['auto', '自動'], ['1K', '1K（約 0.03 ドル）'], ['2K', '2K（約 0.05 ドル）']].map(([v, n]) => el('option', { value: v, textContent: n }))); s.value = gen.size;
    const by = genBy(), w = el('select', { id: 'genWho', onchange: () => { gen.by = w.value; keepGen(); options(); } }, Object.entries(GEN_BY).map(([v, o]) => el('option', { value: v, textContent: o.name }))); w.value = GEN_BY[gen.by] ? gen.by : 'google';
    return [el('p', { id: 'genInfo', className: 'note' }), el('label', { className: 'row' }, '作る所', w), by.eraseOnly ? null : t, by.keepIn ? check('囲んだ所の、元の絵を元にする（色や形だけを変えたいとき。指示が要ります）', gen, 'keepIn') : null,
      by.eraseOnly ? null : slider('境目ぼかし', gen, 'soft', 0, 30, ' px', keepGen), by === GEN_BY.google ? el('label', { className: 'row' }, '細かさ', s) : null,
      el('div', { className: 'row' }, el('button', { id: 'genMake', className: 'btn primary', onclick: genRun }), by.settings ? btn('設定…', () => genBy().settings()) : ''),
      el('div', { className: 'row', id: 'genNav' }, btn('前の案', () => genSwitch(-1)), el('span', { id: 'genN' }), btn('次の案', () => genSwitch(1))),
      note('消したい物は、輪郭より少し広めに囲むと、きれいに消えやすくなります。'),
      note(by.note)].filter(Boolean);
  }
  function genSettings() {
    if ($('genSet').open) return;
    const c = nbConf(), d = $('genSet'), msg = (t, bad) => { $('setMsg').textContent = t; $('setMsg').classList.toggle('warn', !!bad); };
    $('setKey').value = c.key; $('setThink').value = c.thinking; $('setTime').value = c.timeout; $('setOk').checked = !!c.consent; msg('');
    $('setTest').onclick = async () => {
      const key = $('setKey').value.trim(); if (!key) { msg('API キーを入れてください', true); return; }
      msg('確かめています…');
      try { const r = await nbFetch(`${c.url}/v1beta/models/${encodeURIComponent(c.model)}`, { headers: { 'x-goog-api-key': key } }), j = await r.json().catch(() => null); if (r.ok) msg('このキーで、つながりました（絵は送っていません。料金もかかりません）'); else msg(apiError(j, r.status, { ...c, key }), true); } catch (e) { msg(genErrText(e), true); }
    };
    $('setSave').onclick = () => {
      const key = $('setKey').value.trim();
      if (key && !$('setOk').checked) { msg('「絵を Google に送ることを確認しました」に、チェックを入れてください', true); return; }
      if (!store(NB_KEY, { ...stored(NB_KEY), key, consent: $('setOk').checked, thinking: $('setThink').value, timeout: clamp(Math.round(+$('setTime').value) || 300, 30, 1800) })) { msg('このブラウザに保存できませんでした', true); return; }
      d.close(); toast(key ? '設定を保存しました' : 'API キーを消しました');
    };
    $('setNo').onclick = () => d.close();
    d.showModal();
  }

  // ---------- 色の補正 ----------
  const ADJ = [['bright', '明るさ'], ['contrast', 'コントラスト'], ['sat', '鮮やかさ'], ['hue', '色合い', 180], ['r', '赤'], ['g', '緑'], ['b', '青']];
  let adjV = {}, adj = null, adjReq = false;
  const zeroAdj = () => { adjV = Object.fromEntries(ADJ.map(([k]) => [k, 0])); };
  zeroAdj();
  const mul = (A, B) => { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]); return o; };
  function adjustPixels(src, dst, mask, v) {
    const f = v.contrast >= 0 ? 1 + v.contrast / 50 : 1 + v.contrast / 100, lut = ['r', 'g', 'b'].map((k) => Float32Array.from({ length: 256 }, (_, i) => (i + (v.bright + v[k]) * 1.28 - 128) * f + 128));
    const s = 1 + v.sat / 100, lr = 0.213, lg = 0.715, lb = 0.072, c = Math.cos(v.hue * Math.PI / 180), n = Math.sin(v.hue * Math.PI / 180);
    const M = mul([lr + (1 - lr) * s, lg - lg * s, lb - lb * s, lr - lr * s, lg + (1 - lg) * s, lb - lb * s, lr - lr * s, lg - lg * s, lb + (1 - lb) * s],
      [lr + c * (1 - lr) - n * lr, lg - c * lg - n * lg, lb - c * lb + n * (1 - lb), lr - c * lr + n * 0.143, lg + c * (1 - lg) + n * 0.14, lb - c * lb - n * 0.283, lr - c * lr - n * (1 - lr), lg - c * lg + n * lg, lb + c * (1 - lb) + n * lb]);
    const cl = (x) => (x < 0 ? 0 : x > 255 ? 255 : x), plain = !v.sat && !v.hue;
    for (let i = 0; i < src.length; i += 4) {
      const a = src[i + 3], m = mask ? mask[i + 3] / 255 : 1;
      if (!a || !m) { dst[i] = src[i]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i + 2]; dst[i + 3] = a; continue; }
      let r = cl(lut[0][src[i]]), g = cl(lut[1][src[i + 1]]), b = cl(lut[2][src[i + 2]]);
      if (!plain) { const R = r, G = g, B = b; r = M[0] * R + M[1] * G + M[2] * B; g = M[3] * R + M[4] * G + M[5] * B; b = M[6] * R + M[7] * G + M[8] * B; }
      if (m < 1) { r = src[i] + (cl(r) - src[i]) * m; g = src[i + 1] + (cl(g) - src[i + 1]) * m; b = src[i + 2] + (cl(b) - src[i + 2]) * m; }
      dst[i] = r; dst[i + 1] = g; dst[i + 2] = b; dst[i + 3] = a;
    }
  }
  function changeAdjust() {
    if (!adj) {
      const t = target(); if (!t) { zeroAdj(); options(); return; }
      const r = t.b, g = t.L.c.getContext('2d');
      adj = { L: t.L, r, src: g.getImageData(r.x, r.y, r.w, r.h), out: new ImageData(r.w, r.h), mask: sel ? sel.mask.getContext('2d').getImageData(r.x, r.y, r.w, r.h).data : null, keep: cutOut(t.L.c, r) };
      $('adjTarget').textContent = `対象：${t.L.name}${sel ? '（選んだ所だけ）' : ''}`; refresh();
    }
    if (!adjReq) { adjReq = true; requestAnimationFrame(() => { adjReq = false; if (adj) { showAdjust(); request(); } }); }
  }
  function showAdjust() { adjustPixels(adj.src.data, adj.out.data, adj.mask, adjV); adj.L.c.getContext('2d').putImageData(adj.out, adj.r.x, adj.r.y); }
  function endAdjust(ok) {
    if (!adj) return;
    const a = adj, any = ADJ.some(([k]) => adjV[k]);
    if (ok && any) { showAdjust(); record({ k: 'px', L: a.L, r: a.r, c: a.keep }); } else { const g = a.L.c.getContext('2d'); g.clearRect(a.r.x, a.r.y, a.r.w, a.r.h); g.drawImage(a.keep, a.r.x, a.r.y); }
    adj = null; zeroAdj(); touched(a.L); if (tool === 'adjust') options(); refresh();
  }

  // ---------- 道具と、その設定 ----------
  const TOOLS = [['brush', 'ブラシ', 'b'], ['erase', '消しゴム', 'e'], ['stamp', 'コピー\nスタンプ', 's'], ['pick', 'スポイト', 'i'], null, ['rect', '四角で選ぶ', 'm'], ['lasso', 'なげなわ', 'l'], ['wand', '自動選択', 'w'], ['gen', '生成\n塗りつぶし', 'f'], ['move', '移動・変形', 'v'], null, ['adjust', '色の補正', 'u'], ['crop', '切り出し', 'c'], ['size', '解像度\n変更', 'n'], ['hand', '手のひら', 'h']];
  const toolBtns = {};
  for (const t of TOOLS) {
    if (!t) { $('tools').append(el('hr')); continue; }
    const b = toolBtns[t[0]] = el('button', { textContent: t[1], title: `${t[1].replace('\n', '')}（${t[2].toUpperCase()}）`, onclick: () => setTool(t[0]) }); b.style.whiteSpace = 'pre-line';
    $('tools').append(b);
  }
  function setTool(t) {
    if (stroke || draft || grab || cropGrab || guideDrag) return;
    settle(); tool = t; crop = null; if (t === 'crop') resetCrop(); if (t === 'size') { size.w = W; size.h = H; }
    for (const [k, b] of Object.entries(toolBtns)) { b.classList.toggle('active', k === t); b.setAttribute('aria-pressed', k === t); }
    setCursor();
    if (t === 'move' && W) startFloat();
    options(); request();
  }
  function slider(label, obj, key, min, max, unit = '', after) {
    const o = el('output', { textContent: Math.round(obj[key]) + unit }), i = el('input', { type: 'range', min, max, value: obj[key], oninput: () => { obj[key] = +i.value; o.textContent = i.value + unit; if (after) after(); request(); } });
    return el('label', { className: 'sl' }, el('span', { textContent: label }), i, o);
  }
  // 太さ：細い所を細かく選べるように、つまみの動きを 2 乗にする
  function sizeSlider(P) {
    const o = el('output', { textContent: P.size + ' px' }), i = el('input', { id: 'size', type: 'range', min: 1, max: 1000, value: Math.sqrt(P.size / 400) * 1000, oninput: () => { P.size = Math.max(1, Math.round((i.value / 1000) ** 2 * 400)); o.textContent = P.size + ' px'; request(); } });
    return el('label', { className: 'sl', title: '[ と ] のキーでも変えられます' }, el('span', { textContent: '太さ' }), i, o);
  }
  const note = (t) => el('p', { className: 'note', textContent: t });
  const btn = (t, fn, cls = 'small', title = '') => el('button', { className: 'btn ' + cls, textContent: t, title, onclick: fn });
  const check = (t, obj, key) => { const i = el('input', { type: 'checkbox', checked: obj[key], onchange: () => { obj[key] = i.checked; } }); return el('label', { className: 'chk' }, i, t); };
  function colorRow() {
    const i = el('input', { type: 'color', value: brush.color, ariaLabel: '色', oninput: () => { brush.color = i.value; } });
    return el('div', { className: 'row' }, i, recent.map((c) => { const b = el('button', { className: 'sw', title: c, onclick: () => { brush.color = c; options(); } }); b.style.background = c; return b; }));
  }
  function options() {
    const box = $('opts'), P = paintOf(tool), out = [el('h2', { textContent: (TOOLS.find((t) => t && t[0] === tool)[1]).replace('\n', '') })];
    if (tool === 'brush' || tool === 'pick') out.push(colorRow());
    if (P) out.push(sizeSlider(P), slider('ぼかし', P, 'soft', 0, 100, '%'), slider('濃さ', P, 'op', 1, 100, '%'));
    if (tool === 'brush') out.push(check('ペンの筆圧で、太さを変える', brush, 'pressure'), note('Alt を押しながらクリックすると、絵の色を拾えます。'));
    if (tool === 'erase') out.push(note('選んでいるレイヤーだけを消します。元の絵を消すと、透明になります。'));
    if (tool === 'stamp') out.push(btn(stampPick ? '絵の上で、写し元を押してください' : '写し元を決める', () => { stampPick = !stampPick; options(); }, stampPick ? 'primary block' : 'block'), note('Alt を押しながらクリックでも、決められます。そのあと、消したい所をなぞると、写し元の絵で埋まります。'));
    if (tool === 'pick') out.push(note('絵を押すと、その色がブラシの色になります。'));
    if (['rect', 'lasso', 'wand'].includes(tool)) {
      out.push(el('div', { className: 'seg' }, [['new', '新しく'], ['add', '足す'], ['sub', '引く']].map(([k, t]) => el('button', { textContent: t, className: selMode === k ? 'active' : '', onclick: () => { selMode = k; options(); } }))));
      if (tool === 'wand') out.push(slider('色の近さ', { get v() { return wandTol; }, set v(x) { wandTol = x; } }, 'v', 0, 128), check('つながった所だけ', { get v() { return wandNear; }, set v(x) { wandNear = x; } }, 'v'));
      out.push(note('Shift を押しながらで足す、Alt を押しながらで引く。'));
    }
    if (['rect', 'lasso', 'wand', 'move'].includes(tool)) {
      if (tool === 'move') out.push(note('ドラッグで移動、角の点で拡大・縮小（Shift で、縦横を別々に）、上の点で回転（Shift で 15° ずつ）。矢印キーで 1 px ずつ動きます。'),
        el('div', { className: 'row' }, btn('決定', () => { endFloat(true); options(); }, 'small primary', 'Enter'), btn('やめる', () => endFloat(false), 'small', 'Esc'), btn('左右反転', () => { if (startFloat()) { flipFloat(); } })));
      out.push(el('div', { className: 'row' }, btn('全部選ぶ', () => setSel(full()), 'small', 'Ctrl+A'), btn('選択をやめる', () => setSel(null), 'small', 'Ctrl+D'), btn('内と外を逆に', () => { if (needSel()) setSel(inverted(sel.mask)); }),
        btn('1 px 広げる', () => { if (needSel()) setSel(grown(sel.mask)); }), btn('1 px 縮める', () => { if (needSel()) setSel(inverted(grown(inverted(sel.mask)))); })));
      out.push(el('h2', { textContent: '選んだ所を' }), el('div', { className: 'row' }, btn('新しいレイヤーに写す', selActs.copy, 'small', '見えている絵を写します'), btn('切り抜いて新しいレイヤーへ', selActs.cut), btn('透明にする', selActs.clear, 'small', 'Delete'), btn('ここだけ残す', selActs.keep), btn('ブラシの色で塗る', selActs.fill)));
    }
    if (tool === 'adjust') {
      out.push(el('p', { id: 'adjTarget', className: 'note', textContent: `対象：選んでいるレイヤー${sel ? '（選んだ所だけ）' : ''}` }), ...ADJ.map(([k, t, m = 100]) => slider(t, adjV, k, -m, m, '', changeAdjust)),
        el('div', { className: 'row' }, btn('決定', () => endAdjust(true), 'small primary'), btn('やめる', () => { endAdjust(false); }, 'small')));
    }
    if (tool === 'gen') out.push(...genPanel());
    if (tool === 'crop' && W) out.push(...cropPanel());
    if (tool === 'size' && W) out.push(...sizePanel());
    if (tool === 'hand') out.push(note('ドラッグで、表示の位置を動かします。どの道具のときも、Space を押している間は、手のひらになります。'));
    box.replaceChildren(...out); genStatus();
  }
  // 右の「表示」：ルーラー・ガイド線・構図ガイドのオンオフ
  const KINDS = [['thirds', '三分割'], ['phi', 'ファイグリッド（黄金比）'], ['diagonals', '対角線'], ['center', '中心十字'], ['triangles', '黄金三角形'], ['dynamic', 'ダイナミックシンメトリー'], ['spiral', '黄金螺旋'], ['grid', '均等グリッド'], ['safe', 'セーフエリア（90% / 80%）']];
  const TOGGLES = { showRulers: 'rulers', showLines: 'lines', showComp: 'comp' };
  function viewButtons() { for (const [id, k] of Object.entries(TOGGLES)) { $(id).classList.toggle('on', show[k]); $(id).setAttribute('aria-pressed', show[k]); } $('snap').checked = show.snap; }
  function toggleView(k) { show[k] = !show[k]; keepView(); viewButtons(); if (k === 'comp' && show.comp && !KINDS.some(([q]) => comp[q])) toast('「構図ガイドの種類」で、出すガイドを選んでください'); request(); }
  function compPanel() {
    const o = el('select', { onchange: () => { comp.spiralOrient = +o.value; keepView(); request(); } }, ['左下から右上', '左右反転', '上下反転', '上下左右反転'].map((t, i) => el('option', { value: i, textContent: t }))); o.value = comp.spiralOrient;
    const num = (k, label) => { const i = el('input', { type: 'number', min: 1, max: 50, value: comp[k], ariaLabel: label, oninput: () => { comp[k] = clamp(Math.round(+i.value) || 1, 1, 50); keepView(); request(); } }); return i; };
    const c = el('input', { type: 'color', value: comp.color, ariaLabel: '構図ガイドの色', oninput: () => { comp.color = c.value; keepView(); request(); } });
    $('compKinds').replaceChildren(...KINDS.map(([k, t]) => { const i = el('input', { type: 'checkbox', checked: !!comp[k], onchange: () => { comp[k] = i.checked; if (i.checked) show.comp = true; keepView(); viewButtons(); request(); } }); i.dataset.kind = k; return el('label', { className: 'chk' }, i, t); }),
      el('div', { className: 'row' }, '螺旋の向き', o), el('div', { className: 'row' }, 'グリッド 横', num('gridCols', 'グリッドの横の数'), '縦', num('gridRows', 'グリッドの縦の数')), el('div', { className: 'row' }, '色', c), slider('濃さ', { get v() { return comp.opacity * 100; }, set v(x) { comp.opacity = x / 100; } }, 'v', 10, 100, '%', keepView));
  }
  for (const [id, k] of Object.entries(TOGGLES)) $(id).onclick = () => toggleView(k);
  $('snap').onchange = () => { show.snap = $('snap').checked; keepView(); };
  $('lineCenter').onclick = () => { if (!W) return; const add = [{ v: true, p: Math.round(W / 2) }, { v: false, p: Math.round(H / 2) }].filter((a) => !guides.some((q) => q.v === a.v && q.p === a.p)); if (!show.lines) toggleView('lines'); if (add.length) setGuides([...guides, ...add]); };
  $('lineClear').onclick = () => { if (guides.length) setGuides([]); };
  function flipFloat() { const c = mk(float.img.width, float.img.height), flip = (src) => { const o = mk(c.width, c.height), g = o.getContext('2d'); g.translate(c.width, 0); g.scale(-1, 1); g.drawImage(src, 0, 0); return o; }; float.img = flip(float.img); if (float.mask) float.mask = flip(float.mask); float.a = -float.a; float.x0 = NaN; drawFloat(); } // x0 = NaN：動かしていなくても、変えたことにする

  // ---------- マウス・ペン ----------
  let panning = null, space = false, stampPick = false, pid = null;
  const pressure = (e) => (e.pointerType === 'pen' && tool === 'brush' && brush.pressure ? Math.max(0.05, e.pressure) : 1);
  stage.addEventListener('pointerdown', (e) => {
    if (!W || pid !== null || e.button > 1) return;
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); // つまみに矢印キーなどを取られないように
    window.focus();
    const p = pointer = toImg(e);
    let on = true;
    const z = overRuler(p), old = !z && e.button === 0 && !space && guideGrabbable(p, e), onHandle = float && tool === 'move' && [...floatBox().corners, floatBox().rot].some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 11 / V.s);
    if (z === 'corner') on = false;
    else if (z && e.button === 0) { guideDrag = { v: z === 'v', p: 0, old: null }; moveGuide(p); }
    else if (old && !onHandle) guideDrag = { v: old.v, p: old.p, old };
    else if (e.button === 1 || space || tool === 'hand') { panning = { x: e.clientX - V.x, y: e.clientY - V.y }; stage.style.cursor = 'grabbing'; }
    else if (tool === 'pick' || (tool === 'brush' && e.altKey)) { pickColor(p); on = false; }
    else if (tool === 'stamp' && (e.altKey || stampPick)) { stampSrc = p; stampOff = null; stampPick = false; options(); toast('写し元を決めました。消したい所を、なぞってください'); on = false; }
    else if (paintOf(tool)) { on = startStroke(p, pressure(e)); }
    else if (tool === 'rect' || tool === 'lasso' || tool === 'wand' || tool === 'gen') {
      const mode = e.shiftKey ? 'add' : e.altKey ? 'sub' : selMode;
      if (tool === 'wand') { wand(p, mode); on = false; } else draft = { kind: tool === 'gen' ? 'lasso' : tool, pts: [tool === 'rect' ? snapPt(p) : p], mode };
    } else if (tool === 'crop') startCrop(p);
    else if (tool === 'move') on = startGrab(p);
    else on = false;
    if (on) { pid = e.pointerId; stage.setPointerCapture(pid); }
    e.preventDefault(); request();
  });
  stage.addEventListener('pointermove', (e) => {
    pointer = toImg(e);
    if (e.pointerId === pid) {
      if (panning) { V.x = e.clientX - panning.x; V.y = e.clientY - panning.y; }
      else if (stroke) { const ev = e.getCoalescedEvents ? e.getCoalescedEvents() : []; for (const q of ev.length ? ev : [e]) moveStroke(toImg(q), pressure(q)); flushStroke(); }
      else if (draft) draft.pts.push(draft.kind === 'rect' ? snapPt(pointer) : pointer);
      else if (guideDrag) moveGuide(pointer);
      else if (cropGrab) { moveCrop(pointer); cropSizeText(); }
      else if (grab) moveGrab(pointer, e.shiftKey);
    } else if (pid === null) setCursor(e);
    request();
  });
  function up(e) {
    if (e.pointerId !== pid) return;
    pid = null;
    if (panning) { panning = null; stage.style.cursor = ''; setCursor(); } else if (stroke) endStroke(); else if (draft) endDraft(); else if (grab) grab = null; else if (guideDrag) endGuide(); else if (cropGrab) cropGrab = null;
    request();
  }
  function setCursor(e) {
    const q = pointer && W && !space ? overRuler(pointer) : '', near = !q && pointer && e && guideGrabbable(pointer, e);
    stage.style.cursor = q === 'corner' ? 'default' : q === 'h' || (near && !near.v) ? 'row-resize' : q === 'v' || near ? 'col-resize'
      : space || tool === 'hand' ? 'grab' : paintOf(tool) ? 'none' : tool === 'move' ? 'move' : tool === 'adjust' || tool === 'size' ? 'default' : 'crosshair';
  }
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  stage.addEventListener('pointerleave', () => { if (pid === null) { pointer = null; request(); } });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('wheel', (e) => { e.preventDefault(); const r = stage.getBoundingClientRect(); zoomTo(V.s * Math.exp(-clamp(e.deltaY * (e.deltaMode ? 30 : 1), -200, 200) * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });

  // ---------- キー ----------
  addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') e.target.blur(); }); // 選んだあと、すぐキーを使えるように
  const typing = (t) => t && (t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && ['number', 'text', 'password'].includes(t.type)));
  addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || typing(e.target) || !W) return;
    const k = e.key.toLowerCase(), cmd = e.ctrlKey || e.metaKey;
    const done = () => e.preventDefault();
    if (pid !== null) { if (cmd || k === ' ') done(); return; } // 描いている途中は、受け付けない
    if (cmd) {
      if (k === 'z') { done(); (e.shiftKey ? redo : undo)(); } else if (k === 'y') { done(); redo(); } else if (k === 'd') { done(); setSel(null); } else if (k === 'a') { done(); setSel(full()); }
      return;
    }
    if (k === 'alt') { done(); return; }
    if (k === ' ') { done(); if (!space) { space = true; setCursor(); } return; }
    if (k === '\\' || e.code === 'IntlRo' || e.code === 'IntlYen') { done(); compare(true); return; }
    if (k === '0') { fit(); return; }
    if (k === '1') { zoomTo(1 / (window.devicePixelRatio || 1)); return; }
    if (k === 'r') { toggleView('rulers'); return; }
    if (k === ';') { toggleView('lines'); return; }
    if (k === 'g') { toggleView('comp'); return; }
    const P = paintOf(tool);
    if ((k === '[' || k === ']') && P) { P.size = clamp(k === ']' ? Math.max(P.size + 1, Math.round(P.size * 1.15)) : Math.min(P.size - 1, Math.round(P.size / 1.15)), 1, 400); options(); request(); return; }
    if (k === 'delete' || k === 'backspace') { done(); selActs.clear(); return; }
    if (tool === 'move' && k.startsWith('arrow')) { done(); if (startFloat()) { const n = e.shiftKey ? 10 : 1; float.x += (k === 'arrowright') * n - (k === 'arrowleft') * n; float.y += (k === 'arrowdown') * n - (k === 'arrowup') * n; drawFloat(); } return; }
    if (k === 'enter' && (float || adj)) { done(); settle(); return; }
    if (k === 'enter' && tool === 'crop') { done(); applyCrop(); return; }
    if (k === 'escape' && tool === 'crop') { crop = all(); shapeCrop(); cropSizeText(); request(); return; }
    if (k === 'escape') { if (float) endFloat(false); else if (adj) endAdjust(false); return; }
    const t = TOOLS.find((q) => q && q[2] === k); if (t && !e.altKey) setTool(t[0]);
  });
  addEventListener('keyup', (e) => { if (e.key === ' ') { space = false; if (!panning) setCursor(); } if (e.key === '\\' || e.code === 'IntlRo' || e.code === 'IntlYen') compare(false); });
  addEventListener('blur', () => { space = false; compare(false); });

  // ---------- 上のボタン ----------
  function compare(on) { if (comparing === on) return; comparing = on; $('badge').hidden = !on; request(); }
  $('compare').addEventListener('pointerdown', () => compare(true));
  for (const n of ['pointerup', 'pointerleave', 'pointercancel']) $('compare').addEventListener(n, () => compare(false));
  $('undo').onclick = undo; $('redo').onclick = redo;
  $('zoomIn').onclick = () => zoomTo(V.s * 1.25); $('zoomOut').onclick = () => zoomTo(V.s / 1.25); $('zoomFit').onclick = fit; $('zoom1').onclick = () => zoomTo(1 / (window.devicePixelRatio || 1));
  const toPng = async () => { const b = await new Promise((r) => composite().toBlob(r, 'image/png')); if (!b) throw new Error('絵を作れませんでした'); return b; };
  $('saveBtn').onclick = async () => {
    settle();
    const at = rev, name = `${baseName}_edit.png`;
    try {
      const b = await toPng();
      if (CJ) { if (!(await CJ.saveBlobAs(b, name))) return; } else { const u = URL.createObjectURL(b); el('a', { href: u, download: name }).click(); setTimeout(() => URL.revokeObjectURL(u), 10000); }
      savedRev = at; toast('PNG で保存しました（レイヤーは、1 枚にまとめています）');
    } catch (e) { toast('保存できませんでした：' + ((e && e.message) || e), 6000); }
  };
  const unsaved = () => W > 0 && (rev !== savedRev || !!adj || !!(float && floatMoved()));
  $('closeBtn').onclick = async () => {
    if (unsaved() && !(await ask('直した絵を、まだタイムラインに置いていません。\n閉じると、直した内容は消えます。', '消して閉じる', '編集に戻る'))) return;
    savedRev = rev; endFloat(false); endAdjust(false); shut();
  };
  const shut = () => { if (CJ && CJ.closeImageEditor) CJ.closeImageEditor(); };
  addEventListener('beforeunload', (e) => { if (!host && unsaved()) e.preventDefault(); });

  // ---------- 絵を開く ----------
  function start(src, name) {
    if (genStop) genStop.abort();
    float = adj = stroke = draft = grab = genGroup = null; zeroAdj();
    W = src.width; H = src.height; baseName = name;
    orig = mk(W, H); orig.getContext('2d').drawImage(src, 0, 0);
    scratch = mk(W, H); before = mk(W, H); buffer = mk(W, H);
    undoList = []; redoList = []; rev = savedRev = 0; sel = null; stampSrc = stampOff = null; seqNo = 0; guides = []; guideDrag = crop = cropGrab = null; inSize = { w: W, h: H };
    active = newLayer('元の絵', orig); layers = [active]; insertLayer(newLayer('描き足し'));
    $('toast').hidden = true; setTool('brush'); refresh(); fit();
  }
  async function openFile(f) {
    if (!f) return;
    if (unsaved() && !(await ask('直した内容が、まだ保存されていません。\n別の絵を開くと、消えます。', '消して開く', '編集に戻る'))) return;
    const my = ++opening;
    let b; try { b = await createImageBitmap(f); } catch { toast('この画像は、読み込めませんでした（PNG・JPEG・WebP を選んでください）'); return; }
    if (my !== opening) return;
    if (b.width > MAX_SIDE || b.height > MAX_SIDE || b.width * b.height > MAX_PIXELS) { toast(`大きすぎて開けません（${b.width}×${b.height}）`); return; }
    srcLabel = f.name; start(b, f.name.replace(/\.[^.]+$/, ''));
  }
  $('openBtn').onclick = () => $('file').click();
  $('file').onchange = () => { openFile($('file').files[0]); $('file').value = ''; };
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => { e.preventDefault(); if (!host && e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]); });

  // ---------- 本体とのやり取り ----------
  function openFromHost(canvas, info) {
    back = info; srcLabel = `受け取ったフレーム：${info.label}（全体の ${info.timeText}）`;
    if (!compSaved && CJ.guides) { for (const k of Object.keys(comp)) if (k in CJ.guides && k !== 'maskRatio') comp[k] = CJ.guides[k]; compPanel(); } // はじめは、本体で選んでいる種類に合わせる
    start(canvas, `image-edit_${info.label}_${info.stamp}`);
    const s = $('backTrack'), ids = CJ.stackOrder.slice().reverse(); // 手前のタイムラインから順に
    s.replaceChildren(...ids.map((id) => el('option', { value: id, textContent: `タイムライン ${id}` })));
    // 手前から見て、空いている所か、前にここから置いた静止画（直し直し）のある所。空いている所を先に探すと、前に置いた絵の下に隠れてしまう
    s.value = ids.find((id) => { const at = whatIsAt(id); return !at || at.mine; }) || ids[0];
    $('backN').value = 1; checkBack();
  }
  // そのタイムラインの、受け取ったフレームの位置にあるもの（空なら null）
  function whatIsAt(id) {
    const tr = CJ.tracks.find((t) => t.id === id), eps = 0.25 / back.fps; let acc = 0;
    if (!tr) return null;
    for (const c of tr.clips) { const d = CJ.clipOutDuration(c); if (back.time < acc + d - eps) return c.gap ? null : { name: c.name, still: !!c.still, mine: !!c.still && String(c.memo || '').startsWith(MEMO), left: Math.round((back.time > acc + eps ? acc + d - back.time : d) * back.fps) }; acc += d; }
    return null;
  }
  function checkBack() {
    const id = $('backTrack').value, at = whatIsAt(id), m = $('backMsg'), bad = at && !at.still;
    const over = CJ.stackOrder.slice(CJ.stackOrder.indexOf(id) + 1).filter((k) => CJ.tracks.find((t) => t.id === k).visible && whatIsAt(k)); // 手前にあるもの
    m.classList.toggle('warn', !!at || over.length > 0);
    m.textContent = !at ? '受け取ったフレームと同じ位置に、置きます。元の映像は、変わりません。'
      : at.still ? `この位置にある静止画「${at.name}」と、入れ替わります。長さは、その静止画に合わせて ${at.left} フレームになります。`
        : `この位置には「${at.name}」があるので、置けません。ほかのタイムラインを選んでください（空きがなければ、本体でタイムラインを足すか、「PNG で保存」を使ってください）。`;
    if (!bad && over.length) m.textContent += `手前のタイムライン ${over.join('・')} にも絵があるので、隠れることがあります。`;
    if (!bad && (W !== inSize.w || H !== inSize.h)) m.textContent += `大きさが ${inSize.w}×${inSize.h} から ${W}×${H} に変わっているので、本体では、画面の大きさに合わせて拡大・縮小されます。`;
    $('backBtn').disabled = !!bad; $('backN').disabled = $('backOne').disabled = $('backCut').disabled = !!at;
  }
  $('backTrack').onchange = checkBack;
  $('backOne').onclick = () => { $('backN').value = 1; };
  $('backCut').onclick = () => { $('backN').value = Math.max(1, Math.round(CJ.refDefaultDuration(back.time, $('backTrack').value).d * back.fps)); };
  $('backBtn').onclick = async () => {
    const n = Math.round(+$('backN').value);
    if (!(n >= 1)) { toast('長さ（フレーム数）を、1 以上で入れてください'); return; }
    settle(); $('backBtn').disabled = true;
    const at = rev;
    try {
      const file = new File([await toPng()], `${baseName}.png`, { type: 'image/png' });
      await CJ.placeReference(file, $('backTrack').value, back.time, n / back.fps, false, MEMO + (usesGen().length ? `（生成塗りつぶし：${usesGen().join('・')}）` : ''), { overStill: true });
      savedRev = at; shut();
    } catch (e) { console.error(e); toast('タイムラインに置けませんでした：' + ((e && e.message) || e), 6000); }
    checkBack();
  };

  $('openBtn').hidden = !!host; $('closeBtn').hidden = $('backSec').hidden = !host;
  new ResizeObserver(() => request()).observe(stage);
  zeroAdj(); viewButtons(); compPanel(); setTool('brush'); refresh();
  if (!host) toast('「画像を開く」を押すか、絵をここに落としてください', 6000);
  window.ImageEditor = { open: openFromHost, openFile, pending: unsaved,
    test: { composite, toView: (x, y) => { const r = stage.getBoundingClientRect(); return [r.left + V.x + x * V.s, r.top + V.y + y * V.s]; }, info: () => ({ W, H, layers: layers.map((L) => ({ name: L.name, visible: L.visible, op: L.op })), active: active && active.name, sel: sel && sel.bounds, undo: undoList.length, guides, crop, float: !!float, adj: !!adj }) } };
  window.dispatchEvent(new Event('imageeditor-ready'));
})();
