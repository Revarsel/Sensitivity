"""Builds the house's shell in Blender from src/world/layout.json -> public/models/house.glb.

    <venv>/bin/python tools/blender/house.py         (about 20 s; HOUSE_DEBUG=1 prints where checks fail,
                                                      HOUSE_FORCE=1 exports a failing build to look at)

The shell is the structure: room floors and ceilings, the walls with their door, arch and window
openings, baseboards, crowns, door casings and jambs, window frames and sashes, the porch and the
ground. Every piece is the same box House.js builds from the same layout (the maths here mirrors
House.wallX/wallZ/room/windowAt and props.windowFrame's sash), and all of them are fused by one Manifold
union into a single closed solid: no hidden faces inside walls, no coplanar overlaps. Each face keeps the
material of the box it came from (named as in src/world/Materials.js; the game swaps in its own reveal
materials by name), and the room skins (a wall face re-papered for one room) become that face's material.
Glass, curtains, doors and furniture are not part of the shell (the game builds them).

UVs: world-space box projection, 1 UV unit = 1 m on every face (one texel density everywhere), each face
projected along the axis its normal points along, oriented to read upright and unmirrored from the room.

Hard checks (the build exits 1 on any): 0 non-manifold edges, no loose geometry, every face axis-aligned,
every face pointing out of the solid (a ray from it leaves the solid: into a room or outdoors), positive
volume, UVs on every face at 1 unit per metre, no two coplanar faces overlapping, every wall collider
House.js makes covered by a wall face on both sides (within 3 mm), and every wall-material face lying on
a collider's side. Saves out/house.blend (generated: never edit it by hand).
"""
import json
import math
import os
import re
import sys

import bpy  # (before bmesh and mathutils: they come from Blender's module)
import bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)
import blendlib as bl  # noqa: E402

DEBUG = os.environ.get('HOUSE_DEBUG')
L = json.load(open(os.path.join(ROOT, 'src', 'world', 'layout.json'), encoding='utf-8'))
CEIL, T = L['ceiling'], L['wallThickness']
WALL_MATS = {'siding', 'wallTile'} | {w['a'] for w in L['walls']} | {w['b'] for w in L['walls']}
TOL = 0.003  # walls against colliders
E = 0.001    # trim and sashes sink this far into the wall they sit on, rather than just touching it: the
             # union resolves overlaps reliably, but left one exactly-touching jamb end as a double face


def colors():
    """the game's material colours (for the .blend's viewport only)"""
    src = open(os.path.join(ROOT, 'src', 'world', 'Materials.js')).read()
    out = {}
    for name, hexc in re.findall(r'(\w+): revealMaterial\(\{ color: 0x([0-9a-fA-F]{6})', src):
        c = int(hexc, 16)
        out[name] = tuple(((c >> s) & 255) / 255 for s in (16, 8, 0))
    return out


# ------------------------------------------------------------------ the boxes (game coordinates)
boxes = []      # (material, (x0, y0, z0), (x1, y1, z1))
colliders = []  # the wall colliders House.js makes (minX, maxX, minZ, maxZ)
skins = []      # (axis, plane, normal sign, along0, along1, material, holes)
wall_planes = []  # (across axis, plane, along axis, along0, along1): where wall faces may lie


def box(mat, x0, y0, z0, x1, y1, z1):
    lo = (min(x0, x1), min(y0, y1), min(z0, z1))
    hi = (max(x0, x1), max(y0, y1), max(z0, z1))
    if min(h - l for l, h in zip(lo, hi)) < 1e-4:
        return
    boxes.append((mat, lo, hi))


