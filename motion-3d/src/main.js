import * as THREE from 'three';
import { Viewer } from './viewer.js';
import {
  Actor, parseFBX, registerTextureFile, retargetClip, missingTextures,
} from './model.js';
import { MotionTrail } from './trail.js';
import { setupViewportInput, NAV_SCHEMES } from './viewportInput.js';
import { Annotations } from './annotations.js';
import { PaintLayers } from './paint.js';
import { SpringBones, DEFAULT_PATTERN, DEFAULT_PARAMS } from './dynamics.js';
import { TimeWarp, drawWarp, hitKey, warpMapping } from './timewarp.js';
import { CurveView, CurveSet, AnimLayer, KeySet, evalChannel } from './curves.js';
import { ActorIK, LIMBS } from './ik.js';
import { PoseGuide, makeDepthClearer, POSE_PARTS } from './poseGuide.js';
import { BonePicker, findMainBones } from './bonePicker.js';
import { openFrameEncoder } from './rangeEncoder.js';
import { initCompGuides } from './compGuides.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { makeViewCamera, findFbxCameras, makeCameraIcon, disposeCameraIcon, syncLens, updateCameraIconFov } from './cameras.js';

/* ================================================================== *
 * DOM 参照
 * ================================================================== */
const $ = (id) => document.getElementById(id);
const ui = {
  app: $('app'),
  canvas: $('canvas'),
  center: $('center'),
  dropzone: $('dropzone'),
  fileInput: $('file-input'),
  btnOpen: $('btn-open'),
  fileList: $('file-list'),
  actorList: $('actor-list'),
  compareMode: $('compare-mode'),
  compareGap: $('compare-gap'),
  compareGapOut: $('compare-gap-out'),

  targetActor: $('target-actor'),
  clipSelect: $('clip-select'),
  applyMode: $('apply-mode'),
  looseMatch: $('loose-match'),
  btnApply: $('btn-apply'),
  btnClearClip: $('btn-clear-clip'),
  matchReport: $('match-report'),

  showMesh: $('show-mesh'),
  showSkeleton: $('show-skeleton'),
  showPoseGuide: $('show-pose-guide'),
  poseParts: $('pose-parts'),
  showWire: $('show-wire'),
  showGrid: $('show-grid'),
  showAxes: $('show-axes'),
  showShadow: $('show-shadow'),
  matMode: $('mat-mode'),
  bgColor: $('bg-color'),
  lightIntensity: $('light-intensity'),
  lightIntensityOut: $('light-intensity-out'),
  ambientIntensity: $('ambient-intensity'),
  ambientIntensityOut: $('ambient-intensity-out'),
  lightAzimuth: $('light-azimuth'),
  lightAzimuthOut: $('light-azimuth-out'),

  btnFit: $('btn-fit'),
  btnFitSel: $('btn-fit-sel'),
  camFollow: $('cam-follow'),
  btnShot: $('btn-shot'),
  info: $('info'),

  bonePicker: $('bone-picker'),
  bonePickerName: $('bone-picker-name'),
  boneFilter: $('bone-filter'),
  boneTree: $('bone-tree'),
  boneInfo: $('bone-info'),
  showBoneMarker: $('show-bone-marker'),
  boneMarkerSize: $('bone-marker-size'),
  boneMarkerSizeVal: $('bone-marker-size-val'),
  showTrail: $('show-trail'),
  trailGhost: $('trail-ghost'),

  cameraSelect: $('camera-select'),
  showCamIcons: $('show-cam-icons'),
  camNavEdit: $('cam-nav-edit'),
  clipManual: $('clip-manual'),
  clipNear: $('clip-near'),
  clipFar: $('clip-far'),
  camInfo: $('cam-info'),
  camBoneLock: $('cam-bonelock'),
  camAnim: $('cam-anim'),
  camKeyAdd: $('cam-key-add'),
  camKeyDel: $('cam-key-del'),
  camKeys: $('cam-keys'),
  showOriginPlane: $('show-origin-plane'),
  showBackdrop: $('show-backdrop'),
  backdropScale: $('backdrop-scale'),
  backdropScaleOut: $('backdrop-scale-out'),
  cellUnit: $('cell-unit'),
  annoCanvas: $('anno-canvas'),
  annoEditor: $('anno-editor'),
  annoAdd: $('anno-add'),
  annoDel: $('anno-del'),
  annoKeyShow: $('anno-key-show'),
  annoKeyHide: $('anno-key-hide'),
  annoKeyDel: $('anno-key-del'),
  annoKeys: $('anno-keys'),
  annoSave: $('anno-save'),
  annoLoad: $('anno-load'),
  annoFile: $('anno-file'),
  gizmoHint: $('gizmo-hint'),
  btnUndo: $('btn-undo'),
  btnRedo: $('btn-redo'),
  navScheme: $('nav-scheme'),
  navSchemeHelp: $('nav-scheme-help'),
  ikPanel: $('panel-ik'),
  ikLimbs: $('ik-limbs'),
  ikBake: $('ik-bake'),
  ikRemove: $('ik-remove'),
  ikEnable: $('ik-enable'),
  ikStatus: $('ik-status'),
  curvePanel: $('panel-curves'),
  curveTarget: $('curve-target'),
  curveFit: $('curve-fit'),
  curveChannels: $('curve-channels'),
  curveShowAll: $('curve-show-all'),
  curveShowPos: $('curve-show-pos'),
  curveShowRot: $('curve-show-rot'),
  curveCanvas: $('curve-canvas'),
  curveStatus: $('curve-status'),
  curveMode: $('curve-mode'),
  layerEnable: $('layer-enable'),
  layerWeight: $('layer-weight'),
  layerWeightOut: $('layer-weight-out'),
  layerTools: $('layer-tools'),
  layerKey: $('layer-key'),
  curveMain: $('curve-main'),
  curveMax: $('curve-max'),
  curveGrip: $('curve-grip'),
  curvePopout: $('curve-popout'),
  curveSave: $('curve-save'),
  curveLoad: $('curve-load'),
  curveFile: $('curve-file'),
  curveFileStatus: $('curve-file-status'),
  curveFalloff: $('curve-falloff'),
  curveDelete: $('curve-delete'),
  curveUndo: $('curve-undo'),
  curveReset: $('curve-reset'),
  warpPanel: $('panel-warp'),
  warpEnable: $('warp-enable'),
  warpCanvas: $('warp-canvas'),
  warpReset: $('warp-reset'),
  warpDel: $('warp-del'),
  warpStatus: $('warp-status'),
  dynEnable: $('dyn-enable'),
  dynStiffness: $('dyn-stiffness'),
  dynStiffnessOut: $('dyn-stiffness-out'),
  dynDrag: $('dyn-drag'),
  dynDragOut: $('dyn-drag-out'),
  dynGravity: $('dyn-gravity'),
  dynGravityOut: $('dyn-gravity-out'),
  dynCollider: $('dyn-collider'),
  dynColliderOut: $('dyn-collider-out'),
  dynPattern: $('dyn-pattern'),
  dynStatus: $('dyn-status'),
  paintMode: $('paint-mode'),
  paintToolPen: $('paint-tool-pen'),
  paintToolEraser: $('paint-tool-eraser'),
  paintColor: $('paint-color'),
  paintSize: $('paint-size'),
  paintSizeOut: $('paint-size-out'),
  paintUndo: $('paint-undo'),
  paintCamKey: $('paint-cam-key'),
  paintBanner: $('paint-banner'),
  paintBannerOff: $('paint-banner-off'),
  paintLayerAdd: $('paint-layer-add'),
  paintLayerDel: $('paint-layer-del'),
  paintLayers: $('paint-layers'),
  paintKeyShow: $('paint-key-show'),
  paintKeyHide: $('paint-key-hide'),
  paintKeyDel: $('paint-key-del'),
  paintStatus: $('paint-status'),
  recSize: $('rec-size'),
  recMode: $('rec-mode'),
  recMic: $('rec-mic'),
  recLevel: $('rec-level'),
  btnRecord: $('btn-record'),
  btnSendImage: $('btn-send-image'),
  btnSendRange: $('btn-send-range'),
  recStatus: $('rec-status'),
  planeColor: $('plane-color'),
  planeCell: $('plane-cell'),
  planeCellOut: $('plane-cell-out'),
  backdropColor: $('backdrop-color'),
  backdropCell: $('backdrop-cell'),
  envLoad: $('env-load'),
  envClear: $('env-clear'),
  envFile: $('env-file'),
  envIntensity: $('env-intensity'),
  envIntensityOut: $('env-intensity-out'),
  envRotation: $('env-rotation'),
  envRotationOut: $('env-rotation-out'),
  envBg: $('env-bg'),
  envStatus: $('env-status'),
  backdropCellOut: $('backdrop-cell-out'),

  seek: $('seek'),
  timeReadout: $('time-readout'),
  fpsSelect: $('fps-select'),
  fpsCustom: $('fps-custom'),
  speedSelect: $('speed-select'),
  loop: $('loop'),
  btnPlay: $('btn-play'),
  rangeStart: $('range-start'),
  rangeEnd: $('range-end'),
  rangeIn: $('range-in'),
  rangeOut: $('range-out'),
  rangeReset: $('range-reset'),
  transport: $('transport'),
  btnFirst: $('btn-first'),
  btnPrev: $('btn-prev'),
  btnNext: $('btn-next'),
  btnLast: $('btn-last'),
  btnSidebarL: $('btn-sidebar-l'),
  btnSidebarR: $('btn-sidebar-r'),

  overlayHint: $('overlay-hint'),
  loading: $('loading'),
  hud: $('hud'),
  contextMenu: $('context-menu'),
};

/* ================================================================== *
 * 状態
 * ================================================================== */
const viewer = new Viewer(ui.canvas);
const trail = new MotionTrail(viewer.gizmos);

let clipSeq = 0;
const state = {
  files: [],            // { id, name, actorId|null, clips: [{id,name,clip,fileName}] }
  actors: [],           // Actor
  activeActorId: null,
  selectedBone: null,
  playing: false,
  time: 0,
  duration: 0,
  fps: 30,
  speed: 1,
  loop: true,
  rangeStart: 0,       // 再生範囲の開始フレーム
  rangeEnd: 0,         // 同・終了フレーム（0 のときはクリップ全体）
  scrubbing: false,
  boneLock: false,      // 選択ボーンにカメラを拘束するモード
  paintMode: false,     // 2D ペイントモード（左ドラッグが描画になる）
};

const MATTE = new THREE.MeshStandardMaterial({ color: 0xb7c1cf, roughness: 0.72, metalness: 0.02 });
const NORMAL_MAT = new THREE.MeshNormalMaterial();

const boneMarker = new THREE.Mesh(
  new THREE.SphereGeometry(1, 16, 12),
  new THREE.MeshBasicMaterial({ color: 0xffc83d, depthTest: false, transparent: true, opacity: 0.9 }),
);
boneMarker.renderOrder = 13;
boneMarker.visible = false;
boneMarker.frustumCulled = false;
viewer.gizmos.add(boneMarker);

const _v = new THREE.Vector3();
const _box = new THREE.Box3();
let followPrev = null;

/* ================================================================== *
 * 小物
 * ================================================================== */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : '--');
const activeActor = () => state.actors.find((a) => a.id === state.activeActorId) || null;

function allClips() {
  return state.files.flatMap((f) => f.clips);
}
function findClip(id) {
  return allClips().find((c) => c.id === id) || null;
}

/* ================================================================== *
 * ファイル読み込み
 * ================================================================== */
async function handleFiles(fileList) {
  const files = [...fileList];
  const images = files.filter((f) => /\.(png|jpe?g|tga|bmp|gif|webp)$/i.test(f.name));
  const fbxs = files.filter((f) => /\.fbx$/i.test(f.name));
  const jsons = files.filter((f) => /\.json$/i.test(f.name));
  const hdris = files.filter((f) => /\.(hdr|exr)$/i.test(f.name));

  // JSON は 2 種類ある。注釈（テキスト・ペイント）はすぐ読み、モーション編集は FBX を読んだあとで当てる
  const motionEdits = [];
  for (const f of jsons) {
    const data = await readMotionEditFile(f);
    if (data) motionEdits.push({ data, name: f.name });
    else await loadAnnotationFile(f);
  }
  for (const f of hdris) await loadEnvironmentFile(f);

  images.forEach(registerTextureFile);
  if (!fbxs.length) {
    if (images.length) {
      setReport(ui.matchReport, `テクスチャ ${images.length} 件を登録しました。FBX を読み直すと反映されます。`);
    }
    for (const m of motionEdits) applyMotionEdit(m.data, m.name);
    return;
  }

  ui.loading.hidden = false;
  // スピナーを 1 度描かせてから同期パースに入る。
  // requestAnimationFrame はタブが非表示だと発火しないので setTimeout を使う。
  await new Promise((r) => setTimeout(r, 30));

  // _model と _anim の組は、モデルを先に読む（骨だけのアクターを一度も出さずに済む）
  const order = (f) => (pairInfo(f.name)?.kind === 'anim' ? 1 : 0);
  fbxs.sort((a, b) => order(a) - order(b));
  loadNotes.length = 0;
  setReport(ui.matchReport, '');

  for (const file of fbxs) {
    try {
      missingTextures.clear();
      const { root, animations } = await parseFBX(file);
      addLoadedFBX(file.name, root, animations);
    } catch (err) {
      console.error(err);
      setReport(ui.matchReport,
        `<span class="bad">${esc(file.name)} の読み込みに失敗しました。</span>\n${esc(err?.message || err)}`);
    }
  }

  ui.loading.hidden = true;
  if (state.actors.length) ui.overlayHint.style.display = 'none';
  refreshAll();
  for (const m of motionEdits) applyMotionEdit(m.data, m.name);

  // この読み込みで自動でやったこと（組の適用・見つけたカメラ）を、レポートの後ろに足す
  if (loadNotes.length) {
    const before = ui.matchReport.innerHTML;
    setReport(ui.matchReport, (before ? `${before}\n\n` : '') + loadNotes.join('\n'));
    loadNotes.length = 0;
  }
}

/* ------------------------------------------------------------------ *
 * _model と _anim の組
 *
 * Maya の書き出しスクリプト（maya/motioncheck3d_export.py）は、キャラクターごとに
 *   xxx_model.fbx … T スタンスのモデル（メッシュ + スケルトン、アニメーションなし）
 *   xxx_anim.fbx  … ベイクした骨のアニメーション（骨だけ）
 * を作る。xxx が同じ組は、読み込んだ時点でアニメーションをモデルに当て、
 * 骨だけのアクターは置かない。どちらが先に読まれても、別々にドロップしても組になる。
 * ------------------------------------------------------------------ */
const loadNotes = [];     // この読み込みで自動でやったこと（最後にまとめて知らせる。HTML の行）
let skeletonAutoOn = false; // 骨だけのアクターを置いたとき、こちらでスケルトン表示を入れたか

function pairInfo(fileName) {
  const m = /^(.+)_(model|anim)(?:\.fbx)?$/i.exec(fileName);
  return m ? { key: m[1].toLowerCase(), kind: m[2].toLowerCase() } : null;
}

/** 同じ組のファイルのうち、いちばん新しく読んだもの */
function findPairFile(key, kind) {
  for (let i = state.files.length - 1; i >= 0; i--) {
    const f = state.files[i];
    const info = pairInfo(f.name);
    if (info && info.kind === kind && info.key === key) return f;
  }
  return null;
}

function actorById(id) {
  return state.actors.find((a) => a.id === id) || null;
}

/** アニメーションをモデルへ当てて、知らせる内容を控える */
function applyPair(modelActor, animEntry) {
  const clipEntry = animEntry.clips[0];
  const { match } = retargetClip(clipEntry.clip, modelActor.boneNames,
    { loose: ui.looseMatch.checked, mode: 'all', rootBoneName: modelActor.rootBoneName });
  // 同じリグから書き出した組なので、適用は「全トラック」に固定する
  applyClipToActor(modelActor, clipEntry, { silent: true, mode: 'all' });
  const total = match.nodes.length;
  const rate = total ? Math.round((match.pairs.size / total) * 100) : 0;
  loadNotes.push(`<span class="ok">自動で適用:</span> ${esc(animEntry.name)} → <b>${esc(modelActor.name)}</b>`
    + ` <span class="${rate >= 95 ? 'ok' : rate >= 50 ? 'warn' : 'bad'}">(ボーン一致 ${rate}%)</span>`);
}

function addLoadedFBX(fileName, root, animations) {
  const entry = {
    id: `file-${state.files.length + 1}`,
    name: fileName,
    actorId: null,
    clips: animations.map((clip) => ({
      id: `clip-${++clipSeq}`,
      name: clip.name || '(無名)',
      clip,
      fileName,
    })),
    missingTextures: [...missingTextures],
  };

  // 中身があるものはアクターとしてシーンに置く（モーション専用 FBX でも
  // ボーンだけは持っているので、スケルトン表示の対象になる）
  const actor = new Actor(root, fileName.replace(/\.fbx$/i, ''));

  // xxx_anim（骨だけ）で、同じ名前の xxx_model が先に入っていれば、アクターは置かずにモデルへ当てる
  const pair = pairInfo(fileName);
  let pairModel = null;
  if (pair?.kind === 'anim' && entry.clips.length && !actor.hasMesh) {
    pairModel = actorById(findPairFile(pair.key, 'model')?.actorId);
  }

  if (!pairModel && (actor.hasMesh || actor.bones.length)) {
    viewer.models.add(root);
    // スケルトンは「モデル」ではなく補助表示。gizmos に置いておくと
    // 回転中心のピッキング（深度パス）に写り込まない。
    viewer.gizmos.add(actor.skeletonHelper);
    state.actors.push(actor);
    entry.actorId = actor.id;
    // 選択中のアクターは、カメラだけのものよりモデルを優先する（カメラが先に読まれても）
    const current = activeActor();
    if (!current || (current.cameraOnly && !actor.cameraOnly)) state.activeActorId = actor.id;
    if (!actor.hasMesh && !actor.cameraOnly && !ui.showSkeleton.checked) {
      ui.showSkeleton.checked = true;
      skeletonAutoOn = true;      // こちらで入れた印（骨だけのアクターが無くなったら戻す）
    }
  }

  if (entry.actorId) {
    entry.cameras = collectCameras(actor);
    renderCameraSelect();
    if (entry.cameras) {
      const names = fbxCameras.filter((c) => c.actor === actor)
        .map((c) => c.name + (c.camera.userData.lens?.animated ? '（ズームのキーあり）' : ''));
      loadNotes.push(`<span class="ok">カメラ ${entry.cameras} 台:</span> ${esc(names.join(', '))}`
        + '（カメラパネルの「カメラ」で選べます。「カメラアイコン」で位置と向きを表示）');
    }
  }

  state.files.push(entry);

  // 自分のクリップがあれば自動で適用
  if (pairModel) {
    applyPair(pairModel, entry);
  } else if (entry.clips.length && entry.actorId) {
    applyClipToActor(actor, entry.clips[0], { silent: true });
  } else if (entry.clips.length) {
    const target = activeActor();
    if (target) applyClipToActor(target, entry.clips[0], { silent: true });
  }

  // xxx_model が後から来た場合：先に入っていた xxx_anim を当てて、骨だけのアクターを片付ける
  if (pair?.kind === 'model' && entry.actorId && actor.hasMesh) {
    const animEntry = findPairFile(pair.key, 'anim');
    const animActor = animEntry ? actorById(animEntry.actorId) : null;
    if (animEntry?.clips.length && !(animActor && animActor.hasMesh)) {
      applyPair(actor, animEntry);
      if (animActor) {
        if (state.activeActorId === animActor.id) state.activeActorId = actor.id;
        removeActor(animActor);
        // 骨だけのアクターのために入れたスケルトン表示は、要らなくなったら戻す
        if (skeletonAutoOn && state.actors.every((a) => a.hasMesh)) {
          ui.showSkeleton.checked = false;
          skeletonAutoOn = false;
          applyVisibility();
        }
      }
    }
  }
}

/* ================================================================== *
 * クリップ適用
 * ================================================================== */
function applyClipToActor(actor, clipEntry, { silent = false, mode = ui.applyMode.value } = {}) {
  if (!actor || !clipEntry) return;
  // 骨の無い FBX（カメラだけ、背景・小物）は、位置・回転・スケールを全部そのまま当てる
  // （骨ではないので、移動を落とすと動かない）。いちばん上のノード（カメラの親のロケーターなど）や
  // メッシュそのもの（コンストレイントをベイクした小物など）にキーがあるので、それも対象に入れる。
  const { clip, match, droppedPosition, droppedScale } = retargetClip(
    clipEntry.clip,
    actor.trackTargets,
    {
      loose: ui.looseMatch.checked,
      mode: actor.noSkeleton ? 'all' : mode,
      rootBoneName: actor.rootBoneName,
    },
  );

  // IK のコントローラは前のモーションから作ったものなので、モーションを当て直したら消す
  if (actor.ik) dropIk(actor);
  const ok = actor.setClip(clip, `${clipEntry.fileName} / ${clipEntry.name}`);
  actor.setLoop(state.loop);
  actor.clipEntryId = clipEntry.id;

  recomputeDuration();
  // 揺れものはクリップのトラックを読むので、当て直したら作り直す
  actor.dynamics = null;
  if (ui.dynEnable.checked) rebuildAllDynamics();
  state.time = 0;
  applyTime(true);

  if (!silent || actor.id === state.activeActorId) {
    reportMatch(actor, clipEntry, match, { ok, droppedPosition, droppedScale });
  }
  buildBoneTree();
  rebuildTrail();
}

function reportMatch(actor, clipEntry, match, { ok, droppedPosition, droppedScale }) {
  const total = match.nodes.length;
  const matched = match.pairs.size;
  const rate = total ? Math.round((matched / total) * 100) : 0;
  const cls = rate >= 95 ? 'ok' : rate >= 50 ? 'warn' : 'bad';

  let html = '';
  html += `<b>${esc(clipEntry.fileName)} / ${esc(clipEntry.name)}</b>\n`;
  html += `→ <b>${esc(actor.name)}</b>\n`;
  html += `ボーン一致: <span class="${cls}">${matched} / ${total} (${rate}%)</span>\n`;
  html += `長さ: ${fmt(clipEntry.clip.duration, 3)} 秒 / ${Math.round(clipEntry.clip.duration * state.fps)} フレーム @${state.fps}fps\n`;
  html += `トラック: ${clipEntry.clip.tracks.length} 本`;
  if (droppedPosition || droppedScale) {
    html += `（除外 位置${droppedPosition} / スケール${droppedScale}）`;
  }
  if (!ok) html += `\n<span class="bad">適用できるトラックがありません。</span>`;
  if (match.missing.length) {
    const head = match.missing.slice(0, 8).map(esc).join(', ');
    html += `\n<span class="warn">未一致:</span> ${head}${match.missing.length > 8 ? ` … 他 ${match.missing.length - 8}` : ''}`;
  }
  // ボーンがあるのに 1 本もボーンに当たっていない＝コントロールリグ側にだけ
  // カーブが乗っている状態。Maya の HIK などでベイクし忘れるとこうなる。
  if (actor.bones.length && total > 0 && matched === 0) {
    html += '\n<span class="bad">ボーンに乗ったアニメーションがありません。</span>';
    html += '\nコントロールリグ側にだけキーがある可能性があります。';
    html += '\nMaya から書き出すときは FBX Export の <b>Bake Animation</b> と';
    html += ' <b>Resample All</b> を有効にしてください。';
    if (actor.stats.curves) {
      html += `\n（コントローラらしき曲線が ${actor.stats.curves} 本入っています）`;
    }
  }

  // 同じリグから書き出した _model / _anim の組は、流用（別ファイル）とは扱わない
  const actorPair = pairInfo(actor.name);
  const samePair = !!actorPair && actorPair.key === pairInfo(clipEntry.fileName)?.key;
  const crossFile = !samePair && clipEntry.fileName.replace(/\.fbx$/i, '') !== actor.name;
  if (rate < 100 && !ui.looseMatch.checked) {
    html += `\n<span class="warn">ヒント:</span> 「ボーン名を緩く一致」を有効にすると一致率が上がる場合があります。`;
  }
  if (crossFile && matched > 0 && ui.applyMode.value === 'all') {
    html += `\n<span class="warn">ヒント:</span> 体格の異なるモデルへ流用する場合は、適用を「回転 + ルート位置」にすると破綻しにくくなります。`;
  }
  ui.matchReport.innerHTML = html;
}

function setReport(elm, html) { elm.innerHTML = html; }

function recomputeDuration() {
  let d = 0;
  for (const a of state.actors) {
    if (a.visible && a.action) d = Math.max(d, a.duration);
  }
  const changed = state.duration !== d;
  state.duration = d;
  ui.seek.step = '1';
  if (changed) warp.reset(d);              // カーブは元の長さに合わせて直線へ戻す
  if (state.time > playDuration()) state.time = playDuration();
  // クリップが変わったときだけ範囲をクリップ全体へ戻す。
  // FPS を変えただけなら指定した範囲はそのまま（はみ出す分は丸められる）。
  if (changed) {
    state.rangeStart = 0;
    state.rangeEnd = Math.max(1, Math.round(d * state.fps));
    lastPlayTotal = state.rangeEnd;
  }
  recomputeRange();
}

/* ================================================================== *
 * 再生
 * ================================================================== */
function setPlaying(p) {
  const on = p && state.duration > 0;
  // ループを切って範囲の終わりで止まっているときは、範囲の先頭から再生し直す
  // （そのままだと、再生を押してもすぐ止まって動かない）。
  if (on && !state.playing && !state.loop) {
    const { start, end } = playRange();
    const to = Math.min(end / state.fps, playDuration());
    if (state.time >= to - 1e-6) {
      state.time = start / state.fps;
      applyTime();
      updateTransportUI();
    }
  }
  state.playing = on;
  ui.btnPlay.textContent = state.playing ? '❚❚' : '▶';
}

function setSpeed(v) {
  state.speed = v;
  ui.speedSelect.value = String(v);
}

function applyTime(force = false) {
  const src = sourceTime(state.time);
  for (const a of state.actors) {
    if (a.action) a.setTime(src, state.time);
  }
  applyCameraKeys(state.time * state.fps);   // 端数のまま渡してフレーム間も滑らかに
  updateCameraFollow(force);
  updateBoneMarker();
}

/* ------------------------------------------------------------------ *
 * 選択ボーンへのカメラ拘束
 *
 * 毎フレーム、ボーンのワールド変換が前フレームからどれだけ動いたかを求め、
 * その差分をカメラと注視点にそのまま適用する。ボーンから見た相対位置が
 * 保たれるので、選択したボーンは画面上で止まって見え、体の他の部分だけが
 * 動く。差分方式なので、拘束中でも回転・パン・ズームはそのまま効く。
 * ------------------------------------------------------------------ */
const _lockPos = new THREE.Vector3();
const _lockQuat = new THREE.Quaternion();
const _lockScale = new THREE.Vector3();
const _lockPrevPos = new THREE.Vector3();
const _lockPrevQuat = new THREE.Quaternion();
const _lockDelta = new THREE.Quaternion();
const _lockInv = new THREE.Quaternion();
let lockBone = null;
let lockPrimed = false;

/**
 * カメラを動かす仕組みは 3 つとも排他にする。
 * 指定した 1 つだけを残し、他は必ず落とす。
 * @param {'anim'|'follow'|'bonelock'|null} mode
 */
function setCameraMode(mode) {
  if (mode !== 'anim') ui.camAnim.checked = false;

  if (mode !== 'follow') {
    ui.camFollow.checked = false;
    followPrev = null;
  }

  if (mode !== 'bonelock') {
    // setBoneLock を呼ぶと再帰するので、ここでは状態だけ落とす
    state.boneLock = false;
    lockBone = null;
    lockPrimed = false;
    ui.camBoneLock.checked = false;
  }
}

function setBoneLock(on) {
  state.boneLock = !!on && !!state.selectedBone;
  lockBone = state.boneLock ? state.selectedBone : null;
  lockPrimed = false;
  ui.camBoneLock.checked = state.boneLock;
  if (state.boneLock) setCameraMode('bonelock');
}

function updateBoneLock() {
  if (!state.boneLock || !viewer.usingFreeCamera) return;

  if (lockBone !== state.selectedBone) {
    lockBone = state.selectedBone;      // 選択が変われば追従先も変える
    lockPrimed = false;
  }
  if (!lockBone) {
    state.boneLock = false;
    return;
  }

  lockBone.updateWorldMatrix(true, false);
  lockBone.matrixWorld.decompose(_lockPos, _lockQuat, _lockScale);

  if (lockPrimed) {
    _lockInv.copy(_lockPrevQuat).invert();
    _lockDelta.copy(_lockQuat).multiply(_lockInv);

    viewer.camera.position.sub(_lockPrevPos).applyQuaternion(_lockDelta).add(_lockPos);
    viewer.controls.target.sub(_lockPrevPos).applyQuaternion(_lockDelta).add(_lockPos);
    viewer.camera.quaternion.premultiply(_lockDelta);
    // up も回す。回さないと OrbitControls の lookAt がロールを戻してしまい、
    // ボーンがねじれる動きのときに画面上で滑る。
    viewer.camera.up.applyQuaternion(_lockDelta).normalize();
    viewer.camera.updateMatrixWorld(true);
  }

  _lockPrevPos.copy(_lockPos);
  _lockPrevQuat.copy(_lockQuat);
  lockPrimed = true;
}

