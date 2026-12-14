# -*- coding: utf-8 -*-
# ======================================================================
# MotionCheck 3D の「姿勢ライン」を Blender の 3D ビューに出す
#
# 骨の流れが分かるように、アーマチュアの骨に沿った太い色つきの線を、部位ごとにオン / オフします。
#
#   腰・肩 … 左右のももの付け根を結ぶ線と、左右の肩（上腕の付け根）を結ぶ線（赤）
#   背骨   … 腰から背骨のいちばん上（首元）まで、背骨の骨を 1 本ずつ結ぶ（青）
#   左腕 / 右腕 … 肩（上腕の付け根）→ ひじ → 手首（左＝緑、右＝黄）
#   左足 / 右足 … ももの付け根 → ひざ → 足首（左＝緑、右＝黄）
#
# 色と部位は MotionCheck 3D の姿勢ラインと同じです。
#
# しくみ
#   線は、ビューに重ねて描くだけです（オーバーレイ）。シーンにオブジェクトは作りません。
#   レンダリングや書き出しには入りません。オーバーレイを切ると、線も消えます。
#   どれを出すかはシーンに覚えるので、.blend を保存すれば次に開いたときも同じです。
#   骨は名前から探します（MotionCheck 3D と同じ探し方）。
#
# 使い方（どちらでも）
#   ・アドオンとして入れる：プリファレンス > アドオン > 「ディスクからインストール」で
#     このファイルを選び、「MotionCheck 3D Pose Lines」にチェックを入れる
#     （入れておけば、Blender を開くたびに使える）
#   ・テキストエディタでこのファイルを開いて「スクリプト実行」（その回だけ使える）
#   どちらも、3D ビューのサイドバー（N キー）の「MotionCheck」タブに「姿勢ライン」が出ます。
#
# 対象：Blender 3.6 以降。
# ======================================================================
import re

import bpy
import gpu
from gpu_extras.batch import batch_for_shader

bl_info = {
    "name": "MotionCheck 3D Pose Lines",
    "author": "MotionCheck 3D",
    "version": (1, 0, 0),
    "blender": (3, 6, 0),
    "location": "3D Viewport > Sidebar (N) > MotionCheck",
    "description": "骨の流れが分かる姿勢ライン（腰・肩 / 背骨 / 腕 / 足）を 3D ビューに出す",
    "category": "Animation",
}

RED = (0.898, 0.220, 0.180, 1.0)
BLUE = (0.184, 0.482, 1.0, 1.0)
GREEN = (0.208, 0.769, 0.416, 1.0)
YELLOW = (0.949, 0.714, 0.122, 1.0)

# (key, 表示名, 色, 初めから入れておくか)
PARTS = (
    ('girdle', "腰・肩（赤）", RED, True),
    ('spine', "背骨（青）", BLUE, True),
    ('armL', "左腕（緑）", GREEN, False),
    ('armR', "右腕（黄）", YELLOW, False),
    ('legL', "左足（緑）", GREEN, False),
    ('legR', "右足（黄）", YELLOW, False),
)
HANDLE_KEY = 'motioncheck3d_pose_lines_handle'


# ====================================================================
# 骨を名前から探す（MotionCheck 3D の ik.js / poseGuide.js と同じ決め方）
#
# ここは Blender に依らない。bones は [(名前, 親の番号 または None), ...]。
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
# Blender：アーマチュアごとの線（骨の名前で持つ）
# ====================================================================
_cache = {}


def lines_for(obj):
    u"""{部位: [[骨の名前, ...], ...]}。骨の数が変わったら探し直す"""
    bones = obj.data.bones
    signature = (obj.data.name, len(bones))
    cached = _cache.get(obj.name)
    if cached and cached[0] == signature:
        return cached[1]
    index = dict((bone.name, i) for i, bone in enumerate(bones))
    listed = [(bone.name, index[bone.parent.name] if bone.parent else None) for bone in bones]
    lines = dict((part, [[listed[i][0] for i in line] for line in found])
                 for part, found in detect_chains(listed).items())
    _cache[obj.name] = (signature, lines)
    return lines


def _armatures(context, settings):
    found = []
    for obj in context.visible_objects:
        if obj.type != 'ARMATURE':
            continue
        if settings.only_selected and not obj.select_get() and obj != context.active_object:
            continue
        found.append(obj)
    return found


