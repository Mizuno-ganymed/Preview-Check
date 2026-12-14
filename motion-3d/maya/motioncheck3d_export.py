# -*- coding: utf-8 -*-
# ======================================================================
# MotionCheck 3D 用 FBX 書き出し（Maya）
#
# 実行すると、次のことを順に行います。
#
#   1. シーンを保存する（変更があるときだけ。名前の無いシーンは保存先を聞く）
#        上書きはせず、名前の末尾の番号を 1 つ増やした別のファイルに保存する
#        （shot_v03.ma → shot_v04.ma。番号が無ければ shot.ma → shot_01.ma）
#   2. スキンの付いたキャラクター・カメラ・それ以外のメッシュ（背景や小物）を探す
#   3. 書き出し先のフォルダとファイル名を聞く（保存ダイアログ）
#        ここで付けた名前が、下の <名前> になる（初めはシーン名が入っている）
#   4. キャラクターごとに、ベイクした骨のアニメーションを FBX に書き出す
#        <名前>_<キャラ名>_anim.fbx    … ジョイントだけ。再生範囲を 1 フレームごとにベイク
#   5. カメラを FBX に書き出す（シーンに置いたカメラ全部を 1 つのファイルに。動きはベイク）
#        <名前>_camera.fbx
#   6. キャラクターとカメラ以外のメッシュ（背景や小物）を FBX に書き出す
#        <名前>_bg.fbx                 … 全部を 1 つのファイルに。動くものはベイク
#      カメラ・背景・小物のうち、コンストレイントで動いているものも、再生範囲を
#      1 フレームごとにベイクしてキーにして出す（シーンのコンストレイントはそのまま）
#   7. キャラクターごとに、T スタンス（バインドポーズ）のモデルを FBX に書き出す
#        <名前>_<キャラ名>_model.fbx   … メッシュ + スケルトン。アニメーションなし
#   8. シーンを元の状態に戻す（T スタンスにするための変更は取り消す。保存はしない）
#   9. 保存ダイアログの「プレイブラストのプレビュー動画（mp4）も作る」にチェックを
#      入れたときは、選んだカメラでプレイブラストして、同じフォルダに動画を作る
#        <名前>_preview.mp4            … H.264。タイムラインのサウンドがあれば音声つき
#      （ffmpeg が必要。PATH が通っているか、下の FFMPEG_PATH にフルパスを書く）
#
# ダイアログを出さずに書き出したいときは、run(r'D:/out/shot01.fbx') のように
# 書き出し先を渡します（バッチモードでは、シーンと同じフォルダの中の
# 「motioncheck_fbx」フォルダに、シーン名で書き出します）。
#
# 使い方（どれでも）
#   ・このファイルを Maya のビューにドラッグ＆ドロップする
#   ・スクリプトエディタ（Python）に中身を貼り付けて実行する
#   ・シェルフに登録する：
#         import sys; sys.path.insert(0, r'このファイルのあるフォルダ')
#         import motioncheck3d_export; motioncheck3d_export.run()
#
# ヘルプ（使い方・できるファイル・困ったとき）
#   ・保存ダイアログの右側の「オプション」欄にある「ヘルプ…」ボタン
#   ・終わりの一覧や、エラーを知らせるダイアログの「ヘルプ」ボタン
#   ・ヘルプだけを開く：  import motioncheck3d_export; motioncheck3d_export.show_help()
#   ・図解つき・大きな文字のヘルプ（ブラウザ）：ヘルプの中の「図解つきのヘルプをブラウザで開く」ボタン
#     （下の HELP_URL のページを開く。インターネットにつながっている必要がある）
#
# 対象：Maya 2022 以降（Python 3）。fbxmaya プラグインが必要です。
# ======================================================================
from __future__ import print_function

import os
import re
import shutil
import subprocess
import sys
import tempfile
import traceback

import maya.api.OpenMaya as om
import maya.cmds as cmds
import maya.mel as mel

# ---------------------------------------------------------------- 設定
# ダイアログを出せないとき（バッチモード）の書き出し先のフォルダ名（シーンと同じフォルダの中に作る）
OUTPUT_DIR_NAME = 'motioncheck_fbx'
# True: シーンを保存するとき、上書きせずに、名前の末尾の番号を増やした別のファイルにする
INCREMENT_SCENE_SAVE = True
# 名前の末尾に番号が無いときに付ける番号（'_01' なら shot.ma → shot_01.ma）
FIRST_NUMBER = '_01'
# True: いま見えているメッシュだけをモデルに入れる（隠してある LOD や仮メッシュを除く）
VISIBLE_MESH_ONLY = True
# True: カメラも書き出す（persp などの標準カメラは、キーが打ってあるときだけ）
EXPORT_CAMERAS = True
# True: キャラクターとカメラ以外のメッシュ（背景や小物）も書き出す
EXPORT_BG = True
# True: テクスチャを FBX に埋め込む（MotionCheck 3D でそのまま表示される）
EMBED_TEXTURES = True
# ---- プレイブラストのプレビュー動画（mp4）。保存ダイアログのチェックを入れたときだけ作る ----
# ffmpeg のパス（空なら PATH から探す）。例: FFMPEG_PATH = r'C:\ffmpeg\bin\ffmpeg.exe'
FFMPEG_PATH = ''
# 画質（CRF。小さいほど高画質・大容量。28=低 / 23=中 / 18=高 / 14=最高）
PLAYBLAST_CRF = 18
# True: HUD・カメラ名などを焼き込む
PLAYBLAST_HUD = True
# True: タイムラインのサウンドがあれば音声も入れる
PLAYBLAST_AUDIO = True
# FBX のバージョン（three.js の FBXLoader が確実に読める 7.5 系）
FBX_VERSION = 'FBX201800'

