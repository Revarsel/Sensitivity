import * as THREE from 'three';
import { PULSE } from '../render/Pulses.js';
import { Thimble } from '../entities/Thimble.js';

const NODES = {
  LIVING: { x: 4.3, z: 11.0 },
  FOYER: { x: 8.25, z: 11.2 },
  KITCHEN: { x: 13.6, z: 11.0 },
  HALL_W: { x: 2.4, z: 6.0 },
  HALL_M: { x: 8.5, z: 6.0 },
  HALL_E: { x: 13.8, z: 6.0 },
  DOOR: { x: 11.7, z: 6.3, face: Math.PI },   // 1.3 m back: his arm, not his head, goes through the gap
  BACKDOOR: { x: 16.1, z: 12.25 },
  YARD: { x: 18.3, z: 8.0 },
  WINDOW: { x: 18.3, z: 2.4, face: -Math.PI / 2 }, // 1.3 m out from the glass (his reaching arm lines up with the opening)
};
const EDGES = [
  ['LIVING', 'FOYER'], ['LIVING', 'HALL_W'], ['FOYER', 'HALL_M'], ['FOYER', 'KITCHEN'], ['KITCHEN', 'HALL_E'],
  ['KITCHEN', 'BACKDOOR'], ['BACKDOOR', 'YARD'], ['YARD', 'WINDOW'], ['HALL_W', 'HALL_M'], ['HALL_M', 'HALL_E'], ['HALL_E', 'DOOR'],
];
const ADJ = {};
for (const [a, b] of EDGES) { (ADJ[a] ||= []).push(b); (ADJ[b] ||= []).push(a); }
function bfs(goal) {
  const d = { [goal]: 0 }; const q = [goal];
  while (q.length) { const n = q.shift(); for (const m of ADJ[n]) if (d[m] === undefined) { d[m] = d[n] + 1; q.push(m); } }
  return d;
}
const TO_DOOR = bfs('DOOR'), TO_WINDOW = bfs('WINDOW');

const CAMS = [
  { name: 'HALLWAY', pos: [0.75, 2.35, 6.0], look: [10, 0.6, 6.0], node: 'HALL_M', room: { x: 8.5, z: 6.0 } },
  { name: 'LIVING RM', pos: [6.15, 2.4, 13.65], look: [2.6, 0.5, 9.4], node: 'LIVING', room: { x: 3.2, z: 10.8 } },
  { name: 'KITCHEN', pos: [10.4, 2.4, 7.4], look: [15.8, 0.6, 12.4], node: 'KITCHEN', room: { x: 13.6, z: 11.0 } },
];

const HOUR_SEC = 80;
// per hour (3, 4, 5 AM). delay: warning at the door before he goes silent (then attacks or slips
// away). leave: chance he slips away instead of attacking (door, or an untriggered window visit).
// wait: seconds he waits outside the window before acting on his own (a knock that lights him starts it now).
// fight: door push speed (gap/s) and pushes needed. react: seconds to get the shutters shut.
// rise: Thimble's agitation per second.
const PARAMS = [
  { interval: 5.5, aggr: 0.45, delay: 3.7, push: 0.23, need: 7, react: 2.0, rise: 0.0118, leave: 0.45, wait: 6 },
  { interval: 4.3, aggr: 0.6, delay: 3.0, push: 0.265, need: 8, react: 1.7, rise: 0.0152, leave: 0.35, wait: 5 },
  { interval: 3.4, aggr: 0.76, delay: 2.4, push: 0.30, need: 9, react: 1.4, rise: 0.0191, leave: 0.25, wait: 4 },
];
const FIGHT_KEYS = ['forward', 'left', 'back', 'right']; // W A S D by default (rebindable)
const PUSH_BACK = 0.07, WRONG_KEY = 0.05, WINDOW_HOLD = 2.4;
const SONG_COOL = 10;                 // shared wait after the lure lullaby or the music box
const LURE_COST = 15, MUSIC_COST = 6; // monitor battery (%) per lure lullaby / per wind of the music box
const WIN_GLASS = { x: 17.0, y: 1.45, z: 2.5 }; // June's window (east wall)
const BANG_REST = 0.28, BANG_HIT = 0.1; // arm reach hitting the door or the shutters: measured so the claws stop at the surface
const FIRST_WINDOW_REACT = 3; // seconds to get the shutters shut on his first window visit each night
const HUSH_SILENCE = 1.2; // the door: seconds of total silence (no sound, no light) before the fight, or before he slinks off
const QUIET_LEAVE = [3, 5.5]; // slipping away: seconds he stays silent and dark before his humming fades back in
const WINDOW_LUNGE = 0.15; // shutters smashed → he's in your face (the grab's lunge does the rest)
const DASH_TIME = 0.4, GRAB_REACH = 1.15; // a lost door fight: he bursts in and has you in 0.4 s

export class Holdout {
  constructor(game) {
    this.g = game;
    this.active = false;
    this.cams = CAMS.map((c) => {
      const cam = new THREE.PerspectiveCamera(80, 1.45, 0.05, 40);
      cam.position.set(...c.pos);
      cam.lookAt(...c.look);
      return { ...c, cam };
    });
    const seat = game.house.holdoutSeat;
    this.seat = seat;
    this.doorYaw = Math.atan2(-(12.0 - seat.x), -(5.0 - seat.z));
    this.windowYaw = Math.atan2(-(16.9 - seat.x), -(2.5 - seat.z));
    const rk = game.house.rocker.position;
    this.dollYaw = Math.atan2(-(rk.x - seat.x), -(rk.z - seat.z)); // his chair, behind you
    this.thimble = new Thimble(game, game.house.rocker);
    this.thimble.useBlenderModel(); // (swaps in the Blender-built doll once it loads)
    this.echoes = [];
    // a sound of yours that reaches the window lights the glass, and whatever is outside it
    game.on('sound', (o) => this.onSound(o));
  }

