/*
 * プロジェクトの素材を、動画にせず、中身のまま映す（1211t から）
 *
 * window.Comp = { CompVideo, wav, stats }
 *   CompVideo … video 要素の代わり（image-sequence.js の SeqVideo と同じ使い方：currentTime・play()・pause()・seeked・image()）。
 *     中のタイムラインの、いま映っているクリップの動画を、トラックごとに動かして、1 枚のキャンバスに重ねる。何もない所は透明。
 *     中の動画は、いつも消音。音は、中の音を全部混ぜた 1 本（seq.audioFile）を、<audio> で鳴らす
 *   中身（def）は app.js の compOpen が作る：
 *     { W, H, fps, frames, fit, bg, tracks: [{ pieces, opacity }]（下から順）, hasAudio, tfAt, opAt, drawOver, pmOn, shownTime, setTime, prime }
 *   書き出しは、これを使わない（webcodecs-export.js の StackSource が、1 フレームずつ作る）
 */
(() => {
  'use strict';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  /*
   * 中の動画（video 要素）は、必要になったときに作り、多くなったら、しばらく使っていないものから手放す
   *   （ブラウザが同時に持てる動画の数には限りがある。同じプロジェクトを何か所にも置くと、置いた数 × 重なりの数だけ要るため）
   */
  const POOL_MAX = IOS ? 6 : 28;
  const pool = new Set(); // { el, lane, clip, owner, at }
  const inUse = (r) => !r.owner.paused && r.lane.cur && r.lane.cur.el === r.el;
  function dropEl(r) {
    pool.delete(r);
    r.lane.els.delete(r.clip);
    r.el._dead = true;
    try { r.el.pause(); r.el.removeAttribute('src'); r.el.load(); } catch (e) { /* 手放せなくても続ける */ }
  }
  function trimPool() {
    if (pool.size <= POOL_MAX) return;
    const old = [...pool].filter((r) => !inUse(r)).sort((a, b) => a.at - b.at);
    while (pool.size > POOL_MAX && old.length) dropEl(old.shift());
  }
  // type が来るか、ms 経つまで待つ
  const once = (el, type, ms) => new Promise((res) => {
    const done = () => { clearTimeout(to); el.removeEventListener(type, done); el.removeEventListener('error', done); res(); };
    const to = setTimeout(done, ms);
    el.addEventListener(type, done);
    el.addEventListener('error', done);
  });

  class CompVideo extends EventTarget {
    constructor(seq) {
      super();
      this.isSeq = true; // 描く側・時刻を合わせる側は、連番と同じ扱い
      this.isComp = true;
      this.seq = seq;
      const d = this.def = seq.comp;
      this.duration = d.frames / d.fps;
      this.paused = true;
      this.ended = false;
      this.seeking = false;
      this.readyState = 0;
      this.videoWidth = 0;
      this.videoHeight = 0;
      this._muted = false;
      this._vol = 1;
      this._t = 0;
      this._rate = 1;
      this._tok = 0;
      this._timer = 0;
      this._hold = 0;    // 再生を始めたとき：中の動画が動き出すまで、時刻を進めない（待ち始めた時刻）
      this._shownN = -1; // いま持っている絵が、何フレーム目か（0 から）
      this._drawnAt = 0;
      this.canvas = document.createElement('canvas');
      this.canvas.width = d.W; this.canvas.height = d.H;
      this.cx = this.canvas.getContext('2d');
      this.tmp = document.createElement('canvas');
      this.lanes = d.tracks.map((tr) => {
        const first = new Map();
        for (const p of tr.pieces) if (!first.has(p.clip)) first.set(p.clip, p.outStart);
        return { tr, first, els: new Map(), cur: null, snap: null, snapOf: null };
      });
      this.au = null; this.auWait = false; this.out = null;
      setTimeout(() => {
        this.videoWidth = d.W; this.videoHeight = d.H;
        this.readyState = 1;
        this._emit('loadedmetadata');
        if (!this.seeking && this._shownN < 0) this.currentTime = this._t;
        this.addEventListener('seeked', () => { this._emit('loadeddata'); this._emit('canplay'); }, { once: true });
      }, 0);
    }
    _emit(type) { this.dispatchEvent(new Event(type)); }
    // ---- 時刻（連番と同じく、時計で進める。中の動画と音を、これに合わせる）
    _base() { this._wall = performance.now(); this._t0 = this._t; }
    _advance() {
      if (this.paused || this._hold || this.seeking) return;
      const t = this._t0 + ((performance.now() - this._wall) / 1000) * this._rate;
      if (t >= this.duration) { this._t = this.duration; this._finish(); } else this._t = t;
    }
    _finish() {
      if (this.paused) return;
      this._halt();
      this.ended = true;
      setTimeout(() => { this._emit('pause'); this._emit('ended'); }, 0);
    }
    _halt() {
      this.paused = true;
      this._hold = 0;
      clearInterval(this._timer);
      for (const l of this.lanes) for (const el of l.els.values()) if (!el.paused) el.pause();
      if (this.au && !this.au.paused) this.au.pause();
    }
    get currentTime() { this._advance(); return this._t; }
    set currentTime(t) {
      this._t = clamp(Number(t) || 0, 0, this.duration);
      this.ended = false;
      const tok = ++this._tok, n = this._n(this._t), it = this._ft(n);
      this.seeking = true;
      if (this.au && !this.au.paused) this.au.pause();
      Promise.all(this.lanes.map((l) => this._place(l, it))).then(() => {
        if (tok !== this._tok) return;
        this._compose(n, true);
        this.seeking = false;
        this.readyState = 4;
        if (!this.paused) this._hold = performance.now();
        this._emit('seeked');
      });
    }
    get playbackRate() { return this._rate; }
    set playbackRate(r) {
      this._advance();
      this._rate = Number(r) || 1;
      if (!this.paused) this._base();
    }
    get muted() { return this._muted; }
    set muted(v) { this._muted = !!v; if (this.au) this.au.muted = this._muted; }
    get volume() { return this._vol; }
    set volume(v) { this._vol = clamp(Number(v) || 0, 0, 1); if (this.au && !this.out) this.au.volume = this._vol; }
    play() {
      if (!this.paused) return Promise.resolve();
      if (this._t >= this.duration - 1e-6) this._t = 0;
      this.paused = false;
      this.ended = false;
      this._hold = performance.now();
      if (!this.seeking && this.lanes.some((l) => l.cur && l.cur.el && l.cur.el._dead)) this.currentTime = this._t; // 手放した動画がある：作り直してから
      clearInterval(this._timer);
      this._timer = setInterval(() => this._tick(), 1000 / 60);
      this._tick();
      this._emit('play');
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this._advance();
      if (this.paused) return;
      this._halt();
      this._emit('pause');
    }
    // ---- 中のタイムライン
    _n(t) { return clamp(Math.floor(t * this.def.fps + 1e-3), 0, this.def.frames - 1); } // 何フレーム目か
    _ft(n) { return n / this.def.fps + 1e-7; }
    _at(l, t) {
      const ps = l.tr.pieces;
      for (let i = 0; i < ps.length; i++) if (t < ps[i].outStart + ps[i].outDur) return i;
      return -1;
    }
    _src(p, t) { return window.ClipJoinerOffline.pieceSrc(p, t, this.def.fps); }
    _el(l, clip) {
      let el = l.els.get(clip);
      if (el) { if (el._rec) el._rec.at = performance.now(); return el; }
      if (clip.seq) { el = clip.seq.makeVideo ? clip.seq.makeVideo() : new window.ImageSequence.SeqVideo(clip.seq); el.muted = true; }
      else {
        el = document.createElement('video');
        el.muted = true;
        el.playsInline = true;
        el.preload = 'auto';
        el.src = clip.url;
        for (const k of ['preservesPitch', 'webkitPreservesPitch']) if (k in el) el[k] = false; // 消音なので、音程を保つ処理は要らない
        el._rec = { el, lane: l, clip, owner: this, at: performance.now() };
        pool.add(el._rec);
        if (this.def.prime) el.addEventListener('loadedmetadata', () => this.def.prime(el), { once: true });
      }
      el._want = null;
      l.els.set(clip, el);
      trimPool();
      return el;
    }
    // el を、src 秒の絵にする（届くまで待つ）
    async _arrive(el, src) {
      if (el._want === src && !el.seeking && el.readyState >= 2 && el.paused) return;
      if (!el.paused) el.pause();
      const again = el._want === src && el.seeking;
      el._want = src;
      if (!el.isSeq && el.readyState < 1) { await once(el, 'loadedmetadata', 8000); if (el._want !== src || el.readyState < 1) return; }
      if (!again) { if (el.isSeq) el.currentTime = src; else this.def.setTime(el, src); }
      await once(el, 'seeked', 5000);
    }
    _place(l, t) {
      const i = this._at(l, t), was = l.cur;
      if (i < 0 || l.tr.pieces[i].clip.gap) {
        if (was && was.el && !was.el.paused) was.el.pause();
        l.cur = i < 0 ? null : { i, p: l.tr.pieces[i], clip: l.tr.pieces[i].clip, el: null };
        return null;
      }
      const p = l.tr.pieces[i], el = this._el(l, p.clip);
      if (was && was.el && was.el !== el && !was.el.paused) was.el.pause();
      l.cur = { i, p, clip: p.clip, el };
      return this._arrive(el, this._src(p, t));
    }
    _tick() {
      if (this.paused || this.seeking) return;
      const now = performance.now();
      if (this._hold) {
        // 中の動画が、どれも動き出したら進める（長くても 0.6 秒）
        const wait = this.lanes.some((l) => { const c = l.cur; return c && c.el && this._native(c.p) && !c.el.isSeq && (c.el.paused || c.el.currentTime === c.el._from || c.el.readyState < 3); });
        if (!wait || now - this._hold > 600) { this._hold = 0; this._base(); }
      }
      this._advance();
      if (this.paused) return;
      for (const l of this.lanes) this._sync(l, now);
      this._audio(now);
    }
    _native(p) { return p.type === 'play' && !p.rev && p.speed * this._rate >= 0.0625 - 1e-9; } // 動画の速さの下限より遅いとき（引き伸ばしたクリップのスロー再生）は、1 枚ずつ映す
    _sync(l, now) {
      const t = this._t + 1e-7, ps = l.tr.pieces, i = this._at(l, t);
      if (i < 0) { this._place(l, t); return; }
      const p = ps[i];
      if (!l.cur || l.cur.i !== i) {
        const was = l.cur, el = p.clip.gap ? null : this._el(l, p.clip);
        if (was && was.el && was.el !== el && !was.el.paused) was.el.pause();
        l.cur = { i, p, clip: p.clip, el };
      }
      // 次のクリップを、先に用意しておく
      const nx = ps.find((q, j) => j > i && q.clip !== p.clip);
      if (nx && !nx.clip.gap && nx.outStart - t < 1.5 * this._rate) {
        const e = this._el(l, nx.clip), s = this._src(nx, nx.outStart + 1e-7);
        if (e !== l.cur.el && e._want !== s) this._arrive(e, s);
      }
      const el = l.cur.el;
      if (!el) return;
      const src = this._src(p, t);
      if (!this._native(p)) { // 静止・逆再生：1 枚ずつ
        if (!el.paused) el.pause();
        const s = this._src(p, this._ft(this._n(t)));
        if (el._want !== s && !el.seeking) this._arrive(el, s);
        return;
      }
      if (!el.isSeq && el.readyState < 1) return;
      const rate = clamp(p.speed * this._rate, 0.0625, 16);
      if (el.paused) {
        if (el.seeking && now - (el._fix || 0) < 1500 && el._want != null) return; // 用意している途中
        el._want = null;
        if (Math.abs(el.currentTime - src) > 0.06) { this._snap(l); el._fix = now; this.def.setTime(el, src + (this._hold ? 0 : 0.08 * rate)); }
        el._from = el.currentTime;
        el.playbackRate = rate;
        const r = el.play();
        if (r && r.catch) r.catch(() => {});
        return;
      }
      if (el.seeking) return;
      const raw = src - el.currentTime;
      if (this._hold) return;
      if (Math.abs(raw) > Math.max(0.3, rate * 0.25) && now - (el._fix || 0) > 1200) { // 大きくずれた
        this._snap(l);
        el._fix = now;
        this.def.setTime(el, src + 0.12 * rate);
        return;
      }
      const want = rate * (Math.abs(raw) < 0.02 * rate ? 1 : 1 + clamp((raw / rate) * 0.6, -0.12, 0.12));
      if (Math.abs(el.playbackRate - want) > 0.004 * rate) el.playbackRate = want;
    }
    // ---- 音：中の音を混ぜた 1 本を、時計に合わせて鳴らす
    _audio(now) {
      if (!this.def.hasAudio || this._muted || !this._vol) { if (this.au && !this.au.paused) this.au.pause(); return; }
      const a = this.au;
      if (!a) {
        if (this.auWait) return;
        this.auWait = true;
        this.seq.audioFile().then((f) => {
          this.auWait = false;
          if (!f || this.au) return;
          const e = this.au = document.createElement('audio');
          e.preload = 'auto';
          e.muted = this._muted;
          e.src = this.def.audioUrl || (this.def.audioUrl = URL.createObjectURL(f));
          this._connect();
          if (!this.out) e.volume = this._vol;
        }).catch((e) => console.warn(e));
        return;
      }
      if (this._hold || a.readyState < 1 || a.seeking) return;
      const t = this._t;
      if (t > a.duration - 0.03) return;
      const d = t - a.currentTime;
      if (a.paused) {
        if (Math.abs(d) > 0.02) a.currentTime = t;
        a.playbackRate = clamp(this._rate, 0.0625, 16);
        const p = a.play();
        if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError') this.muted = true; });
        return;
      }
      if (Math.abs(d) > 0.3 && now - (a._fix || 0) > 1200) { a._fix = now; a.currentTime = t + 0.05; return; }
      const want = this._rate * (Math.abs(d) < 0.03 ? 1 : 1 + clamp(d * 0.5, -0.06, 0.06));
      if (Math.abs(a.playbackRate - want) > 0.004 * this._rate) a.playbackRate = clamp(want, 0.0625, 16);
    }
    // 音の行き先（プレビューの音量・録画）。app.js の attachAudio が渡す
    setOut(ctx, gain) { this.out = { ctx, gain }; this._connect(); }
    _connect() {
      if (!this.au || !this.out || this.au._node) return;
      try { this.au._node = this.out.ctx.createMediaElementSource(this.au); this.au._node.connect(this.out.gain); this.au.volume = 1; } catch (e) { console.warn(e); }
    }
    // ---- 絵
    _img(c) {
      const e = c.el;
      if (e.isSeq) { const b = e.image(); return b ? [b, c.clip.width || b.width, c.clip.height || b.height] : null; }
      return e.readyState >= 2 && !e.seeking && e.videoWidth ? [e, e.videoWidth, e.videoHeight] : null;
    }
    _layer(g, c, f, tf) {
      const O = window.ClipJoinerOverlay, d = this.def;
      const [k, w, h] = O.keyedImage(c.clip, f[0], f[1], f[2], d.pmOn(c.clip) ? d.shownTime(c.el) : null);
      O.drawLayer(g, d.W, d.H, k, w, h, 0, d.fit, !!c.clip.flipH, !!c.clip.flipV, tf);
    }
    // 再生中に位置を直す間は、直前の絵を重ねる（そのトラックだけ消える・全体が止まるのを防ぐ）
    _snap(l) {
      const c = l.cur, f = c && c.el && !c.el._dead ? this._img(c) : null;
      if (!f) return;
      if (!l.snap) { l.snap = document.createElement('canvas'); l.snap.width = this.def.W; l.snap.height = this.def.H; }
      const g = l.snap.getContext('2d');
      g.clearRect(0, 0, this.def.W, this.def.H);
      const tf = this.def.tfAt(c.clip, this._t - l.first.get(c.clip));
      this._layer(g, c, f, tf);
      l.snapOf = c.clip;
      l.snapMask = window.ClipJoinerOverlay.clipMask(c.clip, tf, this.def.W, this.def.H);
    }
    _compose(n, force) {
      const d = this.def, t = this._ft(n), g = this.cx, O = window.ClipJoinerOverlay, layers = [];
      for (const l of this.lanes) {
        const c = l.cur;
        if (!c || !c.el) continue;
        const f = this._img(c);
        if (f) layers.push([l, c, f]);
        else if (l.snapOf === c.clip && !force) layers.push([l, c, null]);
        else if (!force) return; // 届くまで、前の絵のまま
      }
      if (d.bg) { g.fillStyle = d.bg; g.fillRect(0, 0, d.W, d.H); } else g.clearRect(0, 0, d.W, d.H);
      for (const [l, c, f] of layers) {
        const ct = t - l.first.get(c.clip), tf = d.tfAt(c.clip, ct);
        O.compositeLayer(g, this.tmp, d.W, d.H, (gg) => { if (f) this._layer(gg, c, f, tf); else gg.drawImage(l.snap, 0, 0); }, l.tr.opacity * d.opAt(c.clip, ct), f ? O.clipMask(c.clip, tf, d.W, d.H) : l.snapMask);
      }
      if (d.drawOver) d.drawOver(g, t, d.W, d.H);
      this._shownN = n;
      this._drawnAt = performance.now();
    }
    image() {
      if (!this.paused && !this.seeking && performance.now() - this._drawnAt > 4) this._compose(this._n(this._t), false);
      return this._shownN < 0 ? null : this.canvas;
    }
    shownTime() { return Math.max(0, this._shownN) / this.def.fps; }
    // もう使わない：中の動画と音を手放す（また使うときは、作り直す）
    release() {
      if (!this.paused) this._halt();
      for (const r of [...pool]) if (r.owner === this) dropEl(r);
      for (const l of this.lanes) for (const el of l.els.values()) if (el.isComp) el.release();
    }
  }

  // 音（Float32 の 2 本）を、WAV のファイルにする
  function wav([L, R], sr, name) {
    const n = L.length, b = new DataView(new ArrayBuffer(44 + n * 4)), str = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); b.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 2, true);
    b.setUint32(24, sr, true); b.setUint32(28, sr * 4, true); b.setUint16(32, 4, true); b.setUint16(34, 16, true); str(36, 'data'); b.setUint32(40, n * 4, true);
    const o = new Int16Array(b.buffer, 44);
    for (let i = 0; i < n; i++) { o[i * 2] = Math.round(clamp(L[i], -1, 1) * 32767); o[i * 2 + 1] = Math.round(clamp(R[i], -1, 1) * 32767); }
    return new File([b.buffer], name || 'mix.wav', { type: 'audio/wav' });
  }

  window.Comp = { CompVideo, wav, stats: () => ({ videos: pool.size, max: POOL_MAX }) };
})();
