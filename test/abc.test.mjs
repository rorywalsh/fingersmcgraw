import test from 'node:test';
import assert from 'node:assert/strict';
import abcjs from 'abcjs';

import {
  abcKey,
  annotateAbc,
  buildAbc,
  collectNotes,
  extractBars,
  formatKeyName,
  hasChordSymbols,
  keyAccidentalsFrom,
  meterForType,
  pitchToMidi,
} from '../js/abc.js';
import { computeFingering } from '../js/fingering.js';

const parse = (abc) => abcjs.parseOnly(abc)[0];

test('meterForType covers the common thesession.org tune types', () => {
  assert.equal(meterForType('reel'), '4/4');
  assert.equal(meterForType('hornpipe'), '4/4');
  assert.equal(meterForType('jig'), '6/8');
  assert.equal(meterForType('slip jig'), '9/8');
  assert.equal(meterForType('slide'), '12/8');
  assert.equal(meterForType('polka'), '2/4');
  assert.equal(meterForType('waltz'), '3/4');
  assert.equal(meterForType('mazurka'), '3/4');
  assert.equal(meterForType('three-two'), '3/2');
  assert.equal(meterForType('something unknown'), '4/4');
  assert.equal(meterForType(undefined), '4/4');
});

test('abcKey converts thesession.org key names to ABC key syntax', () => {
  assert.equal(abcKey('Edorian'), 'E dor');
  assert.equal(abcKey('Gmajor'), 'G');
  assert.equal(abcKey('Dmixolydian'), 'D mix');
  assert.equal(abcKey('Aminor'), 'Am');
  assert.equal(abcKey('F#minor'), 'F#m');
  assert.equal(abcKey('Bbdorian'), 'Bb dor');
  assert.equal(abcKey('Clydian'), 'C lyd');
  assert.equal(abcKey(''), 'D');
});

test('formatKeyName produces readable key names', () => {
  assert.equal(formatKeyName('Edorian'), 'E dorian');
  assert.equal(formatKeyName('Gmajor'), 'G');
  assert.equal(formatKeyName('F#minor'), 'F# minor');
});

test('buildAbc produces a complete ABC document', () => {
  const abc = buildAbc('Cooley\'s', 'reel', {
    key: 'Edorian',
    abc: '|:D2|EBBA B2 EB|B2 AB dBAG|! |:gf|eB B2 efge|',
  });
  const lines = abc.split('\n');
  assert.equal(lines[0], 'X:1');
  assert.equal(lines[1], "T:Cooley's");
  assert.equal(lines[2], 'M:4/4');
  assert.equal(lines[3], 'L:1/8');
  assert.equal(lines[4], 'K:E dor');
  assert.ok(!lines.includes('R:reel'), 'rhythm line is deliberately omitted');
  assert.ok(!abc.includes('!'), '"!" line breaks are converted to newlines');
  assert.ok(parse(abc), 'the generated ABC parses');
});

test('buildAbc sanitizes newlines out of the title', () => {
  const abc = buildAbc('Line one\nLine two', 'jig', { key: 'Gmajor', abc: 'GAB|' });
  assert.equal(abc.split('\n')[1], 'T:Line one Line two');
  assert.equal(abc.split('\n')[2], 'M:6/8');
});

test('pitchToMidi converts diatonic positions and accidentals', () => {
  const naturals = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  assert.equal(pitchToMidi({ pitch: 0 }, naturals), 60); // C4
  assert.equal(pitchToMidi({ pitch: 1 }, naturals), 62); // D4
  assert.equal(pitchToMidi({ pitch: 7 }, naturals), 72); // C5
  assert.equal(pitchToMidi({ pitch: -7 }, naturals), 48); // C3
  assert.equal(pitchToMidi({ pitch: 3 }, { ...naturals, F: 1 }), 66); // F#4 from key signature
  assert.equal(pitchToMidi({ pitch: 3, accidental: 'natural' }, { ...naturals, F: 1 }), 65);
  assert.equal(pitchToMidi({ pitch: 6, accidental: 'flat' }, naturals), 70); // Bb4
  assert.equal(pitchToMidi({ pitch: 7, accidental: 'sharp' }, naturals), 73); // C#5
  assert.equal(pitchToMidi({ pitch: 2, accidental: 'flat' }, naturals), 63); // Eb4
  assert.equal(pitchToMidi({ pitch: 0, accidental: 'dblsharp' }, naturals), 62); // C##4
});

