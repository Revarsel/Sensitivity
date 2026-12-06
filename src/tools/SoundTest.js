// Sound test page (sounds.html): every synthesised sound with its variants, waveform and level,
// and scenes that play them the way the game does. Notes typed here stay in this browser and can be
// copied out in one go. Not part of the game; it shares the audio engine and sound bank.
import '@fontsource/im-fell-english/400.css';
import '@fontsource/im-fell-english-sc/400.css';
import '@fontsource/ibm-plex-mono/400.css';
import '../styles/main.css';
import './soundtest.css';
import { AudioEngine, HushVoice } from '../audio/Audio.js';
import { VOLUME_SCALE } from '../core/Settings.js';
import { speak, loadRecording, playRecording } from '../audio/TapeVoice.js';
import { TAPES } from '../game/Lore.js';

// ---------------------------------------------------------------- catalogue
const GROUPS = [
  ['Mr. Hush', ['hush_step', 'hush_sniff', 'hush_growl', 'hush_wet']],
  ['You', ['step_wood', 'step_carpet', 'step_rug', 'step_tile', 'step_grass', 'step_glass', 'breath_in', 'breath_out', 'gasp', 'heart_lub', 'heart_dub']],
  ['The house', ['door_creak_slow', 'door_creak_fast', 'door_latch', 'door_locked', 'door_slam', 'drawer', 'creak_floor', 'knock', 'squeak', 'keys', 'paper', 'pickup', 'bottle_clink', 'bottle_shatter', 'block_hit', 'door_bang', 'shutter_bang', 'door_push', 'window_smash', 'drip', 'tick', 'tock', 'chime', 'groan', 'drag', 'kids_far']],
  ['Weather and beds', ['wind', 'rain', 'thunder', 'drone', 'static', 'tape_hiss']],
  ['Scares and stings', ['jumpscare', 'shriek', 'scare_stab', 'scare_tail', 'riser', 'swell', 'boom', 'kick']],
  ['Music box, tapes and menus', ['tine', 'tape_click', 'blip', 'click_small', 'ui_hover', 'ui_select', 'ui_back']],
];
const WHAT = {
  hush_step: 'his footfall (every stride)', hush_sniff: 'searching, at doors', hush_growl: 'he heard you / leaves', hush_wet: 'wet sounds while he walks, the grab',
  step_wood: 'your steps (gain 0.7 walk, 1.0 run, 0.35 creep, x surface)', breath_in: 'fear and stamina breathing', breath_out: 'also loops as his breath noise',
  gasp: 'out of breath', heart_lub: 'heartbeat first thump', heart_dub: 'heartbeat second thump',
  door_creak_slow: 'doors opened slowly; him opening doors', door_creak_fast: 'doors opened fast; door fight start',
  door_locked: 'locked handle; his handle at June’s door', door_slam: 'slams, bangs, shutters smashed', creak_floor: 'creaky boards; he tries the shutters',
  knock: 'your knock (Q); taps at the window', block_hit: 'thrown wooden blocks; a door hitting him', door_bang: 'him hitting June’s door (holdout)', shutter_bang: 'him knocking on the shutters', door_push: 'you shoving June’s door back (higher as you win)', window_smash: 'June’s window smashed in', drag: 'basement; claws down the shutters', kids_far: 'children under the basement',
  tick: 'clock; chase music hat', tock: 'clock', chime: 'clock chime; evidence found', groan: 'the house settling',
  wind: 'outside bed (loop)', rain: 'on windows (loop)', drone: 'the music bed (loop)', static: 'baby monitor (loop)', tape_hiss: 'tapes (loop)',
  jumpscare: 'the scare hit', shriek: 'on the scare', scare_stab: 'a click per strobe flash', scare_tail: 'the scare’s scraping tail', riser: 'rising tension', swell: 'stinger', boom: 'under slams', kick: 'chase music',
  tine: 'one music box note (the lullaby is built from it)',
};
const LOOPABLE = new Set(['wind', 'rain', 'drone', 'static', 'tape_hiss']);
// where the listener hears it from (listener at the origin, facing -z)
const POS = {
  flat: { label: 'In your head (no position)', p: null },
  front: { label: '2 m in front', p: { x: 0, y: 1.4, z: -2 } },
  left: { label: '2 m to the left', p: { x: -2, y: 1.4, z: 0 } },
  right: { label: '2 m to the right', p: { x: 2, y: 1.4, z: 0 } },
  behind: { label: '2 m behind', p: { x: 0, y: 1.4, z: 2 } },
  near: { label: '0.7 m in front', p: { x: 0, y: 1.5, z: -0.7 } },
  far: { label: '8 m in front', p: { x: 0, y: 1.4, z: -8 } },
};
// the game's numbers, copied (Player.MOVE / SURF_MUL, MrHush SPEED / STRIDE)
const MOVE = { crouch: { speed: 1.15, stride: 0.55 }, walk: { speed: 2.15, stride: 0.78 }, sprint: { speed: 4.3, stride: 1.12 } };
const SURF_MUL = { carpet: 0.6, rug: 0.5, wood: 1.0, tile: 1.3, glass: 2.2, grass: 0.7 };
const HUSH_GAIT = { wander: { speed: 1.05, stride: 1.15, gain: 0.75 }, hunt: { speed: 3.3, stride: 1.55, gain: 1.0 } };
const SCARE_STROBE = [0, 0.09, 0.2, 0.33, 0.5, 0.72];
const NOTES_KEY = 'sensitivity.soundnotes.v1';

