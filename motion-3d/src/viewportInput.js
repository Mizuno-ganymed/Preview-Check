/**
 * ビューポートのマウス操作。
 *
 *   左クリック（動かさずに離す）  ボーン選択
 *   左ドラッグ（左右）            スクラブ
 *   中ドラッグ                    パン        （OrbitControls 側）
 *   右ドラッグ                    カメラ回転  （カーソル位置を中心に、自前で処理）
 *   右クリック（動かさずに離す）  コンテキストメニュー
 *   ホイール                      ズーム      （OrbitControls 側）
 *
 * 上は「現在の操作」。回転・パン・前後（ドリー）をどのボタンに割り当てるかは
 * NAV_SCHEMES で切り替えられる（Maya 風 / Blender 風）。
 *
 * どのボタンも「クリック」と「ドラッグ」を距離のしきい値で区別する。
 * OrbitControls に任せているのはホイールだけなので、ボタンの処理はすべてここで面倒を見る。
 */

const DRAG_THRESHOLD = 4; // px

/**
 * ビュー操作の割り当て。押したボタンと修飾キーから 'orbit' / 'pan' / 'dolly' を返す。
 * 当てはまらなければ null（左ならクリック選択とスクラブ、右ならメニュー）。
 */
export const NAV_SCHEMES = {
  // 現在の操作：右ドラッグ = 回転、中ドラッグ = パン
  current: (e) => (e.button === 2 ? 'orbit' : e.button === 1 ? 'pan' : null),
  // Maya：Alt + 左 = 回転、Alt + 中 = パン、Alt + 右 = 前後
  maya: (e) => {
    if (!e.altKey) return null;
    return e.button === 0 ? 'orbit' : e.button === 1 ? 'pan' : e.button === 2 ? 'dolly' : null;
  },
  // Blender：中 = 回転、Shift + 中 = パン、Ctrl + 中 = 前後
  blender: (e) => {
    if (e.button !== 1) return null;
    if (e.shiftKey) return 'pan';
    if (e.ctrlKey || e.metaKey) return 'dolly';
    return 'orbit';
  },
};

export function setupViewportInput(canvas, handlers = {}) {
  let leftDown = false;
  let leftDragging = false;
  let startX = 0;
  let startY = 0;

  let rightDown = false;
  let rightMoved = false;
  let rightX = 0;
  let rightY = 0;

  // 回転・パン・前後のドラッグ中。{ mode, button, moved, lastX, lastY }
  let nav = null;
  const navModeOf = (event) => (handlers.navMode ? handlers.navMode(event) : NAV_SCHEMES.current(event));

  const endLeft = (fireClick, event) => {
    if (!leftDown) return;
    leftDown = false;
    if (leftDragging) {
      leftDragging = false;
      handlers.onScrubEnd?.();
    } else if (fireClick && event) {
      handlers.onClick?.(event.clientX, event.clientY, event);
    }
  };

  canvas.addEventListener('pointerdown', (event) => {
    // 中ボタンのオートスクロール（丸いアイコンが出るやつ）を止める
    if (event.button === 1) event.preventDefault();

    const mode = navModeOf(event);
    if (mode) {
      nav = { mode, button: event.button, moved: false, lastX: event.clientX, lastY: event.clientY };
      // 回転の中心などをカーソル位置から決めさせる（カメラは動かないので画が飛ばない）
      handlers.onNavStart?.(mode, event.clientX, event.clientY);
    }
    if (event.button === 2) {
      // 右は、動かさずに離したらメニュー。ドラッグしたかどうかをここで見張る
      rightDown = true;
      rightMoved = false;
      menuPending = false;
      rightX = event.clientX;
      rightY = event.clientY;
    }
    if (mode) return;

    if (event.button === 0) {
      // 付箋など、ビューポート操作より優先したいものに先に渡す
      if (handlers.onPointerDownPre?.(event.clientX, event.clientY, event)) return;
      leftDown = true;
      leftDragging = false;
      startX = event.clientX;
      startY = event.clientY;
    }
  });

  // OrbitControls が canvas に setPointerCapture するため、move / up は
  // window で拾う（capture 中でもイベントは window まで上がってくる）。
  window.addEventListener('pointermove', (event) => {
    if (leftDown) {
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!leftDragging && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        leftDragging = true;
        handlers.onScrubStart?.();
      }
      if (leftDragging) handlers.onScrub?.(dx, canvas.clientWidth);
    }

    if (rightDown && !rightMoved
      && Math.hypot(event.clientX - rightX, event.clientY - rightY) > DRAG_THRESHOLD) rightMoved = true;

    if (nav) {
      if (!nav.moved) {
        // しきい値を越えた地点を起点にする。ここを起点にしないと 4px ぶん飛んでしまう。
        if (Math.hypot(event.clientX - nav.lastX, event.clientY - nav.lastY) > DRAG_THRESHOLD) {
          nav.moved = true;
          nav.lastX = event.clientX;
          nav.lastY = event.clientY;
        }
      } else {
        const dx = event.clientX - nav.lastX;
        const dy = event.clientY - nav.lastY;
        nav.lastX = event.clientX;
        nav.lastY = event.clientY;
        if (dx || dy) handlers.onNavDrag?.(nav.mode, dx, dy, canvas.clientHeight);
      }
    }
  });

  // 右ボタンを押している最中に contextmenu が来たら、ここに控えて離すまで待つ
  let menuPending = false;

  const endNav = (button) => {
    if (!nav || (button !== null && nav.button !== button)) return;
    const mode = nav.mode;
    nav = null;
    handlers.onNavEnd?.(mode);
  };

  const endRight = (event) => {
    if (!rightDown) return;
    rightDown = false;
    if (menuPending) {
      menuPending = false;
      // 動かさずに離したときだけメニューを出す（ドラッグしたなら回転だったので出さない）
      if (!rightMoved && event) handlers.onContextMenu?.(event.clientX, event.clientY);
      rightMoved = false;
    }
  };

  window.addEventListener('pointerup', (event) => {
    endNav(event.button);
    if (event.button === 0) endLeft(true, event);
    else if (event.button === 2) endRight(event);
  });

  window.addEventListener('pointercancel', (event) => {
    if (event.button === 0 || event.pointerType !== 'mouse') endLeft(false, event);
    endRight(null);
    endNav(null);
  });

  // contextmenu の来る順番は OS で違う。
  //   Windows       … 右ボタンを離した後（pointerup の後）に来る。
  //                    直前に右ドラッグしていたかどうかで出し分ける。
  //   Mac / Linux   … 右ボタンを押した瞬間に来る。この時点ではクリックかドラッグか
  //                    分からないので、離すまで待つ（endRight で出す）。
  canvas.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (rightDown) {
      menuPending = true;
      return;
    }
    if (rightMoved) {
      rightMoved = false;
      return;
    }
    handlers.onContextMenu?.(event.clientX, event.clientY);
  });
}
