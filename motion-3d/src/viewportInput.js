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
 * 左右どちらのボタンも「クリック」と「ドラッグ」を距離のしきい値で
 * 区別する。OrbitControls に任せているのは中ドラッグとホイールだけなので、
 * 左右の処理はすべてここで面倒を見る。
 */

const DRAG_THRESHOLD = 4; // px

export function setupViewportInput(canvas, handlers = {}) {
  let leftDown = false;
  let leftDragging = false;
  let startX = 0;
  let startY = 0;

  let rightDown = false;
  let rightMoved = false;
  let rightX = 0;
  let rightY = 0;
  let rightLastX = 0;
  let rightLastY = 0;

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

    if (event.button === 0) {
      // 付箋など、ビューポート操作より優先したいものに先に渡す
      if (handlers.onPointerDownPre?.(event.clientX, event.clientY, event)) return;
      leftDown = true;
      leftDragging = false;
      startX = event.clientX;
      startY = event.clientY;
    } else if (event.button === 2) {
      rightDown = true;
      rightMoved = false;
      menuPending = false;
      rightX = event.clientX;
      rightY = event.clientY;
      // 回転の中心をカーソル位置から決めさせる。OrbitControls は押した時点では
      // 開始座標を控えるだけで、実際の回転計算は update() なので、ここで
      // target を差し替えても間に合う（カメラは動かないので画が飛ばない）。
      handlers.onRightDown?.(event.clientX, event.clientY);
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

    if (rightDown) {
      if (!rightMoved) {
        // しきい値を越えた地点を起点にする。ここを起点にしないと
        // 回転が 4px ぶん飛んでしまう。
        if (Math.hypot(event.clientX - rightX, event.clientY - rightY) > DRAG_THRESHOLD) {
          rightMoved = true;
          rightLastX = event.clientX;
          rightLastY = event.clientY;
        }
      } else {
        const dx = event.clientX - rightLastX;
        const dy = event.clientY - rightLastY;
        rightLastX = event.clientX;
        rightLastY = event.clientY;
        if (dx || dy) handlers.onRightDrag?.(dx, dy, canvas.clientHeight);
      }
    }
  });

  // 右ボタンを押している最中に contextmenu が来たら、ここに控えて離すまで待つ
  let menuPending = false;

  const endRight = (event) => {
    if (!rightDown) return;
    rightDown = false;
    handlers.onRightUp?.();
    if (menuPending) {
      menuPending = false;
      // 動かさずに離したときだけメニューを出す（ドラッグしたなら回転だったので出さない）
      if (!rightMoved && event) handlers.onContextMenu?.(event.clientX, event.clientY);
      rightMoved = false;
    }
  };

  window.addEventListener('pointerup', (event) => {
    if (event.button === 0) endLeft(true, event);
    else if (event.button === 2) endRight(event);
  });

  window.addEventListener('pointercancel', (event) => {
    if (event.button === 0 || event.pointerType !== 'mouse') endLeft(false, event);
    endRight(null);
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
