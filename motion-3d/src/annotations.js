/**
 * ビューポート上のテキスト注釈（修正指示の書き込み）。
 *
 * 3D 空間ではなく画面に貼る 2D の付箋として扱う。描画先は WebGL キャンバスに
 * 重ねた 2D キャンバスで、**表示も録画もこの同じ描画コードを通す**ので、
 * 画面で見えているとおりに MP4 へ焼き込まれる。
 *
 * 位置とサイズはキャンバスに対する 0〜1 の相対値で持つ。解像度を変えても
 * 見た目の比率が変わらない。
 */

const HANDLE = 0.012;      // リサイズハンドルの大きさ（相対）

let seq = 0;

export class Annotations {
  /**
   * @param {HTMLCanvasElement} canvas 注釈用の 2D キャンバス
   * @param {HTMLCanvasElement} glCanvas 位置とサイズを合わせる相手
   */
  constructor(canvas, glCanvas) {
    this.canvas = canvas;
    this.glCanvas = glCanvas;
    this.ctx = canvas.getContext('2d');
    this.boxes = [];
    this.selected = null;
    this.hovered = null;      // カーソルが乗っている付箋（枠とハンドルを出す）
    // 付箋より下に重ねたいもの（ペイントレイヤー）を描くフック。
    // 表示と録画で同じ順番になるよう、draw / drawComposite の両方から呼ぶ。
    this.underlay = null;
  }

  /* --------------------------------------------------------------- *
   * データ
   * --------------------------------------------------------------- */
  /**
   * @param {string} text
   * @param {{x: number, y: number}|null} pos 置く場所（相対）。
   *   省略時は左上から順に。ビュー上のパネルと重なると掴めなくなるので、
   *   呼び出し側で空いている場所を探して渡す。
   */
  add(text = '修正指示', pos = null) {
    const box = {
      id: `anno-${++seq}`,
      x: pos ? pos.x : 0.24,
      y: pos ? pos.y : 0.08 + (this.boxes.length % 6) * 0.07,
      w: 0.30,
      font: 0.032,
      text,
      keys: [],               // [{ frame, visible }] フレーム昇順
    };
    this.boxes.push(box);
    this.selected = box;
    return box;
  }

  remove(box) {
    this.boxes = this.boxes.filter((b) => b !== box);
    if (this.selected === box) this.selected = null;
  }

  clear() {
    this.boxes = [];
    this.selected = null;
    this.hovered = null;
  }

  /* --------------------------------------------------------------- *
   * 保存 / 読み込み
   * --------------------------------------------------------------- */
  serialize(meta = {}) {
    return {
      format: 'motioncheck-annotations',
      version: 1,
      ...meta,
      boxes: this.boxes.map((b) => ({
        x: b.x, y: b.y, w: b.w, font: b.font, text: b.text,
        keys: b.keys.map((k) => ({ frame: k.frame, visible: k.visible })),
      })),
    };
  }

  /** 読み込んだ内容で置き換える。戻り値は復元した枚数 */
  load(data) {
    if (!data || !Array.isArray(data.boxes)) throw new Error('注釈ファイルではありません');
    this.clear();
    for (const b of data.boxes) {
      this.boxes.push({
        id: `anno-${++seq}`,
        x: Number(b.x) || 0,
        y: Number(b.y) || 0,
        w: Number(b.w) || 0.3,
        font: Number(b.font) || 0.032,
        text: String(b.text ?? ''),
        keys: Array.isArray(b.keys)
          ? b.keys
            .map((k) => ({ frame: Math.round(Number(k.frame) || 0), visible: !!k.visible }))
            .sort((p, q) => p.frame - q.frame)
          : [],
      });
    }
    return this.boxes.length;
  }

  /* --------------------------------------------------------------- *
   * 表示キーフレーム
   *
   * キーが 1 つも無ければ常に表示。キーがある場合は「最後に通過した
   * キーの値」を使い、最初のキーより手前では非表示にする
   * （＝出したいフレームに「表示」キーを打つ、という素直な操作になる）。
   * --------------------------------------------------------------- */
  visibleAt(box, frame) {
    if (!box.keys.length) return true;
    let state = false;
    for (const k of box.keys) {
      if (k.frame > frame) break;
      state = k.visible;
    }
    return state;
  }

  setKey(box, frame, visible) {
    const f = Math.round(frame);
    const at = box.keys.find((k) => k.frame === f);
    if (at) at.visible = visible;
    else box.keys.push({ frame: f, visible });
    box.keys.sort((a, b) => a.frame - b.frame);
  }

  removeKey(box, frame) {
    box.keys = box.keys.filter((k) => k.frame !== Math.round(frame));
  }

  /* --------------------------------------------------------------- *
   * レイアウト
   * --------------------------------------------------------------- */
  /** WebGL キャンバスに位置・サイズを合わせる */
  syncSize() {
    const gl = this.glCanvas;
    const s = this.canvas.style;
    if (s.left !== `${gl.offsetLeft}px`) s.left = `${gl.offsetLeft}px`;
    if (s.top !== `${gl.offsetTop}px`) s.top = `${gl.offsetTop}px`;
    if (s.width !== gl.style.width) s.width = gl.style.width;
    if (s.height !== gl.style.height) s.height = gl.style.height;
    if (this.canvas.width !== gl.width) this.canvas.width = gl.width;
    if (this.canvas.height !== gl.height) this.canvas.height = gl.height;
  }