# ====================================================================
# 描く
# ====================================================================
def _shader():
    u"""(シェーダー, 太い線を描けるものか)。Blender の版で名前が違うので順に試す"""
    for name in ('POLYLINE_UNIFORM_COLOR', '3D_POLYLINE_UNIFORM_COLOR'):
        try:
            return gpu.shader.from_builtin(name), True
        except Exception:        # 無い名前を渡すと例外になる
            pass
    for name in ('UNIFORM_COLOR', '3D_UNIFORM_COLOR'):
        try:
            return gpu.shader.from_builtin(name), False
        except Exception:
            pass
    return None, False


def _draw():
    context = bpy.context
    scene = context.scene
    settings = getattr(scene, 'mc_pose_lines', None) if scene else None
    if not settings or not settings.show:
        return
    space = context.space_data
    overlay = getattr(space, 'overlay', None)
    if overlay is not None and not overlay.show_overlays:
        return
    parts = [(key, color) for key, _label, color, _on in PARTS if getattr(settings, key)]
    if not parts:
        return
    armatures = _armatures(context, settings)
    if not armatures:
        return
    shader, thick = _shader()
    if shader is None:
        return

    try:
        depsgraph = context.evaluated_depsgraph_get()
    except Exception:
        depsgraph = None

    # 色ごとに、線（ワールド座標の点の並び）を集める
    strips = {}
    for obj in armatures:
        try:
            posed = obj.evaluated_get(depsgraph) if depsgraph else obj
        except Exception:
            posed = obj
        if posed.pose is None:
            continue
        pose_bones = posed.pose.bones
        world = posed.matrix_world
        lines = lines_for(obj)
        for key, color in parts:
            for names in lines.get(key, ()):
                coords = []
                for name in names:
                    bone = pose_bones.get(name)
                    if bone is not None:
                        coords.append(tuple(world @ bone.head))
                if len(coords) >= 2:
                    strips.setdefault(color, []).append(coords)
    if not strips:
        return

    gpu.state.blend_set('ALPHA')
    gpu.state.depth_test_set('NONE' if settings.on_top else 'LESS_EQUAL')
    try:
        shader.bind()
        if thick:
            shader.uniform_float("viewportSize", gpu.state.viewport_get()[2:])
            shader.uniform_float("lineWidth", settings.width)
        else:
            gpu.state.line_width_set(settings.width)
        for color, lines in strips.items():
            shader.uniform_float("color", color)
            for coords in lines:
                batch_for_shader(shader, 'LINE_STRIP', {"pos": coords}).draw(shader)
    finally:
        gpu.state.line_width_set(1.0)
        gpu.state.depth_test_set('NONE')
        gpu.state.blend_set('NONE')


def _redraw(_self=None, context=None):
    context = context or bpy.context
    manager = getattr(context, 'window_manager', None)
    for window in (manager.windows if manager else ()):
        for area in window.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()


# ====================================================================
# 設定とパネル
# ====================================================================
class MCPoseLineSettings(bpy.types.PropertyGroup):
    show: bpy.props.BoolProperty(
        name="姿勢ラインを表示", description="骨の流れが分かる太い線を、ビューに重ねて出す",
        default=False, update=_redraw)
    girdle: bpy.props.BoolProperty(
        name=PARTS[0][1], description="左右のももの付け根を結ぶ線と、左右の肩を結ぶ線",
        default=PARTS[0][3], update=_redraw)
    spine: bpy.props.BoolProperty(
        name=PARTS[1][1], description="腰から背骨のいちばん上（首元）まで",
        default=PARTS[1][3], update=_redraw)
    armL: bpy.props.BoolProperty(
        name=PARTS[2][1], description="左の肩 → ひじ → 手首", default=PARTS[2][3], update=_redraw)
    armR: bpy.props.BoolProperty(
        name=PARTS[3][1], description="右の肩 → ひじ → 手首", default=PARTS[3][3], update=_redraw)
    legL: bpy.props.BoolProperty(
        name=PARTS[4][1], description="左のももの付け根 → ひざ → 足首", default=PARTS[4][3], update=_redraw)
    legR: bpy.props.BoolProperty(
        name=PARTS[5][1], description="右のももの付け根 → ひざ → 足首", default=PARTS[5][3], update=_redraw)
    only_selected: bpy.props.BoolProperty(
        name="選んだアーマチュアだけ", description="切ると、見えているアーマチュア全部に出す",
        default=False, update=_redraw)
    width: bpy.props.FloatProperty(
        name="太さ", description="線の太さ（ピクセル）", default=6.0, min=1.0, max=30.0, update=_redraw)
    on_top: bpy.props.BoolProperty(
        name="いつも手前に表示", description="メッシュに隠れないように描く", default=True, update=_redraw)


