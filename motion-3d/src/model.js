import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { addLensTracks, isLensTrack } from './cameras.js';

/* ------------------------------------------------------------------ *
 * テクスチャ解決
 *   ローカルの FBX を直接読む場合、FBX が保持しているテクスチャパスは
 *   ブラウザからは解決できない。ユーザーが一緒にドロップした画像を
 *   ファイル名で引き当てる。見つからないものは白 1px に差し替えて
 *   404 のノイズを防ぎつつ「不足テクスチャ」として記録する。
 *   白（不透明）なのは、map は材質の色に掛け算されるため。白なら色が変わらない。
 * ------------------------------------------------------------------ */
const BLANK_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=';

/** 時刻の比較に使う小さな幅（秒） */
const TIME_EPS = 1e-6;

const textureURLs = new Map();      // 小文字ファイル名 -> objectURL
export const missingTextures = new Set();

export function registerTextureFile(file) {
  textureURLs.set(file.name.toLowerCase(), URL.createObjectURL(file));
}

export function knownTextureNames() {
  return [...textureURLs.keys()];
}

const manager = new THREE.LoadingManager();
manager.setURLModifier((url) => {
  if (!url || url.startsWith('blob:') || url.startsWith('data:')) return url;
  const base = url.split(/[\\/]/).pop().toLowerCase();
  const hit = textureURLs.get(base);
  if (hit) return hit;
  missingTextures.add(base);
  return BLANK_PNG;
});

/* ------------------------------------------------------------------ *
 * FBX 読み込み
 * ------------------------------------------------------------------ */
export async function parseFBX(file) {
  const buffer = await file.arrayBuffer();
  const loader = new FBXLoader(manager);
  const root = loader.parse(buffer, '');
  if (!root.name) root.name = file.name.replace(/\.fbx$/i, '');
  // 中身の無いクリップ（FBX が持つ空の Take など）は一覧を汚すだけなので除外
  const loaded = root.animations || [];
  addLensTracks(root, loaded);          // カメラのズーム（焦点距離のキー）をクリップに足す
  const animations = loaded
    .map((c) => fixClip(c))
    .filter((c) => c.tracks.length > 0 && c.duration > 0);
  root.animations = animations;
  return { root, animations };
}

/** duration が 0 のクリップをトラックの最大時刻から補正する */
function fixClip(clip) {
  if (clip.duration > 0) return clip;
  let max = 0;
  for (const t of clip.tracks) {
    if (t.times.length) max = Math.max(max, t.times[t.times.length - 1]);
  }
  clip.duration = max;
  return clip;
}

/* ------------------------------------------------------------------ *
 * 解析
 * ------------------------------------------------------------------ */
export function analyze(root) {
  let meshes = 0, skinned = 0, vertices = 0, triangles = 0, bones = 0, curves = 0, cameras = 0;
  const materials = new Set();
  const textures = new Set();

  root.traverse((o) => {
    if (o.isBone) bones++;
    if (o.isLine) curves++;        // FBX の NurbsCurve（リグのコントローラ形状など）
    if (o.isCamera && !o.userData.mcView) cameras++;
    if (!o.isMesh) return;
    meshes++;
    if (o.isSkinnedMesh) skinned++;
    const g = o.geometry;
    if (g) {
      const pos = g.getAttribute('position');
      if (pos) vertices += pos.count;
      triangles += (g.index ? g.index.count : pos ? pos.count : 0) / 3;
    }
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      materials.add(m);
      for (const k of ['map', 'normalMap', 'specularMap', 'emissiveMap', 'aoMap', 'bumpMap']) {
        if (m[k]) textures.add(m[k]);
      }
    }
  });

  return {
    meshes, skinned, vertices,
    triangles: Math.round(triangles),
    bones,
    curves,
    cameras,
    materials: materials.size,
    textures: textures.size,
  };
}

