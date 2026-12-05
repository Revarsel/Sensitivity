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
import { loadHushModel } from '../entities/HushGltf.js';
import { Thimble } from '../entities/Thimble.js';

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
  push: { label: 'Pushing a door open', pose: { reach: 0 }, drive: (t, p) => { p.reachArm = [0.45 * (0.5 + 0.5 * Math.sin(t * 1.4)), 0]; } },
  reach: { label: 'Reaching (checking a hiding spot)', pose: { reach: 1, hunch: 0.4 } },
  grab: { label: 'Grabbing you', pose: { grab: 1, jaw: 0.6 } },
  scare: { label: 'Jumpscare (jaw open, thrashing)', pose: { grab: 1, jaw: 1, thrash: 1 } },
  stunned: { label: 'Stunned', pose: { stagger: 1 } },
  asleep: { label: 'Asleep (sitting)', pose: { sit: 1 } },
  stir: { label: 'Stirring in his sleep', pose: { sit: 1 }, drive: (t, p) => { p.stir = 0.5 + 0.5 * Math.sin(t * 0.7); } },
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
    if (A.drive) A.drive(this.t, p);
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
    animateHush(this.m, dt, this.t, this.phase);
    if (this.m.after) this.m.after(dt);
  }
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
  constructor() {
    const rocker = buildGroup((b) => P.rockingChair(b, M));
    rocker.position.set(-0.9, 0, -0.6);
    rocker.rotation.y = 0.5;
    scene.add(rocker);
    this.rocker = rocker;
    this.th = new Thimble(fakeGame, rocker);
    this.anim = 'crawl';
    this.t = 0;
    this.agit = 0.5;
    this.frozenPh = 2.3;
  }
  set visible(v) { this.rocker.visible = v; this.th.doll.visible = v; }
  update(dt) {
    const th = this.th, d = th.doll;
    this.t += dt;
    fakeGame.time = this.t;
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
      th.pose(0, th.ph);
    } else {
      if (d.parent !== scene) scene.attach(d);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(scale);
      th.headYaw = 0;
      th.tilt = 0.28 + Math.sin(this.t * 1.3) * 0.12;
      if (this.anim === 'climb') {
        const k = 0.5 - 0.5 * Math.cos(this.t * 1.2);
        const seat = this.rocker.localToWorld(new THREE.Vector3(0, 0.47, -0.04));
        d.position.set(seat.x + k * 0.55, seat.y * (1 - k) + Math.sin(k * Math.PI) * 0.06, seat.z + k * 0.45);
        d.rotation.y = this.rocker.rotation.y;
        th.pose(k, th.ph = (th.ph || 0) + dt * 0.6);
      } else if (this.anim === 'crawl') {
        const x = ((this.t * 0.42) % 3) - 1.5;
        d.position.set(x, 0, 0.3);
        d.rotation.y = Math.PI / 2;
        th.ph = (th.ph || 0) + dt * 0.42 * 26;
        th.pose(1, th.ph);
      } else if (this.anim === 'frozen') {
        d.position.set(0, 0, 0.3);
        d.rotation.y = 0.4;
        th.pose(1, this.frozenPh);
      } else if (this.anim === 'cling') {
        d.position.set(0, 0.9, 0.3);
        th.ph = (th.ph || 0) + dt * 34;
        th.tilt = 0.3 + Math.sin(this.t * 23) * 0.2;
        th.pose(0, th.ph, 1);
      }
    }
    th.key.rotation.z -= dt * (0.3 + this.agit * 3.2) * (this.anim === 'frozen' ? 0 : 1);
    th.updateListeners(dt, 1.2);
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
  oldHush.m.root.visible = t === 'current' || t === 'compare';
  if (newHush) newHush.m.root.visible = t === 'blender' || t === 'compare';
  thimble.visible = t === 'thimble';
  oldHush.home = t === 'compare' ? -0.9 : 0;
  if (newHush) newHush.home = t === 'compare' ? 0.9 : 0;
  controls.target.set(0, t === 'thimble' ? 0.4 : 1.25, 0);
  if (t === 'thimble') camera.position.set(1.4, 1.0, 2.2);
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

