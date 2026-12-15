# make_lod.py — add a decimated LOD skinned mesh alongside each character
# mesh in a GLB, in place. The LOD mesh shares the armature/skin so one
# skeleton drives both; the game swaps them by camera distance (THREE.LOD).
#   blender -b -P tools/make_lod.py -- <ratio> <glb> [glb ...]
# e.g. ratio 0.45 keeps ~45% of triangles.
import bpy, sys

argv = sys.argv[sys.argv.index('--') + 1:]
RATIO = float(argv[0])
FILES = argv[1:]

def mesh_objects():
    return [o for o in bpy.data.objects if o.type == 'MESH']

for path in FILES:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    armatures = [o for o in bpy.data.objects if o.type == 'ARMATURE']
    made = []
    for src in mesh_objects():
        # only skinned body meshes get an LOD twin — props/accessories don't
        if not any(m.type == 'ARMATURE' for m in src.modifiers):
            continue
        dup = src.copy()
        dup.data = src.data.copy()          # independent mesh data!
        dup.name = src.name + '_lod'
        bpy.context.collection.objects.link(dup)
        dup.parent = src.parent
        dup.matrix_parent_inverse = src.matrix_parent_inverse.copy()
        # copy vertex groups happen with object copy; ensure armature mod
        for m in src.modifiers:
            if m.type == 'ARMATURE' and not any(x.type == 'ARMATURE' for x in dup.modifiers):
                nm = dup.modifiers.new(m.name, 'ARMATURE')
                nm.object = m.object
                nm.use_vertex_groups = m.use_vertex_groups
        # decimate the copy's mesh data directly
        bpy.context.view_layer.objects.active = dup
        bpy.ops.object.select_all(action='DESELECT')
        dup.select_set(True)
        bpy.context.view_layer.update()
        mod = dup.modifiers.new('lod_decimate', 'DECIMATE')
        mod.decimate_type = 'COLLAPSE'
        mod.ratio = RATIO
        bpy.ops.object.modifier_apply(modifier='lod_decimate')
        made.append(dup.name)
    # select everything for export (armatures + all meshes)
    bpy.ops.object.select_all(action='DESELECT')
    for o in bpy.data.objects:
        if o.type in ('ARMATURE', 'MESH'):
            o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', export_animations=True,
        export_skins=True, export_yup=True, export_image_format='AUTO')
    print('[make_lod] %s -> +%s' % (path, ','.join(made)))
