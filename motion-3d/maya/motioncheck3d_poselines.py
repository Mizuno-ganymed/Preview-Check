# -*- coding: utf-8 -*-
# ======================================================================
# MotionCheck 3D の「姿勢ライン」を Maya のビューに出す
#
# 骨の流れが分かるように、骨に沿った太い色つきの線を、部位ごとにオン / オフします。
#
#   腰・肩 … 左右のももの付け根を結ぶ線と、左右の肩（上腕の付け根）を結ぶ線（赤）
#   背骨   … 腰から背骨のいちばん上（首元）まで、背骨の骨を 1 本ずつ結ぶ（青）
#   左腕 / 右腕 … 肩（上腕の付け根）→ ひじ → 手首（左＝緑、右＝黄）
#   左足 / 右足 … ももの付け根 → ひざ → 足首（左＝緑、右＝黄）
#
# 色と部位は MotionCheck 3D の姿勢ラインと同じです。
#
# しくみ
#   線は、シーンに作る NURBS カーブです（「motioncheck3d_poseLines」グループの中）。
#   カーブの各点を骨のワールド位置につないであるので、骨を動かすと線も付いてきます。
#   オフにすると、そのカーブと、つなぐために作ったノードを消します。
#   ・骨（ジョイント）そのものには手を加えません（出力をつなぐだけ）
#   ・メッシュではないので、MotionCheck 3D 用の FBX 書き出しには入りません
#   ・シーンに物を足すので、出したまま保存すると、線もシーンに保存されます
#
# 対象
#   何か選んでいれば、そのキャラクター（選んだものが属するスケルトン）。
#   何も選んでいなければ、シーンのスケルトン全部。
#   骨は名前から探します（MotionCheck 3D と同じ探し方）。
#
# 使い方（どれでも）
#   ・このファイルを Maya のビューにドラッグ＆ドロップする（ウインドウが開く）
#   ・スクリプトエディタ（Python）に中身を貼り付けて実行する
#   ・シェルフに登録する：
#         import sys; sys.path.insert(0, r'このファイルのあるフォルダ')
#         import motioncheck3d_poselines; motioncheck3d_poselines.show()
#     ウインドウを出さずに切り替えるとき：
#         motioncheck3d_poselines.set_part('spine', True)     # 背骨を出す
#         motioncheck3d_poselines.toggle_part('armL')         # 左腕を切り替える
#         motioncheck3d_poselines.clear()                     # 全部消す
#     部位の名前： girdle（腰・肩） spine（背骨） armL armR legL legR
#
# 対象：Maya 2022 以降（Python 3）。
# ======================================================================
from __future__ import print_function

import re

import maya.cmds as cmds

# ---------------------------------------------------------------- 設定
# 線の太さ（ピクセル）。ウインドウのスライダーで変えられる
LINE_WIDTH = 6.0
# True: メッシュに隠れないよう、いつも手前に描く
ALWAYS_ON_TOP = True

TITLE = u'MotionCheck 3D 姿勢ライン'
WINDOW = 'motioncheck3dPoseLinesWindow'
GROUP = 'motioncheck3d_poseLines'

RED = (0.898, 0.220, 0.180)
BLUE = (0.184, 0.482, 1.0)
GREEN = (0.208, 0.769, 0.416)
YELLOW = (0.949, 0.714, 0.122)

# (key, 表示名, 色)
PARTS = (
    ('girdle', u'腰・肩', RED),
    ('spine', u'背骨', BLUE),
    ('armL', u'左腕', GREEN),
    ('armR', u'右腕', YELLOW),
    ('legL', u'左足', GREEN),
    ('legR', u'右足', YELLOW),
)
_PART_LABEL = dict((key, label) for key, label, _color in PARTS)
_PART_COLOR = dict((key, color) for key, _label, color in PARTS)


