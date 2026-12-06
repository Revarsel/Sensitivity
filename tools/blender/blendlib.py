"""Shared helpers for the characters built in Blender from code (thimble.py; hush.py has its own
copies of the same functions, from which these were taken).

Everything is authored in game coordinates (x right, y up, z forward) and converted with G(). Call
init(colors) first: it resets Blender and sets the material colours. Parts are closed primitives, one
object each (the Manifold boolean solver needs every input closed and free of self-overlap); boolean()
fuses or cuts; check() runs the hard checks (pieces, non-manifold, loose, self-intersection, normals,
weights)."""
import math
import os
import random

import bpy  # (before bmesh and mathutils: they come from Blender's module)
import bmesh
from mathutils import Matrix, Quaternion, Vector, noise
from mathutils.bvhtree import BVHTree

COLORS = {}
scene = None
FUSE = None


def init(colors):
    global scene, FUSE
    COLORS.clear()
    COLORS.update(colors)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    FUSE = bpy.data.collections.new('Fuse')
    scene.collection.children.link(FUSE)


def material(name):
    m = bpy.data.materials.get(name)
    if not m:
        m = bpy.data.materials.new(name)
        m.diffuse_color = (*COLORS[name], 1)
    return m


def link(ob, coll=None):
    (coll or scene.collection).objects.link(ob)
    return ob


def G(x, y, z):
    """game coordinates (y up, z forward) -> Blender (z up, -y forward)"""
    return Vector((x, -z, y))


def ungame(v):
    return Vector((v.x, v.z, -v.y))


def islands_of(bm):
    bm.verts.ensure_lookup_table()
    seen, out = set(), []
    for v in bm.verts:
        if v.index in seen:
            continue
        stack, comp = [v], []
        seen.add(v.index)
        while stack:
            u = stack.pop()
            comp.append(u.index)
            for e in u.link_edges:
                w = e.other_vert(u)
                if w.index not in seen:
                    seen.add(w.index)
                    stack.append(w)
        out.append(comp)
    return out


def mesh_from(ob):
    """evaluated mesh of an object (applies modifiers, converts metaballs)"""
    dg = bpy.context.evaluated_depsgraph_get()
    return bpy.data.meshes.new_from_object(ob.evaluated_get(dg))


def bake(ob):
    """apply all modifiers"""
    me = mesh_from(ob)
    ob.modifiers.clear()
    old = ob.data
    ob.data = me
    bpy.data.meshes.remove(old)


K = 1 / 0.575  # a lone ball's skin sits at 0.575 x its radius


def meta(family, els, res=0.03):
    mb = bpy.data.metaballs.new(family)
    mb.resolution = res
    mb.render_resolution = res
    for kind, c, size, *roll in els:
        # ('ell' | 'ball', centre, size) add; 'nell' / 'nball' carve (negative elements: sockets, dimples)
        neg = kind.startswith('n')
        kind = kind[1:] if neg else kind
        e = mb.elements.new(type='ELLIPSOID' if kind == 'ell' else 'BALL')
        e.use_negative = neg
        e.co = G(*c)
        if kind == 'ell':
            e.radius = K
            rx, ry, rz = size
            e.size_x, e.size_y, e.size_z = rx, rz, ry
            if roll:  # a game-space rotation (a quaternion, or an angle about the forward axis)
                q = roll[0] if isinstance(roll[0], Quaternion) else Quaternion((0, 0, 1), roll[0])
                c = Quaternion((1, 0, 0), math.pi / 2)  # game -> Blender axes, as G() does
                e.rotation = c @ q @ c.inverted()
        else:
            e.radius = size * K
    ob = link(bpy.data.objects.new(family, mb))
    me = mesh_from(ob)
    bpy.data.objects.remove(ob)
    return link(bpy.data.objects.new(family + 'Mesh', me))


def chain(a, b, r0, r1, step=0.045, squash=0.82):
    a, b = Vector(a), Vector(b)
    n = max(2, int((b - a).length / step) + 1)
    return [('ball', tuple(a.lerp(b, i / (n - 1))), (r0 + (r1 - r0) * i / (n - 1)) * squash) for i in range(n)]


def remesh(ob, voxel=0.024, smooth=4):
    r = ob.modifiers.new('remesh', 'REMESH')
    r.mode = 'VOXEL'
    r.voxel_size = voxel
    s = ob.modifiers.new('smooth', 'SMOOTH')
    s.factor = 0.5
    s.iterations = smooth
    bake(ob)


