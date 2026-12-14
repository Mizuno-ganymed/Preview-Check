/**
 * ビューに重ねる 2D のペイントレイヤー。
 *
 * 注釈（テキストの付箋）と同じく、3D 空間ではなく画面に貼る 2D として扱う。
 * 描画先も同じ 2D キャンバスで、**表示も録画も同じコードを通す**ので、
 * 画面で見えているとおりに MP4 へ焼き込まれる。
 *
 * ストロークは座標を 0〜1 の相対値で持つ（線の太さは高さに対する比）。
 * ビットマップではなく線の列で持っているので、解像度を変えても
 * 眠くならず、録画解像度を上げてもそのまま綺麗に出る。
 *
 * 毎フレーム全ストロークを引き直すと重いので、レイヤーごとに
 * キャッシュ用のキャンバスを持ち、**まだ焼いていないぶんだけ**足していく。
 */

let seq = 0;

const clamp01 = (v) => Math.min(Math.max(v, 0), 1);

/** 点が近すぎるとデータが太るだけなので、この距離（相対）以下は捨てる */
const MIN_STEP = 0.0008;

export class PaintLayers {
  constructor() {
    this.layers = [];
    this.active = null;
    this.stroke = null;        // 描いている途中のストローク
  }

  /* --------------------------------------------------------------- *
   * レイヤー
   * --------------------------------------------------------------- */
  add(name) {
    const layer = {
      id: `paint-${++seq}`,
      name: name || `レイヤー ${this.layers.length + 1}`,
      visible: true,           // 目のトグル（キーとは別の、手動の表示切り替え）
      opacity: 1,
      strokes: [],
      keys: [],                // [{ frame, visible }] フレーム昇順
      _cache: null,
      _done: 0,                // ここまでのストロークは焼き済み
      _partial: 0,             // strokes[_done] のうち焼いた点の数
    };
    this.layers.push(layer);
    this.active = layer;
    return layer;
  }

  remove(layer) {
    const i = this.layers.indexOf(layer);
    if (i < 0) return;
    if (this.stroke && this.stroke.layer === layer) this.stroke = null;
    this.layers.splice(i, 1);
    if (this.active === layer) this.active = this.layers[Math.min(i, this.layers.length - 1)] || null;
  }

  clear() {
    this.layers = [];
    this.active = null;
    this.stroke = null;
  }

  get empty() {
    return !this.layers.some((l) => l.strokes.length);
  }

  /* --------------------------------------------------------------- *
   * 表示キーフレーム（注釈の付箋と同じ決まり）
   *
   * キーが 1 つも無ければ常に表示。キーがある場合は「最後に通過した
   * キーの値」を使い、最初のキーより手前では非表示。
   * --------------------------------------------------------------- */
  visibleAt(layer, frame) {
    if (!layer.keys.length) return true;
    let state = false;
    for (const k of layer.keys) {
      if (k.frame > frame) break;
      state = k.visible;
    }
    return state;
  }

  setKey(layer, frame, visible) {
    const f = Math.round(frame);
    const at = layer.keys.find((k) => k.frame === f);
    if (at) at.visible = visible;
    else layer.keys.push({ frame: f, visible });
    layer.keys.sort((a, b) => a.frame - b.frame);
  }

  removeKey(layer, frame) {
    layer.keys = layer.keys.filter((k) => k.frame !== Math.round(frame));
  }

  /**
   * キーから「表示されている区間」を組み立てる。
   * @returns {null|Array<[number, number|null]>} null は常に表示。
   *   区間の終わりが null なら末尾まで開いたまま。
   */
  visibleRanges(layer) {
    if (!layer.keys.length) return null;
    const out = [];
    let open = null;
    for (const k of layer.keys) {
      if (k.visible) {
        if (open === null) open = k.frame;
      } else if (open !== null) {
        out.push([open, k.frame]);
        open = null;
      }
    }
    if (open !== null) out.push([open, null]);
    return out;
  }

  /* --------------------------------------------------------------- *
   * 描く
   * --------------------------------------------------------------- */
  /**
   * @param {{erase?: boolean, color?: string, size?: number}} opts
   *   size はキャンバス高さに対する比
   */
  beginStroke(opts = {}) {
    const layer = this.active;
    if (!layer) return null;
    const stroke = {
      erase: !!opts.erase,
      color: opts.color || '#ff3b30',
      size: opts.size || 0.006,
      points: [],
    };
    layer.strokes.push(stroke);
    this.stroke = { layer, stroke };
    return stroke;
  }

  addPoint(nx, ny) {
    if (!this.stroke) return;
    const pts = this.stroke.stroke.points;
    const x = clamp01(nx);
    const y = clamp01(ny);
    const last = pts[pts.length - 1];
    if (last && Math.hypot(last.x - x, last.y - y) < MIN_STEP) return;
    pts.push({ x, y });
  }

  endStroke() {
    if (!this.stroke) return;
    // 動かさずに離しただけなら点が 1 つ。ペンなら点として残すが、
    // 空のストロークはゴミなので捨てる。
    if (!this.stroke.stroke.points.length) this.stroke.layer.strokes.pop();
    this.stroke = null;
  }

