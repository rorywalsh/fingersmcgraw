/**
 * Right-hand piano fingering for monophonic melodies.
 *
 * The fingering is chosen with dynamic programming (Viterbi) over
 * (hand position, finger) states, followed by a second pass that encourages
 * repeated bars to use consistent fingerings.
 *
 * Hand positions are built from the tune's scale and come in three shapes for
 * every scale anchor (the thumb's key):
 *
 *  - "five-finger": five consecutive scale notes, fingers 1-5
 *    (e.g. G major: [G A B C D]);
 *  - "open": thumb, 2, 3, 4 stretched to the fifth and 5 to the seventh
 *    (scale degrees [0, 1, 2, 4, 6]); e.g. E dorian [E F# G B D] lets the thumb
 *    stay on E while 4 plays B and 5 plays D, so broken-chord figures like
 *    E B E d E B E = 1 4 1 5 1 4 1 need no hand hopping;
 *  - "triad": fingers 1-2-3 on the root, third and fifth of the diatonic triad
 *    with 4-5 on the next scale notes (degrees [0, 2, 4, 5, 6]); e.g. D major
 *    [D F# A B C#] fingers a D-F#-A arpeggio as 1-2-3.
 *
 * Costs:
 *  - stretch: playing away from a finger's position key (chromatic notes, etc.);
 *  - shift: moving the anchor (hand) to a new position, discounted for longer
 *    notes; changing shape at the same anchor ("reshape") is cheap;
 *  - excursion: shifting the hand for a note when the very next note is not
 *    reachable in the new position (a one-note shift-and-return);
 *  - thumb-under preference on stepwise ascending shifts;
 *  - finger 5 is discouraged on non-peak notes and slightly more expensive
 *    than the other fingers (finger effort);
 *  - black-key penalties (thumb and little finger most, ring finger slightly);
 *  - moving the hand and reusing the same finger on a different key is penalised;
 *  - inside one position fingers must move monotonically with the melody.
 *
 * A second Viterbi pass adds a small penalty for deviating from the fingering
 * used for an identical earlier bar, when bar note counts are supplied via
 * `barNoteCounts`.  Optional `barSections` limits that consistency rule to
 * repeated bars within the same part of the tune.
 */

export const FINGERS = [1, 2, 3, 4, 5];
export const FINGER_NAMES = {
  1: 'thumb',
  2: 'index',
  3: 'middle',
  4: 'ring',
  5: 'little finger',
};

/** Scale-degree offsets for fingers 1..5, one entry per position shape. */
export const POSITION_TEMPLATES = [
  { name: 'triad', offsets: [0, 2, 4, 5, 6] },
  { name: 'open', offsets: [0, 1, 2, 4, 6] },
  { name: 'five-finger', offsets: [0, 1, 2, 3, 4] },
];

/** Major scale — used only when no scalePitchClasses option is supplied. */
const DEFAULT_SCALE = [0, 2, 4, 5, 7, 9, 11];
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

