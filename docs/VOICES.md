# Tape voice-over

Every tape plays a wordless voice under its subtitles, made as it plays (`src/audio/TapeVoice.js`). To use real
recordings instead, put audio files in `public/voices/`, one per line, named by the tape and the line's number below
(for example `public/voices/tape_june/02.mp3`). That's all: no code to change. A recorded line replaces the made-up
voice for that line only, so you can record a few lines at a time.

- Formats: `.mp3`, `.ogg`, `.wav` or `.m4a` (mp3 or ogg keep the download small).
- Record it clean: the game puts it through the same cassette colouring (and the announcer's PA echo), and the TV
  ad plays from the TV.
- Timing: the subtitle stays up for its time below, or until the recording ends if that's longer. Aim for a little
  under the time shown.
- Lines in [brackets] are sound cues, not speech: no file needed.
- This file is generated from `src/game/Lore.js`: after changing a tape's lines, run `node tools/voice_script.mjs`.


## Unlabelled cassette (“for ELLIS”): `tape_june`

| File | Speaker | Line | Time on screen |
|---|---|---|---|
| (sound cue) |  | [tape hiss] | 2 s |
| `public/voices/tape_june/02.mp3` | June | Ellis? Is it recording? | 2.6 s |
| `public/voices/tape_june/03.mp3` | June | Ellis. | 1.6 s |
| `public/voices/tape_june/04.mp3` | June | It’s too loud in here. Everybody’s breathing all the time. | 3.6 s |
| `public/voices/tape_june/05.mp3` | June | He says you’re old enough now. He says you’ll hear better than anyone. | 4.2 s |
| `public/voices/tape_june/06.mp3` | June | Come find me. | 2.2 s |
| `public/voices/tape_june/07.mp3` | June | Come home. | 2.6 s |
| (sound cue) |  | [a low humming begins. The tape cuts out.] | 3 s |

## Cradle & Co. parent orientation (“PARENT ORIENTATION · SIDE A”): `tape_orientation`

| File | Speaker | Line | Time on screen |
|---|---|---|---|
| `public/voices/tape_orientation/01.mp3` | Dr. Halloway | Hello, Cradle family! I’m Dr. Robert Halloway, and I helped design the Hushaby you just brought home. | 5.2 s |
| `public/voices/tape_orientation/02.mp3` | Dr. Halloway | Your Hushaby listens. That’s all it does, and it does it beautifully. | 4 s |
| `public/voices/tape_orientation/03.mp3` | Dr. Halloway | Every sigh, every heartbeat, every little sound your child makes at night: it’s learning them. | 5 s |
| `public/voices/tape_orientation/04.mp3` | Dr. Halloway | Some parents ask, “Doctor, where do the sounds go?” Well, they go somewhere safe. Somewhere warm. | 5.6 s |
| `public/voices/tape_orientation/05.mp3` | Dr. Halloway | We call her Mother. | 2.6 s |
| `public/voices/tape_orientation/06.mp3` | Dr. Halloway | Ha. Just a little joke from the lab. | 2.8 s |
| `public/voices/tape_orientation/07.mp3` | Dr. Halloway | Now. If your Hushaby ever hums when your child is not in the room, simply leave the room, close the door, and don’t come back until morning. | 7 s |
| `public/voices/tape_orientation/08.mp3` | Dr. Halloway | Sleep tight, Cradle family. We’re listening. | 3.6 s |

## Tape: “Diane” (“DIANE — PLEASE LISTEN”): `tape_diane`

| File | Speaker | Line | Time on screen |
|---|---|---|---|
| `public/voices/tape_diane/01.mp3` | Dr. Halloway | Diane. It’s Robert Halloway. I can’t call you. They listen to the phones. | 4.6 s |
| `public/voices/tape_diane/02.mp3` | Dr. Halloway | I need you to understand. It didn’t take June because it wanted June. June was a placeholder. | 5.4 s |
| `public/voices/tape_diane/03.mp3` | Dr. Halloway | Some children hear differently. Ellis is one of them. We screened for it. We put the Hushabies in homes like yours on purpose. | 6.6 s |
| `public/voices/tape_diane/04.mp3` | Dr. Halloway | It’s waiting for him to grow up. Mother doesn’t want babies. She wants someone who can listen back. | 5.8 s |
| `public/voices/tape_diane/05.mp3` | Dr. Halloway | Keep him away from that house. | 2.8 s |
| `public/voices/tape_diane/06.mp3` | Dr. Halloway | And Diane, whatever you do, don’t let it hear you cry. It learns from crying. | 4.6 s |

## Tape: “Ellis” (“ELLIS”): `tape_ellis`

| File | Speaker | Line | Time on screen |
|---|---|---|---|
| `public/voices/tape_ellis/01.mp3` | Dr. Halloway | If you’re hearing this, Ellis, you made it to morning. They don’t listen much in daylight. Not much. | 5.6 s |
| `public/voices/tape_ellis/02.mp3` | Dr. Halloway | Your sister is alive. In whatever way a child can be alive down there. | 4.4 s |
| `public/voices/tape_ellis/03.mp3` | Dr. Halloway | I hear her sometimes on the old lines, singing your mother’s song. | 4 s |
| `public/voices/tape_ellis/04.mp3` | Dr. Halloway | The house was only the ear. The rest of it is under St. Agnes. | 4.2 s |
| `public/voices/tape_ellis/05.mp3` | Dr. Halloway | Go through the cellar. Follow the drain. Walk softly. | 3.8 s |
| `public/voices/tape_ellis/06.mp3` | Dr. Halloway | And Ellis. I’m sorry. I’m the one who taught it your name. | 4.6 s |

## Hushaby TV commercial, 1995 (“TV”): `tv_ad` (plays on the TV)

| File | Speaker | Line | Time on screen |
|---|---|---|---|
| `public/voices/tv_ad/01.mp3` | Announcer | Bedtime is hard. Bad dreams. Strange sounds. Long, lonely nights. | 4.6 s |
| `public/voices/tv_ad/02.mp3` | Announcer | But now, there’s someone who’ll always be listening. | 3.4 s |
| `public/voices/tv_ad/03.mp3` | Children | ♪ Hush-a-bye, Hushaby, close your eyes and don’t you cry… ♪ | 5 s |
| `public/voices/tv_ad/04.mp3` | Announcer | Hushaby. The toy that’s sensitive to your child. | 3.4 s |
| `public/voices/tv_ad/05.mp3` | Announcer | Hushaby may grow. Do not open seams. Not for children who sleep with the light on. Cradle and Co., Harrow Falls. | 5.4 s |