function updateCameraFollow(reset) {
  const a = activeActor();
  if (!ui.camFollow.checked || !a || !a.rootBone || !a.action) { followPrev = null; return; }
  a.root.updateMatrixWorld(true);
  _v.setFromMatrixPosition(a.rootBone.matrixWorld);
  if (followPrev && !reset) {
    const d = new THREE.Vector3(_v.x - followPrev.x, 0, _v.z - followPrev.z);
    if (d.lengthSq() > 0) viewer.panBy(d);
  }
  followPrev = _v.clone();
}

/* --- 再生範囲（開始フレーム / 終了フレーム） ------------------------ *
 * 指定した区間だけを再生・スクラブ・書き出しの対象にする。
 * 内部はフレーム番号で持つので、FPS を変えても番号はそのまま
 * （表示キーフレームと同じ扱い）。
 * ------------------------------------------------------------------ */

/** クリップ全体のフレーム数 */
function totalFrames() {
  return Math.max(1, Math.round(playDuration() * state.fps));
}

/* --- タイムワープ（モーションの速さを 1 本のカーブで変える） ---------- *
 * state.time は「再生の時刻」。ポーズを取るときだけ元の時刻へ写す。
 * カメラキー・付箋・ペイントのキーは再生の時間軸のままにしてある
 * （確認のために打つものなので、モーションの伸縮に引きずられない方がよい）。
 * ------------------------------------------------------------------ */
const warp = new TimeWarp();

/** 再生したときの長さ（秒）。ワープを掛けていると伸び縮みする */
function playDuration() {
  return warp.enabled && state.duration > 0 ? warp.outDuration : state.duration;
}

/** 再生時刻 → 元のモーションの時刻（秒） */
function sourceTime(t) {
  if (!warp.enabled || state.duration <= 0) return t;
  return Math.min(Math.max(warp.toSource(t), 0), state.duration);
}

/** 今の再生範囲。クリップ全体を超えないように毎回丸める */
function playRange() {
  const total = totalFrames();
  const start = Math.min(Math.max(Math.round(state.rangeStart), 0), total);
  const raw = state.rangeEnd > 0 ? Math.round(state.rangeEnd) : total;
  const end = Math.min(Math.max(raw, start), total);
  return { start, end, total };
}

/** 範囲を書き換えて UI と再生位置を合わせる */
function setRange(start, end) {
  const total = totalFrames();
  let a = Math.min(Math.max(Math.round(start), 0), total);
  let b = Math.min(Math.max(Math.round(end), 0), total);
  if (b < a) [a, b] = [b, a];      // 逆に入れられても困らないように
  state.rangeStart = a;
  state.rangeEnd = b;
  applyRange();
  // 範囲の外にいたら中へ引き戻す
  const f = currentFrame();
  if (f < a || f > b) seekToFrame(Math.min(Math.max(f, a), b));
  else updateTransportUI();
  rebuildTrail();     // 軌跡も範囲に合わせる
}

/** 範囲をクリップ全体に戻す */
function resetRange() {
  setRange(0, totalFrames());
}

/** 範囲を UI へ反映する（シークバーの端・入力欄・色） */
function applyRange() {
  const { start, end, total } = playRange();
  ui.seek.min = String(start);
  ui.seek.max = String(end);
  ui.rangeStart.value = String(start);
  ui.rangeEnd.value = String(end);
  ui.rangeStart.max = String(total);
  ui.rangeEnd.max = String(total);
  ui.transport.classList.toggle('ranged', start > 0 || end < total);
}

function seekToFrame(frame) {
  // ループ再生でも「送り」は端で止める。ここで % total すると
  // 最終フレーム（= total）が 0 に折り返されて、末尾へ行けなくなる。
  // 巻き戻すのは再生ループ側の役目。
  const { start, end } = playRange();
  const f = Math.min(Math.max(Math.round(frame), start), end);
  state.time = Math.min(f / state.fps, playDuration());
  applyTime();
  updateTransportUI();
}

function currentFrame() {
  return Math.round(state.time * state.fps);
}

function updateTransportUI() {
  const { start, end, total } = playRange();
  if (!state.scrubbing) {
    ui.seek.value = String(Math.min(Math.max(currentFrame(), start), end));
  }
  if (annotations.selected) renderAnnoKeys();
  if (paintRows.length) refreshPaintRows();
  if (cameraKeys.length) renderCameraKeys();
  if (!ui.warpPanel.hidden) { redrawWarp(); updateWarpStatus(); }

  // 範囲を絞っているときは「/ 終了」の後ろにクリップ全体の長さも出す
  const tail = end < total || start > 0 ? `${end} f （全 ${total}）` : `${total} f`;
  ui.timeReadout.textContent = state.duration > 0
    ? `${String(currentFrame()).padStart(4, ' ')} / ${tail}  (${fmt(state.time, 2)}s)`
    : '-- / --';
}

/* ================================================================== *
 * 表示設定
 * ================================================================== */
function forEachMesh(cb) {
  for (const a of state.actors) a.root.traverse((o) => { if (o.isMesh) cb(o, a); });
}

function applyMaterialMode() {
  const mode = ui.matMode.value;
  forEachMesh((mesh, actor) => {
    if (mode === 'matte') mesh.material = MATTE;
    else if (mode === 'normal') mesh.material = NORMAL_MAT;
    else mesh.material = actor.originalMaterials.get(mesh) || mesh.material;
  });
  applyWireframe();
}

function applyWireframe() {
  const on = ui.showWire.checked;
  forEachMesh((mesh) => {
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (m && 'wireframe' in m) m.wireframe = on;
    }
  });
}

function restoreMaterials(actor) {
  actor.root.traverse((o) => {
    if (o.isMesh) {
      const orig = actor.originalMaterials.get(o);
      if (orig) o.material = orig;
    }
  });
}

function applyVisibility() {
  const showMesh = ui.showMesh.checked;
  for (const a of state.actors) {
    a.root.visible = a.visible;
    a.skeletonHelper.visible = a.visible && ui.showSkeleton.checked;
    a.root.traverse((o) => { if (o.isMesh) o.visible = showMesh; });
  }
  viewer.grid.visible = ui.showGrid.checked;
  viewer.axes.visible = ui.showAxes.checked;
  viewer.setShadowEnabled(ui.showShadow.checked);
}

/** 表示中アクターのバウンディングから、グリッド・ライト・影の縮尺を決め直す */
function refitWorld() {
  _box.makeEmpty();
  let any = false;
  for (const a of state.actors) {
    if (!a.visible) continue;
    const b = a.boundingBox(new THREE.Box3());
    if (!b.isEmpty()) { _box.union(b); any = true; }
  }
  if (!any) {
    viewer.buildHelpers(100, new THREE.Vector3(), 0);
    return null;
  }
  const size = _box.getSize(new THREE.Vector3());
  const center = _box.getCenter(new THREE.Vector3());
  const unit = Math.max(size.length() * 0.6, 1e-3);
  viewer.buildHelpers(unit, center, _box.min.y);
  applyCellSizes();
  worldUnit = unit;
  applyVisibility();
  return _box.clone();
}

function layoutActors() {
  for (const a of state.actors) a.setOffsetX(0);

  // カメラだけのアクターは並べない（ずらすと、カメラの位置が変わってしまう）
  const movable = state.actors.filter((a) => !a.cameraOnly);
  if (ui.compareMode.checked && movable.length > 1) {
    const boxes = movable.map((a) => a.boundingBox(new THREE.Box3()));
    let maxW = 0;
    for (const b of boxes) if (!b.isEmpty()) maxW = Math.max(maxW, b.getSize(_v).x);
    if (maxW <= 0) maxW = 1;
    const gap = parseFloat(ui.compareGap.value) * maxW;
    movable.forEach((a, i) => a.setOffsetX((i - (movable.length - 1) / 2) * gap));
  }
  return refitWorld();
}

/* ================================================================== *
 * リスト UI
 * ================================================================== */
function refreshAll() {
  layoutActors();
  applyMaterialMode();
  applyVisibility();
  recomputeDuration();
  renderFileList();
  renderActorList();
  renderClipSelect();
  buildBoneTree();
  updateInfo();
  updateTransportUI();
  const box = refitWorld();
  if (box) viewer.fit(box, 'persp');
  rebuildTrail();
}

function renderFileList() {
  ui.fileList.innerHTML = '';
  for (const f of state.files) {
    const li = document.createElement('li');
    const tag = f.clips.length ? `${f.clips.length} clip` : 'model';
    li.innerHTML = `<span class="name" title="${esc(f.name)}">${esc(f.name)}</span><span class="tag">${tag}</span>`;
    ui.fileList.appendChild(li);
  }
  if (!state.files.length) ui.fileList.innerHTML = '<li class="name" style="color:var(--muted)">なし</li>';
}

function renderActorList() {
  ui.actorList.innerHTML = '';
  for (const a of state.actors) {
    const li = document.createElement('li');
    li.className = a.id === state.activeActorId ? 'active' : '';

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = a.visible;
    chk.title = '表示';
    chk.addEventListener('change', () => {
      a.visible = chk.checked;
      applyVisibility();
      recomputeDuration();
      layoutActors();
    });

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = a.name;
    name.title = a.name;
    name.style.cursor = 'pointer';
    name.addEventListener('click', () => {
      state.activeActorId = a.id;
      state.selectedBone = null;
      renderActorList();
      renderClipSelect();
      buildBoneTree();
      updateInfo();
      rebuildTrail();
    });

    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = a.hasMesh ? `${a.stats.bones}b` : 'skel';

    const del = document.createElement('button');
    del.className = 'x';
    del.textContent = '×';
    del.title = '削除';
    del.addEventListener('click', () => removeActor(a));

    li.append(chk, name, tag, del);
    ui.actorList.appendChild(li);
  }
  if (!state.actors.length) ui.actorList.innerHTML = '<li class="name" style="color:var(--muted)">なし</li>';

  ui.targetActor.innerHTML = '';
  for (const a of state.actors) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = a.name;
    ui.targetActor.appendChild(opt);
  }
  ui.targetActor.value = state.activeActorId || '';
}

function removeActor(actor) {
  restoreMaterials(actor);
  actor.dispose();
  state.actors = state.actors.filter((a) => a !== actor);
  for (let i = fbxCameras.length - 1; i >= 0; i--) {
    if (fbxCameras[i].actor !== actor) continue;
    disposeCameraIcon(fbxCameras[i].icon);
    fbxCameras.splice(i, 1);
  }
  renderCameraSelect();
  for (const f of state.files) if (f.actorId === actor.id) f.actorId = null;
  if (state.activeActorId === actor.id) {
    state.activeActorId = state.actors[0]?.id || null;
    state.selectedBone = null;
  }
  trail.clear();
  refreshAll();
}

