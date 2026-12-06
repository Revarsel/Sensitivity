// Writes tools/blender/out/props.json for house.py: every piece of furniture, rug and decal in
// src/world/layout.json, as the game builds it (the same props.js recipes, placed by furnish.js).
//   node tools/blender/props_export.mjs        (house.py runs it)
// assets: one per distinct recipe and arguments, its geometry per material in the piece's own space
//   (game coordinates, triangles: pos, nor, uv); placements: which asset where (a 4x4 world matrix,
//   column-major, game coordinates). Repeated pieces (the chairs, the ceiling lamps) share one asset.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Builder } from '../../src/world/Builder.js';
import * as P from '../../src/world/props.js';
import { placeItems, arg, rug, decalGeometry } from '../../src/world/furnish.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const L = JSON.parse(fs.readFileSync(path.join(root, 'src/world/layout.json'), 'utf8'));

// the game's material names (createMaterials()), standing in for the materials themselves
const src = fs.readFileSync(path.join(root, 'src/world/Materials.js'), 'utf8');
const M = {};
for (const [, name, rest] of src.matchAll(/^\s+(\w+): (?:revealMaterial|glassMaterial)\((.*)$/gm)) M[name] = { name, map: /map:/.test(rest) };
for (const [, name, rest] of src.matchAll(/^\s+M\.(\w+) = revealMaterial\((.*)$/gm)) M[name] = { name, map: /map:/.test(rest) };

class NullBuilder extends Builder { add(mat, geo) { return geo; } } // placements only

const r6 = (v) => Math.round(v * 1e6) / 1e6;
function geometryOf(build) {
  const b = new Builder();
  build(b);
  const mats = {};
  let tris = 0;
  for (const [mat, geos] of b.buckets) {
    const g = mergeGeometries(geos, false);
    const out = (name) => Array.from(g.attributes[name].array, r6);
    mats[mat.name] = { pos: out('position'), nor: out('normal'), uv: out('uv') };
    tris += g.attributes.position.count / 3;
  }
  return { mats, tris };
}

const fmt = (a) => a === null ? '_' : typeof a === 'object' ? (Array.isArray(a) ? a.join('+') : Object.entries(a).map(([k, v]) => (v === true ? k : k + '=' + fmt(v))).join(' ')) : String(a);
const assets = {}, byKey = {}, placements = [];
function asset(key, base, build, info) {
  if (byKey[key]) return byKey[key];
  let id = base.slice(0, 56), n = 2;
  while (assets[id]) id = base.slice(0, 52) + '#' + n++;
  assets[id] = { ...info, ...geometryOf(build) };
  return (byKey[key] = id);
}
const mat4 = (m) => m.elements.map(r6);

// walk the props with the real transform stack, recording each prop's (and child's) world matrix
placeItems(new NullBuilder(), M, L.furniture.filter((it) => it.prop), {
  placed: (it, ret, m) => {
    const args = it.args || [];
    const id = asset(it.prop + JSON.stringify(args), it.prop + (args.length ? '(' + args.map(fmt).join(',') + ')' : ''),
      (b) => P[it.prop](b, M, ...args.map((a) => arg(M, a))), { kind: 'prop', prop: it.prop, args });
    placements.push({ asset: id, kind: 'prop', matrix: mat4(m) });
  },
});
for (const it of L.furniture) {
  if (it.rug) {
    const [x0, z0, x1, z1] = it.box, w = x1 - x0, d = z1 - z0;
    const id = asset('rug' + it.rug + w + 'x' + d, `rug(${it.rug},${r6(w)}x${r6(d)})`, (b) => rug(b, M[it.rug], -w / 2, -d / 2, w / 2, d / 2), { kind: 'rug' });
    placements.push({ asset: id, kind: 'rug', matrix: mat4(new THREE.Matrix4().makeTranslation((x0 + x1) / 2, 0, (z0 + z1) / 2)) });
  } else if (it.decal) {
    const id = asset(JSON.stringify(it), `decal(${it.decal},${it.kind})`, (b) => b.add(M[it.decal], decalGeometry(it.w, it.h, it.kind, it.rot || 0)), { kind: 'decal' });
    placements.push({ asset: id, kind: 'decal', matrix: mat4(new THREE.Matrix4().makeTranslation(it.x, it.y, it.z)) });
  }
}
const out = path.join(here, 'out', 'props.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ materials: M, assets, placements }));
const tris = placements.reduce((s, p) => s + assets[p.asset].tris, 0);
console.log(`props.json: ${Object.keys(assets).length} assets, ${placements.length} placements, ${tris} triangles placed`);
