/**
 * Tunebook export/import: saved tunes as a zip of ABC .txt files.
 *
 * Export creates a standard ZIP (stored entries, UTF-8 filenames) with one ABC
 * text file per tune, matching the legacy format:
 *
 *   X: 1
 *   T: Tune name
 *   R: reel
 *   M: 4/4
 *   L: 1/8
 *   K: Dmajor
 *   |: ... :|
 *
 * Import reads ZIP files (stored or deflated entries, using the browser's
 * built-in DecompressionStream) and parses those ABC text files.
 */

import { meterForType } from './abc.js';

const KEY_MODE_NAMES = {
  '': 'major',
  major: 'major',
  maj: 'major',
  ion: 'major',
  ionian: 'major',
  modal: 'major',
  dor: 'dorian',
  dorian: 'dorian',
  mix: 'mixolydian',
  mixolydian: 'mixolydian',
  min: 'minor',
  minor: 'minor',
  m: 'minor',
  aeo: 'minor',
  aeolian: 'minor',
  lyd: 'lydian',
  lydian: 'lydian',
  phr: 'phrygian',
  phrygian: 'phrygian',
  loc: 'locrian',
  locrian: 'locrian',
};

/** Convert ABC / thesession.org key spellings into e.g. "Dmajor", "Edorian". */
export function normalizeSessionKey(rawKey) {
  const text = String(rawKey || 'Dmajor').trim();
  const match = /^([A-Ga-g])([#b]?)\s*([A-Za-z]*)/.exec(text);
  if (!match) return 'Dmajor';
  const root = `${match[1].toUpperCase()}${match[2] ? match[2].toLowerCase() : ''}`;
  const modeRaw = String(match[3] || '').toLowerCase();
  const mode = KEY_MODE_NAMES[modeRaw] ?? 'major';
  return `${root}${mode}`;
}

function displayType(type) {
  const cleaned = String(type || 'tune').trim() || 'tune';
  return `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`;
}

function sanitizeFilenamePart(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
}

function tuneTitle(entry) {
  const name = entry?.tune?.name || entry?.name || 'Untitled';
  return String(name).replace(/\s+/g, ' ').trim() || 'Untitled';
}

function tuneType(entry) {
  const type = entry?.tune?.type || entry?.type || 'tune';
  return String(type).trim().toLowerCase() || 'tune';
}

function selectedSetting(entry) {
  const settings = Array.isArray(entry?.tune?.settings) ? entry.tune.settings : [];
  if (settings.length === 0) return null;
  const index = Number.isInteger(entry?.settingIndex) ? entry.settingIndex : 0;
  return settings[Math.min(Math.max(0, index), settings.length - 1)] || settings[0];
}

/** Build the ABC text for one saved tune entry. */
export function buildTuneText(entry) {
  const setting = selectedSetting(entry);
  if (!setting) return null;
  const name = tuneTitle(entry);
  const type = tuneType(entry);
  const key = normalizeSessionKey(setting.key || 'Dmajor');
  const meter = meterForType(type);
  const body = String(setting.abc || '')
    .replace(/\r\n?/g, '\n')
    .replace(/!/g, '\n')
    .trim();
  return `X: 1\nT: ${name}\nR: ${type}\nM: ${meter}\nL: 1/8\nK: ${key}\n${body}\n`;
}

/** Build `{ name, text }` file records for the zip export. */
export function buildTunebookFiles(entries) {
  const files = [];
  const usedNames = new Set();
  const sorted = (Array.isArray(entries) ? entries : []).slice().sort((a, b) => {
    const typeCompare = tuneType(a).localeCompare(tuneType(b));
    if (typeCompare !== 0) return typeCompare;
    return tuneTitle(a).localeCompare(tuneTitle(b));
  });
  for (const entry of sorted) {
    const text = buildTuneText(entry);
    if (text === null) continue;
    const stem = `${sanitizeFilenamePart(tuneTitle(entry)) || 'Untitled'} (${displayType(
      tuneType(entry),
    )})`;
    let fileName = `${stem}.txt`;
    let suffix = 1;
    while (usedNames.has(fileName.toLowerCase())) {
      fileName = `${stem}-${suffix}.txt`;
      suffix += 1;
    }
    usedNames.add(fileName.toLowerCase());
    files.push({ name: fileName, text });
  }
  return files;
}

/**
 * Parse one ABC tune text file (one tune per file, as exported by the old
 * tunebook software) into tune fields ready to store in the saved tunes list.
 */
export function parseTuneText(rawText, fileName = 'tune.txt') {
  const text = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const headers = {};
  const aliases = [];
  const bodyLines = [];
  let inBody = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    if (!inBody) {
      const match = /^([A-Za-z]):\s*(.*)$/.exec(line);
      if (match) {
        const field = match[1].toLowerCase();
        const value = match[2].trim();
        if (field === 'k') {
          headers.k = value;
          inBody = true;
        } else if (field === 't') {
          if (!headers.t) headers.t = value;
          else if (value) aliases.push(value);
        } else if (field === 'r') {
          if (!headers.r) headers.r = value;
        } else if (!(field in headers)) {
          headers[field] = value;
        }
        continue;
      }
      if (line.trim() === '') continue;
      bodyLines.push(line);
      continue;
    }
    bodyLines.push(line);
  }

  const baseName = String(fileName || '').split('/').pop() || 'tune.txt';
  const stem = baseName.replace(/\.[^.]+$/, '');
  const nameMatch = /^(.*?)\s*\(([^)]+)\)(?:-\d+)?$/.exec(stem);
  const fileTitle = (nameMatch ? nameMatch[1] : stem.replace(/-\d+$/, '')).trim();
  const fileType = nameMatch ? nameMatch[2].trim().toLowerCase() : '';

  const name = (headers.t || fileTitle || 'Untitled').trim() || 'Untitled';
  const type = (headers.r || fileType || 'tune').trim().toLowerCase() || 'tune';
  const body = bodyLines.join('\n').trim();
  if (!body) return null;

  return {
    name,
    type,
    aliases,
    key: normalizeSessionKey(headers.k || 'Dmajor'),
    abc: body,
  };
}

