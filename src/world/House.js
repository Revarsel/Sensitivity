import * as THREE from 'three';
import { Builder, buildGroup } from './Builder.js';
import { Door } from './Door.js';
import * as P from './props.js';
import { SoundField } from '../render/SoundField.js';
import { dustMaterial } from '../render/RevealMaterial.js';
import LAYOUT from './layout.json';
import { loadHouseModel } from './HouseGltf.js';
import { placeItems, rotOf } from './furnish.js';

// The layout (rooms, walls and their openings, skins, windows, doors, porch) is data in layout.json,
// shared with the Blender build (tools/blender/house.py). The structure built from it (floors, ceilings,
// walls, trim, window frames, porch, ground: the shell) goes in its own Builder, `sb`, so it can be
// swapped for the Blender shell (house.glb) when that loads; furniture and the rest stay in `b`.
export const CEIL = LAYOUT.ceiling;
const T = LAYOUT.wallThickness;

// Surfaces for footsteps
export const SURF = { CARPET: 'carpet', WOOD: 'wood', TILE: 'tile', GLASS: 'glass', GRASS: 'grass', RUG: 'rug' };

export class House {
  constructor(M) {
    this.M = M;
    this.root = new THREE.Group();
    this.b = new Builder();
    this.sb = new Builder(); // the shell
    this.sb.colliders = this.b.colliders; // (one list, in build order)
    this.fb = new Builder(); // the furniture, rugs and decals (layout.json `furniture`)
    this.fb.colliders = this.b.colliders;
    this.field = new SoundField({ minX: -3, minZ: -3, sizeX: 23, sizeZ: 20, cell: 0.25 });
    this.doors = [];
    this.zones = [];
    this.creaky = [];
    this.squeaky = [];
    this.hideSpots = [];
    this.emitters = [];
    this.items = {};
    this.dynamic = [];
    this.rooms = [];
    this.build();
  }

  // ---------------------------------------------------------------- walls
  // Wall running along X at fixed z. matA faces -z side (north), matB faces +z (south)
  wallX(z, x0, x1, matA, matB, openings = [], opts = {}) {
    const b = this.sb, M = this.M;
    const ext0 = x0 - T / 2 + 0.005, ext1 = x1 + T / 2 - 0.005;
    const ops = [...openings].sort((a, c) => a.a - c.a);
    const segs = [];
    let cur = ext0;
    for (const o of ops) { segs.push([cur, o.a, null]); segs.push([o.a, o.b, o]); cur = o.b; }
    segs.push([cur, ext1, null]);
    for (const [a, c, o] of segs) {
      if (c - a < 1e-3) continue;
      const parts = [];
      if (!o) parts.push([0, CEIL]);
      else if (o.kind === 'window') { parts.push([0, o.sill]); parts.push([o.top, CEIL]); }
      else parts.push([o.top ?? 2.1, CEIL]);
      for (const [y0, y1] of parts) {
        b.box(matA, a, y0, z - T / 2, c, y1, z);
        b.box(matB, a, y0, z, c, y1, z + T / 2);
      }
      // grid
      if (!o || o.kind === 'window') {
        this.field.addWall(a, z - T / 2, c, z + T / 2);
        this.b.colliders.push({ minX: a, maxX: c, minZ: z - T / 2, maxZ: z + T / 2, maxY: CEIL, noNav: true, wall: true });
      }
      // baseboard + crown
      if (!o || o.kind === 'window') {
        if (!opts.noTrimA) {
          b.box(M.trim, a, 0, z - T / 2 - 0.018, c, 0.13, z - T / 2);
          b.box(M.trim, a, CEIL - 0.1, z - T / 2 - 0.04, c, CEIL, z - T / 2);
        }
        if (!opts.noTrimB) {
          b.box(M.trim, a, 0, z + T / 2, c, 0.13, z + T / 2 + 0.018);
          b.box(M.trim, a, CEIL - 0.1, z + T / 2, c, CEIL, z + T / 2 + 0.04);
        }
      }
      if (o && o.kind !== 'window') {
        if (!opts.noTrimA) b.box(M.trim, a, CEIL - 0.1, z - T / 2 - 0.04, c, CEIL, z - T / 2);
        if (!opts.noTrimB) b.box(M.trim, a, CEIL - 0.1, z + T / 2, c, CEIL, z + T / 2 + 0.04);
        // door casing both sides
        const top = o.top ?? 2.1;
        for (const s of [-1, 1]) {
          if (s < 0 && opts.noTrimA) continue;
          if (s > 0 && opts.noTrimB) continue;
          const zz = z + s * (T / 2);
          const z0 = Math.min(zz, zz + s * 0.025), z1 = Math.max(zz, zz + s * 0.025);
          b.box(M.trim, a - 0.07, 0, z0, a, top + 0.07, z1);
          b.box(M.trim, c, 0, z0, c + 0.07, top + 0.07, z1);
          b.box(M.trim, a - 0.07, top, z0, c + 0.07, top + 0.08, z1);
        }
        // jambs inside opening
        b.box(M.trim, a, 0, z - T / 2, a + 0.03, top, z + T / 2);
        b.box(M.trim, c - 0.03, 0, z - T / 2, c, top, z + T / 2);
        b.box(M.trim, a, top - 0.03, z - T / 2, c, top, z + T / 2);
      }
    }
  }

