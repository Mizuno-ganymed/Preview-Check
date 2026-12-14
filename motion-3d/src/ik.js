/**
 * 腕と足の IK（2 本骨）。
 *
 * やること：
 *   1. 手足の骨を名前から見つける（先端＝手 / 足首。その親が前腕 / すね、さらに親が上腕 / もも）
 *   2. ベイク：今の骨の動きから、フレームごとに IK コントローラの動きを作ってクリップに足す
 *        コントローラ（IK_hand_L など）… 先端の位置と向き
 *        ポール（IK_hand_L_pole など）  … ひじ / ひざの向く先
 *      どちらも、モデルのいちばん上のノードの下に置く Object3D。ふつうのノードとして
 *      アニメーションが当たるので、カーブエディタやレイヤでそのまま編集できる。
 *   3. 解く：毎フレーム、骨のアニメーションが当たったあとで、コントローラとポールの位置から
 *      上腕（もも）と前腕（すね）の向きを決め直し、先端の向きをコントローラに合わせる。
 *
 * 解き方は「いまの姿勢を、必要な分だけ回す」方式。コントローラを動かしていなければ回す量が
 * 0 なので、ベイク直後は元の動きと同じ姿勢になる（骨のねじりも元のまま残る）。
 */
import * as THREE from 'three';

export const LIMBS = [
  { key: 'armL', kind: 'arm', side: 'L', label: '左腕', ctrlLabel: '左手', poleLabel: '左ひじの向き', handle: 'IK_hand_L' },
  { key: 'armR', kind: 'arm', side: 'R', label: '右腕', ctrlLabel: '右手', poleLabel: '右ひじの向き', handle: 'IK_hand_R' },
  { key: 'legL', kind: 'leg', side: 'L', label: '左足', ctrlLabel: '左足首', poleLabel: '左ひざの向き', handle: 'IK_foot_L' },
  { key: 'legR', kind: 'leg', side: 'R', label: '右足', ctrlLabel: '右足首', poleLabel: '右ひざの向き', handle: 'IK_foot_R' },
];

const END_PATTERN = {
  arm: { hit: /hand|wrist|手首|手/i, skip: /finger|thumb|index|middle|ring|pinky|little|指|twist|roll|share|weapon|prop/i },
  leg: { hit: /foot|ankle|足首|足/i, skip: /toe|ball|指|つま先|twist|roll|share/i },
};
const HELPER_BONE = /twist|roll|share/i;      // ねじり用の補助骨。鎖をたどるときは飛ばす

/** 骨の名前から左右を読む。分からなければ null */
export function sideOf(name) {
  if (/left|左/i.test(name)) return 'L';
  if (/right|右/i.test(name)) return 'R';
  // _L / L_ / .L のように、区切りで分かれた 1 文字
  if (/(^|[^a-zA-Z])[lL]([^a-zA-Z]|$)/.test(name)) return 'L';
  if (/(^|[^a-zA-Z])[rR]([^a-zA-Z]|$)/.test(name)) return 'R';
  // LHand / handL のように、大文字 1 文字が付いている
  if (/^[lL](?=[A-Z])/.test(name) || /[a-z0-9]L$/.test(name)) return 'L';
  if (/^[rR](?=[A-Z])/.test(name) || /[a-z0-9]R$/.test(name)) return 'R';
  return null;
}

function depthOf(node) {
  let d = 0;
  for (let p = node.parent; p; p = p.parent) d++;
  return d;
}

