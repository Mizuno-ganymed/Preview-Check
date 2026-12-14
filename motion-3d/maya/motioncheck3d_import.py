# -*- coding: utf-8 -*-
# ======================================================================
# MotionCheck 3D で直した動きを、Maya に戻す
#
# MotionCheck 3D のカーブエディタの「編集を保存」で作った JSON（〜_motion.json）を
# 読み込んで、直した分を Maya の **アニメーションレイヤ（加算）** として入れます。
#
#   ・元のキーには手を付けません。直した分は、新しいレイヤ「MotionCheck3D_edit」に
#     1 フレームごとの差分のキーとして入ります（レイヤをミュート・削除すれば元どおり）
#   ・「元のカーブ」を直した分も、「レイヤ（差分）」で足した分も、同じレイヤにまとめて入ります
#   ・もう一度読み込むと、前に作った「MotionCheck3D_edit」は作り直します
#
# 当てる相手は、FBX に書き出したときと **同じ名前のノード**（ジョイント、カメラ、
# カメラの親のロケーターなど）です。
#
#   ※ コントローラーリグで動かしているキャラクターでは、ジョイントはリグが動かしています。
#     ジョイントにレイヤを足しても、リグ（コンストレイントなど）に上書きされて効かないことが
#     あります。カメラやロケーターのように、直接キーを打っているノードに向いています。
#
# 使い方（どれでも）
#   ・このファイルを Maya のビューにドラッグ＆ドロップする → JSON を選ぶ
#   ・スクリプトエディタ（Python）に中身を貼り付けて実行する
#   ・ダイアログを出さずに：  import motioncheck3d_import; motioncheck3d_import.run(r'D:/out/shot_motion.json')
#
# 対象：Maya 2022 以降（Python 3）
# ======================================================================
from __future__ import print_function

import io
import json
import math
import re
import traceback

try:                                    # Maya の外（動作確認）でも読み込めるように
    import maya.cmds as cmds
    import maya.mel as mel
except ImportError:                     # pragma: no cover
    cmds = None
    mel = None

# ---------------------------------------------------------------- 設定
# 作るアニメーションレイヤの名前
LAYER_NAME = 'MotionCheck3D_edit'
# JSON の時刻（秒 × シーンの FPS）に足すフレーム数。ふつうは 0 のまま
FRAME_OFFSET = 0
# これより小さい差分（移動は単位、回転は度、焦点距離は mm）は「変えていない」とみなす
TOLERANCE = 1e-4

MOTION_EDIT_TYPE = 'motioncheck3d-motion-edit'

_TIME_UNITS = {
    'game': 15.0, 'film': 24.0, 'pal': 25.0, 'ntsc': 30.0, 'show': 48.0,
    'palf': 50.0, 'ntscf': 60.0,
}
_ROTATE_ORDERS = ['xyz', 'yzx', 'zxy', 'xzy', 'yxz', 'zyx']     # rotateOrder の番号順

# 接線の種類（MotionCheck 3D の curves.js と同じ番号）
TAN_AUTO, TAN_SPLINE, TAN_LINEAR, TAN_FLAT, TAN_STEP, TAN_FREE = range(6)


class EditError(Exception):
    u"""利用者に見せる失敗"""


# ====================================================================
# カーブの計算（MotionCheck 3D の curves.js と同じ式）
# ====================================================================
def _key_slope(ch, k, side):
    T = ch['times']
    V = ch['values']
    n = len(T)
    tan = ch.get('tan')
    kind = tan[k] if tan else TAN_SPLINE
    if kind in (TAN_FLAT, TAN_STEP):
        return 0.0
    if kind == TAN_FREE:
        return ch['slope'][k]
    if kind == TAN_LINEAR:
        j = k + side
        if j < 0 or j >= n:
            return 0.0
        return (V[j] - V[k]) / max(abs(T[j] - T[k]), 1e-9) * side
    a = max(k - 1, 0)
    b = min(k + 1, n - 1)
    if kind == TAN_AUTO:
        if a == k or b == k:
            return 0.0
        if (V[k] - V[a]) * (V[b] - V[k]) <= 0:
            return 0.0
    return (V[b] - V[a]) / max(T[b] - T[a], 1e-9)