function renderClipSelect() {
  const prev = ui.clipSelect.value;
  ui.clipSelect.innerHTML = '';
  const clips = allClips();
  for (const c of clips) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.fileName} / ${c.name}  (${fmt(c.clip.duration, 2)}s)`;
    ui.clipSelect.appendChild(opt);
  }
  if (!clips.length) {
    const opt = document.createElement('option');
    opt.textContent = 'アニメーションなし';
    opt.value = '';
    ui.clipSelect.appendChild(opt);
  }
  const a = activeActor();
  const want = (a && a.clipEntryId) || prev;
  if (want && clips.some((c) => c.id === want)) ui.clipSelect.value = want;
}

function updateInfo() {
  const a = activeActor();
  if (!a) { ui.info.textContent = 'FBX が読み込まれていません。'; return; }
  const s = a.stats;
  const missing = state.files.flatMap((f) => f.missingTextures || []);
  let html = '';
  html += `<b>${esc(a.name)}</b>\n`;
  html += `メッシュ ${s.meshes}（スキン ${s.skinned}）\n`;
  html += `頂点 ${s.vertices.toLocaleString()} / 三角 ${s.triangles.toLocaleString()}\n`;
  html += `ボーン ${s.bones} / マテリアル ${s.materials}\n`;
  if (s.cameras || s.curves) {
    html += `カメラ ${s.cameras} / 曲線 ${s.curves}\n`;
  }
  html += `クリップ ${a.clipLabel ? esc(a.clipLabel) : '（なし）'}\n`;
  html += `全体 ${fmt(state.duration, 3)} 秒 / ${Math.round(state.duration * state.fps)} フレーム`;
  if (missing.length) {
    html += `\n<span class="warn">不足テクスチャ ${missing.length} 件</span>\n${esc(missing.slice(0, 5).join(', '))}`;
    html += `\n画像を一緒にドロップしてから FBX を読み直すと反映されます。`;
  }
  ui.info.innerHTML = html;
}

/* ================================================================== *
 * ボーンツリー / 選択ボーン
 * ================================================================== */
/** ボーン -> ツリーのボタン。ビューポートから選んだときの反映に使う */
const boneButtons = new Map();

function buildBoneTree() {
  ui.boneTree.innerHTML = '';
  boneButtons.clear();
  const a = activeActor();
  if (!a || !a.bones.length) {
    ui.boneTree.innerHTML = '<div class="hint">ボーンがありません</div>';
    return;
  }

  const animated = new Set();
  if (a.action) {
    for (const t of a.action.getClip().tracks) animated.add(t.name.split('.')[0]);
  }

  const depthOf = (bone) => {
    let d = 0;
    let p = bone.parent;
    while (p && p !== a.root) { d++; p = p.parent; }
    return d;
  };

  for (const bone of a.bones) {
    const btn = document.createElement('button');
    btn.className = 'tree-item';
    if (animated.has(bone.name)) btn.classList.add('animated');
    if (state.selectedBone === bone) btn.classList.add('sel');
    btn.style.paddingLeft = `${4 + depthOf(bone) * 10}px`;
    btn.textContent = bone.name;
    btn.title = bone.name;
    btn.dataset.name = bone.name.toLowerCase();
    btn.addEventListener('click', () => selectBone(bone));
    ui.boneTree.appendChild(btn);
    boneButtons.set(bone, btn);
  }
  filterBoneTree();
}

/* ---- ボーンピッカー（体の図から、主な骨を選ぶ） ---- */
const bonePicker = new BonePicker(ui.bonePicker, ui.bonePickerName, (bone) => pickMainBone(bone));

/**
 * 主な骨を選ぶ（ボーンピッカーの図と、カーブエディタの「対象」の「主な骨」から呼ぶ）。
 * カーブエディタの「対象」も「選択中の骨」に戻すので、IK のコントローラやカメラを見ていても、選んだ骨のカーブになる。
 */
function pickMainBone(bone) {
  // つかんでいた IK のコントローラ・カメラは放す（ビューで骨をクリックしたときと同じ）
  selectIkControl(null);
  selectCamera(null);
  selectBone(bone);
  if (ui.curveTarget.value !== '') ui.curveTarget.value = '';
  curveKey = null;
}

/** ボーンピッカーに出ている主な骨（見つかったものだけ。図の部位の名前つき。腰から上・左腕・右腕の順） */
const mainBoneParts = () => bonePicker.listed;
let bonePickerSig = null;

/** 選択中のモデルに合わせて、図を作り直す（モデルや手足の骨が変わったときだけ） */
function refreshBonePicker() {
  const a = activeActor();
  const usable = !!a && !a.noSkeleton && a.bones.length > 0;
  const chains = usable ? ikFor(a).chains : {};
  const sig = !usable ? '' : [
    a.id, a.bones.length,
    ...LIMBS.map((l) => { const c = chains[l.key]; return c ? `${c.upper.uuid}${c.lower.uuid}` : '-'; }),
  ].join('|');
  if (sig !== bonePickerSig) {
    bonePickerSig = sig;
    bonePicker.setBones(usable ? findMainBones(a, chains) : null);
  }
  if (bonePicker.selected !== state.selectedBone) bonePicker.setSelected(state.selectedBone);
}

/** ボーンを選択する。別アクターのボーンなら対象アクターも切り替える */
let lastSelectedBone = null;

function selectBone(bone, actor = null) {
  if (actor && actor.id !== state.activeActorId) {
    state.activeActorId = actor.id;
    state.selectedBone = bone;
    renderActorList();
    renderClipSelect();
    updateInfo();
    buildBoneTree();
  }
  state.selectedBone = bone;
  lastSelectedBone = bone;      // 選択を外したあとも、右ドラッグの回転の中心に使う

  for (const el of ui.boneTree.querySelectorAll('.tree-item')) el.classList.remove('sel');
  const btn = boneButtons.get(bone);
  if (btn) {
    btn.classList.add('sel');
    btn.scrollIntoView({ block: 'nearest' });
  }
  updateBoneMarker();
  rebuildTrail();
}

function clearBoneSelection() {
  if (!state.selectedBone) return;
  state.selectedBone = null;
  for (const el of ui.boneTree.querySelectorAll('.tree-item')) el.classList.remove('sel');
  updateBoneMarker();
  rebuildTrail();
}

function filterBoneTree() {
  const q = ui.boneFilter.value.trim().toLowerCase();
  for (const el of ui.boneTree.querySelectorAll('.tree-item')) {
    el.classList.toggle('hidden', !!q && !el.dataset.name.includes(q));
  }
}

/* マーカーの大きさは、そのボーンを持つモデルの大きさから決める。
 * シーン全体の大きさから決めると、広い背景を読み込んだときに巨大になってしまう。 */
let worldUnit = 100;
const markerUnits = new WeakMap();    // アクター → 大きさの基準（最初に測った値）
function markerUnitFor(bone) {
  const actor = state.actors.find((a) => a.bones.includes(bone));
  if (!actor) return worldUnit;
  let unit = markerUnits.get(actor);
  if (unit === undefined) {
    const box = actor.boundingBox(new THREE.Box3());
    unit = box.isEmpty() ? 0 : box.getSize(_v).length() * 0.6;
    markerUnits.set(actor, unit);
  }
  return unit > 0 ? Math.min(unit, worldUnit) : worldUnit;
}

function updateBoneMarker() {
  const b = state.selectedBone;
  const show = !!b && ui.showBoneMarker.checked;
  boneMarker.visible = show;
  if (show) {
    b.updateWorldMatrix(true, false);
    boneMarker.position.setFromMatrixPosition(b.matrixWorld);
    const k = parseFloat(ui.boneMarkerSize.value) || 1;
    boneMarker.scale.setScalar(Math.max(markerUnitFor(b), 1e-3) * 0.018 * k);
  }
}

const _e = new THREE.Euler();
function updateBoneInfo() {
  const b = state.selectedBone;
  if (!b) { ui.boneInfo.textContent = '未選択'; return; }
  b.updateWorldMatrix(true, false);
  _e.setFromQuaternion(b.quaternion, 'XYZ');
  _v.setFromMatrixPosition(b.matrixWorld);
  const deg = (r) => fmt(THREE.MathUtils.radToDeg(r), 1);
  ui.boneInfo.innerHTML =
    `<b>${esc(b.name)}</b>\n` +
    `親: ${esc(b.parent && b.parent.name ? b.parent.name : '-')}\n` +
    `local T  ${fmt(b.position.x)}, ${fmt(b.position.y)}, ${fmt(b.position.z)}\n` +
    `local R  ${deg(_e.x)}, ${deg(_e.y)}, ${deg(_e.z)}\n` +
    `local S  ${fmt(b.scale.x)}, ${fmt(b.scale.y)}, ${fmt(b.scale.z)}\n` +
    `world T  ${fmt(_v.x)}, ${fmt(_v.y)}, ${fmt(_v.z)}`;
}

/* ================================================================== *
 * トレイル
 * ================================================================== */
function rebuildTrail() {
  trail.clear();
  const a = activeActor();
  const bone = state.selectedBone;
  if (!ui.showTrail.checked || !a || !bone || !a.action) return;

  const dur = a.duration;
  if (dur <= 0) return;

  // 再生範囲のぶんだけ引く。密度はフレームレート固定で 1 フレーム 1 点。
  const { start, end } = playRange();
  const from = Math.min(start / state.fps, dur);
  const to = Math.min(end / state.fps, dur);
  const n = Math.max(2, (end - start) + 1);
  const pts = new Float32Array(n * 3);
  const saved = state.time;

  for (let i = 0; i < n; i++) {
    const pt = from + ((to - from) * i) / (n - 1);
    a.setTime(sourceTime(pt), pt);
    a.root.updateMatrixWorld(true);
    _v.setFromMatrixPosition(bone.matrixWorld);
    pts[i * 3] = _v.x; pts[i * 3 + 1] = _v.y; pts[i * 3 + 2] = _v.z;
  }
  a.setTime(sourceTime(saved), saved);
  a.root.updateMatrixWorld(true);

  const stride = ui.trailGhost.checked ? Math.max(1, Math.round(n / 24)) : 0;
  trail.build(pts, stride, viewer.unit * 0.012);
}

/* ================================================================== *
 * イベント
 * ================================================================== */
ui.btnOpen.addEventListener('click', () => ui.fileInput.click());
ui.fileInput.addEventListener('change', () => {
  handleFiles(ui.fileInput.files);
  ui.fileInput.value = '';
});

for (const ev of ['dragenter', 'dragover']) {
  window.addEventListener(ev, (e) => { e.preventDefault(); ui.dropzone.classList.add('hover'); });
}
for (const ev of ['dragleave', 'drop']) {
  window.addEventListener(ev, (e) => { e.preventDefault(); ui.dropzone.classList.remove('hover'); });
}
window.addEventListener('drop', (e) => {
  if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});

ui.btnApply.addEventListener('click', () => {
  const actor = state.actors.find((a) => a.id === ui.targetActor.value) || activeActor();
  const clip = findClip(ui.clipSelect.value);
  if (actor && clip) applyClipToActor(actor, clip);
});
ui.btnClearClip.addEventListener('click', () => {
  const actor = state.actors.find((a) => a.id === ui.targetActor.value) || activeActor();
  if (!actor) return;
  actor.dynamics = null;
  actor.clearClip();
  actor.clipEntryId = null;
  if (ui.dynEnable.checked) rebuildAllDynamics();
  recomputeDuration();
  setPlaying(false);
  trail.clear();
  updateInfo();
  updateTransportUI();
});
ui.clipSelect.addEventListener('change', () => {
  const actor = state.actors.find((a) => a.id === ui.targetActor.value) || activeActor();
  const clip = findClip(ui.clipSelect.value);
  if (actor && clip) applyClipToActor(actor, clip);
});
ui.targetActor.addEventListener('change', () => {
  state.activeActorId = ui.targetActor.value;
  state.selectedBone = null;
  renderActorList();
  buildBoneTree();
  updateInfo();
  rebuildTrail();
});
ui.applyMode.addEventListener('change', reapplyCurrent);
ui.looseMatch.addEventListener('change', reapplyCurrent);

function reapplyCurrent() {
  const actor = state.actors.find((a) => a.id === ui.targetActor.value) || activeActor();
  const clip = findClip(ui.clipSelect.value);
  if (actor && clip) applyClipToActor(actor, clip);
}

ui.compareMode.addEventListener('change', () => {
  const box = layoutActors();
  if (box) viewer.fit(box, 'persp');
});
ui.compareGap.addEventListener('input', () => {
  ui.compareGapOut.value = fmt(parseFloat(ui.compareGap.value));
  layoutActors();
});

for (const el of [ui.showMesh, ui.showSkeleton, ui.showGrid, ui.showAxes, ui.showShadow]) {
  el.addEventListener('change', applyVisibility);
}
ui.showWire.addEventListener('change', applyWireframe);
ui.matMode.addEventListener('change', applyMaterialMode);
ui.bgColor.addEventListener('input', () => viewer.setBackground(ui.bgColor.value));
// 背景の色見本だけ（ペイントの色見本も同じ .sw なので、data-bg を持つものに限る）
for (const sw of document.querySelectorAll('.sw[data-bg]')) {
  sw.addEventListener('click', () => {
    ui.bgColor.value = sw.dataset.bg;
    viewer.setBackground(sw.dataset.bg);
  });
}
ui.lightIntensity.addEventListener('input', () => {
  viewer.key.intensity = parseFloat(ui.lightIntensity.value);
  ui.lightIntensityOut.value = fmt(viewer.key.intensity);
});
ui.ambientIntensity.addEventListener('input', () => {
  viewer.hemi.intensity = parseFloat(ui.ambientIntensity.value);
  ui.ambientIntensityOut.value = fmt(viewer.hemi.intensity);
});
ui.lightAzimuth.addEventListener('input', () => {
  viewer.setLightAzimuth(parseFloat(ui.lightAzimuth.value));
  ui.lightAzimuthOut.value = ui.lightAzimuth.value;
});

function backToFreeCamera() {
  if (viewer.usingFreeCamera) return;
  ui.cameraSelect.value = '';
  applyCameraSelect();
}

for (const btn of document.querySelectorAll('[data-view]')) {
  btn.addEventListener('click', () => {
    backToFreeCamera();
    const box = currentBox();
    if (box) viewer.fit(box, btn.dataset.view);
  });
}
function currentBox() {
  _box.makeEmpty();
  let any = false;
  for (const a of state.actors) {
    if (!a.visible) continue;
    const b = a.boundingBox(new THREE.Box3());
    if (!b.isEmpty()) { _box.union(b); any = true; }
  }
  return any ? _box.clone() : null;
}
function fitAll() {
  backToFreeCamera();
  const box = currentBox();
  if (box) viewer.fit(box, 'persp');
}

/** 選んでいるもの（ボーン → 無ければ選んでいるアクター）を囲む箱。何も選んでいなければ null */
function selectionBox(bone = state.selectedBone) {
  if (bone) {
    bone.updateWorldMatrix(true, true);
    // グループなど、下にメッシュを持つノードは、そのメッシュ全体
    if (!bone.isBone) {
      const box = new THREE.Box3().setFromObject(bone);
      if (!box.isEmpty() && box.getSize(_v).lengthSq() > 0) return box;
    }
    // ボーンは点なので、親や子までの距離から、まわりの大きさを決める
    const center = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld);
    let reach = 0;
    for (const n of [bone.parent, ...bone.children]) {
      if (n && (n.isBone || !bone.isBone)) reach = Math.max(reach, _v.setFromMatrixPosition(n.matrixWorld).distanceTo(center));
    }
    const radius = Math.max(reach * 1.5, markerUnitFor(bone) * 0.25, 1e-3);
    return new THREE.Box3().setFromCenterAndSize(center, _v.setScalar((radius * 2) / Math.sqrt(3)));
  }
  const actor = activeActor();
  if (actor && actor.visible && state.actors.length > 1) {
    const box = actor.boundingBox(new THREE.Box3());
    if (!box.isEmpty()) return box;
  }
  return null;
}

function fitSelection() {
  const box = selectionBox();
  if (!box) { fitAll(); return; }       // 何も選んでいなければ、全体にフィット
  backToFreeCamera();
  viewer.fit(box, 'persp', { keepDirection: true });
}

ui.btnFit.addEventListener('click', fitAll);
ui.btnFitSel.addEventListener('click', fitSelection);
ui.btnShot.addEventListener('click', () => {
  viewer.screenshot(`${baseFileName()}_${fileStamp()}.png`);
});
ui.camFollow.addEventListener('change', () => {
  followPrev = null;
  if (ui.camFollow.checked) setCameraMode('follow');
});

/* --- ビュー左上のカメラパネル --- */
/* --- フローティングパネル：見出しをつまんで移動、クリックで開閉 --- */
let panelZ = 20;

function clampPanel(panel, left, top) {
  const area = panel.parentElement.getBoundingClientRect();
  const r = panel.getBoundingClientRect();
  const maxL = Math.max(4, area.width - r.width - 4);
  const maxT = Math.max(4, area.height - r.height - 4);
  panel.style.left = `${Math.min(Math.max(left, 4), maxL)}px`;
  panel.style.top = `${Math.min(Math.max(top, 4), maxT)}px`;
}

function setupFloatingPanel(panel) {
  const head = panel.querySelector('.float-panel-head');
  let drag = null;

  panel.addEventListener('pointerdown', () => { panel.style.zIndex = ++panelZ; }, true);

  head.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = panel.getBoundingClientRect();
    const area = panel.parentElement.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, left: r.left - area.left, top: r.top - area.top, moved: false };
    head.setPointerCapture(e.pointerId);
  });

  head.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;   // 4px までは「クリック」
    drag.moved = true;
    clampPanel(panel, drag.left + dx, drag.top + dy);
  });

  for (const ev of ['pointerup', 'pointercancel']) {
    head.addEventListener(ev, () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (!moved) panel.classList.toggle('collapsed');   // 動かさなければ開閉
    });
  }
}

const floatPanels = [...document.querySelectorAll('.float-panel')];
floatPanels.forEach(setupFloatingPanel);

// 起動時に出ている 2 枚（カメラ・録画）は縦に並べる。カメラパネルの高さは
// フォントで変わるので、決め打ちにせず実際の高さから録画パネルの位置を決める。
{
  const cam = document.getElementById('panel-camera');
  const rec = document.getElementById('panel-record');
  if (cam && rec && !cam.hidden && !rec.hidden && cam.offsetHeight > 0) {
    clampPanel(rec, rec.offsetLeft, cam.offsetTop + cam.offsetHeight + 8);
  }
}

/* カメラパネルが伸びて（FBX カメラの数値が出て）録画パネルに重なったら、録画パネルを下へ逃がす */
function keepRecordPanelClear() {
  const cam = document.getElementById('panel-camera');
  const rec = document.getElementById('panel-record');
  if (!cam || !rec || cam.hidden || rec.hidden) return;
  const a = cam.getBoundingClientRect();
  const b = rec.getBoundingClientRect();
  const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  if (overlap && b.top > a.top) clampPanel(rec, rec.offsetLeft, cam.offsetTop + cam.offsetHeight + 8);
}

/* --- パネルごとの表示 / 非表示（右クリックの「表示パネル」から） --- */

/** 見出しの文字（開閉キャレットを除いたもの）をパネルの名前として使う */
function panelTitle(panel) {
  return panel.querySelector('.float-panel-head').firstChild.textContent.trim();
}

function setPanelVisible(panel, on) {
  // 別ウインドウに出しているカーブエディタをしまうときは、先にビューへ戻す
  if (!on && panel === ui.curvePanel && curvePopup) dockCurvePanel();
  panel.hidden = !on;
  if (!on) return;
  panel.style.zIndex = ++panelZ;
  // 前に置いた場所が今のビューより外なら引き戻す
  if (panel.style.left) clampPanel(panel, parseFloat(panel.style.left), parseFloat(panel.style.top));
}

function panelMenuItems() {
  return [
    ...floatPanels.map((panel) => ({
      label: panelTitle(panel),
      checked: !panel.hidden,
      action: () => setPanelVisible(panel, panel.hidden),
    })),
    { separator: true },
    { label: '全て表示', action: () => floatPanels.forEach((p) => setPanelVisible(p, true)) },
    { label: '全て非表示', action: () => floatPanels.forEach((p) => setPanelVisible(p, false)) },
  ];
}

// ビューが狭くなってもパネルが画面外に出ないようにする
window.addEventListener('resize', () => {
  for (const panel of floatPanels) {
    if (!panel.style.left) continue;
    clampPanel(panel, parseFloat(panel.style.left), parseFloat(panel.style.top));
  }
});
ui.camBoneLock.addEventListener('change', () => setBoneLock(ui.camBoneLock.checked));
// 無限平面はグリッドの代わりになるので、出したらグリッドは伏せる。
// 消したときは元の状態に戻す。
let gridBeforePlane = null;

ui.showOriginPlane.addEventListener('change', () => {
  const on = ui.showOriginPlane.checked;
  viewer.setOriginPlaneVisible(on);
  if (on) {
    if (gridBeforePlane === null) gridBeforePlane = ui.showGrid.checked;
    ui.showGrid.checked = false;
  } else if (gridBeforePlane !== null) {
    ui.showGrid.checked = gridBeforePlane;
    gridBeforePlane = null;
  }
  applyVisibility();
});

ui.showBackdrop.addEventListener('change', () => viewer.setBackdropVisible(ui.showBackdrop.checked));

ui.backdropScale.addEventListener('input', () => {
  const v = parseFloat(ui.backdropScale.value);
  ui.backdropScaleOut.value = fmt(v, 1);
  viewer.setBackdropScale(v);
  updateCellReadouts();
});
ui.planeCell.addEventListener('input', applyCellSizes);
ui.backdropCell.addEventListener('input', applyCellSizes);
ui.cellUnit.addEventListener('change', updateCellReadouts);
ui.planeColor.addEventListener('input', () => viewer.setPlaneColor(ui.planeColor.value));
ui.backdropColor.addEventListener('input', () => viewer.setBackdropColor(ui.backdropColor.value));

/**
 * 1 ワールド単位が何 cm か。
 * FBX の GlobalSettings.UnitScaleFactor から取る（cm 製なら 1、m 製なら 100）。
 */
function cmPerUnit() {
  const a = activeActor() || state.actors[0];
  return (a && a.cmPerUnit) || 1;
}

/** cm で書かれた長さを表示用の文字列にする */
function formatLength(cm) {
  return ui.cellUnit.value === 'm' ? `${fmt(cm / 100, 2)} m` : `${fmt(cm, 0)} cm`;
}

/** スライダーは cm 指定。ファイルの単位に合わせてワールド単位へ換算する */
function applyCellSizes() {
  const k = cmPerUnit();
  viewer.setPlaneCellSize(parseFloat(ui.planeCell.value) / k);
  viewer.setBackdropCellSize(parseFloat(ui.backdropCell.value) / k);
  updateCellReadouts();
}

function updateCellReadouts() {
  ui.planeCellOut.value = formatLength(parseFloat(ui.planeCell.value));
  ui.backdropCellOut.value = formatLength(parseFloat(ui.backdropCell.value));
}

/* --- HDRI 環境光 --- */
async function loadEnvironmentFile(file) {
  ui.envStatus.textContent = `${file.name} を読み込み中…`;
  try {
    const size = await viewer.loadEnvironment(file);
    viewer.setEnvIntensity(parseFloat(ui.envIntensity.value));
    viewer.setEnvRotation(parseFloat(ui.envRotation.value));
    viewer.setEnvAsBackground(ui.envBg.checked);
    ui.envStatus.textContent = size
      ? `${file.name}（${size[0]}x${size[1]}）`
      : file.name;
  } catch (err) {
    ui.envStatus.textContent = `読み込めませんでした: ${err.message}`;
  }
}

ui.envLoad.addEventListener('click', () => ui.envFile.click());
ui.envFile.addEventListener('change', () => {
  if (ui.envFile.files[0]) loadEnvironmentFile(ui.envFile.files[0]);
  ui.envFile.value = '';
});
ui.envClear.addEventListener('click', () => {
  viewer.clearEnvironment();
  ui.envStatus.textContent = 'HDRI 未読み込み';
});
ui.envIntensity.addEventListener('input', () => {
  const v = parseFloat(ui.envIntensity.value);
  ui.envIntensityOut.value = fmt(v);
  viewer.setEnvIntensity(v);
});
ui.envRotation.addEventListener('input', () => {
  const v = parseFloat(ui.envRotation.value);
  ui.envRotationOut.value = String(Math.round(v));
  viewer.setEnvRotation(v);
});
ui.envBg.addEventListener('change', () => viewer.setEnvAsBackground(ui.envBg.checked));

ui.boneFilter.addEventListener('input', filterBoneTree);
ui.showBoneMarker.addEventListener('change', updateBoneMarker);
ui.boneMarkerSize.addEventListener('input', () => {
  ui.boneMarkerSizeVal.textContent = (parseFloat(ui.boneMarkerSize.value) || 1).toFixed(2);
  updateBoneMarker();
});
ui.showTrail.addEventListener('change', rebuildTrail);
ui.trailGhost.addEventListener('change', rebuildTrail);

ui.btnPlay.addEventListener('click', () => setPlaying(!state.playing));
ui.btnFirst.addEventListener('click', () => { setPlaying(false); seekToFrame(playRange().start); });
ui.btnLast.addEventListener('click', () => { setPlaying(false); seekToFrame(playRange().end); });
ui.btnPrev.addEventListener('click', () => { setPlaying(false); seekToFrame(currentFrame() - 1); });
ui.btnNext.addEventListener('click', () => { setPlaying(false); seekToFrame(currentFrame() + 1); });

ui.seek.addEventListener('pointerdown', () => { state.scrubbing = true; });
window.addEventListener('pointerup', () => { state.scrubbing = false; });
ui.seek.addEventListener('input', () => {
  seekToFrame(parseInt(ui.seek.value, 10));
});

/* --- 範囲の入力欄 --- */
ui.rangeStart.addEventListener('change', () => {
  setRange(parseInt(ui.rangeStart.value, 10) || 0, state.rangeEnd);
});
ui.rangeEnd.addEventListener('change', () => {
  setRange(state.rangeStart, parseInt(ui.rangeEnd.value, 10) || 0);
});
ui.rangeIn.addEventListener('click', () => setRange(currentFrame(), state.rangeEnd));
ui.rangeOut.addEventListener('click', () => setRange(state.rangeStart, currentFrame()));
ui.rangeReset.addEventListener('click', resetRange);

ui.fpsSelect.addEventListener('change', () => {
  if (ui.fpsSelect.value === 'custom') {
    ui.fpsCustom.hidden = false;
    state.fps = Math.max(1, parseInt(ui.fpsCustom.value, 10) || 30);
  } else {
    ui.fpsCustom.hidden = true;
    state.fps = parseInt(ui.fpsSelect.value, 10);
  }
  recomputeDuration();
  updateTransportUI();
  updateInfo();
  if (ui.dynEnable.checked) rebuildAllDynamics();
  rebuildTrail();
});
ui.fpsCustom.addEventListener('input', () => {
  state.fps = Math.max(1, parseInt(ui.fpsCustom.value, 10) || 30);
  recomputeDuration();
  updateTransportUI();
  updateInfo();
  if (ui.dynEnable.checked) rebuildAllDynamics();
  rebuildTrail();
});
ui.speedSelect.addEventListener('change', () => setSpeed(parseFloat(ui.speedSelect.value)));
ui.loop.addEventListener('change', () => {
  state.loop = ui.loop.checked;
  for (const a of state.actors) a.setLoop(state.loop);
});

ui.btnSidebarL.addEventListener('click', () => {
  ui.app.classList.toggle('hide-left');
  requestAnimationFrame(() => viewer.resize());
});
ui.btnSidebarR.addEventListener('click', () => {
  ui.app.classList.toggle('hide-right');
  requestAnimationFrame(() => viewer.resize());
});

/* カーブエディタを別ウインドウに出しているときは、そのウインドウからも同じ関数を呼ぶ */
function onShortcutKey(e) {
  const t = e.target;
  if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
  const step = e.shiftKey ? 10 : 1;
  // Ctrl+S（保存）や Ctrl+F（検索）など、ブラウザの操作と取り違えないように、
  // 修飾キーを押しているときは文字キーのショートカットを走らせない（Ctrl+Z だけは別）。
  const mod = e.ctrlKey || e.metaKey || e.altKey;
  if (mod && /^Key/.test(e.code) && e.code !== 'KeyZ' && e.code !== 'KeyY') return;
  switch (e.code) {
    case 'Space': e.preventDefault(); setPlaying(!state.playing); break;
    case 'ArrowLeft': e.preventDefault(); setPlaying(false); seekToFrame(currentFrame() - step); break;
    case 'ArrowRight': e.preventDefault(); setPlaying(false); seekToFrame(currentFrame() + step); break;
    case 'Home': e.preventDefault(); setPlaying(false); seekToFrame(0); break;
    case 'End': e.preventDefault(); setPlaying(false); seekToFrame(totalFrames()); break;
    // カーブエディタの上にマウスがあるときは、カーブの表示を合わせる（Maya と同じ）
    case 'KeyF': if (curveHovered()) curveView.fit(true); else fitSelection(); break;
    case 'KeyA': if (curveHovered()) curveView.fit(); else fitAll(); break;
    case 'KeyP': setPaintMode(!state.paintMode); break;
    case 'KeyZ':
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        // ペイントモード中はペイントの線を、それ以外は動きの編集を戻す
        if (!state.paintMode && e.shiftKey) { redoEdit(); break; }
        if (!state.paintMode && undoEdit()) break;
        if (!state.paintMode && editHistory.redo.length) break;   // 戻し切ったあとに、ペイントまで消さない
        paint.undo();
        renderPaintLayers();
      }
      break;
    case 'KeyY':
      if ((e.ctrlKey || e.metaKey) && !state.paintMode) { e.preventDefault(); redoEdit(); }
      break;
    case 'Delete':
    case 'Backspace':
      if (curveHovered()) { e.preventDefault(); curveView.deleteSelected(); }
      break;
    case 'KeyS':
      // カーブエディタでレイヤを編集中は、S でキーを打つ（Maya と同じ）
      if (curveHovered() && curveView.set?.layer) { curveView.insertKeys(sourceTime(state.time) * state.fps); break; }
      ui.showSkeleton.checked = !ui.showSkeleton.checked; applyVisibility(); break;
    case 'KeyE': toggleRotateGizmo(); break;
    case 'KeyG': toggleCompGuides(); break;
    case 'KeyW': ui.showWire.checked = !ui.showWire.checked; applyWireframe(); break;
    default: break;
  }
}
window.addEventListener('keydown', onShortcutKey);

/* ================================================================== *
 * IK（腕・足）
 * ================================================================== */
function ikFor(actor) {
  if (!actor.ik) actor.ik = new ActorIK(actor);
  return actor.ik;
}

/** IK のコントローラに付いた編集（カーブの束とレイヤ）を捨てる */
function forgetIkEdits(actor) {
  for (const [key, set] of curveSets) if (set.node && set.node.userData.mcIk && isUnder(set.node, actor.root)) curveSets.delete(key);
  if (actor.layer) {
    for (const [key, set] of actor.layer.sets) if (set.node && set.node.userData.mcIk) actor.layer.sets.delete(key);
  }
  curveKey = null;
}

function ikHasEdits(actor) {
  for (const set of curveSets.values()) if (set.node && set.node.userData.mcIk && set.edited && isUnder(set.node, actor.root)) return true;
  if (actor.layer) for (const set of actor.layer.sets.values()) if (set.node && set.node.userData.mcIk && set.edited) return true;
  return false;
}

/** コントローラを消す（クリップからトラックも外す）。モーションは当て直さない */
function dropIk(actor) {
  if (!actor.ik) return;
  forgetIkEdits(actor);
  actor.ik.remove();
  ikSig = '';
}

/** トラックを足したり外したりしたクリップを、ミキサーに当て直す */
function rebindClip(actor) {
  const clip = actor.action ? actor.action.getClip() : null;
  if (!clip) return;
  const label = actor.clipLabel;
  actor.setClip(clip, label);
  actor.setLoop(state.loop);
  actor.dynamics = null;
  if (ui.dynEnable.checked) rebuildAllDynamics();
  curveKey = null;
  applyTime(true);
  rebuildTrail();
}

/** ベイクする時刻。FBX が 1 フレームごとにキーを持っていればその時刻、粗ければ今の fps で刻む */
function ikBakeTimes(actor, clip) {
  const names = new Set();
  for (const ch of Object.values(actor.ik.chains)) for (const b of [ch.upper, ch.lower, ch.end]) names.add(`${b.name}.quaternion`);
  let best = null;
  for (const t of clip.tracks) if (names.has(t.name) && (!best || t.times.length > best.length)) best = t.times;
  if (best && best.length >= 2) {
    const step = (best[best.length - 1] - best[0]) / (best.length - 1);
    if (step <= 1 / 23) return Array.from(best);
  }
  const n = Math.max(1, Math.round(clip.duration * state.fps));
  return Array.from({ length: n + 1 }, (_, i) => Math.min(i / state.fps, clip.duration));
}

function bakeIk(actor) {
  const clip = actor.action ? actor.action.getClip() : null;
  if (!clip) return 0;
  const ik = ikFor(actor);
  forgetIkEdits(actor);
  const times = ikBakeTimes(actor, clip);
  const count = ik.bake(clip, times, (t) => actor.setTimeRaw(t));
  ik.enabled = ui.ikEnable.checked;
  rebindClip(actor);
  ikSig = '';
  return count ? { count, frames: times.length } : 0;
}

/* ------------------------------------------------------------------ *
 * IK のコントローラを、ビューの中でつかんで動かす
 *
 * コントローラの位置に小さな目印を出す（四角＝手首・足首、ひし形＝ひじ・ひざの向き）。
 * 目印をクリックすると移動の矢印（ギズモ）が出て、ドラッグした分が今のフレームのキーになる。
 * キーの入れ先は、カーブエディタの「編集先」に合わせる。
 *   レイヤ（差分）… 今のフレームにレイヤのキーを打って、その値を変える
 *   元のカーブ     … 今のフレームのキーを動かす（「なじませ幅」の分だけ前後も一緒に動く）
 * ------------------------------------------------------------------ */
const ikMarkers = new THREE.Group();
viewer.gizmos.add(ikMarkers);
const ikMarkerGeo = { ctrl: new THREE.BoxGeometry(1, 1, 1), pole: new THREE.OctahedronGeometry(0.75) };
const IK_MARKER_COLOR = { ctrl: 0xffd24a, pole: 0x5fd0ff, picked: 0xffffff };
const ikMarkerMap = new Map();          // ノードの uuid -> { mesh, actor, node, key, label, pole }
const ikProxy = new THREE.Object3D();   // ギズモがつかむ相手（ワールド座標）。コントローラ本体は毎フレーム書き換わるので直接はつかませない
viewer.scene.add(ikProxy);
const ikGizmo = new TransformControls(viewer.camera, ui.canvas);
ikGizmo.setMode('translate');
ikGizmo.setSpace('world');
ikGizmo.setSize(0.8);
ikGizmo.enabled = false;
// 表示・非表示は attach / detach で切り替える（ヘルパーの visible は TransformControls が毎フレーム上書きする）
viewer.gizmos.add(ikGizmo.getHelper());
let ikPick = null;                      // いまつかんでいるコントローラ（ikMarkerMap の値）
let ikDrag = null;                      // ドラッグ中の控え
let ikRotate = false;                   // IK のコントローラを、移動ではなく回転で動かす
let boneGizmoOn = false;                // 選んだ骨に回転ギズモを出す（E で切り替え）
let gizTarget = null;                   // ギズモが今つかんでいるもの { kind: 'ik' | 'bone', node, actor, label }
let camPick = null;                     // いまつかんでいる FBX のカメラ（fbxCameras の要素）
let gizBlocked = null;                  // IK が動かしているので回せなかった骨（同じ案内を出し続けないため）

let gizmoHintTimer = 0;
function gizmoHint(text) {
  ui.gizmoHint.textContent = text;
  ui.gizmoHint.hidden = false;
  clearTimeout(gizmoHintTimer);
  gizmoHintTimer = setTimeout(() => { ui.gizmoHint.hidden = true; }, 4500);
  if (!ui.ikPanel.hidden) ui.ikStatus.textContent = text;
}

const keyWord = () => (ui.curveMode.value === 'layer' ? 'レイヤのキー' : 'キー');

/** ギズモでつかむもの。IK のコントローラが先、次に（回転ギズモがオンなら）選んでいる骨 */
function resolveGizmoTarget() {
  if (ikPick) return { kind: 'ik', node: ikPick.node, actor: ikPick.actor, label: ikPick.label, pole: ikPick.pole };
  if (camPick) {
    // いま覗いているカメラは、選んだままにするが、ギズモは出さない（ビュー操作で動かす）
    if (!fbxCameras.includes(camPick)) camPick = null;
    else if (viewer.activeCamera === camPick.camera || !camPick.actor.action || recording) return null;
    else return { kind: 'cam', node: camPick.node, actor: camPick.actor, label: `カメラ ${camPick.name}` };
  }
  const bone = state.selectedBone;
  if (!boneGizmoOn || !bone || recording) return null;
  const actor = state.actors.find((a) => a.visible && a.action && isUnder(bone, a.root));
  if (!actor || bone === actor.root || !bone.parent) return null;
  // IK が動かしている骨は、回しても IK が上書きするので、つかませない
  if (actor.ik && actor.ik.active) {
    for (const key of Object.keys(actor.ik.rigs)) {
      const ch = actor.ik.chains[key];
      if (ch && (bone === ch.upper || bone === ch.lower || bone === ch.end)) {
        if (gizBlocked !== bone) {
          gizBlocked = bone;
          gizmoHint(`${bone.name} は IK で動いているので、直接は回せません。IK のコントローラ（黄色の目印）を動かすか、「IK を使う」を外してください`);
        }
        return null;
      }
    }
  }
  gizBlocked = null;
  return { kind: 'bone', node: bone, actor, label: bone.name };
}

/** 骨の回転ギズモのオン / オフ（E）。IK のコントローラをつかんでいるときは、移動と回転の切り替え */
function toggleRotateGizmo() {
  if (camPick && !ikPick) {
    ikRotate = !ikRotate;
    gizmoHint(ikRotate ? `カメラ ${camPick.name} を回します（E で移動に戻す）` : `カメラ ${camPick.name} を移動します（E で回転）`);
    return;
  }
  if (ikPick) {
    if (ikPick.pole) { gizmoHint('ひじ・ひざの向きのコントローラは、移動だけです'); return; }
    ikRotate = !ikRotate;
    gizmoHint(ikRotate ? `${ikPick.label} を回します（E で移動に戻す）` : `${ikPick.label} を移動します（E で回転）`);
    return;
  }
  boneGizmoOn = !boneGizmoOn;
  gizBlocked = null;
  if (!boneGizmoOn) gizmoHint('骨の回転ギズモをオフにしました');
  else if (!state.selectedBone) gizmoHint('骨の回転ギズモをオンにしました。骨を選ぶと、回転の輪が出ます（E でオフ）');
  else gizmoHint(`輪をドラッグすると ${state.selectedBone.name} が回り、今のフレームに${keyWord()}が入ります（E でオフ）`);
}

function selectIkControl(entry) {
  if (ikPick === entry) return;
  ikPick = entry || null;
  ikRotate = false;
  if (!ikPick) return;
  camPick = null;
  // カーブエディタの「対象」も同じコントローラにする（キーが見える・Ctrl+Z が効く）
  const id = `ik-${ikPick.actor.id}-${ikPick.key}`;
  curveTargetSig = '';
  refreshCurves();
  if ([...ui.curveTarget.options].some((o) => o.value === id)) { ui.curveTarget.value = id; curveKey = null; }
  ui.ikStatus.textContent = `${ikPick.label} をつかみました。矢印をドラッグすると、今のフレームに${ui.curveMode.value === 'layer' ? 'レイヤの' : ''}キーが入ります`;
}

/** 毎フレーム：目印をコントローラの位置に合わせる */
function updateIkGizmo() {
  const a = activeActor();
  const list = a && a.ik && a.ik.active && !recording ? a.ik.controls() : [];
  const alive = new Set();
  const cam = viewer.activeCamera;
  cam.updateMatrixWorld();
  for (const c of list) {
    alive.add(c.node.uuid);
    let e = ikMarkerMap.get(c.node.uuid);
    if (!e) {
      const pole = c.key.endsWith('-pole');
      const mesh = new THREE.Mesh(
        pole ? ikMarkerGeo.pole : ikMarkerGeo.ctrl,
        new THREE.MeshBasicMaterial({ depthTest: false, transparent: true, opacity: 0.9 }),
      );
      mesh.renderOrder = 14;
      mesh.frustumCulled = false;
      ikMarkers.add(mesh);
      e = { mesh, actor: a, node: c.node, key: c.key, label: c.label, pole };
      ikMarkerMap.set(c.node.uuid, e);
    }
    c.node.updateWorldMatrix(true, false);
    e.mesh.position.setFromMatrixPosition(c.node.matrixWorld);
    // 画面の上でいつも同じくらいの大きさに見せる
    const dist = cam.isPerspectiveCamera ? _v.copy(e.mesh.position).applyMatrix4(cam.matrixWorldInverse).length() : viewer.unit * 2;
    const fov = cam.isPerspectiveCamera ? Math.tan(THREE.MathUtils.degToRad(cam.getEffectiveFOV()) / 2) : 0.4;
    e.mesh.scale.setScalar(Math.max(dist * fov * 0.026, 1e-6));
    e.mesh.material.color.setHex(e === ikPick ? IK_MARKER_COLOR.picked : (e.pole ? IK_MARKER_COLOR.pole : IK_MARKER_COLOR.ctrl));
  }
  for (const [id, e] of ikMarkerMap) {
    if (alive.has(id)) continue;
    e.mesh.removeFromParent();
    e.mesh.material.dispose();
    ikMarkerMap.delete(id);
    if (ikPick === e) selectIkControl(null);
  }

  // ギズモを、つかんでいるものに合わせる
  if (ikGizmo.dragging) return;
  const target = resolveGizmoTarget();
  if ((target ? target.node : null) !== (gizTarget ? gizTarget.node : null)) {
    if (target) ikGizmo.attach(ikProxy); else ikGizmo.detach();
    ikGizmo.enabled = !!target;
  }
  gizTarget = target;
  if (!target) return;
  const mode = target.kind === 'bone' || (ikRotate && !target.pole) ? 'rotate' : 'translate';
  const space = mode === 'rotate' || target.kind === 'cam' ? 'local' : 'world';     // 回転とカメラは、そのものの軸で動かす
  if (ikGizmo.mode !== mode || ikGizmo.space !== space) {
    ikGizmo.setMode(mode);
    ikGizmo.setSpace(space);
    ikGizmo.setSize(mode === 'rotate' ? 0.6 : 0.8);
  }
  ikGizmo.camera = cam;
  target.node.updateWorldMatrix(true, false);
  target.node.matrixWorld.decompose(ikProxy.position, ikProxy.quaternion, _gizScale);
}
const _gizScale = new THREE.Vector3();
const _gizQ = new THREE.Quaternion();
const _gizD = new THREE.Quaternion();
const _gizE = new THREE.Euler();
const RAD2DEG = 180 / Math.PI;
const ROT_IDS = ['rx', 'ry', 'rz'];
const nearAngle = (v, ref) => v + 360 * Math.round((ref - v) / 360);

/**
 * キーの入れ先を決める。「編集先」がレイヤならレイヤ。元のカーブでも、そのノードに
 * 元のキーが無ければレイヤに入れる（カメラ自身にキーが無く、親のロケーターが動いている FBX など）。
 * @returns {'layer' | 'base' | null} null は、レイヤがオフで入れられないとき
 */
function keyDestination(actor, node, ids, drag) {
  let dest = 'layer';
  if (ui.curveMode.value !== 'layer') {
    const clip = actor.action ? actor.action.getClip() : null;
    const set = clip ? curveSetFor(node, clip) : null;
    if (set && ids.every((id) => { const c = set.channel(id); return c && c.times.length; })) dest = 'base';
    else drag.fallback = true;
  }
  if (dest === 'layer') {
    if (!actor.layer) {
      actor.layer = new AnimLayer();
      actor.layer.enabled = ui.layerEnable.checked;
      actor.layer.weight = parseFloat(ui.layerWeight.value);
    }
    const w = actor.layer.enabled ? actor.layer.weight : 0;
    if (!(w > 1e-3)) { gizmoHint('レイヤがオフ（またはウェイト 0）なので動かせません。「レイヤを使う」を入れてください'); return null; }
  }
  drag.dest = dest;
  return dest;
}

function dragUndo(drag, set) {
  if (!drag.undo) drag.undo = new Set();
  if (drag.undo.has(set)) return;
  drag.undo.add(set);
  set.pushUndo();
}

/** なじませ幅つきで、キー k の値を delta だけ動かす */
function nudgeKey(c, k, delta) {
  const N = (parseFloat(ui.curveFalloff.value) || 0) / state.fps;
  c.values[k] += delta;
  for (let i = 0; N > 0 && i < c.times.length; i++) {
    const dist = Math.abs(c.times[i] - c.times[k]);
    if (i !== k && dist < N) c.values[i] += delta * 0.5 * (1 + Math.cos((Math.PI * dist) / N));
  }
}

function nearestKey(times, t) {
  let k = 0;
  for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - t) < Math.abs(times[k] - t)) k = i;
  return k;
}

const IK_AXES = [['tx', 'x'], ['ty', 'y'], ['tz', 'z']];

/** ノードを、親から見た位置 want へ動かすキーを、今のフレームに書く */
function writeNodePos(actor, node, want, drag) {
  const dest = keyDestination(actor, node, ['tx', 'ty', 'tz'], drag);
  if (!dest) return false;
  const t = sourceTime(state.time);
  if (dest === 'layer') {
    const w = actor.layer.weight;
    const set = actor.layer.setFor(node);
    dragUndo(drag, set);
    for (const [id, ax] of IK_AXES) {
      const c = set.channel(id);
      const i = set.insertKey(c, t);
      c.values[i] += (want[ax] - node.position[ax]) / w;
    }
  } else {
    const set = curveSetFor(node, actor.action.getClip());
    dragUndo(drag, set);
    for (const [id, ax] of IK_AXES) {
      const c = set.channel(id);
      nudgeKey(c, nearestKey(c.times, t), want[ax] - node.position[ax]);
    }
    set.apply(['pos']);
  }
  return true;
}

/** ノードを、親から見た向き want にするキーを、今のフレームに書く */
function writeNodeRot(actor, node, want, drag) {
  const dest = keyDestination(actor, node, ROT_IDS, drag);
  if (!dest) return false;
  const order = node.rotation.order;
  const t = sourceTime(state.time);
  // いまレイヤが足している回転（元の向き = 今の向き × その逆）
  const layer = actor.layer;
  const w = layer && layer.enabled ? layer.weight : 0;
  const lset = layer ? layer.sets.get(node.uuid) : null;
  const cur = _gizD.identity();
  if (lset && w && lset.hasKeys('rot')) {
    _gizE.set(...ROT_IDS.map((id) => (evalChannel(lset.channel(id), t) * w) / RAD2DEG), order);
    cur.setFromEuler(_gizE);
  }
  const toDeg = (q) => { _gizE.setFromQuaternion(q, order); return [_gizE.x * RAD2DEG, _gizE.y * RAD2DEG, _gizE.z * RAD2DEG]; };

  if (dest === 'layer') {
    const set = layer.setFor(node);
    dragUndo(drag, set);
    // 差分 = 元の向きの逆 × 回したあとの向き
    const base = node.quaternion.clone().multiply(cur.clone().invert());
    const deg = toDeg(base.invert().multiply(want));
    ROT_IDS.forEach((id, k) => {
      const c = set.channel(id);
      const i = set.insertKey(c, t);
      c.values[i] = nearAngle(deg[k] / w, c.values[i]);
    });
  } else {
    const set = curveSetFor(node, actor.action.getClip());
    const ch = ROT_IDS.map((id) => set.channel(id));
    dragUndo(drag, set);
    const k = nearestKey(ch[0].times, t);
    // 元のカーブに入れる向き（レイヤの分を除く）。オイラー角は、今の値に近い表し方を選ぶ
    const a = toDeg(want.clone().multiply(cur.clone().invert()));
    const mid = 'XYZ'.indexOf(order[1]);
    const old = ch.map((c) => c.values[k]);
    const a1 = a.map((v, i) => nearAngle(v, old[i]));
    const a2 = a.map((v, i) => nearAngle(i === mid ? 180 - v : v + 180, old[i]));
    const far = (c) => Math.abs(c[0] - old[0]) + Math.abs(c[1] - old[1]) + Math.abs(c[2] - old[2]);
    const next = far(a2) < far(a1) - 1e-3 ? a2 : a1;
    ch.forEach((c, ci) => nudgeKey(c, k, next[ci] - old[ci]));
    set.apply(['rot']);
  }
  return true;
}

/** どこにキーを入れたかの案内文 */
function keyNote(drag) {
  const where = drag.dest === 'layer' ? 'レイヤのキー' : 'キー';
  return `${currentFrame()} フレームに${where}を入れました${drag.fallback && drag.dest === 'layer' ? '（元のカーブにキーが無いので、レイヤに入れています）' : ''}`;
}

/** カメラを選ぶ / 放す。選ぶと、カーブエディタの「対象」もそのカメラになる */
function selectCamera(entry, { quiet = false } = {}) {
  if (camPick === (entry || null)) return;
  camPick = entry || null;
  ikRotate = false;
  if (!camPick) return;
  if (ikPick) { ikPick = null; }
  const id = camPick.id;
  curveTargetSig = '';
  refreshCurves();
  if ([...ui.curveTarget.options].some((o) => o.value === id)) { ui.curveTarget.value = id; curveKey = null; }
  if (!quiet) gizmoHint(`カメラ ${camPick.name} をつかみました。矢印で移動、E で回転に切り替え。動かすと今のフレームにキーが入ります`);
}

/* ------------------------------------------------------------------ *
 * カメラビューのまま、ビュー操作でカメラを動かす（Maya のルックスルー）
 *   右ドラッグ … カーソルの下の点を中心に、カメラを回す
 *   中ドラッグ … カメラを上下左右に動かす
 *   ホイール   … カメラを前後に動かす
 * 動かした分は、今のフレームのキーになる（入れ先は IK やカメラのギズモと同じ）。
 * ------------------------------------------------------------------ */
const _navM = new THREE.Matrix4();
const _navM2 = new THREE.Matrix4();
const _navPos = new THREE.Vector3();
const _navQuat = new THREE.Quaternion();
const _navScale = new THREE.Vector3();
const _navLP = new THREE.Vector3();
const _navLQ = new THREE.Quaternion();
const _navLS = new THREE.Vector3();
const _navQ = new THREE.Quaternion();
const _navAxis = new THREE.Vector3();
const NAV_UP = new THREE.Vector3(0, 1, 0);
let camNav = null;            // ドラッグ中の控え { entry, drag, dist }
let camNavWheel = null;       // ホイールの連続操作を 1 回の取り消しにまとめる { entry, drag, at }
let camNavHintAt = 0;

/**
 * カメラビューでの回転の中心・距離の基準を決める。決め方はフリーカメラと同じ（resolveOrbitPivot）：
 * カーソルの下のキャラクターの面、無ければ選んでいるもの・選んでいるモデルの中心。
 * 中心にできるものが何も無いときだけ、画面の真ん中の先の点にする。
 */
function resolveCamNavPivot(clientX, clientY) {
  resolveOrbitPivot(clientX, clientY);
  if (_orbitPivotFound) return;
  const cam = viewer.activeCamera;
  cam.updateWorldMatrix(true, false);
  cam.matrixWorld.decompose(_navPos, _navQuat, _navScale);
  _navAxis.set(0, 0, -1).applyQuaternion(_navQuat);
  _orbitPivot.copy(_navPos).addScaledVector(_navAxis, viewer.unit);
}

function activeFbxCamera() {
  return fbxCameras.find((c) => c.camera === viewer.activeCamera) || null;
}

/** カメラビューでの操作を始められるなら、控えを作って返す */
function camNavStart() {
  const entry = activeFbxCamera();
  if (!entry || recording) return null;
  if (!ui.camNavEdit.checked || !entry.actor.action) {
    if (performance.now() - camNavHintAt > 5000) {
      camNavHintAt = performance.now();
      gizmoHint(ui.camNavEdit.checked
        ? 'このカメラにはモーションが当たっていないので、動かせません'
        : 'カメラパネルの「ビュー操作でカメラを動かす」を入れると、カメラビューのままカメラを動かせます');
    }
    return null;
  }
  setPlaying(false);
  entry.camera.updateWorldMatrix(true, false);
  entry.camera.matrixWorld.decompose(_navPos, _navQuat, _navScale);
  return { entry, drag: { moved: false }, dist: Math.max(_navPos.distanceTo(_orbitPivot), viewer.unit * 0.05) };
}

/** 見ているカメラを、ワールドの位置 pos・向き quat（quat を省くと位置だけ）にするキーを書く */
function camNavWrite(nav, pos, quat) {
  const { entry, drag } = nav;
  const view = entry.camera;
  const node = entry.node;
  view.updateWorldMatrix(true, false);
  view.matrixWorld.decompose(_navLP, _navLQ, _navScale);
  _navM.compose(pos, quat || _navLQ, _navScale);
  // 見るためのカメラは、FBX のカメラノードの子（向きを直してある）。ノードの位置と向きに直す
  if (view !== node) { view.updateMatrix(); _navM.multiply(_navM2.copy(view.matrix).invert()); }
  node.parent.updateWorldMatrix(true, false);
  _navM.premultiply(_navM2.copy(node.parent.matrixWorld).invert());
  _navM.decompose(_navLP, _navLQ, _navLS);
  let ok = writeNodePos(entry.actor, node, _navLP, drag);
  if (ok && quat) ok = writeNodeRot(entry.actor, node, _navLQ.normalize(), drag);
  if (!ok) return;
  drag.moved = true;
  applyTime(true);
  curveView.requestDraw();
}

function camNavOrbit(nav, dTheta, dPhi) {
  const view = nav.entry.camera;
  view.updateWorldMatrix(true, false);
  view.matrixWorld.decompose(_navPos, _navQuat, _navScale);
  _navQ.setFromAxisAngle(NAV_UP, -dTheta);
  _navAxis.set(1, 0, 0).applyQuaternion(_navQuat).normalize();
  _navQ.multiply(new THREE.Quaternion().setFromAxisAngle(_navAxis, -dPhi));
  _navPos.sub(_orbitPivot).applyQuaternion(_navQ).add(_orbitPivot);
  camNavWrite(nav, _navPos, _navQuat.premultiply(_navQ));
}

/** right / up / forward（カメラから見た向き）へ、それぞれの量だけ動かす */
function camNavMove(nav, right, up, forward) {
  const view = nav.entry.camera;
  view.updateWorldMatrix(true, false);
  view.matrixWorld.decompose(_navPos, _navQuat, _navScale);
  _navPos.add(_navAxis.set(right, up, -forward).applyQuaternion(_navQuat));
  camNavWrite(nav, _navPos, null);
}

function camNavEnd(nav) {
  if (!nav || !nav.drag.moved) return;
  curveKey = null;
  rebuildTrail();
  updateCurveStatus();
  gizmoHint(`カメラ ${nav.entry.name} を動かして、${keyNote(nav.drag)}`);
}

/* ホイール。フリーカメラのときは OrbitControls の仕事なので、何もしない */
ui.canvas.addEventListener('wheel', (e) => {
  if (viewer.usingFreeCamera) return;
  e.preventDefault();
  const now = performance.now();
  if (!camNavWheel || now - camNavWheel.at > 600 || camNavWheel.entry !== activeFbxCamera()) {
    resolveCamNavPivot(e.clientX, e.clientY);
    camNavWheel = camNavStart();
    if (!camNavWheel) return;
  }
  camNavWheel.at = now;
  const step = THREE.MathUtils.clamp(-e.deltaY / 100, -3, 3) * 0.1;
  camNavMove(camNavWheel, 0, 0, camNavWheel.dist * step);
  camNavWheel.dist = Math.max(camNavWheel.dist * (1 - step), viewer.unit * 0.05);
  clearTimeout(camNavWheel.timer);
  const nav = camNavWheel;
  nav.timer = setTimeout(() => camNavEnd(nav), 500);
}, { passive: false });

/** 画面の (x, y) の近くにあるカメラアイコン。無ければ null */
function cameraIconAt(clientX, clientY) {
  const rect = ui.canvas.getBoundingClientRect();
  let best = null;
  let bestD = 22;       // px
  for (const c of fbxCameras) {
    if (!c.icon.visible) continue;
    _v.copy(c.icon.position).project(viewer.activeCamera);
    if (_v.z < -1 || _v.z > 1) continue;
    const d = Math.hypot(rect.left + (_v.x * 0.5 + 0.5) * rect.width - clientX, rect.top + (-_v.y * 0.5 + 0.5) * rect.height - clientY);
    if (d < bestD) { best = c; bestD = d; }
  }
  return best;
}

/** 画面の (x, y) の近くにある目印。無ければ null */
function ikMarkerAt(clientX, clientY) {
  const rect = ui.canvas.getBoundingClientRect();
  let best = null;
  let bestD = 14;       // px
  for (const e of ikMarkerMap.values()) {
    _v.copy(e.mesh.position).project(viewer.activeCamera);
    if (_v.z < -1 || _v.z > 1) continue;
    const d = Math.hypot(rect.left + (_v.x * 0.5 + 0.5) * rect.width - clientX, rect.top + (-_v.y * 0.5 + 0.5) * rect.height - clientY);
    if (d < bestD) { best = e; bestD = d; }
  }
  return best;
}

/** ギズモを動かした分を、今のフレームのキーに書く */
function applyIkDrag() {
  if (!gizTarget || !ikDrag) return;
  const { actor, node } = gizTarget;
  if (!actor.action) return;
  node.parent.updateWorldMatrix(true, false);
  let ok;
  if (ikGizmo.mode === 'rotate') {
    node.parent.matrixWorld.decompose(_v, _gizQ, _gizScale);
    ok = writeNodeRot(actor, node, _gizQ.invert().multiply(ikProxy.quaternion).normalize(), ikDrag);
  } else {
    ok = writeNodePos(actor, node, node.parent.worldToLocal(ikProxy.position.clone()), ikDrag);
  }
  if (!ok) return;
  ikDrag.moved = true;
  applyTime(true);
  curveView.requestDraw();
}

ikGizmo.addEventListener('mouseDown', () => { ikDrag = { moved: false }; setPlaying(false); });
ikGizmo.addEventListener('objectChange', applyIkDrag);
ikGizmo.addEventListener('mouseUp', () => {
  const drag = ikDrag;
  ikDrag = null;
  if (!drag || !drag.moved) return;
  curveKey = null;
  rebuildTrail();
  updateCurveStatus();
  if (gizTarget) gizmoHint(`${gizTarget.label} を${ikGizmo.mode === 'rotate' ? '回して' : '動かして'}、${keyNote(drag)}`);
});

/* ------------------------------------------------------------------ *
 * 姿勢ライン（腰・肩＝赤、背骨＝青、左の腕と足＝緑、右の腕と足＝黄）
 * 太さは、リレーのバトンくらい（直径 約 3.8cm）。
 * 出す部位は「表示」の下の一覧で選ぶ（選んだ内容はブラウザに覚えておく）。
 * ------------------------------------------------------------------ */
const POSE_LINE_RADIUS_CM = 1.9;
const POSE_PARTS_KEY = 'motioncheck3d.poseParts';
const poseParts = Object.fromEntries(POSE_PARTS.map((p) => [p.key, p.on]));
try {
  const saved = JSON.parse(localStorage.getItem(POSE_PARTS_KEY) || 'null');
  if (saved && typeof saved === 'object') {
    for (const p of POSE_PARTS) if (typeof saved[p.key] === 'boolean') poseParts[p.key] = saved[p.key];
  }
} catch { /* 覚えられない環境・壊れた値 */ }

for (const part of POSE_PARTS) {
  const label = document.createElement('label');
  label.className = 'chk';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = poseParts[part.key];
  box.dataset.posePart = part.key;
  box.addEventListener('change', () => setPosePart(part.key, box.checked));
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = part.color;
  label.append(box, dot, part.label);
  ui.poseParts.appendChild(label);
}
const poseGuides = new Map();       // Actor -> PoseGuide
const poseDepthClearer = makeDepthClearer();
poseDepthClearer.visible = false;
viewer.gizmos.add(poseDepthClearer);

/** 姿勢ラインの部位を出す / 消す（左のパネルのチェックと、右クリックメニューの両方から使う） */
function setPosePart(key, on) {
  poseParts[key] = !!on;
  const box = ui.poseParts.querySelector(`input[data-pose-part="${key}"]`);
  if (box) box.checked = poseParts[key];
  try { localStorage.setItem(POSE_PARTS_KEY, JSON.stringify(poseParts)); } catch { /* 覚えられない環境 */ }
}

function updatePoseGuides() {
  const on = ui.showPoseGuide.checked && POSE_PARTS.some((p) => poseParts[p.key]);
  ui.poseParts.classList.toggle('off', !ui.showPoseGuide.checked);
  let any = false;
  for (const [actor, guide] of poseGuides) {
    if (!state.actors.includes(actor)) { guide.dispose(); poseGuides.delete(actor); }
  }
  for (const a of state.actors) {
    if (a.noSkeleton) continue;
    let guide = poseGuides.get(a);
    if (!guide) {
      if (!on) continue;
      guide = new PoseGuide(a, ikFor(a).chains);
      viewer.gizmos.add(guide.group);
      poseGuides.set(a, guide);
    }
    guide.group.visible = on && a.visible;
    if (guide.group.visible) { guide.update(POSE_LINE_RADIUS_CM / a.cmPerUnit, poseParts); any = true; }
  }
  poseDepthClearer.visible = any;
}

let ikSig = '';
function refreshIkPanel() {
  const a = activeActor();
  const hasClip = !!(a && a.action);
  const usable = !!a && !a.noSkeleton;
  const ik = usable ? ikFor(a) : null;
  const bone = state.selectedBone;
  const sig = [
    a ? a.id : '', hasClip, ik ? ik.ready : '', bone ? bone.uuid : '',
    ...(ik ? LIMBS.map((l) => { const c = ik.chains[l.key]; return `${c ? c.end.uuid : '-'}${ik.off.has(l.key) ? 'x' : ''}`; }) : []),
  ].join('|');
  if (sig === ikSig) return;
  ikSig = sig;

  ui.ikLimbs.innerHTML = '';
  let found = 0;
  for (const limb of ik ? LIMBS : []) {
    const chain = ik.chains[limb.key];
    const use = document.createElement('label');
    use.className = 'chk';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!chain && !ik.off.has(limb.key);
    box.disabled = !chain || ik.ready;
    box.addEventListener('change', () => {
      if (box.checked) ik.off.delete(limb.key); else ik.off.add(limb.key);
      ikSig = '';
    });
    use.append(box, ` ${limb.label}`);
    const text = document.createElement('span');
    text.className = `ik-chain${chain ? ' ok' : ''}`;
    const names = chain ? [chain.upper.name, chain.lower.name, chain.end.name] : [];
    // 3 つの名前に共通する頭の部分（キャラクター名など）は、長いので省いて見せる
    let cut = 0;
    if (chain) {
      while (cut < names[0].length && names.every((n) => n[cut] === names[0][cut])) cut++;
      cut = names[0].slice(0, cut).search(/[^_:|.]*$/);
    }
    text.textContent = chain ? names.map((n) => n.slice(cut)).join(' › ') : '見つかりません';
    text.title = chain ? names.join(' › ') : `ボーン一覧で${limb.ctrlLabel}の骨を選んで、右のボタンを押してください`;
    const pick = document.createElement('button');
    pick.className = 'btn';
    pick.textContent = '選択中の骨を先端に';
    pick.title = `ボーン一覧で選んでいる骨を、${limb.label}の先端（${limb.ctrlLabel}）にします。その親 2 つが IK で動く骨になります`;
    pick.disabled = !bone || ik.ready;
    pick.addEventListener('click', () => {
      if (!ik.setEnd(limb.key, state.selectedBone)) {
        ui.ikStatus.textContent = `${state.selectedBone.name} の上に、IK で動かす骨が 2 つ見つかりませんでした`;
      } else {
        ik.off.delete(limb.key);
        ui.ikStatus.textContent = `${limb.label}の先端を ${state.selectedBone.name} にしました`;
      }
      ikSig = '';
    });
    ui.ikLimbs.append(use, text, pick);
    if (chain && !ik.off.has(limb.key)) found++;
  }

  ui.ikBake.disabled = !ik || !hasClip || !found;
  ui.ikBake.textContent = ik && ik.ready ? 'ベイクし直す' : 'IK を設定してベイク';
  ui.ikRemove.disabled = !ik || !ik.ready;
  if (!a) ui.ikStatus.textContent = 'モデルとモーションを読み込むと使えます';
  else if (!usable) ui.ikStatus.textContent = 'このモデルには骨がありません';
  else if (!hasClip) ui.ikStatus.textContent = 'モーションを適用すると、ベイクできます';
  else if (!ik.ready && !found) ui.ikStatus.textContent = '腕・足の骨が名前から見つかりませんでした。ボーン一覧で手首や足首の骨を選び、「選択中の骨を先端に」を押してください';
  else if (!ik.ready) ui.ikStatus.textContent = `${found} か所に IK を設定できます。骨の並びが違うところは、ボーン一覧で先端の骨を選んで直してください`;
}

ui.ikBake.addEventListener('click', () => {
  const a = activeActor();
  if (!a || !a.action) return;
  if (a.ik && a.ik.ready && ikHasEdits(a)
    && !window.confirm('ベイクし直すと、IK コントローラに付けた編集（キーの修正とレイヤ）は消えます。続けますか？')) return;
  const res = bakeIk(a);
  ui.ikStatus.textContent = res
    ? `${res.count} か所に IK を設定して、${res.frames} フレームぶんベイクしました。カーブエディタの「対象」から IK のコントローラを選んで編集できます`
    : 'IK を設定できる腕・足がありませんでした';
  if (res && ui.curvePanel.hidden) setPanelVisible(ui.curvePanel, true);
});
ui.ikRemove.addEventListener('click', () => {
  const a = activeActor();
  if (!a || !a.ik || !a.ik.ready) return;
  if (ikHasEdits(a) && !window.confirm('IK を解除すると、IK コントローラに付けた編集は消えます。続けますか？')) return;
  dropIk(a);
  rebindClip(a);
  ui.ikStatus.textContent = 'IK を解除しました（元の骨の動きに戻しました）';
});
ui.ikEnable.addEventListener('change', () => {
  for (const a of state.actors) if (a.ik) a.ik.enabled = ui.ikEnable.checked;
  applyTime(true);
  rebuildTrail();
});

/* ================================================================== *
 * カーブエディタ（表示）
 *
 * 選んだ骨、または FBX のカメラ（とその親）の動きを、チャンネルごとのカーブで見せる。
 * 横軸は元のモーションのフレーム。タイムワープを掛けていても、カーブの形は変わらず、
 * 今のフレームの線だけがワープに合わせて動く。
 * ================================================================== */
const curveView = new CurveView(ui.curveCanvas, {
  onScrub: scrubToSourceFrame,
  onEdit: () => applyTime(true),              // クリップの値は書き換え済み。今のフレームを当て直す
  onEditEnd: () => {
    rebuildTrail();
    if (ui.dynEnable.checked) rebuildAllDynamics();   // 揺れものは、直した動きで揺れ直す
    updateCurveStatus();
  },
  onSelect: () => updateCurveStatus(),
});
let curveKey = null;         // いま表示しているもの（対象・クリップ・FPS）の目印
/* 編集できるカーブの束。クリップとノードの組ごとに 1 つ作って使い回す
 * （間引いたキーや取り消しの履歴は、対象を切り替えても残る）。 */
const curveSets = new Map();

function curveSetFor(node, clip) {
  if (!node || !clip) return new CurveSet(null, null);
  const key = `${clip.uuid}|${node.uuid}`;
  let set = curveSets.get(key);
  if (!set) {
    set = new CurveSet(node, clip);
    curveSets.set(key, set);
  }
  return set;
}

function updateCurveStatus() {
  const set = curveView.set;
  const has = !!set && set.channels.length > 0;
  ui.curveDelete.disabled = !has || !curveView.selectedCount;
  ui.curveReset.disabled = !has || !set.edited;
  if (!has) return;
  const n = Math.max(...set.channels.map((c) => c.times.length));
  let text = set.layer
    ? `${set.node.name}　レイヤ（差分）　${n ? `キー ${n} 個` : 'キーなし。「キーを打つ」かダブルクリックで打てます'}`
    : `${set.node.name}　キー ${n} 個 @${state.fps}fps`;
  if (curveView.selectedCount) text += `　|　選択 ${curveView.selectedCount} 個`;
  if (set.edited) text += '　|　編集あり';
  ui.curveStatus.textContent = text;
}
let curveTargetSig = '';     // 「対象」の選択肢の目印

function curveHovered() {
  return curveView.hover && !ui.curvePanel.hidden;
}

/** 「対象」に並べるもの。先頭は、ボーン一覧・ボーンピッカーで選んだ骨 */
function curveTargets() {
  const bone = state.selectedBone;
  const parts = mainBoneParts();
  const part = bone ? parts.find((p) => p.bone === bone) : null;
  const list = [{
    id: '',
    label: bone ? `選択中の骨: ${bone.name}${part ? `（${part.label}）` : ''}` : '選択中の骨（未選択）',
    node: bone,
    actor: bone ? activeActor() : null,
  }];
  // ボーンピッカーと同じ、主な骨。ここで選ぶと、その骨を選択する（ピッカーの図も同じ骨になる）
  for (const p of parts) {
    list.push({ id: `bone-${p.bone.uuid}`, label: `${p.label}: ${p.bone.name}`, node: p.bone, actor: activeActor(), group: '主な骨（ボーンピッカー）' });
  }
  // IK のコントローラ（手首・足首と、ひじ・ひざの向き）
  for (const a of state.actors) {
    if (!a.ik || !a.ik.ready) continue;
    const who = state.actors.length > 1 ? `${a.name} ` : '';
    for (const c of a.ik.controls()) list.push({ id: `ik-${a.id}-${c.key}`, label: `${who}${c.label}`, node: c.node, actor: a, group: 'IK のコントローラ' });
  }
  const seen = new Set();
  for (const c of fbxCameras) {
    list.push({ id: c.id, label: `カメラ: ${c.name}`, node: c.node, actor: c.actor, group: 'カメラ' });
    // カメラを動かしているのが親（ロケーターなど）のこともあるので、親も選べるようにする
    // カメラだけの FBX では、いちばん上のノードがそのロケーターになっている。
    const clip = c.actor.action ? c.actor.action.getClip() : null;
    for (let p = c.node.parent; p; p = p.parent) {
      const isRoot = p === c.actor.root;
      const usable = p.name && !seen.has(p.uuid)
        && (!isRoot || (clip && clip.tracks.some((t) => t.name.startsWith(`${p.name}.`))));
      if (usable) {
        seen.add(p.uuid);
        list.push({ id: `node-${p.uuid}`, label: `カメラの親: ${p.name}`, node: p, actor: c.actor, group: 'カメラ' });
      }
      if (isRoot) break;
    }
  }
  return list;
}

function renderCurveChannels() {
  ui.curveChannels.innerHTML = '';
  for (const c of curveView.channels) {
    const label = document.createElement('label');
    label.className = 'chk';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !curveView.hidden.has(c.id);
    box.addEventListener('change', () => {
      if (box.checked) curveView.hidden.delete(c.id);
      else curveView.hidden.add(c.id);
      curveView.requestDraw();
    });
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = c.color;
    label.append(box, swatch, c.label);
    ui.curveChannels.appendChild(label);
  }
}

/** 表示するチャンネルをまとめて切り替える（group を省くと全部） */
function showCurveGroup(group) {
  curveView.hidden.clear();
  if (group) {
    for (const c of curveView.channels) if (c.group !== group) curveView.hidden.add(c.id);
  }
  renderCurveChannels();
  curveView.fit();
}

/** パネルが出ているあいだ毎フレーム呼ぶ。変わったところだけ作り直す */
function refreshCurves() {
  const targets = curveTargets();
  const sig = targets.map((t) => `${t.id}\t${t.label}`).join('\n');
  if (sig !== curveTargetSig) {
    curveTargetSig = sig;
    const prev = ui.curveTarget.value;
    ui.curveTarget.innerHTML = '';
    let box = null;             // いま足している見出し（optgroup）
    for (const t of targets) {
      if (!t.group) box = null;
      else if (!box || box.label !== t.group) {
        box = document.createElement('optgroup');
        box.label = t.group;
        ui.curveTarget.appendChild(box);
      }
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.label;
      (box || ui.curveTarget).appendChild(opt);
    }
    ui.curveTarget.value = targets.some((t) => t.id === prev) ? prev : '';
  }

  const target = targets.find((t) => t.id === ui.curveTarget.value) || targets[0];
  const clip = target.actor?.action ? target.actor.action.getClip() : null;
  const layerMode = ui.curveMode.value === 'layer';
  const key = `${target.node?.uuid}|${clip?.uuid}|${state.fps}|${layerMode}`;
  curveView.defaultFrames = state.duration * state.fps;
  if (key !== curveKey) {
    curveKey = key;
    ui.layerTools.hidden = !layerMode;
    let set;
    if (layerMode && target.node && target.actor) {
      if (!target.actor.layer) {
        target.actor.layer = new AnimLayer();
        target.actor.layer.enabled = ui.layerEnable.checked;
        target.actor.layer.weight = parseFloat(ui.layerWeight.value);
      }
      set = target.actor.layer.setFor(target.node);
    } else {
      set = curveSetFor(target.node, clip);
    }
    const channels = set.channels;
    curveView.setCurveSet(set, state.fps);
    renderCurveChannels();
    curveView.fit();
    if (!target.node) {
      curveView.emptyText = fbxCameras.length
        ? 'ボーンを選ぶか、「対象」でカメラを選んでください'
        : 'ボーン一覧でボーンを選んでください';
      ui.curveStatus.textContent = 'ボーンかカメラを選ぶとカーブが出ます';
    } else if (!channels.length) {
      curveView.emptyText = clip ? 'この対象にはキーがありません' : 'クリップが適用されていません';
      ui.curveStatus.textContent = `${target.node.name}：${curveView.emptyText}`;
    }
    updateCurveStatus();
  }
  curveView.setFrame(sourceTime(state.time) * state.fps);
}

/** カーブエディタの目盛りをつまんだとき。元のモーションのフレームへ移動する */
function scrubToSourceFrame(frame) {
  if (state.duration <= 0) return;
  const src = Math.min(Math.max(frame / state.fps, 0), state.duration);
  let t = src;
  if (warp.enabled) {
    // ワープは前へ進むだけのカーブなので、二分法で「その元時刻を映す再生時刻」を探す
    let lo = 0;
    let hi = playDuration();
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (sourceTime(mid) < src) lo = mid; else hi = mid;
    }
    t = (lo + hi) / 2;
  }
  setPlaying(false);
  seekToFrame(t * state.fps);
}

/* ------------------------------------------------------------------ *
 * モーション編集の保存 / 読み込み（JSON）
 *
 * 入れるもの：元のカーブのうち書き換えたチャンネル（キーをそのまま）と、レイヤのキー。
 * ノードは名前で覚える。時刻は秒なので、FPS の設定が違っても同じ位置に戻る。
 * FBX そのものは書き換えない。同じ FBX を読み込んでから、このファイルを当て直す。
 * ------------------------------------------------------------------ */
const MOTION_EDIT_TYPE = 'motioncheck3d-motion-edit';
const f32list = (a) => Array.from(a, (x) => +x.toPrecision(9));     // 単精度がそのまま戻る桁数

function isUnder(node, root) {
  for (let p = node; p; p = p.parent) if (p === root) return true;
  return false;
}

function serializeMotionEdit() {
  const actors = [];
  for (const a of state.actors) {
    const clip = a.action ? a.action.getClip() : null;
    const base = [];
    for (const set of curveSets.values()) {
      if (!clip || set.clip !== clip || !set.edited || !isUnder(set.node, a.root)) continue;
      const channels = {};
      for (const c of set.channels) {
        if (!set.touched.has(c.group)) continue;
        // orig は読み込んだときのキー。Maya へ戻すスクリプトが「どれだけ変えたか」を出すのに使う
        const o = set.original.find((x) => x.id === c.id);
        channels[c.id] = {
          times: f32list(c.times),
          values: f32list(c.values),
          orig: { times: f32list(o.times), values: f32list(o.values) },
        };
      }
      // order は回転のオイラー角の順番（three.js の書き方。'XYZ' は Z → Y → X の順に回す）
      base.push({ node: set.node.name, order: set.node.rotation.order, channels });
    }
    const layer = [];
    for (const set of a.layer ? a.layer.sets.values() : []) {
      if (!set.edited) continue;
      const channels = {};
      for (const c of set.channels) {
        if (!c.times.length) continue;
        channels[c.id] = {
          times: f32list(c.times), values: f32list(c.values), tan: Array.from(c.tan), slope: f32list(c.slope),
        };
      }
      layer.push({ node: set.node.name, order: set.node.rotation.order, channels });
    }
    if (base.length || layer.length) {
      const entry = { name: a.name, clip: a.clipLabel, base, layer };
      // IK を使っているなら、どの骨で組んだかも残す（読み込むときに同じ IK を作り直す）
      if (a.ik && a.ik.ready) entry.ik = a.ik.describe();
      actors.push(entry);
    }
  }
  return {
    type: MOTION_EDIT_TYPE,
    version: 1,
    savedAt: new Date().toISOString(),
    fps: state.fps,
    layerEnabled: ui.layerEnable.checked,
    layerWeight: parseFloat(ui.layerWeight.value),
    actors,
  };
}

function saveMotionEdit() {
  const data = serializeMotionEdit();
  if (!data.actors.length) {
    ui.curveFileStatus.textContent = '保存する編集がありません（キーを直すか、レイヤにキーを打つと保存できます）';
    return;
  }
  const name = `${baseFileName()}_motion.json`;
  downloadBlob(new Blob([JSON.stringify(data)], { type: 'application/json' }), name);
  const count = (k) => data.actors.reduce((n, a) => n + a[k].length, 0);
  ui.curveFileStatus.textContent = `${name} に保存しました（元のカーブ ${count('base')} 件 / レイヤ ${count('layer')} 件）`;
}

/** モーション編集の JSON なら中身を返す。違うファイル（注釈など）や壊れたファイルは null */
async function readMotionEditFile(file) {
  try {
    const data = JSON.parse(await file.text());
    return data && data.type === MOTION_EDIT_TYPE ? data : null;
  } catch {
    return null;
  }
}

function applyMotionEdit(data, fileName) {
  let applied = 0;
  const missing = [];
  const list = Array.isArray(data.actors) ? data.actors : [];
  for (const A of list) {
    // モデルは名前で探す。1 体だけのファイルなら、名前が違っても今のモデルに当てる
    const actor = state.actors.find((a) => a.name === A.name) || (list.length === 1 ? activeActor() : null);
    if (!actor) { missing.push(A.name); continue; }
    const clip = actor.action ? actor.action.getClip() : null;
    // IK を使って保存したファイルなら、同じ骨で IK を作り直してから編集を当てる
    if (A.ik && clip && !(actor.ik && actor.ik.ready)) {
      const ik = ikFor(actor);
      if (ik.adopt(A.ik)) bakeIk(actor);
      else missing.push('IK の骨');
    }
    for (const N of A.base || []) {
      const node = actor.root.getObjectByName(N.node);
      if (!node || !clip) { missing.push(N.node); continue; }
      const set = curveSetFor(node, clip);
      set.pushUndo();
      const groups = new Set();
      for (const [id, ch] of Object.entries(N.channels || {})) {
        const c = set.channel(id);
        if (!c || !Array.isArray(ch.times) || ch.times.length !== ch.values?.length) continue;
        c.times = Float32Array.from(ch.times);
        c.values = Float32Array.from(ch.values);
        groups.add(c.group);
      }
      set.apply([...groups]);
      applied++;
    }
    for (const N of A.layer || []) {
      const node = actor.root.getObjectByName(N.node);
      if (!node) { missing.push(N.node); continue; }
      if (!actor.layer) actor.layer = new AnimLayer();
      const set = actor.layer.setFor(node);
      set.pushUndo();
      for (const [id, ch] of Object.entries(N.channels || {})) {
        const c = set.channel(id);
        if (!c || !Array.isArray(ch.times) || ch.times.length !== ch.values?.length) continue;
        const n = ch.times.length;
        c.times = Float32Array.from(ch.times);
        c.values = Float32Array.from(ch.values);
        c.tan = Array.isArray(ch.tan) && ch.tan.length === n ? Uint8Array.from(ch.tan) : new Uint8Array(n);
        c.slope = Array.isArray(ch.slope) && ch.slope.length === n ? Float32Array.from(ch.slope) : new Float32Array(n);
      }
      applied++;
    }
  }
  ui.layerEnable.checked = data.layerEnabled !== false;
  ui.layerWeight.value = String(Number.isFinite(data.layerWeight) ? data.layerWeight : 1);
  applyLayerSettings();                 // ビューと軌跡もここで当て直す
  if (ui.dynEnable.checked) rebuildAllDynamics();
  curveKey = null;                      // カーブエディタを作り直す
  let msg = `${fileName} から ${applied} 件の編集を読み込みました`;
  if (missing.length) {
    const names = [...new Set(missing)];
    msg += `（見つからず当てられなかったもの ${names.length} 件: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' …' : ''}。`
      + '同じ FBX を読み込み、クリップを適用してから読み込んでください）';
  }
  ui.curveFileStatus.textContent = msg;
  if (applied && ui.curvePanel.hidden) setPanelVisible(ui.curvePanel, true);
}

ui.curveSave.addEventListener('click', saveMotionEdit);
ui.curveLoad.addEventListener('click', () => ui.curveFile.click());
ui.curveFile.addEventListener('change', async () => {
  const file = ui.curveFile.files[0];
  ui.curveFile.value = '';
  if (!file) return;
  const data = await readMotionEditFile(file);
  if (data) applyMotionEdit(data, file.name);
  else ui.curveFileStatus.textContent = `${file.name} は、モーション編集のファイルではありません`;
});

/* ------------------------------------------------------------------ *
 * カーブエディタのパネルの大きさ
 *   右下の角をドラッグ … 好きな大きさにする
 *   「最大化」         … ビューいっぱいに広げる / 元の大きさと位置に戻す
 * 大きさを持つのはグラフの部分（#curve-main）。パネルの残り（見出しやボタンの行）は
 * その分だけ外側に付くので、ビューからはみ出さないように毎回引いて考える。
 * ------------------------------------------------------------------ */
const CURVE_MIN_W = 360;
const CURVE_MIN_H = 160;
let curveRestore = null;      // 最大化する前の位置と大きさ（最大化中だけ入っている）

/** グラフの部分を w × h にする（パネルの今の位置から、ビューに収まる範囲で） */
function setCurveSize(w, h) {
  const panel = ui.curvePanel;
  if (curvePopup) return;       // 別ウインドウでは、ウインドウの大きさがそのままパネルの大きさ
  const area = panel.parentElement.getBoundingClientRect();
  // 横の余白は、枠と内側の余白ぶんだけ（グラフを細くするとボタンの行のほうが幅を決めるので、
  // パネルの幅との差では測れない）
  const body = ui.curveMain.parentElement;
  const cs = getComputedStyle(body);
  const extraW = (panel.offsetWidth - body.clientWidth) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const extraH = panel.offsetHeight - ui.curveMain.offsetHeight;
  const maxW = area.width - panel.offsetLeft - extraW - 4;
  const maxH = area.height - panel.offsetTop - extraH - 4;
  ui.curveMain.style.width = `${Math.max(CURVE_MIN_W, Math.min(w, maxW))}px`;
  ui.curveMain.style.height = `${Math.max(CURVE_MIN_H, Math.min(h, maxH))}px`;
  curveView.requestDraw();
}

function setCurveMaximized(on) {
  const panel = ui.curvePanel;
  if (on === !!curveRestore) return;
  if (on) {
    panel.classList.remove('collapsed');
    curveRestore = {
      left: panel.offsetLeft, top: panel.offsetTop,
      w: ui.curveMain.offsetWidth, h: ui.curveMain.offsetHeight,
    };
    panel.style.left = '4px';
    panel.style.top = '4px';
    setCurveSize(Infinity, Infinity);
  } else {
    const r = curveRestore;
    curveRestore = null;
    ui.curveMain.style.width = `${r.w}px`;
    ui.curveMain.style.height = `${r.h}px`;
    clampPanel(panel, r.left, r.top);
    curveView.requestDraw();
  }
  ui.curveMax.textContent = curveRestore ? '元の大きさ' : '最大化';
}

ui.curveMax.addEventListener('click', () => setCurveMaximized(!curveRestore));

{
  let drag = null;
  ui.curveGrip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag = { x: e.clientX, y: e.clientY, w: ui.curveMain.offsetWidth, h: ui.curveMain.offsetHeight };
    ui.curveGrip.setPointerCapture(e.pointerId);
  });
  ui.curveGrip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    // 手で大きさを変えたら、最大化は解けたことにする（「元の大きさ」で前の大きさに戻ってしまわないように）
    if (curveRestore) { curveRestore = null; ui.curveMax.textContent = '最大化'; }
    setCurveSize(drag.w + e.clientX - drag.x, drag.h + e.clientY - drag.y);
  });
  for (const ev of ['pointerup', 'pointercancel']) {
    ui.curveGrip.addEventListener(ev, () => { drag = null; });
  }
}

// ビューが狭くなったら、はみ出さない大きさに縮める（最大化中は、広がった分も追いかける）
window.addEventListener('resize', () => {
  if (ui.curvePanel.hidden) return;
  if (curveRestore) setCurveSize(Infinity, Infinity);
  else setCurveSize(ui.curveMain.offsetWidth, ui.curveMain.offsetHeight);
});

/* ------------------------------------------------------------------ *
 * カーブエディタを別ウインドウに出す
 *
 * 小さなウインドウを開いて、パネルの要素をそのままそちらへ引っ越す（作り直さない）。
 * ボタンやキャンバスに付けた処理は要素と一緒に動くので、中身は同じものが動き続ける。
 * 3D のビューと再生はこのページに残るので、**このページは開いたままにする**。
 * ウインドウを閉じるか「ビューに戻す」を押すと、パネルは元の場所へ戻る。
 * ------------------------------------------------------------------ */
let curvePopup = null;        // 開いている別ウインドウ
let curveHome = null;         // パネルが元いた場所の目印

function popOutCurvePanel() {
  if (curvePopup) return;
  const w = window.open('', 'motioncheck3d-curves', 'popup,width=1100,height=680');
  if (!w) {
    ui.curveFileStatus.textContent = '別ウインドウを開けませんでした（ブラウザがポップアップを止めています。許可してからもう一度押してください）';
    return;
  }
  setCurveMaximized(false);
  const doc = w.document;
  doc.head.innerHTML = '';
  doc.body.innerHTML = '';
  doc.title = 'カーブエディタ - MotionCheck 3D';
  doc.documentElement.lang = 'ja';
  // 見た目は、このページのスタイルをそのまま写す（読み込み直さないので、オフラインでも同じに出る）
  const style = doc.createElement('style');
  for (const sheet of document.styleSheets) {
    try {
      style.textContent += [...sheet.cssRules].map((r) => r.cssText).join('\n');
    } catch { /* 読めないスタイル（よそのサイトのもの）は飛ばす */ }
  }
  doc.head.appendChild(style);
  doc.body.className = 'curve-popup';

  const panel = ui.curvePanel;
  // リンク（Maya へ戻すスクリプト）は、引っ越し先でも同じ場所を指すように絶対アドレスにしておく
  for (const link of panel.querySelectorAll('a[href]')) link.href = link.href;   // eslint-disable-line no-self-assign
  curveHome = document.createComment('curve panel');
  panel.before(curveHome);
  panel.classList.remove('collapsed');
  panel.classList.add('popped');
  doc.body.appendChild(doc.adoptNode(panel));
  curvePopup = w;
  ui.curvePopout.textContent = 'ビューに戻す';
  ui.curvePopout.title = 'カーブエディタを、元のビューの中へ戻す';

  w.addEventListener('keydown', onShortcutKey);
  // 閉じられたら、パネルを持ち帰る（pagehide は、閉じる・読み込み直しのどちらでも来る）
  w.addEventListener('pagehide', () => dockCurvePanel());
  w.addEventListener('resize', () => curveView.requestDraw());
  curveView.requestDraw();
}

function dockCurvePanel() {
  const w = curvePopup;
  if (!w) return;
  curvePopup = null;
  const panel = ui.curvePanel;
  panel.classList.remove('popped');
  curveHome.replaceWith(document.adoptNode(panel));
  curveHome = null;
  ui.curvePopout.textContent = '別ウインドウ';
  ui.curvePopout.title = 'カーブエディタを別のウインドウに出す（別のモニターに置けます）';
  try { w.close(); } catch { /* もう閉じている */ }
  if (!panel.hidden && panel.style.left) clampPanel(panel, parseFloat(panel.style.left), parseFloat(panel.style.top));
  setCurveSize(ui.curveMain.offsetWidth, ui.curveMain.offsetHeight);
  curveView.requestDraw();
}

ui.curvePopout.addEventListener('click', () => (curvePopup ? dockCurvePanel() : popOutCurvePanel()));
// このページを閉じる・読み込み直すときは、別ウインドウも閉じる（中身の無い窓が残らないように）
window.addEventListener('pagehide', () => { if (curvePopup) curvePopup.close(); });

ui.curveTarget.addEventListener('change', () => {
  // 「主な骨」を選んだら、その骨を選択する（ボーンピッカー・ボーン階層・マーカーも同じ骨になる）。
  // 対象は「選択中の骨」に戻る
  const v = ui.curveTarget.value;
  if (v.startsWith('bone-')) {
    const p = mainBoneParts().find((q) => `bone-${q.bone.uuid}` === v);
    if (p) pickMainBone(p.bone);
    else ui.curveTarget.value = '';
  }
  curveKey = null;
});
ui.curveFit.addEventListener('click', () => curveView.fit());
ui.curveMode.addEventListener('change', () => { curveKey = null; });
ui.layerKey.addEventListener('click', () => curveView.insertKeys(sourceTime(state.time) * state.fps));
for (const btn of ui.layerTools.querySelectorAll('[data-tan]')) {
  btn.addEventListener('click', () => curveView.setTangent(parseInt(btn.dataset.tan, 10)));
}
/* レイヤのオン / オフとウェイト。レイヤはアクターごとに 1 枚だが、切り替えは全体で共通にする */
function applyLayerSettings() {
  const w = parseFloat(ui.layerWeight.value);
  ui.layerWeightOut.value = fmt(w);
  for (const a of state.actors) {
    if (!a.layer) continue;
    a.layer.enabled = ui.layerEnable.checked;
    a.layer.weight = w;
  }
  applyTime(true);
  rebuildTrail();
}
ui.layerEnable.addEventListener('change', applyLayerSettings);
ui.layerWeight.addEventListener('input', applyLayerSettings);
ui.curveFalloff.addEventListener('input', () => {
  curveView.falloff = Math.max(0, parseFloat(ui.curveFalloff.value) || 0);
});
ui.curveFalloff.addEventListener('keydown', (e) => e.stopPropagation());   // ショートカットを走らせない
ui.curveDelete.addEventListener('click', () => curveView.deleteSelected());
ui.curveUndo.addEventListener('click', () => undoEdit());

/* ================================================================== *
 * 元に戻す / やり直す（動きの編集）
 *
 * カーブの束（CurveSet / LayerSet）は、変更の直前に自分の履歴へ今の状態を積む。
 * ここでは「どの束が、どの順で変わったか」を 1 操作ずつ覚えておき、新しい順に戻す。
 * ビュー上のギズモ・カメラビューの操作・カーブエディタ・読み込みのどれで変えても、同じ履歴に入る。
 * ================================================================== */
const editHistory = { undo: [], redo: [] };
let histMuted = false;
let histPointerDown = false;
let histPointerSeq = 0;
let histTaskSeq = 0;
let histTaskOpen = false;
window.addEventListener('pointerdown', () => { histPointerDown = true; histPointerSeq++; }, true);
window.addEventListener('pointerup', (e) => { if (!e.buttons) histPointerDown = false; }, true);
window.addEventListener('pointercancel', () => { histPointerDown = false; }, true);

KeySet.onPush = (set) => {
  if (histMuted) return;
  // 1 回のドラッグ（ボタンを押してから離すまで）や、1 回の処理の中の変更は、まとめて 1 操作
  let key;
  if (histPointerDown) key = `p${histPointerSeq}`;
  else {
    if (!histTaskOpen) { histTaskOpen = true; histTaskSeq++; setTimeout(() => { histTaskOpen = false; }, 0); }
    key = `t${histTaskSeq}`;
  }
  let step = editHistory.undo[editHistory.undo.length - 1];
  if (!step || step.key !== key) {
    step = { key, sets: [] };
    editHistory.undo.push(step);
    if (editHistory.undo.length > 100) editHistory.undo.shift();
  }
  step.sets.push(set);
  editHistory.redo.length = 0;
  syncUndoButtons();
};

function syncUndoButtons() {
  const u = editHistory.undo.length;
  const r = editHistory.redo.length;
  ui.btnUndo.disabled = !u;
  ui.btnRedo.disabled = !r;
  ui.curveUndo.disabled = !u;
}

function afterHistoryChange(text) {
  applyTime(true);
  curveView.selection.clear();
  curveView.onSelect();
  curveView.onEdit();
  curveView.onEditEnd();
  curveView.requestDraw();
  rebuildTrail();
  syncUndoButtons();
  gizmoHint(text);
}

function undoEdit() {
  const step = editHistory.undo.pop();
  if (!step) return false;
  const items = [];
  for (let i = step.sets.length - 1; i >= 0; i--) {
    const set = step.sets[i];
    const now = set.snapshot();
    const snap = set.undoStack.pop();
    if (!snap) continue;
    set.restoreSnap(snap);
    items.push({ set, snap: now });
  }
  editHistory.redo.push(items);
  const names = [...new Set(items.map((x) => x.set.node && x.set.node.name).filter(Boolean))];
  afterHistoryChange(`元に戻しました${names.length ? `（${names.slice(0, 3).join('、')}${names.length > 3 ? ' ほか' : ''}）` : ''}。やり直すには Ctrl+Y`);
  return true;
}

function redoEdit() {
  const items = editHistory.redo.pop();
  if (!items) return false;
  const step = { key: `r${++histTaskSeq}`, sets: [] };
  histMuted = true;
  for (let i = items.length - 1; i >= 0; i--) {
    const { set, snap } = items[i];
    set.pushUndo();
    set.restoreSnap(snap);
    step.sets.push(set);
  }
  histMuted = false;
  editHistory.undo.push(step);
  afterHistoryChange('やり直しました');
  return true;
}
ui.btnUndo.addEventListener('click', () => undoEdit());
ui.btnRedo.addEventListener('click', () => redoEdit());
ui.curveReset.addEventListener('click', () => curveView.reset());
ui.curveShowAll.addEventListener('click', () => showCurveGroup(null));
ui.curveShowPos.addEventListener('click', () => showCurveGroup('pos'));
ui.curveShowRot.addEventListener('click', () => showCurveGroup('rot'));

/* ================================================================== *
 * カメラの選択（FBX 内のカメラ）とカメラアニメ（キーフレーム）
 * ================================================================== */
const fbxCameras = [];      // { id, name, node, camera, icon, actor }

/* 構図ガイド（三分割など）。線は MotionCheck Video と同じ guides.js が描く */
const compGuides = initCompGuides({
  overlay: $('guide-canvas'),
  canvas: ui.canvas,
  panel: $('panel-guides'),
  toggle: $('show-comp-guides'),
  isCameraView: () => !!activeFbxCamera(),
});
function toggleCompGuides() {
  compGuides.toggle();
  const g = compGuides.guides;
  if (!g.enabled) gizmoHint('構図ガイドを消しました (G)');
  else if (compGuides.visible()) gizmoHint('構図ガイドを表示しました (G)。種類は、カメラパネルの「種類…」で選べます');
  else gizmoHint('構図ガイドをオンにしました。FBX のカメラに切り替えると表示されます（フリーカメラでも出すには「種類…」で設定）');
}
$('comp-guides-open').addEventListener('click', () => {
  const p = $('panel-guides');
  setPanelVisible(p, true);
  p.classList.remove('collapsed');
});

let cameraSeq = 0;

function collectCameras(actor) {
  const found = findFbxCameras(actor.root);
  for (const node of found) {
    const name = node.name || `camera${cameraSeq + 1}`;
    // node は FBX のカメラ（位置と動きを持つ）。camera は向きと画角を直した、見るためのカメラ
    const camera = node.isPerspectiveCamera ? makeViewCamera(node) : node;
    const icon = makeCameraIcon(camera, name);
    viewer.gizmos.add(icon);
    fbxCameras.push({ id: `cam-${++cameraSeq}`, name, node, camera, icon, actor });
  }
  return found.length;
}

/* カメラアイコンを、カメラのいまの位置と向きに合わせる（描く直前に毎回） */
const _iconPos = new THREE.Vector3();
const _iconQuat = new THREE.Quaternion();
const _iconScale = new THREE.Vector3();

function updateCameraIcons() {
  const show = ui.showCamIcons.checked;
  for (const c of fbxCameras) {
    // ズーム（焦点距離のキー）があれば、画角をいまのフレームの値にする
    if (c.camera.userData.mcView && syncLens(c.camera)) updateCameraIconFov(c.icon, c.camera);
    // いま覗いているカメラ自身のアイコンは出さない（画面をふさぐ）
    const visible = show && c.actor.visible && viewer.activeCamera !== c.camera;
    c.icon.visible = visible;
    if (!visible) continue;
    c.camera.updateWorldMatrix(true, false);
    c.camera.matrixWorld.decompose(_iconPos, _iconQuat, _iconScale);
    c.icon.position.copy(_iconPos);
    c.icon.quaternion.copy(_iconQuat);
    c.icon.scale.setScalar(viewer.unit * 0.18);
  }
}
viewer.onBeforeRender = updateCameraIcons;

/* 選んでいる FBX のカメラの数値（Maya の値と見比べるため） */
const _camDir = new THREE.Vector3();
/* ニア / ファー（描く範囲の手前と奥）。自動のときは、いまの値を見せるだけ */
const clipText = (v) => String(+v.toPrecision(4));
viewer.onClipChange = ({ near, far }, manual) => {
  ui.clipManual.checked = manual;
  ui.clipNear.disabled = ui.clipFar.disabled = !manual;
  if (document.activeElement !== ui.clipNear) ui.clipNear.value = clipText(near);
  if (document.activeElement !== ui.clipFar) ui.clipFar.value = clipText(far);
};
function applyClipInputs() {
  if (!ui.clipManual.checked) { viewer.setClip(null); return; }
  const near = parseFloat(ui.clipNear.value);
  const far = parseFloat(ui.clipFar.value);
  if (near > 0 && far > near) viewer.setClip(near, far);
}
ui.clipManual.addEventListener('change', applyClipInputs);
ui.clipNear.addEventListener('change', applyClipInputs);
ui.clipFar.addEventListener('change', applyClipInputs);
viewer.onClipChange(viewer.clip, false);

let camInfoText = '';

function updateCameraInfo() {
  const entry = fbxCameras.find((c) => c.camera === viewer.activeCamera);
  let text = '';
  if (entry) {
    const cam = entry.camera;
    cam.updateWorldMatrix(true, false);
    _iconPos.setFromMatrixPosition(cam.matrixWorld);
    cam.getWorldDirection(_camDir);
    const n = (v, d) => v.toFixed(d).replace(/^-0\.0+$/, (z) => z.slice(1));
    const vfov = cam.fov;
    const hfov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(vfov) / 2) * cam.aspect));
    const lens = cam.userData.lens;
    text = `位置 ${n(_iconPos.x, 2)}, ${n(_iconPos.y, 2)}, ${n(_iconPos.z, 2)}\n`
      + `向き ${n(_camDir.x, 3)}, ${n(_camDir.y, 3)}, ${n(_camDir.z, 3)}\n`
      + `画角 横 ${hfov.toFixed(2)}° / 縦 ${vfov.toFixed(2)}°`
      + (lens ? `\n焦点距離 ${+lens.focalLength.toFixed(2)} mm${lens.animated ? '（キーあり）' : ''}・フィルム ${+lens.filmWidth.toFixed(2)} mm` : '');
  }
  if (text === camInfoText) return;
  camInfoText = text;
  const wasHidden = ui.camInfo.hidden;
  ui.camInfo.textContent = text;
  ui.camInfo.hidden = !text;
  if (wasHidden !== ui.camInfo.hidden) keepRecordPanelClear();
}

function renderCameraSelect() {
  const prev = ui.cameraSelect.value;
  ui.cameraSelect.innerHTML = '';

  const free = document.createElement('option');
  free.value = '';
  free.textContent = 'フリーカメラ';
  ui.cameraSelect.appendChild(free);

  for (const c of fbxCameras) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.actor.name} / ${c.name}`;
    ui.cameraSelect.appendChild(opt);
  }
  ui.cameraSelect.value = fbxCameras.some((c) => c.id === prev) ? prev : '';
  applyCameraSelect();
}