# ====================================================================
# 骨を名前から探す（MotionCheck 3D の ik.js / poseGuide.js と同じ決め方）
#
# ここは Maya に依らない。bones は [(名前, 親の番号 または None), ...]。
# 返すのは、部位ごとの「線」の一覧。線は骨の番号を順に並べたもの。
#   {'girdle': [[左もも, 右もも], [左肩, 右肩]], 'spine': [[腰, ..., 首元]],
#    'armL': [[上腕, 前腕, 手]], ...}   見つからない部位は入らない
# ====================================================================
_END_PATTERN = {
    'arm': (re.compile(u'hand|wrist|手首|手', re.I),
            re.compile(u'finger|thumb|index|middle|ring|pinky|little|指|twist|roll|share|weapon|prop', re.I)),
    'leg': (re.compile(u'foot|ankle|足首|足', re.I),
            re.compile(u'toe|ball|指|つま先|twist|roll|share|heel', re.I)),
}
_HELPER = re.compile(u'twist|roll|share', re.I)        # ねじり用の補助骨。鎖をたどるときは飛ばす
_CONTROL = re.compile(u'(^|[^a-z])(ik|fk|pole|ctrl|tweak|target)([^a-z]|$)', re.I)   # リグの操作用の骨
_HIP = (re.compile(u'hip|pelvis|腰', re.I), re.compile(u'twist|roll|share', re.I))
_NECK = (re.compile(u'neck|首', re.I), re.compile(u'share', re.I))
_LIMBS = (('armL', 'arm', 'L'), ('armR', 'arm', 'R'), ('legL', 'leg', 'L'), ('legR', 'leg', 'R'))


def _plain(name):
    u"""パスとネームスペースを取った名前"""
    return name.rsplit('|', 1)[-1].rsplit(':', 1)[-1]


def _base(name):
    u"""同じ骨の分割（.001 など）や、リグの接頭辞（DEF- など）を取った名前"""
    name = re.sub(r'^(DEF|ORG|MCH)[-_]', '', _plain(name))
    return re.sub(r'[._]\d+$', '', name)


def side_of(name):
    u"""骨の名前から左右を読む。分からなければ None"""
    name = _plain(name)
    if re.search(u'left|左', name, re.I):
        return 'L'
    if re.search(u'right|右', name, re.I):
        return 'R'
    # _L / L_ / .L のように、区切りで分かれた 1 文字
    if re.search(r'(^|[^a-zA-Z])[lL]([^a-zA-Z]|$)', name):
        return 'L'
    if re.search(r'(^|[^a-zA-Z])[rR]([^a-zA-Z]|$)', name):
        return 'R'
    # LHand / handL のように、大文字 1 文字が付いている
    if re.search(r'^[lL](?=[A-Z])', name) or re.search(r'[a-z0-9]L$', name):
        return 'L'
    if re.search(r'^[rR](?=[A-Z])', name) or re.search(r'[a-z0-9]R$', name):
        return 'R'
    return None