TITLE = u'MotionCheck 3D 書き出し'
# 前回の書き出し先を覚えておく名前（Maya のプリファレンスに入る）
_LAST_DIR_VAR = 'motioncheck3d_export_dir'
# 前回の「プレビュー動画も作る」のチェックと、選んだカメラ
_PB_VAR = 'motioncheck3d_playblast'
_PB_CAM_VAR = 'motioncheck3d_playblast_cam'
_PB_SEEN_VAR = 'motioncheck3d_playblast_seen'
CURRENT_VIEW = u'（現在のビュー）'
# ヘルプ
HELP_TITLE = u'MotionCheck 3D 書き出し：ヘルプ'
# 図解つきのヘルプ（HTML）の場所。ヘルプの「図解つきのヘルプをブラウザで開く」ボタンで開く
HELP_URL = 'https://preview-check.kouitimizuno.workers.dev/motion-3d/maya/export_help.html'
HELP_WEB_LABEL = u'図解つきのヘルプをブラウザで開く'
HELP_LABEL = u'ヘルプ'
_HELP_WINDOW = 'mc3dExportHelpWindow'
# 保存ダイアログのボタン（MEL）から呼ぶための名前（__main__ に置く）
_HELP_HOOK = '_mc3d_export_show_help'

HELP_TEXT = u'''■ このスクリプトは
Maya のシーンから、MotionCheck 3D で見るための FBX を、まとめて書き出します。
（対象：Maya 2022 以降。FBX プラグイン fbxmaya を使います）
図解つき・大きな文字で読みたいときは、下の「図解つきのヘルプをブラウザで開く」を押します。

■ 流れ
1. シーンを保存します（変更があるときだけ）。
   上書きはせず、名前の末尾の番号を 1 つ増やした別のファイルにします。
   例： shot_v03.ma → shot_v04.ma ／ 番号が無ければ shot.ma → shot_01.ma
2. スキンの付いたキャラクター、カメラ、それ以外のメッシュ（背景・小物）を探します。
3. 保存ダイアログで、書き出し先のフォルダとファイル名を決めて「書き出す」を押します。
   （初めはシーン名が入っています。フォルダは前回の場所を覚えています）
4. 付けた名前の後ろに種類を足したファイルを、そのフォルダに書き出します。
5. シーンを元の状態に戻します（T スタンスにするための変更は取り消します）。
6. 終わると、書き出したファイル・フレーム範囲・FPS の一覧を出します。

■ できるファイル（名前を shot01 にしたとき）
・shot01_キャラ名_model.fbx
    T スタンス（バインドポーズ）のモデル。メッシュ + スケルトン。アニメーションなし
・shot01_キャラ名_anim.fbx
    ベイクした骨のアニメーション。ジョイントだけ
・shot01_camera.fbx
    カメラ。シーンに置いたカメラ全部を 1 つのファイルに
・shot01_bg.fbx
    背景・小物。キャラクターとカメラ以外の、表示されているメッシュ全部
・shot01_preview.mp4
    プレイブラストのプレビュー動画（チェックを入れたときだけ）

アニメーションは、タイムスライダーの再生範囲を、1 フレームごとにベイクして出します。
コンストレイントで動いているカメラ・背景・小物も、ベイクしてキーにして出します
（シーンのコンストレイントは、そのまま残ります）。
キャラ名は、ネームスペースがあればそれ、無ければ一番上のグループ名です。

■ 保存ダイアログ
・前に書き出したファイル（shot01_camera.fbx など）を選ぶと、同じ shot01 の名前で
  書き出し直します。
・同じ名前のファイルがあるときは、一覧を出して、上書きしてよいか聞きます。
・「キャンセル」を押すと、何も書き出しません。
・右側の「オプション」欄
    「プレイブラストのプレビュー動画（mp4）も作る」… 動画を作るかどうか
    「動画のカメラ」… 書き出すカメラか、「（現在のビュー）」
    「ヘルプ…」… このヘルプ
  チェックとカメラは、次回も覚えています。

■ プレビュー動画（mp4）
・FBX を書き出したあとにプレイブラストして、同じフォルダに 名前_preview.mp4 を作ります。
・ffmpeg が必要です。PATH を通すか、スクリプト先頭の FFMPEG_PATH にフルパスを書きます。
    例： FFMPEG_PATH = r'C:\\ffmpeg\\bin\\ffmpeg.exe'
  見つからないときは、書き出しを始める前に知らせます（動画なしで続けることもできます）。
・大きさは、レンダー設定の解像度です。範囲は、タイムスライダーの再生範囲です。
・H.264 の mp4 です。タイムラインにサウンドがあれば、音声も入ります。
・画質・HUD の焼き込み・音声は、スクリプト先頭の
  PLAYBLAST_CRF / PLAYBLAST_HUD / PLAYBLAST_AUDIO で変えられます。

■ 書き出されるもの・されないもの
・キャラクター：スキンの付いたメッシュと、そのスケルトン（一番上のジョイントごとに 1 体）。
  隠してあるメッシュ（非表示の LOD や仮メッシュ）は入りません。
・カメラ：自分で置いたカメラ全部。persp などの標準カメラは、キーが打ってあるときだけ。
  正投影のカメラ（top / front / side など）は書き出しません。
・背景・小物：スキンでキャラクターに付いているメッシュと、キャラクターの骨の下にある
  メッシュ（これらはモデルに入ります）を除いた、表示されているメッシュ全部。
  隠してあるメッシュ、ライト、カーブ、NURBS サーフェスは入りません。
  表示（Visibility）にキーが打ってあるメッシュは、いま隠れていても入ります。
・キャラクターが居なくても、カメラや背景があれば、それだけ書き出します。

■ MotionCheck 3D で見る
1. 書き出した FBX を、全部まとめてドロップします。
   名前の前半が同じ _model と _anim は組として扱い、アニメーションを自動でモデルに当てます。
2. 下部バーの FPS を、Maya のシーンと同じ値にします（終わりの一覧に出ます）。
3. カメラから見るときは、カメラパネルの「カメラ」で …_camera / カメラ名 を選びます。

■ スクリプト先頭の設定
・OUTPUT_DIR_NAME … ダイアログを出せないとき（バッチ）の、書き出し先のフォルダ名
・INCREMENT_SCENE_SAVE … False にすると、シーンを上書きで保存します
・FIRST_NUMBER … 名前に番号が無いときに付ける番号（'_01'）
・VISIBLE_MESH_ONLY … False にすると、隠してあるメッシュもモデルに入れます
・EXPORT_CAMERAS … False にすると、カメラを書き出しません
・EXPORT_BG … False にすると、背景・小物を書き出しません
・EMBED_TEXTURES … テクスチャを FBX に埋め込みます
・FFMPEG_PATH … ffmpeg のフルパス（空なら PATH から探します）
・PLAYBLAST_CRF … 動画の画質（小さいほど高画質。28=低 / 23=中 / 18=高 / 14=最高）
・PLAYBLAST_HUD … HUD・カメラ名などを焼き込みます
・PLAYBLAST_AUDIO … タイムラインのサウンドを入れます
・FBX_VERSION … FBX のバージョン（FBX201800）
・HELP_URL … 図解つきのヘルプ（HTML）の場所

■ ダイアログを出さずに実行する（シェルフ・バッチ）
    import motioncheck3d_export
    motioncheck3d_export.run(r'D:/out/shot01.fbx')
    motioncheck3d_export.run(r'D:/out/shot01.fbx', playblast=True, playblast_camera='shotCam')
D:/out に shot01_camera.fbx などを作ります。
バッチモードで書き出し先を渡さないときは、シーンと同じフォルダの中の
「motioncheck_fbx」フォルダに、シーン名で書き出します。

■ 困ったとき
・「ffmpeg が見つかりません」
    ffmpeg をインストールして PATH を通すか、FFMPEG_PATH にフルパスを書きます。
    PATH を変えたあとは、Maya を起動し直してください。
・「FBX プラグイン（fbxmaya）を読み込めませんでした」
    ウィンドウ → 設定/プリファレンス → プラグイン マネージャ で fbxmaya を入れます。
・「書き出すものが見つかりませんでした」
    スキンの付いたキャラクター、カメラ、表示されているメッシュのどれも無いときに出ます。
・カメラのファイルができない
    置いたカメラが無いか、正投影のカメラだけです。persp はキーを打つと書き出します。
・動画が作られない／「ffmpeg の変換に失敗しました」
    スクリプトエディタに ffmpeg のメッセージが出ています。
・終わりの一覧に「注意」が出た
    T スタンスに戻せなかった骨などの名前です。モデルの形を MotionCheck 3D で確かめてください。
・シーンが元に戻らなかったと知らされた
    保存せずに、シーンを開き直してください（書き出しの前に保存してあります）。
・MotionCheck 3D で動きの速さが合わない
    下部バーの FPS を、Maya のシーンと同じ値にします。

■ 関連するスクリプト
・motioncheck3d_import.py … MotionCheck 3D で直した動きを、Maya に戻す
・motioncheck3d_poselines.py … MotionCheck 3D と同じ姿勢の線を、Maya のビューに出す
'''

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


