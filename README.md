# LeoVerse Voice Production

Voice direction + ElevenLabs TTS pipeline for LeoVerse narration.

> This repository previously held the SONORA Android music player. It is preserved in git
> history at the tag `sonora-final` (`git checkout sonora-final`). It turns a script into a
reviewable **direction sheet**, generates each segment with one locked **voice identity**,
runs **audio QC**, and assembles a narration track with a **timeline manifest** for Remotion.

```
script.md ──direct──▶ script.direction.json ──generate──▶ takes + QC ──review/approve──▶ assemble ──▶ narration.wav + timeline.json
   (human edits tags)        (human reviews)          (cache, retries)      (review.html)              (Remotion <Audio>/<Sequence>)
```

## Setup

```bash
npm install
cp .env.example .env      # then set ELEVENLABS_API_KEY (or export it / use your secret store)
npm test                  # offline: 32 tests, no key, no credits
```

The API key is read **only** from `ELEVENLABS_API_KEY` (environment or the git-ignored `.env`).
It is never written to disk by the pipeline, never logged, and error messages are redacted.

## Production workflow

| Step | Command | Notes |
|---|---|---|
| 1. Direct | `npm run voice -- direct samples/voice-test-emotions.md` | Writes `*.direction.json`. Read the console summary: emotion per segment, pace, pauses, pronunciation flags. |
| 2. Pick voice | `npm run voice -- voices` then `npm run voice -- audition --voices id1,id2` | Same 3 lines (curious / mysterious / dramatic) per candidate. Capped at 3000 chars. |
| 3. Lock voice | `npm run voice -- identity set-voice <voiceId>` | Status → `auditioning`. Only **test batches** (≤10 segments / 1200 chars) are allowed. |
| 4. Test takes | `npm run voice -- generate samples/voice-test-emotions.direction.json --stt` | Generates, runs QC (+ speech-to-text pronunciation check), writes `output/reports/*.review.html`. |
| 5. Review | open the review page; `take approve|reject <sheet> <seg> <take>`; `generate … --regenerate s004` | Every take is kept; regeneration uses a new seed. |
| 6. Approve identity | `npm run voice -- identity approve --reference <approved take> --by <name>` | Stores a timbre fingerprint. Unlocks full episodes. Every later take is compared against it. |
| 7. Episode | `direct` → `generate` → review → `assemble <sheet> --normalize --require-approved` | Produces `audio/assembled/*.wav` + `*.timeline.json`. |

Add `--mock` to any command to run on the offline **MockEngine** (tone bursts, zero cost). Mock
audio has its own cache namespace and the review page is bannered so it is never mistaken for narration.

## Script markup

```markdown
# Episode title
<!-- comments are ignored -->
[mysterious] Every night, the lanterns go dark. [pause 0.8s] And no one remembers lighting them.
[curious] Who is {Kaelith|KAY-lith}? [surprised] The door was *already* open!
```

- `[emotion]` at paragraph or sentence start: `curious mysterious cinematic serious reflective surprised dramatic melancholic`. Untagged text is inferred (with confidence) and low-confidence guesses are flagged.
- `*word*` emphasis → a short, emotion-specific break before the word (the most reliable emphasis cue for `eleven_multilingual_v2`).
- `[pause]`, `[pause 1.5s]`, `[pause 800ms]` → `<break>` (clamped to ElevenLabs' 3s max). A pause ≥1s at a sentence end ends the segment and becomes the segment gap.
- `{written|spoken}` inline pronunciation override. Recurring names belong in `config/lexicon.json`.

## Voice director

- **Segmentation**: sentence-aware (abbreviations handled), never crosses paragraphs, ≤280 chars / ≤3 sentences, splits on emotion changes.
- **Emotion profiles** (`src/director/profiles.ts`): each defines delivery notes, a wpm range, sentence/segment/emphasis pause lengths, and *small deltas* on the identity's voice settings. Results are clamped to the identity's `guardRails`, so emotions can't push the voice out of character. Voice ID and model never change per emotion.
- **Pronunciation**: lexicon respellings (`approved` or `proposed`), and flags for proper nouns, numbers/years, acronyms, heteronyms, non-ASCII and complex words.
- **Continuity**: neighbouring segment text in the same paragraph is sent as `previousText`/`nextText`.

## TTS engine (official SDK `@elevenlabs/elevenlabs-js`)

- `textToSpeech.convert` with `seed`, `voiceSettings`, `previousText/nextText`; request id and character cost are captured from response headers.
- **Errors** are classified (`missing-key`, `auth`, `quota`, `rate-limit`, `voice-not-found`, `invalid-request`, `server`, `timeout`, `network`). Only retryable ones are retried, with exponential backoff and jitter (SDK retries are disabled so the policy is visible).
- **Cache**: content-addressed by every audio-affecting input (engine, voice, model, format, settings, text, seed, context, pipeline version). Re-running costs nothing, and editing one line regenerates one segment.
- **Regeneration**: `--regenerate s003,s005 | all | failed | rejected` creates new takes with new seeds; `--force` re-requests the same take (e.g. a corrupted file).

## Audio QC

Per take:
- **Clipping**, in three forms: full-scale sample runs; decoded overs above 0 dBFS; and flattened peaks, which catch audio clipped *before* MP3 encoding that never reaches full scale.
- **Pace** in wpm over the voiced span (directed pauses excluded), measured against the emotion's range.
- **Pauses**: unnatural long gaps, directed pauses the model skipped, and halting delivery.
- **Edge silence** at the start and end of the take.
- **Voice consistency**: cosine similarity of a 24-band long-term-average-spectrum fingerprint against the approved reference.
- **Pronunciation** (`--stt`): an ElevenLabs Scribe transcript is word-aligned against the script. It reports WER, the mismatched words, and watched lexicon or proper-noun terms.

Across segments, QC checks for loudness jumps, pace jumps between same-emotion neighbours, and timbre outliers vs. the session.

**Limits, stated plainly:** the timbre fingerprint is a *proxy* for detecting drift, not speaker verification. STT can't hear stress errors in a word it still recognises. Emotion inference is keyword-based. A human listen at step 5 is still required; QC tells you where to listen first.

## Using the output in Remotion

`audio/assembled/<name>.<engine>.timeline.json`:

```json
{ "audio": "audio/assembled/ep01.elevenlabs.wav", "fps": 30, "totalFrames": 1259,
  "segments": [{ "id": "s001", "emotion": "curious", "text": "…", "startSec": 0, "endSec": 5.1, "startFrame": 0, "endFrame": 153 }] }
```

Use `<Audio src={staticFile(...)} />` for the track and the segment frames to drive `<Sequence>`s, subtitles, character lip/gesture timing, and the emotional beat of camera moves.

## Layout

```
config/voice-identity.json   locked voice, model, base settings, guard rails, test limits, reference
config/lexicon.json          pronunciation respellings
src/director/                script → direction sheet (segmentation, emotion, pauses, pronunciation)
src/tts/                     engine (ElevenLabs + Mock), errors/retry, cache, take registry
src/qc/                      audio analysis + checks
src/pipeline/                orchestration, assembly, review page
samples/                     short test narration scripts
tests/                       vitest suite (offline)
```
