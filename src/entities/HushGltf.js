import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { revealMaterial, PAT } from '../render/RevealMaterial.js';
import { solveTwoBone } from './IK.js';

// Mr. Hush built in Blender (tools/blender/hush.py -> public/models/hush.glb), loaded into the same
// shape as createHushModel() returns, so animateHush() drives it unchanged: the skeleton has the
// same bone names and parents as the old rig (plus knees), and every bone rests with no rotation.
// after() runs once animateHush has posed it: the bent arms, and two-bone IK keeping the feet on
// the floor (the knees bend) and the paws above it.
// Materials are matched by name and replaced with the game's reveal shader (skinned), so he gets
// the same outlines and sound pulses as everything else.
const FOOT_H = 0.08, TIP_H = 0.03; // sole marker and paw-tip clearance above the floor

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
  const legs = [bone('leg0'), bone('leg1')], arms = [0, 1].map((i) => ({ shoulder: bone('shoulder' + i), elbow: bone('elbow' + i), paw: bone('paw' + i) }));
  const earR = bone('earR');
  const v = new THREE.Vector3(), pole = new THREE.Vector3(), fwd = new THREE.Vector3();
  // after animateHush: this model's own touches, then keep feet on and paws above the floor
  const after = () => {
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
      arms[i].elbow.rotation.x -= 0.25;          // the arms hang and swing bent
      arms[i].shoulder.rotation.z -= side * 0.08; // (the model's arms rest angled out; bring them in a little)
    }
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
        }
      }
      // arms: a paw that would go through the floor stops on it, the elbow bending out and back
      const t = tips[i].getWorldPosition(new THREE.Vector3());
      if (t.y < floor + TIP_H) {
        const paw = arms[i].paw.getWorldPosition(new THREE.Vector3());
        paw.y += floor + TIP_H - t.y;
        arms[i].elbow.getWorldPosition(pole).addScaledVector(fwd, -1).add(new THREE.Vector3((i === 0 ? -1 : 1) * 0.5, 0, 0));
        solveTwoBone(arms[i].shoulder, arms[i].elbow, arms[i].paw, paw, pole);
      }
    }
  };
  return {
    after, knees, feet,
    root, hips: bone('hips'), torso: bone('torso'), neck: bone('neck'), head: bone('head'), jaw: bone('jaw'), earR,
    legs, arms,
    eyes: [], glints: [], tufts: [], mats,
    pose: { walk: 0, speed: 0, listen: 0, hunch: 0, sit: 0, grab: 0, jaw: 0, stagger: 0, look: 0, reach: 0, turn: 0, sniff: 0, stir: 0, squeeze: 0 },
  };
}
