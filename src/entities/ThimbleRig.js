import * as THREE from 'three';
import { solveTwoBone } from './IK.js';

// The Blender doll's animation on top of Thimble.pose()'s joint angles: hands placed on things (two-bone
// IK to the wrist, then the hand turned at its wrist bone), legs aimed by the hip and knee, and a crawl
// whose hands and knees stay planted on the floor while they bear weight.
//
// Everything is in the world (targets come from the chair or the floor), so it works whatever the
// doll's position, yaw and size (he grows as he gets restless).

const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);
const lerp = THREE.MathUtils.lerp;
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const CLEAR = 0.005; // a hand's clearance over a surface (its fingers curl a little toward it)

// the crawl: the gait advances with the distance he actually moves (so his hands and knees never slide,
// and stop when he does). Diagonal pairs swing together. Neutral contacts in his own space (unscaled).
export const CRAWL = {
  STRIDE: 0.16,     // metres moved per gait cycle
  SWING: 0.4,       // part of the cycle a limb is in the air
  LIFT_HAND: 0.035, LIFT_KNEE: 0.02,
  LIFT: 0.14,       // torso pivot above his origin while crawling (hips low enough for the knees to reach the floor)
  HAND: [-0.125, 0.26], KNEE: [-0.05, 0.0], // [x (his left, mirrored for the right), z forward]; knees under the hips (the thigh swings least, so the hips bob least)
  KNEE_H: 0.034,    // the knee joint's height over the floor (the bent knee's own thickness)
  SHIN_UP: 0.1,     // the shins angle up behind him (feet in the air)
  OFFSET: [0, 0.5, 0.5, 0], // gait phase: left hand, right hand, left knee, right knee
};

/**
 * @param {object} parts Thimble's parts (torso, neck, head, arms[{sh, el, hd, s}], legs[{hp, kn, s}])
 * @param {THREE.Object3D} doll his root group
 * @param {THREE.SkinnedMesh[]} meshes the skinned meshes (to measure the hands)
 */