def decimate(ob, ratio):
    d = ob.modifiers.new('dec', 'DECIMATE')
    d.ratio = ratio
    t = ob.modifiers.new('tri', 'TRIANGULATE')
    bake(ob)


def displace(ob, fn):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.normal_update()
    for v in bm.verts:
        v.co += v.normal * fn(ungame(v.co))
    bm.to_mesh(ob.data)
    bm.free()


def lumpy(ob, amt=0.03, freq=2.8, seed=0.0, fine=0.007):
    """overstuffed: big soft lumps plus a fine matted texture, along the normals"""
    off = Vector((seed, seed * 1.7, seed * 0.3))
    displace(ob, lambda p: noise.noise(p * freq + off) * amt + noise.noise(p * freq * 3.1 + off * 2) * amt * 0.35 + noise.noise(p * 26 + off) * fine)


def groove(ob, fn, depth=0.016, width=0.016):
    """press a line into the skin (a sewn seam, a crack): fn(game point) -> distance from the line (or None)"""
    def f(p):
        d = fn(p)
        return 0.0 if d is None else -depth * math.exp(-(d / width) ** 2)
    displace(ob, f)


def bvh_of(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    t = BVHTree.FromBMesh(bm)
    bm.free()
    return t


def frame(p, n, along=None, spin=0.0):
    """matrix with +z along the normal, x along `along` (Blender vector) if given"""
    z = n.normalized()
    a = along or Vector((1, 0, 0))
    x = a - z * z.dot(a)
    if x.length < 1e-4:
        x = Vector((0, 1, 0)) - z * z.y
    x.normalize()
    y = z.cross(x)
    m = Matrix((x, y, z)).transposed().to_4x4() @ Matrix.Rotation(spin, 4, 'Z')
    m.translation = p
    return m


class Parts:
    """closed primitives, each its own object (the Manifold solver needs every input closed and
    free of self-overlap; separate objects may overlap each other freely)"""

    def __init__(self, name, coll='fuse'):
        self.name, self.coll = name, (FUSE if coll == 'fuse' else coll)
        self.objs = []

    def _add(self, mat, fn, m):
        bm = bmesh.new()
        fn(bm)
        bmesh.ops.triangulate(bm, faces=bm.faces)  # (triangles stay convex when cut: no pinched polygons after the booleans)
        bmesh.ops.transform(bm, matrix=m, verts=bm.verts)
        for f in bm.faces:
            f.smooth = True
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(material(mat))
        self.objs.append(link(bpy.data.objects.new('%s%d' % (self.name, len(self.objs)), me), self.coll))

    def ball(self, mat, m, r, scale=(1, 1, 1), seg=10, bumpy=0.0):
        def fn(bm):
            for v in bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=max(4, seg // 2 + 1), radius=r)['verts']:
                v.co = Vector((v.co.x * scale[0], v.co.y * scale[1], v.co.z * scale[2]))
                if bumpy:
                    v.co *= 1 + bumpy * noise.noise(v.co * 40 + Vector((r * 50, 0, 0)))
        self._add(mat, fn, m)

    def box(self, mat, m, sx, sy, sz):
        def fn(bm):
            for v in bmesh.ops.create_cube(bm, size=1)['verts']:
                v.co = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz))
        self._add(mat, fn, m)

    def cyl(self, mat, m, r1, r2, h, seg=10):
        self._add(mat, lambda bm: bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r1, radius2=max(r2, 0.0008), depth=h), m)

    def tube(self, mat, pts, r, seg=6):
        """a strand through Blender points: overlapping closed cylinders plus a ball at each joint"""
        for a, b in zip(pts, pts[1:]):
            d = b - a
            m = Matrix.Translation((a + b) / 2) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
            self.cyl(mat, m, r, r, d.length + r * 0.5, seg)
        for q in pts[1:-1]:
            self.ball(mat, Matrix.Translation(q), r, seg=seg)

    def object(self):
        return self.objs[0] if self.objs else None


def boolean(ob, op, operand=None, coll=None):
    b = ob.modifiers.new('bool', 'BOOLEAN')
    b.operation = op
    b.solver = 'MANIFOLD'  # the Manifold library: a watertight result from closed inputs (all of ours are)
    b.material_mode = 'TRANSFER'
    if coll:
        b.operand_type = 'COLLECTION'
        b.collection = coll
    else:
        b.object = operand
    bake(ob)


