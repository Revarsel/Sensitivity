// Model viewer (models.html): Mr. Hush and Thimble on a turntable, drawn exactly as in the game
// (the same reveal shader, edge outlines, bloom and grade, lit by sound pulses), every animation
// playable on its own, pose sliders, and notes with change tags that copy out in one go, like the
// sound test page. Not part of the game; it shares the game's rendering and model code.
import '@fontsource/im-fell-english/400.css';
import '@fontsource/im-fell-english-sc/400.css';
import '@fontsource/ibm-plex-mono/400.css';
import '../styles/main.css';
import './soundtest.css';
import './modelviewer.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Pipeline } from '../render/Pipeline.js';
import { PulseSystem, createSharedUniforms, PULSE } from '../render/Pulses.js';
import { setSharedUniforms, revealMaterial, PAT } from '../render/RevealMaterial.js';
import { createMaterials } from '../world/Materials.js';
import { buildGroup } from '../world/Builder.js';
import * as P from '../world/props.js';
import { createHushModel, animateHush } from '../entities/HushModel.js';
import { loadHushModel, SPOT } from '../entities/HushGltf.js';
import { Thimble } from '../entities/Thimble.js';
import { Door } from '../world/Door.js';
import { AudioEngine } from '../audio/Audio.js';
import { VOLUME_SCALE } from '../core/Settings.js';

const manual = new URLSearchParams(location.search).has('manual');

// ---------------------------------------------------------------- renderer, as the game sets it up
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.autoClear = false;
const shared = createSharedUniforms();
setSharedUniforms(shared);
const pipeline = new Pipeline(renderer);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.04, 80);
camera.position.set(2.6, 2.0, 4.2);
scene.add(camera);
// pulses here never need the house's sound field: they all spread in straight lines (euclid)
const field = { W: 2, H: 2, minX: -50, minZ: -50, cell: 50, compute: () => new Float32Array(4), sample: () => 0 };
const pulses = new PulseSystem(field, shared);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 1.25, 0);
controls.enableDamping = true;
controls.update();
const M = createMaterials();

// a floor, and a wall with a doorway (2.1 m, like the house) for scale and the doorway squeeze
const stage = new THREE.Group();
scene.add(stage);
const floorMat = revealMaterial({ color: 0x6b5a48, pattern: PAT.FLOORBOARD });
const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), floorMat);
floor.rotation.x = -Math.PI / 2;
stage.add(floor);
const wallMat = revealMaterial({ color: 0x8a8070, pattern: PAT.WALLPAPER });
for (const [x, w] of [[-3.1, 4.4], [3.68, 3.24]]) {
  const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 2.7, 0.12), wallMat);
  wall.position.set(x, 1.35, -2.4);
  stage.add(wall);
}
const lintel = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.6, 0.12), wallMat);
lintel.position.set(1.6, 2.4, -2.4);
stage.add(lintel);

