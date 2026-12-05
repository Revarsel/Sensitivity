"""Mr. Hush, built in Blender from code.

Run (needs Blender's Python module: pip install bpy):
    python tools/blender/hush.py            -> public/models/hush.glb

Everything is authored in game coordinates (x right, y up, z forward) and converted with G().
The skeleton matches the rig in src/entities/HushModel.js (same bone names, places and parents),
and every bone points straight up with no roll, so its rest rotation in glTF is the identity and
animateHush() can set rotations directly, exactly as it does on the old rig. The game draws it
with its own reveal shader (materials are matched by name), so the outlines and sound pulses are
the same as everything else.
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
random.seed(7)


def G(x, y, z):
    """game coordinates (y up, z forward) -> Blender (z up, -y forward)"""
    return Vector((x, -z, y))


def ungame(v):
    return Vector((v.x, v.z, -v.y))


# ---------------------------------------------------------------- the rig (rest pose)
BONES = [  # name, parent, offset from the parent's head (game coordinates). Must match HushModel.js.
    ('hips', None, (0, 0.78, 0)),
    ('leg0', 'hips', (-0.24, 0, 0)), ('leg1', 'hips', (0.24, 0, 0)),
    ('torso', 'hips', (0, 0, 0)),
    ('shoulder0', 'torso', (-0.46, 0.98, 0)), ('elbow0', 'shoulder0', (0, -0.74, 0)), ('paw0', 'elbow0', (0, -0.7, 0)),
    ('shoulder1', 'torso', (0.46, 0.98, 0)), ('elbow1', 'shoulder1', (0, -0.64, 0)), ('paw1', 'elbow1', (0, -0.7, 0)),
    ('neck', 'torso', (0, 1.12, 0.06)), ('head', 'neck', (0, 0.28, 0.04)), ('jaw', 'head', (0, -0.12, 0.22)), ('earR', 'head', (0.27, 0.12, 0)),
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
PARTS = []  # (object, {bone: weight} or 'auto:<allowed bones>')


def link(ob):
    scene.collection.objects.link(ob)
    return ob


def mesh_from(ob):
    """evaluated mesh of an object (applies modifiers, converts metaballs)"""
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    return me


# ---------------------------------------------------------------- soft stuffed shapes from metaballs
K = 1 / 0.575  # a lone ball's skin sits at 0.575 x its radius


def meta(family, els, res=0.03):
    mb = bpy.data.metaballs.new(family)
    mb.resolution = res
    mb.render_resolution = res
    for kind, c, size in els:
        e = mb.elements.new(type='ELLIPSOID' if kind == 'ell' else 'BALL')
        e.co = G(*c)
        if kind == 'ell':
            e.radius = K
            rx, ry, rz = size
            e.size_x, e.size_y, e.size_z = rx, rz, ry
        else:
            e.radius = size * K
    ob = link(bpy.data.objects.new(family, mb))
    me = mesh_from(ob)
    bpy.data.objects.remove(ob)
    out = link(bpy.data.objects.new(family + 'Mesh', me))
    return out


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
    me = mesh_from(ob)
    ob.modifiers.clear()
    old = ob.data
    ob.data = me
    bpy.data.meshes.remove(old)


def lumpy(ob, amt=0.03, freq=2.8, seed=0.0, fine=0.007):
    """overstuffed: big soft lumps plus a fine matted texture, along the normals"""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.normal_update()
    off = Vector((seed, seed * 1.7, seed * 0.3))
    for v in bm.verts:
        p = ungame(v.co)
        k = noise.noise(p * freq + off) * amt + noise.noise(p * freq * 3.1 + off * 2) * amt * 0.35 + noise.noise(p * 26 + off) * fine
        v.co += v.normal * k
    bm.to_mesh(ob.data)
    bm.free()


def groove(ob, fn, depth=0.016):
    """press a sewn seam into the skin: fn(game point) -> distance from the seam line (or None)"""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.normal_update()
    for v in bm.verts:
        d = fn(ungame(v.co))
        if d is None:
            continue
        v.co -= v.normal * depth * math.exp(-(d / 0.016) ** 2)
    bm.to_mesh(ob.data)
    bm.free()


# ---- body: hips, sagging belly, chest, hunched back, sloped and uneven shoulders, legs and feet
body = meta('Body', [
    ('ell', (0, 0.8, 0.0), (0.48, 0.26, 0.4)),
    ('ell', (0, 1.06, 0.1), (0.6, 0.42, 0.5)),
    ('ell', (0, 0.86, 0.2), (0.48, 0.26, 0.38)),          # the belly sags forward and low
    ('ell', (0, 1.44, 0.0), (0.52, 0.4, 0.42)),
    ('ell', (0, 1.62, -0.17), (0.36, 0.3, 0.3)),          # a hunch
    ('ell', (0, 1.71, -0.02), (0.44, 0.19, 0.32)),
    ('ball', (-0.34, 1.66, -0.02), 0.2),                   # his left shoulder drops
    ('ball', (0.34, 1.74, -0.02), 0.2),
    ('ell', (0, 1.88, 0.04), (0.2, 0.1, 0.18)),           # neck stub
    *chain((-0.24, 0.72, 0), (-0.24, 0.16, 0.02), 0.22, 0.16),
    *chain((0.24, 0.72, 0), (0.24, 0.16, 0.02), 0.22, 0.16),
    ('ell', (-0.24, 0.08, 0.08), (0.16, 0.09, 0.25)),
    ('ell', (0.24, 0.08, 0.08), (0.16, 0.09, 0.25)),
])
remesh(body, 0.034)
groove(body, lambda p: abs(p.x) if p.z > 0.1 and 1.25 < p.y < 1.92 else None)                # front seam up the chest
groove(body, lambda p: abs(p.z + 0.02) if abs(p.x) > 0.25 and 0.72 < p.y < 1.82 else None)   # side seams
groove(body, lambda p: abs(p.x - 0.24 * (1 if p.x > 0 else -1)) if p.y < 0.66 and p.z < -0.05 else None, 0.01)  # back of the legs
lumpy(body, 0.034, 2.6, 1)

# ---- head: skull, chubby cheeks, snout, his left ear (the right one is torn: see below)
H = lambda x, y, z: tuple(HEAD + Vector((x, y, z)))
head = meta('Head', [
    ('ell', H(0, 0, 0), (0.357, 0.323, 0.323)),
    ('ball', H(-0.16, -0.1, 0.13), 0.13), ('ball', H(0.16, -0.1, 0.13), 0.13),
    ('ell', H(0, -0.08, 0.28), (0.17, 0.12, 0.16)),
    ('ell', H(-0.25, 0.28, -0.02), (0.12, 0.12, 0.05)),
], res=0.022)
remesh(head, 0.024)
groove(head, lambda p: abs(p.x) if (p - HEAD).z < 0.18 and p.y > HEAD.y - 0.05 else None, 0.012)  # the seam over the crown
lumpy(head, 0.022, 3.4, 4)

# ---- arms: separate so they never web into the belly. Too long; the left one longer still.
arms = []
for i, s in enumerate((-1, 1)):
    sh, el, pw = AT['shoulder%d' % i], AT['elbow%d' % i], AT['paw%d' % i]
    arm = meta('Arm%d' % i, [
        ('ball', tuple(sh + Vector((0, 0.03, 0))), 0.16),
        *chain(tuple(sh), tuple(el), 0.145, 0.125),
        *chain(tuple(el), tuple(pw), 0.12, 0.1),
        ('ell', tuple(pw + Vector((0, -0.02, 0.0))), (0.15, 0.17, 0.105)),
    ])
    remesh(arm, 0.03)
    groove(arm, lambda p, sx=sh.x: abs(p.z) if abs(p.x) > abs(sx) + 0.05 else None, 0.009)  # seam down the outside
    lumpy(arm, 0.02, 4, 5 + i)
    arms.append(arm)

# ---- his right ear, torn half off, hanging
earR = meta('EarR', [('ell', tuple(AT['earR'] + Vector((0.05, -0.15, 0.0))), (0.1, 0.13, 0.045))], res=0.018)
remesh(earR, 0.014, 2)
lumpy(earR, 0.01, 6, 9)

# per-face materials on the skins: darker snout and inner ear, soles and palms; worn, matted
# patches and old stains scattered by noise
SKINS = [body, head, *arms, earR]
for ob in SKINS:
    for m in ('fur', 'furDark', 'stain'):
        ob.data.materials.append(material(m))
    for f in ob.data.polygons:
        c = ungame(ob.data.vertices[f.vertices[0]].co)
        n = Vector((f.normal.x, f.normal.z, -f.normal.y))
        idx = 0
        if ob is head:
            r = c - HEAD
            if (Vector((r.x / 0.2, (r.y + 0.08) / 0.14, (r.z - 0.3) / 0.18))).length < 1 and r.z > 0.2:
                idx = 1  # snout
            if (r - Vector((-0.25, 0.28, 0.0))).length < 0.09 and n.z > 0.2:
                idx = 1  # inside the ear
        if ob is body and c.y < 0.05:
            idx = 1  # soles
        if ob in arms and c.y < AT['paw0'].y + 0.12 and n.z > 0.3:
            idx = 1  # palms
        if idx == 0:
            w = noise.noise(c * 1.6 + Vector((3.1, 0, 0)))
            if w > 0.42:
                idx = 2  # stains
            elif noise.noise(c * 2.3 + Vector((0, 7.7, 0))) > 0.48:
                idx = 1  # worn, matted
        f.material_index = idx
    for p in ob.data.polygons:
        p.use_smooth = True

# ---------------------------------------------------------------- finding the surface
def bvh_of(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    t = BVHTree.FromBMesh(bm)
    bm.free()
    return t


TREES = {ob.name: bvh_of(ob) for ob in SKINS}


def surf(ob, origin, direction):
    """ray from a game point along a game direction onto a skin: (Blender point, Blender normal)"""
    o, d = G(*origin), G(*direction).normalized()
    hit = TREES[ob.name].ray_cast(o, d)
    if hit[0] is None:
        raise RuntimeError('no surface for %s from %s' % (ob.name, origin))
    n = hit[1]
    if n.dot(d) > 0:
        n = -n
    return hit[0], n


def frame(p, n, along=None, spin=0.0):
    """matrix with +z along the normal, x along `along` (Blender vector) if given"""
    z = n.normalized()
    x = (along or Vector((1, 0, 0))) - z * z.dot(along or Vector((1, 0, 0)))
    if x.length < 1e-4:
        x = Vector((0, 1, 0)) - z * z.y
    x.normalize()
    y = z.cross(x)
    m = Matrix((x, y, z)).transposed().to_4x4()
    m = m @ Matrix.Rotation(spin, 4, 'Z')
    m.translation = p
    return m


# ---------------------------------------------------------------- detail pieces (bmesh, rigid to a bone)
class Piece:
    """collects geometry per material for one bone, then becomes one object"""

    def __init__(self, bone):
        self.bone = bone
        self.bm = bmesh.new()
        self.mats = []

    def _mat(self, name):
        if name not in self.mats:
            self.mats.append(name)
        return self.mats.index(name)

    def _add(self, name, fn, m):
        before = set(self.bm.faces)
        fn(self.bm)
        new = [f for f in self.bm.faces if f not in before]
        verts = {v for f in new for v in f.verts}
        bmesh.ops.transform(self.bm, matrix=m, verts=list(verts))
        idx = self._mat(name)
        for f in new:
            f.material_index = idx
            f.smooth = True

    def ball(self, name, m, r, scale=(1, 1, 1), seg=10, bumpy=0.0):
        def fn(bm):
            res = bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=max(4, seg // 2 + 1), radius=r)
            for v in res['verts']:
                v.co = Vector((v.co.x * scale[0], v.co.y * scale[1], v.co.z * scale[2]))
                if bumpy:
                    v.co *= 1 + bumpy * noise.noise(v.co * 40 + Vector((r * 50, 0, 0)))
        self._add(name, fn, m)

    def box(self, name, m, sx, sy, sz):
        def fn(bm):
            res = bmesh.ops.create_cube(bm, size=1)
            for v in res['verts']:
                v.co = Vector((v.co.x * sx, v.co.y * sy, v.co.z * sz))
        self._add(name, fn, m)

    def cyl(self, name, m, r1, r2, h, seg=10):
        def fn(bm):
            bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r1, radius2=r2, depth=h)
        self._add(name, fn, m)

    def tube(self, name, pts, r, seg=6):
        """a thread or strand through Blender points"""
        for a, b in zip(pts, pts[1:]):
            d = b - a
            m = Matrix.Translation((a + b) / 2) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
            self.cyl(name, m, r, r * 0.92, d.length + r * 1.2, seg)

    def object(self):
        me = bpy.data.meshes.new('P_' + self.bone)
        self.bm.to_mesh(me)
        self.bm.free()
        for n in self.mats:
            me.materials.append(material(n))
        return link(bpy.data.objects.new('P_' + self.bone, me))


pieces = {}


def piece(bone):
    if bone not in pieces:
        pieces[bone] = Piece(bone)
    return pieces[bone]


def stitch(bone, ob, origin, direction, length=0.06, across=None, spin=0.0, w=0.009):
    p, n = surf(ob, origin, direction)
    piece(bone).box('thread', frame(p + n * 0.004, n, across, spin), length, w, w)


def tuft(bone, p, n, size=0.05, count=4):
    """stuffing bursting out at a point"""
    for k in range(count):
        o = Vector((random.uniform(-1, 1), random.uniform(-1, 1), random.uniform(0.2, 1))) * size * 0.6
        m = frame(p + n * size * 0.35, n)
        m = m @ Matrix.Translation(o)
        piece(bone).ball('stuffing', m, size * random.uniform(0.45, 0.8), seg=8, bumpy=0.25)


# ---- seams: the head sewn back on, the chest seam, the side seams, the crown
for k in range(28):
    a = k / 28 * math.tau
    y = HEAD.y - 0.25 + 0.03 * math.sin(a * 3)
    p, n = surf(head, (math.sin(a) * 1.2, y, HEAD.z + math.cos(a) * 1.2), (-math.sin(a), 0, -math.cos(a)))
    piece('head').box('thread', frame(p + n * 0.004, n, G(0, 1, 0), 0.5 if k % 2 else -0.5), 0.075, 0.01, 0.01)
for k in range(17):
    y = 1.3 + k * 0.036
    stitch('torso', body, (0, y, 1.5), (0, 0, -1), 0.07, G(1, 0, 0), 0.45 if k % 2 else -0.45)
for s in (-1, 1):
    for k in range(15):
        y = 0.8 + k * 0.068
        stitch('torso', body, (s * 1.5, y, -0.02), (-s, 0, 0), 0.06, G(0, 0, 1), 0.5 if k % 2 else -0.5)
for k in range(9):
    a = -0.2 + k * 0.17  # over the crown, from the brow to the back
    stitch('head', head, (0, HEAD.y + math.cos(a) * 1.5, HEAD.z + math.sin(a) * 1.5), (0, -math.cos(a), -math.sin(a)), 0.06, G(1, 0, 0), 0.4 if k % 2 else -0.4)
for i, arm in enumerate(arms):
    s = -1 if i == 0 else 1
    for k in range(10):
        y = AT['shoulder%d' % i].y - 0.15 - k * 0.12
        stitch('shoulder%d' % i if k < 5 else 'elbow%d' % i, arm, (s * 1.5, y, 0), (-s, 0, 0), 0.05, G(0, 0, 1), 0.5 if k % 2 else -0.5, 0.008)

# ---- the belly tear: a wet split, stuffing forced out, strands and wet strings hanging, lumps inside
p, n = surf(body, (0.04, 1.2, 1.5), (0, 0, -1))
T = piece('torso')
T.ball('wet', frame(p - n * 0.01, n), 1, (0.075, 0.19, 0.05), 14)
for k in range(3):
    T.ball('wet', frame(p + n * 0.012 + G(0, -0.07 + k * 0.07, 0) + G(random.uniform(-0.02, 0.02), 0, 0), n), 0.045, (1, 1.1, 0.7), 10, 0.3)
for k in range(12):
    a = k / 12 * math.tau
    q = p + G(math.cos(a) * 0.07, math.sin(a) * 0.19, 0)
    tuft('torso', q, n, 0.055, 2)
for k in range(5):
    top = p + G(-0.04 + k * 0.025, -0.15, 0) + n * 0.03
    pts = [top]
    for j in range(5):
        pts.append(pts[-1] + G(random.uniform(-0.01, 0.01), -0.05 - j * 0.012, 0.012 - j * 0.004))
    T.tube('wet' if k % 2 else 'stuffing', pts, 0.016 - k * 0.002)

# ---- sewn-on patches (cloth shrink-wrapped onto him) with cross stitches round the edge
def patch(origin, direction, w, h, spin, bone='torso'):
    p, n = surf(body, origin, direction)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=8, y_segments=8, size=0.5)
    bmesh.ops.scale(bm, vec=Vector((w, h, 1)), verts=bm.verts)
    me = bpy.data.meshes.new('patch')
    bm.to_mesh(me)
    bm.free()
    ob = link(bpy.data.objects.new('Patch', me))
    ob.matrix_world = frame(p + n * 0.05, n, None, spin)
    sw = ob.modifiers.new('wrap', 'SHRINKWRAP')
    sw.target = body
    sw.wrap_method = 'NEAREST_SURFACEPOINT'
    sw.offset = 0.012
    so = ob.modifiers.new('solid', 'SOLIDIFY')
    so.thickness = 0.01
    me2 = mesh_from(ob)
    me2.transform(ob.matrix_world)
    ob.modifiers.clear()
    ob.matrix_world = Matrix()
    ob.data = me2
    me2.materials.append(material('patch'))
    for f in me2.polygons:
        f.use_smooth = True
    PARTS.append((ob, {bone: 1.0}))
    # cross stitches round the border
    fm = frame(p, n, None, spin)
    for k in range(10):
        a = k / 10 * math.tau
        local = Vector((math.cos(a) * w * 0.5, math.sin(a) * h * 0.5, 0.3))
        o = fm @ local
        hit = TREES[body.name].ray_cast(o, -n)
        if hit[0] is None:
            continue
        piece(bone).box('thread', frame(hit[0] + hit[1] * 0.016, hit[1], None, a + 0.7), 0.04, 0.007, 0.007)


patch((0.32, 1.52, 1.5), (-0.3, 0, -1), 0.17, 0.14, 0.4)
patch((-0.36, 1.05, 1.5), (0.4, 0, -1), 0.15, 0.19, -0.6)
patch((0.05, 1.62, -1.5), (0, 0, 1), 0.23, 0.17, 0.1)

# ---- face: a nose button, the sewn mouth with a torn corner and teeth, button eyes (one hanging)
Hd = piece('head')
p, n = surf(head, (HEAD.x, HEAD.y - 0.03, HEAD.z + 1.5), (0, 0, -1))
Hd.ball('button', frame(p + n * 0.012, n), 0.05, (1.3, 0.8, 0.75), 12)
for k in range(7):  # the mouth sewn shut
    x = -0.11 + k * 0.03
    stitch('head', head, (x, HEAD.y - 0.13, HEAD.z + 1.5), (0, 0, -1), 0.07, G(0, 1, 0), 0.15, 0.009)
p, n = surf(head, (0.09, HEAD.y - 0.14, HEAD.z + 1.5), (0, 0, -1))
Hd.ball('gum', frame(p - n * 0.006, n), 1, (0.06, 0.022, 0.03), 10)  # the torn corner
for k in range(3):
    Hd.cyl('teeth', frame(p + n * 0.012 + G(-0.02 + k * 0.022, 0.004, 0), n) @ Matrix.Rotation(math.pi / 2, 4, 'X') @ Matrix.Rotation(math.pi, 4, 'X'), 0.009, 0.0, 0.05, 6)
    pts = [p + G(0.02 + k * 0.02, -0.01, 0) + n * 0.01]
    for j in range(3):
        pts.append(pts[-1] + G(0.004 * (k - 1), -0.03, 0.004))
    Hd.tube('thread', pts, 0.0035, 4)
# his right eye: a button X-stitched shut
p, n = surf(head, (HEAD.x + 0.14, HEAD.y + 0.07, HEAD.z + 1.5), (0, 0, -1))
Hd.cyl('button', frame(p + n * 0.01, n), 0.06, 0.06, 0.02, 18)
for r in (0.78, -0.78):
    Hd.box('thread', frame(p + n * 0.022, n, None, r), 0.13, 0.012, 0.012)
# his left eye: torn out, hanging on its thread. A dark socket with broken threads and stuffing.
p, n = surf(head, (HEAD.x - 0.14, HEAD.y + 0.07, HEAD.z + 1.5), (0, 0, -1))
Hd.ball('gum', frame(p - n * 0.008, n), 1, (0.055, 0.05, 0.02), 12)
for k in range(6):
    a = k / 6 * math.tau
    q = p + frame(Vector(), n).to_3x3() @ Vector((math.cos(a) * 0.05, math.sin(a) * 0.05, 0))
    Hd.tube('thread', [q + n * 0.004, q + n * 0.02 + frame(Vector(), n).to_3x3() @ Vector((math.cos(a) * 0.02, math.sin(a) * 0.02 - 0.01, 0))], 0.003, 4)
tuft('head', p, n, 0.03, 3)
hang = [p + n * 0.01]
for j in range(4):
    hang.append(hang[-1] + G(-0.006, -0.04, 0.012))
Hd.tube('thread', hang, 0.004, 4)
end = hang[-1] + G(0, -0.03, 0.01)
Hd.cyl('button', frame(end, (n + G(0, -0.6, 0)).normalized(), None, 0.3), 0.06, 0.06, 0.02, 18)
# the torn right ear: stuffing and threads where it tore
p, n = surf(head, (HEAD.x + 1.5, HEAD.y + 0.18, HEAD.z - 0.02), (-1, 0, 0))
tuft('head', p, n, 0.045, 3)
for k in range(3):
    Hd.tube('thread', [p + G(0, -0.02 * k, 0), p + G(0.03, -0.05 - 0.02 * k, 0.01)], 0.003, 4)
# the lower jaw (opens for the scare): a half-dome of dark fur, gums, and a row of teeth
J = piece('jaw')
jaw_at = AT['jaw'] + Vector((0, 0, 0.06))
J.ball('furDark', Matrix.Translation(G(*jaw_at)), 0.13, (1.05, 1.0, 0.6), 16)
J.ball('gum', Matrix.Translation(G(*(jaw_at + Vector((0, 0.035, 0.0))))), 0.11, (1, 1, 0.18), 14)
for k in range(14):
    a = k / 13 * math.pi - math.pi / 2
    q = AT['jaw'] + Vector((math.sin(a) * 0.09, 0.03, 0.07 + math.cos(a) * 0.08))
    J.cyl('teeth', Matrix.Translation(G(*q)) @ Matrix.Translation((0, 0, 0.02)), 0.012, 0.0, 0.05 + (k % 3) * 0.015, 5)
for k in range(14):  # upper teeth, hidden in the snout until the jaw drops
    a = k / 13 * math.pi - math.pi / 2
    q = HEAD + Vector((math.sin(a) * 0.085, -0.075, 0.29 + math.cos(a) * 0.075))
    Hd.cyl('teeth', Matrix.Translation(G(*q)) @ Matrix.Rotation(math.pi, 4, 'X'), 0.011, 0.0, 0.045, 5)

# ---- paws: sewing needles for claws (with eyes), stitched fingers
for i in range(2):
    P = piece('paw%d' % i)
    pw = AT['paw%d' % i]
    for k in range(4):
        base = pw + Vector(((k - 1.5) * 0.06, -0.15, 0.04))
        m = Matrix.Translation(G(*base)) @ Matrix.Rotation(-(0.25 + k * 0.05), 4, 'X') @ Matrix.Translation((0, 0, -0.085))
        P.cyl('needle', m, 0.0045, 0.0012, 0.17, 6)
        P.box('needle', Matrix.Translation(G(*(base + Vector((0, 0.005, 0))))), 0.006, 0.006, 0.014)
    for k in range(3):
        x = (k - 1) * 0.06
        try:
            stitch('paw%d' % i, arms[i], (pw.x + x, pw.y - 0.06, pw.z + 1), (0, 0, -1), 0.05, G(0, 1, 0), 0.0, 0.007)
        except RuntimeError:
            pass

# ---- feet: stitched toes
for i, s in enumerate((-1, 1)):
    for k in range(3):
        try:
            stitch('leg%d' % i, body, (s * 0.24 + (k - 1) * 0.06, 0.1, 1.5), (0, 0, -1), 0.05, G(0, 1, 0), 0.0, 0.008)
        except RuntimeError:
            pass

# ---- stuffing bursting at the joints, and a few loose threads hanging off the seams
for i, s in enumerate((-1, 1)):
    p, n = surf(arms[i], (s * 0.5, AT['shoulder%d' % i].y + 0.6, 0.05), (0, -1, 0))
    tuft('shoulder%d' % i, p, n, 0.05, 4)
p, n = surf(body, (-0.3, 0.72, 1.5), (0, 0, -1))
tuft('hips', p, n, 0.045, 3)
p, n = surf(head, (HEAD.x, HEAD.y - 0.26, HEAD.z - 1.5), (0, 0, 1))
tuft('head', p, n, 0.04, 3)
for origin, d, bone, ob in [((0.4, 1.3, 1.5), (0, 0, -1), 'torso', body), ((-0.5, 1.0, 0.3), (1, 0, -0.3), 'torso', body), ((0.1, HEAD.y - 0.26, 1.5), (0, 0, -1), 'head', head)]:
    p, n = surf(ob, origin, d)
    pts = [p + n * 0.006]
    for j in range(4):
        pts.append(pts[-1] + G(random.uniform(-0.01, 0.01), -0.035, 0.008))
    piece(bone).tube('thread', pts, 0.0035, 4)

# ---------------------------------------------------------------- skin weights
def seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / max(1e-9, ab.dot(ab))))
    return (p - (a + ab * t)).length


SEG = {
    'hips': (Vector((0, 0.62, 0)), Vector((0, 0.9, 0.06))),
    'torso': (Vector((0, 1.0, 0)), Vector((0, 1.84, 0))),
    'leg0': (AT['leg0'] + Vector((0, -0.06, 0)), Vector((-0.24, 0.05, 0.06))),
    'leg1': (AT['leg1'] + Vector((0, -0.06, 0)), Vector((0.24, 0.05, 0.06))),
    'neck': (Vector((0, 1.86, 0.05)), Vector((0, 1.94, 0.06))),
}
for i in range(2):
    SEG['shoulder%d' % i] = (AT['shoulder%d' % i], AT['elbow%d' % i])
    SEG['elbow%d' % i] = (AT['elbow%d' % i], AT['paw%d' % i])
    SEG['paw%d' % i] = (AT['paw%d' % i], AT['paw%d' % i] + Vector((0, -0.2, 0)))


def auto_weights(ob, bones, power=6):
    for b in bones:
        if b not in ob.vertex_groups:
            ob.vertex_groups.new(name=b)
    for v in ob.data.vertices:
        p = ungame(v.co)
        ws = [(b, 1 / (seg_dist(p, *SEG[b]) + 0.02) ** power) for b in bones]
        ws.sort(key=lambda t: -t[1])
        ws = ws[:3]
        tot = sum(w for _, w in ws)
        for b, w in ws:
            if w / tot > 0.01:
                ob.vertex_groups[b].add([v.index], w / tot, 'REPLACE')


auto_weights(body, ['hips', 'torso', 'leg0', 'leg1', 'neck'])
for i, arm in enumerate(arms):
    auto_weights(arm, ['shoulder%d' % i, 'elbow%d' % i, 'paw%d' % i])
# head: all head, easing into the neck at its base
head.vertex_groups.new(name='head')
head.vertex_groups.new(name='neck')
for v in head.data.vertices:
    p = ungame(v.co)
    k = max(0.0, min(1.0, (HEAD.y - 0.2 - p.y) / 0.1))
    head.vertex_groups['head'].add([v.index], 1 - k * 0.6, 'REPLACE')
    if k > 0:
        head.vertex_groups['neck'].add([v.index], k * 0.6, 'REPLACE')
earR.vertex_groups.new(name='earR').add([v.index for v in earR.data.vertices], 1.0, 'REPLACE')

for b, pc in pieces.items():
    ob = pc.object()
    ob.vertex_groups.new(name=b).add([v.index for v in ob.data.vertices], 1.0, 'REPLACE')
    PARTS.append((ob, None))
for ob, fixed in PARTS:
    if fixed:
        for b, w in fixed.items():
            ob.vertex_groups.new(name=b).add([v.index for v in ob.data.vertices], w, 'REPLACE')

# ---------------------------------------------------------------- armature, join, export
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
        b.use_connect = False
    eb[n] = b
bpy.ops.object.mode_set(mode='OBJECT')

objs = SKINS + [ob for ob, _ in PARTS]
bpy.ops.object.select_all(action='DESELECT')
for ob in objs:
    ob.select_set(True)
bpy.context.view_layer.objects.active = body
bpy.ops.object.join()
hush = body
hush.name = 'Hush'
hush.data.name = 'Hush'
hush.parent = rig
mod = hush.modifiers.new('rig', 'ARMATURE')
mod.object = rig
tris = sum(len(p.vertices) - 2 for p in hush.data.polygons)
print('Hush: %d vertices, %d triangles, %d materials' % (len(hush.data.vertices), tris, len(hush.data.materials)))

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format='GLB', export_skins=True, export_animations=False, export_morph=False,
    export_apply=False, export_yup=True, export_texcoords=False, export_normals=True, export_materials='EXPORT',
)
print('wrote', os.path.abspath(OUT), os.path.getsize(OUT), 'bytes')
