/**
 * カーブエディタ（Maya のグラフエディタ風の表示）。
 *
 * 選んだノード（骨・カメラ・カメラの親）の動きを、チャンネルごとのカーブで見せる。
 *   横軸 … 元のモーションのフレーム（秒 × FPS）
 *   縦軸 … 値（移動はファイルの単位、回転は度、焦点距離は mm）
 *
 * 回転について：FBXLoader は回転をクォータニオンにして渡してくる（オイラー角のカーブは
 * 残らない）。ここでは各キーをノードの回転順のオイラー角に直し、前のキーから 180 度以上
 * 飛ばないようにつないで表示する。FBX の「回転の前置き」（Maya のジョイントの方向など）が
 * 回転に含まれるので、Maya のチャンネルボックスの数値とは一致しないことがある。
 *
 * 編集について：ここで直すのは、クリップに入っているキーそのもの（Maya から書き出した
 * ベイク済みのキー）。チャンネルごとのキーを CurveSet として持ち、変えたら元のトラックの
 * 時刻（ベイクの刻み）で値を取り直して、クリップへ書き戻す。キーを間引いたところは、
 * 残ったキーを通るなめらかなカーブ（前後のキーから傾きを決めるスプライン）でつなぐ。
 */
import * as THREE from 'three';

/** 表示するチャンネル。id は保存や選択の目印にも使う */
export const CHANNELS = [
  { id: 'tx', label: '移動 X', group: 'pos', color: '#ff6b6b' },
  { id: 'ty', label: '移動 Y', group: 'pos', color: '#6bd66b' },
  { id: 'tz', label: '移動 Z', group: 'pos', color: '#6ba8ff' },
  { id: 'rx', label: '回転 X', group: 'rot', color: '#ff9f6b' },
  { id: 'ry', label: '回転 Y', group: 'rot', color: '#b8e06b' },
  { id: 'rz', label: '回転 Z', group: 'rot', color: '#6bd6e0' },
  { id: 'fl', label: '焦点距離', group: 'lens', color: '#e0a8ff' },
];

const FOCAL_PROP = 'mcFocalLength';
const RAD2DEG = 180 / Math.PI;

function splitTrackName(trackName) {
  try {
    const r = THREE.PropertyBinding.parseTrackName(trackName);
    return { node: r.nodeName, prop: r.propertyName };
  } catch {
    const i = trackName.lastIndexOf('.');
    return { node: trackName.slice(0, i), prop: trackName.slice(i + 1) };
  }
}

/** a を、b にいちばん近くなるよう 360 度単位でずらす */
function nearAngle(a, b) {
  return a - Math.round((a - b) / 360) * 360;
}

/**
 * クォータニオンのキー列を、つながったオイラー角（度）の列にする。
 * 同じ向きを表すオイラー角は 2 通りある（真ん中の軸を 180 - v にして、残りを +180）。
 * 前のキーに近いほうを選ぶので、ジンバルの近くでも値が飛びにくい。
 */
export function quaternionsToEuler(values, order = 'XYZ') {
  const n = values.length / 4;
  const out = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const mid = 'XYZ'.indexOf(order[1]);      // 回転順の真ん中の軸
  let prev = null;
  for (let i = 0; i < n; i++) {
    q.fromArray(values, i * 4);
    e.setFromQuaternion(q, order);
    let a = [e.x * RAD2DEG, e.y * RAD2DEG, e.z * RAD2DEG];
    if (prev) {
      const b = a.map((v, k) => (k === mid ? 180 - v : v + 180));
      a = a.map((v, k) => nearAngle(v, prev[k]));
      const b2 = b.map((v, k) => nearAngle(v, prev[k]));
      const dist = (c) => Math.abs(c[0] - prev[0]) + Math.abs(c[1] - prev[1]) + Math.abs(c[2] - prev[2]);
      if (dist(b2) < dist(a) - 1e-3) a = b2;
    }
    out[0][i] = a[0]; out[1][i] = a[1]; out[2][i] = a[2];
    prev = a;
  }
  return out;
}