def wall(w):
    """House.wallX / wallZ: u runs along the wall, v across it (v = the wall's z for 'x', x for 'z')"""
    ax, at = w['axis'], w['at']
    noA, noB = w.get('noTrimA'), w.get('noTrimB')

    def B(mat, u0, y0, v0, u1, y1, v1):
        if ax == 'x':
            box(mat, u0, y0, v0, u1, y1, v1)
        else:
            box(mat, v0, y0, u0, v1, y1, u1)

    ext0, ext1 = w['from'] - T / 2 + 0.005, w['to'] + T / 2 - 0.005
    i, u = (2, 0) if ax == 'x' else (0, 2)  # the wall's across and along game axes
    for pl in (at - T / 2, at + T / 2):
        wall_planes.append((i, pl, u, ext0, ext1))
    for e in [ext0, ext1] + [o[k] for o in w['openings'] for k in ('a', 'b')]:  # ends and reveals
        wall_planes.append((u, e, i, at - T / 2, at + T / 2))
    segs, cur = [], ext0
    for o in sorted(w['openings'], key=lambda o: o['a']):
        segs += [(cur, o['a'], None), (o['a'], o['b'], o)]
        cur = o['b']
    segs.append((cur, ext1, None))
    v = at
    for a, c, o in segs:
        if c - a < 1e-3:
            continue
        if not o:
            parts = [(0, CEIL)]
        elif o['kind'] == 'window':
            parts = [(0, o['sill']), (o['top'], CEIL)]
        else:
            parts = [(o.get('top', 2.1), CEIL)]
        for y0, y1 in parts:
            B(w['a'], a, y0, v - T / 2, c, y1, v)
            B(w['b'], a, y0, v, c, y1, v + T / 2)
        if not o or o['kind'] == 'window':
            colliders.append((a, c, v - T / 2, v + T / 2) if ax == 'x' else (v - T / 2, v + T / 2, a, c))
            if not noA:
                B('trim', a, 0, v - T / 2 - 0.018, c, 0.13, v - T / 2 + E)
                B('trim', a, CEIL - 0.1, v - T / 2 - 0.04, c, CEIL, v - T / 2 + E)
            if not noB:
                B('trim', a, 0, v + T / 2 - E, c, 0.13, v + T / 2 + 0.018)
                B('trim', a, CEIL - 0.1, v + T / 2 - E, c, CEIL, v + T / 2 + 0.04)
        else:
            if not noA:
                B('trim', a, CEIL - 0.1, v - T / 2 - 0.04, c, CEIL, v - T / 2 + E)
            if not noB:
                B('trim', a, CEIL - 0.1, v + T / 2 - E, c, CEIL, v + T / 2 + 0.04)
            top = o.get('top', 2.1)
            for s in (-1, 1):  # casing on both faces
                if (s < 0 and noA) or (s > 0 and noB):
                    continue
                vv = v + s * (T / 2)
                v0, v1 = min(vv - s * E, vv + s * 0.025), max(vv - s * E, vv + s * 0.025)
                B('trim', a - 0.07, 0, v0, a, top + 0.07, v1)
                B('trim', c, 0, v0, c + 0.07, top + 0.07, v1)
                B('trim', a - 0.07, top, v0, c + 0.07, top + 0.08, v1)
            B('trim', a - E, 0, v - T / 2, a + 0.03, top, v + T / 2)  # jambs
            B('trim', c - 0.03, 0, v - T / 2, c + E, top, v + T / 2)
            B('trim', a, top - 0.03, v - T / 2, c, top + E, v + T / 2)