// ---------------------------------------------------------------- state
const audio = new AudioEngine();
const S = { master: 1, gain: 1, rate: 1, reverb: 'auto', pos: 'flat', wall: false, muffle: 0, loud: false };
let notes = {};
try { notes = JSON.parse(localStorage.getItem(NOTES_KEY) || '{}'); } catch (e) { notes = {}; }
for (const k of Object.keys(notes)) if (typeof notes[k] === 'string') notes[k] = { text: notes[k] };
// quick change requests, one click each
const TAGS = ['Louder', 'Quieter', 'Higher', 'Lower', 'Longer', 'Shorter', 'Less echo', 'More echo', 'Softer attack', 'Harder attack', 'More variety', 'Redo it'];
const isEmpty = (n) => !n || (!(n.text || '').trim() && !(n.tags || []).length && (n.gain ?? 1) === 1 && (n.rate ?? 1) === 1);
// one line per sound for Copy notes
const noteLine = (key, n) => {
  const parts = [];
  if ((n.gain ?? 1) !== 1) parts.push(`volume x${n.gain.toFixed(2)}`);
  if ((n.rate ?? 1) !== 1) parts.push(`pitch x${n.rate.toFixed(2)}`);
  if (n.tags && n.tags.length) parts.push(n.tags.join(', ').toLowerCase());
  if ((n.text || '').trim()) parts.push(`"${n.text.trim().replace(/\s+/g, ' ')}"`);
  return `${key}: ${parts.join('; ')}`;
};
const saveNotes = () => {
  for (const k of Object.keys(notes)) if (isEmpty(notes[k])) delete notes[k];
  try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes)); } catch (e) { /* storage off */ }
};
const timers = new Set(); // scene intervals, cleared by Stop everything
const every = (ms, fn) => { const id = setInterval(fn, ms); timers.add(id); return id; };
const stopEvery = (id) => { clearInterval(id); timers.delete(id); };

const app = document.getElementById('app');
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
const slider = (label, min, max, step, value, onInput, fmt = (v) => v.toFixed(2)) => {
  const val = el('span', { class: 'val' }, fmt(value));
  const r = el('input', { type: 'range', min, max, step, value });
  r.addEventListener('input', () => { const v = +r.value; val.textContent = fmt(v); onInput(v); });
  return el('label', {}, label, r, val);
};
const check = (label, value, onChange) => {
  const c = el('input', { type: 'checkbox' }); c.checked = value;
  c.addEventListener('change', () => onChange(c.checked));
  return el('label', {}, c, label);
};
const select = (label, options, value, onChange) => {
  const s = el('select', {}, ...Object.entries(options).map(([k, v]) => el('option', { value: k }, v)));
  s.value = value; s.addEventListener('change', () => onChange(s.value));
  return el('label', {}, label, s);
};
// Comments and changes for one sound or scene: change tags, a comment, and (withLevels) its own volume
// and pitch, which apply whenever it plays here and are recorded as the change you want.
const noteField = (key, { withLevels = false, placeholder = 'Comment: what\u2019s wrong, what it should sound like\u2026' } = {}) => {
  const n = notes[key] || { text: '', tags: [], gain: 1, rate: 1 };
  n.tags ||= [];
  const box = el('div', { class: 'edit' + (isEmpty(n) ? '' : ' changed') });
  const touched = () => { notes[key] = n; saveNotes(); box.classList.toggle('changed', !isEmpty(n)); };
  if (withLevels) {
    box.append(el('div', { class: 'levels' },
      slider('Volume', 0, 2.5, 0.05, n.gain ?? 1, (v) => { n.gain = v; touched(); }, (v) => `x${v.toFixed(2)}`),
      slider('Pitch', 0.5, 2, 0.01, n.rate ?? 1, (v) => { n.rate = v; touched(); }, (v) => `x${v.toFixed(2)}`)));
  }
  box.append(el('div', { class: 'tags' }, TAGS.map((t) => {
    const b = el('button', { class: 'tag' + (n.tags.includes(t) ? ' on' : '') }, t);
    b.addEventListener('click', () => {
      n.tags = n.tags.includes(t) ? n.tags.filter((x) => x !== t) : [...n.tags, t];
      b.classList.toggle('on', n.tags.includes(t)); touched();
    });
    return b;
  })));
  const ta = el('textarea', { class: 'note', rows: 2, placeholder });
  ta.value = n.text || '';
  ta.addEventListener('input', () => { n.text = ta.value; touched(); });
  box.append(ta);
  return box;
};
const toggle = (label, onStart, onStop) => {
  let on = false;
  const b = el('button', {}, label);
  b.addEventListener('click', () => { on = !on; b.classList.toggle('on', on); if (on) onStart(); else onStop(); });
  b.reset = () => { if (on) { on = false; b.classList.remove('on'); onStop(); } };
  return b;
};
const toggles = [];

