import * as THREE from 'three';
import { buildGroup } from '../world/Builder.js';
import { revealMaterial, PAT } from '../render/RevealMaterial.js';

// Thimble: Cradle & Co.'s porcelain "rocking companion", sitting in June's rocking chair in front of
// her north window. In the holdout his chair is behind you and he grows restless when nobody sings to
// him (agitation 0..1). As he does, he climbs down and creeps across the floor toward your seat, but
// only while you are not looking at him: watched, he freezes mid-move and his agitation stops rising.
// The more restless he is, the closer he gets and the more of him the moonlight shows. A heartbeat thud
// from behind you, with a red throb on the screen (game.pipeline uAgit), tells you how restless he is
// without turning round: nothing at first, then stronger, faster pulses. The music box calms him: a
// moment later there is a black blink and he is back in his chair. At 1 he comes for you. The music
// box is Mr. Hush's song too, and it brings him to June's door or window (handled by Holdout).

const SONG_SECONDS = 6.5;      // how long one wind of the music box plays
const RESET_AFTER = [1.2, 1.8]; // music box → a black blink → he is back in his chair (seconds)
const SEAT = { y: 0.47, z: -0.04 }; // rocker local space (seat top)
// floor path from in front of his chair to just behind your seat (world x, z). It wanders a little.
const PATH = [[13.82, 1.42], [13.25, 1.82], [13.5, 2.2], [14.02, 2.36]];
const CLIMB = 0.55;            // the climb down counts as this many metres of progress
const A0 = 0.22;               // agitation at which he starts to leave the chair
const BURST_SPEED = 0.42;      // m/s when he moves
const BURST_GAP = 0.1;         // he sets off once he is this far behind where his agitation puts him
const WATCH_COS = Math.cos(0.42); // within ~24° of the centre of your view = watched
const MOON = 0x8ea2cf;
const GROW = 0.45;             // he swells up to 1 + GROW
const HEAD_H = 0.34;           // doll origin to the middle of his face, clinging (unscaled)

const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