def _dialog(message, buttons=None, with_help=False):
    u"""知らせる・聞くダイアログ。押されたボタンの名前を返す。

    with_help=True のときは、最後のボタンの手前に「ヘルプ」を足す。
    「ヘルプ」が押されたら、ヘルプを出して、閉じたあとに同じダイアログへ戻る。
    """
    print(u'[{0}] {1}'.format(TITLE, message))
    if _is_batch():
        return None
    buttons = list(buttons or [u'閉じる'])
    shown = buttons[:-1] + [HELP_LABEL] + buttons[-1:] if with_help else buttons
    while True:
        answer = cmds.confirmDialog(title=TITLE, message=message, button=shown,
                                    defaultButton=buttons[-1], cancelButton=buttons[-1],
                                    dismissString=buttons[-1])
        if not with_help or answer != HELP_LABEL:
            return answer
        show_help(modal=True)


# ====================================================================
# ヘルプ
# ====================================================================
def _help_text():
    u"""ヘルプの文。終わりに、いまの環境（ffmpeg が見つかるか、など）を足す"""
    lines = [HELP_TEXT.rstrip(), u'', u'■ いまの環境']
    try:
        ffmpeg = _find_ffmpeg()
        lines.append(u'・ffmpeg: {0}'.format(
            ffmpeg if ffmpeg else u'見つかりません（プレビュー動画は作れません）'))
    except Exception:
        pass
    try:
        loaded = cmds.pluginInfo('fbxmaya', q=True, loaded=True)
        lines.append(u'・FBX プラグイン（fbxmaya）: {0}'.format(
            u'読み込み済み' if loaded else u'まだ読み込んでいません（書き出すときに読み込みます）'))
    except Exception:
        pass
    try:
        lines.append(u'・Maya: {0}'.format(cmds.about(version=True)))
    except Exception:
        pass
    return u'\n'.join(lines) + u'\n'


def open_help_page(*_args):
    u"""図解つきのヘルプ（HTML）をブラウザで開く。開けなければ、場所を出力するだけ（エラーにはしない）"""
    print(u'[{0}] {1}: {2}'.format(TITLE, HELP_WEB_LABEL, HELP_URL))
    try:
        import webbrowser
        return bool(webbrowser.open(HELP_URL))
    except Exception:
        traceback.print_exc()
        return False