export const DEFAULT_OPTIONS = {
  /** The seven pitch classes of the tune's scale (e.g. G major = [7,9,11,0,2,4,6]). */
  scalePitchClasses: DEFAULT_SCALE,
  /** Maximum distance (semitones) a finger may sit from its position key. */
  maxStretch: 2,
  /** Cost per semitone of deviation from the position key (index = distance). */
  stretchCost: [0, 1.0, 3.0],
  /** Base cost of moving the hand to a new anchor. */
  shiftBase: 1.1,
  /** Additional cost per semitone of hand movement. */
  shiftPerSemi: 0.1,
  /** Extra cost for very large hand jumps (per semitone beyond shiftFarAfter). */
  shiftFar: 0.08,
  shiftFarAfter: 7,
  /** Cost for changing position shape while keeping the same anchor.  Kept
   *  high enough that the search shifts position cleanly instead of flipping
   *  between open/triad/five-finger shapes on every note. */
  reshapeCost: 1.5,
  /** Penalty when a hand shift is followed immediately by a shift back. */
  excursionPenalty: 0.8,
  /** Small preference for re-articulating a repeated note with the same finger. */
  repeatSameFinger: 0.2,
  /** Discourage moving the hand and reusing the same finger on a different key. */
  shiftSameFinger: 0.7,
  /** Discourage finger 5 on a note that is followed by a higher pitch. */
  nonPeakFive: 0.5,
  /**
   * When an ascending stepwise shift lands on finger 2..5 instead of the thumb
   * (thumb-under), add this much per finger above 1.
   */
  shiftLandingAscending: 0.3,
  /** Small discouragement for shifting hand in the middle of a stepwise move. */
  shiftOnStep: 0.15,
  /** Weak-finger effort cost, indexed by finger 1..5 (slight middle-finger
   *  and pinky cost; also breaks ties in favour of the open shape for 1-4-5). */
  fingerEffort: [0, 0, 0, 0.02, 0, 0.12],
  /** Preference for starting on the thumb; indexed by finger 1..5. */
  startFingerPenalty: [0, 0, 0.15, 0.2, 0.3, 0.5],
  /** Penalty for a repeated bar using a different finger than its first occurrence. */
  consistencyPenalty: 0.25,
  /** Longer notes leave a little more time to move the hand. */
  shiftEasePerBeat: 0.12,
};

export function pitchClass(midi) {
  return ((midi % 12) + 12) % 12;
}

export function isBlackKey(midi) {
  return BLACK_PITCH_CLASSES.has(pitchClass(midi));
}

/** Extra cost for a finger on a black key. */
export function blackKeyPenalty(finger, midi) {
  if (!isBlackKey(midi)) return 0;
  if (finger === 1) return 1.0; // thumb on a black key: awkward
  if (finger === 5) return 0.5; // pinky: common in sharp keys, but avoid when possible
  if (finger === 4) return 0.1; // ring finger: mildly avoid when possible
  return 0;
}

/**
 * Build every hand position (all templates) whose thumb anchor lies between
 * roughly minPitch - 12 and maxPitch.
 *
 * @param {number} minPitch
 * @param {number} maxPitch
 * @param {number[]} scalePitchClasses
 * @returns {{anchor: number, keys: number[], template: string, templateIndex: number}[]}
 */
export function buildPositions(minPitch, maxPitch, scalePitchClasses) {
  let pcs = [...new Set((scalePitchClasses ?? []).map(pitchClass))].sort((a, b) => a - b);
  if (pcs.length < 5) pcs = [...DEFAULT_SCALE];
  const pcSet = new Set(pcs);
  const nextScalePitch = (midi) => {
    let next = midi + 1;
    while (!pcSet.has(pitchClass(next))) next += 1;
    return next;
  };

  const positions = [];
  for (let anchor = minPitch - 12; anchor <= maxPitch; anchor += 1) {
    if (!pcSet.has(pitchClass(anchor))) continue;
    const degrees = [anchor];
    for (let step = 0; step < 6; step += 1) {
      degrees.push(nextScalePitch(degrees[degrees.length - 1]));
    }
    POSITION_TEMPLATES.forEach((template, templateIndex) => {
      positions.push({
        anchor,
        keys: template.offsets.map((degree) => degrees[degree]),
        template: template.name,
        templateIndex,
      });
    });
  }
  return positions;
}

function pressCost(position, finger, midi, cfg) {
  const deviation = midi - position.keys[finger - 1];
  const distance = Math.abs(deviation);
  if (distance > cfg.maxStretch) return Infinity;
  // Reaching up from the position key is slightly more natural than curling down.
  const stretch =
    distance === 0 ? 0 : cfg.stretchCost[distance] * (deviation < 0 ? 0.9 : 1);
  return stretch + blackKeyPenalty(finger, midi);
}

function samePositionTransition(prevMidi, prevFinger, midi, finger, cfg) {
  if (midi === prevMidi) {
    return finger === prevFinger ? cfg.repeatSameFinger : 0;
  }
  if (midi > prevMidi) {
    // Ascending: fingers must move towards the pinky (no crossing).
    return finger > prevFinger ? 0 : Infinity;
  }
  // Descending: fingers must move towards the thumb.
  return finger < prevFinger ? 0 : Infinity;
}