function applyCameraSelect() {
  const entry = fbxCameras.find((c) => c.id === ui.cameraSelect.value);
  viewer.setActiveCamera(entry ? entry.camera : null);
  // FBX のカメラを見ているあいだは、自由カメラ向けの追従系を止める
  const free = viewer.usingFreeCamera;
  viewer.controls.enabled = free;      // カメラビューの中ドラッグとホイールは、こちらで受ける
  ui.camFollow.disabled = !free;
  ui.camBoneLock.disabled = !free;
  ui.camAnim.disabled = !free;
  ui.camKeyAdd.disabled = !free;
  ui.paintCamKey.disabled = !free;
  ui.paintCamKey.title = free
    ? '今の視点をこのフレームのカメラキーとして打つ'
    : 'FBX のカメラを使用中はフリーカメラにキーを打てません';
}

ui.cameraSelect.addEventListener('change', () => {
  applyCameraSelect();
  // 切り替えた先のカメラを、選択状態にする（カーブエディタの対象にも出る）
  const entry = activeFbxCamera();
  if (!entry) return;
  selectIkControl(null);
  selectCamera(entry, { quiet: true });
  gizmoHint(`カメラ ${entry.name} に切り替えて、選択しました${ui.camNavEdit.checked && entry.actor.action ? '。右ドラッグ・中ドラッグ・ホイールで、このカメラを動かせます' : ''}`);
});