  begin() {
    const g = this.g;
    this.active = true;
    this.time = 0;
    this.hour = 0;
    this.battery = 100;
    this.monitorUp = false;
    this.channel = 0;
    this.songCool = 0;
    this.lure = null;
    this.echoes = [];
    this.shutterLatch = false;
    this.shutterJolt = 0;
    this.flatNotified = false;
    this.static = 0;
    this.holding = null;
    this.fight = null;
    this.drawn = 0;
    this.windowSeen = false;
    this.quietT = 0; this.unlatchT = 0; this.slinkSeen = false;
    this.sunrise = false;
    this.doorShake = 0;
    this.dawn = false;
    this.lastHour = -1;
    this.nightlight = 0;

    const pl = g.player;
    g.throwables.dropHeld();
    pl.hidden = null;
    pl.teleport(this.seat.x, this.seat.z, (this.doorYaw + this.windowYaw) / 2 + Math.PI, -0.1);
    pl.mode = 'seated';
    pl.fixedEyeY = this.seat.y;
    const center = this.centerYaw();
    pl.yaw = center;
    // door on the right, window on the left, Thimble's rocker behind you: you can turn all the way round
    pl.lookLimits = { yawCenter: center, pitchMin: -1.1, pitchMax: 0.7 };
    pl.forcedLook = null;
    this.thimble.reset();
    this.thimble.begin(this.seat.x, this.seat.z);

    // Mr Hush is driven by the holdout brain
    const h = g.hush;
    h.reset();
    h.m.pose.sit = 0;
    h.voice.start();
    h.voice.setLevel(0.55);
    h.holdout = this;
    h.setState('holdout');
    this.node = 'LIVING';
    h.teleport(NODES.LIVING.x, NODES.LIVING.z, 0);
    this.mode = 'idle';      // idle | move | linger | atDoor | atWindow | breach | retreat | leaving
    this.timer = 8;
    this.goal = Math.random() < 0.6 ? 'DOOR' : 'WINDOW';

    g.house.doorBack.hushOnly = true;
    g.nav.setDoorBlocked(g.house.doorBack.id, false);
    const dj = g.house.doorJune;
    dj.angle = 0; dj.target = 0; dj._apply(); g.house.field.setDoorClosed(dj.id, true);
    dj.locked = true; // only he can open it now
    dj.hushOnly = true;
    g.nav.setDoorBlocked(dj.id, false);

    g.ui.clock(true, 3, 0);
    g.chapter.setObjective('survive');
  }

  centerYaw() {
    // middle of the arc between the door (left) and the window (right), passing through "south"
    const a = this.doorYaw, b = this.windowYaw;
    const d = Math.atan2(Math.sin(b - a), Math.cos(b - a)); // shortest arc (through the south)
    return a + d / 2;
  }

  end() {
    this.active = false;
    const g = this.g;
    g.ui.clock(false);
    g.ui.monitor(false);
    g.ui.doorFight(false);
    this.fight = null;
    this.thimble.end();
    this.monitorUp = false;
    g.pipeline.fx.uMonitor.value = 0;
    if (this.lure) { this.lure.stop(); this.lure = null; }
    if (this.breathLoop) { this.breathLoop.stop(); this.breathLoop = null; }
    if (this.monStatic) { this.monStatic.stop(0.1); this.monStatic = null; }
  }

  // this hour's numbers, scaled by the difficulty setting
  get params() {
    const p = PARAMS[Math.min(2, this.hour)], d = this.g.diff;
    return { ...p, react: p.react * d.react, push: p.push * d.push, rise: p.rise * d.rise };
  }

  feedCamera() { return this.cams[this.channel].cam; }

