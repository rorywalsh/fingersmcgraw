import {
  annotateAbc,
  buildAbc,
  collectNotes,
  extractBars,
  formatKeyName,
  hasChordSymbols,
  meterForType,
} from './abc.js';
import { computeFingering } from './fingering.js';
import { predictLumikeyFingering } from './lumikey.js';
import {
  buildPlaybackEvents,
  getPlaybackPosition,
  isPlaying,
  playEvents,
  stopPlayback,
} from './playback.js';
import { detectChords, getKeyInfo } from './chords.js';
import {
  groupSavedTunesByType,
  normalizeTuneType,
  shuffleEntries,
} from './playlist.js';
import {
  buildTunebookZip,
  parseTunebookZip,
} from './tunebook.js';

const API_BASE = 'https://thesession.org';
const APP_VERSION = 'v23';
const SAVED_TUNES_KEY = 'fingers-mcgraw:saved-tunes';
const SUGGESTIONS = [
  "Cooley's",
  'The Kesh',
  'Drowsy Maggie',
  "Morrison's",
  'The Butterfly',
  'The Sally Gardens',
];

const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const resultsPanel = document.getElementById('results-panel');
const savedPanel = document.getElementById('saved-panel');
const tuneHeader = document.getElementById('tune-header');
const sheetStatus = document.getElementById('sheet-status');
const sheetMusic = document.getElementById('sheet-music');
const tabSearch = document.getElementById('tab-search');
const tabSheet = document.getElementById('tab-sheet');
const installButton = document.getElementById('install-button');
const installHint = document.getElementById('install-hint');
const installHintText = document.getElementById('install-hint-text');
const installHintClose = document.getElementById('install-hint-close');
const appVersionEl = document.getElementById('app-version');
const tunebookFileInput = document.getElementById('tunebook-file');

const state = {
  results: [],
  totalResults: 0,
  selectedId: null,
  tune: null,
  settingIndex: 0,
  showFingering: true,
  fingerPosition: 'above',
  fingeringEngine: 'lumikey', // 'lumikey' | 'builtin'
  showChords: true,
  playbackBpm: 120,
  savedPlaylist: null,
  sheetStale: false,
  tunebookStatus: '',
  tuneCache: new Map(),
  savedTunes: loadSavedTunes(),
  searchSeq: 0,
  tuneSeq: 0,
};

function loadSavedTunes() {
  try {
    const raw = window.localStorage.getItem(SAVED_TUNES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && Number.isInteger(Number(entry.id)) && typeof entry.name === 'string')
      .map((entry) => ({
        ...entry,
        id: Number(entry.id),
        settingIndex: Number.isInteger(entry.settingIndex) && entry.settingIndex >= 0 ? entry.settingIndex : 0,
      }));
  } catch {
    return [];
  }
}

