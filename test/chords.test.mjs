import test from 'node:test';
import assert from 'node:assert/strict';
import abcjs from 'abcjs';

import {
  annotateAbc,
  buildAbc,
  collectNotes,
  extractBars,
  hasChordSymbols,
} from '../js/abc.js';
import {
  beatUnit,
  chordFit,
  detectChords,
  getDiatonicChords,
  getKeyInfo,
  meterBarDuration,
  progressionBonus,
} from '../js/chords.js';

const parse = (abc) => abcjs.parseOnly(abc)[0];

const makeAbc = (body, { key = 'G', type = 'reel' } = {}) =>
  buildAbc('Test', type, { key, abc: body });

// Chord names for bars that actually contain music, in order.
const soundingChords = (bars, byBar) =>
  byBar
    .map((chord, index) =>
      bars[index].totalDuration > 0 ? chord?.name ?? null : undefined,
    )
    .filter((value) => value !== undefined);

test('getKeyInfo reads root, mode and spelling preference', () => {
  const g = getKeyInfo(parse(makeAbc('GABc|', { key: 'Gmajor' })));
  assert.equal(g.tonicPc, 7);
  assert.equal(g.mode, 'major');
  assert.equal(g.preferFlats, false);
  assert.deepEqual(g.scale, [7, 9, 11, 0, 2, 4, 6]);

  const edor = getKeyInfo(parse(makeAbc('GABc|', { key: 'Edorian' })));
  assert.equal(edor.tonicPc, 4);
  assert.equal(edor.mode, 'dor');
  assert.deepEqual(edor.scale, [4, 6, 7, 9, 11, 1, 2]);

  const f = getKeyInfo(parse(makeAbc('GABc|', { key: 'Fmajor' })));
  assert.equal(f.tonicPc, 5);
  assert.equal(f.preferFlats, true);

  const am = getKeyInfo(parse(makeAbc('GABc|', { key: 'Aminor' })));
  assert.equal(am.tonicPc, 9);
  assert.equal(am.mode, 'm');
});

test('getDiatonicChords lists the major/minor triads of the key', () => {
  const names = (key) =>
    getDiatonicChords(parse(makeAbc('GABc|', { key }))).map((chord) => chord.name);

  assert.deepEqual(names('Gmajor'), ['G', 'Am', 'Bm', 'C', 'D', 'Em']);
  assert.deepEqual(names('Edorian'), ['Em', 'F#m', 'G', 'A', 'Bm', 'D']);
  assert.deepEqual(names('Dmixolydian'), ['D', 'Em', 'G', 'Am', 'Bm', 'C']);
  assert.deepEqual(names('Aminor'), ['Am', 'C', 'Dm', 'Em', 'F', 'G']);
  assert.deepEqual(names('Fmajor'), ['F', 'Gm', 'Am', 'Bb', 'C', 'Dm']);
  assert.deepEqual(names('Bbmajor'), ['Bb', 'Cm', 'Dm', 'Eb', 'F', 'Gm']);

  const gChord = getDiatonicChords(parse(makeAbc('GABc|', { key: 'Gmajor' })))[0];
  assert.equal(gChord.quality, 'major');
  assert.equal(gChord.rootPc, 7);
  assert.equal(gChord.thirdPc, 11);
  assert.equal(gChord.fifthPc, 2);
});

test('beatUnit and meterBarDuration understand simple and compound meters', () => {
  assert.equal(beatUnit('4/4'), 0.25);
  assert.equal(beatUnit('3/4'), 0.25);
  assert.equal(beatUnit('2/4'), 0.25);
  assert.equal(beatUnit('6/8'), 0.375);
  assert.equal(beatUnit('9/8'), 0.375);
  assert.equal(beatUnit('12/8'), 0.375);
  assert.equal(beatUnit('3/2'), 0.5);
  assert.equal(beatUnit('unknown'), 0.25);

  assert.equal(meterBarDuration('4/4'), 1);
  assert.equal(meterBarDuration('6/8'), 0.75);
  assert.equal(meterBarDuration('9/8'), 1.125);
  assert.equal(meterBarDuration('3/4'), 0.75);
  assert.equal(meterBarDuration('2/4'), 0.5);
});