// ---------------------------------------------------------------- playing
function play(name, extra = {}) {
  const own = notes[name] || {};
  const opts = { ...extra, gain: S.gain * (own.gain ?? 1) * (extra.gain ?? 1), rate: S.rate * (own.rate ?? 1) * (extra.rate ?? 1) };
  if (S.reverb !== 'auto' && extra.reverb === undefined) opts.reverb = +S.reverb;
  if (extra.pos === undefined && POS[S.pos].p) opts.pos = POS[S.pos].p;
  return audio.play(name, opts);
}
function stopEverything() {
  for (const id of timers) clearInterval(id);
  timers.clear();
  for (const b of toggles) b.reset();
  for (const h of [...audio.loops]) h.stop(0.1);
}

// waveform and level of one buffer
function measure(buf) {
  const d = buf.getChannelData(0);
  let pk = 0, sum = 0;
  for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; sum += d[i] * d[i]; }
  const rms = Math.sqrt(sum / d.length);
  const db = (v) => (v > 1e-6 ? 20 * Math.log10(v) : -120);
  return { dur: buf.duration, pk: db(pk), rms: db(rms) };
}
function waveform(buf) {
  const c = el('canvas', { width: 220, height: 52 });
  const x = c.getContext('2d'), d = buf.getChannelData(0), w = c.width, h = c.height;
  x.fillStyle = '#0b0c0f'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#d8d1c2';
  const per = Math.max(1, Math.floor(d.length / w));
  for (let i = 0; i < w; i++) {
    let lo = 1, hi = -1;
    for (let j = i * per; j < Math.min(d.length, (i + 1) * per); j++) { if (d[j] < lo) lo = d[j]; if (d[j] > hi) hi = d[j]; }
    if (hi < lo) continue;
    x.fillRect(i, (1 - hi) * h / 2, 1, Math.max(1, (hi - lo) * h / 2));
  }
  x.fillStyle = 'rgba(179,38,30,0.6)'; x.fillRect(0, h / 2, w, 1);
  return c;
}

// ---------------------------------------------------------------- page
function header() {
  return [
    el('h1', {}, 'Sound test'),
    el('p', { class: 'lede' }, 'Every sound in the game is made in code. Play each one and its variants, hear it from where you would in the game, and next to each one say what should change: tick quick change tags, write a comment, and set its own volume and pitch (they apply when you play it here, so you can dial in exactly what you want). When you’re done, press Copy notes and paste the list back to Claude. Everything is saved in this browser.'),
  ];
}

