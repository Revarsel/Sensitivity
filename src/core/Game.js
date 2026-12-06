import * as THREE from 'three';
import { resolveCircle } from './Collision.js';
import { Pipeline } from '../render/Pipeline.js';
import { createSharedUniforms, PulseSystem, PULSE } from '../render/Pulses.js';
import { setSharedUniforms } from '../render/RevealMaterial.js';
import { createMaterials } from '../world/Materials.js';
import { House } from '../world/House.js';
import { Player, MOVE, SURF_MUL } from '../entities/Player.js';
import { Input } from './Input.js';
import { AudioEngine } from '../audio/Audio.js';
import { NavGrid } from '../ai/Nav.js';
import { MrHush } from '../entities/MrHush.js';
import { UI } from '../ui/UI.js';
import { Interactions } from '../game/Interactions.js';
import { Throwables } from '../game/Throwables.js';
import { Chapter1 } from '../game/Chapter1.js';
import { Holdout } from '../game/Holdout.js';
import { TAPES, LORE_ORDER, OBJECTIVES, CHECKPOINTS } from '../game/Lore.js';
import { loadSettings, saveSettings, loadSave, writeSave, QUALITY, VOLUME_SCALE, DEFAULTS, DIFFICULTY } from './Settings.js';
import { playRecording, loadRecording } from '../audio/VoiceOver.js';
import { TUNE } from './Tuning.js';
import { Sandbox } from '../tools/Sandbox.js';

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// seconds after breaking free during which a second grab is fatal (he is stunned for the first 2)
// Breaking free when he grabs you: TUNE.mashTime seconds; each correct tap adds TUNE.mashTap and
// progress drains TUNE.mashDrain per second. About 4.3 alternating taps a second escapes (it used
// to need ~6.5 in 3.4 s, which was too much).
// The other two ways out of his grip (startStruggle picks one; the first grab is always the tapping).
// Shove the jaw: his jaw opens and shuts every TUNE.jawPeriod s; press interact within TUNE.jawWindow s (x the
// difficulty's struggle multiplier) of its widest, TUNE.jawHits times, within TUNE.jawTime. A press off the beat
// costs a hit. Play dead: he lifts you to his ear and listens; hold your breath within TUNE.stillGrace s and
// keep holding it, touching nothing else, for TUNE.stillTime s (/ the multiplier), within STILL_LIMIT.
const STILL_LIMIT = 6.5;
// (the escapes' numbers are in Tuning.js: mashTime/Tap/Drain, jawPeriod/Window/Hits/Time, stillTime/Grace)
const STRUGGLE_START = 0.55; // the scare's first moment, before any input counts
// how far in front of you he holds you when he grabs (his face fits the view)
const GRAB_DIST = 1.15;
// strength of the faint glow around the player (RevealMaterial near-field, 3 m)

// the jump scare's strobe: flash times in seconds (even = white, odd = red then a black frame)
const SCARE_STROBE = [0, 0.09, 0.2, 0.33, 0.5, 0.72];

// while a document is open: no movement or actions from the keys (the world still runs)
const NO_INPUT = { act: () => false, actHit: () => false, actUp: () => false, is: () => false, codes: () => [] };

export class Game {
  constructor(canvas, uiRoot) {
    this.canvas = canvas;
    this.time = 0;
    this.listeners = {};
    const params = new URLSearchParams(location.search);
    this.dev = params.has('dev');
    this.manual = params.has('manual');
    this.state = 'boot';
    this.paused = false;
    this.docOpen = false;
    this.sheet = null;
    this.settings = loadSettings();
    const save = loadSave();
    this.save = save || { cp: null, lore: [] };
    this.lore = new Set(this.save.lore || []);
    this.stats = { start: 0, heard: 0, thrown: 0, hid: 0, repelled: 0, survived: false };

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', alpha: false, preserveDrawingBuffer: this.dev });
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = false;
    this.renderer = renderer;

    this.shared = createSharedUniforms();
    setSharedUniforms(this.shared);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.settings.fov, 1, 0.04, 80);
    this.scene.add(this.camera);
    this.pipeline = new Pipeline(renderer);

    this.M = createMaterials();
    this.house = new House(this.M);
    this.scene.add(this.house.root);
    this.pulses = new PulseSystem(this.house.field, this.shared);

    this.audio = new AudioEngine();
    this.audio.occlusion = (x, z) => {
      const l = this.audio.listenerPos;
      const w = this.house.field.wallsBetween(l.x, l.z, x, z);
      return Math.min(1, w * 0.45);
    };
    // the code-built house is drawn; ?blenderHouse (or ?blenderShell) swaps in the Blender-built one
    // (house.glb: shell, furniture, rugs, decals) when it loads
    const q = new URLSearchParams(location.search);
    this.house.shellReady = q.has('blenderHouse') || q.has('blenderShell') ? this.house.useBlenderHouse() : Promise.resolve();
    this.nav = new NavGrid(this.house.field, this.house.colliders);
    for (const d of this.house.doors) if (d.locked) this.nav.setDoorBlocked(d.id, true);

    this.player = new Player(this.camera, this.house);
    this.player.onStep = (p, state) => this.onFootstep(p, state);
    this.hush = new MrHush(this);
    this.on('sound', (o) => this.hush.hear(o));
    this.on('hushGrab', (e) => this.onHushGrab(e));
    this.on('hushHunt', () => { this.stats.heard++; this.audio.stinger('swell', 0.35); });

    this.input = new Input(canvas);
    this.input.onLockChange = (locked) => this.onLockChange(locked);
    if (this.dev) this.input.allowUnlockedLook = true;

    this.ui = new UI(uiRoot, this);
    // switching tabs or minimising: pause the game and silence the audio until we're back
    document.addEventListener('visibilitychange', () => {
      const ctx = this.audio.ctx;
      if (document.hidden) {
        if ((this.state === 'play' || this.state === 'holdout') && !this.paused && !this.docOpen) this.pause(true);
        if (ctx && ctx.state === 'running') ctx.suspend();
      } else if (ctx && ctx.state === 'suspended') ctx.resume();
    });
    // "Click to continue" after unpausing with Esc: the click re-captures the mouse
    this.ui.el('resume-veil').addEventListener('click', () => this.input.requestLock());
    this.interactions = new Interactions(this);
    this.throwables = new Throwables(this);
    this.chapter = new Chapter1(this);
    this.holdout = new Holdout(this);

    this.fear = 0;
    this.beatPhase = 0;
    this.noiseLevel = 0;
    this.tape = null;
    this.subTimer = 0;
    this.flash = 0;
    this.redFlash = 0;
    this.white = 0;
    this.fadeV = 0;
    this.fadeTarget = 0;
    this.menuCamT = 0;
    this.lastMenuPulse = 0;
    this.exhaustT = 0;

