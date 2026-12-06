import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { revealMaterial } from '../render/RevealMaterial.js';

// Thimble built in Blender (tools/blender/thimble.py -> public/models/thimble.glb): one connected,
// skinned mesh. Its skeleton keeps Thimble.js's pivots and names, every bone resting with no rotation,
// so Thimble.pose() drives it unchanged; `key` turns, `earBelly` / `earCheek` (the things inside him)
// turn toward you and swell, as the procedural ones did.
// Materials are matched by name and rebuilt as skinned reveal materials from Thimble's own specs
// (`spec`: name -> revealMaterial options), so his moonlight glow, the red pupils and the leaking cheek
// work as before; `eye` and `hole` are the glowing pupils and the chipped cheek.

/**
 * @param {object} spec name -> revealMaterial options (Thimble.matSpec), including `eye` and `hole`
 * @returns parts in Thimble.js's shape: { root, torso, neck, head, arms[{sh, el, hd (the wrist), s}],
 *   legs[{hp, kn, s}], key, listeners, mats (name -> material), eyeMat, holeMat, meshes (the skinned meshes) }
 */
export async function loadThimbleModel(spec, url = 'models/thimble.glb') {
  const gltf = await new GLTFLoader().loadAsync(url);
  const mats = {};
  for (const [name, o] of Object.entries(spec)) mats[name] = revealMaterial({ ...o, skinned: true });
  gltf.scene.traverse((o) => {
    o.frustumCulled = false;
    if (!o.isMesh) return;
    const swap = (m) => mats[m.name] || mats.porcelain;
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
  });
  const bone = (n) => {
    const b = gltf.scene.getObjectByName(n);
    if (!b) throw new Error('thimble.glb has no bone ' + n);
    return b;
  };
  return {
    root: gltf.scene,
    torso: bone('torso'), neck: bone('neck'), head: bone('head'), key: bone('key'),
    arms: [0, 1].map((i) => ({ sh: bone('sh' + i), el: bone('el' + i), hd: bone('hd' + i), s: i ? 1 : -1 })),
    legs: [0, 1].map((i) => ({ hp: bone('hp' + i), kn: bone('kn' + i), s: i ? 1 : -1 })),
    listeners: [bone('earBelly'), bone('earCheek')],
    mats, eyeMat: mats.eye, holeMat: mats.hole,
    clips: gltf.animations, // (the clips keyframed from tools/blender/anims/thimble.json)
    meshes: (() => { const out = []; gltf.scene.traverse((o) => { if (o.isSkinnedMesh) out.push(o); }); return out; })(),
  };
}