  // Wall running along Z at fixed x. matA faces -x (west), matB faces +x (east)
  wallZ(x, z0, z1, matA, matB, openings = [], opts = {}) {
    const b = this.sb, M = this.M;
    const ext0 = z0 - T / 2 + 0.005, ext1 = z1 + T / 2 - 0.005;
    const ops = [...openings].sort((a, c) => a.a - c.a);
    const segs = [];
    let cur = ext0;
    for (const o of ops) { segs.push([cur, o.a, null]); segs.push([o.a, o.b, o]); cur = o.b; }
    segs.push([cur, ext1, null]);
    for (const [a, c, o] of segs) {
      if (c - a < 1e-3) continue;
      const parts = [];
      if (!o) parts.push([0, CEIL]);
      else if (o.kind === 'window') { parts.push([0, o.sill]); parts.push([o.top, CEIL]); }
      else parts.push([o.top ?? 2.1, CEIL]);
      for (const [y0, y1] of parts) {
        b.box(matA, x - T / 2, y0, a, x, y1, c);
        b.box(matB, x, y0, a, x + T / 2, y1, c);
      }
      if (!o || o.kind === 'window') {
        this.field.addWall(x - T / 2, a, x + T / 2, c);
        this.b.colliders.push({ minX: x - T / 2, maxX: x + T / 2, minZ: a, maxZ: c, maxY: CEIL, noNav: true, wall: true });
      }
      if (!o || o.kind === 'window') {
        if (!opts.noTrimA) {
          b.box(M.trim, x - T / 2 - 0.018, 0, a, x - T / 2, 0.13, c);
          b.box(M.trim, x - T / 2 - 0.04, CEIL - 0.1, a, x - T / 2, CEIL, c);
        }
        if (!opts.noTrimB) {
          b.box(M.trim, x + T / 2, 0, a, x + T / 2 + 0.018, 0.13, c);
          b.box(M.trim, x + T / 2, CEIL - 0.1, a, x + T / 2 + 0.04, CEIL, c);
        }
      }
      if (o && o.kind !== 'window') {
        if (!opts.noTrimA) b.box(M.trim, x - T / 2 - 0.04, CEIL - 0.1, a, x - T / 2, CEIL, c);
        if (!opts.noTrimB) b.box(M.trim, x + T / 2, CEIL - 0.1, a, x + T / 2 + 0.04, CEIL, c);
        const top = o.top ?? 2.1;
        for (const s of [-1, 1]) {
          if (s < 0 && opts.noTrimA) continue;
          if (s > 0 && opts.noTrimB) continue;
          const xx = x + s * (T / 2);
          const x0 = Math.min(xx, xx + s * 0.025), x1 = Math.max(xx, xx + s * 0.025);
          b.box(M.trim, x0, 0, a - 0.07, x1, top + 0.07, a);
          b.box(M.trim, x0, 0, c, x1, top + 0.07, c + 0.07);
          b.box(M.trim, x0, top, a - 0.07, x1, top + 0.08, c + 0.07);
        }
        b.box(M.trim, x - T / 2, 0, a, x + T / 2, top, a + 0.03);
        b.box(M.trim, x - T / 2, 0, c - 0.03, x + T / 2, top, c);
        b.box(M.trim, x - T / 2, top - 0.03, a, x + T / 2, top, c);
      }
    }
  }

