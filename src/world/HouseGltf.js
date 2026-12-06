import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// The house's shell built in Blender (tools/blender/house.py -> public/models/house.glb) from the same
// layout.json the code shell uses: floors, ceilings, walls with their openings, trim, window frames, the
// porch and the ground, fused into one closed mesh with world-scale UVs (1 unit = 1 m). One primitive
// per material; each material is swapped by name for the game's own (createMaterials()).

/**
 * @param {object} M the game's materials (name -> reveal material)
 * @returns {Promise<{ root: THREE.Object3D, meshes: THREE.Mesh[] }>}
 */
export async function loadHouseShell(M, url = 'models/house.glb') {
  const gltf = await new GLTFLoader().loadAsync(url);
  const meshes = [];
  gltf.scene.traverse((o) => {
    o.updateMatrix();
    o.matrixAutoUpdate = false;
    if (!o.isMesh) return;
    const name = o.material.name;
    if (!M[name]) console.warn('house.glb: no game material named', name);
    o.material = M[name] || M.plaster;
    o.userData.shell = true;
    meshes.push(o);
  });
  gltf.scene.updateMatrixWorld(true);
  return { root: gltf.scene, meshes };
}