def detect_chains(bones):
    names = [_plain(name) for name, _parent in bones]
    parents = [parent for _name, parent in bones]
    count = len(bones)

    def depth(i):
        d = 0
        while parents[i] is not None:
            i = parents[i]
            d += 1
        return d

    def ancestors(i):
        i = parents[i]
        while i is not None:
            yield i
            i = parents[i]

    def is_ancestor(a, node):
        return a == node or a in ancestors(node)

    def parent_bone(i):
        u"""名前の違う、いちばん近い親（補助骨と、同じ骨の分割は飛ばす）。分割された骨は付け根側を返す"""
        for p in ancestors(i):
            if _base(names[p]) == _base(names[i]) or _HELPER.search(names[p]):
                continue
            while parents[p] is not None and _base(names[parents[p]]) == _base(names[p]):
                p = parents[p]
            return p
        return None

    def shallowest(pattern, skip):
        found = [i for i in range(count) if pattern.search(names[i]) and not skip.search(names[i])]
        return min(found, key=lambda i: (depth(i), i)) if found else None

    def common_ancestor(a, b):
        for p in [a] + list(ancestors(a)):
            if is_ancestor(p, b):
                return p
        return None

    # 腕・足：先端（手 / 足首）を名前で見つけ、その親 2 つを鎖にする
    limbs = {}
    for key, kind, side in _LIMBS:
        hit, skip = _END_PATTERN[kind]
        ends = [i for i in range(count)
                if hit.search(names[i]) and not skip.search(names[i]) and side_of(names[i]) == side]
        plain = [i for i in ends if not _CONTROL.search(names[i])]
        for end in sorted(plain or ends, key=lambda i: (depth(i), i)):
            lower = parent_bone(end)
            upper = parent_bone(lower) if lower is not None else None
            if lower is not None and upper is not None:
                limbs[key] = [upper, lower, end]
                break

    lines = {}
    for key in ('armL', 'armR', 'legL', 'legR'):
        if key in limbs:
            lines[key] = [limbs[key]]

    girdle = []
    if 'legL' in limbs and 'legR' in limbs:
        girdle.append([limbs['legL'][0], limbs['legR'][0]])
    if 'armL' in limbs and 'armR' in limbs:
        girdle.append([limbs['armL'][0], limbs['armR'][0]])
    if girdle:
        lines['girdle'] = girdle

    # 背骨：首元（無ければ、両腕の付け根の共通の親）から親をたどり、腰で止める
    hip = shallowest(*_HIP)
    top = shallowest(*_NECK)
    if top is None and 'armL' in limbs and 'armR' in limbs:
        top = common_ancestor(limbs['armL'][0], limbs['armR'][0])
    legs = 'legL' in limbs and 'legR' in limbs
    if top is not None:
        spine = [top]
        for p in ancestors(top):
            if _HELPER.search(names[p]):
                continue
            spine.append(p)
            if p == hip:
                break
            if hip is None and legs and is_ancestor(p, limbs['legL'][0]) and is_ancestor(p, limbs['legR'][0]):
                break
            if hip is not None and 'legL' in limbs and is_ancestor(p, limbs['legL'][0]) and not is_ancestor(hip, p):
                break
        if len(spine) >= 2:
            lines['spine'] = [spine[::-1]]
    return lines


# ====================================================================
# Maya：対象のスケルトン
# ====================================================================
def _long(node):
    found = cmds.ls(node, long=True) or []
    return found[0] if found else node


def _uuid(node):
    found = cmds.ls(node, uuid=True) or []
    return found[0] if found else ''


def _root_joint(joint_path):
    u"""そのジョイントの上にある、一番上のジョイント"""
    parts = joint_path.split('|')[1:]
    for i in range(1, len(parts) + 1):
        candidate = '|' + '|'.join(parts[:i])
        if cmds.nodeType(candidate) == 'joint':
            return candidate
    return joint_path


def _roots_of(node):
    u"""選んだもの 1 つから、スケルトンのルートジョイントを探す"""
    node = _long(node)
    if cmds.nodeType(node) == 'joint':
        return [_root_joint(node)]
    roots = []
    # メッシュ（またはその上のグループ）なら、スキンのインフルエンスから
    shapes = cmds.listRelatives(node, allDescendents=True, type='mesh', fullPath=True) or []
    if cmds.nodeType(node) == 'mesh':
        shapes.append(node)
    for shape in shapes:
        for skin in cmds.ls(cmds.listHistory(shape) or [], type='skinCluster') or []:
            for joint in cmds.ls(cmds.skinCluster(skin, q=True, influence=True) or [], long=True, type='joint') or []:
                root = _root_joint(joint)
                if root not in roots:
                    roots.append(root)
    # グループなら、その下のジョイントから
    for joint in cmds.listRelatives(node, allDescendents=True, type='joint', fullPath=True) or []:
        root = _root_joint(joint)
        if root not in roots:
            roots.append(root)
    return roots


def target_roots():
    u"""対象のスケルトンのルートジョイント。(一覧, 選択から決めたか)"""
    roots = []
    selection = cmds.ls(selection=True, long=True) or []
    for node in selection:
        if GROUP in node.split('|'):
            continue                        # 線そのものを選んでいるときは数えない
        for root in _roots_of(node):
            if root not in roots:
                roots.append(root)
    if roots:
        return roots, True
    for joint in cmds.ls(type='joint', long=True) or []:
        root = _root_joint(joint)
        if root not in roots:
            roots.append(root)
    return roots, False