def window(wd):
    """House.windowAt + props.windowFrame's frame part (trim and sash; the glass and curtains stay in the game)"""
    x, z, w, h, sill, face = wd['x'], wd['z'], wd['w'], wd['h'], wd['sill'], wd['face']
    cs = {'s': (1, 0), 'n': (-1, 0), 'e': (0, 1), 'w': (0, -1)}[face]  # (cos, sin) of the quarter turn
    off = {'s': (0, T / 2), 'n': (0, -T / 2), 'e': (T / 2, 0), 'w': (-T / 2, 0)}[face]
    ox, oy, oz = x + off[0], sill + h / 2, z + off[1]
    t, depth = 0.06, T + 0.02

    def B(mat, x0, y0, z0, x1, y1, z1):
        c, s = cs
        pts = [(c * px + s * pz + ox, py + oy, -s * px + c * pz + oz) for px in (x0, x1) for py in (y0, y1) for pz in (z0, z1)]
        box(mat, *[min(p[i] for p in pts) for i in range(3)], *[max(p[i] for p in pts) for i in range(3)])

    B('trim', -w / 2 - 0.08, -h / 2 - 0.04, -E, w / 2 + 0.08, -h / 2, 0.12)  # sill
    B('trim', -w / 2 - 0.08, -h / 2 - 0.12, -E, w / 2 + 0.08, -h / 2 - 0.04, 0.03)
    B('trim', -w / 2 - 0.08, h / 2, -E, w / 2 + 0.08, h / 2 + 0.08, 0.03)
    B('trim', -w / 2 - 0.08, -h / 2, -E, -w / 2, h / 2, 0.03)
    B('trim', w / 2, -h / 2, -E, w / 2 + 0.08, h / 2, 0.03)
    B('paintedWood', -w / 2 - E, -h / 2 - E, -depth / 2 - 0.02, w / 2 + E, -h / 2 + t, -depth / 2 + 0.04)  # sash
    B('paintedWood', -w / 2 - E, h / 2 - t, -depth / 2 - 0.02, w / 2 + E, h / 2 + E, -depth / 2 + 0.04)
    B('paintedWood', -w / 2 - E, -h / 2, -depth / 2 - 0.02, -w / 2 + t, h / 2, -depth / 2 + 0.04)
    B('paintedWood', w / 2 - t, -h / 2, -depth / 2 - 0.02, w / 2 + E, h / 2, -depth / 2 + 0.04)
    B('paintedWood', -w / 2, -0.025, -depth / 2 - 0.02, w / 2, 0.025, -depth / 2 + 0.04)
    B('paintedWood', -0.015, -h / 2, -depth / 2 - 0.01, 0.015, h / 2, -depth / 2 + 0.03)


def layout():
    for r in L['rooms']:
        box(r['floor'], r['x0'], -0.05, r['z0'], r['x1'], 0, r['z1'])
        box('plaster', r['x0'], CEIL, r['z0'], r['x1'], CEIL + 0.05, r['z1'])
    for w in L['walls']:
        wall(w)
    for k in L['skins']:
        skins.append((k['axis'], k['at'] + k['side'] * T / 2, k['side'], k['from'], k['to'], k['mat'], k['holes']))
    for wd in L['windows']:
        window(wd)
    for e in L['exterior']:
        box(e['mat'], *e['box'])


# ------------------------------------------------------------------ Blender
def make_solid():
    objs = []
    for i, (mat, lo, hi) in enumerate(boxes):
        bm = bmesh.new()
        for v in bmesh.ops.create_cube(bm, size=1)['verts']:
            g = Vector((lo[0] + (v.co.x + 0.5) * (hi[0] - lo[0]),
                        lo[1] + (v.co.y + 0.5) * (hi[1] - lo[1]),
                        lo[2] + (v.co.z + 0.5) * (hi[2] - lo[2])))
            v.co = bl.G(*g)
        me = bpy.data.meshes.new('box%d' % i)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(bl.material(mat))
        objs.append(bl.link(bpy.data.objects.new('box%d' % i, me)))
    shell = bl.solid_union(objs)
    shell.name = shell.data.name = 'Shell'
    for o in list(bpy.data.objects):
        if o is not shell:
            bpy.data.objects.remove(o)
    return shell


def axis_of(n):
    """the game axis a face's game-space normal points along (0 x, 1 y, 2 z), or None if it's not axis-aligned"""
    a = max(range(3), key=lambda i: abs(n[i]))
    return a if abs(n[a]) > 0.9999 else None


def gnormal(f):
    return bl.ungame(f.normal)


