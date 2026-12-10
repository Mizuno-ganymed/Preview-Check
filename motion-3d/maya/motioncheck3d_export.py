# -*- coding: utf-8 -*-
# ======================================================================
# MotionCheck 3D 用 FBX 書き出し（Maya）
#
# 実行すると、次のことを順に行います。
#
#   1. シーンを保存する（変更があるときだけ。名前の無いシーンは保存先を聞く）
#   2. スキンの付いたキャラクターを全部探す（スケルトンの一番上のジョイントごとに 1 体）
#   3. キャラクターごとに、ベイクした骨のアニメーションを FBX に書き出す
#        <シーン名>_<キャラ名>_anim.fbx    … ジョイントだけ。再生範囲を 1 フレームごとにベイク
#   4. カメラを FBX に書き出す（シーンに置いたカメラ全部を 1 つのファイルに。動きはベイク）
#        <シーン名>_camera.fbx
#   5. キャラクターごとに、T スタンス（バインドポーズ）のモデルを FBX に書き出す
#        <シーン名>_<キャラ名>_model.fbx   … メッシュ + スケルトン。アニメーションなし
#   6. シーンを元の状態に戻す（T スタンスにするための変更は取り消す。保存はしない）
#
# 書き出し先は、シーンと同じフォルダの中の「motioncheck_fbx」フォルダです。
#
# 使い方（どれでも）
#   ・このファイルを Maya のビューにドラッグ＆ドロップする
#   ・スクリプトエディタ（Python）に中身を貼り付けて実行する
#   ・シェルフに登録する：
#         import sys; sys.path.insert(0, r'このファイルのあるフォルダ')
#         import motioncheck3d_export; motioncheck3d_export.run()
#
# 対象：Maya 2022 以降（Python 3）。fbxmaya プラグインが必要です。
# ======================================================================
from __future__ import print_function

import os
import re
import subprocess
import sys
import traceback

import maya.api.OpenMaya as om
import maya.cmds as cmds
import maya.mel as mel

# ---------------------------------------------------------------- 設定
# 書き出し先のフォルダ名（シーンと同じフォルダの中に作る）
OUTPUT_DIR_NAME = 'motioncheck_fbx'
# True: いま見えているメッシュだけをモデルに入れる（隠してある LOD や仮メッシュを除く）
VISIBLE_MESH_ONLY = True
# True: カメラも書き出す（persp などの標準カメラは、キーが打ってあるときだけ）
EXPORT_CAMERAS = True
# True: テクスチャを FBX に埋め込む（MotionCheck 3D でそのまま表示される）
EMBED_TEXTURES = True
# FBX のバージョン（three.js の FBXLoader が確実に読める 7.5 系）
FBX_VERSION = 'FBX201800'

TITLE = u'MotionCheck 3D 書き出し'

# ジョイントの姿勢を決めるアトリビュート（T スタンスにするとき、ここへの接続を一時的に外す）
_POSE_ATTRS = ('translate', 'rotate', 'scale', 'jointOrient', 'rotateAxis')
_SHEAR = ('shearXY', 'shearXZ', 'shearYZ')
_POSE_PLUG_RE = re.compile(
    r'^(?:(?:translate|rotate|scale|jointOrient|rotateAxis)[XYZ]?|shear(?:XY|XZ|YZ)?)$')
_MEMBER_RE = re.compile(r'\.members\[(\d+)\]$')


class ExportError(Exception):
    u"""利用者にそのまま見せるエラー"""


# ====================================================================
# 小さな道具
# ====================================================================
def _long(node):
    found = cmds.ls(node, long=True) or []
    return found[0] if found else node


def _short(path):
    return path.rsplit('|', 1)[-1]


def _safe_name(name):
    return re.sub(r'[^0-9A-Za-z_\-]+', '_', name).strip('_') or 'character'


def _is_batch():
    return bool(cmds.about(batch=True))


def _dialog(message, buttons=None):
    print(u'[{0}] {1}'.format(TITLE, message))
    if _is_batch():
        return None
    buttons = buttons or [u'閉じる']
    return cmds.confirmDialog(title=TITLE, message=message, button=buttons,
                              defaultButton=buttons[-1], cancelButton=buttons[-1],
                              dismissString=buttons[-1])