  update(dt) {
    if (!this.active) return;
    const g = this.g, input = g.input, pl = g.player;
    if (this.dawn) return this.updateDawn(dt);
    if (g.state !== 'holdout') return;

    this.time += dt;
    if (this.songCool > 0) this.songCool -= dt;
    this.updateEchoes(dt);
    const hour = Math.floor(this.time / HOUR_SEC);
    if (hour !== this.lastHour) {
      this.lastHour = hour;
      this.hour = hour;
      if (hour > 0 && hour < 3) g.clockChime(3 + hour);
    }
    const mins = Math.floor((this.time % HOUR_SEC) / HOUR_SEC * 60);
    // dawn waits for a death already under way
    if (hour >= 3 && !['breach', 'caughtWait', 'thimble'].includes(this.mode)) { this.beginDawn(); return; }
    g.ui.clock(true, 3 + hour, mins);
    g.ui.holdoutStatus(this.battery, this.songCool);

    // ---- Thimble: restless unless sung to; at full agitation he comes for you
    if (this.mode === 'thimble') { this.updateThimbleKill(dt); return; }
    if (this.thimble.update(dt, this.params.rise, !this.monitorUp) && this.mode !== 'breach' && this.mode !== 'caughtWait') { this.thimbleKill(); return; }
    if (this.drawn > 0) this.drawn -= dt;

    // ---- the door fight takes over the controls
    if (this.mode === 'doorFight') { this.updateDoorFight(dt); return; }

    // ---- monitor
    if (input.actHit('monitor')) this.toggleMonitor();
    if (this.monitorUp) {
      for (let i = 0; i < 3; i++) if (input.hit('Digit' + (i + 1))) this.setChannel(i);
      if (input.actHit('left')) this.setChannel((this.channel + 2) % 3);
      if (input.actHit('right')) this.setChannel((this.channel + 1) % 3);
      if (input.actHit('lullaby')) this.playLullaby();
      this.battery = Math.max(0, this.battery - dt * 0.5);
      if (this.battery <= 0 && !this.flatNotified) { this.flatNotified = true; g.audio.play('blip', { bus: 'ui', rate: 0.5 }); }
      // interference when he is close to the camera
      const cam = this.cams[this.channel];
      const dh = Math.hypot(g.hush.x - cam.pos[0], g.hush.z - cam.pos[2]);
      const near = Math.max(0, 1 - dh / 4.2);
      this.static = Math.max(this.static - dt * 2.2, near * 0.75 + (this.battery < 10 ? 0.25 : 0));
      if (this.battery <= 0) this.static = 2.0; // dead: no picture at all, only static
      g.pipeline.fx.uStatic.value = this.static;
      if (this.monStatic) this.monStatic.fade(0.06 + this.static * 0.25, 0.1);
      const hh = 3 + hour;
      g.ui.monitorState({ ch: this.channel, name: cam.name, time: `0${hh}:${String(mins).padStart(2, '0')}`, battery: this.battery, lure: this.lure && this.lure.alive, dead: this.battery <= 0 });
    }

    // ---- music box for Thimble (monitor down); a knock, to light the window
    if (input.actHit('musicbox')) this.singToThimble(); // its own key: works with the monitor up or down
    if (!this.monitorUp && input.actHit('knock')) g.knock();

    // ---- holding the shutters (monitor must be down)
    const dYaw = (a) => Math.abs(Math.atan2(Math.sin(pl.yaw - a), Math.cos(pl.yaw - a)));
    let want = null;
    if (!this.monitorUp && input.mouseDown(0) && dYaw(this.windowYaw) < 0.55) want = 'window';
    if (want !== this.holding) {
      if (want) g.audio.play('creak_floor', { pos: { x: 16.8, y: 1.4, z: 2.5 }, gain: 0.35, rate: 1.4 });
      this.holding = want;
    }
    const sv = g.chapter.shutterV;
    // (latched shut while he knocks on them after you held them; each knock jolts them)
    this.shutterJolt = Math.max(0, this.shutterJolt - dt * 4);
    if (this.unlatchT > 0 && (this.unlatchT -= dt) <= 0) {
      // he let go of them: they come loose and creak open
      this.shutterLatch = false;
      g.audio.play('door_creak_slow', { pos: { x: 16.9, y: 1.4, z: 2.5 }, gain: 0.45, rate: 1.35 });
    }
    const smashed = this.mode === 'breach' || this.mode === 'caughtWait'; // blown open: holding them does nothing now
    const tgt = !smashed && (this.holding === 'window' || this.shutterLatch) ? 1 - this.shutterJolt * 0.12 : 0;
    if (Math.abs(sv - tgt) > 0.001) g.chapter.setShutters(sv + (tgt - sv) * Math.min(1, dt * (tgt ? 9 : 3)));
    // prompt
    if (smashed) g.ui.setPrompt(null);
    else if (!this.monitorUp) {
      if (this.holding === 'window') g.ui.setPrompt('Mouse', 'Holding the shutters');
      else if (dYaw(this.windowYaw) < 0.4) g.ui.setPrompt('Hold mouse', 'Hold the shutters closed', `<kbd>${input.label('knock')}</kbd>Knock to see out`);
      else if (this.thimble.watched) g.ui.setPrompt(input.label('musicbox'), this.thimble.singing ? 'The music box is playing' : this.songCool > 0 ? 'Wait for the music box' : 'Wind Thimble’s music box', 'He will hear it');
      // (not while the opening hint already says it)
      else if (this.time > 11.5) g.ui.setPrompt(input.label('monitor'), 'Raise the baby monitor');
      else g.ui.setPrompt(null);
    } else g.ui.setPrompt(null);

    // door shake visual
    const dj = g.house.doorJune;
    if (this.doorShake > 0) {
      this.doorShake -= dt;
      dj.angle = Math.max(0, Math.sin(this.doorShake * 40) * 0.035 * this.doorShake);
      dj._apply();
    }

    // nightlight: a faint, breathing glow in the corner so the room is never totally black
    this.nightlight -= dt;
    if (this.nightlight <= 0) {
      this.nightlight = 2.4;
      // the plug-in nightlight by the door
      g.sound({ x: 13.4, z: 4.85, y: 0.3, radius: 6.5, strength: 0.42, color: PULSE.WORLD, source: 'world', speed: 4, linger: 1.8 });
    }

  }

  // ---- the window lights up when your sound reaches it (he is never lit by his own noise out there)
  onSound(o) {
    if (!this.active || this.dawn || (o.source !== 'player' && o.source !== 'object') || o.visual === false) return;
    const d = Math.hypot(o.x - WIN_GLASS.x, o.z - WIN_GLASS.z), r = o.radius || 0;
    if (d >= r) return;
    this.echoes.push({ t: d / (o.speed ?? 11), strength: 0.6 + 0.4 * (1 - d / r) });
  }
  updateEchoes(dt) {
    for (let i = this.echoes.length - 1; i >= 0; i--) {
      const e = this.echoes[i];
      e.t -= dt;
      if (e.t > 0) continue;
      this.echoes.splice(i, 1);
      this.g.sound({ x: 17.7, z: 2.5, y: 1.5, radius: 2.1, strength: e.strength, color: PULSE.PLAYER, source: 'world', euclid: true, speed: 8 });
      // lit up out there, he stops waiting: the attack starts now
      if (this.mode === 'atWindow' && this.windowPhase === 'wait') this.windowAttack(true);
    }
  }

  toggleMonitor() {
    const g = this.g;
    this.monitorUp = !this.monitorUp;
    g.audio.play('click_small', { gain: 0.6 });
    g.ui.monitor(this.monitorUp);
    g.pipeline.fx.uMonitor.value = this.monitorUp ? 1 : 0;
    this.static = 0.6;
    if (this.monitorUp) {
      this.holding = null;
      this.monStatic = g.audio.loop('static', { gain: 0.12, bus: 'ui', fadeIn: 0.05, lowpass: 5000 });
    } else if (this.monStatic) { this.monStatic.stop(0.08); this.monStatic = null; }
  }

  setChannel(i) {
    if (i === this.channel) return;
    this.channel = i;
    this.static = 0.9;
    this.g.audio.play('blip', { bus: 'ui', gain: 0.5 });
  }

  playLullaby() {
    const g = this.g;
    if (this.battery < LURE_COST || this.songCool > 0) { g.audio.play('blip', { bus: 'ui', rate: 0.6, gain: 0.6 }); return; }
    this.battery -= LURE_COST;
    this.songCool = SONG_COOL;
    const cam = this.cams[this.channel];
    if (this.lure) this.lure.stop(0.1);
    this.lure = g.audio.musicBox({ pos: { x: cam.room.x, y: 1.0, z: cam.room.z }, bus: 'sfx', gain: 0.55, loops: 1, wobble: 2.5, radio: true, tempo: 70 });
    g.sound({ x: cam.room.x, z: cam.room.z, y: 1, radius: 4, strength: 0.6, color: PULSE.WORLD, source: 'object' });
    // he follows the song unless he is already at a threshold
    if (['idle', 'move', 'linger'].includes(this.mode)) {
      this.lureNode = cam.node;
      this.mode = 'move';
      this.moveTo(cam.node, 1.5);
      this.lureLinger = true;
    }
  }

