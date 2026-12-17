import test from 'node:test';
import assert from 'node:assert/strict';
import abcjs from 'abcjs';

import { buildAbc, extractBars } from '../js/abc.js';
import { buildPlaybackEvents, remainingEvents } from '../js/playback.js';

const parse = (abc) => abcjs.parseOnly(abc)[0];

function eventsFor(body, options = {}) {
  const abc = buildAbc('Test', 'reel', {
    key: options.key || 'Gmajor',
    abc: body,
  });
  const rawBars = extractBars(parse(abc), abc);
  return { result: buildPlaybackEvents(rawBars), rawBars };
}

test('rest-only melodies produce no note events but keep their duration', () => {
  const { result } = eventsFor('z8|z8|');
  assert.deepEqual(result.events, []);
  assert.equal(result.totalDuration, 2);
  assert.equal(result.expandedBarCount, 2);
});

test('bars without repeats play once with cumulative start times', () => {
  const { result } = eventsFor('G2G2G2G2|A2A2A2A2|');
  assert.equal(result.expandedBarCount, 2);
  assert.equal(result.totalDuration, 2);
  assert.deepEqual(
    result.events.map((event) => event.midi),
    [67, 67, 67, 67, 69, 69, 69, 69],
  );
  assert.deepEqual(
    result.events.map((event) => event.start),
    [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75],
  );
  assert.ok(result.events.every((event) => event.duration === 0.25));
});

test('a |: ... :| section is played twice', () => {
  const { result } = eventsFor('|:G2G2G2G2|A2A2A2A2:|B2B2B2B2|');
  assert.equal(result.expandedBarCount, 5);
  assert.equal(result.totalDuration, 5);
  assert.equal(result.events.length, 20);
  // First note of the repeated section starts again at whole-note 2.
  const atTwo = result.events.filter((event) => event.start === 2);
  assert.deepEqual(atTwo.map((event) => event.midi), [67]);
  // The bar after the repeat starts at whole-note 4.
  const atFour = result.events.filter((event) => event.start === 4);
  assert.deepEqual(atFour.map((event) => event.midi), [71]);
});

test('two repeated parts are each expanded twice', () => {
  const { result } = eventsFor('|:G2A2B2c2|d2e2f2g2:|!|:a2b2c2d2|e2f2g2a2:|');
  assert.equal(result.expandedBarCount, 8);
  assert.equal(result.totalDuration, 8);
  assert.equal(result.events.length, 32);
});

test('rests keep their time but produce no note events', () => {
  const { result } = eventsFor('|:G2 z2 G2 z2:|');
  assert.equal(result.expandedBarCount, 2);
  assert.equal(result.totalDuration, 2);
  assert.deepEqual(
    result.events.map((event) => event.start),
    [0, 0.5, 1, 1.5],
  );
  assert.deepEqual(
    result.events.map((event) => event.midi),
    [67, 67, 67, 67],
  );
});

test('first and second endings are expanded correctly', () => {
  const { result } = eventsFor(
    '|:G2G2G2G2|A2A2A2A2|1 B2B2B2B2:|2 C2C2C2C2|',
  );
  // body (G, A) + first ending (B), then body (G, A) + second ending (C)
  assert.equal(result.expandedBarCount, 6);
  assert.equal(result.totalDuration, 6);
  const starts = new Map();
  for (const event of result.events) {
    if (!starts.has(event.start)) starts.set(event.start, event.midi);
  }
  assert.equal(starts.get(0), 67); // G
  assert.equal(starts.get(1), 69); // A
  assert.equal(starts.get(2), 71); // B (first ending)
  assert.equal(starts.get(3), 67); // G again
  assert.equal(starts.get(4), 69); // A again
  assert.equal(starts.get(5), 60); // C (second ending)
});

test('remainingEvents drops finished notes, shifts future ones and keeps a sounding note', () => {
  const events = [
    { midi: 60, start: 0, duration: 0.25 }, // finished
    { midi: 62, start: 0.25, duration: 0.25 }, // finished
    { midi: 64, start: 0.5, duration: 1.0 }, // currently sounding at 0.75
    { midi: 65, start: 1.5, duration: 0.25 }, // future
    { midi: 67, start: 2.0, duration: 0.5 }, // future
  ];
  const remaining = remainingEvents(events, 0.75);
  assert.deepEqual(remaining, [
    { midi: 64, start: 0, duration: 0.75 },
    { midi: 65, start: 0.75, duration: 0.25 },
    { midi: 67, start: 1.25, duration: 0.5 },
  ]);
  // At an exact note start, that note is simply shifted to 0.
  const atStart = remainingEvents(events, 0.5);
  assert.deepEqual(atStart[0], { midi: 64, start: 0, duration: 1.0 });
  // Past the end there is nothing left.
  assert.deepEqual(remainingEvents(events, 3), []);
});

test('a pickup inside a repeat is played at the start of each pass', () => {
  const abc = buildAbc('Test', 'reel', {
    key: 'Gmajor',
    abc: '|:D2|G2G2G2G2:|',
  });
  const rawBars = extractBars(parse(abc), abc);
  const result = buildPlaybackEvents(rawBars);
  // Two passes of (pickup D quarter + one full bar of G).
  const dStarts = result.events
    .filter((event) => event.midi === 62)
    .map((event) => event.start);
  assert.deepEqual(dStarts, [0, 1.25]);
  assert.equal(result.totalDuration, 2.5);
});