def _open_folder(path):
    try:
        if sys.platform.startswith('win'):
            os.startfile(path)
        elif sys.platform == 'darwin':
            subprocess.Popen(['open', path])
        else:
            subprocess.Popen(['xdg-open', path])
    except Exception:               # 開けなくても、書き出しは済んでいる
        traceback.print_exc()


def _is_visible(dag_path):
    u"""親のグループやディスプレイレイヤーも含めて、いま見えているか"""
    sel = om.MSelectionList()
    sel.add(dag_path)
    return sel.getDagPath(0).isVisible()


# ====================================================================
# 1. シーンの保存
# ====================================================================
def _save_scene():
    u"""シーンを保存して、(パス, 保存したかどうか) を返す。取り消されたら None"""
    path = cmds.file(q=True, sceneName=True)
    if not path:
        if _is_batch():
            raise ExportError(u'シーンに名前がありません。先に保存してください。')
        picked = cmds.fileDialog2(fileMode=0, caption=u'シーンを保存（MotionCheck 3D 書き出し）',
                                  fileFilter='Maya ASCII (*.ma);;Maya Binary (*.mb)')
        if not picked:
            return None
        path = picked[0]
        cmds.file(rename=path)
        cmds.file(save=True, type='mayaBinary' if path.lower().endswith('.mb') else 'mayaAscii')
        return path, True

    # 変更が無ければ保存し直さない（読み取り専用のファイルでも書き出せるように）
    if not cmds.file(q=True, modified=True):
        return path, False
    try:
        cmds.file(save=True)
    except RuntimeError as err:
        raise ExportError(u'シーンを保存できませんでした。\n{0}'.format(err))
    return path, True


# ====================================================================
# 2. キャラクターを探す
# ====================================================================
def _root_joint(joint_path):
    u"""そのジョイントの上にある、一番上のジョイント（途中にグループが挟まっていてもよい）"""
    parts = joint_path.split('|')[1:]
    for i in range(1, len(parts) + 1):
        candidate = '|' + '|'.join(parts[:i])
        if cmds.nodeType(candidate) == 'joint':
            return candidate
    return joint_path


def _character_name(root):
    u"""ネームスペースがあればそれ、無ければ一番上のグループ名（無ければルートジョイント名）"""
    short = _short(root)
    if ':' in short:
        return _safe_name(short.rsplit(':', 1)[0])
    return _safe_name(root.split('|')[1])


def find_characters():
    u"""スキンクラスターから、キャラクター（スケルトンのルートごと）を集める"""
    chars = []
    by_root = {}

    for skin in cmds.ls(type='skinCluster') or []:
        influences = cmds.skinCluster(skin, q=True, influence=True) or []
        joints = cmds.ls(influences, long=True, type='joint') or []
        if not joints:
            continue

        # 複数のスケルトンにまたがっているときは、インフルエンスの多い方のキャラクターに入れる
        votes = {}
        for j in joints:
            r = _root_joint(j)
            votes[r] = votes.get(r, 0) + 1
        root = max(sorted(votes), key=lambda r: votes[r])

        shapes = cmds.ls(cmds.skinCluster(skin, q=True, geometry=True) or [], long=True) or []
        shapes = [s for s in shapes
                  if cmds.nodeType(s) == 'mesh' and not cmds.getAttr(s + '.intermediateObject')]
        if not shapes:
            continue

        char = by_root.get(root)
        if char is None:
            char = {'root': root, 'skins': [], 'shapes': [], 'meshes': []}
            by_root[root] = char
            chars.append(char)
        char['skins'].append(skin)
        for s in shapes:
            if s in char['shapes']:
                continue
            char['shapes'].append(s)
            transform = cmds.listRelatives(s, parent=True, fullPath=True)[0]
            if transform not in char['meshes']:
                char['meshes'].append(transform)

    # 名前（ファイル名に使う）を重ならないように付ける
    used = set()
    for char in chars:
        base = _character_name(char['root'])
        name, n = base, 2
        while name.lower() in used:
            name = '{0}_{1}'.format(base, n)
            n += 1
        used.add(name.lower())
        char['name'] = name
        char['joints'] = [char['root']] + (
            cmds.listRelatives(char['root'], allDescendents=True, type='joint', fullPath=True) or [])
    return chars