  room(name, x0, z0, x1, z1, floorMat, surface) {
    const b = this.sb;
    b.box(floorMat, x0, -0.05, z0, x1, 0, z1);
    b.box(this.M.plaster, x0, CEIL, z0, x1, CEIL + 0.05, z1);
    this.zones.push({ x0, z0, x1, z1, surface, pri: 0 });
    this.rooms.push({ name, x0, z0, x1, z1 });
  }

  // window glass etc. built inside the wall opening; `face` is the interior normal direction
  windowAt(x, z, w, h, sill, face, curtains) {
    const rot = { s: 0, n: Math.PI, e: Math.PI / 2, w: -Math.PI / 2 }[face];
    // place frame on interior face of the wall
    const off = { s: [0, T / 2], n: [0, -T / 2], e: [T / 2, 0], w: [-T / 2, 0] }[face];
    for (const [b, parts] of [[this.sb, 'frame'], [this.b, 'dressing']]) {
      b.at(x + off[0], sill + h / 2, z + off[1], rot, () => P.windowFrame(b, this.M, w, h, { depth: T + 0.02, curtains, parts }));
    }
  }

  door(o) {
    const d = new Door(this.M, { id: this.doors.length, ...o });
    this.doors.push(d);
    this.root.add(d.group);
    const [x0, z0, x1, z1] = o.opening;
    // door cells in the sound grid (thickness of wall)
    if (Math.abs(z1 - z0) < 0.01) this.field.addDoor(d.id, x0, z0 - T / 2, x1, z1 + T / 2);
    else this.field.addDoor(d.id, x0 - T / 2, z0, x1 + T / 2, z1);
    this.field.setDoorClosed(d.id, d.isClosed);
    this.field.doorClosed[d.id] = d.isClosed;
    return d;
  }

  // ---------------------------------------------------------------- build
  build() {
    const M = this.M, b = this.b;

    const L = LAYOUT;
    for (const r of L.rooms) this.room(r.name, r.x0, r.z0, r.x1, r.z1, M[r.floor], r.surface);
    for (const w of L.walls) {
      const opts = { noTrimA: !!w.noTrimA, noTrimB: !!w.noTrimB };
      if (w.axis === 'x') this.wallX(w.at, w.from, w.to, M[w.a], M[w.b], w.openings, opts);
      else this.wallZ(w.at, w.from, w.to, M[w.a], M[w.b], w.openings, opts);
    }
    for (const k of L.skins) {
      if (k.axis === 'x') this.skinX(k.at, k.from, k.to, M[k.mat], k.side, k.holes);
      else this.skinZ(k.at, k.from, k.to, M[k.mat], k.side, k.holes);
    }
    for (const w of L.windows) this.windowAt(w.x, w.z, w.w, w.h, w.sill, w.face, w.curtains ? M[w.curtains] : undefined);
    for (const { ref, quarterTurns, ...o } of L.doors) {
      this[ref] = this.door({ ...o, baseRot: quarterTurns * Math.PI / 2 });
      this[ref].fixedSign = true;
    }

    this.furnish();
    this.exterior();

    this.shellMeshes = this.sb.build(this.root);
    this.shell = 'code';
    this.furnitureMeshes = this.fb.build(this.root);
    this.meshes = [...this.shellMeshes, ...this.furnitureMeshes, ...b.build(this.root)]; // (raycast targets)
    this.colliders = b.colliders;
    this.addDust();
  }

