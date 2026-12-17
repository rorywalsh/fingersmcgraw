/**
 * Browser wrapper for the Lumikey piano-fingering Transformer.
 *
 * Model: @lumikey/piano-fingering-model (MIT) — right-hand ONNX model vendored
 * in vendor/models/fingering_transformer_right.onnx.
 * Runtime: ONNX Runtime Web (MIT) — minimal WASM build vendored in vendor/ort.
 *
 * The tokenisation and per-note inference loop mirror the package's
 * predictHandFingerings() for the right hand so results match the Node
 * comparison tool (tools/compare.mjs).
 */

const BLACK_KEY_NOTES = new Set([1, 4, 6, 9, 11]);
const LOOKAHEAD_COUNT = 20;

function isBlackKey(midi) {
  if (midi < 0) return -1.0;
  const keyIndex = midi - 21;
  return BLACK_KEY_NOTES.has(((keyIndex % 12) + 12) % 12) ? 1.0 : 0.0;
}

function midiToPitchClass(midi) {
  if (midi < 0) return -1.0;
  return ((((midi - 21) % 12) + 12) % 12) / 11.0;
}

/** Build the 26x5 token tensor for one note prediction (130 floats). */
function buildTokens(currentMidi, fingerLastMidi, fingerLastTime, lookaheadNotes) {
  const tokens = new Float32Array(26 * 5);
  for (let i = 0; i < 26; i += 1) tokens[i * 5 + 4] = -1.0;

  const refMidiNorm = (currentMidi - 21) / 87.0;

  // Previous tokens (0-4): one per finger.
  for (let f = 0; f < 5; f += 1) {
    const offset = f * 5;
    const midi = fingerLastMidi[f];
    if (midi >= 0) {
      tokens[offset + 0] = (midi - 21) / 87.0 - refMidiNorm;
    } else {
      tokens[offset + 0] = -1.0;
    }
    if (fingerLastTime[f] === Infinity) {
      tokens[offset + 1] = 1.0;
    } else {
      tokens[offset + 1] = Math.max(0.0, Math.min(fingerLastTime[f], 10.0)) / 10.0;
    }
    tokens[offset + 2] = midi >= 0 ? isBlackKey(midi) : -1.0;
    tokens[offset + 3] = 0.0;
  }

  // Current token (index 5).
  const currentOffset = 5 * 5;
  tokens[currentOffset + 0] = midiToPitchClass(currentMidi);
  tokens[currentOffset + 1] = 0.0;
  tokens[currentOffset + 2] = isBlackKey(currentMidi);
  tokens[currentOffset + 3] = 0.5;

  // Lookahead tokens (indices 6-25).
  for (let j = 0; j < LOOKAHEAD_COUNT; j += 1) {
    const tokenOffset = (6 + j) * 5;
    if (j < lookaheadNotes.length) {
      const next = lookaheadNotes[j];
      tokens[tokenOffset + 0] = next.midi >= 0 ? (next.midi - 21) / 87.0 - refMidiNorm : -1.0;
      tokens[tokenOffset + 1] =
        next.timeUntil < 0 ? -1.0 : Math.min(next.timeUntil / 1000.0, 10.0) / 10.0;
      tokens[tokenOffset + 2] = next.midi >= 0 ? isBlackKey(next.midi) : -1.0;
      tokens[tokenOffset + 3] = 1.0;
      tokens[tokenOffset + 4] = -1.0;
    } else {
      tokens[tokenOffset + 0] = -1.0;
      tokens[tokenOffset + 1] = -1.0;
      tokens[tokenOffset + 2] = -1.0;
      tokens[tokenOffset + 3] = -1.0;
      tokens[tokenOffset + 4] = -1.0;
    }
  }
  return tokens;
}

function argmax(values) {
  let maxIndex = 0;
  let maxValue = values[0];
  for (let i = 1; i < values.length; i += 1) {
    if (values[i] > maxValue) {
      maxValue = values[i];
      maxIndex = i;
    }
  }
  return maxIndex;
}

let enginePromise = null;

/**
 * Load ONNX Runtime Web and the right-hand ONNX model.  The result is cached;
 * a failed load is not cached so the user can retry.
 */
export function loadLumikeyEngine() {
  if (!enginePromise) {
    enginePromise = createEngine().catch((error) => {
      enginePromise = null;
      throw error;
    });
  }
  return enginePromise;
}

async function createEngine() {
  if (typeof WebAssembly === 'undefined') {
    throw new Error('This browser does not support WebAssembly.');
  }
  const ortUrl = new URL('../vendor/ort/ort.wasm.min.mjs', import.meta.url).href;
  const ort = await import(ortUrl);
  ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
  // Single-threaded WASM avoids needing SharedArrayBuffer / cross-origin isolation.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  const modelUrl = new URL(
    '../vendor/models/fingering_transformer_right.onnx',
    import.meta.url,
  ).href;
  const session = await ort.InferenceSession.create(modelUrl, {
    executionProviders: ['wasm'],
  });
  return { ort, session };
}

/**
 * Predict right-hand fingering for a monophonic melody.
 *
 * @param {{midi: number, duration?: number}[]} notes duration in whole-note units
 * @returns {Promise<number[]>} finger numbers (1-5) aligned with `notes`
 */
export async function predictLumikeyFingering(notes) {
  if (notes.length === 0) return [];
  const { ort, session } = await loadLumikeyEngine();

  // Convert durations to milliseconds at 120 bpm (quarter = 500 ms).
  let time = 0;
  const items = notes.map((note, index) => {
    const duration = Math.max(1, Math.round((note.duration ?? 0.125) * 4 * 500));
    const item = { index, midi: note.midi, duration, time };
    time += duration;
    return item;
  });

  const fingerLastMidi = [-1, -1, -1, -1, -1];
  const fingerLastTime = [Infinity, Infinity, Infinity, Infinity, Infinity];
  const fingers = new Array(notes.length);

  for (let i = 0; i < items.length; i += 1) {
    const current = items[i];
    const lookahead = [];
    const end = Math.min(i + 1 + LOOKAHEAD_COUNT, items.length);
    for (let k = i + 1; k < end; k += 1) {
      lookahead.push({
        midi: items[k].midi,
        timeUntil: items[k].time - current.time,
      });
    }

    const tokens = buildTokens(
      current.midi,
      fingerLastMidi,
      fingerLastTime,
      lookahead,
    );
    const inputTensor = new ort.Tensor('float32', tokens, [1, 26, 5]);
    const output = await session.run({ tokens: inputTensor });
    const finger = argmax(output.logits.data) + 1;
    fingers[current.index] = finger;

    const fingerIndex = finger - 1;
    fingerLastMidi[fingerIndex] = current.midi;
    fingerLastTime[fingerIndex] = -current.duration / 1000.0;
    if (i + 1 < items.length) {
      const delta = (items[i + 1].time - current.time) / 1000.0;
      for (let f = 0; f < 5; f += 1) {
        if (fingerLastTime[f] !== Infinity) fingerLastTime[f] += delta;
      }
    }
  }
  return fingers;
}