  // ------------------------------------------------------------ AI
  moveTo(node, speed = 1.25) {
    const g = this.g, h = g.hush, n = NODES[node];
    h.path = g.nav.find(h.x, h.z, n.x, n.z);
    h.pathI = 0;
    this.targetNode = node;
    this.moveSpeed = speed;
    if (!h.path) { this.node = node; h.teleport(n.x, n.z); }
  }

  update_speed() { return this.moveSpeed || 1.25; }

  brain(dt) {
    const g = this.g, h = g.hush, P = h.m.pose;
    const p = this.params;
    P.reachArm = null; // set below while he works at the door or the window
    this.bangPulse = Math.max(0, (this.bangPulse || 0) - dt * 3);
    // slipped away in silence: his humming comes back, further off
    if (h.silent && this.mode !== 'atDoor' && this.mode !== 'atWindow' && (this.quietT -= dt) <= 0) {
      h.silent = false;
      h.voice.setLevel(0.55, 2.5);
      if (!this.slinkSeen) { this.slinkSeen = true; g.subtitle('Ellis', 'He’s gone… I think.', 2.4); }
    }
    switch (this.mode) {
      case 'idle':
        P.listen = Math.max(0, P.listen - dt);
        this.timer -= dt;
        if (this.timer <= 0) {
          // the music box draws him: he comes straight for June's room, quicker
          const drawn = this.drawn > 0;
          this.timer = p.interval * (0.7 + Math.random() * 0.6) * (drawn ? 0.35 : 1);
          if (drawn || Math.random() < p.aggr) {
            const table = this.goal === 'DOOR' ? TO_DOOR : TO_WINDOW;
            const next = ADJ[this.node].reduce((best, m) => (table[m] < table[best] ? m : best), ADJ[this.node][0]);
            if (table[next] < table[this.node]) { this.mode = 'move'; this.moveTo(next, drawn ? 1.7 : 1.25); }
          } else if (Math.random() < 0.5) {
            const opts = ADJ[this.node].filter((m) => m !== 'DOOR' && m !== 'WINDOW');
            const next = opts[Math.floor(Math.random() * opts.length)];
            this.mode = 'move'; this.moveTo(next);
          }
        }
        break;
      case 'move': {
        const done = h.followPath(dt, this.moveSpeed);
        if (done) {
          this.node = this.targetNode;
          if (this.node === 'DOOR') this.arriveDoor();
          else if (this.node === 'WINDOW') this.arriveWindow();
          else if (this.node === 'YARD' && this.goal === 'WINDOW') {
            // something brushes the glass: the only warning before the window (clearer the first time)
            const first = !this.windowSeen;
            g.audio.play('knock', { pos: { x: 17.1, y: 1.4, z: 2.5 }, gain: first ? 0.5 : 0.16, rate: 2.4 });
            if (first) g.subtitle('June?', 'Ellis… I’m at the window.', 2.4, true);
            this.mode = 'idle'; this.timer = 0.6;
          }
          else if (this.lureLinger && this.node === this.lureNode) { this.mode = 'linger'; this.timer = 9 + Math.random() * 3; this.lureLinger = false; }
          else { this.mode = 'idle'; this.timer = 0.6; }
        }
        return this.moveSpeed;
      }
      case 'linger':
        P.listen = Math.min(1, P.listen + dt * 2);
        h.lookTarget = Math.sin(this.timer * 0.8) * 0.6;
        this.timer -= dt;
        if (this.timer <= 0) { this.mode = 'idle'; this.timer = 1.5; }
        break;
      case 'atDoor': {
        // the warning (kept subtle): breathing, a soft scratch, the handle tried. Then total silence,
        // and from that silence he either forces the door or slinks away. They sound the same.
        this.timer -= dt;
        if (this.doorPhase === 'warn') {
          this.cueT -= dt;
          if (this.cueT <= 0) {
            this.cueT = 1.0 + Math.random() * 0.8;
            g.audio.play(Math.random() < 0.5 ? 'door_locked' : 'creak_floor', { pos: { x: 12.0, y: 1.0, z: 5.1 }, gain: 0.42, rate: 0.9 });
            g.sound({ x: 12.0, z: 4.7, y: 1.0, radius: 1.4, strength: 0.5, color: PULSE.HUSH, source: 'hush', euclid: true, speed: 8 });
            this.doorShake = 0.22;
          }
          if (this.timer <= 0) this.goSilent();
        } else if (this.timer <= 0) {
          if (this.willLeave) this.slinkAway('FOYER');
          else this.startDoorFight();
        }
        break;
      }
      case 'doorFight': {
        // he leans on the door; one arm goes through the gap only as far as it is open, the other
        // presses on the wall (the push itself runs in updateDoorFight)
        const th = g.house.doorJune.angle;
        P.reach = 0.6; P.hunch = 1;
        // (measured: below 0.4 rad the paw stays in the open wedge, past it the door's edge is clear)
        P.reachArm = [th < 0.4 ? 0.28 + 0.27 * (th / 0.4) : 0.55 + 0.45 * Math.min(1, (th - 0.4) / 0.12), 0.3];
        return 0;
      }
      case 'banging': {
        // repelled: the door slammed on him. He hits it a few more times (paws on the door, not through it), then goes.
        P.reach = 0.3; P.hunch = 0.6;
        P.reachArm = [BANG_REST + BANG_HIT * this.bangPulse, BANG_REST + BANG_HIT * this.bangPulse];
        this.timer -= dt;
        if (this.timer <= 0) {
          if (this.bangs > 0) {
            this.bangs--;
            this.timer = 0.55 + Math.random() * 0.35;
            this.bangPulse = 1;
            g.audio.play('door_bang', { pos: { x: 12, y: 1.2, z: 5.0 }, gain: 1, rate: 0.92 + Math.random() * 0.12 });
            g.audio.play('boom', { pos: { x: 12, y: 1.2, z: 5.2 }, gain: 0.2 });
            g.sound({ x: 12.0, z: 4.6, y: 1.2, radius: 3.2, strength: 0.9, color: PULSE.HUSH, source: 'hush', euclid: true, speed: 9 });
            this.doorShake = 0.6;
            g.player.shake = Math.max(g.player.shake, 0.45);
            this.thimble.bump(0.03); // the noise doesn't help Thimble
          } else this.retreat(true);
        }
        break;
      }
      case 'atWindow': {
        // wait: he stands out there unseen (a faint tap now and then). A knock that lights him, or his
        // own time running out, starts the attack (or, untriggered, he may slip away instead).
        // react: short; get the shutters shut. push: keep them shut while he tries them.
        this.timer -= dt;
        this.cueT -= dt;
        if (this.windowPhase === 'wait') {
          if (this.cueT <= 0) {
            this.cueT = 1.2 + Math.random() * 1.2;
            g.audio.play('knock', { pos: { x: 17.1, y: 1.6, z: 2.5 }, gain: 0.1, rate: 2.9 });
          }
          if (this.timer <= 0) {
            if (Math.random() < p.leave) this.slinkAway('BACKDOOR');
            else this.windowAttack(false);
          }
          break;
        }
        const pushing = this.windowPhase === 'push';
        if (!pushing && this.holding === 'window') { this.windowPhase = 'push'; this.timer = WINDOW_HOLD; this.cueT = 0; break; }
        if (this.cueT <= 0) {
          if (pushing) {
            // the shutters are shut: he tries them (you feel it; the light is on your side)
            this.cueT = 0.3 + Math.random() * 0.15;
            g.audio.play('creak_floor', { pos: { x: 17.1, y: 1.4, z: 2.5 }, gain: 0.6, rate: 1.6 });
            g.sound({ x: 16.9, z: 2.5, y: 1.45, radius: 1.6, strength: 0.7, color: PULSE.HUSH, source: 'hush', euclid: true, speed: 8 });
            g.player.shake = Math.max(g.player.shake, 0.15);
          } else {
            // a fingernail on the glass, barely there (no light: he stays dark)
            this.cueT = 0.8 + Math.random() * 0.6;
            g.audio.play('knock', { pos: { x: 17.1, y: 1.6, z: 2.5 }, gain: 0.12, rate: 2.9 });
          }
        }
        if (!pushing) {
          if (this.timer <= 0) {
            if (this.holding === 'window') { this.windowPhase = 'push'; this.timer = WINDOW_HOLD; this.cueT = 0; }
            else this.breach(false);
          }
        } else if (this.holding !== 'window') this.breach(false);
        else if (this.timer <= 0) this.repelled(false);
        break;
      }
      case 'knocking': {
        // the shutters held: he knocks on them, trying to get in, then goes
        P.reach = 0.3; P.hunch = 0.6;
        P.reachArm = [BANG_REST + BANG_HIT * this.bangPulse, BANG_REST + BANG_HIT * this.bangPulse];
        this.timer -= dt;
        if (this.timer <= 0) {
          if (this.knocks > 0) {
            this.knocks--;
            this.timer = 0.55 + Math.random() * 0.45;
            this.bangPulse = 1;
            this.shutterJolt = 1;
            g.audio.play('shutter_bang', { pos: { x: 17.1, y: 1.5, z: 2.5 }, gain: 0.95, rate: 0.92 + Math.random() * 0.12 });
            g.audio.play('boom', { pos: { x: 17.1, y: 1.5, z: 2.5 }, gain: 0.12 });
            g.sound({ x: 16.9, z: 2.5, y: 1.5, radius: 2.4, strength: 0.85, color: PULSE.HUSH, source: 'hush', euclid: true, speed: 9 });
            g.player.shake = Math.max(g.player.shake, 0.3);
          } else {
            // he gives up: claws drag down the shutters, then they come loose behind him as he goes
            g.audio.play('drag', { pos: { x: 17.1, y: 1.2, z: 2.5 }, gain: 0.75, rate: 1.2 });
            g.sound({ x: 16.9, z: 2.5, y: 1.0, radius: 1.8, strength: 0.6, color: PULSE.HUSH, source: 'hush', euclid: true, speed: 5 });
            this.unlatchT = 0.9;
            this.retreat(false);
          }
        }
        break;
      }
      case 'breach': {
        // coming in for you
        const pl = g.player;
        if (this.breachKind === 'door') return this.updateDash(dt);
        P.reach = 0.6; P.hunch = 0.2; P.reachArm = [0.3, 0.9]; // window: one arm in through the broken pane
        this.timer -= dt;
        if (this.timer < 0) this.caught();
        return 0;
      }
      case 'slink': {
        // slipping away in silence (h.silent: no steps heard, no light), humming back after quietT
        const done = h.followPath(dt, 1.25);
        if (done) { this.node = this.targetNode; this.mode = 'idle'; this.timer = 1.5; }
        return 1.25;
      }
      case 'retreat': {
        const done = h.followPath(dt, 2.6);
        if (done) { this.node = this.targetNode; this.mode = 'idle'; this.timer = 2.5; h.voice.setLevel(0.55, 1.5); }
        return 2.6;
      }
      case 'leaving': {
        const done = h.followPath(dt, 1.0);
        if (done) { this.mode = 'gone'; h.placeDormant(); h.voice.stop(); h.wakeable = false; }
        return 1.0;
      }
    }
    return 0;
  }

