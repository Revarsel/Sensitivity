import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// The house built in Blender (tools/blender/house.py -> public/models/house.glb) from the same
// layout.json the code house uses. `Shell` is the structure (floors, ceilings, walls with their openings,
// trim, window frames, porch, ground) fused into one closed mesh with world-scale UVs (1 unit = 1 m);
// every other node is a piece of furniture, a rug or a decal, repeated pieces sharing one mesh (and any
// hand detail from house_detail.blend). Materials are swapped by name for the game's own
// (createMaterials()); the furniture is merged per material, as the code house's Builder does, so the
// whole house still draws in a few calls.

/**
 * @param {object} M the game's materials (name -> reveal material)
 * @returns {Promise<{ shell: THREE.Mesh[], furniture: THREE.Mesh[], root: THREE.Group }>}
 */
export async function loadHouseModel(M, url = 'models/house.glb') {
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  const mat = (m) => {
    if (!M[m.name]) console.warn('house.glb: no game material named', m.name);
    return M[m.name] || M.plaster;
  };
  const shell = [], buckets = new Map();
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    let n = o;
    while (n && n.name !== 'Shell' && n !== gltf.scene) n = n.parent;
    if (n && n.name === 'Shell') { shell.push(o); return; }
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    const m = mat(o.material);
    // glTF stores UVs from the top-left; the game's painted textures (canvas, flipY) read them from the
    // bottom-left, as the recipes made them
    if (m.uniforms?.uMap) { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i)); }
    if (!buckets.has(m)) buckets.set(m, []);
    buckets.get(m).push(g.index ? g : g.setIndex([...Array(g.attributes.position.count).keys()]));
  });
  const root = new THREE.Group();
  root.name = 'house.glb';
  for (const o of shell) {
    const m = new THREE.Mesh(o.geometry, mat(o.material));
    m.applyMatrix4(o.matrixWorld);
    shell.splice(shell.indexOf(o), 1, m);
  }
  const furniture = [];
  for (const [m, geos] of buckets) {
    const g = mergeGeometries(geos, false);
    for (const x of geos) x.dispose();
    g.computeBoundingSphere();
    g.computeBoundingBox();
    furniture.push(new THREE.Mesh(g, m));
  }
  for (const o of [...shell, ...furniture]) {
    o.updateMatrix();
    o.matrixAutoUpdate = false;
    root.add(o);
  }
  shell.forEach((o) => { o.userData.shell = true; });
  furniture.forEach((o) => { o.userData.furniture = true; });
  return { root, shell, furniture };
}