def _help_layout(form, on_close):
    u"""form（formLayout）の中に、ヘルプの文と「ブラウザで開く」「閉じる」ボタンを並べる"""
    field = cmds.scrollField(parent=form, text=_help_text(), editable=False, wordWrap=True)
    web = cmds.button(parent=form, label=HELP_WEB_LABEL, height=28, command=open_help_page)
    close = cmds.button(parent=form, label=u'閉じる', height=28, command=on_close)
    cmds.formLayout(form, e=True,
                    attachForm=[(field, 'top', 6), (field, 'left', 6), (field, 'right', 6),
                                (web, 'left', 6), (web, 'right', 6),
                                (close, 'left', 6), (close, 'right', 6), (close, 'bottom', 6)],
                    attachControl=[(field, 'bottom', 6, web), (web, 'bottom', 6, close)])


def _help_dialog_ui():
    u"""layoutDialog の中身（ほかのダイアログの上に重ねて出すとき用）"""
    form = cmds.setParent(q=True)
    cmds.formLayout(form, e=True, width=680, height=620)    # layoutDialog は大きさを変えられない
    _help_layout(form, lambda *_: cmds.layoutDialog(dismiss='close'))


def _help_window():
    u"""ふつうのウインドウ（開いたまま、Maya を操作できる）"""
    if cmds.window(_HELP_WINDOW, exists=True):
        cmds.deleteUI(_HELP_WINDOW)
    cmds.window(_HELP_WINDOW, title=HELP_TITLE, widthHeight=(680, 620), sizeable=True)
    form = cmds.formLayout()
    _help_layout(form, lambda *_: cmds.deleteUI(_HELP_WINDOW))
    cmds.showWindow(_HELP_WINDOW)


def show_help(modal=False):
    u"""ヘルプを出す。

    modal=False: ふつうのウインドウで出す（開いたまま Maya を操作できる）。
    modal=True:  ほかのダイアログ（保存ダイアログなど）の上に重ねて出す。閉じるまで待つ。
    バッチモードでは、文をそのまま出力する。出せなくても、エラーにはしない。
    """
    if _is_batch():
        print(_help_text())
        print(u'{0}: {1}'.format(HELP_WEB_LABEL, HELP_URL))
        return
    if modal:
        try:
            cmds.layoutDialog(ui=_help_dialog_ui, title=HELP_TITLE)
            return
        except Exception:           # 重ねて出せない Maya では、ふつうのウインドウで出す
            traceback.print_exc()
    try:
        _help_window()
    except Exception:               # ウインドウを出せなくても、文は読めるようにする
        traceback.print_exc()
        print(_help_text())


def _register_help_hook():
    u"""保存ダイアログのボタン（MEL）から show_help を呼べるように、__main__ に置く。

    このファイルは、ドロップ・貼り付け・import のどれでも動くので、モジュール名では呼べない。
    """
    import __main__
    setattr(__main__, _HELP_HOOK, show_help)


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
def _next_scene_path(path):
    u"""名前の末尾の番号を 1 つ増やしたパス（まだ無い名前になるまで増やす）。

    shot_v03.ma → shot_v04.ma、shot9.ma → shot10.ma、番号が無ければ shot.ma → shot_01.ma
    """
    folder, base = os.path.split(path)
    stem, ext = os.path.splitext(base)
    found = re.search(r'(\d+)$', stem)
    if found:
        head, digits = stem[:found.start()], found.group(1)
        number, width = int(digits) + 1, len(digits)
    else:
        first = re.search(r'(\d+)$', FIRST_NUMBER)
        digits = first.group(1) if first else '01'
        head = stem + (FIRST_NUMBER[:first.start()] if first else '_')
        number, width = int(digits), len(digits)
    while True:
        candidate = os.path.join(folder, u'{0}{1}{2}'.format(head, str(number).zfill(width), ext))
        if not os.path.exists(candidate):
            return candidate.replace('\\', '/')
        number += 1


def _scene_type(path):
    return 'mayaBinary' if path.lower().endswith('.mb') else 'mayaAscii'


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
        cmds.file(save=True, type=_scene_type(path))
        return path, True

    # 変更が無ければ保存し直さない（読み取り専用のファイルでも書き出せるように）
    if not cmds.file(q=True, modified=True):
        return path, False
    if not INCREMENT_SCENE_SAVE:
        try:
            cmds.file(save=True)
        except RuntimeError as err:
            raise ExportError(u'シーンを保存できませんでした。\n{0}'.format(err))
        return path, True

    # 上書きせず、末尾の番号を増やした名前で保存する（元のファイルはそのまま残る）
    new_path = _next_scene_path(path)
    cmds.file(rename=new_path)
    try:
        cmds.file(save=True, type=_scene_type(new_path))
    except RuntimeError as err:
        cmds.file(rename=path)          # 保存できなかったら、シーンの名前を元に戻す
        raise ExportError(u'シーンを保存できませんでした。\n{0}\n{1}'.format(new_path, err))
    return new_path, True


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


def _visibility_animated(dag_path):
    u"""そのノードか親の「表示」に、キーやコンストレイントなどがつながっているか。

    カットごとに出したり消したりしている小物は、実行したときのフレームでたまたま
    隠れていても、ずっと隠してあるものとは区別して書き出す。
    """
    parts = dag_path.split('|')[1:]
    for i in range(len(parts), 0, -1):
        node = '|' + '|'.join(parts[:i])
        try:
            if cmds.listConnections(node + '.visibility', source=True, destination=False):
                return True
        except (RuntimeError, ValueError):
            pass
    return False


