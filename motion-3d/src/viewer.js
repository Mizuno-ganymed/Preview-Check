import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { verticalFov } from './cameras.js';

const VIEW_DIRS = {
  persp: new THREE.Vector3(0.9, 0.5, 1.5),
  front: new THREE.Vector3(0, 0, 1),
  back:  new THREE.Vector3(0, 0, -1),
  left:  new THREE.Vector3(-1, 0, 0),
  right: new THREE.Vector3(1, 0, 0),
  top:   new THREE.Vector3(0, 1, 0.0001),
};

const _dir = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _right = new THREE.Vector3();
const _q = new THREE.Quaternion();
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/** 真上 / 真下を越えて反転しないよう、極の手前で止める余裕（rad） */
const POLE_EPS = 0.02;

const CHECKER_PX = 64;

/** 市松模様を描き直す。明るい方が指定色、暗い方はその 0.62 倍 */
function drawChecker(canvas, baseHex) {
  const c = new THREE.Color(baseHex);
  const light = `#${c.getHexString()}`;
  const dark = `#${c.clone().multiplyScalar(0.62).getHexString()}`;
  const g = canvas.getContext('2d');
  const h = CHECKER_PX / 2;
  g.fillStyle = light;
  g.fillRect(0, 0, CHECKER_PX, CHECKER_PX);
  g.fillStyle = dark;
  g.fillRect(0, 0, h, h);
  g.fillRect(h, h, h, h);
}