def _meshes_to_export(char):
    u"""モデルに入れるメッシュ。(メッシュの一覧, 隠れていて除いた数)"""
    if not VISIBLE_MESH_ONLY:
        return list(char['meshes']), 0
    visible = []
    for shape in char['shapes']:
        if _is_visible(shape):
            transform = cmds.listRelatives(shape, parent=True, fullPath=True)[0]
            if transform not in visible:
                visible.append(transform)
    if not visible:                     # 全部隠れているキャラクターは、全部入れる
        return list(char['meshes']), 0
    return visible, len(char['meshes']) - len(visible)


def find_cameras():
    u"""書き出すカメラ（トランスフォーム）の一覧と、除いた正投影カメラの数"""
    cameras = []
    skipped_ortho = 0
    for shape in cmds.ls(type='camera', long=True) or []:
        transform = cmds.listRelatives(shape, parent=True, fullPath=True)[0]
        startup = cmds.camera(shape, q=True, startupCamera=True)
        if cmds.getAttr(shape + '.orthographic'):
            # 正投影のカメラは MotionCheck 3D が扱えない（top / front / side もここで外れる）
            if not startup:
                skipped_ortho += 1
            continue
        # persp などの標準カメラは、キーが打ってあるときだけ出す
        if startup and not cmds.keyframe(transform, q=True, keyframeCount=True):
            continue
        if transform not in cameras:
            cameras.append(transform)
    return cameras, skipped_ortho


# ====================================================================
# FBX の設定と書き出し
# ====================================================================
def _fbx(command, warnings=None):
    u"""FBX プラグインのコマンドを実行する。古い版に無い設定は飛ばす"""
    try:
        return mel.eval(command)
    except RuntimeError as err:
        if warnings is not None:
            warnings.append(u'FBX の設定を飛ばしました: {0}（{1}）'.format(command, str(err).strip()))
        return None


def _fbx_bool(value):
    return 'true' if value else 'false'


def _apply_fbx_settings(animation, start, end, warnings, cameras=False):
    _fbx('FBXResetExport', warnings)
    common = [
        'FBXExportInAscii -v false',
        'FBXExportFileVersion -v {0}'.format(FBX_VERSION),
        'FBXExportUpAxis y',
        'FBXExportCameras -v {0}'.format(_fbx_bool(cameras)),
        'FBXExportLights -v false',
        'FBXExportConstraints -v false',
        'FBXExportSkeletonDefinitions -v false',
        # リグ（コントローラやコンストレイント）を巻き込まない。選んだものと、その子だけを出す
        'FBXExportInputConnections -v false',
        'FBXExportReferencedAssetsContent -v true',
        'FBXExportInstances -v false',
        'FBXExportSmoothingGroups -v true',
        'FBXExportSmoothMesh -v false',
        'FBXExportGenerateLog -v false',
        'FBXProperty Export|AdvOptGrp|UI|ShowWarningsManager -v false',
    ]
    if animation:
        specific = [
            'FBXProperty Export|IncludeGrp|Animation -v true',
            'FBXExportSkins -v false',
            'FBXExportShapes -v false',
            'FBXExportEmbeddedTextures -v false',
            # コントロールリグやコンストレイントで動いている骨を、骨そのもののキーに焼く
            'FBXExportBakeComplexAnimation -v true',
            'FBXExportBakeComplexStart -v {0}'.format(start),
            'FBXExportBakeComplexEnd -v {0}'.format(end),
            'FBXExportBakeComplexStep -v 1',
            'FBXExportBakeResampleAnimation -v true',
            # 動かない骨のキーも残す（全部の骨にトラックがある方が、モデルへ当てたとき確実）
            'FBXExportApplyConstantKeyReducer -v false',
        ]
    else:
        specific = [
            'FBXProperty Export|IncludeGrp|Animation -v false',
            'FBXExportBakeComplexAnimation -v false',
            'FBXExportSkins -v true',
            'FBXExportShapes -v true',
            'FBXExportEmbeddedTextures -v {0}'.format(_fbx_bool(EMBED_TEXTURES)),
        ]
    for command in common + specific:
        _fbx(command, warnings)