/**
 * チャンネルの、時刻 t（秒）の値。キーの間は、前後のキーから傾きを決める 3 次のカーブ。
 * キーのある時刻では、そのキーの値がそのまま返る。端より外は端の値。
 */
export function evalChannel(c, t) {
  const T = c.times;
  const V = c.values;
  const n = T.length;
  if (!n) return 0;
  if (t <= T[0]) return V[0];
  if (t >= T[n - 1]) return V[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (T[mid] <= t) lo = mid; else hi = mid;
  }
  if (t === T[lo]) return V[lo];
  const slope = (k) => {
    const a = Math.max(k - 1, 0);
    const b = Math.min(k + 1, n - 1);
    return (V[b] - V[a]) / Math.max(T[b] - T[a], 1e-9);
  };
  const h = T[hi] - T[lo];
  const u = (t - T[lo]) / h;
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * V[lo] + (u3 - 2 * u2 + u) * h * slope(lo)
    + (-2 * u3 + 3 * u2) * V[hi] + (u3 - u2) * h * slope(hi);
}

/** t にいちばん近いキーの番号（キーが無ければ -1） */
function nearestKey(c, t) {
  const T = c.times;
  const n = T.length;
  if (!n) return -1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (T[mid] <= t) lo = mid; else hi = mid;
  }
  return Math.abs(T[hi] - t) < Math.abs(T[lo] - t) ? hi : lo;
}

const GROUP_IDS = { pos: ['tx', 'ty', 'tz'], rot: ['rx', 'ry', 'rz'], lens: ['fl'] };

/**
 * ノード 1 つ分の、編集できるカーブの束。
 *   channels … 表示・編集するカーブ（キーの無いチャンネルは入らない）
 *   tracks   … 書き戻す先（クリップのトラック）。時刻の刻みは変えず、値だけ書き換える
 */
export class CurveSet {
  constructor(node, clip) {
    this.node = node;
    this.clip = clip;
    this.tracks = {};
    this.undoStack = [];
    this.touched = new Set();      // 読み込んだ状態から書き換えてあるグループ（pos / rot / lens）
    this.everTouched = new Set();  // 一度でも書き換えたグループ（取り消しで書き戻す範囲）
    const found = new Map();
    if (node && clip) {
      for (const track of clip.tracks) {
        const { node: name, prop } = splitTrackName(track.name);
        if (name !== node.name && name !== node.uuid) continue;
        if (prop === 'position' && !this.tracks.pos) {
          this.tracks.pos = track;
          const n = track.times.length;
          for (let k = 0; k < 3; k++) {
            const values = new Float32Array(n);
            for (let i = 0; i < n; i++) values[i] = track.values[i * 3 + k];
            found.set(GROUP_IDS.pos[k], { times: Float32Array.from(track.times), values });
          }
        } else if (prop === 'quaternion' && !this.tracks.rot) {
          this.tracks.rot = track;
          const eul = quaternionsToEuler(track.values, node.rotation.order);
          for (let k = 0; k < 3; k++) {
            found.set(GROUP_IDS.rot[k], { times: Float32Array.from(track.times), values: eul[k] });
          }
        } else if (prop === FOCAL_PROP && !this.tracks.lens) {
          this.tracks.lens = track;
          found.set('fl', { times: Float32Array.from(track.times), values: Float32Array.from(track.values) });
        }
      }
    }
    this.channels = CHANNELS.filter((c) => found.has(c.id)).map((c) => ({ ...c, ...found.get(c.id) }));
    this.original = this.snapshot();
    // トラックの元の値。「最初の状態に戻す」で、1 ビットも違わない値に戻すために取っておく
    this.originalTrackValues = {};
    for (const g of Object.keys(this.tracks)) this.originalTrackValues[g] = Float32Array.from(this.tracks[g].values);
  }

  get edited() {
    return this.touched.size > 0;
  }