function resize() {
  const w = window.innerWidth, h = window.innerHeight, pr = Math.min(2, window.devicePixelRatio || 1);
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  pipeline.setSize(w, h, pr);
  // the panel covers the left: centre the picture on what is left visible
  const pw = w > 760 ? 360 : 0;
  camera.aspect = (w + pw) / h;
  if (pw) camera.setViewOffset(w + pw, h, 0, 0, w, h); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- the characters
const HUSH_GAIT = { idle: [0, 1.15], walk: [1.05, 1.15], investigate: [1.7, 1.2], hunt: [3.3, 1.55] };
// each animation: pose channel targets, gait (speed key), and an optional driver(t) for moving parts
const HUSH_ANIMS = {
  idle: { label: 'Idle', gait: 'idle' },
  walk: { label: 'Walk (wandering)', gait: 'walk' },
  investigate: { label: 'Walk (investigating)', gait: 'investigate' },
  hunt: { label: 'Run (hunting)', gait: 'hunt', pose: { hunch: 1 } },
  turn: { label: 'Walk, turning', gait: 'walk', drive: (t, p) => { p.turn = Math.sin(t * 0.9); } },
  listen: { label: 'Listening', pose: { listen: 1 }, drive: (t, p) => { p.look = Math.sin(t * 0.6) * 0.6; } },
  sniff: { label: 'Sniffing', drive: (t, p) => { if (Math.floor(t * 0.8) !== Math.floor((t - 1 / 60) * 0.8)) p.sniff = 1; } },
  doorway: { label: 'Squeezing through a doorway', gait: 'walk', pose: { squeeze: 1, hunch: 0.9 } },
  push: { label: 'Pushing a door open', pose: { reach: 0 }, door: true },
  reach: { label: 'Reaching (old, any spot)', pose: { reach: 1, hunch: 0.4 } },
  checkWardrobe: { label: 'Checking the wardrobe', pose: { listen: 0.3 }, spot: 'wardrobe' },
  checkCloset: { label: 'Checking the linen closet', pose: { listen: 0.3 }, spot: 'closet' },
  checkBed: { label: 'Checking under the bed', pose: { listen: 0.3 }, spot: 'bed' },
  grab: { label: 'Grabbing you', pose: { grab: 1, jaw: 0.6 } },
  scare: { label: 'Jumpscare (jaw open, thrashing)', pose: { grab: 1, jaw: 1, thrash: 1 } },
  stunned: { label: 'Stunned', pose: { stagger: 1 } },
  asleep: { label: 'Asleep (sitting)', pose: { sit: 1 }, chair: true },
  stir: { label: 'Stirring in his sleep', pose: { sit: 1 }, chair: true, drive: (t, p) => { p.stir = 0.5 + 0.5 * Math.sin(t * 0.7); } },
};
const CHANNELS = ['speed', 'hunch', 'listen', 'look', 'sniff', 'reach', 'grab', 'jaw', 'thrash', 'stagger', 'sit', 'stir', 'squeeze', 'turn'];

class HushActor {
  constructor(m) {
    this.m = m;
    this.phase = 0;
    this.anim = 'walk';
    this.around = false;
    this.t = 0;
    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.override = null; // { channel: value } from the pose sliders
    this.stepAcc = 0;
  }
  update(dt) {
    const A = HUSH_ANIMS[this.anim], p = this.m.pose;
    this.t += dt;
    const [speed, stride] = HUSH_GAIT[A.gait || 'idle'];
    const target = { hunch: 0, listen: 0, look: 0, reach: 0, grab: 0, jaw: 0, thrash: 0, stagger: 0, sit: 0, stir: 0, squeeze: 0, turn: 0, ...(A.pose || {}) };
    for (const k of Object.keys(target)) p[k] = (p[k] ?? 0) + (target[k] - (p[k] ?? 0)) * Math.min(1, dt * 4);
    p.speed = (p.speed ?? 0) + (speed - (p.speed ?? 0)) * Math.min(1, dt * 6);
    p.reachArm = null;
    p.doorPaw = null;
    if (A.drive) A.drive(this.t, p);
    p.spot = null;
    const lead = this === newHush || !newHush || !newHush.m.root.visible; // one prop: the Blender model's when shown
    if (A.door && lead) pushDemo(this, dt);
    if (A.spot) spotDemo(this, A.spot, lead);
    if (A.chair && lead) { hushChair.visible = true; hushChair.position.set(this.pos.x, 0, this.pos.z - 0.25); }
    p.sniff = Math.max(0, (p.sniff || 0) - dt * 1.4);
    if (this.override) Object.assign(p, this.override);
    const moved = p.speed * dt;
    const prev = Math.floor(this.phase / Math.PI);
    this.phase += (moved / stride) * Math.PI;
    // walking round a circle (2 m) instead of on the spot, so you can see whether the feet slide
    if (this.around && moved > 0) {
      this.heading += moved / 2;
      this.pos.set(Math.sin(this.heading) * 2, 0, Math.cos(this.heading) * 2 - 0.4);
    } else if (!this.around) { this.pos.set(this.home || 0, 0, 0); this.heading = 0; }
    this.m.root.position.copy(this.pos);
    this.m.root.rotation.y = this.around ? this.heading + Math.PI / 2 : 0;
    // his footfalls light the room, as in the game (red, from his feet)
    if (Math.floor(this.phase / Math.PI) !== prev && p.speed > 0.3 && view.autoSounds) {
      const hunting = p.speed > 2.5;
      pulses.emit({ x: this.pos.x, y: 0.05, z: this.pos.z, radius: hunting ? 6.5 : 4.2, strength: hunting ? 1 : 0.8, color: PULSE.HUSH, speed: 9, euclid: true });
    }
    if (this.m.animate) this.m.animate(dt, this.t, this.phase); // (the game's: clips and code layers)
    else animateHush(this.m, dt, this.t, this.phase);
    if (A.spot && this.m.spotDoors && spotProps.wardDoors[A.spot]) for (const s of [0, 1]) spotProps.wardDoors[A.spot][s].rotation.y = (s ? 1 : -1) * this.m.spotDoors[s];
  }
}

// Pushing a door: a real house door (Door.js) DOOR_AT m in front of him, closed across his way, its
// latch side on his right. The cycle is the game's (MrHush.openDoors): he waits at the door, the paw
// comes up to the panel over the last 0.45 s (pose.doorPaw, as the game sets it), then shoves: the
// door swings open at the casual speed (2.6 rad/s) and the paw rides it until it is out of reach.
// Then it swings shut again and he goes again.
const DOOR_AT = 1.25, PUSH_CYCLE = 5.5, PUSH_AT = 1.6;
const demoDoor = new Door(M, { id: 'demo', name: 'Demo door', hx: -0.46, hz: DOOR_AT, baseRot: 0, openSign: -1 });
demoDoor.fixedSign = true;
demoDoor.group.visible = false;
scene.add(demoDoor.group);
function pushDemo(a, dt) {
  const d = demoDoor, c = a.t % PUSH_CYCLE, n = Math.floor(a.t / PUSH_CYCLE), p = a.m.pose;
  d.group.visible = true;
  d.hinge.set(a.pos.x - 0.46, a.pos.z + DOOR_AT);
  d.group.position.set(d.hinge.x, 0, d.hinge.y);
  if (a.pushN !== n) { a.pushN = n; d.angle = 0; d.target = 0; d.moving = false; d._apply(); a.sniffed = a.shoved = a.shut = false; }
  if (c > 0.3 && !a.sniffed) { a.sniffed = true; p.sniff = 0.5; }
  if (c >= PUSH_AT && !a.shoved) { a.shoved = true; d.setTarget(true, 2.6); }
  if (c >= PUSH_CYCLE - 1.6 && !a.shut) { a.shut = true; d.setTarget(false, 1.2); }
  d.update(dt);
  // the game's arm ramp: up over the last 0.45 s of the wait, held while it swings, down when done
  const w = c < PUSH_AT ? Math.min(1, Math.max(0, (c - (PUSH_AT - 0.45)) / 0.45)) : d.angle < 0.95 && c < PUSH_CYCLE - 1.6 ? 1 : 0;
  if (w > 0) { p.reachArm = [0, 0.45 * w]; p.doorPaw = { door: d, arm: 1, w }; }
}

// Checking hiding spots: stand-ins for the house's furniture at the game's distances (he stops at the
// spot's `hushAt`, 1.05 m from a wardrobe's centre, 1.55 m from the bed's), facing him. The wardrobe is
// props.js's size with real hinged doors (the house's are fixed, part of one mesh): their angles come
// from the model (m.spotDoors). The bed is the house's own. The cycle runs the game's check (2.6 s, as
// MrHush sets pose.spot), then a pause.
const SPOT_DIST = { wardrobe: 1.05, closet: 1.05, bed: 1.55 }, CHECK_DUR = 2.6, CHECK_CYCLE = 4.2;
const spotProps = { group: {}, wardDoors: {} };
for (const kind of ['wardrobe', 'closet']) {
  const { W, D } = SPOT, h = 2.05;
  const g = buildGroup((b) => {
    b.box(M.darkWood, -W / 2, 0.08, -D / 2, -W / 2 + 0.03, h, D / 2 - 0.04);
    b.box(M.darkWood, W / 2 - 0.03, 0.08, -D / 2, W / 2, h, D / 2 - 0.04);
    b.box(M.darkWood, -W / 2, 0.08, -D / 2, W / 2, h, -D / 2 + 0.03);
    b.box(M.darkWood, -W / 2 - 0.02, h, -D / 2 - 0.02, W / 2 + 0.02, h + 0.08, D / 2 + 0.02);
    b.box(M.darkWood, -W / 2, 0, -D / 2 + 0.02, W / 2, 0.1, D / 2);
  });
  spotProps.wardDoors[kind] = [-1, 1].map((sx) => {
    const pivot = new THREE.Group();
    pivot.position.set(sx * W / 2, 0, D / 2 - 0.02);
    pivot.add(buildGroup((b) => {
      const x0 = sx < 0 ? 0.01 : -W / 2 + 0.01, x1 = sx < 0 ? W / 2 - 0.01 : -0.01;
      b.box(M.wood, x0, 0.12, -0.02, x1, h, 0.02);
      for (let i = 0; i < 22; i++) b.boxC(M.wood, (x0 + x1) / 2, 0.26 + i * 0.078, 0.025, W / 2 - 0.14, 0.05, 0.012, -0.6, 0, 0);
      b.cyl(M.brass, sx < 0 ? W / 2 - 0.05 : -W / 2 + 0.05, 1.05, 0.035, 0.012, 0.012, 0.03, 8, Math.PI / 2);
    }));
    g.add(pivot);
    return pivot;
  });
  spotProps.group[kind] = g;
}
spotProps.group.bed = buildGroup((b) => P.bed(b, M, 1.5, 2.05, { blanket: M.fabricGreen }));
for (const g of Object.values(spotProps.group)) { g.visible = false; scene.add(g); }
// his armchair (the house's: props.js armchair stretched 1.6 x 1.45); he sits 0.25 m forward of its centre
const hushChair = buildGroup((b) => P.armchair(b, M, undefined, { sx: 1.6, sz: 1.45 }));
hushChair.visible = false;
scene.add(hushChair);
const hideSpotProps = () => { for (const g of Object.values(spotProps.group)) g.visible = false; hushChair.visible = false; };
function spotDemo(a, kind, lead) {
  const c = a.t % CHECK_CYCLE, p = a.m.pose, g = spotProps.group[kind];
  if (lead) {
    g.visible = true;
    g.position.set(a.pos.x, 0, a.pos.z + SPOT_DIST[kind]);
    g.rotation.y = Math.PI; // its front (the bed's foot) toward him
  }
  const on = c < CHECK_DUR;
  p.reach = on && !a.m.after ? Math.min(1, c * 2.5) : 0; // (the old model's whole check pose, as the game sets it)
  if (on) p.spot = { kind, x: a.pos.x, z: a.pos.z + SPOT_DIST[kind], face: Math.PI, t: c, dur: CHECK_DUR };
  if (kind === 'closet' && on && Math.floor(c * 1.3) !== Math.floor((c - 1 / 30) * 1.3)) p.sniff = 0.6;
}

// Thimble: the real class, with a stand-in for the parts of the game it touches
const fakeGame = { scene, camera, pipeline, time: 0, player: { pos: new THREE.Vector3(0, 0, 3) }, audio: { play() {}, musicBox: () => ({ stop() {} }) }, subtitle() {}, blink: 0 };
const THIMBLE_ANIMS = {
  seated: { label: 'In his chair, rocking' },
  climb: { label: 'Climbing down from the chair' },
  crawl: { label: 'Crawling' },
  frozen: { label: 'Frozen (you looked)' },
  cling: { label: 'On your face (the kill)' },
};
class ThimbleActor {
  constructor(blender = false) {
    const rocker = buildGroup((b) => P.rockingChair(b, M));
    rocker.position.set(-0.9, 0, -0.6);
    this.ox = 0; // side by side: shifted along x
    rocker.rotation.y = 0.5;
    scene.add(rocker);
    this.rocker = rocker;
    this.th = new Thimble(fakeGame, rocker);
    this.ready = blender ? this.th.useBlenderModel() : Promise.resolve(true);
    this.anim = 'crawl';
    this.t = 0;
    this.agit = 0.5;
    this.frozenPh = 2.3;
  }
  set visible(v) { this.rocker.visible = v; this.th.doll.visible = v; }
  update(dt) {
    const th = this.th, d = th.doll, ox = this.ox;
    this.rocker.position.x = -0.9 + ox;
    this.t += dt;
    fakeGame.time = this.t;
    if (this.anim === 'scare') return; // (the jumpscare drives him: thimbleScare)
    th.a = this.agit;
    th.pulse = Math.max(0, (th.pulse || 0) - dt * 2.2);
    if ((this.beatT = (this.beatT ?? 1) - dt) <= 0) { this.beatT = 2.6 - 2.05 * Math.pow(this.agit, 1.1); th.pulse = 1; }
    const scale = 1 + 0.45 * this.agit;
    this.rocker.rotation.x = 0;
    if (this.anim === 'seated') {
      if (d.parent !== this.rocker) th.toChair();
      th.ph = (th.ph || 0) + dt * 0.6;
      this.rocker.rotation.x = Math.sin(this.t * (2.2 + this.agit * 4.5)) * (0.03 + this.agit * 0.1);
      th.tilt = 0.28 + Math.sin(this.t * 0.8) * 0.15;
      th.seatPose(dt); // (the game's: the seated clip, the Blender doll's hands on the armrests)
    } else {
      if (d.parent !== scene) scene.attach(d);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(scale);
      th.headYaw = 0;
      th.tilt = 0.28 + Math.sin(this.t * 1.3) * 0.12;
      if (this.anim === 'climb') {
        // the game's climb (Thimble.climbAt): down over 3.8 s, a moment on all fours, back in his chair
        const c = this.t % 5.2, k = Math.min(1, c / 3.8);
        const land = this.rocker.localToWorld(new THREE.Vector3(0, 0, 0.67));
        th.ph = (th.ph || 0) + dt * 0.6;
        th.climbAt(k, land.x, land.z, this.rocker.rotation.y);
      } else if (this.anim === 'crawl') {
        const x = ((this.t * 0.42) % 3) - 1.5;
        d.position.set(x + ox, 0, 0.3);
        d.rotation.y = Math.PI / 2;
        th.ph = (th.ph || 0) + dt * 0.42 * 26;
        th.crawlPose(); // (the game's: hands and knees planted, stepping with the distance moved)
      } else if (this.anim === 'frozen') {
        // you looked: he stops dead, nothing moves (not even his head)
        d.position.set(ox, 0, 0.3);
        d.rotation.y = 0.4;
        th.tilt = 0.28;
        th.ph = this.frozenPh;
        th.crawlPose();
      } else if (this.anim === 'cling') {
        d.position.set(ox, 0.9, 0.3);
        th.ph = (th.ph || 0) + dt * 34;
        th.tilt = 0.3 + Math.sin(this.t * 23) * 0.2;
        th.clingPose(1); // (the game's kill: the cling clip)
      }
    }
    th.key.rotation.z -= dt * (0.3 + this.agit * 3.2) * (this.anim === 'frozen' ? 0 : 1);
    if (this.anim !== 'frozen') th.updateListeners(dt, 1.2);
    th.applyGlow(view.light === 'lit' ? 0 : 0.015 + 0.22 * this.agit);
  }
}

// ---------------------------------------------------------------- view state
const view = { tab: 'blender', light: 'game', ambient: 0.35, autoSounds: true, paused: false, speed: 1 };
const actors = {};
const oldHush = new HushActor(createHushModel());
scene.add(oldHush.m.root);
actors.current = oldHush;
const thimble = new ThimbleActor();
actors.thimble = thimble;
const thimbleB = new ThimbleActor(true); // the Blender-built doll
actors.thimbleB = thimbleB;
const isDoll = (t) => t.startsWith('thimble');
const dolls = () => [thimble, thimbleB].filter((a) => a.th.doll.visible);
let newHush = null;
let loadError = null;
const ready = loadHushModel('models/hush.glb').then((m) => {
  newHush = new HushActor(m);
  scene.add(m.root);
  actors.blender = newHush;
  applyTab();
}).catch((e) => { loadError = e; console.error(e); renderPanel(); });

function applyTab() {
  const t = view.tab;
  demoDoor.group.visible = false;
  hideSpotProps();
  oldHush.m.root.visible = t === 'current' || t === 'compare';
  if (newHush) newHush.m.root.visible = t === 'blender' || t === 'compare';
  thimble.visible = t === 'thimble' || t === 'thimbles';
  thimbleB.visible = t === 'thimbleB' || t === 'thimbles';
  thimble.ox = t === 'thimbles' ? -0.55 : 0;
  thimbleB.ox = t === 'thimbles' ? 0.55 : 0;
  oldHush.home = t === 'compare' ? -0.9 : 0;
  if (newHush) newHush.home = t === 'compare' ? 0.9 : 0;
  controls.target.set(0, isDoll(t) ? 0.4 : 1.25, 0);
  if (isDoll(t)) camera.position.set(1.4, 1.0, t === 'thimbles' ? 2.8 : 2.2);
  else camera.position.set(2.6, 2.0, t === 'compare' ? 5.2 : 4.2);
  controls.update();
  renderPanel();
}
const hushes = () => [oldHush, newHush].filter((a) => a && a.m.root.visible);

// lighting: the game's look (dark, lit only by sound pulses) or plainly lit to study the shape
function applyLight() {
  const a = shared.uAmbient.value;
  if (view.light === 'lit') a.set(0.85, 0.82, 0.78, view.ambient);
  else a.set(0.5, 0.6, 0.7, 0.0);
  shared.uPlayer.value.set(camera.position.x, camera.position.y - 0.3, camera.position.z, view.light === 'lit' ? 0 : 0.05);
}
function clap() {
  const c = camera.position;
  pulses.emit({ x: c.x, y: 0.1, z: c.z, radius: 8, strength: 1, color: PULSE.PLAYER, speed: 11, euclid: true });
}
let nightT = 0, clapT = 2;

// ---------------------------------------------------------------- the jumpscare, from your eyes
// The game's grab scare (Game.startScare / scareFX / updateScareFX / updateScare, numbers copied:
// keep them in sync if you retune): the camera is put where your eyes would be, 0.9 m from his face
// (the lunge), easing back to arm's length (GRAB_DIST 1.15); a strobe of white and red flashes with
// black cut frames, a lens warp and a jolt on each, the field of view punched in, his head thrashing
// with the jaw torn open, red pulses lighting his face, the same sounds. Then the struggle hold (the
// camera shaking, the jaw chomping) until the camera is handed back.
const SCARE_STROBE = [0, 0.09, 0.2, 0.33, 0.5, 0.72];
const GRAB_DIST = 1.15, SCARE_NEAR = 0.9, EYE_Y = 1.62, GAME_FOV = 72, SCARE_LEN = 3.2;
const audio = new AudioEngine();
function startAudio() {
  if (audio.ready) return;
  audio.vol = { ...audio.vol, master: VOLUME_SCALE.master, music: VOLUME_SCALE.music, sfx: VOLUME_SCALE.sfx, amb: VOLUME_SCALE.amb };
  audio.occlusion = () => 0;
  audio.init();
  if (audio.ready) audio.setListener({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 });
}
const sfx = (name, o) => { if (audio.ready) audio.play(name, o); };
let scare = null;
const _head = new THREE.Vector3(), _eye = new THREE.Vector3(), _look = new THREE.Vector3();
function lightFace(a, k = 1) {
  a.m.head.getWorldPosition(_head);
  pulses.emit({ x: _head.x, y: _head.y, z: _head.z, radius: 2.6, strength: k, color: PULSE.HUSH, speed: 30, hold: 0.5, tail: 0.6, euclid: true });
}
function jumpscare() {
  if (isDoll(view.tab)) { thimbleScare(); return; }
  const a = view.tab === 'current' ? oldHush : (newHush || oldHush);
  if (scare) endScare();
  startAudio();
  scare = { t: 0, i: 0, black: 0, red: 1, white: 0, distort: 0.3, shake: 2, roll: 0, a, anim: a.anim, around: a.around, override: a.override };
  a.around = false; a.anim = 'scare'; a.override = { speed: 0, grab: 1, jaw: 1, thrash: 1 };
  controls.enabled = false;
  lightFace(a);
  sfx('jumpscare', { gain: 1.0, reverb: 0.2 });
  sfx('shriek', { gain: 0.85, reverb: 0.15, delay: 0.03 });
  sfx('hush_wet', { gain: 0.8, delay: 0.05 });
  sfx('scare_tail', { gain: 0.7, reverb: 0.3, delay: 0.12 });
  sfx('heart_lub', { bus: 'self', gain: 1, rate: 0.45, delay: 1.05, reverb: 0 });
  sfx('heart_dub', { bus: 'self', gain: 0.8, rate: 0.47, delay: 1.25, reverb: 0 });
  renderPanel();
}
function endScare() {
  const S = scare;
  scare = null;
  if (S.kind === 'thimble') {
    const th = S.a.th;
    th.kill = null; th.doll.quaternion.identity(); pipeline.fx.uAgit.value = 0;
    S.a.anim = S.anim;
  } else { S.a.anim = S.anim; S.a.around = S.around; S.a.override = S.override; }
  const fx = pipeline.fx;
  fx.uRed.value = 0; fx.uWhite.value = 0; fx.uFade.value = 0; fx.uDistort.value = 0; fx.uCA.value = 0.0035;
  camera.fov = 50; camera.up.set(0, 1, 0); camera.updateProjectionMatrix();
  controls.enabled = true;
  applyTab();
}
// Thimble's kill, from your eyes (Holdout.thimbleKill / updateThimbleKill, Game.scareFX /
// updateScareFX; numbers copied, keep in sync): you sit in the holdout chair looking away; your head is
// yanked round to him (forcedLook speed 30, a sideways jolt), a red pulse lights him, and he leaps from
// the floor onto your face (TH_LEAP s) with the strobe, cut frames and sounds of a grab; he clings and
// claws (Thimble.updateKill: the game's own code) until the game would show the death screen (TH_KILL),
// here a fade to black.
const TH_LEAP = [0.16, 0.32], TH_KILL = 1.1, SEAT_EYE = 0.95; // (house.holdoutSeat.y: your eyes in the holdout chair)
function thimbleScare() {
  const a = view.tab === 'thimble' ? thimble : thimbleB, th = a.th;
  if (scare) endScare();
  startAudio();
  // he is on all fours on the floor, off to your left; you face the door (to your right)
  if (th.doll.parent !== scene) scene.attach(th.doll);
  th.doll.position.set(a.ox - 0.7, 0, 0.2); th.doll.rotation.set(0, 0.9, 0); th.doll.scale.setScalar(1.45);
  th.headYaw = 0; th.crawlPose();
  scene.updateMatrixWorld(true);
  const eye = new THREE.Vector3(a.ox + 0.5, SEAT_EYE, 1.9);
  camera.position.copy(eye); camera.up.set(0, 1, 0);
  camera.lookAt(eye.x + 1, eye.y - 0.05, eye.z - 0.4);
  camera.fov = GAME_FOV; camera.updateProjectionMatrix();
  scare = { kind: 'thimble', t: 0, i: 0, strobe: -1, black: 0, red: 0, white: 0, distort: 0, shake: 1.0, roll: (Math.random() < 0.5 ? -1 : 1) * 0.22, a, anim: a.anim, eye };
  a.anim = 'scare';
  controls.enabled = false;
  th.startKill();
  const p = th.worldPos;
  sfx('scare_stab', { gain: 0.6, rate: 0.7 });
  sfx('hush_wet', { gain: 0.5, rate: 1.6 });
  pulses.emit({ x: p.x, y: 0.6, z: p.z, radius: 2.2, strength: 1, color: PULSE.HUSH, speed: 20, hold: 1.5, tail: 0.6, euclid: true });
  renderPanel();
}
const _q = new THREE.Quaternion(), _m4 = new THREE.Matrix4();
function updateThimbleScare(dt) {
  const S = scare, th = S.a.th;
  S.t += dt;
  const t = S.t;
  // yanked round to him until the leap starts; after that he comes to you
  const sh = S.shake * 0.05, r = () => Math.random() * 2 - 1;
  camera.position.set(S.eye.x + r() * sh, S.eye.y + r() * sh, S.eye.z + r() * sh * 0.5);
  if (t < TH_LEAP[0]) {
    const p = th.worldPos;
    _m4.lookAt(camera.position, p, camera.up);
    _q.setFromRotationMatrix(_m4);
    camera.quaternion.slerp(_q, 1 - Math.exp(-30 * dt));
  }
  camera.rotateZ(S.roll * dt * 4 + r() * sh * 0.3 * dt * 30);
  camera.updateMatrixWorld();
  th.updateKill(dt, t, TH_LEAP);
  // the grab's strobe (Game.scareFX) as he lands
  if (S.strobe < 0 && t >= TH_LEAP[1] - 0.04) {
    S.strobe = t; S.red = 1; S.distort = 0.3; S.shake = 2.0;
    sfx('jumpscare', { gain: 1.0, reverb: 0.2 }); sfx('shriek', { gain: 0.85, reverb: 0.15, delay: 0.03 });
    sfx('hush_wet', { gain: 0.8, delay: 0.05 }); sfx('scare_tail', { gain: 0.7, reverb: 0.3, delay: 0.12 });
    sfx('drag', { gain: 0.5, rate: 2.2, reverb: 0 }); // porcelain fingers on your skin
    sfx('heart_lub', { bus: 'self', gain: 1, rate: 0.45, delay: 1.05, reverb: 0 });
    sfx('heart_dub', { bus: 'self', gain: 0.8, rate: 0.47, delay: 1.25, reverb: 0 });
  }
  if (S.strobe >= 0) {
    const ts = t - S.strobe;
    while (S.i < SCARE_STROBE.length && ts >= SCARE_STROBE[S.i]) {
      const k = S.i++, fade = 1 - k / SCARE_STROBE.length;
      if (k % 2 === 0) S.white = 0.1 + 0.9 * fade; else { S.red = 1; S.black = 1; }
      S.distort = Math.max(S.distort, 0.3 * fade);
      S.shake = Math.max(S.shake, 1.2 + fade);
      S.roll += (Math.random() < 0.5 ? -1 : 1) * 0.1 * fade;
      if (k > 0) sfx('scare_stab', { gain: 0.15 + 0.5 * fade, rate: 0.9 + Math.random() * 0.3, reverb: 0 });
    }
  }
  S.black = Math.max(0, S.black - dt * 20);
  S.red *= Math.exp(-dt * 2.2); S.white *= Math.exp(-dt * 14); S.distort *= Math.exp(-dt * 4);
  S.shake *= Math.exp(-dt * 4); S.roll *= Math.exp(-dt * 5);
  // the game cuts to the death screen at TH_KILL: fade to black there
  const out = Math.min(1, Math.max(0, (t - TH_KILL) / 0.35));
  const fx = pipeline.fx;
  fx.uRed.value = S.red * 0.45; fx.uWhite.value = S.white; fx.uFade.value = Math.max(S.black, out);
  fx.uDistort.value = S.distort; fx.uCA.value = 0.0028 + S.red * 0.01;
  if (t > TH_KILL + 0.6) endScare();
}

function updateScare(dt) {
  if (scare.kind === 'thimble') { updateThimbleScare(dt); return; }
  const S = scare, a = S.a;
  S.t += dt;
  const t = S.t;
  while (S.i < SCARE_STROBE.length && t >= SCARE_STROBE[S.i]) {
    const k = S.i++, fade = 1 - k / SCARE_STROBE.length;
    if (k % 2 === 0) { S.white = 0.1 + 0.9 * fade; if (k > 0) lightFace(a, 0.7 * fade + 0.3); }
    else { S.red = 1; S.black = 1; }
    S.distort = Math.max(S.distort, 0.3 * fade);
    S.shake = Math.max(S.shake, 1.2 + fade);
    S.roll += (Math.random() < 0.5 ? -1 : 1) * 0.1 * fade;
    if (k > 0) sfx('scare_stab', { gain: 0.15 + 0.5 * fade, rate: 0.9 + Math.random() * 0.3, reverb: 0 });
  }
  S.black = Math.max(0, S.black - dt * 20);
  S.red *= Math.exp(-dt * 2.2); S.white *= Math.exp(-dt * 14); S.distort *= Math.exp(-dt * 4);
  S.shake = Math.max(S.shake * Math.exp(-dt * 4), 0.6); // held: the view never stops shaking
  S.roll *= Math.exp(-dt * 5);
  // his head thrashes, the jaw torn open; then the struggle's chomping
  a.override.thrash = t < 0.9 ? 1 - t / 0.9 : 0;
  a.override.jaw = t < 1.1 ? 1 : 0.8 + Math.sin(time * 30) * 0.2;
  if (t > 1.1 && ((t * 6) % 1) < dt * 6) sfx('hush_wet', { gain: 0.12, rate: 1.4 });
  // your eyes: his face right on you, then settling back to arm's length
  const k = Math.min(1, Math.max(0, (t - 0.22) / 0.45)), e = k * k * (3 - 2 * k);
  const d = SCARE_NEAR + (GRAB_DIST - SCARE_NEAR) * e;
  a.m.root.updateWorldMatrix(true, true);
  a.m.head.getWorldPosition(_head);
  _eye.set(a.pos.x, EYE_Y, a.pos.z + d);
  const dx = _eye.x - _head.x, dz = _eye.z - _head.z, dl = Math.hypot(dx, dz) || 1;
  _look.set(_head.x + (dx / dl) * 0.22, _head.y - 0.16, _head.z + (dz / dl) * 0.22);
  const sh = S.shake * 0.05, r = () => Math.random() * 2 - 1;
  camera.position.set(_eye.x + r() * sh, _eye.y + r() * sh, _eye.z + r() * sh * 0.5);
  camera.up.set(0, 1, 0);
  camera.lookAt(_look);
  camera.rotateZ(S.roll + r() * sh * 0.3);
  const punch = t < 0.09 ? t / 0.09 : Math.max(0, 1 - (t - 0.09) / 0.8);
  camera.fov = GAME_FOV - 22 * punch;
  camera.updateProjectionMatrix();
  const fx = pipeline.fx;
  fx.uRed.value = S.red * 0.45; fx.uWhite.value = S.white; fx.uFade.value = S.black;
  fx.uDistort.value = S.distort; fx.uCA.value = 0.0028 + S.red * 0.01;
  if (t > SCARE_LEN) endScare();
}

// ---------------------------------------------------------------- loop
let time = 0;
function step(dt) {
  if (!view.paused) {
    const d = dt * view.speed;
    time += d;
    if (isDoll(view.tab)) for (const a of dolls()) a.update(d);
    else for (const a of hushes()) a.update(d);
    // the nightlight's slow breathing glow, and (if on) your own sound every few seconds
    if ((nightT -= d) <= 0) { nightT = 2.4; pulses.emit({ x: -2.5, y: 0.3, z: 1.5, radius: 6.5, strength: 0.42, color: PULSE.WORLD, speed: 4, linger: 1.8, euclid: true }); }
    if (view.autoSounds && (clapT -= d) <= 0) { clapT = 3.2; clap(); }
    if (scare) updateScare(d);
  }
  pulses.update(view.paused ? 0 : dt * view.speed);
  shared.uTime.value = time;
  applyLight();
  if (!scare) controls.update();
  pipeline.render(scene, camera, time, dt);
}
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  step(dt);
  requestAnimationFrame(frame);
}
if (!manual) requestAnimationFrame(frame);
// for headless checks: ?manual, then __viewer.step(seconds) and a screenshot
window.__viewer = {
  ready: Promise.all([ready, thimbleB.ready]), view, actors, pulses, clap, jumpscare,
  step: (sec, fps = 30) => { for (let i = 0; i < Math.round(sec * fps); i++) step(1 / fps); },
  set: (o) => { Object.assign(view, o); applyTab(); },
  anim: (name) => { for (const a of [oldHush, newHush, thimble, thimbleB]) if (a && (HUSH_ANIMS[name] && !(a instanceof ThimbleActor) || THIMBLE_ANIMS[name] && a instanceof ThimbleActor)) a.anim = name; demoDoor.group.visible = false; hideSpotProps(); renderPanel(); },
  demoDoor,
  camera, controls,
};

