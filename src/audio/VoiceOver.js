// Tape voice-over: recorded lines drop in with no code changes. Put a file at
//   public/voices/<tape id>/<NN>.mp3   (or .ogg, .wav, .m4a; NN = the line's number in the tape, from 01)
// See docs/VOICES.md for every tape's lines and numbers. A recording plays through a cassette colouring
// (so a clean studio take still sounds like the tape; the announcer gets a PA echo), and its subtitle
// waits for it to end. Lines without a recording are subtitles over the hiss, as before.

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

/** A recorded line through the cassette colouring. Returns { stop(when), end }. */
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