  channel(id) {
    return this.channels.find((c) => c.id === id);
  }

  snapshot() {
    return this.channels.map((c) => ({ id: c.id, times: Float32Array.from(c.times), values: Float32Array.from(c.values) }));
  }

  _restore(snap) {
    for (const s of snap) {
      const c = this.channel(s.id);
      c.times = Float32Array.from(s.times);
      c.values = Float32Array.from(s.values);
    }
  }

  /** 変更の直前に呼ぶ（取り消し用に今の状態を積む） */
  pushUndo(snap = this.snapshot()) {
    this.undoStack.push(snap);
    if (this.undoStack.length > 100) this.undoStack.shift();
  }

  undo() {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this._restore(snap);
    this.apply([...this.everTouched]);
    return true;
  }

  /** 読み込んだときの状態に戻す */
  reset() {
    if (!this.edited) return false;
    this.pushUndo();
    this._restore(this.original);
    for (const g of this.touched) this.tracks[g].values.set(this.originalTrackValues[g]);
    this.touched.clear();
    return true;
  }

  /**
   * カーブをクリップへ書き戻す。トラックの時刻（ベイクの刻み）ごとにカーブの値を取り直す。
   * 再生側（AnimationMixer）は同じ配列を見ているので、書き換えるだけで動きに反映される。
   * @param {string[]} groups 書き戻すグループ（pos / rot / lens）
   */
  apply(groups) {
    const e = new THREE.Euler();
    const q = new THREE.Quaternion();
    for (const g of groups) {
      const track = this.tracks[g];
      if (!track) continue;
      this.touched.add(g);
      this.everTouched.add(g);
      const ch = GROUP_IDS[g].map((id) => this.channel(id));
      const T = track.times;
      const out = track.values;
      for (let i = 0; i < T.length; i++) {
        if (g === 'rot') {
          e.set(
            evalChannel(ch[0], T[i]) / RAD2DEG,
            evalChannel(ch[1], T[i]) / RAD2DEG,
            evalChannel(ch[2], T[i]) / RAD2DEG,
            this.node.rotation.order,
          );
          q.setFromEuler(e).toArray(out, i * 4);
        } else {
          for (let k = 0; k < ch.length; k++) out[i * ch.length + k] = evalChannel(ch[k], T[i]);
        }
      }
    }
  }
}