/* --- 自由カメラのキーフレーム --------------------------------------- *
 * 位置・注視点・up をそのまま記録して、フレーム間で線形に補間する。
 * OrbitControls は毎フレーム lookAt(target) するので、この 3 つを
 * 入れてやれば向きも決まる。
 * ------------------------------------------------------------------ */
const cameraKeys = [];      // { frame, pos:[x,y,z], target:[x,y,z], up:[x,y,z] }

function addCameraKey(frame) {
  const f = Math.round(frame);
  const key = {
    frame: f,
    pos: viewer.camera.position.toArray(),
    target: viewer.controls.target.toArray(),
    up: viewer.camera.up.toArray(),
  };
  const at = cameraKeys.findIndex((k) => k.frame === f);
  if (at >= 0) cameraKeys[at] = key;
  else cameraKeys.push(key);
  cameraKeys.sort((a, b) => a.frame - b.frame);
}

function removeCameraKey(frame) {
  const f = Math.round(frame);
  const at = cameraKeys.findIndex((k) => k.frame === f);
  if (at >= 0) cameraKeys.splice(at, 1);
}

/**
 * キー j での速度（1 フレームあたりの変化量）。
 * 前後のキーから求めるので、途中のキーでは止まらずに流れる。
 * 最初と最後だけ速度 0 にして、動き出しと止まりをイーズにする。
 */
function keyTangent(j, field, comp) {
  const n = cameraKeys.length;
  if (j <= 0 || j >= n - 1) return 0;
  const dt = cameraKeys[j + 1].frame - cameraKeys[j - 1].frame;
  if (dt <= 0) return 0;
  return (cameraKeys[j + 1][field][comp] - cameraKeys[j - 1][field][comp]) / dt;
}

/**
 * 3 次エルミート補間（キー間隔が不揃いでも速度がつながる Catmull-Rom 相当）。
 * @param {number} i 区間の開始キー番号
 * @param {number} s 区間内の 0..1
 * @param {number} h 区間のフレーム数
 */