export class Thimble {
  constructor(game, rocker) {
    this.g = game;
    this.rocker = rocker;
    this.restYaw = rocker.rotation.y; // facing the corner, as Diane left him
    this.a = 0;              // agitation
    this.active = false;
    this.songT = 0;
    this.beatT = 0;
    this.pulse = 0;
    this.watched = false;

    // his own materials: they glow faintly with moonlight (more the closer he gets) and in the kill
    const mk = (color, pattern = PAT.PLAIN, scale = 0.4) => revealMaterial({ color, pattern, scale, emissiveColor: MOON, emissive: 0 });
    const mat = {
      porcelain: mk(0xc9c9c4, PAT.PLAIN, 0.3), romper: mk(0x4a6a9a, PAT.PLAIN, 0.5), collar: mk(0xbab3a6, PAT.FABRIC, 1),
      hair: mk(0x3a2a20), shoe: mk(0x151417), mouth: mk(0x8a1c18), brow: mk(0x111014),
    };
    this.mats = Object.values(mat);
    this.eyeMat = revealMaterial({ color: 0x111014, pattern: PAT.PLAIN, emissiveColor: 0xff2414, emissive: 0 });

    // ---- a jointed doll. Every limb is built hanging straight down from its pivot.
    const part = (fn) => buildGroup(fn);
    this.doll = new THREE.Group();
    const torso = part((b) => {
      b.cyl(mat.romper, 0, 0.12, 0, 0.085, 0.105, 0.22, 12); // sailor romper
      b.cyl(mat.collar, 0, 0.225, 0, 0.1, 0.1, 0.025, 12);   // collar
    });
    this.doll.add(torso);
    const neck = new THREE.Group(); neck.position.set(0, 0.24, 0); torso.add(neck);
    const head = part((b) => {
      b.sphere(mat.porcelain, 0, 0.09, 0, 0.09, 1, 1.05, 0.95, 16);
      b.sphere(mat.hair, 0, 0.12, -0.012, 0.088, 1.02, 0.75, 0.96, 14);
      b.box(mat.brow, -0.06, 0.095, 0.083, 0.035, 0.098, 0.087);   // the crack across the face
      b.box(mat.mouth, -0.018, 0.05, 0.085, 0.018, 0.054, 0.088);
    });
    neck.add(head);
    const eyeGeo = new THREE.SphereGeometry(0.016, 10, 8);
    for (const s of [-1, 1]) { const e = new THREE.Mesh(eyeGeo, this.eyeMat); e.position.set(s * 0.032, 0.1, 0.078); head.add(e); }
    this.arms = []; this.legs = [];
    for (const s of [-1, 1]) {
      // arms: too long, with long fingers
      const sh = new THREE.Group(); sh.position.set(s * 0.1, 0.2, -0.01); torso.add(sh);
      sh.add(part((b) => b.tube(mat.porcelain, [[0, 0, 0], [s * 0.012, -0.075, 0.008], [s * 0.018, -0.15, 0.012]], 0.022, 8, 6)));
      const el = new THREE.Group(); el.position.set(s * 0.018, -0.15, 0.012); sh.add(el);
      el.add(part((b) => {
        b.tube(mat.porcelain, [[0, 0, 0], [0, -0.07, 0.006], [0, -0.14, 0.012]], 0.019, 8, 6);
        b.sphere(mat.porcelain, 0, -0.165, 0.014, 0.03, 0.8, 1.3, 0.6, 8);
        for (let f = -1; f <= 1; f++) b.tube(mat.porcelain, [[f * 0.012, -0.18, 0.014], [f * 0.016, -0.215, 0.02], [f * 0.017, -0.245, 0.03]], 0.0055, 4, 4);
      }));
      this.arms.push({ sh, el, s });
      // legs: too thin
      const hp = new THREE.Group(); hp.position.set(s * 0.045, 0.03, 0); this.doll.add(hp);
      hp.add(part((b) => b.tube(mat.romper, [[0, 0, 0], [0, -0.075, 0], [0, -0.15, 0]], 0.03, 8, 6)));
      const kn = new THREE.Group(); kn.position.set(0, -0.15, 0); hp.add(kn);
      kn.add(part((b) => {
        b.tube(mat.romper, [[0, 0, 0], [0, -0.085, 0], [0, -0.17, 0]], 0.027, 8, 6);
        b.sphere(mat.shoe, 0, -0.185, 0.015, 0.035, 1, 0.8, 1.4, 8);
      }));
      this.legs.push({ hp, kn, s });
    }
    this.torso = torso; this.neck = neck; this.head = head;

    this.reset();
  }

  get worldPos() {
    const p = this.head.getWorldPosition(new THREE.Vector3());
    return { x: p.x, y: p.y, z: p.z };
  }
  get singing() { return this.songT > 0; }

  // ---------------------------------------------------------------- lifecycle
  // at 3:00 AM his chair has turned to face you (the holdout seat)
  begin(faceX, faceZ) {
    this.active = true; this.a = A0 - 0.02; this.songT = 0; this.resetT = 0; this.beatT = 1.5; this.warned = false;
    if (faceX !== undefined) this.rocker.rotation.y = Math.atan2(faceX - this.rocker.position.x, faceZ - this.rocker.position.z);
  }
  end() {
    this.active = false;
    this.songT = 0; this.resetT = 0;
    if (this.song) { this.song.stop(0.6); this.song = null; }
    this.g.pipeline.fx.uAgit.value = 0;
  }
  bump(v) { if (this.active) this.a = Math.min(1, this.a + v); }
  // back to a still doll in his chair (every checkpoint start)
  reset() {
    if (this.active) this.end();
    this.a = 0; this.pulse = 0; this.rockPhase = 0; this.kill = null;
    this.rocker.rotation.x = 0;
    this.rocker.rotation.y = this.restYaw;
    this.toChair();
    this.applyGlow(0);
    if (this.g.pipeline) this.g.pipeline.fx.uAgit.value = 0;
  }

  // in his chair: a child of the rocker again, seated (progress 0)
  toChair() {
    this.u = 0; this.moving = false; this.ph = 0; this.twitch = 0; this.twT = 1; this.tilt = 0.25; this.headYaw = 0;
    this.rocker.add(this.doll);
    this.doll.position.set(0, SEAT.y, SEAT.z);
    this.doll.rotation.set(0, 0, 0);
    this.doll.scale.setScalar(1);
    this.pose(0, 0);
  }

