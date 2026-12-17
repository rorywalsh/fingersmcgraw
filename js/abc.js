/**
 * Helpers for turning a thesession.org tune/setting into ABC notation that
 * abcjs can render, extracting MIDI note data from the parsed tune, and
 * injecting fingering annotations back into the ABC text.
 */

const TYPE_METERS = {
  reel: '4/4',
  hornpipe: '4/4',
  barndance: '4/4',
  strathspey: '4/4',
  highland: '4/4',
  march: '4/4',
  'set dance': '4/4',
  'long dance': '4/4',
  other: '4/4',
  jig: '6/8',
  'double jig': '6/8',
  slide: '12/8',
  'slip jig': '9/8',
  polka: '2/4',
  waltz: '3/4',
  mazurka: '3/4',
  'three-two': '3/2',
  air: '4/4',
};

const MODE_SUFFIX = {
  major: '',
  ionian: '',
  '': '',
  modal: '',
  dorian: 'dor',
  mixolydian: 'mix',
  minor: 'm',
  aeolian: 'm',
  lydian: 'lyd',
  phrygian: 'phr',
  locrian: 'loc',
};

export function meterForType(type) {
  return TYPE_METERS[String(type || '').toLowerCase()] ?? '4/4';
}

/** Convert a thesession.org key such as "Edorian" or "F#minor" to ABC key syntax. */
export function abcKey(sessionKey) {
  const match = /^([A-G][#b]?)(.*)$/.exec(String(sessionKey || 'D').trim());
  if (!match) return 'D';
  const root = match[1];
  const mode = match[2].toLowerCase();
  if (mode === 'minor' || mode === 'aeolian') return `${root}m`;
  const suffix = MODE_SUFFIX[mode] ?? '';
  return suffix ? `${root} ${suffix}` : root;
}

/** Human-friendly key name for the UI, e.g. "Edorian" -> "E dorian". */
export function formatKeyName(sessionKey) {
  const match = /^([A-G][#b]?)(.*)$/.exec(String(sessionKey || '').trim());
  if (!match) return String(sessionKey || '');
  const mode = match[2].toLowerCase();
  return mode && mode !== 'major' ? `${match[1]} ${mode}` : match[1];
}

/** Build a complete, standalone ABC document for a tune setting. */
export function buildAbc(name, type, setting) {
  const title = String(name || 'Untitled').replace(/[\r\n]+/g, ' ').trim();
  const meter = meterForType(type);
  const body = String(setting?.abc || '')
    .replace(/\r\n?/g, '\n')
    // thesession.org uses "!" as a line break in tune bodies
    .replace(/!/g, '\n')
    .trim();
  return [
    'X:1',
    `T:${title}`,
    `M:${meter}`,
    'L:1/8',
    `K:${abcKey(setting?.key)}`,
    body,
    '',
  ].join('\n');
}

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const LETTER_SEMITONES = [0, 2, 4, 5, 7, 9, 11];
const ACCIDENTAL_SEMITONES = {
  sharp: 1,
  flat: -1,
  natural: 0,
  dblsharp: 2,
  flatflat: -2,
};

/**
 * Convert an abcjs pitch object (diatonic staff position + accidental info)
 * to a MIDI note number, taking the key signature into account.
 */
export function pitchToMidi(pitch, keyAccidentals) {
  const pos = pitch.pitch;
  const letterIndex = ((pos % 7) + 7) % 7;
  const octave = 4 + Math.floor(pos / 7);
  const letter = LETTERS[letterIndex];
  const base = 12 * (octave + 1) + LETTER_SEMITONES[letterIndex];
  let accidental;
  if (pitch.accidental != null && pitch.accidental in ACCIDENTAL_SEMITONES) {
    accidental = ACCIDENTAL_SEMITONES[pitch.accidental];
  } else {
    accidental = keyAccidentals[letter] ?? 0;
  }
  return base + accidental;
}

/** Build a letter -> semitone accidental map from abcjs's key signature. */
export function keyAccidentalsFrom(parsedTune) {
  const map = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  let signature;
  try {
    signature = parsedTune.getKeySignature();
  } catch {
    signature = null;
  }
  for (const acc of signature?.accidentals ?? []) {
    const letter = String(acc.note || '').toUpperCase();
    if (letter in map) {
      map[letter] = ACCIDENTAL_SEMITONES[acc.acc] ?? 0;
    }
  }
  return map;
}

/** Return the flattened first (melody) voice elements of a parsed tune. */
function firstVoiceElements(parsedTune) {
  const elements = [];
  for (const line of parsedTune?.lines ?? []) {
    if (!line.staff || line.staff.length === 0) continue;
    const voice = line.staff[0].voices?.[0];
    if (voice) elements.push(...voice);
  }
  return elements;
}

/**
 * Split a parsed tune into bars.  Each bar contains the bar token that
 * precedes it in the ABC source (e.g. "|:", "|", ":|2" or "" for a pickup),
 * its sounding notes and its total duration (including rests).
 *
 * `lineIndex` is the parsed music line (0-based) the bar's notes appear on;
 * the app uses it to keep consistency between repeated bars within a part
 * without forcing identical fingerings across different parts of a tune.
 *
 * @param parsedTune result of abcjs.parseOnly(abc)[0]
 * @param {string} [abc] the ABC source the tune was parsed from
 * @returns {{barToken: string, lineIndex: number, notes: {midi: number, duration: number, offset: number, startChar: number}[], totalDuration: number}[]}
 */
export function extractBars(parsedTune, abc = '') {
  if (!parsedTune) return [];
  const keyAccidentals = keyAccidentalsFrom(parsedTune);
  const bars = [];
  let musicLine = -1;
  let current = { barToken: '', lineIndex: 0, notes: [], totalDuration: 0 };

  for (const line of parsedTune.lines ?? []) {
    if (!line.staff || line.staff.length === 0) continue;
    const voice = line.staff[0].voices?.[0];
    if (!voice) continue;
    musicLine += 1;

    for (const element of voice) {
      if (element.el_type === 'bar') {
        bars.push(current);
        const token = abc
          ? String(abc.slice(element.startChar, element.endChar)).replace(/\s+/g, ' ').trim()
          : '';
        current = {
          barToken: token || '|',
          lineIndex: musicLine,
          notes: [],
          totalDuration: 0,
        };
        continue;
      }
      if (element.el_type !== 'note') continue;

      current.lineIndex = musicLine;
      const duration = element.duration ?? 0.125;
      if (!element.rest && element.pitches && element.pitches.length > 0) {
        const midis = element.pitches.map((p) => pitchToMidi(p, keyAccidentals));
        current.notes.push({
          midi: Math.max(...midis),
          duration,
          offset: current.totalDuration,
          startChar: element.startChar,
        });
      }
      current.totalDuration += duration;
    }
  }
  bars.push(current);
  return bars;
}

/**
 * Extract the sounding melody notes from an abcjs-parsed tune.
 * Rests and grace notes are ignored; for chords the highest pitch is used.
 *
 * @param parsedTune result of abcjs.parseOnly(abc)[0]
 * @returns {{midi: number, duration: number, startChar: number}[]}
 */
export function collectNotes(parsedTune) {
  return extractBars(parsedTune).flatMap((bar) =>
    bar.notes.map(({ midi, duration, startChar }) => ({ midi, duration, startChar })),
  );
}

/** True when the tune body itself already contains chord symbols. */
export function hasChordSymbols(parsedTune) {
  for (const element of firstVoiceElements(parsedTune)) {
    if (element.el_type !== 'note' || !Array.isArray(element.chord)) continue;
    if (element.chord.some((entry) => entry && entry.position === 'default')) {
      return true;
    }
  }
  return false;
}

/**
 * Insert annotations into an ABC string.
 *
 * @param {string} abc
 * @param {{startChar: number}[]} notes from collectNotes() for the same ABC
 * @param {(number|null|undefined)[]} fingers finger numbers aligned with notes
 * @param {'above'|'below'} [position] where finger numbers go
 * @param {(string|null|undefined)[]|null} [chordSymbols] optional chord names
 *   aligned with notes; each is written as a chord symbol above the staff
 */
export function annotateAbc(
  abc,
  notes,
  fingers,
  position = 'above',
  chordSymbols = null,
) {
  const prefix = position === 'below' ? '_' : '^';
  // Insert from the end so earlier character offsets stay valid.
  const order = notes
    .map((_, index) => index)
    .sort((a, b) => notes[b].startChar - notes[a].startChar);
  let result = abc;
  for (const index of order) {
    const finger = fingers?.[index];
    const chord = chordSymbols?.[index];
    if (!finger && !chord) continue;
    const at = notes[index].startChar;
    let insertion = '';
    if (chord) insertion += `"${chord}"`;
    if (finger) insertion += `"${prefix}${finger}"`;
    result = result.slice(0, at) + insertion + result.slice(at);
  }
  return result;
}
