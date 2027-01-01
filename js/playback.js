/**
 * Simple melody playback: repeat expansion + a small Web Audio harp synth.
 *
 * Synth: Karplus-Strong plucked strings rendered to cached AudioBuffers per
 * pitch.  Each note is excited by a short windowed noise burst shaped like a
 * soft finger pluck, then fed through a fractional-delay loop with a mellow
 * one-pole lowpass whose gain is tuned so low strings ring longer than high
 * ones.  Notes are panned slightly by register and sent through a couple of
 * cheap filtered echo taps.  No samples, no dependencies.
 */

/* ------------------------------------------------------------------ */
/* Score → playback events (pure helpers, testable in Node)            */
/* ------------------------------------------------------------------ */

const REPEAT_START = /\|:/;
const REPEAT_END = /:\||::/;

/**
 * Expand simple repeats (`|: ... :|`, including basic 1st/2nd endings) and
 * turn bars into timed note events.  Accepts the output of extractBars().
 *
 * @param {ReturnType<import('./abc.js').extractBars>} rawBars
 * @returns {{events: {midi: number, start: number, duration: number}[], totalDuration: number, expandedBarCount: number}}
 */
export function buildPlaybackEvents(rawBars) {
  // Keep every segment that actually occupies time (including rest-only bars),
  // remembering the bar token before and after it.
  const bars = [];
  rawBars.forEach((bar, index) => {
    if (!(bar.totalDuration > 0) && bar.notes.length === 0) return;
    bars.push({
      bar,
      tokenBefore: bar.barToken || '',
      tokenAfter: rawBars[index + 1]?.barToken || '',
    });
  });

  const expanded = [];
  let i = 0;
  while (i < bars.length) {
    const current = bars[i];
    if (REPEAT_START.test(current.tokenBefore)) {
      // Find the bar that closes this repeat.
      let end = i;
      while (end < bars.length && !REPEAT_END.test(bars[end].tokenAfter)) end += 1;

      if (end < bars.length) {
        // First ending inside the repeat block (token like "|1" or "[1").
        let firstEnding = -1;
        for (let k = i; k <= end; k += 1) {
          if (/[|[]1/.test(bars[k].tokenBefore)) {
            firstEnding = k;
            break;
          }
        }
        const endToken = bars[end].tokenAfter;
        const secondEndingStart = end + 1;
        const hasSecondEnding =
          /2/.test(endToken) &&
          secondEndingStart < bars.length &&
          /2/.test(bars[secondEndingStart].tokenBefore);

        if (firstEnding > i && hasSecondEnding) {
          // Pass 1: body + first ending.  Pass 2: body + second ending.
          for (let k = i; k <= end; k += 1) expanded.push(bars[k]);
          for (let k = i; k < firstEnding; k += 1) expanded.push(bars[k]);
          expanded.push(bars[secondEndingStart]);
          i = secondEndingStart + 1;
          continue;
        }

        // Plain repeat: play the block twice.
        for (let pass = 0; pass < 2; pass += 1) {
          for (let k = i; k <= end; k += 1) expanded.push(bars[k]);
        }
        i = end + 1;
        continue;
      }
    }
    expanded.push(current);
    i += 1;
  }

  // Turn bars into absolute-time note events (units: whole notes).
  const events = [];
  let position = 0;
  for (const record of expanded) {
    const bar = record.bar;
    for (const note of bar.notes) {
      events.push({
        midi: note.midi,
        start: position + note.offset,
        duration: note.duration,
      });
    }
    position += bar.totalDuration;
  }
  return { events, totalDuration: position, expandedBarCount: expanded.length };
}

/* ------------------------------------------------------------------ */
/* Web Audio harp synth                                                */
/* ------------------------------------------------------------------ */

let activePlayback = null;
let playRequestSeq = 0;
let sharedContext = null;
const harpBufferCache = new Map();
const MAX_CACHED_BUFFERS = 96;

/* ------------------------------------------------------------------ */
/* Hidden companion <audio> for OS media controls / background audio  */
/* ------------------------------------------------------------------ */

// Android Chrome only shows lock-screen / notification media controls (and
// grants background audio focus) when an HTMLMediaElement is playing; a bare
// Web Audio AudioContext does not qualify.  We keep a tiny, nearly-silent
// looping WAV playing through a hidden <audio> element alongside the synth so
// the browser treats the page as active media.  No notification permission is
// involved.
let companionAudio = null;

function createCompanionAudioUrl() {
  const sampleRate = 8000;
  const seconds = 10; // Chrome only shows media controls for >5s media; 10s is safe
  const sampleCount = sampleRate * seconds;
  const bytes = new Uint8Array(44 + sampleCount);
  const view = new DataView(bytes.buffer);
  const writeStr = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + sampleCount, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate (8-bit mono)
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, sampleCount, true);
  // 30 Hz sine at ±1 LSB: inaudible, but not digital silence.
  for (let i = 0; i < sampleCount; i += 1) {
    const value = 128 + Math.round(Math.sin((2 * Math.PI * 30 * i) / sampleRate));
    bytes[44 + i] = Math.max(0, Math.min(255, value));
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = typeof btoa === 'function' ? btoa(binary) : '';
  return `data:audio/wav;base64,${base64}`;
}

function getCompanionAudio() {
  if (companionAudio) return companionAudio;
  if (typeof Audio !== 'function' || typeof document === 'undefined') return null;
  try {
    const audio = new Audio(createCompanionAudioUrl());
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 1;
    audio.setAttribute('playsinline', '');
    audio.setAttribute('aria-hidden', 'true');
    audio.tabIndex = -1;
    companionAudio = audio;
    return audio;
  } catch {
    return null;
  }
}

function startCompanionAudio() {
  const audio = getCompanionAudio();
  if (!audio) return;
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch {
    // Audio Session API is experimental/optional.
  }
  try {
    if (audio.paused) {
      const started = audio.play();
      if (started && typeof started.catch === 'function') {
        started.catch(() => {
          // Autoplay blocked; the next user-initiated play will retry.
        });
      }
    }
  } catch {
    // Ignore audio element failures; synth playback still works.
  }
}

function stopCompanionAudio() {
  if (!companionAudio) return;
  try {
    companionAudio.pause();
    companionAudio.currentTime = 0;
  } catch {
    // Ignore.
  }
}

/** Small deterministic PRNG so every pluck of a pitch sounds the same. */
function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How long (seconds) a harp string of this pitch rings to -60 dB. */
function stringRingTime(freq) {
  const t60 = 2.4 * (261.63 / freq) ** 0.45;
  return Math.min(3.2, Math.max(0.70, t60));
}

/**
 * Render one harp note with Karplus-Strong plucked-string synthesis.
 * The returned buffer has no pitch shift applied — its playback rate is 1.
 */
function renderHarpNote(ctx, midi) {
  const sr = ctx.sampleRate;
  const freq = 440 * 2 ** ((midi - 69) / 12);
  const t60 = stringRingTime(freq);
  const length = Math.max(64, Math.ceil(Math.min(3.6, t60 * 1.02) * sr));

  // The damping FIR (a gentle two-tap averaging filter) adds a small phase
  // delay; account for it so every string is in tune, especially high notes.
  const dampingMix = 0.5;
  const omega = (2 * Math.PI * freq) / sr;
  const filterPhaseDelay =
    Math.atan2(
      dampingMix * Math.sin(omega),
      1 - dampingMix + dampingMix * Math.cos(omega),
    ) / omega;

  // Fractional loop delay so the string is in tune across the keyboard.
  const period = Math.max(2.2, sr / freq - filterPhaseDelay);
  const wholeDelay = Math.floor(period);
  const fracDelay = period - wholeDelay;
  const burstLength = wholeDelay + 2;

  const rand = makeRandom(midi * 7919 + 17);
  const noise = new Float32Array(burstLength);
  for (let i = 0; i < burstLength; i += 1) noise[i] = rand() * 2 - 1;

  // Finger pluck: warm filtered noise, comb-notched for pluck position, and
  // windowed to a rounded pulse so the attack is soft rather than buzzy.
  const cutoff = Math.min(4200, Math.max(1100, 900 + freq * 1.4));
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
  const comb = Math.max(1, Math.round(burstLength * 0.22));
  let lp = 0;
  let mean = 0;
  for (let i = 0; i < burstLength; i += 1) {
    const combined = noise[i] - 0.55 * noise[(i - comb + burstLength) % burstLength];
    lp += lpAlpha * (combined - lp);
    const window = Math.sin((Math.PI * (i + 0.5)) / burstLength);
    lp *= window;
    noise[i] = lp;
    mean += lp;
  }
  mean /= burstLength;
  let maxExc = 0;
  for (let i = 0; i < burstLength; i += 1) {
    noise[i] -= mean;
    const abs = Math.abs(noise[i]);
    if (abs > maxExc) maxExc = abs;
  }
  if (maxExc > 0) for (let i = 0; i < burstLength; i += 1) noise[i] /= maxExc;

  // Loop gain gives the pitch-dependent decay, compensated for the small
  // losses of the interpolator and damping filter at the fundamental.  The
  // damping filter makes upper harmonics fade faster, like a real string.
  const filterMag = Math.hypot(
    1 - dampingMix + dampingMix * Math.cos(omega),
    dampingMix * Math.sin(omega),
  );
  const interpMag = Math.hypot(
    1 - fracDelay + fracDelay * Math.cos(omega),
    fracDelay * Math.sin(omega),
  );
  const loopGain = Math.min(
    0.9998,
    Math.pow(0.001, 1 / (t60 * freq)) / (filterMag * interpMag),
  );
  const out = new Float32Array(length);
  let peak = 0;
  for (let n = 0; n < length; n += 1) {
    let sample = n < burstLength ? noise[n] : 0;
    if (n - wholeDelay - 2 >= 0) {
      const i0 = n - wholeDelay;
      const delayed = (1 - fracDelay) * out[i0] + fracDelay * out[i0 - 1];
      const delayedPrev = (1 - fracDelay) * out[i0 - 1] + fracDelay * out[i0 - 2];
      sample += loopGain * ((1 - dampingMix) * delayed + dampingMix * delayedPrev);
    }
    out[n] = sample;
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
  }
  if (peak > 0) {
    const scale = 0.92 / peak;
    for (let n = 0; n < length; n += 1) out[n] *= scale;
  }

  // Subtle sub-bass sine an octave below the note, with a soft attack and a
  // long decay, to give the harp some weight and "umph".  It is baked into the
  // cached buffer (no extra voice), tapers out around the top of the range
  // where an octave-below tone is no longer bass, and is skipped for notes too
  // low to have a usable sub octave.
  let subWeight = 0;
  if (midi >= 45 && midi <= 81) {
    subWeight = midi <= 69 ? 1 : Math.max(0, (81 - midi) / 12);
  }
  if (subWeight > 0) {
    const subFreq = freq / 2;
    const subAmp = 0.16 * subWeight * 0.92;
    const subAttack = 0.012;
    const subDecayTime = t60;
    const twoPiF = 2 * Math.PI * subFreq;
    for (let n = 0; n < length; n += 1) {
      const t = n / sr;
      const attack = Math.min(1, t / subAttack);
      const decay = Math.pow(0.001, t / subDecayTime);
      out[n] += subAmp * attack * decay * Math.sin(twoPiF * t);
    }
  }

  // Short fade-out at the very end of the buffer to avoid an end click.
  const fade = Math.min(length, Math.floor(sr * 0.06));
  for (let i = 0; i < fade; i += 1) {
    const n = length - 1 - i;
    out[n] *= i / fade;
  }

  // Bake register softness, loudness and stereo panning into a stereo buffer so
  // each note needs only a single AudioBufferSourceNode at playback time.  On
  // phones, avoiding per-note gain/panner nodes keeps the graph much lighter.
  const register = midi > 79 ? 0.85 : midi < 55 ? 0.95 : 1;
  let combinedPeak = 0;
  for (let n = 0; n < length; n += 1) {
    const abs = Math.abs(out[n]);
    if (abs > combinedPeak) combinedPeak = abs;
  }
  const scale = combinedPeak > 0 ? (0.24 * register) / combinedPeak : 0;
  const pan = Math.max(-0.32, Math.min(0.32, (midi - 64) / 60));
  const angle = ((pan + 1) * Math.PI) / 4;
  const left = Math.cos(angle);
  const right = Math.sin(angle);
  const buffer = ctx.createBuffer(2, length, sr);
  const leftData = buffer.getChannelData(0);
  const rightData = buffer.getChannelData(1);
  for (let i = 0; i < length; i += 1) {
    const value = out[i] * scale;
    leftData[i] = value * left;
    rightData[i] = value * right;
  }
  return buffer;
}

function getHarpBuffer(ctx, midi) {
  const key = `${ctx.sampleRate}:${midi}`;
  let buffer = harpBufferCache.get(key);
  if (!buffer) {
    buffer = renderHarpNote(ctx, midi);
    if (harpBufferCache.size >= MAX_CACHED_BUFFERS) {
      harpBufferCache.delete(harpBufferCache.keys().next().value);
    }
    harpBufferCache.set(key, buffer);
  }
  return buffer;
}

/**
 * Take the part of a melody that has not finished yet at `position` (whole-note
 * units) and shift it so it starts at 0.  A note that is currently sounding is
 * kept from the beginning with its remaining duration so long notes do not
 * drop out when the tempo changes mid-note.
 */
export function remainingEvents(events, position) {
  const from = Math.max(0, position);
  const result = [];
  for (const event of events) {
    const end = event.start + event.duration;
    if (end <= from) continue;
    if (event.start >= from) {
      result.push({
        midi: event.midi,
        start: event.start - from,
        duration: event.duration,
      });
    } else {
      result.push({
        midi: event.midi,
        start: 0,
        duration: Math.max(0.05, end - from),
      });
    }
  }
  return result;
}

function getAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    throw new Error('Web Audio API is not available in this browser.');
  }
  if (!sharedContext || sharedContext.state === 'closed') {
    sharedContext = new AudioContextClass();
  }
  return sharedContext;
}