def eval_channel(ch, t):
    u"""チャンネルの、時刻 t（秒）の値。キーが無ければ 0"""
    if not ch:
        return 0.0
    T = ch['times']
    V = ch['values']
    n = len(T)
    if not n:
        return 0.0
    if t <= T[0]:
        return V[0]
    if t >= T[n - 1]:
        return V[n - 1]
    lo, hi = 0, n - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if T[mid] <= t:
            lo = mid
        else:
            hi = mid
    if t == T[lo]:
        return V[lo]
    tan = ch.get('tan')
    if tan and tan[lo] == TAN_STEP:
        return V[lo]
    h = T[hi] - T[lo]
    u = (t - T[lo]) / h
    u2 = u * u
    u3 = u2 * u
    return ((2 * u3 - 3 * u2 + 1) * V[lo] + (u3 - 2 * u2 + u) * h * _key_slope(ch, lo, 1)
            + (-2 * u3 + 3 * u2) * V[hi] + (u3 - u2) * h * _key_slope(ch, hi, -1))


# ====================================================================
# 回転の計算
#   行列は 3x3、縦ベクトルに左から掛ける書き方（three.js と同じ）。
#   オイラー角の順番も three.js の書き方：'XYZ' は M = Rx・Ry・Rz（Z → Y → X の順に回す）。
#   Maya の rotateOrder「xyz」は X → Y → Z の順に回すので、three.js の書き方では 'ZYX'。
# ====================================================================
def _mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def _transpose(a):
    return [[a[j][i] for j in range(3)] for i in range(3)]


def _axis_matrix(axis, angle):
    c, s = math.cos(angle), math.sin(angle)
    if axis == 'X':
        return [[1, 0, 0], [0, c, -s], [0, s, c]]
    if axis == 'Y':
        return [[c, 0, s], [0, 1, 0], [-s, 0, c]]
    return [[c, -s, 0], [s, c, 0], [0, 0, 1]]


def euler_to_matrix(deg, order):
    u"""deg = (x, y, z) 度。order は three.js の書き方（'XYZ' など）"""
    m = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    for axis in order:
        m = _mul(m, _axis_matrix(axis, math.radians(deg['XYZ'.index(axis)])))
    return m


def matrix_to_euler(m, order):
    u"""three.js の Euler.setFromRotationMatrix と同じ。度で返す"""
    clamp = lambda v: max(-1.0, min(1.0, v))
    m11, m12, m13 = m[0]
    m21, m22, m23 = m[1]
    m31, m32, m33 = m[2]
    if order == 'XYZ':
        y = math.asin(clamp(m13))
        if abs(m13) < 0.9999999:
            x, z = math.atan2(-m23, m33), math.atan2(-m12, m11)
        else:
            x, z = math.atan2(m32, m22), 0.0
    elif order == 'YXZ':
        x = math.asin(-clamp(m23))
        if abs(m23) < 0.9999999:
            y, z = math.atan2(m13, m33), math.atan2(m21, m22)
        else:
            y, z = math.atan2(-m31, m11), 0.0
    elif order == 'ZXY':
        x = math.asin(clamp(m32))
        if abs(m32) < 0.9999999:
            y, z = math.atan2(-m31, m33), math.atan2(-m12, m22)
        else:
            y, z = 0.0, math.atan2(m21, m11)
    elif order == 'ZYX':
        y = math.asin(-clamp(m31))
        if abs(m31) < 0.9999999:
            x, z = math.atan2(m32, m33), math.atan2(m21, m11)
        else:
            x, z = 0.0, math.atan2(-m12, m22)
    elif order == 'YZX':
        z = math.asin(clamp(m21))
        if abs(m21) < 0.9999999:
            x, y = math.atan2(-m23, m22), math.atan2(-m31, m11)
        else:
            x, y = 0.0, math.atan2(m13, m33)
    elif order == 'XZY':
        z = math.asin(-clamp(m12))
        if abs(m12) < 0.9999999:
            x, y = math.atan2(m32, m22), math.atan2(m13, m11)
        else:
            x, y = math.atan2(-m23, m33), 0.0
    else:
        raise ValueError('unknown rotation order: {0}'.format(order))
    return [math.degrees(x), math.degrees(y), math.degrees(z)]


def closest_euler(deg, order, near):
    u"""同じ向きを表すオイラー角のうち、near にいちばん近いもの（360 度の回り込みも含めて）"""
    mid = 'XYZ'.index(order[1])
    wrap = lambda v, ref: v - round((v - ref) / 360.0) * 360.0
    a = [wrap(v, near[i]) for i, v in enumerate(deg)]
    b = [wrap((180.0 - v) if i == mid else (v + 180.0), near[i]) for i, v in enumerate(deg)]
    dist = lambda c: sum(abs(c[i] - near[i]) for i in range(3))
    return b if dist(b) < dist(a) - 1e-6 else a


def maya_order_to_three(maya_order):
    u"""Maya の rotateOrder（'xyz' など）を three.js の書き方にする"""
    return maya_order.upper()[::-1]