test('keyAccidentalsFrom handles sharp and flat key signatures', () => {
  const dMajor = parse('X:1\nT:t\nM:4/4\nL:1/8\nK:D\nDEFG|\n');
  assert.deepEqual(keyAccidentalsFrom(dMajor), { C: 1, D: 0, E: 0, F: 1, G: 0, A: 0, B: 0 });

  const bbMajor = parse('X:1\nT:t\nM:4/4\nL:1/8\nK:Bb\nBcde|\n');
  assert.deepEqual(keyAccidentalsFrom(bbMajor), { C: 0, D: 0, E: -1, F: 0, G: 0, A: 0, B: -1 });
});

test('collectNotes extracts MIDI pitches, durations and skips rests/grace notes', () => {
  const parsed = parse(
    'X:1\nT:t\nM:4/4\nL:1/8\nK:D\nD E F G {A}G2 [CEG]2 z2 |\n',
  );
  const notes = collectNotes(parsed);
  assert.deepEqual(
    notes.map((note) => note.midi),
    [
      62, // D4
      64, // E4
      66, // F#4 (from key signature)
      67, // G4
      67, // G4 with grace note A ignored
      67, // top note of [CEG]2 chord
    ],
  );
  assert.deepEqual(notes.map((note) => note.duration), [0.125, 0.125, 0.125, 0.125, 0.25, 0.25]);
  assert.ok(notes.every((note) => Number.isInteger(note.startChar)));
});

test('collectNotes handles explicit accidentals and flat keys', () => {
  const parsed = parse('X:1\nT:t\nM:4/4\nL:1/8\nK:Bb\nB c d e =e ^f |\n');
  const notes = collectNotes(parsed);
  // Bb4, C5, D5, Eb5, E natural 5, F#5
  assert.deepEqual(notes.map((note) => note.midi), [70, 72, 74, 75, 76, 78]);
});

test('collectNotes returns an empty array for a tune with no notes', () => {
  const parsed = parse('X:1\nT:t\nM:4/4\nL:1/8\nK:D\nz4 z4 |\n');
  assert.deepEqual(collectNotes(parsed), []);
  assert.deepEqual(collectNotes(null), []);
});

test('annotateAbc inserts one annotation per note without adding parse warnings', () => {
  const abc = buildAbc('Test', 'jig', {
    key: 'Gmajor',
    abc: '|:G2A Bcd|efg dBG|! ABA G3:|',
  });
  const notes = collectNotes(parse(abc));
  const fingers = computeFingering(notes).map((entry) => entry.finger);
  const annotated = annotateAbc(abc, notes, fingers, 'above');
  const annotatedNotes = collectNotes(parse(annotated));

  assert.equal(annotatedNotes.length, notes.length);
  assert.ok(annotated.includes('"^'));
  assert.equal((annotated.match(/"\^\d"/g) ?? []).length, notes.length);

  const parsedAnnotated = parse(annotated);
  assert.equal(parsedAnnotated.warnings?.length ?? 0, parse(abc).warnings?.length ?? 0);
  assert.deepEqual(
    collectNotes(parsedAnnotated).map((note) => note.midi),
    notes.map((note) => note.midi),
  );
});