  // wind June's music box beside him. Returns false if it is already playing.
  sing() {
    if (this.songT > 0) return false;
    const g = this.g, c = this.rocker.position;
    const p = { x: c.x, y: 0.8, z: c.z };
    this.songT = SONG_SECONDS;
    this.resetT = RESET_AFTER[0] + Math.random() * (RESET_AFTER[1] - RESET_AFTER[0]);
    if (this.song) this.song.stop(0.1);
    this.song = g.audio.musicBox({ pos: p, bus: 'sfx', gain: 0.55, loops: 1, tempo: 64, wobble: 1.4 });
    g.audio.play('click_small', { pos: p, gain: 0.6, rate: 0.7 });
    return true;
  }

  // ---------------------------------------------------------------- per frame
  // canSee: you could be looking at him (monitor down). Returns true when he has had enough (agitation 1).
  update(dt, riseRate, canSee = true) {
    const g = this.g;
    if (this.kill) return false;
    this.watched = this.active && canSee && this.isInView();

    if (this.songT > 0) {
      this.songT -= dt;
      if (this.resetT > 0 && (this.resetT -= dt) <= 0) {
        // a black blink, and he is back in his chair, calm
        g.blink = Math.max(g.blink || 0, 0.12);
        this.a = 0;
        this.toChair();
      }
      if (this.songT <= 0 && this.song) { this.song.stop(0.8); this.song = null; }
    } else if (this.active) {
      if (!this.watched) this.a = Math.min(1, this.a + riseRate * dt); // looking at him holds him still
    } else this.a = Math.max(0, this.a - dt * 0.2); // after dawn he settles

    // heartbeat from behind you: louder and faster as he grows; once he is restless each beat throbs red
    const red = smooth(0.3, 1, this.a);
    if (this.active && this.a > 0.08 && !this.singing) {
      this.beatT -= dt;
      if (this.beatT <= 0) {
        this.beatT = 2.6 - 2.05 * Math.pow(this.a, 1.1);
        const p = this.worldPos;
        g.audio.play('heart_lub', { pos: p, gain: 0.15 + 0.85 * this.a, rate: 0.48, ref: 1.6 });
        g.audio.play('heart_dub', { pos: p, gain: 0.1 + 0.6 * this.a, rate: 0.5, ref: 1.6, delay: 0.2 });
        this.pulse = 1;
      }
    }
    this.pulse = Math.max(0, this.pulse - dt * 2.2);
    g.pipeline.fx.uAgit.value = this.active ? red * this.pulse * this.pulse * 0.9 : 0;

    // first time you see him out of his chair
    if (this.watched && !this.warned && this.u > 0.12) {
      this.warned = true;
      g.subtitle('Ellis', 'He’s out of his chair… Wind the music box.', 3.0);
    }

    if (!this.watched) this.creep(dt);
    // the empty or occupied chair rocks with his restlessness (frozen while you look, like him)
    if ((this.active || this.a > 0.01) && !this.watched) {
      this.rockPhase += dt * (2.2 + this.a * 4.5);
      this.rocker.rotation.x = Math.sin(this.rockPhase) * (0.03 + this.a * 0.1) * (this.u > 0 ? 0.4 : 1);
    }
    this.applyGlow(this.active ? 0.015 + 0.22 * smooth(0, 1, this.u) : 0);
    return this.active && this.a >= 1;
  }

  isInView() {
    const cam = this.g.camera;
    const f = this._f || (this._f = new THREE.Vector3());
    const p = this.head.getWorldPosition(this._p || (this._p = new THREE.Vector3()));
    cam.getWorldDirection(f);
    p.sub(cam.position);
    const d = p.length();
    return d > 0.01 && f.dot(p) / d > WATCH_COS;
  }

