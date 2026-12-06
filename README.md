# Sensitivity

*Everything is listening.*

A first-person stealth horror game, played in the dark. You can't see. Every sound you make sends out a ripple that briefly outlines the world around you, and something in the house hunts by sound.

**Chapter One: The House** is playable: exploration, stealth, lore, and a survive-until-dawn holdout in the style of Five Nights at Freddy's.

## Running it

```bash
npm install
npm run dev        # open the printed localhost URL
npm run build      # production build in dist/
npm run preview    # serve the production build
```

`/models.html` is a model viewer: Mr. Hush and Thimble drawn as in the game, every animation playable, with notes. Both are built in Blender from code (`tools/blender/hush.py`, `tools/blender/thimble.py`; see `docs/ARCHITECTURE.md`) and the game uses those models. The house (structure, furniture, rugs and decals) is built in Blender too (`tools/blender/house.py`, from the layout in `src/world/layout.json`; hand detail in `tools/blender/house_detail.blend`); the game uses it only with `?blenderHouse` for now.

`/sandbox.html` opens the game with a tuning panel (press the backquote key `): you can't die, you can jump to any scene (checkpoints, the holdout at any hour, the key, the batteries), push Mr. Hush around, and change about 90 values (his senses and speeds, the grab and escapes, hiding, the light, the holdout) while you play. Changes stay in your browser; *Copy changes* gives them as text to make them the defaults.

`/sounds.html` (on the dev server or the deployed site) is a sound test page: every sound in the game, playable on its own or in scenes, with its own volume and pitch, quick change tags and a comment box next to each, for a listening pass.

Use a desktop browser with WebGL2 (Chrome, Edge, Firefox or Safari 16+). Headphones are strongly recommended, because the audio is positional and much of the game is heard rather than seen.

## Controls

| Key | Action |
|---|---|
| W A S D | Move |
| Shift | Run (loud, drains stamina) |
| C | Creep (quiet). Hold, or set it to toggle in Settings. Not Ctrl: Ctrl+W would close the tab |
| Mouse | Look |
| Q | Knock: make a sound on purpose to see |
| Left click | Interact (doors, drawers, evidence, hiding spots). On doors: **tap** to open fast and loud, **hold** to open slowly and quietly. Click again to put a document down |
| Left click (aiming at nothing) | Throw a held bottle or block. Hold to throw harder |
| Space | Hold your breath. When he's close he can hear you breathing |
| Tab | Evidence (documents and tapes you've found) |
| A / D, mashed | Break free when grabbed (later grabs may ask you to shove his jaw with the interact key as it opens, or play dead: hold Space and touch nothing) |
| Esc | Pause, and Esc again to resume |

Settings also has a **difficulty** (Story, Normal, Hard) and accessibility options (subtitles, text size, reduce flashing, reduce sudden loud sounds). Tapes are subtitles over hiss; recorded voice-over drops in at `public/voices/` (see `docs/VOICES.md`).

All keys can be rebound in **Settings → Controls**, including interact (set it back to E if you prefer). Mouse buttons can be bound too.

**Holdout (3:00 AM to 6:00 AM):** if anything gets in, you die. Space raises the baby monitor; 1, 2 and 3 switch rooms, and L plays a lullaby through that room's speaker to lure him there. When he goes quiet at June's door, he is either about to force it or slipping away; if he forces it, **push back by pressing the keys shown, in order (W A S D)**. The window stays dark: **knock (Q) to light it up** and see if he's out there (lighting him up makes him attack at once), and when he comes, look at it and **hold the mouse button** to keep the shutters shut. And Thimble, the doll in the rocking chair behind you, must be sung to: he creeps toward you whenever you aren't looking at him (turn round and he freezes), his heartbeat and a red throb tell you how restless he is, and M winds the music box to put him back in his chair. But Mr. Hush knows that song too, and the lullaby and the music box share one wait and the monitor's battery.

## The story so far

Fifteen years ago, six-year-old June Marsh vanished from her bedroom, along with her *Hushaby*, a plush bedtime companion made by Cradle & Co., "the toy that's sensitive to your child." Her older brother Ellis has come home after a cassette arrived in the mail with June's voice on it. Mr. Hush, her bear, is waiting in Mom's armchair. He is much bigger now.

The whole story, from Chapter 1 to the planned finale, is in [`docs/LORE.md`](docs/LORE.md). The full design for Chapter 1 is in [`docs/CHAPTER_1_PLAN.md`](docs/CHAPTER_1_PLAN.md), and how the game works under the hood is in [`docs/TECHNICAL.md`](docs/TECHNICAL.md).

## How it works

- **Sound is sight.** Every sound becomes a pulse. A 16-neighbour Dijkstra flood over a 25 cm grid of the house gives each pulse a *geodesic* distance field, so ripples flow through doorways and around corners instead of through walls. The fields are packed into a half-float texture that every surface shader samples.
- **Rendering.** A multi-render-target G-buffer (colour, normal and depth, reveal colour) feeds a screen-space edge pass that draws the glowing outlines. Then come FXAA, bloom, and a final grade with grain, chromatic aberration, a fear vignette that pulses with your heartbeat, and a night-vision mode for the baby monitor.
- **Everything is procedural.** The house, furniture, Mr. Hush, textures (drawings, blood, writing) and **all audio** (footsteps per surface, creaks, doors, the hummed lullaby, rain, thunder, heartbeat, the music box) are generated in code. There are no asset files besides fonts.
- **Mr. Hush** is blind. He hears through the same sound grid (closed doors muffle). He wanders, investigates, hunts, searches, and checks hiding spots, weighted by which ones you've used before and whether he heard you get in. He investigates disturbances you leave behind, like thrown objects, broken glass and open doors.

## Project layout

```
src/
  core/       Game loop and states, input, collision, settings and saves
  render/     Sound field, pulses, reveal materials, post-processing pipeline
  world/      House layout, props, doors, materials, canvas textures
  entities/   Player controller, Mr. Hush (model, animation, AI)
  ai/         A* navigation grid
  audio/      Offline DSP, the synthesised sound bank, the audio engine
  game/       Chapter 1 script, interactions, throwables, holdout, lore
  ui/         All menus, HUD, documents, tape player, baby monitor overlay
  styles/     CSS
docs/         Design documents
```