def find_background(chars):
    u"""キャラクターにもカメラにも入らないメッシュ（背景や小物）。

    返すのは (一覧, 隠れていて除いた数, いまは隠れているが表示にキーがあるので入れた数)

    スキンでキャラクターに付いているメッシュと、キャラクターの骨の下にあるメッシュ
    （モデルの方に入る）は除く。それ以外は、骨にコンストレイントで付けた小物も含めて全部。
    """
    char_shapes = set()
    roots = []
    for char in chars:
        char_shapes.update(char['shapes'])
        roots.append(char['root'] + '|')

    meshes = []
    hidden = 0
    sometimes = 0
    for shape in cmds.ls(type='mesh', long=True, noIntermediate=True) or []:
        if shape in char_shapes or any(shape.startswith(root) for root in roots):
            continue
        transform = cmds.listRelatives(shape, parent=True, fullPath=True)[0]
        if transform in meshes:
            continue
        if VISIBLE_MESH_ONLY and not _is_visible(shape):
            # いまのフレームで隠れているだけ（表示にキーがある）なら入れる
            if not _visibility_animated(shape):
                hidden += 1
                continue
            sometimes += 1
        meshes.append(transform)
    return meshes, hidden, sometimes


def find_constrained(nodes):
    u"""nodes のうち、コンストレイントで動いているもの（親がコンストレイントされているものも含む）。

    これらは、書き出すときに再生範囲を 1 フレームごとにベイクして、キーにして出す
    （FBX の書き出しの中でベイクするので、シーンのコンストレイントはそのまま残る）。
    """
    cache = {}

    def driven(path):
        if path not in cache:
            try:
                sources = cmds.listConnections(path, source=True, destination=False) or []
                cache[path] = bool(sources and cmds.ls(sources, type='constraint'))
            except (RuntimeError, ValueError):
                cache[path] = False
        return cache[path]

    found = []
    for node in nodes:
        parts = node.split('|')[1:]
        if any(driven('|' + '|'.join(parts[:i])) for i in range(len(parts), 0, -1)):
            found.append(node)
    return found


# ====================================================================
# 3. 書き出し先とファイル名
# ====================================================================
def _strip_kind(name, chars):
    u"""前に書き出したファイルを選んだとき用に、名前の後ろの _camera などを外す"""
    lower = name.lower()
    tails = ['_camera', '_bg']
    for char in chars:
        tails.append('_{0}_model'.format(char['name']).lower())
        tails.append('_{0}_anim'.format(char['name']).lower())
    for tail in sorted(tails, key=len, reverse=True):
        if lower.endswith(tail) and len(name) > len(tail):
            return name[:-len(tail)]
    return name


def _split_output(path, chars, default_name):
    u"""選ばれたパスを (フォルダ, ファイル名の頭) に分ける"""
    path = os.path.normpath(path)
    if os.path.isdir(path):
        return path, default_name
    out_dir, base = os.path.split(path)
    if base.lower().endswith('.fbx'):
        base = base[:-4]
    base = re.sub(r'[\\/:*?"<>|]+', '_', _strip_kind(base, chars)).strip(' ._')
    return out_dir, base or default_name


def _camera_labels(cameras):
    u"""カメラの選択肢に出す名前（重ならない最短の名前） → フルパス"""
    labels = []
    for cam in cameras:
        short = (cmds.ls(cam) or [cam])[0]
        labels.append((short, cam))
    return labels


def _mel_string(text):
    return u'"' + text.replace(u'\\', u'\\\\').replace(u'"', u'\\"') + u'"'


def _define_option_procs(labels, checked, selected):
    u"""保存ダイアログの右側に出す「オプション」欄（チェックボックス・カメラ・ヘルプ）を作る MEL

    fileDialog2 のオプション欄は MEL のプロシージャで作る決まりなので、ここで定義する。
    「書き出す」を押したときに、チェックとカメラを optionVar に控える。
    「ヘルプ…」は、保存ダイアログの上に重ねてヘルプを出す（閉じると、保存ダイアログに戻る）。
    """
    _register_help_hook()
    items = u''.join(u'    menuItem -label {0};\n'.format(_mel_string(label))
                     for label in [CURRENT_VIEW] + [l for l, _ in labels])
    names = [CURRENT_VIEW] + [l for l, _ in labels]
    index = names.index(selected) + 1 if selected in names else (2 if labels else 1)
    mel.eval(u'''
global proc mc3dExportOptionsCreate(string $parent) {{
    setParent $parent;
    columnLayout -adjustableColumn true -rowSpacing 8;
    checkBox -label {check_label} -value {checked} mc3dPbCheck;
    optionMenu -label {cam_label} mc3dPbCam;
{items}    optionMenu -e -select {index} mc3dPbCam;
    text -align "left" -label {note};
    separator -style "in";
    button -label {help_label} -annotation {help_note} -command {help_command};
}}
global proc mc3dExportOptionsCommit(string $parent) {{
    optionVar -intValue "{pb}" `checkBox -q -value mc3dPbCheck`;
    optionVar -stringValue "{cam}" `optionMenu -q -value mc3dPbCam`;
    optionVar -intValue "{seen}" 1;
}}
'''.format(check_label=_mel_string(u'プレイブラストのプレビュー動画（mp4）も作る'),
           cam_label=_mel_string(u'動画のカメラ'),
           note=_mel_string(u'動画は「名前_preview.mp4」で同じフォルダにできます（ffmpeg が必要）'),
           help_label=_mel_string(HELP_LABEL + u'…'),
           help_note=_mel_string(u'使い方・できるファイル・困ったときの説明を出します'),
           help_command=_mel_string(u'python("{0}(True)")'.format(_HELP_HOOK)),
           checked=1 if checked else 0, items=items, index=index,
           pb=_PB_VAR, cam=_PB_CAM_VAR, seen=_PB_SEEN_VAR))


