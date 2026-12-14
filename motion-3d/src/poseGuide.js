/**
 * 姿勢を見るためのガイドライン（モデル 1 体ぶん）。
 *   腰のライン   … 左右のももの付け根を結ぶ（赤）
 *   肩のライン   … 左右の腕の付け根を結ぶ（赤）
 *   背骨のライン … 腰から首元まで、背骨の骨を 1 本ずつ結ぶ（青）
 *   腕のライン   … 肩（上腕の付け根）→ ひじ → 手首 → 中指の先（左＝緑、右＝黄）
 *   足のライン   … ももの付け根 → ひざ → 足首 → つま先（左＝緑、右＝黄）
 * 手首 / 足首から先は、中指・つま先の骨をたどる。指先・つま先を表す骨が無いモデルでは、
 * 最後の骨から先を、読み込んだときの姿勢（バインドポーズ）での向きに伸ばして補う。
 * どれを出すかは update() の parts で選ぶ（POSE_PARTS の key）。
 *
 * 体の中にあるので、メッシュに隠れないように、いつも手前に描く。
 * ライトの当たる材質で描くので、丸い棒として陰影が付く。ライン同士の前後は正しく出したいので、
 * 深度テストを切る代わりに、ラインを描く直前に深度だけ消している（PoseGuide.clearer）。
 */
import * as THREE from 'three';

const RED = 0xe5382e;
const BLUE = 0x2f7bff;
const GREEN = 0x35c46a;     // 左の腕・足
const YELLOW = 0xf2b61f;    // 右の腕・足

/** 出し分けできる部位。color は画面の色見本用（CSS の色） */
export const POSE_PARTS = [
  { key: 'girdle', label: '腰・肩', color: '#e5382e', on: true },
  { key: 'spine', label: '背骨', color: '#2f7bff', on: true },
  { key: 'armL', label: '左腕', color: '#35c46a', on: false },
  { key: 'armR', label: '右腕', color: '#f2b61f', on: false },
  { key: 'legL', label: '左足', color: '#35c46a', on: false },
  { key: 'legR', label: '右足', color: '#f2b61f', on: false },
];
const LIMB_COLOR = { armL: 'green', armR: 'yellow', legL: 'green', legR: 'yellow' };
const DEFAULT_PARTS = Object.fromEntries(POSE_PARTS.map((p) => [p.key, p.on]));
const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _d = new THREE.Vector3();
const ORDER = 12;       // 描く順番。モデルや床より後

// 手首 / 足首から先（中指・つま先）。Maya / Blender 用のスクリプトと同じ決め方
const HELPER = /twist|roll|share/i;
const MIDDLE = /middle|中指|mid(?![a-z])|finger2/i;
const THUMB = /thumb|親指|finger0/i;
const PALM = /metacarpal|inhand|palm/i;         // 手のひらの中の骨（指の関節に数えない）
const TOE = /toe|ball|つま先|爪先/i;
const ONE_TOE = /big|thumb|index|mid|ring|pinky|little/i;
const HEEL = /heel|かかと/i;
// 先端を表すだけの骨（LeftToe_End、Toe0Nub など）
const TIP = /(?:(?:^|[^A-Za-z])(?:end|nub|tip|eff|null)|End|Nub|Tip|Eff|Null|END|NUB|TIP|先)(?:[._ ]?(?:[LlRr]|left|right|Left|Right))?\d*$/;
// 先端の骨が無いときに、最後の骨から先へ伸ばす長さ（手前の骨の長さに掛ける）
const EXTEND_FINGER = 0.8;      // 指の最後の節
const EXTEND_HAND = 0.7;        // 指の骨が無いときの、手首から中指の先まで（前腕に対して）
const EXTEND_TOE = 0.55;        // 足首から指の付け根までの、すねに垂直な長さに対して

const boneKids = (b) => b.children.filter((c) => c.isBone && !c.userData.mcIk && !HELPER.test(c.name));

