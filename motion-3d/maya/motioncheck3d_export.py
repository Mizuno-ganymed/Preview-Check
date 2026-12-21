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
# ヘルプ（使い方・できるファイル・困ったとき）。図解つき・大きな文字の HTML が、ブラウザで開く
#   ・保存ダイアログの右側の「オプション」欄にある「ヘルプ…」ボタン
#   ・終わりの一覧や、エラーを知らせるダイアログの「ヘルプ」ボタン
#   ・ヘルプだけを開く：  import motioncheck3d_export; motioncheck3d_export.show_help()
#   インターネットは使わない。このスクリプトの終わりに入っている HTML を、Maya の一時フォルダに
#   motioncheck3d_export_help.html として書き出して、そのファイルをブラウザで開く。
#   ブラウザで開けなかったときだけ、Maya の中に、文字だけのヘルプのウインドウを出す。
#
# 対象：Maya 2022 以降（Python 3）。fbxmaya プラグインが必要です。
# ======================================================================
from __future__ import print_function

import io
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
# 図解つきのヘルプ（HTML）。中身は、このファイルの終わりの HELP_HTML。
# 「ヘルプ」を押すと、Maya の一時フォルダにこの名前で書き出して、ブラウザで開く
HELP_HTML_NAME = 'motioncheck3d_export_help.html'
# HTML の中の、「いまの環境」を書き足す場所の目印
_HELP_ENV_MARK = u'<!-- MC3D_ENV -->'
HELP_WEB_LABEL = u'図解つきのヘルプをブラウザで開く'
HELP_LABEL = u'ヘルプ'
_HELP_WINDOW = 'mc3dExportHelpWindow'
# 保存ダイアログのボタン（MEL）から呼ぶための名前（__main__ に置く）
_HELP_HOOK = '_mc3d_export_show_help'

HELP_TEXT = u'''■ このスクリプトは
Maya のシーンから、MotionCheck 3D で見るための FBX を、まとめて書き出します。
（対象：Maya 2022 以降。FBX プラグイン fbxmaya を使います）
ふつうは、「ヘルプ」を押すと、図解つき・大きな文字のヘルプがブラウザで開きます。
（インターネットは使いません。スクリプトに入っている HTML を、PC の一時フォルダに書き出して開きます）
この文字だけのヘルプは、ブラウザで開けなかったときに出ます。
下の「図解つきのヘルプをブラウザで開く」で、もう一度試せます。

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
    「ヘルプ…」… ヘルプをブラウザで開く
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
    「ヘルプ」が押されたら、ヘルプ（ブラウザ）を開いて、同じダイアログへ戻る。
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
def _env_lines():
    u"""いまの環境（ffmpeg が見つかるか、など）を、1 行ずつの文にして返す"""
    lines = []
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
    return lines


def _help_text():
    u"""文字だけのヘルプの文。終わりに、いまの環境を足す"""
    return u'\n'.join([HELP_TEXT.rstrip(), u'', u'■ いまの環境'] + _env_lines()) + u'\n'


def _help_html():
    u"""図解つきのヘルプ（HTML）。目印のところに、いまの環境を書き足す"""
    from html import escape
    items = u''.join(u'  <li>{0}</li>\n'.format(escape(line.lstrip(u'・'))) for line in _env_lines())
    if not items:
        return HELP_HTML
    block = u'<h3>いまの環境</h3>\n<ul>\n{0}</ul>'.format(items)
    return HELP_HTML.replace(_HELP_ENV_MARK, block, 1)


def help_page_path():
    u"""図解つきのヘルプ（HTML）を書き出す場所。Maya の一時フォルダ（分からなければ OS の一時フォルダ）"""
    folder = ''
    try:
        folder = cmds.internalVar(userTmpDir=True) or ''
    except Exception:
        pass
    if not folder or not os.path.isdir(folder):
        folder = tempfile.gettempdir()
    return os.path.join(folder, HELP_HTML_NAME).replace('\\', '/')


def write_help_page():
    u"""図解つきのヘルプ（HTML）を一時フォルダに書き出して、そのパスを返す（毎回書き直す）"""
    path = help_page_path()
    with io.open(path, 'w', encoding='utf-8', newline='\n') as handle:
        handle.write(_help_html())
    return path


def open_help_page(*_args):
    u"""図解つきのヘルプ（HTML）をブラウザで開く。

    インターネット上のページではなく、このスクリプトに入っている HTML（HELP_HTML）を
    一時フォルダに書き出して、そのファイルを開く。開けなくても、エラーにはしない。
    """
    try:
        path = write_help_page()
    except Exception:
        traceback.print_exc()
        print(u'[{0}] 図解つきのヘルプを書き出せませんでした。'.format(TITLE))
        return False
    print(u'[{0}] {1}: {2}'.format(TITLE, HELP_WEB_LABEL, path))
    try:
        import webbrowser
        from pathlib import Path
        if webbrowser.open(Path(path).as_uri()):
            return True
    except Exception:
        traceback.print_exc()
    _open_folder(path)              # ブラウザを呼べないときは、OS の「開く」に任せる
    return True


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
    u"""ヘルプを出す。図解つきのヘルプ（HTML）を、ブラウザで開く。

    ブラウザで開けなかったときだけ、Maya の中に、文字だけのヘルプを出す。
      modal=False: ふつうのウインドウで出す（開いたまま Maya を操作できる）。
      modal=True:  ほかのダイアログ（保存ダイアログなど）の上に重ねて出す。閉じるまで待つ。
    バッチモードでは、文をそのまま出力する。出せなくても、エラーにはしない。
    """
    if _is_batch():
        print(_help_text())
        return
    if open_help_page():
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
    「ヘルプ…」は、ヘルプをブラウザで開く（保存ダイアログは、開いたまま）。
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
           help_note=_mel_string(u'使い方・できるファイル・困ったときの説明を、ブラウザで開きます'),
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


# ====================================================================
# 図解つきのヘルプ（HTML）
#
# 「図解つきのヘルプをブラウザで開く」で、一時フォルダに書き出して開く中身。
# maya/export_help.html の写しなので、ここを直接は直さない。直すときは export_help.html を直して、
# motion-3d フォルダで  python3 tests/sync_export_help.py --write  を実行する。
# ====================================================================
HELP_HTML = r'''<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<script>/* これまでの公開用のアドレスで開いたときは、新しいアドレスの同じページへ移る（PC に書き出して開いたときは、何もしない） */ if (location.hostname === 'motioncheck-video.kouitimizuno.workers.dev') { document.documentElement.hidden = true; location.replace('https://motioncheck.ganymed.app' + location.pathname + location.search + location.hash); }</script>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MotionCheck 3D 書き出し（Maya）：ヘルプ</title>
<!--
  Maya の書き出しスクリプト motioncheck3d_export.py のヘルプ（図解つき）。
  内容は、スクリプトの HELP_TEXT と同じ。スクリプトの設定・ダイアログの文言・ボタン名を変えたときは、
  HELP_TEXT と、このページの両方を直す。
  このページは、スクリプトの中（HELP_HTML）にも同じものが入っている。Maya の「ヘルプ」ボタンは、
  それを PC の一時フォルダに書き出して、ブラウザで開く（インターネットは使わない）。
  そのとき、「いまの環境」の欄（MC3D_ENV の目印のところ）に、ffmpeg などの様子を書き足す。
  このファイルを直したら、motion-3d フォルダで  python3 tests/sync_export_help.py --write  を実行して入れ直す。
  図はすべて模式図（Maya や MotionCheck 3D の実際の画面を写したものではない）。
  このファイルだけで表示できる（ほかのファイルを読み込まない）。