function persistSavedTunes() {
  try {
    window.localStorage.setItem(SAVED_TUNES_KEY, JSON.stringify(state.savedTunes));
    return true;
  } catch (error) {
    // If storage is full, keep the saved-tune list even if we have to drop
    // the embedded tune copies (the service worker still caches them).
    try {
      const metadataOnly = state.savedTunes.map(({ tune, ...rest }) => rest);
      window.localStorage.setItem(SAVED_TUNES_KEY, JSON.stringify(metadataOnly));
      return true;
    } catch {
      console.warn('Could not save tunes on this device:', error);
      return false;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Small DOM helpers                                                   */
/* ------------------------------------------------------------------ */

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'dataset') Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function setStatus(message, kind) {
  sheetStatus.replaceChildren();
  sheetStatus.className = kind ? `sheet-status is-${kind}` : 'sheet-status';
  if (message) {
    sheetStatus.append(
      typeof message === 'string' ? document.createTextNode(message) : message,
    );
  }
}

function sheetPlaceholder(bigNote, message) {
  return h(
    'div',
    { class: 'sheet-placeholder' },
    h('div', {},
      h('span', { class: 'big-note', 'aria-hidden': 'true', text: bigNote }),
      h('p', { text: message }),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Sidebar: welcome + search results                                   */
/* ------------------------------------------------------------------ */

function showWelcome() {
  const chips = h(
    'div',
    { class: 'chips' },
    SUGGESTIONS.map((name) =>
      h('button', {
        class: 'chip',
        type: 'button',
        text: name,
        onClick: () => {
          searchInput.value = name;
          runSearch(name);
        },
      }),
    ),
  );
  resultsPanel.replaceChildren(
    h(
      'div',
      { class: 'welcome' },
      h('h2', { text: 'Search for a tune' }),
      h('p', {
        text: "Search thesession.org's tune database, pick a tune, and get sheet music with suggested right-hand fingerings and basic chord symbols.",
      }),
      h('p', { class: 'chips-label', text: 'Try one of these' }),
      chips,
    ),
  );
}

function resultsHeading(label, countText) {
  return h(
    'div',
    { class: 'results-heading' },
    h('h2', { text: label }),
    countText ? h('span', { class: 'results-count', text: countText }) : null,
  );
}

function renderResultsLoading(query) {
  resultsPanel.replaceChildren(
    resultsHeading('Results', ''),
    h('div', { class: 'results-message' }, 'Searching for ', h('strong', { text: `“${query}”` }), '…'),
  );
}

function renderResultsError(query, error) {
  resultsPanel.replaceChildren(
    resultsHeading('Results', ''),
    h(
      'div',
      { class: 'results-message' },
      h('p', { text: `Couldn't search for “${query}”. ${error.message || ''}` }),
      h('button', {
        class: 'btn btn-ghost',
        type: 'button',
        text: 'Try again',
        onClick: () => runSearch(query),
      }),
    ),
  );
}

function renderResults(query) {
  const results = state.results;
  if (results.length === 0) {
    resultsPanel.replaceChildren(
      resultsHeading('Results', '0 tunes'),
      h('div', { class: 'results-message' },
        h('p', {}, 'No tunes found for ', h('strong', { text: `“${query}”` }), '.'),
        h('p', { text: 'Try a shorter or differently spelled name.' }),
      ),
    );
    return;
  }

  const countText =
    state.totalResults > results.length
      ? `Showing ${results.length} of ${state.totalResults}`
      : `${results.length} ${results.length === 1 ? 'tune' : 'tunes'}`;

  const list = h(
    'ul',
    { class: 'results-list' },
    results.map((tune) =>
      h(
        'li',
        {},
        h(
          'button',
          {
            class: 'result-item',
            type: 'button',
            dataset: { id: String(tune.id) },
            onClick: () => openTune(tune.id),
          },
          h('span', { class: 'result-name', text: tune.name }),
          tune.alias ? h('span', { class: 'result-alias', text: `also known as ${tune.alias}` }) : null,
          h('span', { class: 'result-meta' },
            h('span', { class: 'badge', text: tune.type || 'tune' }),
          ),
        ),
      ),
    ),
  );

  resultsPanel.replaceChildren(resultsHeading('Results', countText), list);
  renderResultsSelection();
}

function renderResultsSelection() {
  for (const item of resultsPanel.querySelectorAll('.result-item')) {
    if (item.dataset.id === String(state.selectedId)) {
      item.setAttribute('aria-current', 'true');
    } else {
      item.removeAttribute('aria-current');
    }
  }
}

function exportTunebook() {
  if (state.savedTunes.length === 0) return;
  try {
    const bytes = buildTunebookZip(state.savedTunes);
    const blob = new Blob([bytes], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'fingers-mcgraw-tunebook.zip';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    state.tunebookStatus = `Exported ${state.savedTunes.length} ${
      state.savedTunes.length === 1 ? 'tune' : 'tunes'
    }.`;
  } catch (error) {
    console.warn('Could not export tunebook:', error);
    state.tunebookStatus = 'Export failed.';
  }
  renderSavedPanel();
}

function nextLocalTuneId() {
  const used = new Set(state.savedTunes.map((entry) => Number(entry.id)));
  let id = -1;
  while (used.has(id)) id -= 1;
  return id;
}

async function importTunebookFile(file) {
  if (!file) return;
  state.tunebookStatus = 'Importing…';
  renderSavedPanel();
  try {
    const buffer = await file.arrayBuffer();
    const { tunes, skipped } = await parseTunebookZip(buffer);
    const existing = new Set(
      state.savedTunes.map(
        (entry) => `${String(entry.name || '').trim().toLowerCase()}|${normalizeTuneType(entry.type)}`,
      ),
    );
    let imported = 0;
    let duplicates = 0;
    const now = Date.now();
    for (const tune of tunes) {
      const signature = `${tune.name.trim().toLowerCase()}|${normalizeTuneType(tune.type)}`;
      if (existing.has(signature)) {
        duplicates += 1;
        continue;
      }
      existing.add(signature);
      const id = nextLocalTuneId();
      const settingId = `${id}-0`;
      const storedTune = {
        id,
        name: tune.name,
        type: tune.type,
        aliases: tune.aliases || [],
        settings: [
          {
            id: settingId,
            key: tune.key,
            abc: tune.abc,
            date: new Date(now).toISOString(),
          },
        ],
        imported: true,
        sourceFile: tune.fileName || '',
      };
      state.tuneCache.set(id, storedTune);
      state.savedTunes.unshift({
        id,
        name: tune.name,
        type: tune.type,
        alias: '',
        settingIndex: 0,
        savedAt: now + imported,
        imported: true,
        tune: storedTune,
      });
      imported += 1;
    }
    persistSavedTunes();
    const notes = [];
    if (imported > 0) {
      notes.push(`Imported ${imported} ${imported === 1 ? 'tune' : 'tunes'}.`);
    }
    if (duplicates > 0) notes.push(`Skipped ${duplicates} already saved.`);
    if (skipped.length > 0 && imported === 0 && duplicates === 0) {
      notes.push('No ABC tunes found in that zip.');
    }
    state.tunebookStatus = notes.join(' ') || 'No ABC tunes found in that zip.';
  } catch (error) {
    console.warn('Could not import tunebook:', error);
    state.tunebookStatus = error?.message || 'Import failed.';
  }
  renderSavedPanel();
}

function savedToolbar() {
  return h(
    'div',
    { class: 'saved-toolbar' },
    h('button', {
      class: 'btn btn-ghost saved-tool-button',
      type: 'button',
      text: 'Export zip',
      title: 'Export all saved tunes as a zip of ABC .txt files',
      disabled: state.savedTunes.length === 0,
      onClick: () => exportTunebook(),
    }),
    h('button', {
      class: 'btn btn-ghost saved-tool-button',
      type: 'button',
      text: 'Import zip',
      title: 'Import tunes from a zip of ABC .txt files',
      onClick: () => tunebookFileInput?.click(),
    }),
    h('span', {
      class: 'saved-toolbar-status',
      role: 'status',
      'aria-live': 'polite',
      text: state.tunebookStatus,
    }),
  );
}

function renderSavedPanel() {
  if (!savedPanel) return;
  const count = state.savedTunes.length;
  if (count === 0) {
    savedPanel.replaceChildren(
      resultsHeading('Saved tunes', '0 tunes'),
      savedToolbar(),
      h('p', {
        class: 'saved-empty',
        text: 'No saved tunes yet. Save a tune with ☆ Save, or import a zip of ABC .txt files.',
      }),
    );
    savedPanel.hidden = false;
    return;
  }
  const activeType = state.savedPlaylist?.type ?? null;
  const groups = groupSavedTunesByType(state.savedTunes);
  const container = h(
    'div',
    { class: 'saved-groups' },
    groups.map((group) => {
      const isActive = activeType === group.type;
      const heading = h(
        'div',
        { class: 'results-heading saved-group-heading' },
        h('h3', { class: 'saved-group-title', text: group.label }),
        h('span', {
          class: 'results-count',
          text: `${group.entries.length} ${group.entries.length === 1 ? 'tune' : 'tunes'}`,
        }),
        h('button', {
          class: 'btn btn-primary saved-group-play',
          type: 'button',
          text: isActive ? '■ Stop' : '▶ Play',
          title: isActive ? `Stop ${group.label}` : `Play ${group.label} (each tune 3 times, no repeats)`,
          'aria-label': isActive
            ? `Stop ${group.label} group playback`
            : `Play all ${group.label}`,
          onClick: () => {
            if (isActive) {
              stopPlaybackAndReset();
            } else {
              startSavedGroupPlayback(group.type).catch((error) =>
                console.warn('Group playback failed:', error),
              );
            }
          },
        }),
      );
      const list = h(
        'ul',
        { class: 'saved-list' },
        group.entries.map((entry) =>
          h(
            'li',
            { class: 'saved-row' },
            h(
              'button',
              {
                class: 'result-item saved-open',
                type: 'button',
                dataset: { id: String(entry.id) },
                onClick: () => openTune(entry.id, { settingIndex: entry.settingIndex }),
              },
              h('span', { class: 'result-name', text: entry.name }),
              entry.alias ? h('span', { class: 'result-alias', text: `also known as ${entry.alias}` }) : null,
              h('span', { class: 'result-meta' },
                h('span', { class: 'badge badge-green', text: entry.type || 'tune' }),
              ),
            ),
            h('button', {
              class: 'saved-remove',
              type: 'button',
              text: '×',
              title: 'Remove from saved tunes',
              'aria-label': `Remove ${entry.name} from saved tunes`,
              onClick: () => removeSavedTune(entry.id),
            }),
          ),
        ),
      );
      return h('section', { class: `saved-group${isActive ? ' is-playing' : ''}` }, heading, list);
    }),
  );
  savedPanel.replaceChildren(
    resultsHeading('Saved tunes', `${count} ${count === 1 ? 'tune' : 'tunes'}`),
    savedToolbar(),
    container,
  );
  savedPanel.hidden = false;
  updateSavedPlayingHighlight();
}

function updateSavedPlayingHighlight() {
  if (!savedPanel) return;
  const activeId =
    state.tune && (isPlaying() || state.savedPlaylist)
      ? String(state.tune.id)
      : null;
  for (const item of savedPanel.querySelectorAll('.saved-open')) {
    const isPlayingTune = activeId !== null && item.dataset.id === activeId;
    if (isPlayingTune) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
    const row = item.closest('.saved-row');
    if (row) row.classList.toggle('is-playing', isPlayingTune);
  }
}

function isTuneSaved(id) {
  return state.savedTunes.some((entry) => entry.id === Number(id));
}

function updateSaveButton() {
  const button = document.getElementById('save-tune-button');
  if (!button || !state.tune) return;
  const saved = isTuneSaved(state.tune.id);
  button.textContent = saved ? '★ Saved' : '☆ Save';
  button.classList.toggle('btn-saved', saved);
  button.setAttribute('aria-pressed', saved ? 'true' : 'false');
}

function removeSavedTune(id) {
  const numericId = Number(id);
  state.savedTunes = state.savedTunes.filter((entry) => entry.id !== numericId);
  persistSavedTunes();
  renderSavedPanel();
  updateSaveButton();
}

function toggleSavedTune() {
  if (!state.tune) return;
  const id = Number(state.tune.id);
  if (isTuneSaved(id)) {
    removeSavedTune(id);
    return;
  }
  state.savedTunes.unshift({
    id,
    name: state.tune.name,
    type: state.tune.type || 'tune',
    alias: state.tune.aliases?.[0] || '',
    settingIndex: state.settingIndex,
    savedAt: Date.now(),
    tune: state.tune,
  });
  persistSavedTunes();
  renderSavedPanel();
  updateSaveButton();
}

function updateSavedTuneSetting(id, settingIndex) {
  const entry = state.savedTunes.find((item) => item.id === Number(id));
  if (!entry) return;
  entry.settingIndex = settingIndex;
  persistSavedTunes();
}

/* ------------------------------------------------------------------ */
/* Searching and opening tunes                                         */
/* ------------------------------------------------------------------ */

async function runSearch(rawQuery) {
  const query = rawQuery.trim();
  if (!query) {
    showWelcome();
    return;
  }
  const seq = ++state.searchSeq;
  renderResultsLoading(query);
  try {
    const url = `${API_BASE}/tunes/search?q=${encodeURIComponent(query)}&format=json&perpage=50`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`thesession.org responded with HTTP ${response.status}.`);
    }
    const data = await response.json();
    if (seq !== state.searchSeq) return;
    state.results = Array.isArray(data.tunes) ? data.tunes : [];
    state.totalResults = Number(data.total) || state.results.length;
    renderResults(query);
    if (state.results.length > 0) {
      await openTune(state.results[0].id);
    }
  } catch (error) {
    if (seq !== state.searchSeq) return;
    renderResultsError(query, error);
  }
}

async function fetchTune(id) {
  if (state.tuneCache.has(id)) return state.tuneCache.get(id);
  const saved = state.savedTunes.find((entry) => entry.id === Number(id));
  if (saved?.tune && saved.imported) {
    state.tuneCache.set(id, saved.tune);
    return saved.tune;
  }
  try {
    const response = await fetch(`${API_BASE}/tunes/${id}?format=json`);
    if (!response.ok) {
      throw new Error(`thesession.org responded with HTTP ${response.status}.`);
    }
    const tune = await response.json();
    state.tuneCache.set(id, tune);
    return tune;
  } catch (error) {
    // Saved tunes carry their own tune data so they open offline.
    if (saved?.tune) return saved.tune;
    throw error;
  }
}

function shouldRenderSheetNow() {
  const mobileLayout = window.matchMedia?.('(max-width: 860px)').matches === true;
  return !mobileLayout || document.body.dataset.view === 'sheet';
}

function selectTuneForDisplay(tune, settingIndex, options = {}) {
  const { keepView = false } = options;
  const settings = Array.isArray(tune.settings) ? tune.settings : [];
  const requested = Number.isInteger(settingIndex) ? settingIndex : 0;
  state.tune = tune;
  state.settingIndex = Math.min(Math.max(0, requested), Math.max(0, settings.length - 1));

  setStatus('', null);
  if (!keepView) setMobileView('sheet');
  renderTuneHeader();
  updateHash();
  if (!keepView || shouldRenderSheetNow()) {
    state.sheetStale = false;
    renderSheet();
  } else {
    // Keep the mobile Tunes tab visible while a saved-tune group plays; the
    // sheet is rendered lazily when the user switches to the Sheet tab.
    state.sheetStale = true;
  }
}

async function openTune(id, options = {}) {
  const numericId = Number(id);
  const seq = ++state.tuneSeq;
  stopPlaybackAndReset();
  state.selectedId = numericId;
  renderResultsSelection();

  tuneHeader.hidden = true;
  tuneHeader.replaceChildren();
  sheetMusic.replaceChildren();
  setStatus('Loading tune…', 'loading');

  try {
    const tune = await fetchTune(numericId);
    if (seq !== state.tuneSeq) return;
    state.tuneCache.set(numericId, tune);
    selectTuneForDisplay(tune, options.settingIndex);
  } catch (error) {
    if (seq !== state.tuneSeq) return;
    showSheetError(
      `Couldn't load that tune. ${error.message || ''}`.trim(),
      () => openTune(numericId, options),
    );
  }
}

function updateHash() {
  if (!state.tune) return;
  const params = new URLSearchParams();
  params.set('tune', String(state.tune.id));
  if (state.settingIndex > 0) params.set('setting', String(state.settingIndex));
  const hash = `#${params.toString()}`;
  if (window.location.hash !== hash) {
    window.history.replaceState(null, '', hash);
  }
}

function readHash() {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const tuneId = Number.parseInt(params.get('tune') ?? '', 10);
  const setting = Number.parseInt(params.get('setting') ?? '', 10);
  return {
    tuneId: Number.isFinite(tuneId) && tuneId !== 0 ? tuneId : null,
    settingIndex: Number.isFinite(setting) && setting >= 0 ? setting : 0,
  };
}

/* ------------------------------------------------------------------ */
/* Tune header                                                         */
/* ------------------------------------------------------------------ */

function renderTuneHeader() {
  const tune = state.tune;
  const settings = Array.isArray(tune.settings) ? tune.settings : [];
  const setting = settings[state.settingIndex];
  if (!setting) {
    tuneHeader.hidden = true;
    return;
  }

  const aliases = (Array.isArray(tune.aliases) ? tune.aliases : []).filter(
    (alias) => alias && alias.toLowerCase() !== String(tune.name).toLowerCase(),
  );

  const settingSelect = h(
    'select',
    {
      id: 'setting-select',
      'aria-label': 'Tune setting',
      onChange: (event) => {
        stopPlaybackAndReset();
        state.settingIndex = Number(event.target.value);
        updateSavedTuneSetting(state.tune.id, state.settingIndex);
        renderSheet();
        updateHash();
      },
    },
    settings.map((s, index) =>
      h('option', {
        value: String(index),
        text: `Setting ${index + 1} · ${formatKeyName(s.key)}${s.date ? ` · ${String(s.date).slice(0, 10)}` : ''}`,
      }),
    ),
  );
  settingSelect.value = String(state.settingIndex);
  if (settings.length <= 1) settingSelect.disabled = true;

  const chordToggle = h('input', {
    id: 'toggle-chords',
    type: 'checkbox',
    checked: state.showChords,
    onChange: (event) => {
      state.showChords = event.target.checked;
      renderSheet();
    },
  });

  const engineSelect = h(
    'select',
    {
      id: 'engine-select',
      'aria-label': 'Fingering engine',
      onChange: (event) => {
        state.fingeringEngine = event.target.value;
        renderSheet();
      },
    },
    h('option', { value: 'lumikey', text: 'AI model (Lumikey)' }),
    h('option', { value: 'builtin', text: 'Built-in heuristic' }),
  );
  engineSelect.value = state.fingeringEngine;

  const fingeringToggle = h('input', {
    id: 'toggle-fingering',
    type: 'checkbox',
    checked: state.showFingering,
    onChange: (event) => {
      state.showFingering = event.target.checked;
      renderSheet();
    },
  });

  const positionSelect = h(
    'select',
    {
      id: 'position-select',
      'aria-label': 'Fingering position',
      onChange: (event) => {
        state.fingerPosition = event.target.value;
        renderSheet();
      },
    },
    h('option', { value: 'above', text: 'Above notes' }),
    h('option', { value: 'below', text: 'Below notes' }),
  );

  const tempoSelect = h(
    'select',
    {
      id: 'tempo-select',
      'aria-label': 'Playback tempo in beats per minute',
      onChange: (event) => {
        state.playbackBpm = Number(event.target.value);
        if (isPlaying()) restartPlaybackAtCurrentPosition();
      },
    },
    [80, 100, 120, 140, 160, 180].map((bpm) =>
      h('option', { value: String(bpm), text: `♩ = ${bpm}` }),
    ),
  );
  tempoSelect.value = String(state.playbackBpm);

  const settingUrl = tune.imported
    ? `${API_BASE}/tunes/search?q=${encodeURIComponent(tune.name)}`
    : `${tune.url || `${API_BASE}/tunes/${tune.id}`}#setting${setting.id ?? ''}`;

  const headerChildren = [
    h('div', { class: 'tune-title-row' },
      h('h2', { class: 'tune-title', text: tune.name }),
      h('span', { class: 'badge', text: tune.type || 'tune' }),
    ),
    aliases.length > 0
      ? h('p', { class: 'tune-alias', text: `Also known as ${aliases.slice(0, 4).join(' · ')}${aliases.length > 4 ? ' …' : ''}` })
      : null,
    h('div', { class: 'tune-controls' },
      h('label', { class: 'control' }, 'Setting', settingSelect),
      h('label', { class: 'control' }, 'Engine', engineSelect),
      h('label', { class: 'control control-check' }, chordToggle, 'Show chords'),
      h('label', { class: 'control control-check' }, fingeringToggle, 'Show right-hand fingering'),
      h('label', { class: 'control' }, 'Position', positionSelect),
      h('span', { class: 'controls-spacer' }),
      h('label', { class: 'control' }, 'Tempo', tempoSelect),
      h('button', {
        id: 'play-button',
        class: 'btn btn-primary',
        type: 'button',
        text: '▶ Play',
        'aria-pressed': 'false',
        onClick: () => togglePlayback(),
      }),
      h('button', {
        id: 'save-tune-button',
        class: isTuneSaved(tune.id) ? 'btn btn-ghost btn-saved' : 'btn btn-ghost',
        type: 'button',
        text: isTuneSaved(tune.id) ? '★ Saved' : '☆ Save',
        title: 'Save this tune on this device for quick access',
        'aria-pressed': isTuneSaved(tune.id) ? 'true' : 'false',
        onClick: () => toggleSavedTune(),
      }),
      h('button', {
        class: 'btn btn-ghost',
        type: 'button',
        text: 'Print / Save PDF',
        onClick: () => window.print(),
      }),
    ),
    h('div', { class: 'tune-links' },
      h('a', {
        href: settingUrl,
        target: '_blank',
        rel: 'noopener',
        text: tune.imported ? 'Search on thesession.org ↗' : 'View on thesession.org ↗',
      }),
      h('span', {
        class: 'meta',
        id: 'sheet-meta',
        title: 'Number of melody notes and hand-position changes in the generated fingering',
      }),
      h('span', { class: 'controls-spacer' }),
      h('span', { class: 'fingering-legend', title: 'Right-hand fingering' },
        ['1', '2', '3', '4', '5'].map((n) => h('span', { text: n })),
        'thumb → pinky',
      ),
    ),
  ];
  tuneHeader.replaceChildren(...headerChildren.filter(Boolean));
  tuneHeader.hidden = false;
  syncFingeringControls();
}

/* Chord symbols occupy the space above the melody staff, so fingerings move
   below the notes whenever chords are shown. */
function syncFingeringControls() {
  const positionSelect = document.getElementById('position-select');
  if (!positionSelect) return;
  const chordsOn = state.showChords;
  positionSelect.value = chordsOn ? 'below' : state.fingerPosition;
  positionSelect.disabled = chordsOn || !state.showFingering;
  positionSelect.title = chordsOn
    ? 'Fingerings are placed below the notes while chords are shown'
    : '';
}

/* ------------------------------------------------------------------ */
/* Playback                                                            */
/* ------------------------------------------------------------------ */

function setPlayButtonState(playing) {
  const button = document.getElementById('play-button');
  if (button) {
    button.textContent = playing ? '■ Stop' : '▶ Play';
    button.classList.toggle('is-playing', playing);
    button.setAttribute('aria-pressed', playing ? 'true' : 'false');
  }
  updateSavedPlayingHighlight();
}

let savedPlaylistSeq = 0;

function stopPlaybackAndReset() {
  savedPlaylistSeq += 1;
  const hadSavedPlaylist = state.savedPlaylist !== null;
  state.savedPlaylist = null;
  stopPlayback();
  setPlayButtonState(false);
  if (hadSavedPlaylist) renderSavedPanel();
}

function getCurrentPlaybackEvents() {
  const tune = state.tune;
  if (!tune) return null;
  const settings = Array.isArray(tune.settings) ? tune.settings : [];
  const setting = settings[state.settingIndex];
  if (!setting) return null;

  const abc = buildAbc(tune.name, tune.type, setting);
  let parsed = null;
  try {
    parsed = window.ABCJS.parseOnly(abc)?.[0];
  } catch (error) {
    parsed = null;
  }
  if (!parsed) return null;

  try {
    const rawBars = extractBars(parsed, abc);
    return buildPlaybackEvents(rawBars);
  } catch (error) {
    console.warn('Could not build playback sequence.', error);
    return null;
  }
}

async function startPlayback(playback, startPosition = 0, options = {}) {
  if (!playback || !Array.isArray(playback.events) || playback.events.length === 0) {
    return false;
  }
  const { repeatCount = Infinity, onEnded = null } = options;
  try {
    setPlayButtonState(true);
    const playOptions = {
      bpm: state.playbackBpm,
      loop: true,
      loopDuration: playback.totalDuration,
      startPosition,
    };
    if (Number.isFinite(repeatCount)) playOptions.repeatCount = repeatCount;
    if (typeof onEnded === 'function') playOptions.onEnded = onEnded;
    await playEvents(playback.events, playOptions);
    return isPlaying();
  } catch (error) {
    console.warn('Playback failed:', error);
    setPlayButtonState(false);
    setStatus('Playback is not available in this browser.', 'error');
    return false;
  }
}

async function togglePlayback() {
  if (isPlaying() || state.savedPlaylist) {
    stopPlaybackAndReset();
    return;
  }
  await startPlayback(getCurrentPlaybackEvents());
}

/** Restart from the current musical position at the newly selected tempo. */
async function restartPlaybackAtCurrentPosition() {
  const position = getPlaybackPosition();
  const playback = getCurrentPlaybackEvents();
  if (!playback) return;
  const playlist = state.savedPlaylist;
  if (playlist) {
    await startPlayback(playback, position, {
      repeatCount: 3,
      onEnded: () => handleSavedPlaylistTrackEnded(playlist.token),
    });
    return;
  }
  await startPlayback(playback, position);
}

/* ------------------------------------------------------------------ */
/* Saved-tune group playback (each tune 3 times, shuffled, no repeats) */
/* ------------------------------------------------------------------ */

async function startSavedGroupPlayback(type) {
  const entries = state.savedTunes.filter(
    (entry) => normalizeTuneType(entry.type) === type,
  );
  if (entries.length === 0) return;
  savedPlaylistSeq += 1;
  const token = savedPlaylistSeq;
  stopPlayback();
  setPlayButtonState(false);
  state.savedPlaylist = {
    token,
    type,
    entries: shuffleEntries(entries),
    index: 0,
  };
  renderSavedPanel();
  await playSavedPlaylistTrack(token);
}

async function playSavedPlaylistTrack(token) {
  const playlist = state.savedPlaylist;
  if (!playlist || playlist.token !== token) return;
  if (playlist.index >= playlist.entries.length) {
    state.savedPlaylist = null;
    setPlayButtonState(false);
    renderSavedPanel();
    return;
  }

  const entry = playlist.entries[playlist.index];
  const numericId = Number(entry.id);
  try {
    const tune =
      state.tuneCache.get(numericId) || entry.tune || (await fetchTune(numericId));
    if (!state.savedPlaylist || state.savedPlaylist.token !== token) return;
    state.tuneCache.set(numericId, tune);
    state.selectedId = numericId;
    renderResultsSelection();
    selectTuneForDisplay(tune, entry.settingIndex, { keepView: true });
    updateSavedPlayingHighlight();

    const playback = getCurrentPlaybackEvents();
    if (!playback || !Array.isArray(playback.events) || playback.events.length === 0) {
      throw new Error('This tune has no playable notes.');
    }
    const started = await startPlayback(playback, 0, {
      repeatCount: 3,
      onEnded: () => handleSavedPlaylistTrackEnded(token),
    });
    if (!started && state.savedPlaylist?.token === token) {
      playlist.index += 1;
      await playSavedPlaylistTrack(token);
    }
  } catch (error) {
    console.warn('Could not play saved tune in group:', error);
    if (!state.savedPlaylist || state.savedPlaylist.token !== token) return;
    playlist.index += 1;
    await playSavedPlaylistTrack(token);
  }
}

function handleSavedPlaylistTrackEnded(token) {
  const playlist = state.savedPlaylist;
  if (!playlist || playlist.token !== token) return;
  setPlayButtonState(false);
  playlist.index += 1;
  if (playlist.index >= playlist.entries.length) {
    state.savedPlaylist = null;
    renderSavedPanel();
    return;
  }
  playSavedPlaylistTrack(token).catch((error) =>
    console.warn('Saved-tune group playback failed:', error),
  );
}

/* ------------------------------------------------------------------ */
/* Sheet music rendering                                               */
/* ------------------------------------------------------------------ */

function showSheetError(message, retry) {
  tuneHeader.hidden = true;
  tuneHeader.replaceChildren();
  sheetMusic.replaceChildren();
  const content = h('span', {}, `${message} `);
  if (retry) {
    content.append(
      h('button', {
        class: 'btn btn-ghost',
        type: 'button',
        text: 'Try again',
        onClick: retry,
      }),
    );
  }
  setStatus(content, 'error');
}

let sheetRenderSeq = 0;

async function renderSheet() {
  const tune = state.tune;
  const renderSeq = ++sheetRenderSeq;
  const settings = Array.isArray(tune.settings) ? tune.settings : [];
  const setting = settings[state.settingIndex];
  if (!setting) {
    showSheetError('This tune has no playable settings.');
    return;
  }

  const baseAbc = buildAbc(tune.name, tune.type, setting);
  let parsed;
  try {
    parsed = window.ABCJS.parseOnly(baseAbc)?.[0];
  } catch (error) {
    parsed = null;
  }
  if (!parsed) {
    showSheetError('Sorry — the ABC notation for this setting could not be read.');
    return;
  }

  const notes = collectNotes(parsed);
  if (notes.length === 0) {
    showSheetError('Sorry — no notes were found in this setting.');
    return;
  }

  const chordsOn = state.showChords;
  const effectiveFingerPosition = chordsOn ? 'below' : state.fingerPosition;

  let keyInfo = null;
  try {
    keyInfo = getKeyInfo(parsed);
  } catch (error) {
    keyInfo = null;
  }

  // Bars are needed for both repeated-bar fingering consistency and chords.
  let bars = null;
  try {
    bars = extractBars(parsed, baseAbc);
  } catch (error) {
    bars = null;
  }
  const soundingBars = bars ? bars.filter((bar) => bar.notes.length > 0) : [];
  const barNoteCounts = soundingBars.map((bar) => bar.notes.length);
  const barSections = soundingBars.map((bar) => bar.lineIndex ?? 0);

  // Detect one basic chord per bar.  With chords off this is skipped entirely.
  let chordPlan = null;
  let chordSymbols = null;
  let hasChords = false;
  if (chordsOn) {
    try {
      if (!bars) bars = extractBars(parsed, baseAbc);
      const detection = detectChords(bars, parsed, {
        meter: meterForType(tune.type),
      });
      chordPlan = detection.byBar;
      hasChords = chordPlan.some((chord) => chord !== null);

      if (hasChords && !hasChordSymbols(parsed)) {
        const symbolByStart = new Map();
        bars.forEach((bar, index) => {
          const chord = chordPlan[index];
          if (chord && bar.notes.length > 0) {
            symbolByStart.set(bar.notes[0].startChar, chord.name);
          }
        });
        chordSymbols = notes.map((note) => symbolByStart.get(note.startChar) ?? null);
      }
    } catch (error) {
      console.warn('Chord generation failed; showing the melody only.', error);
      bars = null;
      chordPlan = null;
      chordSymbols = null;
      hasChords = false;
    }
  }

  let fingering = [];
  let fingerValues = [];
  let usedEngine = state.fingeringEngine;
  if (state.showFingering) {
    if (usedEngine === 'lumikey') {
      try {
        fingerValues = await predictLumikeyFingering(notes);
      } catch (error) {
        console.warn('Lumikey model failed; falling back to built-in fingering.', error);
        usedEngine = 'builtin-fallback';
      }
      if (renderSeq !== sheetRenderSeq) return;
    }
    if (usedEngine !== 'lumikey') {
      fingering = computeFingering(notes, {
        scalePitchClasses: keyInfo?.scale,
        barNoteCounts,
        barSections,
      });
      fingerValues = fingering.map((entry) => entry.finger);
    }
  }
  if (renderSeq !== sheetRenderSeq) return;

  const abcToRender = annotateAbc(
    baseAbc,
    notes,
    fingerValues,
    effectiveFingerPosition,
    chordSymbols,
  );

  sheetMusic.replaceChildren();
  setStatus('', null);

  try {
    window.ABCJS.renderAbc(sheetMusic, abcToRender, {
      responsive: 'resize',
      scale: 1.05,
      staffwidth: 780,
      paddingtop: 6,
      paddingbottom: 6,
      paddingleft: 0,
      paddingright: 0,
      add_classes: true,
    });
  } catch (error) {
    sheetMusic.replaceChildren();
    setStatus('Sorry — the sheet music could not be drawn.', 'error');
    return;
  }

  syncFingeringControls();

  const meta = document.getElementById('sheet-meta');
  if (meta) {
    let text = `${notes.length} notes`;
    if (state.showFingering) {
      if (usedEngine === 'lumikey') {
        text += ' · AI fingering (Lumikey)';
      } else {
        const shifts = fingering.filter((entry) => entry.shift).length;
        text += ` · ${shifts} hand shift${shifts === 1 ? '' : 's'}`;
        if (usedEngine === 'builtin-fallback') text += ' (built-in fallback)';
      }
    }
    if (chordsOn && hasChords) {
      const barCount = chordPlan.filter((chord) => chord !== null).length;
      text += ` · ${barCount} chord${barCount === 1 ? '' : 's'}`;
    }
    meta.textContent = text;
  }
}

/* ------------------------------------------------------------------ */
/* Mobile layout, install prompt & service worker                      */
/* ------------------------------------------------------------------ */

function setMobileView(view) {
  const nextView = view === 'sheet' ? 'sheet' : 'search';
  document.body.dataset.view = nextView;
  const searchActive = nextView === 'search';
  if (tabSearch) {
    tabSearch.classList.toggle('is-active', searchActive);
    tabSearch.setAttribute('aria-selected', String(searchActive));
  }
  if (tabSheet) {
    tabSheet.classList.toggle('is-active', !searchActive);
    tabSheet.setAttribute('aria-selected', String(!searchActive));
  }
}

tabSearch?.addEventListener('click', () => setMobileView('search'));
tabSheet?.addEventListener('click', () => {
  setMobileView('sheet');
  if (state.sheetStale && state.tune) {
    state.sheetStale = false;
    renderTuneHeader();
    renderSheet();
  }
});

const isIOSDevice =
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandaloneMode = () =>
  window.matchMedia?.('(display-mode: standalone)').matches === true ||
  window.navigator.standalone === true;

let deferredInstallPrompt = null;

function showInstallHint(message) {
  if (!installHint || !installHintText) return;
  installHintText.textContent = message;
  installHint.hidden = false;
}

installButton?.addEventListener('click', async () => {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    try {
      await deferredInstallPrompt.userChoice;
    } catch {
      // The user dismissed the prompt or it is unavailable.
    }
    deferredInstallPrompt = null;
    installButton.hidden = true;
    return;
  }
  showInstallHint(
    isIOSDevice
      ? 'To install Fingers McGraw: tap the Share button, then choose “Add to Home Screen”.'
      : 'To install Fingers McGraw, open your browser menu and choose “Install app” or “Add to Home screen”.',
  );
});

installHintClose?.addEventListener('click', () => {
  if (installHint) installHint.hidden = true;
});

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (installButton) installButton.hidden = false;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if (installButton) installButton.hidden = true;
  if (installHint) installHint.hidden = true;
});

if (!isStandaloneMode() && isIOSDevice && installButton) {
  installButton.hidden = false;
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((registration) => {
        const checkForUpdate = () => {
          registration.update().catch(() => {});
        };
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') checkForUpdate();
        });
        window.addEventListener('focus', checkForUpdate);
      })
      .catch((error) => console.warn('Service worker registration failed:', error));
  });
}