def skin_faces(bm, mats):
    """the room skins: faces on a skin's plane, facing its way, within its span, take its material"""
    slot = {m.name: i for i, m in enumerate(mats)}
    n = 0
    for f in bm.faces:
        gn, c = gnormal(f), bl.ungame(f.calc_center_median())
        for ax, plane, side, a0, a1, mat, holes in skins:
            i = 2 if ax == 'x' else 0  # the wall's across axis
            u = 0 if ax == 'x' else 2  # along
            in_hole = any(h[0] <= c[u] <= h[1] and h[2] <= c[1] <= h[3] for h in holes)  # (door jambs lie flush there)
            if abs(gn[i] - side) < 1e-4 and abs(c[i] - plane) < 1e-4 and a0 <= c[u] <= a1 and not in_hole and 0.13 - 1e-4 <= c[1] <= CEIL - 0.1 + 1e-4:
                f.material_index = slot[mat]
                n += 1
                for v in f.verts:  # the face must lie inside the skin's span
                    gv = bl.ungame(v.co)
                    assert a0 - T / 2 - 1e-4 <= gv[u] <= a1 + T / 2 + 1e-4, ('skin face outside its span', mat, gv)
    return n


def uv_box(bm):
    """world-space box projection, 1 UV unit = 1 m: u to the right and v up as seen from in front of the face"""
    uv = bm.loops.layers.uv.verify()
    for f in bm.faces:
        gn = gnormal(f)
        a = axis_of(gn)
        for lp in f.loops:
            x, y, z = bl.ungame(lp.vert.co)
            if a == 1:   # floors (+y): x right, north (-z) up; ceilings (-y): x right, south up
                lp[uv].uv = (x, -z) if gn.y > 0 else (x, z)
            elif a == 0:  # facing +x: right is -z; facing -x: right is +z
                lp[uv].uv = (-z if gn.x > 0 else z, y)
            else:         # facing +z: right is +x; facing -z: right is -x
                lp[uv].uv = (x if gn.z > 0 else -x, y)


# ------------------------------------------------------------------ checks
def poly2(f, a):
    """a face's outline in its plane's 2D coordinates"""
    keep = [i for i in range(3) if i != a]
    return [tuple(bl.ungame(v.co)[i] for i in keep) for v in f.verts]


def tri_contains(t, p, eps=1e-6):
    (ax, ay), (bx, by), (cx, cy) = t
    d1 = (p[0] - bx) * (ay - by) - (ax - bx) * (p[1] - by)
    d2 = (p[0] - cx) * (by - cy) - (bx - cx) * (p[1] - cy)
    d3 = (p[0] - ax) * (cy - ay) - (cx - ax) * (p[1] - ay)
    area = abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay))
    e = eps * max(area, 1e-9) ** 0.5
    return (d1 > e and d2 > e and d3 > e) or (d1 < -e and d2 < -e and d3 < -e)