  // Swap the code-built shell, furniture, rugs and decals for the Blender-built house (house.glb) once it
  // loads; on failure keep the code ones. Colliders, nav, the sound grid, zones and everything that moves
  // (doors, drawers, the wardrobes' doors, the rocker, the pendulum, glass and curtains) come from the
  // layout and code either way.
  async useBlenderHouse(url) {
    try {
      const { root, shell, furniture } = await loadHouseModel(this.M, url);
      const old = [...this.shellMeshes, ...this.furnitureMeshes];
      for (const m of old) { this.root.remove(m); m.geometry.dispose(); }
      this.root.add(root);
      this.meshes = [...shell, ...furniture, ...this.meshes.filter((m) => !old.includes(m))];
      this.shellMeshes = shell;
      this.furnitureMeshes = furniture;
      this.shell = 'blender';
    } catch (e) {
      console.warn('house.glb failed to load; keeping the code-built house', e);
    }
  }

  // thin interior skins so walls shared by different rooms get the right paper
  skinX(z, x0, x1, mat, side, holes = []) {
    const zz = z + side * (T / 2 + 0.002);
    const z0 = Math.min(zz, zz + side * 0.004), z1 = Math.max(zz, zz + side * 0.004);
    const spans = this._spans(x0, x1, holes);
    for (const [a, c, h] of spans) {
      if (!h) this.sb.box(mat, a, 0.13, z0, c, CEIL - 0.1, z1);
      else {
        if (h[2] > 0.13) this.sb.box(mat, a, 0.13, z0, c, h[2], z1);
        this.sb.box(mat, a, h[3], z0, c, CEIL - 0.1, z1);
      }
    }
  }
  skinZ(x, z0, z1, mat, side, holes = []) {
    const xx = x + side * (T / 2 + 0.002);
    const x0 = Math.min(xx, xx + side * 0.004), x1 = Math.max(xx, xx + side * 0.004);
    const spans = this._spans(z0, z1, holes);
    for (const [a, c, h] of spans) {
      if (!h) this.sb.box(mat, x0, 0.13, a, x1, CEIL - 0.1, c);
      else {
        if (h[2] > 0.13) this.sb.box(mat, x0, 0.13, a, x1, h[2], c);
        this.sb.box(mat, x0, h[3], a, x1, CEIL - 0.1, c);
      }
    }
  }
  _spans(a0, a1, holes) {
    const out = [];
    let cur = a0;
    for (const h of [...holes].sort((p, q) => p[0] - q[0])) {
      if (h[0] > cur) out.push([cur, h[0], null]);
      out.push([h[0], h[1], h]);
      cur = h[1];
    }
    if (cur < a1) out.push([cur, a1, null]);
    return out;
  }

