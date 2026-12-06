"""Mr. Hush, built in Blender from code.

Run (needs Blender's Python module: pip install bpy):
    python tools/blender/hush.py            -> public/models/hush.glb

Everything is authored in game coordinates (x right, y up, z forward) and converted with G().

How it is built (see docs/MODEL_PLAN.md for the research behind it):
- Every part is a closed (manifold) mesh: soft skins grown from metaballs and voxel-remeshed, and
  closed primitives for the details. Details are embedded where they touch the skin.
- One Exact boolean union fuses them into a single connected mesh, then differences cut the mouth
  the slot the jaw sits in and the mouth behind it. The jaw is the only other part (it is hinged):
  the front of the lower muzzle, cut out of the head itself, hinged at its back-bottom edge so it
  only ever swings away from the head (checked: posed open, it never touches the head).
- The result is decimated to the triangle budget, skin weights are computed on that final mesh
  (so the details bend with the skin because they are the skin), and hard checks run: the build
  fails on extra islands, non-manifold or loose geometry, self-intersections, inward normals or
  bad weights.
- The skeleton keeps the game rig's bone names and parents (plus knees), every bone points straight
  up with no roll, so its glTF rest rotation is the identity and animateHush() sets rotations
  directly. The game draws it with its own reveal shader (materials matched by name).
"""
import math
import os
import random
import sys

import bpy  # (before bmesh and mathutils: they come from Blender's module)
import bmesh
from mathutils import Matrix, Quaternion, Vector, noise
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = next((a for a in sys.argv[1:] if a.endswith('.glb')), os.path.join(HERE, '..', '..', 'public', 'models', 'hush.glb'))
TRI_BUDGET = 36000
random.seed(7)


def G(x, y, z):
    """game coordinates (y up, z forward) -> Blender (z up, -y forward)"""
    return Vector((x, -z, y))


def ungame(v):
    return Vector((v.x, v.z, -v.y))


# ---------------------------------------------------------------- the rig (rest pose)
# Names and parents match HushModel.js; knees are new (optional for the game: IK uses them). The
# shoulders sit further out than the old rig (no clipping into the belly) and the forearms are bent
# forward at rest (the paw bone sits where the bent forearm ends).
FORE = 0.66
BEND = 0.38  # elbow bend at rest, radians
BONES = [  # name, parent, offset from the parent's head (game coordinates)
    ('hips', None, (0, 0.78, 0)),
    ('leg0', 'hips', (-0.24, 0, 0)), ('knee0', 'leg0', (0, -0.37, 0.03)),
    ('leg1', 'hips', (0.24, 0, 0)), ('knee1', 'leg1', (0, -0.37, 0.03)),
    ('torso', 'hips', (0, 0, 0)),
    # the arms hang angled out from the body (about 20 degrees) so the skin never touches the belly or
    # thighs: fused there, the union would tie arm to leg
    ('shoulder0', 'torso', (-0.56, 0.96, 0.02)), ('elbow0', 'shoulder0', (-0.31, -0.67, 0.02)), ('paw0', 'elbow0', (-0.07, -FORE * math.cos(BEND), FORE * math.sin(BEND))),
    ('shoulder1', 'torso', (0.56, 0.98, 0.02)), ('elbow1', 'shoulder1', (0.27, -0.6, 0.02)), ('paw1', 'elbow1', (0.07, -FORE * math.cos(BEND), FORE * math.sin(BEND))),
    ('neck', 'torso', (0, 1.12, 0.06)), ('head', 'neck', (0, 0.28, 0.04)), ('jaw', 'head', (0, -0.21, 0.24)), ('earR', 'head', (0.2, 0.25, -0.02)),
]
AT = {}
for n, p, o in BONES:
    AT[n] = (AT[p] if p else Vector((0, 0, 0))) + Vector(o)
HEAD = AT['head']

# ---------------------------------------------------------------- materials (matched by name in the game)
COLORS = {
    'fur': (0.69, 0.59, 0.51), 'furDark': (0.48, 0.40, 0.34), 'stain': (0.35, 0.27, 0.21), 'patch': (0.6, 0.54, 0.47),
    'stuffing': (0.79, 0.76, 0.70), 'wet': (0.42, 0.05, 0.04), 'button': (0.2, 0.19, 0.17), 'thread': (0.12, 0.11, 0.1),
    'needle': (0.72, 0.74, 0.75), 'teeth': (0.8, 0.76, 0.69), 'gum': (0.35, 0.04, 0.04),
}


def material(name):
    m = bpy.data.materials.get(name)
    if not m:
        m = bpy.data.materials.new(name)
        m.diffuse_color = (*COLORS[name], 1)
    return m


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
FUSE = bpy.data.collections.new('Fuse')       # parts unioned into the body
scene.collection.children.link(FUSE)


def link(ob, coll=None):
    (coll or scene.collection).objects.link(ob)
    return ob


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


# ---------------------------------------------------------------- soft stuffed shapes from metaballs
K = 1 / 0.575  # a lone ball's skin sits at 0.575 x its radius


def meta(family, els, res=0.03):
    mb = bpy.data.metaballs.new(family)
    mb.resolution = res
    mb.render_resolution = res
    for kind, c, size, *roll in els:
        e = mb.elements.new(type='ELLIPSOID' if kind == 'ell' else 'BALL')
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


def groove(ob, fn, depth=0.016):
    """press a sewn seam into the skin: fn(game point) -> distance from the seam line (or None)"""
    def f(p):
        d = fn(p)
        return 0.0 if d is None else -depth * math.exp(-(d / 0.016) ** 2)
    displace(ob, f)


