/**
 * 姿勢を見るためのガイドライン（モデル 1 体ぶん）。
 *   腰のライン   … 左右のももの付け根を結ぶ（赤）
 *   肩のライン   … 左右の腕の付け根を結ぶ（赤）
 *   背骨のライン … 腰から首元までをまっすぐ結ぶ（青）
 * 体の中にあるので、メッシュに隠れないように、いつも手前に描く。
 */
import * as THREE from 'three';

const RED = 0xff3b30;
const BLUE = 0x2f7bff;
const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _d = new THREE.Vector3();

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

export class PoseGuide {
  /**
   * @param actor  モデル
   * @param chains 手足の骨（ActorIK.chains。armL / armR / legL / legR の upper を使う）
   */
  constructor(actor, chains) {
    this.actor = actor;
    this.chains = chains;
    this.group = new THREE.Group();
    this.geometry = new THREE.CylinderGeometry(1, 1, 1, 16);
    this.hip = shallowest(actor, /hip|pelvis|腰/i, /twist|roll|share/i);
    this.neck = shallowest(actor, /neck|首/i, /share/i);
    this.lines = {
      hips: this._line(RED),
      shoulders: this._line(RED),
      spine: this._line(BLUE),
    };
  }

  _line(color) {
    const mesh = new THREE.Mesh(
      this.geometry,
      new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity: 0.92 }),
    );
    mesh.renderOrder = 12;
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.group.add(mesh);
    return mesh;
  }

  /** 見つかったラインの数（0 なら、このモデルには出せない） */
  get count() {
    const c = this.chains;
    return (c.legL && c.legR ? 1 : 0) + (c.armL && c.armR ? 1 : 0) + (this._spineEnds(false) ? 1 : 0);
  }

  _pos(bone, out) {
    return out.setFromMatrixPosition(bone.matrixWorld);
  }

  /** 背骨のラインの両端を _a（腰）と _b（首元）に入れる。決められなければ false */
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

  _place(mesh, radius) {
    _d.subVectors(_b, _a);
    const len = _d.length();
    mesh.visible = len > 1e-6;
    if (!mesh.visible) return;
    mesh.position.copy(_a).addScaledVector(_d, 0.5);
    mesh.quaternion.setFromUnitVectors(UP, _d.multiplyScalar(1 / len));
    mesh.scale.set(radius, len, radius);
  }

  /** 骨の今の位置に合わせる。radius はラインの半径（ワールドの単位） */
  update(radius) {
    const c = this.chains;
    this.actor.root.updateMatrixWorld(true);
    const { hips, shoulders, spine } = this.lines;
    if (c.legL && c.legR) {
      this._pos(c.legL.upper, _a); this._pos(c.legR.upper, _b);
      this._place(hips, radius);
    } else hips.visible = false;
    if (c.armL && c.armR) {
      this._pos(c.armL.upper, _a); this._pos(c.armR.upper, _b);
      this._place(shoulders, radius);
    } else shoulders.visible = false;
    if (this._spineEnds()) this._place(spine, radius);
    else spine.visible = false;
  }

  dispose() {
    this.group.removeFromParent();
    this.geometry.dispose();
    for (const m of Object.values(this.lines)) m.material.dispose();
  }
}
