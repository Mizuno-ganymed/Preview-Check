/**
 * 髪や衣服のボーンに簡易的な揺れを付ける（スプリングボーン）。
 *
 * 考え方は VRM の SpringBone と同じ。各ボーンの「先端」の位置を
 * 慣性つきで追いかけ、アニメーションが示す向きへ引き戻しつつ、
 * 重力と体への当たりを足して、ボーンをその先端へ向け直す。
 *
 * ■ アニメーションの上に重ねる
 *   引き戻す先は「そのフレームのアニメーションの向き」。揺れものに
 *   キーが入っていてもいなくても、動きに遅れてついてくる揺れになる。
 *
 * ■ 事前に焼く（ベイク）
 *   その場で物理を回すと、スクラブや MP4 のコマ送りで結果が変わる。
 *   確認用のビューワーでは同じフレームが同じ形でないと困るので、
 *   クリップ全体を一度シミュレーションして、フレームごとの回転を
 *   覚えておく。再生・スクラブ・書き出しはそれを読むだけ。
 *
 * ■ アニメーションの向きはトラックから直接読む
 *   three.js の PropertyMixer は「自分が前回書いた値と違うとき」しか
 *   ボーンへ書き込まない。キーが一定のボーン（揺れものによくある）は
 *   最初の 1 回しか書かれないので、揺れの結果を上書きしてくれないうえ、
 *   ボーンの値を読んでもアニメーションの向きにならない。
 *   そこで関節ごとに回転のトラックを補間して、元の向きを自分で求める。
 *
 * ■ FBXLoader のボーン複製
 *   1 本のボーンを複数のスキンメッシュが使っていると、FBXLoader は
 *   メッシュの数だけボーンを複製し、同じ名前のボーンを入れ子にする。
 *   アニメーションが動かすのは一番外側のコピーで、子のボーンもそこに
 *   ぶら下がる。ここでは名前ごとに一番外側のコピーだけを扱う。
 */
import * as THREE from 'three';

/** 揺らすボーンの名前（部分一致・大文字小文字を無視）*/
export const DEFAULT_PATTERN =
  'hair|skirt|cloth|cape|coat|ribbon|scarf|mantle|sleeve|tail|breast|bust|bang|pony|twin|' +
  'spring|jiggle|sec_|phys|髪|スカート|袖|リボン|マント|胸|尻尾|しっぽ|揺れ';

export const DEFAULT_PARAMS = {
  stiffness: 1.0,     // アニメーションの形へ戻る速さ（上げると遅れが小さい）
  drag: 0.4,          // 減衰（1 で跳ね返りが無くなり、遅れてついてくるだけになる）
  gravity: 0.5,       // 下向きの力
  colliderScale: 1.0, // 体の当たりの太さ（0 で当たり無し）
};

const STEP = 1 / 60;        // 内部の刻み。VRM の係数に合わせて 60Hz
const WARMUP_STEPS = 60;    // 先頭で 1 秒ぶん落ち着かせてから記録する
const HUMAN_HEIGHT = 1.6;   // 係数を人の大きさ基準にそろえるための身長

/* 一時オブジェクト（毎ステップ new しない）。役割ごとに分けて取り違えを防ぐ */
const _parentPos = new THREE.Vector3();
const _parentQuat = new THREE.Quaternion();
const _parentScale = new THREE.Vector3();
const _boneMatrix = new THREE.Matrix4();
const _origin = new THREE.Vector3();
const _target = new THREE.Vector3();
const _next = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _to = new THREE.Vector3();
const _closest = new THREE.Vector3();
const _gravity = new THREE.Vector3(0, -1, 0);
const _baseWorld = new THREE.Quaternion();
const _delta = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _up = new THREE.Vector3();

/* ------------------------------------------------------------------ *
 * ボーンの整理
 * ------------------------------------------------------------------ */