# ---- body: hips, sagging belly, chest, hunched back, sloped uneven shoulders, legs and feet. The
# belly's sides are slimmer at arm height so the arms hang clear of it.
body = meta('Body', [
    ('ell', (0, 0.8, 0.0), (0.48, 0.26, 0.4)),
    ('ell', (0, 1.06, 0.1), (0.54, 0.42, 0.5)),
    ('ell', (0, 0.86, 0.2), (0.46, 0.26, 0.38)),          # the belly sags forward and low
    ('ell', (0, 1.44, 0.0), (0.48, 0.4, 0.42)),
    ('ell', (0, 1.62, -0.17), (0.36, 0.3, 0.3)),          # a hunch
    ('ell', (0, 1.71, -0.02), (0.44, 0.19, 0.32)),
    ('ball', (-0.38, 1.64, 0.0), 0.2),                     # his left shoulder drops
    ('ball', (0.38, 1.72, 0.0), 0.2),
    ('ell', (0, 1.88, 0.04), (0.2, 0.1, 0.18)),           # neck stub
    *chain((-0.24, 0.74, 0), (AT['knee0'].x, AT['knee0'].y, AT['knee0'].z), 0.22, 0.19),
    *chain((AT['knee0'].x, AT['knee0'].y, AT['knee0'].z), (-0.24, 0.16, 0.04), 0.19, 0.16),
    *chain((0.24, 0.74, 0), (AT['knee1'].x, AT['knee1'].y, AT['knee1'].z), 0.22, 0.19),
    *chain((AT['knee1'].x, AT['knee1'].y, AT['knee1'].z), (0.24, 0.16, 0.04), 0.19, 0.16),
    ('ell', (-0.24, 0.08, 0.09), (0.16, 0.09, 0.25)),
    ('ell', (0.24, 0.08, 0.09), (0.16, 0.09, 0.25)),
])
remesh(body, 0.03)
groove(body, lambda p: abs(p.x) if p.z > 0.1 and 1.25 < p.y < 1.92 else None)                # front seam up the chest
groove(body, lambda p: abs(p.z + 0.02) if abs(p.x) > 0.25 and 0.72 < p.y < 1.82 else None)   # side seams
groove(body, lambda p: abs(p.x - 0.24 * (1 if p.x > 0 else -1)) if p.y < 0.66 and p.z < -0.05 else None, 0.01)  # back of the legs
lumpy(body, 0.032, 2.6, 1)
decimate(body, 0.42)


def H(x, y, z):
    return tuple(HEAD + Vector((x, y, z)))


# ---- head: skull, chubby cheeks, snout, both ears. His right ear is torn half off: it has flopped
# over sideways and hangs out and down from its root. It is grown with the head (one soft shape), so
# it really is attached, blending into the skull at its root; it is weighted to the earR bone there.
EAR_ROOT = AT['earR']
EAR_ANG = -0.3  # how far it has flopped below horizontal (radians)
EAR_TILT = 0.8  # and twisted on its strip, its face turned out and down, away from the skull
EAR_DIR = Vector((math.cos(EAR_ANG), math.sin(EAR_ANG), 0))
EAR_C = EAR_ROOT + EAR_DIR * 0.24
EAR_Q = Quaternion((0, 0, 1), EAR_ANG) @ Quaternion((1, 0, 0), EAR_TILT)  # the middle of the flap
head = meta('Head', [
    ('ell', H(0, 0, 0), (0.357, 0.323, 0.323)),
    ('ball', H(-0.16, -0.1, 0.13), 0.13), ('ball', H(0.16, -0.1, 0.13), 0.13),
    ('ell', H(0, -0.08, 0.28), (0.17, 0.12, 0.16)),
    ('ell', H(-0.25, 0.27, -0.02), (0.12, 0.12, 0.05)),
    ('ball', H(-0.2, 0.2, -0.02), 0.07),                   # the ear's root, so it grows out of the skull
    ('ball', tuple(EAR_ROOT), 0.065),                      # the torn ear's root
    ('ell', tuple(EAR_ROOT + EAR_DIR * 0.1), (0.09, 0.045, 0.04), EAR_ANG),  # the narrow strip it still hangs by
    ('ell', tuple(EAR_C), (0.12, 0.1, 0.045), EAR_Q),  # the flap, facing forward like the other ear
], res=0.02)
remesh(head, 0.022)
groove(head, lambda p: abs(p.x) if (p - HEAD).z < 0.18 and p.y > HEAD.y - 0.05 else None, 0.012)  # the seam over the crown
lumpy(head, 0.02, 3.4, 4)
decimate(head, 0.6)

# ---- arms: thick, too long, bent at the elbow. Separate skins (fused at the shoulder later).
arms = []
for i, s in enumerate((-1, 1)):
    sh, el, pw = AT['shoulder%d' % i], AT['elbow%d' % i], AT['paw%d' % i]
    d = (pw - el).normalized()
    arm = meta('Arm%d' % i, [
        ('ball', tuple(sh + Vector((0, 0.03, 0))), 0.19),
        *chain(tuple(sh), tuple(el), 0.18, 0.155),
        ('ball', tuple(el + Vector((0, 0, -0.03))), 0.165),  # the elbow
        *chain(tuple(el), tuple(pw), 0.15, 0.125),
        ('ell', tuple(pw + d * 0.04), (0.16, 0.18, 0.12)),
    ])
    remesh(arm, 0.026)
    groove(arm, lambda p, sx=sh.x: abs(p.z - 0.02) if abs(p.x) > abs(sx) + 0.12 else None, 0.009)  # seam down the outside
    lumpy(arm, 0.02, 4, 5 + i)
    decimate(arm, 0.5)
    arms.append(arm)