def check(shell):
    errors, info = [], {}
    me = shell.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    nm = [e for e in bm.edges if not e.is_manifold]
    if nm:
        errors.append('%d non-manifold edges%s' % (len(nm), (' at ' + str([tuple(round(x, 3) for x in bl.ungame((e.verts[0].co + e.verts[1].co) / 2)) for e in nm[:6]])) if DEBUG else ''))
    lv = [v for v in bm.verts if not v.link_edges]
    le = [e for e in bm.edges if not e.link_faces]
    if lv or le:
        errors.append('%d loose vertices, %d loose edges' % (len(lv), len(le)))
    vol = bm.calc_volume(signed=True)
    info['volume'] = round(vol, 3)
    if vol <= 0:
        errors.append('volume %.3f: normals point inward' % vol)
    # axis-aligned faces, pointing out of the solid (tested on triangles: a triangle's centre lies on it)
    bvh = BVHTree.FromBMesh(bm)
    tb = bm.copy()
    bmesh.ops.triangulate(tb, faces=tb.faces)
    bad_axis, inward = [], []
    for f in tb.faces:
        gn = gnormal(f)
        if axis_of(gn) is None:
            bad_axis.append(f.index)
            continue
        if f.calc_area() < 1e-7:
            continue
        # from just off the face along its normal, count crossings out to infinity: odd = inside the solid
        p, d, hits = f.calc_center_median() + f.normal * 1e-4, f.normal.copy(), 0
        for _ in range(64):
            loc, _n, _i, _dist = bvh.ray_cast(p, d)
            if loc is None:
                break
            hits += 1
            p = loc + d * 1e-4
        if hits % 2:
            inward.append((tuple(round(x, 3) for x in bl.ungame(f.calc_center_median())), tuple(round(x, 2) for x in gn)))
    if bad_axis:
        errors.append('%d faces not axis-aligned' % len(bad_axis))
    if inward:
        errors.append('%d faces point into the solid%s' % (len(inward), (': ' + str(inward[:6])) if DEBUG else ''))
    # UVs: present, 1 unit per metre on every face
    uvl = bm.loops.layers.uv.active
    if not uvl:
        errors.append('no UVs')
    else:
        off, wrong = [], 0
        for f in bm.faces:
            gn = gnormal(f)
            a = axis_of(gn)
            for lp in f.loops:  # each UV is exactly the face's world projection (1 unit = 1 m)
                x, y, z = bl.ungame(lp.vert.co)
                want = (x, -z if gn.y > 0 else z) if a == 1 else ((-z if gn.x > 0 else z, y) if a == 0 else (x if gn.z > 0 else -x, y))
                if (lp[uvl].uv - Vector(want)).length > 1e-4:
                    wrong += 1
            a3 = f.calc_area()
            if a3 < 1e-4:  # (on slivers float rounding dominates the area ratio)
                continue
            pts = [lp[uvl].uv for lp in f.loops]
            a2 = abs(sum(pts[i].x * pts[i - 1].y - pts[i - 1].x * pts[i].y for i in range(len(pts)))) / 2
            if abs(a2 / a3 - 1) > 1e-3:
                off.append((round(a2 / a3, 3), round(a3, 6), tuple(round(x, 3) for x in bl.ungame(f.calc_center_median()))) if DEBUG else round(a2 / a3, 3))
        info['uv scale'] = '1 unit/m on all faces' if not off else '%d faces off (%s)' % (len(off), off[:5])
        if off:
            errors.append('%d faces with UVs not at 1 unit per metre: %s' % (len(off), off[:5]))
        if wrong:
            errors.append('%d UVs are not their world projection' % wrong)
    # no two coplanar faces overlapping (either way round): bucket the triangles by plane, test sample points
    planes = {}
    for f in tb.faces:
        a = axis_of(gnormal(f))
        if a is None or f.calc_area() < 1e-8:
            continue
        key = (a, round(bl.ungame(f.verts[0].co)[a], 4))
        planes.setdefault(key, []).append(poly2(f, a))
    overlaps = []
    for key, tris in planes.items():
        for i, t in enumerate(tris):
            samples = [tuple(sum(w * t[k][j] for k, w in enumerate(ws)) for j in range(2))
                       for ws in ((1 / 3, 1 / 3, 1 / 3), (0.6, 0.2, 0.2), (0.2, 0.6, 0.2), (0.2, 0.2, 0.6))]
            for j, u in enumerate(tris):
                if j != i and any(tri_contains(u, s) for s in samples):
                    overlaps.append(key)
                    break
    if overlaps:
        errors.append('%d triangles overlap a coplanar face%s' % (len(overlaps), (' (planes %s)' % sorted(set(overlaps))[:6]) if DEBUG else ''))
    # every wall collider has a wall face on both its long sides, within TOL
    def ray(px, py, pz, dx, dz):
        loc, _n, _i, dist = bvh.ray_cast(bl.G(px, py, pz), bl.G(dx, 0, dz))
        return dist

    def inside_other(px, pz, me_c):
        return any(c is not me_c and c[0] - 0.06 <= px <= c[1] + 0.06 and c[2] - 0.06 <= pz <= c[3] + 0.06 for c in colliders)

    missed, n_rays = [], 0
    for c in colliders:
        x0, x1, z0, z1 = c
        along_x = (x1 - x0) > (z1 - z0)
        lo, hi = (x0, x1) if along_x else (z0, z1)
        if hi - lo < 0.5:
            continue
        for k in range(1, 8):
            u = lo + 0.2 + (hi - lo - 0.4) * (k - 1) / 6
            for y in (0.5, 2.45):
                for side in (-1, 1):
                    if along_x:
                        face = z0 if side < 0 else z1
                        px, pz, dx, dz = u, face + side * 0.3, 0, -side
                    else:
                        face = x0 if side < 0 else x1
                        px, pz, dx, dz = face + side * 0.3, u, -side, 0
                    if inside_other(px, pz, c) or not (-1 < px < 18 and -1 < pz < 15):
                        continue
                    n_rays += 1
                    d = ray(px, y, pz, dx, dz)
                    if d is None or abs(d - 0.3) > TOL:
                        missed.append((round(px, 2), y, round(pz, 2), None if d is None else round(d - 0.3, 4)))
    info['collider rays'] = n_rays
    if missed:
        errors.append('%d of %d rays at the wall colliders miss their face by > %g m%s' % (len(missed), n_rays, TOL, (': ' + str(missed[:8])) if DEBUG else ''))
    # and every wall-material vertical face lies on a wall's side, end or opening reveal (from the layout)
    mats = me.materials
    stray = []
    for f in tb.faces:
        if mats[f.material_index].name not in WALL_MATS or f.calc_area() < 1e-6:
            continue
        a = axis_of(gnormal(f))
        if a == 1 or a is None:
            continue
        c3 = bl.ungame(f.calc_center_median())
        if not any(a == i and abs(c3[i] - pl) <= TOL and u0 - TOL <= c3[u] <= u1 + TOL for i, pl, u, u0, u1 in wall_planes):
            stray.append(tuple(round(x, 3) for x in c3))
    if stray:
        errors.append('%d wall triangles off the layout wall planes%s' % (len(stray), (': ' + str(stray[:8])) if DEBUG else ''))
    tb.free()
    info['faces'] = len(bm.faces)
    info['triangles'] = sum(len(f.verts) - 2 for f in bm.faces)
    info['materials (draw calls)'] = len({f.material_index for f in bm.faces})
    bm.free()
    return errors, info


