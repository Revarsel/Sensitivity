// Tuning: the numbers that decide how the game feels, in one list. The game reads them live:
//   - kind 'tune' (the default): the value lives here, in TUNE.<key>, and the code reads TUNE.<key>;
//   - 'obj': a field of an existing table (Player MOVE / SURF_MUL, MrHush SPEED), changed in place;
//   - 'diff': a field of the current difficulty (Settings.DIFFICULTY[setting]);
//   - 'glow': a shader uniform of the reveal light (shared uniforms uGlowA/B/C);
//   - 'bloom': the bloom pass.
// The defaults are the game's own numbers. Only the sandbox (?sandbox, src/tools/Sandbox.js) changes
// them, and only there are changes saved (localStorage); the normal game always runs on these defaults.
// To keep a tuned value for good, copy it from the sandbox ("Copy changes") into `def` here (or the
// table it points at).

export const TUNE = {};

// { group, key, label, help, def (kind 'tune'), min, max, step, kind, target, options }
export const PARAMS = [
  // ---- you
  { group: 'You', key: 'move.creep', label: 'Creep speed', help: 'm/s', kind: 'obj', target: ['MOVE', 'crouch', 'speed'], min: 0.4, max: 3, step: 0.05 },
  { group: 'You', key: 'move.walk', label: 'Walk speed', help: 'm/s', kind: 'obj', target: ['MOVE', 'walk', 'speed'], min: 1, max: 4, step: 0.05 },
  { group: 'You', key: 'move.run', label: 'Run speed', help: 'm/s', kind: 'obj', target: ['MOVE', 'sprint', 'speed'], min: 2, max: 7, step: 0.05 },
  { group: 'You', key: 'noise.creep', label: 'Creeping footstep reach', help: 'how far your steps carry (m), before the floor', kind: 'obj', target: ['MOVE', 'crouch', 'noise'], min: 0, max: 6, step: 0.1 },
  { group: 'You', key: 'noise.walk', label: 'Walking footstep reach', help: 'm', kind: 'obj', target: ['MOVE', 'walk', 'noise'], min: 0, max: 10, step: 0.1 },
  { group: 'You', key: 'noise.run', label: 'Running footstep reach', help: 'm', kind: 'obj', target: ['MOVE', 'sprint', 'noise'], min: 0, max: 15, step: 0.1 },
  { group: 'You', key: 'surf.carpet', label: 'Carpet loudness', help: 'x footstep reach', kind: 'obj', target: ['SURF_MUL', 'carpet'], min: 0, max: 2, step: 0.05 },
  { group: 'You', key: 'surf.rug', label: 'Rug loudness', help: 'x footstep reach', kind: 'obj', target: ['SURF_MUL', 'rug'], min: 0, max: 2, step: 0.05 },
  { group: 'You', key: 'surf.wood', label: 'Wood floor loudness', help: 'x footstep reach', kind: 'obj', target: ['SURF_MUL', 'wood'], min: 0, max: 2, step: 0.05 },
  { group: 'You', key: 'surf.tile', label: 'Tile loudness', help: 'x footstep reach', kind: 'obj', target: ['SURF_MUL', 'tile'], min: 0, max: 3, step: 0.05 },
  { group: 'You', key: 'breathWalk', label: 'Hold breath (walking)', help: 's of breath before you gasp, at Normal', def: 6.5, min: 1, max: 20, step: 0.5 },
  { group: 'You', key: 'breathHide', label: 'Hold breath (hiding)', help: 's, at Normal', def: 12, min: 2, max: 30, step: 0.5 },
  { group: 'You', key: 'breathRecover', label: 'Breath recovery', help: 's from empty to full', def: 3.5, min: 0.5, max: 10, step: 0.1 },
  { group: 'You', key: 'knockCool', label: 'Knock cooldown', help: 's between knocks', def: 0.85, min: 0, max: 4, step: 0.05 },
  { group: 'You', key: 'knockRadius', label: 'Knock reach', help: 'm (sound and light)', def: 6, min: 1, max: 15, step: 0.25 },

  // ---- Mr. Hush: senses
  { group: 'Mr. Hush: senses', key: 'hearing', label: 'Hearing', help: 'x how far every sound reaches him (on top of difficulty)', def: 1, min: 0.2, max: 3, step: 0.05 },
  { group: 'Mr. Hush: senses', key: 'huntLoud', label: 'Hunt threshold (loud sounds)', help: 'how close a loud sound must be to make him hunt rather than investigate (0 = always hunt, 1 = only right on top of him)', def: 0.42, min: 0, max: 1, step: 0.01 },
  { group: 'Mr. Hush: senses', key: 'huntSoft', label: 'Hunt threshold (soft sounds)', help: 'creeping, breathing, slow doors', def: 0.75, min: 0, max: 1, step: 0.01 },
  { group: 'Mr. Hush: senses', key: 'smellDist', label: 'Smell distance', help: 'm: standing this close to him in the open...', def: 2.3, min: 0, max: 5, step: 0.1 },
  { group: 'Mr. Hush: senses', key: 'smellTime', label: 'Smell time', help: '...for this many s and he sniffs you out', def: 2.5, min: 0.2, max: 10, step: 0.1 },
  { group: 'Mr. Hush: senses', key: 'menaceTime', label: 'Comes looking after', help: 's more than 8 m from you before he drifts your way', def: 45, min: 5, max: 180, step: 1 },
  { group: 'Mr. Hush: senses', key: 'wakeEarlyOne', label: 'Wake: one sound (before the key)', help: 'how loud one sound must be to wake him from the chair', def: 0.8, min: 0.1, max: 3, step: 0.05 },
  { group: 'Mr. Hush: senses', key: 'wakeEarlyTotal', label: 'Wake: noise adding up (before the key)', help: 'total noise that wakes him', def: 2.8, min: 0.2, max: 8, step: 0.1 },
  { group: 'Mr. Hush: senses', key: 'wakeOne', label: 'Wake: one sound (after the key)', def: 0.45, min: 0.1, max: 3, step: 0.05 },
  { group: 'Mr. Hush: senses', key: 'wakeTotal', label: 'Wake: noise adding up (after the key)', def: 1.4, min: 0.2, max: 8, step: 0.1 },
  { group: 'Mr. Hush: senses', key: 'sleepDecay', label: 'Noise forgotten while asleep', help: 'per s', def: 0.12, min: 0, max: 1, step: 0.01 },

  // ---- Mr. Hush: moving
  { group: 'Mr. Hush: moving', key: 'speed.wander', label: 'Wander speed', help: 'm/s', kind: 'obj', target: ['SPEED', 'wander'], min: 0.3, max: 3, step: 0.05 },
  { group: 'Mr. Hush: moving', key: 'speed.investigate', label: 'Investigate speed', help: 'm/s', kind: 'obj', target: ['SPEED', 'investigate'], min: 0.5, max: 4, step: 0.05 },
  { group: 'Mr. Hush: moving', key: 'speed.hunt', label: 'Hunt speed', help: 'm/s (you run at 4.3)', kind: 'obj', target: ['SPEED', 'hunt'], min: 1, max: 6, step: 0.05 },
  { group: 'Mr. Hush: moving', key: 'speed.check', label: 'Going to a hiding spot', help: 'm/s', kind: 'obj', target: ['SPEED', 'check'], min: 0.5, max: 4, step: 0.05 },
  { group: 'Mr. Hush: moving', key: 'searchInvestigate', label: 'Search after investigating', help: 's he stands and listens (+ up to 57% more)', def: 3.5, min: 0, max: 15, step: 0.25 },
  { group: 'Mr. Hush: moving', key: 'searchHunt', label: 'Search after a hunt', help: 's (+ up to 50% more)', def: 3, min: 0, max: 15, step: 0.25 },
  { group: 'Mr. Hush: moving', key: 'doorWait', label: 'Waits at a shut door', help: 's before he opens it', def: 1.5, min: 0.2, max: 6, step: 0.1 },
  { group: 'Mr. Hush: moving', key: 'doorWaitHunt', label: 'Waits at a shut door (hunting)', help: 's', def: 1.0, min: 0.2, max: 6, step: 0.1 },

  // ---- grab and escape
  { group: 'Grab and escape', key: 'diff.recatch', label: 'Re-catch window', help: 's after you escape in which a second grab kills (this difficulty)', kind: 'diff', target: 'recatch', min: 0, max: 180, step: 1 },
  { group: 'Grab and escape', key: 'stunTime', label: 'Stunned after you escape', help: 's he reels before he hunts you again', def: 2, min: 0.5, max: 10, step: 0.1 },
  { group: 'Grab and escape', key: 'escapeMode', label: 'Escape', help: 'which way out the next grabs use (auto: the game picks)', def: 'auto', kind: 'choice', options: ['auto', 'mash', 'jaw', 'still'] },
  { group: 'Grab and escape', key: 'diff.struggle', label: 'Escape ease', help: 'x tap progress, jaw window and play-dead time (this difficulty)', kind: 'diff', target: 'struggle', min: 0.3, max: 3, step: 0.05 },
  { group: 'Grab and escape', key: 'mashTime', label: 'Break free: time', help: 's', def: 4.6, min: 1, max: 12, step: 0.1 },
  { group: 'Grab and escape', key: 'mashTap', label: 'Break free: per tap', help: 'progress per correct tap', def: 0.09, min: 0.01, max: 0.5, step: 0.01 },
  { group: 'Grab and escape', key: 'mashDrain', label: 'Break free: drain', help: 'progress lost per s', def: 0.14, min: 0, max: 1, step: 0.01 },
  { group: 'Grab and escape', key: 'jawPeriod', label: 'Shove the jaw: rhythm', help: 's per open and shut', def: 1.15, min: 0.4, max: 3, step: 0.05 },
  { group: 'Grab and escape', key: 'jawWindow', label: 'Shove the jaw: timing window', help: 's either side of widest', def: 0.17, min: 0.03, max: 0.6, step: 0.01 },
  { group: 'Grab and escape', key: 'jawHits', label: 'Shove the jaw: shoves needed', def: 3, min: 1, max: 8, step: 1 },
  { group: 'Grab and escape', key: 'jawTime', label: 'Shove the jaw: time', help: 's', def: 6, min: 2, max: 15, step: 0.5 },
  { group: 'Grab and escape', key: 'stillTime', label: 'Play dead: hold for', help: 's', def: 3.4, min: 0.5, max: 10, step: 0.1 },
  { group: 'Grab and escape', key: 'stillGrace', label: 'Play dead: time to start', help: 's to press Space', def: 0.8, min: 0.1, max: 3, step: 0.05 },

  // ---- hiding
  { group: 'Hiding', key: 'checkTime', label: 'Checks a spot for', help: 's', def: 2.6, min: 0.5, max: 10, step: 0.1 },
  { group: 'Hiding', key: 'heardCheck', label: 'Checks for (heard you get in)', help: 's', def: 3.6, min: 0.5, max: 12, step: 0.1 },
  { group: 'Hiding', key: 'clearedFor', label: 'Empty spot ignored for', help: 's before he checks it again', def: 30, min: 0, max: 180, step: 1 },
  { group: 'Hiding', key: 'leaveFor', label: 'Leaves you alone for', help: 's after giving up (he goes far away, ignores soft sounds)', def: 15, min: 0, max: 90, step: 1 },
  { group: 'Hiding', key: 'diff.find', label: 'Find chance (chasing)', help: 'chance he finds you holding your breath, this difficulty', kind: 'diff', target: 'find', min: 0, max: 1, step: 0.01 },
  { group: 'Hiding', key: 'diff.findUse', label: 'Find chance per reuse', help: '+ for each earlier time in that spot', kind: 'diff', target: 'findUse', min: 0, max: 1, step: 0.01 },
  { group: 'Hiding', key: 'diff.findHeard', label: 'Find chance if he heard you get in', kind: 'diff', target: 'findHeard', min: 0, max: 1, step: 0.01 },

  // ---- light
  { group: 'Light', key: 'pulseSpeed', label: 'Sound wave speed', help: 'm/s the light travels out from a sound', def: 11, min: 2, max: 40, step: 0.5 },
  { group: 'Light', key: 'pulseLinger', label: 'Afterglow length', help: 'how long a lit place stays dimly lit (holds 1.3x this, fades 2.1x)', def: 1.4, min: 0.1, max: 6, step: 0.05 },
  { group: 'Light', key: 'glow.playerPeak', label: 'Your sounds: brightness', kind: 'glow', target: ['uGlowA', 'z'], min: 0, max: 1, step: 0.01 },
  { group: 'Light', key: 'glow.worldPeak', label: 'His and the house’s sounds: brightness', kind: 'glow', target: ['uGlowA', 'w'], min: 0, max: 1, step: 0.01 },
  { group: 'Light', key: 'glow.base', label: 'Afterglow brightness', kind: 'glow', target: ['uGlowB', 'z'], min: 0, max: 1, step: 0.01 },
  { group: 'Light', key: 'glow.fresh', label: 'Full brightness lasts', help: 's after the wave passes, before dropping to the afterglow', kind: 'glow', target: ['uGlowB', 'w'], min: 0, max: 3, step: 0.05 },
  { group: 'Light', key: 'glow.playerRing', label: 'Your wavefront ring', kind: 'glow', target: ['uGlowB', 'x'], min: 0, max: 2, step: 0.01 },
  { group: 'Light', key: 'glow.worldRing', label: 'His wavefront ring', kind: 'glow', target: ['uGlowB', 'y'], min: 0, max: 2, step: 0.01 },
  { group: 'Light', key: 'glow.knee', label: 'Glow limit', help: 'brightness where overlapping light starts to be squashed', kind: 'glow', target: ['uGlowA', 'x'], min: 0.05, max: 2, step: 0.01 },
  { group: 'Light', key: 'glow.over', label: 'Glow above the limit', help: 'how much of the light above the limit gets through', kind: 'glow', target: ['uGlowA', 'y'], min: 0, max: 1, step: 0.01 },
  { group: 'Light', key: 'nearGlow', label: 'Faint light around you', help: 'so standing still isn’t pitch black', def: 0.07, min: 0, max: 0.5, step: 0.005 },
  { group: 'Light', key: 'glow.nearRadius', label: 'Faint light radius', help: 'm', kind: 'glow', target: ['uGlowC', 'x'], min: 0.5, max: 8, step: 0.1 },
  { group: 'Light', key: 'bloom.strength', label: 'Bloom strength', kind: 'bloom', target: 'strength', min: 0, max: 2, step: 0.02 },
  { group: 'Light', key: 'bloom.radius', label: 'Bloom radius', kind: 'bloom', target: 'radius', min: 0, max: 1, step: 0.02 },
  { group: 'Light', key: 'bloom.threshold', label: 'Bloom threshold', kind: 'bloom', target: 'threshold', min: 0, max: 1, step: 0.02 },
  { group: 'Light', key: 'revealHold', label: 'Evidence glows for', help: 's after your sound reaches it', def: 4.5, min: 0.5, max: 15, step: 0.25 },
  { group: 'Light', key: 'revealFade', label: 'Evidence glow fades over', help: 's', def: 2.5, min: 0.2, max: 10, step: 0.1 },

  // ---- holdout
  { group: 'Holdout', key: 'hourSec', label: 'Length of an hour', help: 's (three hours to dawn)', def: 80, min: 10, max: 300, step: 5 },
  { group: 'Holdout', key: 'firstWindowReact', label: 'First window visit: time to shut', help: 's', def: 3, min: 0.5, max: 10, step: 0.1 },
  { group: 'Holdout', key: 'doorSilence', label: 'Door: silence before the fight', help: 's of total silence', def: 1.2, min: 0, max: 6, step: 0.1 },
  { group: 'Holdout', key: 'windowHold', label: 'Window: hold the shutters', help: 's', def: 2.4, min: 0.5, max: 8, step: 0.1 },
  { group: 'Holdout', key: 'fightPushBack', label: 'Door fight: per correct key', help: 'how far each correct key pushes the door back', def: 0.07, min: 0.01, max: 0.3, step: 0.005 },
  { group: 'Holdout', key: 'fightWrongKey', label: 'Door fight: per wrong key', help: 'how far a wrong key lets the door open', def: 0.05, min: 0, max: 0.3, step: 0.005 },
  { group: 'Holdout', key: 'diff.react', label: 'Window time', help: 'x the time to react at the window (this difficulty)', kind: 'diff', target: 'react', min: 0.3, max: 3, step: 0.05 },
  { group: 'Holdout', key: 'diff.push', label: 'Door push speed', help: 'x how fast he forces the door (this difficulty)', kind: 'diff', target: 'push', min: 0.2, max: 3, step: 0.05 },
  { group: 'Holdout', key: 'songCool', label: 'Lullaby / music box wait', help: 's after either', def: 10, min: 0, max: 40, step: 1 },
  { group: 'Holdout', key: 'lureCost', label: 'Lure lullaby battery', help: '%', def: 15, min: 0, max: 50, step: 1 },
  { group: 'Holdout', key: 'musicCost', label: 'Music box battery', help: '%', def: 6, min: 0, max: 50, step: 1 },
  { group: 'Holdout', key: 'diff.rise', label: 'Thimble restlessness', help: 'x how fast he gets restless (this difficulty)', kind: 'diff', target: 'rise', min: 0.1, max: 3, step: 0.05 },
  { group: 'Holdout', key: 'thimbleStart', label: 'Thimble leaves the chair at', help: 'restlessness (0 to 1)', def: 0.22, min: 0, max: 0.9, step: 0.01 },
  { group: 'Holdout', key: 'thimbleSpeed', label: 'Thimble crawl speed', help: 'm/s', def: 0.42, min: 0.05, max: 2, step: 0.01 },
  { group: 'Holdout', key: 'thimbleGrow', label: 'Thimble swells by', help: 'x size when closest', def: 0.45, min: 0, max: 2, step: 0.05 },
  { group: 'Holdout', key: 'songSeconds', label: 'Music box plays for', help: 's', def: 6.5, min: 1, max: 20, step: 0.5 },

  // ---- difficulty (the current setting's other numbers)
  { group: 'Difficulty (current setting)', key: 'diff.hear', label: 'Hearing', help: 'x his hearing reach', kind: 'diff', target: 'hear', min: 0.2, max: 3, step: 0.05 },
  { group: 'Difficulty (current setting)', key: 'diff.wake', label: 'Sleep depth', help: 'x noise needed to wake him', kind: 'diff', target: 'wake', min: 0.2, max: 4, step: 0.05 },
  { group: 'Difficulty (current setting)', key: 'diff.breath', label: 'Breath', help: 'x how long you can hold it', kind: 'diff', target: 'breath', min: 0.2, max: 4, step: 0.05 },

  // ---- the ducks
  { group: 'Rubber ducks', key: 'toyStay', label: 'Stays put after you see it', help: 's (at least)', def: 4, min: 0, max: 30, step: 0.5 },
  { group: 'Rubber ducks', key: 'toyStayMax', label: 'Moves after at most', help: 's', def: 12, min: 1, max: 60, step: 0.5 },
];

for (const p of PARAMS) if (!p.kind || p.kind === 'tune' || p.kind === 'choice') TUNE[p.key] = p.def;