SKINS = {'body': body, 'head': head, 'arm0': arms[0], 'arm1': arms[1]}


def bvh_of(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    t = BVHTree.FromBMesh(bm)
    bm.free()
    return t


TREES = {k: bvh_of(ob) for k, ob in SKINS.items()}


def surf(skin, origin, direction):
    """ray from a game point along a game direction onto a skin: (Blender point, Blender normal)"""
    o, d = G(*origin), G(*direction).normalized()
    hit = TREES[skin].ray_cast(o, d)
    if hit[0] is None:
        raise RuntimeError('no surface on %s from %s' % (skin, origin))
    n = hit[1] if hit[1].dot(d) < 0 else -hit[1]
    return hit[0], n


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


# per-face material regions on the skins: darker snout and inner ear, soles and palms; worn, matted
# patches and old stains scattered by noise
for key, ob in SKINS.items():
    for m in ('fur', 'furDark', 'stain'):
        ob.data.materials.append(material(m))
    for f in ob.data.polygons:
        c = ungame(f.center)
        n = Vector((f.normal.x, f.normal.z, -f.normal.y))
        idx = 0
        if key == 'head':
            r = c - HEAD
            if Vector((r.x / 0.2, (r.y + 0.08) / 0.14, (r.z - 0.3) / 0.18)).length < 1 and r.z > 0.2:
                idx = 1
            if (r - Vector((-0.25, 0.27, 0.0))).length < 0.09 and n.z > 0.2:
                idx = 1
            if (c - EAR_C).length < 0.1 and n.dot(EAR_Q @ Vector((0, 0, 1))) > 0.3:  # the torn ear's inside
                idx = 1
        if key == 'body' and c.y < 0.05:
            idx = 1
        if key.startswith('arm') and (c - AT['paw' + key[-1]]).length < 0.2 and n.z > 0.3:
            idx = 1
        if idx == 0:
            if noise.noise(c * 1.6 + Vector((3.1, 0, 0))) > 0.42:
                idx = 2
            elif noise.noise(c * 2.3 + Vector((0, 7.7, 0))) > 0.48:
                idx = 1
        f.material_index = idx
        f.use_smooth = True


# ---------------------------------------------------------------- closed detail parts
class Parts:
    """closed primitives, each its own object (the Manifold solver needs every input closed and
    free of self-overlap; separate objects may overlap each other freely)"""

    def __init__(self, name, coll=FUSE):
        self.name, self.coll = name, coll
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


D = Parts('Details')


def stitch(skin, origin, direction, length=0.06, across=None, spin=0.0, w=0.011):
    """a stitch half sunk into the skin across a seam"""
    p, n = surf(skin, origin, direction)
    D.box('thread', frame(p + n * 0.001, n, across, spin), length, w, w)


def tuft(p, n, size=0.05, count=4):
    """stuffing bursting out at a point: lumps rooted in the skin"""
    fm = frame(p, n)
    for _ in range(count):
        o = Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(-0.2, 0.5))) * size * 0.6
        D.ball('stuffing', fm @ Matrix.Translation(o), size * random.uniform(0.5, 0.8), seg=8, bumpy=0.2)


def button(m, r=0.055):
    """a sewing button: a disc with a rim, four thread holes, an X of thread across it"""
    D.cyl('button', m @ Matrix.Translation((0, 0, 0.004)), r, r * 0.96, 0.022, 20)
    D.cyl('button', m @ Matrix.Translation((0, 0, 0.012)), r * 1.06, r * 1.04, 0.01, 20)  # rim
    for a in (0.785, -0.785):
        D.box('thread', m @ Matrix.Translation((0, 0, 0.0205)) @ Matrix.Rotation(a, 4, 'Z'), r * 1.45, 0.011, 0.008)
    for k in range(4):
        q = Vector((math.cos(k * math.pi / 2 + 0.785), math.sin(k * math.pi / 2 + 0.785), 0)) * r * 0.42
        D.ball('thread', m @ Matrix.Translation(q + Vector((0, 0, 0.018))), 0.007, seg=6)


# ---- seams: the head sewn back on, the chest seam, the side seams, the crown, the arms
for k in range(28):
    a = k / 28 * math.tau
    y = HEAD.y - 0.25 + 0.03 * math.sin(a * 3)
    p, n = surf('head', (math.sin(a) * 1.2, y, HEAD.z + math.cos(a) * 1.2), (-math.sin(a), 0, -math.cos(a)))
    D.box('thread', frame(p + n * 0.001, n, G(0, 1, 0), 0.5 if k % 2 else -0.5), 0.075, 0.012, 0.012)
for k in range(14):  # (starts above the belly tear)
    stitch('body', (0, 1.42 + k * 0.036, 1.5), (0, 0, -1), 0.07, G(1, 0, 0), 0.45 if k % 2 else -0.45)
for s in (-1, 1):
    for k in range(15):
        stitch('body', (s * 1.5, 0.8 + k * 0.068, -0.02), (-s, 0, 0), 0.06, G(0, 0, 1), 0.5 if k % 2 else -0.5)
for k in range(9):
    a = -0.2 + k * 0.17
    stitch('head', (0, HEAD.y + math.cos(a) * 1.5, HEAD.z + math.sin(a) * 1.5), (0, -math.cos(a), -math.sin(a)), 0.06, G(1, 0, 0), 0.4 if k % 2 else -0.4)