def cutter(name, build):
    pc = Parts(name, None)
    build(pc)
    return pc.object()


def solid_union(objs):
    """fuse several closed objects into the first one"""
    coll = bpy.data.collections.new('U_' + objs[0].name)
    scene.collection.children.link(coll)
    for o in objs[1:]:
        scene.collection.objects.unlink(o)
        coll.objects.link(o)
    boolean(objs[0], 'UNION', coll=coll)
    return objs[0]


def check(ob, allowed_islands):
    errors = []
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.verts.ensure_lookup_table()
    nm = [e for e in bm.edges if not e.is_manifold]
    if nm:
        errors.append('%d non-manifold edges (faces per edge %s)' % (len(nm), [len(e.link_faces) for e in nm][:8]))
        if os.environ.get('HUSH_DEBUG'):
            buckets = {}
            for e in nm:
                c = ungame((e.verts[0].co + e.verts[1].co) / 2)
                k = (round(c.x, 3), round(c.y, 3), round(c.z, 3))
                buckets[k] = buckets.get(k, 0) + 1
            errors.append('  at (game, 10 cm cells): ' + str(sorted(buckets.items(), key=lambda t: -t[1])[:10]))
    loose_v = [v for v in bm.verts if not v.link_edges]
    loose_e = [e for e in bm.edges if not e.link_faces]
    if loose_v or loose_e:
        errors.append('%d loose vertices, %d loose edges' % (len(loose_v), len(loose_e)))
    # islands
    seen, comps = set(), []
    for v in bm.verts:
        if v.index in seen:
            continue
        stack, n = [v], 0
        seen.add(v.index)
        while stack:
            u = stack.pop()
            n += 1
            for e in u.link_edges:
                w = e.other_vert(u)
                if w.index not in seen:
                    seen.add(w.index)
                    stack.append(w)
        comps.append(n)
    if len(comps) != allowed_islands:
        errors.append('%d separate pieces (allowed %d): sizes %s' % (len(comps), allowed_islands, sorted(comps, reverse=True)[:12]))
        if os.environ.get('HUSH_DEBUG'):
            seen2 = set()
            for v in bm.verts:
                if v.index in seen2:
                    continue
                stack, pts = [v], []
                seen2.add(v.index)
                while stack:
                    u = stack.pop()
                    pts.append(u.co.copy())
                    for e in u.link_edges:
                        w = e.other_vert(u)
                        if w.index not in seen2:
                            seen2.add(w.index)
                            stack.append(w)
                if len(pts) < 2000:
                    c = sum(pts, Vector()) / len(pts)
                    lo = ungame(Vector((min(q.x for q in pts), max(q.y for q in pts), min(q.z for q in pts))))
                    hi = ungame(Vector((max(q.x for q in pts), min(q.y for q in pts), max(q.z for q in pts))))
                    errors.append('  piece of %d verts at game %s, box %s..%s' % (len(pts), tuple(round(x, 3) for x in ungame(c)), tuple(round(x, 3) for x in lo), tuple(round(x, 3) for x in hi)))
    # self-intersections (the 3D-Print Toolbox test)
    tree = BVHTree.FromBMesh(bm, epsilon=0.00001)
    over = tree.overlap(tree)
    if over:
        errors.append('%d self-intersecting face pairs' % len(over))
        if os.environ.get('HUSH_DEBUG'):
            bm.faces.ensure_lookup_table()
            buckets = {}
            mats = [m.name for m in ob.data.materials]
            for a, b in over:
                c = ungame(bm.faces[a].calc_center_median())
                k = (round(c.x, 3), round(c.y, 3), round(c.z, 3), mats[bm.faces[a].material_index], mats[bm.faces[b].material_index])
                buckets[k] = buckets.get(k, 0) + 1
            errors.append('  at: ' + str(sorted(buckets.items(), key=lambda t: -t[1])[:10]))
            isl = {}
            for k, comp in enumerate(islands_of(bm)):
                for i in comp:
                    isl[i] = k
            cross = sum(1 for a, b in over if isl[bm.faces[a].verts[0].index] != isl[bm.faces[b].verts[0].index])
            errors.append('  between different pieces: %d, within one piece: %d' % (cross, len(over) - cross))
    # outward normals: positive volume
    if bm.calc_volume(signed=True) <= 0:
        errors.append('normals point inward')
    bm.free()
    # weights
    bad = 0
    for v in ob.data.vertices:
        gs = [g for g in v.groups if g.weight > 0]
        if not gs or len(gs) > 4 or abs(sum(g.weight for g in gs) - 1) > 1e-3:
            bad += 1
    if bad:
        errors.append('%d vertices with missing, too many or unnormalised weights' % bad)
    return errors, comps


