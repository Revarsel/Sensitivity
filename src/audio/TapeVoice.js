// Tape voices: a wordless "voice texture" under the tapes' subtitles, made as it plays (no recordings).
// Each line becomes syllables (one per vowel group in the text), sung by a buzz through three formant
// filters that move from vowel to vowel (a, e, i, o, u from the text's own letters), with consonant
// hiss and clicks at their onsets, pauses at punctuation, a falling pitch through the phrase (rising at
// a question), and the whole thing through a cassette: band-limited, saturated, with wow and flutter.
// It fills the line's subtitle time, so the two stay together.
//
// Recorded voice-over replaces it, line by line, with no code changes: put a file at
//   public/voices/<tape id>/<NN>.mp3   (or .ogg, .wav, .m4a; NN = the line's number in the tape, from 01)
// See docs/VOICES.md for every tape's lines and numbers. A recording plays through the same cassette
// colouring (so a clean studio take still sounds like the tape), and a line waits for its recording to end.
//
// Works with an AudioContext or an OfflineAudioContext (renders for listening outside the game).

// Per speaker: pitch (Hz), formant scale (bigger = smaller vocal tract), syllables per second, breath
// noise, pitch jitter, how many voices at once, and a PA-system colouring.
export const SPEAKERS = {
  June: { f0: 300, form: 1.2, rate: 4.6, breathy: 0.3, jitter: 0.05, voices: 1 },
  'Dr. Halloway': { f0: 104, form: 0.92, rate: 3.3, breathy: 0.08, jitter: 0.015, voices: 1 },
  Announcer: { f0: 138, form: 1.0, rate: 4.1, breathy: 0.1, jitter: 0.02, voices: 1, pa: true },
  Children: { f0: 285, form: 1.18, rate: 4.2, breathy: 0.25, jitter: 0.06, voices: 3 },
  Diane: { f0: 205, form: 1.08, rate: 3.9, breathy: 0.18, jitter: 0.03, voices: 1 },
  Ellis: { f0: 240, form: 1.14, rate: 4.2, breathy: 0.2, jitter: 0.04, voices: 1 },
};
const DEFAULT = { f0: 150, form: 1.0, rate: 3.9, breathy: 0.12, jitter: 0.03, voices: 1 };

// formants (Hz) of the vowels, for an adult; scaled per speaker
const VOWELS = {
  a: [730, 1090, 2440], e: [530, 1840, 2480], i: [300, 2200, 2950], o: [570, 840, 2410],
  u: [320, 900, 2240], y: [300, 2200, 2950], '@': [500, 1500, 2500],
};
// a falling-and-rising lullaby line (semitones from the speaker's pitch), for sung lines (♪)
const MELODY = [7, 4, 7, 4, 5, 4, 2, 0, 2, 4, 5, 4, 2, -1, 0];
const PLOSIVE = /^[pbtdkgcq]/i, FRICATIVE = /^(sh|ch|th|[sfhzvjx])/i;