test('annotateAbc supports placing fingerings below the staff', () => {
  const abc = buildAbc('Test', 'reel', { key: 'Dmajor', abc: 'DEFG ABcd|' });
  const notes = collectNotes(parse(abc));
  const fingers = [1, 2, 3, 1, 2, 3, 4, 5];
  const annotated = annotateAbc(abc, notes, fingers, 'below');
  assert.equal((annotated.match(/"_/g) ?? []).length, notes.length);
  assert.ok(!annotated.includes('"^'));
  assert.equal(collectNotes(parse(annotated)).length, notes.length);
});

test('annotations survive notes with existing decorations and grace notes', () => {
  const abc = buildAbc('Test', 'reel', {
    key: 'Edorian',
    abc: '"Am"!trill!G2 {A}G2 (3FED =c2 |',
  });
  const notes = collectNotes(parse(abc));
  const annotated = annotateAbc(abc, notes, notes.map(() => 3), 'above');
  const parsed = parse(annotated);
  assert.equal(collectNotes(parsed).length, notes.length);
  assert.equal((annotated.match(/"\^3"/g) ?? []).length, notes.length);
});

test('extractBars groups notes into bars with tokens, durations and offsets', () => {
  const abc = buildAbc('Test', 'reel', {
    key: 'Gmajor',
    abc: '|:G2B2 d2B2|C2E2 G2E2|! D2F2 z2 F2|G4 G4:|',
  });
  const bars = extractBars(parse(abc), abc);

  // pickup segment, 4 sounding bars, trailing closing bar token
  const sounding = bars.filter((bar) => bar.totalDuration > 0);
  assert.equal(sounding.length, 4);
  assert.equal(bars[0].barToken, '');
  assert.equal(sounding[0].barToken, '|:');
  assert.equal(sounding[1].barToken, '|');
  assert.equal(sounding[2].barToken, '|');
  assert.equal(sounding[3].barToken, '|');
  assert.equal(bars.at(-1).barToken, ':|');

  assert.equal(sounding[0].totalDuration, 1);
  assert.deepEqual(sounding[0].notes.map((note) => note.midi), [67, 71, 74, 71]);
  assert.deepEqual(sounding[0].notes.map((note) => note.offset), [0, 0.25, 0.5, 0.75]);

  // rests count towards the bar duration but are not returned as notes
  assert.equal(sounding[2].totalDuration, 1);
  assert.deepEqual(sounding[2].notes.map((note) => note.midi), [62, 66, 66]);

  // The first two bars are on line 0, the last two on line 1.
  assert.deepEqual(sounding.map((bar) => bar.lineIndex), [0, 0, 1, 1]);
});

test('extractBars and collectNotes agree on the melody', () => {
  const abc = buildAbc("Cooley's", 'reel', {
    key: 'Edorian',
    abc: '|:D2|EBBA B2 EB|B2 AB dBAG|FDAD BDAD|FDAD dAFD|! EBBA B2 EB|B2 AB defg|afec dBAF|DEFD E2:|',
  });
  const tune = parse(abc);
  const fromBars = extractBars(tune, abc).flatMap((bar) => bar.notes.map((note) => note.midi));
  assert.deepEqual(fromBars, collectNotes(tune).map((note) => note.midi));
});

test('extractBars handles tunes made of several parsed lines', () => {
  const abc = buildAbc('Test', 'reel', {
    key: 'Gmajor',
    abc: '|:GABc dBGA|BcdB A2G2|! cdef gfed|edcB A2G2:|',
  });
  const bars = extractBars(parse(abc), abc);
  const sounding = bars.filter((bar) => bar.totalDuration > 0);
  assert.equal(sounding.length, 4);
  assert.equal(collectNotes(parse(abc)).length, 28);
  assert.deepEqual(
    sounding.map((bar) => bar.totalDuration),
    [1, 1, 1, 1],
  );
});

test('hasChordSymbols detects chord symbols already present in the ABC', () => {
  const plain = parse(buildAbc('Test', 'reel', { key: 'Gmajor', abc: 'GABc defg|' }));
  assert.equal(hasChordSymbols(plain), false);

  const withChords = parse(buildAbc('Test', 'reel', { key: 'Gmajor', abc: '"G"GABc "D"defg|' }));
  assert.equal(hasChordSymbols(withChords), true);
});

test('annotateAbc ignores empty fingerings when chord symbols are supplied', () => {
  const abc = buildAbc('Test', 'reel', { key: 'Gmajor', abc: '"G"GABc|' });
  const tune = parse(abc);
  const notes = collectNotes(tune);
  // Tune already has a "G" chord symbol; only add a below annotation.
  const annotated = annotateAbc(abc, notes, [null, null, null, null], 'below', [null, null, null, null]);
  assert.equal(annotated, abc);
  const withNew = annotateAbc(abc, notes, [], 'below', ['D', null, null, null]);
  assert.ok(withNew.includes('"D""G"G') || withNew.includes('"D"G'));
});

test('annotation insertion leaves the melody unchanged for a real tune phrase', () => {
  const abc = buildAbc("Cooley's", 'reel', {
    key: 'Edorian',
    abc: '|:D2|EBBA B2 EB|B2 AB dBAG|FDAD BDAD|FDAD dAFD|! EBBA B2 EB|B2 AB defg|afec dBAF|DEFD E2:|',
  });
  const notes = collectNotes(parse(abc));
  const fingers = computeFingering(notes).map((entry) => entry.finger);
  const annotated = annotateAbc(abc, notes, fingers, 'above');
  assert.deepEqual(
    collectNotes(parse(annotated)).map((note) => note.midi),
    notes.map((note) => note.midi),
  );
  assert.equal((annotated.match(/"\^\d"/g) ?? []).length, notes.length);
});