for i in range(2):
    s = -1 if i == 0 else 1
    for k in range(5):
        q = AT['shoulder%d' % i].lerp(AT['elbow%d' % i], 0.2 + k * 0.17)
        stitch('arm%d' % i, (q.x + s * 1.0, q.y, q.z), (-s, 0, 0), 0.05, G(0, 0, 1), 0.5 if k % 2 else -0.5, 0.01)

# ---- the belly tear: cut into the body later; stuffing forced out of it and strands hanging
TEAR = surf('body', (0.04, 1.2, 1.5), (0, 0, -1))
p, n = TEAR
for k in range(3):
    D.ball('wet', frame(p - n * 0.04 + G(0, -0.07 + k * 0.07, 0), n), 0.045, (1, 1.1, 0.8), 10, 0.3)
for k in range(12):  # each tuft rooted on the skin round the tear (the chest curves away above it)
    a = k / 12 * math.tau
    q, qn = surf('body', (0.04 + math.cos(a) * 0.095, 1.2 + math.sin(a) * 0.215, 1.5), (0, 0, -1))
    tuft(q - qn * 0.02, qn, 0.05, 2)
for k in range(5):
    top = p + G(-0.04 + k * 0.025, -0.14, 0) - n * 0.02
    pts = [top]
    for j in range(5):
        pts.append(pts[-1] + G(random.uniform(-0.01, 0.01), -0.05 - j * 0.012, 0.014 - j * 0.004))
    D.tube('wet' if k % 2 else 'stuffing', pts, 0.016 - k * 0.0015)


# ---- sewn-on patches: cloth shrink-wrapped onto him, half sunk, with cross stitches round the edge
def patch(origin, direction, w, h, spin):
    p, n = surf('body', origin, direction)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=8, y_segments=8, size=0.5)
    bmesh.ops.scale(bm, vec=Vector((w, h, 1)), verts=bm.verts)
    me = bpy.data.meshes.new('patch')
    bm.to_mesh(me)
    bm.free()
    ob = link(bpy.data.objects.new('Patch', me), FUSE)
    ob.matrix_world = frame(p + n * 0.05, n, None, spin)
    sw = ob.modifiers.new('wrap', 'SHRINKWRAP')
    sw.target = body
    sw.wrap_method = 'NEAREST_SURFACEPOINT'
    sw.offset = 0.004
    so = ob.modifiers.new('solid', 'SOLIDIFY')
    so.thickness = 0.014
    so.use_even_offset = True
    me2 = mesh_from(ob)
    me2.transform(ob.matrix_world)
    ob.modifiers.clear()
    ob.matrix_world = Matrix()
    ob.data = me2
    me2.materials.append(material('patch'))
    for f in me2.polygons:
        f.use_smooth = True
    fm = frame(p, n, None, spin)
    for k in range(10):
        a = k / 10 * math.tau
        o = fm @ Vector((math.cos(a) * w * 0.5, math.sin(a) * h * 0.5, 0.3))
        hit = TREES['body'].ray_cast(o, -n)
        if hit[0] is not None:
            D.box('thread', frame(hit[0] + hit[1] * 0.004, hit[1], None, a + 0.7), 0.04, 0.009, 0.012)


patch((0.32, 1.52, 1.5), (-0.3, 0, -1), 0.17, 0.14, 0.4)
patch((-0.34, 1.05, 1.5), (0.4, 0, -1), 0.15, 0.19, -0.6)
patch((0.05, 1.62, -1.5), (0, 0, 1), 0.23, 0.17, 0.1)

# ---- face: a nose button, the sewn mouth, button eyes (his right sewn shut, his left hanging)
p, n = surf('head', (HEAD.x, HEAD.y - 0.03, HEAD.z + 1.5), (0, 0, -1))
D.ball('button', frame(p + n * 0.004, n), 0.05, (1.3, 0.8, 0.75), 12)
MOUTH_Y = HEAD.y - 0.1  # the mouth line: the top of the jaw
for k in range(7):  # the mouth sewn shut; the jaw tore them open (stubs above here, below on the jaw)
    stitch('head', (-0.09 + k * 0.03, MOUTH_Y + 0.03, HEAD.z + 1.5), (0, 0, -1), 0.06, G(0, 1, 0), 0.1, 0.011)
p, n = surf('head', (HEAD.x + 0.14, HEAD.y + 0.07, HEAD.z + 1.5), (0, 0, -1))
button(frame(p - n * 0.008, n))
# his left eye: torn out, hanging on its thread from a dark socket with broken threads and stuffing
p, n = surf('head', (HEAD.x - 0.14, HEAD.y + 0.07, HEAD.z + 1.5), (0, 0, -1))
D.ball('gum', frame(p - n * 0.006, n), 1, (0.05, 0.045, 0.018), 12)
fm3 = frame(Vector(), n).to_3x3()
for k in range(6):
    a = k / 6 * math.tau
    q = p + fm3 @ Vector((math.cos(a) * 0.045, math.sin(a) * 0.045, 0))
    D.tube('thread', [q - n * 0.003, q + n * 0.016 + fm3 @ Vector((math.cos(a) * 0.018, math.sin(a) * 0.018 - 0.01, 0))], 0.004, 5)
tuft(p - n * 0.01, n, 0.028, 3)
hang = [p]
for j in range(4):
    hang.append(hang[-1] + G(-0.006, -0.04, 0.012))
