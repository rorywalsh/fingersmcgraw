/**
 * Simple melody playback: repeat expansion + a small Web Audio harp-like synth.
 *
 * Synth: one PeriodicWave oscillator per note (a few decaying harmonics),
 * a ~6 ms linear attack and an exponential decay.  Notes overlap naturally like
 * plucked strings; a gentle lowpass keeps the tone mellow.  No samples, no
 * dependencies.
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
/* Web Audio harp-like synth                                           */
/* ------------------------------------------------------------------ */

let activePlayback = null;
let playRequestSeq = 0;
let sharedContext = null;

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

function createHarpWave(ctx) {
  // Sine partials: strong fundamental, quickly weakening upper harmonics.
  const amplitudes = [1, 0.5, 0.25, 0.17, 0.075, 0.05, 0.0025, 0.0012];
  const real = new Float32Array(amplitudes.length);
  const imag = new Float32Array(amplitudes);
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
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
  try {
    if (ctx.state === 'suspended') await ctx.resume();
  } catch {
    // Some browsers keep the context suspended without a user gesture; the
    // caller invokes this from a click handler, so scheduling still works.
  }
  // Another play/stop call superseded this one while we were waiting.
  if (requestId !== playRequestSeq) return;

  const master = ctx.createGain();
  master.gain.value = 0.85;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 4800;
  filter.Q.value = 0.4;
  master.connect(filter);
  filter.connect(ctx.destination);

  const wave = createHarpWave(ctx);
  const secondsPerWhole = 240 / bpm; // whole note = 4 beats
  const startAt = ctx.currentTime + 0.06;
  const attack = 0.006;
  const nodes = [];
  let endAt = startAt + 0.2;

  let eventSpan = 0;
  for (const event of events) {
    const eventEnd = event.start + event.duration;
    if (eventEnd > eventSpan) eventSpan = eventEnd;
  }
  const cycleDuration =
    Number.isFinite(loopDuration) && loopDuration > 0 ? loopDuration : eventSpan;
  if (loop && !(cycleDuration > 0)) return;

  const rawOffset = Number.isFinite(startPosition) ? startPosition : 0;
  const offset = loop
    ? ((rawOffset % cycleDuration) + cycleDuration) % cycleDuration
    : 0;

  function scheduleEvents(list, cycleStart) {
    for (const event of list) {
      if (!Number.isFinite(event.midi)) continue;
      const when = cycleStart + event.start * secondsPerWhole;
      const durationSec = Math.max(0.04, event.duration * secondsPerWhole);
      const frequency = 440 * 2 ** ((event.midi - 69) / 12);

      // Harp strings ring after the pluck: decay scales with the written note
      // length, with lower strings ringing a little longer than high ones.
      let decay = 0.45 + durationSec * 1.8;
      if (event.midi < 60) decay *= 1.15;
      else if (event.midi > 76) decay *= 0.85;
      decay = Math.min(2.6, Math.max(0.45, decay));

      const oscillator = ctx.createOscillator();
      oscillator.setPeriodicWave(wave);
      oscillator.frequency.setValueAtTime(frequency, when);

      const gain = ctx.createGain();
      // Gentle velocity shading: high notes slightly softer.
      const peak = 0.2 * (event.midi > 79 ? 0.85 : 1);
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(peak, when + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + attack + decay);

      oscillator.connect(gain);
      gain.connect(master);
      oscillator.start(when);
      const stopTime = when + attack + decay + 0.03;
      oscillator.stop(stopTime);
      nodes.push({ oscillator, gain, stopTime });

      if (stopTime > endAt) endAt = stopTime;
    }
  }

  // First pass starts at `offset` into the tune (used when changing tempo
  // mid-playback); subsequent passes start from the beginning.
  const firstEvents = offset > 0 ? remainingEvents(events, offset) : events;
  scheduleEvents(firstEvents, startAt);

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
          node.oscillator.stop(now + 0.06);
        } catch {
          // Already stopped.
        }
      }
      setTimeout(() => {
        try {
          master.disconnect();
          filter.disconnect();
        } catch {
          // Ignore.
        }
      }, 200);
    },
  };

  activePlayback = playback;

  if (loop) {
    // Keep a short rolling window of the repeat scheduled ahead so loops are
    // seamless even if timers are delayed a little.
    const scheduleAheadSeconds = 3;
    const cycleSeconds = cycleDuration * secondsPerWhole;
    let nextCycleStart =
      startAt + Math.max(0, cycleDuration - offset) * secondsPerWhole;

    const scheduleAhead = () => {
      if (playback.stopped) return;
      const horizon = ctx.currentTime + scheduleAheadSeconds;
      while (nextCycleStart <= horizon) {
        scheduleEvents(events, nextCycleStart);
        nextCycleStart += cycleSeconds;
      }
      // Drop finished notes so scheduled-node bookkeeping does not grow forever.
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        if (nodes[i].stopTime < ctx.currentTime - 0.5) nodes.splice(i, 1);
      }
      const delaySeconds = nextCycleStart - ctx.currentTime - scheduleAheadSeconds;
      playback.timer = setTimeout(scheduleAhead, Math.max(10, delaySeconds * 1000));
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