# ------------------------------------------------------------------ build
def main():
    bl.init(colors())
    layout()
    print('%d boxes, %d wall colliders, %d skins' % (len(boxes), len(colliders), len(skins)))
    shell = make_solid()
    me = shell.data
    for name in sorted({s[5] for s in skins}):  # skins' materials need slots too
        if name not in [m.name for m in me.materials]:
            me.materials.append(bl.material(name))
    bm = bmesh.new()
    bm.from_mesh(me)
    n_skin = skin_faces(bm, me.materials)
    # the union leaves triangles: merge each flat run of one material back into polygons
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(0.01), verts=bm.verts, edges=bm.edges, delimit={"MATERIAL"})
    for f in bm.faces:
        f.smooth = False
    uv_box(bm)
    bm.to_mesh(me)
    bm.free()
    # drop unused material slots
    used = {p.material_index for p in me.polygons}
    for i in reversed(range(len(me.materials))):
        if i not in used:
            me.materials.pop(index=i)
    print('%d skin faces re-papered' % n_skin)
    errors, info = check(shell)
    for k, v in info.items():
        print('  %s: %s' % (k, v))
    os.makedirs(os.path.join(HERE, 'out'), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'out', 'house.blend'))
    if errors:
        print('HARD CHECKS FAILED:\n  ' + '\n  '.join(errors))
        if not os.environ.get('HOUSE_FORCE'):
            sys.exit(1)
    else:
        print('hard checks: all pass')
    out = os.path.join(ROOT, 'public', 'models', 'house.glb')
    bpy.ops.object.select_all(action='DESELECT')
    shell.select_set(True)
    bpy.context.view_layer.objects.active = shell
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_selection=True, export_yup=True,
                              export_apply=True, export_normals=True, export_texcoords=True,
                              export_materials='EXPORT', export_animations=False)
    print('wrote %s (%.0f KB)' % (out, os.path.getsize(out) / 1024))


main()