/** 同じ名前の入れ子コピーを除いた「本体」のボーンか */
function isLogical(b) {
  return b.isBone && !(b.parent && b.parent.isBone && b.parent.name === b.name);
}

/** 本体ボーンの子（入れ子コピーは除く） */
function logicalChildren(b) {
  return b.children.filter((c) => c.isBone && c.name !== b.name);
}

/**
 * 揺らすチェーンを探す。
 * 名前が一致して、親は一致しないボーンをチェーンの根とし、
 * その下の一致するボーンを親から順に並べる。
 */
export function detectChains(actor, pattern = DEFAULT_PATTERN) {
  let re;
  try {
    re = new RegExp(pattern, 'i');
  } catch {
    return [];
  }
  const bones = actor.bones.filter(isLogical);
  const hit = (b) => re.test(b.name);

  const chains = [];
  for (const b of bones) {
    if (!hit(b)) continue;
    if (b.parent && b.parent.isBone && hit(b.parent)) continue;   // 根ではない
    const order = [];
    const queue = [b];
    while (queue.length) {
      const cur = queue.shift();
      order.push(cur);
      for (const c of logicalChildren(cur)) if (hit(c)) queue.push(c);
    }
    chains.push({ root: b, bones: order });
  }
  return chains;
}

/**
 * 体の当たり（カプセル / 球）を名前から作る。
 * 太さはモデルの高さに対する比で決める（スケールに依存しない）。
 */
