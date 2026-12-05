# Model plan: Blender Mr. Hush fixes, and Thimble in Blender

From the owner's model-viewer notes. **Don't switch the game to the Blender Mr. Hush yet.**

Before starting a session: reinstall Blender's Python module (`python3 -m venv <dir> && <dir>/bin/pip install bpy`, about 1 minute and 1.1 GB), then `<dir>/bin/python tools/blender/hush.py`.

## 1. Check every detail automatically (fixes most of the clipping)
- **Audit in `hush.py`:** after building, measure every detail piece against the skin (BVH `find_nearest`) and print, then fail the build on, any piece that floats more than 1 cm off the skin or sinks more than 2 cm into it. Covers stitches, tufts, strands, patches, eyes, nose, teeth.
- **Weights:** stop making details rigid to one bone. Copy each detail vertex's skin weights from the nearest skin vertex. Rigid details drift off the skin wherever the skin blends between bones, which is why the chest stitches come away when he sniffs. This fixes the chest and stitches clipping in "Sniffing".
- **The "small parts near the stomach":** the tufts and strands. Snap them to the surface with the ray hits, re-checked by the audit.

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
- **Checks:** the same detail audit and copied weights.
- **Viewer:** a "Thimble (Blender)" tab, and side by side with the current one.

## 5. Order and checking
1. Audit and copied weights.
2. Arms, eye, ear and jaw.
3. IK helper, squeeze grounding and knees.
4. Door push.
5. Hiding-spot sequences.
6. Asleep.
7. Thimble in Blender.

After each step: headless renders in the viewer (front, profile, close-ups, each animation), then a notes round with the owner. Too much for one session: split it after step 2 and after step 5.