def _export_selection(nodes, path):
    u"""nodes（と、その子）を FBX に書き出す。出来たファイルの大きさを返す"""
    if os.path.exists(path):
        os.remove(path)
    cmds.select(nodes, replace=True)
    mel.eval('FBXExport -f "{0}" -s'.format(path.replace('\\', '/').replace('"', '\\"')))
    if not os.path.isfile(path) or os.path.getsize(path) == 0:
        raise ExportError(u'FBX が作られませんでした: {0}'.format(path))
    return os.path.getsize(path)


# ====================================================================
# T スタンス（バインドポーズ）
#
# 骨はコントロールリグやコンストレイントにつながっているので、そのままでは
# バインドポーズに戻せない。骨の姿勢への接続を一時的に外してから戻し、
# 書き出した後で「元に戻す」で取り消す。
# ====================================================================
def _pose_plugs(joint):
    plugs = []
    for attr in _POSE_ATTRS:
        plugs.extend('{0}.{1}{2}'.format(joint, attr, axis) for axis in 'XYZ')
    plugs.extend('{0}.{1}'.format(joint, attr) for attr in _SHEAR)
    return plugs


def _snapshot(joints):
    u"""あとで確かめたり戻したりできるよう、骨の値・ロック・接続・ワールド行列を控える"""
    snap = {'values': {}, 'locked': [], 'links': [], 'world': {}}
    for joint in joints:
        for plug in _pose_plugs(joint):
            snap['values'][plug] = cmds.getAttr(plug)
        for plug in _pose_plugs(joint) + ['{0}.{1}'.format(joint, a) for a in _POSE_ATTRS + ('shear',)]:
            if cmds.getAttr(plug, lock=True):
                snap['locked'].append(plug)
        pairs = cmds.listConnections(joint, source=True, destination=False,
                                     plugs=True, connections=True) or []
        for i in range(0, len(pairs) - 1, 2):
            dst, src = pairs[i], pairs[i + 1]
            if _POSE_PLUG_RE.match(dst.split('.', 1)[1]):
                snap['links'].append((src, dst))
        snap['world'][joint] = cmds.xform(joint, q=True, worldSpace=True, matrix=True)
    return snap


def _free_joints(snap, warnings):
    failed = 0
    for plug in snap['locked']:
        try:
            cmds.setAttr(plug, lock=False)
        except RuntimeError:
            failed += 1
    for src, dst in snap['links']:
        try:
            cmds.disconnectAttr(src, dst)
        except RuntimeError:
            failed += 1
    if failed:
        warnings.append(u'骨の接続やロックを外せない所が {0} か所ありました。'
                        u'モデルが T スタンスになっていない可能性があります。'.format(failed))


def _skin_bind_matrices(char):
    u"""スキンクラスターが覚えている、バインド時のワールド行列（インフルエンスの骨だけ）"""
    world = {}
    for skin in char['skins']:
        have_pre = set(cmds.getAttr(skin + '.bindPreMatrix', multiIndices=True) or [])
        for index in cmds.getAttr(skin + '.matrix', multiIndices=True) or []:
            if index not in have_pre:
                continue
            source = cmds.listConnections('{0}.matrix[{1}]'.format(skin, index),
                                          source=True, destination=False) or []
            if not source:
                continue
            influence = _long(source[0])
            if cmds.nodeType(influence) != 'joint' or influence in world:
                continue
            pre = cmds.getAttr('{0}.bindPreMatrix[{1}]'.format(skin, index))
            world[influence] = list(om.MMatrix(pre).inverse())
    return world