# ====================================================================
# JSON から「フレームごとの差分」を作る
# ====================================================================
def _group(channels, ids):
    return [channels.get(i) for i in ids]


def _has_keys(chs):
    return any(c and c.get('times') for c in chs)


class NodeEdit(object):
    u"""ノード 1 つ分の編集（元のカーブの直しと、レイヤの差分）"""

    def __init__(self, name):
        self.name = name
        self.order = 'XYZ'
        self.base = {}          # id -> {'times', 'values', 'orig': {'times', 'values'}}
        self.layer = {}         # id -> {'times', 'values', 'tan', 'slope'}

    def groups(self):
        out = []
        for g, ids in (('pos', ('tx', 'ty', 'tz')), ('rot', ('rx', 'ry', 'rz')), ('lens', ('fl',))):
            if _has_keys(_group(self.base, ids)) or _has_keys(_group(self.layer, ids)):
                out.append(g)
        return out

    def key_times(self):
        times = []
        for chs in (self.base, self.layer):
            for c in chs.values():
                times.extend(c.get('times') or [])
        return times

    # ---- 移動・焦点距離：足す量 ----
    def add_delta(self, cid, t, weight):
        d = 0.0
        b = self.base.get(cid)
        if b and b.get('orig'):
            d += eval_channel(b, t) - eval_channel(b['orig'], t)
        d += weight * eval_channel(self.layer.get(cid), t)
        return d

    # ---- 回転：元の向きに、右から掛ける回転（そのノードの軸での回転） ----
    def rot_delta(self, t, weight):
        m = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
        ids = ('rx', 'ry', 'rz')
        b = _group(self.base, ids)
        if all(c and c.get('orig') for c in b):
            new = euler_to_matrix([eval_channel(c, t) for c in b], self.order)
            old = euler_to_matrix([eval_channel(c['orig'], t) for c in b], self.order)
            m = _mul(_transpose(old), new)
        off = [weight * eval_channel(c, t) for c in _group(self.layer, ids)]
        if any(abs(v) > 1e-12 for v in off):
            m = _mul(m, euler_to_matrix(off, self.order))
        return m


def read_edits(data):
    u"""JSON の中身から、{モデル名: [NodeEdit, ...]} を作る"""
    if not isinstance(data, dict) or data.get('type') != MOTION_EDIT_TYPE:
        raise EditError(u'MotionCheck 3D の「編集を保存」で作った JSON ではありません。')
    out = []
    for actor in data.get('actors') or []:
        nodes = {}
        for kind in ('base', 'layer'):
            for entry in actor.get(kind) or []:
                name = entry.get('node')
                if not name:
                    continue
                edit = nodes.setdefault(name, NodeEdit(name))
                edit.order = entry.get('order') or edit.order
                getattr(edit, kind).update(entry.get('channels') or {})
        out.append((actor.get('name') or '', list(nodes.values())))
    return out


def old_format_nodes(edits):
    u"""「元のカーブ」の直しがあるのに、直す前のキー（orig）が入っていないノードの名前"""
    names = []
    for _actor, nodes in edits:
        for n in nodes:
            if any(not c.get('orig') for c in n.base.values()):
                names.append(n.name)
    return names


# ====================================================================
# Maya 側
# ====================================================================
def _dialog(message, buttons=None):
    buttons = buttons or [u'閉じる']
    print(message)
    if cmds.about(batch=True):
        return buttons[0]
    return cmds.confirmDialog(title='MotionCheck 3D', message=message, button=buttons,
                              defaultButton=buttons[0], cancelButton=buttons[-1],
                              dismissString=buttons[-1])


def _scene_fps():
    unit = cmds.currentUnit(q=True, time=True)
    if unit in _TIME_UNITS:
        return _TIME_UNITS[unit]
    found = re.match(r'^([0-9.]+)fps$', unit or '')
    if found:
        return float(found.group(1))
    try:
        return float(mel.eval('currentTimeUnitToFPS'))
    except RuntimeError:
        return 30.0


def _sanitize(name):
    u"""three.js（FBXLoader）がノード名にする変換と同じ：空白は _、[ ] . : / は消す"""
    return re.sub(r'[\[\]\.:/]', '', re.sub(r'\s', '_', name))


def _node_table():
    u"""{FBX での名前: [Maya のノード（フルパス）, ...]}"""
    table = {}
    for path in cmds.ls(type='transform', long=True) or []:
        short = path.split('|')[-1]
        for key in {_sanitize(short), _sanitize(short.split(':')[-1])}:
            table.setdefault(key, []).append(path)
    return table