function bar() {
  const exportBox = el('textarea', { class: 'export', readonly: '', style: 'display:none' });
  const copy = el('button', { onclick: async () => {
    const lines = Object.entries(notes).filter(([, v]) => !isEmpty(v)).map(([k, v]) => noteLine(k, v));
    const text = lines.length ? lines.join('\n') : '(no notes yet)';
    exportBox.value = text; exportBox.style.display = 'block';
    try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy notes'; }, 1500); } catch (e) { exportBox.select(); }
  } }, 'Copy notes');
  const b = el('div', { class: 'bar' },
    slider('Master', 0, 1.5, 0.05, S.master, (v) => { S.master = v; audio.vol.master = VOLUME_SCALE.master * v; audio.applyVolumes(); }),
    slider('Gain', 0, 2, 0.05, S.gain, (v) => { S.gain = v; }),
    slider('Pitch', 0.5, 2, 0.01, S.rate, (v) => { S.rate = v; }),
    select('Reverb', { auto: 'as in game', 0: 'none', 0.25: 'some', 0.6: 'a lot' }, S.reverb, (v) => { S.reverb = v; }),
    select('Heard from', Object.fromEntries(Object.entries(POS).map(([k, v]) => [k, v.label])), S.pos, (v) => { S.pos = v; }),
    check('Through a wall', S.wall, (v) => { S.wall = v; audio.updateOcclusion(); }),
    slider('Hiding (muffled)', 0, 1, 0.05, S.muffle, (v) => { S.muffle = v; audio.setMuffle(v); }),
    check('Reduce sudden loud sounds', S.loud, (v) => { S.loud = v; audio.setReduceLoud(v); }),
    el('button', { onclick: stopEverything }, 'Stop everything'),
    copy,
    el('button', { onclick: () => {
      if (!confirm('Clear every comment, tag and volume/pitch change on this page?')) return;
      notes = {}; saveNotes(); location.reload();
    } }, 'Clear notes'),
  );
  return [b, exportBox];
}

function soundRows() {
  const out = [];
  const listed = new Set(GROUPS.flatMap((g) => g[1]));
  const extra = Object.keys(audio.bank).filter((n) => !listed.has(n)).sort();
  for (const [title, names] of [...GROUPS, ...(extra.length ? [['Other', extra]] : [])]) {
    out.push(el('h2', {}, title));
    for (const name of names) {
      const list = audio.bank[name];
      if (!list) continue;
      const vars = list.map((buf, i) => {
        const m = measure(buf);
        // red: at or over full scale (it can clip once a few play together, or at gain above 1)
        const meta = el('span', { class: 'meta' + (m.pk > -0.1 ? ' hot' : '') }, `${m.dur.toFixed(2)} s`, el('br'), `peak ${m.pk.toFixed(1)} dB`, el('br'), `avg ${m.rms.toFixed(1)} dB`);
        const btn = el('button', { onclick: () => play(name, { variant: i }) }, list.length > 1 ? `Play ${i + 1}` : 'Play');
        return el('div', { class: 'var' }, waveform(buf), btn, meta);
      });
      if (list.length > 1) vars.push(el('button', { onclick: () => play(name) }, 'Random'));
      if (LOOPABLE.has(name)) {
        let h = null;
        const t = toggle('Loop', () => {
          const p = POS[S.pos].p;
          h = audio.loop(name, { gain: S.gain * 0.6 * (notes[name]?.gain ?? 1), rate: S.rate * (notes[name]?.rate ?? 1), bus: 'amb', ...(p ? { pos: p, occlude: true } : {}), fadeIn: 0.6 });
        }, () => { if (h) h.stop(0.4); h = null; });
        toggles.push(t); vars.push(t);
      }
      out.push(el('div', { class: 'row' },
        el('div', { class: 'name' }, name, el('small', {}, `${list.length} variant${list.length > 1 ? 's' : ''}${WHAT[name] ? ' · ' + WHAT[name] : ''}`)),
        el('div', { class: 'vars' }, vars),
        noteField(name, { withLevels: true })));
    }
  }
  return out;
}

// a scene box: title, what it is, controls, a note
const scene = (id, title, about, ...controls) => el('div', { class: 'scene' },
  el('h3', {}, title), el('p', {}, about), el('div', { class: 'ctl' }, controls.flat()), noteField('scene: ' + id, { placeholder: 'Comment on this scene\u2026' }));