/**
 * Group identical sounding bars and return target fingers for repeated
 * occurrences based on the first pass's fingering of the first occurrence.
 */
function buildConsistencyTargets(
  notes,
  barNoteCounts,
  barSections,
  firstPassFingers,
  cfg,
) {
  const targets = new Array(notes.length).fill(null);
  if (!Array.isArray(barNoteCounts) || barNoteCounts.length < 2) return targets;
  if (!(cfg.consistencyPenalty > 0)) return targets;

  const groups = new Map();
  let offset = 0;
  barNoteCounts.forEach((count, barIndex) => {
    const length = Math.max(0, Number(count) || 0);
    if (length >= 2) {
      const slice = notes.slice(offset, offset + length);
      const signature = slice
        .map((note) => `${note.midi}:${Math.round((note.duration ?? 0.125) * 1000)}`)
        .join(',');
      // Only repeated bars within the same part/section are aligned; the same
      // bar in a different part may legitimately be approached differently.
      const section = Array.isArray(barSections) ? barSections[barIndex] ?? 0 : 0;
      const key = `${section}|${signature}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ start: offset, length });
    }
    offset += length;
  });

  for (const occurrences of groups.values()) {
    if (occurrences.length < 2) continue;
    const canonical = occurrences[0];
    for (let k = 1; k < occurrences.length; k += 1) {
      const occurrence = occurrences[k];
      for (let j = 0; j < occurrence.length; j += 1) {
        targets[occurrence.start + j] = firstPassFingers[canonical.start + j];
      }
    }
  }
  return targets;
}

function runViterbi(notes, positions, cfg, consistencyTargets = null) {
  const count = notes.length;
  const positionCount = positions.length;
  const stateCount = positionCount * 5;
  const stateOf = (positionIndex, finger) => positionIndex * 5 + (finger - 1);

  // Whether each position can play each note at all (used for excursion penalty).
  const playable = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const row = new Uint8Array(positionCount);
    for (let pi = 0; pi < positionCount; pi += 1) {
      for (const finger of FINGERS) {
        if (pressCost(positions[pi], finger, notes[i].midi, cfg) < Infinity) {
          row[pi] = 1;
          break;
        }
      }
    }
    playable[i] = row;
  }

  // Node cost of pressing note i with each (position, finger): press/stretch
  // + black key + finger effort + peak rule + start penalty + consistency.
  const nodeRowFor = (i) => {
    const row = new Float64Array(stateCount);
    const midi = notes[i].midi;
    const nextMidi = i + 1 < count ? notes[i + 1].midi : null;
    const target = consistencyTargets ? consistencyTargets[i] : null;
    for (let pi = 0; pi < positionCount; pi += 1) {
      const position = positions[pi];
      const base = pi * 5;
      for (let f = 1; f <= 5; f += 1) {
        const press = pressCost(position, f, midi, cfg);
        if (press === Infinity) {
          row[base + f - 1] = Infinity;
          continue;
        }
        let extra = cfg.fingerEffort[f] ?? 0;
        if (f === 5 && nextMidi !== null && nextMidi > midi) {
          extra += cfg.nonPeakFive;
        }
        if (i === 0) extra += cfg.startFingerPenalty[f] ?? 0;
        if (target != null && target !== f) extra += cfg.consistencyPenalty;
        row[base + f - 1] = press + extra;
      }
    }
    return row;
  };

  // back[i * stateCount + s] = predecessor state of state s at note i.
  const back = new Int32Array(count * stateCount).fill(-1);
  let cost = nodeRowFor(0);

  // Precompute shift distances between positions.
  const anchorDistance = new Float64Array(positionCount * positionCount);
  for (let a = 0; a < positionCount; a += 1) {
    for (let b = 0; b < positionCount; b += 1) {
      anchorDistance[a * positionCount + b] = Math.abs(
        positions[b].anchor - positions[a].anchor,
      );
    }
  }

  // Scratch arrays reused for every note.
  const rowMin1 = new Float64Array(positionCount);
  const rowArg1 = new Int32Array(positionCount);
  const rowMin2 = new Float64Array(positionCount);
  const rowArg2 = new Int32Array(positionCount);
  const bestChange = new Float64Array(stateCount);
  const bestChangePrev = new Int32Array(stateCount);

  for (let i = 1; i < count; i += 1) {
    const prevMidi = notes[i - 1].midi;
    const midi = notes[i].midi;
    const pitchChanged = midi !== prevMidi;
    const beats = (notes[i - 1].duration ?? 0.125) * 4;
    const ease = 1 / (1 + cfg.shiftEasePerBeat * Math.max(0, beats - 0.5));
    const isStep = Math.abs(midi - prevMidi) <= 2;
    const nodeRow = nodeRowFor(i);
    const next = new Float64Array(stateCount).fill(Infinity);
    const backBase = i * stateCount;

    // For each source position, find the cheapest and second-cheapest finger
    // (needed for the "any finger except the same one" shifted transition).
    for (let pi = 0; pi < positionCount; pi += 1) {
      let min1 = Infinity;
      let arg1 = 0;
      let min2 = Infinity;
      let arg2 = 0;
      const base = pi * 5;
      for (let fi = 0; fi < 5; fi += 1) {
        const c = cost[base + fi];
        if (c < min1) {
          min2 = min1;
          arg2 = arg1;
          min1 = c;
          arg1 = fi;
        } else if (c < min2) {
          min2 = c;
          arg2 = fi;
        }
      }
      rowMin1[pi] = min1;
      rowArg1[pi] = arg1;
      rowMin2[pi] = min2;
      rowArg2[pi] = arg2;
    }

    // Best shifted/reshaped arrival for each target state.
    bestChange.fill(Infinity);
    bestChangePrev.fill(-1);

    for (let pi2 = 0; pi2 < positionCount; pi2 += 1) {
      const position2 = positions[pi2];
      const targetBase = pi2 * 5;
      for (let pi1 = 0; pi1 < positionCount; pi1 += 1) {
        if (pi1 === pi2) continue;
        const min1 = rowMin1[pi1];
        if (min1 === Infinity) continue;
        const position1 = positions[pi1];
        const movedAnchor = position2.anchor !== position1.anchor;
        let changeCost;
        if (!movedAnchor) {
          changeCost = cfg.reshapeCost;
        } else {
          const distance = anchorDistance[pi1 * positionCount + pi2];
          changeCost =
            (cfg.shiftBase +
              cfg.shiftPerSemi * distance +
              cfg.shiftFar * Math.max(0, distance - cfg.shiftFarAfter) ** 2) *
            ease;
          if (isStep) changeCost += cfg.shiftOnStep;
          // A one-note excursion: shift now, but the next note cannot be
          // played in the new position and could have stayed in the old one.
          if (i + 1 < count && !playable[i + 1][pi2] && playable[i + 1][pi1]) {
            changeCost += cfg.excursionPenalty;
          }
        }
        const base1 = pi1 * 5;
        for (let f2i = 0; f2i < 5; f2i += 1) {
          let bestCost;
          let bestF1;
          if (!pitchChanged) {
            // Repeated pitch: any predecessor finger, no same-finger penalty.
            bestCost = min1;
            bestF1 = rowArg1[pi1];
          } else {
            const sameFingerCost = cost[base1 + f2i] + cfg.shiftSameFinger;
            if (rowArg1[pi1] !== f2i) {
              if (min1 <= sameFingerCost) {
                bestCost = min1;
                bestF1 = rowArg1[pi1];
              } else {
                bestCost = sameFingerCost;
                bestF1 = f2i;
              }
            } else if (rowMin2[pi1] <= sameFingerCost) {
              bestCost = rowMin2[pi1];
              bestF1 = rowArg2[pi1];
            } else {
              bestCost = sameFingerCost;
              bestF1 = f2i;
            }
          }
          const finger2 = f2i + 1;
          let candidate = bestCost + changeCost;
          // On stepwise ascending shifts, prefer a thumb-under landing (finger 1).
          if (movedAnchor && isStep && midi > prevMidi && finger2 > 1) {
            candidate += cfg.shiftLandingAscending * (finger2 - 1);
          }
          const s2 = targetBase + f2i;
          if (candidate < bestChange[s2]) {
            bestChange[s2] = candidate;
            bestChangePrev[s2] = base1 + bestF1;
          }
        }
      }
    }

    // Combine stay-in-position transitions and change-position arrivals, then
    // add the node cost of the current note.
    for (let pi = 0; pi < positionCount; pi += 1) {
      const base = pi * 5;
      for (let f2i = 0; f2i < 5; f2i += 1) {
        const s2 = base + f2i;
        let best = bestChange[s2];
        let prevState = bestChangePrev[s2];
        const finger2 = f2i + 1;
        // Stay in the same position (same anchor and template).
        for (let f1i = 0; f1i < 5; f1i += 1) {
          const c1 = cost[base + f1i];
          if (c1 === Infinity) continue;
          const transition = samePositionTransition(
            prevMidi,
            f1i + 1,
            midi,
            finger2,
            cfg,
          );
          if (transition === Infinity) continue;
          const candidate = c1 + transition;
          if (candidate < best) {
            best = candidate;
            prevState = base + f1i;
          }
        }
        if (best < Infinity) {
          const node = nodeRow[s2];
          if (node < Infinity) {
            next[s2] = best + node;
            back[backBase + s2] = prevState;
          }
        }
      }
    }
    cost = next;
  }

  // Pick the cheapest final state and walk back.
  let bestState = -1;
  let bestCost = Infinity;
  for (let s = 0; s < stateCount; s += 1) {
    if (cost[s] < bestCost) {
      bestCost = cost[s];
      bestState = s;
    }
  }

  const states = new Array(count);
  let state = bestState;
  for (let i = count - 1; i >= 0; i -= 1) {
    states[i] = state;
    state = back[i * stateCount + state];
  }
  return states;
}

/**
 * @param {{midi: number, duration?: number}[]} notes
 *   Melody notes in order. `duration` is in whole-note units (0.125 = eighth).
 * @param {Partial<typeof DEFAULT_OPTIONS> & {barNoteCounts?: number[]}} [options]
 * @returns {{midi: number, finger: number, anchor: number, keys: number[], template: string, shift: boolean}[]}
 */
export function computeFingering(notes, options = {}) {
  const { barNoteCounts, barSections, ...config } = options;
  const cfg = { ...DEFAULT_OPTIONS, ...config };
  const count = notes.length;
  if (count === 0) return [];

  let minPitch = Infinity;
  let maxPitch = -Infinity;
  for (const note of notes) {
    if (note.midi < minPitch) minPitch = note.midi;
    if (note.midi > maxPitch) maxPitch = note.midi;
  }

  const positions = buildPositions(minPitch, maxPitch, cfg.scalePitchClasses);

  // Pass 1: plain Viterbi.
  let states = runViterbi(notes, positions, cfg, null);
  const firstPassFingers = states.map((s) => (s % 5) + 1);

  // Pass 2: penalise repeated bars that deviate from their first occurrence.
  const targets = buildConsistencyTargets(
    notes,
    barNoteCounts,
    barSections,
    firstPassFingers,
    cfg,
  );
  if (targets.some((target) => target !== null)) {
    states = runViterbi(notes, positions, cfg, targets);
  }

  let prevAnchor = null;
  let prevTemplate = null;
  return states.map((s, i) => {
    const positionIndex = Math.floor(s / 5);
    const position = positions[positionIndex];
    const finger = (s % 5) + 1;
    // A "shift" is a real hand move (the thumb anchor changes).
    const shift = prevAnchor !== null && position.anchor !== prevAnchor;
    const reshaped =
      prevAnchor !== null && !shift && position.template !== prevTemplate;
    prevAnchor = position.anchor;
    prevTemplate = position.template;
    return {
      midi: notes[i].midi,
      finger,
      anchor: position.anchor,
      keys: position.keys,
      template: position.template,
      shift,
      reshaped,
    };
  });
}
