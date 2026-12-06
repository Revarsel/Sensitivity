"""Write animation clips edited in Blender back into their keyframe file.

    python tools/blender/anim_io.py export thimble      (out/thimble.blend -> anims/thimble.json)

The build (thimble.py) saves out/thimble.blend with one action per clip. Open it in Blender, pick a clip
in the Action Editor (Dope Sheet), tweak its keyframes (the bones' rotations and locations), save, then
run this: every keyframe of every action goes back into anims/<name>.json in the file's own format
(Euler XYZ in three.js's order, positions in the parent's space), keeping each clip's notes, duration and
mode (and adding any new clip, with a placeholder note). Then rebuild: python tools/blender/<name>.py.
Keyframes are read where you set them; Blender's curve handles are not kept (the game blends between
keys smoothly).
"""
import json
import os
import sys

import bpy  # (before mathutils: it comes from Blender's module)
from mathutils import Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))


def ungame(v):
    return Vector((v.x, v.z, -v.y))


def fcurves_of(act):
    if hasattr(act, 'fcurves'):
        return list(act.fcurves)
    out = []
    for layer in act.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                out.extend(bag.fcurves)
    return out


def export(name):
    blend = os.path.join(HERE, 'out', name + '.blend')
    path = os.path.join(HERE, 'anims', name + '.json')
    bpy.ops.wm.open_mainfile(filepath=blend)
    rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    # each bone's rest offset from its parent (game coordinates)
    rest = {}
    for b in rig.data.bones:
        h = ungame(b.head_local)
        rest[b.name] = h - ungame(b.parent.head_local) if b.parent else h
    data = json.load(open(path))
    fps = data.get('fps', bpy.context.scene.render.fps)
    r4 = lambda x: round(x, 4)
    for act in bpy.data.actions:
        curves = {}
        for fc in fcurves_of(act):
            if not fc.data_path.startswith('pose.bones["'):
                continue
            bone = fc.data_path.split('"')[1]
            prop = fc.data_path.rsplit('.', 1)[1]
            curves.setdefault(bone, {}).setdefault(prop, {})[fc.array_index] = fc
        bones = {}
        for bone, props in curves.items():
            e = {}
            if 'rotation_quaternion' in props:
                q = props['rotation_quaternion']
                frames = sorted({k.co[0] for fc in q.values() for k in fc.keyframe_points})
                e['rot'] = []
                for f in frames:
                    quat = Quaternion([q[i].evaluate(f) if i in q else (1 if i == 0 else 0) for i in range(4)]).normalized()
                    eu = quat.to_euler('ZYX')
                    e['rot'].append([r4(f / fps), [r4(eu.x), r4(eu.y), r4(eu.z)]])
            if 'location' in props:
                l = props['location']
                frames = sorted({k.co[0] for fc in l.values() for k in fc.keyframe_points})
                e['pos'] = []
                for f in frames:
                    p = Vector([l[i].evaluate(f) if i in l else 0 for i in range(3)]) + rest[bone]
                    e['pos'].append([r4(f / fps), [r4(p.x), r4(p.y), r4(p.z)]])
            bones[bone] = e
        clip = data['clips'].setdefault(act.name, {'about': '(new clip: describe it)', 'mode': 'loop'})
        clip['bones'] = bones
        last = max((k[0] for b in bones.values() for ch in b.values() for k in ch), default=0)
        clip['duration'] = clip.get('duration', last) if clip.get('mode') == 'scrub' else max(clip.get('duration', 0), last)
        print('  %s: %d bones' % (act.name, len(bones)))
    sys.path.insert(0, HERE)
    from anim_format import dumps
    open(path, 'w').write(dumps(data) + '\n')
    print('wrote', path)


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('-')]
    if len(args) != 2 or args[0] != 'export':
        print(__doc__)
        sys.exit(1)
    export(args[1])