// ---------------------------------------------------------------- panel (notes as on the sound page)
const NOTES_KEY = 'sensitivity.modelnotes.v1';
let notes = {};
try { notes = JSON.parse(localStorage.getItem(NOTES_KEY) || '{}'); } catch (e) { notes = {}; }
const TAGS_MODEL = ['Bigger', 'Smaller', 'Wrong shape', 'More detail', 'Less detail', 'Creepier', 'Clipping', 'Redo it'];
const TAGS_ANIM = ['Faster', 'Slower', 'Stiff', 'Too floaty', 'More weight', 'Feet slide', 'Clipping', 'Creepier', 'Redo it'];
const isEmpty = (n) => !n || (!(n.text || '').trim() && !(n.tags || []).length);
const saveNotes = () => {
  for (const k of Object.keys(notes)) if (isEmpty(notes[k])) delete notes[k];
  try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes)); } catch (e) { /* storage off */ }
};
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
};
const slider = (label, min, max, stepv, value, onInput, fmt = (v) => v.toFixed(2)) => {
  const val = el('span', { class: 'val' }, fmt(value));
  const r = el('input', { type: 'range', min, max, step: stepv, value });
  r.addEventListener('input', () => { const v = +r.value; val.textContent = fmt(v); onInput(v); });
  return el('label', {}, label, r, val);
};
function noteBox(key, tags, placeholder) {
  const n = notes[key] || { text: '', tags: [] };
  n.tags ||= [];
  const box = el('div', { class: 'edit' + (isEmpty(n) ? '' : ' changed') });
  const touched = () => { notes[key] = n; saveNotes(); box.classList.toggle('changed', !isEmpty(n)); };
  box.append(el('div', { class: 'tags' }, tags.map((t) => {
    const b = el('button', { class: 'tag' + (n.tags.includes(t) ? ' on' : '') }, t);
    b.addEventListener('click', () => { n.tags = n.tags.includes(t) ? n.tags.filter((x) => x !== t) : [...n.tags, t]; b.classList.toggle('on', n.tags.includes(t)); touched(); });
    return b;
  })));
  const ta = el('textarea', { class: 'note', rows: 2, placeholder });
  ta.value = n.text || '';
  ta.addEventListener('input', () => { n.text = ta.value; touched(); });
  box.append(ta);
  return box;
}

