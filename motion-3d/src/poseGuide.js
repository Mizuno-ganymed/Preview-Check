/**
 * 姿勢を見るためのガイドライン（モデル 1 体ぶん）。
 *   腰のライン   … 左右のももの付け根を結ぶ（赤）
 *   肩のライン   … 左右の腕の付け根を結ぶ（赤）
 *   背骨のライン … 腰から首元まで、背骨の骨を 1 本ずつ結ぶ（青）
 *
 * 体の中にあるので、メッシュに隠れないように、いつも手前に描く。
 * ライトの当たる材質で描くので、丸い棒として陰影が付く。ライン同士の前後は正しく出したいので、
 * 深度テストを切る代わりに、ラインを描く直前に深度だけ消している（PoseGuide.clearer）。
 */
import * as THREE from 'three';

const RED = 0xe5382e;
const BLUE = 0x2f7bff;
const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _d = new THREE.Vector3();
const ORDER = 12;       // 描く順番。モデルや床より後

/** 名前が pattern に合う骨のうち、いちばん階層の浅いもの */
function shallowest(actor, pattern, skip) {
  let best = null;
  let bestDepth = Infinity;
  for (const b of actor.bones) {
    if (!b.isBone || !pattern.test(b.name) || (skip && skip.test(b.name))) continue;
    let d = 0;
    for (let p = b.parent; p; p = p.parent) d++;
    if (d < bestDepth) { best = b; bestDepth = d; }
  }
  return best;
}

function isAncestor(a, node) {
  for (let p = node; p; p = p.parent) if (p === a) return true;
  return false;
}

/**
 * ラインを描く直前に、深度だけを消すための見えないオブジェクト。シーンに 1 つ置く。
 * これより後に描くもの（ライン）は、モデルに隠れず、ライン同士の前後だけが効く。
 */
export function makeDepthClearer() {
  const mesh = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3)),
    new THREE.MeshBasicMaterial({ transparent: true, colorWrite: false, depthWrite: false, depthTest: false }),
  );
  mesh.renderOrder = ORDER - 0.5;
  mesh.frustumCulled = false;
  mesh.onBeforeRender = (renderer) => renderer.clearDepth();
  return mesh;
}