  arriveDoor() {
    const g = this.g, h = g.hush;
    this.mode = 'atDoor';
    this.doorPhase = 'warn';
    this.timer = this.params.delay;
    this.cueT = 0.2;
    h.voice.cut();
    h.heading = Math.PI;
    this.breathLoop = g.audio.loop('wind', { pos: { x: 12.0, y: 1.8, z: 5.4 }, gain: 0.0, rate: 2.2, ref: 0.8, rolloff: 1.5, bus: 'sfx' });
    this.breathLoop?.fade(0.28, 0.5);
    g.audio.play('hush_sniff', { pos: { x: 12, y: 1.9, z: 5.3 }, gain: 0.6 });
    g.hush.m.pose.sniff = 1;
  }
  arriveWindow() {
    const g = this.g, h = g.hush;
    this.mode = 'atWindow';
    this.windowPhase = 'wait';
    this.timer = this.params.wait * (0.7 + Math.random() * 0.6);
    this.cueT = 0.8;
    h.voice.cut();
    h.heading = -Math.PI / 2;
    // he is not lit out there: the only cue is something soft at the glass. Knock (or any sound of
    // yours) to light the window and see him.
    g.audio.play('hush_sniff', { pos: { x: 17.3, y: 1.7, z: 2.5 }, gain: 0.3, rate: 0.85 });
  }