const TABS = { blender: 'Mr. Hush (Blender)', current: 'Mr. Hush (current)', compare: 'Side by side', thimbleB: 'Thimble (Blender)', thimble: 'Thimble (current)', thimbles: 'Thimbles side by side' };
const panel = document.getElementById('panel');
function renderPanel() {
  const t = view.tab, isThimble = isDoll(t);
  const anims = isThimble ? THIMBLE_ANIMS : HUSH_ANIMS;
  const actor = isThimble ? (t === 'thimble' ? thimble : thimbleB) : (newHush || oldHush);
  const curAnim = isThimble && actor.anim === 'scare' && scare ? scare.anim : actor.anim; // (during Thimble's jumpscare: what he was doing)
  const name = { blender: 'hush (blender)', current: 'hush (current)', compare: 'hush (both)', thimbleB: 'thimble (blender)', thimble: 'thimble (current)', thimbles: 'thimble (both)' }[t];
  const copyBox = el('textarea', { class: 'export', readonly: '', style: 'display:none' });
  const copy = el('button', { onclick: async () => {
    const lines = Object.entries(notes).filter(([, v]) => !isEmpty(v)).map(([k, v]) => `${k}: ${[v.tags.join(', ').toLowerCase(), (v.text || '').trim() ? `"${v.text.trim().replace(/\s+/g, ' ')}"` : ''].filter(Boolean).join('; ')}`);
    const text = lines.length ? lines.join('\n') : '(no notes yet)';
    copyBox.value = text; copyBox.style.display = 'block';
    try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy notes'; }, 1500); } catch (e) { copyBox.select(); }
  } }, 'Copy notes');
  const poseBox = el('details', {}, el('summary', {}, 'Pose sliders'));
  if (!isThimble) {
    const ov = actor.override || {};
    poseBox.append(el('p', { class: 'muted' }, 'Hold any channel at a value of your choice (overrides the animation). Use these to show exactly what you mean.'));
    poseBox.append(el('label', {}, Object.assign(el('input', { type: 'checkbox' }), { checked: !!actor.override, onchange: (e) => { for (const a of hushes()) a.override = e.target.checked ? { ...ov } : null; renderPanel(); } }), 'Hold the sliders'));
    for (const c of CHANNELS) {
      const lim = c === 'speed' ? [0, 3.4] : c === 'look' || c === 'turn' ? [-1.2, 1.2] : [0, 1];
      poseBox.append(slider(c, lim[0], lim[1], 0.01, actor.m.pose[c] || 0, (v) => { for (const a of hushes()) { a.override ||= {}; a.override[c] = v; } }));
    }
  } else {
    poseBox.append(slider('Restlessness', 0, 1, 0.01, actor.agit, (v) => { thimble.agit = thimbleB.agit = v; }));
    poseBox.append(slider('Frozen pose', 0, 6.28, 0.01, actor.frozenPh, (v) => { thimble.frozenPh = thimbleB.frozenPh = v; }));
  }
  panel.replaceChildren(el('div', { class: 'st' },
    el('h1', {}, 'Model viewer'),
    el('div', { class: 'tabs' }, Object.entries(TABS).map(([k, v]) => el('button', { class: k === t ? 'on' : '', onclick: () => { view.tab = k; applyTab(); } }, v))),
    loadError && !['current', 'thimble', 'thimbleB', 'thimbles'].includes(t) ? el('p', { class: 'hot' }, 'Could not load models/hush.glb: ' + loadError.message) : null,
    el('h2', {}, 'View'),
    el('div', { class: 'ctl' },
      el('button', { class: view.light === 'game' ? 'on' : '', onclick: () => { view.light = 'game'; renderPanel(); } }, 'Game look'),
      el('button', { class: view.light === 'lit' ? 'on' : '', onclick: () => { view.light = 'lit'; renderPanel(); } }, 'Lit'),
      el('button', { onclick: clap }, 'Make a sound'),
      el('button', { class: scare ? 'on' : '', onclick: jumpscare }, isThimble ? 'Thimble’s jumpscare (your view)' : 'Jumpscare (your view)'),
      el('label', {}, Object.assign(el('input', { type: 'checkbox' }), { checked: view.autoSounds, onchange: (e) => { view.autoSounds = e.target.checked; } }), 'Sounds on their own'),
      view.light === 'lit' ? slider('Light', 0.1, 1, 0.05, view.ambient, (v) => { view.ambient = v; }) : null),
    el('p', { class: 'muted' }, 'Drag to orbit, scroll to zoom, right-drag to pan. Game look is dark and lit only by sound: his footsteps (red), your sound every few seconds (white), the nightlight (amber). Jumpscare plays the kill as you would see it in the game (with sound): Mr. Hush’s grab on his tabs, Thimble leaping onto your face on Thimble’s; then hands the camera back.'),
    el('h2', {}, 'Animation'),
    el('div', { class: 'anims' }, Object.entries(anims).map(([k, a]) => el('button', { class: k === curAnim ? 'on' : '', onclick: () => { window.__viewer.anim(k); } }, a.label))),
    el('div', { class: 'ctl' },
      el('button', { class: view.paused ? 'on' : '', onclick: () => { view.paused = !view.paused; renderPanel(); } }, view.paused ? 'Play' : 'Pause'),
      el('button', { onclick: () => { const p = view.paused; view.paused = false; step(1 / 30); view.paused = p; } }, 'Step'),
      slider('Speed', 0.1, 2, 0.05, view.speed, (v) => { view.speed = v; }),
      !isThimble ? el('label', {}, Object.assign(el('input', { type: 'checkbox' }), { checked: actor.around, onchange: (e) => { for (const a of [oldHush, newHush]) if (a) a.around = e.target.checked; } }), 'Walk round a circle (shows foot sliding)') : null),
    poseBox,
    el('h2', {}, 'Notes'),
    el('p', { class: 'muted' }, `On the ${isThimble ? 'doll' : 'model'} (${TABS[t]}):`),
    noteBox(`${name}: model`, TAGS_MODEL, 'The model: shape, proportions, details…'),
    el('p', { class: 'muted' }, `On this animation (${anims[curAnim].label}):`),
    noteBox(`${name}: ${anims[curAnim].label}`, TAGS_ANIM, 'This animation: timing, weight, what feels wrong…'),
    el('div', { class: 'ctl' }, copy, el('button', { onclick: () => { if (confirm('Clear every note on this page?')) { notes = {}; saveNotes(); renderPanel(); } } }, 'Clear notes')),
    copyBox,
  ));
}
renderPanel();
