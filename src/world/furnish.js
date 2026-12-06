import * as THREE from 'three';
import * as P from './props.js';

// Places the layout's furniture list (layout.json `furniture`) with a Builder. Shared by House.js (the
// game) and tools/blender/props_export.mjs (which gives the Blender build each piece's geometry), so
// both place exactly the same things. Items, in order:
//   { prop, x, y, z, turn | rot, args, children }  a props.js recipe, args after (b, M): a string naming
//       a material is that material (other strings stay strings), null is "use the default"; in an
//       options object the same goes for its values; turn = quarter turns, rot = radians; children are
//       placed relative to it (the phone on the side table)
//   { rug, box: [x0, z0, x1, z1] }                  a rug (material rug) lying on the floor
//   { decal, x, y, z, w, h, kind, rot }             a decal (kind floor, wallN/S/E/W: the way it faces)
//   { hook }                                        House runs hooks[hook]() at this point in the list
// `about` on any item is a note. hooks.placed(item, returned, matrix) is called for every prop.

export function arg(M, a) {
  if (a === null) return undefined;
  if (typeof a === 'string') return a in M ? M[a] : a;
  if (Array.isArray(a)) return a;
  if (a && typeof a === 'object') return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, arg(M, v)]));
  return a;
}

export function rotOf(it) {
  return it.turn != null ? it.turn * Math.PI / 2 : it.rot || 0;
}

export function placeItems(b, M, items, hooks = {}) {
  for (const it of items) {
    if (it.hook) hooks[it.hook]?.(it);
    else if (it.rug) rug(b, M[it.rug], ...it.box);
    else if (it.decal) decal(b, M[it.decal], it.x, it.y, it.z, it.w, it.h, it.kind, it.rot || 0);
    else place(b, M, it, hooks);
  }
}

function place(b, M, it, hooks) {
  b.at(it.x || 0, it.y || 0, it.z || 0, rotOf(it), () => {
    const ret = P[it.prop](b, M, ...(it.args || []).map((a) => arg(M, a)));
    hooks.placed?.(it, ret, b.m);
    for (const c of it.children || []) place(b, M, c, hooks);
  });
}

export function rug(b, mat, x0, z0, x1, z1) {
  b.rbox(mat, (x0 + x1) / 2, 0.006, (z0 + z1) / 2, x1 - x0, 0.012, z1 - z0, 0.005, 1);
}

export function decalGeometry(w, h, kind, rot = 0) {
  const g = new THREE.PlaneGeometry(w, h);
  if (kind === 'floor') { g.rotateX(-Math.PI / 2); g.rotateY(rot); }
  else if (kind === 'wallS') { g.rotateY(Math.PI); }
  else if (kind === 'wallE') { g.rotateY(Math.PI / 2); }
  else if (kind === 'wallW') { g.rotateY(-Math.PI / 2); }
  // (wallN faces +z as made)
  return g;
}

export function decal(b, mat, x, y, z, w, h, kind, rot = 0) {
  const g = decalGeometry(w, h, kind, rot);
  g.translate(x, y, z);
  b.add(mat, g);
}
