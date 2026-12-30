/* 人物マスクを作る画面。追跡の計算は roto-worker.js、マスクのデータと描き方は person-mask.js、しくみの説明は roto-lab.html の先頭
   ・MotionCheck Video の中から開いたとき（host）：クリップの、使っている範囲を読み込み、「使う」でクリップに返す
   ・単独で開いたとき：動画を選んで試すページ（クリップには返さない） */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const X = window.ClipJoinerOffline;
  const PM = window.PersonMask;
  const host = (() => { try { return window.parent !== window && window.parent.ClipJoiner && window.parent.ClipJoiner.usePersonMask ? window.parent.ClipJoiner : null; } catch { return null; } })();
  const MAX = host ? 1200 : 600; // 1 回に読み込むフレーム数
  const SIDE = 1280;   // 表示と追跡に使う絵の長いほうの辺（AI に入る絵は 1024×1024 なので、これで足りる）
  const LOW = 256;     // マスクの大きさ（roto-worker.js と同じ）
  const LOWCONF = 0.6; // AI の自信がこれより低いフレームは、色を変える
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  let file = null, fps = 30, W = 0, H = 0, cut = null;
  let clip = null, base = null, dirty = false; // host のとき：開いているクリップ（{ key, name, from, to, id }）・読み込む前からあるマスク・まだ「使う」にしていない変更があるか
  let frames = [];              // [{ blob, t }]
  let cur = 0, playing = false, busyKind = '', stopReq = false, loadNo = 0;
  let objs = [], objNo = 0, objSel = 0; // [{ id, name, pts: Map(フレーム → 点), masks: Map(フレーム → { box, iou, seen }) }]
  let undoList = [];
  let tool = '1', mode = 0;
  let device = '', gpuName = '', ready = null;
  let stat = { n: 0, wall: 0, encode: 0, attend: 0, decode: 0, remember: 0 };

  // ---------------------------------------------------------------- 知らせ
  const showMsg = (t) => { $('#msg').textContent = t || ''; $('#msg').hidden = !t; };
  function busy(text, ratio) {
    $('#busy').hidden = !text;
    if (text) { $('#busyText').textContent = text; $('#busyBar').style.width = `${clamp(ratio || 0, 0, 1) * 100}%`; }
  }

  // ---------------------------------------------------------------- ワーカー
  let worker = null, reqNo = 0;
  const waits = new Map();
  function call(type, o = {}) {
    if (!worker) {
      worker = new Worker('roto-worker.js', { type: 'module' });
      worker.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'progress') { onProgress(d); return; }
        const w = waits.get(d.id);
        if (!w) return;
        waits.delete(d.id);
        if (d.error) w.rej(new Error(d.error)); else w.res(d);
      };
      worker.onerror = (e) => { const err = new Error(e.message || 'ワーカーを動かせません'); for (const w of waits.values()) w.rej(err); waits.clear(); };
    }
    return new Promise((res, rej) => { const id = ++reqNo; waits.set(id, { res, rej }); worker.postMessage({ id, type, ...o }, o.bitmap ? [o.bitmap] : []); });
  }
  function onProgress(d) {
    if (d.stage === 'download') $('#sDev').textContent = `ダウンロード中 ${(d.done / 1e6).toFixed(0)} / ${(d.total / 1e6).toFixed(0)}MB`;
    else $('#sDev').textContent = `AI を準備中 ${d.done} / ${d.total}`;
    if (busyKind === 'model') busy(d.stage === 'download' ? `AI モデルをダウンロードしています（${(d.done / 1e6).toFixed(0)} / ${(d.total / 1e6).toFixed(0)}MB）` : `AI を準備しています（${d.done} / ${d.total}）`, d.done / d.total);
  }
  function prepare() {
    if (ready) return ready;
    ready = (async () => {
      let r;
      try { r = await call('init', { cpu: false }); } catch (e) {
        if (/ダウンロード|中身|大きさ|fetch|network/i.test(e.message)) throw e;
        console.warn(e); // GPU で準備できない：ワーカーを作り直して CPU で
        worker.terminate(); worker = null; waits.clear();
        r = await call('init', { cpu: true });
      }
      device = r.device; gpuName = r.gpu;
      $('#sDev').textContent = device === 'webgpu' ? `GPU${gpuName ? `（${gpuName}）` : ''}` : 'CPU';
      if (device !== 'webgpu') showMsg('このブラウザでは GPU（WebGPU）を使えないため、CPU で動かします。1 フレームに数秒かかります。パソコンの Chrome か Edge の新しい版で開くと、速くなる見込みです。');
      if (frames.length) await call('reset', { frames: frames.length });
    })();
    ready.catch((e) => { ready = null; $('#sDev').textContent = '準備できませんでした'; showMsg(`AI の準備ができませんでした：${e.message}`); });
    return ready;
  }

  // ---------------------------------------------------------------- 動画の読み込み（フレームを絵にしておく）
  // PNG 連番・静止画（1 枚の連番）も、動画と同じ形で読む。f：動画のファイル、または本体の連番（{ files, fps }）
  const isSeq = (f) => !!f && Array.isArray(f.files);
  const word = () => (!isSeq(file) || file.mov || file.comp ? '動画' : file.files.length > 1 ? '連番' : '静止画');
  function seqSource(seq) {
    const got = new Map(), AHEAD = 3; // 少し先まで、並行して読んでおく
    const get = (i) => { if (!got.has(i)) { const p = seq.decode ? seq.decode(i) : createImageBitmap(seq.files[i]); p.catch(() => {}); got.set(i, p); } return got.get(i); };
    const drop = (i) => { got.get(i).then((b) => b.close(), () => {}); got.delete(i); };
    return {
      rotation: 0, size: (b) => [b.width, b.height],
      frameAt(t) {
        const i = clamp(Math.round(t * seq.fps), 0, seq.files.length - 1);
        for (const k of Array.from(got.keys())) if (k < i) drop(k);
        for (let k = i + 1; k <= i + AHEAD && k < seq.files.length; k++) get(k);
        return get(i).catch(() => { throw new Error(`${seq.files[i].name} を開けません`); });
      },
      close() { for (const k of Array.from(got.keys())) drop(k); },
    };
  }
  async function load(f, from, to = Infinity, auto = false) {
    const no = ++loadNo;
    pause(); showMsg('');
    file = f;
    $('#start').hidden = true;
    frames = []; objs = []; objNo = 0; undoList = []; cur = 0; cut = null; W = H = 0; merged.clear(); dropBitmaps();
    stat = { n: 0, wall: 0, encode: 0, attend: 0, decode: 0, remember: 0 };
    addObj();
    busyKind = 'load'; busy(`${word()}を読み込んでいます`, 0); ui();
    prepare().catch(() => {});
    let src = null;
    try {
      const seq = isSeq(f);
      if (!seq && typeof VideoDecoder === 'undefined') throw new Error('このブラウザでは動画のフレームを読み取れません');
      const all = seq ? f.files.map((_, i) => i / f.fps) : await X.frameTimes(f);
      if (!all.length) throw new Error('フレームが見つかりません');
      if (seq) fps = f.files.length > 1 ? f.fps : 30; else if (all.length > 1) fps = (all.length - 1) / (all[all.length - 1] - all[0]);
      let a = all.findIndex((t) => t >= from - 1e-4);
      if (a < 0) a = Math.max(0, all.length - 1);
      let z = to < Infinity ? all.findIndex((t) => t >= to - 1e-4) : all.length; // to（クリップのアウト点）より前まで
      if (z < 0) z = all.length;
      if (z <= a) z = Math.min(all.length, a + 1);
      const start = (j) => (j ? all[j] : Math.min(0, all[0])), end = (j) => (j + 1 < all.length ? all[j + 1] : 1e9);
      if (auto && base && z - a > MAX) { const j = Array.from({ length: z - a }, (_, k) => a + k).find((k) => PM.find(base, start(k)) < 0); if (j != null) a = j; } // 1 回で読み込めない長さで、途中までマスクがあるとき：まだない所から
      const times = Array.from(all.slice(a, Math.min(z, a + MAX))); // 最初のフレームは 0 秒から、最後のフレームは動画の終わりまで映る
      document.body.classList.toggle('one', times.length === 1 && all.length === 1); // 1 枚だけ（静止画）：追跡・再生の欄は出さない
      $('#h3').textContent = document.body.classList.contains('one') ? '2. 見る・整える' : '3. 見る・整える';
      src = seq ? seqSource(f) : await X.openFrameSource(f, times[0]);
      let c = null, g = null, bad = '';
      for (let i = 0; i < times.length; i++) {
        let img;
        try { img = await src.frameAt(times[i]); } catch (e) { if (!i) throw e; bad = e.message; break; } // 途中のフレームが読めない：そこまでで使う
        if (no !== loadNo) return;
        if (!img) break;
        if (!c) {
          let [w, h] = src.size(img);
          if ((src.rotation || 0) % 180) [w, h] = [h, w];
          const k = Math.min(1, SIDE / Math.max(w, h));
          W = Math.max(2, Math.round(w * k)); H = Math.max(2, Math.round(h * k));
          cut = { w, h };
          c = new OffscreenCanvas(W, H); g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
        }
        if (seq) { g.fillStyle = '#808080'; g.fillRect(0, 0, W, H); } // 透明な所は、灰色の上に置いて AI に見せる（黒のままだと、黒い髪や服と区別できない）
        X.drawSourceFrame(g, img, src, W, H);
        const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.93 });
        if (no !== loadNo) return;
        frames.push({ blob, t: times[i], s: start(a + i), e: end(a + i) });
        if (i === 0) { fromBase(); layout(); await show(0); } else fromBase(i);
        if (i % 8 === 0) { busy(`${word()}を読み込んでいます（${i + 1} / ${times.length} フレーム）`, (i + 1) / times.length); strip(); }
      }
      if (!frames.length) throw new Error('フレームを取り出せません');
      if (bad) showMsg(`${frames.length + 1} フレーム目から先を読み込めませんでした：${bad}`);
      $('#from').value = String(Math.round(times[0] * 10) / 10);
      const first = host && clip ? all.findIndex((t) => t >= clip.from - 1e-4) : 0, whole = z - first;
      if (host) $('#rangeNote').textContent = `このクリップは ${whole} フレームあります（1 回に読み込めるのは ${MAX} フレームまで）。いまは、${a - first + 1}〜${a - first + frames.length} フレーム目です。続きは、開始の位置を変えて「読み直す」を押します。ここまでに作ったマスクは残ります。`;
      else $('#rangeNote').textContent = all.length > frames.length
        ? `全 ${all.length} フレームのうち、${a + 1}〜${a + frames.length} フレーム目を読み込みました。`
        : `全 ${all.length} フレームを読み込みました。`;
      $('#rangeGrp').hidden = !!host && whole <= MAX;
      busyKind = 'model'; busy('AI を準備しています', 0); ui();
      await prepare();
      await call('reset', { frames: frames.length });
    } catch (e) {
      if (no !== loadNo) return;
      console.error(e);
      if (!frames.length) { $('#start').hidden = !!host; showMsg(isSeq(f) ? `この${word()}を読み込めません：${e.message}` : `この動画を読み込めません：${e.message}\nMP4（H.264）・MOV・WebM でお試しください。`); }
    } finally {
      if (src) src.close();
      if (no === loadNo) { busyKind = ''; busy(''); ui(); draw(); }
    }
  }

  // ---------------------------------------------------------------- 絵の取り出し（少しだけ手元に持つ）
  const bmps = new Map();
  function dropBitmaps() { for (const p of bmps.values()) p.then((b) => b.close(), () => {}); bmps.clear(); }
  function bitmap(i) {
    let p = bmps.get(i);
    if (p) { bmps.delete(i); bmps.set(i, p); return p; }
    p = createImageBitmap(frames[i].blob);
    bmps.set(i, p);
    while (bmps.size > 16) { const k = bmps.keys().next().value; bmps.get(k).then((b) => b.close(), () => {}); bmps.delete(k); }
    return p;
  }
  const forWorker = (i) => createImageBitmap(frames[i].blob);

  // ---------------------------------------------------------------- 表示（描き方は person-mask.js。本体の表示・書き出しと同じ）
  let R = null;
  function render(img, mask, read) {
    return R ? R.draw(img, W, H, mask, { mode, back: +$('#back').value, raw: read ? 1 : 0, ...look(), keep: true, read }) : null;
  }
  const look = () => ({ grow: +$('#grow').value, soft: +$('#soft').value, fit: $('#fit').checked });

  // 全部の対象のマスクを 1 枚に（大きいほうを取る）
  const merged = new Map();
  function maskAt(i) {
    if (merged.has(i)) return merged.get(i);
    let out = null;
    for (const o of objs) {
      const m = o.masks.get(i);
      if (!m) continue;
      (out = out || []).push(m.box);
    }
    if (out) out = PM.fill(out);
    if (merged.size > 60) merged.clear(); // 全部を持つと大きいので、最近のものだけ
    merged.set(i, out);
    return out;
  }

  let drawNo = 0;
  async function draw() {
    if (!frames.length) return;
    const no = ++drawNo, i = cur;
    const b = await bitmap(i).catch(() => null);
    if (!b || no !== drawNo) return;
    render(b, maskAt(i));
    marks(); strip();
  }
  async function show(i) {
    cur = clamp(i, 0, Math.max(0, frames.length - 1));
    const f = frames[cur];
    $('#pos').textContent = f ? `${cur + 1} / ${frames.length} フレーム　${f.t.toFixed(2)} 秒　${Math.round(fps * 100) / 100}fps` : '動画なし';
    const s = $('#strip'); s.setAttribute('aria-valuemax', String(frames.length || 1)); s.setAttribute('aria-valuenow', String(cur + 1));
    buttons();
    await draw();
  }

  // ---------------------------------------------------------------- 画面の大きさと、クリックの印
  let box = null, scale = 1, drag = null;
  function layout() {
    if (!W) return;
    const v = $('#view'), k = Math.min(v.clientWidth / W, v.clientHeight / H), w = Math.round(W * k), h = Math.round(H * k);
    box = { x: Math.round((v.clientWidth - w) / 2), y: Math.round((v.clientHeight - h) / 2), w, h };
    for (const c of [$('#gl'), $('#ov')]) Object.assign(c.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${w}px`, height: `${h}px` });
    scale = window.devicePixelRatio || 1;
    $('#ov').width = Math.round(w * scale); $('#ov').height = Math.round(h * scale);
  }
  const selObj = () => objs[objSel];
  function marks() {
    const c = $('#ov'), g = c.getContext('2d');
    g.setTransform(scale, 0, 0, scale, 0, 0); g.clearRect(0, 0, box.w, box.h);
    if (playing) return;
    const rect = (a, b) => { g.setLineDash([6, 4]); g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.6)'; const r = [Math.min(a.x, b.x) * box.w, Math.min(a.y, b.y) * box.h, Math.abs(a.x - b.x) * box.w, Math.abs(a.y - b.y) * box.h]; g.strokeRect(...r); g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.strokeRect(...r); g.setLineDash([]); };
    const o = selObj(), pts = (o && o.pts.get(cur)) || [];
    const a = pts.find((p) => p.l === 2), b = pts.find((p) => p.l === 3);
    if (a && b) rect(a, b);
    if (drag && drag.b) rect(drag.a, drag.b);
    for (const p of pts) {
      if (p.l > 1) continue;
      const x = p.x * box.w, y = p.y * box.h;
      g.beginPath(); g.arc(x, y, 8, 0, 7); g.fillStyle = p.l ? '#0b8f7a' : '#c23420'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
      g.beginPath(); g.moveTo(x - 4, y); g.lineTo(x + 4, y); if (p.l) { g.moveTo(x, y - 4); g.lineTo(x, y + 4); } g.stroke();
    }
  }
  function strip() {
    const c = $('#strip'), r = window.devicePixelRatio || 1, w = c.clientWidth, h = 44;
    if (!w) return;
    if (c.width !== Math.round(w * r)) c.width = Math.round(w * r);
    if (c.height !== Math.round(h * r)) c.height = Math.round(h * r);
    const g = c.getContext('2d'), n = frames.length, col = colors();
    g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
    if (!n) return;
    for (let i = 0; i < n; i++) {
      const x = (i / n) * w, x2 = ((i + 1) / n) * w;
      let k = '', click = false;
      for (const o of objs) {
        const m = o.masks.get(i);
        if (o.pts.has(i)) click = true;
        if (m) k = !m.seen ? (k || 'gone') : m.iou < LOWCONF ? 'low' : k === 'low' ? k : 'mask';
      }
      g.fillStyle = k ? col[k] : col.line; g.fillRect(x, 18, Math.max(0.6, x2 - x - (w / n > 5 ? 1 : 0)), 18);
      if (click) { const m = (x + x2) / 2; g.fillStyle = col.act; g.beginPath(); g.moveTo(m - 5, 5); g.lineTo(m + 5, 5); g.lineTo(m, 15); g.fill(); }
    }
    const x = ((cur + 0.5) / n) * w;
    g.fillStyle = col.ink; g.fillRect(x - 1, 2, 2, h - 4);
  }
  let colCache = null;
  function colors() { // light-dark() は canvas では使えないので、実際の色に直す
    if (colCache) return colCache;
    const t = document.createElement('i'); document.body.append(t); colCache = {};
    for (const k of ['mask', 'low', 'gone', 'act', 'line', 'ink']) { t.style.color = `var(--${k})`; colCache[k] = getComputedStyle(t).color; }
    t.remove(); return colCache;
  }

  // ---------------------------------------------------------------- 対象（人物）
  function addObj() { objs.push({ id: ++objNo, name: `人物 ${objNo}`, pts: new Map(), masks: new Map() }); objSel = objs.length - 1; objList(); }
  function objList() { $('#obj').replaceChildren(...objs.map((o, i) => new Option(o.name, String(i), false, i === objSel))); }

  // ---------------------------------------------------------------- クリック → マスク
  let segBusy = false, segNext = null;
  async function applyPoints(o, frame, pts) {
    if (pts.length) o.pts.set(frame, pts); else o.pts.delete(frame);
    buttons(); marks(); strip();
    segNext = { o, frame };
    if (segBusy) return;
    segBusy = true;
    try {
      while (segNext) { // 続けてクリックしたときは、最後の状態だけを計算する
        const { o: ob, frame: f } = segNext; segNext = null;
        busyKind = 'model'; if (!device) busy('AI を準備しています', 0);
        await prepare();
        busyKind = 'seg'; busy('マスクを作っています', 1);
        const r = await call('segment', { frame: f, obj: ob.id, points: ob.pts.get(f) || [], bitmap: await forWorker(f) });
        if (!objs.includes(ob)) continue;
        if (r.result) keep(ob, f, r.result); else ob.masks.delete(f);
        changed();
        merged.delete(f); await draw();
      }
    } catch (e) { console.error(e); showMsg(`マスクを作れませんでした：${e.message}`); } finally { segBusy = false; busyKind = ''; busy(''); ui(); }
  }
  function edit(fn) {
    const o = selObj(), before = (o.pts.get(cur) || []).slice(), after = fn(before.slice());
    undoList.push({ o, frame: cur, pts: before });
    applyPoints(o, cur, after);
  }
  const at = (e) => { const r = $('#ov').getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1), in: e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom }; };
  const canClick = () => frames.length && busyKind !== 'load' && busyKind !== 'track';
  $('#view').addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('button') || !canClick()) return;
    const p = at(e);
    if (!p.in) return;
    pause(); e.preventDefault();
    if (tool === 'box' && !e.altKey) { drag = { a: p, b: null }; $('#view').setPointerCapture(e.pointerId); return; }
    edit((a) => a.concat({ x: p.x, y: p.y, l: e.altKey || tool === '0' ? 0 : 1 }));
  });
  $('#view').addEventListener('pointermove', (e) => { if (drag) { drag.b = at(e); marks(); } });
  const endDrag = (ok) => () => {
    if (!drag) return;
    const { a, b } = drag; drag = null;
    if (!ok || !b || Math.abs(a.x - b.x) * box.w < 8 || Math.abs(a.y - b.y) * box.h < 8) { marks(); return; }
    edit((pts) => [{ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), l: 2 }, { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), l: 3 }, ...pts.filter((p) => p.l < 2)]);
    setTool('1');
  };
  $('#view').addEventListener('pointerup', endDrag(true));
  $('#view').addEventListener('pointercancel', endDrag(false));
  function undo() {
    const u = undoList.pop();
    if (!u) return;
    objSel = objs.indexOf(u.o); objList();
    if (u.frame !== cur) show(u.frame);
    applyPoints(u.o, u.frame, u.pts);
  }

  // ---------------------------------------------------------------- 追跡
  const clicked = (o) => Array.from(o.pts.keys()).sort((a, b) => a - b);
  function plan(kind) {
    // [フレーム, その対象たち, 逆向きか] を、進める順に
    const list = [], use = objs.filter((o) => o.pts.size), n = frames.length;
    const first = (o) => clicked(o)[0], last = (o) => clicked(o).pop();
    const push = (i, os, rev) => { const t = os.filter((o) => !o.pts.has(i)); if (t.length) list.push([i, t, rev]); };
    if (kind === 'all') {
      for (let i = 0; i < n; i++) push(i, use.filter((o) => first(o) < i), false);
      for (let i = n - 1; i >= 0; i--) push(i, use.filter((o) => first(o) > i), true);
    } else if (kind === 'fwd') for (let i = cur; i < n; i++) push(i, use.filter((o) => first(o) < i), false);
    else for (let i = cur; i >= 0; i--) push(i, use.filter((o) => last(o) > i), true);
    return list;
  }
  async function run(kind) {
    if (busyKind === 'track') { stopReq = true; return; }
    const list = plan(kind);
    if (!list.length) { showMsg(objs.some((o) => o.pts.size) ? 'この向きには、追跡するフレームがありません。' : '先に、人物をクリックするか囲んでください。'); return; }
    pause(); showMsg(''); stopReq = false;
    busyKind = 'track'; ui(); busy('追跡を始めています', 0);
    let next = null;
    try {
      if (kind === 'all') {
        const ids = objs.filter((o) => o.pts.size);
        await call('forget', { objs: ids.map((o) => o.id) });
        for (const o of ids) for (const k of Array.from(o.masks.keys())) if (!o.pts.has(k)) o.masks.delete(k);
        merged.clear();
      }
      stat = { n: 0, wall: 0, encode: 0, attend: 0, decode: 0, remember: 0 };
      const recent = [];
      for (let k = 0; k < list.length && !stopReq; k++) {
        const [i, os, rev] = list[k], t0 = performance.now();
        const bmp = await (next || forWorker(i));
        next = k + 1 < list.length ? forWorker(list[k + 1][0]) : null;
        const r = await call('step', { frame: i, objs: os.map((o) => o.id), reverse: rev, bitmap: bmp });
        for (const x of r.results) { const o = os.find((q) => q.id === x.obj); if (o) keep(o, i, x); }
        changed();
        merged.delete(i);
        await show(i);
        const ms = performance.now() - t0;
        if (k > 0 || list.length === 1) { stat.n++; stat.wall += ms; for (const q of ['encode', 'attend', 'decode', 'remember']) stat[q] += r.ms[q]; } // 1 フレーム目は準備の時間が入るので数えない
        recent.push(ms); if (recent.length > 12) recent.shift();
        const left = (recent.reduce((a, b) => a + b, 0) / recent.length) * (list.length - k - 1) / 1000;
        busy(`追跡しています（${k + 1} / ${list.length} フレーム）　残り約 ${left < 90 ? `${Math.ceil(left)} 秒` : `${Math.ceil(left / 60)} 分`}`, (k + 1) / list.length);
        stats();
      }
      if (stopReq) showMsg('追跡を途中で止めました。止めたフレームまでのマスクは残っています。');
    } catch (e) { console.error(e); showMsg(`追跡が止まりました：${e.message}`); } finally {
      if (next) next.then((b) => b.close(), () => {});
      busyKind = ''; busy(''); ui(); draw();
    }
  }
  function stats() {
    if (!stat.n) { $('#sMs').textContent = 'まだ'; $('#sParts').textContent = 'まだ'; return; }
    const a = (k) => Math.round(stat[k] / stat.n);
    $('#sMs').textContent = `1 フレーム ${a('wall')} ミリ秒`;
    $('#sParts').textContent = `絵の解析 ${a('encode')}・記憶 ${a('attend') + a('remember')}・マスク ${a('decode')}`;
  }
  function record() {
    const os = objs.filter((o) => o.pts.size), a = (k) => (stat.n ? Math.round(stat[k] / stat.n) : 0);
    const seen = os.flatMap((o) => Array.from(o.masks.values()));
    return ['人物マスク（試作）の記録', `動画：${cut ? `${cut.w}×${cut.h}` : ''} ${Math.round(fps * 100) / 100}fps ${frames.length} フレーム`,
      `動かし方：${device === 'webgpu' ? `GPU ${gpuName}` : device ? 'CPU' : '準備前'}`,
      `追跡：${stat.n ? `1 フレーム ${a('wall')}ms（解析 ${a('encode')}・記憶の読み出し ${a('attend')}・マスク ${a('decode')}・記憶の書き込み ${a('remember')}）${stat.n} フレーム` : 'まだ'}`,
      `対象：${os.length}　クリックしたフレーム：${os.reduce((s, o) => s + o.pts.size, 0)}`,
      `自信が低いフレーム：${seen.filter((m) => m.seen && m.iou < LOWCONF).length}　映っていないと判断：${seen.filter((m) => !m.seen).length}`,
      `ブラウザ：${navigator.userAgent}`].join('\n');
  }

  // ---------------------------------------------------------------- 再生
  let playNo = 0;
  async function play() {
    if (playing) { pause(); return; }
    if (!frames.length || busyKind === 'track' || busyKind === 'load') return;
    const no = ++playNo; playing = true; $('#play').textContent = '停止';
    const from = cur >= frames.length - 1 ? 0 : cur, t0 = performance.now();
    while (no === playNo) {
      const i = from + Math.floor(((performance.now() - t0) / 1000) * fps);
      if (i >= frames.length) { if (cur < frames.length - 1) await show(frames.length - 1); break; } // 表示が追いつかなくても、最後のフレームで終わる
      for (let k = 1; k < 5 && i + k < frames.length; k++) bitmap(i + k);
      if (i !== cur) await show(i);
      await new Promise(requestAnimationFrame);
    }
    if (no === playNo) pause();
  }
  function pause() { playNo++; if (playing) { playing = false; $('#play').textContent = '再生'; draw(); } }

  // ---------------------------------------------------------------- 保存
  async function savePng() {
    if (!frames.length || !R) return;
    const b = await bitmap(cur);
    const d = render(b, maskAt(cur), true);
    const c = new OffscreenCanvas(W, H); c.getContext('2d').putImageData(d, 0, 0);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await c.convertToBlob({ type: 'image/png' }));
    a.download = `mask_${['overlay', 'person', 'background', 'matte'][mode]}_${String(cur + 1).padStart(4, '0')}.png`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    render(b, maskAt(cur));
  }

  // ---------------------------------------------------------------- MotionCheck Video とのやり取り（host のとき）
  const keep = (o, i, r) => o.masks.set(i, { box: PM.pack(r.mask), iou: r.iou, seen: r.seen });
  function changed() { if (host) { dirty = true; cover(); } }
  // 前からあるマスク（base）を、読み込んだフレームに入れる。人物ごとに分けて入れるので、1 人だけ直すこともできる
  function fromBase(i = 0) {
    if (!base) return;
    while (objs.length < base.np) addObj();
    const k = PM.find(base, frames[i].s);
    if (k < 0) return;
    base.m[k].forEach((b, n) => { if (b) objs[n].masks.set(i, { box: b, iou: base.q[k][n] === 1 ? 0 : 1, seen: base.q[k][n] !== 2 }); });
    if (i === 0) { objSel = 0; objList(); }
  }
  // いまの画面のマスクを、前からあるものに重ねて、1 つにまとめる
  function collect() {
    return PM.build(base, frames.map((f, i) => {
      const ms = objs.map((o) => o.masks.get(i));
      return { t: f.s, e: f.e, m: ms.map((m) => (m ? m.box : null)), q: ms.map((m) => (!m ? 0 : !m.seen ? 2 : m.iou < LOWCONF ? 1 : 0)) };
    }));
  }
  function cover() {
    const n = frames.length, k = frames.reduce((s, _, i) => s + (objs.some((o) => o.masks.has(i)) ? 1 : 0), 0);
    if (n === 1 && document.body.classList.contains('one')) {
      const low = objs.some((o) => { const m = o.masks.get(0); return m && (!m.seen || m.iou < LOWCONF); });
      $('#cover').textContent = !k ? '「囲む」で、人物を囲んでください' : low ? 'マスクができました（AI の自信が低めです。足りない所・余分な所を直してください）' : 'マスクができました';
    } else $('#cover').textContent = !n ? '' : !k ? '人物を囲んでから「全体を追跡」を押してください' : k < n ? `マスクは ${k} / ${n} フレーム（ないフレームは、元の絵のまま映ります）` : `全 ${n} フレームにマスクがあります`;
    $('#useIt').disabled = !k || !!busyKind;
  }
  /* info：{ key, file, name, from, to, pm（クリップの設定）, data（いまのマスク） } */
  function open(info) {
    const same = clip && clip.key === info.key && file === info.file;
    if (same && clip.from === info.from && clip.to === info.to && clip.id === (info.pm ? info.pm.id : null) && frames.length) { layout(); draw(); cover(); return; } // 前に開いたときの続き
    base = (same && dirty && frames.length && collect()) || info.data || null; // 範囲を変えて開き直したとき：まだ「使う」にしていないマスクも、残す
    clip = { key: info.key, name: info.name, from: info.from, to: info.to, id: info.pm ? info.pm.id : null };
    dirty = false;
    $('#clipName').textContent = info.name;
    const pm = info.pm || { grow: 0, soft: 1.5, fit: true };
    $('#grow').value = String(pm.grow); $('#soft').value = String(pm.soft); $('#fit').checked = pm.fit !== false;
    for (const [k, id] of [['grow', '#growO'], ['soft', '#softO']]) $(id).textContent = `${$(`#${k}`).value} px`;
    load(info.file, info.from, info.to, true);
  }
  function use() {
    if (busyKind || !clip) return;
    pause();
    const d = collect();
    if (!d) return;
    const id = host.usePersonMask(clip.key, d, look());
    if (!id) { showMsg('このクリップは、もうタイムラインにありません。マスクを付けられませんでした。'); return; }
    base = d; clip.id = id; dirty = false;
  }
  function close() { stopReq = true; pause(); host.closePersonMask(); }

  // ---------------------------------------------------------------- ボタン
  function buttons() {
    const has = frames.length > 0, idle = busyKind !== 'load' && busyKind !== 'track', tr = busyKind === 'track';
    const any = objs.some((o) => o.pts.size), o = selObj();
    $('#undo').disabled = !idle || !undoList.length;
    $('#clear').disabled = !idle || !(o && o.pts.has(cur));
    $('#addObj').disabled = !idle || !has || !(o && o.pts.size) || objs.length >= 6;
    $('#obj').disabled = !idle || objs.length < 2;
    $('#all').disabled = !tr && (!idle || !any); $('#all').textContent = tr ? '追跡を止める' : '全体を追跡';
    $('#fwd').disabled = $('#bwd').disabled = !idle || !any;
    $('#prev').disabled = $('#next').disabled = $('#play').disabled = !has || !idle;
    $('#png').disabled = !has || !idle; $('#copy').disabled = !has;
    $('#reload').disabled = $('#pick2').disabled = !idle;
    $('#view').classList.toggle('can', has && idle);
  }
  function ui() { buttons(); stats(); strip(); if (host) cover(); }
  const press = (sel, v) => { for (const b of document.querySelectorAll(`${sel} button`)) b.setAttribute('aria-pressed', String(b.dataset.v === String(v))); };
  function setTool(v) { tool = v; press('#tools', v); }
  $('#tools').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTool(b.dataset.v); });
  $('#modes').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { mode = +b.dataset.v; press('#modes', mode); draw(); } });
  for (const [k, id] of [['grow', '#growO'], ['soft', '#softO']]) $(`#${k}`).addEventListener('input', (e) => { $(id).textContent = `${e.target.value} px`; draw(); });
  $('#fit').addEventListener('change', draw); $('#back').addEventListener('change', draw);
  $('#undo').addEventListener('click', undo);
  $('#clear').addEventListener('click', () => edit(() => []));
  $('#obj').addEventListener('change', (e) => { objSel = +e.target.value; buttons(); marks(); });
  $('#addObj').addEventListener('click', () => { addObj(); ui(); marks(); });
  $('#all').addEventListener('click', () => run('all'));
  $('#fwd').addEventListener('click', () => run('fwd'));
  $('#bwd').addEventListener('click', () => run('bwd'));
  $('#prev').addEventListener('click', () => { pause(); show(cur - 1); });
  $('#next').addEventListener('click', () => { pause(); show(cur + 1); });
  $('#play').addEventListener('click', play);
  $('#png').addEventListener('click', savePng);
  $('#copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(record()); $('#copy').textContent = 'コピーしました'; setTimeout(() => { $('#copy').textContent = '記録をコピー'; }, 1500); } catch { showMsg(record()); }
  });
  const choose = () => $('#file').click();
  $('#pick').addEventListener('click', choose); $('#pick2').addEventListener('click', choose);
  $('#file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) load(f, 0); });
  $('#reload').addEventListener('click', () => { if (!file) return;
    let from = Math.max(0, +$('#from').value || 0);
    if (host && clip) { from = clamp(from, clip.from, clip.to - 1e-3); base = collect(); } // ここまでに作ったマスクは、とっておく
    load(file, from, host && clip ? clip.to : Infinity);
  });
  addEventListener('dragover', (e) => { e.preventDefault(); if (host) return; $('#view').classList.add('hot'); });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#view').classList.remove('hot'); });
  addEventListener('drop', (e) => { e.preventDefault(); if (host) return; $('#view').classList.remove('hot'); const f = e.dataTransfer.files[0]; if (f && busyKind !== 'track') load(f, 0); });
  const scrub = (e) => { if (!frames.length || busyKind === 'track') return; const r = $('#strip').getBoundingClientRect(); pause(); show(Math.floor(((e.clientX - r.left) / r.width) * frames.length)); };
  $('#strip').addEventListener('pointerdown', (e) => { $('#strip').setPointerCapture(e.pointerId); scrub(e); });
  $('#strip').addEventListener('pointermove', (e) => { if (e.buttons) scrub(e); });
  addEventListener('keydown', (e) => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (!$('#undo').disabled) undo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || !frames.length || busyKind === 'track' || busyKind === 'load') return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); pause(); show(cur + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1)); }
    if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); play(); }
  });
  addEventListener('resize', () => { layout(); draw(); strip(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { colCache = null; strip(); });

  try { R = PM.renderer($('#gl')); } catch (e) { console.error(e); R = null; }
  if (host) {
    document.body.classList.add('in-host');
    document.documentElement.style.colorScheme = 'dark'; colCache = null; // 本体に合わせて、いつも暗い配色
    document.title = $('h1').textContent = '人物マスク';
    $('#hostBar').hidden = false; $('#start').hidden = true; $('#statGrp').hidden = true; $('#pick2').hidden = true;
    $('#useIt').addEventListener('click', use);
    $('#closeIt').addEventListener('click', close);
  }
  if (!R) showMsg('このブラウザでは表示に使う機能（WebGL2）が使えません。パソコンの Chrome か Edge で開いてください。');
  else if (!host && typeof VideoDecoder === 'undefined') showMsg('このブラウザでは動画のフレームを読み取れません。パソコンの Chrome か Edge の新しい版で開いてください。');
  addObj(); ui();
  // 確認用（テストから中の状態を見る）
  window.RotoLab = { state: () => ({ n: frames.length, cur, busyKind, device, W, H, stat: { ...stat }, objs: objs.map((o) => ({ clicks: clicked(o), masks: Array.from(o.masks.keys()).sort((a, b) => a - b), low: Array.from(o.masks).filter(([, m]) => m.iou < LOWCONF).map(([k]) => k), gone: Array.from(o.masks).filter(([, m]) => !m.seen).map(([k]) => k) })) }), mask: (i) => maskAt(i), show, record, open, pending: () => (host && dirty && clip ? clip.key : null), collect };
  dispatchEvent(new Event('rotolab-ready'));
})();