-->
<style>
  :root {
    --bg: #f6f7f9; --panel: #ffffff; --panel-2: #eef1f6; --line: #d3d8e2; --text: #1b1e25; --muted: #5c6474;
    --accent: #2563d9; --on: #ffffff; --warn-bg: #fff4d6; --warn-line: #e0a400; --ok-bg: #e3f6ea;
    --c-model: #2f6fe4; --c-anim: #1f9d55; --c-camera: #b97f00; --c-bg: #7c4ddb; --c-mp4: #d9532c;
    --size: 19px;
    color-scheme: light;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #15171c; --panel: #1d2027; --panel-2: #252932; --line: #3a4050; --text: #e9ebf0; --muted: #a0a7b6;
      --accent: #6ea0ff; --on: #10131a; --warn-bg: #3a3118; --warn-line: #d9a520; --ok-bg: #1c3526;
      --c-model: #6ea0ff; --c-anim: #4fd08a; --c-camera: #f2b61f; --c-bg: #b79cff; --c-mp4: #ff8a66;
      color-scheme: dark;
    }
  }
  * { box-sizing: border-box; }
  html { font-size: var(--size); scroll-behavior: smooth; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font-family: "Hiragino Kaku Gothic ProN", "Hiragino Sans", "BIZ UDPGothic", "Yu Gothic UI", "Meiryo", sans-serif;
    line-height: 1.85; -webkit-text-size-adjust: 100%;
  }
  main { max-width: 980px; margin: 0 auto; padding: 24px 22px 80px; }
  header.top { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; justify-content: space-between; }
  h1 { font-size: 1.75rem; line-height: 1.35; margin: 8px 0 4px; }
  h2 {
    font-size: 1.4rem; line-height: 1.4; margin: 64px 0 14px; padding: 6px 0 6px 14px;
    border-left: 8px solid var(--accent); scroll-margin-top: 16px;
  }
  h3 { font-size: 1.12rem; margin: 30px 0 8px; }
  p { margin: 10px 0; }
  a { color: var(--accent); }
  code, kbd {
    font-family: "Cascadia Mono", Consolas, "SFMono-Regular", Menlo, monospace; font-size: 0.92em;
    background: var(--panel-2); border: 1px solid var(--line); border-radius: 5px; padding: 1px 6px;
    overflow-wrap: anywhere;
  }
  pre {
    background: var(--panel-2); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px;
    overflow-x: auto; line-height: 1.6; font-size: 0.9rem;
  }
  pre code { background: none; border: 0; padding: 0; font-size: 1em; overflow-wrap: normal; }
  .lead { font-size: 1.08rem; }
  .muted { color: var(--muted); }
  .size { display: flex; align-items: center; gap: 8px; font-size: 0.85rem; color: var(--muted); }
  .size button {
    font: inherit; font-size: 1.1rem; font-weight: 700; min-width: 48px; height: 44px; cursor: pointer;
    color: var(--text); background: var(--panel); border: 1px solid var(--line); border-radius: 8px;
  }
  .size button:hover { border-color: var(--accent); }
  nav.toc { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 20px; margin: 22px 0 0; }
  nav.toc ol { margin: 6px 0; padding-left: 1.5em; columns: 2; column-gap: 40px; }
  nav.toc li { break-inside: avoid; padding: 2px 0; }
  @media (max-width: 640px) { nav.toc ol { columns: 1; } }

  figure { margin: 18px 0 8px; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 14px 10px; }
  figure svg { display: block; width: 100%; height: auto; }
  figcaption { color: var(--muted); font-size: 0.86rem; margin-top: 6px; text-align: center; }

  /* 図の中で使う線と文字 */
  svg text { fill: var(--text); font-family: inherit; }
  svg .t-muted { fill: var(--muted); }
  svg .t-on { fill: var(--on); }
  svg .box { fill: var(--panel-2); stroke: var(--line); stroke-width: 2; }
  svg .win { fill: var(--panel); stroke: var(--muted); stroke-width: 2; }
  svg .bar { fill: var(--panel-2); stroke: var(--muted); stroke-width: 2; }
  svg .ln { fill: none; stroke: var(--muted); stroke-width: 2; }
  svg .thin { fill: none; stroke: var(--line); stroke-width: 1.5; }
  svg .arrow { fill: none; stroke: var(--accent); stroke-width: 4; stroke-linecap: round; stroke-linejoin: round; }
  svg .dash { stroke-dasharray: 9 8; }
  svg .accent { fill: var(--accent); }
  svg .accent-line { fill: none; stroke: var(--accent); stroke-width: 3; }
  svg .num { fill: var(--accent); }
  .k-model { color: var(--c-model); } .k-anim { color: var(--c-anim); } .k-camera { color: var(--c-camera); }
  .k-bg { color: var(--c-bg); } .k-mp4 { color: var(--c-mp4); }
  svg .f-model { fill: var(--c-model); } svg .f-anim { fill: var(--c-anim); } svg .f-camera { fill: var(--c-camera); }
  svg .f-bg { fill: var(--c-bg); } svg .f-mp4 { fill: var(--c-mp4); }
  svg .st-model { fill: none; stroke: var(--c-model); } svg .st-anim { fill: none; stroke: var(--c-anim); }
  svg .st-camera { fill: none; stroke: var(--c-camera); } svg .st-bg { fill: none; stroke: var(--c-bg); }
  svg .st-mp4 { fill: none; stroke: var(--c-mp4); }

  /* 手順 */
  ol.steps { list-style: none; padding: 0; margin: 14px 0; counter-reset: step; }
  ol.steps > li {
    counter-increment: step; position: relative; padding: 4px 0 14px 62px; min-height: 52px;
  }
  ol.steps > li::before {
    content: counter(step); position: absolute; left: 0; top: 2px; width: 44px; height: 44px; border-radius: 50%;
    background: var(--accent); color: var(--on); font-weight: 700; font-size: 1.15rem;
    display: flex; align-items: center; justify-content: center;
  }
  ol.steps > li strong { font-size: 1.05rem; }

  /* できるファイルのカード */
  .files { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 14px; margin: 16px 0; }
  .file { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; border-top: 8px solid currentColor; }
  .file > * { color: var(--text); }
  .file svg { width: 92px; height: 92px; display: block; margin: 2px auto 6px; color: inherit; }
  .file .name { font-family: "Cascadia Mono", Consolas, Menlo, monospace; font-weight: 700; font-size: 0.95rem; overflow-wrap: anywhere; }
  .file .name b { color: inherit; }
  .file p { margin: 6px 0 0; font-size: 0.93rem; line-height: 1.7; }
  .file.k-model .name b { color: var(--c-model); } .file.k-anim .name b { color: var(--c-anim); }
  .file.k-camera .name b { color: var(--c-camera); } .file.k-bg .name b { color: var(--c-bg); }
  .file.k-mp4 .name b { color: var(--c-mp4); }

  table { border-collapse: collapse; width: 100%; margin: 14px 0; background: var(--panel); font-size: 0.95rem; }
  th, td { border: 1px solid var(--line); padding: 10px 12px; text-align: left; vertical-align: top; line-height: 1.65; }
  th { background: var(--panel-2); white-space: nowrap; }
  .table-wrap { overflow-x: auto; }
  table.settings td:nth-child(-n+2) code { white-space: nowrap; overflow-wrap: normal; }
  .chip { display: inline-block; border-radius: 999px; padding: 0 12px; font-weight: 700; font-size: 0.88rem; border: 2px solid currentColor; white-space: nowrap; }
  .no { color: var(--muted); font-weight: 700; white-space: nowrap; }

  .note { background: var(--warn-bg); border-left: 8px solid var(--warn-line); border-radius: 8px; padding: 12px 16px; margin: 16px 0; }
  .tip { background: var(--ok-bg); border-left: 8px solid var(--c-anim); border-radius: 8px; padding: 12px 16px; margin: 16px 0; }

  /* 困ったとき */
  details { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; margin: 10px 0; }
  details > summary { cursor: pointer; padding: 14px 16px; font-weight: 700; list-style-position: outside; margin-left: 1.2em; }
  details > div { padding: 0 18px 14px; border-top: 1px solid var(--line); }
  footer { margin-top: 70px; padding-top: 18px; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.85rem; }

  @media print {
    :root { --bg: #fff; --panel: #fff; --panel-2: #f1f1f1; --line: #999; --text: #000; --muted: #444; --size: 12pt; }
    .size, nav.toc { display: none; }
    h2 { break-after: avoid; margin-top: 30px; } figure, .file, details { break-inside: avoid; }
    details > div { display: block; }
  }
</style>
</head>
<body>
<main>

<header class="top">
  <div>
    <div class="muted">Maya 用スクリプト <code>motioncheck3d_export.py</code></div>
    <h1>MotionCheck 3D 書き出し：ヘルプ</h1>
  </div>
  <div class="size" aria-label="文字の大きさ">
    文字の大きさ
    <button type="button" id="size-down" title="文字を小さく">小</button>
    <button type="button" id="size-up" title="文字を大きく">大</button>
  </div>
</header>

<p class="lead">Maya のシーンから、MotionCheck 3D で見るための FBX を、まとめて書き出すスクリプトです。<br>
<span class="muted">対象：Maya 2022 以降。FBX プラグイン（fbxmaya）を使います。</span></p>

<figure>
  <svg viewBox="0 0 940 250" role="img" aria-label="全体の流れ：Maya のシーンでスクリプトを実行すると FBX ができ、それを MotionCheck 3D にドロップして見る">
    <defs>
      <marker id="ah" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
        <path d="M0 0 L10 5 L0 10 z" class="accent"/>
      </marker>
    </defs>
    <!-- Maya のシーン -->
    <rect class="box" x="10" y="30" width="230" height="170" rx="14"/>
    <text x="125" y="62" text-anchor="middle" font-size="20" font-weight="700">Maya のシーン</text>
    <g class="ln" stroke-linecap="round">
      <circle cx="70" cy="100" r="11"/><path d="M70 111 V150 M48 124 H92 M70 150 L56 180 M70 150 L84 180"/>
    </g>
    <g class="ln"><rect x="112" y="104" width="40" height="28" rx="3"/><path d="M152 112 L172 102 V134 L152 124"/></g>
    <g class="ln"><path d="M186 180 V140 L206 122 L226 140 V180 Z"/></g>
        <text x="125" y="226" text-anchor="middle" font-size="17">キャラクター・カメラ・背景</text>
    <path class="arrow" d="M252 115 H296" marker-end="url(#ah)"/>
    <!-- スクリプト -->
    <rect class="box" x="312" y="30" width="190" height="170" rx="14"/>
    <text x="407" y="62" text-anchor="middle" font-size="20" font-weight="700">スクリプトを実行</text>
    <path class="ln" d="M376 86 H422 L440 104 V168 H376 Z M422 86 V104 H440"/>
    <text x="408" y="140" text-anchor="middle" font-size="18" font-weight="700" class="num">.py</text>
    <text x="407" y="226" text-anchor="middle" font-size="17">ビューにドロップ</text>
    <path class="arrow" d="M514 115 H558" marker-end="url(#ah)"/>
    <!-- ファイル -->
    <rect class="box" x="574" y="30" width="150" height="170" rx="14"/>
    <text x="649" y="62" text-anchor="middle" font-size="20" font-weight="700">ファイル</text>
    <g font-size="15" font-weight="700" text-anchor="middle">
      <rect class="f-model" x="594" y="78" width="110" height="22" rx="5"/><text class="t-on" x="649" y="95">_model.fbx</text>
      <rect class="f-anim" x="594" y="104" width="110" height="22" rx="5"/><text class="t-on" x="649" y="121">_anim.fbx</text>
      <rect class="f-camera" x="594" y="130" width="110" height="22" rx="5"/><text class="t-on" x="649" y="147">_camera.fbx</text>
      <rect class="f-bg" x="594" y="156" width="110" height="22" rx="5"/><text class="t-on" x="649" y="173">_bg.fbx</text>
    </g>
    <text x="649" y="226" text-anchor="middle" font-size="17">＋ プレビュー動画</text>
    <path class="arrow" d="M736 115 H780" marker-end="url(#ah)"/>
    <!-- MotionCheck 3D -->
    <rect class="box" x="796" y="30" width="134" height="170" rx="14"/>
    <text x="863" y="58" text-anchor="middle" font-size="17" font-weight="700">MotionCheck</text>
    <text x="863" y="80" text-anchor="middle" font-size="17" font-weight="700">3D</text>
    <rect class="win" x="816" y="94" width="94" height="80" rx="6"/>
    <path class="accent" d="M852 118 L880 134 L852 150 Z"/>
    <text x="863" y="226" text-anchor="middle" font-size="17">ドロップして見る</text>
  </svg>
  <figcaption>図 1　全体の流れ（模式図）</figcaption>
</figure>

<nav class="toc" aria-label="目次">
  <strong>目次</strong>
  <ol>
    <li><a href="#run">実行のしかた</a></li>
    <li><a href="#flow">実行すると起きること</a></li>
    <li><a href="#dialog">保存ダイアログ</a></li>
    <li><a href="#files">できるファイル</a></li>
    <li><a href="#what">書き出されるもの・されないもの</a></li>
    <li><a href="#preview">プレビュー動画（mp4）</a></li>
    <li><a href="#view">MotionCheck 3D で見る</a></li>
    <li><a href="#settings">スクリプト先頭の設定</a></li>
    <li><a href="#batch">ダイアログを出さずに実行する</a></li>
    <li><a href="#trouble">困ったとき</a></li>
    <li><a href="#related">関連するスクリプト</a></li>
  </ol>
</nav>

<!-- ============================================================ -->
<h2 id="run">1. 実行のしかた</h2>
<p>どれでも同じ結果になります。いちばん簡単なのは、ドラッグ＆ドロップです。</p>

<figure>
  <svg viewBox="0 0 940 300" role="img" aria-label="スクリプトのファイルを Maya のビューにドラッグ＆ドロップする">
    <!-- フォルダ側 -->
    <rect class="win" x="10" y="40" width="250" height="220" rx="10"/>
    <rect class="bar" x="10" y="40" width="250" height="34" rx="10"/>
    <text x="26" y="63" font-size="16" class="t-muted">ダウンロードしたフォルダ</text>
    <path class="accent-line" d="M96 104 H148 L170 126 V206 H96 Z M148 104 V126 H170"/>
    <text x="133" y="170" text-anchor="middle" font-size="22" font-weight="700" class="num">.py</text>
    <text x="135" y="238" text-anchor="middle" font-size="16">motioncheck3d_export.py</text>
    <!-- 矢印 -->
    <text x="560" y="62" text-anchor="middle" font-size="21" font-weight="700" class="num">つかんで、ビューの上で離す</text>
    <!-- Maya 側 -->
    <rect class="win" x="440" y="100" width="490" height="190" rx="10"/>
    <rect class="bar" x="440" y="100" width="490" height="34" rx="10"/>
    <text x="456" y="123" font-size="16" class="t-muted">Maya</text>
    <rect class="box" x="456" y="146" width="458" height="130" rx="6"/>
    <g class="thin"><path d="M470 250 L900 250 M500 232 L870 232 M540 216 L830 216 M560 250 L620 216 M700 250 L700 216 M830 250 L770 216"/></g>
    <g class="ln" stroke-linecap="round"><circle cx="700" cy="172" r="9"/><path d="M700 181 V212 M682 190 H718 M700 212 L690 236 M700 212 L710 236"/></g>
    <text x="474" y="170" font-size="16" class="t-muted">ビュー</text>
    <path class="arrow dash" d="M190 150 C 300 70, 440 80, 566 176" marker-end="url(#ah)"/>
    <path class="accent" d="M580 184 l0 30 l8 -7 l6 13 l6 -3 l-6 -12 l10 -1 z"/>
  </svg>
  <figcaption>図 2　ファイルを Maya のビューにドラッグ＆ドロップする（模式図）</figcaption>
</figure>

<h3>ほかの方法</h3>
<ul>
  <li><strong>スクリプトエディタ</strong>（Python のタブ）に、ファイルの中身を貼り付けて実行する</li>
  <li><strong>シェルフに登録する</strong>（何度も使うとき）。次の 2 行を Python のシェルフボタンにします。
<pre><code>import sys; sys.path.insert(0, r'このファイルのあるフォルダ')
import motioncheck3d_export; motioncheck3d_export.run()</code></pre></li>
  <li><strong>ヘルプだけを開く</strong>（このページがブラウザで開きます）：
<pre><code>import motioncheck3d_export; motioncheck3d_export.show_help()</code></pre></li>
</ul>

<!-- ============================================================ -->
<h2 id="flow">2. 実行すると起きること</h2>
<ol class="steps">
  <li><strong>シーンを保存します</strong>（変更があるときだけ）。<br>
    上書きはせず、名前の末尾の番号を 1 つ増やした別のファイルにします。</li>
  <li><strong>書き出すものを探します。</strong><br>スキンの付いたキャラクター、カメラ、それ以外のメッシュ（背景・小物）。</li>
  <li><strong>保存ダイアログが出ます。</strong><br>書き出し先のフォルダとファイル名を決めて「書き出す」を押します。</li>
  <li><strong>ファイルを書き出します。</strong><br>付けた名前の後ろに種類を足したファイルを、そのフォルダに作ります。</li>
  <li><strong>シーンを元の状態に戻します。</strong><br>T スタンスにするための変更は取り消します（ここでは保存しません）。</li>
  <li><strong>終わりの一覧が出ます。</strong><br>書き出したファイル・フレーム範囲・FPS が出ます。FPS は、あとで MotionCheck 3D に入れます。</li>
</ol>

<figure>
  <svg viewBox="0 0 940 190" role="img" aria-label="シーンの保存は、番号を 1 つ増やした別のファイルになる">
    <g>
      <path class="ln" d="M150 30 H214 L240 56 V140 H150 Z M214 30 V56 H240"/>
      <text x="195" y="100" text-anchor="middle" font-size="20" font-weight="700">v03</text>
      <text x="195" y="170" text-anchor="middle" font-size="17">shot_v03.ma</text>
      <text x="195" y="20" text-anchor="middle" font-size="16" class="t-muted">開いていたシーン（そのまま残る）</text>
    </g>
    <path class="arrow" d="M300 85 H430" marker-end="url(#ah)"/>
    <text x="365" y="66" text-anchor="middle" font-size="17" font-weight="700" class="num">番号を 1 つ増やす</text>
    <g>
      <path class="accent-line" d="M490 30 H554 L580 56 V140 H490 Z M554 30 V56 H580"/>
      <text x="535" y="100" text-anchor="middle" font-size="20" font-weight="700" class="num">v04</text>
      <text x="535" y="170" text-anchor="middle" font-size="17">shot_v04.ma</text>
      <text x="535" y="20" text-anchor="middle" font-size="16" class="t-muted">新しく保存したシーン</text>
    </g>
    <text x="640" y="76" font-size="17">番号が無い名前のとき</text>
    <text x="640" y="110" font-size="19"><tspan font-weight="700">shot.ma</tspan> → <tspan font-weight="700" class="num">shot_01.ma</tspan></text>
  </svg>
  <figcaption>図 3　シーンは上書きせず、別の名前で保存します（模式図）</figcaption>
</figure>
<p class="muted">名前の無いシーンのときは、先に保存先を聞きます。上書きで保存したいときは、<a href="#settings">設定</a>の <code>INCREMENT_SCENE_SAVE</code> を <code>False</code> にします。</p>

<!-- ============================================================ -->
<h2 id="dialog">3. 保存ダイアログ</h2>
<figure>
  <svg viewBox="0 0 940 430" role="img" aria-label="保存ダイアログの見取り図。左にフォルダとファイル名、右にオプション欄、下に書き出すとキャンセルのボタン">
    <rect class="win" x="10" y="10" width="920" height="410" rx="10"/>
    <rect class="bar" x="10" y="10" width="920" height="38" rx="10"/>
    <text x="28" y="35" font-size="16" class="t-muted">MotionCheck 3D 書き出し</text>
    <!-- 左：ファイル一覧 -->
    <rect class="box" x="28" y="64" width="560" height="232" rx="6"/>
    <text x="44" y="92" font-size="16" class="t-muted">書き出し先のフォルダ</text>
    <g font-size="17">
      <text x="60" y="130">shot01_hero_model.fbx</text>
      <text x="60" y="160">shot01_hero_anim.fbx</text>
      <text x="60" y="190">shot01_camera.fbx</text>
      <text x="60" y="220">shot01_bg.fbx</text>
    </g>
    <text x="60" y="264" font-size="16" class="t-muted">（前に書き出したファイルが見えます）</text>
    <!-- ファイル名 -->
    <text x="28" y="334" font-size="16">ファイル名</text>
    <rect class="box" x="128" y="312" width="460" height="36" rx="6"/>
    <text x="142" y="336" font-size="17" font-weight="700">shot01</text>
    <!-- 右：オプション -->
    <rect class="box" x="608" y="64" width="304" height="284" rx="6"/>
    <text x="624" y="92" font-size="17" font-weight="700">オプション</text>
    <rect class="win" x="624" y="112" width="20" height="20" rx="3"/>
    <path class="accent-line" d="M628 122 l5 6 l9 -12"/>
    <text x="654" y="126" font-size="16">プレイブラストの</text>
    <text x="654" y="148" font-size="16">プレビュー動画（mp4）も作る</text>
    <text x="624" y="188" font-size="16">動画のカメラ</text>
    <rect class="win" x="624" y="196" width="272" height="32" rx="5"/>
    <text x="636" y="218" font-size="16">（現在のビュー）</text>
    <path class="ln" d="M872 208 l7 8 l7 -8"/>
    <rect class="win" x="624" y="282" width="120" height="34" rx="6"/>
    <text x="684" y="305" text-anchor="middle" font-size="16">ヘルプ…</text>
    <!-- 下：ボタン -->
    <rect class="accent" x="596" y="366" width="150" height="40" rx="7"/>
    <text class="t-on" x="671" y="392" text-anchor="middle" font-size="17" font-weight="700">書き出す</text>
    <rect class="win" x="762" y="366" width="150" height="40" rx="7"/>
    <text x="837" y="392" text-anchor="middle" font-size="17">キャンセル</text>
    <!-- 番号 -->
    <g font-size="18" font-weight="700" text-anchor="middle">
      <circle class="num" cx="560" cy="88" r="16"/><text class="t-on" x="560" y="95">1</text>
      <circle class="num" cx="560" cy="330" r="16"/><text class="t-on" x="560" y="337">2</text>
      <circle class="num" cx="884" cy="88" r="16"/><text class="t-on" x="884" y="95">3</text>
      <circle class="num" cx="570" cy="386" r="16"/><text class="t-on" x="570" y="393">4</text>
    </g>
  </svg>
  <figcaption>図 4　保存ダイアログの見取り図（模式図。実際の見た目は Maya の設定や OS で変わります）</figcaption>
</figure>

<ol class="steps">
  <li><strong>書き出し先のフォルダを選びます。</strong><br>フォルダは、前回の場所を覚えています。</li>
  <li><strong>ファイル名を決めます。</strong>初めはシーン名が入っています。<br>
    ここで付けた名前（図では <code>shot01</code>）が、できるファイルの名前の前半になります。<br>
    前に書き出したファイル（<code>shot01_camera.fbx</code> など）を選ぶと、同じ <code>shot01</code> の名前で書き出し直します。</li>
  <li><strong>オプション欄</strong>（右側）
    <ul>
      <li>「プレイブラストのプレビュー動画（mp4）も作る」… 動画を作るかどうか</li>
      <li>「動画のカメラ」… 書き出すカメラか、「（現在のビュー）」</li>
      <li>「ヘルプ…」… このページをブラウザで開きます（保存ダイアログは、開いたままです）</li>
    </ul>
    チェックとカメラは、次回も覚えています。</li>
  <li><strong>「書き出す」を押します。</strong><br>「キャンセル」を押すと、何も書き出しません。</li>
</ol>
<div class="note">同じ名前のファイルがあるときは、一覧を出して、上書きしてよいか聞きます。</div>

<!-- ============================================================ -->
<h2 id="files">4. できるファイル</h2>
<p>ファイル名を <code>shot01</code> にしたときの例です。<span class="muted">「キャラ名」は、ネームスペースがあればそれ、無ければ一番上のグループ名です。</span></p>

<div class="files">
  <div class="file k-model">
    <svg viewBox="0 0 92 92" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="46" cy="16" r="9"/><path d="M8 34 H84"/><path d="M36 30 H56 V58 H36 Z" fill="currentColor" fill-opacity=".25"/><path d="M40 58 V86 M52 58 V86"/></g></svg>
    <div class="name">shot01_キャラ名<b>_model</b>.fbx</div>
    <p><strong>T スタンスのモデル</strong>（バインドポーズ）。<br>メッシュ + スケルトン。アニメーションなし。キャラクターごとに 1 つ。</p>
  </div>
  <div class="file k-anim">
    <svg viewBox="0 0 92 92" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="52" cy="14" r="8"/><path d="M50 24 L44 50 M48 32 L28 40 M48 32 L68 26 M44 50 L60 64 L56 84 M44 50 L30 66 L14 68"/>
      <path d="M72 46 q10 8 6 22 M80 40 q12 12 8 30" stroke-width="3" opacity=".7"/></g></svg>
    <div class="name">shot01_キャラ名<b>_anim</b>.fbx</div>
    <p><strong>骨のアニメーション</strong>。<br>ジョイントだけ。再生範囲を 1 フレームごとにベイクしたもの。キャラクターごとに 1 つ。</p>
  </div>
  <div class="file k-camera">
    <svg viewBox="0 0 92 92" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="10" y="34" width="46" height="34" rx="4" fill="currentColor" fill-opacity=".25"/><path d="M56 44 L82 32 V70 L56 58"/><circle cx="22" cy="22" r="9"/><circle cx="44" cy="22" r="9"/></g></svg>
    <div class="name">shot01<b>_camera</b>.fbx</div>
    <p><strong>カメラ</strong>。<br>シーンに置いたカメラ全部を 1 つのファイルに。動きはベイクします。</p>
  </div>
  <div class="file k-bg">
    <svg viewBox="0 0 92 92" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10 82 H84"/><path d="M16 82 V46 L36 28 L56 46 V82" fill="currentColor" fill-opacity=".25"/><path d="M30 82 V62 H42 V82"/><rect x="62" y="58" width="18" height="24"/></g></svg>
    <div class="name">shot01<b>_bg</b>.fbx</div>
    <p><strong>背景・小物</strong>。<br>キャラクターとカメラ以外の、表示されているメッシュ全部を 1 つのファイルに。動くものはベイクします。</p>
  </div>
  <div class="file k-mp4">
    <svg viewBox="0 0 92 92" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="8" y="20" width="76" height="52" rx="6" fill="currentColor" fill-opacity=".2"/><path d="M38 34 L60 46 L38 58 Z" fill="currentColor"/></g></svg>
    <div class="name">shot01<b>_preview</b>.mp4</div>
    <p><strong>プレビュー動画</strong>。<br>プレイブラストの動画（H.264）。オプションにチェックを入れたときだけ作ります。</p>
  </div>
</div>

<h3>アニメーションは「ベイク」して出します</h3>
<p>タイムスライダーの<strong>再生範囲</strong>を、<strong>1 フレームごと</strong>にキーにして書き出します。
コンストレイントで動いているカメラ・背景・小物も、同じようにキーにします（シーンのコンストレイントは、そのまま残ります）。</p>
<figure>
  <svg viewBox="0 0 940 210" role="img" aria-label="ベイク：コンストレイントやリグで動いているものを、再生範囲の 1 フレームごとのキーにする">
    <text x="20" y="34" font-size="17" font-weight="700">Maya の中（リグやコンストレイントで動いている）</text>
    <path class="ln" d="M40 90 C 160 20, 260 130, 400 70 S 640 30, 780 84"/>
    <g class="accent"><circle cx="40" cy="90" r="7"/><circle cx="400" cy="70" r="7"/><circle cx="780" cy="84" r="7"/></g>
    <text x="800" y="90" font-size="16">キーは少し</text>
    <text x="20" y="140" font-size="17" font-weight="700">書き出したファイル（1 フレームごとにキー）</text>
    <path class="thin" d="M40 180 H780"/>
    <g class="f-anim">
      <circle cx="40" cy="180" r="6"/><circle cx="77" cy="180" r="6"/><circle cx="114" cy="180" r="6"/><circle cx="151" cy="180" r="6"/><circle cx="188" cy="180" r="6"/>
      <circle cx="225" cy="180" r="6"/><circle cx="262" cy="180" r="6"/><circle cx="299" cy="180" r="6"/><circle cx="336" cy="180" r="6"/><circle cx="373" cy="180" r="6"/>
      <circle cx="410" cy="180" r="6"/><circle cx="447" cy="180" r="6"/><circle cx="484" cy="180" r="6"/><circle cx="521" cy="180" r="6"/><circle cx="558" cy="180" r="6"/>
      <circle cx="595" cy="180" r="6"/><circle cx="632" cy="180" r="6"/><circle cx="669" cy="180" r="6"/><circle cx="706" cy="180" r="6"/><circle cx="743" cy="180" r="6"/><circle cx="780" cy="180" r="6"/>
    </g>
    <text x="800" y="186" font-size="16">再生範囲ぶん</text>
  </svg>
  <figcaption>図 5　ベイク（模式図）。シーンの側は変えません</figcaption>
</figure>

<!-- ============================================================ -->
<h2 id="what">5. 書き出されるもの・されないもの</h2>
<div class="table-wrap">
<table>
  <thead><tr><th>シーンにあるもの</th><th>入るファイル</th><th>補足</th></tr></thead>
  <tbody>
    <tr><td>スキンの付いたメッシュと、そのスケルトン</td>
      <td><span class="chip k-model">_model</span> <span class="chip k-anim">_anim</span></td>
      <td>一番上のジョイントごとに 1 体として扱います</td></tr>
    <tr><td>キャラクターの骨の下にあるメッシュ<br><span class="muted">（骨に直接ぶら下げた小物など）</span></td>
      <td><span class="chip k-model">_model</span></td><td>背景ではなく、モデルに入ります</td></tr>
    <tr><td>キャラクターの、隠してあるメッシュ<br><span class="muted">（非表示の LOD、仮メッシュ）</span></td>
      <td><span class="no">入りません</span></td><td><code>VISIBLE_MESH_ONLY = False</code> にすると入ります</td></tr>
    <tr><td>自分で置いたカメラ</td><td><span class="chip k-camera">_camera</span></td><td>全部を 1 つのファイルに入れます</td></tr>
    <tr><td>persp などの標準カメラ</td><td><span class="chip k-camera">_camera</span><br><span class="muted">キーがあるときだけ</span></td>
      <td>キーを打っていなければ、入りません</td></tr>
    <tr><td>正投影のカメラ<span class="muted">（top / front / side など）</span></td><td><span class="no">入りません</span></td><td></td></tr>
    <tr><td>それ以外の、表示されているメッシュ<br><span class="muted">（背景・小物）</span></td><td><span class="chip k-bg">_bg</span></td>
      <td>表示（Visibility）にキーが打ってあるメッシュは、いま隠れていても入ります</td></tr>
    <tr><td>隠してあるメッシュ、ライト、カーブ、NURBS サーフェス</td><td><span class="no">入りません</span></td><td></td></tr>
  </tbody>
</table>
</div>
<div class="tip">キャラクターが居なくても、カメラや背景があれば、それだけ書き出します。</div>

<!-- ============================================================ -->
<h2 id="preview">6. プレビュー動画（mp4）</h2>
<p>保存ダイアログの「プレイブラストのプレビュー動画（mp4）も作る」にチェックを入れると、
FBX を書き出したあとにプレイブラストして、同じフォルダに <code>名前_preview.mp4</code> を作ります。</p>
<div class="table-wrap">
<table>
  <tbody>
    <tr><th>必要なもの</th><td><strong>ffmpeg</strong>。PATH を通すか、スクリプト先頭の <code>FFMPEG_PATH</code> にフルパスを書きます。<br>
      例：<code>FFMPEG_PATH = r'C:\ffmpeg\bin\ffmpeg.exe'</code><br>
      見つからないときは、書き出しを始める前に知らせます（動画なしで続けることもできます）。</td></tr>
    <tr><th>大きさ</th><td>レンダー設定の解像度</td></tr>
    <tr><th>範囲</th><td>タイムスライダーの再生範囲</td></tr>
    <tr><th>形式</th><td>H.264 の mp4。タイムラインにサウンドがあれば、音声も入ります</td></tr>
    <tr><th>変えられるもの</th><td>画質・HUD の焼き込み・音声（スクリプト先頭の <code>PLAYBLAST_CRF</code> / <code>PLAYBLAST_HUD</code> / <code>PLAYBLAST_AUDIO</code>）</td></tr>
  </tbody>
</table>
</div>

<!-- ============================================================ -->
<h2 id="view">7. MotionCheck 3D で見る</h2>
<figure>
  <svg viewBox="0 0 940 400" role="img" aria-label="MotionCheck 3D の画面の見取り図。ファイルをまとめてドロップし、下のバーで FPS を合わせ、カメラパネルでカメラを選ぶ">
    <!-- 画面 -->
    <rect class="win" x="250" y="20" width="680" height="370" rx="10"/>
    <rect class="bar" x="250" y="20" width="680" height="32" rx="10"/>
    <text x="266" y="42" font-size="16" class="t-muted">MotionCheck 3D</text>
    <rect class="box" x="262" y="62" width="430" height="262" rx="6"/>
    <g class="thin"><path d="M276 300 L678 300 M300 282 L654 282 M330 268 L624 268 M372 300 L420 268 M477 300 L477 268 M582 300 L534 268"/></g>
    <g class="st-model" stroke-width="4" stroke-linecap="round"><circle cx="477" cy="146" r="12"/><path d="M477 158 V214 M448 176 L506 170 M477 214 L462 262 M477 214 L494 262"/></g>
    <g class="st-bg" stroke-width="3"><path d="M580 262 V206 L610 182 L640 206 V262 Z"/></g>
    <!-- カメラパネル -->
    <rect class="box" x="704" y="62" width="214" height="124" rx="6"/>
    <text x="716" y="88" font-size="17" font-weight="700">カメラ</text>
    <rect class="win" x="716" y="100" width="190" height="34" rx="5"/>
    <text x="726" y="123" font-size="15">…_camera / shotCam</text>
    <!-- 下部バー -->
    <rect class="bar" x="262" y="336" width="656" height="42" rx="6"/>
    <path class="accent" d="M284 347 L302 357 L284 367 Z"/>
    <path class="ln" d="M322 357 H640"/>
    <text x="664" y="363" font-size="17">FPS</text>
    <rect class="win" x="706" y="343" width="70" height="28" rx="5"/>
    <text x="741" y="363" text-anchor="middle" font-size="16" font-weight="700">30</text>
    <!-- ドロップするファイル -->
    <g font-size="15" font-weight="700" text-anchor="middle">
      <rect class="f-model" x="16" y="70" width="160" height="28" rx="5"/><text class="t-on" x="96" y="90">…_model.fbx</text>
      <rect class="f-anim" x="16" y="104" width="160" height="28" rx="5"/><text class="t-on" x="96" y="124">…_anim.fbx</text>
      <rect class="f-camera" x="16" y="138" width="160" height="28" rx="5"/><text class="t-on" x="96" y="158">…_camera.fbx</text>
      <rect class="f-bg" x="16" y="172" width="160" height="28" rx="5"/><text class="t-on" x="96" y="192">…_bg.fbx</text>
    </g>
    <path class="arrow dash" d="M186 134 C 250 100, 320 110, 378 168" marker-end="url(#ah)"/>
    <text x="96" y="232" text-anchor="middle" font-size="16">まとめてドロップ</text>
    <!-- 番号 -->
    <g font-size="18" font-weight="700" text-anchor="middle">
      <circle class="num" cx="96" cy="42" r="16"/><text class="t-on" x="96" y="49">1</text>
      <circle class="num" cx="800" cy="357" r="16"/><text class="t-on" x="800" y="364">2</text>
      <circle class="num" cx="890" cy="160" r="16"/><text class="t-on" x="890" y="167">3</text>
    </g>
  </svg>
  <figcaption>図 6　MotionCheck 3D の見取り図（模式図。パネルの位置は、実際の画面と違うことがあります）</figcaption>
</figure>
<ol class="steps">
  <li><strong>書き出した FBX を、全部まとめてドロップします。</strong><br>
    名前の前半が同じ <span class="chip k-model">_model</span> と <span class="chip k-anim">_anim</span> は組として扱い、アニメーションを自動でモデルに当てます。</li>
  <li><strong>下部バーの FPS を、Maya のシーンと同じ値にします。</strong><br>値は、書き出しの終わりの一覧に出ます。</li>
  <li><strong>カメラから見るときは、</strong>カメラパネルの「カメラ」で <code>…_camera / カメラ名</code> を選びます。</li>
</ol>

<!-- ============================================================ -->
<h2 id="settings">8. スクリプト先頭の設定</h2>
<p>スクリプトをテキストエディタで開くと、先頭に設定が並んでいます。ふだんは変えなくて構いません。</p>
<div class="table-wrap">
<table class="settings">
  <thead><tr><th>名前</th><th>初めの値</th><th>意味</th></tr></thead>
  <tbody>
    <tr><td><code>OUTPUT_DIR_NAME</code></td><td><code>'motioncheck_fbx'</code></td><td>ダイアログを出せないとき（バッチ）の、書き出し先のフォルダ名</td></tr>
    <tr><td><code>INCREMENT_SCENE_SAVE</code></td><td><code>True</code></td><td><code>False</code> にすると、シーンを上書きで保存します</td></tr>
    <tr><td><code>FIRST_NUMBER</code></td><td><code>'_01'</code></td><td>名前に番号が無いときに付ける番号</td></tr>
    <tr><td><code>VISIBLE_MESH_ONLY</code></td><td><code>True</code></td><td><code>False</code> にすると、隠してあるメッシュもモデルに入れます</td></tr>
    <tr><td><code>EXPORT_CAMERAS</code></td><td><code>True</code></td><td><code>False</code> にすると、カメラを書き出しません</td></tr>
    <tr><td><code>EXPORT_BG</code></td><td><code>True</code></td><td><code>False</code> にすると、背景・小物を書き出しません</td></tr>
    <tr><td><code>EMBED_TEXTURES</code></td><td><code>True</code></td><td>テクスチャを FBX に埋め込みます</td></tr>
    <tr><td><code>FFMPEG_PATH</code></td><td><code>''</code></td><td>ffmpeg のフルパス（空なら PATH から探します）</td></tr>
    <tr><td><code>PLAYBLAST_CRF</code></td><td><code>18</code></td><td>動画の画質。小さいほど高画質（28=低 / 23=中 / 18=高 / 14=最高）</td></tr>
    <tr><td><code>PLAYBLAST_HUD</code></td><td><code>True</code></td><td>HUD・カメラ名などを焼き込みます</td></tr>
    <tr><td><code>PLAYBLAST_AUDIO</code></td><td><code>True</code></td><td>タイムラインのサウンドを入れます</td></tr>
    <tr><td><code>FBX_VERSION</code></td><td><code>'FBX201800'</code></td><td>FBX のバージョン</td></tr>
  </tbody>
</table>
</div>

<!-- ============================================================ -->
<h2 id="batch">9. ダイアログを出さずに実行する（シェルフ・バッチ）</h2>
<p>書き出し先を渡すと、保存ダイアログを出さずに書き出します。</p>
<pre><code>import motioncheck3d_export
motioncheck3d_export.run(r'D:/out/shot01.fbx')
motioncheck3d_export.run(r'D:/out/shot01.fbx', playblast=True, playblast_camera='shotCam')</code></pre>
<p><code>D:/out</code> に <code>shot01_camera.fbx</code> などを作ります。</p>
<p>バッチモードで書き出し先を渡さないときは、シーンと同じフォルダの中の「<code>motioncheck_fbx</code>」フォルダに、シーン名で書き出します。</p>

<!-- ============================================================ -->
<h2 id="trouble">10. 困ったとき</h2>

<details open>
  <summary>「ffmpeg が見つかりません」</summary>
  <div><p>ffmpeg をインストールして PATH を通すか、スクリプト先頭の <code>FFMPEG_PATH</code> にフルパスを書きます。</p>
  <p><strong>PATH を変えたあとは、Maya を起動し直してください。</strong></p></div>
</details>
<details>
  <summary>「FBX プラグイン（fbxmaya）を読み込めませんでした」</summary>
  <div><p><strong>ウィンドウ → 設定/プリファレンス → プラグイン マネージャ</strong> で、<code>fbxmaya</code> を入れます。</p></div>
</details>
<details>
  <summary>「書き出すものが見つかりませんでした」</summary>
  <div><p>スキンの付いたキャラクター、カメラ、表示されているメッシュのどれも無いときに出ます。</p></div>
</details>
<details>
  <summary>カメラのファイルができない</summary>
  <div><p>置いたカメラが無いか、正投影のカメラだけです。<code>persp</code> は、キーを打つと書き出します。</p></div>
</details>
<details>
  <summary>動画が作られない ／「ffmpeg の変換に失敗しました」</summary>
  <div><p>スクリプトエディタに、ffmpeg のメッセージが出ています。</p></div>
</details>
<details>
  <summary>終わりの一覧に「注意」が出た</summary>
  <div><p>T スタンスに戻せなかった骨などの名前です。モデルの形を MotionCheck 3D で確かめてください。</p></div>
</details>
<details>
  <summary>シーンが元に戻らなかったと知らされた</summary>
  <div><p><strong>保存せずに、シーンを開き直してください。</strong>書き出しの前に保存してあります。</p></div>
</details>
<details>
  <summary>MotionCheck 3D で動きの速さが合わない</summary>
  <div><p>下部バーの FPS を、Maya のシーンと同じ値にします（<a href="#view">7. MotionCheck 3D で見る</a>）。</p></div>
</details>
<p class="muted">Maya の「ヘルプ」ボタンからこのページを開いたときは、この下に「いまの環境」として、ffmpeg が見つかるか・fbxmaya を読み込んでいるか・Maya のバージョンが出ます。</p>
<!-- MC3D_ENV -->

<h3>このページについて（Maya から開いたとき）</h3>
<p>Maya の「ヘルプ」ボタン（保存ダイアログの「ヘルプ…」、終わりの一覧やエラーの知らせの「ヘルプ」）は、インターネット上のページを開いているのではありません。
スクリプトの中に入っている HTML を、PC の一時フォルダに書き出して、そのファイルをブラウザで開いています。</p>
<div class="table-wrap">
<table>
  <tbody>
    <tr><th>書き出す場所</th><td>Maya の一時フォルダ（<code>cmds.internalVar(userTmpDir=True)</code> が返すフォルダ）。<br>
      Windows では、ふつう <code>C:/Users/&lt;ユーザー名&gt;/AppData/Local/Temp/</code></td></tr>
    <tr><th>ファイル名</th><td><code>motioncheck3d_export_help.html</code>（開くたびに書き直します）</td></tr>
  </tbody>
</table>
</div>
<p class="muted">ブラウザで開けなかったときだけ、Maya の中に、文字だけのヘルプのウインドウが出ます。</p>

<!-- ============================================================ -->
<h2 id="related">11. 関連するスクリプト</h2>
<ul>
  <li><a class="site-only" href="motioncheck3d_import.py" download="motioncheck3d_import.py"><code>motioncheck3d_import.py</code></a> … MotionCheck 3D で直した動きを、Maya に戻す</li>
  <li><a class="site-only" href="motioncheck3d_poselines.py" download="motioncheck3d_poselines.py"><code>motioncheck3d_poselines.py</code></a> … MotionCheck 3D と同じ姿勢の線を、Maya のビューに出す</li>
  <li><a class="site-only" href="motioncheck3d_export.py" download="motioncheck3d_export.py"><code>motioncheck3d_export.py</code></a> … この書き出しスクリプト</li>
</ul>
<p class="muted local-only" hidden>スクリプトは、MotionCheck 3D のページからダウンロードできます。</p>

<footer>
  <p>図はすべて模式図です（Maya や MotionCheck 3D の実際の画面を写したものではありません）。</p>
  <p class="site-only"><a href="../">MotionCheck 3D を開く</a></p>
</footer>
</main>

<script>
  // PC のファイルとして開いたとき（Maya から開いたとき）は、サイトの中へのリンクを外す
  if (location.protocol === 'file:') {
    document.querySelectorAll('a.site-only').forEach(function (a) { a.replaceWith.apply(a, Array.prototype.slice.call(a.childNodes)); });
    document.querySelectorAll('p.site-only').forEach(function (p) { p.hidden = true; });
    document.querySelectorAll('.local-only').forEach(function (p) { p.hidden = false; });
  }
  // 文字の大きさ（ブラウザに覚える）
  (function () {
    var KEY = 'motioncheck3d.helpFontSize';
    var MIN = 15, MAX = 30, STEP = 2;
    var size = 19;
    try { size = Number(localStorage.getItem(KEY)) || size; } catch (e) { /* 覚えられなくても動く */ }
    function apply() {
      size = Math.max(MIN, Math.min(MAX, size));
      document.documentElement.style.setProperty('--size', size + 'px');
      try { localStorage.setItem(KEY, String(size)); } catch (e) { /* 同上 */ }
    }
    document.getElementById('size-down').addEventListener('click', function () { size -= STEP; apply(); });
    document.getElementById('size-up').addEventListener('click', function () { size += STEP; apply(); });
    apply();
  })();
</script>
</body>
</html>
'''  # HELP_HTML の終わり


def onMayaDroppedPythonFile(*_args):
    u"""このファイルを Maya のビューにドロップしたときに呼ばれる"""
    run()


if __name__ == '__main__':
    run()