def _find_node(table, name):
    u"""JSON の名前から Maya のノードを探す。(ノード, 同名がほかにもあったか)"""
    hits = table.get(name)
    if not hits:
        # ビューアは、同じ名前のノードの 2 つ目以降に _2, _3 … を付ける
        found = re.match(r'^(.*)_(\d+)$', name)
        if found and table.get(found.group(1)):
            same = table[found.group(1)]
            index = int(found.group(2)) - 1
            if 0 <= index < len(same):
                return same[index], False
        return None, False
    return hits[0], len(hits) > 1


def _focal_plug(node):
    shapes = cmds.listRelatives(node, shapes=True, type='camera', fullPath=True) or []
    return shapes[0] + '.focalLength' if shapes else None


def _remove_old_layer():
    if cmds.objExists(LAYER_NAME) and cmds.nodeType(LAYER_NAME) == 'animLayer':
        cmds.delete(LAYER_NAME)
        return True
    return False


def _frame_range(fps, times):
    start = cmds.playbackOptions(q=True, animationStartTime=True)
    end = cmds.playbackOptions(q=True, animationEndTime=True)
    if times:
        start = min(start, min(times) * fps + FRAME_OFFSET)
        end = max(end, max(times) * fps + FRAME_OFFSET)
    return int(math.floor(start)), int(math.ceil(end))


def _collect(node, edit, fps, weight, frames):
    u"""ノード 1 つ分の、アトリビュートごとの差分 {plug: [(frame, delta), ...]} を作る。

    いまの Maya の値を読むので、レイヤを作る前に呼ぶこと。
    """
    out = {}
    groups = edit.groups()

    if 'pos' in groups:
        for cid, attr in (('tx', 'translateX'), ('ty', 'translateY'), ('tz', 'translateZ')):
            keys = [(f, edit.add_delta(cid, (f - FRAME_OFFSET) / fps, weight)) for f in frames]
            out[node + '.' + attr] = keys

    if 'lens' in groups:
        plug = _focal_plug(node)
        if plug:
            out[plug] = [(f, edit.add_delta('fl', (f - FRAME_OFFSET) / fps, weight)) for f in frames]

    if 'rot' in groups:
        order = maya_order_to_three(_ROTATE_ORDERS[cmds.getAttr(node + '.rotateOrder')])
        # rotateAxis は X → Y → Z の順に回す決まり。ほとんどのノードでは 0
        ra = euler_to_matrix(list(cmds.getAttr(node + '.rotateAxis')[0]), 'ZYX')
        ra_inv = _transpose(ra)
        keys = [[], [], []]
        for f in frames:
            cur = [cmds.getAttr(node + '.rotate' + ax, time=f) for ax in 'XYZ']
            delta = edit.rot_delta((f - FRAME_OFFSET) / fps, weight)
            # Maya のローカル回転は「ジョイントの方向・rotate・rotateAxis」の順に重なる。
            # いちばん内側（そのノードの軸）で delta を掛けると、rotate は R・(RA・delta・RA^-1) になる
            new = _mul(euler_to_matrix(cur, order), _mul(ra, _mul(delta, ra_inv)))
            target = closest_euler(matrix_to_euler(new, order), order, cur)
            for i in range(3):
                keys[i].append((f, target[i] - cur[i]))
        for i, ax in enumerate('XYZ'):
            out[node + '.rotate' + ax] = keys[i]

    # 変えていないアトリビュートは入れない
    return dict((plug, keys) for plug, keys in out.items()
                if any(abs(d) > TOLERANCE for _f, d in keys))


def _trim(keys):
    u"""差分 0 が続くところは、変わり目のキーだけ残す（前後は 0 のキーで挟む）"""
    n = len(keys)
    live = [abs(d) > TOLERANCE for _f, d in keys]
    keep = []
    for i in range(n):
        if live[i] or (i > 0 and live[i - 1]) or (i < n - 1 and live[i + 1]) or i in (0, n - 1):
            keep.append(keys[i])
    return keep


