# retarget_char.py — retarget clips from a source-character GLB onto a
# target-character GLB, headless:
#   blender -b -P tools/retarget_char.py -- <src.glb> <dst.glb> <out.glb> [clipSpec ...]
#
# clipSpec = "srcClipName=outName" — outName should match CHAR_ANIM_PREFS
# names ('idle', 'rifle_fire', 'hit_reaction', 'death', ...) so the game's
# clip lookup finds them. Existing clips on dst (walk/run) are preserved.
#
# Method: per frame, each mapped bone's armature-space world rotation is
# replaced by (source pose delta from rest) applied to the target's rest
# orientation; pelvis translation is delta-mapped and height-scaled.
# Bone pairs are processed parents-first so deltas compose correctly.

import bpy, sys, os
from mathutils import Matrix, Quaternion, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, DST, OUT = argv[0], argv[1], argv[2]
SPECS = [s.split('=') for s in argv[3:]] or [
    ('rifle_aim_idle', 'idle'),   # armed idle exported as 'idle' — gun units
    ('rifle_fire', 'rifle_fire'), # shouldered shots — CHAR_ANIM_PREFS.shoot
    ('hit_reaction', 'hit_reaction'),
    ('death', 'death'),
]

# UE5-style source (mh_*) -> Mixamo-style destination (Grab3D soldier)
BONE_MAP = {
    'pelvis': 'Hips',
    'spine_01': 'Spine', 'spine_03': 'Spine01',
    'neck_01': 'neck', 'head': 'Head',
    'clavicle_l': 'LeftShoulder', 'upperarm_l': 'LeftArm',
    'lowerarm_l': 'LeftForeArm', 'hand_l': 'LeftHand',
    'clavicle_r': 'RightShoulder', 'upperarm_r': 'RightArm',
    'lowerarm_r': 'RightForeArm', 'hand_r': 'RightHand',
    'thigh_l': 'LeftUpLeg', 'calf_l': 'LeftLeg',
    'foot_l': 'LeftFoot', 'ball_l': 'LeftToeBase',
    'thigh_r': 'RightUpLeg', 'calf_r': 'RightLeg',
    'foot_r': 'RightFoot', 'ball_r': 'RightToeBase',
}

def armatures():
    return [o for o in bpy.data.objects if o.type == 'ARMATURE']

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def import_glb(path):
    before = set(armatures())
    bpy.ops.import_scene.gltf(filepath=path)
    new = [a for a in armatures() if a not in before]
    return new[-1] if new else (armatures()[-1] if armatures() else None)

def rest_mats(rig):
    # bone.matrix_local = rest pose in armature space
    return {b.name: b.matrix_local.copy() for b in rig.data.bones}

def pose_mats(rig):
    bpy.context.view_layer.update()
    return {pb.name: pb.matrix.copy() for pb in rig.pose.bones}

def bone_depth(rig, name):
    d, b = 0, rig.data.bones.get(name)
    while b and b.parent:
        d += 1; b = b.parent
    return d