def _ask_output(scene_path, chars, default_name, cameras=()):
    u"""書き出し先のフォルダとファイル名、プレビュー動画を作るかを聞く。

    返すのは (フォルダ, ファイル名の頭, 動画を作るか, 動画のカメラ（None は現在のビュー）)。
    取り消されたら None
    """
    scene_dir = os.path.dirname(scene_path)
    start_dir = ''
    if cmds.optionVar(exists=_LAST_DIR_VAR):
        start_dir = cmds.optionVar(q=_LAST_DIR_VAR) or ''
    if not start_dir or not os.path.isdir(start_dir):
        start_dir = os.path.join(scene_dir, OUTPUT_DIR_NAME)
        if not os.path.isdir(start_dir):
            start_dir = scene_dir

    labels = _camera_labels(cameras)
    checked = bool(cmds.optionVar(q=_PB_VAR)) if cmds.optionVar(exists=_PB_VAR) else False
    selected = cmds.optionVar(q=_PB_CAM_VAR) if cmds.optionVar(exists=_PB_CAM_VAR) else ''

    args = dict(
        fileMode=0, dialogStyle=2,
        caption=u'書き出し先とファイル名（この名前の後ろに _model / _anim / _camera / _bg が付きます）',
        okCaption=u'書き出す',
        fileFilter='FBX (*.fbx)',
        # フォルダにファイル名まで付けて渡すと、その名前が入った状態で開く
        startingDirectory=os.path.join(start_dir, default_name + '.fbx').replace('\\', '/'))

    # 保存ダイアログの右側に、チェックボックスとカメラの欄を足す。
    # 足せなかったとき（古い Maya など）は、ふつうの保存ダイアログのあとで聞く
    picked = None
    with_options = False
    try:
        _define_option_procs(labels, checked, selected)
        cmds.optionVar(intValue=(_PB_SEEN_VAR, 0))
        picked = cmds.fileDialog2(optionsUICreate='mc3dExportOptionsCreate',
                                  optionsUICommit='mc3dExportOptionsCommit', **args)
        with_options = True
    except (RuntimeError, TypeError):
        traceback.print_exc()
    if not with_options:
        picked = cmds.fileDialog2(**args)
    if not picked:
        return None

    if with_options and cmds.optionVar(q=_PB_SEEN_VAR):
        playblast = bool(cmds.optionVar(q=_PB_VAR))
        selected = cmds.optionVar(q=_PB_CAM_VAR) or ''
    else:
        yes = u'作る'
        playblast = _dialog(u'プレイブラストのプレビュー動画（mp4）も作りますか？',
                            [yes, u'作らない'], with_help=True) == yes
        try:
            cmds.optionVar(intValue=(_PB_VAR, int(playblast)))
        except RuntimeError:
            pass
        if not selected and labels:
            selected = labels[0][0]
    camera = dict(labels).get(selected)             # 見つからなければ現在のビュー

    out_dir, base = _split_output(picked[0], chars, default_name)
    try:
        cmds.optionVar(stringValue=(_LAST_DIR_VAR, out_dir.replace('\\', '/')))
    except RuntimeError:
        pass
    return out_dir, base, playblast, camera


# ====================================================================
# プレイブラストのプレビュー動画（mp4）
#
# PNG の連番でプレイブラストして、ffmpeg で H.264 の mp4 にする
# （QuickTime Player でも再生できる形式：High / yuv420p / BT.709 / AAC）。
# ====================================================================
def _find_ffmpeg():
    path = FFMPEG_PATH or shutil.which('ffmpeg')
    return path if path and os.path.isfile(path) else None


def _active_model_panel():
    u"""フォーカス中のビューポート。無ければ、表示中の最初のビューポート"""
    panel = cmds.getPanel(withFocus=True)
    if panel and cmds.getPanel(typeOf=panel) == 'modelPanel':
        return panel
    for p in cmds.getPanel(visiblePanels=True) or []:
        if cmds.getPanel(typeOf=p) == 'modelPanel':
            return p
    raise ExportError(u'ビューポート（modelPanel）が見つかりません。')


def _timeline_sound():
    u"""タイムラインに表示中のサウンドの (ファイルパス, 開始フレーム)。無ければ None"""
    try:
        slider = mel.eval('$tmp = $gPlayBackSlider')
        node = cmds.timeControl(slider, q=True, sound=True)
        if node and cmds.objExists(node):
            path = cmds.getAttr(node + '.filename')
            offset = cmds.getAttr(node + '.offset')
            if path and os.path.isfile(path):
                return path, offset
    except Exception:
        pass
    return None