def tri_count(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


def seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / max(1e-9, ab.dot(ab))))
    return (p - (a + ab * t)).length



def fix_four_face_edges(bm):
    """After triangulating what the booleans leave, two polygons that share two corners can both pick
    the same diagonal: an edge with four faces. Repair it: of the four triangles round it, the two that
    came from one polygon (the most nearly coplanar pair, on opposite sides of the edge) get the other
    diagonal of their quad instead. Returns how many were repaired."""
    fixed = 0
    for _ in range(4):
        bad = [e for e in bm.edges if len(e.link_faces) == 4]
        if not bad:
            break
        for e in bad:
            if not e.is_valid or len(e.link_faces) != 4:
                continue
            u, v = e.verts
            fs = list(e.link_faces)
            third = {f: next(x for x in f.verts if x not in (u, v)) for f in fs}
            axis = (v.co - u.co).normalized()
            best = None
            for i in range(4):
                for j in range(i + 1, 4):
                    a, b = third[fs[i]], third[fs[j]]
                    # opposite sides of the edge, nearly coplanar
                    pa = (a.co - u.co) - axis * (a.co - u.co).dot(axis)
                    pb = (b.co - u.co) - axis * (b.co - u.co).dot(axis)
                    if pa.length < 1e-12 or pb.length < 1e-12 or pa.normalized().dot(pb.normalized()) > -0.2:
                        continue
                    if any(x.other_vert(a) is b for x in a.link_edges):
                        continue  # the other diagonal exists already
                    score = abs(fs[i].normal.dot(fs[j].normal))
                    if best is None or score > best[0]:
                        best = (score, fs[i], fs[j], a, b)
            if not best:
                continue
            _, f1, f2, a, b = best
            mat, smooth = f1.material_index, f1.smooth
            # keep the winding of f1: (u, v, a) or (v, u, a)
            order = [x for x in f1.verts]
            k = order.index(a)
            p, q = order[(k + 1) % 3], order[(k + 2) % 3]  # the edge, in f1's order after a
            bm.faces.remove(f1)
            bm.faces.remove(f2)
            for tri in ((a, p, b), (a, b, q)):
                nf = bm.faces.new(tri)
                nf.material_index, nf.smooth = mat, smooth
            fixed += 1
    return fixed


def add_clips(rig, rest, path):
    """Keyframe the animation clips in the JSON file at `path` onto the armature `rig`, one Blender action
    per clip (kept with a fake user, so the glTF export writes each as its own animation).
    rest: bone name -> its rest offset from its parent (game coordinates), to turn the file's positions
    (the bone's position in its parent's space, as three.js has it) into pose locations.
    The file's rotations are Euler XYZ in three.js's order (matrix Rx Ry Rz), which is Blender's 'ZYX';
    the bones rest pointing up with no roll, so their own axes are the game's axes. Returns errors."""
    import json
    from mathutils import Euler
    data = json.load(open(path))
    fps = data.get('fps', 30)
    scene.render.fps = fps
    errors = []
    rig.animation_data_create()
    for name, clip in data['clips'].items():
        act = bpy.data.actions.new(name)
        act.use_fake_user = True
        rig.animation_data.action = act
        for bname, ch in clip['bones'].items():
            pb = rig.pose.bones.get(bname)
            if pb is None:
                errors.append('clip %s: no bone %s' % (name, bname))
                continue
            pb.rotation_mode = 'QUATERNION'
            prev = None
            for t, e in ch.get('rot', []):
                q = Euler(e, 'ZYX').to_quaternion()
                if prev is not None and prev.dot(q) < 0:
                    q.negate()  # (the short way round)
                prev = q
                pb.rotation_quaternion = q
                pb.keyframe_insert('rotation_quaternion', frame=t * fps)
            for t, p in ch.get('pos', []):
                pb.location = Vector(p) - rest[bname]
                pb.keyframe_insert('location', frame=t * fps)
        # back to rest between clips
        for pb in rig.pose.bones:
            pb.rotation_quaternion = (1, 0, 0, 0)
            pb.location = (0, 0, 0)
    rig.animation_data.action = None
    return errors