test('chordFit rewards chord tones and penalises other notes', () => {
  const gChord = { rootPc: 7, thirdPc: 11, fifthPc: 2 };
  const cChord = { rootPc: 0, thirdPc: 4, fifthPc: 7 };
  const abc = makeAbc('|G2B2 d2B2|', { key: 'Gmajor' });
  const tune = parse(abc);
  const [bar] = extractBars(tune, abc).filter((b) => b.totalDuration > 0);

  const fitG = chordFit(gChord, bar, '4/4');
  const fitC = chordFit(cChord, bar, '4/4');
  assert.ok(fitG > 0.8, `expected a strong G fit, got ${fitG}`);
  assert.ok(fitG > fitC + 0.5, `expected G (${fitG}) to beat C (${fitC})`);
});

test('detectChords finds obvious triads, one per bar', () => {
  const abc = makeAbc('|:G2B2 d2B2|C2E2 G2E2|D2F2 A2F2|G4 G4:|', { key: 'Gmajor' });
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar } = detectChords(bars, tune, { meter: '4/4' });
  assert.deepEqual(soundingChords(bars, byBar), ['G', 'C', 'D', 'G']);
});

test('detectChords works in modal keys such as E dorian', () => {
  const abc = makeAbc('|:E2G2 B2G2|D2F2 A2F2|E2G2 B2G2|E4 E4:|', {
    key: 'Edorian',
  });
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar } = detectChords(bars, tune, { meter: '4/4' });
  assert.deepEqual(soundingChords(bars, byBar), ['Em', 'D', 'Em', 'Em']);
});

test('detectChords respects compound meter when weighting strong beats', () => {
  const abc = makeAbc('|:G3 B3|C3 E3|D3 F3|G6:|', {
    key: 'Gmajor',
    type: 'jig',
  });
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar } = detectChords(bars, tune, { meter: '6/8' });
  assert.deepEqual(soundingChords(bars, byBar), ['G', 'C', 'D', 'G']);
});

test('a short pickup bar is left without a chord', () => {
  const abc = makeAbc('|:D2|G2B2 d2B2|C2E2 G2E2|G4 G4:|', { key: 'Gmajor' });
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar } = detectChords(bars, tune, { meter: '4/4' });
  assert.equal(byBar[0], null);
  assert.deepEqual(soundingChords(bars, byBar), [null, 'G', 'C', 'G']);
});

test('a cadence bar ending on the tonic resolves to the tonic chord', () => {
  // In E dorian this bar ends on E, so it should resolve to Em even though the
  // notes also contain D and F# (D major chord tones).
  const abc = makeAbc(
    '|:EBBA B2 EB|B2 AB dBAG|FDAD BDAD|FDAD dAFD|EBBA B2 EB|B2 AB defg|afec dBAF|DEFD E2:|',
    { key: 'Edorian' },
  );
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar } = detectChords(bars, tune, { meter: '4/4' });
  const names = soundingChords(bars, byBar);
  assert.equal(names[0], 'Em');
  assert.equal(names[1], 'G');
  assert.equal(names[2], 'D');
  assert.equal(names.at(-1), 'Em');
});

test('progressionBonus rewards functional root motion by scale degree', () => {
  const g = { name: 'G', degree: 0 };
  const am = { name: 'Am', degree: 1 };
  const d = { name: 'D', degree: 4 };
  const em = { name: 'Em', degree: 5 };
  assert.equal(progressionBonus(g, g), 0);
  // V -> I (up a fourth) is the strongest motion.
  assert.ok(progressionBonus(d, g) > progressionBonus(g, d));
  assert.ok(progressionBonus(g, d) > progressionBonus(g, am));
  assert.ok(progressionBonus(g, am) > 0);
  assert.ok(progressionBonus(em, g) > 0); // vi -> I (down a third)
  assert.ok(progressionBonus(d, g) > 0.1);
});