D.tube('thread', hang, 0.005, 5)
end = hang[-1] + G(0, -0.025, 0.008)
button(frame(end, (n + G(0, -0.6, 0)).normalized(), None, 0.3) @ Matrix.Translation((0, 0, -0.012)))
# the torn ear's root: stuffing bursting from under the strip it hangs by
q = EAR_ROOT + EAR_DIR * 0.07
p, n = surf('head', (q.x, q.y - 0.4, q.z), (0, 1, 0))
tuft(p - n * 0.008, n, 0.035, 3)


# ---- paws: sewing needles for claws (with an eye), stitched fingers
for i in range(2):
    pw = AT['paw%d' % i]
    d = (pw - AT['elbow%d' % i]).normalized()
    for k in range(4):
        base = pw + d * 0.13 + Vector(((k - 1.5) * 0.06, 0, 0.0))
        m = Matrix.Translation(G(*base)) @ G(*d).to_track_quat('Z', 'Y').to_matrix().to_4x4() @ Matrix.Rotation(0.25 + k * 0.05, 4, 'X')
        D.cyl('needle', m @ Matrix.Translation((0, 0, 0.06)), 0.005, 0.0012, 0.19, 6)
    for k in range(3):
        try:
            stitch('arm%d' % i, (pw.x + (k - 1) * 0.06, pw.y + 0.02, pw.z + 1), (0, 0, -1), 0.05, G(0, 1, 0), 0.0, 0.009)
        except RuntimeError:
            pass
# ---- feet: stitched toes
for i, s in enumerate((-1, 1)):
    for k in range(3):
        try:
            stitch('body', (s * 0.24 + (k - 1) * 0.06, 0.1, 1.5), (0, 0, -1), 0.05, G(0, 1, 0), 0.0, 0.01)
        except RuntimeError:
            pass
# ---- stuffing bursting at the joints, loose threads off the seams
for i, s in enumerate((-1, 1)):
    p, n = surf('arm%d' % i, (s * 0.6, AT['shoulder%d' % i].y + 0.6, 0.05), (0, -1, 0))
    tuft(p - n * 0.01, n, 0.05, 4)
p, n = surf('body', (-0.3, 0.72, 1.5), (0, 0, -1))
tuft(p - n * 0.01, n, 0.045, 3)
p, n = surf('head', (HEAD.x, HEAD.y - 0.26, HEAD.z - 1.5), (0, 0, 1))
tuft(p - n * 0.01, n, 0.04, 3)
for origin, d, skin in [((0.4, 1.3, 1.5), (0, 0, -1), 'body'), ((-0.5, 1.0, 0.3), (1, 0, -0.3), 'body')]:
    p, n = surf(skin, origin, d)
    pts = [p - n * 0.004]
    for j in range(4):
        pts.append(pts[-1] + G(random.uniform(-0.01, 0.01), -0.035, 0.008))
    D.tube('thread', pts, 0.0045, 5)


# ---------------------------------------------------------------- fuse: one connected mesh
# (a copy of the bare head skin first: the jaw is cut from it, so it continues the head's surface)
jaw_skin = link(bpy.data.objects.new('JawSkin', head.data.copy()))
for key in ('head', 'arm0', 'arm1'):
    scene.collection.objects.unlink(SKINS[key])
    FUSE.objects.link(SKINS[key])
hush = body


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


boolean(hush, 'UNION', coll=FUSE)

# cutters, each its own closed object, cut one at a time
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


p, n = TEAR
tear_cut = cutter('TearCut', lambda c: c.ball('wet', frame(p + n * 0.02, n), 1, (0.07, 0.18, 0.06), 16))


# ---- the jaw: the front of the lower muzzle, below the mouth line, cut out of the head's own skin.
# Its back is a flat face straight down from the mouth line to the underside of the head, and the
# hinge is that face's bottom edge, so as it opens every point of it moves forward and down, away
# from the head: nothing can clip. The head keeps a slot a little bigger than the jaw (the gap).
def rel(x, y, z):
    return HEAD + Vector((x, y, z))


JAW_BACK = 0.24  # z of the jaw's back face (relative to the head bone)
hit = TREES['head'].ray_cast(G(*rel(0, -0.6, JAW_BACK)), G(0, 1, 0))
JAW_HINGE = ungame(hit[0]) + Vector((0, 0.006, 0))  # where the back face meets the head's underside
AT['jaw'] = JAW_HINGE
JAW_MID = rel(0, -0.16, 0.34)


def jaw_region(name, g, mat='gum'):
    """the jaw's volume (g = 0), or the head's slot for it (g = the gap): a rounded lower muzzle
    trimmed flat on top (the mouth line), at the back and below the hinge"""
    c = Parts(name, None)
    c.ball(mat, Matrix.Translation(G(*rel(0, -0.1, 0.3))), 1, (0.24 + g, 0.22 + g, 0.2 + g), 28)
    ob = c.object()
    top, bot, back = MOUTH_Y + g, JAW_HINGE.y - g - (0.05 if g else 0.0), HEAD.z + JAW_BACK - g
    b = Parts(name + 'Box', None)
    b.box(mat, Matrix.Translation(G(0, (top + bot) / 2, back + 0.4)), 1.0, 0.8, top - bot)
    scene.collection.objects.unlink(b.object())
    boolean(ob, 'INTERSECT', operand=b.object())
    return ob


