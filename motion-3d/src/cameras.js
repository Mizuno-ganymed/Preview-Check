/* FBX のカメラを、Maya で見たとおりに使うための道具。
 *
 * - 向き：FBX のカメラは「ノードの +X が見る向き、+Y が上」という決まり。three.js の
 *   カメラは -Z を見るので、FBXLoader が作ったカメラをそのまま使うと 90 度横を向く。
 *   そこで、FBX のカメラノードの下に向きを直した「見るためのカメラ」を付けて、そちらを使う。
 * - 画角：FBXLoader はフィルム幅を 35mm と決め打ちして焦点距離から画角を出す。
 *   Maya の既定は 36mm（1.417 インチ）なので、ファイルに書かれたフィルムの大きさから出し直す。
 * - アイコン：カメラの位置と向きを、ビュー上に線で描く。
 */
import * as THREE from 'three';

const INCH = 25.4;
const ICON_COLOR = 0xffc24a;

/** FBXLoader が控えたカメラの情報から、レンズ（mm）を取り出す。足りなければ null */
function lensOf(node) {
  const info = node.userData.fbxCamera;
  if (!info) return null;
  const focal = Number(info.focalLength);
  const w = Number(info.filmWidth) * INCH;
  const h = Number(info.filmHeight) * INCH;
  if (!(focal > 0) || !(w > 2 && w < 300)) return null;
  return {
    focalLength: focal,
    filmWidth: w,
    filmHeight: h > 2 && h < 300 ? h : w / 1.5,
    gateFit: Number(info.gateFit),
  };
}

/**
 * 画面の縦横比に合わせた縦の画角（度）。
 * Maya の「解像度ゲートに合わせる」と同じ決め方：
 *   塗りつぶし（既定）… 画面がフィルムより横長なら横を合わせ、縦長なら縦を合わせる
 *   水平 / 垂直        … いつもそちらを合わせる
 *   オーバースキャン    … 塗りつぶしの逆
 */
export function verticalFov(lens, aspect) {
  const filmAspect = lens.filmWidth / lens.filmHeight;
  let horizontal = aspect >= filmAspect;            // 塗りつぶし
  if (lens.gateFit === 1) horizontal = false;       // 垂直
  else if (lens.gateFit === 2) horizontal = true;   // 水平
  else if (lens.gateFit === 4) horizontal = !horizontal;   // オーバースキャン
  const extent = horizontal ? lens.filmWidth / aspect : lens.filmHeight;
  return THREE.MathUtils.radToDeg(2 * Math.atan(extent / (2 * lens.focalLength)));
}

/** FBX のカメラノードの下に、向きと画角を直した「見るためのカメラ」を付けて返す */
export function makeViewCamera(node) {
  const view = new THREE.PerspectiveCamera(node.fov, node.aspect, node.near, node.far);
  view.name = node.name;
  view.rotation.y = -Math.PI / 2;      // ノードの +X が、カメラの見る向き（-Z）になる
  view.userData.mcView = true;         // 自分で足したカメラの印（FBX のカメラとして数えない）
  const lens = lensOf(node);
  if (lens) {
    view.userData.lens = lens;
    view.fov = verticalFov(lens, view.aspect);
  }
  view.updateProjectionMatrix();
  node.add(view);
  return view;
}

/** root の下にある FBX のカメラ（自分で足した「見るためのカメラ」は除く） */
export function findFbxCameras(root) {
  const found = [];
  root.traverse((o) => { if (o.isCamera && !o.userData.mcView) found.push(o); });
  return found;
}

function labelSprite(text) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = '600 28px system-ui, sans-serif';
  ctx.font = font;
  canvas.width = Math.min(Math.ceil(ctx.measureText(text).width) + 20, 512);
  canvas.height = 40;
  ctx.font = font;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffd98a';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 10, 21, canvas.width - 20);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
  sprite.scale.set(0.5 * canvas.width / canvas.height, 0.5, 1);
  sprite.position.set(0, 0.95, 0.4);
  sprite.renderOrder = 12;
  return sprite;
}

/**
 * カメラのアイコン。大きさ 1 で作るので、置く側で scale を掛ける。
 * 原点がレンズの位置、-Z が見る向き、+Y が上（three.js のカメラと同じ）。
 */
export function makeCameraIcon(view, name) {
  const tan = Math.tan(THREE.MathUtils.degToRad(view.fov) / 2);
  const d = 0.7;                                   // 画角を表す四角までの距離
  const hh = Math.min(tan * d, 1.2);
  const hw = Math.min(hh * view.aspect, 2);
  const pts = [];
  const line = (a, b) => pts.push(...a, ...b);
  const loop = (c) => c.forEach((p, i) => line(p, c[(i + 1) % c.length]));

  // 本体（レンズの後ろの箱）
  const bx = 0.28, by = 0.22, z0 = 0.12, z1 = 0.85;
  const front = [[-bx, -by, z0], [bx, -by, z0], [bx, by, z0], [-bx, by, z0]];
  const back = front.map(([x, y]) => [x, y, z1]);
  loop(front); loop(back);
  front.forEach((p, i) => line(p, back[i]));
  // 画角（レンズから広がる四角すい）
  const far = [[-hw, -hh, -d], [hw, -hh, -d], [hw, hh, -d], [-hw, hh, -d]];
  loop(far);
  far.forEach((p) => line([0, 0, 0], p));
  // 上の印（三角）
  line([-0.12, by, 0.35], [0.12, by, 0.35]);
  line([-0.12, by, 0.35], [0, by + 0.2, 0.35]);
  line([0.12, by, 0.35], [0, by + 0.2, 0.35]);

  const group = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const body = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color: ICON_COLOR, depthTest: false, transparent: true,
  }));
  body.renderOrder = 11;
  group.add(body);

  // 見ている向きを長い線で（どこを狙っているかが分かる）
  const rayGeo = new THREE.BufferGeometry();
  rayGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, -d, 0, 0, -30], 3));
  const ray = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({
    color: ICON_COLOR, depthTest: false, transparent: true, opacity: 0.35,
  }));
  ray.renderOrder = 11;
  group.add(ray);

  group.add(labelSprite(name));
  group.visible = false;
  return group;
}

export function disposeCameraIcon(icon) {
  icon.removeFromParent();
  icon.traverse((o) => {
    o.geometry?.dispose();
    if (o.material) { o.material.map?.dispose(); o.material.dispose(); }
  });
}
