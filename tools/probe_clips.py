# probe_clips.py — print arm/hand world directions for candidate idle clips
# in a source GLB, to pick a sane civilian idle before retargeting.
#   blender -b -P tools/probe_clips.py -- <src.glb> <clip1> <clip2> ...
import bpy, sys
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
SRC = argv[0]
CLIPS = argv[1:]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
rig = [o for o in bpy.data.objects if o.type == 'ARMATURE'][-1]
acts = {a.name: a for a in bpy.data.actions}
scene = bpy.context.scene

for name in CLIPS:
    act = acts.get(name)
    if not act:
        print('[probe] missing', name); continue
    rig.animation_data_create()
    rig.animation_data.action = act
    f0, f1 = int(act.frame_range[0]), int(act.frame_range[1])
    scene.frame_set((f0 + f1) // 2)
    bpy.context.view_layer.update()
    # arm direction: shoulder->hand in armature space
    def wmat(bn):
        pb = rig.pose.bones.get(bn)
        return pb.matrix if pb else None
    out = []
    for side in ('l', 'r'):
        sh = wmat('clavicle_' + side) or wmat('upperarm_' + side)
        hd = wmat('hand_' + side)
        if sh and hd:
            d = (hd.translation - sh.translation).normalized()
            out.append('%s arm dir (%.2f,%.2f,%.2f)' % (side, d.x, d.y, d.z))
    pel = wmat('pelvis')
    head = wmat('head')
    if pel and head:
        hd2 = (head.translation - pel.translation)
        out.append('head-pelvis (%.2f,%.2f,%.2f)' % (hd2.x, hd2.y, hd2.z))
    print('[probe] %-16s f%d-%d | %s' % (name, f0, f1, ' | '.join(out)))
