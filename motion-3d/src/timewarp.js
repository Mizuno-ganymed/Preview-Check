/**
 * タイムワープ（モーション全体の速さを 1 本のカーブで変える）。
 *
 * 持っているのは「再生時刻 → 元のモーションの時刻」の写像。
 * カーブの傾きがそのまま速さで、45°（傾き 1）が等倍、
 * 急なら速く、なだらかなら遅くなる。遅くした分だけ全体は長くなる。
 *
 * キーは秒で持つ（フレームではない）ので、FPS を変えても形は変わらない。
 * 画面には frame = 秒 × FPS で表示する。
 *
 * 補間は Fritsch–Carlson の単調キュービック。ふつうのスプラインだと
 * キーの間で行き過ぎて傾きが負になり、**モーションが巻き戻って見える**。
 * この方式なら、キーが前進しているかぎり行き過ぎない。
 */

/** 少なくともこれだけは間隔を空ける（秒）。キーが重なると傾きが無限大になる */
const MIN_GAP = 1 / 240;

export class TimeWarp {
  constructor() {
    this.enabled = false;
    this.keys = [{ x: 0, y: 0 }, { x: 1, y: 1 }];   // x: 再生時刻, y: 元の時刻（秒）
    this.srcDuration = 1;
    this._m = [];
    this._rebuild();
  }

  /** クリップに合わせて直線（等倍）に戻す */
  reset(srcDuration) {
    const d = Math.max(srcDuration, MIN_GAP);
    this.srcDuration = d;
    this.keys = [{ x: 0, y: 0 }, { x: d, y: d }];
    this._rebuild();
  }

  /** 再生したときの長さ（秒） */
  get outDuration() {
    return this.keys[this.keys.length - 1].x;
  }

  get identity() {
    return this.keys.length === 2
      && this.keys[0].x === 0 && this.keys[0].y === 0
      && Math.abs(this.keys[1].x - this.keys[1].y) < 1e-9;
  }

  /* --------------------------------------------------------------- *
   * 補間（単調キュービック）
   * --------------------------------------------------------------- */
  _rebuild() {
    const k = this.keys;
    const n = k.length;
    const d = [];
    for (let i = 0; i < n - 1; i++) {
      d.push((k[i + 1].y - k[i].y) / Math.max(k[i + 1].x - k[i].x, 1e-9));
    }
    const m = new Array(n);
    m[0] = d[0] ?? 1;
    m[n - 1] = d[n - 2] ?? 1;
    for (let i = 1; i < n - 1; i++) {
      m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    }
    // 行き過ぎ（傾きが負に振れる）のを防ぐ Fritsch–Carlson の補正
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        m[i] = t * a * d[i];
        m[i + 1] = t * b * d[i];
      }
    }
    this._m = m;
  }

  _segment(x) {
    const k = this.keys;
    if (x <= k[0].x) return -1;
    if (x >= k[k.length - 1].x) return k.length - 1;
    let lo = 0;
    let hi = k.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (k[mid].x <= x) lo = mid; else hi = mid;
    }
    return lo;
  }

  /** 再生時刻 → 元の時刻（秒） */
  toSource(x) {
    const k = this.keys;
    const i = this._segment(x);
    if (i < 0) return k[0].y;
    if (i >= k.length - 1) return k[k.length - 1].y;

    const h = k[i + 1].x - k[i].x;
    const t = (x - k[i].x) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * k[i].y
      + (t3 - 2 * t2 + t) * h * this._m[i]
      + (-2 * t3 + 3 * t2) * k[i + 1].y
      + (t3 - t2) * h * this._m[i + 1];
  }

  /** その時刻の速さ（カーブの傾き。1 が等倍） */
  speedAt(x) {
    const k = this.keys;
    const i = this._segment(x);
    if (i < 0) return this._m[0];
    if (i >= k.length - 1) return this._m[k.length - 1];
    const h = k[i + 1].x - k[i].x;
    const t = (x - k[i].x) / h;
    const t2 = t * t;
    return (6 * t2 - 6 * t) * k[i].y / h
      + (3 * t2 - 4 * t + 1) * this._m[i]
      + (-6 * t2 + 6 * t) * k[i + 1].y / h
      + (3 * t2 - 2 * t) * this._m[i + 1];
  }

  /* --------------------------------------------------------------- *
   * キーの編集
   * --------------------------------------------------------------- */

  /** 再生時刻 x にキーを足す。戻り値はそのキーの番号 */
  addKey(x) {
    const k = this.keys;
    const last = k[k.length - 1].x;
    const cx = Math.min(Math.max(x, MIN_GAP), last - MIN_GAP);
    const y = this.toSource(cx);
    let i = 0;
    while (i < k.length && k[i].x < cx) i++;
    k.splice(i, 0, { x: cx, y });
    this._rebuild();
    return i;
  }

  removeKey(i) {
    // 端の 2 つは消さない（カーブの両端が決まらなくなる）
    if (i <= 0 || i >= this.keys.length - 1) return false;
    this.keys.splice(i, 1);
    this._rebuild();
    return true;
  }

  /**
   * キーを動かす。前後のキーを追い越さないように、また
   * 元の時刻が戻らないように（y が減らないように）丸める。
   */
  moveKey(i, x, y) {
    const k = this.keys;
    const prev = k[i - 1];
    const next = k[i + 1];
    const key = k[i];

    if (i === 0) {
      key.x = 0;                                     // 先頭は 0 で固定
    } else {
      const lo = prev.x + MIN_GAP;
      const hi = next ? next.x - MIN_GAP : Infinity;
      key.x = Math.min(Math.max(x, lo), Math.max(lo, hi));
    }

    const yLo = prev ? prev.y : 0;
    const yHi = next ? next.y : this.srcDuration;
    key.y = Math.min(Math.max(y, yLo), Math.max(yLo, yHi));
    if (!next) key.y = Math.min(Math.max(y, yLo), this.srcDuration);

    this._rebuild();
  }

  /** 全体の長さを変えずに、元の時刻の範囲だけ合わせ直す（クリップ差し替え用） */
  serialize() {
    return { enabled: this.enabled, srcDuration: this.srcDuration, keys: this.keys.map((p) => ({ x: p.x, y: p.y })) };
  }

  load(data) {
    if (!data || !Array.isArray(data.keys) || data.keys.length < 2) return false;
    this.enabled = !!data.enabled;
    this.srcDuration = Number(data.srcDuration) || 1;
    this.keys = data.keys
      .map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }))
      .sort((a, b) => a.x - b.x);
    this._rebuild();
    return true;
  }
}