class MOTIONCHECK_OT_pose_lines_all(bpy.types.Operator):
    bl_idname = "motioncheck.pose_lines_all"
    bl_label = "姿勢ラインの部位をまとめて切り替える"
    bl_options = {'REGISTER', 'UNDO'}

    on: bpy.props.BoolProperty(default=True)

    def execute(self, context):
        settings = context.scene.mc_pose_lines
        for key, _label, _color, _on in PARTS:
            setattr(settings, key, self.on)
        if self.on:
            settings.show = True
        return {'FINISHED'}


class MOTIONCHECK_OT_pose_lines_rescan(bpy.types.Operator):
    bl_idname = "motioncheck.pose_lines_rescan"
    bl_label = "骨を探し直す"
    bl_description = "骨の名前や親子を変えたあとに押す"

    def execute(self, context):
        _cache.clear()
        _redraw(context=context)
        return {'FINISHED'}


def _active_armature(context):
    obj = context.active_object
    if obj is None:
        return None
    if obj.type == 'ARMATURE':
        return obj
    return obj.find_armature() if hasattr(obj, 'find_armature') else None


class VIEW3D_PT_mc_pose_lines(bpy.types.Panel):
    bl_label = "姿勢ライン"
    bl_idname = "VIEW3D_PT_mc_pose_lines"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "MotionCheck"

    def draw(self, context):
        layout = self.layout
        settings = context.scene.mc_pose_lines
        layout.prop(settings, 'show', toggle=True, icon='HIDE_OFF' if settings.show else 'HIDE_ON')

        column = layout.column(align=True)
        column.enabled = settings.show
        for key, _label, _color, _on in PARTS:
            column.prop(settings, key)
        row = column.row(align=True)
        row.operator(MOTIONCHECK_OT_pose_lines_all.bl_idname, text="全部").on = True
        row.operator(MOTIONCHECK_OT_pose_lines_all.bl_idname, text="なし").on = False

        column = layout.column()
        column.enabled = settings.show
        column.prop(settings, 'only_selected')
        column.prop(settings, 'width')
        column.prop(settings, 'on_top')

        # 選んでいるアーマチュアで、骨が見つからなかった部位を知らせる
        obj = _active_armature(context)
        if obj is not None:
            lines = lines_for(obj)
            missing = [label.split("（")[0] for key, label, _color, _on in PARTS if key not in lines]
            box = layout.box()
            if missing:
                box.label(text="{0}：骨が見つからない部位".format(obj.name), icon='ERROR')
                box.label(text="、".join(missing))
            else:
                box.label(text="{0}：全部の部位が見つかりました".format(obj.name), icon='CHECKMARK')
            box.operator(MOTIONCHECK_OT_pose_lines_rescan.bl_idname, icon='FILE_REFRESH')


CLASSES = (MCPoseLineSettings, MOTIONCHECK_OT_pose_lines_all, MOTIONCHECK_OT_pose_lines_rescan, VIEW3D_PT_mc_pose_lines)


def _remove_handler():
    handle = bpy.app.driver_namespace.pop(HANDLE_KEY, None)
    if handle is not None:
        try:
            bpy.types.SpaceView3D.draw_handler_remove(handle, 'WINDOW')
        except (ValueError, RuntimeError):
            pass


def register():
    # テキストエディタから実行し直したときに、前の回のものが残らないようにする
    _remove_handler()
    for cls in CLASSES:
        old = getattr(bpy.types, cls.__name__, None)
        if old is not None:
            try:
                bpy.utils.unregister_class(old)
            except (RuntimeError, ValueError):
                pass
        bpy.utils.register_class(cls)
    bpy.types.Scene.mc_pose_lines = bpy.props.PointerProperty(type=MCPoseLineSettings)
    bpy.app.driver_namespace[HANDLE_KEY] = bpy.types.SpaceView3D.draw_handler_add(
        _draw, (), 'WINDOW', 'POST_VIEW')
    _redraw()


def unregister():
    _remove_handler()
    if hasattr(bpy.types.Scene, 'mc_pose_lines'):
        del bpy.types.Scene.mc_pose_lines
    for cls in reversed(CLASSES):
        try:
            bpy.utils.unregister_class(cls)
        except (RuntimeError, ValueError):
            pass
    _cache.clear()
    _redraw()


if __name__ == '__main__':
    register()