  // The furniture, rugs and decals: layout.json's `furniture` list, placed by furnish.js into `fb`.
  // What the game needs to know about some of them is set here, by hooks at their place in the list.
  furnish() {
    const M = this.M, S = Math.PI, E = Math.PI / 2, Wd = -Math.PI / 2;
    const refs = {};
    placeItems(this.fb, M, LAYOUT.furniture, {
      placed: (it, ret) => { if (it.ref) refs[it.ref] = { it, ret }; },
      clock: () => {
        this.clockPos = { x: 0.4, y: 1.0, z: 6.0 };
        // it hangs in the trunk behind the glass, turned the way the clock faces (east, into the hall):
        // Chapter1 swings it with rotation.z, side to side across the glass
        const clock = LAYOUT.furniture.find((f) => f.prop === 'grandfatherClock');
        const rot = rotOf(clock);
        this.pendulum = buildGroup((g) => P.pendulum(g, M));
        this.pendulum.position.set(clock.x + Math.sin(rot) * P.PENDULUM_Z, 1.4, clock.z + Math.cos(rot) * P.PENDULUM_Z);
        this.pendulum.rotation.y = rot;
        this.root.add(this.pendulum);
      },
      hideSpots: () => {
        this.hideSpots.push({ id: 'linen', name: 'Linen closet', x: 16.6, z: 6.0, out: { x: 15.9, z: 6.0 }, hushAt: { x: 15.55, z: 6.0 }, face: Wd, eyeY: 1.5, uses: 0 });
        this.hideSpots.push({ id: 'wardrobe', name: 'Wardrobe', x: 0.38, z: 2.6, out: { x: 1.1, z: 2.6 }, hushAt: { x: 1.43, z: 2.6 }, face: E, eyeY: 1.5, uses: 0 });
        this.hideSpots.push({ id: 'bed', name: 'Under the bed', x: 3.0, z: 1.5, out: { x: 3.0, z: 2.6 }, hushAt: { x: 3.0, z: 3.05 }, face: 0, eyeY: 0.2, uses: 0, under: true });
        // the wardrobes' doors hang on real hinges (spot.doors: [left, right]); Mr. Hush opens them when he
        // checks one (MrHush: from the model's m.spotDoors)
        for (const spot of this.hideSpots) {
          if (spot.under) continue;
          const g = new THREE.Group();
          g.position.set(spot.x, 0, spot.z);
          g.rotation.y = spot.face;
          spot.doors = [-1, 1].map((sx) => {
            const pivot = buildGroup((db) => P.wardrobeDoor(db, M, sx));
            pivot.position.set(sx * 0.55, 0, 0.28);
            g.add(pivot);
            return pivot;
          });
          this.root.add(g);
        }
      },
      rocker: () => {
        this.rocker = buildGroup((g) => P.rockingChair(g, M));
        // in front of the north window, facing out of it (the holdout turns him to face you; he is then
        // behind the seat; in the holdout Thimble climbs down from it and creeps toward you when you look away)
        this.rocker.position.set(13.75, 0, 0.75);
        this.rocker.rotation.y = Math.PI;
        this.root.add(this.rocker);
        this.b.colliders.push({ minX: 13.35, maxX: 14.15, minZ: 0.3, maxZ: 1.2, maxY: 1.1 });
      },
    });
    for (const r of LAYOUT.furniture) {
      if (r.rug) { const [x0, z0, x1, z1] = r.box; this.zones.push({ x0, z0, x1, z1, surface: SURF.RUG, pri: 1 }); }
    }
    const tv = refs.tvScreen;
    this.tvScreen = { x: tv.it.x + tv.ret.x, y: tv.ret.y, z: tv.it.z + tv.ret.z, w: tv.ret.w, h: tv.ret.h };
    this.hushChair = { x: 5.2, z: 9.3, rot: S }; // his back against the armchair's cushion, legs over the front
    // creaky boards (whole width) and partial patches
    this.creaky.push({ x0: 5.0, z0: 5.0, x1: 5.5, z1: 7.0 }, { x0: 10.25, z0: 5.0, x1: 10.75, z1: 7.0 }, { x0: 14.75, z0: 5.0, x1: 15.25, z1: 7.0 });
    this.holdoutSeat = { x: 14.15, z: 2.95, y: 0.95 };
  }

  exterior() {
    for (const e of LAYOUT.exterior) this.sb.box(this.M[e.mat], ...e.box); // the ground and the porch (the tree, fence and mailbox are in the furniture list)
  }

  addDust() {
    const n = 1400;
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = Math.random() * 17;
      pos[i * 3 + 1] = 0.2 + Math.random() * 2.4;
      pos[i * 3 + 2] = Math.random() * 14;
      seed[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.dustMat = dustMaterial(5);
    const pts = new THREE.Points(g, this.dustMat);
    pts.frustumCulled = false;
    pts.renderOrder = 10;
    this.root.add(pts);
  }

  surfaceAt(x, z) {
    let best = null, pri = -1;
    for (const zn of this.zones) {
      if (x >= zn.x0 && x <= zn.x1 && z >= zn.z0 && z <= zn.z1 && zn.pri > pri) { best = zn.surface; pri = zn.pri; }
    }
    if (!best) return SURF.GRASS;
    return best;
  }

  roomAt(x, z) {
    for (const r of this.rooms) if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return r;
    return null;
  }

  isCreaky(x, z) {
    return this.creaky.some((c) => x >= c.x0 && x <= c.x1 && z >= c.z0 && z <= c.z1);
  }
}