/** 名前の違う、いちばん近い親（補助骨と、同じ名前の入れ子は飛ばす） */
function parentBone(node, root) {
  for (let p = node.parent; p && p !== root; p = p.parent) {
    if (p.name && p.name !== node.name && !HELPER_BONE.test(p.name)) return p;
  }
  return null;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _t = new THREE.Vector3();
const _p = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qw = new THREE.Quaternion();
const _qp = new THREE.Quaternion();
const _m = new THREE.Matrix4();

/** bone を、ワールドで q だけ回す（ローカルの向きを書き換える） */
function rotateWorld(bone, q) {
  bone.getWorldQuaternion(_qw);
  bone.parent.getWorldQuaternion(_qp);
  bone.quaternion.copy(_qp.invert()).multiply(q).multiply(_qw);
  bone.updateWorldMatrix(false, true);
}

/** ひじ / ひざの「曲がっている側」の向き（a→c の線に垂直）。まっすぐなら null */
function bendDirection(a, b, c, out) {
  _v1.subVectors(c, a);
  const len = _v1.length();
  if (len < 1e-9) return null;
  _v1.multiplyScalar(1 / len);
  out.subVectors(b, a);
  out.addScaledVector(_v1, -out.dot(_v1));
  const h = out.length();
  if (h < len * 1e-4) return null;
  return out.multiplyScalar(1 / h);
}

export class ActorIK {
  constructor(actor) {
    this.actor = actor;
    this.enabled = true;
    this.clip = null;             // ベイクした先のクリップ（これが当たっているあいだだけ解く）
    this.baking = false;
    this.chains = {};             // key -> { end, lower, upper }（骨のノード）
    this.rigs = {};               // key -> { handle, pole, state }（ベイク後）
    this.off = new Set();         // IK を付けない手足の key
    this.detect();
  }

  /** 手足の骨を名前から探して、見つかったものを chains に入れる */
  detect() {
    const root = this.actor.root;
    for (const limb of LIMBS) {
      const pat = END_PATTERN[limb.kind];
      let best = null;
      let bestDepth = Infinity;
      root.traverse((o) => {
        if (!o.isBone || !o.name || o.userData.mcIk) return;
        if (!pat.hit.test(o.name) || pat.skip.test(o.name) || sideOf(o.name) !== limb.side) return;
        const d = depthOf(o);
        if (d < bestDepth) { best = o; bestDepth = d; }
      });
      if (best) this.setEnd(limb.key, best);
      else delete this.chains[limb.key];
    }
  }

  /** 先端の骨を決めて、その親 2 つを鎖にする。鎖が作れなければ false */
  setEnd(key, endBone) {
    const root = this.actor.root;
    // 同じ名前のノードが入れ子になっているモデルでは、アニメーションが当たるのは最初の 1 つ
    const first = (node) => root.getObjectByName(node.name) || node;
    const end = first(endBone);
    const lowerRaw = parentBone(end, root);
    const upperRaw = lowerRaw ? parentBone(lowerRaw, root) : null;
    if (!lowerRaw || !upperRaw) return false;
    this.chains[key] = { end, lower: first(lowerRaw), upper: first(upperRaw) };
    return true;
  }

  /** 保存用：どの手足を、どの骨を先端にして組んだか */
  describe() {
    const out = {};
    for (const limb of LIMBS) if (this.rigs[limb.key]) out[limb.key] = this.chains[limb.key].end.name;
    return out;
  }

  /** describe() の内容どおりに鎖を組む。1 つも組めなければ false */
  adopt(desc) {
    let n = 0;
    this.off = new Set(LIMBS.map((l) => l.key));
    for (const limb of LIMBS) {
      const node = typeof desc[limb.key] === 'string' ? this.actor.root.getObjectByName(desc[limb.key]) : null;
      if (node && this.setEnd(limb.key, node)) { this.off.delete(limb.key); n++; }
    }
    return n > 0;
  }

  get ready() {
    return Object.keys(this.rigs).length > 0;
  }

  /** いま IK で骨を動かしているか */
  get active() {
    const clip = this.actor.action ? this.actor.action.getClip() : null;
    return this.enabled && !this.baking && this.ready && clip === this.clip;
  }

  /** コントローラとポールのノード（カーブエディタの「対象」に並べる用） */
  controls() {
    const out = [];
    for (const limb of LIMBS) {
      const rig = this.rigs[limb.key];
      if (!rig) continue;
      out.push({ key: limb.key, label: `IK: ${limb.ctrlLabel}`, node: rig.handle });
      out.push({ key: `${limb.key}-pole`, label: `IK: ${limb.poleLabel}`, node: rig.pole });
    }
    return out;
  }

  /**
   * いまの骨の動きを、IK コントローラへベイクする。
   * @param clip   いま当たっているクリップ（ここにコントローラのトラックを足す）
   * @param times  記録する時刻（秒）の配列
   * @param pose   (t) => void。モデルを時刻 t の姿勢にする（IK なしの、骨の動きそのまま）
   * @returns ベイクした手足の数
   */
  bake(clip, times, pose) {
    const root = this.actor.root;
    this.remove(this.clip);
    const keys = LIMBS.filter((l) => this.chains[l.key] && !this.off.has(l.key));
    if (!keys.length || !times.length) return 0;

    const n = times.length;
    const data = {};
    for (const limb of keys) {
      const handle = new THREE.Object3D();
      handle.name = limb.handle;
      handle.userData.mcIk = true;
      const pole = new THREE.Object3D();
      pole.name = `${limb.handle}_pole`;
      pole.userData.mcIk = true;
      root.add(handle, pole);
      this.rigs[limb.key] = { handle, pole, state: null, solved: false };
      data[limb.key] = {
        pos: new Float32Array(n * 3), rot: new Float32Array(n * 4), pole: new Float32Array(n * 3),
        lastBend: null, lastQ: null,
      };
    }

    this.baking = true;
    try {
      for (let i = 0; i < n; i++) {
        pose(times[i]);
        root.updateMatrixWorld(true);
        _m.copy(root.matrixWorld).invert();
        root.getWorldQuaternion(_qp).invert();
        for (const limb of keys) {
          const { upper, lower, end } = this.chains[limb.key];
          const d = data[limb.key];
          _a.setFromMatrixPosition(upper.matrixWorld);
          _b.setFromMatrixPosition(lower.matrixWorld);
          _c.setFromMatrixPosition(end.matrixWorld);
          const reach = _a.distanceTo(_b) + _b.distanceTo(_c);

          // ポールは、ひじ / ひざから曲がっている向きへ、手足の半分の長さだけ先に置く。
          // まっすぐで向きが決まらないフレームは、前のフレームの向きを引き継ぐ
          let bend = bendDirection(_a, _b, _c, _perp);
          if (bend) d.lastBend = (d.lastBend || new THREE.Vector3()).copy(bend);
          else bend = d.lastBend;
          if (!bend) {
            // 最初からまっすぐ：前腕 / すねの骨の、長さ方向でない軸を仮の向きにする
            _v2.setFromMatrixColumn(lower.matrixWorld, 2).normalize();
            _v1.subVectors(_c, _a).normalize();
            _v2.addScaledVector(_v1, -_v2.dot(_v1));
            if (_v2.lengthSq() < 1e-8) _v2.setFromMatrixColumn(lower.matrixWorld, 0);
            bend = d.lastBend = _v2.clone().normalize();
          }
          _p.copy(_b).addScaledVector(bend, reach * 0.5).applyMatrix4(_m);
          _p.toArray(d.pole, i * 3);

          _t.copy(_c).applyMatrix4(_m);
          _t.toArray(d.pos, i * 3);

          end.getWorldQuaternion(_q).premultiply(_qp);
          // 符号をそろえる（q と -q は同じ向き。そろえないと、カーブが飛び、間の補間も遠回りする）
          if (d.lastQ && d.lastQ.dot(_q) < 0) _q.set(-_q.x, -_q.y, -_q.z, -_q.w);
          d.lastQ = (d.lastQ || new THREE.Quaternion()).copy(_q);
          _q.toArray(d.rot, i * 4);
        }
      }
    } finally {
      this.baking = false;
    }

    const T = Float32Array.from(times);
    for (const limb of keys) {
      const d = data[limb.key];
      const rig = this.rigs[limb.key];
      clip.tracks.push(
        new THREE.VectorKeyframeTrack(`${rig.handle.name}.position`, T, d.pos),
        new THREE.QuaternionKeyframeTrack(`${rig.handle.name}.quaternion`, T, d.rot),
        new THREE.VectorKeyframeTrack(`${rig.pole.name}.position`, T, d.pole),
      );
      rig.handle.position.fromArray(d.pos, 0);
      rig.handle.quaternion.fromArray(d.rot, 0);
      rig.pole.position.fromArray(d.pole, 0);
    }
    this.clip = clip;
    return keys.length;
  }

  /** IK をやめる：コントローラのノードとトラックを消して、骨を元の動きに戻す */
  remove(clip = this.clip) {
    this.restore();
    const names = new Set();
    for (const rig of Object.values(this.rigs)) {
      names.add(rig.handle.name);
      names.add(rig.pole.name);
      rig.handle.removeFromParent();
      rig.pole.removeFromParent();
    }
    if (clip && names.size) {
      clip.tracks = clip.tracks.filter((t) => !names.has(t.name.slice(0, t.name.lastIndexOf('.'))));
    }
    this.rigs = {};
    this.clip = null;
  }

  /**
   * IK が書き換えた骨の向きを、書き換える前の向きに戻す。
   * 毎回、アニメーションを当てる直前に呼ぶ。AnimationMixer は値が変わらないフレームではノードへ
   * 書き込まないので、戻しておかないと、解いた結果の上にレイヤや次の IK が重なってしまう。
   */
  restore() {
    for (const limb of LIMBS) {
      const rig = this.rigs[limb.key];
      const chain = this.chains[limb.key];
      if (!rig || !rig.state || !rig.solved || !chain) continue;
      const bones = [chain.upper, chain.lower, chain.end];
      for (let i = 0; i < 3; i++) {
        if (bones[i].quaternion.equals(rig.state[i].out)) bones[i].quaternion.copy(rig.state[i].base);
      }
      rig.solved = false;
    }
  }

  /** 骨のアニメーション（とレイヤ）が当たった直後に呼ぶ */
  solve() {
    if (!this.active) return;
    for (const limb of LIMBS) {
      const rig = this.rigs[limb.key];
      const chain = this.chains[limb.key];
      if (!rig || !chain) continue;
      const { upper, lower, end } = chain;
      const bones = [upper, lower, end];

      if (!rig.state) {
        rig.state = bones.map(() => ({ base: new THREE.Quaternion(), out: new THREE.Quaternion() }));
      }
      for (let i = 0; i < 3; i++) rig.state[i].base.copy(bones[i].quaternion);

      upper.updateWorldMatrix(true, true);
      rig.handle.updateWorldMatrix(true, false);
      rig.pole.updateWorldMatrix(true, false);
      _a.setFromMatrixPosition(upper.matrixWorld);
      _b.setFromMatrixPosition(lower.matrixWorld);
      _c.setFromMatrixPosition(end.matrixWorld);
      _t.setFromMatrixPosition(rig.handle.matrixWorld);
      _p.setFromMatrixPosition(rig.pole.matrixWorld);

      const l1 = _a.distanceTo(_b);
      const l2 = _b.distanceTo(_c);
      _dir.subVectors(_t, _a);
      const dist = _dir.length();
      if (l1 > 1e-9 && l2 > 1e-9 && dist > 1e-9) {
        _dir.multiplyScalar(1 / dist);
        // 届かない距離は伸ばしきり、近すぎる距離は畳みきりで止める
        const d = Math.min(Math.max(dist, Math.abs(l1 - l2) + 1e-6), l1 + l2);
        const cosA = Math.min(Math.max((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1), 1);
        const along = l1 * cosA;
        const out = l1 * Math.sqrt(Math.max(1 - cosA * cosA, 0));

        // ひじ / ひざの曲がる向き：ポールのある側。ポールが線の上なら、いまの曲がりの向きを使う
        _perp.subVectors(_p, _a);
        _perp.addScaledVector(_dir, -_perp.dot(_dir));
        if (_perp.lengthSq() < 1e-12) {
          _perp.subVectors(_b, _a);
          _perp.addScaledVector(_dir, -_perp.dot(_dir));
        }
        if (_perp.lengthSq() > 1e-16) _perp.normalize(); else _perp.set(0, 0, 0);

        // 1) 上腕 / もも：いまの「ひじの向き」を、新しいひじの位置の向きへ
        _v1.subVectors(_b, _a).normalize();
        _v2.copy(_dir).multiplyScalar(along).addScaledVector(_perp, out).normalize();
        rotateWorld(upper, _q.setFromUnitVectors(_v1, _v2));

        // 2) 前腕 / すね：いまの「先端の向き」を、目標の向きへ
        _b.setFromMatrixPosition(lower.matrixWorld);
        _c.setFromMatrixPosition(end.matrixWorld);
        _v1.subVectors(_c, _b).normalize();
        _v2.copy(_a).addScaledVector(_dir, d).sub(_b).normalize();
        rotateWorld(lower, _q.setFromUnitVectors(_v1, _v2));
      }

      // 3) 先端（手 / 足首）：向きをコントローラに合わせる
      rig.handle.getWorldQuaternion(_qw);
      end.parent.getWorldQuaternion(_qp);
      end.quaternion.copy(_qp.invert()).multiply(_qw);
      end.updateWorldMatrix(false, true);

      for (let i = 0; i < 3; i++) rig.state[i].out.copy(bones[i].quaternion);
      rig.solved = true;
    }
  }
}