function scenes() {
  const out = [el('h2', {}, 'Scenes'), el('p', { class: 'muted' }, 'These play sounds together the way the game does, with the game’s own numbers. The global Gain, Pitch and Heard from settings don’t apply here; Master, Through a wall, Hiding and Reduce sudden loud sounds do.')];
  const raw = (name, opts) => audio.play(name, opts);

  // ---- Mr. Hush: his hum, moving round you, walking past
  const H = { dist: 5, angle: 0, level: 0.55, gait: 'wander' };
  let voice = null, walkId = null;
  const hushPos = () => ({ x: Math.sin(H.angle * Math.PI / 180) * H.dist, y: 2.15, z: -Math.cos(H.angle * Math.PI / 180) * H.dist });
  const place = () => { if (voice) { const p = hushPos(); voice.setPos(p.x, p.y, p.z); } };
  const humT = toggle('Humming', () => { voice = new HushVoice(audio); audio.hum = voice; voice.start(); place(); voice.setLevel(H.level); },
    () => { if (voice) voice.stop(); voice = null; audio.hum = null; });
  toggles.push(humT);
  const walkT = toggle('Walk past', () => {
    const g = HUSH_GAIT[H.gait];
    let x = -9, phase = 0;
    walkId = every(33, () => {
      const dx = g.speed * 0.033; x += dx;
      const prev = Math.floor(phase / Math.PI); phase += (dx / g.stride) * Math.PI;
      const z = -Math.max(1, H.dist);
      if (voice) voice.setPos(x, 2.15, z);
      if (Math.floor(phase / Math.PI) !== prev) {
        raw('hush_step', { pos: { x, y: 0.2, z }, gain: g.gain, jitter: 0.1, ref: 2.2, rolloff: 1.0 });
        if (Math.random() < 0.15) raw('hush_wet', { pos: { x, y: 1.2, z }, gain: 0.35 });
      }
      if (x > 9) x = -9;
    });
  }, () => { if (walkId) stopEvery(walkId); walkId = null; place(); });
  toggles.push(walkT);
  out.push(scene('hush', 'Mr. Hush', 'His humming voice (in-game level 0.55 while he wanders, 0.25 at dawn) from where you put him. “He heard you” is the sudden stop. Walk past sends him left to right in front of you with his footsteps, wandering or hunting.',
    humT,
    slider('Distance m', 1, 16, 0.5, H.dist, (v) => { H.dist = v; place(); }, (v) => v.toFixed(1)),
    slider('Direction', -180, 180, 5, H.angle, (v) => { H.angle = v; place(); }, (v) => `${v}°`),
    slider('Level', 0, 1, 0.05, H.level, (v) => { H.level = v; if (voice) voice.setLevel(v); }),
    el('button', { onclick: () => voice && voice.cut() }, 'He heard you'),
    el('button', { onclick: () => voice && voice.setLevel(H.level, 1.5) }, 'Hum again'),
    el('button', { onclick: () => raw('hush_sniff', { pos: hushPos(), gain: 0.9 }) }, 'Sniff'),
    el('button', { onclick: () => raw('hush_growl', { pos: hushPos(), gain: 1, reverb: 0.3, ref: 2 }) }, 'Growl'),
    select('Gait', { wander: 'Wandering', hunt: 'Hunting' }, H.gait, (v) => { H.gait = v; }),
    walkT));

  // ---- your footsteps
  const F = { surf: 'wood', pace: 'walk' };
  let stepId = null;
  const stepT = toggle('Walk', () => {
    const tick = () => {
      const mv = MOVE[F.pace], mul = SURF_MUL[F.surf];
      const g = (F.pace === 'sprint' ? 1.0 : F.pace === 'crouch' ? 0.35 : 0.7) * Math.min(1.2, mul + 0.2);
      raw('step_' + F.surf, { gain: g, jitter: 0.12, reverb: 0.18 });
      if (F.surf === 'glass' && F.pace !== 'crouch') raw('step_glass', { gain: 0.5, delay: 0.05 });
      stepId = setTimeout(tick, (mv.stride / mv.speed) * 1000);
    };
    tick();
  }, () => clearTimeout(stepId));
  toggles.push(stepT);
  out.push(scene('steps', 'Your footsteps', 'At the game’s stride and loudness for each surface and pace.', stepT,
    select('Surface', { wood: 'Wood', carpet: 'Carpet', rug: 'Rug', tile: 'Tile', grass: 'Grass', glass: 'Broken glass' }, F.surf, (v) => { F.surf = v; }),
    select('Pace', { crouch: 'Creep', walk: 'Walk', sprint: 'Run' }, F.pace, (v) => { F.pace = v; })));

  // ---- heart and breath
  const B = { bpm: 90, heart: 0.5, breath: 0.4, rate: 1.3 };
  let bodyId = null;
  const bodyT = toggle('Start', () => {
    audio.body = null; audio.startBody();
    audio.setHeart(B.bpm, B.heart); audio.setBreath(B.breath, B.rate);
    bodyId = every(60, () => audio.updateBody());
  }, () => { stopEvery(bodyId); bodyId = null; audio.setHeart(60, 0); audio.setBreath(0); audio.body = null; });
  toggles.push(bodyT);
  out.push(scene('body', 'Heartbeat and breathing', 'Fear makes both rise. In game the heart sits at about 0.15 to 0.75 and the breath at up to 0.55.', bodyT,
    slider('Heart bpm', 50, 170, 1, B.bpm, (v) => { B.bpm = v; audio.setHeart(B.bpm, B.heart); }, (v) => String(v)),
    slider('Heart level', 0, 1, 0.05, B.heart, (v) => { B.heart = v; audio.setHeart(B.bpm, B.heart); }),
    slider('Breath level', 0, 1, 0.05, B.breath, (v) => { B.breath = v; audio.setBreath(B.breath, B.rate); }),
    slider('Breath speed', 1, 3, 0.1, B.rate, (v) => { B.rate = v; audio.setBreath(B.breath, B.rate); }, (v) => v.toFixed(1))));

  // ---- hiding
  out.push(scene('hiding', 'Hiding', 'Sets the muffle to full and puts Mr. Hush 2.5 m away, humming, with your heart racing. Stop everything to undo the heart and hum; drag Hiding in the bar to change the muffle.',
    el('button', { onclick: () => {
      S.muffle = 1; audio.setMuffle(1);
      H.dist = 2.5; H.angle = 30; if (!voice) humT.click(); place();
      B.bpm = 128; B.heart = 0.75; B.breath = 0.5; B.rate = 2; if (!bodyId) bodyT.click(); else { audio.setHeart(B.bpm, B.heart); audio.setBreath(B.breath, B.rate); }
    } }, 'Hide'),
    el('button', { onclick: () => { S.muffle = 0; audio.setMuffle(0); } }, 'Come out')));

  // ---- music box
  let box = null;
  const boxStop = () => { if (box) box.stop(0.3); box = null; };
  out.push(scene('musicbox', 'Music box', 'Thimble’s music box in June’s room, behind you, and the lure lullaby as it comes through a baby monitor speaker in another room.',
    el('button', { onclick: () => { boxStop(); box = audio.musicBox({ pos: { x: 0.3, y: 0.8, z: 2 }, bus: 'sfx', gain: 0.55, loops: 1, tempo: 64, wobble: 1.4 }); } }, 'Thimble’s music box'),
    el('button', { onclick: () => { boxStop(); box = audio.musicBox({ pos: { x: -6, y: 1, z: -6 }, bus: 'sfx', gain: 0.55, loops: 1, wobble: 2.5, radio: true, tempo: 70 }); } }, 'Through the monitor'),
    el('button', { onclick: boxStop }, 'Stop')));

  // ---- beds and chase music
  let drone = null, wind = null, rain = [], musicId = null;
  const droneT = toggle('Drone', () => { drone = audio.loop('drone', { bus: 'music', gain: 0.28, fadeIn: 2 }); }, () => { if (drone) drone.stop(0.6); drone = null; });
  const windT = toggle('Wind', () => { wind = audio.loop('wind', { gain: 0.18, fadeIn: 2 }); }, () => { if (wind) wind.stop(0.6); wind = null; });
  const rainT = toggle('Rain on windows', () => {
    rain = [[-3, -2], [4, -1], [0, 5]].map(([x, z]) => audio.loop('rain', { pos: { x, y: 1.5, z }, gain: 0.5, occlude: true, ref: 1.2, rolloff: 1.1, fadeIn: 2 }));
  }, () => { for (const h of rain) h.stop(0.6); rain = []; });
  const C = { level: 0.8 };
  const chaseT = toggle('Chase music', () => { audio.setChase(C.level); musicId = every(60, () => audio.updateMusic()); },
    () => { audio.setChase(0); setTimeout(() => { if (musicId) stopEvery(musicId); musicId = null; }, 6000); });
  toggles.push(droneT, windT, rainT, chaseT);
  out.push(scene('beds', 'Beds and music', 'What plays underneath everything: the drone, the wind outside, rain on three windows round you, and the chase music when he hunts you.',
    droneT, windT, rainT,
    el('button', { onclick: () => raw('thunder', { gain: 0.8, reverb: 0.5 }) }, 'Thunder'),
    chaseT, slider('Chase level', 0, 1, 0.05, C.level, (v) => { C.level = v; if (audio.chase) audio.setChase(v); })));

  // ---- the jumpscare, as Game.scareFX plays it, and the death sting
  const scare = () => {
    raw('jumpscare', { gain: 1.0, reverb: 0.2 });
    raw('shriek', { gain: 0.85, reverb: 0.15, delay: 0.03 });
    raw('hush_wet', { gain: 0.8, delay: 0.05 });
    raw('scare_tail', { gain: 0.7, reverb: 0.3, delay: 0.12 });
    raw('heart_lub', { bus: 'self', gain: 1, rate: 0.45, delay: 1.05, reverb: 0 });
    raw('heart_dub', { bus: 'self', gain: 0.8, rate: 0.47, delay: 1.25, reverb: 0 });
    SCARE_STROBE.forEach((t, k) => {
      if (k === 0) return;
      const fade = 1 - k / SCARE_STROBE.length;
      raw('scare_stab', { gain: 0.15 + 0.5 * fade, rate: 0.9 + Math.random() * 0.3, reverb: 0, delay: t });
    });
  };
  out.push(scene('scare', 'Jumpscare', 'The full scare (Mr. Hush’s grab, the holdout catch and Thimble all use it): the hit, the shriek, the wet sound, the scraping tail, a stab on each strobe flash, then your heartbeat. The death sting plays on the death screen.',
    el('button', { onclick: scare }, 'Jumpscare'),
    el('button', { onclick: () => raw('jumpscare', { gain: 0.6, rate: 0.85, lowpass: 2600 }) }, 'Death sting'),
    el('button', { onclick: () => { raw('scare_stab', { gain: 0.6, rate: 0.7 }); raw('hush_wet', { gain: 0.5, rate: 1.6 }); } }, 'Thimble yanks your head round')));

  // ---- Thimble's heartbeat, from behind you
  const T = { a: 0.5 };
  let beatId = null;
  const thimbleT = toggle('Start', () => {
    const beat = () => {
      const p = { x: -0.3, y: 0.6, z: 1.9 };
      raw('heart_lub', { pos: p, gain: 0.3 + 1.4 * T.a, rate: 0.48, ref: 1.6 });
      raw('heart_dub', { pos: p, gain: 0.2 + 1.0 * T.a, rate: 0.5, ref: 1.6, delay: 0.2 });
      beatId = setTimeout(beat, (2.6 - 2.05 * Math.pow(T.a, 1.1)) * 1000);
    };
    beat();
  }, () => clearTimeout(beatId));
  toggles.push(thimbleT);
  out.push(scene('thimble', 'Thimble’s heartbeat', 'The thud from behind you that tells you how restless he is (0 calm, 1 he comes for you).', thimbleT,
    slider('Restlessness', 0.08, 1, 0.01, T.a, (v) => { T.a = v; })));

  // ---- holdout cues at the door (right, in front) and the window (left)
  const door = { x: 2.2, y: 1.1, z: -2 }, win = { x: -2.8, y: 1.45, z: -0.4 };
  let pushes = 0; // the push plays higher as the fight goes on (nine pushes, then it starts again)
  const cue = (label, fn) => el('button', { onclick: fn }, label);
  out.push(scene('holdout', 'Holdout cues', 'June’s door is ahead on your right, the window on your left, as from the holdout seat. Press “you push it back” repeatedly: it climbs in pitch like a fight you’re winning.',
    cue('Door: handle tried', () => raw('door_locked', { pos: door, gain: 0.42, rate: 0.9 })),
    cue('Door: scratch', () => raw('creak_floor', { pos: door, gain: 0.42, rate: 0.9 })),
    cue('Door: forced (fight starts)', () => { raw('door_creak_fast', { pos: door, gain: 0.9, rate: 0.7 }); raw('hush_growl', { pos: { ...door, y: 2.1 }, gain: 0.8 }); }),
    cue('Door: you push it back', () => { pushes = (pushes + 1) % 9; raw('door_push', { pos: door, gain: 0.8, rate: 0.9 + 0.25 * (pushes / 8) }); }),
    cue('Door: he bangs on it', () => { raw('door_bang', { pos: door, gain: 1, rate: 0.92 + Math.random() * 0.12 }); raw('boom', { pos: door, gain: 0.2 }); }),
    cue('Door: thrown open', () => { raw('door_slam', { pos: door, gain: 1, rate: 0.8 }); raw('boom', { pos: door, gain: 0.5 }); raw('hush_growl', { pos: { ...door, y: 2.1 }, gain: 1 }); }),
    cue('Window: faint tap', () => raw('knock', { pos: win, gain: 0.1, rate: 2.9 })),
    cue('Window: first-visit tap', () => raw('knock', { pos: win, gain: 0.5, rate: 2.4 })),
    cue('Window: attack starts', () => { raw('creak_floor', { pos: win, gain: 0.4, rate: 1.9 }); raw('hush_sniff', { pos: win, gain: 0.55, rate: 0.8 }); }),
    cue('Window: he tries the shutters', () => raw('creak_floor', { pos: win, gain: 0.6, rate: 1.6 })),
    cue('Window: knocks on the shutters', () => { raw('shutter_bang', { pos: win, gain: 0.95, rate: 0.92 + Math.random() * 0.12 }); raw('boom', { pos: win, gain: 0.12 }); }),
    cue('Window: gives up (claws, shutters loose)', () => { raw('drag', { pos: win, gain: 0.75, rate: 1.2 }); raw('door_creak_slow', { pos: win, gain: 0.45, rate: 1.35, delay: 0.9 }); }),
    cue('Window: smashed in', () => { raw('window_smash', { pos: win, gain: 1 }); raw('boom', { pos: win, gain: 0.35 }); })));

  // ---- him and the house's doors
  const hd = { x: 0.4, y: 1.1, z: -3 };
  out.push(scene('doors', 'Mr. Hush and doors', 'How a door sounds when he opens it: casually, or while hunting you (faster, with a knock off the stop).',
    cue('He opens a door', () => { raw('door_latch', { pos: hd, gain: 0.7 }); raw('door_creak_slow', { pos: hd, gain: 0.7 }); }),
    cue('He opens it, hunting', () => { raw('door_latch', { pos: hd, gain: 0.7 }); raw('door_creak_fast', { pos: hd, gain: 0.9 }); raw('knock', { pos: hd, gain: 0.55, rate: 0.6, delay: 0.3 }); })));

  // ---- the tapes' voices (TapeVoice.js): each tape's lines at their subtitle times, with the line shown
  let tapeStop = [];
  const playTapeVoices = async (id) => {
    tapeStop.forEach((f) => f()); tapeStop = [];
    const t = TAPES[id], ctx = audio.ctx, now = ctx.currentTime + 0.1;
    const shown = document.querySelector('#tape-line');
    let at = 0;
    for (const [i, [who, line, dur]] of t.lines.entries()) {
      const rec = who ? await loadRecording(ctx, id, i) : null;
      const when = now + at, h = !who ? null : rec ? playRecording(ctx, audio.bus.voice, rec, when, 0.9, who === 'Announcer') : speak(ctx, audio.bus.voice, who, line, dur, when);
      const tid = setTimeout(() => { if (shown) shown.textContent = (who ? who + ': ' : '') + line; }, at * 1000 + 100);
      tapeStop.push(() => { clearTimeout(tid); if (h) h.stop(); });
      at += rec ? Math.max(dur, rec.duration + 0.35) : dur;
    }
  };
  out.push(scene('tapevoices', 'Tape voices', 'The wordless voice under each tape’s subtitles (or the recording, where public/voices has one; see docs/VOICES.md).',
    ...Object.keys(TAPES).map((id) => cue(TAPES[id].title, () => playTapeVoices(id))),
    cue('Stop', () => { tapeStop.forEach((f) => f()); tapeStop = []; }),
    el('p', { id: 'tape-line', class: 'muted' }, '')));
  return out;
}

// ---------------------------------------------------------------- start (audio needs a click)
function start() {
  audio.vol = { ...audio.vol, master: VOLUME_SCALE.master * S.master, music: VOLUME_SCALE.music, sfx: VOLUME_SCALE.sfx, amb: VOLUME_SCALE.amb };
  audio.occlusion = () => (S.wall ? 0.8 : 0);
  audio.init();
  if (!audio.ready) { app.querySelector('.gate p').textContent = 'This browser has no Web Audio.'; return; }
  audio.setListener({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 });
  setInterval(() => audio.updateOcclusion(), 200);
  window.__soundtest = { audio }; // for headless checks
  app.replaceChildren(el('div', { class: 'st' }, header(), bar(), scenes(), soundRows()));
}
app.append(el('div', { class: 'st' }, header(), el('div', { class: 'gate' },
  el('button', { class: 'big', onclick: (e) => { e.target.textContent = 'Building the sounds…'; setTimeout(start, 30); } }, 'Start audio'),
  el('p', { class: 'muted' }, 'Headphones recommended: sounds are placed in 3D around you, as in the game.'))));