  /** 相対座標 -> キャンバス内のピクセル矩形 */
  rectOf(box) {
    const W = this.canvas.width;
    const H = this.canvas.height;
    const pad = Math.round(H * 0.012);
    const fontPx = Math.max(8, Math.round(H * box.font));
    const w = Math.round(W * box.w);

    this.ctx.font = `${fontPx}px "Yu Gothic UI", "Meiryo", system-ui, sans-serif`;
    const lines = this.wrap(box.text, w - pad * 2);
    const lineH = Math.round(fontPx * 1.35);
    const h = pad * 2 + lineH * Math.max(lines.length, 1);

    return { x: Math.round(W * box.x), y: Math.round(H * box.y), w, h, pad, fontPx, lineH, lines };
  }

  wrap(text, maxW) {
    const out = [];
    for (const para of String(text).split('\n')) {
      if (para === '') { out.push(''); continue; }
      let line = '';
      for (const ch of para) {
        const test = line + ch;
        if (line && this.ctx.measureText(test).width > maxW) {
          out.push(line);
          line = ch;
        } else {
          line = test;
        }
      }
      out.push(line);
    }
    return out;
  }

  /* --------------------------------------------------------------- *
   * 当たり判定（編集モード用）
   * --------------------------------------------------------------- */
  hitTest(nx, ny, frame) {
    const W = this.canvas.width;
    const H = this.canvas.height;
    // 手前に描かれるもの（配列の後ろ）を優先
    for (let i = this.boxes.length - 1; i >= 0; i--) {
      const b = this.boxes[i];
      // 選択中のものはキーで隠れていても掴める（そうしないとキーを直せない）
      if (!this.visibleAt(b, frame) && this.selected !== b) continue;
      const r = this.rectOf(b);
      const px = nx * W;
      const py = ny * H;
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
        const hs = HANDLE * H;
        const onHandle = px >= r.x + r.w - hs && py >= r.y + r.h - hs;
        return { box: b, mode: onHandle ? 'resize' : 'move', rect: r };
      }
    }
    return null;
  }

  /* --------------------------------------------------------------- *
   * 描画
   * --------------------------------------------------------------- */
  draw(frame) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.underlay?.(ctx, frame);
    for (const b of this.boxes) {
      if (!this.visibleAt(b, frame)) {
        // 選択中のものは、キーで隠れていても薄く出して掴めるようにする
        if (this.selected === b) this.drawBox(b, 0.25);
        continue;
      }
      this.drawBox(b, 1);
    }
  }

  /** 録画用。GL の絵を下敷きにしてから注釈を重ねる */
  drawComposite(frame) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.glCanvas, 0, 0, this.canvas.width, this.canvas.height);
    this.underlay?.(ctx, frame);
    for (const b of this.boxes) {
      if (this.visibleAt(b, frame)) this.drawBox(b, 1, true);
    }
  }

  /**
   * 録画用のマウスカーソル。OS のカーソルはキャンバスに写らないので、
   * 同じ位置に矢印を描き足す。クリック時は波紋を出す。
   * @param {number} nx 0..1
   * @param {number} ny 0..1
   * @param {number} click 0..1（1 が押した瞬間、0 で消える）
   */
  drawPointer(nx, ny, click = 0) {
    const ctx = this.ctx;
    const H = this.canvas.height;
    const x = nx * this.canvas.width;
    const y = ny * H;
    const size = H * 0.028;

    ctx.save();

    if (click > 0) {
      ctx.beginPath();
      ctx.arc(x, y, size * (0.4 + (1 - click) * 1.1), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.7 * click})`;
      ctx.lineWidth = Math.max(1, size * 0.12);
      ctx.stroke();
    }

    // よくある矢印の形
    const pts = [
      [0, 0], [0, 1], [0.28, 0.75], [0.45, 1.12],
      [0.62, 1.04], [0.45, 0.68], [0.72, 0.64],
    ];
    ctx.beginPath();
    pts.forEach(([px, py], i) => {
      const ax = x + px * size;
      const ay = y + py * size;
      if (i === 0) ctx.moveTo(ax, ay); else ctx.lineTo(ax, ay);
    });
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.lineWidth = Math.max(1, size * 0.1);
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fill();

    ctx.restore();
  }

  drawBox(box, alpha = 1, forExport = false) {
    const ctx = this.ctx;
    const r = this.rectOf(box);
    const radius = Math.round(r.fontPx * 0.35);

    ctx.save();
    ctx.globalAlpha = alpha;

    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, radius);
    ctx.fillStyle = 'rgba(16, 19, 24, 0.78)';
    ctx.fill();
    ctx.lineWidth = Math.max(1, Math.round(r.fontPx * 0.06));
    ctx.strokeStyle = 'rgba(255, 200, 61, 0.9)';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'top';
    ctx.font = `${r.fontPx}px "Yu Gothic UI", "Meiryo", system-ui, sans-serif`;
    r.lines.forEach((line, i) => {
      ctx.fillText(line, r.x + r.pad, r.y + r.pad + i * r.lineH);
    });

    // 選択枠とリサイズハンドルは書き出しには含めない。
    // カーソルが乗っているものと、選択中のものに出す。
    if (!forExport && (this.hovered === box || this.selected === box)) {
      const hs = HANDLE * this.canvas.height;
      ctx.strokeStyle = '#4f8cff';
      ctx.lineWidth = Math.max(1, Math.round(r.fontPx * 0.08));
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.fillStyle = '#4f8cff';
      ctx.fillRect(r.x + r.w - hs, r.y + r.h - hs, hs, hs);
    }

    ctx.restore();
  }
}
