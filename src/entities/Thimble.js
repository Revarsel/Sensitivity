import * as THREE from 'three';
import { buildGroup } from '../world/Builder.js';
import { revealMaterial, PAT } from '../render/RevealMaterial.js';
import { loadThimbleModel } from './ThimbleGltf.js';
import { createThimbleRig, CRAWL } from './ThimbleRig.js';
import { TUNE } from '../core/Tuning.js';

// Thimble: Cradle & Co.'s porcelain "rocking companion", sitting in June's rocking chair in front of
// her north window. In the holdout his chair is behind you and he grows restless when nobody sings to
// him (agitation 0..1). As he does, he climbs down and creeps across the floor toward your seat, but
// only while you are not looking at him: watched, he freezes mid-move and his agitation stops rising.
// The more restless he is, the closer he gets and the more of him the moonlight shows. A heartbeat thud
// from behind you, with a red throb on the screen (game.pipeline uAgit), tells you how restless he is
// without turning round: nothing at first, then stronger, faster pulses. The music box calms him: a
// moment later there is a black blink and he is back in his chair. At 1 he comes for you. The music
// box is Mr. Hush's song too, and it brings him to June's door or window (handled by Holdout).

const RESET_AFTER = [1.2, 1.8]; // music box → a black blink → he is back in his chair (seconds)
const SEAT = { y: 0.47, z: -0.04 }; // rocker local space (seat top)
// floor path from in front of his chair to just behind your seat (world x, z). It wanders a little.
const PATH = [[13.82, 1.42], [13.25, 1.82], [13.5, 2.2], [14.02, 2.36]];
const CLIMB = 0.55;            // the climb down counts as this many metres of progress
const BURST_GAP = 0.1;         // he sets off once he is this far behind where his agitation puts him
const WATCH_COS = Math.cos(0.42); // within ~24° of the centre of your view = watched
const MOON = 0x8ea2cf;
// (in Tuning.js: songSeconds (one wind of the music box), thimbleStart (agitation at which he leaves the
// chair), thimbleSpeed (m/s when he moves), thimbleGrow (he swells up to 1 + this))
const HEAD_H = 0.34;           // doll origin to the middle of his face, clinging (unscaled)
// the rocking chair (props.rockingChair, its own space): the armrests' tops, where his hands rest
// (the Blender doll), and the seat's front corners, which he holds as he lowers himself off it
const ARMREST = { x: 0.24, y: 0.65, z: 0.1 }, SEAT_EDGE = { x: 0.15, y: 0.47, z: 0.2 };
// climbing down (progress k 0..1, the first CLIMB metres): A slide to the seat's edge (to 0.3), B drop
// off it onto his feet, holding the edge (to 0.55), C bend down, hands to the floor (to 0.8), D down
// onto his knees and away on all fours. His origin (his hips), in the chair's space; the standing and
// squatting heights scale with his size.
const CLIMB_KEYS = { edgeZ: 0.11, standY: 0.33, standZ: 0.31, squatY: 0.27, squatZ: 0.33, handFloorZ: 0.58, handFloorX: 0.13 };

const UNIT_Z = new THREE.Vector3(0, 0, 1);
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

