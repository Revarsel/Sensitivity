# Model plan: Blender Mr. Hush fixes, and Thimble in Blender

From the owner's model-viewer notes. **Don't switch the game to the Blender Mr. Hush yet.**

Before starting a session: reinstall Blender's Python module (`python3 -m venv <dir> && <dir>/bin/pip install bpy`, about 1 minute and 1.1 GB), then `<dir>/bin/python tools/blender/hush.py`.

## Progress
- **Steps 0 to 3 done** (scheduled run): research summarised below; Mr. Hush rebuilt as one connected watertight mesh plus the jaw, with hard checks (all pass); thicker, bent arms angled clear of the body, the right eye a proper button, the torn ear attached at its root, the jaw as the lower snout in its own slot (no clipping); knees, two-bone IK (`src/entities/IK.js`) keeping feet on and paws above the floor in the doorway squeeze. Found on the way: the Exact boolean solver was unreliable here; the Manifold solver with one closed object per primitive works. Arms that touch the body get fused to it and tear when they move, so the arms rest angled out.
- **Jaw and ear revamp** (owner's notes after step 3): the jaw is now cut from the head's own skin (the lower muzzle) and hinged at its bottom back edge, so it can't clip; the slot is just the jaw grown by 12 mm, with a mouth hollow and throat behind. The torn ear is part of the head's metaball shape (really attached), hanging out on a strip, twisted clear of the skull. New posed checks open the jaw and swing the ear and fail the build on any clipping. All inputs are triangulated before the booleans (a pinched polygon had made a 4-face edge). Then a ragged rip cut along the top and front of the ear's strip, with stuffing bursting out of it.
- **Steps 4 and 5 done:** the door push (a paw planted flat on the panel by IK, measured against the posed skin, riding the door until out of reach, leaning in) and the three hiding-spot checks (wardrobe, linen closet, bed), each from the spot's geometry, with stand-in furniture in the viewer. Found on the way: the game stopped him so close to the wardrobes and the bed that his snout, belly and shins were in them (the old model too); spots now have `hushAt`, where he stands to check. He's blind, so at the bed he listens with an ear down rather than peering. His arm is too thick for the gap under the bed: the needles go under. The wardrobe doors in the house are fixed; opening them for real comes with switching the game to this model.
- **Step 6 done:** asleep in his armchair, robotic: held still at a slumped pose with the head lolled, both forearms along the armrests, limp and pads up (pads down twisted the wrists half a turn and collapsed them), the left paw draped over the front edge, and a sudden small joint tick (snap and hold, or snap back) every 2–5 s. Stirring blends back to the normal seated pose. His body sinks a few centimetres into the chair's cushions in places, as a heavy plush would.
- **The game now uses the Blender Mr. Hush** (loaded at start, procedural fallback). The house's wardrobe doors now really open when he checks them.
- **Step 7 done:** Thimble built in Blender (`tools/blender/thimble.py`, shared helpers in `blendlib.py`), one connected mesh with the same hard checks, in the viewer (Thimble (Blender), side by side) and in the game (the holdout swaps him in once loaded). Research for it, below. Found on the way: his arms touched his round belly and fused, then tore into streaks when raised: they rest angled out and a hard check keeps them 4 mm clear; details lying flush with or grazing a cut's edge left pinched polygons (four-face edges after triangulation): rim pieces stand proud, flaps lie outside the hole, stitches and stuffing keep off the seam's ends.
- **Animation clips (Thimble done):** his set pieces moved to Blender clips (`anims/thimble.json`: seated, climb, cling), played with an AnimationMixer at a time the game sets (climb scrubbed by progress; watched, nothing moves); code layers on top (root motion, head, IK contacts, the crawl). Edit the JSON or the .blend (`anim_io.py export`). Mr. Hush done too (`anims/hush.json`: asleep, stir, listen, grab, thrash, stunned; each blended over his code base pose by its channel, code layers on top). Next: the house in Blender.
- **House steps 1–3 done** (section 6): research below; the layout moved to `src/world/layout.json` with no change (colliders, nav, sound grid, zones, doors and the geometry per material hashed identical; 10 of 11 fixed-camera room renders pixel-identical, the 11th 164 pixels off by at most 2/255 from draw order); `tools/blender/house.py` builds the shell, all hard checks pass; the game swaps it in only with `?blenderShell` (the code shell stays the default for now, the owner's call). Found on the way: the bathroom's tile skin had no hole for its window, so a tile pane hid that window in the game (fixed in the layout); the porch step sat inside the ground with its top flush (it z-fought; now 3 cm proud); the code shell's seams between touching boxes sparkle with faint dots, which the fused shell doesn't. 
- **House steps 4, 5 and the hand-detail merge done:** the furniture, rugs and decals moved into `layout.json` (`furniture`, placed by `furnish.js`; room renders pixel-identical before and after, every hash identical); `house.py` builds them from the game's own recipes (`props_export.mjs`) as one mesh per distinct piece, placed as linked duplicates, and merges `house_detail.blend` (`replace:<asset>` or added objects; tested with a widened lamp and an added box, then removed). In the game (`?blenderHouse`), every material only the furniture uses matches the code house exactly. Found on the way: a bathroom blood smear poked through the wall into Diane's room (moved 0.2 m); the CRT sits 7 cm into the living room wall and Diane's wardrobe and both dressers 2 cm (hidden, left: moving them moves the TV screen and a hiding spot); painted textures need V flipped back after glTF. The code house stays the default (owner's call). Possible next: paint real textures in Blender (the UVs are ready), make the Blender house the default, instance repeated pieces in the game (`InstancedMesh`) if draw calls ever matter.
- **All plan steps are done.** Possible follow-ups: refactor `hush.py` onto `blendlib.py`; posed self-intersection checks for Thimble like Mr. Hush's.

## 0. Research first: search online for best practices before implementing
Before writing any model code, search online (with the web search tool) and read current sources. Then write a short summary of the findings into this file, with links, and apply them in sections 1, 1b, 2 and 4.

What to look up:
- **Character models for games in Blender:** topology and edge loops for deformation, polygon budgets for web and real-time use, low-poly cages with a baked normal map.
- **Scripting watertight meshes with Blender's Python API:** boolean unions (exact versus fast), voxel remesh, making meshes manifold, cleanup and validation (non-manifold, loose parts, self-intersection checks).
- **Plush and stuffed-toy modelling:** seams, stitches, fabric folds; cloth simulation for a stuffed look.
- **Porcelain doll modelling:** a jointed doll body, cracks and chips as geometry.
- **Rigging and skinning for glTF and three.js:** bone orientation, automatic weights versus hand weights, the 4-influence limit, weight smoothing, export settings.
- **Inverse kinematics in three.js:** two-bone IK and CCD, and how to plant a hand on a moving surface.
- **Baking normal maps in Blender headless:** Cycles bake from a script, UV unwrapping by script.

Don't skip this step to save time: the model rebuild depends on it.

### Research findings (step 0, done)
- **Booleans (Blender manual):** the *Exact* solver is the robust one (exact arithmetic) and handles overlapping and self-intersecting inputs with its *Self* option. Booleans are only guaranteed on manifold (closed) inputs, so every part we fuse must be a closed mesh: voxel-remeshed skins and closed primitives qualify. Exact is slow on big meshes, which is fine for an offline build. [Boolean modifier, Blender 4.5 manual](https://docs.blender.org/manual/en/4.5/modeling/modifiers/generate/booleans.html), [2.91 notes](https://developer.blender.org/docs/release_notes/2.91/modeling/)
- **Validation:** Blender's own 3D-Print Toolbox checks edges with `is_manifold`, finds loose vertices and edges (no linked edges or faces), and finds self-intersections with a BVH-tree overlap test. We use the same tests, plus island counting. [print3d analyze.py](https://projects.blender.org/api/v1/repos/extensions/print3d_toolbox/raw/source/operators/analyze.py), [cleanup.py](https://projects.blender.org/api/v1/repos/extensions/print3d_toolbox/raw/source/operators/cleanup.py)
- **Skin weights:** glTF carries 4 joints per vertex per set, and three.js uses only the first set, so at most 4 influences, normalized so they sum to 1 (otherwise vertices shrink or swell as they move). Remove zero weights (Clean Weights). [Vulkan glTF Blender workflow](https://docs.vulkan.org/tutorial/latest/Advanced_glTF/Tooling_Production_Pipeline/02_blender_workflow.html), [weight count check](https://docs.readyplayer.me/asset-creation-guide/validation/validation-checks/skinning-validations/check-skin-weight-influences-count)
- **Deformation:** quads and edge loops at the joints help, but bad bends are more often bad weights than too few loops. Test every joint through its full range of motion, and the Armature modifier's *preserve volume* option prevents collapse at the joints. [Quads, edge loops and joints](https://www.oreilly.com/library/view/animating-with-blender/9780080928111/9780080928111_ch05lev2sec7.html), [BlenRig mesh deform](https://studio.blender.org/blog/blenrig-4-things-you-should-know-about-mesh-deform), [weight painting thread](https://blenderartists.org/t/weight-painting-is-difficult-is-my-characters-anatomy-at-fault/1178973)
- **Inverse kinematics:** three.js ships only an iterative solver (`CCDIKSolver`), and CCD bends legs oddly. For arms and legs the usual choice is a closed-form two-bone solve (the law of cosines, with a pole to choose which way the knee or elbow points). We write that ourselves. [CCDIKSolver docs](https://threejs.org/docs/pages/CCDIKSolver.html), [leg IK thread](https://discourse.threejs.org/t/help-with-walk-animation-using-ik-solver/17753)
- **Plush:** plush tools inflate a mesh with pressure and sew along marked seams, so seams are the pattern lines. Our seams follow pattern-like lines (front, sides, crown, arms). [Pillow-It docs](https://superhivemarket.com/products/pillow-it/docs), [Sew your own Suzanne](https://www.blendernation.com/2021/09/09/sew-your-own-suzanne/)

- **Porcelain dolls (for Thimble, step 7):** antique china and bisque dolls are a porcelain head (with its shoulder plate) and porcelain lower arms and legs on a stuffed cloth body; that is how Thimble is built (porcelain shell parts over a soft cloth body under the romper). A child doll's face: a large forehead, so the brows sit on the head's middle line and the eyes below it; full, round cheeks. Cracks are pressed in as grooves rather than cut with booleans (booleans on curved, squashed face geometry misbehave). [Bisque doll](https://en.wikipedia.org/wiki/Bisque_doll), [China doll](https://en.wikipedia.org/wiki/China_doll), [Facial proportions for sculpting dolls](https://adele-pozelaite-exj5.squarespace.com/blog/2021/4/19/facial-proportions-for-sculpting-dolls), [Children's proportions](https://oreilly.com/library/view/drawing-faces/9781560100027/xhtml/ch04.html), [Maturity in a doll face](https://scarlet-elfcup.squarespace.com/blog-1/2015/7/15/maturity-in-a-doll-face), [Blender Studio: head sculpting](https://studio.blender.org/training/stylized-character-workflow/5d3a1c494980f083715e40ed)

**Decision:** build closed parts, fuse them with one *Exact* union (plus differences for the tear, the mouth and the jaw slot), so the result is one connected manifold mesh, plus the hinged jaw as its own closed part. Then decimate to the budget, compute weights on the final mesh, and run the hard checks. The build fails if any check fails.

## 1. Properly built models: one connected mesh, no floating pieces (owner's requirement)
The model must actually be connected in Blender, not only appear connected because the pieces move together in animation. Rebuild the pipeline so:
- **Details are part of the skin, not separate objects resting on it.**
  - **Seams and stitches:** modelled into the surface (seam grooves cut as geometry; stitches boolean-unioned into the skin), or made as closed meshes that are boolean-unioned into the skin.
  - **Belly tear:** cut into the body (boolean difference), with the stuffing and wet strands unioned into the cut.
  - **Patches:** inset and extruded from the skin's own faces.
  - **Eyes, nose, teeth, needles:** unioned at their contact.
  - **Hanging eye:** attached by a thread unioned at both ends.

  Final union with a voxel remesh, or Blender's exact boolean, then cleanup.
- **Allowed separate parts are explicit:** only parts that really are separate objects stay apart, such as the jaw (hinged) and the needles (if kept as separate pins). Each is closed and watertight, and touches the skin where it should.
- **Hard checks, the build fails if any fails:**
  - connected components (bmesh islands) equal the allowed list;
  - 0 non-manifold edges and 0 loose vertices or edges;
  - no self-intersections (BVH overlap test);
  - consistent outward normals;
  - every vertex weighted, at most 4 bone influences, weights normalized.

  The same checks apply to Thimble.
- **Weights:** come from the connected mesh itself (Blender's automatic weights, or the segment weights, then smoothed), so the details bend with the skin because they *are* the skin. No copying weights onto loose pieces.

## 1b. Blender best practices to apply
I'll check these against current Blender documentation and modelling guides when implementing, and add anything missing.
- **Clean topology:** mostly quads, even edge density, extra edge loops at the elbows, knees, shoulders, hips, neck and jaw so they deform well, and fewer polygons on flat areas.
- **Two levels of detail:** a high-detail sculpt (lumps, seams, stitches, fabric) baked into a normal map on a cleaner low-poly mesh. Small detail costs no triangles and the model gets lighter.
  - **To verify first:** whether the game's reveal shader can use a normal map. That needs UVs (unwrap with sensible seams) and a small shader addition.
- **Mesh cleanup:**
  - merge by distance;
  - delete loose geometry;
  - recalculate normals;
  - apply rotation and scale before rigging (object transforms are the identity);
  - smooth shading with auto-smooth or weighted normals where edges should stay crisp.
- **Rigging:** sensible bone hierarchy and names, rest pose with identity bone rotations (as now), and deform bones only (no helper bones exported). The limit of 4 weights per vertex matches what glTF and three.js use.
- **Export:** glTF binary, +Y up, armature modifier kept as a skin, other modifiers applied, only the needed attributes, one material per surface type (fewer draw calls). Check the triangle count and file size against a budget: Mr. Hush about 25 to 35k triangles, Thimble about 8 to 12k.
- **Verification renders:** front, side, back and close-ups, plus every animation in the viewer, before any notes round.

## 2. Model fixes (Mr. Hush)
- **Arms:**
  - thicker, about +25%;
  - modelled with a natural elbow bend and an elbow bulge;
  - shoulders moved out, and the belly sides slimmed at arm height, so they stop clipping the body.
- **Arms in animation:** give the Blender rig its own elbow and shoulder offsets, applied after `animateHush`, so the arms hang bent and bend more in every animation. The old model stays as it is.
- **Right eye:** rebuild it like the good (hanging) eye: a proper button with a rim and four holes, the X stitch lying on its face, aligned to the skin.
- **Left ear:** join it to the skull with a bridging ball so it's one piece, and check it never pushes into the body when the head tilts.
- **Jaw:** reshape it to sit under the snout with clearance, hinge it at the back, limit how far it opens, and check it closed, half open and open.

## 3. Animation fixes (Mr. Hush, Blender rig)
- **IK helper:** a 2-bone IK solver (shoulder and elbow to a paw target; hip and knee to a foot target) in a small module, used by the next three items.
- **Doorway squeeze (legs and hands through the floor):**
  - add knee bones to the Blender rig (the adapter treats them as optional);
  - IK keeps the feet on the floor when the hips drop;
  - clamp the paws above the floor.
- **Pushing a door:** a flat paw planted on the door panel at about 1.1 m on the latch side, walking with the panel as it swings (the IK target follows the door's angle), shoulder leaning in. The viewer gets a demo door that swings.
- **Checking hiding spots, custom per spot type** (read `house.hideSpots` for the kinds):
  - **Wardrobe:** both paws grip the doors and pull them open, he stoops and puts his head in, listens.
  - **Bed:** he kneels, one arm sweeps underneath, his head turns sideways to the floor.
  - **Cupboard or closet:** one arm reaches in, his head tilts, a sniff.

  Each is a short keyframed sequence with IK targets from that spot's geometry. The viewer gets simple stand-in props to preview them.
- **Asleep:** bent arms resting on the armrests or lap, a little asymmetric, his head lolled. "Robotic": stiff and still, with a sudden small joint tick every few seconds.

## 4. Thimble in Blender
- **Script:** `tools/blender/thimble.py` → `public/models/thimble.glb`, and an adapter `src/entities/ThimbleGltf.js` returning the same parts Thimble.js uses (`torso`, `neck`, `head`, `arms[].sh/.el`, `legs[].hp/.kn`, `key`, `listeners`), so `Thimble.pose()` drives it unchanged. The skeleton must match the current pivots, with identity rest rotations (bones point up, no roll), as for Mr. Hush.
- **Better model:**
  - a properly sculpted porcelain face (eye sockets, cheeks, lips, ears);
  - the cloth body and sailor romper with real folds and seams;
  - jointed porcelain hands with fingers;
  - every current detail rebuilt as geometry: the crack and its web as grooves, the chipped cheek, the open mouth and teeth, the wrong-way eye, the cap, the glued neck, the torn stomach with the ear-thing inside, the key.
- **Checks:** the same connected-mesh build and checks (sections 1 and 1b).
- **Viewer:** a "Thimble (Blender)" tab, and side by side with the current one.

## 5. Order and checking
0. The online research and its summary (section 0).
1. The connected-mesh build and its checks (section 1), with best practices (1b).
2. Arms, eye, ear and jaw.
3. IK helper, squeeze grounding and knees.
4. Door push.
5. Hiding-spot sequences.
6. Asleep.
7. Thimble in Blender.

After each step: headless renders in the viewer (front, profile, close-ups, each animation), then a notes round with the owner. Too much for one session: split it after step 2 and after step 5.

## 6. The house in Blender
Goal: build the house's structure in Blender from code, so textures and hand detail can be added there later. Steps:
1. Research (below).
2. Pull the layout out of `House.js` into `src/world/layout.json` (rooms, walls with their openings, skins, window frames, doors, porch), with no visible change: colliders, nav and the sound grid byte-identical, fixed-camera room renders identical.
3. `tools/blender/house.py` builds the **shell** from `layout.json` (floors, ceilings, walls with door, window and arch openings, baseboards, crowns, casings and jambs, window frames and sashes, the porch and the ground), with world-scale UVs and the game's material names, and exports `public/models/house.glb`; with `?blenderShell` the game swaps it in for the code-built shell when it loads (the code shell is the default for now). Hard checks: UVs on every face at one scale, no overlapping coplanar faces, every face pointing out into a room or outdoors, and the wall faces lined up with the wall colliders.
4. Furniture: placements into `layout.json`, each distinct piece one Blender mesh, placed as linked duplicates (done). 5. Rugs and decals the same way (done). Hand detail goes in `tools/blender/house_detail.blend`, merged in at export (done; `out/house.blend` is generated, never edited).

### Research findings (house)
- **Texel density:** pick one density (pixels per metre) for the whole environment so every surface shows the same texture detail; scaling an object changes its density, so UVs should be set from world size, not stretched per object. Typical targets are about 512 px/m for a distant camera and 1024 px/m for a close one (first person is close). [Modo: texel density](https://learn.foundry.com/modo/content/help/pages/uving/texel_density.html), [CryEngine: texels per metre](https://www.cryengine.com/docs/static/engines/cryengine-5/categories/23756816/pages/25535458), [Burial at Sea breakdown](https://gamesartist.co.uk/burial-at-sea-environment-breakdown-matt-cane/)
- **Tiling materials on architecture (modular kits):** walls, floors and trim use tiling textures, not unique unwraps, and the pieces' UVs line up where the pieces meet, so seams fall on real-world breaks (corners, trim, door casings) rather than mid-wall. [Polycount: modular UVs](https://polycount.com/discussion/comment/2676994), [Intel: modularity for games](https://www.intel.com/content/dam/develop/external/us/en/documents/modularityforgames.pdf)
- **How we apply it:** world-space **box projection**: each face takes the two world axes its normal doesn't point along, 1 UV unit = 1 m, oriented so textures read upright and unmirrored from inside the room. Every surface then shares one density and adjacent walls line up across corners. Blender's own Cube Projection has a known size bug (the cube comes out twice the size set) so we write the UVs ourselves with bmesh, as in this gist. [Blender bug T85379](https://developer.blender.org/T85379), [UV operators manual](https://docs.blender.org/manual/en/4.3/modeling/meshes/editing/uv.html), [world-space UVs with bmesh](https://gist.github.com/percentcer/014421271f83b7bc43166768483ef808)
- **Draw calls in three.js:** each glTF primitive (one per material in a mesh) is one draw call, so keep the number of materials small and merge static geometry by material; instance repeated pieces (`InstancedMesh`, or `gltf-transform instance`). Merging isn't always faster (one Babylon scene got slower after merging 300 draws to 30), so measure. The shell exports as one mesh with one primitive per material (about 17), the same count the game's Builder already makes. [three.js forum: optimising glTF](https://discourse.threejs.org/t/optimizing-performance-with-imported-gltf-models/12425), [merging glTF meshes](https://discourse.threejs.org/t/how-to-merge-meshes-from-imported-3d-model-glb-or-gltf/40152), [instancing a glTF](https://discourse.threejs.org/t/is-it-possible-to-instance-a-complete-gltf-that-is-imported-to-three-js/8894), [Babylon: merging got slower](https://forum.babylonjs.com/t/optimizing-scene-draw-calls-and-performance-issues-with-glb-scene/54154)
- **Our shader needs little of this today:** the reveal shader draws its patterns (wallpaper, boards, tile) from world position, not UVs, so the shell looks the same whatever its UVs; the UVs are for the painted textures that come later (a `map`).