function detectColliders(actor, dynRe, height) {
  const bones = actor.bones.filter(isLogical);
  const skip = /twist|share|finger|thumb|index|mid|ring|pinky|toe|eye|jaw|teeth|tongue|nub|end$/i;
  const rules = [
    { re: /head/i, kind: 'head', r: 0.07 },
    { re: /hip|pelvis/i, kind: 'sphere', r: 0.10 },
    { re: /spine|chest|waist/i, kind: 'capsule', r: 0.09 },
    { re: /thigh|upleg/i, kind: 'capsule', r: 0.055 },
    { re: /calf|shin|(^|[^p])leg/i, kind: 'capsule', r: 0.04 },
    { re: /fore.?arm|lower.?arm/i, kind: 'capsule', r: 0.028 },
    { re: /upper.?arm|arm$/i, kind: 'capsule', r: 0.032 },
  ];

  const out = [];
  for (const b of bones) {
    if (dynRe && dynRe.test(b.name)) continue;
    if (skip.test(b.name)) continue;
    const rule = rules.find((x) => x.re.test(b.name));
    if (!rule) continue;

    // 手足・胴は「続きの骨」へ向けたカプセル。付属の骨は除いて選ぶ。
    const next = logicalChildren(b).filter((c) => !skip.test(c.name) && !(dynRe && dynRe.test(c.name)));
    out.push({
      bone: b,
      kind: rule.kind === 'capsule' && next.length ? 'capsule' : rule.kind === 'head' ? 'head' : 'sphere',
      to: next.length ? next[0] : null,
      parent: b.parent && b.parent.isBone ? b.parent : null,
      radius: rule.r * height,
      a: new THREE.Vector3(),
      b: new THREE.Vector3(),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 本体
 * ------------------------------------------------------------------ */
export class SpringBones {
  constructor(actor, { pattern = DEFAULT_PATTERN, params = {} } = {}) {
    this.actor = actor;
    this.pattern = pattern;
    this.params = { ...DEFAULT_PARAMS, ...params };
    this.enabled = true;
    this.baked = null;          // { fps, frames, quats: Float32Array }
    this.joints = [];
    this.colliders = [];
    this.chains = [];
    this.height = 1;
    this.prepare();
  }

  /** チェーン・関節・当たりを作り直す */
  prepare() {
    const actor = this.actor;
    this.baked = null;
    this.chains = detectChains(actor, this.pattern);

    const box = actor.boundingBox(new THREE.Box3());
    const size = box.getSize(new THREE.Vector3());
    this.height = Math.max(size.y, 1e-6);

    let dynRe = null;
    try { dynRe = new RegExp(this.pattern, 'i'); } catch { /* 無効な式 */ }
    this.colliders = detectColliders(actor, dynRe, this.height);

    // 各ボーンの「休めの形」（回転のキーが無いボーンはこれを元の向きにする）
    const rest = new Map();
    for (const r of actor.restPose) if (isLogical(r.bone)) rest.set(r.bone, r.q);

    // 回転のトラック（ボーン名 → トラック）
    const tracks = new Map();
    const clip = actor.action ? actor.action.getClip() : null;
    if (clip) {
      for (const tr of clip.tracks) {
        const dot = tr.name.lastIndexOf('.');
        if (tr.name.slice(dot + 1) === 'quaternion') tracks.set(tr.name.slice(0, dot), tr);
      }
    }

    this.joints = [];
    for (const chain of this.chains) {
      for (const bone of chain.bones) {
        const kids = logicalChildren(bone).filter((c) => chain.bones.includes(c));
        // 枝分かれしているボーンは向きが決まらないので動かさない（子は別に揺れる）
        if (kids.length > 1) continue;

        const child = kids[0] || null;
        let axis;
        if (child) {
          axis = child.position.clone();
        } else {
          // 先端のボーンは、親から伸びてきた向きへ同じ長さだけ伸ばした点を先端にする
          const restQ = rest.get(bone) || bone.quaternion;
          axis = bone.position.clone().applyQuaternion(restQ.clone().invert());
          if (axis.lengthSq() < 1e-12) axis.set(0, 1, 0).multiplyScalar(0.05 * this.height);
        }
        if (axis.lengthSq() < 1e-12) continue;

        this.joints.push({
          bone,
          parent: bone.parent,
          restQ: (rest.get(bone) || bone.quaternion).clone(),
          interp: tracks.has(bone.name) ? tracks.get(bone.name).createInterpolant() : null,
          axisDir: axis.clone().normalize(),
          axisLen: axis.length(),
          length: 0,
          base: new THREE.Quaternion(),
          cur: new THREE.Vector3(),
          prev: new THREE.Vector3(),
          radius: 0.01 * this.height,
          // 休めの形で既に当たりの内側にある組み合わせは、その距離までしか押し戻さない
          // （無視すると体を突き抜け、そのまま使うと最初のフレームで弾かれる）
          limit: new Map(),
        });
      }
    }
  }

  get jointCount() { return this.joints.length; }

  /* --- 1 フレームぶんの下ごしらえ --- */

  /** 時刻 t のアニメーションの向きを関節ごとに求める（ボーンの値は当てにしない） */
  captureBase(t) {
    for (const j of this.joints) {
      if (j.interp) {
        const v = j.interp.evaluate(t);
        j.base.set(v[0], v[1], v[2], v[3]);
      } else {
        j.base.copy(j.restQ);
      }
    }
  }

  /** 当たりの位置をこのフレームの姿勢から求める */
  updateColliders() {
    const up = _up;
    for (const c of this.colliders) {
      c.a.setFromMatrixPosition(c.bone.matrixWorld);
      if (c.kind === 'capsule') {
        c.b.setFromMatrixPosition(c.to.matrixWorld);
      } else if (c.kind === 'head' && c.parent) {
        // 頭は首から頭への向きに少し持ち上げた球
        up.setFromMatrixPosition(c.parent.matrixWorld);
        up.subVectors(c.a, up).normalize();
        c.a.addScaledVector(up, 0.06 * this.height);
        c.b.copy(c.a);
      } else {
        c.b.copy(c.a);
      }
    }
  }

  /* --- 1 ステップ --- */

  /**
   * 関節を親から順に解く。回転を当てたらその場でワールド行列を更新し、
   * 子の関節が新しい親の向きを使えるようにする。
   * @param {number} dt
   * @param {boolean} initTails true なら先端をアニメーションの位置に置くだけ（動かさない）
   */
  step(dt, initTails = false) {
    const P = this.params;
    const S = this.height / HUMAN_HEIGHT;      // 係数を人の大きさ基準にそろえる
    const cs = P.colliderScale;

    for (const j of this.joints) {
      const parent = j.parent;

      // 親のワールド回転と、このボーンのワールド位置
      parent.matrixWorld.decompose(_parentPos, _parentQuat, _parentScale);
      _boneMatrix.compose(j.bone.position, j.base, j.bone.scale).premultiply(parent.matrixWorld);
      _origin.setFromMatrixPosition(_boneMatrix);

      // アニメーションが示す先端の向き（ワールド）
      _baseWorld.multiplyQuaternions(_parentQuat, j.base);
      _target.copy(j.axisDir).applyQuaternion(_baseWorld);

      if (initTails) {
        j.length = j.axisLen * _parentScale.x * j.bone.scale.x;
        j.cur.copy(_origin).addScaledVector(_target, j.length);
        j.prev.copy(j.cur);
        // 休めの形で既に当たりの内側にあるなら、その距離を上限の半径にする
        j.limit.clear();
        for (let i = 0; i < this.colliders.length; i++) {
          const c = this.colliders[i];
          const R = c.radius * cs + j.radius;
          const d = closestOnSegment(c.a, c.b, j.cur, _closest).distanceTo(j.cur);
          if (d < R) j.limit.set(i, d);
        }
        continue;
      }

      // Verlet: 慣性 + アニメーションの向きへの引き戻し + 重力
      _vel.subVectors(j.cur, j.prev).multiplyScalar(1 - P.drag);
      _next.copy(j.cur).add(_vel)
        .addScaledVector(_target, P.stiffness * dt * S)
        .addScaledVector(_gravity, P.gravity * dt * S);

      // 長さを保つ
      _next.sub(_origin).normalize().multiplyScalar(j.length).add(_origin);

      // 体への食い込みを押し戻す。胴のカプセルどうしは重なっているので、
      // 片方から押し出した先がもう片方の中、ということがある。2 回まわす。
      if (cs > 0) {
        for (let pass = 0; pass < 2; pass++)
        for (let i = 0; i < this.colliders.length; i++) {
          const c = this.colliders[i];
          const R = j.limit.has(i) ? j.limit.get(i) : c.radius * cs + j.radius;
          if (R <= 0) continue;
          closestOnSegment(c.a, c.b, _next, _closest);
          const d2 = _next.distanceToSquared(_closest);
          if (d2 < R * R && d2 > 1e-12) {
            _next.sub(_closest).multiplyScalar(R / Math.sqrt(d2)).add(_closest);
            _next.sub(_origin).normalize().multiplyScalar(j.length).add(_origin);
          }
        }
      }

      j.prev.copy(j.cur);
      j.cur.copy(_next);

      // アニメーションの向き → シミュレーションの向き へ回す
      _to.subVectors(j.cur, _origin).normalize();
      _delta.setFromUnitVectors(_target, _to).multiply(_baseWorld);   // 新しいワールド回転
      j.bone.quaternion.copy(_parentQuat).invert().multiply(_delta);   // ローカルへ

      // この関節のワールド行列を更新（子の関節が使う）
      j.bone.matrixWorld.compose(j.bone.position, j.bone.quaternion, j.bone.scale).premultiply(parent.matrixWorld);
    }
  }

  /* --- ベイク --- */

  /**
   * クリップ全体をシミュレーションして、フレームごとのローカル回転を覚える。
   * @param {number} fps
   * @returns {{frames:number, ms:number}}
   */
  /**
   * @param {number} fps
   * @param {{frames?: number, toSource?: (t:number)=>number}} [opts]
   *   タイムワープを掛けているときは、再生のフレーム数と
   *   「再生時刻 → 元の時刻」の写像を渡す。揺れは再生の速さで揺れてほしいので、
   *   計算は再生時刻の刻みで進める。
   */
  bake(fps, opts = {}) {
    const actor = this.actor;
    const t0 = performance.now();
    const toSource = opts.toSource || ((t) => t);
    const frames = Math.max(1, opts.frames || Math.round(actor.duration * fps));
    const dur = frames / fps;
    const J = this.joints.length;
    const quats = new Float32Array((frames + 1) * J * 4);
    if (!J || !actor.action) {
      this.baked = { fps, frames, quats };
      return { frames, ms: 0 };
    }

    const sub = Math.max(1, Math.round(1 / (fps * STEP)));   // 30fps なら 2 刻み
    const dt = 1 / (fps * sub);

    const poseAt = (t) => {
      const src = toSource(Math.min(Math.max(t, 0), dur));
      actor.setTimeRaw(src);
      actor.root.updateMatrixWorld(true);
      this.captureBase(src);
      this.updateColliders();
    };

    const record = (f) => {
      const o = f * J * 4;
      for (let k = 0; k < J; k++) {
        const q = this.joints[k].bone.quaternion;
        quats[o + k * 4] = q.x;
        quats[o + k * 4 + 1] = q.y;
        quats[o + k * 4 + 2] = q.z;
        quats[o + k * 4 + 3] = q.w;
      }
    };

    // 関節には、前回のベイクや表示で付けた回転が残っている（ミキサーは値の変わらない
    // キーを書き直さない）。そのまま始めると、子の関節の出発点が毎回ちがってしまうので、
    // まずアニメーションの向きへ戻す。同じ設定なら、何度焼いても同じ結果になる。
    this.captureBase(toSource(0));
    for (const j of this.joints) j.bone.quaternion.copy(j.base);

    // 先頭の姿勢で先端を置き、1 秒ぶん落ち着かせてから記録を始める
    poseAt(0);
    this.step(0, true);
    for (let i = 0; i < WARMUP_STEPS; i++) this.step(STEP);
    record(0);

    // 以降はフレームの間を刻んで進める（アニメーションもその時刻の姿勢を使う）
    for (let f = 1; f <= frames; f++) {
      for (let s = 1; s <= sub; s++) {
        poseAt(Math.min((f - 1 + s / sub) / fps, dur));
        this.step(dt);
      }
      record(f);
    }

    this.baked = { fps, frames, quats };
    return { frames, ms: performance.now() - t0 };
  }

  /**
   * ベイク済みの回転を今の姿勢に重ねる。ミキサーが姿勢を決めた直後に呼ぶ。
   * フレームの間は球面補間するので、スロー再生でも滑らか。
   */
  apply(playTime, srcTime = playTime) {
    const B = this.baked;
    if (!this.joints.length) return;
    if (!this.enabled || !B) {
      // ミキサーは一定のキーを書き直さないので、揺れを切ったらこちらで元へ戻す
      this.captureBase(srcTime);
      for (const j of this.joints) j.bone.quaternion.copy(j.base);
      return;
    }
    const J = this.joints.length;
    const x = Math.min(Math.max(playTime * B.fps, 0), B.frames);
    const f0 = Math.floor(x);
    const f1 = Math.min(f0 + 1, B.frames);
    const w = x - f0;
    const Q = B.quats;
    for (let k = 0; k < J; k++) {
      const a = f0 * J * 4 + k * 4;
      const b = f1 * J * 4 + k * 4;
      _qa.set(Q[a], Q[a + 1], Q[a + 2], Q[a + 3]);
      _qb.set(Q[b], Q[b + 1], Q[b + 2], Q[b + 3]);
      this.joints[k].bone.quaternion.slerpQuaternions(_qa, _qb, w);
    }
  }
}

/** 線分 ab 上で p に一番近い点 */
function closestOnSegment(a, b, p, out) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  if (len2 < 1e-12) return out.copy(a);
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2;
  t = Math.min(Math.max(t, 0), 1);
  return out.set(a.x + abx * t, a.y + aby * t, a.z + abz * t);
}
