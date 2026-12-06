// The sandbox (index.html?sandbox, or sandbox.html): the real game with a tuning panel. Press ` (backquote)
// to open or close it. In the sandbox you can't die (a near-death shows what would have killed you and
// sends him away), scenes can be started from anywhere, and every number in Tuning.js can be changed
// while you play. Changes are saved in this browser only (localStorage) and never touch the normal game;
// "Copy changes" gives them as text to make them the game's defaults. Your game save is left alone.
import '../styles/sandbox.css';
import { PARAMS, TUNE } from '../core/Tuning.js';
import { DIFFICULTY } from '../core/Settings.js';
import { MOVE, SURF_MUL } from '../entities/Player.js';
import { SPEED, WAYPOINTS } from '../entities/MrHush.js';
import { CHECKPOINTS } from '../game/Lore.js';

const STORE = 'sensitivity.tuning.v1';
const TABLES = { MOVE, SURF_MUL, SPEED };
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
};
const fmt = (v, step) => (typeof v === 'number' ? (+v.toFixed(Math.max(0, -Math.floor(Math.log10(step || 0.01))))).toString() : String(v));

export class Sandbox {
  constructor(g) {
    this.g = g;
    this.open = false;
    this.god = true;       // can't die
    this.runOpen = false;  // keep the game running while the panel is open
    this.lights = false;   // the house lit (a view tool, not a tuning)
    this.frozen = false;   // Mr. Hush stands still
    g.persist = () => {};  // the sandbox never touches your save
    // Mr. Hush can be frozen
    const upd = g.hush.update.bind(g.hush);
    g.hush.update = (dt) => { if (!this.frozen) upd(dt); };
    this.defaults = {};
    for (const p of PARAMS) this.defaults[this.saveKey(p)] = this.get(p);
    this.diffDefaults = JSON.parse(JSON.stringify(DIFFICULTY));
    this.load();
    this.build();
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Backquote') { e.preventDefault(); this.toggle(); }
      else if (e.code === 'Escape' && this.open) this.toggle(false);
    }, true);
    g.canvas.addEventListener('click', () => { if (this.open) this.toggle(false); });
  }

  // ---------------------------------------------------------------- values
  diffName() { return this.g.settings.difficulty || 'normal'; }
  saveKey(p) { return p.kind === 'diff' ? `${p.key}@${this.diffName()}` : p.key; }
  get(p) {
    const g = this.g;
    switch (p.kind) {
      case 'obj': { let o = TABLES[p.target[0]]; for (const k of p.target.slice(1, -1)) o = o[k]; return o[p.target.at(-1)]; }
      case 'diff': return DIFFICULTY[this.diffName()][p.target];
      case 'glow': return g.shared[p.target[0]].value[p.target[1]];
      case 'bloom': return g.pipeline.bloom[p.target];
      default: return TUNE[p.key];
    }
  }
  set(p, v) {
    const g = this.g;
    switch (p.kind) {
      case 'obj': { let o = TABLES[p.target[0]]; for (const k of p.target.slice(1, -1)) o = o[k]; o[p.target.at(-1)] = v; break; }
      case 'diff': DIFFICULTY[this.diffName()][p.target] = v; break;
      case 'glow': g.shared[p.target[0]].value[p.target[1]] = v; break;
      case 'bloom': g.pipeline.bloom[p.target] = v; break;
      default: TUNE[p.key] = v;
    }
  }
  defaultOf(p) {
    return p.kind === 'diff' ? this.diffDefaults[this.diffName()][p.target] : this.defaults[p.key];
  }
  load() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch (e) { saved = {}; }
    this.saved = saved;
    for (const p of PARAMS) {
      if (p.kind === 'diff') {
        for (const d of Object.keys(DIFFICULTY)) {
          const v = saved[`${p.key}@${d}`];
          if (v !== undefined) DIFFICULTY[d][p.target] = v;
        }
      } else if (saved[p.key] !== undefined) this.set(p, saved[p.key]);
    }
  }
  store(p, v) {
    const k = this.saveKey(p);
    if (v === this.defaultOf(p)) delete this.saved[k]; else this.saved[k] = v;
    try { localStorage.setItem(STORE, JSON.stringify(this.saved)); } catch (e) { /* private mode */ }
  }
  change(p, v) { this.set(p, v); this.store(p, v); this.refreshRow(p); this.refreshCount(); }
  changed() {
    const out = {};
    for (const p of PARAMS) {
      const v = this.get(p), d = this.defaultOf(p);
      if (v !== d) out[this.saveKey(p)] = { label: `${p.group}: ${p.label}`, default: d, value: v };
    }
    return out;
  }

  // ---------------------------------------------------------------- panel
  toggle(on = !this.open) {
    const g = this.g;
    this.open = on;
    this.root.classList.toggle('on', on);
    if (on) g.input.exitLock();
    else if ((g.state === 'play' || g.state === 'holdout') && !g.paused && !g.docOpen) g.input.requestLock();
    this.renderDiffNote();
  }
  holds() { return this.open && !this.runOpen; }

  build() {
    const g = this.g;
    this.toastEl = el('div', { class: 'sbx-toast' });
    this.badge = el('div', { class: 'sbx-badge' }, 'Sandbox · ` tuning panel');
    this.read = el('pre', { class: 'sbx-read' });
    const btn = (label, fn, title = '') => el('button', { onclick: (e) => { e.preventDefault(); fn(); }, title }, label);
    const check = (label, get, setv) => {
      const i = el('input', { type: 'checkbox' });
      i.checked = get();
      i.addEventListener('change', () => setv(i.checked));
      return el('label', { class: 'sbx-check' }, i, label);
    };
    // the first click boots the game, which finishes a moment later on the menu: wait for that first
    const booted = () => new Promise((res) => {
      if (g.state === 'boot') g.bootClick();
      const wait = () => (g.state === 'boot' || g.state === 'loading' ? setTimeout(wait, 30) : res());
      wait();
    });
    const play = async (cp) => { await booted(); g.beginPlay(cp); this.toggle(false); };
    const holdoutAt = async (hour, min = 0) => {
      await play('holdout');
      g.holdout.time = (hour + min / 60) * TUNE.hourSec;
    };
    const h = () => g.hush, pl = () => g.player;
    const farWaypoint = () => {
      const p = pl().pos;
      return WAYPOINTS.reduce((a, w) => (Math.hypot(w.x - p.x, w.z - p.z) > Math.hypot(a.x - p.x, a.z - p.z) ? w : a));
    };
    const rooms = g.house.rooms;

    const scenes = el('div', { class: 'sbx-sec' },
      el('h3', {}, 'Scenes'),
      el('div', { class: 'sbx-btns' },
        btn('From the very start', async () => { await booted(); g.menuAction('new'); this.toggle(false); }, 'the prologue, then the foyer'),
        ...Object.entries(CHECKPOINTS).map(([cp, name]) => btn(name, () => play(cp), 'checkpoint: ' + cp))),
      el('div', { class: 'sbx-btns' },
        btn('Holdout 4:00', () => holdoutAt(1)), btn('Holdout 5:00', () => holdoutAt(2)), btn('Holdout 5:50', () => holdoutAt(2, 50))),
      el('div', { class: 'sbx-btns' },
        btn('Give June’s key', () => { if (!g.chapter.inv.has('key')) g.chapter.takeKey(); }),
        btn('Give the batteries', () => { if (!g.chapter.inv.has('batteries')) g.chapter.takeBatteries(); })),
      el('h3', {}, 'Mr. Hush'),
      el('div', { class: 'sbx-btns' },
        btn('Hunt me', () => { const p = pl().pos; h().huntCause = 'step'; h().goTo(p.x, p.z, 'hunt'); }),
        btn('Investigate me', () => { const p = pl().pos; h().goTo(p.x, p.z, 'investigate'); }),
        btn('Grab me now', () => {
          const p = pl().pos, a = pl().yaw;
          if (pl().hidden) g.leaveHide?.();
          h().teleport(p.x - Math.sin(a) * 1.4, p.z - Math.cos(a) * 1.4, a + Math.PI);
          h().grabCause = 'touch'; h().startGrab(false);
          this.toggle(false);
        }, 'he appears in front of you and grabs you (uses Grab and escape: Escape)'),
        btn('Check my hiding spot', () => {
          const s = pl().hidden; if (!s) { this.toast('You are not hiding.'); return; }
          h().huntedRecently = this.asChase; h().checking = s; h().goTo(s.hushAt.x, s.hushAt.z, 'check');
          this.toggle(false);
        }),
        btn('Send him away', () => { const w = farWaypoint(); h().teleport(w.x, w.z); h().setState('wander'); h().giveUp(); }),
        btn('Asleep in his chair', () => { h().reset(); h().wakeable = true; h().sleepNoise = 0; })),
      el('div', { class: 'sbx-btns' },
        check('As if chasing (spot checks)', () => !!this.asChase, (v) => { this.asChase = v; }),
        check('Freeze him', () => this.frozen, (v) => { this.frozen = v; })),
      el('h3', {}, 'Thimble (holdout)'),
      el('div', { class: 'sbx-btns' },
        btn('Calm (0)', () => { g.holdout.thimble.a = 0; }), btn('Restless (0.5)', () => { g.holdout.thimble.a = 0.5; }),
        btn('About to strike (0.95)', () => { g.holdout.thimble.a = 0.95; })),
      el('h3', {}, 'Go to'),
      el('div', { class: 'sbx-btns' }, rooms.map((r) => btn(r.name, () => {
        if (pl().mode !== 'walk') return;
        const free = g.nav.nearestFree((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, 8);
        const [x, z] = free ? g.nav.center(free[0], free[1]) : [(r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2];
        pl().teleport(x, z, pl().yaw, 0);
      }))),
      el('h3', {}, 'Sandbox'),
      el('div', { class: 'sbx-btns' },
        check('Can’t die', () => this.god, (v) => { this.god = v; }),
        check('House lit', () => this.lights, (v) => { this.lights = v; if (!v) g.shared.uAmbient.value.w = 0; }),
        check('Keep running while this is open', () => this.runOpen, (v) => { this.runOpen = v; })),
      el('h3', {}, 'Now'), this.read);

    this.groups = el('div', { class: 'sbx-sec' });
    this.rows = {};
    let cur = null, box = null;
    for (const p of PARAMS) {
      if (p.group !== cur) {
        cur = p.group;
        box = el('details', { class: 'sbx-group' }, el('summary', {}, p.group));
        this.groups.append(box);
      }
      box.append(this.row(p));
    }
    this.count = el('span', { class: 'sbx-count' });
    this.diffNote = el('p', { class: 'sbx-note' });
    this.out = el('textarea', { class: 'sbx-out', rows: 6, readonly: 'readonly', placeholder: 'Changed values appear here when you copy them.' });
    const foot = el('div', { class: 'sbx-sec' },
      el('div', { class: 'sbx-btns' },
        btn('Copy changes', () => this.copy()),
        btn('Reset all', () => { if (confirm('Put every value back to the game’s default?')) this.resetAll(); })),
      this.out);

    this.root = el('aside', { class: 'sbx' },
      el('header', {}, el('h2', {}, 'Sandbox'), el('span', {}, '` or Esc to close')),
      scenes,
      el('div', { class: 'sbx-sec' }, el('h3', {}, 'Tuning ', this.count), this.diffNote,
        el('p', { class: 'sbx-note' }, 'Changes apply at once and are kept in this browser. Click a value’s name to reset it.')),
      this.groups, foot);
    document.body.append(this.root, this.toastEl, this.badge);
    this.refreshCount();
    this.renderDiffNote();
  }

  row(p) {
    const name = el('span', { class: 'sbx-name', title: (p.help ? p.help + '. ' : '') + 'Click to reset.' }, p.label);
    let ctl, num = null;
    if (p.kind === 'choice') {
      ctl = el('span', { class: 'sbx-choice' }, p.options.map((o) => el('button', { 'data-v': o, onclick: (e) => { e.preventDefault(); this.change(p, o); } }, o)));
    } else {
      ctl = el('input', { type: 'range', min: p.min, max: p.max, step: p.step });
      num = el('input', { type: 'number', min: p.min, max: p.max, step: p.step });
      ctl.addEventListener('input', () => this.change(p, +ctl.value));
      num.addEventListener('change', () => { const v = +num.value; if (Number.isFinite(v)) this.change(p, v); });
    }
    name.addEventListener('click', () => this.change(p, this.defaultOf(p)));
    const r = el('div', { class: 'sbx-row' }, name, ctl, num, p.help ? el('small', {}, p.help) : null);
    this.rows[p.key] = { r, ctl, num, p };
    this.refreshRow(p);
    return r;
  }
  refreshRow(p) {
    const R = this.rows[p.key];
    if (!R) return;
    const v = this.get(p), d = this.defaultOf(p);
    R.r.classList.toggle('changed', v !== d);
    if (p.kind === 'choice') R.ctl.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.v === v));
    else { R.ctl.value = v; R.num.value = fmt(v, p.step); R.r.querySelector('.sbx-name').dataset.def = fmt(d, p.step); }
  }
  refreshCount() {
    const n = Object.keys(this.changed()).length;
    this.count.textContent = n ? `(${n} changed)` : '';
    this.badge.textContent = `Sandbox · ${n ? n + ' changed · ' : ''}\` tuning panel`;
  }
  renderDiffNote() {
    if (!this.diffNote) return;
    const d = this.diffName();
    this.diffNote.textContent = `Values marked “this difficulty” are for ${d[0].toUpperCase() + d.slice(1)} (Settings → Difficulty).`;
    for (const p of PARAMS) if (p.kind === 'diff') this.refreshRow(p);
  }
  resetAll() {
    for (const p of PARAMS) if (p.kind !== 'diff') this.set(p, this.defaults[p.key]);
    for (const [d, o] of Object.entries(this.diffDefaults)) Object.assign(DIFFICULTY[d], o);
    this.saved = {};
    try { localStorage.removeItem(STORE); } catch (e) { /* ignore */ }
    for (const p of PARAMS) this.refreshRow(p);
    this.refreshCount();
  }
  copy() {
    const ch = this.changed();
    const lines = Object.entries(ch).map(([k, c]) => `  ${JSON.stringify(k)}: ${JSON.stringify(c.value)}, // ${c.label} (default ${c.default})`);
    const text = lines.length
      ? `// Sensitivity tuning: values changed in the sandbox (src/core/Tuning.js keys)\n{\n${lines.join('\n')}\n}\n`
      : '// Nothing changed: every value is the game’s default.\n';
    this.out.value = text;
    this.out.select();
    try { navigator.clipboard.writeText(text); this.toast('Copied.'); } catch (e) { /* the box has it */ }
  }

  toast(msg) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('on');
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => this.toastEl.classList.remove('on'), 4500);
  }

  // ---------------------------------------------------------------- game hooks
  // Game.die: instead of dying, say what would have killed you and carry on
  survive(holdout, reason) {
    const g = this.g, pl = g.player, h = g.hush;
    const cause = g.causeText(reason === 'thimble' ? 'thimble' : g.deathCause);
    g.deathCause = null;
    g.struggle = null; g.ui.struggle(false);
    g.scare = null; g.scareFx = null; g.hudHide = false;
    g.camera.fov = g.settings.fov; g.camera.updateProjectionMatrix();
    pl.forcedLook = null; pl.roll = 0; pl.shake = 0;
    g.ui.hud(true);
    if (holdout && g.holdout.active) {
      // the holdout starts again at the same time, battery and all
      const H = g.holdout, t = H.time, b = H.battery;
      H.begin();
      H.time = t; H.battery = b;
      g.state = 'holdout';
    } else {
      pl.mode = 'walk';
      const p = pl.pos;
      const w = WAYPOINTS.reduce((a, x) => (Math.hypot(x.x - p.x, x.z - p.z) > Math.hypot(a.x - p.x, a.z - p.z) ? x : a));
      h.m.pose.grab = 0; h.m.pose.jaw = 0; h.m.pose.stagger = 0;
      h.teleport(w.x, w.z);
      h.setState('wander');
      h.giveUp();
    }
    this.toast('You would have died. ' + (cause || reason || ''));
  }

  tick() {
    const g = this.g;
    if (this.lights) g.shared.uAmbient.value.set(0.8, 0.85, 0.9, 0.55);
    if ((this.readT = (this.readT || 0) - 1) > 0) return;
    this.readT = 8; // every 8 frames
    const h = g.hush, pl = g.player, H = g.holdout;
    const d = Math.hypot(h.x - pl.pos.x, h.z - pl.pos.z);
    const lines = [
      `Mr. Hush   ${h.state}${this.frozen ? ' (frozen)' : ''}   ${d.toFixed(1)} m away`,
      `  menace ${h.menace.toFixed(2)}   awareness ${(h.awareness || 0).toFixed(2)}   smell ${(h.smellT || 0).toFixed(1)} s`,
    ];
    if (h.state === 'dormant') { const [, tot] = h.wakeLimits(); lines.push(`  asleep: noise ${(h.sleepNoise || 0).toFixed(2)} of ${tot.toFixed(2)} to wake`); }
    if (h.lastHeard) lines.push(`  last heard: ${h.lastHeard.kind || 'a sound'} at ${(h.lastHeard.intensity).toFixed(2)}, ${(g.time - h.lastHeard.t).toFixed(1)} s ago`);
    lines.push(`You        ${pl.mode}${pl.hidden ? ' in ' + pl.hidden.name : ''}   noise ${(g.noiseLevel || 0).toFixed(2)}   breath ${(pl.breath ?? 1).toFixed(2)}`);
    lines.push(`  re-catch window: ${Math.max(0, g.diff.recatch - (g.time - g.lastEscape)).toFixed(0)} s left`);
    if (H.active) lines.push(`Holdout    ${3 + Math.floor(H.time / TUNE.hourSec)}:${String(Math.floor((H.time % TUNE.hourSec) / TUNE.hourSec * 60)).padStart(2, '0')}   ${H.mode}   battery ${Math.ceil(H.battery)}%   Thimble ${(H.thimble.a || 0).toFixed(2)}`);
    this.read.textContent = lines.join('\n');
  }
}