  // the attack at the window starts: lit up by your knock (triggered), or on his own
  windowAttack(triggered) {
    const g = this.g;
    this.windowPhase = 'react';
    // short on purpose, except the first visit of the night (you're still learning the room)
    this.timer = this.windowSeen ? this.params.react : Math.max(FIRST_WINDOW_REACT * g.diff.react, this.params.react);
    this.windowSeen = true;
    this.cueT = 0.4;
    // the glass gives a little under his paw; a breath if you woke him with the knock
    g.audio.play('creak_floor', { pos: { x: 17.0, y: 1.5, z: 2.5 }, gain: 0.4, rate: 1.9 });
    if (triggered) g.audio.play('hush_sniff', { pos: { x: 17.3, y: 1.8, z: 2.5 }, gain: 0.55, rate: 0.8 });
  }

  // the door: the warning stops dead. Whether he attacks or leaves is decided now, and sounds the same.
  goSilent() {
    const g = this.g;
    this.doorPhase = 'silent';
    if (this.breathLoop) { this.breathLoop.stop(0.12); this.breathLoop = null; }
    this.doorShake = 0;
    this.willLeave = Math.random() < this.params.leave;
    this.timer = this.willLeave ? 0.9 + Math.random() * 0.6 : HUSH_SILENCE;
  }

  // he leaves without a sound (no steps, no light); his humming fades back in a few seconds later
  slinkAway(node) {
    const h = this.g.hush;
    this.stopBreath();
    h.silent = true;
    h.voice.cut();
    this.quietT = QUIET_LEAVE[0] + Math.random() * (QUIET_LEAVE[1] - QUIET_LEAVE[0]);
    this.mode = 'slink';
    this.moveTo(node, 1.25);
    this.goal = Math.random() < 0.55 ? 'DOOR' : 'WINDOW';
  }

  // ------------------------------------------------------------ the door fight
  startDoorFight() {
    const g = this.g, h = g.hush, p = this.params;
    if (this.monitorUp) this.toggleMonitor();
    this.holding = null;
    this.mode = 'doorFight';
    // the whole sequence is shown up front, in order, so you can read ahead
    const seq = [];
    for (let i = 0; i < p.need; i++) {
      const opts = FIGHT_KEYS.filter((k) => k !== seq[i - 1]);
      seq.push(opts[Math.floor(Math.random() * opts.length)]);
    }
    this.fight = { o: 0.14, prog: 0, need: p.need, push: p.push, seq, i: 0, key: seq[0], id: this.time, cueT: 0, wrong: 0 };
    g.player.forcedLook = { x: 12.0, y: 1.15, z: 5.0, speed: 7 };
    g.audio.play('door_creak_fast', { pos: { x: 12, y: 1.1, z: 5.0 }, gain: 0.9, rate: 0.7 });
    g.audio.play('hush_growl', { pos: h.headPos, gain: 0.8 });
    g.player.shake = 0.6;
    g.ui.setPrompt(null);
  }

  updateDoorFight(dt) {
    const g = this.g, input = g.input, F = this.fight;
    F.o += F.push * dt;
    for (const act of FIGHT_KEYS) {
      if (!input.actHit(act)) continue;
      if (act === F.key) {
        F.o = Math.max(0, F.o - PUSH_BACK);
        F.i++;
        F.prog = F.i / F.need;
        F.key = F.seq[F.i];
        // a solid shove into the frame, higher each time: you can hear yourself winning
        g.audio.play('door_push', { pos: { x: 12, y: 1.1, z: 5.0 }, gain: 0.8, rate: 0.9 + 0.25 * F.prog + (Math.random() - 0.5) * 0.04 });
        g.player.shake = Math.max(g.player.shake, 0.25);
      } else {
        F.o += WRONG_KEY;
        F.wrong = 0.35;
        g.audio.play('door_locked', { pos: { x: 12, y: 1.1, z: 5.0 }, gain: 0.5, rate: 0.8 });
      }
    }
    F.wrong = Math.max(0, F.wrong - dt);
    // the door: cracked open by his weight, shivering
    const dj = g.house.doorJune;
    dj.angle = Math.min(1, F.o) * 0.62 + Math.sin(this.time * 47) * 0.012;
    dj._apply();
    g.house.field.setDoorClosed(dj.id, F.o < 0.04);
    // through the gap: scraping, breathing, red pulses
    F.cueT -= dt;
    if (F.cueT <= 0) {
      F.cueT = 0.45 + Math.random() * 0.2;
      g.audio.play('creak_floor', { pos: { x: 12, y: 1.0, z: 5.1 }, gain: 0.5, rate: 0.7 + F.o * 0.4 });
      g.sound({ x: 12.0, z: 5.3, y: 1.2, radius: 1.6 + F.o * 2.2, strength: 0.6 + F.o * 0.5, color: PULSE.HUSH, source: 'hush', speed: 8 });
    }
    g.ui.doorFight(true, { id: F.id, keys: F.seq.map((a) => g.input.label(a)), i: F.i, gap: Math.min(1, F.o), wrong: F.wrong > 0 });
    if (F.prog >= 1) this.winDoorFight();
    else if (F.o >= 1) this.loseDoorFight();
  }

  winDoorFight() {
    const g = this.g, dj = g.house.doorJune;
    this.fight = null;
    g.ui.doorFight(false);
    g.player.forcedLook = null;
    dj.angle = 0; dj.target = 0; dj._apply();
    g.house.field.setDoorClosed(dj.id, true);
    this.stopBreath();
    g.audio.play('door_slam', { pos: { x: 12, y: 1.2, z: 5.0 }, gain: 1 });
    g.sound({ x: 12.0, z: 4.6, y: 1.0, radius: 3.8, strength: 1, color: PULSE.HUSH, source: 'hush', euclid: true });
    g.player.shake = 0.8;
    this.doorShake = 0.8;
    g.stats.repelled++;
    this.mode = 'banging';
    this.bangs = 3 + Math.min(2, this.hour);
    this.timer = 0.7;
  }