/** start から子をたどる。枝分かれでは、名前が pattern に合う 1 本だけを進む */
function follow(start, pattern) {
  const chain = [start];
  for (;;) {
    let kids = boneKids(chain[chain.length - 1]);
    if (kids.length > 1) kids = kids.filter((c) => pattern.test(c.name));
    if (kids.length !== 1) return chain;
    chain.push(kids[0]);
  }
}

/** end の下の骨のうち、test に合うものを浅い順に（[骨, 深さ]） */
function below(end, test) {
  const found = [];
  let level = boneKids(end);
  for (let depth = 1; level.length; depth++) {
    for (const b of level) if (test(b.name)) found.push([b, depth]);
    level = level.flatMap(boneKids);
  }
  return found;
}

/**
 * 手首 / 足首（end）から先の骨の並びと、その先の伸ばし方。
 *   bones  … 中指の骨 / つま先の骨（見つからなければ空）
 *   extend … 最後の骨が先端そのものではないときの伸ばし方 { mode, factor }。先端の骨があれば null
 *     'straight' … 1 つ手前の骨から最後の骨への向きに、そのまま伸ばす（指）
 *     'sole'     … 足首 → 指の付け根 の向きから、すねに沿った成分を除いた向きに伸ばす（つま先）
 */
function limbTail(end, kind) {
  let start = null;
  if (kind === 'arm') {
    const found = below(end, (n) => MIDDLE.test(n));
    if (found.length) start = found[0][0];
    else {
      // 名前で分からないとき：親指のほかに指が 1 本だけなら、それを使う（ミトンの手）
      const kids = boneKids(end).filter((c) => !THUMB.test(c.name));
      if (kids.length === 1) start = kids[0];
    }
    if (!start) return { bones: [], extend: { mode: 'straight', factor: EXTEND_HAND } };
    const bones = follow(start, MIDDLE);
    const last = bones[bones.length - 1];
    const joints = bones.filter((b) => !PALM.test(b.name)).length;
    const isTip = !boneKids(last).length && (joints >= 4 || TIP.test(last.name));
    return { bones, extend: isTip ? null : { mode: 'straight', factor: EXTEND_FINGER } };
  }
  const found = below(end, (n) => TOE.test(n) && !HEEL.test(n));
  if (found.length) {
    found.sort((a, b) => a[1] - b[1] || ONE_TOE.test(a[0].name) - ONE_TOE.test(b[0].name));
    start = found[0][0];
  } else {
    const kids = boneKids(end).filter((c) => !HEEL.test(c.name));
    if (kids.length === 1) start = kids[0];
  }
  if (!start) return { bones: [], extend: null };
  const bones = follow(start, TIP);
  const last = bones[bones.length - 1];
  if (!boneKids(last).length && (bones.length >= 2 || TIP.test(last.name))) return { bones, extend: null };
  return { bones, extend: bones.length === 1 ? { mode: 'sole', factor: EXTEND_TOE } : { mode: 'straight', factor: EXTEND_FINGER } };
}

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
    this.materials = { red: mat(RED), blue: mat(BLUE), green: mat(GREEN), yellow: mat(YELLOW) };
    this.hip = shallowest(actor, /hip|pelvis|腰/i, /twist|roll|share/i);
    this.neck = shallowest(actor, /neck|首/i, /share/i);
    this.pool = { red: [], blue: [], green: [], yellow: [] };      // 使い回す棒と玉
    this.used = { red: 0, blue: 0, green: 0, yellow: 0 };
    this.spineKey = null;
    this.spine = [];
    this.tails = {};                // key -> 手首 / 足首から先（_tail）
    // 読み込んだときの姿勢（先端の骨が無いモデルで、指先・つま先の向きを決めるのに使う）
    this.restLocal = new Map((actor.restPose || []).map((r) => [r.bone, r]));
    this.restWorld = new Map();
  }

  /** 読み込んだときの姿勢での、モデルのいちばん上から見た行列 */
  _rest(node) {
    let m = this.restWorld.get(node);
    if (m) return m;
    const r = this.restLocal.get(node);
    m = new THREE.Matrix4();
    if (r) m.compose(r.p, r.q, r.s);
    else m.copy(node.matrix);
    if (node !== this.actor.root && node.parent) m.premultiply(this._rest(node.parent));
    this.restWorld.set(node, m);
    return m;
  }

  /** 手首 / 足首から先の骨と、先端の位置（最後の骨のローカル座標。先端の骨があれば null） */
  _tail(key) {
    const chain = this.chains[key];
    let t = this.tails[key];
    if (t && t.end === chain.end) return t;
    t = limbTail(chain.end, key.startsWith('arm') ? 'arm' : 'leg');
    t.end = chain.end;
    t.tip = null;
    if (t.extend) {
      const line = [chain.lower, chain.end, ...t.bones];
      const last = line[line.length - 1];
      const pLast = new THREE.Vector3().setFromMatrixPosition(this._rest(last));
      const pPrev = new THREE.Vector3().setFromMatrixPosition(this._rest(line[line.length - 2]));
      const dir = pLast.clone().sub(pPrev);
      if (t.extend.mode === 'sole') {
        // line = [すね, 足首, 指の付け根]。すねに沿った成分を除くと、足の裏に沿った向きになる
        const shin = pPrev.clone().sub(_d.setFromMatrixPosition(this._rest(line[0]))).normalize();
        dir.addScaledVector(shin, -dir.dot(shin));
      }
      if (dir.length() > 1e-6) {
        t.tip = pLast.addScaledVector(dir, t.extend.factor).applyMatrix4(this._rest(last).clone().invert());
      }
    }
    this.tails[key] = t;
    return t;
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

  /**
   * 骨の今の位置に合わせる。
   * @param radius ラインの半径（ワールドの単位）
   * @param parts  出す部位（POSE_PARTS の key -> true / false）。省くと腰・肩・背骨
   */
  update(radius, parts = DEFAULT_PARTS) {
    const c = this.chains;
    this.actor.root.updateMatrixWorld(true);
    for (const color in this.used) this.used[color] = 0;
    if (parts.girdle) {
      if (c.legL && c.legR) {
        this._pos(c.legL.upper, _a); this._pos(c.legR.upper, _b);
        this._stick('red', radius);
      }
      if (c.armL && c.armR) {
        this._pos(c.armL.upper, _a); this._pos(c.armR.upper, _b);
        this._stick('red', radius);
      }
    }
    if (parts.spine) {
      const spine = this._spineBones();
      if (spine.length >= 2) {
        for (let i = 0; i < spine.length - 1; i++) {
          this._pos(spine[i], _a); this._pos(spine[i + 1], _b);
          this._stick('blue', radius, i === 0);
        }
      } else if (this._spineEnds()) {
        this._stick('blue', radius);
      }
    }
    // 腕・足：付け根 → ひじ / ひざ → 手首 / 足首 → 中指の先 / つま先
    for (const key in LIMB_COLOR) {
      const chain = c[key];
      if (!parts[key] || !chain) continue;
      const color = LIMB_COLOR[key];
      this._pos(chain.upper, _a); this._pos(chain.lower, _b);
      this._stick(color, radius);
      this._pos(chain.lower, _a); this._pos(chain.end, _b);
      this._stick(color, radius, false);
      const tail = this._tail(key);
      let prev = chain.end;
      for (const bone of tail.bones) {
        this._pos(prev, _a); this._pos(bone, _b);
        this._stick(color, radius, false);
        prev = bone;
      }
      if (tail.tip) {
        this._pos(prev, _a); _b.copy(tail.tip).applyMatrix4(prev.matrixWorld);
        this._stick(color, radius, false);
      }
    }
    for (const color in this.used) {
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