/* ------------------------------------------------------------------ *
 * カーブの絵
 * ------------------------------------------------------------------ */

const PAD = { l: 26, r: 8, t: 8, b: 16 };

/** キャンバス内の座標 ←→ 時刻の変換 */
export function warpMapping(canvas, warp) {
  const w = canvas.width;
  const h = canvas.height;
  const xMax = Math.max(warp.outDuration, 1e-6);
  const yMax = Math.max(warp.srcDuration, 1e-6);
  const gw = w - PAD.l - PAD.r;
  const gh = h - PAD.t - PAD.b;
  return {
    toPx: (x, y) => [PAD.l + (x / xMax) * gw, PAD.t + gh - (y / yMax) * gh],
    toTime: (px, py) => [((px - PAD.l) / gw) * xMax, ((PAD.t + gh - py) / gh) * yMax],
    gw,
    gh,
    xMax,
    yMax,
  };
}

/**
 * カーブを描く。
 * @param {HTMLCanvasElement} canvas
 * @param {TimeWarp} warp
 * @param {{fps:number, playTime:number, selected:number}} view
 */
export function drawWarp(canvas, warp, { fps = 30, playTime = 0, selected = -1 } = {}) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const M = warpMapping(canvas, warp);
  const css = getComputedStyle(document.documentElement);
  const col = (n, fallback) => (css.getPropertyValue(n) || fallback).trim();

  ctx.clearRect(0, 0, w, h);

  // 枠
  ctx.strokeStyle = col('--line', '#333845');
  ctx.lineWidth = 1;
  ctx.strokeRect(PAD.l + 0.5, PAD.t + 0.5, M.gw - 1, M.gh - 1);

  // 等倍の目安（45° の線）
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = col('--muted', '#8c93a3');
  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  const same = Math.min(M.xMax, M.yMax);
  ctx.moveTo(...M.toPx(0, 0));
  ctx.lineTo(...M.toPx(same, same));
  ctx.stroke();
  ctx.restore();

  // カーブ
  ctx.strokeStyle = col('--accent', '#4f8cff');
  ctx.lineWidth = 2;
  ctx.beginPath();
  const steps = Math.max(32, Math.round(M.gw));
  for (let i = 0; i <= steps; i++) {
    const x = (M.xMax * i) / steps;
    const p = M.toPx(x, warp.toSource(x));
    if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
  }
  ctx.stroke();

  // 現在のフレーム
  if (playTime >= 0) {
    const p = M.toPx(Math.min(playTime, M.xMax), warp.toSource(Math.min(playTime, M.xMax)));
    ctx.strokeStyle = col('--warn', '#ffb347');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(p[0], PAD.t);
    ctx.lineTo(p[0], PAD.t + M.gh);
    ctx.stroke();
    ctx.fillStyle = col('--warn', '#ffb347');
    ctx.beginPath();
    ctx.arc(p[0], p[1], 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // キー
  warp.keys.forEach((k, i) => {
    const p = M.toPx(k.x, k.y);
    ctx.beginPath();
    ctx.arc(p[0], p[1], i === selected ? 5 : 4, 0, Math.PI * 2);
    ctx.fillStyle = i === selected ? col('--accent', '#4f8cff') : col('--panel-2', '#252932');
    ctx.strokeStyle = col('--accent', '#4f8cff');
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
  });

  // 目盛り（再生フレーム / 元フレーム）
  ctx.fillStyle = col('--muted', '#8c93a3');
  ctx.font = '9px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText('0', PAD.l - 6, PAD.t + M.gh + 3);
  const outF = Math.round(M.xMax * fps);
  ctx.fillText(`${outF}f`, PAD.l + M.gw - 18, PAD.t + M.gh + 3);
  ctx.textBaseline = 'middle';
  ctx.fillText(`${Math.round(M.yMax * fps)}`, 2, PAD.t + 4);
  ctx.fillText('元', 2, PAD.t + M.gh - 4);
}

/** キャンバス上の点に近いキーの番号（無ければ -1） */
export function hitKey(canvas, warp, px, py, radius = 9) {
  const M = warpMapping(canvas, warp);
  let best = -1;
  let bestD = radius * radius;
  warp.keys.forEach((k, i) => {
    const p = M.toPx(k.x, k.y);
    const d = (p[0] - px) ** 2 + (p[1] - py) ** 2;
    if (d <= bestD) { bestD = d; best = i; }
  });
  return best;
}