  loseDoorFight() {
    const g = this.g;
    g.deathCause = 'door_fight';
    this.fight = null;
    g.ui.doorFight(false);
    this.breach(true);
  }

  // ------------------------------------------------------------ Thimble
  singToThimble() {
    const g = this.g;
    if (this.songCool > 0 || this.battery < MUSIC_COST || this.thimble.singing) { g.audio.play('blip', { bus: 'ui', rate: 0.6, gain: 0.6 }); return; }
    if (!this.thimble.sing()) return;
    this.battery -= MUSIC_COST;
    this.songCool = SONG_COOL;
    const p = this.thimble.worldPos;
    g.sound({ x: p.x, z: p.z, y: 1, radius: 3.5, strength: 0.5, color: PULSE.WORLD, source: 'object' });
    // it's his song too: it brings him to June's room
    this.drawn = 16;
    if (['idle', 'linger'].includes(this.mode)) { this.mode = 'idle'; this.timer = 0.4; this.lureLinger = false; }
    if (!['atDoor', 'atWindow', 'doorFight', 'banging', 'breach'].includes(this.mode)) {
      this.goal = Math.random() < 0.5 ? 'DOOR' : 'WINDOW'; // either way into June's room
    }
    if (!this.sungOnce) { this.sungOnce = true; this.g.subtitle('Ellis', 'Shh. Shh. Not too loud…', 2.4); }
  }

  // Thimble has had enough: your head is yanked round to him, he leaps onto your face and claws at it
  thimbleKill() {
    const g = this.g, pl = g.player;
    this.mode = 'thimble';
    this.killT = 0; this.killScare = false;
    if (this.monitorUp) this.toggleMonitor();
    if (this.fight) { this.fight = null; g.ui.doorFight(false); }
    this.holding = null;
    g.ui.setPrompt(null);
    g.hudHide = true;
    this.thimble.startKill();
    const p = this.thimble.worldPos;
    pl.forcedLook = { x: p.x, y: p.y, z: p.z, speed: 30 }; // yanked, not turned
    pl.roll += (Math.random() < 0.5 ? -1 : 1) * 0.22;
    pl.shake = Math.max(pl.shake, 1.0);
    g.audio.play('scare_stab', { gain: 0.6, rate: 0.7 });
    g.audio.play('hush_wet', { pos: p, gain: 0.5, rate: 1.6 });
    // light him as you come round
    g.sound({ x: p.x, z: p.z, y: 0.6, radius: 2.2, strength: 1, color: PULSE.HUSH, source: 'world', euclid: true, speed: 20, hold: 1.5, tail: 0.6 });
  }

  updateThimbleKill(dt) {
    const g = this.g, pl = g.player;
    this.killT += dt;
    const LEAP = [0.16, 0.32];
    this.thimble.updateKill(dt, this.killT, LEAP);
    if (this.killT >= LEAP[0] && pl.forcedLook) pl.forcedLook = null; // he comes to you now
    if (this.killT >= LEAP[1] - 0.04 && !this.killScare) {
      this.killScare = true;
      g.scareFX();
      g.audio.play('drag', { gain: 0.5, rate: 2.2, reverb: 0 }); // porcelain fingers on your skin
    }
    if (this.killT > 1.1) { this.mode = 'dead'; g.die(true, 'thimble'); }
  }

  stopBreath() { if (this.breathLoop) { this.breathLoop.stop(0.3); this.breathLoop = null; } }

  // the shutters held
  repelled(atDoor) {
    const g = this.g;
    this.stopBreath();
    g.audio.play('door_slam', { pos: { x: 16.9, y: 1.4, z: 2.5 }, gain: 0.8, rate: 1.3 });
    g.sound({ x: 17.2, z: 2.5, y: 1.4, radius: 3.0, strength: 1, color: PULSE.HUSH, source: 'hush', euclid: true });
    g.player.shake = 0.7;
    g.stats.repelled++;
    // then he knocks on them a few times (they stay latched; you can let go)
    this.mode = 'knocking';
    this.knocks = 3 + Math.min(2, this.hour);
    this.timer = 0.8;
    this.shutterLatch = true;
  }

  retreat(atDoor) {
    const g = this.g, h = g.hush;
    g.audio.play('hush_growl', { pos: h.headPos, gain: 0.7 });
    h.voice.setLevel(0.55, 1.5);
    // retreat to somewhere far
    const far = atDoor ? (Math.random() < 0.5 ? 'LIVING' : 'KITCHEN') : 'KITCHEN';
    this.mode = 'retreat';
    this.moveTo(far, 2.6);
    this.goal = Math.random() < 0.55 ? 'DOOR' : 'WINDOW';
  }