export class Thimble {
  constructor(game, rocker) {
    this.g = game;
    this.rocker = rocker;
    this.restYaw = rocker.rotation.y; // facing the corner, as Diane left him
    this.a = 0;              // agitation
    this.active = false;
    this.songT = 0;
    this.beatT = 0;
    this.pulse = 0;
    this.watched = false;

    // his own materials: they glow faintly with moonlight (more the closer he gets) and in the kill
    // (matSpec keeps each material's options, so the Blender model can rebuild them skinned)
    this.matSpec = {};
    const spec = (name, o) => { this.matSpec[name] = o; return revealMaterial(o); };
    const mk = (name, color, pattern = PAT.PLAIN, scale = 0.4, map) => spec(name, { color, pattern, scale, map, emissiveColor: MOON, emissive: 0 });
    const glaze = crazingTexture();
    const mat = {
      porcelain: mk('porcelain', 0xd2d0c8, PAT.PLAIN, 0.3, glaze), romper: mk('romper', 0x4a6a9a, PAT.FABRIC, 1.6), collar: mk('collar', 0xbab3a6, PAT.FABRIC, 1.6),
      hair: mk('hair', 0x3a2a20), shoe: mk('shoe', 0x151417), lip: mk('lip', 0x8a2420), brow: mk('brow', 0x16130f), mouthIn: mk('mouthIn', 0x140707),
      rouge: mk('rouge', 0xb07a74), sclera: mk('sclera', 0xddd8cb), tooth: mk('tooth', 0xe4dfd2), glue: mk('glue', 0x8a7440), brass: mk('brass', 0x9c8650, PAT.METAL, 1),
      cloth: mk('cloth', 0x9c8f78, PAT.FABRIC, 2.2), thread: mk('thread', 0x1e1c1a), stain: mk('stain', 0x2b2a30, PAT.FABRIC, 1.6), chip: spec('chip', { color: 0x1c1714, pattern: PAT.PLAIN }),
      stuffing: mk('stuffing', 0xc9c2b2, PAT.STUFFING, 1), wet: spec('wet', { color: 0x7a1a14, pattern: PAT.BLOOD, scale: 2, emissiveColor: 0x7a1810, emissive: 0 }),
    };
    this.mats = Object.values(mat);
    // the glass pupils and what is inside him glow red with his restlessness
    this.eyeMat = spec('eye', { color: 0x111014, pattern: PAT.PLAIN, emissiveColor: 0xff2414, emissive: 0 });
    this.holeMat = spec('hole', { color: 0x0c0606, pattern: PAT.PLAIN, emissiveColor: 0x9a140a, emissive: 0 }); // the chipped cheek: dark, a little red leaking out

    // ---- surface decals: geometry built with +z as the outward normal, placed on an ellipsoid
    const V = (x, y, z) => new THREE.Vector3(x, y, z), Z = V(0, 0, 1), ONE = V(1, 1, 1);
    const onEllipsoid = (c, r) => (dx, dy, dz, lift = 0, spin = 0) => {
      const d = V(dx, dy, dz).normalize();
      const t = 1 / Math.sqrt((d.x / r.x) ** 2 + (d.y / r.y) ** 2 + (d.z / r.z) ** 2);
      const rel = d.multiplyScalar(t);
      const n = V(rel.x / r.x ** 2, rel.y / r.y ** 2, rel.z / r.z ** 2).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(Z, n).multiply(new THREE.Quaternion().setFromAxisAngle(Z, spin));
      return { p: rel.add(c).addScaledVector(n, lift), n, q };
    };
    const put = (b, m, geo, at) => b.add(m, geo.applyMatrix4(new THREE.Matrix4().compose(at.p, at.q, ONE)));
    const disc = (sx, sy, sz = 0.004) => new THREE.SphereGeometry(1, 12, 8).scale(sx, sy, sz);
    const bar = (len, w, h = 0.0025) => new THREE.BoxGeometry(len, w, h);
    // a thin line between two surface directions (cracks, lashes, stitches)
    const line = (b, m, S, A, B, w, lift = 0.0008) => {
      const a = S(...A, lift).p, c = S(...B, lift).p;
      const mid = S((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2, lift);
      const v = c.clone().sub(a), qx = V(1, 0, 0).applyQuaternion(mid.q), qy = V(0, 1, 0).applyQuaternion(mid.q);
      const spin = Math.atan2(v.dot(qy), v.dot(qx));
      put(b, m, bar(v.length() + w * 0.5, w), { p: mid.p, q: mid.q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(Z, spin)) });
    };
    const jitter = (i) => Math.sin(i * 12.9898) * 0.5; // fixed pseudo-random, so he looks the same every time

    // ---- a jointed doll. Every limb is built hanging straight down from its pivot.
    const part = (fn) => buildGroup(fn);
    this.doll = new THREE.Group();
    const T = onEllipsoid(V(0, 0.1, 0), V(0.097, 0.13, 0.097)); // the front of the romper, roughly
    const torso = part((b) => {
      b.cyl(mat.romper, 0, 0.12, 0, 0.085, 0.105, 0.22, 14); // sailor romper
      b.cyl(mat.collar, 0, 0.225, 0, 0.1, 0.1, 0.025, 14);   // collar
      // the square sailor flap down his back, with two stripes, and a knot at the front
      b.boxC(mat.collar, 0, 0.19, -0.098, 0.15, 0.075, 0.008, -0.12);
      for (const y of [0.168, 0.18]) b.boxC(mat.romper, 0, y + 0.005, -0.1035, 0.13, 0.004, 0.004, -0.12);
      b.sphere(mat.romper, 0, 0.205, 0.1, 0.016, 1.2, 0.9, 0.7, 8);
      for (const s of [-1, 1]) b.boxC(mat.romper, s * 0.012, 0.175, 0.1, 0.012, 0.05, 0.004, 0, 0, s * 0.35);
      // stains
      put(b, mat.stain, disc(0.03, 0.022, 0.004), T(-0.6, -0.5, 0.65, 0.0005, 0.4));
      put(b, mat.stain, disc(0.02, 0.016, 0.004), T(0.85, 0.3, 0.45, 0.0005, 1.1));
      // ---- the torn stomach: torn romper flaps, his stitched cloth body showing through, split along
      // a seam, stuffing pushed out, and inside the split the thing that listens (see this.listeners)
      put(b, mat.mouthIn, disc(0.036, 0.047, 0.01), T(0.12, -0.02, 1, -0.002));
      put(b, mat.cloth, disc(0.028, 0.038, 0.012), T(0.12, -0.02, 1, 0.0015));
      put(b, mat.mouthIn, disc(0.008, 0.03, 0.006), T(0.12, -0.05, 1, 0.009)); // the split seam
      for (let i = 0; i < 4; i++) { // stitches across the split, two of them torn
        const y = -0.16 + i * 0.07;
        if (i !== 1) line(b, mat.thread, T, [0.06, y, 1], [0.18, y + 0.01, 1], 0.0025, 0.012);
      }
      for (let i = 0; i < 7; i++) { // torn flaps of the romper round the hole, lifted at the edges
        const a = (i / 7) * Math.PI * 2 + jitter(i) * 0.4;
        const at = T(0.12 + Math.cos(a) * 0.36, -0.02 + Math.sin(a) * 0.46, 1, 0.003, a + Math.PI / 2);
        at.q.multiply(new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), 0.5));
        put(b, mat.romper, new THREE.BoxGeometry(0.02 + jitter(i + 3) * 0.008, 0.012, 0.003), at);
      }
      for (let i = 0; i < 5; i++) { // stuffing
        const a = (i / 5) * Math.PI * 2 + 0.6;
        const g = new THREE.IcosahedronGeometry(0.008 + (i % 3) * 0.003, 1);
        put(b, mat.stuffing, g, T(0.12 + Math.cos(a) * 0.2, -0.02 + Math.sin(a) * 0.3, 1, 0.01));
      }
    });
    this.doll.add(torso);
    // the wind-up key in his back: it turns on its own as he gets restless
    const key = part((b) => {
      b.cyl(mat.brass, 0, 0, -0.016, 0.0055, 0.0055, 0.032, 8, Math.PI / 2);
      for (const s of [-1, 1]) b.sphere(mat.brass, s * 0.017, 0, -0.034, 0.016, 1, 0.6, 0.25, 10);
      b.sphere(mat.brass, 0, 0, -0.034, 0.007, 1, 1, 0.6, 8);
    });
    key.position.set(0, 0.13, -0.1);
    torso.add(key);
    this.key = key;

    const neck = new THREE.Group(); neck.position.set(0, 0.24, 0); torso.add(neck);
    const H = onEllipsoid(V(0, 0.09, 0), V(0.09, 0.0945, 0.0855));
    const HAIR = onEllipsoid(V(0, 0.12, -0.012), V(0.0918, 0.0675, 0.0864));
    const head = part((b) => {
      b.sphere(mat.porcelain, 0, 0.09, 0, 0.09, 1, 1.05, 0.95, 20);
      b.sphere(mat.hair, 0, 0.12, -0.012, 0.088, 1.02, 0.75, 0.96, 16);
      // the neck, broken off once and glued back on: a rough bead of old glue with drips
      b.cyl(mat.porcelain, 0, 0.002, 0, 0.03, 0.033, 0.03, 12);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        b.sphere(mat.glue, Math.cos(a) * 0.032, 0.008 + jitter(i) * 0.004, Math.sin(a) * 0.032, 0.0055 + Math.abs(jitter(i + 7)) * 0.003, 1, 0.8, 1, 6);
      }
      for (const a of [0.4, 2.2, 4.1]) b.sphere(mat.glue, Math.cos(a) * 0.033, -0.004, Math.sin(a) * 0.033, 0.004, 0.8, 2.4, 0.8, 6);
      // chips in the painted hair, white porcelain showing through
      for (const [x, y, z, r] of [[0.5, 0.6, 0.6, 0.012], [-0.7, 0.5, 0.2, 0.009], [0.2, 0.9, -0.4, 0.014], [-0.3, 0.7, 0.65, 0.007], [0.8, 0.3, -0.5, 0.01]]) {
        put(b, mat.porcelain, disc(r, r * 0.8, 0.003), HAIR(x, y, z, 0.0004, x * 3));
      }
      // painted brows and lashes, one rose cheek, faded
      for (const s of [-1, 1]) {
        line(b, mat.brow, H, [s * 0.2, 0.42, 0.88], [s * 0.48, 0.38, 0.79], 0.003);
        for (let k = 0; k < 4; k++) {
          const x = s * (0.26 + k * 0.07);
          line(b, mat.brow, H, [x, 0.245, 0.91], [x + s * 0.03, 0.31, 0.89], 0.0016);
        }
      }
      put(b, mat.rouge, disc(0.022, 0.016, 0.003), H(-0.5, -0.22, 0.83, 0.0003));
      // the open mouth: lips, a dark inside, three tiny teeth along the top
      put(b, mat.lip, disc(0.021, 0.012, 0.003), H(0, -0.5, 0.86, 0.0004));
      put(b, mat.mouthIn, disc(0.015, 0.0075, 0.003), H(0, -0.5, 0.86, 0.0014));
      for (let k = -1; k <= 1; k++) put(b, mat.tooth, new THREE.BoxGeometry(0.0042, 0.0055, 0.003), H(k * 0.055, -0.455, 0.887, 0.0026));
      // the crack: from his hairline down through his left eye to the jaw, with branches and a fine
      // web round the eye
      const crack = [[-0.03, 0.75, 0.66], [-0.15, 0.52, 0.84], [-0.3, 0.33, 0.9], [-0.47, 0.06, 0.88], [-0.52, -0.25, 0.82], [-0.66, -0.52, 0.55]];
      for (let i = 0; i < crack.length - 1; i++) line(b, mat.chip, H, crack[i], crack[i + 1], 0.0045);
      for (const [A, B] of [[[-0.47, 0.06, 0.88], [-0.78, 0.25, 0.58]], [[-0.47, 0.06, 0.88], [-0.25, -0.2, 0.95]], [[-0.25, -0.2, 0.95], [-0.14, -0.33, 0.93]],
        [[-0.3, 0.33, 0.9], [-0.05, 0.2, 0.97]], [[-0.15, 0.52, 0.84], [-0.4, 0.6, 0.7]], [[-0.52, -0.25, 0.82], [-0.3, -0.45, 0.84]]]) line(b, mat.chip, H, A, B, 0.0026);
      // the chipped cheek: a piece of porcelain gone, the rim jagged, dark inside, and something in there
      put(b, this.holeMat, disc(0.0165, 0.0135, 0.006), H(0.64, -0.44, 0.63, -0.001)); // dark, a faint red from inside
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2 + jitter(i) * 0.3;
        put(b, mat.porcelain, new THREE.BoxGeometry(0.007 + Math.abs(jitter(i + 2)) * 0.005, 0.0038, 0.004),
          H(0.64 + Math.cos(a) * 0.2, -0.44 + Math.sin(a) * 0.16, 0.63, 0.0015, a + Math.PI / 2));
      }
      // glass eyes: whites, and pupils that glow red. His left eye looks the wrong way.
      for (const s of [-1, 1]) {
        const at = H(s * 0.36, 0.12, 0.92, -0.004);
        put(b, mat.sclera, new THREE.SphereGeometry(0.017, 12, 10), at);
        const look = s < 0 ? H(s * 0.36 - 0.07, 0.165, 0.92, 0.0105) : H(s * 0.36, 0.12, 0.92, 0.0125);
        put(b, this.eyeMat, new THREE.SphereGeometry(0.0085, 10, 8), look);
      }
      // a sailor's cap, pushed back and crooked, ribbon tails down the back of his head
      const tilt = new THREE.Euler(-0.32, 0, 0.28), up = V(0, 1, 0).applyEuler(tilt), capAt = V(0.012, 0.172, -0.022);
      const capQ = new THREE.Quaternion().setFromEuler(tilt);
      const cyl = (rt, rb, h, off) => new THREE.CylinderGeometry(rt, rb, h, 18).applyMatrix4(new THREE.Matrix4().compose(capAt.clone().addScaledVector(up, off), capQ, ONE));
      b.add(mat.collar, cyl(0.061, 0.066, 0.042, 0.016));
      b.add(mat.collar, cyl(0.075, 0.075, 0.014, -0.004)); // the rolled brim
      b.add(mat.romper, cyl(0.067, 0.068, 0.006, 0.006));  // a band
      for (const s of [-1, 1]) b.boxC(mat.romper, s * 0.013, 0.105, -0.094, 0.011, 0.075, 0.003, 0.28, 0, s * 0.12);
    });
    neck.add(head);
    this.arms = []; this.legs = [];
    for (const s of [-1, 1]) {
      // arms: too long, with long fingers, chipped at the tips; one finger snapped off
      const sh = new THREE.Group(); sh.position.set(s * 0.1, 0.2, -0.01); torso.add(sh);
      sh.add(part((b) => b.tube(mat.romper, [[0, 0, 0], [s * 0.012, -0.075, 0.008], [s * 0.018, -0.15, 0.012]], 0.024, 8, 6)));
      const el = new THREE.Group(); el.position.set(s * 0.018, -0.15, 0.012); sh.add(el);
      el.add(part((b) => {
        b.tube(mat.porcelain, [[0, 0, 0], [0, -0.07, 0.006], [0, -0.14, 0.012]], 0.019, 8, 6);
        b.sphere(mat.porcelain, 0, -0.165, 0.014, 0.03, 0.8, 1.3, 0.6, 10);
        for (let f = 0; f < 4; f++) {
          const x = (f - 1.5) * 0.0095;
          if (s < 0 && f === 2) { // the snapped finger: a stub with a dark break
            b.tube(mat.porcelain, [[x, -0.18, 0.014], [x * 1.1, -0.192, 0.017]], 0.0055, 3, 4);
            b.sphere(mat.chip, x * 1.1, -0.194, 0.017, 0.005, 1, 0.5, 1, 6);
            continue;
          }
          const len = 0.06 + (f === 1 || f === 2 ? 0.012 : 0);
          b.tube(mat.porcelain, [[x, -0.18, 0.014], [x * 1.3, -0.18 - len * 0.55, 0.02], [x * 1.4, -0.18 - len, 0.03]], 0.0052, 4, 4);
          if ((f + (s > 0 ? 1 : 0)) % 2 === 0) b.sphere(mat.chip, x * 1.4, -0.18 - len - 0.002, 0.03, 0.0042, 1, 0.6, 1, 6); // chipped tip
        }
      }));
      this.arms.push({ sh, el, s });
      // legs: too thin
      const hp = new THREE.Group(); hp.position.set(s * 0.045, 0.03, 0); this.doll.add(hp);
      hp.add(part((b) => b.tube(mat.romper, [[0, 0, 0], [0, -0.075, 0], [0, -0.15, 0]], 0.03, 8, 6)));
      const kn = new THREE.Group(); kn.position.set(0, -0.15, 0); hp.add(kn);
      kn.add(part((b) => {
        b.tube(mat.romper, [[0, 0, 0], [0, -0.085, 0], [0, -0.17, 0]], 0.027, 8, 6);
        b.sphere(mat.porcelain, 0, -0.165, 0, 0.022, 1, 0.6, 1, 8); // porcelain ankle
        b.sphere(mat.shoe, 0, -0.185, 0.015, 0.035, 1, 0.8, 1.4, 8);
      }));
      this.legs.push({ hp, kn, s });
    }

    // ---- what is inside him: the same thing Diane found inside the Hushaby. Something like an ear,
    // warm and wet, that turns toward you. One in the split stomach, a small one in the chipped cheek.
    this.listeners = [];
    const ear = (size) => {
      const g = new THREE.Group();
      const lump = new THREE.Mesh(wetLump(size), mat.wet);
      g.add(lump);
      // the fold of an ear: a curl of flesh round a dark hollow
      const curl = [];
      for (let i = 0; i <= 10; i++) { const a = -0.4 + i * 0.5, r = size * (0.95 - i * 0.05); curl.push(V(Math.cos(a) * r, Math.sin(a) * r * 1.2, size * 0.55)); }
      g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(curl), 24, size * 0.18, 6), mat.wet));
      const hollow = new THREE.Mesh(new THREE.SphereGeometry(size * 0.3, 8, 6).scale(1, 1.3, 0.4), mat.mouthIn);
      hollow.position.set(size * 0.05, size * 0.1, size * 0.7); g.add(hollow);
      return g;
    };
    const belly = ear(0.016); belly.position.copy(T(0.12, -0.03, 1, 0.003).p); torso.add(belly);
    const cheek = ear(0.0065); cheek.position.copy(H(0.64, -0.44, 0.63, -0.004).p); head.add(cheek);
    this.listeners.push(belly, cheek);
    this.mouthIn = mat.mouthIn;
    this.torso = torso; this.neck = neck; this.head = head;

    this.reset();
  }

  // The Blender-built doll (public/models/thimble.glb, ThimbleGltf.js) replaces the procedural one: same
  // pivots and part names, so everything else here drives it unchanged. Resolves true once swapped (the
  // procedural doll stays if it fails to load).
  async useBlenderModel() {
    let m;
    try { m = await loadThimbleModel(this.matSpec); } catch (e) { console.warn('thimble.glb did not load; using the procedural Thimble', e); return false; }
    this.doll.clear();
    this.doll.add(m.root);
    Object.assign(this, { torso: m.torso, neck: m.neck, head: m.head, key: m.key, arms: m.arms, legs: m.legs, listeners: m.listeners });
    this.doll.updateWorldMatrix(true, true);
    this.mats = Object.entries(m.mats).filter(([n]) => n !== 'eye' && n !== 'hole').map(([, v]) => v);
    this.eyeMat = m.eyeMat; this.holeMat = m.holeMat; this.mouthIn = m.mats.mouthIn;
    this.blender = true;
    // his set pieces are clips keyframed in Blender (tools/blender/anims/thimble.json): seated, climb
    // (scrubbed by progress), cling. One plays at a time, at a time we set (clipPose); the code layers
    // (head turn, tilt, hands and feet on things, the crawl) go on top.
    this.mixer = new THREE.AnimationMixer(m.root);
    this.actions = {};
    for (const c of m.clips) {
      const a = this.mixer.clipAction(c);
      if (c.name === 'climb') { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
      a.play();
      a.enabled = false;
      this.actions[c.name] = a;
    }
    this.seatT = 0;
    this.rig = createThimbleRig(m, this.doll, m.meshes);
    this.rigMode = null;
    this.seatPose();
    return true;
  }

  get worldPos() {
    const p = this.head.getWorldPosition(new THREE.Vector3());
    return { x: p.x, y: p.y, z: p.z };
  }
  get singing() { return this.songT > 0; }

  // ---------------------------------------------------------------- lifecycle
  // at 3:00 AM his chair has turned to face you (the holdout seat)
  begin(faceX, faceZ) {
    this.active = true; this.a = TUNE.thimbleStart - 0.02; this.songT = 0; this.resetT = 0; this.beatT = 1.5; this.warned = false;
    if (faceX !== undefined) this.rocker.rotation.y = Math.atan2(faceX - this.rocker.position.x, faceZ - this.rocker.position.z);
  }
  end() {
    this.active = false;
    this.songT = 0; this.resetT = 0;
    if (this.song) { this.song.stop(0.6); this.song = null; }
    this.g.pipeline.fx.uAgit.value = 0;
  }
  bump(v) { if (this.active) this.a = Math.min(1, this.a + v); }
  // back to a still doll in his chair (every checkpoint start)
  reset() {
    if (this.active) this.end();
    this.a = 0; this.pulse = 0; this.rockPhase = 0; this.kill = null;
    this.rocker.rotation.x = 0;
    this.rocker.rotation.y = this.restYaw;
    this.toChair();
    this.applyGlow(0);
    if (this.g.pipeline) this.g.pipeline.fx.uAgit.value = 0;
  }

  // in his chair: a child of the rocker again, seated (progress 0)
  toChair() {
    this.u = 0; this.moving = false; this.ph = 0; this.twitch = 0; this.twT = 1; this.tilt = 0.25; this.headYaw = 0;
    this.rocker.add(this.doll);
    this.doll.position.set(0, SEAT.y, SEAT.z);
    this.doll.rotation.set(0, 0, 0);
    this.doll.scale.setScalar(1);
    this.pose(0, 0);
  }

  // wind June's music box beside him. Returns false if it is already playing.
  sing() {
    if (this.songT > 0) return false;
    const g = this.g, c = this.rocker.position;
    const p = { x: c.x, y: 0.8, z: c.z };
    this.songT = TUNE.songSeconds;
    this.resetT = RESET_AFTER[0] + Math.random() * (RESET_AFTER[1] - RESET_AFTER[0]);
    if (this.song) this.song.stop(0.1);
    this.song = g.audio.musicBox({ pos: p, bus: 'sfx', gain: 0.55, loops: 1, tempo: 64, wobble: 1.4 });
    g.audio.play('click_small', { pos: p, gain: 0.6, rate: 0.7 });
    return true;
  }

  // ---------------------------------------------------------------- per frame
  // canSee: you could be looking at him (monitor down). Returns true when he has had enough (agitation 1).
  update(dt, riseRate, canSee = true) {
    const g = this.g;
    if (this.kill) return false;
    this.watched = this.active && canSee && this.isInView();

    if (this.songT > 0) {
      this.songT -= dt;
      if (this.resetT > 0 && (this.resetT -= dt) <= 0) {
        // a black blink, and he is back in his chair, calm
        g.blink = Math.max(g.blink || 0, 0.12);
        this.a = 0;
        this.toChair();
      }
      if (this.songT <= 0 && this.song) { this.song.stop(0.8); this.song = null; }
    } else if (this.active) {
      if (!this.watched) this.a = Math.min(1, this.a + riseRate * dt); // looking at him holds him still
    } else this.a = Math.max(0, this.a - dt * 0.2); // after dawn he settles

    // heartbeat from behind you: louder and faster as he grows; once he is restless each beat throbs red
    const red = smooth(0.3, 1, this.a);
    if (this.active && this.a > 0.08 && !this.singing) {
      this.beatT -= dt;
      if (this.beatT <= 0) {
        this.beatT = 2.6 - 2.05 * Math.pow(this.a, 1.1);
        const p = this.worldPos;
        g.audio.play('heart_lub', { pos: p, gain: 0.3 + 1.4 * this.a, rate: 0.48, ref: 1.6 });
        g.audio.play('heart_dub', { pos: p, gain: 0.2 + 1.0 * this.a, rate: 0.5, ref: 1.6, delay: 0.2 });
        this.pulse = 1;
      }
    }
    this.pulse = Math.max(0, this.pulse - dt * 2.2);
    g.pipeline.fx.uAgit.value = this.active ? red * this.pulse * this.pulse * 0.9 : 0;

    // first time you see him out of his chair
    if (this.watched && !this.warned && this.u > 0.12) {
      this.warned = true;
      g.subtitle('Ellis', 'He’s out of his chair… Wind the music box.', 3.0);
    }

    if (!this.watched) this.creep(dt);
    // the empty or occupied chair rocks with his restlessness (frozen while you look, like him)
    if ((this.active || this.a > 0.01) && !this.watched) {
      this.rockPhase += dt * (2.2 + this.a * 4.5);
      this.rocker.rotation.x = Math.sin(this.rockPhase) * (0.03 + this.a * 0.1) * (this.u > 0 ? 0.4 : 1);
    }
    this.applyGlow(this.active ? 0.015 + 0.22 * smooth(0, 1, this.u) : 0);
    if (!this.watched) this.updateListeners(dt, 1.2); // watched, nothing about him moves
    return this.active && this.a >= 1;
  }

  isInView() {
    const cam = this.g.camera;
    const f = this._f || (this._f = new THREE.Vector3());
    const p = this.head.getWorldPosition(this._p || (this._p = new THREE.Vector3()));
    cam.getWorldDirection(f);
    p.sub(cam.position);
    const d = p.length();
    return d > 0.01 && f.dot(p) / d > WATCH_COS;
  }

  // progress u: 0 in the chair → 1 right behind your seat. Agitation sets where he should be; he
  // catches up in short crawling bursts (never while watched), and fidgets in between.
  creep(dt) {
    const L = this.pathLen || (this.pathLen = CLIMB + PATH.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - PATH[i][0], p[1] - PATH[i][1]), 0));
    const uT = Math.max(0, Math.min(1, (this.a - TUNE.thimbleStart) / (1 - TUNE.thimbleStart)));
    if (!this.moving && (uT - this.u) * L > BURST_GAP) this.moving = true;
    let step = 0;
    if (this.moving) {
      step = Math.min(uT - this.u, TUNE.thimbleSpeed * dt / L);
      if (step <= 0) { this.moving = false; step = 0; }
      this.u += step;
    }
    // gait: limbs cycle with distance; idle, a slow restless sway
    this.ph += step * L * 26 + dt * 0.6;
    // the key in his back turns on its own, faster the more restless he is
    this.key.rotation.z -= dt * (0.3 + this.a * 3.2);
    // head: a crooked tilt, with sudden jerks
    if ((this.twT -= dt) <= 0) { this.twT = 0.4 + Math.random() * 1.6; this.twitch = (Math.random() - 0.5) * 0.9; }
    this.twitch *= Math.exp(-dt * 5);
    this.tilt = 0.28 + this.twitch;
    this.place(dt);
  }

  // put him where progress u says, in the matching pose
  place(dt) {
    const u = this.u, L = this.pathLen, g = this.g;
    if (u <= 0) { if (this.doll.parent !== this.rocker) this.toChair(); this.seatPose(dt); return; }
    if (this.doll.parent !== g.scene) g.scene.attach(this.doll);
    const climbK = Math.min(1, (u * L) / CLIMB);
    this.doll.scale.setScalar(1 + TUNE.thimbleGrow * this.a);
    const pl = g.player.pos;
    if (climbK < 1) {
      this.climbAt(climbK, PATH[0][0], PATH[0][1], Math.atan2(PATH[1][0] - PATH[0][0], PATH[1][1] - PATH[0][1]));
      return;
    }
    let x, z, y, yaw;
    {
      let d = u * L - CLIMB, i = 0;
      while (i < PATH.length - 2 && d > Math.hypot(PATH[i + 1][0] - PATH[i][0], PATH[i + 1][1] - PATH[i][1])) {
        d -= Math.hypot(PATH[i + 1][0] - PATH[i][0], PATH[i + 1][1] - PATH[i][1]); i++;
      }
      const [ax, az] = PATH[i], [bx, bz] = PATH[i + 1];
      const seg = Math.hypot(bx - ax, bz - az), k = Math.min(1, d / seg);
      // a slight side-to-side weave as he crawls
      const nx = -(bz - az) / seg, nz = (bx - ax) / seg, w = Math.sin(this.ph * 0.25) * 0.05;
      x = lerp(ax, bx, k) + nx * w; z = lerp(az, bz, k) + nz * w; y = 0;
      const toYou = Math.atan2(pl.x - x, pl.z - z), along = Math.atan2(bx - ax, bz - az);
      yaw = along + Math.atan2(Math.sin(toYou - along), Math.cos(toYou - along)) * smooth(0.75, 1, u);
    }
    this.doll.position.set(x, y, z);
    this.doll.rotation.set(0, yaw, 0);
    // his head turns toward you
    const hy = Math.atan2(pl.x - x, pl.z - z) - yaw;
    this.headYaw = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(hy), Math.cos(hy))));
    this.crawlPose();
  }

  // ---------------------------------------------------------------- the modes (game and model viewer)
  // The Blender doll: his pose from clip `name` at `time` s (looped clips wrap; the climb is clamped).
  // Nothing advances on its own: whoever calls sets the time, so not calling (watched) freezes him.
  clipPose(name, time) {
    const a = this.actions[name], d = a.getClip().duration;
    for (const [n, x] of Object.entries(this.actions)) x.enabled = n === name;
    a.time = a.loop === THREE.LoopOnce ? Math.min(Math.max(time, 0), d - 1e-4) : ((time % d) + d) % d;
    for (const arm of this.arms) arm.hd.rotation.set(0, 0, 0); // (the wrists are the IK's)
    this.mixer.update(0);
  }
  // code layers on any clip: his head turned toward you and its crooked tilt
  headLayer(c = 0) {
    this.neck.rotation.y += this.headYaw * (1 - c);
    this.neck.rotation.z = this.tilt;
  }

  // In his chair (dt: how far the seated clip moves on). The Blender doll rests his hands on the armrests.
  seatPose(dt = 0) {
    if (!this.blender) { this.pose(0, this.ph || 0); return; }
    this.seatT += dt;
    this.clipPose('seated', this.seatT);
    this.headLayer();
    this.rigMode = 'seat';
    this.rig.frame();
    this.armrestHands(1);
  }

  // On your face (the kill), e: 0 still crawling → 1 clinging (the leap blends over).
  clingPose(e) {
    if (!this.blender) { this.pose(1 - e, this.ph, e); return; }
    let saved = null;
    if (e < 1) {
      this.pose(1, this.ph);
      saved = this.clipBones().map((b) => b.quaternion.clone());
    }
    this.clipPose('cling', this.ph / 34);
    if (saved) this.clipBones().forEach((b, i) => b.quaternion.copy(saved[i].slerp(b.quaternion.clone(), e)));
    this.headLayer(e);
  }
  clipBones() {
    return [this.torso, this.neck, ...this.arms.flatMap((a) => [a.sh, a.el]), ...this.legs.flatMap((l) => [l.hp, l.kn])];
  }

  armrestHands(w) {
    const R = this.rig, rk = this.rocker, V = THREE.Vector3;
    const n = new V(0, 1, 0).applyQuaternion(rk.getWorldQuaternion(new THREE.Quaternion()));
    const f = new V(0, 0, 1).applyQuaternion(rk.getWorldQuaternion(new THREE.Quaternion()));
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      R.placeHand(i, rk.localToWorld(new V(s * ARMREST.x, ARMREST.y, ARMREST.z)), n, f, R.shoulderPole(i, 0.2, 0.45, 0.25), w);
    }
  }

  // Climbing down from the chair, at progress k (0..1), toward (lx, lz) on the floor where he sets off on
  // all fours, facing `lyaw`. Works at any k (he can be frozen halfway).
  climbAt(k, lx, lz, lyaw) {
    const rk = this.rocker, d = this.doll, V = THREE.Vector3, sc = d.scale.x, C = CLIMB_KEYS;
    if (d.parent !== this.g.scene) this.g.scene.attach(d);
    const ka = Math.min(1, k / 0.3), kb = THREE.MathUtils.clamp((k - 0.3) / 0.25, 0, 1);
    const kc = THREE.MathUtils.clamp((k - 0.55) / 0.25, 0, 1), kd = smooth(0.8, 1, k);
    const sa = smooth(0, 1, ka), sb = smooth(0, 1, kb), sc2 = smooth(0, 1, kc);
    // his hips, in the chair's space: along the seat, off it (a drop: falling, so the height goes first
    // slowly then fast), then down into a squat
    const p = new V(0, SEAT.y, lerp(SEAT.z, C.edgeZ, sa));
    if (k > 0.3) { p.z = lerp(C.edgeZ, C.standZ, sb); p.y = lerp(SEAT.y, C.standY * sc, kb * kb); }
    if (k > 0.55) { p.z = lerp(C.standZ, C.squatZ, sc2); p.y = lerp(C.standY * sc, C.squatY * sc, sc2); }
    const w = rk.localToWorld(p.clone());
    // D: on to his knees and off: toward the start of the path, the hips settling as the torso lifts
    const lift = lerp(0, this.blender ? CRAWL.LIFT : 0.17, kd);
    w.x = lerp(w.x, lx, kd); w.z = lerp(w.z, lz, kd); w.y = lerp(w.y, 0, kd);
    d.position.copy(w);
    const ry = rk.getWorldQuaternion(new THREE.Quaternion());
    const cyaw = new THREE.Euler().setFromQuaternion(ry, 'YXZ').y;
    const dy = Math.atan2(Math.sin(lyaw - cyaw), Math.cos(lyaw - cyaw));
    d.rotation.set(0, cyaw + dy * kd, 0);
    // the body: the climb clip, scrubbed by progress (the Blender doll); the procedural doll below
    if (this.blender) {
      this.clipPose('climb', k * this.actions.climb.getClip().duration);
      this.headLayer();
    } else this.climbFK(k, kd, ka, kb, kc, sb, sc2, lift);
    if (!this.rig) return;
    this.climbContacts(k, kb, kc, sc, ry, rk, C, kd);
  }

  // (the procedural doll's climb poses: also what the climb clip was first sampled from)
  climbFK(k, kd, ka, kb, kc, sb, sc2, lift) {
    this.pose(kd, this.ph || 0);
    const T = this.torso;
    T.position.y = lift;
    T.rotation.x = k < 0.55 ? lerp(0.04, 0.2, k / 0.55) : k < 0.8 ? lerp(0.2, 1.0, sc2) : lerp(1.0, 1.22, kd);
    this.neck.rotation.x = lerp(0.12, -0.95, smooth(0.3, 1.22, T.rotation.x));
    for (const l of this.legs) {
      l.hp.position.y = 0.03 + lift;
      // legs: straight out on the seat, bending over its edge, straightening to stand, squatting
      const hx = k < 0.3 ? -1.52 : k < 0.55 ? lerp(-1.52, -0.15, sb) : lerp(-0.15, -1.0, sc2);
      const kx = k < 0.3 ? 1.5 * smooth(0.55, 1, ka) + 0.06 : k < 0.55 ? lerp(1.56, 0.25, sb) : lerp(0.25, 1.6, sc2);
      if (k < 0.8) { l.hp.rotation.set(hx, 0, l.s * 0.04); l.kn.rotation.set(kx, 0, 0); }
    }
    for (const a of this.arms) { a.sh.rotation.set(-0.2, 0, a.s * 0.15); a.el.rotation.set(-0.3, 0, 0); }
  }

  // the Blender doll climbing: hands and feet on the chair and the floor (IK on top of the clip)
  climbContacts(k, kb, kc, sc, ry, rk, C, kd) {
    const V = THREE.Vector3, R = this.rig;
    this.rigMode = 'climb';
    R.frame();
    const up = new V(0, 1, 0).applyQuaternion(ry), fw = new V(0, 0, 1).applyQuaternion(ry);
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      // hands: the armrests → the seat's front corners → the floor ahead (lifted between them)
      const arm = rk.localToWorld(new V(s * ARMREST.x, ARMREST.y, ARMREST.z));
      const edge = rk.localToWorld(new V(s * SEAT_EDGE.x, SEAT_EDGE.y, SEAT_EDGE.z));
      const fl = rk.localToWorld(new V(s * C.handFloorX * sc, 0, C.handFloorZ));
      fl.y = 0;
      let at, n = up;
      const tb = smooth(0, 0.5, kb), tc = smooth(0, 0.6, kc);
      if (k < 0.55) at = arm.clone().lerp(edge, tb).addScaledVector(up, Math.sin(Math.PI * tb) * 0.05);
      else { at = edge.clone().lerp(fl, tc).addScaledVector(up, Math.sin(Math.PI * tc) * 0.07); n = up.clone().lerp(new V(0, 1, 0), tc).normalize(); }
      R.placeHand(i, at, n, fw, R.shoulderPole(i, 0.3, 0.4, k < 0.55 ? 0.2 : -0.1));
      // feet: on the floor once he stands (where they landed), knees on it in D
      if (k > 0.3 && k < 0.8) {
        const ft = rk.localToWorld(new V(s * 0.065, 0, C.standZ + 0.05));
        ft.y = 0.048 * sc;
        const L = this.legs[i];
        const ankle = L.kn.localToWorld(new V(0, -0.165, 0));
        if (k > 0.55 || ankle.y < ft.y) R.foot(i, ft); // (in B, once his feet reach the floor)
      } else if (k >= 0.8) {
        const knee = this.legs[i].kn.getWorldPosition(new V()).lerp(R.neutral(2 + i), kd);
        R.kneel(i, knee, 1);
      }
    }
  }

  // On all fours. The Blender doll plants his hands and knees on the floor while they bear weight and
  // steps between plants as he moves (so they never slide), and stays still when he does.
  crawlPose() {
    const R = this.rig;
    const from = R && this.rigMode !== 'crawl' ? (R.frame(), R.contacts()) : null;
    this.pose(1, this.ph || 0);
    if (!R) return;
    R.frame();
    if (from) R.resetGait(from);
    this.rigMode = 'crawl';
    const t = R.gaitTargets(), up = new THREE.Vector3(0, 1, 0);
    // the hips ride over the knees: their height is what keeps both knees (a thigh's length below)
    // on their planted spots, so the knees do not slide (a natural bob)
    const d = this.doll, sc = d.scale.x, thigh = 0.15 * sc;
    let want = 0;
    for (let i = 0; i < 2; i++) {
      const hp = this.legs[i].hp.getWorldPosition(new THREE.Vector3()), k = t[2 + i];
      const h = Math.hypot(hp.x - k.x, hp.z - k.z);
      want += k.y + Math.sqrt(Math.max(0, thigh * thigh - h * h));
    }
    const lift = THREE.MathUtils.clamp((want / 2 - d.position.y) / sc - 0.03, CRAWL.LIFT - 0.04, CRAWL.LIFT + 0.03);
    this.torso.position.y = lift;
    for (const l of this.legs) l.hp.position.y = 0.03 + lift;
    R.frame();
    // a hand bearing weight keeps the orientation it landed with (it does not turn under the arm)
    for (let i = 0; i < 2; i++) {
      const down = !R.gait.swing[i];
      const q = R.placeHand(i, t[i], up, R.fwd, R.shoulderPole(i, 0.3, 0.3, -0.1), 1, 0.6, down ? R.gait.handQ[i] : null);
      R.gait.handQ[i] = down ? (R.gait.handQ[i] || q) : null;
    }
    for (let i = 0; i < 2; i++) R.kneel(i, t[2 + i]);
  }

  // k: 0 seated → 1 on all fours. ph: gait phase. c: clinging to your face (the kill).
  pose(k, ph, c = 0) {
    const sw = Math.sin(ph), sw2 = Math.sin(ph + Math.PI);
    const T = this.torso, N = this.neck;
    T.position.y = lerp(0, this.blender ? CRAWL.LIFT : 0.17, k);
    for (const a of this.arms) if (a.hd) a.hd.rotation.set(0, 0, 0); // (the Blender doll's wrists: the rig turns them)
    T.rotation.set(lerp(0.04, 1.22, k), 0, Math.sin(ph * 0.5) * 0.06 * k);
    N.rotation.set(lerp(0.12, -0.95, k), this.headYaw * (1 - c), this.tilt);
    for (const a of this.arms) {
      const g = a.s < 0 ? sw : sw2;
      // seated: hanging past the seat. Crawling: reaching down-forward to the floor, elbows out
      a.sh.rotation.set(lerp(-0.18, -1.95 + g * 0.42, k), 0, a.s * lerp(0.12, 0.35, k));
      a.el.rotation.set(lerp(-0.08, 0.55 + Math.max(0, g) * 0.35, k), 0, 0);
    }
    for (const l of this.legs) {
      const g = l.s < 0 ? sw2 : sw;
      l.hp.position.y = 0.03 + T.position.y;
      // seated: legs straight out along the seat (too short to bend over its edge: shins hanging from
      // the back of the seat went through it). Crawling: knees on the floor, shins trailing
      l.hp.rotation.set(lerp(-1.52, 0.28 - g * 0.3, k), 0, l.s * 0.06 * k);
      l.kn.rotation.set(lerp(0.06, 1.35 + g * 0.15, k), 0, 0);
    }
    if (c > 0) {
      // on your face: upright, arms spread round your head, clawing; legs kicking
      T.position.y = 0;
      T.rotation.set(lerp(T.rotation.x, -0.25, c), 0, Math.sin(ph * 1.3) * 0.12);
      N.rotation.set(0.35 + Math.sin(ph * 2.1) * 0.25, Math.sin(ph * 1.7) * 0.3, this.tilt);
      for (const a of this.arms) {
        const g = Math.sin(ph * 2 + (a.s > 0 ? Math.PI : 0));
        // up and out round your face, forearms clawing in toward the lens (hands at the screen edges)
        a.sh.rotation.set(-0.7 + g * 0.4, a.s * 0.2, a.s * (1.3 + g * 0.25));
        a.el.rotation.set(-1.1 + g * 0.55, 0, 0);
      }
      for (const l of this.legs) {
        const g = Math.sin(ph * 2.4 + (l.s > 0 ? 0 : Math.PI));
        l.hp.position.y = 0.03;
        l.hp.rotation.set(-1.1 + g * 0.5, 0, l.s * 0.5);
        l.kn.rotation.set(1.2 + g * 0.4, 0, 0);
      }
    }
  }

  // The things inside him turn slowly toward you (even while he is frozen) and swell like breathing.
  updateListeners(dt, rate) {
    const cam = this.g.camera, t = this.g.time || 0;
    const to = this._lt || (this._lt = new THREE.Vector3()), q = this._lq || (this._lq = new THREE.Quaternion());
    for (let i = 0; i < this.listeners.length; i++) {
      const l = this.listeners[i];
      if (!l.parent) continue;
      to.copy(cam.position);
      l.parent.worldToLocal(to).sub(l.position).normalize();
      to.z = Math.max(0.35, to.z); to.normalize(); // it can only turn so far inside the hole
      q.setFromUnitVectors(UNIT_Z, to);
      l.quaternion.slerp(q, Math.min(1, dt * rate));
      l.scale.setScalar(1 + 0.08 * Math.sin(t * 2.3 + i * 1.7));
    }
  }

  applyGlow(v, eyes) {
    for (const m of this.mats) m.uniforms.uParams.value.z = v;
    const e = eyes ?? Math.max(0, this.a - 0.35) * (0.4 + 0.6 * this.pulse) * 0.9;
    this.eyeMat.uniforms.uParams.value.z = e;
    this.holeMat.uniforms.uParams.value.z = e * 0.35;
  }

  // ---------------------------------------------------------------- the kill
  // He launches at your face and clings there, clawing. Driven by Holdout.updateThimbleKill.
  startKill() {
    this.kill = { t: 0, from: null };
    if (this.doll.parent !== this.g.scene) this.g.scene.attach(this.doll);
    this.kill.from = this.doll.position.clone();
    this.g.pipeline.fx.uAgit.value = 0;
  }
  // t: seconds since the kill began; leap: [start, end] of the jump. Returns his head position.
  updateKill(dt, t, leap) {
    const K = this.kill, cam = this.g.camera;
    K.t = t;
    const f = cam.getWorldDirection(this._f || (this._f = new THREE.Vector3()));
    const up = this._up || (this._up = new THREE.Vector3());
    up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const k = Math.min(1, Math.max(0, (t - leap[0]) / (leap[1] - leap[0])));
    const e = k * k * (3 - 2 * k);
    this.ph += dt * (k > 0 ? 34 : 6);
    this.tilt = 0.3 + Math.sin(t * 23) * 0.2;
    // on your face: his face just in front of the lens (so the doll's origin sits a head's height below),
    // climbing up over it, shaking
    const climb = Math.max(0, t - leap[1]) * 0.1;
    const sc = 1 + TUNE.thimbleGrow + 0.15 * e;
    const target = this._tg || (this._tg = new THREE.Vector3());
    target.copy(cam.position).addScaledVector(f, 0.25 - climb * 0.25).addScaledVector(up, -HEAD_H * sc + climb - 0.02)
      .add(new THREE.Vector3((Math.random() - 0.5) * 0.012, (Math.random() - 0.5) * 0.012, (Math.random() - 0.5) * 0.012).multiplyScalar(k));
    this.doll.position.lerpVectors(K.from, target, e);
    this.doll.position.y += Math.sin(e * Math.PI) * 0.25;
    // facing you square on (your up is his up), rolling as he grips
    this.doll.quaternion.copy(cam.quaternion); // the camera looks down its -z, so his +z (his face) points back at you
    this.doll.rotateZ(Math.sin(t * 9) * 0.25 * e);
    this.doll.scale.setScalar(sc);
    this.headYaw = 0;
    this.clingPose(e);
    this.applyGlow(0.22 + 0.3 * e, 0.6 + 0.4 * Math.abs(Math.sin(t * 17)));
    this.key.rotation.z -= dt * 14;
    this.updateListeners(dt, 6);
    return this.worldPos;
  }
}