def _pose_node_matrices(char):
    u"""bindPose ノードが覚えている、バインド時のワールド行列。

    スキンに入っていない骨（前腕やすねなど、ねじり骨の親になっている骨）は
    スキンクラスターに記録が無いので、こちらから取る。
    """
    joints = set(char['joints'])
    nodes = []
    try:
        # スキンクラスターにつながっている bindPose ノードを先に見る
        for skin in char['skins']:
            nodes.extend(cmds.listConnections(skin + '.bindPose', source=True, destination=False,
                                              type='dagPose') or [])
        nodes.extend(sorted(set(cmds.listConnections(char['joints'], source=False, destination=True,
                                                     type='dagPose') or [])))
    except (RuntimeError, ValueError):
        pass
    world, seen = {}, set()
    for node in nodes:
        if node in seen:
            continue
        seen.add(node)
        try:
            if not cmds.getAttr(node + '.bindPose'):
                continue
            have = set(cmds.getAttr(node + '.worldMatrix', multiIndices=True) or [])
            pairs = cmds.listConnections(node + '.members', source=True, destination=False,
                                         plugs=True, connections=True) or []
        except (RuntimeError, ValueError):
            continue
        for i in range(0, len(pairs) - 1, 2):
            found = _MEMBER_RE.search(pairs[i])
            if not found or int(found.group(1)) not in have:
                continue
            joint = _long(pairs[i + 1].rsplit('.', 1)[0])
            if joint not in joints or joint in world:
                continue
            try:
                world[joint] = list(cmds.getAttr('{0}.worldMatrix[{1}]'.format(node, found.group(1))))
            except (RuntimeError, ValueError):
                pass
    return world


def _names(joints, limit=4):
    names = [_short(j).rsplit(':', 1)[-1] for j in joints[:limit]]
    return u'、'.join(names) + (u' ほか' if len(joints) > limit else u'')


def _apply_bind_pose(char, warnings):
    u"""骨をバインドしたときの位置・向きに戻す。

    インフルエンスの骨はスキンクラスターの記録（これが合っていればメッシュは
    変形の無い形になる）、それ以外の骨は bindPose ノードの記録を使う。
    """
    world = _pose_node_matrices(char)
    world.update(_skin_bind_matrices(char))

    by_depth = sorted(world, key=lambda p: p.count('|'))            # 親から順に
    for joint in by_depth:
        try:
            cmds.xform(joint, worldSpace=True, matrix=world[joint])
        except RuntimeError:
            pass

    # 本当にその位置・向きになったか確かめる
    wrong = []
    for joint in by_depth:
        now = cmds.xform(joint, q=True, worldSpace=True, matrix=True)
        if any(abs(a - b) > 1e-3 for a, b in zip(world[joint], now)):
            wrong.append(joint)
    if wrong:
        warnings.append(u'{0}: T スタンスに戻せなかった骨が {1} 本あります（{2}）。'.format(
            char['name'], len(wrong), _names(wrong)))

    # 記録が無いのに、下に記録のある骨がぶら下がっている骨は、いまの姿勢のまま残る
    no_data = [j for j in char['joints']
               if j not in world and any(k.startswith(j + '|') for k in world)]
    if no_data:
        warnings.append(u'{0}: バインドポーズの記録が無い骨が {1} 本あり、いまの姿勢のままです（{2}）。'.format(
            char['name'], len(no_data), _names(no_data)))


def _is_restored(snap, tolerance=1e-4):
    for src, dst in snap['links']:
        if not cmds.isConnected(src, dst):
            return False
    for joint, before in snap['world'].items():
        now = cmds.xform(joint, q=True, worldSpace=True, matrix=True)
        if any(abs(a - b) > tolerance for a, b in zip(before, now)):
            return False
    return True


def _restore_by_hand(snap):
    u"""「元に戻す」が効かなかったときの保険。控えておいた値と接続を戻す"""
    for plug, value in snap['values'].items():
        try:
            cmds.setAttr(plug, value)
        except RuntimeError:
            pass
    for src, dst in snap['links']:
        try:
            if not cmds.isConnected(src, dst):
                cmds.connectAttr(src, dst, force=True)
        except RuntimeError:
            pass
    for plug in snap['locked']:
        try:
            cmds.setAttr(plug, lock=True)
        except RuntimeError:
            pass


