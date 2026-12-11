/* 構図ガイド（カメラビューに重ねる線）
 *
 * 線を描く処理は MotionCheck Video と同じ ../guides.js（window.drawCompositionGuides）を
 * そのまま使う。種類・見た目・説明ページを Video とそろえるため、こちらでは描かない。
 * ガイドは専用のキャンバスに描くので、録画（3D のキャンバス + 注釈）には入らない。
 */
const STORE_KEY = 'motioncheck3d.compGuides';

export const GUIDE_DEFAULTS = {
  enabled: false,
  freeCam: false,          // フリーカメラでも出す
  thirds: true, phi: false, diagonals: false, center: false, triangles: false, spiral: false,
  dynamic: false, dsGrid: false,
  spiralOrient: 0, grid: false, gridCols: 4, gridRows: 4, safe: false,
  maskRatio: 0, color: '#ffffff', opacity: 0.7, width: 1,
};

const clampInt = (v, lo, hi, d) => Math.min(hi, Math.max(lo, parseInt(v, 10) || d));

/**
 * @param {object} o
 * @param {HTMLCanvasElement} o.overlay   ガイドを描くキャンバス
 * @param {HTMLCanvasElement} o.canvas    3D のキャンバス（これにぴったり重ねる）
 * @param {HTMLElement} o.panel           設定パネル
 * @param {HTMLInputElement} o.toggle     カメラパネルのチェック
 * @param {() => boolean} o.isCameraView  FBX のカメラで見ているか
 */
export function initCompGuides({ overlay, canvas, panel, toggle, isCameraView }) {
  const guides = { ...GUIDE_DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(GUIDE_DEFAULTS)) {
        if (typeof saved[k] === typeof GUIDE_DEFAULTS[k]) guides[k] = saved[k];
      }
    }
  } catch { /* 覚えられない環境 */ }

  const ctx = overlay.getContext('2d');
  const q = (sel) => panel.querySelector(sel);
  let sig = '';

  function visible() {
    return guides.enabled && (guides.freeCam || isCameraView());
  }

  function draw() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    overlay.style.left = `${canvas.offsetLeft}px`;
    overlay.style.top = `${canvas.offsetTop}px`;
    overlay.style.width = `${w}px`;
    overlay.style.height = `${h}px`;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (overlay.width !== bw) overlay.width = bw;
    if (overlay.height !== bh) overlay.height = bh;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, bw, bh);
    const on = visible() && w > 0 && h > 0 && typeof window.drawCompositionGuides === 'function';
    overlay.hidden = !on;
    if (!on) return;
    ctx.scale(dpr, dpr);
    window.drawCompositionGuides(ctx, { x: 0, y: 0, w, h }, guides);
  }

  /** 毎フレーム呼んでよい。キャンバスの位置・大きさ、見ているカメラが変わったときだけ描き直す */
  function sync() {
    const s = [canvas.offsetLeft, canvas.offsetTop, canvas.clientWidth, canvas.clientHeight,
      window.devicePixelRatio || 1, visible()].join(',');
    if (s === sig) return;
    sig = s;
    draw();
  }

  function changed() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(guides)); } catch { /* 覚えられない環境 */ }
    toggle.checked = guides.enabled;
    q('#guide-enabled').checked = guides.enabled;
    sig = '';
    sync();
  }

  function syncUI() {
    panel.querySelectorAll('[data-guide]').forEach((cb) => { cb.checked = !!guides[cb.dataset.guide]; });
    q('#guide-free').checked = guides.freeCam;
    q('#guide-spiral-orient').value = String(guides.spiralOrient);
    q('#guide-grid-cols').value = guides.gridCols;
    q('#guide-grid-rows').value = guides.gridRows;
    q('#guide-mask').value = String(guides.maskRatio);
    q('#guide-color').value = guides.color;
    q('#guide-opacity').value = guides.opacity;
    q('#guide-width').value = guides.width;
    changed();
  }

  function setEnabled(on) { guides.enabled = !!on; changed(); }

  panel.querySelectorAll('[data-guide]').forEach((cb) => {
    cb.addEventListener('change', () => {
      guides[cb.dataset.guide] = cb.checked;
      // 種類を選んだのに何も出ない、を避ける
      if (cb.checked && !guides.enabled) guides.enabled = true;
      changed();
    });
  });
  const bind = (sel, key, conv, ev = 'input') => q(sel).addEventListener(ev, (e) => { guides[key] = conv(e.target.value); changed(); });
  bind('#guide-spiral-orient', 'spiralOrient', Number, 'change');
  bind('#guide-grid-cols', 'gridCols', (v) => clampInt(v, 2, 24, 4));
  bind('#guide-grid-rows', 'gridRows', (v) => clampInt(v, 2, 24, 4));
  bind('#guide-mask', 'maskRatio', Number, 'change');
  bind('#guide-color', 'color', String);
  bind('#guide-opacity', 'opacity', Number);
  bind('#guide-width', 'width', Number);
  q('#guide-enabled').addEventListener('change', (e) => setEnabled(e.target.checked));
  q('#guide-free').addEventListener('change', (e) => { guides.freeCam = e.target.checked; changed(); });
  toggle.addEventListener('change', () => setEnabled(toggle.checked));

  // 説明ページは Video と同じものを、同じ名前の別ウインドウで開く
  panel.addEventListener('click', (e) => {
    const a = e.target.closest('a.guide-help');
    if (!a) return;
    e.preventDefault();
    const win = window.open(a.href, 'cjGuideHelp', 'width=1040,height=880');
    if (win) win.focus();
  });

  syncUI();
  return { guides, sync, setEnabled, toggle: () => setEnabled(!guides.enabled), visible };
}
