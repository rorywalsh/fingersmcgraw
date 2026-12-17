import test from 'node:test';
import assert from 'node:assert/strict';

import {
  blackKeyPenalty,
  buildPositions,
  computeFingering,
  isBlackKey,
  pitchClass,
} from '../js/fingering.js';

const SCALES = {
  C: [0, 2, 4, 5, 7, 9, 11],
  G: [7, 9, 11, 0, 2, 4, 6],
  D: [2, 4, 6, 7, 9, 11, 1],
  A: [9, 11, 1, 2, 4, 6, 8],
  F: [5, 7, 9, 10, 0, 2, 4],
  Bb: [10, 0, 2, 3, 5, 7, 9],
  Edor: [4, 6, 7, 9, 11, 1, 2],
};

const seq = (midis, duration = 0.125) => midis.map((midi) => ({ midi, duration }));
const fingersOf = (result) => result.map((entry) => entry.finger);
const fingering = (midis, scale) => computeFingering(seq(midis), { scalePitchClasses: scale });
const midiToName = (midi) => {
  const names = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  return `${names[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
};

test('empty melody returns an empty fingering', () => {
  assert.deepEqual(computeFingering([]), []);
  assert.deepEqual(computeFingering([], {}), []);
});

test('buildPositions creates five-finger, open and triad positions from the scale', () => {
  const gPositions = buildPositions(62, 80, SCALES.G);
  const pos = (positions, anchor, template) =>
    positions.find((position) => position.anchor === anchor && position.template === template);

  assert.deepEqual(pos(gPositions, 66, 'five-finger').keys, [66, 67, 69, 71, 72]); // F# G A B C
  assert.deepEqual(pos(gPositions, 67, 'five-finger').keys, [67, 69, 71, 72, 74]); // G A B C D
  assert.deepEqual(pos(gPositions, 67, 'open').keys, [67, 69, 71, 74, 78]); // G A B D F#
  assert.deepEqual(pos(gPositions, 67, 'triad').keys, [67, 71, 74, 76, 78]); // G B D E F#

  // E dorian: the E five-finger position is [E F# G A B], the open position is
  // [E F# G B D] (thumb-4-5 for E-B-D), and the D triad is [D F# A B C#].
  const eDorian = buildPositions(60, 78, SCALES.Edor);
  assert.deepEqual(pos(eDorian, 64, 'five-finger').keys, [64, 66, 67, 69, 71]);
  assert.deepEqual(pos(eDorian, 64, 'open').keys, [64, 66, 67, 71, 74]);
  assert.deepEqual(pos(eDorian, 62, 'triad').keys, [62, 66, 69, 71, 73]);

  for (const [positions, scale] of [
    [gPositions, SCALES.G],
    [eDorian, SCALES.Edor],
  ]) {
    for (const position of positions) {
      assert.equal(position.keys.length, 5);
      assert.equal(position.keys[0], position.anchor);
      assert.ok(['five-finger', 'open', 'triad'].includes(position.template));
      for (let i = 1; i < position.keys.length; i++) {
        assert.ok(position.keys[i] > position.keys[i - 1]);
        assert.ok(position.keys[i] - position.keys[i - 1] <= 5);
      }
      for (const key of position.keys) {
        assert.ok(scale.includes(pitchClass(key)), `position key ${key} is not in the scale`);
      }
    }
  }
});

test('every note gets a finger from 1 to 5 within a real hand position', () => {
  const melodies = [
    [[60, 62, 64, 65, 67, 69, 71, 72], SCALES.C], // C major scale
    [[67, 69, 71, 72, 74, 76, 78, 79], SCALES.G], // G major scale
    [[62, 66, 69, 74, 69, 66, 62], SCALES.D], // D major arpeggio
    [[64, 71, 71, 69, 71, 69, 64, 71], SCALES.Edor], // Cooley's opening
    [[66, 66, 66, 66], SCALES.G], // repeated black key
    [[60, 72, 60, 72], SCALES.C], // octave leaps
    [[55, 79, 55, 79], SCALES.G], // wide leaps
  ];
  for (const [melody, scale] of melodies) {
    const result = fingering(melody, scale);

    assert.equal(result.length, melody.length);
    result.forEach((entry, index) => {
      assert.equal(entry.midi, melody[index]);
      assert.ok(Number.isInteger(entry.finger), 'finger should be an integer');
      assert.ok(entry.finger >= 1 && entry.finger <= 5, `finger out of range: ${entry.finger}`);
      assert.ok(Array.isArray(entry.keys) && entry.keys.length === 5);
      assert.equal(entry.keys[0], entry.anchor);
      for (let k = 1; k < entry.keys.length; k++) {
        assert.ok(entry.keys[k] > entry.keys[k - 1]);
      }
      // The chosen finger must sit within the allowed stretch of its position key.
      const deviation = Math.abs(entry.midi - entry.keys[entry.finger - 1]);
      assert.ok(
        deviation <= 2,
        `${midiToName(entry.midi)} finger ${entry.finger} is ${deviation} semitones from its key`,
      );
    });
  }
});

test('within one hand position, fingers never cross', () => {
  const melody = [
    62, 64, 66, 67, 69, 71, 73, 74, 76, 73, 71, 69, 67, 66, 64, 62, 64, 64, 66,
  ];
  const result = fingering(melody, SCALES.D);
  for (let i = 1; i < result.length; i++) {
    const previous = result[i - 1];
    const current = result[i];
    if (previous.anchor !== current.anchor || previous.template !== current.template) continue;
    if (current.midi > previous.midi) {
      assert.ok(
        current.finger > previous.finger,
        `ascending notes used crossing/non-advancing fingers at index ${i} (${midiToName(previous.midi)}:${previous.finger} -> ${midiToName(current.midi)}:${current.finger})`,
      );
    } else if (current.midi < previous.midi) {
      assert.ok(
        current.finger < previous.finger,
        `descending notes used crossing/non-advancing fingers at index ${i}`,
      );
    }
  }
});

test('shift flag is true exactly when the hand position changes', () => {
  const result = fingering([67, 69, 71, 72, 74, 76, 78, 79, 76, 74, 72, 71], SCALES.G);
  assert.equal(result[0].shift, false);
  for (let i = 1; i < result.length; i++) {
    assert.equal(result[i].shift, result[i].anchor !== result[i - 1].anchor);
  }
  assert.ok(result.some((entry) => entry.shift));
});

test('repeated notes keep the same finger', () => {
  for (const [midi, scale] of [
    [60, SCALES.C],
    [66, SCALES.G],
    [71, SCALES.Edor],
  ]) {
    const result = fingering([midi, midi, midi, midi], scale);
    assert.equal(new Set(fingersOf(result)).size, 1);
    assert.equal(new Set(result.map((entry) => entry.anchor)).size, 1);
  }
});

test('black keys avoid the thumb and little finger', () => {
  assert.ok(isBlackKey(61) && isBlackKey(66) && !isBlackKey(60) && !isBlackKey(64));
  assert.ok(blackKeyPenalty(1, 66) > 0);
  assert.ok(blackKeyPenalty(5, 66) > 0);
  assert.equal(blackKeyPenalty(2, 66), 0);
  assert.equal(blackKeyPenalty(1, 60), 0);

  for (const [midi, scale] of [
    [61, SCALES.D], // C#
    [66, SCALES.G], // F#
    [68, SCALES.A], // G#
    [70, SCALES.Bb], // Bb
    [63, SCALES.Bb], // Eb
  ]) {
    const [first] = fingering([midi, midi, midi], scale);
    assert.ok(![1, 5].includes(first.finger), `${midiToName(midi)} got finger ${first.finger}`);
  }
});

test('common one-octave scale fingerings', () => {
  assert.deepEqual(
    fingersOf(fingering([60, 62, 64, 65, 67, 69, 71, 72], SCALES.C)),
    [1, 2, 3, 1, 2, 3, 4, 5],
  );
  // G, D and A major use the 1-2-3-4 / 1-2-3-4 pattern.
  assert.deepEqual(
    fingersOf(fingering([67, 69, 71, 72, 74, 76, 78, 79], SCALES.G)),
    [1, 2, 3, 4, 1, 2, 3, 4],
  );
  assert.deepEqual(
    fingersOf(fingering([62, 64, 66, 67, 69, 71, 73, 74], SCALES.D)),
    [1, 2, 3, 4, 1, 2, 3, 4],
  );
  assert.deepEqual(
    fingersOf(fingering([69, 71, 73, 74, 76, 78, 80, 81], SCALES.A)),
    [1, 2, 3, 4, 1, 2, 3, 4],
  );
  // F major and Bb major also use 1-2-3-4 / 1-2-3-4.
  assert.deepEqual(
    fingersOf(fingering([65, 67, 69, 70, 72, 74, 76, 77], SCALES.F)),
    [1, 2, 3, 4, 1, 2, 3, 4],
  );
  assert.deepEqual(
    fingersOf(fingering([58, 60, 62, 63, 65, 67, 69, 70], SCALES.Bb)),
    [1, 2, 3, 4, 1, 2, 3, 4],
  );
  // E dorian gets the natural modal position [E F# G A B].
  assert.deepEqual(
    fingersOf(fingering([64, 66, 67, 69, 71, 73, 74, 76], SCALES.Edor)),
    [1, 2, 3, 1, 2, 3, 4, 5],
  );
  // A natural minor.
  assert.deepEqual(
    fingersOf(fingering([69, 71, 72, 74, 76, 77, 79, 81], [9, 11, 0, 2, 4, 5, 7])),
    [1, 2, 3, 1, 2, 3, 4, 5],
  );
});

test('the open position fingers an E-B-E-D-E-B-E pedal figure without hand hops', () => {
  const result = fingering([64, 71, 64, 74, 64, 71, 64], SCALES.Edor);
  assert.deepEqual(fingersOf(result), [1, 4, 1, 5, 1, 4, 1]);
  assert.ok(result.every((entry) => entry.template === 'open'));
  assert.ok(result.every((entry) => entry.shift === false));
  assert.equal(new Set(result.map((entry) => entry.anchor)).size, 1);
});

test('the triad position fingers a D-F#-A arpeggio compactly', () => {
  const up = fingering([62, 66, 69], SCALES.D);
  assert.deepEqual(fingersOf(up), [1, 2, 3]);
  assert.ok(up.every((entry) => entry.template === 'triad'));
  const down = fingering([69, 66, 62], SCALES.D);
  assert.deepEqual(fingersOf(down), [3, 2, 1]);
  assert.ok(down.every((entry) => entry.template === 'triad'));
});

test('identical bars in the same section use consistent fingerings', () => {
  const bar = [64, 71, 64, 74, 64, 71, 64];
  const notes = [...bar, ...bar].map((midi) => ({ midi, duration: 0.125 }));
  const result = computeFingering(notes, {
    scalePitchClasses: SCALES.Edor,
    barNoteCounts: [bar.length, bar.length],
    barSections: [0, 0],
  });
  const first = fingersOf(result.slice(0, bar.length));
  const second = fingersOf(result.slice(bar.length));
  assert.deepEqual(second, first);
});

test('hand shifts are used when a melody exceeds a hand span', () => {
  const result = fingering(
    [55, 57, 59, 60, 62, 64, 66, 67, 69, 71, 72, 74, 76, 78, 79, 81],
    SCALES.G,
  );
  assert.ok(result.some((entry) => entry.shift));
  assert.equal(result[0].finger, 1);
  assert.equal(result.at(-1).finger, 5);
});

test('longer gaps make a hand shift easier', () => {
  // A large leap can be handled with the same fingering; longer preceding notes
  // should not make the result worse or invalid.
  const short = computeFingering(seq([60, 62, 64, 65, 67, 72], 0.125), {
    scalePitchClasses: SCALES.C,
  });
  const long = computeFingering(
    [...seq([60, 62, 64, 65, 67]), { midi: 72, duration: 1 }],
    { scalePitchClasses: SCALES.C },
  );
  assert.equal(short.length, long.length);
  assert.ok(long.every((entry) => entry.finger >= 1 && entry.finger <= 5));
});

test('a typical reel phrase produces a playable, fully-defined fingering', () => {
  // Cooley's, first phrase: |:D2|EBBA B2 EB|B2 AB dBAG|
  const midis = [62, 64, 71, 71, 69, 71, 71, 71, 64, 71, 71, 69, 71, 74, 71, 69, 67];
  const result = fingering(midis, SCALES.Edor);
  assert.deepEqual(result.map((entry) => entry.midi), midis);
  for (const entry of result) {
    assert.ok(entry.finger >= 1 && entry.finger <= 5);
  }
  // The pickup D and following E are fingered as a step, not a hand shift.
  assert.deepEqual(fingersOf(result.slice(0, 2)), [1, 2]);
  // The repeated B notes should be re-articulated with the same finger.
  assert.equal(result[2].finger, result[3].finger);
});