// ---------------------------------------------------------------- loop
let time = 0;
function step(dt) {
  if (!view.paused) {
    const d = dt * view.speed;
    time += d;
    if (view.tab === 'thimble') thimble.update(d);
    else for (const a of hushes()) a.update(d);
    // the nightlight's slow breathing glow, and (if on) your own sound every few seconds
    if ((nightT -= d) <= 0) { nightT = 2.4; pulses.emit({ x: -2.5, y: 0.3, z: 1.5, radius: 6.5, strength: 0.42, color: PULSE.WORLD, speed: 4, linger: 1.8, euclid: true }); }
    if (view.autoSounds && (clapT -= d) <= 0) { clapT = 3.2; clap(); }
  }
  pulses.update(view.paused ? 0 : dt * view.speed);
  shared.uTime.value = time;
  applyLight();
  controls.update();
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
  ready, view, actors, pulses, clap,
  step: (sec, fps = 30) => { for (let i = 0; i < Math.round(sec * fps); i++) step(1 / fps); },
  set: (o) => { Object.assign(view, o); applyTab(); },
  anim: (name) => { for (const a of [oldHush, newHush, thimble]) if (a && (HUSH_ANIMS[name] && a !== thimble || THIMBLE_ANIMS[name] && a === thimble)) a.anim = name; renderPanel(); },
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

const TABS = { blender: 'Mr. Hush (Blender)', current: 'Mr. Hush (current)', compare: 'Side by side', thimble: 'Thimble' };
const panel = document.getElementById('panel');
function renderPanel() {
  const t = view.tab, isThimble = t === 'thimble';
  const anims = isThimble ? THIMBLE_ANIMS : HUSH_ANIMS;
  const actor = isThimble ? thimble : (newHush || oldHush);
  const curAnim = actor.anim;
  const name = { blender: 'hush (blender)', current: 'hush (current)', compare: 'hush (both)', thimble: 'thimble' }[t];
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
    poseBox.append(slider('Restlessness', 0, 1, 0.01, thimble.agit, (v) => { thimble.agit = v; }));
    poseBox.append(slider('Frozen pose', 0, 6.28, 0.01, thimble.frozenPh, (v) => { thimble.frozenPh = v; }));
  }
  panel.replaceChildren(el('div', { class: 'st' },
    el('h1', {}, 'Model viewer'),
    el('div', { class: 'tabs' }, Object.entries(TABS).map(([k, v]) => el('button', { class: k === t ? 'on' : '', onclick: () => { view.tab = k; applyTab(); } }, v))),
    loadError && t !== 'current' && t !== 'thimble' ? el('p', { class: 'hot' }, 'Could not load models/hush.glb: ' + loadError.message) : null,
    el('h2', {}, 'View'),
    el('div', { class: 'ctl' },
      el('button', { class: view.light === 'game' ? 'on' : '', onclick: () => { view.light = 'game'; renderPanel(); } }, 'Game look'),
      el('button', { class: view.light === 'lit' ? 'on' : '', onclick: () => { view.light = 'lit'; renderPanel(); } }, 'Lit'),
      el('button', { onclick: clap }, 'Make a sound'),
      el('label', {}, Object.assign(el('input', { type: 'checkbox' }), { checked: view.autoSounds, onchange: (e) => { view.autoSounds = e.target.checked; } }), 'Sounds on their own'),
      view.light === 'lit' ? slider('Light', 0.1, 1, 0.05, view.ambient, (v) => { view.ambient = v; }) : null),
    el('p', { class: 'muted' }, 'Drag to orbit, scroll to zoom, right-drag to pan. Game look is dark and lit only by sound: his footsteps (red), your sound every few seconds (white), the nightlight (amber).'),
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