export function createThimbleRig(parts, doll, meshes) {
  const { arms, legs } = parts;
  // each hand's rest frame (bones rest unrotated: model axes): fingers along the forearm, palm back;
  // and how far the hand reaches out on its palm and back sides, measured from the mesh
  const hands = arms.map((a) => {
    const finger = a.hd.position.clone().normalize();
    // (his palms face back at rest, toward his body: the front of the hand is its back)
    const palm = new THREE.Vector3(0, 0, -1).addScaledVector(finger, finger.z).normalize();
    a.hd.updateWorldMatrix(true, false);
    const inv = doll.matrixWorld.clone().invert(), rest = new THREE.Vector3().setFromMatrixPosition(a.hd.matrixWorld).applyMatrix4(inv);
    let reach = 0.006, along = 0.03, back = 0.006, backAlong = 0.03;
    for (const sm of meshes) {
      const bi = sm.skeleton.bones.indexOf(a.hd), si = sm.geometry.attributes.skinIndex, sw = sm.geometry.attributes.skinWeight, pos = sm.geometry.attributes.position;
      if (bi < 0) continue;
      for (let k = 0; k < pos.count; k++) {
        let w = 0;
        for (let j = 0; j < 4; j++) if (si.getComponent(k, j) === bi) w += sw.getComponent(k, j);
        if (w < 0.95) continue;
        _v.fromBufferAttribute(pos, k).applyMatrix4(sm.matrixWorld).applyMatrix4(inv).sub(rest);
        const d = _v.dot(palm);
        if (d > reach) { reach = d; along = _v.dot(finger); }
        if (-d > back) { back = -d; backAlong = _v.dot(finger); }
      }
    }
    return { finger, palm, reach, along, back, backAlong };
  });
  const knee = legs.map((l) => l.kn), ankle = legs.map((l) => { const o = new THREE.Object3D(); o.position.set(0, -0.165, 0); l.kn.add(o); return o; });

  const fwd = new THREE.Vector3(), side = new THREE.Vector3();
  const frame = () => {
    doll.updateWorldMatrix(true, true);
    doll.getWorldQuaternion(_q);
    fwd.set(0, 0, 1).applyQuaternion(_q);
    side.set(1, 0, 0).applyQuaternion(_q);
  };

  // put hand i flat on a surface (point `at`, normal `n` toward him), fingers toward `fingers`, blended by
  // w; the elbow toward `pole` (world)
  const _p = new THREE.Vector3(), _f = new THREE.Vector3(), _c = new THREE.Vector3(), _x = new THREE.Vector3();
  const _q0 = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
  // (lockQ: a world orientation to keep the hand in, e.g. while it bears weight: then it does not turn
  // at all as the arm moves over it.) Returns the hand's world orientation.
  const placeHand = (i, at, n, fingers, pole, w = 1, maxTwist = 0.6, lockQ = null) => {
    if (w <= 0) return null;
    const A = arms[i], H = hands[i], chain = [A.sh, A.el, A.hd];
    chain.forEach((b, k) => _q0[k].copy(b.quaternion));
    _p.copy(n).negate(); // the palm goes this way
    _f.copy(fingers).addScaledVector(_p, -fingers.dot(_p)).normalize();
    const s = doll.scale.x;
    let fNow = lockQ ? H.finger.clone().applyQuaternion(lockQ) : _f.clone(), handQ = null;
    const wrist = new THREE.Vector3();
    for (let it = 0; it < 3; it++) {
      wrist.copy(at).addScaledVector(n, (H.reach + CLEAR) * s).addScaledVector(fNow, -H.along * s);
      solveTwoBone(A.sh, A.el, A.hd, wrist, pole);
      // the hand: the least turn from the forearm that lays the palm on it, then a little twist toward fingers
      A.hd.parent.getWorldQuaternion(_q);
      _x.copy(H.palm).applyQuaternion(_q);
      _q2.setFromUnitVectors(_x, _p).multiply(_q);
      _x.copy(H.finger).applyQuaternion(_q2);
      const ang = THREE.MathUtils.clamp(Math.atan2(_c.crossVectors(_x, _f).dot(_p), _x.dot(_f)), -maxTwist, maxTwist);
      const qh = lockQ ? lockQ.clone() : new THREE.Quaternion().setFromAxisAngle(_p, ang).multiply(_q2);
      handQ = qh;
      fNow = H.finger.clone().applyQuaternion(qh);
    }
    // a last pass: the wrist from the hand's final orientation, then the hand set to it (so where it is
    // and how it lies agree: else the first frame of a landing jumps)
    wrist.copy(at).addScaledVector(n, (H.reach + CLEAR) * s).addScaledVector(fNow, -H.along * s);
    solveTwoBone(A.sh, A.el, A.hd, wrist, pole);
    A.hd.parent.getWorldQuaternion(_q);
    A.hd.quaternion.copy(_q.invert().multiply(handQ));
    A.hd.updateWorldMatrix(false, true);
    if (w < 1) chain.forEach((b, k) => b.quaternion.copy(_q0[k].slerp(b.quaternion.clone(), w)));
    return handQ;
  };
  // turn `bone` so that its child point `from` (world) points at `to` (world)
  const aim = (bone, from, to, w = 1) => {
    bone.getWorldPosition(_v);
    const a = from.clone().sub(_v).normalize(), b = to.clone().sub(_v).normalize();
    _q.setFromUnitVectors(a, b);
    bone.getWorldQuaternion(_q2);
    const want = _q.multiply(_q2);
    bone.parent.getWorldQuaternion(_q2);
    const local = _q2.invert().multiply(want);
    bone.quaternion.slerp(local, w);
    bone.updateWorldMatrix(false, true);
  };
  // a leg kneeling: the knee to `k` (world), the shin raised behind it, foot up (a shin lying flat
  // tips the rigid shoe's toes down through the floor)
  // The knee keeps the target's spot exactly (side to side and front to back: it never slides); its
  // height is where the thigh's length puts it over that spot, never below the target (the floor).
  const kneel = (i, k, w = 1) => {
    const L = legs[i];
    const hp = L.hp.getWorldPosition(new THREE.Vector3()), len = L.kn.position.length() * doll.scale.x;
    const h = Math.hypot(hp.x - k.x, hp.z - k.z);
    const kk = k.clone();
    if (h < len) kk.y = Math.max(k.y, hp.y - Math.sqrt(len * len - h * h));
    aim(L.hp, L.kn.getWorldPosition(new THREE.Vector3()), kk, w);
    const kp = L.kn.getWorldPosition(new THREE.Vector3());
    const foot = kp.clone().addScaledVector(fwd, -0.13 * doll.scale.x).addScaledVector(UP, CRAWL.SHIN_UP * doll.scale.x);
    aim(L.kn, ankle[i].getWorldPosition(new THREE.Vector3()), foot, w);
  };
  // a foot on the floor (standing or squatting): two-bone IK, the knee forward
  const foot = (i, at, w = 1) => {
    const L = legs[i];
    const pole = L.kn.getWorldPosition(new THREE.Vector3()).addScaledVector(fwd, 0.5);
    const q0 = [L.hp.quaternion.clone(), L.kn.quaternion.clone()];
    solveTwoBone(L.hp, L.kn, ankle[i], at, pole);
    if (w < 1) { L.hp.quaternion.copy(q0[0].slerp(L.hp.quaternion.clone(), w)); L.kn.quaternion.copy(q0[1].slerp(L.kn.quaternion.clone(), w)); }
    L.kn.updateWorldMatrix(false, true);
  };
  const shoulderPole = (i, out, back, down) => arms[i].sh.getWorldPosition(new THREE.Vector3())
    .addScaledVector(side, (i ? 1 : -1) * out).addScaledVector(fwd, -back).addScaledVector(UP, -down);

  // ---- the crawl gait
  const G = { last: null, dist: 0, plant: [null, null, null, null], from: [null, null, null, null], swing: [false, false, false, false], handQ: [null, null] };
  const neutral = (j) => {
    const sx = j % 2 ? 1 : -1, P = j < 2 ? CRAWL.HAND : CRAWL.KNEE;
    const p = doll.localToWorld(new THREE.Vector3(sx * -P[0], 0, P[1]));
    p.y = j < 2 ? 0 : CRAWL.KNEE_H * doll.scale.x;
    return p;
  };
  // start the gait from where the hands and knees are (after the climb), unless one is nowhere near
  // where it belongs (then from there)
  const resetGait = (from) => {
    G.last = null; G.dist = 0;
    for (let j = 0; j < 4; j++) {
      const n = neutral(j);
      G.plant[j] = from && from[j].distanceTo(n) < 0.25 * doll.scale.x ? from[j].clone() : n;
      G.swing[j] = false;
    }
    G.handQ[0] = G.handQ[1] = null;
  };
  // the limbs' targets this frame (world), advancing the gait by how far he has moved
  const gaitTargets = () => {
    const pos = doll.getWorldPosition(new THREE.Vector3());
    if (G.last && Math.hypot(pos.x - G.last.x, pos.z - G.last.z) > 0.3) resetGait(null); // (moved, not walked: start afresh)
    if (G.last) G.dist += Math.hypot(pos.x - G.last.x, pos.z - G.last.z);
    G.last = pos;
    const ph = G.dist / (CRAWL.STRIDE * doll.scale.x), out = [];
    for (let j = 0; j < 4; j++) {
      const n = neutral(j);
      if (!G.plant[j]) G.plant[j] = n.clone();
      const p = ((ph + CRAWL.OFFSET[j]) % 1 + 1) % 1, swing = p < CRAWL.SWING;
      if (swing && !G.swing[j]) G.from[j] = G.plant[j].clone(); // lifting off
      const land = n.clone().addScaledVector(fwd, CRAWL.STRIDE * doll.scale.x * (1 - CRAWL.SWING) * 0.5);
      land.y = n.y;
      if (!swing && G.swing[j]) G.plant[j].copy(land); // set down
      G.swing[j] = swing;
      if (swing) {
        const s = smooth(0, 1, p / CRAWL.SWING);
        out.push(G.from[j].clone().lerp(land, s).addScaledVector(UP, Math.sin(Math.PI * p / CRAWL.SWING) * (j < 2 ? CRAWL.LIFT_HAND : CRAWL.LIFT_KNEE) * doll.scale.x));
      } else out.push(G.plant[j].clone());
    }
    G.targets = out; // (for checks)
    return out;
  };

  return {
    hands, CRAWL, gait: G,
    frame, placeHand, kneel, foot, aim, shoulderPole, resetGait, gaitTargets, neutral,
    get fwd() { return fwd; }, get side() { return side; },
    // where the hands and knees are now (to start the gait from wherever the climb left them)
    contacts() {
      const out = [];
      for (let i = 0; i < 2; i++) {
        const h = arms[i].hd.getWorldPosition(new THREE.Vector3()).addScaledVector(fwd, hands[i].along * doll.scale.x);
        h.y = 0; out.push(h);
      }
      for (let i = 0; i < 2; i++) { const k = knee[i].getWorldPosition(new THREE.Vector3()); k.y = CRAWL.KNEE_H * doll.scale.x; out.push(k); }
      return out;
    },
  };
}

export { smooth, lerp };