async function updateInstalledApp() {
  const button = document.getElementById('update-app');
  const status = document.getElementById('update-status');
  const setStatusText = (text) => {
    if (status) status.textContent = text;
  };
  if (button) button.disabled = true;
  setStatusText('Checking for updates…');

  try {
    if (!('serviceWorker' in navigator)) {
      window.location.reload();
      return;
    }
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      window.location.reload();
      return;
    }

    let controllerChanged = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      controllerChanged = true;
    });

    const activateWaiting = (worker) => {
      if (worker && (worker.state === 'installed' || worker.state === 'waiting')) {
        worker.postMessage({ type: 'SKIP_WAITING' });
      }
    };

    activateWaiting(registration.waiting);
    let worker = registration.waiting || registration.installing;
    if (!worker) {
      await registration.update();
      worker = registration.waiting || registration.installing;
      activateWaiting(worker);
    }

    if (worker) {
      await new Promise((resolve) => {
        if (worker.state === 'activated' || worker.state === 'redundant') {
          resolve();
          return;
        }
        const onStateChange = () => {
          if (worker.state === 'installed') {
            worker.postMessage({ type: 'SKIP_WAITING' });
          } else if (worker.state === 'activated' || worker.state === 'redundant') {
            worker.removeEventListener('statechange', onStateChange);
            clearTimeout(timer);
            resolve();
          }
        };
        const timer = setTimeout(() => {
          worker.removeEventListener('statechange', onStateChange);
          resolve();
        }, 8000);
        worker.addEventListener('statechange', onStateChange);
        onStateChange();
      });
    }

    if (controllerChanged || worker?.state === 'activated') {
      window.location.reload();
      return;
    }

    setStatusText('App is up to date');
    if (button) button.disabled = false;
  } catch (error) {
    console.warn('Update check failed:', error);
    setStatusText("Couldn't check for updates");
    if (button) button.disabled = false;
  }
}

