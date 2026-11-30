/**
 * Pure waveform/chunk helpers for UpDog's six-source Demucs integration.
 * Model contract: https://huggingface.co/StemSplitio/htdemucs-6s-onnx
 * This implementation is original; the model and upstream Demucs are MIT licensed.
 */
export const SAMPLE_RATE = 44100;
export const SEGMENT_SAMPLES = 343980;
export const OVERLAP_SAMPLES = 85995;
export const STRIDE_SAMPLES = SEGMENT_SAMPLES - OVERLAP_SAMPLES;
export const SOURCE_NAMES = Object.freeze(['Drums', 'Bass', 'Other', 'Vocals', 'Guitar', 'Piano']);

export function validateAudio(channels, sampleRate) {
  if (sampleRate !== SAMPLE_RATE) {
    throw new Error('Separation requires 44,100 Hz audio. Resample the selected audio before starting.');
  }
  if (!Array.isArray(channels) || channels.length !== 2 ||
      !channels.every(channel => channel instanceof Float32Array)) {
    throw new Error('Separation requires two Float32Array channels in left/right order.');
  }
  const total = channels[0].length;
  if (!total || channels[1].length !== total) {
    throw new Error('The left and right audio channels must have the same nonzero length.');
  }
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < total; i++) {
      if (!Number.isFinite(channels[c][i])) {
        throw new Error(`Invalid audio sample in channel ${c + 1} at frame ${i}.`);
      }
    }
  }
  return total;
}

/** No redundant final segment: each chunk after the first adds new frames. */
export function makeChunkPlan(total) {
  if (!Number.isSafeInteger(total) || total < 1) throw new Error('Invalid audio length.');
  const chunks = [];
  for (let start = 0; start < total; start += STRIDE_SAMPLES) {
    const length = Math.min(SEGMENT_SAMPLES, total - start);
    const last = start + length === total;
    chunks.push({ start, length, first: start === 0, last });
    if (last) break;
  }
  return chunks;
}

/** Positive crossfades preserve the beginning/end and give unity overlap weights. */
export function chunkWeight(index, chunk) {
  if (!chunk.first && index < OVERLAP_SAMPLES) {
    return (index + 1) / (OVERLAP_SAMPLES + 1);
  }
  if (!chunk.last && index >= STRIDE_SAMPLES) {
    return (SEGMENT_SAMPLES - index) / (OVERLAP_SAMPLES + 1);
  }
  return 1;
}

export function createAccumulator(total) {
  try {
    return {
      total,
      weights: new Float32Array(total),
      stems: SOURCE_NAMES.map(name => ({
        name,
        channels: [new Float32Array(total), new Float32Array(total)],
      })),
    };
  } catch {
    throw new Error('There is not enough memory for this song. Try a 30-second preview or a shorter file.');
  }
}

export function assertModelOutput(tensor) {
  const expected = [1, SOURCE_NAMES.length, 2, SEGMENT_SAMPLES];
  if (!tensor || !Array.isArray(tensor.dims) || tensor.dims.length !== expected.length ||
      tensor.dims.some((dim, index) => dim !== expected[index])) {
    throw new Error(`The separation model returned an unexpected shape; expected [${expected.join(', ')}].`);
  }
  if (tensor.type !== 'float32' || !(tensor.data instanceof Float32Array) ||
      tensor.data.length !== SOURCE_NAMES.length * 2 * SEGMENT_SAMPLES) {
    throw new Error('The separation model returned an invalid audio tensor.');
  }
  return tensor.data;
}

/** Copy a model chunk into long-track outputs; never normalize individual stems. */
export function accumulateChunk(accumulator, chunk, values) {
  if (!(values instanceof Float32Array) || values.length !== SOURCE_NAMES.length * 2 * SEGMENT_SAMPLES) {
    throw new Error('Invalid separated chunk length.');
  }
  if (chunk.start < 0 || chunk.length < 1 || chunk.length > SEGMENT_SAMPLES ||
      chunk.start + chunk.length > accumulator.total) {
    throw new Error('Separated chunk falls outside the audio timeline.');
  }
  const weights = new Float32Array(chunk.length);
  for (let i = 0; i < chunk.length; i++) {
    weights[i] = chunkWeight(i, chunk);
    accumulator.weights[chunk.start + i] += weights[i];
  }
  for (let s = 0; s < SOURCE_NAMES.length; s++) {
    for (let c = 0; c < 2; c++) {
      const offset = (s * 2 + c) * SEGMENT_SAMPLES;
      const destination = accumulator.stems[s].channels[c];
      for (let i = 0; i < chunk.length; i++) {
        const value = values[offset + i];
        if (!Number.isFinite(value)) {
          throw new Error(`The model produced a non-finite ${SOURCE_NAMES[s]} sample. Try a different audio file.`);
        }
        destination[chunk.start + i] += value * weights[i];
      }
    }
  }
}

export function finishAccumulator(accumulator) {
  for (let i = 0; i < accumulator.total; i++) {
    if (!(accumulator.weights[i] > 0)) throw new Error(`Missing separated audio at frame ${i}.`);
  }
  for (const stem of accumulator.stems) {
    for (const channel of stem.channels) {
      for (let i = 0; i < accumulator.total; i++) {
        channel[i] /= accumulator.weights[i];
        if (!Number.isFinite(channel[i])) throw new Error('The separated audio exceeded the supported numerical range.');
      }
    }
  }
  return accumulator.stems;
}
