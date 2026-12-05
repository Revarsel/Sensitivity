import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { revealMaterial, PAT } from '../render/RevealMaterial.js';

// Mr. Hush built in Blender (tools/blender/hush.py -> public/models/hush.glb), loaded into the same
// shape as createHushModel() returns, so animateHush() drives it unchanged: the skeleton has the
// same bone names, places and parents as the old rig, and every bone rests with no rotation.
// Materials are matched by name and replaced with the game's reveal shader (skinned), so he gets
// the same outlines and sound pulses as everything else.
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
  return {
    root, hips: bone('hips'), torso: bone('torso'), neck: bone('neck'), head: bone('head'), jaw: bone('jaw'), earR: bone('earR'),
    legs: [bone('leg0'), bone('leg1')],
    arms: [0, 1].map((i) => ({ shoulder: bone('shoulder' + i), elbow: bone('elbow' + i), paw: bone('paw' + i) })),
    eyes: [], glints: [], tufts: [], mats,
    pose: { walk: 0, speed: 0, listen: 0, hunch: 0, sit: 0, grab: 0, jaw: 0, stagger: 0, look: 0, reach: 0, turn: 0, sniff: 0, stir: 0, squeeze: 0 },
  };
}