document.getElementById('update-app')?.addEventListener('click', () => {
  updateInstalledApp();
});

tunebookFileInput?.addEventListener('change', () => {
  const file = tunebookFileInput.files?.[0];
  tunebookFileInput.value = '';
  if (file) {
    importTunebookFile(file).catch((error) =>
      console.warn('Tunebook import failed:', error),
    );
  }
});

/* ------------------------------------------------------------------ */
/* Events + startup                                                    */
/* ------------------------------------------------------------------ */

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  runSearch(searchInput.value);
});

window.addEventListener('hashchange', () => {
  const { tuneId, settingIndex } = readHash();
  if (!tuneId) return;
  if (state.tune && state.tune.id === tuneId && state.settingIndex === settingIndex) return;
  openTune(tuneId, { settingIndex });
});

window.addEventListener('beforeunload', () => stopPlayback());

function init() {
  if (appVersionEl) appVersionEl.textContent = `Version ${APP_VERSION}`;
  showWelcome();
  renderSavedPanel();
  setMobileView('search');
  sheetMusic.replaceChildren(
    sheetPlaceholder('𝄞', 'Search for a tune to see its sheet music, suggested right-hand fingering and basic chords.'),
  );

  const { tuneId, settingIndex } = readHash();
  if (tuneId) {
    openTune(tuneId, { settingIndex });
  }
}

init();
