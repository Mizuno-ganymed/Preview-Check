/**
 * ボーンピッカー。体の図をクリックして、主な骨を選ぶ。
 *
 *   主な骨 … 腰、背骨（骨の数だけ）、首（骨の数だけ）、頭、肩、上腕、下腕（前腕）
 *
 * 図は、モデルを正面から見た向き（画面の左が、モデルの右）。
 * 骨は名前と親子のつながりから探す（findMainBones）。見つからなかった部位は、薄く出して押せない。
 * このファイルは three.js を使わない（骨の parent / children / name / isBone だけを見る）。
 */

// 一覧に並べる順（部位の名前の頭の文字で見る）
const LIST_ORDER = ['腰', '背骨', '首', '頭', '肩（左', '上腕（左', '下腕（左', '肩（右', '上腕（右', '下腕（右'];

const HELPER = /twist|roll|share/i;       // ねじり用の補助骨。鎖をたどるときは飛ばす

const depthOf = (node) => {
  let d = 0;
  for (let p = node.parent; p; p = p.parent) d++;
  return d;
};

const isAncestor = (a, node) => {
  for (let p = node; p; p = p.parent) if (p === a) return true;
  return false;
};

/** 名前が pattern に合う骨のうち、いちばん階層の浅いもの */
function shallowest(bones, pattern, skip) {
  let best = null;
  let bestDepth = Infinity;
  for (const b of bones) {
    if (!b.isBone || !b.name || b.userData?.mcIk) continue;
    if (!pattern.test(b.name) || (skip && skip.test(b.name))) continue;
    const d = depthOf(b);
    if (d < bestDepth) { best = b; bestDepth = d; }
  }
  return best;
}

/** 補助骨を飛ばした、いちばん近い親の骨 */
function parentBone(node, root) {
  for (let p = node.parent; p && p !== root && p.isBone; p = p.parent) {
    if (p.name && p.name !== node.name && !HELPER.test(p.name)) return p;
  }
  return null;
}

/**
 * 主な骨を探す。
 * @param actor  モデル（bones と root を使う）
 * @param chains 手足の骨（ActorIK.chains。armL / armR の upper・lower と、legL / legR の upper を使う）
 * @returns {{ hips, spine: Bone[], neck: Bone[], head, shoulderL, shoulderR, upperArmL, upperArmR, forearmL, forearmR }}
 *          spine と neck は、下から上の順。見つからないものは null（spine / neck は空の配列）
 */