export function isPlaying() {
  return activePlayback !== null;
}

export function stopPlayback() {
  playRequestSeq += 1; // cancel any start that is still awaiting AudioContext.resume()
  if (!activePlayback) return;
  const playback = activePlayback;
  activePlayback = null;
  playback.stop();
}

/** Current playback position in whole-note units from the start of the tune. */
export function getPlaybackPosition() {
  return activePlayback ? activePlayback.getPosition() : 0;
}

/**
 * Schedule and play melody events.
 *
 * @param {{midi: number, start: number, duration: number}[]} events
 *   `start` and `duration` are in whole-note units.
 * @param {{
 *   bpm?: number,
 *   onEnded?: () => void,
 *   loop?: boolean,
 *   loopDuration?: number,
 *   startPosition?: number,
 * }} [options]
 *   When `loop` is true, playback repeats indefinitely (until
 *   stopPlayback()) every `loopDuration` whole-note units, starting from
 *   `startPosition` on the first pass. If `loopDuration` is omitted the end of
 *   the last event is used.
 */
export async function playEvents(events, options = {}) {
  const {
    bpm = 120,
    onEnded = null,
    loop = false,
    loopDuration = null,
    startPosition = 0,
  } = options;
  stopPlayback();
  if (!Array.isArray(events) || events.length === 0) return;
  const requestId = playRequestSeq;

  const ctx = getAudioContext();
  // Start the companion <audio> inside the original user gesture so the OS
  // media session and lock-screen controls stay active.
  startCompanionAudio();
  try {
    if (ctx.state === 'suspended') await ctx.resume();
  } catch {
    // Some browsers keep the context suspended without a user gesture; the
    // caller invokes this from a click handler, so scheduling still works.
  }
  // Another play/stop call superseded this one while we were waiting.
  if (requestId !== playRequestSeq) return;

  const master = ctx.createGain();
  master.gain.value = 0.78;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 3700;
  filter.Q.value = 0.25;
  master.connect(filter);

  // Dry signal plus a lightweight two-tap echo ambience.  A convolution
  // reverb sounds lovely but is CPU-heavy on phones, where it caused dropouts
  // at faster tempos; short filtered feedback delays give a similar warmth
  // for a fraction of the cost.
  filter.connect(ctx.destination);
  const ambienceNodes = [];
  const makeEchoTap = (delaySeconds, panValue, level) => {
    const delay = ctx.createDelay(1);
    delay.delayTime.value = delaySeconds;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1500;
    damp.Q.value = 0.2;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.3;
    const wet = ctx.createGain();
    wet.gain.value = level;
    filter.connect(delay);
    delay.connect(damp);
    damp.connect(feedback);
    feedback.connect(delay);
    damp.connect(wet);
    let tail = wet;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = panValue;
      wet.connect(panner);
      tail = panner;
      ambienceNodes.push(panner);
    }
    tail.connect(ctx.destination);
    ambienceNodes.push(delay, damp, feedback, wet);
  };
  makeEchoTap(0.085, -0.35, 0.12);
  makeEchoTap(0.125, 0.35, 0.1);

  const secondsPerWhole = 240 / bpm; // whole note = 4 beats
  const startAt = ctx.currentTime + 0.06;
  const nodes = [];
  let endAt = startAt + 0.2;

  // Once a note finishes, tear down its little source → gain → panner chain so
  // finished voices do not linger connected to the graph during long loops.
  function releaseNode(node) {
    if (node.released) return;
    node.released = true;
    try {
      node.source.disconnect();
    } catch {
      // Already disconnected.
    }
  }

  let eventSpan = 0;
  for (const event of events) {
    const eventEnd = event.start + event.duration;
    if (eventEnd > eventSpan) eventSpan = eventEnd;
  }
  const cycleDuration =
    Number.isFinite(loopDuration) && loopDuration > 0 ? loopDuration : eventSpan;
  if (loop && !(cycleDuration > 0)) {
    stopCompanionAudio();
    return;
  }

  const rawOffset = Number.isFinite(startPosition) ? startPosition : 0;
  const offset = loop
    ? ((rawOffset % cycleDuration) + cycleDuration) % cycleDuration
    : 0;

  function scheduleNote(event, when) {
    if (!Number.isFinite(event.midi)) return;

    // Each pluck plays a cached, naturally decaying stereo string buffer.
    // Ring time, loudness and panning are already baked into the buffer, so a
    // single source node per note is all the audio graph needs.
    const source = ctx.createBufferSource();
    source.buffer = getHarpBuffer(ctx, event.midi);
    source.connect(master);

    const entry = { source, stopTime: 0, released: false };
    source.onended = () => releaseNode(entry);
    source.start(when);
    const stopTime = when + source.buffer.duration + 0.02;
    entry.stopTime = stopTime;
    source.stop(stopTime);
    nodes.push(entry);

    if (stopTime > endAt) endAt = stopTime;
  }

  function scheduleEvents(list, cycleStart) {
    for (const event of list) {
      scheduleNote(event, cycleStart + event.start * secondsPerWhole);
    }
  }

  // First pass starts at `offset` into the tune (used when changing tempo
  // mid-playback); subsequent passes start from the beginning.
  const firstEvents = offset > 0 ? remainingEvents(events, offset) : events;
  if (!loop) scheduleEvents(firstEvents, startAt);

  const playback = {
    stopped: false,
    timer: null,
    getPosition() {
      const elapsed = Math.max(0, (ctx.currentTime - startAt) / secondsPerWhole);
      if (!loop) return elapsed;
      return (offset + elapsed) % cycleDuration;
    },
    stop() {
      if (this.stopped) return;
      this.stopped = true;
      if (this.timer) clearTimeout(this.timer);
      stopCompanionAudio();
      const now = ctx.currentTime;
      try {
        master.gain.cancelScheduledValues(now);
        master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), now);
        master.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
      } catch {
        // Ignore if the context is already closed.
      }
      for (const node of nodes) {
        try {
          node.source.stop(now + 0.06);
        } catch {
          // Already stopped.
        }
      }
      setTimeout(() => {
        for (const node of nodes) releaseNode(node);
        nodes.length = 0;
        try {
          master.disconnect();
          filter.disconnect();
          for (const audioNode of ambienceNodes) audioNode.disconnect();
        } catch {
          // Ignore.
        }
      }, 200);
    },
  };

  activePlayback = playback;

  if (loop) {
    // Roll a lookahead window forward in small ticks, scheduling only notes
    // that fall inside it.  A generous horizon means a stalled or throttled
    // timer on a phone still has plenty of notes queued, and scheduling in
    // ticks avoids building a whole tune's voices in one main-thread burst.
    const scheduleAheadSeconds = 8;
    const tickMs = 300;
    const cycleSeconds = cycleDuration * secondsPerWhole;
    const toCycleEvents = (list) =>
      list
        .filter((event) => Number.isFinite(event.midi))
        .map((event) => ({ midi: event.midi, start: event.start, at: event.start * secondsPerWhole }));
    const firstCycleEvents = toCycleEvents(firstEvents);
    const fullCycleEvents = toCycleEvents(events);

    let cycleEvents = firstCycleEvents;
    let eventIndex = 0;
    let cycleStart = startAt;
    let nextCycleStart =
      startAt + Math.max(0, cycleDuration - offset) * secondsPerWhole;

    const scheduleAhead = () => {
      if (playback.stopped) return;
      const horizon = ctx.currentTime + scheduleAheadSeconds;

      while (cycleStart <= horizon) {
        while (
          eventIndex < cycleEvents.length &&
          cycleStart + cycleEvents[eventIndex].at <= horizon
        ) {
          const event = cycleEvents[eventIndex];
          scheduleNote(event, cycleStart + event.at);
          eventIndex += 1;
        }
        if (eventIndex < cycleEvents.length) break;
        // This pass is fully scheduled; move on to the next repeat.
        cycleStart = nextCycleStart;
        nextCycleStart += cycleSeconds;
        cycleEvents = fullCycleEvents;
        eventIndex = 0;
      }

      // Drop and disconnect finished notes so scheduled voices do not pile up
      // in the audio graph during long playback.
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        if (nodes[i].stopTime < ctx.currentTime - 0.5) {
          releaseNode(nodes[i]);
          nodes.splice(i, 1);
        }
      }
      playback.timer = setTimeout(scheduleAhead, tickMs);
    };
    scheduleAhead();
    return;
  }

  const remainingMs = Math.max(0, (endAt - ctx.currentTime) * 1000) + 60;
  playback.timer = setTimeout(() => {
    if (playback.stopped) return;
    playback.stop();
    if (activePlayback === playback) activePlayback = null;
    if (typeof onEnded === 'function') onEnded();
  }, remainingMs);
}
