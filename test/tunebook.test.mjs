import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildTunebookFiles,
  buildTunebookZip,
  buildTuneText,
  normalizeSessionKey,
  parseTunebookZip,
  parseTuneText,
} from '../js/tunebook.js';

test('normalizeSessionKey handles session and ABC key spellings', () => {
  assert.equal(normalizeSessionKey('Dmajor'), 'Dmajor');
  assert.equal(normalizeSessionKey('Ador'), 'Adorian');
  assert.equal(normalizeSessionKey('Edorian'), 'Edorian');
  assert.equal(normalizeSessionKey('Eminor'), 'Eminor');
  assert.equal(normalizeSessionKey('Bb minor'), 'Bbminor');
  assert.equal(normalizeSessionKey('Am'), 'Aminor');
  assert.equal(normalizeSessionKey('Gmixolydian'), 'Gmixolydian');
  assert.equal(normalizeSessionKey('D'), 'Dmajor');
});

test('buildTuneText emits legacy-style ABC with X/T/R/M/L/K headers', () => {
  const entry = {
    id: 1,
    name: "Cooley's",
    type: 'reel',
    settingIndex: 0,
    tune: {
      name: "Cooley's",
      type: 'reel',
      settings: [
        { key: 'Edorian', abc: '|:EBBA B2 EB|B2 AB dBAG|' },
        { key: 'Dmajor', abc: 'unused' },
      ],
    },
  };
  assert.equal(
    buildTuneText(entry),
    "X: 1\nT: Cooley's\nR: reel\nM: 4/4\nL: 1/8\nK: Edorian\n|:EBBA B2 EB|B2 AB dBAG|\n",
  );
});

test('parseTuneText reads legacy export files with CRLF and filename fallback', () => {
  const legacy = [
    'X: 1',
    "T: Shipley's",
    'R: reel',
    'M: 4/4',
    'L: 1/8',
    'K: Dmajor',
    '|:dB | A2AB AFDF | Adcd AFDF |\r',
    'A2AB AFDF | Adcd AFDF |',
  ].join('\n');
  const parsed = parseTuneText(legacy, "/Shipley's (Reel).txt");
  assert.equal(parsed.name, "Shipley's");
  assert.equal(parsed.type, 'reel');
  assert.equal(parsed.key, 'Dmajor');
  assert.equal(
    parsed.abc,
    '|:dB | A2AB AFDF | Adcd AFDF |\nA2AB AFDF | Adcd AFDF |',
  );

  const noHeaders = parseTuneText('|:G2A2 B2c2|', 'The Kesh (Jig)-1.txt');
  assert.equal(noHeaders.name, 'The Kesh');
  assert.equal(noHeaders.type, 'jig');
});

test('buildTunebookZip round-trips tunes and avoids duplicate filenames', async () => {
  const entries = [
    {
      id: 1,
      name: 'Tune A',
      type: 'reel',
      settingIndex: 0,
      tune: {
        name: 'Tune A',
        type: 'reel',
        settings: [{ key: 'Dmajor', abc: '|:D2D2|' }],
      },
    },
    {
      id: 2,
      name: 'Tune A',
      type: 'reel',
      settingIndex: 0,
      tune: {
        name: 'Tune A',
        type: 'reel',
        settings: [{ key: 'Gmajor', abc: '|:G2G2|' }],
      },
    },
    {
      id: 3,
      name: 'Tune B',
      type: 'jig',
      settingIndex: 0,
      tune: {
        name: 'Tune B',
        type: 'jig',
        settings: [{ key: 'Eminor', abc: '|:E2E2|' }],
      },
    },
  ];
  const files = buildTunebookFiles(entries);
  assert.deepEqual(
    files.map((file) => file.name),
    ['Tune B (Jig).txt', 'Tune A (Reel).txt', 'Tune A (Reel)-1.txt'],
  );

  const zip = buildTunebookZip(entries);
  const { tunes, skipped } = await parseTunebookZip(zip);
  assert.equal(skipped.length, 0);
  assert.equal(tunes.length, 3);
  assert.deepEqual(
    tunes.map((tune) => [tune.name, tune.type, tune.key, tune.abc]),
    [
      ['Tune B', 'jig', 'Eminor', '|:E2E2|'],
      ['Tune A', 'reel', 'Dmajor', '|:D2D2|'],
      ['Tune A', 'reel', 'Gmajor', '|:G2G2|'],
    ],
  );
});

test('parseTunebookZip can read deflated zip entries', async () => {
  const text = 'X: 1\nT: Zip Test\nR: polka\nM: 2/4\nL: 1/8\nK: Gmajor\n|:G2G2|';
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode('Zip Test (Polka).txt');
  const data = encoder.encode(text);
  const compressed = new Uint8Array(
    await new Response(
      new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw')),
    ).arrayBuffer(),
  );
  const total = 30 + nameBytes.length + compressed.length + 46 + nameBytes.length + 22;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 8, true);
  view.setUint32(18, compressed.length, true);
  view.setUint32(22, data.length, true);
  view.setUint16(26, nameBytes.length, true);
  offset = 30;
  bytes.set(nameBytes, offset);
  offset += nameBytes.length;
  bytes.set(compressed, offset);
  offset += compressed.length;
  const centralStart = offset;
  view.setUint32(offset, 0x02014b50, true);
  view.setUint16(offset + 4, 20, true);
  view.setUint16(offset + 6, 20, true);
  view.setUint16(offset + 8, 0x0800, true);
  view.setUint16(offset + 10, 8, true);
  view.setUint32(offset + 20, compressed.length, true);
  view.setUint32(offset + 24, data.length, true);
  view.setUint16(offset + 28, nameBytes.length, true);
  offset += 46;
  bytes.set(nameBytes, offset);
  offset += nameBytes.length;
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 8, 1, true);
  view.setUint16(offset + 10, 1, true);
  view.setUint32(offset + 12, offset - centralStart, true);
  view.setUint32(offset + 16, centralStart, true);

  const { tunes } = await parseTunebookZip(bytes);
  assert.equal(tunes.length, 1);
  assert.equal(tunes[0].name, 'Zip Test');
  assert.equal(tunes[0].type, 'polka');
  assert.equal(tunes[0].key, 'Gmajor');
  assert.equal(tunes[0].abc, '|:G2G2|');
});