def _playblast_mp4(output_path, camera, start, end, fps):
    u"""camera（None なら現在のビュー）でプレイブラストして、output_path に mp4 を作る。大きさを返す"""
    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        raise ExportError(u'ffmpeg が見つかりません。スクリプト先頭の FFMPEG_PATH に、'
                          u'ffmpeg のフルパスを書いてください。')
    if camera and not cmds.objExists(camera):
        raise ExportError(u'カメラが見つかりません: {0}'.format(camera))
    width = cmds.getAttr('defaultResolution.width')
    height = cmds.getAttr('defaultResolution.height')
    panel = _active_model_panel()
    cmds.setFocus(panel)
    now = cmds.currentTime(q=True)

    temp_dir = tempfile.mkdtemp(prefix='mc3d_pb_')
    base = os.path.join(temp_dir, 'pb')
    try:
        # 選んだカメラにビューを一時的に切り替え、終わったら元に戻す
        orig_cam = cmds.modelPanel(panel, q=True, camera=True)
        if camera:
            cmds.modelPanel(panel, e=True, camera=camera)
        try:
            cmds.playblast(filename=base, format='image', compression='png',
                           startTime=start, endTime=end, widthHeight=(width, height),
                           percent=100, quality=100, framePadding=4,
                           showOrnaments=PLAYBLAST_HUD, offScreen=True, viewer=False,
                           forceOverwrite=True, clearCache=True)
        finally:
            if camera:
                cmds.modelPanel(panel, e=True, camera=orig_cam)
            cmds.currentTime(now)

        if not [f for f in os.listdir(temp_dir) if f.lower().endswith('.png')]:
            raise ExportError(u'プレイブラストの画像が書き出されませんでした。')

        command = [ffmpeg, '-y', '-framerate', str(fps), '-start_number', str(int(start)),
                   '-i', base + '.%04d.png']
        sound = _timeline_sound() if PLAYBLAST_AUDIO else None
        if sound:
            audio_path, audio_offset = sound
            # 音声の開始位置を、プレイブラストの開始フレームに合わせる
            shift = (audio_offset - start) / fps
            if shift > 0:
                command += ['-itsoffset', '%.4f' % shift, '-i', audio_path]
            else:
                command += ['-ss', '%.4f' % -shift, '-i', audio_path]
        # 縦横を偶数にし、BT.709 の色情報を付け、開いてすぐ再生できるようにする
        command += [
            '-vf', ('scale=trunc(iw/2)*2:trunc(ih/2)*2'
                    ':out_color_matrix=bt709:out_range=tv,format=yuv420p'),
            '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
            '-crf', str(PLAYBLAST_CRF), '-preset', 'veryfast',
            '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
            '-color_range', 'tv', '-tag:v', 'avc1', '-movflags', '+faststart',
        ]
        if sound:
            command += ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-shortest']
        command += [output_path]

        flags = 0x08000000 if os.name == 'nt' else 0    # Windows でコンソールの窓を出さない
        done = subprocess.run(command, capture_output=True, text=True, creationflags=flags)
        if done.returncode != 0:
            print(done.stderr)
            raise ExportError(u'ffmpeg の変換に失敗しました（詳しくはスクリプトエディタを見てください）。')
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)

    if not os.path.isfile(output_path) or os.path.getsize(output_path) == 0:
        raise ExportError(u'動画が作られませんでした: {0}'.format(output_path))
    return os.path.getsize(output_path)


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


def _apply_fbx_settings(animation, start, end, warnings, cameras=False, scenery=False):
    u"""animation: 骨やカメラの動きを焼いて出す。scenery: 背景・小物（メッシュ + 動き）"""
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
            'FBXExportSkins -v {0}'.format(_fbx_bool(scenery)),
            'FBXExportShapes -v {0}'.format(_fbx_bool(scenery)),
            'FBXExportEmbeddedTextures -v {0}'.format(_fbx_bool(scenery and EMBED_TEXTURES)),
            # コントロールリグやコンストレイントで動いている骨を、骨そのもののキーに焼く
            'FBXExportBakeComplexAnimation -v true',
            'FBXExportBakeComplexStart -v {0}'.format(start),
            'FBXExportBakeComplexEnd -v {0}'.format(end),
            'FBXExportBakeComplexStep -v 1',
            'FBXExportBakeResampleAnimation -v true',
            # 動かない骨のキーも残す（全部の骨にトラックがある方が、モデルへ当てたとき確実）。
            # 背景は動かないものが大半なので、動かないもののキーは落としてファイルを小さくする
            'FBXExportApplyConstantKeyReducer -v {0}'.format(_fbx_bool(scenery)),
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


def _default_output(scene_path):
    return (os.path.join(os.path.dirname(scene_path), OUTPUT_DIR_NAME),
            _safe_name(os.path.splitext(os.path.basename(scene_path))[0]))