/** ボーン一覧。ボーンが 1 本も無い FBX では、メッシュ以外のノードで代用する */
export function collectBones(root) {
  const bones = [];
  root.traverse((o) => { if (o.isBone) bones.push(o); });
  if (bones.length) return bones;

  const nodes = [];
  root.traverse((o) => { if (o !== root && !o.isMesh) nodes.push(o); });
  return nodes;
}

/** 親をたどってボーンでない親を持つ最初のボーンをルートとみなす */
export function findRootBone(bones) {
  for (const b of bones) {
    if (!b.parent || !bones.includes(b.parent)) return b;
  }
  return bones[0] || null;
}

/* ------------------------------------------------------------------ *
 * ボーン名の正規化とトラックのリターゲット
 * ------------------------------------------------------------------ */
const PREFIXES = /^(mixamorig|character1|bip001|bip01|biped|bip|valvebiped|ce_|b_)/;

export function normalizeBoneName(name) {
  let n = String(name || '');
  const cut = Math.max(n.lastIndexOf(':'), n.lastIndexOf('|'));
  if (cut >= 0) n = n.slice(cut + 1);
  n = n.toLowerCase().replace(/[^a-z0-9]/g, '');
  const stripped = n.replace(PREFIXES, '');
  return stripped || n || String(name || '').toLowerCase();
}

function parseTrackName(trackName) {
  try {
    const r = THREE.PropertyBinding.parseTrackName(trackName);
    return { node: r.nodeName, prop: r.propertyName };
  } catch {
    const i = trackName.lastIndexOf('.');
    return { node: trackName.slice(0, i), prop: trackName.slice(i + 1) };
  }
}

/**
 * クリップ内のノード名を、対象スケルトンのボーン名へ対応付ける。
 * @returns {{pairs: Map<string,string>, missing: string[], nodes: string[]}}
 */
export function matchTracks(clip, boneNames, loose) {
  const exact = new Set(boneNames);
  const looseMap = new Map();
  if (loose) {
    for (const b of boneNames) {
      const k = normalizeBoneName(b);
      if (!looseMap.has(k)) looseMap.set(k, b);
    }
  }

  const pairs = new Map();
  const missing = [];
  const nodes = [];
  const seen = new Set();

  for (const t of clip.tracks) {
    if (isLensTrack(t)) continue;      // カメラのズームは骨ではないので、照合の対象外
    const { node } = parseTrackName(t.name);
    if (seen.has(node)) continue;
    seen.add(node);
    nodes.push(node);

    let hit = exact.has(node) ? node : undefined;
    if (!hit && loose) hit = looseMap.get(normalizeBoneName(node));
    if (hit) pairs.set(node, hit);
    else missing.push(node);
  }
  return { pairs, missing, nodes };
}

/**
 * 対象スケルトン向けにトラック名を書き換えたクリップを作る。
 * mode: 'all' | 'rot-root' | 'rot'
 */
export function retargetClip(clip, boneNames, { loose = true, mode = 'rot-root', rootBoneName = null } = {}) {
  const match = matchTracks(clip, boneNames, loose);
  const tracks = [];
  let droppedPosition = 0;
  let droppedScale = 0;

  for (const t of clip.tracks) {
    // カメラのズームは、カメラそのものを指しているので、名前を書き換えずにそのまま残す
    if (isLensTrack(t)) { tracks.push(t.clone()); continue; }
    const { node, prop } = parseTrackName(t.name);
    const target = match.pairs.get(node);
    if (!target) continue;

    if (mode !== 'all') {
      if (prop === 'scale') { droppedScale++; continue; }
      if (prop === 'position') {
        const keepRoot = mode === 'rot-root' && rootBoneName && target === rootBoneName;
        if (!keepRoot) { droppedPosition++; continue; }
      }
    }

    const nt = t.clone();
    nt.name = `${target}.${prop}`;
    tracks.push(nt);
  }

  const out = new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
  return { clip: out, match, droppedPosition, droppedScale };
}

/* ------------------------------------------------------------------ *
 * アクター（シーンに置かれたモデル 1 体）
 * ------------------------------------------------------------------ */
let actorSeq = 0;