def _character_name(root):
    short = root.rsplit('|', 1)[-1]
    if ':' in short:
        return short.rsplit(':', 1)[0]
    parts = root.split('|')
    return parts[1] if len(parts) > 2 else short


_chain_cache = {}


def chains_for(root):
    u"""そのスケルトンの線。{部位: [[ジョイントのパス, ...], ...]}"""
    joints = [root] + (cmds.listRelatives(root, allDescendents=True, type='joint', fullPath=True) or [])
    joints.sort(key=lambda p: (p.count('|'), p))
    key = tuple(joints)
    cached = _chain_cache.get(root)
    if cached and cached[0] == key:
        return cached[1]
    index = dict((path, i) for i, path in enumerate(joints))
    bones = []
    for path in joints:
        parent = path.rsplit('|', 1)[0]
        while parent and parent not in index:           # 途中にグループが挟まっていてもよい
            parent = parent.rsplit('|', 1)[0]
        bones.append((path, index.get(parent)))
    lines = dict((part, [[joints[i] for i in line] for line in found])
                 for part, found in detect_chains(bones).items())
    _chain_cache[root] = (key, lines)
    return lines


# ====================================================================
# Maya：線を作る / 消す
# ====================================================================
def _group(create=True):
    if cmds.objExists('|' + GROUP):
        return '|' + GROUP
    if not create:
        return None
    group = cmds.group(empty=True, world=True, name=GROUP)
    for attr in ('translate', 'rotate', 'scale'):
        for axis in 'XYZ':
            cmds.setAttr('{0}.{1}{2}'.format(group, attr, axis), lock=True)
    return '|' + GROUP


def _curves(root=None, part=None):
    u"""作ってある線（カーブのトランスフォーム）。root / part で絞る"""
    group = _group(create=False)
    if not group:
        return []
    root_id = _uuid(root) if root else None
    found = []
    for node in cmds.listRelatives(group, children=True, type='transform', fullPath=True) or []:
        if not cmds.attributeQuery('mcPosePart', node=node, exists=True):
            continue
        if part and cmds.getAttr(node + '.mcPosePart') != part:
            continue
        if root_id and cmds.getAttr(node + '.mcPoseRoot') != root_id:
            continue
        found.append(node)
    return found


def _delete_curves(curves):
    for curve in curves:
        helpers = []
        for shape in cmds.listRelatives(curve, shapes=True, fullPath=True) or []:
            helpers.extend(cmds.listConnections(shape, source=True, destination=False,
                                                type='pointMatrixMult') or [])
        nodes = [n for n in set(helpers) if cmds.objExists(n)]
        if nodes:
            cmds.delete(nodes)
        if cmds.objExists(curve):
            cmds.delete(curve)
    group = _group(create=False)
    if group and not cmds.listRelatives(group, children=True):
        cmds.delete(group)


def _style(shape, color, width, on_top):
    cmds.setAttr(shape + '.overrideEnabled', True)
    cmds.setAttr(shape + '.overrideRGBColors', True)
    cmds.setAttr(shape + '.overrideColorRGB', color[0], color[1], color[2])
    # 太さと「いつも手前」は、古い Maya には無いアトリビュート。無ければ細い線のまま出す
    for attr, value in (('lineWidth', width), ('alwaysDrawOnTop', on_top)):
        try:
            cmds.setAttr('{0}.{1}'.format(shape, attr), value)
        except (RuntimeError, ValueError):
            pass