    this.applySettings();
    this.resize();
    window.addEventListener('resize', () => { this.resize(); if (this.docOpen) this.ui.fitDoc(); });
    // a click (when interact is on a mouse button) puts an open document down
    window.addEventListener('mousedown', (e) => { if (this.docOpen && this.input.is('interact', 'Mouse' + e.button)) this.closeDoc(); });
    // a captured mouse sends the wheel to the canvas, so scroll an open document by hand
    window.addEventListener('wheel', (e) => { if (this.docOpen) this.ui.scrollDoc(e.deltaY); }, { passive: true });
    window.addEventListener('keydown', (e) => this.onKey(e));
    // safety net: ask before closing the tab mid-game (e.g. Ctrl+W)
    window.addEventListener('beforeunload', (e) => {
      if (!this.dev && ['play', 'holdout', 'cutscene'].includes(this.state)) { e.preventDefault(); e.returnValue = ''; }
    });
    window.addEventListener('mousemove', (e) => this.onMenuMouse(e));
    window.addEventListener('mousedown', (e) => this.onMenuClick(e));
    this.timer = new THREE.Timer();
    this.setupMenuWorld();
    this.prewarmGPU();
    // ?sandbox: the tuning panel, scene shortcuts and no dying (src/tools/Sandbox.js)
    if (new URLSearchParams(location.search).has('sandbox')) this.sandbox = new Sandbox(this);
  }

  // Upload every texture and compile every shader now, so the first look into a room doesn't stutter.
  prewarmGPU() {
    const r = this.renderer, seen = new Set();
    this.scene.traverse((o) => {
      for (const m of [].concat(o.material || [])) {
        for (const u of Object.values(m.uniforms || {})) {
          const t = u && u.value;
          if (t && t.isTexture && !t.isRenderTargetTexture && !seen.has(t)) { seen.add(t); r.initTexture(t); }
        }
        if (m.map && !seen.has(m.map)) { seen.add(m.map); r.initTexture(m.map); }
      }
    });
    try { r.compile(this.scene, this.camera); } catch (e) { /* compile is only an optimisation */ }
  }

  on(evt, fn) { (this.listeners[evt] ||= []).push(fn); }
  emit(evt, data) { for (const fn of this.listeners[evt] || []) fn(data); }

  // UI text grows with the window: 1 at 900 px tall (never below 1), up to 2.4 (a 4K screen at 100%),
  // times the Text size setting
  applyUIScale() {
    const k = { small: 0.88, normal: 1, large: 1.25 }[this.settings?.textSize] || 1;
    const ui = Math.min(2.4, Math.max(1, window.innerHeight / 900)) * k;
    document.documentElement.style.setProperty('--ui', ui.toFixed(3));
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.applyUIScale();
    // cap the number of shaded pixels: the reveal shader is per-pixel heavy
    const maxPixels = 2.4e6;
    let pr = Math.min(window.devicePixelRatio || 1, 2);
    if (w * h * pr * pr > maxPixels) pr = Math.sqrt(maxPixels / (w * h));
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const c of this.holdout?.cams || []) { c.cam.aspect = w / h; c.cam.updateProjectionMatrix(); }
    this.pipeline.setSize(w, h, pr);
    if (this.house.dustMat) this.house.dustMat.uniforms.uPixelRatio.value = pr * this.pipeline.scale;
  }

  onSettingChange(k, v) {
    if (k === '__reset') {
      // General tab reset: everything back to defaults except the key bindings
      Object.assign(this.settings, { ...DEFAULTS, keybinds: this.settings.keybinds });
      saveSettings(this.settings);
      this.applySettings();
      this.ui.renderSettings(this.settings, (k2, v2) => this.onSettingChange(k2, v2), this.input);
      return;
    }
    this.settings[k] = v;
    saveSettings(this.settings);
    this.applySettings();
  }

  // difficulty multipliers (Settings.DIFFICULTY)
  get diff() { return DIFFICULTY[this.settings.difficulty] || DIFFICULTY.normal; }

  applySettings() {
    const s = this.settings;
    this.player.creepToggle = s.creepMode === 'toggle';
    if (!this.player.creepToggle) this.player.creepOn = false;
    this.player.shakeMul = s.reduceFlash ? 0.3 : 1;
    this.ui.el('subs').classList.toggle('large', s.subSize === 'large');
    this.applyUIScale();
    this.camera.fov = s.fov; this.camera.updateProjectionMatrix();
    this.pipeline.fx.uBrightness.value = s.brightness;
    this.pipeline.fx.uGrain.value = s.grain ? 0.065 : 0.0;
    this.player.headBob = s.headBob;
    const V = VOLUME_SCALE;
    Object.assign(this.audio.vol, { master: s.master * V.master, music: s.music * V.music, sfx: s.sfx * V.sfx, amb: s.amb * V.amb });
    this.input.binds = { ...s.keybinds };
    this.ui.refreshKeys(this.input);
    this.audio.applyVolumes();
    this.audio.setReduceLoud(s.reduceLoud);
    if (!s.showFps) this.ui.fps(null);
    this.applyScale();
  }

  // Render scale = quality preset x adaptive factor. Low quality (or a deep adaptive drop) also skips bloom.
  applyScale() {
    const q = this.settings.quality;
    const dyn = this.settings.autoRes ? (this.perf?.dyn ?? 1) : 1;
    this.pipeline.bloomOn = q !== 'low' && dyn > 0.55;
    const sc = (QUALITY[q] ?? 1) * dyn;
    if (Math.abs(sc - this.pipeline.scale) > 1e-3) { this.pipeline.scale = sc; this.resize(); }
  }

  // Called every real frame: FPS readout, and adaptive resolution. Measured over 0.5 s windows.
  // Two slow windows in a row (< ~48 fps) drop the resolution 10% (down to 50%); a long smooth
  // stretch steps it back up. Resizing reallocates buffers, so changes are rate-limited.
  trackPerf(raw) {
    const p = (this.perf ||= { acc: 0, n: 0, slow: 0, good: 0, cool: 0, dyn: 1, needGood: 24 });
    if (raw > 0.25) return; // tab was hidden or the page stalled for an outside reason
    p.acc += raw; p.n++;
    if (p.acc < 0.5) return;
    const fps = p.n / p.acc, ms = 1000 / fps;
    p.acc = 0; p.n = 0;
    if (this.settings.showFps) {
      this.ui.fps(Math.round(fps) + ' FPS' + (p.dyn < 1 && this.settings.autoRes ? ` · ${Math.round(p.dyn * 100)}%` : ''));
      this.ui.el('fps').classList.toggle('slow', fps < 45);
    }
    if (!this.settings.autoRes) return;
    p.cool -= 0.5;
    const active = ['play', 'holdout', 'cutscene'].includes(this.state) && !this.paused && !this.docOpen;
    if (!active || p.cool > 0) { p.slow = 0; p.good = 0; return; }
    if (ms > 21) { p.slow++; p.good = 0; } else if (ms < 17.8) { p.good++; p.slow = 0; } else { p.slow = 0; p.good = 0; }
    if (p.slow >= 2 && p.dyn > 0.5) {
      p.dyn = Math.max(0.5, Math.round((p.dyn - 0.1) * 10) / 10);
      p.slow = 0; p.cool = 2; p.needGood = 40; // after a drop, wait ~20 s of smooth play before trying higher
      this.applyScale();
    } else if (p.good >= p.needGood && p.dyn < 1) {
      p.dyn = Math.min(1, Math.round((p.dyn + 0.1) * 10) / 10);
      p.good = 0; p.cool = 3; p.needGood = 24;
      this.applyScale();
    }
  }

  // ================================================================ boot & menu
  bootClick() {
    if (this.state !== 'boot') return;
    this.state = 'loading';
    this.ui.bootLoading('Tuning the house…');
    setTimeout(() => {
      this.audio.init();
      this.applySettings();
      this.toMenu(true);
    }, 60);
  }

  setupMenuWorld() {
    this.chapter.start('start');
    this.chapter.timeline = [];
    this.house.doorFront.angle = 0; this.house.doorFront._apply();
    this.ui.setMenuState(this.menuInfo());
  }

  menuInfo() {
    const cp = this.save.cp;
    return { continueLabel: cp ? CHECKPOINTS[cp] : null, loreCount: LORE_ORDER.filter((k) => this.lore.has(k)).length, loreTotal: LORE_ORDER.length };
  }

  toMenu(first = false) {
    this.state = 'menu';
    this.resetPause();
    this.docOpen = false;
    this.struggle = null;
    this.input.exitLock();
    this.ui.hideAllScreens();
    this.ui.hud(false);
    this.ui.monitor(false);
    this.ui.clock(false);
    this.ui.tape(false);
    this.ui.struggle(false);
    this.ui.subs(null);
    this.ui.setPrompt(null);
    this.stopTape();
    this.holdout.end();
    this.pipeline.fx.uMonitor.value = 0;
    this.shared.uAmbient.value.w = 0;
    this.audio.setChase(0);
    this.audio.setHeart(60, 0);
    this.audio.setBreath(0);
    this.setupMenuWorld();
    this.ui.setMenuState(this.menuInfo());
    this.ui.show('menu', true);
    this.fadeTarget = 0;
    if (!this.menuMusic || !this.menuMusic.alive) this.menuMusic = this.audio.musicBox({ gain: 0.32, tempo: 58, wobble: 1.6 });
    if (first) this.audio.play('boom', { gain: 0.35, bus: 'music' });
  }

  menuAction(act) {
    if (act === 'new') { this.save.cp = null; this.persist(); this.startPrologue(); }
    else if (act === 'continue') { if (this.save.cp) this.beginPlay(this.save.cp); }
    else if (act === 'settings') this.openSheet('settings');
    else if (act === 'evidence') this.openSheet('evidence');
  }

  onMenuHover() {
    // the menu is sensitive: a soft ripple in the room behind it
    if (this.state !== 'menu') return;
    const c = this.house.hushChair;
    this.sound({ x: c.x - 1.2 + Math.random() * 2.4, z: c.z - 0.6 + Math.random() * 1.6, y: 0.4, radius: 2.2, strength: 0.5, source: 'world', color: PULSE.PLAYER, speed: 6 });
  }

  onMenuMouse(e) {
    if (this.state !== 'menu' || this.sheet) return;
    const now = performance.now();
    if (now - this.lastMenuPulse < 420) return;
    if (Math.abs(e.movementX) + Math.abs(e.movementY) < 6) return;
    this.lastMenuPulse = now;
    // ripple where the cursor points into the room
    const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const t = (0.02 - ray.ray.origin.y) / ray.ray.direction.y;
    const p = t > 0 && t < 12 ? ray.ray.at(t, new THREE.Vector3()) : ray.ray.at(4, new THREE.Vector3());
    p.x = Math.max(0.3, Math.min(6.3, p.x)); p.z = Math.max(7.2, Math.min(13.8, p.z));
    this.sound({ x: p.x, y: 0.05, z: p.z, radius: 1.6 + Math.random(), strength: 0.45, source: 'world', speed: 5, color: PULSE.PLAYER });
  }

  // A click on the menu's empty space is a knock in the room: it lights up where you clicked,
  // and he turns his head toward it in his sleep (menu sounds never wake him: source 'world').
  onMenuClick(e) {
    if (this.state !== 'menu' || this.sheet || e.button !== 0) return;
    if (e.target.closest && e.target.closest('button, a, input, select, label, .sheet')) return;
    const now = performance.now();
    if (now - (this.lastMenuClick || 0) < 300) return;
    this.lastMenuClick = now;
    const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    const ray = new THREE.Raycaster(undefined, undefined, 0.1, 16);
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObjects(this.house.meshes, false)[0];
    const p = hit ? hit.point : ray.ray.at(5, new THREE.Vector3());
    this.audio.play('knock', { pos: { x: p.x, y: p.y, z: p.z }, gain: 0.65, jitter: 0.12 });
    this.sound({ x: p.x, y: p.y, z: p.z, radius: hit ? 4.6 : 3.2, strength: 0.85, source: 'world', color: PULSE.PLAYER, speed: 9 });
    this.lastMenuPulse = now; // no hover ripple right on top of it
    const h = this.hush;
    if (Math.hypot(p.x - h.x, p.z - h.z) < 6) h.lookTarget = Math.atan2(p.x - h.x, p.z - h.z) - h.heading;
  }

  // ================================================================ sheets
  openSheet(name) {
    this.sheet = name;
    if (this.paused) this.ui.show('pause', false);
    if (this.state === 'menu') this.ui.show('menu', false);
    if (this.state === 'end') this.ui.show('end', false);
    if (name === 'settings') this.ui.renderSettings(this.settings, (k, v) => this.onSettingChange(k, v), this.input);
    if (name === 'evidence') this.ui.renderEvidence(this.lore, (id) => this.playTape(id));
    this.ui.show(name, true);
  }
  closeSheet() {
    if (!this.sheet) return;
    this.ui.show(this.sheet, false);
    this.sheet = null;
    if (this.state === 'menu') { this.ui.setMenuState(this.menuInfo()); this.ui.show('menu', true); }
    if (this.state === 'end') this.ui.show('end', true);
    if (this.paused) this.ui.show('pause', true);
  }

  // ================================================================ prologue
  startPrologue() {
    this.state = 'prologue';
    this.ui.hideAllScreens();
    this.ui.prologueClear();
    this.ui.show('prologue', true);
    if (this.menuMusic) { this.menuMusic.stop(1.5); this.menuMusic = null; }
    this.proT = 0;
    this.proSkip = 0;
    this.proWait = false;
    this.proTapeDone = false;
    this.proEvents = [
      [1.2, () => this.ui.prologueLine('October, 2011.', true)],
      [4.2, () => this.ui.prologueLine('Fifteen years after my sister disappeared, a cassette came in the mail.')],
      [8.6, () => this.ui.prologueLine('No return address. Just my name, in handwriting I hadn’t seen since I was eight.')],
      [13.4, () => { this.ui.prologueClear(); this.ui.tapeOnly(true); this.playTape('tape_june', () => { this.proTapeDone = true; }, { collect: false }); }],
    ];
  }

  updatePrologue(dt) {
    this.proT += dt;
    while (this.proEvents.length && this.proT >= this.proEvents[0][0]) this.proEvents.shift()[1]();
    if (this.proWait) return;
    if (this.input.act('breath')) this.proSkip += dt; else this.proSkip = Math.max(0, this.proSkip - dt * 2);
    this.ui.skipProgress(this.proSkip / 1.2);
    if (this.proSkip > 1.2 || this.proTapeDone) {
      this.proWait = true;
      this.stopTape();
      this.ui.tapeOnly(false);
      this.ui.prologueClear();
      this.ui.skipProgress(0);
      this.ui.prologueLine('I drove back to Harrow Falls that night.', true);
      setTimeout(() => { if (this.state === 'prologue') this.ui.prologueLine('Click to go inside.'); }, 1800);
      this.proEvents = [];
    }
  }

  prologueClick() {
    if (this.state === 'prologue' && this.proWait && this.proT > 0.5) {
      this.proWait = false;
      this.beginPlay('start');
    }
  }

  // ================================================================ play
  beginPlay(cp) {
    this.ui.hideAllScreens();
    this.struggle = null;
    this.ui.struggle(false);
    this.ui.tapeOnly(false);
    this.stopTape();
    if (this.menuMusic) { this.menuMusic.stop(1.0); this.menuMusic = null; }
    this.fadeV = 1; this.fadeTarget = 0;
    this.stats = { start: this.time, heard: 0, thrown: 0, hid: 0, repelled: 0, survived: false };
    this.lastEscape = -99;
    this.state = 'play';
    this.resetPause();
    // a scare cut short by death or a restart must not leave the HUD dimmed or the view zoomed
    this.scare = null; this.scareFx = null; this.hudHide = false; this.camera.fov = this.settings.fov; this.camera.updateProjectionMatrix();
    this.ui.hud(true);
    this.chapter.start(cp);
    if (cp !== 'holdout') this.checkpoint(cp, true);
    this.input.requestLock();
  }

  checkpoint(cp, silent = false) {
    this.save.cp = cp;
    this.persist();
    this.lastEscape = -99;
    if (!silent && cp !== 'start') setTimeout(() => this.ui.message('Checkpoint', 1800), 2600);
  }
  persist() {
    this.save.lore = [...this.lore];
    writeSave(this.save);
  }

  onLockChange(locked) {
    if (locked && this.resumePending) { this.resetPause(); return; }
    // a capture request still in flight when we paused: give the cursor back to the menu
    if (locked && this.paused) { this.input.exitLock(); return; }
    if (!locked && (this.state === 'play' || this.state === 'holdout') && !this.paused && !this.docOpen && !this.dev && !this.sandbox?.open) this.pause(true);
  }

  onKey(e) {
    if (this.state === 'boot') return;
    const k = e.code;
    if (k === 'Escape') {
      if (this.docOpen) { this.closeDoc(); return; }
      if (this.sheet) { this.audio.play('ui_back', { bus: 'ui' }); this.closeSheet(); return; }
      if (this.state === 'play' || this.state === 'holdout') {
        if (this.resumePending) this.pause(true); // back to the pause menu
        // Esc unpauses. Ignore the same Esc that just paused us (it released the mouse).
        else if (this.paused) { if (performance.now() - (this.pausedAt || 0) > 300) this.pause(false); }
        else if (this.dev) this.pause(true);
      }
      return;
    }
    if (this.docOpen) {
      if (this.input.is('interact', k)) { this.closeDoc(); return; }
      if (this.input.is('forward', k) || k === 'ArrowUp') { this.ui.scrollDoc(-90); return; }
      if (this.input.is('back', k) || k === 'ArrowDown') { this.ui.scrollDoc(90); return; }
      if (this.input.is('transcript', k)) { this.ui.toggleTranscript(); this.audio.play('paper', { gain: 0.4, bus: 'ui' }); }
      return;
    }
    if (this.state === 'play' && !this.paused && this.input.is('evidence', k) && this.player.mode === 'walk') {
      e.preventDefault();
      this.pause(true);
      this.openSheet('evidence');
    }
  }

  // Unpausing needs the mouse captured again. A click (Resume) can do that; Esc can't (browsers
  // only re-capture after a click), so then a "Click to continue" veil holds the game frozen
  // until the player clicks. `resumePending` = menu closed, waiting for the capture.
  pause(on) {
    if (!on) {
      if (!this.paused || this.resumePending) return;
      this.closeSheet();
      this.ui.show('pause', false);
      if (this.dev || this.input.locked) { this.resetPause(); return; }
      this.resumePending = true;
      this.input.requestLock();
      clearTimeout(this.veilT);
      this.veilT = setTimeout(() => { if (this.resumePending) this.ui.show('resume-veil', true); }, 160);
      return;
    }
    if (this.paused && !this.resumePending) return;
    this.resumePending = false;
    clearTimeout(this.veilT);
    this.ui.show('resume-veil', false);
    this.paused = true;
    this.pausedAt = performance.now();
    this.ui.setPauseInfo({
      objective: OBJECTIVES[this.chapter.objective],
      room: this.house.roomAt(this.player.pos.x, this.player.pos.z)?.name,
      lore: `${LORE_ORDER.filter((k) => this.lore.has(k)).length} of ${LORE_ORDER.length} recovered`,
      keys: this.controlsRef(),
    });
    this.ui.show('pause', true);
    this.audio.play('ui_back', { bus: 'ui' });
    this.input.exitLock();
  }

  // [[key, what]] for the pause screen's controls reference, using the current bindings
  controlsRef() {
    const L = (a) => this.input.label(a);
    if (this.state === 'holdout') {
      return [[L('monitor'), 'Baby monitor'], ['1 2 3', 'Rooms'], [L('lullaby'), 'Lure him away (monitor up)'], [L('musicbox'), 'Thimble\u2019s music box'], [L('knock'), 'Knock (light the window)'],
        [[L('forward'), L('left'), L('back'), L('right')].join(''), 'Push the door'], ['Mouse', 'Hold the shutters']];
    }
    return [
      [[L('forward'), L('left'), L('back'), L('right')].join(''), 'Move'],
      [L('run'), 'Run'],
      [L('creep'), this.settings.creepMode === 'toggle' ? 'Creep (toggle)' : 'Creep (hold)'],
      [L('knock'), 'Knock'],
      [L('interact'), 'Interact'],
      [L('breath'), 'Hold breath'],
      ['Mouse', 'Throw'],
      [L('evidence'), 'Evidence'],
    ];
  }

  // "Evidence 7 of 16 · Tab": shown when something new is added
  evidenceNotice() {
    const n = LORE_ORDER.filter((k) => this.lore.has(k)).length;
    this.ui.message(`Evidence ${n} of ${LORE_ORDER.length} · ${this.input.label('evidence')} to review`, 2600);
  }

  resetPause() {
    this.paused = false;
    this.resumePending = false;
    clearTimeout(this.veilT);
    this.ui.show('resume-veil', false);
  }

  pauseAction(act) {
    if (act === 'resume') this.pause(false);
    else if (act === 'settings') this.openSheet('settings');
    else if (act === 'evidence') this.openSheet('evidence');
    else if (act === 'restart') { this.ui.show('pause', false); this.resetPause(); this.restartCheckpoint(); }
    else if (act === 'quit') { this.ui.show('pause', false); this.resetPause(); this.toMenu(); }
  }

  restartCheckpoint() {
    const cp = this.save.cp || 'start';
    this.ui.hideAllScreens();
    this.ui.struggle(false);
    this.struggle = null;
    this.holdout.end();
    this.stopTape();
    this.fadeV = 1; this.fadeTarget = 0;
    this.state = 'play';
    this.ui.hud(true);
    this.chapter.start(cp);
    this.lastEscape = -99;
    this.input.requestLock();
  }

  deathAction(act) {
    if (act === 'retry') this.restartCheckpoint();
    else this.toMenu();
  }
  endAction(act) {
    if (act === 'evidence') this.openSheet('evidence');
    else this.toMenu();
  }

  // ================================================================ sound & noise
  sound(o) {
    if (o.visual !== false) {
      this.pulses.emit({
        x: o.x, y: o.y ?? 0.05, z: o.z,
        radius: o.radius, strength: o.strength ?? 1, speed: o.speed ?? TUNE.pulseSpeed,
        color: o.color ?? PULSE.PLAYER, linger: o.linger, euclid: o.euclid,
        hold: o.hold, tail: o.tail,
        reveals: o.source !== 'world', // ambient house noises don't light up evidence
        src: o.source,
      });
    }
    if (o.source === 'player') this.noiseLevel = Math.max(this.noiseLevel, Math.min(1, o.radius / 9));
    this.emit('sound', o);
  }

  onFootstep(p, state) {
    const surf = p.surface();
    const mul = SURF_MUL[surf] ?? 1;
    const radius = MOVE[state].noise * mul;
    this.sound({ x: p.pos.x, y: 0.05, z: p.pos.z, radius: Math.max(0.9, radius), strength: 0.85, kind: 'step', source: 'player', soft: state === 'crouch' });
    const name = { carpet: 'step_carpet', rug: 'step_rug', wood: 'step_wood', tile: 'step_tile', glass: 'step_glass', grass: 'step_grass' }[surf] || 'step_wood';
    const g = (state === 'sprint' ? 1.0 : state === 'crouch' ? 0.35 : 0.7) * Math.min(1.2, mul + 0.2);
    this.audio.play(name, { gain: g, jitter: 0.12, reverb: 0.18 });
    if (surf === 'glass' && state !== 'crouch') this.audio.play('step_glass', { gain: 0.5, delay: 0.05 });
    if (this.house.isCreaky(p.pos.x, p.pos.z)) {
      const soft = state === 'crouch';
      const x = p.pos.x, z = p.pos.z;
      setTimeout(() => {
        if (this.state !== 'play') return;
        this.audio.play('creak_floor', { pos: { x, y: 0.05, z }, gain: soft ? 0.3 : 0.9 });
        this.sound({ x, y: 0.05, z, radius: soft ? 2.0 : 7.2, strength: 0.9, kind: 'creak', source: 'player' });
      }, 260 + Math.random() * 120);
    }
  }

  knock() {
    if (this.knockCool > 0) return;
    this.knockCool = TUNE.knockCool; // no spamming knocks to see
    const pl = this.player;
    const f = pl.forward();
    const e = pl.eye;
    // knock on whatever is in front, else on your thigh
    const ray = new THREE.Raycaster(e.clone(), f.clone().normalize(), 0.05, 1.4);
    const hits = ray.intersectObjects(this.house.meshes, false);
    const p = hits.length ? hits[0].point : new THREE.Vector3(pl.pos.x, 0.8, pl.pos.z);
    this.audio.play('knock', { pos: { x: p.x, y: p.y, z: p.z }, gain: hits.length ? 0.9 : 0.5, jitter: 0.1 });
    this.sound({ x: p.x, y: p.y, z: p.z, radius: hits.length ? TUNE.knockRadius : TUNE.knockRadius * 0.7, strength: 1, source: 'player', kind: 'knock' });
  }

  // ================================================================ docs & tapes
  collectLore(id) {
    if (this.lore.has(id)) return false;
    this.lore.add(id);
    this.persist();
    return true;
  }
  collectNotice(text) { this.ui.message(text, 2200); }

  openDoc(id) {
    const isNew = this.collectLore(id);
    this.docOpen = true;
    this.ui.openDoc(id);
    this.ui.setPrompt(null);
    this.audio.play('paper', { gain: 0.7, bus: 'ui' });
    if (isNew) this.newEvidence = true;
  }
  closeDoc() {
    this.docOpen = false;
    // use up the press that closed it, or the same tap reopens the item you're still looking at
    for (const c of this.input.codes('interact')) this.input.pressed.delete(c);
    this.ui.closeDoc();
    this.audio.play('paper', { gain: 0.45, bus: 'ui' });
    if (this.newEvidence) { this.newEvidence = false; this.evidenceNotice(); }
  }

  playTape(id, onEnd, opts = {}) {
    const t = TAPES[id];
    if (!t) return;
    this.stopTape();
    if (opts.collect !== false && this.collectLore(id)) this.evidenceNotice();
    this.tape = { id, info: t, line: -1, t: 0, next: t.tv ? 0.4 : 1.6, onEnd, recs: [] };
    // recorded voice-over for any of its lines (public/voices/<id>/<NN>.mp3): fetched now, used if ready
    if (this.audio.ready) t.lines.forEach((l, i) => { if (l[0]) loadRecording(this.audio.ctx, id, i).then((b) => { if (this.tape && this.tape.id === id) this.tape.recs[i] = b; }); });
    if (!t.tv) {
      this.audio.play('tape_click', { gain: 0.7, bus: 'ui' });
      this.tapeHiss = this.audio.loop('tape_hiss', { gain: 0.16, bus: 'ui', fadeIn: 0.4 });
    } else {
      this.tapeJingle = this.audio.musicBox({ gain: 0.22, tempo: 96, loops: 1, radio: true, pos: this.house.tvScreen, bus: 'sfx' });
    }
    this.ui.tape(true, t);
    // replaying from the evidence screen: keep the tape visible above menus
    this.ui.tapeFloat(this.state === 'menu' || this.state === 'end' || this.paused);
  }
  stopTape() {
    if (!this.tape) return;
    if (this.tapeVoiceH) { this.tapeVoiceH.stop(); this.tapeVoiceH = null; }
    if (this.tape.tvOut) { const o = this.tape.tvOut; setTimeout(() => { try { o.disconnect(); } catch (e) { /* gone */ } }, 600); }
    this.tape = null;
    if (this.tapeHiss) { this.tapeHiss.stop(0.2); this.tapeHiss = null; }
    if (this.tapeJingle) { this.tapeJingle.stop(0.3); this.tapeJingle = null; }
    this.ui.tape(false);
    this.ui.subs(null);
    this.ui.tapeFloat(false);
  }
  // A tape line's recorded voice-over (VoiceOver.js), if there is one: the line then lasts at least as
  // long. A TV tape speaks from the TV. Returns how long the line stays up.
  voiceLine(tp, who, line, dur) {
    if (this.tapeVoiceH) { this.tapeVoiceH.stop(); this.tapeVoiceH = null; }
    const rec = tp.recs[tp.line];
    if (!this.audio.ready || !who || !rec) return dur;
    const ctx = this.audio.ctx;
    let out = this.audio.bus.voice;
    if (tp.info.tv) {
      if (!tp.tvOut) { tp.tvOut = this.audio._panner(this.house.tvScreen, 1.5, 1.1); tp.tvOut.connect(this.audio.bus.sfx); }
      out = tp.tvOut;
    }
    this.tapeVoiceH = playRecording(ctx, out, rec, ctx.currentTime + 0.02, 0.9, who === 'Announcer');
    return Math.max(dur, rec.duration + 0.35);
  }

  updateTape(dt) {
    const tp = this.tape;
    if (!tp) return;
    tp.t += dt;
    this.ui.tapeTime(tp.t);
    if (tp.t >= tp.next) {
      tp.line++;
      if (tp.line >= tp.info.lines.length) {
        if (!tp.info.tv) this.audio.play('tape_click', { gain: 0.6, bus: 'ui' });
        const cb = tp.onEnd;
        this.stopTape();
        if (cb) cb();
        return;
      }
      const [who, line, dur] = tp.info.lines[tp.line];
      this.ui.subs(who, line);
      tp.next = tp.t + this.voiceLine(tp, who, line, dur);
    }
  }
  subtitle(who, line, dur = 3, small = false) {
    if (this.tape) return; // tapes take priority
    this.ui.subs(who, line, small);
    this.subTimer = dur;
  }

  // ================================================================ hiding
  enterHide(spot) {
    const pl = this.player;
    pl.startGlide(spot.under ? 0.75 : 0.55);
    this.throwables.dropHeld();
    pl.hidden = spot;
    pl.mode = 'hide';
    pl.breath = 1;
    pl.breathHeld = false;
    this.hush.rememberHide(spot);
    this.stats.hid++;
    pl.pos.set(spot.x, 0, spot.z);
    // look through the slats of one door, not at the stile between them
    if (spot.id === 'wardrobe') pl.pos.z += 0.26;
    if (spot.id === 'linen') pl.pos.z -= 0.26;
    if (spot.under) { pl.pos.set(3.0, 0, 1.55); pl.fixedEyeY = 0.2; }
    else pl.fixedEyeY = spot.eyeY;
    const faceYaw = spot.face === Math.PI / 2 ? -Math.PI / 2 : spot.face === -Math.PI / 2 ? Math.PI / 2 : Math.PI;
    pl.yaw = faceYaw; pl.pitch = spot.under ? 0.05 : -0.05;
    pl.lookLimits = { yawCenter: faceYaw, yawMin: -0.65, yawMax: 0.65, pitchMin: -0.4, pitchMax: 0.35 };
    this.audio.play(spot.under ? 'pickup' : 'door_creak_fast', { pos: { x: spot.x, y: 1, z: spot.z }, gain: 0.45, rate: 1.3 });
    this.sound({ x: spot.out.x, z: spot.out.z, y: 0.5, radius: 3.0, strength: 0.6, source: 'player', kind: 'hide', spot });
  }
  leaveHide() {
    const pl = this.player;
    const spot = pl.hidden;
    if (!spot) return;
    pl.hidden = null;
    pl.mode = 'walk';
    pl.lookLimits = null;
    pl.fixedEyeY = null;
    pl.breathHeld = false;
    pl.startGlide(spot.under ? 0.7 : 0.5);
    pl.teleport(spot.out.x, spot.out.z, pl.yaw, 0);
    this.audio.play(spot.under ? 'pickup' : 'door_creak_fast', { pos: { x: spot.x, y: 1, z: spot.z }, gain: 0.4, rate: 1.2 });
    this.sound({ x: spot.out.x, z: spot.out.z, y: 0.5, radius: 2.6, strength: 0.6, source: 'player', kind: 'hide' });
  }

  // ================================================================ grabbed
  onHushGrab() {
    const pl = this.player;
    if (this.docOpen) this.closeDoc(); // caught while reading: the page drops
    if (pl.hidden) {
      const s = pl.hidden;
      pl.hidden = null; pl.lookLimits = null; pl.fixedEyeY = null;
      pl.teleport(s.out.x, s.out.z, pl.yaw, 0);
    }
    this.throwables.dropHeld();
    pl.mode = 'grabbed';
    const h = this.hush;
    this.fear = 1;
    // he is right in your face, always at the same distance: never on top of you (the camera would
    // look straight up and its yaw would flip) and never inside a wall
    pl.glide = null;
    pl.vel.set(0, 0);
    this.placeForGrab();
    h._sync();
    this.faceHush();
    h.m.pose.jaw = 1;
    this.startScare(true);
    this.ui.clearHint();
    this.ui.setPrompt(null);
    // you can always fight him off, unless he gets you again while you're still catching your breath
    const canEscape = this.time - this.lastEscape > this.diff.recatch;
    this.startStruggle(canEscape, () => {
      this.lastEscape = this.time;
      h.m.pose.jaw = 0;
      h.stun();
      pl.forcedLook = null;
      pl.mode = 'walk';
      pl.stamina = 1;
      const dx = pl.pos.x - h.x, dz = pl.pos.z - h.z, d = Math.hypot(dx, dz) || 1;
      pl.vel.set((dx / d) * 5, (dz / d) * 5);
      // a dim light lingers where you broke free (~8 s) so you can see enough to run.
      // 'world' source: he doesn't hear it and it doesn't reveal evidence.
      this.sound({ x: pl.pos.x, z: pl.pos.z, y: 1.2, radius: 7.5, strength: 0.75, speed: 9, hold: 5.5, tail: 2.5, source: 'world', kind: 'escape' });
      this.audio.play('gasp', { gain: 0.9 });
      this.ui.hint('Run.', 2200, true);
    }, () => {
      // why: what gave you away, or that it was a second grab too soon
      this.deathCause = canEscape ? 'struggle:' + (h.grabCause || 'step') + ':' + (this.lastStruggleFail || 'mash') : 'recatch';
      this.die();
    });
  }

  // the holdout has no second chance: a short, unwinnable grab, then death
  holdoutCaught() {
    const h = this.hush;
    if (this.holdout.monitorUp) this.holdout.toggleMonitor();
    // he's in (through the door, or the broken window): right in your face, like any grab
    this.placeForGrab();
    h._sync();
    this.faceHush();
    this.startScare(true);
    h.m.pose.jaw = 1; h.m.pose.grab = 1;
    this.startStruggle(false, () => {}, () => this.die(true));
  }

  // mode: 'mash' (tap left and right in turn), 'jaw' (shove his jaw as it opens widest) or 'still' (play
  // dead: hold your breath, touch nothing). The first grab you can escape is always 'mash'; after that
  // they rotate, never the same one twice running. Unwinnable grabs are a short 'mash'.
  startStruggle(canEscape, onWin, onLose) {
    let mode = 'mash';
    if (canEscape) {
      if ((this.escapableGrabs = (this.escapableGrabs || 0) + 1) > 1) {
        const opts = ['mash', 'jaw', 'still'].filter((m) => m !== this.lastStruggle);
        mode = opts[Math.floor(Math.random() * opts.length)];
      }
      this.lastStruggle = mode;
    }
    if (canEscape && TUNE.escapeMode !== 'auto') mode = TUNE.escapeMode; // (sandbox: one way out only)
    const dur = !canEscape ? 1.2 : mode === 'jaw' ? TUNE.jawTime : mode === 'still' ? STILL_LIMIT : TUNE.mashTime;
    this.struggle = { t: 0, p: 0, next: 'A', canEscape, onWin, onLose, dur, mode, hits: 0, cycle: -1, hitCycle: -1, held: 0, holding: false, fail: null };
  }

  // One plain sentence on the death screen: what gave you away and what to do differently.
  causeText(c) {
    if (!c) return '';
    const L = (a) => this.input.label(a);
    const T = {
      run: `He heard you running. Near him, walk or creep (${L('creep')}).`,
      step: `He heard your footsteps. Creep (${L('creep')}) when he's close; carpet and rugs are quieter.`,
      knock: 'He heard you knock. Knocking near him gives you away.',
      door: `He heard a door. Hold ${L('interact')} to open doors slowly and quietly.`,
      drawer: 'He heard you searching a drawer.',
      gasp: 'You ran out of breath and gasped.',
      breath: `He heard you breathing. Hold your breath (${L('breath')}) when he's close.`,
      hide: 'He heard you climb into your hiding spot.',
      smell: 'You stayed right next to him too long. Blind, but he can smell you.',
      touch: 'You walked into him.',
      hidden: `You breathed while he checked your hiding spot. Hold your breath (${L('breath')}) until he leaves.`,
      found: 'He was chasing you, and he searched your hiding spot and found you. Hiding mid-chase is a gamble: lose him first if you can.',
      found_heard: 'He heard you climb into your hiding spot while he was chasing you. Get out of earshot before you hide.',
      found_again: 'You had hidden there before, and he remembered. Use a different spot each time.',
      recatch: `He caught you again too soon. After you break free, stay away from him for ${this.diff.recatch} seconds.`,
      door_fight: 'The door gave way. Press each key the moment it appears.',
      window: 'He got in through the window. When you hear a tap on the glass, look at it and hold the mouse.',
      thimble: `Nobody sang to Thimble. Turn round to check on him (he can't move while you watch), and wind the music box (${L('musicbox')}) before he reaches you.`,
    };
    if (c.startsWith('struggle:')) {
      const [, why, mode] = c.split(':');
      const how = {
        mash: `And you didn't break free: tap ${L('left')} and ${L('right')} in turn, fast.`,
        jaw: `And you didn't shove his jaw off: press ${L('interact')} just as it opens widest (the key lights up), three times.`,
        still: `And he felt you move: play dead. Hold your breath (${L('breath')}) at once and touch nothing else until he drops you.`,
      }[mode || 'mash'];
      return `${T[why] || ''} ${how}`.trim();
    }
    return T[c] || '';
  }

  // Put him GRAB_DIST from the player on the side he came from (or the nearest free direction),
  // clear of walls and furniture with nothing between you.
  placeForGrab() {
    const pl = this.player, h = this.hush, H = this.house;
    let dx = h.x - pl.pos.x, dz = h.z - pl.pos.z;
    if (Math.hypot(dx, dz) < 0.05) { dx = -Math.sin(pl.yaw); dz = -Math.cos(pl.yaw); }
    const base = Math.atan2(dx, dz);
    let spot = null;
    for (let k = 0; k < 12 && !spot; k++) {
      const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 6);
      const x = pl.pos.x + Math.sin(a) * GRAB_DIST, z = pl.pos.z + Math.cos(a) * GRAB_DIST;
      const [rx, rz] = resolveCircle(x, z, 0.42, H.colliders, null, { minY: 0.3 });
      if (Math.hypot(rx - x, rz - z) < 0.02 && H.field.wallsBetween(pl.pos.x, pl.pos.z, x, z) === 0) spot = [x, z];
    }
    if (!spot) { // boxed in: straight in front, pushed out of whatever it overlaps
      spot = resolveCircle(pl.pos.x + Math.sin(base) * GRAB_DIST, pl.pos.z + Math.cos(base) * GRAB_DIST, 0.42, H.colliders, null, { minY: 0.3 });
    }
    h.x = spot[0]; h.z = spot[1];
    h.heading = Math.atan2(pl.pos.x - h.x, pl.pos.z - h.z);
  }

  // The jump scare when he grabs you (~1.1 s, then the struggle): the view snaps to his face as it
  // lunges at you, the field of view punches in, a white then red flash, a lens warp, his head
  // thrashes with the jaw torn open, and a shriek on top of the sting. Toned down by Reduce flashing.
  startScare(lunge) {
    const pl = this.player, h = this.hush;
    const dx = h.x - pl.pos.x, dz = h.z - pl.pos.z, d = Math.hypot(dx, dz) || 1;
    this.scare = { t: 0, lunge: lunge && d > 0.95, dx: dx / d, dz: dz / d, near: 0.9 };
    if (this.scare.lunge) { h.x = pl.pos.x + this.scare.dx * 0.9; h.z = pl.pos.z + this.scare.dz * 0.9; h._sync(); }
    if (pl.forcedLook) pl.forcedLook.speed = 60; // snap, don't turn (faceHush keeps it fast for 0.15 s)
    this.scareFX(true);
    h.m.pose.jaw = 1;
    this.ui.clearHint();
    this.hudHide = true; // nothing between you and his face until the struggle prompt
  }

  // The scare itself, shared by his grab, the holdout catch and Thimble's kill: a layered hit (sub slam,
  // sour metal clang, noise blast, glitch stutter) with the shriek, a scraping tail and a heartbeat after;
  // a strobe of white and red flashes with black cut frames between, a camera jolt and lens warp on
  // each flash, and heavy shake. Reduce flashing keeps only the first, softened flash; Reduce sudden
  // loud sounds tames the audio (Audio LOUD).
  scareFX(onHush = false) {
    const pl = this.player;
    this.scareFx = { t: 0, i: 0, black: 0, onHush };
    this.lightScare();
    this.audio.play('jumpscare', { gain: 1.0, reverb: 0.2 });
    this.audio.play('shriek', { gain: 0.85, reverb: 0.15, delay: 0.03 });
    this.audio.play('hush_wet', { gain: 0.8, delay: 0.05 });
    this.audio.play('scare_tail', { gain: 0.7, reverb: 0.3, delay: 0.12 });
    this.audio.play('heart_lub', { bus: 'self', gain: 1, rate: 0.45, delay: 1.05, reverb: 0 });
    this.audio.play('heart_dub', { bus: 'self', gain: 0.8, rate: 0.47, delay: 1.25, reverb: 0 });
    this.redFlash = 1;
    this.distort = 0.3;
    pl.shake = 2.0;
  }

  // light his face red (he'd otherwise be a dark outline in your face). Source 'hush': he never hears it.
  lightScare(k = 1, force = false) { // (force: the struggle lights him after the scare is over)
    if (!force && !this.scareFx?.onHush) return;
    const p = this._headTmp || (this._headTmp = new THREE.Vector3());
    this.hush.m.head.getWorldPosition(p);
    this.sound({ x: p.x, z: p.z, y: p.y, radius: 2.6, strength: k, color: PULSE.HUSH, source: 'hush', euclid: true, speed: 30, hold: 0.5, tail: 0.6, visual: true });
  }

  updateScareFX(dt) {
    const F = this.scareFx;
    if (!F) return;
    const calm = this.settings.reduceFlash, pl = this.player;
    F.t += dt;
    while (F.i < SCARE_STROBE.length && F.t >= SCARE_STROBE[F.i]) {
      const k = F.i++, fade = 1 - k / SCARE_STROBE.length;
      if (!calm || k === 0) {
        if (k % 2 === 0) { this.whiteFlash = 0.1 + 0.9 * fade; if (k > 0) this.lightScare(0.7 * fade + 0.3); }
        else { this.redFlash = 1; if (!calm) F.black = 1; } // red, then a cut to black
      }
      this.distort = Math.max(this.distort, 0.3 * fade);
      pl.shake = Math.max(pl.shake, 1.2 + fade);
      pl.roll += (Math.random() < 0.5 ? -1 : 1) * 0.1 * fade * (calm ? 0.3 : 1); // the camera jolts sideways
      if (k > 0) this.audio.play('scare_stab', { gain: 0.15 + 0.5 * fade, rate: 0.9 + Math.random() * 0.3, reverb: 0 });
    }
    F.black = Math.max(0, F.black - dt * 20); // a frame or two
    if (F.t > 1.6) this.scareFx = null;
  }

  updateScare(dt) {
    const S = this.scare;
    if (!S) return;
    const pl = this.player, h = this.hush;
    S.t += dt;
    const t = S.t, calm = this.settings.reduceFlash;
    // field of view: snap in on his face, then ease back out
    const punch = t < 0.09 ? t / 0.09 : Math.max(0, 1 - (t - 0.09) / 0.8);
    this.camera.fov = this.settings.fov - (calm ? 9 : 22) * punch;
    this.camera.updateProjectionMatrix();
    h.m.pose.thrash = t < 0.9 ? 1 - t / 0.9 : 0;
    h.m.pose.jaw = 1;
    // the lunge: his face right on you, then he settles back to arm's length for the struggle
    if (t > 0.55 && !S.hudBack) { S.hudBack = true; this.hudHide = false; }
    if (S.lunge) {
      const k = Math.min(1, Math.max(0, (t - 0.22) / 0.45)), e = k * k * (3 - 2 * k);
      const d = S.near + (GRAB_DIST - S.near) * e;
      h.x = pl.pos.x + S.dx * d; h.z = pl.pos.z + S.dz * d;
      h._sync();
    }
    if (t > 1.1) {
      this.camera.fov = this.settings.fov;
      this.camera.updateProjectionMatrix();
      h.m.pose.thrash = 0;
      this.scare = null;
    }
  }

  // Keep the camera on his face (not his body) while he holds you.
  faceHush() {
    const h = this.hush, pl = this.player;
    const p = this._headTmp || (this._headTmp = new THREE.Vector3());
    h.m.head.updateWorldMatrix(true, false);
    h.m.head.getWorldPosition(p);
    const dx = pl.eye.x - p.x, dz = pl.eye.z - p.z, d = Math.hypot(dx, dz) || 1;
    // aim at the muzzle and open jaw: a little in front of and below the skull centre
    const snap = this.scare && this.scare.t < 0.15; // the scare's first instant: snap to his face
    pl.forcedLook = { x: p.x + (dx / d) * 0.22, y: p.y - 0.16, z: p.z + (dz / d) * 0.22, speed: snap ? 60 : 14 };
  }

  updateStruggle(dt) {
    const s = this.struggle, input = this.input, P = this.hush.m.pose, k = this.diff.struggle;
    s.t += dt;
    if (this.player.forcedLook) this.faceHush();
    const live = s.t > STRUGGLE_START && s.canEscape;
    if (s.mode === 'jaw' && s.canEscape) {
      // his jaw gapes and snaps shut; shove it as it opens widest
      const tt = Math.max(0, s.t - STRUGGLE_START);
      const cyc = Math.floor(tt / TUNE.jawPeriod), ph = tt / TUNE.jawPeriod - cyc;
      P.jaw = 0.12 + 0.88 * (0.5 - 0.5 * Math.cos(ph * Math.PI * 2));
      if (live && cyc !== s.cycle) { // the wet breath before it opens, and his face lit so you see it
        s.cycle = cyc;
        this.audio.play('hush_wet', { gain: 0.4, rate: 0.85 });
        this.lightScare(0.9, true);
      }
      const near = live && Math.abs(ph - 0.5) * TUNE.jawPeriod < TUNE.jawWindow * k;
      if (live) {
        this.ui.struggle(true, s.hits / TUNE.jawHits, near ? 'go' : '', 'jaw', this.input.label('interact'));
        if (input.actHit('interact')) {
          if (near) {
            if (s.hitCycle !== cyc) { // (a second press in the same opening is ignored)
              s.hits++; s.hitCycle = cyc;
              this.player.shake = Math.max(this.player.shake, 1.1);
              this.audio.play('hush_wet', { gain: 0.35, rate: 1.6 });
            }
          } else {
            s.hits = Math.max(0, s.hits - 1); // off the beat: he bites down harder
            this.player.shake = Math.max(this.player.shake, 0.5);
            this.audio.play('hush_wet', { gain: 0.3, rate: 0.6 });
          }
        }
      }
      s.p = s.hits / TUNE.jawHits;
    } else if (s.mode === 'still' && s.canEscape) {
      // he holds you up to his ear and listens: hold your breath and touch nothing
      P.jaw = 0.08;
      P.listen = 1;
      const beat = Math.floor(s.t / 1.6);
      if (beat !== s.cycle) { s.cycle = beat; this.lightScare(0.5, true); } // dimly, while he listens
      if (live) {
        const holding = input.act('breath');
        if (holding && !s.holding) this.audio.play('breath_in', { gain: 0.35, rate: 1.2 });
        s.holding = holding;
        if (['left', 'right', 'forward', 'back', 'interact', 'knock'].some((a) => input.actHit(a))) s.fail = 'moved';
        else if (holding) s.held += dt;
        else if (s.held > 0 || s.t > STRUGGLE_START + TUNE.stillGrace) s.fail = 'breathed';
        s.p = s.held / (TUNE.stillTime / k);
        this.ui.struggle(true, s.p, holding ? 'hold' : 'go', 'still', this.input.label('breath'));
        if (s.fail) { this.audio.play('breath_out', { gain: 0.7, rate: 1.0 }); s.t = s.dur + 1; }
      }
    } else {
      if (live) {
        this.ui.struggle(true, s.p, s.next, 'mash');
        if (input.actHit(s.next === 'A' ? 'left' : 'right')) {
          s.p += TUNE.mashTap * k;
          s.next = s.next === 'A' ? 'D' : 'A';
          this.player.shake = Math.max(this.player.shake, 0.95); // each tap is a violent yank
          this.audio.play('hush_wet', { gain: 0.25, rate: 1.4 });
        }
        s.p = Math.max(0, s.p - dt * TUNE.mashDrain);
      }
      P.jaw = 0.8 + Math.sin(this.time * 30) * 0.2;
    }
    if (s.canEscape && s.p >= 1) {
      this.struggle = null;
      this.ui.struggle(false);
      if (s.mode === 'still') P.listen = 0;
      this.redFlash = 0.4;
      s.onWin();
    } else if (s.t > s.dur) {
      this.struggle = null;
      this.ui.struggle(false);
      this.lastStruggleFail = s.mode;
      s.onLose();
    }
  }

  // reason: 'thimble' when the doll killed you (holdout)
  die(holdout = false, reason = null) {
    if (this.sandbox?.god) { this.sandbox.survive(holdout, reason); return; } // (the sandbox: you can't die)
    const pl = this.player;
    // read the reason now (a later death or reset can't overwrite it before the screen shows)
    const causeLine = this.causeText(reason === 'thimble' ? 'thimble' : this.deathCause);
    this.deathCause = null;
    this.state = 'dead';
    pl.mode = 'locked';
    this.redFlash = 1;
    // the death sting: same scare, but quieter and with the harsh top end filtered off
    this.audio.play('jumpscare', { gain: 0.6, rate: 0.85, lowpass: 2600 });
    this.audio.setChase(0);
    this.holdout.end();
    this.stopTape();
    this.ui.setPrompt(null);
    this.ui.hud(false);
    setTimeout(() => {
      this.fadeTarget = 1;
      this.input.exitLock();
      const pool = reason === 'thimble'
        ? [['Nobody sang.', 'Thimble doesn’t like the quiet. He never did.'], ['Lights out.', 'Thimble was sung to sleep every night for fifteen years. Tonight, nobody remembered.']]
        : holdout
        ? [['Not until morning.', 'The door was never strong enough. Neither were you.'], ['He got in.', 'In June’s room there is nowhere left to hide.']]
        : [['He heard you.', 'The humming starts again, somewhere in the house.'], ['It found you.', 'Mr. Hush is sewn shut. He never needed to see you.'], ['Too loud.', 'In this house, every sound is a confession.']];
      const [t, s] = pool[Math.floor(Math.random() * pool.length)];
      this.ui.death(CHECKPOINTS[this.save.cp || 'start'], t, s, causeLine);
    }, 900);
  }

  // ================================================================ holdout
  beginHoldoutSequence() {
    const pl = this.player;
    this.state = 'cutscene';
    pl.mode = 'locked';
    this.ui.setPrompt(null);
    this.audio.play('static', { gain: 0.3 });
    const H = this.house;
    this.cutT = 0;
    this.cutEvents = [
      [0.6, () => this.ui.subs('Baby monitor', '[static]')],
      [2.0, () => { this.ui.subs('June', 'Ellis…?'); this.audio.play('breath_in', { gain: 0.4, rate: 1.4 }); }],
      [4.0, () => this.ui.subs('June', 'He’s coming up the hall.')],
      [6.4, () => this.ui.subs('June', 'Don’t let him in. Don’t let him hear you.')],
      [8.6, () => {
        this.ui.subs(null);
        const d = H.doorJune;
        if (!d.isClosed) d.setTarget(false, 6);
        this.audio.play('door_slam', { pos: { x: 12, y: 1.2, z: 5 }, gain: 1 });
        this.sound({ x: 12, z: 4.5, y: 1, radius: 7, strength: 1, source: 'world' });
        pl.shake = 0.8;
      }],
      [10.0, () => this.clockChime(3)],
      [11.4, () => this.ui.subs('June', 'And sing to Thimble, Ellis. He gets big when it’s quiet.')],
      [13.5, () => { this.fadeTarget = 1; }],
      [15.0, () => { this.startHoldout(); this.fadeTarget = 0; }],
    ];
  }

  startHoldout() {
    this.state = 'holdout';
    this.ui.hud(true);
    this.chapter.flags.holdout = true;
    this.save.cp = 'holdout'; this.persist();
    this.lastEscape = -99;
    this.holdout.begin();
    this.ui.card('3:00 AM', 'Until dawn', 3800);
    // two short hints: the monitor first, then the three threats
    const L = (k) => this.input.label(k);
    this.chapter.at(4.2, () => { if (this.state === 'holdout') this.ui.hint(`<span><kbd>${L('monitor')}</kbd>Baby monitor</span><span><kbd>1 2 3</kbd>Rooms</span><span><kbd>${L('lullaby')}</kbd>Lure him away (monitor up)</span>`, 7000); });
    this.chapter.at(12.5, () => { if (this.state === 'holdout') this.ui.hint(`<span><kbd>${[L('forward'), L('left'), L('back'), L('right')].join('')}</kbd>Push back the door</span><span><kbd>Hold mouse</kbd>Shutters</span><span><kbd>${L('musicbox')}</kbd>Music box for Thimble</span>`, 8000); });
  }

  clockChime(n) {
    for (let i = 0; i < n; i++) this.audio.play('chime', { pos: this.house.clockPos, gain: 0.8, delay: i * 2.1, reverb: 0.5, ref: 2, rolloff: 0.8 });
  }

  birdsong() {
    const a = this.audio;
    if (!a.ready) return;
    const ctx = a.ctx;
    for (let i = 0; i < 14; i++) {
      const t0 = ctx.currentTime + 0.5 + Math.random() * 9;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const f = 2800 + Math.random() * 1800;
      o.frequency.setValueAtTime(f, t0);
      o.frequency.exponentialRampToValueAtTime(f * (1.2 + Math.random() * 0.5), t0 + 0.08);
      o.frequency.exponentialRampToValueAtTime(f * 0.9, t0 + 0.16);
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.025, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
      const p = a._panner({ x: 18 + Math.random() * 3, y: 3, z: Math.random() * 6 }, 3, 1);
      o.connect(g).connect(p).connect(a.bus.amb);
      o.start(t0); o.stop(t0 + 0.25);
    }
  }

  chapterComplete() {
    this.state = 'end';
    this.player.mode = 'locked';
    this.save.cp = null;
    this.save.completed = true;
    this.persist();
    this.input.exitLock();
    this.ui.hud(false);
    this.fadeTarget = 1;
    const mins = Math.max(1, Math.round((this.time - this.stats.start) / 60));
    setTimeout(() => {
      this.fadeTarget = 0;
      this.ui.end([
        [`${mins} min`, 'In the house'],
        [`${LORE_ORDER.filter((k) => this.lore.has(k)).length}/${LORE_ORDER.length}`, 'Evidence'],
        [`${this.stats.heard}`, 'Times heard'],
        [`${this.stats.repelled}`, 'Times kept out'],
      ]);
      this.audio.musicBox({ gain: 0.3, tempo: 54, loops: 2 });
    }, 2200);
  }

  // ================================================================ lightning
  lightning(strength = 0.7, scripted = false) {
    const seq = [[0, strength], [0.07, 0.05], [0.16, strength * 0.7], [0.3, 0.0], [0.42, strength * 0.35]];
    for (const [t, v] of seq) setTimeout(() => { this.flash = Math.max(this.flash, v); }, t * 1000);
    const delay = scripted ? 0.5 : 0.8 + Math.random() * 1.8;
    this.audio.play('thunder', { gain: 0.55 + strength * 0.4, delay, bus: 'amb', reverb: 0.3 });
  }

  // ================================================================ loop
  start() {
    if (this.manual) return;
    const loop = (t) => {
      requestAnimationFrame(loop);
      this.timer.update(t);
      const raw = this.timer.getDelta();
      const dt = Math.min(0.05, raw);
      this.update(dt);
      this.render(dt);
      this.input.endFrame();
      this.trackPerf(raw);
    };
    requestAnimationFrame(loop);
    this.canvas.addEventListener('click', () => {
      if ((this.state === 'play' || this.state === 'holdout') && !this.paused && !this.docOpen) this.input.requestLock();
    });
    window.addEventListener('click', () => this.prologueClick());
  }

  simulate(seconds, dt = 1 / 30) {
    const n = Math.round(seconds / dt);
    for (let i = 0; i < n; i++) { this.update(dt); this.input.endFrame(); }
  }
  renderFrame() {
    this.render(1 / 30);
    return this.canvas.toDataURL('image/png');
  }

  update(dt) {
    this.time += dt;
    this.shared.uTime.value = this.time;
    this.knockCool = (this.knockCool || 0) - dt;
    const m = this.input.consumeMouse();
    this.updateTape(dt);
    if (this.subTimer > 0) { this.subTimer -= dt; if (this.subTimer <= 0 && !this.tape) this.ui.subs(null); }

    const st = this.state;
    if (st === 'prologue') this.updatePrologue(dt);

    // reading a document does not stop the world: Mr. Hush keeps coming (you just can't move or look
    // while you read; if he grabs you, the document drops and the grab plays out)
    const sim = !this.paused && !this.sandbox?.holds() && ['play', 'holdout', 'cutscene', 'dead', 'menu'].includes(st);
    if (sim) {
      if (st === 'play' || st === 'holdout' || st === 'cutscene') {
        if (this.player.mode !== 'grabbed' && this.player.mode !== 'locked' && !this.docOpen) this.player.look(m.dx, m.dy, this.settings.sensitivity, this.settings.invertY);
        this.player.update(dt, this.docOpen ? NO_INPUT : this.input, this.house.colliders, this.house.doors);
        this.pushFromHush();
        if (st === 'play' && !this.docOpen) this.updatePlayActions(dt);
        if (st === 'holdout') this.holdout.update(dt);
        if (st === 'play' && !this.docOpen) this.interactions.update(dt);
        if (st === 'cutscene') this.ui.setPrompt(null);
      } else if (st === 'menu') {
        this.updateMenuCamera(dt);
        // the menu scene breathes: every few seconds a slow, faint red pulse from his chest
        // outlines him in his chair, so the menu is never just black
        this.menuBreathT = (this.menuBreathT ?? 1.2) - dt;
        if (this.menuBreathT <= 0) {
          this.menuBreathT = 3.6 + Math.random() * 2.2;
          const c = this.house.hushChair;
          this.sound({ x: c.x, z: c.z + 0.1, y: 1.3, radius: 3.4, strength: 0.45, source: 'world', color: PULSE.HUSH, speed: 2.2, linger: 1.4, euclid: true });
        }
      }
      if (st === 'cutscene' && this.cutEvents) {
        this.cutT += dt;
        while (this.cutEvents.length && this.cutT >= this.cutEvents[0][0]) this.cutEvents.shift()[1]();
      }
      this.throwables.update(dt, this.docOpen ? NO_INPUT : this.input);
      this.hush.update(dt);
      this.chapter.update(dt);
      for (const d of this.house.doors) if (d.update(dt)) this.house.field.setDoorClosed(d.id, d.isClosed);
      if (this.struggle) this.updateStruggle(dt);
      this.updateFear(dt);
      this.updateHiding(dt);
    }
    this.updateFX(dt);
    this.pulses.update(dt);
    this.ui.hudDim(this.paused || this.docOpen || !!this.sheet || !!this.hudHide); // hudHide: the scare and a holdout break-in

    if (this.audio.ready) {
      const f = new THREE.Vector3(); this.camera.getWorldDirection(f);
      this.audio.setListener(this.camera.position, f);
      this.audio.updateBody();
      this.audio.updateMusic();
      this.occT = (this.occT || 0) - dt;
      if (this.occT <= 0) { this.occT = 0.2; this.audio.updateOcclusion(); }
    }

    if (this.state === 'play' || this.state === 'holdout') {
      this.noiseLevel *= Math.exp(-dt * 3.2);
      const h = this.hush;
      const label = h.state === 'hunt' ? 'Heard' : h.state === 'investigate' || h.state === 'search' || h.state === 'check' ? 'Listening' : this.noiseLevel > 0.55 ? 'Loud' : this.noiseLevel > 0.18 ? 'Audible' : 'Quiet';
      this.ui.noise(this.noiseLevel, label);
      this.ui.stamina(this.player.stamina);
    }
  }

  updatePlayActions(dt) {
    const pl = this.player, input = this.input;
    if (pl.mode === 'walk' && input.actHit('knock')) this.knock();
    // breath: hold it anywhere (not while sprinting). When he's close, your breathing is noise.
    const h = this.hush;
    const dH = Math.hypot(h.x - pl.pos.x, h.z - pl.pos.z);
    const hushClose = !['dormant', 'holdout', 'grab'].includes(h.state) && dH < 4.5;
    if (pl.mode === 'hide' || pl.mode === 'walk') {
      const holding = input.act('breath') && pl.breath > 0 && pl.moveState !== 'sprint';
      if (holding && !pl.breathHeld) this.audio.play('breath_in', { gain: 0.35, rate: 1.2 });
      if (!holding && pl.breathHeld) {
        this.audio.play('breath_out', { gain: pl.breath <= 0.02 ? 0.8 : 0.35, rate: 1.1 });
        if (pl.breath <= 0.02) {
          this.audio.play('gasp', { gain: 0.8 });
          // loud for him, but only a faint ripple on screen (a full-strength pulse at your face whites out the view)
          this.sound({ x: pl.pos.x, z: pl.pos.z, y: 1, radius: 4.5, strength: 0.22, source: 'player', kind: 'gasp' });
        }
      }
      pl.breathHeld = holding;
      // tucked away and still, you can hold it longer (about 12 s against 6.5 s in the open)
      pl.breath = holding ? Math.max(0, pl.breath - dt / ((pl.mode === 'hide' ? TUNE.breathHide : TUNE.breathWalk) * this.diff.breath)) : Math.min(1, pl.breath + dt / TUNE.breathRecover);
      this.ui.breath(pl.mode === 'hide' || hushClose || holding || pl.breath < 0.98, pl.breath, holding);
      this.breathT = (this.breathT || 0) - dt;
      if (hushClose && !holding && this.breathT <= 0) {
        this.breathT = 1.6;
        const muffle = pl.mode === 'hide' ? 0.6 : 1;
        this.sound({ x: pl.pos.x, z: pl.pos.z, y: 1.4, radius: (0.9 + this.fear * 1.6) * muffle, strength: 0.3, source: 'player', kind: 'breath', visual: false, soft: true });
      }
      if (hushClose && !this.chapter.flags.breathHint) {
        this.chapter.flags.breathHint = true;
        this.ui.hint(`<span><kbd>${input.label('breath')}</kbd>Hold your breath. This close, he can hear you breathing.</span>`, 6000);
      }
    } else this.ui.breath(false);
    if (pl.mode === 'walk' && pl.stamina < 0.25 && !pl.breathHeld) {
      this.exhaustT -= dt;
      if (this.exhaustT <= 0) {
        this.exhaustT = 1.5;
        this.sound({ x: pl.pos.x, z: pl.pos.z, y: 1.4, radius: 2.6, strength: 0.4, source: 'player', kind: 'breath', visual: false });
      }
    }
  }

  // you can't walk into him; if he walks into you, you're shoved aside but never into a wall
  pushFromHush() {
    const pl = this.player, h = this.hush;
    if (pl.mode !== 'walk' || h.state === 'dormant') return;
    const dx = pl.pos.x - h.x, dz = pl.pos.z - h.z, d = Math.hypot(dx, dz);
    if (d < 0.75 && d > 1e-4) {
      pl.pos.x = h.x + (dx / d) * 0.75; pl.pos.z = h.z + (dz / d) * 0.75;
      [pl.pos.x, pl.pos.z] = resolveCircle(pl.pos.x, pl.pos.z, pl.radius, this.house.colliders, this.house.doors);
    }
  }

  updateFear(dt) {
    const h = this.hush, pl = this.player;
    const d = Math.hypot(h.x - pl.pos.x, h.z - pl.pos.z);
    let target = 0;
    const s = h.state;
    if (s === 'hunt') target = 0.55 + 0.45 * (1 - Math.min(1, d / 12));
    else if (s === 'investigate' || s === 'search' || s === 'check') target = 0.3 + 0.5 * (1 - Math.min(1, d / 8));
    else if (s === 'wander') target = 0.55 * (1 - Math.min(1, d / 7));
    else if (s === 'dormant') target = d < 3.2 ? 0.25 : 0;
    else if (s === 'holdout') {
      const mode = this.holdout.mode;
      target = mode === 'atDoor' || mode === 'atWindow' ? 0.85 : mode === 'breach' ? 1 : 0.5 * (1 - Math.min(1, d / 9)) + 0.12;
    } else if (s === 'grab') target = 1;
    if (this.state === 'menu' || this.state === 'dead' || this.holdout.dawn) target = 0;
    const k = target > this.fear ? 1.6 : 0.22;
    this.fear += (target - this.fear) * Math.min(1, dt * k);
    pl.fear = this.fear;
    const bpm = 60 + this.fear * 88;
    this.beatPhase = (this.beatPhase + dt * bpm / 60) % 1;
    this.audio.setHeart(bpm, smooth(0.18, 0.9, this.fear) * 0.85);
    this.audio.setBreath(Math.max(this.fear * 0.35, (1 - pl.stamina) * 0.55) * (pl.breathHeld ? 0 : 1), 1 + this.fear * 0.8 + (1 - pl.stamina));
    this.audio.setChase(s === 'hunt' && d < 16 && this.state === 'play' ? 1 : 0);
  }

  updateMenuCamera(dt) {
    this.menuCamT += dt;
    const t = this.menuCamT;
    const cam = this.camera;
    cam.position.set(7.35 + Math.sin(t * 0.07) * 0.15, 1.5 + Math.sin(t * 0.11) * 0.04, 11.6 + Math.sin(t * 0.05) * 0.1);
    cam.lookAt(3.2 + Math.sin(t * 0.09) * 0.1, 1.0, 10.15);
    this.player.eye.copy(cam.position);
  }

  // Hiding: the world goes muffled, slats (or the mattress) close in on the view, and your own breath
  // and heartbeat are right there, the heartbeat racing as he comes closer.
  updateHiding(dt) {
    const pl = this.player;
    const kind = this.state === 'play' && pl.mode === 'hide' && pl.hidden ? (pl.hidden.under ? 'under' : 'slats') : null;
    if (kind !== this.hideKind) {
      this.hideKind = kind;
      this.audio.setMuffle(kind ? 1 : 0);
      this.ui.hideView(kind);
      this.hideBeatT = 0.5; this.hideBreathT = 1.4;
    }
    if (!kind) return;
    const h = this.hush;
    const near = h.state === 'dormant' ? 0 : Math.max(0, 1 - Math.hypot(h.x - pl.pos.x, h.z - pl.pos.z) / 8);
    this.hideBeatT -= dt;
    if (this.hideBeatT <= 0) {
      this.hideBeatT = 60 / (66 + 84 * near);
      this.audio.play('heart_lub', { bus: 'self', gain: 0.3 + 0.55 * near, rate: 0.5, reverb: 0 });
      this.audio.play('heart_dub', { bus: 'self', gain: 0.22 + 0.4 * near, rate: 0.52, delay: 0.18, reverb: 0 });
    }
    if (pl.breathHeld) { this.hideBreathT = Math.max(this.hideBreathT, 0.6); return; }
    this.hideBreathT -= dt;
    if (this.hideBreathT <= 0) {
      this.hideBreathT = 2.3 - 0.9 * near; // shallow and quick when he's close
      this.audio.play(this.hideExhale ? 'breath_out' : 'breath_in', { bus: 'self', gain: 0.2 + 0.25 * near, rate: 1.05 + 0.15 * near, reverb: 0 });
      this.hideExhale = !this.hideExhale;
    }
  }

  updateFX(dt) {
    const fx = this.pipeline.fx;
    this.updateScare(dt);
    this.updateScareFX(dt);
    this.fadeV += (this.fadeTarget - this.fadeV) * Math.min(1, dt * 1.6);
    this.blink = Math.max(0, (this.blink || 0) - dt); // a black blink (Thimble back in his chair)
    fx.uFade.value = Math.max(this.fadeV, this.scareFx ? this.scareFx.black : 0, this.blink > 0 ? 1 : 0);
    this.flash *= Math.exp(-dt * 7);
    // Reduce flashing (accessibility): lightning, red flashes and colour fringing at ~30%
    const calm = this.settings.reduceFlash ? 0.3 : 1;
    this.shared.uFlash.value.set(0.62, 0.72, 1.0, this.flash * calm);
    this.redFlash *= Math.exp(-dt * 2.2);
    fx.uRed.value = this.redFlash * 0.45 * (calm < 1 ? 0.35 : 1);
    fx.uFear.value = this.fear;
    fx.uBeat.value = Math.exp(-this.beatPhase * 7);
    fx.uCA.value = 0.0028 + this.fear * 0.002 + this.redFlash * 0.01 * calm;
    fx.uVignette.value = 0.85 + this.fear * 0.15;
    // running out of air: the view tunnels and dims as you near passing out
    const pl = this.player;
    const oxyT = pl.breathHeld && (pl.mode === 'walk' || pl.mode === 'hide') ? Math.max(0, 1 - pl.breath / 0.45) : 0;
    this.oxy = (this.oxy || 0) + (oxyT - (this.oxy || 0)) * Math.min(1, dt * (oxyT > (this.oxy || 0) ? 3 : 1.5));
    fx.uTunnel.value = this.oxy;
    // held by him: the camera never stops shaking (stronger than before)
    if (this.player.mode === 'grabbed' || this.state === 'dead') this.player.shake = Math.max(this.player.shake, 0.6);
    this.whiteFlash = (this.whiteFlash || 0) * Math.exp(-dt * 14);
    fx.uWhite.value = this.whiteFlash * (calm < 1 ? 0.2 : 1);
    this.distort = (this.distort || 0) * Math.exp(-dt * 4);
    fx.uDistort.value = this.distort * (calm < 1 ? 0.4 : 1);
    const e = this.player.eye;
    const nearOn = this.state === 'menu' ? 0.0 : TUNE.nearGlow;
    this.shared.uPlayer.value.set(e.x, e.y - 0.3, e.z, nearOn);
  }

  render(dt) {
    this.sandbox?.tick(dt);
    const ho = this.holdout;
    if (ho.active && ho.monitorUp) {
      const amb = this.shared.uAmbient.value;
      const saved = amb.clone();
      const savedP = this.shared.uPlayer.value.w;
      amb.set(0.82, 1.0, 0.86, ho.battery > 0 ? 0.24 : 0.0);
      this.shared.uPlayer.value.w = 0;
      this.throwables.viewAnchor.visible = false;
      this.pipeline.render(this.scene, ho.feedCamera(), this.time, dt);
      amb.copy(saved);
      this.shared.uPlayer.value.w = savedP;
      this.throwables.viewAnchor.visible = true;
      return;
    }
    this.pipeline.render(this.scene, this.camera, this.time, dt);
  }
}
