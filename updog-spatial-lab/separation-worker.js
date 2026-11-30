/**
 * Real local source separation, never a band-split or simulated AI result.
 * Dependencies: ONNX Runtime Web 1.23.2 (MIT), HTDemucs 6s (MIT),
 * StemSplit's waveform ONNX export (MIT).
 * Model: https://huggingface.co/StemSplitio/htdemucs-6s-onnx
 * Reference: https://stemsplit.github.io/demucs-onnx/browser/
 * Upstream: https://github.com/facebookresearch/demucs
 *
 * Main thread may cancel by calling worker.terminate(). Terminate after complete
 * to return the WebAssembly heap to the browser. Cached model bytes persist.
 */
import {
  SAMPLE_RATE, SEGMENT_SAMPLES, validateAudio, makeChunkPlan,
  createAccumulator, assertModelOutput, accumulateChunk, finishAccumulator,
} from './separation-core.js';

const MODEL_REVISION = '49df9b6989cf2150840ea65b0bef77a2e471b678';
const MODEL_URL = `https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/${MODEL_REVISION}/htdemucs_6s_fp16weights.onnx`;
const MODEL_BYTES = 136428532;
const MODEL_SHA256 = '7ce55792e2231c93fbf92de95f5fd5b3a5e6c89f7db690dfd693e8f1dce56869';
// Matching JS/WASM artifacts are fetched on demand from this pinned release.
const RUNTIME_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/ort.wasm.min.mjs';
const CACHE_NAME = 'updog-demucs-model-v1';
let busy = false;

function progress(phase, fraction, message, extra = {}) {
  self.postMessage({ type: 'progress', phase, progress: Math.max(0, Math.min(1, fraction)), message, ...extra });
}

function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}

async function verifyModel(bytes) {
  if (bytes.byteLength !== MODEL_BYTES) {
    throw new Error(`The model download is incomplete (${bytes.byteLength} of ${MODEL_BYTES} bytes). Please retry.`);
  }
  if (!self.crypto?.subtle) {
    throw new Error('Model verification requires HTTPS or localhost. Open the published app in a secure browser tab.');
  }
  const digest = await self.crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== MODEL_SHA256) throw new Error('The model integrity check failed. Please retry the download.');
}

async function fetchModel(modelUrl) {
  let cache;
  try {
    cache = await self.caches?.open(CACHE_NAME);
    const cached = await cache?.match(modelUrl);
    if (cached) {
      progress('loading', 0.1, 'Reading the cached separation model…');
      const bytes = new Uint8Array(await cached.arrayBuffer());
      try {
        await verifyModel(bytes);
        progress('download', 1, 'Using the saved 136 MB model.');
        return bytes;
      } catch {
        await cache.delete(modelUrl);
      }
    }
  } catch {
    // Private browsing / storage quotas must not prevent inference.
    cache = null;
  }

  progress('download', 0, 'Downloading the separation model (136 MB, first use)…');
  let response;
  try {
    response = await fetch(modelUrl, { credentials: 'omit', mode: 'cors', cache: 'default' });
  } catch {
    throw new Error('The model download could not start. Check your connection and allow downloads from huggingface.co, or import your own stems.');
  }
  if (!response.ok) throw new Error(`Model download failed (HTTP ${response.status}). Please retry later or import stems.`);
  let bytes;
  if (response.body?.getReader) {
    // Known model size permits one allocation instead of retaining every chunk.
    bytes = new Uint8Array(MODEL_BYTES);
    const reader = response.body.getReader();
    let received = 0;
    let lastUpdate = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (received + value.length > MODEL_BYTES) throw new Error('The server returned a different model file than expected.');
        bytes.set(value, received);
        received += value.length;
        if (performance.now() - lastUpdate > 150 || received === MODEL_BYTES) {
          progress('download', received / MODEL_BYTES,
            `Downloading model: ${(received / 1e6).toFixed(1)} / 136.4 MB`, { done: received, total: MODEL_BYTES });
          lastUpdate = performance.now();
        }
      }
    } finally {
      reader.releaseLock();
    }
    if (received !== MODEL_BYTES) throw new Error('The model download was interrupted. Please retry.');
  } else {
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  progress('loading', 0.1, 'Checking the downloaded model…');
  await verifyModel(bytes);
  if (cache) {
    try {
      await cache.put(modelUrl, new Response(bytes, {
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(MODEL_BYTES) },
      }));
    } catch {
      // Inference still works when a browser cannot persist this large download.
    }
  }
  return bytes;
}

