import { defaultBinds } from './Keybinds.js';

const KEY = 'sensitivity.settings.v2';
const SAVE = 'sensitivity.save.v1';

export const DEFAULTS = {
  sensitivity: 1.0,
  invertY: false,
  fov: 72,
  brightness: 1.0,
  master: 1.0,
  music: 1.0,
  sfx: 1.0,
  amb: 1.0,
  headBob: true,
  grain: true,
  subtitles: true,
  subSize: 'normal',     // 'normal' | 'large'
  textSize: 'normal',    // 'small' | 'normal' | 'large': the whole UI's text, on top of scaling with the window
  reduceFlash: false,    // softer lightning, red flashes, chromatic aberration and camera shake
  creepMode: 'hold',     // 'hold' | 'toggle'
  quality: 'high',
  autoRes: true,
  showFps: true,
  difficulty: 'normal', // 'story' | 'normal' | 'hard' (see DIFFICULTY)
  tapeVoices: true,      // the wordless voice under the tapes' subtitles (recordings in public/voices replace it)
  reduceLoud: false,     // softer jumpscares and stings (a limiter on the sudden loud sounds)
  rev: 2, // settings migrations: bump and handle in loadSettings
  keybinds: defaultBinds(),
};

// Difficulty multipliers (read through game.diff). hear: his hearing radius; wake: noise needed to wake
// him from the chair; recatch: seconds after an escape in which a second grab kills; breath: how long you
// can hold it; struggle: progress per correct tap; react / push / rise: holdout window time, door push
// speed and Thimble's agitation rate. find / findUse / findHeard: when he searches your hiding spot
// while chasing you, the chance he finds you even holding your breath: base, + per earlier use of that spot,
// + if he heard you get in (MrHush 'check'; capped at 0.85).
export const DIFFICULTY = {
  story: { hear: 0.8, wake: 1.4, recatch: 20, breath: 1.5, struggle: 1.3, react: 1.5, push: 0.5, rise: 0.7, find: 0, findUse: 0.08, findHeard: 0.2 },
  normal: { hear: 1, wake: 1, recatch: 45, breath: 1, struggle: 1, react: 1, push: 1, rise: 1, find: 0.12, findUse: 0.15, findHeard: 0.4 },
  hard: { hear: 1.15, wake: 0.8, recatch: 90, breath: 0.8, struggle: 0.85, react: 0.8, push: 1.12, rise: 1.25, find: 0.25, findUse: 0.2, findHeard: 0.5 },
};

// What 100% on each slider actually means (keeps the original mix at 100%).
export const VOLUME_SCALE = { master: 0.9, music: 0.8, sfx: 1.0, amb: 0.85 };

export const QUALITY = { low: 0.6, medium: 0.8, high: 1.0 };

export function loadSettings() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw);
      // Ctrl+W closes the browser tab, so creep moved off Ctrl
      if (s.keybinds && s.keybinds.creep === 'ControlLeft') s.keybinds.creep = 'KeyC';
      // rev 1: the FPS counter became on by default (older saves stored it off)
      if ((s.rev ?? 0) < 1) { s.showFps = true; s.rev = 1; }
      // rev 2: interact moved from E to left click (only if it was still on the old default)
      if (s.rev < 2) { if (s.keybinds && s.keybinds.interact === 'KeyE') s.keybinds.interact = 'Mouse0'; s.rev = 2; }
      return { ...DEFAULTS, ...s, keybinds: { ...defaultBinds(), ...(s.keybinds || {}) } }; }
  } catch (e) { /* storage unavailable */ }
  return { ...DEFAULTS, keybinds: defaultBinds() };
}
export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
}

export function loadSave() {
  try {
    const raw = localStorage.getItem(SAVE);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* ignore */ }
  return null;
}
export function writeSave(data) {
  try { localStorage.setItem(SAVE, JSON.stringify(data)); } catch (e) { /* ignore */ }
}
export function clearSave() {
  try { localStorage.removeItem(SAVE); } catch (e) { /* ignore */ }
}