function hermiteField(i, s, h, field, out) {
  const a = cameraKeys[i][field];
  const b = cameraKeys[i + 1][field];
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;

  for (let c = 0; c < 3; c++) {
    out[c] = h00 * a[c]
      + h10 * h * keyTangent(i, field, c)
      + h01 * b[c]
      + h11 * h * keyTangent(i + 1, field, c);
  }
  return out;
}

const _camOut = [0, 0, 0];

/** キーに従って自由カメラを動かす。最初のキーより手前と最後より後ろは固定 */
function applyCameraKeys(frame) {
  if (!ui.camAnim.checked || !cameraKeys.length || !viewer.usingFreeCamera) return;

  const last = cameraKeys.length - 1;

  // キーが 1 本、または範囲外ならそのキーの値をそのまま使う
  if (last === 0 || frame <= cameraKeys[0].frame || frame >= cameraKeys[last].frame) {
    const k = frame <= cameraKeys[0].frame ? cameraKeys[0] : cameraKeys[last];
    viewer.camera.position.fromArray(k.pos);
    viewer.controls.target.fromArray(k.target);
    viewer.camera.up.fromArray(k.up).normalize();
    viewer.camera.updateMatrixWorld(true);
    return;
  }

  let i = 0;
  for (; i < last; i++) {
    if (frame >= cameraKeys[i].frame && frame <= cameraKeys[i + 1].frame) break;
  }
  const h = cameraKeys[i + 1].frame - cameraKeys[i].frame;
  const s = h > 0 ? (frame - cameraKeys[i].frame) / h : 0;

  viewer.camera.position.fromArray(hermiteField(i, s, h, 'pos', _camOut));
  viewer.controls.target.fromArray(hermiteField(i, s, h, 'target', _camOut));
  viewer.camera.up.fromArray(hermiteField(i, s, h, 'up', _camOut)).normalize();
  viewer.camera.updateMatrixWorld(true);
}

function renderCameraKeys() {
  if (!cameraKeys.length) {
    ui.camKeys.textContent = 'キーなし';
    return;
  }
  const f = currentFrame();
  ui.camKeys.textContent = cameraKeys
    .map((k) => `${k.frame === f ? '▶' : ''}${k.frame}`)
    .join('  ');
}

/** 今の視点を現在フレームのキーにする。カメラパネルとペイントパネルの両方から使う */
function keyCurrentCamera() {
  addCameraKey(currentFrame());
  if (!ui.camAnim.checked) {
    // 1 本目を打った時点で再生に反映させる（打ったのに動かないと分かりにくい）
    ui.camAnim.checked = true;
    ui.camAnim.dispatchEvent(new Event('change', { bubbles: true }));
  }
  renderCameraKeys();
}

ui.camKeyAdd.addEventListener('click', keyCurrentCamera);

ui.camKeyDel.addEventListener('click', () => {
  removeCameraKey(currentFrame());
  renderCameraKeys();
});

ui.camAnim.addEventListener('change', () => {
  if (ui.camAnim.checked) setCameraMode('anim');
});

/* ================================================================== *
 * テキスト注釈（修正指示の書き込み）
 *
 * モードは無い。カーソルが付箋に乗っているときだけ付箋の操作が優先され、
 * それ以外はいつもどおりビューポートの操作になる。
 * ================================================================== */
const annotations = new Annotations(ui.annoCanvas, ui.canvas);

// 音声入力ボタンはエディタに追従させるので JS で作る
const micButton = document.createElement('button');
micButton.type = 'button';
micButton.className = 'btn anno-mic';
micButton.textContent = '🎤 音声入力';
micButton.hidden = true;
ui.canvas.parentElement.appendChild(micButton);

let recognition = null;

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

/* --- 当たり判定とドラッグ --- */

/** 画面座標がどの付箋に当たるか（当たらなければ null） */
function annoHitAt(clientX, clientY) {
  const r = ui.annoCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const nx = (clientX - r.left) / r.width;
  const ny = (clientY - r.top) / r.height;
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
  return annotations.hitTest(nx, ny, currentFrame());
}

/** 付箋のドラッグ（移動 / 横幅） */
function startNoteDrag(hit, clientX, clientY) {
  const rect = ui.annoCanvas.getBoundingClientRect();
  const box = hit.box;

  annotations.selected = box;
  // 掴んだものを手前に出す
  annotations.boxes = annotations.boxes.filter((b) => b !== box).concat(box);

  const nx = (clientX - rect.left) / rect.width;
  const ny = (clientY - rect.top) / rect.height;
  const off = { dx: nx - box.x, dy: ny - box.y };

  const move = (e) => {
    const mx = (e.clientX - rect.left) / rect.width;
    const my = (e.clientY - rect.top) / rect.height;
    if (hit.mode === 'move') {
      box.x = Math.min(Math.max(mx - off.dx, 0), 1 - box.w);
      box.y = Math.min(Math.max(my - off.dy, 0), 0.98);
    } else {
      box.w = Math.min(Math.max(mx - box.x, 0.06), 1 - box.x);
    }
  };
  const end = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);

  renderAnnoKeys();
}

/** カーソルが付箋に乗っているかを見て、枠とカーソル形状を切り替える */
function updateNoteHover(clientX, clientY) {
  if (state.paintMode) { annotations.hovered = null; return; }
  const hit = annoHitAt(clientX, clientY);
  annotations.hovered = hit ? hit.box : null;
  ui.canvas.style.cursor = !hit ? '' : hit.mode === 'resize' ? 'nwse-resize' : 'move';
}

ui.canvas.addEventListener('pointermove', (e) => updateNoteHover(e.clientX, e.clientY));
ui.canvas.addEventListener('pointerleave', () => {
  annotations.hovered = null;
  ui.canvas.style.cursor = '';
});
ui.canvas.addEventListener('dblclick', (e) => {
  const hit = annoHitAt(e.clientX, e.clientY);
  if (hit) openEditor(hit.box);
});

/* --- テキスト編集 --- */
function annoScale() {
  const c = ui.annoCanvas;
  return c.width ? c.clientWidth / c.width : 1;
}

function openEditor(box) {
  annotations.selected = box;
  const r = annotations.rectOf(box);
  const k = annoScale();
  const c = ui.annoCanvas;
  const el = ui.annoEditor;

  el.style.left = `${c.offsetLeft + r.x * k}px`;
  el.style.top = `${c.offsetTop + r.y * k}px`;
  el.style.width = `${r.w * k}px`;
  el.style.height = `${Math.max(r.h * k, r.fontPx * k * 3)}px`;
  el.style.fontSize = `${r.fontPx * k}px`;
  el.value = box.text;
  el.hidden = false;
  el.focus();
  el.setSelectionRange(el.value.length, el.value.length);

  micButton.hidden = !SpeechRec;
  micButton.style.left = el.style.left;
  micButton.style.top = `${c.offsetTop + r.y * k - 26}px`;
  renderAnnoKeys();
}

function closeEditor() {
  stopRecognition();
  ui.annoEditor.hidden = true;
  micButton.hidden = true;
}

ui.annoEditor.addEventListener('input', () => {
  if (annotations.selected) annotations.selected.text = ui.annoEditor.value;
});
ui.annoEditor.addEventListener('keydown', (e) => {
  e.stopPropagation();     // ビューポートのショートカットを走らせない
  if (e.code === 'Escape' || (e.code === 'Enter' && (e.ctrlKey || e.metaKey))) {
    e.preventDefault();
    closeEditor();
  }
});
ui.annoEditor.addEventListener('blur', () => {
  // マイクボタンを押したときは閉じない
  setTimeout(() => { if (document.activeElement !== micButton) closeEditor(); }, 0);
});

/* --- 音声入力 --- */
function stopRecognition() {
  if (recognition) {
    try { recognition.stop(); } catch { /* すでに止まっている */ }
    recognition = null;
  }
  micButton.classList.remove('on');
  micButton.textContent = '🎤 音声入力';
}

micButton.addEventListener('click', () => {
  if (recognition) { stopRecognition(); return; }
  if (!SpeechRec) return;

  recognition = new SpeechRec();
  recognition.lang = 'ja-JP';
  recognition.interimResults = true;
  recognition.continuous = true;

  const base = ui.annoEditor.value;
  recognition.onresult = (ev) => {
    let text = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) text += ev.results[i][0].transcript;
    ui.annoEditor.value = base + text;
    if (annotations.selected) annotations.selected.text = ui.annoEditor.value;
  };
  recognition.onerror = (ev) => {
    micButton.textContent = `🎤 ${ev.error}`;
    stopRecognition();
  };
  recognition.onend = () => stopRecognition();

  try {
    recognition.start();
    micButton.classList.add('on');
    micButton.textContent = '■ 停止';
  } catch {
    stopRecognition();
  }
});

/* --- 追加・削除・キーフレーム --- */
/**
 * 付箋を出す場所を決める。
 *
 * ビュー上のパネルは付箋より手前にあるので、下敷きになった付箋は
 * 掴むことも開くこともできなくなる。表示中のパネルと当たらない場所を
 * 左上から順に探し、見つからなければ既定の位置に置く。
 */
function freeNoteSpot() {
  const c = ui.annoCanvas.getBoundingClientRect();
  if (!c.width || !c.height) return { x: 0.24, y: 0.08 };

  const NOTE_W = 0.30;                        // 付箋の既定の横幅（相対）
  const NOTE_H = 0.11;                        // 数行ぶんの高さの目安
  const panels = floatPanels.filter((p) => !p.hidden).map((p) => p.getBoundingClientRect());

  for (const x of [0.24, 0.62, 0.04]) {
    for (let i = 0; i < 8; i++) {
      const y = 0.08 + i * 0.07;
      if (y + NOTE_H > 0.98) break;

      const box = {
        left: c.left + x * c.width,
        right: c.left + (x + NOTE_W) * c.width,
        top: c.top + y * c.height,
        bottom: c.top + (y + NOTE_H) * c.height,
      };
      const underPanel = panels.some((p) => !(
        box.right < p.left || box.left > p.right || box.bottom < p.top || box.top > p.bottom
      ));
      // 既にある付箋とも重ねない
      const onNote = annotations.boxes.some((b) => Math.abs(b.x - x) < 0.03 && Math.abs(b.y - y) < 0.03);
      if (!underPanel && !onNote) return { x, y };
    }
  }
  return { x: 0.24, y: 0.08 };
}

ui.annoAdd.addEventListener('click', () => openEditor(annotations.add('', freeNoteSpot())));

ui.annoDel.addEventListener('click', () => {
  if (!annotations.selected) return;
  closeEditor();
  annotations.remove(annotations.selected);
  renderAnnoKeys();
});

ui.annoKeyShow.addEventListener('click', () => {
  if (!annotations.selected) return;
  annotations.setKey(annotations.selected, currentFrame(), true);
  renderAnnoKeys();
});
ui.annoKeyHide.addEventListener('click', () => {
  if (!annotations.selected) return;
  annotations.setKey(annotations.selected, currentFrame(), false);
  renderAnnoKeys();
});
ui.annoKeyDel.addEventListener('click', () => {
  if (!annotations.selected) return;
  annotations.removeKey(annotations.selected, currentFrame());
  renderAnnoKeys();
});

function renderAnnoKeys() {
  const b = annotations.selected;
  if (!b) {
    ui.annoKeys.textContent = annotations.boxes.length
      ? `テキスト ${annotations.boxes.length} 件（未選択）`
      : 'テキスト未選択';
    return;
  }
  if (!b.keys.length) {
    ui.annoKeys.textContent = 'キーなし（常に表示）';
    return;
  }
  const f = currentFrame();
  ui.annoKeys.textContent = b.keys
    .map((k) => `${k.frame === f ? '▶' : ''}${k.frame}:${k.visible ? '表示' : '非表示'}`)
    .join('  ');
}

/* --- ファイル名のもとになる名前と時刻 --- */

/** 保存名のもとにする FBX 名。複数読み込んでいれば最初のもの */
function baseFileName() {
  const first = state.files[0];
  return first ? first.name.replace(/\.fbx$/i, '') : 'motioncheck';
}

