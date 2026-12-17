#!/usr/bin/env node
/**
 * Compare Fingers McGraw's right-hand fingering with external systems.
 *
 * Usage:
 *   npm run compare -- <tune id or search name> [more tunes...] [options]
 *
 * Systems:
 *   lumikey      @lumikey/piano-fingering-model Transformer (default)
 *   pianoplayer  marcomusy/pianoplayer via Python (.venv)
 *   all          both of the above
 *
 * Options:
 *   --system NAME   lumikey | pianoplayer | all (default lumikey)
 *   --setting N     thesession.org setting index (default 0)
 *   --hand-size X   PianoPlayer hand size: XXS XS S M L XL XXL (default M)
 *   --depth N       PianoPlayer search depth 5..9 (default auto)
 *   --json          print machine-readable JSON instead of tables
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import abcjs from 'abcjs';

import {
  buildAbc,
  collectNotes,
  extractBars,
  formatKeyName,
} from '../js/abc.js';
import { computeFingering } from '../js/fingering.js';
import { getKeyInfo } from '../js/chords.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const API_BASE = 'https://thesession.org';
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function noteName(midi) {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function parseArgs(argv) {
  const targets = [];
  const options = {
    setting: 0,
    handSize: 'M',
    depth: 0,
    json: false,
    systems: ['lumikey'],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--setting') options.setting = Number(argv[++i]);
    else if (arg === '--hand-size') options.handSize = String(argv[++i] ?? 'M').toUpperCase();
    else if (arg === '--depth') options.depth = Number(argv[++i]);
    else if (arg === '--system') {
      const value = String(argv[++i] ?? 'lumikey').toLowerCase();
      if (value === 'all') options.systems = ['lumikey', 'pianoplayer'];
      else if (value === 'lumikey' || value === 'pianoplayer') options.systems = [value];
      else throw new Error(`Unknown system: ${value} (use lumikey, pianoplayer or all)`);
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      targets.push(arg);
    }
  }
  return { targets, options };
}

function pythonCandidates() {
  const candidates = [];
  const pythonEnv = process.env.FINGERS_MCGRAW_PYTHON || process.env.PIANOTUNES_PYTHON;
  if (pythonEnv) candidates.push(pythonEnv);
  candidates.push(
    join(ROOT, '.venv', 'bin', 'python'),
    join(ROOT, '.venv', 'Scripts', 'python.exe'),
    'python3',
    'python',
  );
  return candidates;
}

function findPython() {
  for (const candidate of pythonCandidates()) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (!existsSync(candidate)) continue;
    }
    const probe = spawnSync(candidate, ['-c', 'import pianoplayer'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  return null;
}

async function loadLumikey() {
  try {
    // Registering the Node ONNX backend is required before loading the models.
    await import('onnxruntime-node');
    const { predictFingerings } = await import('@lumikey/piano-fingering-model');
    const { loadModels } = await import('@lumikey/piano-fingering-model/node');
    const models = await loadModels();
    return { predictFingerings, models };
  } catch (error) {
    throw new Error(
      'Lumikey Transformer comparison dependencies are not installed ' +
        `(${error.message}). Run: cd tools && npm install`,
    );
  }
}

function runLumikey(lumikey, notes) {
  let time = 0;
  const input = notes.map((note) => {
    const duration = Math.max(1, Math.round(note.duration * 4 * 500)); // ms at 120 bpm
    const item = { left: false, note: note.midi, time, duration };
    time += duration;
    return item;
  });
  return lumikey.predictFingerings(input, lumikey.models).then((out) => out.map((note) => note.finger));
}

function runPianoPlayer(python, payload) {
  const runner = join(HERE, 'pianoplayer_runner.py');
  const result = spawnSync(python, [runner], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  let parsed;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    throw new Error(
      `PianoPlayer runner failed (exit ${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  if (parsed.error) throw new Error(parsed.error);
  return parsed.fingers;
}

async function fetchJson(url, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
      const error = new Error(`thesession.org responded with HTTP ${response.status}`);
      // Retry rate limits and server errors, but not a missing tune.
      if (response.status !== 429 && response.status < 500) throw error;
      lastError = error;
    } catch (error) {
      if (/HTTP 4\d\d/.test(error.message) && !/HTTP 429/.test(error.message)) throw error;
      lastError = error;
    }
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function resolveTune(target) {
  if (/^\d+$/.test(target)) {
    return fetchJson(`${API_BASE}/tunes/${target}?format=json`);
  }
  const data = await fetchJson(
    `${API_BASE}/tunes/search?q=${encodeURIComponent(target)}&format=json&perpage=1`,
  );
  const first = data.tunes?.[0];
  if (!first) throw new Error(`No thesession.org tune found for “${target}”`);
  return fetchJson(`${API_BASE}/tunes/${first.id}?format=json`);
}

async function compareTune(target, options, { python, lumikey }) {
  const tune = await resolveTune(target);
  const settings = Array.isArray(tune.settings) ? tune.settings : [];
  if (settings.length === 0) throw new Error(`“${tune.name}” has no settings`);
  const settingIndex = Math.min(Math.max(0, options.setting), settings.length - 1);
  const setting = settings[settingIndex];

  const abc = buildAbc(tune.name, tune.type, setting);
  const parsed = abcjs.parseOnly(abc)?.[0];
  if (!parsed) throw new Error(`Could not parse ABC for “${tune.name}”`);
  const notes = collectNotes(parsed);
  if (notes.length === 0) throw new Error(`No notes in “${tune.name}” setting ${settingIndex + 1}`);

  const bars = extractBars(parsed, abc).filter((bar) => bar.notes.length > 0);
  const barNoteCounts = bars.map((bar) => bar.notes.length);
  const barSections = bars.map((bar) => bar.lineIndex ?? 0);
  const keyInfo = getKeyInfo(parsed);

  const ours = computeFingering(notes, {
    scalePitchClasses: keyInfo?.scale,
    barNoteCounts,
    barSections,
  });
  const oursFingers = ours.map((entry) => entry.finger);

  const systems = {};
  for (const system of options.systems) {
    if (system === 'lumikey') {
      systems.lumikey = await runLumikey(lumikey, notes);
    } else if (system === 'pianoplayer') {
      systems.pianoplayer = runPianoPlayer(python, {
        notes: notes.map((note) => ({ midi: note.midi, duration: note.duration })),
        barNoteCounts,
        handSize: options.handSize,
        depth: options.depth,
      });
    }
  }

  const barRows = [];
  let offset = 0;
  bars.forEach((_bar, index) => {
    const count = barNoteCounts[index];
    const oursSlice = oursFingers.slice(offset, offset + count);
    const noteSlice = notes.slice(offset, offset + count);
    const row = {
      bar: index + 1,
      notes: noteSlice.map((note) => noteName(note.midi)),
      ours: oursSlice,
      count,
    };
    for (const [system, fingers] of Object.entries(systems)) {
      const slice = fingers.slice(offset, offset + count);
      row[system] = slice;
      row[`${system}Matches`] = oursSlice.filter((finger, j) => finger === slice[j]).length;
    }
    barRows.push(row);
    offset += count;
  });

  const agreements = {};
  for (const system of Object.keys(systems)) {
    const matches = barRows.reduce((sum, row) => sum + row[`${system}Matches`], 0);
    agreements[system] = { matches, pct: (100 * matches) / notes.length };
  }

  return {
    id: tune.id,
    name: tune.name,
    type: tune.type,
    key: formatKeyName(setting.key),
    setting: settingIndex + 1,
    settingCount: settings.length,
    noteCount: notes.length,
    shifts: ours.filter((entry) => entry.shift).length,
    systems: Object.keys(systems),
    agreements,
    barRows,
  };
}

const SYSTEM_LABELS = { lumikey: 'Lumikey', pianoplayer: 'PianoPlayer' };

function printReport(result) {
  console.log(
    `\n== ${result.name} (${result.type}, ${result.key}) — setting ${result.setting}/${result.settingCount}, ${result.noteCount} notes ==`,
  );
  for (const system of result.systems) {
    const label = SYSTEM_LABELS[system];
    const { matches, pct } = result.agreements[system];
    console.log(
      `Agreement with ${label}: ${matches}/${result.noteCount} (${pct.toFixed(1)}%) · our hand shifts: ${result.shifts}`,
    );
  }
  const header = ['bar', 'ours', ...result.systems.flatMap((s) => [SYSTEM_LABELS[s], 'match']), 'notes'];
  console.log(header.map((text, i) => (i === 0 ? text.padStart(4) : i === header.length - 1 ? text : text.padEnd(i === 1 ? 7 : i === 3 ? 10 : 8))).join(' '));
  for (const row of result.barRows) {
    const cells = [String(row.bar).padStart(4), row.ours.join('').padEnd(7)];
    for (const system of result.systems) {
      cells.push(row[system].join('').padEnd(system === 'lumikey' ? 8 : 12));
      cells.push(`${row[`${system}Matches`]}/${row.count}`.padEnd(6));
    }
    console.log(`${cells.join(' ')}  ${row.notes.join(' ')}`);
  }
}

function printHelp() {
  console.log(`Usage: npm run compare -- <tune id or name> [more tunes...] [options]

Compare our fingering against external systems:
  lumikey      @lumikey/piano-fingering-model Transformer (default)
  pianoplayer  marcomusy/pianoplayer via Python (.venv)
  all          both systems

Options:
  --system NAME   lumikey | pianoplayer | all (default lumikey)
  --setting N     thesession.org setting index (default 0)
  --hand-size X   PianoPlayer hand size: XXS XS S M L XL XXL (default M)
  --depth N       PianoPlayer search depth 5..9 (default auto)
  --json          print machine-readable JSON

Examples:
  npm run compare -- 27
  npm run compare -- "The Kesh" "Cooley's"
  npm run compare -- 27 --system all
  npm run compare -- 55 --system pianoplayer --hand-size L`);
}

async function main() {
  const { targets, options } = parseArgs(process.argv.slice(2));
  if (options.help || targets.length === 0) {
    printHelp();
    return;
  }

  const services = { python: null, lumikey: null };
  if (options.systems.includes('pianoplayer')) {
    services.python = findPython();
    if (!services.python) {
      console.error(
        'PianoPlayer is not installed. Run this once from the project folder:\n' +
          '  npm run setup:compare\n' +
          'or point FINGERS_MCGRAW_PYTHON at a Python that has pianoplayer installed.',
      );
      process.exitCode = 1;
      return;
    }
  }
  if (options.systems.includes('lumikey')) {
    try {
      services.lumikey = await loadLumikey();
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
  }

  const results = [];
  for (const target of targets) {
    try {
      const result = await compareTune(target, options, services);
      results.push(result);
      if (!options.json) printReport(result);
    } catch (error) {
      if (options.json) throw error;
      console.error(`\nFailed to compare “${target}”: ${error.message}`);
      process.exitCode = 1;
    }
  }

  if (options.json) {
    console.log(JSON.stringify(results, null, 2));
  } else if (results.length > 1) {
    console.log('\nSummary:');
    for (const result of results) {
      const parts = result.systems.map((system) => {
        const { matches, pct } = result.agreements[system];
        return `${SYSTEM_LABELS[system]} ${pct.toFixed(1)}% (${matches}/${result.noteCount})`;
      });
      console.log(`  ${String(result.id).padStart(6)}  ${result.name.slice(0, 32).padEnd(32)}  ${parts.join(' · ')}`);
    }
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
