# Fingers McGraw

**Live site:** [https://rorywalsh.github.io/fingersmcgraw/](https://rorywalsh.github.io/fingersmcgraw/)

Search [thesession.org](https://thesession.org) for traditional tunes and view
their sheet music with automatically generated **right-hand piano fingering** and
**basic chord symbols**. Fingerings come from a bundled **Lumikey Transformer**
model by default (running locally in the browser with ONNX Runtime Web), with the
built-in scale-aware Viterbi heuristic as an alternative and fallback.

## Run it

```sh
npm start
# open http://localhost:8080
```

There is no build step and the app has no runtime dependencies. `vendor/` holds
abcjs, the Lumikey ONNX model and the ONNX Runtime Web WASM files (single-threaded
build, no cross-origin isolation needed). `server.mjs` is a tiny zero-dependency
static file server (any static file server works — ES modules require `http://`,
not `file://`; `.wasm` must be served as `application/wasm`).

To run the tests you need the `abcjs` dev dependency installed:

```sh
npm install
npm test
```

## Install on your phone (PWA)

Fingers McGraw is an installable Progressive Web App (`manifest.webmanifest`,
`sw.js`, `icons/`):

- On **Android/Chrome**: open the site and use **Install app** (the header
  button appears when the browser fires `beforeinstallprompt`) or the browser
  menu → *Install app*.
- On **iPhone/iPad Safari**: tap **Share → Add to Home Screen** (the app shows
  an *Install app* hint explaining this). It launches standalone with the
  theme colour and safe-area insets for the notch/status bar.
- **HTTPS is required** for installation and service workers (localhost is
  exempt). The app is fully static with relative paths, so deploy the folder to
  any HTTPS static host (GitHub Pages, Netlify, Cloudflare Pages, …) — or use a
  tunnel/local HTTPS certificate for LAN testing on a phone.

Offline behaviour: the service worker precaches the app shell (HTML, CSS, JS,
abcjs, icons) and runtime-caches the Lumikey ONNX model, ONNX Runtime WASM and
previously viewed thesession.org JSON responses on first use. After visiting a
tune online once, it opens offline with the AI fingering engine too. Tunes can
also be saved on-device with the **☆ Save** button; they appear under **Saved
tunes** in the sidebar, grouped by tune type (reels, jigs, hornpipes, …), and
keep their own copy of the tune data so they reopen offline. Each saved-tune
type group has a **▶ Play** button: it shuffles that group, plays every tune
three times through in turn without repeating a tune, then stops. On mobile the
Tunes tab stays visible and the currently playing tune is highlighted (`♪`) so
it can be used as a practice backing track; switching to Sheet renders the
current tune. The saved-tunes panel also has **Export zip** / **Import zip**:
export downloads a tunebook zip with one legacy-style ABC `.txt` file per saved
tune, and import reads a zip of ABC `.txt` files (stored or deflated entries,
including zips from the older tunebook software), adding new tunes with local
IDs and skipping duplicates by name + type. Bump `VERSION`
in `sw.js` when changing shell assets so clients pick up
the update. The footer's **Update app** link checks for a new service worker from
inside the installed app and reloads once the new version has activated.

Dynamic mobile layout (≤ 860 px):

- A sticky **Tunes / Sheet** tab bar replaces the desktop two-column layout;
  opening a tune automatically switches to **Sheet**, and the header search
  box hides to leave room for the music.
- The sheet music renders at a minimum of 600 px inside a horizontally
  pan-scrollable card, so notes and fingerings stay legible on a phone rather
  than shrinking to fit.
- Controls use larger touch targets, safe-area padding (`viewport-fit=cover`)
  and `100dvh` sizing; in standalone mode the install button is hidden.

## How it works

1. **Search** — queries the public thesession.org JSON API
   (`/tunes/search?q=…&format=json`). The API sends `Access-Control-Allow-Origin: *`,
   so the browser can call it directly with no proxy.
2. **Load a tune** — fetches `/tunes/{id}?format=json`, which returns the tune's
   type, key and a list of user-contributed settings (ABC melody bodies).
3. **Build ABC** — prepends the missing header (`X:`, `T:`, `M:` from the tune type,
   `L:1/8`, `K:` converted from e.g. `Edorian` → `E dor`) and turns thesession's `!`
   line breaks into newlines.
4. **Parse the melody** — `abcjs.parseOnly` gives every note's staff position,
   accidental, duration and character offset. MIDI pitch numbers are computed using
   the key signature (so `F` in E dorian becomes F♯, `=c` becomes C♮, etc.). Rests and
   grace notes are ignored; for chords the top note is used.
5. **Generate fingering** — the **Engine** select in the tune header chooses
   between the **AI model (Lumikey)** (default, `js/lumikey.js`) and the
   **built-in heuristic** (`js/fingering.js`). See below for both. The ONNX model
   and WASM runtime are loaded lazily on first use and cached in the page.
6. **Generate basic chords** — see below.
7. **Render sheet music** — finger numbers are injected into the ABC as
   above/below annotations (`"^3"` / `"_3"`), chord symbols as `"Em"` etc., and
   drawn with abcjs. Chord symbols sit above the staff, so fingerings move below
   the notes while chords are shown. The original tune ABC is left untouched, so
   you can also show the bare sheet with everything switched off.

## Fingering engines in the app

### AI model (Lumikey) — default

`js/lumikey.js` runs `@lumikey/piano-fingering-model`'s right-hand transformer
directly in the browser:

- `vendor/models/fingering_transformer_right.onnx` (489 KB, MIT) is the model;
  `vendor/ort/` contains the minimal ONNX Runtime Web 1.20.1 WASM build
  (`ort.wasm.min.mjs`, `ort-wasm-simd-threaded.{mjs,wasm}`, ~11 MB, MIT).
- Notes are converted to `{ note, time, duration }` tokens at 120 bpm (the
  model is time-relative); the 26×5 token window is built exactly as in the
  npm package (previous finger state, current note, 20-note lookahead).
- Inference is sequential per note with `ort.env.wasm.numThreads = 1`, so no
  SharedArrayBuffer / COOP-COEP headers are required. On a typical tune the
  first call (including loading the runtime and model) takes ~0.3 s and
  subsequent tunes ~40 ms.
- The Engine select switches between **AI model (Lumikey)** and **Built-in
  heuristic**; if the model or runtime fails to load, the app automatically
  falls back to the built-in heuristic and notes "(built-in fallback)" in the
  meta line. The "N hand shifts" stat only applies to the built-in engine.
- The vendored model and runtime are credited in `vendor/NOTICE.md`.

### Built-in heuristic

`js/fingering.js` chooses fingerings with dynamic programming (Viterbi) over
`(hand position, finger)` states, followed by a small second pass for repeated
bars. It is instant, needs no model assets, and remains available as an engine
option and fallback.

- **Hand positions come in three shapes**, built from the tune's scale for every
  scale anchor (the thumb's key):
  - **five-finger**: five consecutive scale notes, fingers 1–5 (e.g. G major
    `[G A B C D]`);
  - **open**: fingers 1-2-3 plus 4 stretched to the fifth and 5 to the seventh
    (e.g. E dorian `[E F# G B D]`, so `E B E d E B E` becomes
    `1 4 1 5 1 4 1` with the thumb anchored on E and no hand-hopping);
  - **triad**: fingers 1-2-3 on the root, third and fifth of the diatonic triad
    plus 4-5 on the next scale notes (e.g. D major `[D F# A B C#]`, so `A F# D`
    becomes `3 2 1` and `D F# A` becomes `1 2 3`).
  Chromatic notes outside the scale can still be reached with a stretch penalty.
- **Costs**: stretch (up to 2 semitones), hand shift (base + distance, discounted
  for longer notes; the distance cost is low because thumb-under/finger-over
  shifts of a 4th or 5th are normal), a **one-note excursion penalty** when a
  shift is followed immediately by a shift back, and a **reshape cost** for
  changing template at the same anchor (kept high so the search does not flip
  shapes on every note).
- Inside one position fingers may not cross: ascending notes must use increasing
  fingers, descending notes decreasing fingers. Repeated notes may reuse the same
  finger.
- **Thumb-under preference**: on a stepwise ascending shift, landing on finger 1
  is preferred (C major `1 2 3 1 2 3 4 5`, E dorian `1 2 3 1 2 3 4 5`).
- **Finger 5**: discouraged on a note followed by a higher pitch (it is a peak
  finger), and given a small extra finger-effort cost; finger 4 on a black key is
  only mildly penalised.
- **Consistency pass**: if bar note counts and section ids are supplied (the app
  passes them from the parsed tune), identical bars within the same section are
  compared with their first occurrence and a small penalty is added for using
  different fingers on the repeat. Repeated bars in different parts are not
  forced to match, since they may legitimately be approached from a different
  hand position.

### Is it "right"?

Much better than the original fixed major-shape model, but still a heuristic.
These tunes are almost all **single-line melodies** (no polyphony, no left hand),
which makes automatic fingering far more tractable than general piano music.

On the Drowsy Maggie reference screenshots in this repo
(`drowsy_magee_good.png` vs `drowsy_magee_bad.png`), the previous algorithm
matched the reference on 62/87 notes (71%); the current one matches 71/87 (82%),
including the `E B E d E B E` pedal figure (`1 4 1 5 1 4 1`), the scalar run
(`1 2 3 4 5 3 4 2`) and the arpeggio endings (`3 2 3 4 5 3 2 1`), while cutting
hand shifts from 16 to 12.

Caveats:

- A tune usually has several equally valid fingerings, and the DP picks the
  lowest-cost one, which may differ from what a teacher would choose in a tricky
  spot (awkward leaps, unusual modes, ornamental runs, fast repeated figures).
- The cost weights are hand-tuned, not learned from a corpus of annotated
  fingerings.
- Hand position changes are invisible in the output — only the finger numbers are
  shown — so a pianist may need a moment to work out where the hand shifts.
- Tunes with malformed or unusual ABC on thesession.org (inline meter changes,
  non-standard repeat markers, text fragments) may render with quirks. abcjs
  renders them anyway; they are not caused by the fingering pass.

Treat the numbers as a good first draft. For higher accuracy you could add manual
overrides (click a number to cycle 1–5), or use a dedicated piano-fingering
system instead of this in-browser heuristic — see the options below.

### Existing piano-fingering frameworks

There is no drop-in browser library, but there are several off-the-shelf options
if you are willing to add a backend or run a model:

- **PianoPlayer** (`marcomusy/pianoplayer`, Python, MIT) — a beam-search
  optimizer that minimises finger speed with a physical hand model, including
  posture memory, hand-size presets and black-key bias. Works on MusicXML / MIDI /
  PIG inputs and is pip-installable (`pip install pianoplayer`). This is the most
  practical turnkey option; it would need a small Python service or pre-generated
  fingerings.
- **Kanma/piano-fingering** (Python) — earlier beam-search generator that
  minimises finger movement from MIDI/MusicXML scores.
- **Parncutt rules / variable-neighbourhood search / HMM / neural models** —
  research-grade approaches with published code, e.g. the PIG Dataset benchmark
  (HMM/DNN fingering estimation), Ramoneda & Nakamura's autoregressive piano
  fingering models, and Balliauw et al.'s variable-neighbourhood search. These
  are trained/evaluated mostly on Classical piano scores (polyphonic, both hands)
  and are heavier to integrate.
- Two npm packages appeared recently — `@pianomg/fingering` (rule-based, aimed
  at beginner scores) and `@lumikey/piano-fingering-model` (Transformer model) —
  but they are very new/small; inspect their code and licences before relying on
  them.

### Comparing fingerings with other systems

Two external comparison systems are wired into `npm run compare`:

- **Lumikey Transformer** (default) — `@lumikey/piano-fingering-model`
  (MIT, ONNX transformer trained to predict right/left-hand fingerings; runs
  locally in Node via `onnxruntime-node`). Installed under `tools/node_modules`
  from `tools/package.json`.
- **PianoPlayer** — `marcomusy/pianoplayer` (Python, MIT), installed in the
  project's `.venv`; invoked through `tools/pianoplayer_runner.py`.

```sh
# one-time setup (already done in this checkout)
npm run setup:compare

# compare with the Lumikey Transformer (default)
npm run compare -- 27
npm run compare -- "The Kesh" "Cooley's"
npm run compare -- 55 --setting 2

# compare with PianoPlayer, or with both systems side by side
npm run compare -- 27 --system pianoplayer --hand-size L
npm run compare -- 27 --system all --depth 7
npm run compare -- 27 --json
```

Each command prints a bar-by-bar table (notes, our fingers, the other system's
fingers, matches) plus an overall agreement percentage. Other options:
`--setting N`, `--hand-size XXS|XS|S|M|L|XL|XXL` (PianoPlayer),
`--depth 5..9` (PianoPlayer), `--json`. Set `FINGERS_MCGRAW_PYTHON` to use a
different Python with `pianoplayer` installed.

Example results on **Drowsy Maggie** (setting 1, E dorian, 87 notes) against
the blue-number reference screenshot (`drowsy_magee_good.png`):

| System | Agreement with reference screenshot |
|---|---|
| **Lumikey Transformer** (default app engine) | **74/87 (85.1%)** |
| Built-in heuristic (app alternative) | 71/87 (81.6%) |
| PianoPlayer (hand M) | 64/87 (73.6%) |
| smart-piano-fingering (woman profile, tested externally) | 48/87 (55.2%) |

Built-in heuristic vs Lumikey on other tunes: The Kesh 51.8%, Cooley's 63.5%,
Morrison's 65.9%, The Sally Gardens 59.5%, The Butterfly 58.9%, Planxty Irwin
72.4%, The Banshee 39.7%. The transformer is the strongest independent system
we have found for this repertoire: on Drowsy Maggie it picks the exact
reference fingering in bars 1, 2, 5, 6, 9, 10 and 11 (`1415141 1514212 1415141
42345321 553242 12345342 141353 21234121 353242 12345342 53423143 21234212`),
and its bar-7 choice `141353` is closer to the reference than the built-in
heuristic's `134353`. Both still miss the reference's odd bar-7 `142142`.

Other alternatives surveyed but not wired in: **smart-piano-fingering**
(MuseScore QML plugin with an extractable JS core, scale/arpeggio knowledge and
hand-size profiles, GPL-3.0; its JS core can be run from Node as in
`tests/lib.js`), `@ac-kit/media-piano-fingering` (Parncutt-style
dynamic-programming npm package; needs `Float16Array`, so newer Node/browser),
`@pianomg/fingering` (beginner-oriented Viterbi package, MusicXML input), and
research models such as Ramoneda & Nakamura's autoregressive/RL piano-fingering
networks. PianoPlayer optimises finger-travel speed for classical scores and
disagrees heavily on modal fiddle tunes; treat all of these as second opinions
rather than ground truth.

`kesh_pianoplayer.png` in the repo root is a rendered sheet-music image of
PianoPlayer's fingering for The Kesh jig (setting 1, hand size M).

## Playback

The **Play / Stop** button in the tune header plays the melody with a small
built-in Web Audio synthesizer (`js/playback.js`) — no samples or dependencies:

- **Harp voice**: Karplus-Strong plucked-string synthesis rendered to cached
  buffers per pitch. Each note starts with a soft, filtered finger-pluck burst
  and rings through a tuned fractional-delay loop with gentle damping so upper
  harmonics fade faster than the fundamental. Lower strings ring longer, notes
  are panned slightly by register, and a soft sub-bass sine an octave below
  adds weight (all baked into cached stereo buffers). A quiet pair of filtered
  echo taps adds a little room warmth at very low CPU cost.
- Notes are scheduled from the parsed bar structure, so rests and tuplets keep
  their timing. Simple repeats (`|: … :|`, including basic first/second endings)
  are expanded and played twice; pickups are included.
- **Tempo** select in the header (80–180 BPM, default ♩ = 120) sets playback
  speed. Changing it while playing takes effect immediately: playback restarts
  from the current musical position at the new tempo (a currently sounding long
  note is kept with its remaining duration).
- Playback stops automatically when the tune or setting changes, when **Stop**
  is clicked, or when the page is unloaded.

## Basic chords

`js/chords.js` adds basic chord symbols above the melody. Use the **Show chords**
checkbox in the tune header (on by default). Chord symbols sit above the staff,
so while they are shown the fingering switches to below the notes.

How the chords are chosen:

1. **Candidate chords** are the major and minor triads built on the seven degrees
   of the tune's key, derived from the ABC key signature and mode. This handles
   modal tunes (e.g. E dorian gives Em, F#m, G, A, Bm, D) and flat/sharp spelling
   (`Bb` vs `A#`). Diminished triads are skipped in this basic mode.
2. **Bar scoring** — for every bar, each candidate is scored against the melody
   notes: chord tones score positively (root 1.0, third 0.96, fifth 0.92 — close
   to equal, since a melody note can sit on any chord tone) and non-chord tones
   negatively, weighted by note duration and metric stress (beat 1 and other
   beat starts count more, including compound 6/8, 9/8, 12/8 beats). Keeping
   chord-tone weights close stops a chord like Am winning on `A-A-G-A` over D
   just because A is its root.
3. **Functional-harmony Viterbi** — one chord per bar is chosen by dynamic
   programming. Changing chord costs `changePenalty`, while transitions get a
   bonus based on scale-degree root motion: up a fourth / down a fifth is
   strongest (`V→I`, `ii→V`, `I→IV`), then up a fifth (`I→V`), thirds and steps.
   In major keys a final `V→I` cadence across the last two bars gets an extra
   bonus (when the tune ends on the tonic) — e.g. `D→G` in G major. Short pickup
   bars are left unharmonized, and a cadence bar ending on the tonic resolves to
   the tonic chord. In modal keys the major flat-VII chord is favoured over the
   weak diatonic minor v, so A dorian passages tend to use `Am–G` rather than
   `Am–Em` (and the tonic ↔ flat-VII move gets a modal cadence bonus).
4. **Existing chord symbols** in a thesession.org setting (some user-contributed
   ABC already includes them, even several per bar) are kept as-is rather than
   duplicated.

Example: The Kesh (G major, 6/8) is now harmonised as
`G D G G | G D G G | G Em G D | G G G G` — bar 12 `ABA AGA` is `D` (not Am,
which repeated-A scoring used to pick), and the last four bars are all G.

Why not an external chord framework? Audio chord recognisers (Chordino,
madmom, autochord, Chordify) expect audio/chroma and are not applicable to
monophonic ABC melodies; `music21`'s `chordify`/harmony tools analyse existing
polyphony rather than harmonising a melody; melody-harmonisation research
(template matching, HMMs with functional harmony, BiLSTM/MTHarmonizer on the
Hooktheory pop lead-sheet datasets, e.g. Yeh et al. 2020) is trained on
pop/classical lead sheets rather than Irish traditional music. The functional
transition model above borrows the HMM/functional-harmony ideas; a future
data-driven step would be to estimate transition probabilities from thesession
settings that already contain chord symbols.

Chord honesty: this is still a one-triad-per-bar sketch and ignores chord
inversions, sevenths, secondary dominants, slash chords and mid-bar chord
changes.

## Project layout

```
index.html              page shell (PWA meta, mobile tabs, install UI)
manifest.webmanifest    PWA manifest (standalone, icons)
sw.js                   service worker (app shell + runtime offline caching)
icons/                  app icons (SVG source + 180/192/512 PNGs)
css/styles.css          responsive/mobile styles, safe areas, print layout
js/app.js               search, tune loading, UI state, abcjs rendering
js/abc.js               thesession key/meter → ABC, MIDI extraction, bars, annotations
js/fingering.js         scale-aware dynamic-programming right-hand fingering (built-in)
js/lumikey.js           browser wrapper for the Lumikey ONNX fingering model
js/playback.js          repeat expansion + Web Audio Karplus-Strong harp synth
js/chords.js            basic chord detection
vendor/abcjs-basic-min.js
vendor/ort/             ONNX Runtime Web WASM build (MIT)
vendor/models/          Lumikey right-hand ONNX model (MIT)
vendor/NOTICE.md        third-party licenses
server.mjs              zero-dependency static server
tools/compare.mjs       CLI: compare our fingering with Lumikey / PianoPlayer
tools/pianoplayer_runner.py  Python bridge for PianoPlayer
tools/package.json      comparison-tool dependencies (Lumikey ONNX model)
test/                   node:test unit tests
```

## Ideas for later

- Manual finger / chord editing (click a finger number to cycle 1–5).
- Richer chords (sevenths, inversions, more than one chord per bar) or optional
  left-hand accompaniment patterns.
- Optional Python backend using PianoPlayer for comparison/override.
- Audio preview (abcjs synth).
- Persisting last search or a practice list.
- Fingering for ornaments (rolls, cuts, grace notes) instead of skipping them.

## Credits

Tune data from [thesession.org](https://thesession.org). Sheet music rendered with
[abcjs](https://abcjs.net).