// A small wet lump: a sphere pushed in and out by a few fixed bumps.
function wetLump(r) {
  const g = new THREE.SphereGeometry(r, 14, 10), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + 0.18 * Math.sin(x / r * 5.1 + 1.3) * Math.sin(y / r * 4.3) + 0.1 * Math.sin(z / r * 7.7 + y / r * 2.1);
    p.setXYZ(i, x * k, y * k * 1.15, z * k * 0.8);
  }
  g.computeVertexNormals();
  return g;
}

// Crazed porcelain glaze: a fine network of hairline cracks, dirt settled into them, darker low down.
function crazingTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, 512, 256);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  x.lineCap = 'round';
  for (let i = 0; i < 220; i++) {
    let px = rnd() * 512, py = rnd() * 256, a = rnd() * Math.PI * 2;
    x.strokeStyle = `rgba(70,62,54,${0.25 + rnd() * 0.35})`;
    x.lineWidth = 0.6 + rnd() * 0.8;
    x.beginPath(); x.moveTo(px, py);
    for (let k = 0; k < 4 + rnd() * 6; k++) { a += (rnd() - 0.5) * 1.6; px += Math.cos(a) * (6 + rnd() * 14); py += Math.sin(a) * (6 + rnd() * 14); x.lineTo(px, py); }
    x.stroke();
  }
  const grime = x.createLinearGradient(0, 0, 0, 256);
  grime.addColorStop(0, 'rgba(0,0,0,0)'); grime.addColorStop(1, 'rgba(60,50,40,0.25)');
  x.fillStyle = grime; x.fillRect(0, 0, 512, 256);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