/** 目盛りの刻み（1, 2, 5 × 10^n）。px あたりの量 perPx と、目盛りの最小間隔 minPx から決める */
function niceStep(perPx, minPx) {
  const raw = Math.max(perPx * minPx, 1e-9);
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

const RULER_H = 18;     // 上のフレーム目盛りの高さ（CSS px）
const AXIS_W = 46;      // 左の値の目盛りの幅（CSS px）

/**
 * カーブを描くキャンバス。表示範囲（パン・ズーム）と、フレームのつまみ移動を受け持つ。
 * 操作（Maya に合わせてある）：
 *   ホイール … 拡大縮小（Shift で横だけ、Ctrl で縦だけ）
 *   中ボタンドラッグ / Alt + 左ドラッグ … 移動
 *   Alt + 右ドラッグ … 拡大縮小（横に動かすと横、縦に動かすと縦）
 *   上の目盛りを左ドラッグ … フレームを動かす
 *   キーを左クリック … 選ぶ（Shift で足す・外す）　何も無いところを左ドラッグ … 囲んで選ぶ
 *   選んだキーを左ドラッグ … 値を上下に動かす（時刻は動かさない）
 */
export class CurveView {
  constructor(canvas, { onScrub, onEdit, onEditEnd, onSelect } = {}) {
    this.canvas = canvas;
    this.onScrub = onScrub || (() => {});
    this.onEdit = onEdit || (() => {});         // ドラッグ中、値が変わるたび
    this.onEditEnd = onEditEnd || (() => {});   // 変更がひと区切りついたとき
    this.onSelect = onSelect || (() => {});
    this.set = null;               // 表示している CurveSet
    this.channels = [];
    this.selection = new Map();    // チャンネル id -> 選んでいるキーの番号の Set
    this.falloff = 0;              // なじませ幅（フレーム）。動かすキーの前後を一緒に引っぱる
    this.editable = true;
    this.hidden = new Set();       // 表示を切ったチャンネルの id
    this.fps = 30;
    this.frame = 0;                // 今のフレーム（元のモーションの）
    this.view = { x0: 0, x1: 100, y0: -1, y1: 1 };
    this.hover = false;
    this._drag = null;
    this._raf = 0;

    new ResizeObserver(() => this.requestDraw()).observe(canvas);
    canvas.addEventListener('pointerenter', () => { this.hover = true; });
    canvas.addEventListener('pointerleave', () => { this.hover = false; });
    canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
    canvas.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    canvas.addEventListener('pointerdown', (e) => this._onDown(e));
    canvas.addEventListener('pointermove', (e) => this._onMove(e));
    canvas.addEventListener('pointerup', (e) => this._onUp(e));
    canvas.addEventListener('pointercancel', (e) => this._onUp(e));
  }

  /** 表示するカーブを入れ替える */
  setCurveSet(set, fps) {
    this.set = set;
    this.channels = set ? set.channels : [];
    this.fps = fps;
    this.selection.clear();
    this.onSelect();
    this.requestDraw();
  }

  get selectedCount() {
    let n = 0;
    for (const s of this.selection.values()) n += s.size;
    return n;
  }

  _isSelected(id, i) {
    return !!this.selection.get(id)?.has(i);
  }

  _select(id, i, on = true) {
    let s = this.selection.get(id);
    if (!s) { s = new Set(); this.selection.set(id, s); }
    if (on) s.add(i); else s.delete(i);
    if (!s.size) this.selection.delete(id);
  }

  clearSelection() {
    this.selection.clear();
    this.onSelect();
    this.requestDraw();
  }

  /** 選んだキーを消す。チャンネルごとに、最低 1 つはキーを残す */
  deleteSelected() {
    if (!this.set || !this.selectedCount || !this.editable) return false;
    this.set.pushUndo();
    const groups = new Set();
    for (const [id, sel] of this.selection) {
      const c = this.set.channel(id);
      if (!c) continue;
      const keep = [];
      for (let i = 0; i < c.times.length; i++) if (!sel.has(i)) keep.push(i);
      if (!keep.length) keep.push(0);
      c.times = Float32Array.from(keep, (i) => c.times[i]);
      c.values = Float32Array.from(keep, (i) => c.values[i]);
      groups.add(c.group);
    }
    this.selection.clear();
    this.set.apply([...groups]);
    this.onSelect();
    this.onEdit();
    this.onEditEnd();
    this.requestDraw();
    return true;
  }

  undo() {
    if (!this.set || !this.set.undo()) return false;
    this.selection.clear();
    this.onSelect();
    this.onEdit();
    this.onEditEnd();
    this.requestDraw();
    return true;
  }

  reset() {
    if (!this.set || !this.set.reset()) return false;
    this.selection.clear();
    this.onSelect();
    this.onEdit();
    this.onEditEnd();
    this.requestDraw();
    return true;
  }

  setFrame(frame) {
    if (frame === this.frame) return;
    this.frame = frame;
    this.requestDraw();
  }

  get shown() {
    return this.channels.filter((c) => !this.hidden.has(c.id));
  }

  /**
   * 見えているカーブ全体が収まるように表示範囲を合わせる。
   * selectedOnly のときは、選んでいるキー（2 つ以上）が収まるようにする。
   */
  fit(selectedOnly = false) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const useSel = selectedOnly && this.selectedCount > 1;
    for (const c of this.shown) {
      const n = c.times.length;
      const sel = this.selection.get(c.id);
      if (!n || (useSel && !sel)) continue;
      for (let i = 0; i < n; i++) {
        if (useSel && !sel.has(i)) continue;
        const f = c.times[i] * this.fps;
        const v = c.values[i];
        if (f < x0) x0 = f;
        if (f > x1) x1 = f;
        if (v < y0) y0 = v;
        if (v > y1) y1 = v;
      }
    }
    if (!(x1 >= x0)) { x0 = 0; x1 = 100; y0 = -1; y1 = 1; }
    if (x1 - x0 < 1) { x0 -= 0.5; x1 += 0.5; }
    if (y1 - y0 < 1e-3) { y0 -= 1; y1 += 1; }
    const px = (x1 - x0) * 0.03;
    const py = (y1 - y0) * 0.1;
    this.view = { x0: x0 - px, x1: x1 + px, y0: y0 - py, y1: y1 + py };
    this.requestDraw();
  }

  requestDraw() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
  }

  /* ---------------- 座標の換算（CSS px） ---------------- */
  _size() {
    return { w: this.canvas.clientWidth, h: this.canvas.clientHeight };
  }

  _plot() {
    const { w, h } = this._size();
    return { left: AXIS_W, top: RULER_H, w: Math.max(w - AXIS_W, 1), h: Math.max(h - RULER_H, 1) };
  }

  _toPx(frame, value) {
    const p = this._plot();
    const v = this.view;
    return [
      p.left + ((frame - v.x0) / (v.x1 - v.x0)) * p.w,
      p.top + (1 - (value - v.y0) / (v.y1 - v.y0)) * p.h,
    ];
  }

  _fromPx(x, y) {
    const p = this._plot();
    const v = this.view;
    return [
      v.x0 + ((x - p.left) / p.w) * (v.x1 - v.x0),
      v.y0 + (1 - (y - p.top) / p.h) * (v.y1 - v.y0),
    ];
  }

  _local(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  /* ---------------- 操作 ---------------- */
  _zoom(cx, cy, fx, fy) {
    const [ax, ay] = this._fromPx(cx, cy);
    const v = this.view;
    const nx0 = ax + (v.x0 - ax) * fx;
    const nx1 = ax + (v.x1 - ax) * fx;
    const ny0 = ay + (v.y0 - ay) * fy;
    const ny1 = ay + (v.y1 - ay) * fy;
    // 拡大しすぎ・縮小しすぎで数値が壊れないように止める
    if (nx1 - nx0 > 0.05 && nx1 - nx0 < 1e7) { v.x0 = nx0; v.x1 = nx1; }
    if (ny1 - ny0 > 1e-5 && ny1 - ny0 < 1e9) { v.y0 = ny0; v.y1 = ny1; }
    this.requestDraw();
  }

  _onWheel(e) {
    e.preventDefault();
    const [x, y] = this._local(e);
    const f = Math.exp(Math.sign(e.deltaY) * 0.15);
    this._zoom(x, y, e.ctrlKey ? 1 : f, e.shiftKey ? 1 : f);
  }

  _onDown(e) {
    // 数値欄に入力したあとでも、カーブの上のキー操作（Delete / Ctrl+Z / A / F）が効くようにする
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    const [x, y] = this._local(e);
    let mode = null;
    if (e.button === 1 || (e.button === 0 && e.altKey)) mode = 'pan';
    else if (e.button === 2 && e.altKey) mode = 'zoom';
    else if (e.button === 0 && y < RULER_H) mode = 'scrub';
    else if (e.button === 0 && x >= AXIS_W) mode = this._pickAt(x, y, e.shiftKey);
    if (!mode) return;
    e.preventDefault();
    this._drag = { mode, x, y, x0: x, y0: y, add: e.shiftKey };
    this.canvas.setPointerCapture(e.pointerId);
    if (mode === 'scrub') this.onScrub(this._fromPx(x, y)[0]);
    if (mode === 'move') this._beginMove();
  }

  /** (x, y) の近くのキー。見えているチャンネルから、いちばん近いものを返す */
  _hitKey(x, y, radius = 7) {
    const frame = this._fromPx(x, y)[0];
    let best = null;
    let bestD = radius;
    for (const c of this.shown) {
      const i = nearestKey(c, frame / this.fps);
      if (i < 0) continue;
      // 密なキーでも隣を取りこぼさないよう、前後 1 つも見る
      for (let k = Math.max(i - 1, 0); k <= Math.min(i + 1, c.times.length - 1); k++) {
        const [px, py] = this._toPx(c.times[k] * this.fps, c.values[k]);
        const d = Math.hypot(px - x, py - y);
        if (d < bestD) { bestD = d; best = { id: c.id, i: k }; }
      }
    }
    return best;
  }

  /** 左ボタンを押したときの選択の更新。続くドラッグの種類（move / box）を返す */
  _pickAt(x, y, shift) {
    const hit = this._hitKey(x, y);
    if (!hit) return 'box';
    if (shift) {
      this._select(hit.id, hit.i, !this._isSelected(hit.id, hit.i));
    } else if (!this._isSelected(hit.id, hit.i)) {
      this.selection.clear();
      this._select(hit.id, hit.i);
    }
    this.onSelect();
    this.requestDraw();
    return this.editable && this._isSelected(hit.id, hit.i) ? 'move' : null;
  }

  /** キーを動かし始める。元の値と、キーごとの「どれだけ一緒に動くか」を控える */
  _beginMove() {
    const d = this._drag;
    d.snap = this.set.snapshot();
    d.moved = false;
    d.items = [];
    const N = this.falloff / this.fps;       // なじませ幅（秒）
    for (const [id, sel] of this.selection) {
      const c = this.set.channel(id);
      if (!c) continue;
      const n = c.times.length;
      const w = new Float32Array(n);
      const picked = [...sel].sort((a, b) => a - b);
      for (const i of picked) w[i] = 1;
      if (N > 0) {
        // 選んだキーからの近さで重みを付ける（なだらかな山形）
        let p = 0;
        for (let i = 0; i < n; i++) {
          if (w[i] === 1) continue;
          while (p < picked.length - 1 && c.times[picked[p + 1]] <= c.times[i]) p++;
          let dist = Math.abs(c.times[i] - c.times[picked[p]]);
          if (p + 1 < picked.length) dist = Math.min(dist, Math.abs(c.times[picked[p + 1]] - c.times[i]));
          if (dist < N) w[i] = 0.5 * (1 + Math.cos((Math.PI * dist) / N));
        }
      }
      d.items.push({ c, w, orig: Float32Array.from(c.values) });
    }
  }

  _onMove(e) {
    const d = this._drag;
    if (!d) return;
    const [x, y] = this._local(e);
    const dx = x - d.x;
    const dy = y - d.y;
    d.x = x; d.y = y;
    const p = this._plot();
    const v = this.view;
    if (d.mode === 'pan') {
      const fx = (dx / p.w) * (v.x1 - v.x0);
      const fy = (dy / p.h) * (v.y1 - v.y0);
      v.x0 -= fx; v.x1 -= fx;
      v.y0 += fy; v.y1 += fy;
      this.requestDraw();
    } else if (d.mode === 'zoom') {
      // 右へ・上へ動かすと拡大（Maya と同じ向き）。つまんだ場所を中心にする
      this._zoom(d.x0, d.y0, Math.exp(-dx * 0.01), Math.exp(dy * 0.01));
    } else if (d.mode === 'scrub') {
      this.onScrub(this._fromPx(x, y)[0]);
    } else if (d.mode === 'move') {
      if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 3) return;    // 3px までは「クリック」
      d.moved = true;
      const dv = ((d.y0 - y) / p.h) * (v.y1 - v.y0);
      const groups = new Set();
      for (const it of d.items) {
        for (let i = 0; i < it.w.length; i++) if (it.w[i]) it.c.values[i] = it.orig[i] + dv * it.w[i];
        groups.add(it.c.group);
      }
      this.set.apply([...groups]);
      this.onEdit();
      this.requestDraw();
    } else if (d.mode === 'box') {
      this.requestDraw();
    }
  }

  _onUp(e) {
    const d = this._drag;
    if (!d) return;
    this._drag = null;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* 既に外れている */ }
    if (d.mode === 'move' && d.moved) {
      this.set.pushUndo(d.snap);
      this.onEditEnd();
    } else if (d.mode === 'box') {
      // 囲んだ中のキーを選ぶ（Shift で足す）。動かさずに離したら、選択を外すだけ
      if (!d.add) this.selection.clear();
      const [fa, va] = this._fromPx(Math.min(d.x0, d.x), Math.max(d.y0, d.y));
      const [fb, vb] = this._fromPx(Math.max(d.x0, d.x), Math.min(d.y0, d.y));
      if (Math.hypot(d.x - d.x0, d.y - d.y0) >= 3) {
        for (const c of this.shown) {
          for (let i = 0; i < c.times.length; i++) {
            const f = c.times[i] * this.fps;
            if (f >= fa && f <= fb && c.values[i] >= va && c.values[i] <= vb) this._select(c.id, i);
          }
        }
      }
      this.onSelect();
      this.requestDraw();
    }
  }

  /* ---------------- 描画 ---------------- */
  draw() {
    const canvas = this.canvas;
    const { w, h } = this._size();
    if (w < 2 || h < 2) return;       // 畳んでいる・隠れている
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(canvas);
    const col = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const cLine = col('--line', '#3a3f4b');
    const cMuted = col('--muted', '#8b93a3');
    const cText = col('--text', '#e6e8ee');
    const cAccent = col('--accent', '#ffb347');

    ctx.clearRect(0, 0, w, h);
    const p = this._plot();
    const v = this.view;
    ctx.font = '10px system-ui, sans-serif';
    ctx.lineWidth = 1;

    // --- 縦の目盛り（フレーム） ---
    const xStep = Math.max(niceStep((v.x1 - v.x0) / p.w, 56), 1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let f = Math.ceil(v.x0 / xStep) * xStep; f <= v.x1; f += xStep) {
      const x = Math.round(this._toPx(f, 0)[0]) + 0.5;
      if (x < p.left) continue;
      ctx.strokeStyle = cLine;
      ctx.globalAlpha = 0.6;
      ctx.beginPath(); ctx.moveTo(x, RULER_H); ctx.lineTo(x, h); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = cMuted;
      ctx.fillText(String(Math.round(f)), x, RULER_H / 2);
    }

    // --- 横の目盛り（値） ---
    const yStep = niceStep((v.y1 - v.y0) / p.h, 28);
    const digits = Math.max(0, Math.min(6, -Math.floor(Math.log10(yStep))));
    ctx.textAlign = 'right';
    for (let val = Math.ceil(v.y0 / yStep) * yStep; val <= v.y1; val += yStep) {
      const y = Math.round(this._toPx(0, val)[1]) + 0.5;
      if (y < RULER_H + 4) continue;
      const zero = Math.abs(val) < yStep * 1e-6;
      ctx.strokeStyle = zero ? cMuted : cLine;
      ctx.globalAlpha = zero ? 0.8 : 0.6;
      ctx.beginPath(); ctx.moveTo(p.left, y); ctx.lineTo(w, y); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = cMuted;
      ctx.fillText((zero ? 0 : val).toFixed(digits), AXIS_W - 5, y);
    }

    // --- カーブ ---
    ctx.save();
    ctx.beginPath();
    ctx.rect(p.left, p.top, p.w, p.h);
    ctx.clip();
    const pxPerFrame = p.w / (v.x1 - v.x0);
    for (const c of this.shown) {
      const n = c.times.length;
      if (!n) continue;
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      // キーが 1 つだけ、または端より外は、水平に延ばす（Maya の「一定」と同じ）
      let [x, y] = this._toPx(c.times[0] * this.fps, c.values[0]);
      ctx.moveTo(Math.min(x, p.left), y);
      ctx.lineTo(x, y);
      const gap = n > 1 ? ((c.times[n - 1] - c.times[0]) * this.fps / (n - 1)) * pxPerFrame : Infinity;
      for (let i = 1; i < n; i++) {
        const xa = x;
        [x, y] = this._toPx(c.times[i] * this.fps, c.values[i]);
        // キーの間が空いているところ（間引いたあとなど）は、カーブをなぞって描く
        if (x - xa > 6 && x > p.left && xa < w) {
          const from = Math.max(xa, p.left);
          const to = Math.min(x, w);
          for (let sx = from + 3; sx < to; sx += 3) {
            const t = (v.x0 + ((sx - p.left) / p.w) * (v.x1 - v.x0)) / this.fps;
            ctx.lineTo(sx, this._toPx(0, evalChannel(c, t))[1]);
          }
        }
        ctx.lineTo(x, y);
      }
      ctx.lineTo(Math.max(x, w), y);
      ctx.stroke();

      // キーの点。詰まって見えないほど密なとき（ベイク済みで縮小表示）は省く
      if (gap >= 7) {
        ctx.fillStyle = c.color;
        for (let i = 0; i < n; i++) {
          const f = c.times[i] * this.fps;
          if (f < v.x0 || f > v.x1) continue;
          [x, y] = this._toPx(f, c.values[i]);
          ctx.fillRect(x - 2, y - 2, 4, 4);
        }
      }
    }

    // --- 選んでいるキー（密でも必ず出す） ---
    for (const c of this.shown) {
      const sel = this.selection.get(c.id);
      if (!sel) continue;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 1;
      for (const i of sel) {
        const f = c.times[i] * this.fps;
        if (f < v.x0 || f > v.x1) continue;
        const [x, y] = this._toPx(f, c.values[i]);
        ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
        ctx.strokeRect(x - 3, y - 3, 6, 6);
      }
    }

    // --- 囲み選択の枠 ---
    if (this._drag?.mode === 'box') {
      const d = this._drag;
      ctx.strokeStyle = cText;
      ctx.fillStyle = 'rgba(255,255,255,.08)';
      ctx.lineWidth = 1;
      const bx = Math.min(d.x0, d.x) + 0.5;
      const by = Math.min(d.y0, d.y) + 0.5;
      ctx.fillRect(bx, by, Math.abs(d.x - d.x0), Math.abs(d.y - d.y0));
      ctx.strokeRect(bx, by, Math.abs(d.x - d.x0), Math.abs(d.y - d.y0));
    }

    // --- 今のフレーム ---
    const fx = Math.round(this._toPx(this.frame, 0)[0]) + 0.5;
    ctx.strokeStyle = cAccent;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(fx, p.top); ctx.lineTo(fx, h); ctx.stroke();
    ctx.restore();

    if (fx >= p.left && fx <= w) {
      const label = String(Math.round(this.frame * 100) / 100);
      const tw = ctx.measureText(label).width + 8;
      ctx.fillStyle = cAccent;
      ctx.fillRect(Math.min(Math.max(fx - tw / 2, p.left), w - tw), 1, tw, RULER_H - 3);
      ctx.fillStyle = '#16181d';
      ctx.textAlign = 'center';
      ctx.fillText(label, Math.min(Math.max(fx, p.left + tw / 2), w - tw / 2), RULER_H / 2);
    }

    // 目盛りと表示域の境目
    ctx.strokeStyle = cLine;
    ctx.beginPath();
    ctx.moveTo(p.left + 0.5, 0); ctx.lineTo(p.left + 0.5, h);
    ctx.moveTo(0, RULER_H + 0.5); ctx.lineTo(w, RULER_H + 0.5);
    ctx.stroke();

    if (!this.channels.length) {
      ctx.fillStyle = cText;
      ctx.globalAlpha = 0.6;
      ctx.textAlign = 'center';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(this.emptyText || 'カーブがありません', p.left + p.w / 2, p.top + p.h / 2);
      ctx.globalAlpha = 1;
    }
  }
}