def _make_curve(root, part, joints, index, width, on_top):
    char = re.sub(r'[^0-9A-Za-z_]+', '_', _character_name(root)).strip('_') or 'character'
    name = 'mcPose_{0}_{1}{2}'.format(char, part, index + 1 if index else '')
    points = [cmds.xform(j, q=True, worldSpace=True, translation=True) for j in joints]
    curve = cmds.curve(degree=1, point=points, knot=list(range(len(points))), name=name)
    curve = cmds.parent(curve, _group())[0]
    curve = _long(curve)
    cmds.addAttr(curve, longName='mcPosePart', dataType='string')
    cmds.setAttr(curve + '.mcPosePart', part, type='string')
    cmds.addAttr(curve, longName='mcPoseRoot', dataType='string')
    cmds.setAttr(curve + '.mcPoseRoot', _uuid(root), type='string')
    shape = cmds.listRelatives(curve, shapes=True, fullPath=True)[0]
    # カーブの各点を、骨のワールド位置につなぐ（グループは原点にあるので、ワールド位置がそのまま点の位置）
    for i, joint in enumerate(joints):
        node = cmds.createNode('pointMatrixMult', name='{0}_pos{1}'.format(name, i + 1), skipSelect=True)
        cmds.connectAttr(joint + '.worldMatrix[0]', node + '.inMatrix')
        cmds.connectAttr(node + '.output', '{0}.controlPoints[{1}]'.format(shape, i))
    _style(shape, _PART_COLOR[part], width, on_top)
    return curve


def _apply(roots, part, on, width=None, on_top=None):
    u"""roots の part を出す / 消す。出せなかったキャラクター名の一覧を返す"""
    width = LINE_WIDTH if width is None else width
    on_top = ALWAYS_ON_TOP if on_top is None else on_top
    missing = []
    selection = cmds.ls(selection=True, long=True) or []
    cmds.undoInfo(openChunk=True, chunkName='motioncheck3d_poseLines')
    try:
        for root in roots:
            _delete_curves(_curves(root, part))
            if not on:
                continue
            lines = chains_for(root).get(part)
            if not lines:
                missing.append(_character_name(root))
                continue
            for i, joints in enumerate(lines):
                _make_curve(root, part, joints, i, width, on_top)
        keep = [n for n in selection if cmds.objExists(n)]
        if keep:
            cmds.select(keep, replace=True)
        else:
            cmds.select(clear=True)
    finally:
        cmds.undoInfo(closeChunk=True)
    return missing


def is_on(part, roots=None):
    u"""対象の全部に、その部位の線が出ているか"""
    if roots is None:
        roots = target_roots()[0]
    return bool(roots) and all(_curves(root, part) for root in roots)


def set_part(part, on=True, roots=None):
    u"""部位を出す / 消す。part は girdle / spine / armL / armR / legL / legR"""
    if part not in _PART_LABEL:
        raise ValueError('unknown part: {0}'.format(part))
    if roots is None:
        roots = target_roots()[0]
    return _apply(roots, part, on)


def toggle_part(part, roots=None):
    if roots is None:
        roots = target_roots()[0]
    return set_part(part, not is_on(part, roots), roots)


def clear():
    u"""シーンの姿勢ラインを全部消す"""
    cmds.undoInfo(openChunk=True, chunkName='motioncheck3d_poseLines_clear')
    try:
        _delete_curves(_curves())
    finally:
        cmds.undoInfo(closeChunk=True)


def restyle(width=None, on_top=None):
    u"""出ている線の太さ・「いつも手前」をまとめて変える"""
    for curve in _curves():
        for shape in cmds.listRelatives(curve, shapes=True, fullPath=True) or []:
            for attr, value in (('lineWidth', width), ('alwaysDrawOnTop', on_top)):
                if value is None:
                    continue
                try:
                    cmds.setAttr('{0}.{1}'.format(shape, attr), value)
                except (RuntimeError, ValueError):
                    pass


# ====================================================================
# ウインドウ
# ====================================================================
_ui = {}


def _target_text(roots, from_selection):
    if not roots:
        return u'対象：スケルトンがありません'
    names = [_character_name(r) for r in roots]
    shown = u'、'.join(names[:3]) + (u' ほか' if len(names) > 3 else u'')
    return u'対象：{0}（{1}）'.format(u'選んでいるキャラクター' if from_selection else u'シーンの全部', shown)


def _refresh(*_args):
    if not cmds.window(WINDOW, exists=True):
        return
    roots, from_selection = target_roots()
    cmds.text(_ui['target'], e=True, label=_target_text(roots, from_selection))
    for part, _label, _color in PARTS:
        cmds.checkBox(_ui[part], e=True, value=is_on(part, roots), enable=bool(roots))