  /** 直前のストロークを取り消す。戻り値は取り消せたかどうか */
  undo(layer = this.active) {
    if (!layer || !layer.strokes.length) return false;
    layer.strokes.pop();
    this.invalidate(layer);
    return true;
  }

  /** キャッシュを捨てて次の描画で焼き直させる */
  invalidate(layer) {
    layer._done = 0;
    layer._partial = 0;
    if (layer._cache) {
      const c = layer._cache;
      c.getContext('2d').clearRect(0, 0, c.width, c.height);
    }
  }

  /* --------------------------------------------------------------- *
   * 合成
   * --------------------------------------------------------------- */
  /** 表示すべきレイヤーを ctx に重ねる */
  render(ctx, frame) {
    if (!this.layers.length) return;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    if (!W || !H) return;

    for (const layer of this.layers) {
      if (!layer.visible || !this.visibleAt(layer, frame)) continue;
      this._sync(layer, W, H);
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer._cache, 0, 0);
      ctx.restore();
    }
  }

  /** キャッシュを今のサイズに合わせ、まだ焼いていないぶんを足す */
  _sync(layer, W, H) {
    if (!layer._cache) layer._cache = document.createElement('canvas');
    const cache = layer._cache;
    if (cache.width !== W || cache.height !== H) {
      // サイズを変えると中身は消えるので、全部焼き直す
      cache.width = W;
      cache.height = H;
      layer._done = 0;
      layer._partial = 0;
    }

    const ctx = cache.getContext('2d');
    for (let i = layer._done; i < layer.strokes.length; i++) {
      this._drawStroke(ctx, layer.strokes[i], i === layer._done ? layer._partial : 0);
    }
    // 最後のストロークはまだ伸びるかもしれないので「焼き済み」にしない
    layer._done = Math.max(0, layer.strokes.length - 1);
    layer._partial = layer.strokes.length
      ? layer.strokes[layer.strokes.length - 1].points.length
      : 0;
  }

  /**
   * ストロークの from 番目の点から先を引く。
   * 丸い端・丸い継ぎ目で引いているので、途中から継ぎ足しても
   * 一度に引いたときと同じ見た目になる。
   */
  _drawStroke(ctx, stroke, from) {
    const pts = stroke.points;
    if (!pts.length) return;

    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const lw = Math.max(1, stroke.size * H);

    ctx.save();
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = stroke.erase ? '#000' : stroke.color;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pts.length === 1) {
      // 点で置いただけ
      if (from === 0) {
        ctx.beginPath();
        ctx.arc(pts[0].x * W, pts[0].y * H, lw / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      const start = Math.max(0, from - 1);
      ctx.beginPath();
      ctx.moveTo(pts[start].x * W, pts[start].y * H);
      for (let i = start + 1; i < pts.length; i++) ctx.lineTo(pts[i].x * W, pts[i].y * H);
      ctx.stroke();
    }

    ctx.restore();
  }

  /* --------------------------------------------------------------- *
   * 保存 / 読み込み
   * --------------------------------------------------------------- */
  serialize() {
    const r = (v) => Math.round(v * 10000) / 10000;
    return this.layers.map((l) => ({
      name: l.name,
      visible: l.visible,
      opacity: l.opacity,
      keys: l.keys.map((k) => ({ frame: k.frame, visible: k.visible })),
      strokes: l.strokes.map((s) => ({
        erase: s.erase,
        color: s.color,
        size: r(s.size),
        // 点は [x, y, x, y, ...] に畳んでファイルを小さくする
        pts: s.points.flatMap((p) => [r(p.x), r(p.y)]),
      })),
    }));
  }

  /** 読み込んだ内容で置き換える。戻り値は復元したレイヤー数 */
  load(list) {
    this.clear();
    if (!Array.isArray(list)) return 0;
    for (const l of list) {
      const layer = this.add(String(l.name || ''));
      layer.visible = l.visible !== false;
      layer.opacity = Number.isFinite(l.opacity) ? l.opacity : 1;
      layer.keys = Array.isArray(l.keys)
        ? l.keys
          .map((k) => ({ frame: Math.round(Number(k.frame) || 0), visible: !!k.visible }))
          .sort((a, b) => a.frame - b.frame)
        : [];
      layer.strokes = Array.isArray(l.strokes)
        ? l.strokes.map((s) => {
          const flat = Array.isArray(s.pts) ? s.pts : [];
          const points = [];
          for (let i = 0; i + 1 < flat.length; i += 2) {
            points.push({ x: clamp01(Number(flat[i]) || 0), y: clamp01(Number(flat[i + 1]) || 0) });
          }
          return {
            erase: !!s.erase,
            color: String(s.color || '#ff3b30'),
            size: Number(s.size) || 0.006,
            points,
          };
        })
        : [];
      this.invalidate(layer);
    }
    this.active = this.layers[0] || null;
    return this.layers.length;
  }
}