async function separate(message) {
  const total = validateAudio(message.channels, message.sampleRate);
  const plan = makeChunkPlan(total);
  // Overrides allow the identical pinned artifacts to be served by local QA.
  const modelUrl = message.modelUrl ? new URL(message.modelUrl, self.location.href).href : MODEL_URL;
  const runtimeUrl = message.runtimeUrl ? new URL(message.runtimeUrl, self.location.href).href : RUNTIME_URL;
  let session;
  let input;
  try {
    progress('loading', 0, 'Starting the local separation engine…');
    let ort;
    try {
      ort = await import(runtimeUrl);
    } catch {
      throw new Error('The audio AI runtime could not load. Reload this app with an internet connection, or import your own stems.');
    }
    ort.env.wasm.wasmPaths = new URL('.', runtimeUrl).href;
    ort.env.wasm.numThreads = self.crossOriginIsolated
      ? Math.min(4, self.navigator.hardwareConcurrency || 2)
      : 1;
    ort.env.wasm.proxy = false; // Already running in our own dedicated Worker.
    ort.env.logLevel = 'error';

    let bytes = await fetchModel(modelUrl);
    progress('loading', 0.35, 'Loading Demucs into memory. This can take a moment…');
    try {
      session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        // ORT 1.23.2's constant-folding pass for this fixed-shape graph can
        // exceed WASM's 4 GB address limit during initialization. Verified
        // waveform inference stays within the limit without these rewrites.
        graphOptimizationLevel: 'disabled',
        enableCpuMemArena: false,
        enableMemPattern: false,
        extra: { session: { disable_prepacking: '1' } },
      });
    } catch (error) {
      throw new Error(`The Demucs runtime could not initialize. Reload the app in a desktop browser, or import stems. Details: ${describeError(error)}`);
    }
    bytes = null;
    if (!session.inputNames.includes('mix') || !session.outputNames.includes('stems')) {
      throw new Error('This model does not have the expected Demucs mix/stems interface.');
    }
    progress('loading', 1, 'Demucs is ready. Your audio stays in this browser.');

    const accumulator = createAccumulator(total);
    const chunkBuffer = new Float32Array(SEGMENT_SAMPLES * 2);
    input = new ort.Tensor('float32', chunkBuffer, [1, 2, SEGMENT_SAMPLES]);
    for (let index = 0; index < plan.length; index++) {
      const chunk = plan[index];
      chunkBuffer.fill(0);
      for (let c = 0; c < 2; c++) {
        chunkBuffer.set(message.channels[c].subarray(chunk.start, chunk.start + chunk.length), c * SEGMENT_SAMPLES);
      }
      progress('separating', index / plan.length,
        `Separating section ${index + 1} of ${plan.length}…`, { done: index, total: plan.length });
      let result;
      try {
        result = await session.run({ mix: input });
        const data = assertModelOutput(result.stems);
        accumulateChunk(accumulator, chunk, data);
      } finally {
        if (result) for (const tensor of Object.values(result)) tensor.dispose?.();
      }
      progress('separating', (index + 1) / plan.length,
        `Separated ${index + 1} of ${plan.length} sections.`, { done: index + 1, total: plan.length });
    }
    const stems = finishAccumulator(accumulator);
    self.postMessage({ type: 'complete', stems, sampleRate: SAMPLE_RATE },
      stems.flatMap(stem => stem.channels.map(channel => channel.buffer)));
  } finally {
    // Cleanup failures must not replace an inference error or emit a second,
    // contradictory error after the completed stems have been transferred.
    try { input?.dispose?.(); } catch { /* The main thread terminates this worker. */ }
    if (session) {
      try { await session.release(); } catch { /* The worker owns the remaining heap. */ }
    }
  }
}

self.onmessage = async event => {
  if (event.data?.type !== 'separate') return;
  if (busy) {
    self.postMessage({ type: 'error', message: 'A song is already being separated. Wait or cancel it before starting another.' });
    return;
  }
  busy = true;
  try {
    await separate(event.data);
  } catch (error) {
    self.postMessage({ type: 'error', message: describeError(error) });
  } finally {
    busy = false;
  }
};
