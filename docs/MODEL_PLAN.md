# Model plan: Blender Mr. Hush fixes, and Thimble in Blender

From the owner's model-viewer notes. **Don't switch the game to the Blender Mr. Hush yet.**

Before starting a session: reinstall Blender's Python module (`python3 -m venv <dir> && <dir>/bin/pip install bpy`, about 1 minute and 1.1 GB), then `<dir>/bin/python tools/blender/hush.py`.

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