def retarget(src_rig, dst_rig, src_action, out_name, fps=30):
    """Bake src_action onto dst_rig as a new action named out_name."""
    scene = bpy.context.scene
    src_rig.animation_data_create()
    src_rig.animation_data.action = src_action

    rest_s = rest_mats(src_rig)
    rest_d = rest_mats(dst_rig)
    # ordered dst bones: parents before children
    pairs = []
    for sname, dname in BONE_MAP.items():
        if sname in src_rig.pose.bones and dname in dst_rig.pose.bones \
           and sname in rest_s and dname in rest_d:
            pairs.append((sname, dname, bone_depth(dst_rig, dname)))
    pairs.sort(key=lambda t: t[2])
    if not pairs:
        print('[retarget] no bone pairs for', out_name); return None

    # height ratio from rest hip/pelvis heights (armature space)
    s_h = rest_s['pelvis'].translation.z
    d_h = rest_d['Hips'].translation.z
    hratio = (d_h / s_h) if s_h else 1.0

    # source action frame range
    f0, f1 = scene.frame_start, scene.frame_end
    if src_action and src_action.frame_range:
        f0, f1 = int(src_action.frame_range[0]), int(src_action.frame_range[1])

    # fresh action on dst
    act = bpy.data.actions.new(out_name)
    dst_rig.animation_data_create()
    dst_rig.animation_data.action = act

    # pelvis rest translation for delta mapping
    pelvis_rest_d = rest_d['Hips'].translation.copy()
    pelvis_rest_s = rest_s['pelvis'].translation.copy()

    for f in range(f0, f1 + 1):
        scene.frame_set(f)
        sp = pose_mats(src_rig)
        # desired world rotations per dst bone, parents first
        desired = {}
        for sname, dname, _ in pairs:
            if sname not in sp: continue
            s_pose_q = sp[sname].to_quaternion()
            s_rest_q = rest_s[sname].to_quaternion()
            d_rest_q = rest_d[dname].to_quaternion()
            delta = s_pose_q @ s_rest_q.inverted()
            desired[dname] = (delta @ d_rest_q).normalized()
        # pelvis translation: source hip delta from rest, height-scaled
        if 'pelvis' in sp:
            pelvis_pos = pelvis_rest_d + (sp['pelvis'].translation - pelvis_rest_s) * hratio
        else:
            pelvis_pos = pelvis_rest_d

        # convert desired world rot -> matrix_basis per bone (parents first)
        for sname, dname, _ in pairs:
            if dname not in desired: continue
            pb = dst_rig.pose.bones[dname]
            bone = dst_rig.data.bones[dname]
            parent = bone.parent
            # parent desired world rotation (already computed this frame)
            if parent and parent.name in desired:
                p_des_q = desired[parent.name]
            elif parent:
                p_des_q = rest_d[parent.name].to_quaternion()
            else:
                p_des_q = Quaternion()
            # rest matrices in armature space
            restP = rest_d[parent.name] if parent else Matrix.Identity(4)
            restB = rest_d[dname]
            # solve basis = (restB^-1 @ restP) @ P^-1 @ M  (rotation part only)
            # M rotation = desired[dname]; build from quaternion
            Mq = desired[dname]
            # basis rotation = restB_rot^-1 @ restP_rot @ p_des^-1 @ Mq
            bq = (restB.to_quaternion().inverted()
                  @ restP.to_quaternion()
                  @ p_des_q.inverted()
                  @ Mq).normalized()
            pb.rotation_mode = 'QUATERNION'
            pb.rotation_quaternion = bq
            if dname == 'Hips':
                # pb.location is bone-rest-local; pelvis_pos is armature
                # space — rotate the delta into the bone's rest frame
                pb.location = (rest_d['Hips'].to_quaternion().inverted()
                               @ (pelvis_pos - pelvis_rest_d))
            pb.keyframe_insert('rotation_quaternion', frame=f)
            if dname == 'Hips':
                pb.keyframe_insert('location', frame=f)
    return act

def main():
    clear_scene()
    src = import_glb(SRC)
    print('[retarget] src rig:', src.name if src else None,
          'bones:', len(src.pose.bones) if src else 0)
    src_actions = {a.name: a for a in bpy.data.actions}

    dst = import_glb(DST)
    print('[retarget] dst rig:', dst.name if dst else None,
          'bones:', len(dst.pose.bones) if dst else 0)

    made = []  # (action, clean_out_name)
    for spec in SPECS:
        s_clip, o_name = spec
        act = src_actions.get(s_clip)
        if not act:
            print('[retarget] missing source clip:', s_clip); continue
        na = retarget(src, dst, act, o_name)
        if na: made.append((na, o_name))

    # drop source-rig actions — they target bones the dst skin doesn't
    # have and would export as empty/broken clips
    dst_names = {b.name for b in dst.data.bones}
    def acts_for_dst(act):
        for fc in act.fcurves:
            for bn in dst_names:
                if 'pose.bones["%s"]' % bn in fc.data_path:
                    return True
        return False
    for act in list(bpy.data.actions):
        if not acts_for_dst(act):
            bpy.data.actions.remove(act)
    # clean names now that the colliding source actions are gone
    for act, o_name in made:
        act.name = o_name
    dst.animation_data_create()
    for act in list(bpy.data.actions):
        if not acts_for_dst(act):
            continue
        tr = dst.animation_data.nla_tracks.new()
        tr.name = act.name
        st = tr.strips.new(act.name, int(act.frame_range[0]), act)
        st.name = act.name
        tr.mute = True

    # export only dst armature + its meshes
    keep = {dst}
    for o in bpy.data.objects:
        if o == dst or (o.parent and o.parent == dst) or \
           (o.find_armature() == dst):
            keep.add(o)
    for o in list(bpy.data.objects):
        if o not in keep:
            bpy.data.objects.remove(o, do_unlink=True)

    bpy.ops.object.select_all(action='DESELECT')
    for o in keep:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format='GLB', export_animations=True,
        export_skins=True, export_yup=True,
        export_image_format='AUTO')
    print('[retarget] wrote', OUT, 'clips:', made)

main()
