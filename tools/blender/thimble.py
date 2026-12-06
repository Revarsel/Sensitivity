"""Thimble, the porcelain doll, built in Blender from code.

Run (needs Blender's Python module: pip install bpy):
    python tools/blender/thimble.py            -> public/models/thimble.glb

Built like hush.py (see docs/MODEL_PLAN.md): every part a closed mesh, fused with the Manifold boolean
solver into ONE connected, watertight mesh, cut where it is broken, then skin weights and hard checks
(the build fails on any). Game coordinates throughout (G() converts), the doll's own space: his origin
is where his hips sit, his torso pivots there, facing +z.

How an antique doll is made (and so is he): a porcelain head (with its neck stub) and porcelain lower
arms and hands and lower legs, on a stuffed cloth body, here under a sailor romper. A child doll's face:
a large forehead (the brows sit on the head's middle line, the eyes below them), full round cheeks.

The skeleton keeps Thimble.js's pivots and names (torso, neck, head, sh0/1, el0/1, hp0/1, kn0/1), every
bone at rest with no rotation (pointing up, no roll), so Thimble.pose() drives it unchanged; plus `key`
(the wind-up key, which turns) and `earBelly` / `earCheek` (the things inside him that turn toward
you), so those are part of the mesh too. His arms rest angled out (ARM_OUT) so their skin never
touches his body (fused there, the union would tie arm to body).
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blendlib as L  # noqa: E402  (imports bpy first)
from blendlib import G, ungame, meta, chain, remesh, decimate, displace, lumpy, groove, bvh_of, frame, Parts, boolean, cutter, solid_union, check, tri_count, seg_dist  # noqa: E402
import bpy  # noqa: E402
import bmesh  # noqa: E402
from mathutils import Matrix, Quaternion, Vector, noise  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = next((a for a in sys.argv[1:] if a.endswith('.glb')), os.path.join(HERE, '..', '..', 'public', 'models', 'thimble.glb'))
TRI_BUDGET = 24000  # (the plan said 8-12k; his face fills the screen in the kill, so the head gets most of it)
random.seed(11)
DEBUG = os.environ.get('HUSH_DEBUG')

# ---------------------------------------------------------------- the rig (rest pose), Thimble.js's pivots
ARM_OUT = 0.45         # the arms rest angled out this far (radians) from straight down: clear of his belly
UPPER, FORE = 0.15, 0.14
BONES = [('root', None, (0, 0, 0)), ('torso', 'root', (0, 0, 0)), ('neck', 'torso', (0, 0.24, 0)), ('head', 'neck', (0, 0, 0)),
         ('key', 'torso', (0, 0.13, -0.1))]
for i, s in enumerate((-1, 1)):
    d = Vector((s * math.sin(ARM_OUT), -math.cos(ARM_OUT), 0.06)).normalized()
    BONES += [('sh%d' % i, 'torso', (s * 0.1, 0.2, -0.01)), ('el%d' % i, 'sh%d' % i, tuple(d * UPPER)),
              ('hp%d' % i, 'root', (s * 0.045, 0.03, 0)), ('kn%d' % i, 'hp%d' % i, (0, -0.15, 0))]
AT = {}
for n, p, o in BONES:
    AT[n] = (AT[p] if p else Vector((0, 0, 0))) + Vector(o)
ARM_DIR = [(AT['el%d' % i] - AT['sh%d' % i]).normalized() for i in range(2)]
# the forearms rest bent forward at the elbow, the hands on wrist bones (hd0/1: a hand laid flat on
# something turns at the wrist); the palm faces forward, across the forearm
ELBOW_BEND = 0.45
FORE_DIR, PALM = [], []
for i in range(2):
    d = ARM_DIR[i]
    zp = (Vector((0, 0, 1)) - d * d.z).normalized()
    fd = (d * math.cos(ELBOW_BEND) + zp * math.sin(ELBOW_BEND)).normalized()
    FORE_DIR.append(fd)
    PALM.append((Vector((0, 0, 1)) - fd * fd.z).normalized())
    BONES.append(('hd%d' % i, 'el%d' % i, None))
    AT['hd%d' % i] = AT['el%d' % i] + fd * FORE
H0 = AT['neck'] + Vector((0, 0.09, 0))  # the middle of his head

L.init({
    'porcelain': (0.82, 0.81, 0.78), 'romper': (0.29, 0.42, 0.6), 'collar': (0.73, 0.7, 0.65), 'hair': (0.23, 0.16, 0.13),
    'shoe': (0.08, 0.08, 0.09), 'lip': (0.54, 0.14, 0.13), 'brow': (0.09, 0.07, 0.06), 'mouthIn': (0.08, 0.03, 0.03),
    'rouge': (0.69, 0.48, 0.45), 'sclera': (0.87, 0.85, 0.8), 'tooth': (0.89, 0.87, 0.82), 'glue': (0.54, 0.45, 0.25),
    'brass': (0.61, 0.53, 0.31), 'cloth': (0.61, 0.56, 0.47), 'thread': (0.12, 0.11, 0.1), 'stain': (0.17, 0.16, 0.19),
    'chip': (0.11, 0.09, 0.08), 'stuffing': (0.79, 0.76, 0.7), 'wet': (0.48, 0.1, 0.08), 'eye': (0.07, 0.06, 0.08), 'hole': (0.05, 0.02, 0.02),
})
scene = L.scene
material = L.material


def surf(ob_or_tree, origin, direction):
    """ray from a game point along a game direction onto a skin: (Blender point, Blender normal)"""
    tree = ob_or_tree if isinstance(ob_or_tree, BVHTree) else bvh_of(ob_or_tree)
    o, d = G(*origin), G(*direction).normalized()
    hit = tree.ray_cast(o, d)
    if hit[0] is None:
        raise RuntimeError('no surface from %s' % (tuple(origin),))
    n = hit[1] if hit[1].dot(d) < 0 else -hit[1]
    return hit[0], n


def regions(ob, mats, fn):
    """per-face materials: fn(face centre (game), face normal (game)) -> index into mats"""
    for m in mats:
        ob.data.materials.append(material(m))
    for f in ob.data.polygons:
        f.material_index = fn(ungame(f.center), Vector((f.normal.x, f.normal.z, -f.normal.y)))
        f.use_smooth = True


def decimate_to(ob, tris):
    """decimate a skin to about `tris` triangles"""
    n = tri_count(ob)
    if n > tris:
        decimate(ob, tris / n)
    if DEBUG:
        print('  %s: %d -> %d triangles' % (ob.name, n, tri_count(ob)))


def seg_pts(p, pts):
    return min(seg_dist(p, a, b) for a, b in zip(pts, pts[1:]))


# ---------------------------------------------------------------- the head: porcelain, a child doll's face
EYE_Y = -0.004  # the eyes just below the middle; the brows above, on the middle line
EYES = [H0 + Vector((s * 0.033, EYE_Y, 0.068)) for s in (-1, 1)]
head = meta('Head', [
    ('ell', tuple(H0 + Vector((0, 0.01, -0.004))), (0.087, 0.09, 0.083)),      # the cranium, a big forehead
    *[('ball', tuple(H0 + Vector((s * 0.043, -0.036, 0.046))), 0.043) for s in (-1, 1)],  # full round cheeks
    ('ell', tuple(H0 + Vector((0, -0.058, 0.03))), (0.045, 0.032, 0.042)),     # the chin
    ('ball', tuple(H0 + Vector((0, -0.012, 0.084))), 0.011),                    # a small nose
    ('ell', tuple(H0 + Vector((0, -0.04, 0.081))), (0.016, 0.006, 0.008)),     # upper lip
    ('ell', tuple(H0 + Vector((0, -0.051, 0.077))), (0.014, 0.007, 0.008)),    # lower lip
    *[('ell', tuple(H0 + Vector((s * 0.085, -0.008, -0.004))), (0.011, 0.021, 0.015)) for s in (-1, 1)],  # ears
    *[('nball', tuple(e + Vector((0, 0, 0.012))), 0.02) for e in EYES],         # eye sockets
    *chain((0, 0.222, 0), (0, 0.262, 0), 0.03, 0.031, 0.008, 1.0),               # the neck stub
], res=0.0025)
remesh(head, 0.0028, 3)
# the crack: from his hairline down through his left eye to the jaw, with branches and a web round the
# eye (directions from the middle of his head, as in Thimble.js), pressed in as a groove
def hdir(dx, dy, dz, r=0.095):
    return H0 + Vector((dx, dy, dz)).normalized() * r


CRACK = [[(-0.03, 0.75, 0.66), (-0.15, 0.52, 0.84), (-0.3, 0.33, 0.9), (-0.47, 0.06, 0.88), (-0.52, -0.25, 0.82), (-0.66, -0.52, 0.55)],
         [(-0.47, 0.06, 0.88), (-0.78, 0.25, 0.58)], [(-0.47, 0.06, 0.88), (-0.25, -0.2, 0.95), (-0.14, -0.33, 0.93)],
         [(-0.3, 0.33, 0.9), (-0.05, 0.2, 0.97)], [(-0.15, 0.52, 0.84), (-0.4, 0.6, 0.7)], [(-0.52, -0.25, 0.82), (-0.3, -0.45, 0.84)]]
CRACK_PTS = [[hdir(*d) for d in line] for line in CRACK]


def crack_dist(p):
    if (p - H0).length < 0.05:
        return None
    q = H0 + (p - H0).normalized() * 0.095
    return min(seg_pts(q, pts) for pts in CRACK_PTS)


groove(head, crack_dist, 0.0016, 0.0022)
decimate_to(head, 6500)

BROWS = [[hdir(s * 0.2, 0.42, 0.88), hdir(s * 0.48, 0.38, 0.79)] for s in (-1, 1)]
ROUGE = Vector((-0.5, -0.22, 0.83)).normalized()
HAIR_CHIPS = [(Vector(d).normalized(), r) for d, r in [((0.5, 0.6, 0.6), 0.12), ((-0.7, 0.5, 0.2), 0.1), ((0.2, 0.9, -0.4), 0.14), ((-0.3, 0.7, 0.65), 0.08), ((0.8, 0.3, -0.5), 0.11)]]
MOUTH = H0 + Vector((0, -0.045, 0.08))


def head_mat(c, n):
    d = (c - H0).normalized()
    if c.y < AT['neck'].y + 0.03:
        return 0  # the neck stub: porcelain
    cd = crack_dist(c)
    if cd is not None and cd < 0.0016:
        return 7  # the crack: dark
    if d.y > 0.36 + 0.2 * d.z and not any(d.angle(v) < r for v, r in HAIR_CHIPS):
        return 1  # painted hair (chips of it gone, white porcelain showing)
    if any(seg_pts(H0 + d * 0.095, b) < 0.0035 for b in BROWS):
        return 2  # painted brows
    m = c - MOUTH
    if (m.x / 0.019) ** 2 + (m.y / 0.014) ** 2 < 1 and d.z > 0.7:
        return 3  # lips
    if d.angle(ROUGE) < 0.2:
        return 4  # one rose cheek, faded
    return 0


regions(head, ['porcelain', 'hair', 'brow', 'lip', 'rouge', 'mouthIn', 'sclera', 'chip'], head_mat)

# ---------------------------------------------------------------- the body: stuffed cloth under the romper
TORSO_C = Vector((0, 0.1, 0))
torso = meta('Torso', [
    ('ell', (0, 0.075, 0.006), (0.103, 0.085, 0.094)),   # a round belly
    ('ell', (0, 0.165, 0), (0.079, 0.07, 0.078)),        # chest (slim at the armpits: the arms hang clear)
    ('ell', (0, 0.03, -0.004), (0.095, 0.045, 0.082)),   # hips (the legs hang from here)
    ('ell', (0, 0.215, -0.004), (0.07, 0.03, 0.06)),     # the shoulders' slope to the neck
], res=0.004)
remesh(torso, 0.0042, 3)
groove(torso, lambda p: abs(p.x) if p.z > 0.02 and 0.04 < p.y < 0.2 else None, 0.0012, 0.003)  # the placket down his front
groove(torso, lambda p: abs(abs(p.x) - 0.09) if abs(p.z) < 0.03 and p.y < 0.2 else None, 0.001, 0.003)  # side seams
lumpy(torso, 0.0025, 30, 2, 0.0006)  # soft folds in the cloth
decimate_to(torso, 2600)
regions(torso, ['romper', 'stain'], lambda c, n: 1 if noise.noise(c * 30 + Vector((2.1, 0, 0))) > 0.38 else 0)

# ---------------------------------------------------------------- arms: romper sleeves, porcelain forearms
arms = []
for i, s in enumerate((-1, 1)):
    sh, el, d, fd = AT['sh%d' % i], AT['el%d' % i], ARM_DIR[i], FORE_DIR[i]
    wrist = AT['hd%d' % i]
    hand_q = Matrix((fd.cross(PALM[i]), fd, PALM[i])).transposed().to_quaternion()  # width, length, thickness
    arm = meta('Arm%d' % i, [
        ('ball', tuple(sh + Vector((-s * 0.012, 0.006, 0))), 0.031),  # the shoulder, sunk into the body
        *chain(tuple(sh), tuple(el), 0.023, 0.022, 0.01, 1.0),        # the sleeve
        *chain(tuple(el), tuple(wrist), 0.02, 0.016, 0.01, 1.0),       # porcelain forearm
        ('ell', tuple(wrist + fd * 0.026), (0.027, 0.032, 0.012), hand_q),  # the hand (wide enough that the outer fingers root inside it, not along its thin edge)
    ], res=0.003)
    remesh(arm, 0.0032, 3)
    decimate_to(arm, 1300)
    regions(arm, ['romper', 'porcelain', 'collar'],
            lambda c, n, sh=sh, d=d: 2 if abs((c - sh).dot(d) - UPPER) < 0.006 else (1 if (c - sh).dot(d) > UPPER else 0))
    arms.append(arm)

# ---------------------------------------------------------------- legs: romper, porcelain ankles, shoes
legs = []
for i, s in enumerate((-1, 1)):
    hp, kn = AT['hp%d' % i], AT['kn%d' % i]
    ankle = kn + Vector((0, -0.165, 0))
    leg = meta('Leg%d' % i, [
        *chain(tuple(hp + Vector((0, 0.01, 0))), tuple(kn), 0.031, 0.029, 0.01, 1.0),
        *chain(tuple(kn), tuple(ankle), 0.028, 0.02, 0.01, 1.0),
    ], res=0.003)
    remesh(leg, 0.0035, 3)
    decimate_to(leg, 1000)
    regions(leg, ['romper', 'porcelain'], lambda c, n, ky=kn.y: 1 if c.y < ky - 0.135 else 0)
    legs.append(leg)

# hard check: below the shoulder an arm must not touch the body (fused there, the union ties the arm to
# his side, and it tears into streaks when the arm moves)
ARM_GAPS = []
tt = bvh_of(torso)
for i, a in enumerate(arms):
    ARM_GAPS.append(min(tt.find_nearest(v.co)[3] for v in a.data.vertices if ungame(v.co).y < AT['sh%d' % i].y - 0.045))
if DEBUG:
    print('  arms to body below the shoulder: closest %s m' % ['%.4f' % g for g in ARM_GAPS])
    for i, a in enumerate(arms):
        vs = sorted(((tt.find_nearest(v.co)[3], ungame(v.co)) for v in a.data.vertices if ungame(v.co).y < AT['sh%d' % i].y - 0.045), key=lambda t: t[0])[:3]
        print('   arm%d closest at' % i, [(round(d, 4), tuple(round(x, 3) for x in p)) for d, p in vs])
SKINS = {'head': head, 'torso': torso, 'arm0': arms[0], 'arm1': arms[1], 'leg0': legs[0], 'leg1': legs[1]}
TREES = {k: bvh_of(ob) for k, ob in SKINS.items()}

# ---------------------------------------------------------------- closed detail parts, fused
D = Parts('Details')


def put_box(mat, p, n, sx, sy, sz, along=None, spin=0.0, sink=0.0):
    D.box(mat, frame(p - n * sink, n, along, spin), sx, sy, sz)


# eyes: glass eyeballs in the sockets, the pupils that glow; his left eye looks the wrong way
for k, e in enumerate(EYES):
    # (set back so the glass sits under the lids, not bulging)
    D.ball('sclera', Matrix.Translation(G(*(e + Vector((0, 0, -0.009))))), 0.0175, seg=16)
    look = Vector((-0.42, 0.25, 1)).normalized() if k == 0 else Vector((0, 0, 1))
    D.ball('eye', Matrix.Translation(G(*(e + Vector((0, 0, -0.009)) + look * 0.0142))), 0.0068, (1, 1, 0.6), 12)
    # lashes along the upper lid
    for j in range(4):
        x = (j - 1.5) * 0.007
        p, n = surf(TREES['head'], tuple(e + Vector((x, 0.03, 0.05))), (0, -0.45, -1))
        put_box('brow', p, n, 0.0015, 0.0065, 0.0016, G(-x * 3, 1, 0), 0.0, 0.0008)
# three teeth along the top of the open mouth (the mouth is cut later)
for k in (-1, 0, 1):
    D.box('tooth', Matrix.Translation(G(*(MOUTH + Vector((k * 0.0045, 0.0048, -0.002))))), 0.0038, 0.004, 0.006)
# the neck, broken off once and glued back on: a rough bead of old glue with drips
NECK_Y = AT['neck'].y + 0.006
for k in range(14):
    a = k / 14 * math.tau
    j = math.sin(k * 12.9898) * 0.5
    D.ball('glue', Matrix.Translation(G(math.cos(a) * 0.03, NECK_Y + j * 0.003, math.sin(a) * 0.03)), 0.0045 + abs(j) * 0.002, (1, 1, 0.8), 8)
for a in (0.4, 2.2, 4.1):
    D.ball('glue', Matrix.Translation(G(math.cos(a) * 0.031, NECK_Y - 0.008, math.sin(a) * 0.031)), 0.0032, (0.8, 0.8, 2.2), 8)
# a child's sailor cap, pushed back and crooked: a band fitted round his head (sunk into it a little, so
# it sits on it), a wide flat crown on top with a red pompom, and two ribbon tails lying down the back
# of his head from the band
CAP_Q = Quaternion((1, 0, 0), -0.3) @ Quaternion((0, 0, 1), 0.24)
CAP_UP = CAP_Q @ Vector((0, 1, 0))
CAP_C = H0 + Vector((0, 0.01, -0.004))  # the cranium's middle
cap_rot = G(*CAP_UP).to_track_quat('Z', 'Y').to_matrix().to_4x4()  # (Parts.cyl stands on Blender z)
cap_m = lambda off: Matrix.Translation(G(*(CAP_C + CAP_UP * off))) @ cap_rot
D.cyl('romper', cap_m(0.066), 0.066, 0.06, 0.024, 28)              # the band (navy), its foot inside the head
D.ball('collar', cap_m(0.082), 1, (0.086, 0.086, 0.013), 24)       # the crown: wide and flat
D.ball('lip', cap_m(0.097), 0.011, (1, 1, 0.8), 10, 0.15)          # the pompom
back = -(CAP_Q @ Vector((0, 0, 1)))
for s in (-1, 1):
    pts = []
    for k in range(3):  # down the back of his head, on its surface
        q = CAP_C + CAP_UP * (0.058 - k * 0.03) + back * 0.4 + (CAP_Q @ Vector((s * 0.014 + s * k * 0.004, 0, 0)))
        p, n = surf(TREES['head'], tuple(q), tuple(-back))
        pts.append((p, n))
    for (p, n), (p2, n2) in zip(pts, pts[1:]):
        seg = p2 - p
        D.box('romper', frame((p + p2) / 2 + (n + n2) * 0.0008, (n + n2).normalized(), seg), seg.length + 0.004, 0.011, 0.0028)
# the collar: a broad sailor collar round his shoulders, the square flap down his back with two
# stripes, and a knot at his throat with its tails
D.cyl('collar', Matrix.Translation(G(0, 0.226, 0)), 0.098, 0.094, 0.018, 28)
p, n = surf(TREES['torso'], (0, 0.19, -0.3), (0, 0, 1))
put_box('collar', p, n, 0.15, 0.075, 0.008, G(1, 0, 0), 0.0, 0.002)
for y in (-0.012, 0.0):
    put_box('romper', p + G(0, y, 0) + n * 0.004, n, 0.13, 0.004, 0.006, G(1, 0, 0), 0.0, 0.0)
p, n = surf(TREES['torso'], (0, 0.205, 0.3), (0, 0, -1))
D.ball('romper', Matrix.Translation(p + n * 0.004), 0.015, (1.2, 0.7, 0.9), 10)
for s in (-1, 1):
    q, m = surf(TREES['torso'], (s * 0.012, 0.175, 0.3), (0, 0, -1))
    put_box('romper', q, m, 0.012, 0.05, 0.005, G(s * 0.35, 1, 0), 0.0, 0.0)
# stains on the porcelain hands, chipped fingertips, and one finger snapped off; cuffs at the sleeves
for i, s in enumerate((-1, 1)):
    d, pm = FORE_DIR[i], PALM[i]
    wrist = AT['hd%d' % i]
    side = d.cross(pm)  # across the hand
    for f in range(4):
        base = wrist + d * 0.05 + side * ((f - 1.5) * 0.013)  # (apart: grazing fingers make bad polygons)
        tip_dir = (d + side * ((f - 1.5) * 0.12) + pm * 0.04).normalized()  # (nearly straight: a hand laid flat lies on its palm)
        if s < 0 and f == 2:  # the snapped finger: a stub with a dark break
            D.tube('porcelain', [G(*(base - d * 0.006)), G(*(base + tip_dir * 0.014))], 0.0055, 6)
            D.ball('chip', Matrix.Translation(G(*(base + tip_dir * 0.016))), 0.0046, (1, 1, 0.6), 8)
            continue
        ln = 0.058 + (0.012 if f in (1, 2) else 0)
        pts = [base - d * 0.006, base + tip_dir * ln + pm * 0.002]  # one straight piece (two nearly in line overlap almost exactly: bad booleans)
        D.tube('porcelain', [G(*q) for q in pts], 0.0052, 6)
        if (f + (1 if s > 0 else 0)) % 2 == 0:
            D.ball('chip', Matrix.Translation(G(*pts[-1])), 0.0042, (1, 1, 0.7), 8)
# shoes
for i, s in enumerate((-1, 1)):
    kn = AT['kn%d' % i]
    D.ball('shoe', Matrix.Translation(G(*(kn + Vector((0, -0.186, 0.014))))), 0.035, (1, 1.4, 0.78), 16)
# the wind-up key in his back: a brass shaft and a bow, on its own bone (it turns)
KEY = AT['key']
D.cyl('brass', Matrix.Translation(G(*(KEY + Vector((0, 0, -0.009))))) @ Matrix.Rotation(-math.pi / 2, 4, 'X'), 0.0055, 0.0055, 0.066, 10)  # along -z (out of his back)
for s in (-1, 1):
    D.ball('brass', Matrix.Translation(G(*(KEY + Vector((s * 0.017, 0, -0.032))))), 0.016, (1, 0.25, 0.6), 12)
D.ball('brass', Matrix.Translation(G(*(KEY + Vector((0, 0, -0.032))))), 0.007, (1, 0.6, 1), 10)

# ---- the things inside him (what Diane found in the Hushaby): something like an ear, a wet lump with a
# curl of flesh round a dark hollow, rooted in the hole. One in the torn stomach, a small one in the
# chipped cheek. Each grows on its own bone, facing +z at rest, so it can turn toward you.
BELLY_P, BELLY_N = surf(TREES['torso'], (0.012, 0.097, 0.3), (0, 0, -1))
CHEEK_DIR = Vector((0.64, -0.44, 0.63)).normalized()
CHEEK_P, CHEEK_N = surf(TREES['head'], tuple(H0 + CHEEK_DIR * 0.3), tuple(-CHEEK_DIR))
EARS = {'earBelly': (ungame(BELLY_P) - ungame(BELLY_N) * 0.012, 0.016), 'earCheek': (ungame(CHEEK_P) - ungame(CHEEK_N) * 0.0085, 0.0065)}
AT['earBelly'], AT['earCheek'] = EARS['earBelly'][0], EARS['earCheek'][0]
BONES += [('earBelly', 'torso', None), ('earCheek', 'head', None)]
EARP = Parts('Ears', None)  # fused after the holes are cut


def ear(c, size):
    EARP.ball('wet', Matrix.Translation(G(*c)), size, (1, 1, 0.75), 12, 0.25)
    curl = []
    for k in range(9):
        a = -0.4 + k * 0.55
        r = size * (0.95 - k * 0.06)
        curl.append(G(*(c + Vector((math.cos(a) * r, math.sin(a) * r * 1.2, size * 0.5)))))
    EARP.tube('wet', curl, size * 0.2, 6)
    EARP.ball('mouthIn', Matrix.Translation(G(*(c + Vector((size * 0.05, size * 0.1, size * 0.62))))), size * 0.32, (1, 1.3, 0.5), 8)


for c, size in EARS.values():
    ear(c, size)

# ---------------------------------------------------------------- fuse
for key in SKINS:
    if key != 'torso':
        scene.collection.objects.unlink(SKINS[key])
        L.FUSE.objects.link(SKINS[key])
doll = torso
boolean(doll, 'UNION', coll=L.FUSE)

# cuts: the open mouth, the chipped cheek, the torn stomach (and the split seam in the cloth below it)
mouth_cut = cutter('Mouth', lambda c: c.ball('mouthIn', Matrix.Translation(G(*(MOUTH + Vector((0, -0.001, 0.004))))), 1, (0.0105, 0.012, 0.0055), 14))
cheek_cut = cutter('Cheek', lambda c: c.ball('hole', Matrix.Translation(CHEEK_P), 0.0155, (1, 0.85, 0.7), 14, 0.45))  # ragged
belly_cut = cutter('Belly', lambda c: c.ball('cloth', frame(BELLY_P, BELLY_N), 1, (0.027, 0.035, 0.02), 14, 0.15))
seam_cut = cutter('Seam', lambda c: c.ball('mouthIn', frame(BELLY_P - BELLY_N * 0.016, BELLY_N), 1, (0.006, 0.024, 0.012), 10))
for cut in (mouth_cut, cheek_cut, belly_cut, seam_cut):
    scene.collection.objects.unlink(cut)
    boolean(doll, 'DIFFERENCE', operand=cut)

# into the holes: the ears, the jagged porcelain rim of the chip, the torn romper flaps, the stuffing
# and the stitches across the split
IN = bpy.data.collections.new('Inside')
scene.collection.children.link(IN)
for o in EARP.objs:
    IN.objects.link(o)
    scene.collection.objects.unlink(o)
T = Parts('In', IN)
cn, bn = Vector(CHEEK_N), Vector(BELLY_N)
# (the chip's jagged rim is the ragged cut itself: separate rim pieces left pinched polygons there)
fb = frame(BELLY_P, bn)
for k in range(7):  # torn flaps of the romper, peeled back round the hole (just outside its edge, so
    # they never cross the cut wall at a grazing angle: that makes broken polygons)
    a = k / 7 * math.tau + math.sin(k * 3.3) * 0.3
    q = fb @ Vector((math.cos(a) * 0.034, math.sin(a) * 0.043, 0.0))
    hit = TREES['torso'].ray_cast(q + bn * 0.03, -bn)  # onto the body's curved surface
    q, qn = (hit[0], hit[1]) if hit[0] is not None else (q, bn)
    m = frame(q - qn * 0.0005, qn, None, a + math.pi / 2) @ Matrix.Rotation(0.3, 4, 'X')
    T.box('romper', m, 0.018, 0.011, 0.0035)
for k, a in enumerate((0.2, -0.6, 2.9, 3.7, 5.6)):  # stuffing pushed out at the sides of the hole
    # (off the split seam down its middle: grazing its end, a lump left a pinched polygon)
    q = fb @ Vector((math.cos(a) * 0.02, math.sin(a) * 0.027, -0.006))
    T.ball('stuffing', Matrix.Translation(q), 0.008 + (k % 3) * 0.003, seg=8, bumpy=0.2)
for k in range(3):  # stitches across the split, in its middle (where it narrows to its ends they would
    # graze its walls); the middle one torn
    if k == 1:
        continue
    y = -0.01 + k * 0.01
    a, b = fb @ Vector((-0.009, y, -0.014)), fb @ Vector((0.009, y + 0.002, -0.014))
    T.tube('thread', [a, b], 0.0013, 5)
boolean(doll, 'UNION', coll=IN)

# ---------------------------------------------------------------- cleanup
bm = bmesh.new()
bm.from_mesh(doll.data)
if DEBUG:
    print('  before cleanup: %d non-manifold edges, %d faces with more than 3 sides' % (sum(1 for e in bm.edges if not e.is_manifold), sum(1 for f in bm.faces if len(f.verts) > 3)))
bmesh.ops.delete(bm, geom=[e for e in bm.edges if not e.link_faces], context='EDGES')
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_edges], context='VERTS')
bmesh.ops.triangulate(bm, faces=bm.faces, quad_method='BEAUTY', ngon_method='BEAUTY')
fixed = L.fix_four_face_edges(bm)
if DEBUG:
    print('  repaired %d four-face edges' % fixed)
if DEBUG:
    for e in bm.edges:
        if len(e.link_faces) > 2:
            print('  EDGE', [tuple(round(x, 4) for x in ungame(v.co)) for v in e.verts], 'faces', len(e.link_faces), 'len', round(e.calc_length(), 6))
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(doll.data)
bm.free()
for f in doll.data.polygons:
    f.use_smooth = True
for ob in list(bpy.data.objects):
    if ob is not doll:
        bpy.data.objects.remove(ob)
doll.name = doll.data.name = 'Thimble'

# ---------------------------------------------------------------- skin weights
SEG = {
    'torso': (Vector((0, 0.04, 0)), Vector((0, 0.21, 0))),
    'head': (AT['neck'] + Vector((0, 0.012, 0)), H0 + Vector((0, 0.04, 0))),
    'key': (KEY, KEY + Vector((0, 0, -0.04))),
}
for i in range(2):
    sh, el = AT['sh%d' % i], AT['el%d' % i]
    SEG['sh%d' % i] = (sh, el)
    SEG['el%d' % i] = (el, AT['hd%d' % i])
    SEG['hd%d' % i] = (AT['hd%d' % i], AT['hd%d' % i] + FORE_DIR[i] * 0.09)
    SEG['hp%d' % i] = (AT['hp%d' % i], AT['kn%d' % i])
    SEG['kn%d' % i] = (AT['kn%d' % i], AT['kn%d' % i] + Vector((0, -0.2, 0.01)))
ALLOWED = {'torso': ['torso', 'hp0', 'hp1', 'sh0', 'sh1'], 'head': ['head', 'torso'], 'arm0': ['sh0', 'el0', 'hd0', 'torso'], 'arm1': ['sh1', 'el1', 'hd1', 'torso'],
           'leg0': ['hp0', 'kn0', 'torso'], 'leg1': ['hp1', 'kn1', 'torso']}
for n, _, _ in BONES:
    doll.vertex_groups.new(name=n)


def weights_of(p, best):
    # parts on their own bones: the key, the ears (rooted: their base stays with the flesh round it)
    if (p - KEY).length < 0.04 and p.z < KEY.z + 0.006:
        return [('key', 1.0)]
    for name, (c, size) in EARS.items():
        dl = (p - c).length
        if dl < size * 1.9:
            parent = 'torso' if name == 'earBelly' else 'head'
            w = max(0.0, min(1.0, 1.6 - dl / (size * 1.2)))
            return [(name, w), (parent, 1 - w)]
    if best == 'head' and p.y < AT['neck'].y and math.hypot(p.x, p.z) > 0.04:
        best = 'torso'  # the collar round the neck stays with the body
    if best == 'torso':  # the body follows a hip or a shoulder only right round the joint (so the
        # skin where the arm or leg is fused on stretches smoothly instead of tearing into streaks)
        ws = [('torso', 1 / (seg_dist(p, *SEG['torso']) + 0.01) ** 6)]
        for i in range(2):
            hd = (p - AT['hp%d' % i]).length
            ws.append(('hp%d' % i, 1 / (hd + 0.015) ** 6 if p.y < 0.05 else 0.0))
            sd = (p - AT['sh%d' % i]).length
            ws.append(('sh%d' % i, 1 / (sd + 0.012) ** 6 if sd < 0.06 else 0.0))
        return ws
    return [(b, 1 / (seg_dist(p, *SEG[b]) + 0.01) ** 6) for b in ALLOWED[best]]


for v in doll.data.vertices:
    best, bd = 'torso', 1e9
    for key, t in TREES.items():
        hit = t.find_nearest(v.co)
        if hit[0] is not None and hit[3] < bd:
            best, bd = key, hit[3]
    p = ungame(v.co)
    ws = sorted(weights_of(p, best), key=lambda t: -t[1])[:4]
    tot = sum(w for _, w in ws) or 1
    for b, w in ws:
        if w / tot > 0.02:
            doll.vertex_groups[b].add([v.index], w / tot, 'REPLACE')
for v in doll.data.vertices:
    gs = [g for g in v.groups if g.weight > 0]
    tot = sum(g.weight for g in gs)
    for g in gs:
        g.weight /= tot

errors, comps = check(doll, 1)
for i, gap in enumerate(ARM_GAPS):
    if gap < 0.004:
        errors.append('arm%d comes within %.1f mm of the body below the shoulder (fused there)' % (i, gap * 1000))
if tri_count(doll) > TRI_BUDGET * 1.15:
    errors.append('%d triangles, over the %d budget' % (tri_count(doll), TRI_BUDGET))
print('Thimble: %d vertices, %d triangles, %d materials, pieces %s' % (len(doll.data.vertices), tri_count(doll), len(doll.data.materials), comps))
if errors:
    print('CHECKS FAILED:\n  ' + '\n  '.join(errors))
    if not os.environ.get('HUSH_FORCE'):
        sys.exit(1)
else:
    print('checks passed: one connected doll, manifold, no loose geometry, no self-intersections, normals out, weights <= 4 and normalised')

# ---------------------------------------------------------------- UVs (for the crazed glaze), armature, export
bpy.context.view_layer.objects.active = doll
doll.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.01)
bpy.ops.object.mode_set(mode='OBJECT')

arm_data = bpy.data.armatures.new('ThimbleRig')
rig = L.link(bpy.data.objects.new('ThimbleRig', arm_data))
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
eb = {}
for n, p, _ in BONES:
    b = arm_data.edit_bones.new(n)
    b.head = G(*AT[n])
    b.tail = b.head + Vector((0, 0, 0.02))  # straight up, no roll: identity rest rotation in glTF
    b.roll = 0
    if p:
        b.parent = eb[p]
    eb[n] = b
bpy.ops.object.mode_set(mode='OBJECT')
doll.parent = rig
mod = doll.modifiers.new('rig', 'ARMATURE')
mod.object = rig
mod.use_deform_preserve_volume = True

# ---------------------------------------------------------------- animation clips (anims/thimble.json)
REST = {n: (AT[n] - AT[p]) if p else Vector(AT[n]) for n, p, _ in BONES}
clip_errors = L.add_clips(rig, REST, os.path.join(HERE, 'anims', 'thimble.json'))
if clip_errors:
    print('CLIPS FAILED:\n  ' + '\n  '.join(clip_errors))
    sys.exit(1)
print('clips:', ', '.join(a.name for a in bpy.data.actions))
# the .blend, to edit the clips in Blender (then: python tools/blender/anim_io.py export thimble)
os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'out', 'thimble.blend'))

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT, export_format='GLB', export_skins=True, export_animations=True, export_animation_mode='ACTIONS', export_force_sampling=True,
    export_optimize_animation_size=False, export_morph=False,
    export_apply=False, export_yup=True, export_texcoords=True, export_normals=True, export_materials='EXPORT',
)
print('wrote', os.path.abspath(OUT), os.path.getsize(OUT), 'bytes')
