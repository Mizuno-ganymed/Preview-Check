/*
 * 人物マスク：データの形・保存・映像への適用（本体のプレビュー・書き出しと、マスクを作る画面 roto-lab.html で共通）
 *
 *   マスクは、元の動画の「フレームの時刻」に結び付けて持つ。クリップを切っても、伸縮しても、逆再生にしても、映っている絵とずれない。
 *   クリップが持つのは設定だけ：clip.pm = { id, mode: 'person' | 'bg' | 'off', grow, soft, fit }
 *     id   : マスクの中身（store）の番号。中身は作ったあと書き換えない（直したら新しい id にする。元に戻す・複製は、id を写すだけで済む）
 *     grow : 広げる（＋）・縮める（－）／ soft：境目のぼかし。単位は px（長いほうの辺が 1280 を超える映像では、1280 に縮めたときの px）
 *     fit  : 輪郭を、映像の色の境目に合わせる
 *   マスクの中身：{ id, np, t: [], e: [], m: [[箱 | null, …], …], q: [[0 | 1 | 2, …], …] }
 *     t・e : フレームの始まり・終わりの時刻（元の動画の秒）／ np：人物の数
 *     m    : 人物ごとのマスク。人物のいる四角だけを切り出した「箱」{ x, y, w, h, d }（もとは、画面全体を 256×256 にしたもの）
 *     q    : 0 ふつう・1 自信が低い・2 映っていないと判断
 */
