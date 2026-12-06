// Writes docs/VOICES.md: every tape's lines with the file name each recording goes in.
//   node tools/voice_script.mjs
import fs from 'node:fs';
import { TAPES } from '../src/game/Lore.js';

const out = [`# Tape voice-over

Every tape plays a wordless voice under its subtitles, made as it plays (\`src/audio/TapeVoice.js\`). To use real
recordings instead, put audio files in \`public/voices/\`, one per line, named by the tape and the line's number below
(for example \`public/voices/tape_june/02.mp3\`). That's all: no code to change. A recorded line replaces the made-up
voice for that line only, so you can record a few lines at a time.

- Formats: \`.mp3\`, \`.ogg\`, \`.wav\` or \`.m4a\` (mp3 or ogg keep the download small).
- Record it clean: the game puts it through the same cassette colouring (and the announcer's PA echo), and the TV
  ad plays from the TV.
- Timing: the subtitle stays up for its time below, or until the recording ends if that's longer. Aim for a little
  under the time shown.
- Lines in [brackets] are sound cues, not speech: no file needed.
- This file is generated from \`src/game/Lore.js\`: after changing a tape's lines, run \`node tools/voice_script.mjs\`.
`];
for (const [id, t] of Object.entries(TAPES)) {
  out.push(`\n## ${t.title}${t.label ? ` (“${t.label}”)` : ''}: \`${id}\`${t.tv ? ' (plays on the TV)' : ''}\n`);
  out.push('| File | Speaker | Line | Time on screen |');
  out.push('|---|---|---|---|');
  t.lines.forEach(([who, line, dur], i) => {
    const file = who ? `\`public/voices/${id}/${String(i + 1).padStart(2, '0')}.mp3\`` : '(sound cue)';
    out.push(`| ${file} | ${who || ''} | ${line.replace(/\|/g, '\\|')} | ${dur} s |`);
  });
}
fs.writeFileSync(new URL('../docs/VOICES.md', import.meta.url), out.join('\n') + '\n');
console.log('wrote docs/VOICES.md');