/** The line as a list of syllables and pauses: [{ v: vowel, onset: 'plosive'|'fricative'|null, last: word end }, { pause: s, rise }] */
export function syllables(text) {
  const out = [];
  const clean = text.replace(/\[[^\]]*\]/g, ' ').replace(/[’']/g, '');
  for (const tok of clean.match(/[A-Za-z]+|[,;:]|\.\.\.|…|[.!?]+|—|-/g) || []) {
    if (/^[A-Za-z]/.test(tok)) {
      const parts = tok.match(/[^aeiouy]*[aeiouy]+/gi) || [tok];
      parts.forEach((p, i) => {
        const m = p.match(/[aeiouy]+/i);
        const v = m ? m[0][0].toLowerCase() : '@';
        const onsetStr = p.slice(0, m ? m.index : p.length);
        out.push({ v, onset: PLOSIVE.test(onsetStr) ? 'plosive' : FRICATIVE.test(onsetStr) ? 'fricative' : null, last: i === parts.length - 1 });
      });
    } else if (/[,;:]/.test(tok)) out.push({ pause: 0.16 });
    else if (tok === '...' || tok === '…') out.push({ pause: 0.42 });
    else if (tok === '—' || tok === '-') out.push({ pause: 0.22 });
    else out.push({ pause: 0.3, rise: tok.includes('?') });
  }
  return out;
}

let noiseBuf = null;
function noise(ctx) {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

// the cassette: band-limited, softly saturated, a little PA ring for the announcer
function cassette(ctx, out, pa) {
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = pa ? 420 : 260; hp.Q.value = 0.6;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = pa ? 2900 : 3600; lp.Q.value = 0.7;
  const sat = ctx.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(x * 1.8) / Math.tanh(1.8); }
  sat.curve = curve;
  hp.connect(lp).connect(sat).connect(out);
  if (pa) { // a short slap-back off the gym walls
    const d = ctx.createDelay(0.5); d.delayTime.value = 0.13;
    const fb = ctx.createGain(); fb.gain.value = 0.28;
    sat.connect(d).connect(fb).connect(d); fb.connect(out);
  }
  return hp;
}

/**
 * Speak one line. Returns { stop(when), end } (end: when it finishes, in context time).
 * @param {BaseAudioContext} ctx
 * @param {AudioNode} out where it goes
 * @param {string} who speaker name (SPEAKERS)
 * @param {string} text the subtitle
 * @param {number} dur the subtitle's time on screen (s): the line fills about 88% of it
 * @param {number} [when] start time (context time)
 */
export function speak(ctx, out, who, text, dur, when = ctx.currentTime + 0.02, gain = 0.85) {
  const S = SPEAKERS[who] || DEFAULT;
  const sung = text.includes('♪'); // sung: each syllable held on a note of the lullaby's scale, joined up
  const seq = syllables(text);
  const nSyl = seq.filter((s) => !s.pause).length;
  if (!nSyl || !who) return { stop() {}, end: when };
  // timing: each syllable its natural length (the speaker's rate, varied), pauses at punctuation (none
  // after the last word), then all of it scaled down if needed to fit in 88% of the subtitle's time
  const room = dur * 0.88;
  const lastIdx = seq.map((x, i) => (x.pause ? -1 : i)).filter((i) => i >= 0).pop();
  const lens = seq.map((x, i) => (x.pause ? (i > lastIdx ? 0 : x.pause) : (sung ? 1.5 : 1) / S.rate * (0.75 + Math.random() * 0.5) + (x.last ? 0.04 : 0)));
  const total = lens.reduce((a, b) => a + b, 0);
  const fit = Math.min(1, room / total);

  const nodes = [];
  const bus = ctx.createGain(); bus.gain.value = gain;
  bus.connect(cassette(ctx, out, S.pa));
  let end = when;
  for (let vi = 0; vi < S.voices; vi++) {
    const off = vi ? Math.random() * 0.05 : 0, pitchK = vi ? 1 + (vi % 2 ? 0.09 : -0.07) : 1;
    const osc = ctx.createOscillator(); osc.type = 'sawtooth';
    const ns = ctx.createBufferSource(); ns.buffer = noise(ctx); ns.loop = true;
    const vg = ctx.createGain(); vg.gain.value = 0; // voiced
    const ng = ctx.createGain(); ng.gain.value = 0; // noise: breath and consonants
    // wow (slow) and flutter (fast) on the pitch: the tape
    const wow = ctx.createOscillator(); wow.frequency.value = 0.55 + Math.random() * 0.2;
    const wg = ctx.createGain(); wg.gain.value = 14; wow.connect(wg).connect(osc.detune);
    const fl = ctx.createOscillator(); fl.frequency.value = 6.2;
    const fg = ctx.createGain(); fg.gain.value = 5; fl.connect(fg).connect(osc.detune);
    osc.connect(vg); ns.connect(ng);
    const form = [0, 1, 2].map((k) => {
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = [7, 9, 10][k];
      const g = ctx.createGain(); g.gain.value = [1.0, 0.55, 0.28][k] * (k === 0 ? 1 : 1.6);
      vg.connect(f); ng.connect(f); f.connect(g).connect(bus);
      return f;
    });
    const voiceGain = 1 / Math.sqrt(S.voices);
    let t = when + off, k = 0;
    const lastSyl = seq.map((s, i) => (s.pause ? -1 : i)).filter((i) => i >= 0);
    const qRise = seq.some((s) => s.rise);
    for (let i = 0; i < seq.length; i++) {
      const s = seq[i];
      if (s.pause) { vg.gain.setTargetAtTime(0, t, 0.02); ng.gain.setTargetAtTime(0, t, 0.02); t += lens[i] * fit; continue; }
      const pos = k / Math.max(1, nSyl - 1); k++;
      const endish = lastSyl.indexOf(i) >= lastSyl.length - 2;
      let f0 = S.f0 * pitchK * (1.1 - 0.18 * pos) * (1 + (Math.random() - 0.5) * 2 * S.jitter);
      if (qRise && endish) f0 *= 1.22;
      if (sung) f0 = S.f0 * pitchK * Math.pow(2, MELODY[(k - 1) % MELODY.length] / 12) * (1 + (Math.random() - 0.5) * 0.01);
      const len = lens[i] * fit;
      osc.frequency.setTargetAtTime(f0, t, 0.03);
      const V = VOWELS[s.v] || VOWELS['@'];
      form.forEach((f, j) => f.frequency.setTargetAtTime(Math.min(V[j] * S.form, ctx.sampleRate * 0.45), t, 0.025));
      const stress = (0.7 + Math.random() * 0.3) * voiceGain;
      // consonant onset: a click or a hiss
      if (s.onset === 'plosive') { ng.gain.setValueAtTime(0.0, t); ng.gain.linearRampToValueAtTime(0.9 * stress, t + 0.008); ng.gain.linearRampToValueAtTime(S.breathy * stress, t + 0.035); }
      else if (s.onset === 'fricative') { ng.gain.setTargetAtTime(0.6 * stress, t, 0.01); ng.gain.setTargetAtTime(S.breathy * stress, t + 0.06, 0.02); }
      else ng.gain.setTargetAtTime(S.breathy * stress, t, 0.02);
      const vOn = t + (s.onset ? 0.04 : 0.01);
      vg.gain.setTargetAtTime(0.35 * stress, vOn, 0.018);
      if (!sung) vg.gain.setTargetAtTime(s.last ? 0 : 0.12 * stress, t + len * 0.8, 0.03); // dips between syllables, stops between words
      if (s.last) ng.gain.setTargetAtTime(0, t + len * 0.85, 0.02);
      t += len;
    }
    vg.gain.setTargetAtTime(0, t, 0.03); ng.gain.setTargetAtTime(0, t, 0.03);
    for (const o of [osc, ns, wow, fl]) { o.start(when); o.stop(t + 0.4); }
    nodes.push(osc, ns, wow, fl);
    end = Math.max(end, t);
  }
  return {
    end,
    stop(at = ctx.currentTime) {
      bus.gain.setTargetAtTime(0, at, 0.03);
      for (const n of nodes) try { n.stop(at + 0.2); } catch (e) { /* already stopped */ }
    },
  };
}

/** A recorded line through the same cassette colouring. Returns { stop(when), end }. */
export function playRecording(ctx, out, buffer, when = ctx.currentTime + 0.02, gain = 0.9, pa = false) {
  const src = ctx.createBufferSource(); src.buffer = buffer;
  const g = ctx.createGain(); g.gain.value = gain;
  src.connect(g).connect(cassette(ctx, out, pa));
  src.start(when);
  return { end: when + buffer.duration, stop(at = ctx.currentTime) { g.gain.setTargetAtTime(0, at, 0.03); try { src.stop(at + 0.2); } catch (e) { /* done */ } } };
}

// recorded voice-over: public/voices/<tape>/<NN>.<ext>, looked up once per line and cached
const recs = new Map();
const EXTS = ['mp3', 'ogg', 'wav', 'm4a'];
export function recordingUrl(tape, i, ext) { return `voices/${tape}/${String(i + 1).padStart(2, '0')}.${ext}`; }
/** @returns {Promise<AudioBuffer|null>} the recording of line i (0-based) of a tape, if there is one */
export function loadRecording(ctx, tape, i) {
  const key = tape + '/' + i;
  if (!recs.has(key)) {
    recs.set(key, (async () => {
      for (const ext of EXTS) {
        try {
          const r = await fetch(recordingUrl(tape, i, ext));
          // (a dev server answers missing files with the page itself: only audio counts)
          if (!r.ok || !(r.headers.get('content-type') || '').startsWith('audio')) continue;
          return await ctx.decodeAudioData(await r.arrayBuffer());
        } catch (e) { /* try the next */ }
      }
      return null;
    })());
  }
  return recs.get(key);
}