(() => {
  'use strict';
  const LOW = 256, WORK = 1280, MAXCV = 4096;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------------------------------------------------------------- マスクの箱
  // 境目から十分に離れた所は 0 と 255 にそろえて、0 でない所だけを切り出す（見た目は変わらず、大きさは 1/10 以下になる）
  function pack(a) {
    let x0 = LOW, y0 = LOW, x1 = -1, y1 = -1;
    for (let y = 0, i = 0; y < LOW; y++) for (let x = 0; x < LOW; x++, i++) if (a[i] > 72) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    if (x1 < 0) return { x: 0, y: 0, w: 0, h: 0, d: new Uint8Array(0) };
    const w = x1 - x0 + 1, h = y1 - y0 + 1, d = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0, p = (y0 + y) * LOW + x0, k = y * w; x < w; x++) { const v = a[p + x]; d[k + x] = v <= 72 ? 0 : v >= 184 ? 255 : v; }
    return { x: x0, y: y0, w, h, d };
  }
  // 箱を 1 枚（256×256）に重ねる。大きいほうを取る（人物を足し合わせる）
  function fill(boxes, out) {
    out = out || new Uint8Array(LOW * LOW);
    out.fill(0);
    for (const b of boxes) if (b) for (let y = 0; y < b.h; y++) for (let x = 0, p = (b.y + y) * LOW + b.x, k = y * b.w; x < b.w; x++) if (b.d[k + x] > out[p + x]) out[p + x] = b.d[k + x];
    return out;
  }

  // ---------------------------------------------------------------- 中身の置き場
  const store = new Map();
  const newId = () => 'pm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const get = (id) => store.get(id) || null;
  // frames: [{ t, e, m: [箱 | null], q: [] }] から中身を作る。base があれば、その上に重ねる（同じ時刻のフレームは置き換える）
  function build(base, frames) {
    const list = frames.filter((f) => f.m.some(Boolean)).map((f) => ({ ...f }));
    if (base) for (let i = 0; i < base.t.length; i++) if (!frames.some((f) => Math.abs(f.t - base.t[i]) < 1e-4)) list.push({ t: base.t[i], e: base.e[i], m: base.m[i], q: base.q[i] });
    if (!list.length) return null;
    list.sort((a, b) => a.t - b.t);
    const np = Math.max(...list.map((f) => f.m.length)), pad = (a, v) => Array.from({ length: np }, (_, k) => (a[k] == null ? v : a[k]));
    return { id: newId(), np, t: list.map((f) => f.t), e: list.map((f) => f.e), m: list.map((f) => pad(f.m, null)), q: list.map((f) => pad(f.q || [], 0)) };
  }
  // 時刻 s に映っているフレームの番号（選び方は、書き出しと同じ「s 以前で最も新しいフレーム」）。マスクのない時刻は -1
  function find(d, s) {
    const x = s + 0.0005, t = d.t;
    let lo = 0, hi = t.length - 1;
    if (hi < 0 || x < t[0]) return -1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t[m] <= x) lo = m; else hi = m - 1; }
    return x < d.e[lo] + 1e-6 ? lo : -1;
  }

  // ---------------------------------------------------------------- 保存（プロジェクトファイル用の文字）
  const toB64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1)); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  async function encode(d) {
    if (d.enc) return d.enc; // 中身は変わらないので、1 回作れば使い回せる
    let n = 0;
    for (const f of d.m) for (const b of f) n += b ? 5 + b.d.length : 1;
    const a = new Uint8Array(n);
    let p = 0;
    d.m.forEach((f, i) => f.forEach((b, k) => {
      if (!b) { a[p++] = 255; return; }
      a[p++] = d.q[i][k] | (b.d.length ? 0 : 16);
      a[p++] = b.x; a[p++] = b.y; a[p++] = Math.max(0, b.w - 1); a[p++] = Math.max(0, b.h - 1);
      a.set(b.d, p); p += b.d.length;
    }));
    const z = await new Response(new Blob([a]).stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
    d.enc = { id: d.id, np: d.np, t: d.t, e: d.e, data: await toB64(z) }; // 時刻は丸めない（丸めると、フレームの境目ちょうどの位置で、隣のフレームのマスクを選ぶことがある）
    return d.enc;
  }
  async function decode(o) {
    const nums = (a) => Array.isArray(a) && a.every((v) => typeof v === 'number' && isFinite(v));
    if (!o || typeof o.id !== 'string' || !nums(o.t) || !nums(o.e) || !o.t.length || o.t.length !== o.e.length || !(o.np >= 1 && o.np <= 16)) throw new Error('人物マスクの形が違います');
    const z = Uint8Array.from(atob(o.data), (c) => c.charCodeAt(0)), n = o.t.length, max = n * o.np * (LOW * LOW + 5);
    const rd = new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), parts = [];
    let len = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; len += value.length; if (len > max) { rd.cancel(); throw new Error('人物マスクが大きすぎます'); } parts.push(value); }
    const a = new Uint8Array(await new Blob(parts).arrayBuffer()), m = [], q = [];
    let p = 0;
    for (let i = 0; i < n; i++) {
      const fm = [], fq = [];
      for (let k = 0; k < o.np; k++) {
        const g = a[p++];
        if (g === 255) { fm.push(null); fq.push(0); continue; }
        const x = a[p], y = a[p + 1], none = g & 16, w = none ? 0 : a[p + 2] + 1, h = none ? 0 : a[p + 3] + 1; p += 4;
        if (x + w > LOW || y + h > LOW || p + w * h > a.length) throw new Error('人物マスクの中身が壊れています');
        fm.push({ x, y, w, h, d: a.slice(p, p + w * h) }); fq.push(g & 3); p += w * h;
      }
      m.push(fm); q.push(fq);
    }
    if (p !== a.length) throw new Error('人物マスクの中身が壊れています');
    return { id: o.id, np: o.np, t: o.t.slice(), e: o.e.slice(), m, q };
  }

  // ---------------------------------------------------------------- 描く（WebGL2）
  /* 1. マスク（256×256）を、映像の色の境目に合わせながら大きくする（近くて色の似た所の値を、重めに平均する）
     2・3. ぼかす（横・縦）
     4. ぼかした値をどこで切るかで広げ・縮め、切り方のゆるさで境目のぼかしを作って、選んだ見え方で描く
     1〜3 は、長いほうの辺を 1280 までにして計算する（4K でも重さが変わらない）。絵そのものは、元の大きさのまま */
  const VS = `#version 300 es
  out vec2 uv; uniform float flip;
  void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); uv = p; gl_Position = vec4(p*2.-1.,0.,1.); if(flip>.5) uv.y = 1.-uv.y; }`;
  const HEAD = `#version 300 es
  precision highp float; in vec2 uv; out vec4 o;`;
  // rot：絵のデータの向き（動画の回転の情報）。マスクは、見たとおりの向きで作ってある
  const FS1 = `${HEAD}
  uniform sampler2D img, msk; uniform float fit; uniform int rot;
  float prob(vec2 p){ if(rot==90) p = vec2(1.-p.y,p.x); else if(rot==180) p = 1.-p; else if(rot==270) p = vec2(p.y,1.-p.x);
    return 1./(1.+exp(-(texture(msk,p).r*255.-128.5)/8.)); }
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
  // mode 0：色を重ねる／1：人物／2：背景／3：白黒。raw 0：抜いた所に下地を敷く／1：透明（色はそのまま）／2：透明（色に透明度を掛けておく）
  const FS3 = `${HEAD}
  uniform sampler2D img, a; uniform float cutv, gain, has; uniform int mode, back, raw; uniform vec2 size;
  vec3 bg(){ if(back==1) return vec3(0.,.69,.25); if(back==2) return vec3(0.); if(back==3) return vec3(1.);
    vec2 k = floor(uv*size/12.); return mix(vec3(.62),vec3(.8),mod(k.x+k.y,2.)); }
  void main(){
    vec4 p = texture(img, uv); vec3 c = p.rgb; float v = texture(a, uv).r;
    float al = has*clamp(.5+(v-cutv)*gain,0.,1.);
    if(mode==0){
      float fw = max(fwidth(al), 1e-4), e = has*(1.-smoothstep(.6,1.8,abs(al-.5)/fw))*step(.02,al)*step(al,.98);
      vec3 t = mix(c, vec3(.09,.82,.71), al*.42); o = vec4(mix(t, vec3(1.), e*.85), 1.); return; }
    if(mode==3){ o = vec4(vec3(al),1.); return; }
    float k = mode==1 ? al : 1.-al;
    o = raw==2 ? p*k : raw==1 ? vec4(c,k) : vec4(mix(bg(),c,k),1.);
  }`;
  // 標準正規分布（広げる・縮めるの切る位置を決める）
  const phi = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
  const Phi = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), y = 1 - phi(x) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return x < 0 ? 1 - y : y; };

  // 描く道具を作る。alpha：透明を残せるキャンバスにする（本体用）。WebGL2 が使えないときは null
  function renderer(canvas, alpha) {
    const gl = canvas.getContext('webgl2', { alpha: !!alpha, premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return null;
    const half = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const prog = (fs) => {
      const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
      return { p, u };
    };
    const P = { fit: prog(FS1), blur: prog(FS2), out: prog(FS3) }, tex = {}, fbo = {};
    gl.bindVertexArray(gl.createVertexArray());
    for (const k of ['img', 'msk', 'a', 'b', 'save']) {
      tex[k] = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex[k]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, k === 'img' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    const sizes = {};
    function target(k, w, h) {
      if (sizes[k] === `${w}x${h}`) return fbo[k];
      const hf = half && k !== 'save';
      gl.bindTexture(gl.TEXTURE_2D, tex[k]);
      gl.texImage2D(gl.TEXTURE_2D, 0, hf ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, hf ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      fbo[k] = fbo[k] || gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[k]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex[k], 0);
      sizes[k] = `${w}x${h}`;
      return fbo[k];
    }
    let shownImg = null;
    /* img：絵／ w・h：描く大きさ／ mask：256×256（なければ、マスクなしの絵）
       o：{ mode, back, raw, grow, soft, fit, rot, keep（同じ絵なら、送り直さない）, read（画面ではなく、画素を返す） } */
    function draw(img, w, h, mask, o) {
      const use = (p, fb, flip) => { gl.useProgram(p.p); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.uniform1f(p.u.flip, flip ? 1 : 0); };
      const bind = (p, n, t, unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(p.u[n], unit); };
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.activeTexture(gl.TEXTURE0);
      if (!o.keep || shownImg !== img) {
        gl.bindTexture(gl.TEXTURE_2D, tex.img); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!alpha);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        shownImg = o.keep ? img : null;
      }
      const grow = o.grow || 0, soft = Math.max(1, o.soft || 0), sg = Math.max(0.6, Math.abs(grow), soft * 0.85);
      if (mask) {
        const k = Math.min(1, WORK / Math.max(w, h)), ww = Math.max(1, Math.round(w * k)), wh = Math.max(1, Math.round(h * k));
        gl.bindTexture(gl.TEXTURE_2D, tex.msk); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, LOW, LOW, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
        const fa = target('a', ww, wh), fb = target('b', ww, wh);
        gl.viewport(0, 0, ww, wh);
        use(P.fit, fa); bind(P.fit, 'img', tex.img, 0); bind(P.fit, 'msk', tex.msk, 1); gl.uniform1f(P.fit.u.fit, o.fit === false ? 0 : 1); gl.uniform1i(P.fit.u.rot, (((o.rot || 0) % 360) + 360) % 360); gl.drawArrays(gl.TRIANGLES, 0, 3);
        for (const [from, to, dx, dy] of [['a', fb, 1 / ww, 0], ['b', fa, 0, 1 / wh]]) {
          use(P.blur, to); bind(P.blur, 'a', tex[from], 0); gl.uniform2f(P.blur.u.dir, dx, dy); gl.uniform1f(P.blur.u.sg, sg); gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }
      const p = P.out, dst = o.read ? target('save', w, h) : null;
      gl.viewport(0, 0, w, h);
      use(p, dst, !o.read);
      bind(p, 'img', tex.img, 0); bind(p, 'a', tex.a, 1);
      gl.uniform1f(p.u.cutv, Phi(-grow / sg)); gl.uniform1f(p.u.gain, 1 / ((phi(grow / sg) / sg) * soft)); gl.uniform1f(p.u.has, mask ? 1 : 0);
      gl.uniform1i(p.u.mode, o.mode || 0); gl.uniform1i(p.u.back, o.back || 0); gl.uniform1i(p.u.raw, o.raw || 0); gl.uniform2f(p.u.size, w, h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!o.read) return null;
      const d = new ImageData(w, h);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(d.data.buffer));
      return d;
    }
    return { canvas, gl, draw, max: gl.getParameter(gl.MAX_TEXTURE_SIZE) };
  }

  // ---------------------------------------------------------------- クリップの絵に適用する（プレビューと書き出しで共通）
  const active = (pm) => !!pm && (pm.mode === 'person' || pm.mode === 'bg') && store.has(pm.id);
  let R = null; // null：まだ作っていない／ false：WebGL2 が使えない
  const buf = new Uint8Array(LOW * LOW), held = new WeakMap(); // held：クリップの設定（pm）→ 止まっている間に使い回す絵
  /* 返り値：[描ける絵, 幅, 高さ]。マスクのないフレームは、元の絵のまま（次に呼ぶまで有効）
     s：その絵の、元の動画の中の時刻／ rot：絵のデータの向き（書き出しで、回転の情報がある動画を読むとき） */
  function apply(pm, img, w, h, s, rot) {
    if (!img || !w || !h || !active(pm)) return [img, w, h];
    const d = store.get(pm.id), i = find(d, s);
    if (i < 0) return [img, w, h];
    // 止まっている間（still）は、画面を描き直すたびに同じ計算をしない。動画の絵が遅れて届くことがあるので、はじめの 4 回と、そのあと 0.4 秒ごとには描き直す
    // PNG 連番・静止画の絵（ImageBitmap）は、中身が変わらないので、再生中・書き出し中も使い回す（静止画の間、毎フレーム計算しない）
    let q = null, sig = '';
    const fixed = typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap, need = fixed ? 2 : 4;
    if (api.still || fixed) {
      q = held.get(pm); if (!q) held.set(pm, q = { sig: '', img: null, n: 0, at: 0, cv: null });
      sig = [i, w, h, rot || 0, pm.id, pm.mode, pm.grow, pm.soft, pm.fit].join();
      if (q.sig !== sig || q.img !== img) Object.assign(q, { sig, img, n: 0 });
      else if (q.cv && q.n >= need && (fixed || performance.now() - q.at < 400)) return [q.cv, q.cv.width, q.cv.height];
    }
    fill(d.m[i], buf);
    const k = Math.min(1, MAXCV / Math.max(w, h)), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
    if (R && R.gl.isContextLost()) R = null; // 作り直す
    if (R === null) { try { R = renderer(document.createElement('canvas'), true) || false; } catch (e) { console.warn(e); R = false; } }
    if (R) { R.draw(Math.max(w, h) > R.max ? shrink(img, cw, ch) : img, cw, ch, buf, { mode: pm.mode === 'bg' ? 2 : 1, raw: 2, grow: pm.grow, soft: pm.soft, fit: pm.fit, rot });
      if (!q) return [R.canvas, cw, ch];
      q.n++; q.at = performance.now();
      if (q.n < need) return [R.canvas, cw, ch];
      if (!q.cv) q.cv = document.createElement('canvas');
      if (q.cv.width !== cw || q.cv.height !== ch) { q.cv.width = cw; q.cv.height = ch; }
      const g = q.cv.getContext('2d'); g.globalCompositeOperation = 'copy'; g.drawImage(R.canvas, 0, 0);
      return [q.cv, cw, ch];
    }
    return plain(pm, img, cw, ch, rot);
  }
  // GPU が一度に扱える大きさを超える絵（とても大きな静止画）：先に縮めておく
  let sc = null;
  function shrink(img, w, h) {
    sc = sc || document.createElement('canvas'); sc.width = w; sc.height = h;
    const g = sc.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, w, h);
    return sc;
  }
  // WebGL2 が使えないとき：マスクをそのまま引き伸ばして抜く（輪郭の調整は入らない）
  let pc = null, pmk = null;
  function plain(pm, img, w, h, rot) {
    pc = pc || document.createElement('canvas'); pmk = pmk || document.createElement('canvas');
    pmk.width = pmk.height = LOW; pc.width = w; pc.height = h;
    const im = new ImageData(LOW, LOW);
    for (let k = 0; k < buf.length; k++) im.data[k * 4 + 3] = clamp(Math.round((buf[k] - 112) * 8), 0, 255);
    pmk.getContext('2d').putImageData(im, 0, 0);
    const g = pc.getContext('2d'), side = (rot || 0) % 180;
    g.drawImage(img, 0, 0, w, h);
    g.globalCompositeOperation = pm.mode === 'bg' ? 'destination-out' : 'destination-in';
    g.translate(w / 2, h / 2); g.rotate((-(rot || 0) * Math.PI) / 180);
    const dw = side ? h : w, dh = side ? w : h;
    g.drawImage(pmk, -dw / 2, -dh / 2, dw, dh);
    return [pc, w, h];
  }

  const api = window.PersonMask = { still: false, LOW, pack, fill, store, get, put: (d) => { store.set(d.id, d); return d.id; }, build, find, encode, decode, renderer, active, apply };
})();