def _export_models(chars, out_dir, scene_name, result):
    u"""全キャラクターを T スタンスにしてモデルを書き出し、シーンを元に戻す"""
    warnings = result['warnings']
    all_joints = []
    for char in chars:
        all_joints.extend(j for j in char['joints'] if j not in all_joints)
    snap = _snapshot(all_joints)

    undo_was_on = cmds.undoInfo(q=True, state=True)
    if not undo_was_on:
        cmds.undoInfo(state=True)
    ik_was_on = cmds.ikSystem(q=True, solve=True)

    cmds.undoInfo(openChunk=True, chunkName='motioncheck3d_tstance')
    try:
        cmds.select(clear=True)             # まとまりが空にならないように（空だと前の操作を取り消してしまう）
        cmds.ikSystem(e=True, solve=False)  # IK で直接動いている骨も止める
        _free_joints(snap, warnings)
        for char in chars:
            _apply_bind_pose(char, warnings)

        _apply_fbx_settings(False, 0, 0, warnings)
        for char in chars:
            meshes, hidden = _meshes_to_export(char)
            path = os.path.join(out_dir, '{0}_{1}_model.fbx'.format(scene_name, char['name']))
            try:
                size = _export_selection(meshes + [char['root']], path)
                result['files'].append((path, size))
                if hidden:
                    result['notes'].append(
                        u'{0}: 隠れているメッシュ {1} 個はモデルに入れていません。'.format(char['name'], hidden))
            except (RuntimeError, ExportError) as err:
                result['errors'].append(u'{0} のモデル: {1}'.format(char['name'], str(err).strip()))
    finally:
        cmds.undoInfo(closeChunk=True)
        try:
            cmds.undo()
        except RuntimeError:
            pass
        cmds.ikSystem(e=True, solve=ik_was_on)
        if not undo_was_on:
            cmds.undoInfo(state=False)

    # 元に戻ったか確かめる。戻っていなければ手で戻し、それでも駄目なら知らせる
    if _is_restored(snap):
        return True
    _restore_by_hand(snap)
    if _is_restored(snap):
        result['notes'].append(u'骨の状態は、控えておいた値から戻しました（「元に戻す」が効かなかったため）。')
        return False
    warnings.append(u'シーンを元の状態に戻せませんでした。'
                    u'このシーンは保存せずに、開き直してください（書き出しの前に保存してあります）。')
    return False


# ====================================================================
# 全体
# ====================================================================
_TIME_UNITS = {'game': 15.0, 'film': 24.0, 'pal': 25.0, 'ntsc': 30.0,
               'show': 48.0, 'palf': 50.0, 'ntscf': 60.0}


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


def _export_all():
    saved = _save_scene()
    if saved is None:
        return None
    scene_path, did_save = saved

    if not cmds.pluginInfo('fbxmaya', q=True, loaded=True):
        try:
            cmds.loadPlugin('fbxmaya')
        except RuntimeError:
            raise ExportError(u'FBX プラグイン（fbxmaya）を読み込めませんでした。')

    chars = find_characters()
    if not chars:
        raise ExportError(u'スキンの付いたキャラクターが見つかりませんでした。\n'
                          u'（メッシュがジョイントにバインドされている必要があります）')

    scene_name = _safe_name(os.path.splitext(os.path.basename(scene_path))[0])
    out_dir = os.path.join(os.path.dirname(scene_path), OUTPUT_DIR_NAME)
    if not os.path.isdir(out_dir):
        os.makedirs(out_dir)

    start = int(round(cmds.playbackOptions(q=True, minTime=True)))
    end = int(round(cmds.playbackOptions(q=True, maxTime=True)))
    fps = _scene_fps()

    result = {
        'scene': scene_path, 'saved': did_save, 'dir': out_dir, 'chars': chars,
        'start': start, 'end': end, 'fps': fps,
        'files': [], 'errors': [], 'warnings': [], 'notes': [], 'cameras': [],
    }

    selection = cmds.ls(selection=True, long=True) or []
    # 使っていた FBX の書き出し設定は取っておいて、最後に戻す
    try:
        mel.eval('FBXPushSettings')
        pushed = True
    except RuntimeError:
        pushed = False
    try:
        # --- アニメーション（リグがつながっている、いまの状態から焼く） ---
        _apply_fbx_settings(True, start, end, result['warnings'])
        for char in chars:
            path = os.path.join(out_dir, '{0}_{1}_anim.fbx'.format(scene_name, char['name']))
            try:
                size = _export_selection([char['root']], path)
                result['files'].append((path, size))
            except (RuntimeError, ExportError) as err:
                result['errors'].append(u'{0} のアニメーション: {1}'.format(char['name'], str(err).strip()))

        # --- カメラ（キャラクターに付けてあるカメラもあるので、リグを外す前に焼く） ---
        if EXPORT_CAMERAS:
            cameras, skipped_ortho = find_cameras()
            if skipped_ortho:
                result['notes'].append(u'正投影のカメラ {0} 台は書き出していません。'.format(skipped_ortho))
            if cameras:
                _apply_fbx_settings(True, start, end, result['warnings'], cameras=True)
                path = os.path.join(out_dir, '{0}_camera.fbx'.format(scene_name))
                try:
                    size = _export_selection(cameras, path)
                    result['files'].append((path, size))
                    result['cameras'] = [_short(c) for c in cameras]
                except (RuntimeError, ExportError) as err:
                    result['errors'].append(u'カメラ: {0}'.format(str(err).strip()))

        # --- モデル（T スタンス） ---
        clean = _export_models(chars, out_dir, scene_name, result)
    finally:
        if pushed:
            _fbx('FBXPopSettings')
        try:
            if selection:
                cmds.select([n for n in selection if cmds.objExists(n)], replace=True)
            else:
                cmds.select(clear=True)
        except RuntimeError:
            pass

    # 書き出しの前に保存してあり、そのあとの変更は全部取り消したので、「変更なし」に戻す
    if clean:
        try:
            cmds.file(modified=False)
        except RuntimeError:
            pass
    return result


