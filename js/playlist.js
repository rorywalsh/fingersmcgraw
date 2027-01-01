/**
 * Helpers for grouping saved tunes by tune type and building no-repeat
 * playback queues.
 */

const TYPE_PLURALS = {
  reel: 'Reels',
  jig: 'Jigs',
  'double jig': 'Double jigs',
  'single jig': 'Single jigs',
  'slip jig': 'Slip jigs',
  hornpipe: 'Hornpipes',
  polka: 'Polkas',
  slide: 'Slides',
  waltz: 'Waltzes',
  march: 'Marches',
  barndance: 'Barndances',
  strathspey: 'Strathspeys',
  'set dance': 'Set dances',
  'long dance': 'Long dances',
  air: 'Airs',
  song: 'Songs',
  tune: 'Tunes',
  other: 'Other tunes',
};

export function normalizeTuneType(type) {
  const cleaned = String(type || 'tune').trim().toLowerCase();
  return cleaned || 'tune';
}

export function tuneTypeGroupLabel(type) {
  const normalized = normalizeTuneType(type);
  if (TYPE_PLURALS[normalized]) return TYPE_PLURALS[normalized];
  const words = normalized.split(/\s+/).map((word) =>
    word ? word[0].toUpperCase() + word.slice(1) : word,
  );
  const label = words.join(' ');
  return /s$/i.test(label) ? label : `${label}s`;
}

/**
 * Group saved tunes into type sections, sorted alphabetically by label and by
 * tune name inside each section.
 *
 * @param {Array<{name?: string, type?: string}>} entries
 * @returns {{type: string, label: string, entries: Array<{name?: string, type?: string}>}[]}
 */
export function groupSavedTunesByType(entries) {
  const groups = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const type = normalizeTuneType(entry?.type);
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type).push(entry);
  }
  return [...groups.entries()]
    .map(([type, list]) => ({
      type,
      label: tuneTypeGroupLabel(type),
      entries: list.slice().sort((a, b) =>
        String(a?.name || '').localeCompare(String(b?.name || '')),
      ),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Fisher–Yates shuffle; returns a new array containing every entry once. */
export function shuffleEntries(entries, random = Math.random) {
  const result = Array.isArray(entries) ? entries.slice() : [];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const temp = result[i];
    result[i] = result[j];
    result[j] = temp;
  }
  return result;
}