export function findMainBones(actor, chains = {}) {
  const bones = actor.bones || [];
  const root = actor.root || null;
  const out = {
    hips: null, spine: [], neck: [], head: null,
    shoulderL: null, shoulderR: null, upperArmL: null, upperArmR: null, forearmL: null, forearmR: null,
  };
  const { armL, armR, legL, legR } = chains;

  let hip = shallowest(bones, /hip|pelvis|腰|下半身/i, HELPER);
  const neck0 = shallowest(bones, /neck|首/i, /share|手首|足首/i);
  const head = shallowest(bones, /head|頭/i, /share/i);
  out.head = head;

  // 首：首元の骨から、頭の手前まで（首の骨が 2 つ以上あるモデルは、その数だけ）
  if (neck0) {
    out.neck = [neck0];
    if (head && isAncestor(neck0, head)) {
      const mid = [];
      for (let p = head.parent; p && p !== neck0; p = p.parent) if (p.isBone && !/share/i.test(p.name)) mid.push(p);
      out.neck.push(...mid.reverse());
    }
  }

  // 背骨：首元（無ければ頭、それも無ければ両腕の付け根の共通の親）から、親をたどって腰の手前まで
  let top = null;
  if (neck0) top = neck0.parent;
  else if (head) top = head.parent;
  else if (armL && armR) {
    for (let p = armL.upper.parent; p && p.isBone; p = p.parent) if (isAncestor(p, armR.upper)) { top = p; break; }
  }
  const bothLegs = (p) => !!(legL && legR && isAncestor(p, legL.upper) && isAncestor(p, legR.upper));
  const spine = [];
  for (let p = top; p && p.isBone && p !== root; p = p.parent) {
    if (p === hip) break;
    if (HELPER.test(p.name)) continue;
    // 腰の骨が名前で見つからないモデルでは、両足の付け根の共通の親を腰にする
    if (!hip && bothLegs(p)) { hip = p; break; }
    // 腰の骨が背骨の親になっていないモデル（腰と背骨が兄弟）では、足までつながる骨で止める
    if (hip && legL && isAncestor(p, legL.upper) && !isAncestor(hip, p)) break;
    spine.push(p);
  }
  out.hips = hip;
  out.spine = spine.reverse();

  // 腕：上腕・下腕は IK と同じ見つけ方。肩は、上腕の親のうち、背骨でないもの
  const core = new Set([hip, ...out.spine, ...out.neck, head]);
  for (const [side, arm, other] of [['L', armL, armR], ['R', armR, armL]]) {
    if (!arm) continue;
    out[`upperArm${side}`] = arm.upper;
    out[`forearm${side}`] = arm.lower;
    const s = parentBone(arm.upper, root);
    if (s && !core.has(s) && !(other && isAncestor(s, other.upper))) out[`shoulder${side}`] = s;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 図
 * ------------------------------------------------------------------ */
const NS = 'http://www.w3.org/2000/svg';
const W = 220;
const H = 218;
const CX = W / 2;

// 図の中の場所（y は上から）
const HEAD = { cy: 27, rx: 21, ry: 22 };
const NECK = { top: 52, bottom: 78, half: 13 };
const TORSO = { top: 81, bottom: 163, halfTop: 27, halfBottom: 21 };
const HIPS = { top: 166, bottom: 201, halfTop: 23, halfBottom: 33 };
const SHOULDER = { top: 79, height: 15 };
const ARM = { upperTop: 100, foreTop: 154, length: 50 };
const GAP = 3;

const svgEl = (tag, attrs = {}, parent = null) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.appendChild(el);
  return el;
};

/** 上下の幅がちがう四角（台形）。角は少し丸める */
const trapezoid = (y0, y1, half0, half1) =>
  `M ${CX - half0} ${y0} L ${CX + half0} ${y0} L ${CX + half1} ${y1} L ${CX - half1} ${y1} Z`;

export class BonePicker {
  /**
   * @param host   図を入れる要素
   * @param status 部位と骨の名前を出す要素
   * @param onPick 図が押されたとき (bone) => void
   */
  constructor(host, status, onPick) {
    this.host = host;
    this.status = status;
    this.onPick = onPick;
    this.parts = [];            // { el, bone, label }
    this.found = null;
    this.selected = null;
    this.hover = null;
    this.svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'bone-picker-svg', role: 'group', 'aria-label': 'ボーンピッカー' }, host);
    this.setBones(null);
  }

  /** 見つかった骨（findMainBones の結果）を入れて、図を作り直す。null なら、押せない図にする */
  setBones(found) {
    this.found = found;
    this.parts = [];
    this.hover = null;
    this.svg.textContent = '';
    const f = found || { spine: [], neck: [] };

    // 左右の目印（画面の左が、モデルの右）
    this._text(26, SHOULDER.top - 6, '右', 'side');
    this._text(W - 26, SHOULDER.top - 6, '左', 'side');

    // 腕（先に描いて、肩を上に重ねる）
    for (const side of ['R', 'L']) {
      const sx = side === 'R' ? -1 : 1;           // 画面の左がモデルの右
      const word = side === 'R' ? '右' : '左';
      const cls = side === 'R' ? 'right' : 'left';
      const upperX = CX + sx * 76;
      const foreX = CX + sx * 84;
      this._pill(upperX, ARM.upperTop, 18, ARM.length, sx * -5, f[`upperArm${side}`], `上腕（${word}）`, cls, ['上', '腕']);
      this._pill(foreX, ARM.foreTop, 16, ARM.length, sx * -5, f[`forearm${side}`], `下腕（${word}）`, cls, ['下', '腕']);
      const x0 = CX + sx * (TORSO.halfTop + GAP);
      const x1 = CX + sx * 80;
      const rect = svgEl('rect', { x: Math.min(x0, x1), y: SHOULDER.top, width: Math.abs(x1 - x0), height: SHOULDER.height, rx: 7 });
      this._part(rect, f[`shoulder${side}`], `肩（${word}）`, cls, [(x0 + x1) / 2, SHOULDER.top + SHOULDER.height / 2, '肩']);
    }

    // 頭
    const headEl = svgEl('ellipse', { cx: CX, cy: HEAD.cy, rx: HEAD.rx, ry: HEAD.ry });
    this._part(headEl, f.head, '頭', 'center', [CX, HEAD.cy, '頭']);

    // 首・背骨（骨の数だけ、下から積む）
    this._stack(f.neck, NECK.top, NECK.bottom, NECK.half, NECK.half, '首');
    this._stack(f.spine, TORSO.top, TORSO.bottom, TORSO.halfTop, TORSO.halfBottom, '背骨');

    // 腰
    const hipsEl = svgEl('path', { d: trapezoid(HIPS.top, HIPS.bottom, HIPS.halfTop, HIPS.halfBottom) });
    this._part(hipsEl, f.hips, '腰', 'center', [CX, (HIPS.top + HIPS.bottom) / 2, '腰']);

    this._refresh();
  }

  /** いま選んでいる骨（図のどれかなら、その部位を目立たせる） */
  setSelected(bone) {
    this.selected = bone || null;
    this._refresh();
  }

  /** 図の骨のどれかが見つかっているか */
  get any() {
    return this.parts.some((p) => p.bone);
  }

  /** 見つかった部位を、腰から上・左腕・右腕の順に並べたもの（カーブエディタの「対象」に並べる用） */
  get listed() {
    const rank = (p) => LIST_ORDER.findIndex((w) => p.label.startsWith(w));
    const seen = new Set();
    return this.parts
      .filter((p) => p.bone && !seen.has(p.bone) && seen.add(p.bone))
      .sort((a, b) => rank(a) - rank(b));
  }

  /** bones を、y0（上）〜 y1（下）の間に、下から順に積む。骨が無ければ、押せない 1 つを置く */
  _stack(bones, y0, y1, half0, half1, word) {
    const list = bones.length ? bones : [null];
    const n = list.length;
    const h = (y1 - y0 - GAP * (n - 1)) / n;
    const halfAt = (y) => half0 + (half1 - half0) * ((y - y0) / (y1 - y0));
    list.forEach((bone, i) => {
      const bottom = y1 - i * (h + GAP);
      const top = bottom - h;
      const el = svgEl('path', { d: trapezoid(top, bottom, halfAt(top), halfAt(bottom)) });
      // 2 つ以上あるときは、下から番号を付ける
      const where = i === 0 ? '（いちばん下）' : (i === n - 1 ? '（いちばん上）' : '');
      const label = n > 1 ? `${word} ${i + 1}${where}` : word;
      const text = h >= 10 ? [CX, (top + bottom) / 2, n > 1 ? `${word}${i + 1}` : word] : null;
      this._part(el, bone, label, 'center', text);
    });
  }

  /** 丸い棒（腕）。(cx, top) を上の端にして、angle 度だけ傾ける */
  _pill(cx, top, width, height, angle, bone, label, cls, chars) {
    const g = svgEl('g', { transform: `rotate(${angle} ${cx} ${top})` });
    svgEl('rect', { x: cx - width / 2, y: top, width, height, rx: width / 2 }, g);
    chars.forEach((ch, i) => {
      const t = svgEl('text', { x: cx, y: top + height / 2 + (i - (chars.length - 1) / 2) * 11, class: 'bp-label' }, g);
      t.textContent = ch;
    });
    this._part(g, bone, label, cls, null);
  }

  /** 部位を 1 つ足す。text = [x, y, 文字]（形の上に出す字） */
  _part(el, bone, label, cls, text) {
    // 形は、いつも g で包む（色は CSS で「.bp-part の中の形」に付けている）
    let node = el;
    if (el.tagName !== 'g') {
      node = svgEl('g');
      node.appendChild(el);
    }
    if (text) {
      const t = svgEl('text', { x: text[0], y: text[1], class: 'bp-label' }, node);
      t.textContent = text[2];
    }
    node.classList.add('bp-part', `bp-${cls}`);
    const part = { el: node, bone: bone || null, label };
    const title = svgEl('title', {}, node);
    if (part.bone) {
      title.textContent = `${label}：${part.bone.name}`;
      node.setAttribute('role', 'button');
      node.setAttribute('tabindex', '0');
      node.setAttribute('aria-label', `${label}（${part.bone.name}）を選ぶ`);
      node.addEventListener('click', () => this.onPick(part.bone));
      node.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        this.onPick(part.bone);
      });
      const enter = () => { this.hover = part; this._status(); };
      const leave = () => { if (this.hover === part) { this.hover = null; this._status(); } };
      node.addEventListener('pointerenter', enter);
      node.addEventListener('pointerleave', leave);
      node.addEventListener('focus', enter);
      node.addEventListener('blur', leave);
    } else {
      title.textContent = `${label}：見つかりません`;
      node.classList.add('bp-off');
      node.setAttribute('aria-disabled', 'true');
    }
    this.svg.appendChild(node);
    this.parts.push(part);
  }

  _text(x, y, str, cls) {
    const t = svgEl('text', { x, y, class: `bp-${cls}` }, this.svg);
    t.textContent = str;
  }

  _refresh() {
    for (const p of this.parts) {
      const on = !!p.bone && p.bone === this.selected;
      p.el.classList.toggle('bp-sel', on);
      if (p.bone) p.el.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    this._status();
  }

  /** 図の下の 1 行。カーソルを置いた部位（無ければ、選んでいる部位）と、その骨の名前 */
  _status() {
    const p = this.hover || this.parts.find((q) => q.bone && q.bone === this.selected) || null;
    this.status.classList.toggle('empty', !p);
    if (p) this.status.textContent = `${p.label}：${p.bone.name}`;
    else if (!this.found) this.status.textContent = 'モデルを読み込むと、選べるようになります';
    else if (!this.any) this.status.textContent = 'このモデルでは、主な骨を見つけられませんでした';
    else this.status.textContent = '図を押すと、その骨を選びます';
  }
}