def _status(message):
    if cmds.window(WINDOW, exists=True):
        cmds.text(_ui['status'], e=True, label=message)


def _on_part(part, value):
    roots = target_roots()[0]
    width = cmds.floatSliderGrp(_ui['width'], q=True, value=True)
    on_top = cmds.checkBox(_ui['onTop'], q=True, value=True)
    missing = _apply(roots, part, bool(value), width, on_top)
    if missing:
        _status(u'{0} の骨が見つかりません：{1}'.format(_PART_LABEL[part], u'、'.join(missing)))
    else:
        _status(u'{0}を{1}'.format(_PART_LABEL[part], u'表示しました' if value else u'消しました'))
    _refresh()


def _on_all(value):
    roots = target_roots()[0]
    width = cmds.floatSliderGrp(_ui['width'], q=True, value=True)
    on_top = cmds.checkBox(_ui['onTop'], q=True, value=True)
    notes = []
    cmds.undoInfo(openChunk=True, chunkName='motioncheck3d_poseLines_all')
    try:
        for part, label, _color in PARTS:
            missing = _apply(roots, part, value, width, on_top)
            if missing:
                notes.append(u'{0}（{1}）'.format(label, u'、'.join(missing)))
    finally:
        cmds.undoInfo(closeChunk=True)
    if notes:
        _status(u'骨が見つからない部位：' + u' / '.join(notes))
    else:
        _status(u'全部表示しました' if value else u'全部消しました')
    _refresh()


def show():
    u"""ウインドウを開く"""
    if cmds.window(WINDOW, exists=True):
        cmds.deleteUI(WINDOW)
    cmds.window(WINDOW, title=TITLE, sizeable=True, widthHeight=(300, 330))
    cmds.columnLayout(adjustableColumn=True, rowSpacing=4, columnOffset=('both', 8))
    cmds.separator(height=4, style='none')
    _ui['target'] = cmds.text(label='', align='left')
    cmds.text(label=u'（何も選んでいなければ全部。選ぶと、そのキャラクターだけ）', align='left', enable=False)
    cmds.separator(height=6)
    for part, label, color in PARTS:
        cmds.rowLayout(numberOfColumns=2, columnWidth2=(18, 240), adjustableColumn=2)
        cmds.canvas(rgbValue=color, width=14, height=14)
        _ui[part] = cmds.checkBox(label=label, value=False,
                                  changeCommand=lambda value, part=part: _on_part(part, value))
        cmds.setParent('..')
    cmds.separator(height=6)
    cmds.rowLayout(numberOfColumns=2, adjustableColumn=1, columnAttach2=('both', 'both'))
    cmds.button(label=u'全部表示', command=lambda *_a: _on_all(True))
    cmds.button(label=u'全部消す', command=lambda *_a: _on_all(False))
    cmds.setParent('..')
    cmds.separator(height=6)
    _ui['width'] = cmds.floatSliderGrp(label=u'太さ', field=True, minValue=1, maxValue=20, value=LINE_WIDTH,
                                       precision=1, columnWidth3=(34, 44, 120),
                                       changeCommand=lambda value: restyle(width=value),
                                       dragCommand=lambda value: restyle(width=value))
    _ui['onTop'] = cmds.checkBox(label=u'いつも手前に表示（メッシュに隠れない）', value=ALWAYS_ON_TOP,
                                 changeCommand=lambda value: restyle(on_top=bool(value)))
    cmds.separator(height=6)
    _ui['status'] = cmds.text(label='', align='left', wordWrap=True)
    cmds.setParent('..')
    # 選択が変わったら、対象とチェックを読み直す（ウインドウを閉じると止まる）
    cmds.scriptJob(event=['SelectionChanged', _refresh], parent=WINDOW)
    cmds.showWindow(WINDOW)
    _refresh()


def onMayaDroppedPythonFile(*_args):
    u"""Maya のビューにドラッグ＆ドロップしたときに呼ばれる"""
    show()


if __name__ == '__main__':
    show()
