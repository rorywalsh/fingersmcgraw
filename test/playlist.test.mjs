import test from 'node:test';
import assert from 'node:assert/strict';

import {
  groupSavedTunesByType,
  normalizeTuneType,
  shuffleEntries,
  tuneTypeGroupLabel,
} from '../js/playlist.js';

test('normalizeTuneType and tuneTypeGroupLabel produce readable group labels', () => {
  assert.equal(normalizeTuneType(' Reel '), 'reel');
  assert.equal(normalizeTuneType(''), 'tune');
  assert.equal(tuneTypeGroupLabel('reel'), 'Reels');
  assert.equal(tuneTypeGroupLabel('slip jig'), 'Slip jigs');
  assert.equal(tuneTypeGroupLabel('set dance'), 'Set dances');
  assert.equal(tuneTypeGroupLabel('other'), 'Other tunes');
  assert.equal(tuneTypeGroupLabel('mazurka'), 'Mazurkas');
});

test('groupSavedTunesByType groups by normalized type and sorts names', () => {
  const entries = [
    { id: 1, name: 'The Kesh', type: 'jig' },
    { id: 2, name: 'Cooley’s', type: 'Reel' },
    { id: 3, name: 'The Butterfly', type: 'jig' },
    { id: 4, name: 'Drowsy Maggie', type: 'reel' },
  ];
  const groups = groupSavedTunesByType(entries);
  assert.deepEqual(
    groups.map((group) => ({
      type: group.type,
      label: group.label,
      names: group.entries.map((entry) => entry.name),
    })),
    [
      { type: 'jig', label: 'Jigs', names: ['The Butterfly', 'The Kesh'] },
      { type: 'reel', label: 'Reels', names: ['Cooley’s', 'Drowsy Maggie'] },
    ],
  );
});

test('shuffleEntries returns every tune once without repeats', () => {
  const entries = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
  let seed = 12345;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const shuffled = shuffleEntries(entries, random);
  assert.equal(shuffled.length, entries.length);
  assert.deepEqual(
    shuffled.map((entry) => entry.id).sort((a, b) => a - b),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(entries.map((entry) => entry.id), [1, 2, 3, 4, 5]);
  assert.notDeepEqual(shuffled.map((entry) => entry.id), [1, 2, 3, 4, 5]);
});