export class Actor {
  constructor(root, name) {
    this.id = `actor-${++actorSeq}`;
    this.name = name;
    this.root = root;
    this.mixer = new THREE.AnimationMixer(root);
    this.action = null;
    this.clipLabel = '';
    this.visible = true;
    this.offsetX = 0;
    this.dynamics = null;     // SpringBones（揺れもの）。無ければアニメーションそのまま
    this.layer = null;        // AnimLayer（アニメーションレイヤ）。使うまで作らない
    this.ik = null;           // ActorIK（腕と足の IK）。使うまで作らない

    this.bones = collectBones(root);
    this.boneNames = this.bones.map((b) => b.name);
    this.rootBone = findRootBone(this.bones);
    this.rootBoneName = this.rootBone ? this.rootBone.name : null;

    // 本物のボーンが無いもの（背景・小物の xxx_bg.fbx や、カメラだけの FBX）。
    // 動くのは骨ではなくメッシュやグループそのものなので、アニメーションの当て先には
    // いちばん上のノードとメッシュも含める（骨のあるモデルは、今までどおり骨だけ）。
    this.noSkeleton = !this.bones.some((b) => b.isBone);
    this.trackTargets = this.boneNames;
    if (this.noSkeleton) {
      const names = new Set();
      root.traverse((o) => { if (o.name) names.add(o.name); });
      this.trackTargets = [...names];
    }

    // FBX の GlobalSettings.UnitScaleFactor は「1 単位が何 cm か」。
    // cm で作られたファイルなら 1、m なら 100。無ければ cm とみなす。
    this.cmPerUnit = Number(root.userData?.unitScaleFactor) || 1;

    root.updateMatrixWorld(true);
    this.basePosition = root.position.clone();

    // バインドポーズ（クリップ解除時に戻すため）
    this.restPose = this.bones.map((b) => ({
      bone: b,
      p: b.position.clone(),
      q: b.quaternion.clone(),
      s: b.scale.clone(),
    }));

    this.hasMesh = false;
    root.traverse((o) => {
      if (o.isMesh) {
        this.hasMesh = true;
        o.castShadow = true;
        o.receiveShadow = false;
        o.frustumCulled = false;   // スキニングでカリングが誤爆するのを防ぐ

        if (o.isSkinnedMesh) {
          // SkinnedMesh.raycast はキャッシュしたバウンディング球でレイを足切りする。
          // その球はバインドポーズのまま更新されないので、腕を伸ばした姿勢などで
          // 当たり判定が消える。余裕を持たせた球に差し替えて足切りを実質無効化する。
          // （frustumCulled は false にしてあるので描画側への影響はない）
          if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
          const bs = o.geometry.boundingSphere;
          o.boundingSphere = new THREE.Sphere(bs.center.clone(), bs.radius * 3);
        }
      }
    });

    // カメラだけの FBX（メッシュも本物のボーンも無い）。Maya の書き出しスクリプトの
    // xxx_camera.fbx がこれ。画面のフィットや並列比較の対象からは外す。
    let hasCamera = false;
    root.traverse((o) => { if (o.isCamera && !o.userData.mcView) hasCamera = true; });
    this.cameraOnly = hasCamera && !this.hasMesh && !this.bones.some((b) => b.isBone);

    this.stats = analyze(root);
    this.originalMaterials = new Map();
    root.traverse((o) => {
      if (o.isMesh) this.originalMaterials.set(o, o.material);
    });

    this.skeletonHelper = new THREE.SkeletonHelper(root);
    this.skeletonHelper.material.depthTest = false;
    this.skeletonHelper.material.transparent = true;
    this.skeletonHelper.material.opacity = 0.95;
    this.skeletonHelper.renderOrder = 10;
    this.skeletonHelper.visible = false;
  }

  setClip(clip, label) {
    this.clearClip();
    if (!clip || clip.tracks.length === 0) return false;
    this.action = this.mixer.clipAction(clip);
    this.action.play();
    this.clipLabel = label || clip.name;
    return true;
  }