def _report(result):
    lines = []
    ok = not result['errors']
    lines.append(u'書き出しました。' if ok else u'一部を書き出せませんでした。')
    lines.append(u'キャラクター {0} 体 / フレーム {1}〜{2} / {3:g} fps'.format(
        len(result['chars']), result['start'], result['end'], result['fps']))
    if result['cameras']:
        lines.append(u'カメラ {0} 台: {1}'.format(len(result['cameras']), u', '.join(result['cameras'])))
    elif EXPORT_CAMERAS:
        lines.append(u'カメラ: なし（persp などの標準カメラは、キーが打ってあるときだけ書き出します）')
    lines.append(u'シーン: {0}'.format(u'保存しました' if result['saved'] else u'変更が無いので、保存し直していません'))
    lines.append(u'')
    lines.append(u'フォルダ: {0}'.format(result['dir']))
    for path, size in sorted(result['files']):
        lines.append(u'  {0}（{1:.1f} MB）'.format(os.path.basename(path), size / 1048576.0))
    for label, key in ((u'書き出せなかったもの', 'errors'), (u'注意', 'warnings'), (u'メモ', 'notes')):
        texts = []
        for text in result[key]:            # 同じ文は 1 回だけ出す
            if text not in texts:
                texts.append(text)
        if texts:
            lines.append(u'')
            lines.append(u'{0}:'.format(label))
            lines.extend(u'  ・{0}'.format(text) for text in texts)
    lines.append(u'')
    lines.append(u'MotionCheck 3D では、FPS を {0:g} に合わせてください。'.format(result['fps']))
    return u'\n'.join(lines)


def run():
    u"""書き出しを実行する。結果（辞書）を返す。失敗・取り消しのときは None"""
    try:
        result = _export_all()
    except ExportError as err:
        _dialog(u'{0}'.format(err))
        return None
    except Exception as err:        # 想定していないエラーも、黙って終わらせない
        traceback.print_exc()
        _dialog(u'書き出しの途中でエラーが出ました。\n{0}\n\n'
                u'詳しくはスクリプトエディタを見てください。'.format(err))
        return None
    if result is None:
        return None

    open_label = u'フォルダを開く'
    if _dialog(_report(result), [open_label, u'閉じる']) == open_label:
        _open_folder(result['dir'])
    return result


def onMayaDroppedPythonFile(*_args):
    u"""このファイルを Maya のビューにドロップしたときに呼ばれる"""
    run()


if __name__ == '__main__':
    run()
