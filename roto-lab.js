/* 人物マスク（試作）の画面。追跡の計算は roto-worker.js、しくみの説明は roto-lab.html の先頭 */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const X = window.ClipJoinerOffline;
  const MAX = 600;     // 1 回に読み込むフレーム数
  const SIDE = 1280;   // 表示と追跡に使う絵の長いほうの辺（AI に入る絵は 1024×1024 なので、これで足りる）
  const LOW = 256;     // マスクの大きさ（roto-worker.js と同じ）
  const LOWCONF = 0.6; // AI の自信がこれより低いフレームは、色を変える
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  let file = null, fps = 30, W = 0, H = 0, cut = null;
  let frames = [];              // [{ blob, t }]
  let cur = 0, playing = false, busyKind = '', stopReq = false, loadNo = 0;
  let objs = [], objNo = 0, objSel = 0; // [{ id, name, pts: Map(フレーム → 点), masks: Map(フレーム → { mask, iou, seen }) }]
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
  async function load(f, from) {
    const no = ++loadNo;
    pause(); showMsg('');
    file = f;
    $('#start').hidden = true;
    frames = []; objs = []; objNo = 0; undoList = []; cur = 0; cut = null; merged.clear(); dropBitmaps();
    stat = { n: 0, wall: 0, encode: 0, attend: 0, decode: 0, remember: 0 };
    addObj();
    busyKind = 'load'; busy('動画を読み込んでいます', 0); ui();
    prepare().catch(() => {});
    let src = null;
    try {
      const all = await X.frameTimes(f);
      if (!all.length) throw new Error('フレームが見つかりません');
      if (all.length > 1) fps = (all.length - 1) / (all[all.length - 1] - all[0]);
      let a = all.findIndex((t) => t >= from - 1e-4);
      if (a < 0) a = Math.max(0, all.length - 1);
      const times = Array.from(all.slice(a, a + MAX));
      src = await X.openFrameSource(f, times[0]);
      let c = null, g = null;
      for (let i = 0; i < times.length; i++) {
        const img = await src.frameAt(times[i]);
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
        X.drawSourceFrame(g, img, src, W, H);
        const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.93 });
        if (no !== loadNo) return;
        frames.push({ blob, t: times[i] });
        if (i === 0) { layout(); await show(0); }
        if (i % 8 === 0) { busy(`動画を読み込んでいます（${i + 1} / ${times.length} フレーム）`, (i + 1) / times.length); strip(); }
      }
      if (!frames.length) throw new Error('フレームを取り出せません');
      $('#from').value = String(Math.round(times[0] * 10) / 10);
      $('#rangeNote').textContent = all.length > frames.length
        ? `全 ${all.length} フレームのうち、${a + 1}〜${a + frames.length} フレーム目を読み込みました。`
        : `全 ${all.length} フレームを読み込みました。`;
      $('#rangeGrp').hidden = false;
      busyKind = 'model'; busy('AI を準備しています', 0); ui();
      await prepare();
      await call('reset', { frames: frames.length });
    } catch (e) {
      if (no !== loadNo) return;
      console.error(e);
      if (!frames.length) { $('#start').hidden = false; showMsg(`この動画を読み込めません：${e.message}\nMP4（H.264）・MOV・WebM でお試しください。`); }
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

  // ---------------------------------------------------------------- 表示（WebGL2）
  /* 1. マスク（256×256）を、映像の色の境目に合わせながら大きくする（近くて色の似た所の値を、重めに平均する）
     2・3. ぼかす（横・縦）
     4. ぼかした値をどこで切るかで広げ・縮め、切り方のゆるさで境目のぼかしを作って、選んだ見え方で描く */
  const VS = `#version 300 es
  out vec2 uv; uniform float flip;
  void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); uv = p; gl_Position = vec4(p*2.-1.,0.,1.); if(flip>.5) uv.y = 1.-uv.y; }`;
  const HEAD = `#version 300 es
  precision highp float; in vec2 uv; out vec4 o;`;
  const FS1 = `${HEAD}
  uniform sampler2D img, msk; uniform float fit; uniform vec2 px;
  float prob(vec2 p){ return 1./(1.+exp(-(texture(msk,p).r*255.-128.5)/8.)); }
  void main(){
    if(fit<.5){ o = vec4(prob(uv)); return; }
    vec3 c0 = textureLod(img, uv, 0.).rgb; float s = 0., n = 0.; vec2 st = vec2(1.25/256.);
    for(int y=-3;y<=3;y++) for(int x=-3;x<=3;x++){
      vec2 d = vec2(x,y), q = uv + d*st; vec3 c = textureLod(img, q, 1.).rgb - c0;
      float w = exp(-dot(d,d)/6.) * (exp(-dot(c,c)/.012) + .002);
      s += w*prob(q); n += w; }
    o = vec4(s/n);
  }`;
  const FS2 = `${HEAD}
  uniform sampler2D a; uniform vec2 dir; uniform float sg;
  void main(){ float s = 0., n = 0.; int R = int(ceil(sg*2.6));
    for(int i=-R;i<=R;i++){ float w = exp(-float(i*i)/(2.*sg*sg)); s += w*texture(a, uv+dir*float(i)).r; n += w; }
    o = vec4(s/n); }`;
  const FS3 = `${HEAD}
  uniform sampler2D img, a; uniform float cutv, gain, has; uniform int mode, back, raw; uniform vec2 size;
  vec3 bg(){ if(back==1) return vec3(0.,.69,.25); if(back==2) return vec3(0.); if(back==3) return vec3(1.);
    vec2 k = floor(uv*size/12.); return mix(vec3(.62),vec3(.8),mod(k.x+k.y,2.)); }
  void main(){
    vec3 c = texture(img, uv).rgb; float v = texture(a, uv).r;
    float al = has*clamp(.5+(v-cutv)*gain,0.,1.);
    if(mode==0){
      float fw = max(fwidth(al), 1e-4), e = has*(1.-smoothstep(.6,1.8,abs(al-.5)/fw))*step(.02,al)*step(al,.98);
      vec3 t = mix(c, vec3(.09,.82,.71), al*.42); o = vec4(mix(t, vec3(1.), e*.85), 1.); return; }
    if(mode==3){ o = vec4(vec3(al),1.); return; }
    float k = mode==1 ? al : 1.-al;
    o = raw==1 ? vec4(c,k) : vec4(mix(bg(),c,k),1.);
  }`;
  const gl = $('#gl').getContext('webgl2', { alpha: false, preserveDrawingBuffer: true, antialias: false });
  let P = null, tex = {}, fbo = {};
  function setupGl() {
    if (!gl) return;
    const half = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const prog = (fs) => {
      const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
      return { p, u };
    };
    P = { fit: prog(FS1), blur: prog(FS2), out: prog(FS3), half };
    gl.bindVertexArray(gl.createVertexArray());
    for (const k of ['img', 'msk', 'a', 'b', 'save']) {
      tex[k] = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex[k]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, k === 'img' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
  }
  function sizeGl() {
    const c = $('#gl'); c.width = W; c.height = H;
    for (const k of ['a', 'b', 'save']) {
      const hf = P.half && k !== 'save';
      gl.bindTexture(gl.TEXTURE_2D, tex[k]);
      gl.texImage2D(gl.TEXTURE_2D, 0, hf ? gl.RGBA16F : gl.RGBA8, W, H, 0, gl.RGBA, hf ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      fbo[k] = fbo[k] || gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[k]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex[k], 0);
    }
    shownImg = null;
  }
  // 標準正規分布（広げる・縮めるの切る位置を決める）
  const phi = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
  const Phi = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), y = 1 - phi(x) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return x < 0 ? 1 - y : y; };
  let shownImg = null;
  function render(img, mask, save) {
    if (!P) return;
    const use = (p, target, flip) => { gl.useProgram(p.p); gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.uniform1f(p.u.flip, flip ? 1 : 0); };
    const bind = (p, n, t, unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(p.u[n], unit); };
    gl.viewport(0, 0, W, H);
    gl.activeTexture(gl.TEXTURE0);
    if (shownImg !== img) {
      gl.bindTexture(gl.TEXTURE_2D, tex.img); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D);
      shownImg = img;
    }
    const grow = +$('#grow').value, soft = Math.max(1, +$('#soft').value);
    const sg = Math.max(0.6, Math.abs(grow), soft * 0.85);
    if (mask) {
      gl.bindTexture(gl.TEXTURE_2D, tex.msk); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, LOW, LOW, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
      use(P.fit, fbo.a); bind(P.fit, 'img', tex.img, 0); bind(P.fit, 'msk', tex.msk, 1); gl.uniform1f(P.fit.u.fit, $('#fit').checked ? 1 : 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
      for (const [from, to, dx, dy] of [['a', 'b', 1 / W, 0], ['b', 'a', 0, 1 / H]]) {
        use(P.blur, fbo[to]); bind(P.blur, 'a', tex[from], 0); gl.uniform2f(P.blur.u.dir, dx, dy); gl.uniform1f(P.blur.u.sg, sg); gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    const p = P.out;
    use(p, save ? fbo.save : null, !save);
    bind(p, 'img', tex.img, 0); bind(p, 'a', tex.a, 1);
    gl.uniform1f(p.u.cutv, Phi(-grow / sg)); gl.uniform1f(p.u.gain, 1 / ((phi(grow / sg) / sg) * soft)); gl.uniform1f(p.u.has, mask ? 1 : 0);
    gl.uniform1i(p.u.mode, mode); gl.uniform1i(p.u.back, +$('#back').value); gl.uniform1i(p.u.raw, save ? 1 : 0); gl.uniform2f(p.u.size, W, H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // 全部の対象のマスクを 1 枚に（大きいほうを取る）
  const merged = new Map();
  function maskAt(i) {
    if (merged.has(i)) return merged.get(i);
    let out = null;
    for (const o of objs) {
      const m = o.masks.get(i);
      if (!m) continue;
      if (!out) out = m.mask; else { const c = Uint8Array.from(out); for (let k = 0; k < c.length; k++) if (m.mask[k] > c[k]) c[k] = m.mask[k]; out = c; }
    }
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
    if (P && ($('#gl').width !== W || $('#gl').height !== H || !fbo.a)) sizeGl();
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
        if (r.result) ob.masks.set(f, r.result); else ob.masks.delete(f);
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
        for (const x of r.results) { const o = os.find((q) => q.id === x.obj); if (o) o.masks.set(i, x); }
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
    if (!frames.length || !P) return;
    const b = await bitmap(cur);
    render(b, maskAt(cur), true);
    const d = new ImageData(W, H);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(d.data.buffer));
    const c = new OffscreenCanvas(W, H); c.getContext('2d').putImageData(d, 0, 0);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await c.convertToBlob({ type: 'image/png' }));
    a.download = `mask_${['overlay', 'person', 'background', 'matte'][mode]}_${String(cur + 1).padStart(4, '0')}.png`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    render(b, maskAt(cur));
  }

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
    $('#reload').disabled = $('#pick2').disabled = tr;
    $('#view').classList.toggle('can', has && idle);
  }
  function ui() { buttons(); stats(); strip(); }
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
  $('#reload').addEventListener('click', () => { if (file) load(file, Math.max(0, +$('#from').value || 0)); });
  addEventListener('dragover', (e) => { e.preventDefault(); $('#view').classList.add('hot'); });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#view').classList.remove('hot'); });
  addEventListener('drop', (e) => { e.preventDefault(); $('#view').classList.remove('hot'); const f = e.dataTransfer.files[0]; if (f && busyKind !== 'track') load(f, 0); });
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

  try { setupGl(); } catch (e) { console.error(e); P = null; }
  if (!P) showMsg('このブラウザでは表示に使う機能（WebGL2）が使えません。パソコンの Chrome か Edge で開いてください。');
  else if (typeof VideoDecoder === 'undefined') showMsg('このブラウザでは動画のフレームを読み取れません。パソコンの Chrome か Edge の新しい版で開いてください。');
  addObj(); ui();
  // 確認用（テストから中の状態を見る）
  window.RotoLab = { state: () => ({ n: frames.length, cur, busyKind, device, W, H, stat: { ...stat }, objs: objs.map((o) => ({ clicks: clicked(o), masks: Array.from(o.masks.keys()).sort((a, b) => a - b), low: Array.from(o.masks).filter(([, m]) => m.iou < LOWCONF).map(([k]) => k), gone: Array.from(o.masks).filter(([, m]) => !m.seen).map(([k]) => k) })) }), mask: (i) => maskAt(i), show, record };
})();
