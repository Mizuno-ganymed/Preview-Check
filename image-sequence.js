/* PNG 連番（アルファチャンネル付きも可）を、動画のクリップと同じように扱う
 *
 *  ・ファイル名の末尾の数字で連番をまとめる（例：cut01_0001.png 〜 cut01_0240.png → 1本）
 *  ・フレームの速さ（fps）は読み込むときに決める。n 枚目は n/fps 秒から (n+1)/fps 秒まで表示する
 *  ・全部を一度に読み込むとメモリが足りないので、必要なフレームだけをデコードし、最近使ったフレームだけを残す
 *  ・SeqVideo は、このツールが video 要素で使っている部分（currentTime・play・pause・playbackRate・
 *    seeking・readyState・seeked イベントなど）だけをまねた再生役。絵は image() で取り出す
 *
 * window.ImageSequence = { groupSequences, SeqVideo, decodeFrame, forget, frameIndex }
 */
(function () {
  'use strict';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  let seqId = 1;

  // ------------------------------------------------------------------
  // 連番にまとめる
  // ------------------------------------------------------------------
  const isPng = (f) => /\.png$/i.test(f.name) || f.type === 'image/png';
  /*
   * files（File の配列）のうち PNG を連番ごとにまとめる。
   *   返り値: { sequences: [{ id, name, files, first, last, missing, size }], others: [PNG 以外の File] }
   *   name    : 表示名（数字の部分を # にしたもの。例 cut01_####.png）
   *   missing : 番号の抜けの数（抜けていても、あるフレームを順につなぐ）
   */
  function groupSequences(files) {
    const groups = new Map();
    const others = [];
    for (const f of files) {
      if (!isPng(f)) { others.push(f); continue; }
      const dir = (f.webkitRelativePath || '').replace(/[^/]*$/, '');
      const m = /^(.*?)(\d+)\.png$/i.exec(f.name);
      const prefix = m ? m[1] : f.name.replace(/\.png$/i, '');
      const key = dir + '\u0000' + prefix + '\u0000' + (m ? 'n' : f.name);
      if (!groups.has(key)) groups.set(key, { prefix, digits: m ? m[2].length : 0, items: [] });
      groups.get(key).items.push({ file: f, num: m ? parseInt(m[2], 10) : 0 });
    }
    const sequences = [];
    for (const g of groups.values()) {
      g.items.sort((a, b) => a.num - b.num || a.file.name.localeCompare(b.file.name, undefined, { numeric: true }));
      const first = g.items[0].num, last = g.items[g.items.length - 1].num;
      const name = g.digits ? `${g.prefix}${'#'.repeat(g.digits)}.png` : g.items[0].file.name;
      sequences.push({
        id: seqId++,
        name,
        files: g.items.map((x) => x.file),
        nums: g.digits ? g.items.map((x) => x.num) : null, // ファイル名の番号（フレーム番号の表示用）
        digits: g.digits,
        first, last,
        missing: g.digits ? Math.max(0, last - first + 1 - g.items.length) : 0,
        size: g.items.reduce((s, x) => s + x.file.size, 0),
      });
    }
    sequences.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { sequences, others };
  }

  // 画像の配列から連番を作る（静止画・空白のクリップ用）
  function makeSequence(files, name, fps) {
    return { id: seqId++, name, files, first: 0, last: files.length - 1, missing: 0, size: files.reduce((s, f) => s + f.size, 0), fps };
  }
  const frameIndex = (seq, t) => clamp(Math.floor(t * seq.fps + 1e-6), 0, seq.files.length - 1);

  // ------------------------------------------------------------------
  // デコード（最近使ったフレームだけ残す）
  // ------------------------------------------------------------------
  const CACHE_LIMIT = 40;   // フル HD で約 330MB
  const cache = new Map();  // `${seq.id}:${i}` → ImageBitmap（Map の順番 = 古い順）
  const pending = new Map();
  function cached(seq, i) {
    const k = seq.id + ':' + i;
    const b = cache.get(k);
    if (b) { cache.delete(k); cache.set(k, b); }
    return b || null;
  }
  function decodeFrame(seq, i) {
    const k = seq.id + ':' + i;
    const hit = cached(seq, i);
    if (hit) return Promise.resolve(hit);
    if (pending.has(k)) return pending.get(k);
    // アルファはそのまま（キャンバスに描くと下が透けて見える）。seq.decode：1 つのファイルに入っている絵（quicktime.js）
    const p = (seq.decode ? seq.decode(i) : createImageBitmap(seq.files[i])).then((b) => {
      if (pending.get(k) !== p) return b; // 頼んだあとで、読み直しになった（forget）
      pending.delete(k);
      cache.set(k, b);
      while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value); // 使用中の絵があるかもしれないので close はしない
      return b;
    }, (e) => { if (pending.get(k) === p) pending.delete(k); throw e; });
    pending.set(k, p);
    return p;
  }
  // 読んである絵を捨てる（アルファの読み方を変えたとき）
  function forget(seq) {
    for (const m of [cache, pending]) for (const k of [...m.keys()]) if (k.startsWith(seq.id + ':')) m.delete(k);
  }

  // ------------------------------------------------------------------
  // 再生役（video 要素の代わり）
  // ------------------------------------------------------------------
  class SeqVideo extends EventTarget {
    constructor(seq) {
      super();
      this.isSeq = true;
      this.seq = seq;
      this.n = seq.files.length;
      this.duration = this.n / seq.fps;
      this.paused = true;
      this.ended = false;
      this.seeking = false;
      this.readyState = 0;
      this.videoWidth = 0;
      this.videoHeight = 0;
      this.muted = true;
      this.volume = 1;
      this._t = 0;
      this._rate = 1;
      this._tok = 0;
      this._timer = 0;
      this.shownIdx = 0; // shown が何枚目か（人物マスクは、映っている絵と同じ枚のものを重ねる）
      this.shown = null; // いま表示している絵（まだ届いていないフレームのときは、直前の絵のまま）
      decodeFrame(seq, 0).then((b) => {
        this.videoWidth = b.width;
        this.videoHeight = b.height;
        this.shown = b;
        this.readyState = 4;
        this._emit('loadedmetadata');
        this._emit('loadeddata');
        this._emit('canplay');
      }, () => this._emit('error'));
    }
    _emit(type) { this.dispatchEvent(new Event(type)); }
    _base() { this._wall = performance.now(); this._t0 = this._t; }
    _advance() {
      if (this.paused) return;
      const t = this._t0 + ((performance.now() - this._wall) / 1000) * this._rate;
      if (t >= this.duration) { this._t = this.duration; this._finish(); } else this._t = t;
    }
    _finish() {
      if (this.paused) return;
      this.paused = true;
      this.ended = true;
      clearInterval(this._timer);
      setTimeout(() => { this._emit('pause'); this._emit('ended'); }, 0);
    }
    get currentTime() { this._advance(); return this._t; }
    set currentTime(t) {
      this._t = clamp(Number(t) || 0, 0, this.duration);
      this.ended = false;
      if (!this.paused) this._base();
      const i = frameIndex(this.seq, this._t);
      const tok = ++this._tok;
      this.seeking = true;
      // 届いたら seeked（すでに読んであるフレームでも、後で知らせる）
      decodeFrame(this.seq, i).then((b) => {
        if (tok !== this._tok) return;
        this.shown = b; this.shownIdx = i;
        this.seeking = false;
        this.readyState = 4;
        this._emit('seeked');
      }, () => {
        if (tok !== this._tok) return;
        this.seeking = false;
        this._emit('seeked');
      });
    }
    get playbackRate() { return this._rate; }
    set playbackRate(r) {
      this._advance();
      this._rate = Number(r) || 1;
      if (!this.paused) this._base();
    }
    play() {
      if (!this.paused) return Promise.resolve();
      if (this._t >= this.duration - 1e-6) this._t = 0;
      this.paused = false;
      this.ended = false;
      this._base();
      clearInterval(this._timer);
      this._timer = setInterval(() => this._tick(), 1000 / 120);
      this._emit('play');
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this._advance();
      this.paused = true;
      clearInterval(this._timer);
      this._emit('pause');
    }
    // 再生中：いまのフレームを出し、少し先まで読んでおく
    _tick() {
      if (this.paused) return;
      this._advance();
      const i = frameIndex(this.seq, this._t);
      const b = cached(this.seq, i);
      if (b) { this.shown = b; this.shownIdx = i; this.readyState = 4; }
      else { this.readyState = 2; decodeFrame(this.seq, i).catch(() => {}); }
      const ahead = Math.ceil(Math.max(1, Math.abs(this._rate)) * 10);
      for (let k = 1; k <= ahead && pending.size < (this.seq.ahead || 4); k++) {
        const j = i + k;
        if (j >= this.n) break;
        if (!cache.has(this.seq.id + ':' + j)) decodeFrame(this.seq, j).catch(() => {});
      }
    }
    image() { return this.shown; }
    shownTime() { return this.shownIdx / this.seq.fps; }
  }

  window.ImageSequence = { groupSequences, makeSequence, SeqVideo, decodeFrame, forget, frameIndex, isPng };
})();