test('The Kesh: bar 12 is D and the last four bars are all G', () => {
  const abc = makeAbc(
    '|:G3 GAB|A3 ABd|edd gdd|edB dBA|! GAG GAB|ABA ABd|edd gdd|BAF G3:|! |:B2B d2d|ege dBA|B2B dBG|ABA AGA|! BAB d^cd|ege dBd|gfg aga|bgg g3:|',
    { key: 'Gmajor', type: 'jig' },
  );
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar } = detectChords(bars, tune, { meter: '6/8' });
  const names = soundingChords(bars, byBar);
  assert.equal(names.length, 16);
  assert.deepEqual(names.slice(8, 16), [
    'G',
    'Em',
    'G',
    'D', // bar 12: ABA AGA is harmonised as D, not Am
    'G',
    'G',
    'G',
    'G',
  ]);
});

test('A dorian tunes prefer bVII (G) over the weak minor v (Em)', () => {
  // The Star of Munster, setting 1 on thesession.org (A dorian).
  const abc = makeAbc(
    '|:ed|c2Ac B2GB|AGEF GEDG|EAAB cBcd|eaaf gfed|!cBAc BAGB|AGEF GEDG|EAAB cded|cABG A2:|!|:de|eaab ageg|agbg agef|gfga gfef|gfaf gfdf|!eaab ageg|agbg agef|g2ge a2ga|bgaf ge:|',
    { key: 'Adorian' },
  );
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar } = detectChords(bars, tune, { meter: '4/4' });
  assert.deepEqual(soundingChords(bars, byBar), [
    null,
    'Am',
    'G',
    'Am',
    'Am',
    'G',
    'G',
    'Am',
    'Am',
    'G',
    'Am',
    'G',
    'C',
    'D',
    'Em',
    'Em',
    'Em',
    'Em',
  ]);
});

test('a major-key tune gets a V -> I final cadence bonus', () => {
  // The third bar (A B A B) is ambiguous between G and D; without the cadence
  // bonus the smoother G wins, with the bonus the final two bars become D G.
  const abc = makeAbc('|:G2G2G2G2|G2G2G2G2|A2B2A2B2|G2G2G2G2|', { key: 'Gmajor' });
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const noBonus = detectChords(bars, tune, { meter: '4/4', finalCadenceBonus: 0 });
  assert.deepEqual(soundingChords(bars, noBonus.byBar), ['G', 'G', 'G', 'G']);
  const withBonus = detectChords(bars, tune, { meter: '4/4' });
  assert.deepEqual(soundingChords(bars, withBonus.byBar), ['G', 'G', 'D', 'G']);
});

test('detectChords returns no chords when there are no bars with notes', () => {
  const abc = makeAbc('z8|z8|', { key: 'Gmajor' });
  const tune = parse(abc);
  const bars = extractBars(tune, abc);
  const { byBar, chords } = detectChords(bars, tune, { meter: '4/4' });
  assert.ok(chords.length > 0);
  assert.ok(byBar.every((chord) => chord === null));
});

test('annotateAbc inserts chord symbols alongside fingerings', () => {
  const abc = makeAbc('|:G2B2 d2B2|C2E2 G2E2|', { key: 'Gmajor' });
  const tune = parse(abc);
  const notes = collectNotes(tune);
  const chordSymbols = notes.map((_, index) =>
    index === 0 ? 'G' : index === 4 ? 'C' : null,
  );
  const annotated = annotateAbc(abc, notes, notes.map(() => 1), 'below', chordSymbols);
  assert.ok(annotated.includes('"G""_1"G2'));
  assert.ok(annotated.includes('"C""_1"C2'));
  assert.ok(!hasChordSymbols(tune), 'original tune has no chord symbols');
  assert.ok(hasChordSymbols(parse(annotated)), 'annotated tune now has chord symbols');
  assert.equal(collectNotes(parse(annotated)).length, notes.length);
});

test('annotateAbc can add chord symbols without any fingering numbers', () => {
  const abc = makeAbc('|:G2B2 d2B2|C2E2 G2E2|', { key: 'Gmajor' });
  const tune = parse(abc);
  const notes = collectNotes(tune);
  const chordSymbols = notes.map((_, index) =>
    index === 0 ? 'G' : index === 4 ? 'C' : null,
  );
  const annotated = annotateAbc(abc, notes, [], 'below', chordSymbols);
  assert.ok(annotated.includes('"G"G2'));
  assert.ok(annotated.includes('"C"C2'));
  assert.ok(!annotated.includes('"_'));
});