  // progress u: 0 in the chair → 1 right behind your seat. Agitation sets where he should be; he
  // catches up in short crawling bursts (never while watched), and fidgets in between.
  creep(dt) {
    const L = this.pathLen || (this.pathLen = CLIMB + PATH.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - PATH[i][0], p[1] - PATH[i][1]), 0));
    const uT = Math.max(0, Math.min(1, (this.a - A0) / (1 - A0)));
    if (!this.moving && (uT - this.u) * L > BURST_GAP) this.moving = true;
    let step = 0;
    if (this.moving) {
      step = Math.min(uT - this.u, BURST_SPEED * dt / L);
      if (step <= 0) { this.moving = false; step = 0; }
      this.u += step;
    }
    // gait: limbs cycle with distance; idle, a slow restless sway
    this.ph += step * L * 26 + dt * 0.6;
    // head: a crooked tilt, with sudden jerks
    if ((this.twT -= dt) <= 0) { this.twT = 0.4 + Math.random() * 1.6; this.twitch = (Math.random() - 0.5) * 0.9; }
    this.twitch *= Math.exp(-dt * 5);
    this.tilt = 0.28 + this.twitch;
    this.place(dt);
  }

  // put him where progress u says, in the matching pose
  place(dt) {
    const u = this.u, L = this.pathLen, g = this.g;
    if (u <= 0) { if (this.doll.parent !== this.rocker) this.toChair(); this.pose(0, this.ph); return; }
    if (this.doll.parent !== g.scene) g.scene.attach(this.doll);
    const climbK = Math.min(1, (u * L) / CLIMB);
    const seat = this.rocker.localToWorld(this._v || (this._v = new THREE.Vector3(0, SEAT.y, SEAT.z)).set(0, SEAT.y, SEAT.z));
    let x, z, y, yaw;
    const pl = g.player.pos;
    if (climbK < 1) {
      // sliding off the seat: forward and down, landing on all fours
      const [px, pz] = PATH[0];
      x = lerp(seat.x, px, climbK); z = lerp(seat.z, pz, climbK);
      y = lerp(seat.y, 0, climbK) + Math.sin(climbK * Math.PI) * 0.06;
      yaw = Math.atan2(px - seat.x, pz - seat.z);
    } else {
      let d = u * L - CLIMB, i = 0;
      while (i < PATH.length - 2 && d > Math.hypot(PATH[i + 1][0] - PATH[i][0], PATH[i + 1][1] - PATH[i][1])) {
        d -= Math.hypot(PATH[i + 1][0] - PATH[i][0], PATH[i + 1][1] - PATH[i][1]); i++;
      }
      const [ax, az] = PATH[i], [bx, bz] = PATH[i + 1];
      const seg = Math.hypot(bx - ax, bz - az), k = Math.min(1, d / seg);
      // a slight side-to-side weave as he crawls
      const nx = -(bz - az) / seg, nz = (bx - ax) / seg, w = Math.sin(this.ph * 0.25) * 0.05;
      x = lerp(ax, bx, k) + nx * w; z = lerp(az, bz, k) + nz * w; y = 0;
      const toYou = Math.atan2(pl.x - x, pl.z - z), along = Math.atan2(bx - ax, bz - az);
      yaw = along + Math.atan2(Math.sin(toYou - along), Math.cos(toYou - along)) * smooth(0.75, 1, u);
    }
    this.doll.position.set(x, y, z);
    this.doll.rotation.set(0, yaw, 0);
    this.doll.scale.setScalar(1 + GROW * this.a);
    // his head turns toward you
    const hy = Math.atan2(pl.x - x, pl.z - z) - yaw;
    this.headYaw = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(hy), Math.cos(hy))));
    this.pose(climbK, this.ph);
  }

  // k: 0 seated → 1 on all fours. ph: gait phase. c: clinging to your face (the kill).
  pose(k, ph, c = 0) {
    const sw = Math.sin(ph), sw2 = Math.sin(ph + Math.PI);
    const T = this.torso, N = this.neck;
    T.position.y = lerp(0, 0.17, k);
    T.rotation.set(lerp(0.04, 1.22, k), 0, Math.sin(ph * 0.5) * 0.06 * k);
    N.rotation.set(lerp(0.12, -0.95, k), this.headYaw * (1 - c), this.tilt);
    for (const a of this.arms) {
      const g = a.s < 0 ? sw : sw2;
      // seated: hanging past the seat. Crawling: reaching down-forward to the floor, elbows out
      a.sh.rotation.set(lerp(-0.18, -1.95 + g * 0.42, k), 0, a.s * lerp(0.12, 0.35, k));
      a.el.rotation.set(lerp(-0.08, 0.55 + Math.max(0, g) * 0.35, k), 0, 0);
    }
    for (const l of this.legs) {
      const g = l.s < 0 ? sw2 : sw;
      l.hp.position.y = 0.03 + T.position.y;
      // seated: thighs forward over the edge, shins down. Crawling: knees on the floor, shins trailing
      l.hp.rotation.set(lerp(-1.5, 0.28 - g * 0.3, k), 0, l.s * 0.06 * k);
      l.kn.rotation.set(lerp(1.45, 1.35 + g * 0.15, k), 0, 0);
    }
    if (c > 0) {
      // on your face: upright, arms spread round your head, clawing; legs kicking
      T.position.y = 0;
      T.rotation.set(lerp(T.rotation.x, -0.25, c), 0, Math.sin(ph * 1.3) * 0.12);
      N.rotation.set(0.35 + Math.sin(ph * 2.1) * 0.25, Math.sin(ph * 1.7) * 0.3, this.tilt);
      for (const a of this.arms) {
        const g = Math.sin(ph * 2 + (a.s > 0 ? Math.PI : 0));
        // up and out round your face, forearms clawing in toward the lens (hands at the screen edges)
        a.sh.rotation.set(-0.7 + g * 0.4, a.s * 0.2, a.s * (1.3 + g * 0.25));
        a.el.rotation.set(-1.1 + g * 0.55, 0, 0);
      }
      for (const l of this.legs) {
        const g = Math.sin(ph * 2.4 + (l.s > 0 ? 0 : Math.PI));
        l.hp.position.y = 0.03;
        l.hp.rotation.set(-1.1 + g * 0.5, 0, l.s * 0.5);
        l.kn.rotation.set(1.2 + g * 0.4, 0, 0);
      }
    }
  }

  applyGlow(v, eyes) {
    for (const m of this.mats) m.uniforms.uParams.value.z = v;
    const e = eyes ?? Math.max(0, this.a - 0.35) * (0.4 + 0.6 * this.pulse) * 0.9;
    this.eyeMat.uniforms.uParams.value.z = e;
  }

  // ---------------------------------------------------------------- the kill
  // He launches at your face and clings there, clawing. Driven by Holdout.updateThimbleKill.
  startKill() {
    this.kill = { t: 0, from: null };
    if (this.doll.parent !== this.g.scene) this.g.scene.attach(this.doll);
    this.kill.from = this.doll.position.clone();
    this.g.pipeline.fx.uAgit.value = 0;
  }
  // t: seconds since the kill began; leap: [start, end] of the jump. Returns his head position.
  updateKill(dt, t, leap) {
    const K = this.kill, cam = this.g.camera;
    K.t = t;
    const f = cam.getWorldDirection(this._f || (this._f = new THREE.Vector3()));
    const up = this._up || (this._up = new THREE.Vector3());
    up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const k = Math.min(1, Math.max(0, (t - leap[0]) / (leap[1] - leap[0])));
    const e = k * k * (3 - 2 * k);
    this.ph += dt * (k > 0 ? 34 : 6);
    this.tilt = 0.3 + Math.sin(t * 23) * 0.2;
    // on your face: his face just in front of the lens (so the doll's origin sits a head's height below),
    // climbing up over it, shaking
    const climb = Math.max(0, t - leap[1]) * 0.1;
    const sc = 1 + GROW + 0.15 * e;
    const target = this._tg || (this._tg = new THREE.Vector3());
    target.copy(cam.position).addScaledVector(f, 0.25 - climb * 0.25).addScaledVector(up, -HEAD_H * sc + climb - 0.02)
      .add(new THREE.Vector3((Math.random() - 0.5) * 0.012, (Math.random() - 0.5) * 0.012, (Math.random() - 0.5) * 0.012).multiplyScalar(k));
    this.doll.position.lerpVectors(K.from, target, e);
    this.doll.position.y += Math.sin(e * Math.PI) * 0.25;
    // facing you square on (your up is his up), rolling as he grips
    this.doll.quaternion.copy(cam.quaternion); // the camera looks down its -z, so his +z (his face) points back at you
    this.doll.rotateZ(Math.sin(t * 9) * 0.25 * e);
    this.doll.scale.setScalar(sc);
    this.headYaw = 0;
    this.pose(1 - e, this.ph, e);
    this.applyGlow(0.22 + 0.3 * e, 0.6 + 0.4 * Math.abs(Math.sin(t * 17)));
    return this.worldPos;
  }
}