export class PoseGuide {
  /**
   * @param actor  モデル
   * @param chains 手足の骨（ActorIK.chains。armL / armR / legL / legR の upper を使う）
   */
  constructor(actor, chains) {
    this.actor = actor;
    this.chains = chains;
    this.group = new THREE.Group();
    this.cylinder = new THREE.CylinderGeometry(1, 1, 1, 20, 1, true);
    this.sphere = new THREE.SphereGeometry(1, 20, 12);
    // transparent にしてあるのは、不透明なもの・半透明の床などを全部描いたあとに描かせるため
    const mat = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.05, transparent: true });
    this.materials = { red: mat(RED), blue: mat(BLUE) };
    this.hip = shallowest(actor, /hip|pelvis|腰/i, /twist|roll|share/i);
    this.neck = shallowest(actor, /neck|首/i, /share/i);
    this.pool = { red: [], blue: [] };      // 使い回す棒と玉
    this.used = { red: 0, blue: 0 };
    this.spineKey = null;
    this.spine = [];
  }

  /** 背骨の骨の並び（腰 → 首元）。手足の骨が変わったら作り直す */
  _spineBones() {
    const c = this.chains;
    const key = `${c.legL ? c.legL.upper.uuid : ''}|${c.legR ? c.legR.upper.uuid : ''}`;
    if (key === this.spineKey) return this.spine;
    this.spineKey = key;
    this.spine = [];
    if (!this.neck) return this.spine;
    // 首元から親をたどり、腰の骨（無ければ、両足の付け根の共通の親）で止める
    const list = [this.neck];
    for (let p = this.neck.parent; p && p.isBone; p = p.parent) {
      if (/twist|roll|share/i.test(p.name)) continue;
      list.push(p);
      if (p === this.hip) break;
      if (!this.hip && c.legL && c.legR && isAncestor(p, c.legL.upper) && isAncestor(p, c.legR.upper)) break;
      if (this.hip && c.legL && isAncestor(p, c.legL.upper) && !isAncestor(this.hip, p)) break;
    }
    if (list.length >= 2) this.spine = list.reverse();
    return this.spine;
  }

  /** 見つかったラインの数（0 なら、このモデルには出せない） */
  get count() {
    const c = this.chains;
    return (c.legL && c.legR ? 1 : 0) + (c.armL && c.armR ? 1 : 0) + (this._spineBones().length >= 2 || this._spineEnds(false) ? 1 : 0);
  }

  _pos(bone, out) {
    return out.setFromMatrixPosition(bone.matrixWorld);
  }

  /** 背骨の骨が並びで取れないときの、まっすぐな線の両端（_a = 腰、_b = 首元）。決められなければ false */
  _spineEnds(write = true) {
    const c = this.chains;
    const bottom = this.hip || (c.legL && c.legR);
    const top = this.neck || (c.armL && c.armR);
    if (!bottom || !top) return false;
    if (!write) return true;
    if (this.hip) this._pos(this.hip, _a);
    else this._pos(c.legL.upper, _a).add(this._pos(c.legR.upper, _d)).multiplyScalar(0.5);
    if (this.neck) this._pos(this.neck, _b);
    else this._pos(c.armL.upper, _b).add(this._pos(c.armR.upper, _d)).multiplyScalar(0.5);
    return true;
  }

  _mesh(color, geometry) {
    const pool = this.pool[color];
    const i = this.used[color]++;
    let m = pool[i];
    if (!m) {
      m = new THREE.Mesh(geometry, this.materials[color]);
      m.renderOrder = ORDER;
      m.frustumCulled = false;
      this.group.add(m);
      pool.push(m);
    }
    m.geometry = geometry;
    m.visible = true;
    return m;
  }

  _ball(color, p, radius) {
    const m = this._mesh(color, this.sphere);
    m.position.copy(p);
    m.quaternion.identity();
    m.scale.setScalar(radius);
  }

  /** _a から _b へ、両端の丸い棒を 1 本置く（startBall = false なら、_a 側の玉は前の棒のものを使う） */
  _stick(color, radius, startBall = true) {
    _d.subVectors(_b, _a);
    const len = _d.length();
    if (startBall) this._ball(color, _a, radius);
    this._ball(color, _b, radius);
    if (len < 1e-6) return;
    const m = this._mesh(color, this.cylinder);
    m.position.copy(_a).addScaledVector(_d, 0.5);
    m.quaternion.setFromUnitVectors(UP, _d.multiplyScalar(1 / len));
    m.scale.set(radius, len, radius);
  }

  /** 骨の今の位置に合わせる。radius はラインの半径（ワールドの単位） */
  update(radius) {
    const c = this.chains;
    this.actor.root.updateMatrixWorld(true);
    this.used.red = 0;
    this.used.blue = 0;
    if (c.legL && c.legR) {
      this._pos(c.legL.upper, _a); this._pos(c.legR.upper, _b);
      this._stick('red', radius);
    }
    if (c.armL && c.armR) {
      this._pos(c.armL.upper, _a); this._pos(c.armR.upper, _b);
      this._stick('red', radius);
    }
    const spine = this._spineBones();
    if (spine.length >= 2) {
      for (let i = 0; i < spine.length - 1; i++) {
        this._pos(spine[i], _a); this._pos(spine[i + 1], _b);
        this._stick('blue', radius, i === 0);
      }
    } else if (this._spineEnds()) {
      this._stick('blue', radius);
    }
    for (const color of ['red', 'blue']) {
      for (let i = this.used[color]; i < this.pool[color].length; i++) this.pool[color][i].visible = false;
    }
  }

  dispose() {
    this.group.removeFromParent();
    this.cylinder.dispose();
    this.sphere.dispose();
    for (const m of Object.values(this.materials)) m.dispose();
  }
}
