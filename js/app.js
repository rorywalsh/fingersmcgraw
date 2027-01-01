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

const API_BASE = 'https://thesession.org';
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
  pausedPosition: null,
  playbackTotalDuration: null,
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
      h('h2', { text: 'Find a tune' }),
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

function renderSavedPanel() {
  if (!savedPanel) return;
  if (state.savedTunes.length === 0) {
    savedPanel.hidden = true;
    savedPanel.replaceChildren();
    return;
  }
  const count = state.savedTunes.length;
  const list = h(
    'ul',
    { class: 'saved-list' },
    state.savedTunes.map((entry) =>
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
  savedPanel.replaceChildren(
    resultsHeading('Saved tunes', `${count} ${count === 1 ? 'tune' : 'tunes'}`),
    list,
  );
  savedPanel.hidden = false;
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

    const settings = Array.isArray(tune.settings) ? tune.settings : [];
    const requested = Number.isInteger(options.settingIndex) ? options.settingIndex : 0;
    state.tune = tune;
    state.settingIndex = Math.min(Math.max(0, requested), Math.max(0, settings.length - 1));

    setStatus('', null);
    setMobileView('sheet');
    renderTuneHeader();
    renderSheet();
    updateHash();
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
    tuneId: Number.isFinite(tuneId) && tuneId > 0 ? tuneId : null,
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

  const settingUrl = `${tune.url || `${API_BASE}/tunes/${tune.id}`}#setting${setting.id ?? ''}`;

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
        text: 'View on thesession.org ↗',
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
  updateMediaSessionMetadata();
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
  if (!button) return;
  button.textContent = playing ? '■ Stop' : '▶ Play';
  button.classList.toggle('is-playing', playing);
  button.setAttribute('aria-pressed', playing ? 'true' : 'false');
}

/* ------------------------------------------------------------------ */
/* Lock-screen / OS media controls (Media Session API)                 */
/* ------------------------------------------------------------------ */

const mediaSession =
  typeof navigator !== 'undefined' && 'mediaSession' in navigator
    ? navigator.mediaSession
    : null;
let mediaPositionTimer = null;

function wholeNoteSeconds() {
  return 240 / state.playbackBpm;
}

function getPlaybackTotalDuration() {
  if (Number.isFinite(state.playbackTotalDuration) && state.playbackTotalDuration > 0) {
    return state.playbackTotalDuration;
  }
  const playback = getCurrentPlaybackEvents();
  if (!playback) return 0;
  state.playbackTotalDuration = playback.totalDuration;
  return playback.totalDuration;
}

function getMediaDurationSeconds() {
  return getPlaybackTotalDuration() * wholeNoteSeconds();
}

function updateMediaSessionMetadata() {
  if (!mediaSession) return;
  const tune = state.tune;
  if (!tune) {
    mediaSession.metadata = null;
    try {
      mediaSession.playbackState = 'none';
    } catch {
      // Ignore browsers that reject playbackState changes.
    }
    return;
  }
  if (typeof window.MediaMetadata !== 'function') return;
  const type = tune.type
    ? `${tune.type.charAt(0).toUpperCase()}${tune.type.slice(1)}`
    : 'Traditional tune';
  const artwork = [
    { src: new URL('icons/icon-192.png', document.baseURI).href, sizes: '192x192', type: 'image/png' },
    { src: new URL('icons/icon-512.png', document.baseURI).href, sizes: '512x512', type: 'image/png' },
  ];
  mediaSession.metadata = new window.MediaMetadata({
    title: tune.name,
    artist: type,
    album: 'Fingers McGraw',
    artwork,
  });
}

function updateMediaSessionPlaybackState(playing) {
  if (!mediaSession) return;
  try {
    mediaSession.playbackState = playing ? 'playing' : 'paused';
  } catch {
    // Ignore browsers that reject playbackState changes.
  }
}

function pushMediaSessionPosition(playing) {
  if (!mediaSession || typeof mediaSession.setPositionState !== 'function') return;
  const duration = getMediaDurationSeconds();
  if (!(duration > 0)) return;
  const position = playing
    ? getPlaybackPosition() * wholeNoteSeconds()
    : (state.pausedPosition ?? 0) * wholeNoteSeconds();
  try {
    mediaSession.setPositionState({
      duration,
      playbackRate: 1,
      position: Math.max(0, Math.min(duration, position)),
    });
  } catch {
    // Ignore if the browser does not accept the position state.
  }
}

function startMediaPositionUpdates() {
  if (!mediaSession) return;
  if (mediaPositionTimer) clearInterval(mediaPositionTimer);
  pushMediaSessionPosition(true);
  mediaPositionTimer = setInterval(() => {
    if (!isPlaying()) return;
    pushMediaSessionPosition(true);
  }, 1000);
}

function stopMediaPositionUpdates() {
  if (mediaPositionTimer) {
    clearInterval(mediaPositionTimer);
    mediaPositionTimer = null;
  }
}

function installMediaSessionActions() {
  if (!mediaSession || typeof mediaSession.setActionHandler !== 'function') return;
  const register = (action, handler) => {
    try {
      mediaSession.setActionHandler(action, handler);
    } catch {
      // Browser doesn't support this action; ignore.
    }
  };
  register('play', () => {
    resumePlayback().catch((error) => console.warn('Media play failed:', error));
  });
  register('pause', () => {
    pausePlayback();
  });
  register('stop', () => {
    state.pausedPosition = null;
    stopPlaybackAndReset();
  });
  register('seekto', (details) => {
    if (!details || !Number.isFinite(details.seekTime)) return;
    seekPlaybackTo(details.seekTime).catch((error) =>
      console.warn('Media seek failed:', error),
    );
  });
  register('seekbackward', (details) => {
    const offset = Number.isFinite(details?.seekOffset) ? details.seekOffset : 10;
    seekPlaybackBy(-offset).catch((error) => console.warn('Media seek failed:', error));
  });
  register('seekforward', (details) => {
    const offset = Number.isFinite(details?.seekOffset) ? details.seekOffset : 10;
    seekPlaybackBy(offset).catch((error) => console.warn('Media seek failed:', error));
  });
}

function pausePlayback() {
  if (!isPlaying()) return;
  const position = getPlaybackPosition();
  stopPlayback();
  state.pausedPosition = position;
  setPlayButtonState(false);
  stopMediaPositionUpdates();
  updateMediaSessionPlaybackState(false);
  pushMediaSessionPosition(false);
}

async function resumePlayback() {
  if (isPlaying()) return;
  const playback = getCurrentPlaybackEvents();
  if (!playback) return;
  const startPosition = state.pausedPosition ?? 0;
  state.pausedPosition = null;
  await startPlayback(playback, startPosition);
}

async function seekPlaybackTo(seconds) {
  const wholeSeconds = wholeNoteSeconds();
  const totalDuration = getPlaybackTotalDuration();
  if (!(totalDuration > 0) || !(wholeSeconds > 0)) return;
  const wholeNotePosition = seconds / wholeSeconds;
  const wrapped = ((wholeNotePosition % totalDuration) + totalDuration) % totalDuration;
  const playback = getCurrentPlaybackEvents();
  if (!playback) return;
  if (isPlaying()) {
    state.pausedPosition = null;
    await startPlayback(playback, wrapped);
  } else {
    state.pausedPosition = wrapped;
    updateMediaSessionPlaybackState(false);
    pushMediaSessionPosition(false);
  }
}

async function seekPlaybackBy(offsetSeconds) {
  const wholeSeconds = wholeNoteSeconds();
  const currentPosition = isPlaying()
    ? getPlaybackPosition() * wholeSeconds
    : (state.pausedPosition ?? 0) * wholeSeconds;
  await seekPlaybackTo(currentPosition + offsetSeconds);
}

function stopPlaybackAndReset() {
  stopPlayback();
  state.pausedPosition = null;
  state.playbackTotalDuration = null;
  stopMediaPositionUpdates();
  setPlayButtonState(false);
  updateMediaSessionPlaybackState(false);
  pushMediaSessionPosition(false);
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

async function startPlayback(playback, startPosition = 0) {
  if (!playback || !Array.isArray(playback.events) || playback.events.length === 0) return;
  state.playbackTotalDuration = playback.totalDuration;
  state.pausedPosition = null;
  try {
    setPlayButtonState(true);
    await playEvents(playback.events, {
      bpm: state.playbackBpm,
      loop: true,
      loopDuration: playback.totalDuration,
      startPosition,
    });
    if (isPlaying()) {
      updateMediaSessionMetadata();
      updateMediaSessionPlaybackState(true);
      startMediaPositionUpdates();
    } else {
      stopMediaPositionUpdates();
      updateMediaSessionPlaybackState(false);
    }
  } catch (error) {
    console.warn('Playback failed:', error);
    setPlayButtonState(false);
    stopMediaPositionUpdates();
    updateMediaSessionPlaybackState(false);
    setStatus('Playback is not available in this browser.', 'error');
  }
}

async function togglePlayback() {
  if (isPlaying()) {
    stopPlaybackAndReset();
    return;
  }
  const playback = getCurrentPlaybackEvents();
  if (!playback) return;
  const startPosition = state.pausedPosition ?? 0;
  state.pausedPosition = null;
  await startPlayback(playback, startPosition);
}

/** Restart from the current musical position at the newly selected tempo. */
async function restartPlaybackAtCurrentPosition() {
  const position = getPlaybackPosition();
  const playback = getCurrentPlaybackEvents();
  if (!playback) return;
  state.pausedPosition = null;
  await startPlayback(playback, position);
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
tabSheet?.addEventListener('click', () => setMobileView('sheet'));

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
  installMediaSessionActions();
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