  clearClip() {
    this.mixer.stopAllAction();
    if (this.action) {
      this.mixer.uncacheAction(this.action.getClip(), this.root);
      this.action = null;
    }
    this.clipLabel = '';
    for (const r of this.restPose) {
      r.bone.position.copy(r.p);
      r.bone.quaternion.copy(r.q);
      r.bone.scale.copy(r.s);
    }
    this.root.updateMatrixWorld(true);
  }

  setLoop(loop) {
    if (!this.action) return;
    this.action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    this.action.clampWhenFinished = !loop;
  }

  get duration() {
    return this.action ? this.action.getClip().duration : 0;
  }

  /**
   * @param {number} t 元のモーションの時刻（秒）
   * @param {number} playTime 再生の時刻（秒）。タイムワープを掛けていると t と食い違う
   */
  setTime(t, playTime = t) {
    if (!this.action) return;
    this.setTimeRaw(t);
    // 揺れものの関節は毎回こちらで書く（無効ならアニメーションそのままの向き）
    if (this.dynamics) this.dynamics.apply(playTime, t);
  }

  /** 揺れものを重ねずに、アニメーションだけで姿勢を決める（ベイク用） */
  setTimeRaw(t) {
    if (!this.action) return;
    // LoopOnce + clampWhenFinished で終端に達すると paused になるため、
    // 逆方向へのスクラブができるよう毎回解除しておく。
    this.action.paused = false;
    this.action.enabled = true;
    if (this.ik) this.ik.restore();     // 前回 IK が書いた向きを戻してから、アニメーションを当てる
    this.mixer.setTime(this.loopSafeTime(Math.max(t, TIME_EPS)));
    // アニメーションレイヤ（カーブエディタで打った差分）を、元の動きの上に足す
    if (this.layer) this.layer.apply(t);
    // IK：コントローラの位置から、腕と足の骨の向きを決め直す
    if (this.ik) this.ik.solve();
  }

  /**
   * ループ（LoopRepeat）では、クリップの長さちょうどの時刻を three.js が 0 に
   * 折り返すため、最後のフレームが最初のフレームの姿勢になってしまう。
   * 長さの倍数ちょうど（の誤差内）のときだけ、わずかに手前を見せて末尾の姿勢にする。
   * それ以外の時刻はそのまま（短いクリップが長いタイムラインで回るのは今までどおり）。
   */
  loopSafeTime(t) {
    if (this.action.loop !== THREE.LoopRepeat) return t;
    const d = this.duration;
    if (!(d > 0) || t < d - TIME_EPS) return t;
    const n = Math.round(t / d);
    return Math.abs(t - n * d) < TIME_EPS ? n * d - TIME_EPS : t;
  }

  setOffsetX(x) {
    this.offsetX = x;
    this.root.position.x = this.basePosition.x + x;
  }

  boundingBox(target = new THREE.Box3()) {
    this.root.updateMatrixWorld(true);
    target.makeEmpty();
    let found = false;
    this.root.traverse((o) => {
      if (o.isMesh && o.geometry) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
        target.union(b);
        found = true;
      }
    });
    // カメラだけのアクターは大きさを持たない（遠くのカメラに合わせて画面が引かれないように）
    if (!found && !this.cameraOnly) {
      const v = new THREE.Vector3();
      for (const b of this.bones) {
        v.setFromMatrixPosition(b.matrixWorld);
        target.expandByPoint(v);
        found = true;
      }
      if (found) target.expandByScalar(target.getSize(new THREE.Vector3()).length() * 0.05 || 1);
    }
    return target;
  }

  dispose() {
    this.clearClip();
    this.mixer.uncacheRoot(this.root);
    this.root.removeFromParent();
    this.skeletonHelper.removeFromParent();
    this.skeletonHelper.geometry?.dispose();
    this.skeletonHelper.material?.dispose();
    this.root.traverse((o) => {
      if (o.isMesh) {
        o.geometry?.dispose();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) m?.dispose();
      }
    });
  }
}