def _export_all(output=None, playblast=None, playblast_camera=None):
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
    cameras, skipped_ortho = find_cameras() if EXPORT_CAMERAS else ([], 0)
    scenery, hidden_scenery, sometimes_scenery = find_background(chars) if EXPORT_BG else ([], 0, 0)
    if not chars and not cameras and not scenery:
        raise ExportError(u'書き出すものが見つかりませんでした。\n'
                          u'（スキンの付いたキャラクター・カメラ・表示されているメッシュのどれもありません）')

    # --- 書き出し先とファイル名 ---
    default_dir, default_name = _default_output(scene_path)
    if output:
        out_dir, scene_name = _split_output(output, chars, default_name)
    elif _is_batch():
        out_dir, scene_name = default_dir, default_name
    else:
        asked = _ask_output(scene_path, chars, default_name, cameras)
        if asked is None:
            return None
        out_dir, scene_name, asked_playblast, asked_camera = asked
        if playblast is None:
            playblast, playblast_camera = asked_playblast, asked_camera
    playblast = bool(playblast)

    # 動画を作るのに ffmpeg が無いときは、長い書き出しを始める前に知らせる
    if playblast and not _find_ffmpeg() and not output and not _is_batch():
        go_on = u'動画なしで続ける'
        answer = _dialog(u'ffmpeg が見つからないので、プレビュー動画（mp4）を作れません。\n\n'
                         u'ffmpeg をインストールして PATH を通すか、スクリプト先頭の FFMPEG_PATH に\n'
                         u'ffmpeg のフルパスを書いてください。', [go_on, u'やめる'], with_help=True)
        if answer != go_on:
            return None
        playblast = False

    # 保存ダイアログが上書きを聞くのは、入力した名前そのもののファイルだけ。
    # 実際に作るのは後ろに _model などを付けたファイルなので、ここで確かめる
    planned = []
    for char in chars:
        planned.append('{0}_{1}_anim.fbx'.format(scene_name, char['name']))
        planned.append('{0}_{1}_model.fbx'.format(scene_name, char['name']))
    if cameras:
        planned.append('{0}_camera.fbx'.format(scene_name))
    if scenery:
        planned.append('{0}_bg.fbx'.format(scene_name))
    if playblast:
        planned.append('{0}_preview.mp4'.format(scene_name))
    existing = [n for n in planned if os.path.exists(os.path.join(out_dir, n))]
    if existing and not output and not _is_batch():
        overwrite = u'上書きする'
        shown = existing[:8] + ([u'… ほか {0} 個'.format(len(existing) - 8)] if len(existing) > 8 else [])
        answer = _dialog(u'同じ名前のファイルが {0} 個あります。上書きしますか？\n\n{1}\n\nフォルダ: {2}'.format(
            len(existing), u'\n'.join(u'  ' + n for n in shown), out_dir), [overwrite, u'やめる'])
        if answer != overwrite:
            return None

    if not os.path.isdir(out_dir):
        try:
            os.makedirs(out_dir)
        except OSError as err:
            raise ExportError(u'書き出し先のフォルダを作れませんでした。\n{0}\n{1}'.format(out_dir, err))

    start = int(round(cmds.playbackOptions(q=True, minTime=True)))
    end = int(round(cmds.playbackOptions(q=True, maxTime=True)))
    fps = _scene_fps()

    result = {
        'scene': scene_path, 'saved': did_save, 'dir': out_dir, 'chars': chars,
        'start': start, 'end': end, 'fps': fps,
        'files': [], 'errors': [], 'warnings': [], 'notes': [], 'cameras': [], 'bg': 0,
        'baked': [], 'movie': None,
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
        if skipped_ortho:
            result['notes'].append(u'正投影のカメラ {0} 台は書き出していません。'.format(skipped_ortho))
        if cameras:
            _apply_fbx_settings(True, start, end, result['warnings'], cameras=True)
            path = os.path.join(out_dir, '{0}_camera.fbx'.format(scene_name))
            try:
                size = _export_selection(cameras, path)
                result['files'].append((path, size))
                result['cameras'] = [_short(c) for c in cameras]
                result['baked'].extend(find_constrained(cameras))
            except (RuntimeError, ExportError) as err:
                result['errors'].append(u'カメラ: {0}'.format(str(err).strip()))

        # --- 背景・小物（骨にコンストレイントで付けた小物もあるので、リグを外す前に焼く） ---
        if hidden_scenery:
            result['notes'].append(
                u'背景・小物: 隠れているメッシュ {0} 個は入れていません。'.format(hidden_scenery))
        if sometimes_scenery:
            result['notes'].append(
                u'背景・小物: いまのフレームでは隠れているメッシュ {0} 個も、表示にキーがあるので入れました'
                u'（MotionCheck 3D では、ずっと表示されます）。'.format(sometimes_scenery))
        if scenery:
            _apply_fbx_settings(True, start, end, result['warnings'], scenery=True)
            path = os.path.join(out_dir, '{0}_bg.fbx'.format(scene_name))
            try:
                size = _export_selection(scenery, path)
                result['files'].append((path, size))
                result['bg'] = len(scenery)
                result['baked'].extend(find_constrained(scenery))
            except (RuntimeError, ExportError) as err:
                result['errors'].append(u'背景・小物: {0}'.format(str(err).strip()))

        # --- モデル（T スタンス） ---
        clean = _export_models(chars, out_dir, scene_name, result) if chars else True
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

    # --- プレビュー動画（シーンを元に戻したあとの、いまのアニメーションを撮る） ---
    if playblast:
        path = os.path.join(out_dir, '{0}_preview.mp4'.format(scene_name))
        try:
            size = _playblast_mp4(path, playblast_camera, start, end, fps)
            result['files'].append((path, size))
            result['movie'] = _short(playblast_camera) if playblast_camera else CURRENT_VIEW
        except (RuntimeError, ExportError, OSError) as err:
            result['errors'].append(u'プレビュー動画: {0}'.format(str(err).strip()))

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
    if result['bg']:
        lines.append(u'背景・小物: メッシュ {0} 個'.format(result['bg']))
    elif EXPORT_BG:
        lines.append(u'背景・小物: なし（キャラクター以外に、表示されているメッシュがありません）')
    if result['movie']:
        lines.append(u'プレビュー動画: カメラ {0}'.format(result['movie']))
    if result['baked']:
        lines.append(u'コンストレイントで動くもの {0} 個は、動きをベイクして出しました（{1}）'.format(
            len(result['baked']), _names(result['baked'])))
    lines.append(u'シーン: {0}'.format(
        u'{0} として保存しました'.format(os.path.basename(result['scene'])) if result['saved']
        else u'変更が無いので、保存し直していません'))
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


def run(output=None, playblast=None, playblast_camera=None):
    u"""書き出しを実行する。結果（辞書）を返す。失敗・取り消しのときは None

    output: 書き出し先（例 r'D:/out/shot01.fbx'）。渡すとダイアログを出さず、
            D:/out に shot01_camera.fbx などを作る。省くと保存ダイアログで聞く。
    playblast: True でプレビュー動画（名前_preview.mp4）も作る。省くと保存ダイアログの
            チェックに従う（ダイアログを出さないときは作らない）。
    playblast_camera: 動画のカメラ名。省くと、ダイアログで選んだカメラ（無ければ現在のビュー）。
    """
    try:
        result = _export_all(output, playblast, playblast_camera)
    except ExportError as err:
        _dialog(u'{0}'.format(err), with_help=True)
        return None
    except Exception as err:        # 想定していないエラーも、黙って終わらせない
        traceback.print_exc()
        _dialog(u'書き出しの途中でエラーが出ました。\n{0}\n\n'
                u'詳しくはスクリプトエディタを見てください。'.format(err), with_help=True)
        return None
    if result is None:
        return None

    open_label = u'フォルダを開く'
    if _dialog(_report(result), [open_label, u'閉じる'], with_help=True) == open_label:
        _open_folder(result['dir'])
    return result


def onMayaDroppedPythonFile(*_args):
    u"""このファイルを Maya のビューにドロップしたときに呼ばれる"""
    run()


if __name__ == '__main__':
    run()