slot = jaw_region('Slot', 0.012)
# the mouth behind the upper teeth: a dark hollow in the roof of the slot, and the throat going back
# into the head behind the jaw (seen when it drops)
cavity = solid_union([
    cutter('Cavity', lambda c: c.ball('gum', Matrix.Translation(G(*rel(0, -0.1, 0.32))), 1, (0.06, 0.045, 0.05), 16)),
    cutter('Throat', lambda c: c.ball('gum', Matrix.Translation(G(*rel(0, -0.14, 0.22))), 1, (0.1, 0.09, 0.055), 18)),
])
# the ear's tear: a ragged rip along the top and front of the strip it hangs by, where it came away
# from the skull; stuffing bursts out of it (fused in after the cut)
EAR_UP = Vector((-EAR_DIR.y, EAR_DIR.x, 0))  # across the strip, away from the cheek
rip = []
for k in range(6):
    t = 0.0 + k * 0.024 + random.uniform(-0.006, 0.006)
    q = EAR_ROOT + EAR_DIR * t
    side = (EAR_UP * math.cos(0.5 * (k % 3 - 1)) + Vector((0, 0, math.sin(0.5 * (k % 3 - 1))))).normalized()
    p, n = surf('head', tuple(q + side * 0.4), tuple(-side))
    rip.append((p, n, random.uniform(0.018, 0.026)))
ear_tear = solid_union([cutter('EarTear%d' % k, lambda c, p=p, r=r: c.ball('stuffing', Matrix.Translation(p), r, seg=10, bumpy=0.25))
                        for k, (p, n, r) in enumerate(rip)])
CUTS = (tear_cut, slot, cavity, ear_tear)
if os.environ.get('HUSH_DEBUG'):
    for cut in CUTS:
        bmd = bmesh.new()
        bmd.from_mesh(cut.data)
        vs = [ungame(v.co) for v in bmd.verts]
        print('CUTTER', cut.name, 'verts', len(vs), 'pieces', len(islands_of(bmd)), 'nonmanifold', sum(1 for e in bmd.edges if not e.is_manifold),
              'box', tuple(round(min(v[i] for v in vs), 3) for i in range(3)), tuple(round(max(v[i] for v in vs), 3) for i in range(3)))
        bmd.free()
for cut in CUTS:
    scene.collection.objects.unlink(cut)
    boolean(hush, 'DIFFERENCE', operand=cut)
# upper teeth hanging from the roof of the slot, round the front of the mouth. Closed, their tips
# rest in the hollow of the jaw (in front of the lower teeth)
TEETH = bpy.data.collections.new('Teeth')
scene.collection.children.link(TEETH)
T = Parts('Teeth', TEETH)
for k in range(9):
    a = (k / 8 - 0.5) * 2.4
    q = rel(math.sin(a) * 0.085, -0.1 + 0.012 + 0.01 - 0.015, 0.33 + math.cos(a) * 0.062)  # roots 1 cm into the roof
    T.cyl('teeth', Matrix.Translation(G(*q)) @ Matrix.Rotation(math.pi, 4, 'X'), 0.01, 0.0, 0.03, 6)
# stuffing in the ear's tear: sunk into the bottom of the rip, bulging out of it
for p, n, r in rip[1:5]:
    T.ball('stuffing', Matrix.Translation(p - n * r * 0.35), r * 0.85, seg=8, bumpy=0.2)
boolean(hush, 'UNION', coll=TEETH)

# the jaw itself: the head's skin inside the jaw region, a gum hollow on top, lower teeth standing in
# it, and the torn ends of the mouth stitches on its front
jaw = jaw_skin
jreg = jaw_region('JawRegion', 0.0)
scene.collection.objects.unlink(jreg)
boolean(jaw, 'INTERSECT', operand=jreg)
bowl = cutter('Bowl', lambda c: c.ball('gum', Matrix.Translation(G(*rel(0, -0.1, 0.33))), 1, (0.1, 0.075, 0.055), 18))
scene.collection.objects.unlink(bowl)
boolean(jaw, 'DIFFERENCE', operand=bowl)
JAWP = bpy.data.collections.new('JawFuse')
scene.collection.children.link(JAWP)
J = Parts('JawBits', JAWP)
for k in range(7):
    a = ((k + 0.5) / 7 - 0.5) * 2.0
    q = rel(math.sin(a) * 0.05, -0.1 - 0.055, 0.33 + math.cos(a) * 0.036)
    J.cyl('teeth', Matrix.Translation(G(*(q + Vector((0, 0.022, 0))))), 0.009, 0.0, 0.044, 6)
jt = bvh_of(jaw)
for k in range(7):
    hit = jt.ray_cast(G(-0.09 + k * 0.03, MOUTH_Y - 0.022, HEAD.z + 1.5), G(0, 0, -1))
    if hit[0] is not None:
        n = hit[1] if hit[1].dot(G(0, 0, -1)) < 0 else -hit[1]
        J.box('thread', frame(hit[0] + n * 0.001, n, G(0, 1, 0), 0.1), 0.03, 0.011, 0.011)
boolean(jaw, 'UNION', coll=JAWP)

# ---------------------------------------------------------------- hard checks (the build fails)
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
            for a, b in over:
                c = ungame(bm.faces[a].calc_center_median())
                k = (round(c.x, 1), round(c.y, 1), round(c.z, 1))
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


# ---------------------------------------------------------------- budget, cleanup
for ob in list(bpy.data.objects):
    if ob not in (hush, jaw):
        bpy.data.objects.remove(ob)
bpy.ops.object.select_all(action='DESELECT')
jaw.select_set(True)
hush.select_set(True)
bpy.context.view_layer.objects.active = hush
bpy.ops.object.join()


