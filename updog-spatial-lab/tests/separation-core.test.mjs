import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLE_RATE, SEGMENT_SAMPLES as N, OVERLAP_SAMPLES as O, STRIDE_SAMPLES as H,
  SOURCE_NAMES, validateAudio, makeChunkPlan, chunkWeight, createAccumulator,
  assertModelOutput, accumulateChunk, finishAccumulator,
} from '../separation-core.js';

test('chunk plan covers every frame without duplicate last-only segments', () => {
  assert.deepEqual(makeChunkPlan(1), [{start: 0, length: 1, first: true, last: true}]);
  assert.equal(makeChunkPlan(N).length, 1);
  assert.equal(makeChunkPlan(N + 1).length, 2);
  assert.equal(makeChunkPlan(N + H).length, 2);
  const chunks = makeChunkPlan(N + H + 1);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[2].length, O + 1);
  assert.equal(chunks.at(-1).start + chunks.at(-1).length, N + H + 1);
});

test('crossfade weights are positive, complementary, and preserve track boundaries', () => {
  const plan = makeChunkPlan(3 * N);
  assert.equal(chunkWeight(0, plan[0]), 1);
  assert.equal(chunkWeight(plan.at(-1).length - 1, plan.at(-1)), 1);
  for (let i = 0; i < O; i += 997) {
    const a = chunkWeight(H + i, plan[0]);
    const b = chunkWeight(i, plan[1]);
    assert.ok(a > 0 && b > 0);
    assert.ok(Math.abs(a + b - 1) < 1e-12);
  }
});

test('overlap-add reconstructs a known full-length signal on all six stereo stems', () => {
  const total = N + 1000;
  const accumulator = createAccumulator(total);
  const values = new Float32Array(SOURCE_NAMES.length * 2 * N);
  for (const chunk of makeChunkPlan(total)) {
    values.fill(0);
    for (let s = 0; s < SOURCE_NAMES.length; s++) {
      for (let c = 0; c < 2; c++) {
        const base = (s * 2 + c) * N;
        for (let i = 0; i < chunk.length; i++) {
          values[base + i] = Math.sin((chunk.start + i) * 0.013) * (s + 1) / 10 + c * 0.02;
        }
      }
    }
    accumulateChunk(accumulator, chunk, values);
  }
  const stems = finishAccumulator(accumulator);
  for (let s = 0; s < SOURCE_NAMES.length; s++) {
    assert.equal(stems[s].name, SOURCE_NAMES[s]);
    for (let c = 0; c < 2; c++) {
      for (const i of [0, 1, H - 1, H, H + 1, N - 1, N, total - 1]) {
        const expected = Math.sin(i * 0.013) * (s + 1) / 10 + c * 0.02;
        assert.ok(Math.abs(stems[s].channels[c][i] - expected) < 2e-7, `${s}/${c}/${i}`);
      }
    }
  }
});

test('input and output validation reject wrong rates, shapes, and nonfinite values', () => {
  assert.equal(validateAudio([new Float32Array(10), new Float32Array(10)], SAMPLE_RATE), 10);
  assert.throws(() => validateAudio([new Float32Array(2), new Float32Array(2)], 48000), /44,100/);
  assert.throws(() => validateAudio([new Float32Array(2), new Float32Array(3)], SAMPLE_RATE), /same/);
  assert.throws(() => validateAudio([new Float32Array([NaN]), new Float32Array(1)], SAMPLE_RATE), /Invalid audio/);
  assert.throws(() => assertModelOutput({dims: [1, 4, 2, N]}), /shape/);
  const raw = new Float32Array(SOURCE_NAMES.length * 2 * N);
  assert.equal(assertModelOutput({dims: [1, 6, 2, N], type: 'float32', data: raw}), raw);
  raw[0] = NaN;
  assert.throws(() => accumulateChunk(createAccumulator(1), makeChunkPlan(1)[0], raw), /non-finite/);
  assert.throws(() => finishAccumulator(createAccumulator(2)), /Missing/);
});