/* ------------------------------------------------------------------ */
/* Minimal ZIP writer (stored entries) + reader (stored / deflated)    */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const day =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, day };
}

/**
 * Create a zip archive from `{ name, text }` or `{ name, data }` entries.
 * Uses the ZIP "stored" method (no compression), which is plenty for small
 * ABC text files and works everywhere.
 *
 * @returns {Uint8Array}
 */
export function createZip(files) {
  const encoder = new TextEncoder();
  const { time, day } = dosDateTime(new Date());
  const entries = (Array.isArray(files) ? files : []).map((file) => {
    const nameBytes = encoder.encode(String(file.name));
    const data =
      file.data instanceof Uint8Array ? file.data : encoder.encode(String(file.text ?? ''));
    return { nameBytes, data, crc: crc32(data), localOffset: 0 };
  });

  let localSize = 0;
  for (const entry of entries) {
    entry.localOffset = localSize;
    localSize += 30 + entry.nameBytes.length + entry.data.length;
  }
  const centralSize = entries.reduce((sum, entry) => sum + 46 + entry.nameBytes.length, 0);
  const totalSize = localSize + centralSize + 22;
  const bytes = new Uint8Array(totalSize);
  const view = new DataView(bytes.buffer);

  let offset = 0;
  for (const entry of entries) {
    view.setUint32(offset, 0x04034b50, true); // local file header
    view.setUint16(offset + 4, 20, true); // version needed
    view.setUint16(offset + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 8, 0, true); // method: stored
    view.setUint16(offset + 10, time, true);
    view.setUint16(offset + 12, day, true);
    view.setUint32(offset + 14, entry.crc, true);
    view.setUint32(offset + 18, entry.data.length, true);
    view.setUint32(offset + 22, entry.data.length, true);
    view.setUint16(offset + 26, entry.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra length
    offset += 30;
    bytes.set(entry.nameBytes, offset);
    offset += entry.nameBytes.length;
    bytes.set(entry.data, offset);
    offset += entry.data.length;
  }

  const centralStart = offset;
  for (const entry of entries) {
    view.setUint32(offset, 0x02014b50, true); // central directory header
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 10, 0, true); // method: stored
    view.setUint16(offset + 12, time, true);
    view.setUint16(offset + 14, day, true);
    view.setUint32(offset + 16, entry.crc, true);
    view.setUint32(offset + 20, entry.data.length, true);
    view.setUint32(offset + 24, entry.data.length, true);
    view.setUint16(offset + 28, entry.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // extra length
    view.setUint16(offset + 32, 0, true); // comment length
    view.setUint16(offset + 34, 0, true); // disk start
    view.setUint16(offset + 36, 0, true); // internal attrs
    view.setUint32(offset + 38, 0, true); // external attrs
    view.setUint32(offset + 42, entry.localOffset, true);
    offset += 46;
    bytes.set(entry.nameBytes, offset);
    offset += entry.nameBytes.length;
  }

  view.setUint32(offset, 0x06054b50, true); // end of central directory
  view.setUint16(offset + 4, 0, true); // this disk
  view.setUint16(offset + 6, 0, true); // central directory disk
  view.setUint16(offset + 8, entries.length, true);
  view.setUint16(offset + 10, entries.length, true);
  view.setUint32(offset + 12, centralSize, true);
  view.setUint32(offset + 16, centralStart, true);
  view.setUint16(offset + 20, 0, true); // comment length
  return bytes;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress deflated zip files.');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Read a zip archive into `{ name, data }` entries.
 * @param {ArrayBuffer | Uint8Array} input
 * @returns {Promise<{name: string, data: Uint8Array}[]>}
 */
export async function readZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let eocd = -1;
  const minOffset = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('That file is not a valid zip archive.');

  const entryCount = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || centralOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported.');
  }

  const decoder = new TextDecoder('utf-8');
  const result = [];
  let cursor = centralOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('That zip archive is damaged or has an unsupported layout.');
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = decoder.decode(nameBytes);
    cursor += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Could not read zip entry “${name}”.`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) {
      data = compressed.slice();
    } else if (method === 8) {
      data = await inflateRaw(compressed);
    } else {
      throw new Error(`Unsupported compression in zip entry “${name}”.`);
    }
    result.push({ name, data });
  }
  return result;
}

/** Parse every ABC .txt/.abc tune in a zip archive. */
export async function parseTunebookZip(input) {
  const zipEntries = await readZip(input);
  const decoder = new TextDecoder('utf-8');
  const tunes = [];
  const skipped = [];
  for (const entry of zipEntries) {
    const baseName = entry.name.split('/').pop() || entry.name;
    if (entry.name.startsWith('__MACOSX/') || baseName.startsWith('._')) {
      skipped.push(entry.name);
      continue;
    }
    const lower = baseName.toLowerCase();
    if (!lower.endsWith('.txt') && !lower.endsWith('.abc')) {
      skipped.push(entry.name);
      continue;
    }
    const text = decoder.decode(entry.data).replace(/^\uFEFF/, '');
    const parsed = parseTuneText(text, baseName);
    if (!parsed) {
      skipped.push(entry.name);
      continue;
    }
    tunes.push({ ...parsed, fileName: entry.name });
  }
  return { tunes, skipped };
}

/** Export saved tune entries to a zip of ABC .txt files. */
export function buildTunebookZip(entries) {
  const files = buildTunebookFiles(entries);
  return createZip(files);
}