def tri_count(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


if os.environ.get('HUSH_DEBUG'):
    e0, c0 = check(hush, 2)
    print('BEFORE DECIMATE', c0, '\n  '.join(e0))
# cleanup, as Blender's 3D-Print Toolbox does: degenerate faces, loose bits, tiny holes
bm = bmesh.new()
bm.from_mesh(hush.data)
bmesh.ops.delete(bm, geom=[e for e in bm.edges if not e.link_faces], context='EDGES')
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_edges], context='VERTS')
if os.environ.get('HUSH_DEBUG'):
    for f in bm.faces:
        if len({tuple(round(x, 6) for x in v.co) for v in f.verts}) < len(f.verts) or len(f.verts) > 8:
            print('NGON', len(f.verts), tuple(round(x, 3) for x in ungame(f.calc_center_median())))
bmesh.ops.triangulate(bm, faces=bm.faces, quad_method='BEAUTY', ngon_method='BEAUTY')
if os.environ.get('HUSH_DEBUG'):
    for e in bm.edges:
        if len(e.link_faces) > 2:
            print('EDGE4', [tuple(round(x, 4) for x in ungame(v.co)) for v in e.verts], [(len(f.verts), f.material_index, round(f.calc_area(), 6)) for f in e.link_faces])
bm.to_mesh(hush.data)
bm.free()
bm = bmesh.new()
bm.from_mesh(hush.data)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(hush.data)
bm.free()
for f in hush.data.polygons:
    f.use_smooth = True
hush.name = hush.data.name = 'Hush'

# ---------------------------------------------------------------- skin weights on the final mesh
def seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / max(1e-9, ab.dot(ab))))
    return (p - (a + ab * t)).length


SEG = {
    'hips': (Vector((0, 0.62, 0)), Vector((0, 0.9, 0.06))),
    'torso': (Vector((0, 1.0, 0)), Vector((0, 1.84, 0))),
    'neck': (Vector((0, 1.86, 0.05)), Vector((0, 1.94, 0.06))),
    'head': (HEAD + Vector((0, -0.05, 0)), HEAD + Vector((0, 0.15, 0))),
    'earR': (EAR_ROOT, EAR_ROOT + EAR_DIR * 0.28),
}
for i in range(2):
    SEG['leg%d' % i] = (AT['leg%d' % i] + Vector((0, -0.06, 0)), AT['knee%d' % i])
    SEG['knee%d' % i] = (AT['knee%d' % i], AT['knee%d' % i] + Vector((0, -0.33, 0.06)))
    SEG['shoulder%d' % i] = (AT['shoulder%d' % i], AT['elbow%d' % i])
    SEG['elbow%d' % i] = (AT['elbow%d' % i], AT['paw%d' % i])
    SEG['paw%d' % i] = (AT['paw%d' % i], AT['paw%d' % i] + (AT['paw%d' % i] - AT['elbow%d' % i]).normalized() * 0.2)
SEG_ROOT = dict(SEG)
for i in range(2):
    SEG_ROOT['shoulder%d' % i] = (AT['shoulder%d' % i] + Vector((0, 0.05, 0)), AT['shoulder%d' % i] + Vector((0, -0.08, 0)))
# which bones may move a vertex: by the original part nearest to it (so the belly never follows an arm)
ALLOWED = {
    'body': ['hips', 'torso', 'neck', 'leg0', 'knee0', 'leg1', 'knee1', 'shoulder0', 'shoulder1'],
    'head': ['head', 'neck'],
    'arm0': ['shoulder0', 'elbow0', 'paw0', 'torso'], 'arm1': ['shoulder1', 'elbow1', 'paw1', 'torso'],
}
for b, _, _ in BONES:
    hush.vertex_groups.new(name=b)
# the jaw: the island containing the jaw's centre
bm = bmesh.new()
bm.from_mesh(hush.data)
bm.verts.ensure_lookup_table()
island = {}
seen = set()
islands = []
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
    islands.append(comp)
jc = G(*JAW_MID)
jaw_island = min(range(len(islands)), key=lambda k: min((bm.verts[i].co - jc).length for i in islands[k][::7]))
jaw_verts = set(islands[jaw_island]) if len(islands) > 1 else set()
bm.free()
for v in hush.data.vertices:
    if v.index in jaw_verts:
        hush.vertex_groups['jaw'].add([v.index], 1.0, 'REPLACE')
        continue
    best, bd = 'body', 1e9
    for key, t in TREES.items():
        hit = t.find_nearest(v.co)
        if hit[0] is not None and hit[3] < bd:
            best, bd = key, hit[3]
    p = ungame(v.co)
    # the body follows a shoulder only right round the joint (SEG_ROOT), so the fused seam stretches smoothly
    seg = (lambda b: SEG_ROOT[b]) if best == 'body' else (lambda b: SEG[b])
    ws = sorted(((b, 1 / (seg_dist(p, *seg(b)) + 0.02) ** 6) for b in ALLOWED[best]), key=lambda t: -t[1])[:4]
    if best == 'head':  # the torn ear (part of the head's skin) swings from its root
        t = (p - EAR_ROOT).dot(EAR_DIR)
        if t > 0.0 and p.x > EAR_ROOT.x - 0.04 and seg_dist(p, *SEG['earR']) < 0.13:
            e = max(0.0, min(1.0, (t - 0.01) / 0.08))
            e = e * e * (3 - 2 * e)
            if e > 0:
                ws = [('earR', e), ('head', 1 - e)]
    tot = sum(w for _, w in ws)
    for b, w in ws:
        if w / tot > 0.02:
            hush.vertex_groups[b].add([v.index], w / tot, 'REPLACE')