def apply_edits(data):
    u"""JSON の中身をシーンに入れる。結果（辞書）を返す"""
    edits = read_edits(data)
    old = old_format_nodes(edits)
    if old:
        raise EditError(
            u'この JSON には、直す前のキーが入っていません（古い形式）。\n'
            u'MotionCheck 3D で読み込み直して、もう一度「編集を保存」してください。\n'
            u'対象: {0}'.format(u', '.join(old[:5])))

    fps = _scene_fps()
    weight = 1.0
    if data.get('layerEnabled') is False:
        weight = 0.0
    elif isinstance(data.get('layerWeight'), (int, float)):
        weight = float(data['layerWeight'])

    result = {'layer': LAYER_NAME, 'nodes': [], 'missing': [], 'ambiguous': [], 'failed': [],
              'keys': 0, 'fps': fps, 'replaced': False, 'weight': weight}

    cmds.undoInfo(openChunk=True, chunkName='MotionCheck3D import')
    try:
        # 前に入れたレイヤがあれば先に消す（消さないと、その差分込みの値を「いまの値」として読んでしまう）
        result['replaced'] = _remove_old_layer()

        table = _node_table()
        plan = {}
        for _actor, nodes in edits:
            for edit in nodes:
                node, ambiguous = _find_node(table, edit.name)
                if not node:
                    result['missing'].append(edit.name)
                    continue
                if ambiguous:
                    result['ambiguous'].append(edit.name)
                start, end = _frame_range(fps, edit.key_times())
                found = _collect(node, edit, fps, weight, list(range(start, end + 1)))
                if found:
                    plan.update(found)
                    result['nodes'].append(node.split('|')[-1])

        if not plan:
            return result

        layer = cmds.animLayer(LAYER_NAME)
        cmds.animLayer(layer, edit=True, override=False)        # 加算
        for plug in sorted(plan):
            try:
                cmds.animLayer(layer, edit=True, attribute=plug)
                for frame, delta in _trim(plan[plug]):
                    # noResolve: 値を、レイヤのカーブにそのまま（差分として）書く
                    cmds.setKeyframe(plug, animLayer=layer, time=frame, value=delta, noResolve=True)
                    result['keys'] += 1
            except RuntimeError as err:
                result['failed'].append(u'{0}（{1}）'.format(plug.split('|')[-1], str(err).strip()))
    finally:
        cmds.undoInfo(closeChunk=True)
    return result


def _report(result):
    lines = []
    if result['nodes']:
        lines.append(u'アニメーションレイヤ「{0}」に、{1} 個のノードの直しを入れました（キー {2} 個、{3:g} fps）。'
                     .format(result['layer'], len(result['nodes']), result['keys'], result['fps']))
        lines.append(u'対象: ' + u', '.join(result['nodes'][:8]) + (u' …' if len(result['nodes']) > 8 else u''))
        lines.append(u'元に戻すときは、このレイヤをミュートするか削除してください（Ctrl+Z でも戻せます）。')
        if result['replaced']:
            lines.append(u'前に入れた同じ名前のレイヤは、作り直しました。')
    else:
        lines.append(u'入れられる直しがありませんでした。')
    if result['weight'] != 1.0:
        lines.append(u'レイヤ（差分）は、保存したときのウェイト {0:g} を掛けて入れています。'.format(result['weight']))
    if result['missing']:
        lines.append(u'\nシーンに同じ名前のノードが無く、入れられなかったもの: '
                     + u', '.join(result['missing'][:8]) + (u' …' if len(result['missing']) > 8 else u''))
    if result['ambiguous']:
        lines.append(u'\n同じ名前のノードが複数あり、最初に見つかったものに入れたもの: '
                     + u', '.join(result['ambiguous'][:8]))
    if result['failed']:
        lines.append(u'\nキーを打てなかったアトリビュート（ロックされている、など）: '
                     + u', '.join(result['failed'][:6]))
    return u'\n'.join(lines)


def _ask_file():
    picked = cmds.fileDialog2(fileMode=1, caption=u'MotionCheck 3D の編集（JSON）を選ぶ',
                              fileFilter='MotionCheck 3D (*.json)', okCaption=u'読み込む')
    return picked[0] if picked else None


def run(path=None):
    u"""JSON を読み込んでシーンに入れる。結果（辞書）を返す。失敗・取り消しのときは None

    path: JSON のパス。省くとファイルを選ぶダイアログを出す。
    """
    try:
        path = path or _ask_file()
        if not path:
            return None
        with io.open(path, encoding='utf-8') as handle:
            data = json.load(handle)
        result = apply_edits(data)
    except EditError as err:
        _dialog(u'{0}'.format(err))
        return None
    except Exception as err:        # 想定していないエラーも、黙って終わらせない
        traceback.print_exc()
        _dialog(u'読み込みの途中でエラーが出ました。\n{0}\n\n'
                u'詳しくはスクリプトエディタを見てください。'.format(err))
        return None
    _dialog(_report(result))
    return result


def onMayaDroppedPythonFile(*_args):
    u"""このファイルを Maya のビューにドロップしたときに呼ばれる"""
    run()


if __name__ == '__main__':
    run()
