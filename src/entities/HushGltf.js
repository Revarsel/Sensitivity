import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { revealMaterial, PAT } from '../render/RevealMaterial.js';
import { solveTwoBone } from './IK.js';
import { animateHush } from './HushModel.js';

// Mr. Hush built in Blender (tools/blender/hush.py -> public/models/hush.glb), loaded into the same
// shape as createHushModel() returns, so animateHush() drives it unchanged: the skeleton has the
// same bone names and parents as the old rig (plus knees), and every bone rests with no rotation.
// after() runs once animateHush has posed it: the bent arms, a paw planted flat on a door it is
// pushing (pose.doorPaw), and two-bone IK keeping the feet on the floor (the knees bend) and the paws
// above it.
// Materials are matched by name and replaced with the game's reveal shader (skinned), so he gets
// the same outlines and sound pulses as everything else.
const FOOT_H = 0.08, TIP_H = 0.03; // sole marker and paw-tip clearance above the floor
// pushing a door: the palm goes flat on the panel DOOR_IN m in from its free edge, DOOR_Y m up, pads
// upright; he leans into it (DOOR_LEAN rad) and turns a little toward that side
const DOOR_IN = 0.24, DOOR_Y = 1.18, DOOR_LEAN = 0.2, DOOR_TWIST = 0.12;
// checking hiding spots (pose.spot = { kind, x, z, face, t, dur }): the furniture's sizes (props.js
// wardrobe and bed) and each sequence's timing (s) and amounts. back: how far he steps back (m) so
// the doors clear him; fwd: back in as he stoops; stoop, bow, tilt, roll, nod: torso, neck and head
// (rad); kneel: hips down (m); sweep: the raking paw's side-to-side (m); pawOut: how far outside the
// footboard that paw stays (the arm is too thick for the 22 cm gap: the needles go under).
export const SPOT = {
  W: 1.1, D: 0.6, T: 0.04, L: 2.05, FOOT_Y: 0.6,
  wardrobe: { open: [0.4, 1.1], ang: 1.2, back: 0.38, lean: [1.1, 1.7], fwd: 0.0, kneel: 0.35, stoop: 0.62, bow: 0.5, tilt: 0.25 },
  closet: { open: [0.3, 0.95], ang: 1.4, back: 0.3, side: 0.34, lean: [0.9, 1.4], fwd: 0.0, kneel: 0.1, stoop: 0.15, bow: 0.15, tilt: 0.45 },
  bed: { down: 0.9, back: 0.3, kneel: 0.38, stoop: 0.75, bow: 0.45, roll: 0.9, nod: 0.0, sweep: 0.38, pawOut: 0.12 },
};
// asleep in his armchair (pose.sit, less as pose.stir rises): "robotic", stiff and still. Both forearms
// along the armrests (ARM: the house's stretched armchair, props.js armchair scaled 1.6 x 1.45,
// relative to where he sits), a little uneven: limp, pads up (the backs of the paws on the fabric: pads
// down would twist the wrist half a turn), his right paw lying on its armrest near the front, his left
// hanging over the front edge of its armrest (DRAPE: the back of the paw on the rounded corner).
// The breathing and idle sway of animateHush are held at a fixed slumped pose (POSE), the head lolled;
// every TICK s one joint snaps (in about 0.05 s) by up to TICK_AMP rad and holds, or snaps back.
export const SLEEP = {
  ARM: { x: 0.632, y: 0.71, z: 0.1 }, DRAPE: { y: 0.692, z: 0.312, n: [0, 0.707, 0.707] },
  POSE: { torsoX: -0.14, torsoY: 0.04, torsoZ: 0.1, neckX: 0.55, headX: 0.12, headY: 0.22, headZ: 0.62, jaw: 0.07 },
  TICK: [2.2, 5.5], TICK_AMP: 0.14,
};
// his set pieces as clips (tools/blender/anims/hush.json), each blended over the code's base pose by its
// pose channel: [clip, weight from the pose]. The base (animateHush) is computed with these channels at
// 0; looking toward sounds (pose.look), twitches, the ear, the jaw and all the IK stay code, on top.
export const CLIP_WEIGHTS = [
  ['asleep', (p) => p.sit || 0], ['stir', (p) => (p.sit || 0) * (p.stir || 0)], ['listen', (p) => p.listen || 0],
  ['grab', (p) => p.grab || 0], ['thrash', (p) => p.thrash || 0], ['stunned', (p) => p.stagger || 0],
];
const CLIP_CHANNELS = ['sit', 'stir', 'listen', 'grab', 'thrash', 'stagger', 'look'];
/** which kind of check a hiding spot gets */
export const spotKind = (spot) => (spot.under ? 'bed' : spot.kind || (spot.id === 'linen' ? 'closet' : 'wardrobe'));

