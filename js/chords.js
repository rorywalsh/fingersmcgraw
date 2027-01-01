/**
 * Basic chord detection for monophonic tunes.
 *
 * 1. Candidate triads are the major/minor triads built on the degrees of the
 *    tune's key (derived from the abcjs key signature and mode, so modal keys
 *    such as E dorian or D mixolydian work naturally).  Diminished triads are
 *    skipped in this "basic" mode.
 * 2. Each bar gets a fit score for every candidate chord: notes that belong to
 *    the triad score positively (root > third > fifth), other notes negatively,
 *    weighted by duration and metric stress.
 * 3. A small dynamic program picks one chord per bar, with a penalty for
 *    changing chord between bars so the progression stays smooth.  Short pickup
 *    bars are left unharmonized and cadence bars ending on the tonic resolve to
 *    the tonic chord.
 *
 * The chosen chord names are rendered as chord symbols above the melody.
 */

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const LETTER_PCS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const MODE_INTERVALS = {
  '': [0, 2, 4, 5, 7, 9, 11], // major / ionian
  major: [0, 2, 4, 5, 7, 9, 11],
  maj: [0, 2, 4, 5, 7, 9, 11],
  ion: [0, 2, 4, 5, 7, 9, 11],
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dor: [0, 2, 3, 5, 7, 9, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mix: [0, 2, 4, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  m: [0, 2, 3, 5, 7, 8, 10], // natural minor / aeolian
  min: [0, 2, 3, 5, 7, 8, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
  aeol: [0, 2, 3, 5, 7, 8, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  lyd: [0, 2, 4, 6, 7, 9, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  phr: [0, 1, 3, 5, 7, 8, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  loc: [0, 1, 3, 5, 6, 8, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
};

// Chord tones are nearly equally consonant against a melody note; a slight
// root > third > fifth preference is enough without letting a chord win just
// because the melody repeatedly lands on its root (e.g. Am vs D on A-A-G-A).
const CHORD_TONE_VALUES = { root: 1.0, third: 0.96, fifth: 0.92, other: -1.0 };
const TONIC_FIRST_BAR_BONUS = 0.08;
const TONIC_LAST_BAR_BONUS = 0.5; // when the final melody note is the tonic
const TONIC_LAST_BAR_SOFT_BONUS = 0.1;
const DEFAULT_CHANGE_PENALTY = 0.22;
/** Extra bonus for a final V -> I cadence in a major key. */
const FINAL_CADENCE_BONUS = 0.25;

// Modal keys (dorian, mixolydian, minor/aeolian, ...) are coloured by the
// major flat-VII chord (G in A dorian, C in D mixolydian) and rarely use the
// diatonic minor v (Em in A dorian) as a functional chord.  Nudge the scoring
// towards the idiomatic bVII and away from the weak minor v, and reward
// tonic <-> bVII motion as a modal cadence rather than treating v -> i like a
// major-key dominant cadence.
const MODAL_BVII_BONUS = 0.1;
const MODAL_V_FIT_PENALTY = -0.05;
const MODAL_BVII_TRANSITION_BONUS = 0.12;
const MODAL_V_TRANSITION_ADJUST = -0.1;

/**
 * Functional-harmony bonus for moving from one diatonic degree to another
 * (scale-degree difference modulo 7).  Root motion up a fourth / down a fifth
 * (V->I, ii->V, ...) is strongest, then up a fifth / down a fourth, thirds,
 * and steps.  The previous/next chord names do not matter, only scale degrees.
 */
const PROGRESSION_BONUS = {
  0: 0, // same chord (handled by the change penalty)
  1: 0.03, // up a step (I->ii, V->vi, VII->i in dorian, ...)
  2: 0.04, // up a third
  3: 0.16, // up a fourth / down a fifth (V->I, ii->V, I->IV, ...)
  4: 0.08, // up a fifth / down a fourth (I->V, IV->I, ...)
  5: 0.04, // down a third (I->vi, V->iii, ...)
  6: 0.03, // down a step (i->VII, ii->I, ...)
};

export function progressionBonus(
  previousChord,
  nextChord,
  bonuses = PROGRESSION_BONUS,
) {
  if (!previousChord || !nextChord) return 0;
  if (previousChord.name === nextChord.name) return 0;
  const diff = (((nextChord.degree - previousChord.degree) % 7) + 7) % 7;
  return bonuses[diff] ?? 0;
}

export function mod12(value) {
  return ((value % 12) + 12) % 12;
}

function spellPitchClass(pc, preferFlats) {
  return (preferFlats ? FLAT_NAMES : SHARP_NAMES)[mod12(pc)];
}

/** Read key root, mode, scale and spelling preference from a parsed tune. */
export function getKeyInfo(parsedTune) {
  let signature = null;
  try {
    signature = parsedTune.getKeySignature();
  } catch {
    signature = null;
  }
  const rootLetter = String(signature?.root || 'C').toUpperCase();
  const rootAcc = String(signature?.acc || '');
  let rootPc = LETTER_PCS[rootLetter] ?? 0;
  if (rootAcc === '#' || rootAcc === 'sharp') rootPc += 1;
  else if (rootAcc === 'b' || rootAcc === 'flat') rootPc -= 1;
  rootPc = mod12(rootPc);

  const modeKey = String(signature?.mode || '').trim().toLowerCase();
  const intervals = MODE_INTERVALS[modeKey] ?? MODE_INTERVALS[''];
  const scale = intervals.map((interval) => mod12(rootPc + interval));

  const preferFlats =
    rootAcc === 'b' ||
    rootAcc === 'flat' ||
    (signature?.accidentals ?? []).some((acc) => acc.acc === 'flat');

  return {
    rootPc,
    rootLetter,
    rootAcc,
    mode: modeKey || 'major',
    scale,
    preferFlats,
    tonicPc: rootPc,
  };
}

/**
 * Build the major/minor triads diatonic to the tune's key.
 * @returns {{name: string, degree: number, rootPc: number, thirdPc: number, fifthPc: number, quality: 'major'|'minor'}[]}
 */
export function getDiatonicChords(parsedTune) {
  const { scale, preferFlats } = getKeyInfo(parsedTune);
  const chords = [];
  for (let degree = 0; degree < 7; degree++) {
    const rootPc = scale[degree];
    const thirdPc = scale[(degree + 2) % 7];
    const fifthPc = scale[(degree + 4) % 7];
    const thirdGap = mod12(thirdPc - rootPc);
    const fifthGap = mod12(fifthPc - rootPc);
    let quality;
    let suffix;
    if (thirdGap === 4 && fifthGap === 7) {
      quality = 'major';
      suffix = '';
    } else if (thirdGap === 3 && fifthGap === 7) {
      quality = 'minor';
      suffix = 'm';
    } else {
      continue; // diminished/augmented triads are skipped in basic mode
    }
    chords.push({
      degree,
      name: spellPitchClass(rootPc, preferFlats) + suffix,
      rootPc,
      thirdPc,
      fifthPc,
      quality,
    });
  }
  return chords;
}

/** Length in whole-note units of one beat for a meter string like "6/8". */
export function beatUnit(meter) {
  const [numStr, denStr] = String(meter || '4/4').split('/');
  const num = Number(numStr) || 4;
  const den = Number(denStr) || 4;
  if (den === 8) {
    // Compound meters (6/8, 9/8, 12/8) beat in dotted quarters; 3/8 is one beat.
    return num % 3 === 0 ? 0.375 : 0.125;
  }
  if (den === 4) return 0.25;
  if (den === 2) return 0.5;
  if (den === 16) return 0.0625;
  return 0.25;
}

/** Length in whole-note units of a full bar for a meter string like "6/8". */
export function meterBarDuration(meter) {
  const [numStr, denStr] = String(meter || '4/4').split('/');
  const num = Number(numStr) || 4;
  const den = Number(denStr) || 4;
  return num / den;
}

function noteStress(note, beat) {
  const beatPosition = note.offset / beat;
  const nearest = Math.round(beatPosition);
  const onBeat = Math.abs(beatPosition - nearest) < 0.08;
  if (!onBeat) return 1.0;
  return nearest === 0 ? 1.5 : 1.25;
}

/** How well a chord fits the notes of one bar, in roughly [-1, 1]. */
export function chordFit(chord, bar, meter = '4/4', toneValues = CHORD_TONE_VALUES) {
  const beat = beatUnit(meter);
  let totalWeight = 0;
  let score = 0;
  for (const note of bar.notes) {
    const pc = mod12(note.midi);
    const weight = note.duration * noteStress(note, beat);
    totalWeight += weight;
    let value;
    if (pc === chord.rootPc) value = toneValues.root;
    else if (pc === chord.thirdPc) value = toneValues.third;
    else if (pc === chord.fifthPc) value = toneValues.fifth;
    else value = toneValues.other;
    score += weight * value;
  }
  return totalWeight > 0 ? score / totalWeight : -Infinity;
}

/**
 * Choose one basic chord per bar.
 *
 * @param {ReturnType<import('./abc.js').extractBars>} bars
 * @param parsedTune result of abcjs.parseOnly(abc)[0]
 * @param {{meter?: string, changePenalty?: number}} [options]
 * @returns {{byBar: (object|null)[], chords: object[], keyInfo: object}}
 */
export function detectChords(bars, parsedTune, options = {}) {
  const {
    meter = '4/4',
    changePenalty = DEFAULT_CHANGE_PENALTY,
    toneValues = CHORD_TONE_VALUES,
    progressionBonuses = PROGRESSION_BONUS,
    finalCadenceBonus = FINAL_CADENCE_BONUS,
  } = options;
  const chords = getDiatonicChords(parsedTune);
  const keyInfo = getKeyInfo(parsedTune);
  const byBar = new Array(bars.length).fill(null);

  const fullBarDuration = meterBarDuration(meter);
  // Leave a short anacrusis (pickup) bar unharmonized so the progression
  // starts on a downbeat.
  let pickupIndex = -1;
  const firstSoundingIndex = bars.findIndex((bar) => bar.totalDuration > 0);
  if (
    firstSoundingIndex !== -1 &&
    bars[firstSoundingIndex].totalDuration < fullBarDuration - 1e-6
  ) {
    pickupIndex = firstSoundingIndex;
  }

  const harmonizable = [];
  bars.forEach((bar, index) => {
    if (index === pickupIndex) return;
    if (bar.notes.length === 0 || !(bar.totalDuration > 0)) return;
    harmonizable.push({ bar, index });
  });

  if (chords.length === 0 || harmonizable.length === 0) {
    return { byBar, chords, keyInfo };
  }

  const modalKey = !['major', 'maj', 'ion', 'ionian'].includes(keyInfo.mode);
  const isTonicChord = (chord) => chord.rootPc === keyInfo.tonicPc;
  const isFlatSeven = (chord) =>
    modalKey &&
    mod12(chord.rootPc - keyInfo.tonicPc) === 10 &&
    chord.quality === 'major';
  const isMinorFive = (chord) =>
    modalKey &&
    mod12(chord.rootPc - keyInfo.tonicPc) === 7 &&
    chord.quality === 'minor';

  // fit[i][c] = fit of chord c in the i-th harmonizable bar, plus cadence nudges.
  const fits = harmonizable.map(({ bar, index }, i) => {
    const isFirst = i === 0;
    const isLast = i === harmonizable.length - 1;
    const lastNote = bar.notes[bar.notes.length - 1];
    const endsOnTonic = mod12(lastNote.midi) === keyInfo.tonicPc;
    // A bar is cadential if it is the last bar of the tune or is followed by a
    // repeat sign (end of a part).
    const nextToken = bars[index + 1]?.barToken ?? '';
    const isCadence = isLast || nextToken.includes(':');
    const chordFits = chords.map((chord) => {
      let fit = chordFit(chord, bar, meter, toneValues);
      if (isTonicChord(chord)) {
        if (isFirst) fit += TONIC_FIRST_BAR_BONUS;
        if (endsOnTonic && isCadence) fit += TONIC_LAST_BAR_BONUS;
        else if (isLast) fit += TONIC_LAST_BAR_SOFT_BONUS;
      }
      if (isFlatSeven(chord)) fit += MODAL_BVII_BONUS;
      if (isMinorFive(chord)) fit += MODAL_V_FIT_PENALTY;
      return fit;
    });
    return chordFits;
  });

  // Viterbi over bars: staying on the same chord is free, changing costs a bit.
  // Transitions also get a functional-harmony bonus by scale-degree motion.
  const lastBar = harmonizable[harmonizable.length - 1].bar;
  const lastNote = lastBar.notes[lastBar.notes.length - 1];
  const finalEndsOnTonic = mod12(lastNote.midi) === keyInfo.tonicPc;
  const finalCadenceAllowed = finalEndsOnTonic && keyInfo.mode === 'major';

  let previous = fits[0].slice();
  const back = [];
  for (let i = 1; i < harmonizable.length; i++) {
    const current = new Array(chords.length).fill(-Infinity);
    const pointers = new Array(chords.length).fill(0);
    const isFinalBar = i === harmonizable.length - 1;
    for (let c = 0; c < chords.length; c++) {
      let best = -Infinity;
      let bestPrev = 0;
      for (let p = 0; p < chords.length; p++) {
        let transition = progressionBonus(chords[p], chords[c], progressionBonuses);
        if (modalKey) {
          const fromTonic = isTonicChord(chords[p]);
          const toTonic = isTonicChord(chords[c]);
          if (
            (fromTonic && isFlatSeven(chords[c])) ||
            (isFlatSeven(chords[p]) && toTonic)
          ) {
            transition += MODAL_BVII_TRANSITION_BONUS;
          }
          if (
            (fromTonic && isMinorFive(chords[c])) ||
            (isMinorFive(chords[p]) && toTonic)
          ) {
            transition += MODAL_V_TRANSITION_ADJUST;
          }
        }
        let candidate =
          previous[p] + transition - (p === c ? 0 : changePenalty);
        // Prefer a V -> I cadence across the final two bars of a major tune.
        if (
          isFinalBar &&
          finalCadenceAllowed &&
          chords[p].degree === 4 &&
          chords[c].rootPc === keyInfo.tonicPc
        ) {
          candidate += finalCadenceBonus;
        }
        if (candidate > best) {
          best = candidate;
          bestPrev = p;
        }
      }
      current[c] = best + fits[i][c];
      pointers[c] = bestPrev;
    }
    back.push(pointers);
    previous = current;
  }

  let bestLast = 0;
  for (let c = 1; c < chords.length; c++) {
    if (previous[c] > previous[bestLast]) bestLast = c;
  }

  const chosen = new Array(harmonizable.length);
  let c = bestLast;
  for (let i = harmonizable.length - 1; i >= 0; i--) {
    chosen[i] = chords[c];
    if (i > 0) c = back[i - 1][c];
  }
  harmonizable.forEach(({ index }, i) => {
    byBar[index] = chosen[i];
  });

  return { byBar, chords, keyInfo };
}