  breach(atDoor) {
    const g = this.g, h = g.hush;
    this.stopBreath();
    this.breachKind = atDoor ? 'door' : 'window';
    if (!atDoor) g.deathCause = 'window';
    if (atDoor) {
      const d = g.house.doorJune;
      d.setTarget(true, 14); // thrown open
      g.audio.play('door_slam', { pos: { x: 12, y: 1.2, z: 5.0 }, gain: 1, rate: 0.8 });
      g.audio.play('boom', { pos: { x: 12, y: 1.2, z: 5.0 }, gain: 0.5 });
      g.sound({ x: 12.0, z: 4.4, y: 1.0, radius: 7, strength: 1.1, color: PULSE.HUSH, source: 'hush' });
      g.player.shake = Math.max(g.player.shake, 1.0);
      g.hudHide = true; // nothing between you and him (the scare's own hide takes over)
      // a sprint at you along the nav path, timed so he reaches you DASH_TIME after the door gives
      const pl = g.player.pos;
      h.path = g.nav.find(h.x, h.z, pl.x, pl.z) || [[pl.x, pl.z]]; h.pathI = 0;
      let len = 0, px = h.x, pz = h.z;
      for (const [x, z] of h.path) { len += Math.hypot(x - px, z - pz); px = x; pz = z; }
      this.dash = { t: 0, speed: Math.max(4, (len - GRAB_REACH) / DASH_TIME) };
    } else {
      // he smashes the shutters open and the glass in, and is on you a moment later (a hard cut, no run-up)
      if (this.monitorUp) this.toggleMonitor();
      this.holding = null;
      g.ui.setPrompt(null);
      g.chapter.setShutters(0); // blown back against the wall
      g.audio.play('window_smash', { pos: { x: 17, y: 1.4, z: 2.5 }, gain: 1 });
      g.audio.play('boom', { pos: { x: 17, y: 1.4, z: 2.5 }, gain: 0.35 });
      g.sound({ x: 16.6, z: 2.5, y: 1.4, radius: 7, strength: 1.1, color: PULSE.HUSH, source: 'hush', euclid: true });
      g.player.forcedLook = { x: WIN_GLASS.x, y: WIN_GLASS.y, z: WIN_GLASS.z, speed: 40 }; // snap to the window
      g.player.shake = Math.max(g.player.shake, 1.2);
      g.hudHide = true;
      this.timer = WINDOW_LUNGE;
    }
    g.audio.play('hush_growl', { pos: h.headPos, gain: 1 });
    this.mode = 'breach';
  }

  // The door gave way: he charges, hunched with both arms out and the jaw hanging open, footfalls
  // shaking the room, the view locked on his face, and grabs you DASH_TIME after the door burst.
  // Moved along the path by hand at a fixed speed (followPath slows for turns and doorways).
  updateDash(dt) {
    const g = this.g, h = g.hush, P = h.m.pose, pl = g.player, D = this.dash;
    D.t += dt;
    let step = D.speed * dt, moved = 0;
    while (step > 1e-6 && h.pathI < h.path.length) {
      const [tx, tz] = h.path[h.pathI];
      const dx = tx - h.x, dz = tz - h.z, dd = Math.hypot(dx, dz);
      if (dd <= step) { h.x = tx; h.z = tz; h.pathI++; step -= dd; moved += dd; }
      else { h.x += (dx / dd) * step; h.z += (dz / dd) * step; moved += step; step = 0; }
    }
    const [ax, az] = h.pathI < h.path.length ? h.path[h.pathI] : [pl.pos.x, pl.pos.z];
    h.turnToward(ax, az, dt, 20);
    const before = Math.floor(h.phase / Math.PI);
    h.advanceSteps(moved, D.speed);
    if (Math.floor(h.phase / Math.PI) !== before) {
      g.audio.play('hush_step', { pos: { x: h.x, y: 0.2, z: h.z }, gain: 1, rate: 0.8, jitter: 0.1 });
      pl.shake = Math.max(pl.shake, 0.8);
    }
    P.speed = 3.4; P.hunch = 1; P.reach = 1; P.reachArm = null; P.jaw = 0.8;
    const hp = h.headPos;
    pl.forcedLook = { x: hp.x, y: hp.y - 0.3, z: hp.z, speed: 18 };
    const d = Math.hypot(pl.pos.x - h.x, pl.pos.z - h.z);
    if (d < GRAB_REACH + 0.05 || D.t >= DASH_TIME) this.caught();
    return 3.4;
  }

  // in the holdout there is no second chance: if he gets in, you die
  caught() {
    this.mode = 'caughtWait';
    this.g.holdoutCaught();
  }

  // ------------------------------------------------------------ dawn
  beginDawn() {
    const g = this.g, h = g.hush;
    this.dawn = true;
    this.dawnT = 0;
    this.holding = null;
    this.shutterLatch = false; this.echoes = [];
    if (this.fight) { this.fight = null; g.ui.doorFight(false); g.player.forcedLook = null; }
    const dj0 = g.house.doorJune;
    dj0.angle = 0; dj0.target = 0; dj0._apply();
    this.thimble.end();
    if (this.monitorUp) this.toggleMonitor();
    g.ui.setPrompt(null);
    g.ui.clock(true, 6, 0);
    this.stopBreath();
    g.clockChime(6);
    // he leaves; daylight makes him slow and quiet
    this.mode = 'leaving';
    h.silent = false; this.unlatchT = 0;
    const c = g.house.hushChair;
    h.path = g.nav.find(h.x, h.z, c.x, c.z); h.pathI = 0;
    h.voice.setLevel(0.25, 3);
    const d = g.house.doorJune;
    d.locked = false; d.hushOnly = false;
    g.stats.survived = true;
  }

  updateDawn(dt) {
    const g = this.g;
    this.dawnT += dt;
    this.thimble.update(dt, 0); // he settles with the light
    // a real sunrise: cold grey-blue warming to soft daylight, finished before you stand up (8 s),
    // because this update stops then. Plus a slow wash of light from June's window.
    const u = Math.min(1, this.dawnT / 7), k = u * u * (3 - 2 * u);
    const a = g.shared.uAmbient.value;
    a.set(0.55 + 0.43 * k, 0.62 + 0.24 * k, 0.82 - 0.1 * k, 0.72 * k);
    if (this.dawnT > 1.2 && !this.sunrise) {
      this.sunrise = true;
      g.sound({ x: 17.4, z: 2.5, y: 1.5, radius: 10, strength: 0.38, color: PULSE.WORLD, source: 'world', speed: 2.5, hold: 30, tail: 6, euclid: true });
    }
    if (this.dawnT > 1 && !this.birds) { this.birds = true; g.birdsong(); }
    if (this.dawnT > 4 && !this.dawnMsg) {
      this.dawnMsg = true;
      g.ui.clock(false);
      g.subtitle('Ellis', 'Morning. It’s actually morning.', 3.2);
    }
    if (this.dawnT > 8 && !this.standUp) {
      this.standUp = true;
      const pl = g.player;
      pl.mode = 'walk'; pl.lookLimits = null; pl.fixedEyeY = null;
      g.chapter.flags.dawn = true;
      g.chapter.monitorInter.enabled = () => !g.chapter.flags.tapeFound;
      g.chapter.setObjective('tape');
      g.state = 'play';
      this.active = false;
      g.ui.clock(false);
    }
  }
}