/**
 * Where a paw plants on a door, in world space: { at (the contact point on the panel's face toward
 * `from`), n (the panel's normal, toward `from`) }. `door` is a Door (hinge, rotation, width, thick).
 */
export function doorContact(door, from, floorY = 0, out = { at: new THREE.Vector3(), n: new THREE.Vector3() }) {
  const r = door.rotation, sAlong = door.width - DOOR_IN;
  const ux = Math.cos(r), uz = -Math.sin(r);
  out.n.set(-uz, 0, ux);
  const px = door.hinge.x + ux * sAlong, pz = door.hinge.y + uz * sAlong;
  if (out.n.x * (from.x - px) + out.n.z * (from.z - pz) < 0) out.n.negate();
  out.at.set(px, floorY + DOOR_Y, pz).addScaledVector(out.n, door.thick / 2);
  return out;
}

export async function loadHushModel(url = 'models/hush.glb') {
  const gltf = await new GLTFLoader().loadAsync(url);
  const tint = 0xff8f86, skinned = true;
  const mats = {
    fur: revealMaterial({ color: 0xb09682, pattern: PAT.FUR, tint, skinned }),
    furDark: revealMaterial({ color: 0x7a6656, pattern: PAT.FUR, tint, skinned }),
    stain: revealMaterial({ color: 0x5c4838, pattern: PAT.FUR, tint, skinned }),
    patch: revealMaterial({ color: 0x9a8a78, pattern: PAT.FABRIC, tint, skinned }),
    stuffing: revealMaterial({ color: 0xc9c2b2, pattern: PAT.STUFFING, tint, skinned }),
    wet: revealMaterial({ color: 0x6a0e0a, pattern: PAT.BLOOD, tint: 0xffb0a8, scale: 2, skinned }),
    button: revealMaterial({ color: 0x34302c, pattern: PAT.PLAIN, tint, skinned }),
    thread: revealMaterial({ color: 0x1e1c1a, pattern: PAT.PLAIN, tint, skinned }),
    needle: revealMaterial({ color: 0xb8bcc0, pattern: PAT.METAL, tint: 0xffd0c8, skinned }),
    teeth: revealMaterial({ color: 0xcbc3b0, pattern: PAT.PLAIN, tint: 0xffd8d0, skinned }),
    gum: revealMaterial({ color: 0x5a0a0a, pattern: PAT.BLOOD, tint: 0xffb0a8, skinned }),
  };
  gltf.scene.traverse((o) => {
    o.frustumCulled = false;
    if (!o.isMesh) return;
    const swap = (m) => mats[m.name] || mats.fur;
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
  });
  const bone = (n) => {
    const b = gltf.scene.getObjectByName(n);
    if (!b) throw new Error('hush.glb has no bone ' + n);
    return b;
  };
  const root = new THREE.Group();
  root.name = 'hush';
  root.add(gltf.scene);
  // markers at the soles and the paw tips (where the limbs meet the floor), for IK
  const knees = [0, 1].map((i) => gltf.scene.getObjectByName('knee' + i) || null);
  const feet = knees.map((k) => { if (!k) return null; const f = new THREE.Object3D(); f.position.set(0, -0.33, 0.06); k.add(f); return f; });
  const tips = [0, 1].map((i) => {
    const paw = bone('paw' + i), t = new THREE.Object3D();
    t.position.copy(paw.position).normalize().multiplyScalar(0.2); // on along the forearm, past the paw
    paw.add(t);
    return t;
  });
  // each paw's rest frame (bones rest unrotated, so these are model axes): the needles point along the
  // forearm (fingers), the pads face forward (palm); and how far the paw (needles included) reaches
  // out on the palm side of its bone, measured from the mesh, so a planted palm touches and no more
  const skinMeshes = [];
  gltf.scene.traverse((o) => { if (o.isSkinnedMesh) skinMeshes.push(o); });
  const pawFrame = [0, 1].map((i) => {
    const paw = bone('paw' + i);
    const finger = paw.position.clone().normalize(); // the paw bone sits at the end of the forearm
    const palm = new THREE.Vector3(0, 0, 1).addScaledVector(finger, -finger.z).normalize();
    const rest = new THREE.Vector3();
    paw.updateWorldMatrix(true, false);
    gltf.scene.updateWorldMatrix(true, true);
    const sceneInv = gltf.scene.matrixWorld.clone().invert();
    rest.setFromMatrixPosition(paw.matrixWorld).applyMatrix4(sceneInv);
    let reach = 0.08, along = 0, backReach = 0.05, backAlong = 0;
    const v = new THREE.Vector3();
    for (const sm of skinMeshes) {
      const bi = sm.skeleton.bones.indexOf(paw), pos = sm.geometry.attributes.position, si = sm.geometry.attributes.skinIndex, sw = sm.geometry.attributes.skinWeight;
      if (bi < 0) continue;
      for (let k = 0; k < pos.count; k++) {
        let w = 0;
        for (let j = 0; j < 4; j++) if (si.getComponent(k, j) === bi) w += sw.getComponent(k, j);
        if (w < 0.95) continue; // (only what moves rigidly with the paw: blended skin near the wrist lags when it bends)
        v.fromBufferAttribute(pos, k).applyMatrix4(sm.matrixWorld).applyMatrix4(sceneInv).sub(rest);
        const dp = v.dot(palm);
        if (dp > reach) { reach = dp; along = v.dot(finger); }
        if (-dp > backReach) { backReach = -dp; backAlong = v.dot(finger); }
      }
    }
    // the skin the paw moves at all (for the exact contact while planted, below)
    const verts = [];
    for (const sm of skinMeshes) {
      const bi = sm.skeleton.bones.indexOf(paw), si = sm.geometry.attributes.skinIndex, sw = sm.geometry.attributes.skinWeight;
      if (bi < 0) continue;
      for (let k = 0; k < si.count; k++) {
        let w = 0;
        for (let j = 0; j < 4; j++) if (si.getComponent(k, j) === bi) w += sw.getComponent(k, j);
        if (w > 0.15) verts.push(sm, k);
      }
    }
    return { finger, palm, reach, along, backReach, backAlong, verts };
  });
  const skeletons = [...new Set(skinMeshes.map((sm) => sm.skeleton))];
  // each foot's skin (moved by the knee bone, below the shin), to keep the posed foot out of the floor
  const footVerts = [0, 1].map((i) => {
    const kb = gltf.scene.getObjectByName('knee' + i), out = [];
    if (!kb) return out;
    kb.updateWorldMatrix(true, false);
    const ky = new THREE.Vector3().setFromMatrixPosition(kb.matrixWorld).y, v = new THREE.Vector3();
    for (const sm of skinMeshes) {
      const bi = sm.skeleton.bones.indexOf(kb), si = sm.geometry.attributes.skinIndex, sw = sm.geometry.attributes.skinWeight, pos = sm.geometry.attributes.position;
      if (bi < 0) continue;
      for (let k = 0; k < si.count; k++) {
        let w = 0;
        for (let j = 0; j < 4; j++) if (si.getComponent(k, j) === bi) w += sw.getComponent(k, j);
        if (w > 0.5 && v.fromBufferAttribute(pos, k).applyMatrix4(sm.matrixWorld).y < ky - 0.2) out.push(sm, k);
      }
    }
    return out;
  });
  const legs = [bone('leg0'), bone('leg1')], arms = [0, 1].map((i) => ({ shoulder: bone('shoulder' + i), elbow: bone('elbow' + i), paw: bone('paw' + i) }));
  const earR = bone('earR');
  const v = new THREE.Vector3(), pole = new THREE.Vector3(), fwd = new THREE.Vector3();
  const jaw = bone('jaw');
  const torso = bone('torso'), contact = { at: new THREE.Vector3(), n: new THREE.Vector3() };
  const _q0 = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
  const _mA = new THREE.Matrix4(), _mB = new THREE.Matrix4(), _wq = new THREE.Quaternion(), _pq = new THREE.Quaternion();
  const _f = new THREE.Vector3(), _p = new THREE.Vector3(), _x = new THREE.Vector3(), _t = new THREE.Vector3(), _side = new THREE.Vector3();
  // plant paw i flat on a surface: two-bone IK puts the wrist where the palm meets it, the paw turned
  // so its palm faces the surface (at: a point on it, n: its normal, toward him) and its needles point
  // along `fingers` (world); blended in by w (0..1). Returns the weight actually used.
  const planted = [0, 0]; // this frame's plant weight per arm
  const _g2 = new THREE.Vector3();
  // The paw is turned from how the forearm lies by the least rotation that puts its palm on the
  // surface, then twisted toward `fingers` by at most maxTwist: a wrist twisted further collapses (the
  // skin round it blends the forearm and the paw), so the needles only lean the wanted way.
  const _c = new THREE.Vector3(), _fNow = new THREE.Vector3(), _qA = new THREE.Quaternion(), _qT = new THREE.Quaternion();
  const plantPaw = (i, at, n, fingers, w, elbowOut = 0.7, elbowBack = 0, maxTwist = 0.5, back = false) => {
    const A = arms[i], F = pawFrame[i], chain = [A.shoulder, A.elbow, A.paw];
    chain.forEach((b, k) => _q0[k].copy(b.quaternion));
    root.updateWorldMatrix(true, true);
    _side.set(i === 0 ? -1 : 1, 0, 0).applyQuaternion(root.getWorldQuaternion(_wq));
    // (back: the back of the paw on the surface, pads up)
    _p.copy(n).negate();
    const R = back ? F.backReach : F.reach, AL = back ? F.backAlong : F.along;
    _f.copy(fingers).addScaledVector(_p, -fingers.dot(_p)).normalize(); // wanted needle direction, on the surface
    // the wrist: back off the surface by the paw's reach on that side, and down by where that is
    let corr = 0;
    _fNow.copy(_f);
    const wrist = _t.copy(at).addScaledVector(n, R).addScaledVector(_fNow, -AL);
    // out of reach (a door swinging away from it), the paw lets go and the arm drops back
    const sh = A.shoulder.getWorldPosition(pole), len = A.elbow.position.length() + A.paw.position.length();
    w *= THREE.MathUtils.smoothstep(len * 1.06 - sh.distanceTo(wrist), 0, len * 0.1);
    m.lastPlant = { stretch: sh.distanceTo(wrist) / len, w }; // (for checks: 1 = arm straight)
    if (w <= 0) return 0;
    const poleAt = pole.clone().addScaledVector(_side, elbowOut).add(new THREE.Vector3(0, -0.5, 0)); // the elbow out and down
    if (elbowBack) poleAt.addScaledVector(_g2.set(0, 0, 1).applyQuaternion(root.getWorldQuaternion(_wq)), -elbowBack);
    // solve, turn the paw, then measure the posed skin against the surface (the skin round the wrist
    // bends with both bones, so the rest-pose measure is only a first guess) and correct: flat on, not in
    for (let it = 0; it < 4; it++) {
      wrist.copy(at).addScaledVector(n, R + corr).addScaledVector(_fNow, -AL);
      solveTwoBone(A.shoulder, A.elbow, A.paw, wrist, poleAt);
      A.paw.parent.getWorldQuaternion(_pq);
      _x.copy(F.palm).multiplyScalar(back ? -1 : 1).applyQuaternion(_pq);
      _qA.setFromUnitVectors(_x, _p).multiply(_pq); // that side onto the surface by the least turn
      _x.copy(F.finger).applyQuaternion(_qA);
      const ang = THREE.MathUtils.clamp(Math.atan2(_c.crossVectors(_x, _f).dot(_p), _x.dot(_f)), -maxTwist, maxTwist);
      _qT.setFromAxisAngle(_p, ang).multiply(_qA);
      _fNow.copy(F.finger).applyQuaternion(_qT);
      A.paw.quaternion.copy(_pq.invert().multiply(_qT));
      A.paw.updateWorldMatrix(false, true);
      if (it === 3) break;
      for (const sk of skeletons) sk.update();
      let near = Infinity;
      for (let k = 0; k < F.verts.length; k += 2) {
        const sm = F.verts[k];
        sm.getVertexPosition(F.verts[k + 1], _x).applyMatrix4(sm.matrixWorld);
        near = Math.min(near, _x.sub(at).dot(n));
      }
      corr -= near;
    }
    if (w < 1) chain.forEach((b, k) => b.quaternion.copy(_q0[k].slerp(b.quaternion.clone(), w)));
    A.paw.updateWorldMatrix(false, true);
    planted[i] = w;
    return w;
  };
  const _up = new THREE.Vector3(0, 1, 0), _fing = new THREE.Vector3();
  // a door: flat on the panel near its free edge, pads upright (a touch out to his side)
  const plantDoor = (i, door, w) => {
    root.updateWorldMatrix(true, true);
    const me = root.getWorldPosition(new THREE.Vector3());
    doorContact(door, me, me.y, contact);
    _side.set(i === 0 ? -1 : 1, 0, 0).applyQuaternion(root.getWorldQuaternion(_wq));
    _fing.copy(_up).addScaledVector(_side, 0.3);
    return plantPaw(i, contact.at, contact.n, _fing, w);
  };

  // ---- checking a hiding spot (pose.spot, from MrHush's 'check' state or the viewer): a short
  // sequence per kind, its targets taken from the spot's own geometry (spotFrame: where the furniture
  // stands and which way it faces). It also says how far the wardrobe doors are open (m.spotDoors), for
  // whoever draws them.
  const sc = { c: new THREE.Vector3(), r: new THREE.Vector3(), f: new THREE.Vector3(), floor: 0 };
  const local = (x, y, z, out = new THREE.Vector3()) => out.copy(sc.c).addScaledVector(sc.r, x).addScaledVector(sc.f, z).setY(sc.floor + y);
  const ss = (a, b, t) => THREE.MathUtils.smoothstep(t, a, b);
  const spotDoors = [0, 0], scene = gltf.scene;
  const bones = { hips: bone('hips'), neck: bone('neck'), head: bone('head') };
  const _a = new THREE.Vector3(), _n = new THREE.Vector3(), _g = new THREE.Vector3();
  // a wardrobe door's grip point (on its face, near the free edge) and outward normal, open by ang
  const doorGrip = (s, ang, y, out, nOut) => {
    const u = new THREE.Vector3().addScaledVector(sc.r, -s * Math.cos(ang)).addScaledVector(sc.f, Math.sin(ang));
    nOut.copy(sc.r).multiplyScalar(s * Math.sin(ang)).addScaledVector(sc.f, Math.cos(ang));
    // (hinged on its middle line, SPOT.T thick: the grip is on its outer face)
    local(s * SPOT.W / 2, y, SPOT.D / 2 - SPOT.T / 2, out).addScaledVector(u, SPOT.W / 2 - 0.1).addScaledVector(nOut, SPOT.T / 2);
    return out;
  };
  const spotPose = (sp) => {
    const t = sp.t, dur = sp.dur, k = sp.kind;
    sc.c.set(sp.x, 0, sp.z);
    sc.r.set(Math.cos(sp.face), 0, -Math.sin(sp.face));
    sc.f.set(Math.sin(sp.face), 0, Math.cos(sp.face));
    sc.floor = root.getWorldPosition(v).y;
    const inW = ss(0, 0.35, t) * (1 - ss(dur - 0.4, dur, t)); // in at the start, out at the end
    // which of his arms is on the spot's +x side (he faces it, so his right is its left)
    root.updateWorldMatrix(true, true);
    _side.set(1, 0, 0).applyQuaternion(root.getWorldQuaternion(_wq));
    const armPlus = _side.dot(sc.r) > 0 ? 1 : 0;
    const P = SPOT[k];
    if (k === 'wardrobe' || k === 'closet') {
      // doors: opened over [P.open], held, shut again over the last 0.5 s
      // he takes his head out first (over 0.4 s), then shuts them over the last 0.45 s
      const shut = ss(dur - 0.5, dur - 0.05, t);
      const open = ss(P.open[0], P.open[1], t) * (1 - shut) * P.ang;
      const lean = ss(P.lean[0], P.lean[1], t) * (1 - ss(dur - 0.95, dur - 0.55, t));
      // he steps back out of the doors' swing as he starts to open them, and only steps in again once
      // they are shut
      const back = P.back * ss(P.open[0] - 0.3, P.open[0] + 0.3, t) * (1 - ss(dur - 0.12, dur, t)) - lean * P.fwd;
      scene.position.z -= back;
      bones.hips.position.y -= lean * P.kneel; // (the knees bend: leg IK below)
      torso.rotation.x += lean * P.stoop;
      bones.neck.rotation.x += lean * P.bow;
      bones.head.rotation.z += lean * P.tilt;
      if (k === 'wardrobe') {
        spotDoors[0] = spotDoors[1] = open;
        for (const s of [-1, 1]) {
          const i = s > 0 ? armPlus : 1 - armPlus;
          doorGrip(s, open, 1.1, _a, _n);
          plantPaw(i, _a, _n, _up, inW); // (holds on while it shuts them again)
        }
      } else {
        // the linen closet: one door, opened with the paw on that side, which lets go and reaches in to
        // rummage, then comes out and shuts it; the other paw leans flat on the shut door. His head
        // stays out, tilted toward the gap, sniffing.
        const s = 1, i = armPlus;
        spotDoors[0] = 0; spotDoors[1] = open;
        // a side-step toward the shut half, so his reaching shoulder lines up with the open one
        scene.position.x += (armPlus ? -1 : 1) * P.side * ss(P.open[0] - 0.3, P.open[0] + 0.3, t) * (1 - ss(dur - 0.12, dur, t));
        const inside = ss(P.lean[0], P.lean[1], t) * (1 - ss(dur - 1.0, dur - 0.6, t));
        doorGrip(s, open, 1.1, _a, _n);
        local(0.2 + Math.sin(t * 3.1) * 0.1, 1.2 + Math.sin(t * 4.3) * 0.06, -0.02 + Math.cos(t * 3.1) * 0.1, _g);
        // from the door's outer face round its free edge (not through it), then in
        const edge = _g2.copy(_a).addScaledVector(_n, 0.12).add(_x.copy(sc.r).multiplyScalar(-s * 0.05)).addScaledVector(sc.f, 0.12);
        if (inside < 0.5) _a.lerp(edge, inside * 2); else _a.copy(edge).lerp(_g, inside * 2 - 1);
        _n.lerp(_up, inside).normalize();
        _fing.copy(_up).lerp(_x.copy(sc.f).negate(), inside).normalize();
        plantPaw(i, _a, _n, _fing, inW, 0.5 - 0.45 * inside); // (elbow in, reaching inside)
        local(-0.28, 1.2, SPOT.D / 2, _g);
        plantPaw(1 - i, _g, sc.f, _up, inW * ss(P.open[0], P.open[1], t));
        bones.head.rotation.y += (i === 0 ? -1 : 1) * 0.35 * lean; // a look toward the gap
      }
    } else if (k === 'bed') {
      // kneels (the knees bend by the leg IK below), gets his head down sideways to the floor to look
      // under, one paw flat on the floor raking its needles through the gap, the other on the footboard
      const down = ss(0, P.down, t) * (1 - ss(dur - 0.6, dur, t));
      scene.position.z -= P.back * down;
      bones.hips.position.y -= P.kneel * down;
      torso.rotation.x += P.stoop * down;
      bones.neck.rotation.x += P.bow * down;
      bones.head.rotation.z += P.roll * down;
      bones.head.rotation.x += P.nod * down;
      const sweep = Math.sin((t - P.down) * 2.4) * P.sweep;
      const iSweep = armPlus, iRest = 1 - armPlus;
      local(sweep, 0, SPOT.L / 2 + P.pawOut, _a);
      _fing.copy(sc.f).negate();
      plantPaw(iSweep, _a, _up, _fing, down * inW, 0.5, 0.6); // (the elbow back toward him, clear of the footboard)
      local(-0.98, 0, SPOT.L / 2 + 0.12, _g); // the other paw flat on the floor by the bed's corner
      plantPaw(iRest, _g, _up, _fing, down * inW, 0.6);
    }
  };

  // after animateHush: this model's own touches, then keep feet on and paws above the floor
  // ---- the clips: each track evaluated straight from its keyframes (no mixer: a clip only moves the
  // bones it has, the rest keep the code's pose)
  const clips = {};
  for (const c of gltf.animations || []) {
    const tracks = [];
    for (const t of c.tracks) {
      const [node, prop] = t.name.split('.');
      const b = gltf.scene.getObjectByName(node);
      if (b && (prop === 'quaternion' || prop === 'position')) tracks.push({ b, prop, it: t.createInterpolant(), n: prop === 'quaternion' ? 4 : 3 });
    }
    clips[c.name] = { duration: c.duration, tracks };
  }
  const _cq = new THREE.Quaternion(), _cv = new THREE.Vector3();
  const applyClip = (name, time, w) => {
    const C = clips[name];
    if (!C || w <= 0) return;
    const t = ((time % C.duration) + C.duration) % C.duration;
    for (const k of C.tracks) {
      const r = k.it.evaluate(t);
      if (k.prop === 'quaternion') k.b.quaternion.slerp(_cq.set(r[0], r[1], r[2], r[3]), Math.min(1, w));
      else k.b.position.lerp(_cv.set(r[0], r[1], r[2]), Math.min(1, w));
    }
  };
  const clipsOn = () => !m.sampling && Object.keys(clips).length > 0;

  // ---- asleep (see SLEEP)
  const sleepTick = { t: 1.5, cur: {}, target: {} };
  const TICK_JOINTS = ['headX', 'headY', 'headZ', 'neckX', 'jaw', 'paw0', 'paw1', 'paw0', 'paw1'];
  const _lap = new THREE.Vector3(), _fw = new THREE.Vector3(), _n2 = new THREE.Vector3();
  const sleepPose = (sw, dt) => {
    const P = SLEEP.POSE, T = sleepTick;
    // a tick: one joint snaps to a new small angle and holds, or snaps back to where it was
    if ((T.t -= dt) <= 0) {
      T.t = SLEEP.TICK[0] + Math.random() * (SLEEP.TICK[1] - SLEEP.TICK[0]);
      const j = TICK_JOINTS[Math.floor(Math.random() * TICK_JOINTS.length)];
      T.target[j] = T.target[j] && Math.random() < 0.6 ? 0 : (Math.random() < 0.5 ? -1 : 1) * SLEEP.TICK_AMP * (0.5 + Math.random() * 0.5);
    }
    for (const j of TICK_JOINTS) {
      const c = T.cur[j] || 0, g = T.target[j] || 0;
      T.cur[j] = c + (g - c) * Math.min(1, dt * 45); // snap, no ease-out
    }
    const tk = (j) => (m.sampling ? 0 : T.cur[j] || 0) * sw;
    const L = THREE.MathUtils.lerp;
    // held still at a slumped pose (no breathing, no sway): the asleep clip's pose (this is what it was
    // first sampled from, and the fallback without clips)
    if (!clipsOn()) {
      torso.rotation.x = L(torso.rotation.x, P.torsoX, sw);
      torso.rotation.y = L(torso.rotation.y, P.torsoY, sw);
      torso.rotation.z = L(torso.rotation.z, P.torsoZ, sw);
      bones.neck.rotation.x = L(bones.neck.rotation.x, P.neckX, sw);
      bones.head.rotation.x = L(bones.head.rotation.x, P.headX, sw);
      bones.head.rotation.y = L(bones.head.rotation.y, P.headY, sw);
      bones.head.rotation.z = L(bones.head.rotation.z, P.headZ, sw);
      jaw.rotation.x = L(jaw.rotation.x, P.jaw, sw);
    }
    if (m.sampling) return;
    bones.neck.rotation.x += tk('neckX');
    bones.head.rotation.x += tk('headX');
    bones.head.rotation.y += tk('headY');
    bones.head.rotation.z += tk('headZ');
    jaw.rotation.x += tk('jaw');
    root.updateWorldMatrix(true, true);
    _fw.set(0, 0, 1).applyQuaternion(root.getWorldQuaternion(_wq));
    // his right (the -x side): flat on the armrest near its front, the forearm along it, elbow back
    root.localToWorld(_a.set(-SLEEP.ARM.x, SLEEP.ARM.y, SLEEP.ARM.z));
    plantPaw(0, _a, _up, _fw, sw, 0.1, 0.7, 0.5, true);
    // his left: draped over the armrest's rounded front edge, needles hanging down
    root.localToWorld(_lap.set(SLEEP.ARM.x, SLEEP.DRAPE.y, SLEEP.DRAPE.z));
    _n2.set(...SLEEP.DRAPE.n).applyQuaternion(_wq);
    _fing.set(0, -0.7, 0.7).applyQuaternion(_wq);
    plantPaw(1, _lap, _n2, _fing, sw, 0.1, 0.7, 0.5, true);
    // the paws' own ticks (after the plant: the needles lift off and settle)
    arms[0].paw.rotation.x += tk('paw0');
    arms[1].paw.rotation.x += tk('paw1');
  };

  const after = (dt = 1 / 60, time = 0) => {
    scene.position.set(0, 0, 0);
    planted[0] = planted[1] = 0;
    spotDoors[0] = spotDoors[1] = 0;
    // the torn ear already hangs as low as it goes: it only swings up and out from there (the build
    // checks it clear of the skull from -0.06 to +0.4)
    earR.rotation.z = THREE.MathUtils.clamp((earR.rotation.z + 0.45) * 0.5, -0.05, 0.4);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      // start each frame clean: animateHush never sets these, and last frame's IK may have
      if (knees[i]) knees[i].rotation.set(0, 0, 0);
      legs[i].rotation.y = 0;
      arms[i].shoulder.rotation.y = 0;
      arms[i].elbow.rotation.y = 0; arms[i].elbow.rotation.z = 0;
      arms[i].paw.rotation.y = 0;
      arms[i].elbow.rotation.x -= 0.25;          // the arms hang and swing bent
      arms[i].shoulder.rotation.z -= side * 0.08; // (the model's arms rest angled out; bring them in a little)
    }
    // the set-piece clips over the base, then the code layers (looking toward sounds, then the IK)
    if (clipsOn()) {
      for (const [name, wf] of CLIP_WEIGHTS) applyClip(name, time, wf(m.pose));
      bones.head.rotation.y += m.pose.look || 0;
      if (m.clipOnly) return; // (for checks: the clips alone, no code layers)
    }
    // a door being pushed (MrHush.openDoors in the game, the viewer's demo): lean in, plant the paw
    const dp = m.pose.doorPaw;
    if (dp && dp.w > 0) {
      const side = dp.arm === 0 ? -1 : 1;
      torso.rotation.x += DOOR_LEAN * dp.w;
      torso.rotation.y += side * DOOR_TWIST * dp.w;
      plantDoor(dp.arm, dp.door, dp.w);
    }
    if (m.pose.spot) spotPose(m.pose.spot);
    const sw = (m.pose.sit || 0) * (1 - (m.pose.stir || 0));
    if (sw > 0.01) sleepPose(sw, dt);
    if (m.sampling) return; // (sampling the code's pose for a clip: no IK)
    root.updateWorldMatrix(true, true);
    const floor = root.getWorldPosition(v).y;
    fwd.set(0, 0, 1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
    for (let i = 0; i < 2; i++) {
      // legs: a foot pushed below the floor (hips dropping in a doorway, a hunch) bends the knee instead
      if (knees[i] && feet[i]) {
        const f = feet[i].getWorldPosition(new THREE.Vector3());
        if (f.y < floor + FOOT_H) {
          f.y = floor + FOOT_H;
          knees[i].getWorldPosition(pole).addScaledVector(fwd, 1);
          solveTwoBone(legs[i], knees[i], feet[i], f, pole);
          // the bent knee tips the foot (no ankle): lift it until its lowest point just meets the floor
          for (let it = 0; it < 2; it++) {
            for (const sk of skeletons) sk.update();
            let low = Infinity;
            const FV = footVerts[i];
            for (let k = 0; k < FV.length; k += 2) low = Math.min(low, FV[k].getVertexPosition(FV[k + 1], _x).applyMatrix4(FV[k].matrixWorld).y);
            if (low >= floor - 0.003) break;
            f.y += floor - low;
            knees[i].getWorldPosition(pole).addScaledVector(fwd, 1);
            solveTwoBone(legs[i], knees[i], feet[i], f, pole);
          }
        }
      }
      // arms: a paw that would go through the floor stops on it, the elbow bending out and back. A paw
      // letting go of the floor (partly planted) is measured by its skin, as the plant does
      if (planted[i] > 0 && planted[i] < 0.999) {
        for (let it = 0; it < 2; it++) {
          for (const sk of skeletons) sk.update();
          let low = Infinity;
          const PV = pawFrame[i].verts;
          for (let k = 0; k < PV.length; k += 2) low = Math.min(low, PV[k].getVertexPosition(PV[k + 1], _x).applyMatrix4(PV[k].matrixWorld).y);
          if (low >= floor - 0.003) break;
          const paw = arms[i].paw.getWorldPosition(new THREE.Vector3());
          paw.y += floor - low;
          arms[i].elbow.getWorldPosition(pole).addScaledVector(fwd, -1).add(new THREE.Vector3((i === 0 ? -1 : 1) * 0.5, 0, 0));
          const q = arms[i].paw.getWorldQuaternion(new THREE.Quaternion());
          solveTwoBone(arms[i].shoulder, arms[i].elbow, arms[i].paw, paw, pole);
          arms[i].paw.parent.getWorldQuaternion(_pq);
          arms[i].paw.quaternion.copy(_pq.invert().multiply(q)); // (keeps its orientation)
          arms[i].paw.updateWorldMatrix(false, true);
        }
        continue;
      }
      const t = tips[i].getWorldPosition(new THREE.Vector3());
      if (planted[i] < 0.999 && t.y < floor + TIP_H) { // (a paw only partly planted, letting go, too)
        const paw = arms[i].paw.getWorldPosition(new THREE.Vector3());
        paw.y += floor + TIP_H - t.y;
        arms[i].elbow.getWorldPosition(pole).addScaledVector(fwd, -1).add(new THREE.Vector3((i === 0 ? -1 : 1) * 0.5, 0, 0));
        solveTwoBone(arms[i].shoulder, arms[i].elbow, arms[i].paw, paw, pole);
      }
    }
  };
  // one frame: the code's base pose (set-piece channels at 0), then the clips and code layers (after)
  const animate = (dt, time, phase) => {
    const P = m.pose;
    if (!clipsOn()) { animateHush(m, dt, time, phase); after(dt, time); return; }
    const keep = {};
    for (const k of CLIP_CHANNELS) { keep[k] = P[k]; P[k] = 0; }
    animateHush(m, dt, time, phase);
    Object.assign(P, keep);
    after(dt, time);
  };
  const m = {
    after, animate, clips, knees, feet, pawFrame, spotDoors,
    root, hips: bone('hips'), torso: bone('torso'), neck: bone('neck'), head: bone('head'), jaw, earR,
    legs, arms,
    eyes: [], glints: [], tufts: [], mats,
    pose: { walk: 0, speed: 0, listen: 0, hunch: 0, sit: 0, grab: 0, jaw: 0, stagger: 0, look: 0, reach: 0, turn: 0, sniff: 0, stir: 0, squeeze: 0, doorPaw: null, spot: null },
  };
  return m;
}