/** 市松模様のテクスチャを作る */
function makeCheckerTexture(baseHex) {
  const cv = document.createElement('canvas');
  cv.width = CHECKER_PX;
  cv.height = CHECKER_PX;
  drawChecker(cv, baseHex);

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 見やすい刻み幅（1 / 2 / 5 の系列）に丸める */
function niceStep(v) {
  if (!(v > 0) || !isFinite(v)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

/**
 * 3D ビューポート。シーン・カメラ・ライト・床/グリッドなどの
 * 「モデルに依存しない」部分をまとめて持つ。
 */
export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;

    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, preserveDrawingBuffer: true, alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    // 背景は「単色」か「HDRI」のどちらか。色は覚えておいて切り替えで戻せるようにする
    this.bgColor = new THREE.Color('#232830');
    this.envTexture = null;          // 等距円筒のまま（背景表示用）
    this.envMap = null;              // PMREM 済み（照明用）
    this.showEnvBackground = false;
    this.scene.background = this.bgColor;

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    this.camera.position.set(120, 120, 240);
    // ニア / ファー（描く範囲の手前と奥）。自動（モデルの大きさから決める）か、手で決めた値
    this.clipAuto = { near: this.camera.near, far: this.camera.far };
    this.clipManual = null;
    this.onClipChange = null;

    this.controls = new OrbitControls(this.camera, canvas);
    // ダンピングを切って、マウスを止めたらその場で止まるようにする。
    // 回転は自前処理で慣性なしなので、パンとズームだけ滑るのは気持ち悪い。
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    // 左ボタンはボーン選択 / スクラブ、右ボタンは「カーソル位置を中心にした回転」を
    // 自前で処理する。中ドラッグのパンも、操作の切り替え（Maya / Blender）があるので
    // 自前（viewportInput.js）。OrbitControls に任せるのはホイールとタッチだけ。
    this.controls.mouseButtons = { LEFT: null, MIDDLE: null, RIGHT: null };

    // --- ライト ------------------------------------------------------
    this.hemi = new THREE.HemisphereLight(0xbcd2ff, 0x2a2f38, 1.0);
    this.scene.add(this.hemi);

    this.key = new THREE.DirectionalLight(0xffffff, 2.2);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0009;
    this.scene.add(this.key);
    this.scene.add(this.key.target);

    this.fill = new THREE.DirectionalLight(0xffffff, 0.45);
    this.fill.position.set(-1, 0.5, -1);
    this.scene.add(this.fill);

    // --- ワールド（グリッド・床・軸） --------------------------------
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.models = new THREE.Group();
    this.scene.add(this.models);
    this.gizmos = new THREE.Group();     // ボーンマーカー / トレイルなど
    this.scene.add(this.gizmos);

    this.grid = null;
    this.ground = null;
    this.axes = null;
    this.unit = 100;                     // 代表寸法（モデルの高さ相当）
    this.center = new THREE.Vector3();
    this.groundY = 0;
    this.lightAzimuth = 45;
    this.gridStep = 10;

    // --- Y=0 の平面（足のめり込み確認用） ----------------------------
    // 半透明・深度書き込みなしで重ねるので、平面より下に潜った部分だけが
    // 色かぶりして見える。world の子にしてあるのでピッキングでは拾わない。
    this.planeChecker = makeCheckerTexture('#828282');   // グレー 130

    // 平面は非常に広く、市松を何百回も繰り返すので、遠景では 1 ピクセルに
    // 大量のテクセルが詰まってモアレ（ちらつき）になる。異方性フィルタでも
    // 追いつかないため、カメラからの距離でフェードアウトさせて
    // アンダーサンプリングになる領域をそもそも描かないようにする。
    const planeMat = new THREE.MeshBasicMaterial({
      map: this.planeChecker,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false,
      // 影用の床(groundY)やグリッドとほぼ同じ高さに来るので、遠方では
      // 深度差が量子化幅を下回って描かれたり消えたりする。手前側へ
      // わずかにバイアスをかけて、常にこちらが勝つようにする。
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this._planeFade = null;
    planeMat.onBeforeCompile = (shader) => {
      shader.uniforms.uFadeStart = { value: 1000 };
      shader.uniforms.uFadeEnd = { value: 4000 };

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
varying vec3 vFadeWorld;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
vFadeWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`);

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vFadeWorld;
uniform float uFadeStart;
uniform float uFadeEnd;`)
        .replace('#include <map_fragment>', `#include <map_fragment>
diffuseColor.a *= 1.0 - smoothstep( uFadeStart, uFadeEnd, length( vFadeWorld.xz - cameraPosition.xz ) );`);

      this._planeFade = shader.uniforms;
    };

    this.originPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), planeMat);
    this.originPlane.rotation.x = -Math.PI / 2;
    this.originPlane.renderOrder = 5;
    this.originPlane.visible = false;
    this.originPlane.frustumCulled = false;
    this.world.add(this.originPlane);

    // --- 背景の市松ボックス（前後左右の 4 面だけ） --------------------
    this.checker = makeCheckerTexture('#828282');        // グレー 130
    const wallMat = new THREE.MeshBasicMaterial({ map: this.checker, side: THREE.BackSide });
    const noneMat = new THREE.MeshBasicMaterial({ visible: false });
    // BoxGeometry のマテリアル順は +X, -X, +Y, -Y, +Z, -Z。上下は出さない。
    this.backdrop = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      [wallMat, wallMat, noneMat, noneMat, wallMat, wallMat],
    );
    this.backdrop.visible = false;
    this.backdrop.frustumCulled = false;
    this.backdropScale = 1.5;
    // 市松のマス目はワールド単位で指定する（モデルの寸法には追従しない）
    this.backdropCell = 100;
    this.planeCell = 100;
    this.world.add(this.backdrop);

    // 遠景の市松がちらつかないように異方性フィルタを最大にする
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    this.checker.anisotropy = aniso;
    this.planeChecker.anisotropy = aniso;

    this.buildHelpers(100, new THREE.Vector3(), 0);

    // --- ピッキング用（GPU 深度読み戻し） ----------------------------
    // カーソル下の 1 ピクセルだけを深度で描いて読み戻す。CPU の
    // レイキャストと違いモデルの三角形数に依存しないので、
    // スキニング済みの重いキャラクターでも一定コストで求まる。
    this._depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.BasicDepthPacking });
    this._pickTarget = null;
    this._pickBuffer = new Float32Array(4);
    this._viewInverse = new THREE.Matrix4();
    this._gpuPickAvailable = null;   // 未判定
    this._size = new THREE.Vector2();
    this._clearColor = new THREE.Color();

    // --- 回転中心のマーカー ------------------------------------------
    // gizmos の下に置くとピッキングの深度パスから外れる（自分を拾わない）
    this.pivotMarker = new THREE.Group();
    const pivotDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.3, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xff3b6b, depthTest: false, transparent: true }),
    );
    const pivotCross = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0),
        new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 1),
      ]),
      new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }),
    );
    pivotDot.renderOrder = 21;
    pivotCross.renderOrder = 20;
    this.pivotMarker.add(pivotCross, pivotDot);
    this.pivotMarker.visible = false;
    this.pivotMarker.frustumCulled = false;
    this.gizmos.add(this.pivotMarker);

    this.outputAspect = null;   // 録画する範囲のアスペクト比
    this._capturing = null;

    // 実際に描画に使うカメラ。FBX 内のカメラに切り替えられる。
    // this.camera は「自由に動かせるカメラ」で、OrbitControls はこちらに紐づく。
    this.activeCamera = this.camera;
    this.onBeforeRender = null;          // 描く直前に呼ぶ（カメラアイコンの位置合わせなど）

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(canvas.parentElement);
    this.resize();
  }

  /** 浮動小数のレンダーターゲットが使えるか（WebGL2 + EXT_color_buffer_float） */
  get gpuPickAvailable() {
    if (this._gpuPickAvailable === null) {
      const gl = this.renderer.getContext();
      this._gpuPickAvailable = !!(gl && gl.getExtension('EXT_color_buffer_float'));
      if (this._gpuPickAvailable) {
        this._pickTarget = new THREE.WebGLRenderTarget(1, 1, {
          type: THREE.FloatType,
          format: THREE.RGBAFormat,
          depthBuffer: true,
          stencilBuffer: false,
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
        });
      }
    }
    return this._gpuPickAvailable;
  }

  /**
   * 画面上の一点に写っているモデル表面のワールド座標を返す。
   * モデル（this.models）以外は伏せて描くので、グリッドやギズモは拾わない。
   * 何も写っていなければ null。
   *
   * @param {number} clientX
   * @param {number} clientY
   * @returns {THREE.Vector3|null}
   */
  pickModelPoint(clientX, clientY) {
    if (!this.gpuPickAvailable) return null;

    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;

    this.renderer.getSize(this._size);
    const w = Math.max(Math.round(this._size.x), 1);
    const h = Math.max(Math.round(this._size.y), 1);
    const px = Math.min(Math.floor(nx * w), w - 1);
    const py = Math.min(Math.floor(ny * h), h - 1);

    // --- 状態を退避してモデルだけの深度を 1x1 に描く
    const prevBackground = this.scene.background;
    const prevWorld = this.world.visible;
    const prevGizmos = this.gizmos.visible;
    const prevTarget = this.renderer.getRenderTarget();
    const prevClear = this.renderer.getClearColor(this._clearColor).getHex();
    const prevClearAlpha = this.renderer.getClearAlpha();

    this.scene.background = null;      // 背景色でクリアされるとヒット判定が潰れる
    this.world.visible = false;
    this.gizmos.visible = false;
    this.scene.overrideMaterial = this._depthMaterial;

    const cam = this.activeCamera;
    cam.setViewOffset(w, h, px, py, 1, 1);
    this.renderer.setRenderTarget(this._pickTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, cam);
    this.renderer.readRenderTargetPixels(this._pickTarget, 0, 0, 1, 1, this._pickBuffer);

    // --- 復帰
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.setClearColor(prevClear, prevClearAlpha);
    cam.clearViewOffset();
    this.scene.overrideMaterial = null;
    this.world.visible = prevWorld;
    this.gizmos.visible = prevGizmos;
    this.scene.background = prevBackground;

    // MeshDepthMaterial は BasicDepthPacking だと rgb = 1 - 深度、a = 不透明度。
    // クリア値は a = 0 なので、そこで「何も写っていない」を見分ける。
    if (this._pickBuffer[3] < 0.5) return null;

    const ndcZ = (1 - this._pickBuffer[0]) * 2 - 1;
    // unproject(cam) は cam.matrixWorld を使うが、three.js はカメラのスケールを無視して
    // ビュー行列を作る。スケールの付いた親（Maya のロケーター等）の下のカメラでは点が
    // 遠くへずれるので、描画に使ったビュー行列の逆で戻す。
    return new THREE.Vector3(nx * 2 - 1, -(ny * 2 - 1), ndcZ)
      .applyMatrix4(cam.projectionMatrixInverse)
      .applyMatrix4(this._viewInverse.copy(cam.matrixWorldInverse).invert());
  }

  /** モデルの大きさに合わせてグリッド・床・軸・影の範囲を作り直す */
  buildHelpers(unit, center, groundY) {
    this.unit = Math.max(unit, 1e-3);
    this.center.copy(center);
    this.groundY = groundY;

    const showGrid = this.grid ? this.grid.visible : true;
    const showAxes = this.axes ? this.axes.visible : false;
    const showGround = this.ground ? this.ground.visible : true;

    for (const o of [this.grid, this.ground, this.axes]) {
      if (!o) continue;
      this.world.remove(o);
      o.geometry?.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    }

    this.gridStep = niceStep(this.unit / 10);
    const half = this.gridStep * 10;

    this.grid = new THREE.GridHelper(half * 2, 20, 0x7d8ea6, 0x3b434f);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.85;
    this.grid.visible = showGrid;
    // 背景の FBX の地面が、床と同じ高さ（モデルのいちばん低い所）に来ることが多い。
    // ぴったり重なると、描かれたり消えたりしてちらつくので、グリッドの線はごくわずかに浮かせ、
    // 影を受ける床は手前側へバイアスをかけて、常にこちらが勝つようにする。
    this.grid.position.y = this.unit * 2e-4;
    this.world.add(this.grid);

    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(half * 4, half * 4),
      new THREE.ShadowMaterial({
        opacity: 0.32, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.visible = showGround;
    this.world.add(this.ground);

    this.axes = new THREE.AxesHelper(this.unit * 0.5);
    this.axes.visible = showAxes;
    this.world.add(this.axes);

    this.world.position.set(center.x, groundY, center.z);
    this.updateOverlays();
    this.updateLight();
  }

  /** 市松のマス目（ワールド単位） */
  get planeCellSize() { return this.planeCell; }
  get backdropCellSize() { return this.backdropCell; }

  /** Y=0 平面と背景ボックスの大きさ・位置をモデルの寸法に合わせる */
  updateOverlays() {
    // world 自体が (center.x, groundY, center.z) にあるので、
    // ワールドの Y=0 に置くにはローカルで -groundY ぶん戻す。
    const span = this.unit * 40;
    this.originPlane.scale.set(span, span, 1);
    this.originPlane.position.set(0, -this.groundY, 0);
    // 市松テクスチャの 1 タイルには 2x2 マス入っている。
    // 「1 マス = planeCellSize」にするには繰り返し回数をその半分にする。
    // 整数に丸めるとマスの実寸がずれるので、端数のまま使う
    // （継ぎ目は平面の縁にしか出ず、そこはフェードで消える）。
    const pn = Math.max(0.5, span / (this.planeCellSize * 2));
    this.planeChecker.repeat.set(pn, pn);

    const s = this.unit * 4 * this.backdropScale;
    this.backdrop.scale.set(s, s, s);
    this.backdrop.position.set(0, s / 2, 0);   // 床から立ち上げる
    const bn = Math.max(0.5, s / (this.backdropCellSize * 2));
    this.checker.repeat.set(bn, bn);
  }

  setOriginPlaneVisible(on) { this.originPlane.visible = !!on; }
  setBackdropVisible(on) { this.backdrop.visible = !!on; }

  setBackdropScale(v) {
    this.backdropScale = v;
    this.updateOverlays();
  }

  setBackdropCellSize(v) {
    this.backdropCell = Math.max(v, 1e-3);
    this.updateOverlays();
  }

  setPlaneCellSize(v) {
    this.planeCell = Math.max(v, 1e-3);
    this.updateOverlays();
  }

  setBackdropColor(hex) {
    drawChecker(this.checker.image, hex);
    this.checker.needsUpdate = true;
  }

  setPlaneColor(hex) {
    drawChecker(this.planeChecker.image, hex);
    this.planeChecker.needsUpdate = true;
  }

  updateLight() {
    const d = this.unit * 1.4;
    const a = THREE.MathUtils.degToRad(this.lightAzimuth);
    const el = THREE.MathUtils.degToRad(52);
    const dist = this.unit * 3;

    this.key.position.set(
      this.center.x + Math.sin(a) * Math.cos(el) * dist,
      this.groundY + Math.sin(el) * dist,
      this.center.z + Math.cos(a) * Math.cos(el) * dist,
    );
    this.key.target.position.copy(this.center);
    this.key.target.updateMatrixWorld();

    const cam = this.key.shadow.camera;
    cam.left = -d; cam.right = d; cam.top = d; cam.bottom = -d;
    cam.near = this.unit * 0.05;
    cam.far = dist * 3;
    cam.updateProjectionMatrix();

    this.fill.position.copy(this.center).add(
      new THREE.Vector3(-Math.sin(a) * dist, dist * 0.3, -Math.cos(a) * dist),
    );
    this.fill.target.position.copy(this.center);
    this.fill.target.updateMatrixWorld();
  }

  setLightAzimuth(deg) { this.lightAzimuth = deg; this.updateLight(); }

  setBackground(hex) {
    this.bgColor.set(hex);
    this._applyBackground();
  }

  _applyBackground() {
    this.scene.background = this.showEnvBackground && this.envTexture
      ? this.envTexture
      : this.bgColor;
  }

  /* --- HDRI 環境光 -------------------------------------------------- *
   * scene.environment は Standard だけでなく Phong / Lambert にも効くので、
   * FBX の材質をそのままにしても HDRI で照らされる。
   * ------------------------------------------------------------------ */

  /** .hdr / .exr を読み込んで環境光にする */
  async loadEnvironment(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const loader = ext === 'exr' ? new EXRLoader() : new HDRLoader();
    const url = URL.createObjectURL(file);

    const texture = await new Promise((res, rej) => {
      loader.load(url, res, undefined, () => rej(new Error(`${file.name} を読めませんでした`)));
    }).finally(() => URL.revokeObjectURL(url));

    texture.mapping = THREE.EquirectangularReflectionMapping;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envMap = pmrem.fromEquirectangular(texture).texture;
    pmrem.dispose();

    this.clearEnvironment();
    this.envTexture = texture;
    this.envMap = envMap;
    this.scene.environment = envMap;
    // HDR は 1.0 を超える値を持つので、そのままだと白飛びする
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this._applyBackground();
    return texture.image ? [texture.image.width, texture.image.height] : null;
  }

  clearEnvironment() {
    this.scene.environment = null;
    this.envMap?.dispose();
    this.envTexture?.dispose();
    this.envMap = null;
    this.envTexture = null;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this._applyBackground();
  }

  setEnvIntensity(v) {
    this.scene.environmentIntensity = v;
    this.scene.backgroundIntensity = v;
  }

  setEnvRotation(deg) {
    const rad = THREE.MathUtils.degToRad(deg);
    this.scene.environmentRotation.set(0, rad, 0);
    this.scene.backgroundRotation.set(0, rad, 0);
  }

  setEnvAsBackground(on) {
    this.showEnvBackground = !!on;
    this._applyBackground();
  }
  setShadowEnabled(on) {
    this.renderer.shadowMap.enabled = on;
    if (this.ground) this.ground.visible = on;
    this.key.castShadow = on;
    this.scene.traverse((o) => { if (o.isMesh && o.material) o.material.needsUpdate = true; });
  }

  /** 与えられたバウンディングボックスが画面に収まるようカメラを配置 */
  fit(box, view = 'persp', { keepDirection = false } = {}) {
    if (!box || box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 1e-3);
    const fovR = THREE.MathUtils.degToRad(this.camera.fov * 0.5);
    const dist = (radius / Math.sin(fovR)) * 1.05;

    let dir = (VIEW_DIRS[view] || VIEW_DIRS.persp).clone().normalize();
    if (keepDirection) {
      // 選択にフィット：いま見ている向きのまま寄る。全体の一部に寄るだけなので、
      // 奥（ファー）は変えず、手前（ニア）だけ、寄った先が欠けないように詰める。
      const now = this.camera.position.clone().sub(this.controls.target);
      if (now.lengthSq() > 1e-12) dir = now.normalize();
      this.clipAuto = {
        near: Math.max(Math.min(this.clipAuto.near, (dist - radius) / 4, dist / 20), 0.001),
        far: Math.max(this.clipAuto.far, dist * 4),
      };
    } else {
      this.camera.up.set(0, 1, 0);       // 傾いたままフィットすると見づらいので直す
      // near と far の比が大きいほど深度が粗くなる。ほぼ同じ高さに重なる
      // 平面 / 床 / グリッドを描き分けられるよう、比を 10 万 → 2 万に詰める。
      this.clipAuto = { near: Math.max(radius / 200, 0.001), far: radius * 100 };
    }
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this._applyClip();
    this.controls.target.copy(center);
    this.controls.update();
  }

  /** カメラの向きは保ったまま、注視点だけを平行移動 */
  panBy(delta) {
    this.camera.position.add(delta);
    this.controls.target.add(delta);
  }

  /**
   * 指定した点を中心にカメラを回す。
   *
   * OrbitControls.update() は毎回 camera.lookAt(target) を呼ぶため、
   * 注視点だけを動かすとカメラの向きが変わってしまう（画が飛ぶ）。
   * そこでカメラと注視点を「まとめて」ピボットまわりに剛体回転させる。
   * カメラから注視点へのベクトルも同じ回転を受けるので lookAt は実質何もせず、
   * 画が飛ばないまま、狙った点をぴったり中心にして回せる。
   *
   * @param {THREE.Vector3} pivot 回転の中心（ワールド座標）
   * @param {number} dTheta 水平方向（rad）
   * @param {number} dPhi   垂直方向（rad）
   */
  orbitAroundPivot(pivot, dTheta, dPhi) {
    if (dTheta) {
      _q.setFromAxisAngle(WORLD_UP, -dTheta);
      this._rotateRigid(pivot, _q);
    }

    if (dPhi) {
      // カメラの右方向（水平な軸）まわりに倒す。極を越える分は捨てる。
      _right.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
      _q.setFromAxisAngle(_right, -dPhi);
      this.camera.getWorldDirection(_dir).applyQuaternion(_q);
      const phi = Math.acos(THREE.MathUtils.clamp(_dir.dot(WORLD_UP), -1, 1));
      if (phi > POLE_EPS && phi < Math.PI - POLE_EPS) {
        this._rotateRigid(pivot, _q);
      }
    }
  }

  /** カメラと注視点をピボットまわりに剛体回転させる */
  _rotateRigid(pivot, q) {
    const cam = this.camera;
    cam.position.copy(_tmp.copy(cam.position).sub(pivot).applyQuaternion(q).add(pivot));
    this.controls.target.copy(
      _tmp.copy(this.controls.target).sub(pivot).applyQuaternion(q).add(pivot),
    );
    cam.quaternion.premultiply(q);
    // OrbitControls.update() は毎回 lookAt(target) で向きを作り直す。
    // その基準になる up も一緒に回しておかないとロールが打ち消される。
    cam.up.applyQuaternion(q).normalize();
    cam.updateMatrixWorld(true);
  }

  /** 回転中心のマーカーを出す（画面上の見かけの大きさは一定） */
  showPivot(point) {
    this.pivotMarker.position.copy(point);
    this.pivotMarker.visible = true;
  }

  hidePivot() {
    this.pivotMarker.visible = false;
  }

  _sizePivotMarker() {
    const cam = this.activeCamera;
    const d = cam.position.distanceTo(this.pivotMarker.position);
    const h = Math.max(this.renderer.getSize(this._size).y, 1);
    const worldPerPixel = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov * 0.5)) * d) / h;
    this.pivotMarker.scale.setScalar(worldPerPixel * 9);   // 半径 9px 相当
  }

  /**
   * 出力アスペクト比を固定する（録画する範囲を表す枠になる）。
   * null で解除してビューポート全体を使う。
   */
  setOutputAspect(aspect) {
    this.outputAspect = aspect && isFinite(aspect) && aspect > 0 ? aspect : null;
    this.canvas.classList.toggle('framed', !!this.outputAspect);
    this.resize();
  }

  /**
   * 描画に使うカメラを切り替える。null で自由カメラへ戻す。
   * FBX のカメラは画角や near/far がファイル依存なので、
   * アスペクトと near/far はこちら側に合わせる（切れて見えないように）。
   */
  setActiveCamera(cam) {
    this.activeCamera = cam || this.camera;
    this._applyClip();
    this._syncAspect();
  }

  /** いま使っているニア / ファー（ワールドの単位） */
  get clip() { return this.clipManual || this.clipAuto; }

  /** ニア / ファーを手で決める。null で自動（モデルの大きさから決める）に戻す */
  setClip(near, far) {
    if (near == null || far == null) {
      this.clipManual = null;
    } else {
      const n = Math.max(Number(near) || 0, 1e-4);
      this.clipManual = { near: n, far: Math.max(Number(far) || 0, n * 1.001) };
    }
    this._applyClip();
  }

  _applyClip() {
    const { near, far } = this.clip;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    if (this.activeCamera !== this.camera && this.activeCamera.isPerspectiveCamera) {
      // 親（ロケーターなど）にスケールが掛かったカメラでも、そのままの値でよい
      // （three.js は、カメラのスケールを無視してビュー行列を作る）。
      // 以前はスケールで割っていたため、ニアが 1/10 になって奥の面がちらつきやすかった。
      this.activeCamera.near = near;
      this.activeCamera.far = far;
      this.activeCamera.updateProjectionMatrix();
    }
    if (this.onClipChange) this.onClipChange(this.clip, !!this.clipManual);
  }

  get usingFreeCamera() { return this.activeCamera === this.camera; }

  _syncAspect() {
    const cam = this.activeCamera;
    if (cam !== this.camera && cam.isPerspectiveCamera) {
      cam.aspect = this.camera.aspect;
      // フィルムの大きさが分かるカメラは、縦横比が変わるたびに画角を出し直す（Maya と同じ決め方）
      if (cam.userData.lens) cam.fov = verticalFov(cam.userData.lens, cam.aspect);
      cam.updateProjectionMatrix();
    }
  }

  resize() {
    if (this._capturing) return;   // 録画中はバッファサイズを触らせない

    const parent = this.canvas.parentElement;
    const pw = Math.max(parent.clientWidth, 1);
    const ph = Math.max(parent.clientHeight, 1);

    let w = pw;
    let h = ph;
    if (this.outputAspect) {
      // 指定アスペクトで一番大きく収まる矩形にする（レターボックス）
      if (pw / ph > this.outputAspect) w = Math.round(ph * this.outputAspect);
      else h = Math.round(pw / this.outputAspect);
    }

    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._syncAspect();
  }

  /** 録画中だけ、描画バッファを出力解像度そのものにする */
  beginCapture(w, h) {
    this._capturing = { pixelRatio: this.renderer.getPixelRatio() };
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._syncAspect();
  }

  endCapture() {
    const prev = this._capturing;
    this._capturing = null;
    this.renderer.setPixelRatio(prev ? prev.pixelRatio : Math.min(window.devicePixelRatio || 1, 2));
    this.resize();
  }

  render() {
    const cam = this.activeCamera;
    if (this.onBeforeRender) this.onBeforeRender();
    if (cam === this.camera) this.controls.update();
    if (this.pivotMarker.visible) this._sizePivotMarker();
    if (this._planeFade && this.originPlane.visible) {
      // 寄れば狭く、引けば広く。見かけの密度が一定になるので
      // どの距離でもモアレが出ない。
      const d = cam === this.camera
        ? cam.position.distanceTo(this.controls.target)
        : Math.max(cam.position.distanceTo(this.center), this.unit);
      this._planeFade.uFadeStart.value = d * 1.5;
      this._planeFade.uFadeEnd.value = d * 6;
    }
    this.renderer.render(this.scene, cam);
  }

  screenshot(filename) {
    this.render();
    const url = this.renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}