/** ローカル時刻の YYYYMMDD_HHMMSS */
function fileStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
    + `_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Blob をダウンロードさせる */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 保存ダイアログが開いたままでも困らないよう、長めに保持してから解放する
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

/* --- 注釈の保存 / 読み込み --- */
function saveAnnotations() {
  if (!annotations.boxes.length && paint.empty) {
    ui.annoKeys.textContent = '保存するテキストもペイントもありません';
    return;
  }
  const data = annotations.serialize({
    fbx: state.files[0] ? state.files[0].name : null,
    fps: state.fps,
    savedAt: new Date().toISOString(),
  });
  data.paint = paint.serialize();   // ペイントレイヤーも同じファイルに入れる
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const name = `${baseFileName()}.json`;
  downloadBlob(blob, name);
  ui.annoKeys.textContent = `${name} に テキスト ${data.boxes.length} 件`
    + ` / ペイント ${data.paint.length} レイヤーを保存しました`;
}

async function loadAnnotationFile(file) {
  try {
    const data = JSON.parse(await file.text());
    const n = annotations.load(data);
    const layers = paint.load(data.paint);
    setPaintMode(false);
    closeEditor();
    renderAnnoKeys();
    renderPaintLayers();
    let msg = `${file.name} から テキスト ${n} 件 / ペイント ${layers} レイヤーを読み込みました`;
    if (data.fps && data.fps !== state.fps) {
      msg += `（保存時 ${data.fps}fps / 現在 ${state.fps}fps。キーはフレーム番号で保持しています）`;
    }
    ui.annoKeys.textContent = msg;
  } catch (err) {
    ui.annoKeys.textContent = `読み込めませんでした: ${err.message}`;
  }
}

ui.annoSave.addEventListener('click', saveAnnotations);
ui.annoLoad.addEventListener('click', () => ui.annoFile.click());
ui.annoFile.addEventListener('change', () => {
  if (ui.annoFile.files[0]) loadAnnotationFile(ui.annoFile.files[0]);
  ui.annoFile.value = '';
});

/* ================================================================== *
 * タイムワープのカーブ編集
 *
 * 横軸が再生のフレーム、縦軸が元のモーションのフレーム。
 * 点をドラッグすると、その時刻に「元のどこを映すか」が変わる。
 * 傾きがそのまま速さ（45°＝等倍）で、寝かせると遅く、立てると速い。
 * 遅くしたぶん全体は長くなる（右端の点を動かせば長さも直に決められる）。
 * ================================================================== */
let warpSel = -1;      // 選んでいる点
let warpDrag = -1;     // 掴んでいる点

/** キャンバスの実ピクセル座標へ（CSS で伸び縮みしているので換算する） */
function warpPoint(e) {
  const r = ui.warpCanvas.getBoundingClientRect();
  return [
    ((e.clientX - r.left) / r.width) * ui.warpCanvas.width,
    ((e.clientY - r.top) / r.height) * ui.warpCanvas.height,
  ];
}

function redrawWarp() {
  drawWarp(ui.warpCanvas, warp, { fps: state.fps, playTime: state.time, selected: warpSel });
}

function updateWarpStatus() {
  if (!warp.enabled) {
    ui.warpStatus.textContent = 'オフ';
    return;
  }
  if (state.duration <= 0) {
    ui.warpStatus.textContent = 'クリップを適用すると使えます';
    return;
  }
  const srcF = Math.round(state.duration * state.fps);
  const outF = Math.round(warp.outDuration * state.fps);
  const speed = warp.speedAt(state.time);
  ui.warpStatus.textContent =
    `${srcF}f → ${outF}f（${outF > srcF ? '+' : ''}${outF - srcF}）　この位置 ${fmt(speed)}x`;
}

/** カーブを変えたあとの後始末。長さが変わるので、再生位置と各所を作り直す */
function warpChanged({ rebake = true } = {}) {
  if (state.time > playDuration()) state.time = playDuration();
  recomputeRange();
  if (rebake && ui.dynEnable.checked) rebuildAllDynamics();   // 揺れは再生の速さで揺れる
  else { applyTime(true); rebuildTrail(); }
  updateTransportUI();
  updateWarpStatus();
  redrawWarp();
}

/**
 * 再生の長さが変わったので、シークバーと再生範囲を合わせ直す。
 * 全体を選んでいたなら全体のまま、一部を選んでいたならその数字を保つ。
 */
let lastPlayTotal = 0;
function recomputeRange() {
  const total = totalFrames();
  const wasFull = state.rangeStart <= 0 && (state.rangeEnd <= 0 || state.rangeEnd >= lastPlayTotal);
  if (wasFull) {
    state.rangeStart = 0;
    state.rangeEnd = total;
  } else {
    state.rangeStart = Math.min(state.rangeStart, Math.max(0, total - 1));
    state.rangeEnd = Math.min(state.rangeEnd, total);
  }
  lastPlayTotal = total;
  applyRange();
}

ui.warpEnable.addEventListener('change', () => {
  warp.enabled = ui.warpEnable.checked;
  warpChanged();
});

ui.warpReset.addEventListener('click', () => {
  warp.reset(state.duration || 1);
  warpSel = -1;
  warpChanged();
});

ui.warpDel.addEventListener('click', () => {
  if (warp.removeKey(warpSel)) {
    warpSel = -1;
    warpChanged();
  }
});

ui.warpCanvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const [px, py] = warpPoint(e);
  warpSel = hitKey(ui.warpCanvas, warp, px, py);
  warpDrag = warpSel;
  if (warpDrag >= 0) ui.warpCanvas.setPointerCapture(e.pointerId);
  redrawWarp();
});

ui.warpCanvas.addEventListener('pointermove', (e) => {
  if (warpDrag < 0) return;
  const [px, py] = warpPoint(e);
  const M = warpMapping(ui.warpCanvas, warp);
  const [x, y] = M.toTime(px, py);
  warp.moveKey(warpDrag, x, y);
  // 掴んでいる間は揺れものの焼き直しをしない（重いので離してから）
  warpChanged({ rebake: false });
});

const endWarpDrag = (e) => {
  if (warpDrag < 0) return;
  warpDrag = -1;
  try { ui.warpCanvas.releasePointerCapture(e.pointerId); } catch { /* 既に外れている */ }
  warpChanged();
};
ui.warpCanvas.addEventListener('pointerup', endWarpDrag);
ui.warpCanvas.addEventListener('pointercancel', endWarpDrag);

ui.warpCanvas.addEventListener('dblclick', (e) => {
  const [px, py] = warpPoint(e);
  if (hitKey(ui.warpCanvas, warp, px, py) >= 0) return;    // 点の上は追加しない
  const M = warpMapping(ui.warpCanvas, warp);
  warpSel = warp.addKey(M.toTime(px, py)[0]);
  warpChanged();
});


/* ================================================================== *
 * 揺れもの（髪・衣服のスプリングボーン）
 *
 * クリップ全体を先に計算して、フレームごとの回転を覚えておく
 * （src/dynamics.js）。再生・スクラブ・書き出し・軌跡はそれを読むだけなので、
 * 同じフレームはいつ見ても同じ形になる。
 * クリップ・FPS・係数が変わったら計算し直す。
 * ================================================================== */
const dynState = {
  pattern: DEFAULT_PATTERN,
  params: { ...DEFAULT_PARAMS },
};

/** 1 体ぶんを作り直して計算する。無効なら関節をアニメーションの向きへ戻して外す */
function rebuildDynamics(actor) {
  if (!ui.dynEnable.checked || !actor.action) {
    if (actor.dynamics) {
      // ミキサーは一定のキーを書き直さないので、外す前に元の向きを書いておく
      actor.dynamics.enabled = false;
      actor.dynamics.apply(state.time, sourceTime(state.time));
      actor.dynamics = null;
    }
    return null;
  }
  const dyn = new SpringBones(actor, { pattern: dynState.pattern, params: dynState.params });
  const result = dyn.bake(state.fps, { frames: totalFrames(), toSource: sourceTime });
  actor.dynamics = dyn;
  return { dyn, ...result };
}

function rebuildAllDynamics() {
  let chains = 0;
  let joints = 0;
  let colliders = 0;
  let ms = 0;
  let frames = 0;
  const roots = [];

  for (const a of state.actors) {
    const r = rebuildDynamics(a);
    if (!r) continue;
    chains += r.dyn.chains.length;
    joints += r.dyn.jointCount;
    colliders += r.dyn.colliders.length;
    ms += r.ms;
    frames = Math.max(frames, r.frames);
    roots.push(...r.dyn.chains.map((c) => `${c.root.name}（${c.bones.length}）`));
  }

  // 計算で姿勢を動かしたので、今の時刻へ戻す
  applyTime(true);
  rebuildTrail();

  if (!ui.dynEnable.checked) {
    ui.dynStatus.textContent = 'オフ';
    ui.dynStatus.title = '';
  } else if (!state.actors.some((a) => a.action)) {
    ui.dynStatus.textContent = 'クリップを適用すると計算します';
    ui.dynStatus.title = '';
  } else if (!joints) {
    ui.dynStatus.textContent = '揺らすボーンが見つかりません（「対象」の名前を確認）';
    ui.dynStatus.title = '';
  } else {
    ui.dynStatus.textContent =
      `${chains} 本 / ${joints} ボーン / 当たり ${colliders}　${frames}f を ${Math.round(ms)}ms`;
    ui.dynStatus.title = `揺らしているボーン:\n${roots.join('\n')}`;
  }
}

// スライダーを動かしている間は間引いて計算する
let dynTimer = 0;
function scheduleDynamics() {
  clearTimeout(dynTimer);
  dynTimer = setTimeout(rebuildAllDynamics, 120);
}

function setDynamicsEnabled(on) {
  ui.dynEnable.checked = !!on;
  rebuildAllDynamics();
}

ui.dynEnable.addEventListener('change', rebuildAllDynamics);

for (const [key, input, output] of [
  ['stiffness', ui.dynStiffness, ui.dynStiffnessOut],
  ['drag', ui.dynDrag, ui.dynDragOut],
  ['gravity', ui.dynGravity, ui.dynGravityOut],
  ['colliderScale', ui.dynCollider, ui.dynColliderOut],
]) {
  input.value = String(dynState.params[key]);
  output.value = fmt(dynState.params[key]);
  input.addEventListener('input', () => {
    dynState.params[key] = parseFloat(input.value);
    output.value = fmt(dynState.params[key]);
    if (ui.dynEnable.checked) scheduleDynamics();
  });
}

ui.dynPattern.value = dynState.pattern;
ui.dynPattern.addEventListener('keydown', (e) => e.stopPropagation());   // ショートカットを走らせない
ui.dynPattern.addEventListener('change', () => {
  dynState.pattern = ui.dynPattern.value.trim() || DEFAULT_PATTERN;
  ui.dynPattern.value = dynState.pattern;
  if (ui.dynEnable.checked) rebuildAllDynamics();
});


/* ================================================================== *
 * ペイント
 *
 * ペイントモードの間だけ、左ドラッグがビューのスクラブではなく
 * 描画になる。中ドラッグのパンと右クリックのメニューはそのまま使えるので、
 * 描いてから少し動かして描き足す、といった行き来ができる。
 *
 * 描いたものは注釈と同じ 2D キャンバスへ重ねるので、MP4 にも焼き込まれる。
 * ================================================================== */
const paint = new PaintLayers();

// 注釈より下（＝先）に描く。ペイントの上に付箋が載る形。
annotations.underlay = (ctx, frame) => paint.render(ctx, frame);

const paintTool = { tool: 'pen', color: '#ff3b30', size: 6 };

/** スライダーの値（px）をキャンバス高さに対する比に直す。1080 を基準にする */
function paintStrokeSize() {
  return paintTool.size / 1080;
}

function setPaintTool(tool) {
  paintTool.tool = tool;
  ui.paintToolPen.classList.toggle('on', tool === 'pen');
  ui.paintToolEraser.classList.toggle('on', tool === 'eraser');
}

function setPaintMode(on) {
  // レイヤーが無いまま入ろうとしたら 1 枚作る
  if (on && !paint.layers.length) paint.add();
  state.paintMode = !!on;
  ui.paintMode.checked = state.paintMode;
  ui.center.classList.toggle('paint-on', state.paintMode);
  ui.paintBanner.hidden = !state.paintMode;
  if (state.paintMode) {
    annotations.hovered = null;      // 付箋の枠を出しっぱなしにしない
    ui.canvas.style.cursor = '';
  }
  renderPaintLayers();
}

/* --- レイヤー一覧 --- */

/** キーから作った「表示されている期間」の文字列 */
function paintSpanLabel(layer) {
  const ranges = paint.visibleRanges(layer);
  if (!ranges) return { text: '全区間', always: true };
  if (!ranges.length) return { text: '非表示', always: false };
  const total = Math.round(state.duration * state.fps);
  const text = ranges
    .map(([a, b]) => `${a}-${b === null ? (total || '末尾') : b}`)
    .join(', ');
  return { text, always: false };
}

const paintRows = [];

/** フレームが動いたときは、行を作り直さず「今出ているか」の薄さだけ変える */
function refreshPaintRows() {
  const frame = currentFrame();
  for (const row of paintRows) {
    row.li.style.opacity = row.layer.visible && paint.visibleAt(row.layer, frame) ? '1' : '.55';
  }
}

function renderPaintLayers() {
  const list = ui.paintLayers;
  list.innerHTML = '';
  paintRows.length = 0;
  const frame = currentFrame();

  for (const layer of paint.layers) {
    const li = document.createElement('li');
    li.className = layer === paint.active ? 'sel' : '';

    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = `eye${layer.visible ? '' : ' off'}`;
    eye.textContent = layer.visible ? '👁' : '–';
    eye.title = '表示 / 非表示（キーとは別の手動の切り替え）';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      layer.visible = !layer.visible;
      renderPaintLayers();
    });

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'name';
    name.textContent = layer.name;
    name.title = `${layer.strokes.length} ストローク / ダブルクリックで名前を変更`;
    // exe（Electron）には window.prompt が無いので、その場で書き換える。
    // dblclick ではなく click の 2 回目（detail === 2）で始める。1 回目のクリックで
    // 一覧を作り直すので、dblclick は外されたボタンに届いてしまい、入力欄が出ない。
    name.addEventListener('click', (e) => {
      if (e.detail !== 2) return;
      e.stopPropagation();          // 行のクリック（一覧の作り直し）を走らせない
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'name';
      input.value = layer.name;

      let done = false;
      const commit = (keep) => {
        if (done) return;
        done = true;
        if (keep && input.value.trim()) layer.name = input.value.trim();
        renderPaintLayers();
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();          // ビューポートのショートカットを走らせない
        if (e.code === 'Enter' || e.code === 'NumpadEnter') commit(true);
        else if (e.code === 'Escape') commit(false);
      });
      input.addEventListener('blur', () => commit(true));
      input.addEventListener('click', (e) => e.stopPropagation());

      name.replaceWith(input);
      input.focus();
      input.select();
    });

    const span = document.createElement('span');
    const label = paintSpanLabel(layer);
    span.className = `span${label.always ? ' always' : ''}`;
    span.textContent = label.text;
    span.title = layer.keys.length
      ? layer.keys.map((k) => `${k.frame}:${k.visible ? '表示' : '非表示'}`).join('  ')
      : 'キーなし（常に表示）';

    li.append(eye, name, span);
    li.addEventListener('click', () => {
      paint.active = layer;
      renderPaintLayers();
    });
    // 今のフレームで実際に出ているかどうかを薄さで見せる
    li.style.opacity = layer.visible && paint.visibleAt(layer, frame) ? '1' : '.55';
    paintRows.push({ layer, li });
    list.appendChild(li);
  }

  const a = paint.active;
  if (!a) {
    ui.paintStatus.textContent = 'レイヤーなし';
  } else if (state.paintMode && !(a.visible && paint.visibleAt(a, frame))) {
    // 描いても見えない状態は分かりにくいので言っておく
    ui.paintStatus.textContent = `${a.name} はこのフレームでは非表示です`;
  } else {
    ui.paintStatus.textContent =
      `${a.name}: ${a.strokes.length} ストローク${state.paintMode ? '' : '（ペイントモード オフ）'}`;
  }
}

/* --- ストローク入力 --- */

/** 画面座標 -> キャンバス内の 0..1。外なら null */
function paintPoint(clientX, clientY) {
  const r = ui.annoCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const nx = (clientX - r.left) / r.width;
  const ny = (clientY - r.top) / r.height;
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
  return { nx, ny };
}

/** 左ドラッグを描画として受け取る。受け取ったら true（ビュー操作に渡さない）*/
function startPaintStroke(clientX, clientY) {
  if (!state.paintMode) return false;
  if (!ui.contextMenu.hidden) return false;   // メニューを閉じる押下では描かない
  const p = paintPoint(clientX, clientY);
  if (!p) return false;
  if (!paint.active) return false;

  paint.beginStroke({
    erase: paintTool.tool === 'eraser',
    color: paintTool.color,
    size: paintStrokeSize(),
  });
  paint.addPoint(p.nx, p.ny);

  const rect = ui.annoCanvas.getBoundingClientRect();
  const move = (e) => {
    paint.addPoint((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
  };
  const end = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    paint.endStroke();
    renderPaintLayers();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  return true;
}

/* --- パネルの配線 --- */
ui.paintMode.addEventListener('change', () => setPaintMode(ui.paintMode.checked));
ui.paintToolPen.addEventListener('click', () => setPaintTool('pen'));
ui.paintToolEraser.addEventListener('click', () => setPaintTool('eraser'));

ui.paintColor.addEventListener('input', () => { paintTool.color = ui.paintColor.value; });
for (const sw of document.querySelectorAll('.sw[data-paint]')) {
  sw.addEventListener('click', () => {
    paintTool.color = sw.dataset.paint;
    ui.paintColor.value = paintTool.color;
    setPaintTool('pen');
  });
}
ui.paintSize.addEventListener('input', () => {
  paintTool.size = parseInt(ui.paintSize.value, 10);
  ui.paintSizeOut.value = ui.paintSize.value;
});
ui.paintUndo.addEventListener('click', () => {
  paint.undo();
  renderPaintLayers();
});

// 描いた絵と視点をそろえたいので、ペイントの手を止めずにキーを打てるようにする
ui.paintCamKey.addEventListener('click', () => {
  keyCurrentCamera();
  ui.paintStatus.textContent = `フレーム ${currentFrame()} にカメラキーを打ちました`;
});

ui.paintBannerOff.addEventListener('click', () => setPaintMode(false));

ui.paintLayerAdd.addEventListener('click', () => {
  paint.add();
  renderPaintLayers();
});
ui.paintLayerDel.addEventListener('click', () => {
  if (!paint.active) return;
  paint.remove(paint.active);
  if (!paint.layers.length) setPaintMode(false);
  renderPaintLayers();
});

ui.paintKeyShow.addEventListener('click', () => {
  if (!paint.active) return;
  paint.setKey(paint.active, currentFrame(), true);
  renderPaintLayers();
});
ui.paintKeyHide.addEventListener('click', () => {
  if (!paint.active) return;
  paint.setKey(paint.active, currentFrame(), false);
  renderPaintLayers();
});
ui.paintKeyDel.addEventListener('click', () => {
  if (!paint.active) return;
  paint.removeKey(paint.active, currentFrame());
  renderPaintLayers();
});

ui.paintSizeOut.value = ui.paintSize.value;
renderPaintLayers();


/* ================================================================== *
 * MP4 書き出し
 *
 * 2 通りある。
 *  - クリップ全体 : タイムラインをこちらで回して 1 フレームずつ送る。
 *                   コマ落ちせず、長さがクリップ長と一致する。
 *  - リアルタイム : 押してから止めるまでの操作をそのまま録る。
 *                   視点移動・スクラブ・カーソル・音声が入る。
 * どちらも「GL の絵 + 注釈」を合成した注釈キャンバスから取り込む。
 * ================================================================== */
const RECORD_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm',
];

let recording = null;

/** 録画に写すマウスカーソルの位置（キャンバス内の 0..1）とクリック演出 */
const pointerState = { nx: -1, ny: -1, inside: false, clickAt: -1 };
const CLICK_FLASH_MS = 320;

function pickRecorderMime(withAudio) {
  if (typeof MediaRecorder === 'undefined') return null;
  const list = withAudio
    ? RECORD_MIME_CANDIDATES.filter((t) => /mp4a|opus/.test(t))
    : RECORD_MIME_CANDIDATES;
  return list.find((t) => MediaRecorder.isTypeSupported(t))
    || RECORD_MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t))
    || null;
}

/** 出力解像度。H.264 は偶数サイズが前提なので偶数に丸める */
function outputSize() {
  const v = ui.recSize.value;
  if (v) {
    const [w, h] = v.split('x').map(Number);
    return { w, h };
  }
  const r = ui.canvas.getBoundingClientRect();
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  return { w: even(r.width), h: even(r.height) };
}

function setRecStatus(text) {
  ui.recStatus.textContent = text || '';
  ui.recStatus.hidden = !text;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* --- マイク ------------------------------------------------------- */
let micStream = null;
let micAnalyser = null;
let micAudioCtx = null;

async function openMic() {
  if (micStream) return micStream;
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  micAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const src = micAudioCtx.createMediaStreamSource(micStream);
  micAnalyser = micAudioCtx.createAnalyser();
  micAnalyser.fftSize = 512;
  src.connect(micAnalyser);
  return micStream;
}

function closeMic() {
  micStream?.getTracks().forEach((t) => t.stop());
  micAudioCtx?.close();
  micStream = null;
  micAnalyser = null;
  micAudioCtx = null;
  ui.recLevel.firstElementChild.style.width = '0%';
}

const _micBuf = new Uint8Array(256);
function updateMicLevel() {
  if (!micAnalyser) return;
  micAnalyser.getByteTimeDomainData(_micBuf);
  let peak = 0;
  for (let i = 0; i < _micBuf.length; i++) peak = Math.max(peak, Math.abs(_micBuf[i] - 128));
  ui.recLevel.firstElementChild.style.width = `${Math.min(100, (peak / 128) * 220)}%`;
}

ui.recMic.addEventListener('change', async () => {
  if (!ui.recMic.checked) { closeMic(); setRecStatus(''); return; }
  try {
    await openMic();
    setRecStatus('マイクを使用します');
  } catch (err) {
    ui.recMic.checked = false;
    setRecStatus(`マイクを使えません: ${err.name}`);
  }
});

/* --- 共通 --------------------------------------------------------- */
/** 録画していないときのボタン表記 */
function recordButtonLabel() {
  if (ui.recMode.value === 'live') return '● 録画開始';
  return pickRecorderMime()?.startsWith('video/mp4') ? 'MP4 で保存' : 'WebM で保存';
}

function beginRecordUI(label) {
  ui.btnRecord.textContent = label;
  ui.btnRecord.classList.add('rec-on');
  ui.recSize.disabled = true;
  ui.recMode.disabled = true;
  ui.recMic.disabled = true;   // 録画中に切ると音声トラックが途切れる
}

function endRecordUI() {
  ui.btnRecord.textContent = recordButtonLabel();
  ui.btnRecord.classList.remove('rec-on');
  ui.recSize.disabled = false;
  ui.recMode.disabled = false;
  ui.recMic.disabled = false;
  ui.center.classList.remove('hide-cursor');
}

async function buildRecorder(w, h) {
  const useMic = ui.recMic.checked && micStream;
  const mime = pickRecorderMime(useMic);
  if (!mime) throw new Error('この環境では録画できません');

  const stream = ui.annoCanvas.captureStream(
    ui.recMode.value === 'live' ? state.fps : 0,
  );
  if (useMic) for (const t of micStream.getAudioTracks()) stream.addTrack(t);

  const rec = new MediaRecorder(stream, {
    mimeType: mime,
    videoBitsPerSecond: Math.min(Math.round(w * h * state.fps * 0.12), 60000000),
    audioBitsPerSecond: 128000,
  });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { rec.onstop = res; });
  return { rec, chunks, stopped, mime, stream, hasAudio: !!useMic };
}

function saveRecording(chunks, mime, note) {
  if (!chunks.length) { setRecStatus('録画できませんでした'); return; }
  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  const blob = new Blob(chunks, { type: mime });
  downloadBlob(blob, `${baseFileName()}_${fileStamp()}.${ext}`);
  setRecStatus(`${note} / ${(blob.size / 1048576).toFixed(1)} MB`);
}

/* --- クリップ全体を確実に書き出す -------------------------------- */
/**
 * 再生範囲を、コマ送りしながら録画する。
 * wantBlob が true のときは、保存しないで { blob, mime, w, h, start, end, late, cancelled, failed } を返す
 * （録画できなかったときは null）。
 */
async function recordWholeClip(wantBlob = false) {
  if (state.duration <= 0) { setRecStatus('再生できるクリップがありません'); return null; }

  const { w, h } = outputSize();
  const { start, end } = playRange();
  const count = Math.max(1, end - start);
  const frameMs = 1000 / state.fps;

  setPlaying(false);
  hideContextMenu();
  recording = { mode: 'clip', cancel: false };
  beginRecordUI('停止');

  let built = null;
  let failed = null;
  let late = 0;          // 描画が間に合わず、待たずに次へ進んだコマの数
  let cancelled = false;
  try {
    viewer.beginCapture(w, h);
    annotations.syncSize();
    built = await buildRecorder(w, h);
    const track = built.stream.getVideoTracks()[0];

    // 出力解像度に切り替えた直後は 1 フレーム目が重く、先頭の時刻がずれる。
    // 録画を始める前に数コマ空回ししてから計測を始める。
    for (let i = 0; i < 3; i++) {
      viewer.render();
      annotations.drawComposite(0);
      await sleep(16);
    }

    built.rec.start();
    const t0 = performance.now();
    for (let f = start; f <= end; f++) {
      if (recording.cancel) break;

      state.time = Math.min(f / state.fps, playDuration());
      applyTime();
      updateBoneLock();
      updateTransportUI();
      viewer.render();
      annotations.drawComposite(f);
      track.requestFrame();

      setRecStatus(`録画中 ${f - start} / ${count}`);
      // 毎コマ、必ず一度はイベントループへ戻る。requestFrame() で頼んだコマは
      // ここで戻らないと取り込まれない。描画が重くて待ち時間が 0 以下になっても
      // 0ms は待つ（以前は待たずに回り切り、1 コマも録れないことがあった）。
      const wait = t0 + (f - start + 1) * frameMs - performance.now();
      if (wait < -frameMs / 2) late++;
      await sleep(Math.max(wait, 0));
    }
  } catch (err) {
    failed = err;
  } finally {
    // 途中で失敗しても、録画中の印・出力サイズ・ボタンは必ず元へ戻す
    // （戻さないと、ページを読み直すまで録画ボタンが効かなくなる）。
    if (built) {
      try {
        if (built.rec.state !== 'inactive') {
          built.rec.stop();
          await built.stopped;
        }
      } catch (err) {
        failed = failed || err;
      }
      for (const t of built.stream.getVideoTracks()) t.stop();
    }
    viewer.endCapture();
    annotations.syncSize();
    cancelled = !!recording?.cancel;
    recording = null;
    endRecordUI();
  }

  if (failed) console.error(failed);
  if (!built) { setRecStatus(failed ? failed.message : '録画できませんでした'); return null; }
  if (failed && !built.chunks.length) { setRecStatus(`録画できませんでした: ${failed.message}`); return null; }
  if (wantBlob) {
    if (!built.chunks.length) { setRecStatus('録画できませんでした'); return null; }
    return { blob: new Blob(built.chunks, { type: built.mime }), mime: built.mime, w, h, start, end, late, cancelled, failed };
  }

  let note = failed ? `エラーで中断して保存（${failed.message}）`
    : cancelled ? '中断して保存' : '保存しました';
  note += ` ${w}x${h}`;
  if (late) note += ` / 描画が間に合わないコマが ${late} 枚（動画の速さがずれている可能性があります）`;
  saveRecording(built.chunks, built.mime, note);
  return null;
}

/* --- 再生範囲を、1 コマずつレンダリングする（MotionCheck Video へ送る用） --- */
/**
 * 再生範囲（イン点〜アウト点）を、録画パネルの解像度で、1 コマずつ描いて MP4 にする。
 * 実時間で取り込む録画とちがって、枚数（end - start + 1）と速さ（fps）が必ず合う。
 * WebCodecs が使えないブラウザでは、録画（recordWholeClip）で代わりに作る（exact: false）。
 * 終わったら、再生位置を元に戻す。
 * @returns {Promise<null | { blob, mime, w, h, start, end, frames, exact, late, codec }>}
 *          作れなかった・中止したときは null（理由は録画パネルの下に出す）
 */
async function renderRange() {
  if (state.duration <= 0) { setRecStatus('再生できるクリップがありません'); return null; }
  const { w, h } = outputSize();
  const { start, end } = playRange();
  const total = end - start + 1;
  const back = state.time;
  const restore = () => {
    state.time = back;
    applyTime();
    updateTransportUI();
  };

  setPlaying(false);
  hideContextMenu();
  setRecStatus('レンダリングの準備中…');
  const bitrate = Math.min(Math.round(w * h * state.fps * 0.12), 60000000);
  let enc = null;
  try {
    enc = await openFrameEncoder(w, h, state.fps, bitrate);
  } catch (err) {
    console.error(err);
  }
  if (recording) { if (enc) enc.close(); setRecStatus('録画中は送れません'); return null; }

  if (!enc) {
    // WebCodecs が使えない：録画で作る（実時間なので、描画が遅いと速さがずれることがある）
    const r = await recordWholeClip(true);
    restore();
    if (!r) return null;
    if (r.cancelled || r.failed) { setRecStatus(r.failed ? `レンダリングできませんでした: ${r.failed.message}` : '中止しました'); return null; }
    return { ...r, frames: total, exact: false, codec: '' };
  }

  recording = { mode: 'clip', cancel: false };
  beginRecordUI('停止');
  let blob = null;
  let failed = null;
  let cancelled = false;
  try {
    viewer.beginCapture(w, h);
    annotations.syncSize();
    viewer.render();                    // 出力の大きさに切り替えた直後の 1 枚は、捨てる
    annotations.drawComposite(start);
    for (let f = start; f <= end; f++) {
      if (recording.cancel) break;
      state.time = Math.min(f / state.fps, playDuration());
      applyTime();
      updateBoneLock();
      updateTransportUI();
      viewer.render();
      annotations.drawComposite(f);
      await enc.add(ui.annoCanvas, f - start);
      setRecStatus(`レンダリング中 ${f - start + 1} / ${total}`);
      // ときどきイベントループへ戻る（進み具合の表示と、「停止」を受け付けるため）
      if ((f - start) % 4 === 3) await sleep(0);
    }
    cancelled = recording.cancel;
    if (!cancelled) {
      setRecStatus('レンダリングの仕上げ中…');
      blob = await enc.finish();
    }
  } catch (err) {
    failed = err;
  } finally {
    enc.close();
    viewer.endCapture();
    annotations.syncSize();
    recording = null;
    endRecordUI();
  }
  restore();
  if (failed) { console.error(failed); setRecStatus(`レンダリングできませんでした: ${failed.message}`); return null; }
  if (cancelled || !blob) { setRecStatus('中止しました'); return null; }
  return { blob, mime: 'video/mp4', w, h, start, end, frames: total, exact: true, late: 0, codec: enc.label };
}

/* --- 操作をそのまま録る ------------------------------------------- */
async function startLiveRecording() {
  const { w, h } = outputSize();
  hideContextMenu();

  let built = null;
  try {
    viewer.beginCapture(w, h);
    annotations.syncSize();
    built = await buildRecorder(w, h);
    built.rec.start(1000);
  } catch (err) {
    console.error(err);
    if (built) for (const t of built.stream.getVideoTracks()) t.stop();
    viewer.endCapture();
    annotations.syncSize();
    setRecStatus(err.message);
    return;
  }

  recording = { mode: 'live', built, startedAt: performance.now(), stopping: false };
  beginRecordUI('■ 停止');
  ui.center.classList.add('hide-cursor');   // 描き込むカーソルだけ見せる
  setRecStatus(`録画中 0.0 秒${built.hasAudio ? '（音声あり）' : ''}`);
}

async function stopLiveRecording() {
  const current = recording;
  if (current.stopping) return;     // 止めている途中の 2 度押し
  current.stopping = true;
  const { built } = current;

  let failed = null;
  try {
    if (built.rec.state !== 'inactive') {
      built.rec.stop();
      await built.stopped;
    }
  } catch (err) {
    failed = err;
  } finally {
    // 失敗しても録画中の印とボタンは必ず元へ戻す
    for (const t of built.stream.getVideoTracks()) t.stop();
    recording = null;
    viewer.endCapture();
    annotations.syncSize();
    endRecordUI();
  }

  const secs = ((performance.now() - current.startedAt) / 1000).toFixed(1);
  const { w, h } = outputSize();
  if (failed) {
    console.error(failed);
    if (!built.chunks.length) { setRecStatus(`録画できませんでした: ${failed.message}`); return; }
  }
  const head = failed ? `エラーで中断して保存（${failed.message}）` : '保存しました';
  saveRecording(built.chunks, built.mime, `${head} ${w}x${h} / ${secs} 秒`);
}

/* --- ボタン ------------------------------------------------------- */
ui.btnRecord.addEventListener('click', () => {
  if (recording) {
    if (recording.mode === 'live') stopLiveRecording();
    else recording.cancel = true;      // クリップ全体はループ側で止める
    return;
  }
  if (ui.recMode.value === 'live') startLiveRecording();
  else recordWholeClip();
});

ui.recMode.addEventListener('change', () => {
  ui.btnRecord.textContent = recordButtonLabel();
  setRecStatus(ui.recMode.value === 'live'
    ? '押してから止めるまでの操作をそのまま録ります'
    : '');
});

function applyRecSize() {
  const v = ui.recSize.value;
  if (!v) {
    viewer.setOutputAspect(null);
    return;
  }
  const [w, h] = v.split('x').map(Number);
  viewer.setOutputAspect(w / h);
}

ui.recSize.addEventListener('change', applyRecSize);

/* リアルタイム録画に写すカーソル。実カーソルは録画に写らないので、
   位置だけ拾っておいて注釈レイヤーに矢印を描き足す。 */
window.addEventListener('pointermove', (e) => {
  const r = ui.annoCanvas.getBoundingClientRect();
  const nx = (e.clientX - r.left) / r.width;
  const ny = (e.clientY - r.top) / r.height;
  pointerState.inside = nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1;
  pointerState.nx = nx;
  pointerState.ny = ny;
}, true);

window.addEventListener('pointerdown', () => { pointerState.clickAt = performance.now(); }, true);

/* ================================================================== *
 * ビューポートのマウス操作
 * ================================================================== */

/**
 * 右クリックメニューの中身。開くたびに組み立てるので、
 * ラベルやチェックが現在の状態を反映する。
 *
 *   { label, action, enabled?, checked? }  項目
 *   { separator: true }                    区切り線
 *   { header: '…' }                        見出し
 */
function buildContextMenuItems() {
  const hasClip = state.duration > 0;

  // 速度はトランスポートバーの選択肢をそのまま使う（二重管理を避ける）
  const speeds = [...ui.speedSelect.options].map((opt) => {
    const value = parseFloat(opt.value);
    return {
      label: opt.textContent,
      checked: Math.abs(state.speed - value) < 1e-6,
      action: () => setSpeed(value),
    };
  });
  const current = ui.speedSelect.selectedOptions[0];

  return [
    {
      label: '再生',
      checked: state.playing,
      enabled: hasClip,
      action: () => setPlaying(!state.playing),
    },
    {
      label: '再生速度',
      hint: current ? current.textContent : '',
      submenu: speeds,
    },
    { separator: true },
    {
      label: '軌跡を表示',
      checked: ui.showTrail.checked,
      action: () => {
        ui.showTrail.checked = !ui.showTrail.checked;
        ui.showTrail.dispatchEvent(new Event('change', { bubbles: true }));
      },
    },
    {
      label: 'ボーンマーカーを表示',
      checked: ui.showBoneMarker.checked,
      action: () => {
        ui.showBoneMarker.checked = !ui.showBoneMarker.checked;
        ui.showBoneMarker.dispatchEvent(new Event('change', { bubbles: true }));
      },
    },
    {
      label: '無限平面 (Y=0)',
      checked: ui.showOriginPlane.checked,
      action: () => {
        ui.showOriginPlane.checked = !ui.showOriginPlane.checked;
        ui.showOriginPlane.dispatchEvent(new Event('change', { bubbles: true }));
      },
    },
    {
      label: '表示パネル',
      hint: `${floatPanels.filter((p) => !p.hidden).length} / ${floatPanels.length}`,
      submenu: panelMenuItems(),
    },
    { separator: true },
    {
      label: 'カーブエディタ',
      checked: !ui.curvePanel.hidden,
      action: () => {
        setPanelVisible(ui.curvePanel, ui.curvePanel.hidden);
        ui.curvePanel.classList.remove('collapsed');
      },
    },
    {
      label: '骨を回すギズモ',
      hint: 'E',
      checked: boneGizmoOn,
      action: () => { if (ikPick) selectIkControl(null); selectCamera(null); toggleRotateGizmo(); },
    },
    {
      label: '姿勢ライン',
      hint: ui.showPoseGuide.checked ? POSE_PARTS.filter((p) => poseParts[p.key]).map((p) => p.label).join('・') || 'なし' : 'オフ',
      submenu: [
        {
          label: '表示する',
          checked: ui.showPoseGuide.checked,
          action: () => { ui.showPoseGuide.checked = !ui.showPoseGuide.checked; },
        },
        { separator: true },
        ...POSE_PARTS.map((p) => ({
          label: p.label,
          checked: poseParts[p.key],
          // 部位を入れたのに全体が切れていると何も出ないので、入れるときは全体も入れる
          action: () => {
            setPosePart(p.key, !poseParts[p.key]);
            if (poseParts[p.key]) ui.showPoseGuide.checked = true;
          },
        })),
      ],
    },
    {
      label: 'IK（腕・足）',
      checked: !ui.ikPanel.hidden,
      action: () => {
        setPanelVisible(ui.ikPanel, ui.ikPanel.hidden);
        ui.ikPanel.classList.remove('collapsed');
      },
    },
    {
      label: 'タイムワープ',
      checked: ui.warpEnable.checked,
      enabled: state.duration > 0,
      action: () => {
        ui.warpEnable.checked = !ui.warpEnable.checked;
        ui.warpEnable.dispatchEvent(new Event('change'));
      },
    },
    {
      label: '揺れもの（髪・衣服）',
      checked: ui.dynEnable.checked,
      enabled: state.actors.some((a) => a.action),
      action: () => setDynamicsEnabled(!ui.dynEnable.checked),
    },
    {
      label: 'ペイントモード',
      checked: state.paintMode,
      hint: state.paintMode ? (paint.active ? paint.active.name : '') : 'P',
      action: () => setPaintMode(!state.paintMode),
    },
    { separator: true },
    {
      label: '選択ボーンにカメラを拘束',
      checked: state.boneLock,
      enabled: !!state.selectedBone,
      hint: state.selectedBone ? '' : 'ボーン未選択',
      action: () => setBoneLock(!state.boneLock),
    },
  ];
}

/**
 * メニュー項目 1 つ分のボタンを作る（親メニュー / 子メニュー共通）
 * @param {object} item
 * @param {boolean} inSubmenu 子メニューの中の項目か
 */
function createMenuButton(item, inSubmenu = false) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'menu-item';

  const check = document.createElement('span');
  check.className = 'check';
  check.textContent = item.checked ? '✔' : '';

  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = item.label;

  btn.append(check, label);

  if (item.hint) {
    const hint = document.createElement('span');
    hint.className = 'menu-hint';
    hint.textContent = item.hint;
    btn.appendChild(hint);
  }
  if (item.submenu) {
    const arrow = document.createElement('span');
    arrow.className = 'menu-arrow';
    arrow.textContent = '▶';
    btn.appendChild(arrow);
  }

  btn.disabled = typeof item.enabled === 'function' ? !item.enabled() : item.enabled === false;

  if (item.submenu) {
    btn.addEventListener('mouseenter', () => openSubmenu(btn, item.submenu));
    btn.addEventListener('click', () => openSubmenu(btn, item.submenu));
  } else {
    // 子メニューの中身に「閉じる」を付けると、選ぶ前に自分が消えてしまう。
    // 閉じるのは親メニューの他の項目に移ったときだけ。
    if (!inSubmenu) btn.addEventListener('mouseenter', scheduleSubmenuClose);
    btn.addEventListener('click', () => {
      hideContextMenu();
      item.action?.();
    });
  }
  return btn;
}

/**
 * 子メニュー。親メニューの DOM の中に入れておく
 * （外に出すと「メニューの外を押した」と判定されて閉じてしまう）。
 */
let submenuEl = null;
let submenuCloseTimer = 0;

function closeSubmenu() {
  cancelSubmenuClose();
  if (!submenuEl) return;
  submenuEl.remove();
  submenuEl = null;
}

/** 斜めに動かして子メニューへ向かう途中で消えないよう、少し待ってから閉じる */
function scheduleSubmenuClose() {
  if (!submenuEl) return;
  clearTimeout(submenuCloseTimer);
  submenuCloseTimer = setTimeout(closeSubmenu, 250);
}

function cancelSubmenuClose() {
  clearTimeout(submenuCloseTimer);
  submenuCloseTimer = 0;
}

function openSubmenu(anchor, items) {
  cancelSubmenuClose();
  if (submenuEl && submenuEl.dataset.anchor === anchor.textContent) return;
  closeSubmenu();

  const sub = document.createElement('div');
  sub.className = 'context-menu submenu';
  sub.dataset.anchor = anchor.textContent;
  sub.addEventListener('mouseenter', cancelSubmenuClose);
  for (const it of items) {
    if (it.separator) sub.appendChild(document.createElement('hr'));
    else sub.appendChild(createMenuButton(it, true));
  }
  ui.contextMenu.appendChild(sub);

  // 画面からはみ出すなら左側 / 上側へ寄せる
  sub.style.left = '0px';
  sub.style.top = '0px';
  const parent = ui.contextMenu.getBoundingClientRect();
  const self = sub.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();

  let left = parent.right - 2;
  if (left + self.width > window.innerWidth - 4) left = parent.left - self.width + 2;
  let top = anchorRect.top - 4;
  if (top + self.height > window.innerHeight - 4) top = window.innerHeight - self.height - 4;

  sub.style.left = `${Math.max(4, left)}px`;
  sub.style.top = `${Math.max(4, top)}px`;
  submenuEl = sub;
}

function showContextMenu(x, y) {
  const menu = ui.contextMenu;
  menu.innerHTML = '';

  for (const item of buildContextMenuItems()) {
    if (item.separator) {
      menu.appendChild(document.createElement('hr'));
      continue;
    }
    if (item.header) {
      const h = document.createElement('div');
      h.className = 'menu-header';
      h.textContent = item.header;
      menu.appendChild(h);
      continue;
    }
    menu.appendChild(createMenuButton(item));
  }

  // いったん左上に置いて実寸を測り、画面からはみ出さない位置へ寄せる
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
}

function hideContextMenu() {
  closeSubmenu();
  ui.contextMenu.hidden = true;
}

// メニューを閉じるためのクリックで再生まで切り替わらないよう、
// 「今の押下はメニューを閉じるためのものだった」ことを覚えておく。
let dismissedMenu = false;

window.addEventListener('pointerdown', (e) => {
  if (ui.contextMenu.hidden) {
    dismissedMenu = false;
    return;
  }
  const inside = e.target instanceof Node && ui.contextMenu.contains(e.target);
  if (!inside) {
    hideContextMenu();
    dismissedMenu = true;
  }
});
window.addEventListener('wheel', hideContextMenu, { passive: true });
window.addEventListener('blur', hideContextMenu);
window.addEventListener('keydown', (e) => { if (e.code === 'Escape') hideContextMenu(); });

let scrubBaseTime = 0;

/* --- カーソル下の点を拾う ------------------------------------------- *
 * 左クリックのボーン選択と、右ドラッグの回転中心の両方で使う。
 * 戻り値は { point, bone, actor, source }。source は
 * 'mesh' | 'bone' | 'ground' のいずれか。
 * ------------------------------------------------------------------ */
const raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _pickPoint = new THREE.Vector3();
const _orbitPivot = new THREE.Vector3();
let pivotHideAt = 0;   // このミリ秒を過ぎたら回転中心マーカーを消す
const _projected = new THREE.Vector3();
const _boneWorld = new THREE.Vector3();
const _segA = new THREE.Vector3();
const _segB = new THREE.Vector3();
const _segAB = new THREE.Vector3();
const _segAP = new THREE.Vector3();
const _closest = new THREE.Vector3();

const BONE_PICK_RADIUS_PX = 24;

function pickScenePoint(clientX, clientY) {
  const rect = ui.canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;

  _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(_ndc, viewer.activeCamera);

  // 1) モデル表面との交点。GPU の深度読み戻しなら三角形数によらず一定コスト。
  //    使えない環境（EXT_color_buffer_float 無し）だけ CPU レイキャストに落ちる。
  if (viewer.gpuPickAvailable) {
    const gpu = viewer.pickModelPoint(clientX, clientY);
    if (gpu) return { point: _pickPoint.copy(gpu), bone: null, actor: null, source: 'mesh' };
  } else {
    const meshes = [];
    for (const a of state.actors) {
      if (!a.visible || !a.root.visible) continue;
      a.root.traverse((o) => { if (o.isMesh && o.visible) meshes.push(o); });
    }
    if (meshes.length) {
      const hits = raycaster.intersectObjects(meshes, false);
      if (hits.length) return { point: _pickPoint.copy(hits[0].point), bone: null, actor: null, source: 'mesh' };
    }
  }

  // 2) メッシュを消してスケルトンだけ見ているときは、カーソルに近いボーン
  let bestBone = null;
  let bestActor = null;
  let bestPx = BONE_PICK_RADIUS_PX;
  for (const a of state.actors) {
    if (!a.visible || !a.root.visible) continue;
    a.root.updateMatrixWorld(true);
    for (const b of a.bones) {
      _boneWorld.setFromMatrixPosition(b.matrixWorld);
      _projected.copy(_boneWorld).project(viewer.activeCamera);
      if (_projected.z < -1 || _projected.z > 1) continue;
      const dx = (_projected.x - _ndc.x) * rect.width * 0.5;
      const dy = (_projected.y - _ndc.y) * rect.height * 0.5;
      const px = Math.hypot(dx, dy);
      if (px < bestPx) {
        bestPx = px;
        bestBone = b;
        bestActor = a;
        _pickPoint.copy(_boneWorld);
      }
    }
  }
  if (bestBone) return { point: _pickPoint, bone: bestBone, actor: bestActor, source: 'bone' };

  return null;   // 何にも当たらなかった
}

/**
 * 右ドラッグの回転中心を決める。
 *   キャラクター（骨のあるモデル）の上 … カーソルの下の点
 *   背景（骨の無いモデル）の上や、何もないところ
 *     … 選んでいるもの（骨・IK のコントローラ）の中心。選択を外していれば、最後に選んでいたもの。
 *        一度も選んでいなければ、選んでいるモデル（無ければ最初のキャラクター）の、今の姿勢での中心。
 */
function resolveOrbitPivot(clientX, clientY) {
  // 背景を外して当たりを取る（背景の上で押しても、背景の面を中心にしない）
  const hidden = [];
  if (state.actors.some((a) => !a.noSkeleton)) {
    for (const a of state.actors) {
      if (a.noSkeleton && a.root.visible) { a.root.visible = false; hidden.push(a); }
    }
  }
  _orbitPivotFound = true;
  const hit = pickScenePoint(clientX, clientY);
  for (const a of hidden) a.root.visible = true;
  if (hit) return _orbitPivot.copy(hit.point);

  if (ikPick) return _orbitPivot.copy(ikPick.mesh.position);
  // 今のぞいているカメラ自身（とその親）は中心にしない。自分を中心にすると、回り込まずにその場で首を振るだけになる
  const viewNode = activeFbxCamera()?.node || null;
  const alive = (b) => !!b && !(viewNode && isUnder(viewNode, b))
    && state.actors.some((a) => a.visible && isUnder(b, a.root));
  const sel = alive(state.selectedBone) ? state.selectedBone : (alive(lastSelectedBone) ? lastSelectedBone : null);
  if (sel) {
    const selBox = selectionBox(sel);
    if (selBox) return selBox.getCenter(_orbitPivot);
  }

  // 何も選んでいなければ、選んでいるモデル（無ければ最初のキャラクター）の、今の姿勢での中心
  const act = activeActor();
  const actor = (act && act.visible && !act.noSkeleton ? act : null)
    || state.actors.find((a) => a.visible && !a.noSkeleton);
  if (actor) {
    actor.root.updateMatrixWorld(true);
    _box.makeEmpty();
    // 原点に残るルートの骨（Reference など）を入れると中心がキャラクターから外れるので、
    // 枝分かれが始まる骨（ふつうは腰）から先だけで囲む。
    let top = actor.bones.find((x) => x.isBone && !(x.parent && x.parent.isBone));
    while (top) {
      const kids = top.children.filter((c) => c.isBone);
      if (kids.length !== 1) break;
      top = kids[0];
    }
    if (top) top.traverse((o) => { if (o.isBone) _box.expandByPoint(_v.setFromMatrixPosition(o.matrixWorld)); });
    if (!_box.isEmpty()) return _box.getCenter(_orbitPivot);
  }

  const box = currentBox();
  if (box) return box.getCenter(_orbitPivot);

  _orbitPivotFound = false;
  return _orbitPivot.copy(viewer.controls.target);
}
let _orbitPivotFound = true;      // 回転の中心にできるものが見つかったか（false は、何も読み込んでいないとき）

/** 点と線分の距離 */
function distanceToSegment(p, a, b) {
  _segAB.copy(b).sub(a);
  const lenSq = Math.max(_segAB.lengthSq(), 1e-9);
  const t = THREE.MathUtils.clamp(_segAP.copy(p).sub(a).dot(_segAB) / lenSq, 0, 1);
  _closest.copy(a).addScaledVector(_segAB, t);
  return p.distanceTo(_closest);
}

/**
 * ワールド座標に一番近いボーンを探す。
 * 関節の位置ではなく「親→子の線分」との距離で測るので、
 * 前腕の途中をクリックしても前腕のボーンが選ばれる。
 */
function nearestBoneToPoint(p) {
  let best = null;
  let bestActor = null;
  let bestDist = Infinity;

  for (const a of state.actors) {
    if (!a.visible) continue;
    a.root.updateMatrixWorld(true);
    const boneSet = new Set(a.bones);

    for (const b of a.bones) {
      _segB.setFromMatrixPosition(b.matrixWorld);

      // 親がボーンなら「親→子」を親ボーンの実体とみなす
      if (b.parent && boneSet.has(b.parent)) {
        _segA.setFromMatrixPosition(b.parent.matrixWorld);
        const d = distanceToSegment(p, _segA, _segB);
        if (d < bestDist) { bestDist = d; best = b.parent; bestActor = a; }
      }

      const d = p.distanceTo(_segB);
      if (d < bestDist) { bestDist = d; best = b; bestActor = a; }
    }
  }
  return best ? { bone: best, actor: bestActor } : null;
}

/* ビュー操作の割り当て（現在の操作 / Maya / Blender）。同じブラウザなら次も覚えている */
const NAV_HELP = {
  current: '右ドラッグ=回転　中ドラッグ=移動　ホイール=前後',
  maya: 'Alt+左ドラッグ=回転　Alt+中ドラッグ=移動　Alt+右ドラッグ=前後　ホイール=前後',
  blender: '中ドラッグ=回転　Shift+中ドラッグ=移動　Ctrl+中ドラッグ=前後　ホイール=前後',
};
let navScheme = 'current';
let freeNavDist = 1;
const _v2 = new THREE.Vector3();
try {
  const saved = localStorage.getItem('motioncheck3d.navScheme');
  if (saved && NAV_SCHEMES[saved]) navScheme = saved;
} catch { /* 覚えられない環境 */ }
function setNavScheme(name, announce) {
  navScheme = NAV_SCHEMES[name] ? name : 'current';
  ui.navScheme.value = navScheme;
  ui.navSchemeHelp.textContent = NAV_HELP[navScheme];
  try { localStorage.setItem('motioncheck3d.navScheme', navScheme); } catch { /* 覚えられない環境 */ }
  if (announce) gizmoHint(`ビュー操作：${ui.navScheme.selectedOptions[0].textContent}（${NAV_HELP[navScheme]}）`);
}
ui.navScheme.addEventListener('change', () => { setNavScheme(ui.navScheme.value, true); ui.navScheme.blur(); });
setNavScheme(navScheme, false);
// Maya の操作では Alt を押したまま使う。離したときにブラウザのメニューへ移らないようにする
window.addEventListener('keyup', (e) => { if (e.key === 'Alt' && navScheme === 'maya') e.preventDefault(); });

setupViewportInput(ui.canvas, {
  // 付箋の上なら、ビューポート操作ではなく付箋のドラッグにする
  onPointerDownPre: (x, y) => {
    // ペイントモードのあいだは左ドラッグが描画。スクラブも付箋掴みもしない
    if (startPaintStroke(x, y)) return true;

    const hit = annoHitAt(x, y);
    if (hit) { startNoteDrag(hit, x, y); return true; }
    // IK の移動ギズモの矢印の上なら、ギズモに任せる（スクラブしない）
    return !!(gizTarget && ikGizmo.axis);
  },

  // 左クリック（動かさずに離した）: ボーン選択
  onClick: (x, y) => {
    if (dismissedMenu) { dismissedMenu = false; return; }

    // IK のコントローラの目印が先。外れたら、つかんでいたものは放す
    const mark = ikMarkerAt(x, y);
    selectIkControl(mark);
    if (mark) return;
    const camIcon = cameraIconAt(x, y);
    selectCamera(camIcon);
    if (camIcon) return;

    const hit = pickScenePoint(x, y);
    if (!hit) { clearBoneSelection(); return; }

    if (hit.bone) {
      selectBone(hit.bone, hit.actor);
      return;
    }
    if (hit.source === 'mesh') {
      const near = nearestBoneToPoint(hit.point);
      if (near) selectBone(near.bone, near.actor);
      else clearBoneSelection();
      return;
    }
    clearBoneSelection();   // 床や背景をクリックしたら選択解除
  },

  // 左ドラッグ: スクラブ。ビューポートの横幅いっぱいでクリップ 1 周分。
  onScrubStart: () => {
    scrubBaseTime = state.time;
    setPlaying(false);
    ui.canvas.style.cursor = 'ew-resize';
  },
  onScrub: (dx, width) => {
    if (state.duration <= 0) return;
    // 画面の横幅いっぱいで再生範囲の端から端まで動くようにする
    const { start, end } = playRange();
    const span = Math.max((end - start) / state.fps, 1e-6);
    const t = scrubBaseTime + (dx / Math.max(width, 1)) * span;
    seekToFrame(t * state.fps);
  },
  onScrubEnd: () => {
    ui.canvas.style.cursor = '';
  },

  // 回転・パン・前後。どのボタンで何をするかは、ビュー操作の設定（現在 / Maya / Blender）で決まる
  navMode: (e) => (NAV_SCHEMES[navScheme] || NAV_SCHEMES.current)(e),
  onNavStart: (mode, x, y) => {
    if (!viewer.usingFreeCamera) {
      // カメラビュー：カメラそのものを動かす
      resolveCamNavPivot(x, y);
      camNav = camNavStart();
      if (camNav && mode === 'orbit') { viewer.showPivot(_orbitPivot); pivotHideAt = Infinity; }
      return;
    }
    // 回転の中心。パンと前後では、動かす速さの基準（カーソルの下の点までの距離）に使う
    resolveOrbitPivot(x, y);
    viewer.camera.getWorldDirection(_v);
    freeNavDist = Math.max(_v.dot(_v2.copy(_orbitPivot).sub(viewer.camera.position)), viewer.unit * 0.05);
    if (mode === 'orbit') {
      viewer.showPivot(_orbitPivot);
      pivotHideAt = Infinity;      // ボタンを離すまで出しておく
    }
  },
  onNavDrag: (mode, dx, dy, height) => {
    const h = Math.max(height, 1);
    const free = viewer.usingFreeCamera;
    if (!free && !camNav) return;
    if (mode === 'orbit') {
      const a = (2 * Math.PI * dx) / h;
      const b = (2 * Math.PI * dy) / h;
      if (free) viewer.orbitAroundPivot(_orbitPivot, a, b);
      else camNavOrbit(camNav, a, b);
      return;
    }
    const cam = free ? viewer.camera : camNav.entry.camera;
    const dist = free ? freeNavDist : camNav.dist;
    if (mode === 'pan') {
      // つかんだ点がカーソルについてくる速さ
      const perPx = (2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / h;
      if (free) {
        _v.setFromMatrixColumn(cam.matrixWorld, 0).multiplyScalar(-dx * perPx);
        _v.add(_v2.setFromMatrixColumn(cam.matrixWorld, 1).multiplyScalar(dy * perPx));
        viewer.panBy(_v);
      } else camNavMove(camNav, -dx * perPx, dy * perPx, 0);
      return;
    }
    // 前後（ドリー）：右へ・上へドラッグで近づく。画面の高さぶん動かすと、距離が約 1/20 になる
    const k = Math.exp(-3 * (dx - dy) / h);
    const forward = dist * (1 - k);
    const next = Math.max(dist * k, viewer.unit * 0.05);
    if (free) {
      viewer.panBy(cam.getWorldDirection(_v).multiplyScalar(forward));
      freeNavDist = next;
    } else {
      camNavMove(camNav, 0, 0, forward);
      camNav.dist = next;
    }
  },
  onNavEnd: (mode) => {
    if (camNav) { camNavEnd(camNav); camNav = null; }
    // 離してからも少しだけ残して、どこを中心に回ったか見えるようにする
    if (mode === 'orbit') pivotHideAt = performance.now() + 800;
  },

  onContextMenu: showContextMenu,
});

/* ================================================================== *
 * メインループ
 * ================================================================== */
let last = performance.now();
let fpsAccum = 0;
let fpsCount = 0;
let renderFps = 0;

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;

  fpsAccum += dt; fpsCount++;
  if (fpsAccum >= 0.5) { renderFps = fpsCount / fpsAccum; fpsAccum = 0; fpsCount = 0; }

  if (state.playing && state.duration > 0) {
    const { start, end } = playRange();
    const from = start / state.fps;
    const to = Math.min(end / state.fps, playDuration());
    const span = Math.max(to - from, 1e-6);
    state.time += dt * state.speed;
    if (state.time < from) state.time = from;
    if (state.time >= to) {
      if (state.loop) state.time = from + ((state.time - from) % span);
      else { state.time = to; setPlaying(false); }
    }
    applyTime();
    updateTransportUI();
  }

  if (videoLinkTick) videoLinkTick();   // MotionCheck Video とのフレームの連動（下の「MotionCheck Video との連携」）

  updateBoneLock();
  refreshBonePicker();          // カーブエディタの「対象」に主な骨を並べるので、先に
  if (!ui.curvePanel.hidden) refreshCurves();
  if (!ui.ikPanel.hidden) refreshIkPanel();
  updateIkGizmo();
  updatePoseGuides();
  compGuides.sync();

  if (pivotHideAt && now > pivotHideAt) {
    viewer.hidePivot();
    pivotHideAt = 0;
  }

  updateBoneInfo();
  updateHUD();
  updateCameraInfo();
  viewer.render();

  updateMicLevel();

  if (!recording) {
    annotations.syncSize();
    annotations.draw(currentFrame());
  } else if (recording.mode === 'live') {
    // 画面に見えているものをそのまま 1 枚に焼いて録画へ送る。
    // 実カーソルは写らないので、同じ位置に矢印を描き足す。
    annotations.drawComposite(currentFrame());
    if (pointerState.inside) {
      const age = now - pointerState.clickAt;
      const click = pointerState.clickAt > 0 && age < CLICK_FLASH_MS
        ? 1 - age / CLICK_FLASH_MS
        : 0;
      annotations.drawPointer(pointerState.nx, pointerState.ny, click);
    }
  }
}

function updateHUD() {
  const a = activeActor();
  // パネルを畳んでいても状況がわかるよう、選択ボーンと拘束状態もここに出す
  let text = `${Math.round(renderFps)} fps`;
  if (a) text += `　|　${a.name}${a.clipLabel ? `　|　${a.clipLabel}` : ''}`;
  text += `　|　グリッド 1マス = ${formatLength(viewer.gridStep * cmPerUnit())}`;
  if (state.selectedBone) text += `　|　選択: ${state.selectedBone.name}`;
  if (state.boneLock) text += '　|　[ボーン拘束]';
  ui.hud.textContent = text;
}

/* 初期化 */
ui.compareGapOut.value = fmt(parseFloat(ui.compareGap.value));
ui.backdropScaleOut.value = fmt(parseFloat(ui.backdropScale.value), 1);
viewer.setBackdropScale(parseFloat(ui.backdropScale.value));
viewer.setPlaneColor(ui.planeColor.value);
viewer.setBackdropColor(ui.backdropColor.value);
applyCellSizes();
applyRecSize();
applyRange();
warp.reset(1);
redrawWarp();
updateWarpStatus();
// 既定でオンにしているものを実際の表示へ反映する（軌跡はクリップ読み込み時に張られる）
ui.showOriginPlane.dispatchEvent(new Event('change', { bubbles: true }));
renderAnnoKeys();
renderCameraKeys();
applyCameraSelect();
if (!pickRecorderMime()) {
  ui.btnRecord.disabled = true;
  setRecStatus('この環境では録画できません');
} else {
  ui.btnRecord.textContent = recordButtonLabel();
  if (!pickRecorderMime().startsWith('video/mp4')) setRecStatus('MP4 非対応のため WebM で保存します');
}
ui.lightIntensityOut.value = fmt(parseFloat(ui.lightIntensity.value));
ui.ambientIntensityOut.value = fmt(parseFloat(ui.ambientIntensity.value));
ui.lightAzimuthOut.value = ui.lightAzimuth.value;
viewer.key.intensity = parseFloat(ui.lightIntensity.value);
viewer.hemi.intensity = parseFloat(ui.ambientIntensity.value);
viewer.setBackground(ui.bgColor.value);
renderFileList();
renderActorList();
renderClipSelect();
requestAnimationFrame(tick);

/* ------------------------------------------------------------------ *
 * MotionCheck Video との連携
 *   Video の「MotionCheck 3D で開く」から開かれたとき：アドレスが ?from=video&k=<合言葉> で、
 *   開いた元のタブ（window.opener）が同じサイトのときだけ。
 *   ・「準備できた」を知らせると、元のタブが FBX（File）と、クリップのフレームレート・いまのフレームを
 *     送ってくるので、読み込んで、同じフレームレート・同じフレームにする。
 *   ・「現在の画像を送る」：いま見えている絵（録画と同じ重ね方・録画パネルの解像度）を元のタブへ送る。
 *     元のタブが、同じフレームの位置に、参考画としてタイムラインに置く。
 *   ・「範囲の動画を送る」：再生範囲（イン点〜アウト点）を 1 コマずつレンダリングした動画（renderRange）を元のタブへ送る。
 *     元のタブが、はじめのフレームと同じ位置に、クリップとしてタイムラインに置く。
 *       こちら → 元のタブ：{ type: 'mc3d-video', key, id, file, frame（はじめのフレーム。0 から）, frames（枚数）, fps, exact }
 *       元のタブ → こちら：{ type: 'mc3d-video-done', key, id, ok, text }
 *   ・フレームの連動（下の段の「Video 連動」）：止まっているとき（コマ送り・スクラブ・再生を止めた位置）の
 *     フレームを、元のタブのクリップのフレーム（0 から）と、同じ番号に合わせる。
 *       こちら → 元のタブ：{ type: 'mc3d-frame', key, frame }   元のタブ → こちら：同じ形
 *       オン / オフ：{ type: 'mc3d-link', key, on }（どちらの画面で切り替えても、相手に伝える）
 *       読み終えた：{ type: 'mc3d-synced', key, frame }（こちら → 元のタブ。元のタブは、これが届いてからフレームを送る）
 *     再生中・録画中は、送らないし、届いても動かさない（止めると、止めた位置を送る）。
 *     届いたフレームへ動かした結果は、送り返さない（範囲の端で止まったときなどに、たがいに引っぱり合わないように）。
 * ------------------------------------------------------------------ */
let videoLinkTick = null;   // tick() から毎回呼ぶ（Video から開かれたときだけ入る）
function setFps(fps) {
  const n = Math.min(240, Math.max(1, Math.round(fps)));
  const has = [...ui.fpsSelect.options].some((o) => o.value === String(n));
  ui.fpsSelect.value = has ? String(n) : 'custom';
  if (!has) ui.fpsCustom.value = String(n);
  ui.fpsSelect.dispatchEvent(new Event('change', { bubbles: true }));
}
{
  const q = new URLSearchParams(location.search);
  const key = q.get('k');
  const linked = q.get('from') === 'video' && !!key && !!window.opener;
  const waiting = new Map(); // 送った絵の番号 → 返事を受け取る関数
  let got = false, sendSeq = 0;
  let fromName = '';          // MotionCheck Video で開いたクリップの名前（送る動画の名前に使う）
  // フレームの連動。last：最後に送った・合わせたフレーム、pending：届いて、まだ合わせていないフレーム
  const link = { on: true, ready: false, last: null, pending: null };
  const linkChk = document.getElementById('video-link');
  const openerAlive = () => { try { return !!window.opener && !window.opener.closed; } catch { return false; } };
  // remote：MotionCheck Video の側で切り替えた（こちらからは送り返さない）
  function setLink(on, remote) {
    link.on = !!on;
    link.pending = null;
    // オンにした側のフレームに、相手が合わせる
    link.last = remote ? currentFrame() : null;
    linkChk.checked = link.on;
    if (!remote && openerAlive()) {
      try { window.opener.postMessage({ type: 'mc3d-link', key, on: link.on }, location.origin); } catch { /* 元のタブが閉じている */ }
    }
  }
  if (linked) {
    linkChk.addEventListener('change', () => { setLink(linkChk.checked, false); linkChk.blur(); });
    videoLinkTick = () => {
      if (!link.ready) return;
      if (!link.on || state.playing || recording || state.duration <= 0) { link.pending = null; return; }
      if (state.scrubbing) link.pending = null;   // 自分でシークバーを動かしている間は、自分の位置を優先する
      if (link.pending != null) {
        const f = Math.round(link.pending);
        link.pending = null;
        if (f !== currentFrame()) seekToFrame(f);
        link.last = currentFrame();
        return;
      }
      const f = currentFrame();
      if (f === link.last || !openerAlive()) return;
      link.last = f;
      try { window.opener.postMessage({ type: 'mc3d-frame', key, frame: f }, location.origin); } catch { /* 元のタブが閉じている */ }
    };
    window.addEventListener('message', async (e) => {
      const d = e.data;
      if (e.origin !== location.origin || e.source !== window.opener || !d || d.key !== key) return;
      if (d.type === 'mc3d-image-done' || d.type === 'mc3d-video-done') { waiting.get(d.id)?.(d); waiting.delete(d.id); return; }
      // 届いたフレームは、次の描き直しのときに合わせる（続けて届いたら、最後の 1 つだけ）
      if (d.type === 'mc3d-frame') { if (link.on && link.ready && Number.isFinite(d.frame)) link.pending = d.frame; return; }
      if (d.type === 'mc3d-link') { setLink(!!d.on, true); return; }
      if (got || d.type !== 'mc3d-open' || !Array.isArray(d.files)) return;
      got = true;
      fromName = typeof d.from === 'string' ? d.from : '';
      const files = d.files.filter((f) => f instanceof File);
      await handleFiles(files);
      // クリップのフレームレートと、Video でいま映っているフレーム（0 から）に合わせる
      let synced = '';
      if (Number.isFinite(d.fps) && d.fps > 0) { setFps(d.fps); synced += ` / ${state.fps}fps`; }
      if (Number.isFinite(d.frame) && state.duration > 0) { seekToFrame(d.frame); synced += ` / フレーム ${currentFrame()}（Video の ${Math.round(d.frame) + 1} フレーム目）`; }
      // フレームの連動を始める（オン / オフは、Video の側で覚えているほうに合わせる）
      link.on = d.link !== false;
      link.last = currentFrame();
      link.pending = null;
      link.ready = true;
      linkChk.checked = link.on;
      document.getElementById('video-link-row').hidden = false;
      // 読み終えて、このフレームで待っていることを知らせる（元のタブは、ここからフレームを送り始める）
      try { window.opener.postMessage({ type: 'mc3d-synced', key, frame: link.last }, location.origin); } catch { /* 元のタブが閉じている */ }
      synced += ` / フレームの連動 ${link.on ? 'オン' : 'オフ'}（下の段の「Video 連動」）`;
      const before = ui.matchReport.innerHTML;
      setReport(ui.matchReport, `<span class="ok">MotionCheck Video から:</span> ${esc(String(d.from || ''))} と同じ名前の FBX ${files.length} 件${esc(synced)}\n${files.map((f) => esc(f.name)).join('\n')}${before ? `\n\n${before}` : ''}`);
    });
    try { window.opener.postMessage({ type: 'mc3d-ready', key }, location.origin); } catch { /* 元のタブが閉じている */ }
  }

  ui.btnSendImage.addEventListener('click', async () => {
    if (!linked || !openerAlive()) {
      setRecStatus('MotionCheck Video の「MotionCheck 3D で開く」から開いたときに使えます（元のタブを閉じたときは、もう一度そこから開いてください）');
      return;
    }
    if (recording) { setRecStatus('録画中は送れません'); return; }
    const { w, h } = outputSize();
    const frame = currentFrame();
    setPlaying(false);
    hideContextMenu();
    ui.btnSendImage.disabled = true;
    let blob = null;
    try {
      // 録画と同じ手順で、出力の大きさの絵を 1 枚作る
      viewer.beginCapture(w, h);
      annotations.syncSize();
      viewer.render();
      annotations.drawComposite(frame);
      blob = await new Promise((res) => ui.annoCanvas.toBlob(res, 'image/png'));
    } catch (err) {
      console.error(err);
    } finally {
      viewer.endCapture();
      annotations.syncSize();
    }
    if (!blob) { ui.btnSendImage.disabled = false; setRecStatus('絵を作れませんでした'); return; }
    const id = ++sendSeq;
    const name = `${baseFileName()}_3d_f${String(frame).padStart(4, '0')}.png`;
    setRecStatus('MotionCheck Video に送っています…');
    const reply = new Promise((res) => {
      waiting.set(id, res);
      setTimeout(() => { if (waiting.delete(id)) res(null); }, 15000);
    });
    try {
      window.opener.postMessage({ type: 'mc3d-image', key, id, file: new File([blob], name, { type: 'image/png' }), frame, fps: state.fps }, location.origin);
    } catch (err) {
      console.error(err);
      waiting.get(id)?.(null);
      waiting.delete(id);
    }
    const r = await reply;
    ui.btnSendImage.disabled = false;
    setRecStatus(!r ? 'MotionCheck Video から返事がありません（元のタブを閉じた・読み込み直したときは、もう一度「MotionCheck 3D で開く」から開いてください）'
      : r.ok ? `送りました ${w}x${h}：MotionCheck Video の${r.text}` : `置けませんでした：${r.text}`);
  });

  // 再生範囲（イン点〜アウト点）をレンダリングして、動画として送る
  ui.btnSendRange.addEventListener('click', async () => {
    if (!linked || !openerAlive()) {
      setRecStatus('MotionCheck Video の「MotionCheck 3D で開く」から開いたときに使えます（元のタブを閉じたときは、もう一度そこから開いてください）');
      return;
    }
    if (recording) { setRecStatus('録画中は送れません'); return; }
    ui.btnSendRange.disabled = true;
    ui.btnSendImage.disabled = true;
    let made = null;
    try {
      made = await renderRange();
    } catch (err) {
      console.error(err);
      setRecStatus(`レンダリングできませんでした: ${err.message}`);
    }
    if (!made) { ui.btnSendRange.disabled = false; ui.btnSendImage.disabled = false; return; }
    const id = ++sendSeq;
    const pad = (n) => String(n).padStart(4, '0');
    const ext = made.mime.startsWith('video/mp4') ? 'mp4' : 'webm';
    // 名前は、MotionCheck Video のクリップの名前（拡張子と、後ろの _preview を外したもの）から付ける
    const stem = fromName.replace(/\.[^.\\/]+$/, '').replace(/_preview$/i, '') || baseFileName();
    const name = `${stem}_3d_f${pad(made.start)}-${pad(made.end)}.${ext}`;
    const size = `${(made.blob.size / 1048576).toFixed(1)} MB`;
    setRecStatus(`MotionCheck Video に送っています…（${made.frames} フレーム / ${size}）`);
    const reply = new Promise((res) => {
      waiting.set(id, res);
      setTimeout(() => { if (waiting.delete(id)) res(null); }, 60000);
    });
    try {
      if (!openerAlive()) throw new Error('元のタブが閉じています');
      window.opener.postMessage({
        type: 'mc3d-video', key, id, file: new File([made.blob], name, { type: made.mime }),
        frame: made.start, frames: made.frames, fps: state.fps, exact: made.exact,
      }, location.origin);
    } catch (err) {
      console.error(err);
      waiting.get(id)?.(null);
      waiting.delete(id);
    }
    const r = await reply;
    ui.btnSendRange.disabled = false;
    ui.btnSendImage.disabled = false;
    const what = `フレーム ${made.start}〜${made.end}（${made.frames} フレーム）${made.w}x${made.h} / ${size}`;
    const warn = made.exact ? '' : `（このブラウザでは 1 コマずつのレンダリングができないため、録画で作りました${made.late ? `。描画が間に合わないコマが ${made.late} 枚` : ''}）`;
    setRecStatus(!r ? 'MotionCheck Video から返事がありません（元のタブを閉じた・読み込み直したときは、もう一度「MotionCheck 3D で開く」から開いてください。MotionCheck Video が古い版のときは、読み込み直してください）'
      : r.ok ? `送りました ${what}：MotionCheck Video の${r.text}${warn}` : `置けませんでした：${r.text}`);
  });
}

// デバッグ用
window.__mcIkAxis = () => ikGizmo.axis;
window.__mcCams = () => fbxCameras;
window.__mcGizmo = () => (gizTarget ? { kind: gizTarget.kind, name: gizTarget.node.name, mode: ikGizmo.mode } : null);
window.__mcIkPicked = () => (ikPick ? ikPick.key : null);
window.__mcCurveNode = () => (curveView.set && curveView.set.node ? curveView.set.node.name : null);
window.__mc = { state, viewer, THREE, annotations, warp, sourceTime, playDuration, rebuildAllDynamics, setDynamicsEnabled, paint, setPaintMode, renderPaintLayers, handleFiles, refreshAll, pickScenePoint, nearestBoneToPoint, setBoneLock, updateBoneLock, collectCameras, renderCameraSelect, applyClipToActor };