# renormalise after dropping tiny weights
for v in hush.data.vertices:
    gs = [g for g in v.groups if g.weight > 0]
    tot = sum(g.weight for g in gs)
    for g in gs:
        g.weight /= tot

errors, comps = check(hush, 2)


def posed_overlaps(bone, axis, ang):
    """pose one bone (rotated about its head, linear blend skinning like the game) and count the
    mesh's self-intersecting face pairs: the jaw opening, the ear swinging must never pass through"""
    gi = hush.vertex_groups[bone].index
    piv = G(*AT[bone])
    R = Matrix.Rotation(ang, 3, axis)
    bm = bmesh.new()
    bm.from_mesh(hush.data)
    bm.verts.ensure_lookup_table()
    for v in hush.data.vertices:
        w = next((g.weight for g in v.groups if g.group == gi), 0.0)
        if w:
            co = v.co
            bm.verts[v.index].co = co.lerp(piv + R @ (co - piv), w)
    tree = BVHTree.FromBMesh(bm, epsilon=0.00001)
    # only contact with the head itself counts (in the rest pose a wide-open chin reaches his chest,
    # which in the game is never there: his head lifts as the jaw drops)
    heads = {hush.vertex_groups[b].index for b in ('head', 'jaw', 'earR')}
    jgi = hush.vertex_groups['jaw'].index
    def dom(fi):
        v = hush.data.vertices[bm.faces[fi].verts[0].index]
        return max(v.groups, key=lambda g: g.weight).group
    bm.faces.ensure_lookup_table()
    # (the jaw moves rigidly, so jaw-against-jaw pairs are only rounding in the test)
    over = [(a, b) for a, b in tree.overlap(tree) if dom(a) in heads and dom(b) in heads and not dom(a) == dom(b) == jgi]
    n = len(over)
    if n and os.environ.get('HUSH_DEBUG'):
        bm.faces.ensure_lookup_table()
        nm = {g.index: g.name for g in hush.vertex_groups}
        dom = lambda fi: nm[max(hush.data.vertices[bm.faces[fi].verts[0].index].groups, key=lambda g: g.weight).group]
        print('   pairs', sorted({(dom(a), dom(b)) for a, b in over}))
        print('   at', sorted({tuple(round(x, 2) for x in ungame(bm.faces[a].calc_center_median())) for a, _ in over})[:12])
    bm.free()
    return n


# game rotation.x +ang (chin down) is Blender X +ang; game rotation.z is Blender -Y
for bone, axis, ang in [('jaw', Vector((1, 0, 0)), 0.5), ('jaw', Vector((1, 0, 0)), 1.0),
                        ('earR', Vector((0, -1, 0)), -0.06), ('earR', Vector((0, -1, 0)), 0.2), ('earR', Vector((0, -1, 0)), 0.4)]:
    n = posed_overlaps(bone, axis, ang)
    print('posed %s %+.2f: %d intersecting face pairs' % (bone, ang, n))
    if n:
        errors.append('%s posed at %+.1f rad passes through the mesh (%d face pairs)' % (bone, ang, n))
if tri_count(hush) > TRI_BUDGET * 1.15:
    errors.append('%d triangles, over the %d budget' % (tri_count(hush), TRI_BUDGET))
print('Hush: %d vertices, %d triangles, %d materials, pieces %s' % (len(hush.data.vertices), tri_count(hush), len(hush.data.materials), comps))
if errors:
    print('CHECKS FAILED:\n  ' + '\n  '.join(errors))
    if not os.environ.get('HUSH_FORCE'):  # (HUSH_FORCE=1 exports anyway, to look at a failing build)
        sys.exit(1)
print('checks passed: one connected body plus the jaw, manifold, no loose geometry, no self-intersections, normals out, weights <= 4 and normalised')

# ---------------------------------------------------------------- armature, export
arm_data = bpy.data.armatures.new('HushRig')
rig = link(bpy.data.objects.new('HushRig', arm_data))
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
eb = {}
for n, p, _ in BONES:
    b = arm_data.edit_bones.new(n)
    b.head = G(*AT[n])
    b.tail = b.head + Vector((0, 0, 0.08))  # straight up, no roll: identity rest rotation in glTF
    b.roll = 0
    if p:
        b.parent = eb[p]
    eb[n] = b
bpy.ops.object.mode_set(mode='OBJECT')
hush.parent = rig
mod = hush.modifiers.new('rig', 'ARMATURE')
mod.object = rig
mod.use_deform_preserve_volume = True

# ---------------------------------------------------------------- animation clips (anims/hush.json)
sys.path.insert(0, HERE)
import blendlib  # noqa: E402  (the shared clip keyframing)
blendlib.scene = scene
REST = {n: (AT[n] - AT[p]) if p else Vector(AT[n]) for n, p, _ in BONES}
clip_errors = blendlib.add_clips(rig, REST, os.path.join(HERE, 'anims', 'hush.json'))
if clip_errors:
    print('CLIPS FAILED:\n  ' + '\n  '.join(clip_errors))
    sys.exit(1)
print('clips:', ', '.join(a.name for a in bpy.data.actions))
# the .blend, to edit the clips in Blender (then: python tools/blender/anim_io.py export hush)
os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'out', 'hush.blend'))

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format='GLB', export_skins=True, export_animations=True, export_animation_mode='ACTIONS', export_force_sampling=False, export_optimize_animation_size=False, export_morph=False,
    export_apply=False, export_yup=True, export_texcoords=False, export_normals=True, export_materials='EXPORT',
)
print('wrote', os.path.abspath(OUT), os.path.getsize(OUT), 'bytes')
