/**
 * UpDog Spatial Lab — dependency-free Web Audio playback and rendering.
 * Positions are metres relative to the listener: +x right, +y up, -z front.
 * HRTF is the browser's generic headphone renderer, not an Atmos encoder.
 * API references: https://developer.mozilla.org/en-US/docs/Web/API/PannerNode
 * https://developer.mozilla.org/en-US/docs/Web/API/OfflineAudioContext
 */

const TAU = 2 * Math.PI;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

function smooth(param, value, context, immediate = false) {
  if (immediate) {
    param.value = value;
    return;
  }
  const now = context.currentTime;
  // Hold the current value before replacing the previous movement ramp.
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
  else param.cancelScheduledValues(now);
  param.setTargetAtTime(value, now, 0.018);
}

function cleanPosition(position = {}) {
  return {
    x: clamp(finite(position.x), -50, 50),
    y: clamp(finite(position.y), -50, 50),
    z: clamp(finite(position.z), -50, 50),
  };
}

function positionPanner(panner, position, context, immediate = false) {
  if (panner.positionX) {
    smooth(panner.positionX, position.x, context, immediate);
    smooth(panner.positionY, position.y, context, immediate);
    smooth(panner.positionZ, position.z, context, immediate);
  } else {
    panner.setPosition(position.x, position.y, position.z);
  }
}

function orientListener(context, yawDegrees, immediate = false) {
  const angle = yawDegrees * Math.PI / 180;
  const listener = context.listener;
  const x = Math.sin(angle);
  const z = -Math.cos(angle);
  if (listener.forwardX) {
    smooth(listener.forwardX, x, context, immediate);
    smooth(listener.forwardY, 0, context, immediate);
    smooth(listener.forwardZ, z, context, immediate);
    smooth(listener.upX, 0, context, immediate);
    smooth(listener.upY, 1, context, immediate);
    smooth(listener.upZ, 0, context, immediate);
  } else {
    listener.setOrientation(x, 0, z, 0, 1, 0);
  }
}

function createMaster(context, gainValue, withMeter = true) {
  const input = context.createGain();
  input.gain.value = gainValue;
  // Establish stereo before metering, including an explicitly duplicated mono
  // bypass source. The channel splitter below must never discard its right side.
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  input.channelInterpretation = 'speakers';
  // A modest master compressor catches summed stem peaks. This is not a
  // loudness-normalization service or a promise of a true-peak-limited master.
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -5;
  compressor.knee.value = 4;
  compressor.ratio.value = 16;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.12;
  input.connect(compressor);
  let analysers = null;
  if (withMeter) {
    const splitter = context.createChannelSplitter(2);
    const merger = context.createChannelMerger(2);
    analysers = [context.createAnalyser(), context.createAnalyser()];
    compressor.connect(splitter);
    analysers.forEach((analyser, channel) => {
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.7;
      splitter.connect(analyser, channel);
      analyser.connect(merger, 0, channel);
    });
    merger.connect(context.destination);
  } else compressor.connect(context.destination);
  return { input, compressor, analysers };
}

function createTrackGraph(context, destination, track, audible, spatial) {
  const volume = context.createGain();
  volume.gain.value = audible ? track.gain : 0;

  // Keep the stereo mix intact in bypass. Only the point-source branch is
  // explicitly downmixed to mono using the standard speaker channel rules.
  const directGain = context.createGain();
  directGain.gain.value = spatial ? 0 : 1;
  const mono = context.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  mono.channelInterpretation = 'speakers';
  const panner = context.createPanner();
  panner.panningModel = 'HRTF';
  panner.distanceModel = 'inverse';
  panner.refDistance = 1.5;
  panner.maxDistance = 50;
  panner.rolloffFactor = 0.35;
  panner.coneInnerAngle = 360;
  panner.coneOuterAngle = 360;
  const spatialGain = context.createGain();
  spatialGain.gain.value = spatial ? 1 : 0;
  positionPanner(panner, track.position, context, true);

  volume.connect(directGain);
  directGain.connect(destination);
  volume.connect(mono);
  mono.connect(panner);
  panner.connect(spatialGain);
  spatialGain.connect(destination);
  return { volume, directGain, mono, panner, spatialGain };
}

export class SpatialAudioEngine {
  constructor() {
    this._context = null;
    this._master = null;
    this._tracks = new Map();
    this._nodes = new Map();
    this._duration = 0;
    this._offset = 0;
    this._startedAt = 0;
    this._playing = false;
    this._loop = true;
    this._spatial = true;
    this._yaw = 0;
    this._masterGain = 0.78;
    this._transportToken = 0;
    this._meterBuffer = new Float32Array(256);
  }

  get context() { return this._context; }
  get duration() { return this._duration; }
  get isPlaying() { return this._playing; }

  async init() {
    if (!this._context) {
      const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioContextClass) throw new Error('This browser does not support Web Audio. Try a current desktop browser.');
      this._context = new AudioContextClass({ latencyHint: 'interactive' });
      this._master = createMaster(this._context, this._masterGain);
      orientListener(this._context, this._yaw, true);
    }
    return this;
  }

  async decodeFile(file) {
    await this.init();
    if (!file?.arrayBuffer) throw new Error('Choose an audio file from your computer.');
    try {
      return await this._context.decodeAudioData(await file.arrayBuffer());
    } catch (error) {
      throw new Error(`Could not decode ${file.name || 'this file'}. Try an unprotected WAV, MP3, FLAC, or M4A supported by your browser.`, { cause: error });
    }
  }

  async loadTracks(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0) throw new Error('No audio tracks were supplied.');
    const prepared = new Map();
    for (const [index, track] of tracks.entries()) {
      if (!track.buffer?.getChannelData || !Number.isFinite(track.buffer.duration) || track.buffer.duration <= 0) {
        throw new Error(`Track ${index + 1} does not contain a valid audio buffer.`);
      }
      const id = String(track.id ?? `track-${index}`);
      if (prepared.has(id)) throw new Error('Each audio track needs a unique ID.');
      prepared.set(id, {
        id,
        name: String(track.name ?? `Track ${index + 1}`),
        buffer: track.buffer,
        playBuffer: null,
        position: cleanPosition(track.position),
        gain: clamp(finite(track.gain, 1), 0, 4),
        muted: !!track.muted,
        solo: !!track.solo,
      });
    }
    this.stop();
    this._tracks = prepared;
    this._duration = Math.max(...Array.from(prepared.values(), track => track.buffer.duration));
    // No live AudioContext is created here. A demo can prepare its buffers with
    // an OfflineAudioContext on page load, then wait for an explicit Play click.
    return this;
  }

  _audible(track) {
    const soloActive = Array.from(this._tracks.values()).some(item => item.solo);
    return !track.muted && (!soloActive || track.solo);
  }

  _bufferForPlayback(track) {
    if (track.playBuffer) return track.playBuffer;
    const requiredLength = Math.ceil(this._duration * track.buffer.sampleRate - 1e-6);
    if (requiredLength <= track.buffer.length) return track.buffer;
    // Shorter imported stems get silence through the session end, so each
    // source loops on the same musical boundary rather than on its own length.
    const padded = this._context.createBuffer(track.buffer.numberOfChannels, requiredLength, track.buffer.sampleRate);
    for (let channel = 0; channel < padded.numberOfChannels; channel++) {
      padded.copyToChannel(track.buffer.getChannelData(channel), channel);
    }
    track.playBuffer = padded;
    return padded;
  }

  _startPlayback() {
    if (!this._context || !this._duration || !this._tracks.size) return;
    if (this._offset >= this._duration) this._offset = 0;
    const token = this._transportToken;
    const when = this._context.currentTime + 0.02;
    this._startedAt = when;
    this._playing = true;
    let first = true;
    for (const track of this._tracks.values()) {
      const graph = createTrackGraph(this._context, this._master.input, track, this._audible(track), this._spatial);
      const source = this._context.createBufferSource();
      source.buffer = this._bufferForPlayback(track);
      source.loop = this._loop;
      source.loopStart = 0;
      source.loopEnd = this._duration;
      source.connect(graph.volume);
      if (first) {
        first = false;
        source.onended = () => {
          if (token !== this._transportToken || this._loop || !this._playing) return;
          this._playing = false;
          this._offset = this._duration;
          this._disconnectSources();
        };
      }
      this._nodes.set(track.id, { ...graph, source });
      source.start(when, this._offset);
    }
  }

  async play() {
    if (this._playing || !this._tracks.size) return;
    const token = ++this._transportToken;
    await this.init();
    await this._context.resume();
    if (token !== this._transportToken || this._playing) return;
    this._startPlayback();
  }

  _disconnectSources() {
    for (const graph of this._nodes.values()) {
      graph.source.onended = null;
      try { graph.source.stop(); } catch { /* already ended */ }
      for (const node of Object.values(graph)) {
        try { node.disconnect(); } catch { /* detached */ }
      }
    }
    this._nodes.clear();
  }

  pause() {
    const time = this.getTime();
    this._transportToken++;
    this._disconnectSources();
    this._playing = false;
    this._offset = time;
  }

  stop() {
    this._transportToken++;
    this._disconnectSources();
    this._playing = false;
    this._offset = 0;
  }

  seek(seconds) {
    const wasPlaying = this._playing;
    const time = clamp(finite(seconds), 0, this._duration);
    this._transportToken++;
    this._disconnectSources();
    this._playing = false;
    this._offset = time;
    if (wasPlaying && time < this._duration) this._startPlayback();
  }

  getTime() {
    if (!this._playing || !this._context) return this._offset;
    const elapsed = this._offset + Math.max(0, this._context.currentTime - this._startedAt);
    if (this._loop && this._duration) return elapsed % this._duration;
    return Math.min(this._duration, elapsed);
  }

  setPosition(id, position) {
    const track = this._tracks.get(String(id));
    if (!track) return;
    track.position = cleanPosition(position);
    const graph = this._nodes.get(String(id));
    if (graph) positionPanner(graph.panner, track.position, this._context);
  }

  _updateVolumes() {
    for (const track of this._tracks.values()) {
      const graph = this._nodes.get(track.id);
      if (graph) smooth(graph.volume.gain, this._audible(track) ? track.gain : 0, this._context);
    }
  }

  setTrackGain(id, gain) {
    const track = this._tracks.get(String(id));
    if (!track) return;
    track.gain = clamp(finite(gain, 1), 0, 4);
    this._updateVolumes();
  }

  setMute(id, muted) {
    const track = this._tracks.get(String(id));
    if (track) track.muted = !!muted;
    this._updateVolumes();
  }

  setSolo(id, solo) {
    const track = this._tracks.get(String(id));
    if (track) track.solo = !!solo;
    this._updateVolumes();
  }

  setMasterGain(gain) {
    this._masterGain = clamp(finite(gain, 0.78), 0, 2);
    if (this._master) smooth(this._master.input.gain, this._masterGain, this._context);
  }

  setSpatialEnabled(enabled) {
    this._spatial = !!enabled;
    for (const graph of this._nodes.values()) {
      smooth(graph.directGain.gain, enabled ? 0 : 1, this._context);
      smooth(graph.spatialGain.gain, enabled ? 1 : 0, this._context);
    }
  }

  setListenerYaw(degrees) {
    this._yaw = finite(degrees);
    if (this._context) orientListener(this._context, this._yaw);
  }

  setLoop(loop) {
    if (this._loop === !!loop) return;
    const time = this.getTime();
    const wasPlaying = this._playing;
    this._transportToken++;
    this._disconnectSources();
    this._playing = false;
    this._offset = time;
    this._loop = !!loop;
    if (wasPlaying) this._startPlayback();
  }

  getMeter() {
    const peaks = this.getStereoMeter();
    return Math.max(peaks.left, peaks.right);
  }

  getStereoMeter() {
    if (!this._master?.analysers || !this._playing) return { left: 0, right: 0 };
    const peaks = this._master.analysers.map(analyser => {
      analyser.getFloatTimeDomainData(this._meterBuffer);
      let peak = 0;
      for (const sample of this._meterBuffer) {
        if (Number.isFinite(sample)) peak = Math.max(peak, Math.abs(sample));
      }
      return Math.min(1, peak);
    });
    return { left: peaks[0], right: peaks[1] };
  }

  async exportWav({ spatial = true } = {}) {
    if (!this._tracks.size) throw new Error('Load audio before exporting a mix.');
    const OfflineContext = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!OfflineContext) throw new Error('Offline audio export is unavailable in this browser.');
    const sampleRate = this._context?.sampleRate || 44100;
    // Include a brief HRTF/compressor tail. Every source starts at the same time.
    const offline = new OfflineContext(2, Math.ceil((this._duration + 0.1) * sampleRate), sampleRate);
    orientListener(offline, this._yaw, true);
    const master = createMaster(offline, this._masterGain, false);
    for (const track of this._tracks.values()) {
      const graph = createTrackGraph(offline, master.input, track, this._audible(track), !!spatial);
      const source = offline.createBufferSource();
      source.buffer = track.buffer;
      source.connect(graph.volume);
      source.start(0);
    }
    const rendered = await offline.startRendering();
    return encodeWav(rendered);
  }
}

/** Encode a stereo/multichannel AudioBuffer as interleaved 16-bit PCM WAV. */
export function encodeWav(buffer) {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const byteLength = frames * channels * 2;
  const data = new ArrayBuffer(44 + byteLength);
  const view = new DataView(data);
  const text = (offset, string) => {
    for (let i = 0; i < string.length; i++) view.setUint8(offset + i, string.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + byteLength, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, byteLength, true);
  const samples = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = clamp(finite(samples[channel][frame]), -1, 1);
      view.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
      offset += 2;
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}

/**
 * Explicitly select and resample a clip for Demucs; does not modify the source.
 * The returned duration/start reflect the actual selected audio, including an
 * end-of-file clip shorter than the requested duration.
 */
export async function resampleForSeparation(buffer, { start = 0, duration = 30 } = {}) {
  const clipStart = clamp(finite(start), 0, buffer.duration);
  const requestedDuration = duration === Infinity ? buffer.duration - clipStart : finite(duration, 30);
  const clipDuration = Math.min(requestedDuration, buffer.duration - clipStart);
  if (clipDuration <= 0) throw new Error('The selected clip must contain audio.');
  const sampleRate = 44100;
  const frames = Math.max(1, Math.round(clipDuration * sampleRate));
  const OfflineContext = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const offline = new OfflineContext(2, frames, sampleRate);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start(0, clipStart, clipDuration);
  const rendered = await offline.startRendering();
  return {
    channels: [rendered.getChannelData(0).slice(), rendered.getChannelData(1).slice()],
    sampleRate,
    start: clipStart,
    duration: frames / sampleRate,
  };
}

/** Original 8-bar/120-BPM synth composition. These are authored stems, not an
 * AI extraction or a recording of a commercial song. Safe to generate offline. */
export function generateDemoTracks(context) {
  const sampleRate = context.sampleRate || 44100;
  const duration = 16;
  const frames = Math.round(sampleRate * duration);
  const descriptions = [
    ['drums', 'Drums', '#59D9F0', { x: 0, y: 0, z: -2.8 }],
    ['bass', 'Bass', '#F7BF6D', { x: -1.6, y: 0, z: -1.5 }],
    ['keys', 'Keys', '#B39AF5', { x: 2.5, y: 0.3, z: -2 }],
    ['guitar', 'Guitar', '#FA8F99', { x: -2.6, y: 0.5, z: 0.5 }],
    ['atmosphere', 'Atmosphere', '#77D9B3', { x: 1.6, y: 1.8, z: 2.2 }],
    ['lead', 'Lead', '#90B2FF', { x: 0.3, y: 0.9, z: -1.6 }],
  ];
  const tracks = descriptions.map(([id, name, color, position]) => ({
    id, name, color, position, gain: 1, muted: false, solo: false,
    buffer: context.createBuffer(2, frames, sampleRate),
    source: 'Original synthesized demo stem',
  }));
  const channelData = tracks.map(track => [track.buffer.getChannelData(0), track.buffer.getChannelData(1)]);
  let seed = 0x17a8c53d;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 2147483648 - 1;
  };
  const frequency = midi => 440 * 2 ** ((midi - 69) / 12);
  const event = (track, start, length, pan, synth) => {
    const offset = Math.round(start * sampleRate);
    const count = Math.min(Math.round(length * sampleRate), frames - offset);
    const left = Math.cos((pan + 1) * Math.PI / 4);
    const right = Math.sin((pan + 1) * Math.PI / 4);
    for (let i = 0; i < count; i++) {
      const t = i / sampleRate;
      const value = synth(t, length);
      channelData[track][0][offset + i] += value * left;
      channelData[track][1][offset + i] += value * right;
    }
  };
  // A minor / F major / C major / G major, repeated over eight bars.
  const chords = [[57, 60, 64, 67], [53, 57, 60, 64], [55, 60, 64, 67], [55, 59, 62, 65]];
  const bassNotes = [33, 29, 36, 31];
  for (let bar = 0; bar < 8; bar++) {
    const base = bar * 2;
    const chord = chords[bar % 4];
    for (const beat of [0, 1.5, 2.5]) {
      event(0, base + beat * 0.5, 0.27, 0, t => {
        const phase = TAU * (48 * t + (92 * 0.018) * (1 - Math.exp(-t / 0.018)));
        return 0.68 * Math.sin(phase) * Math.exp(-t * 18) * Math.min(1, t * 2000);
      });
    }
    for (const beat of [1, 3]) {
      event(0, base + beat * 0.5, 0.18, -0.04, t =>
        0.26 * (noise() * 0.8 + 0.25 * Math.sin(TAU * 185 * t)) * Math.exp(-t * 27) * Math.min(1, t * 3000));
    }
    for (let eighth = 0; eighth < 8; eighth++) {
      let previous = 0;
      event(0, base + eighth * 0.25, eighth === 7 ? 0.11 : 0.045, 0.23, t => {
        const current = noise();
        const high = current - previous;
        previous = current;
        return (eighth % 2 ? 0.055 : 0.075) * high * Math.exp(-t * (eighth === 7 ? 38 : 85));
      });
    }
    for (const [beat, octave] of [[0, 0], [1.5, 0], [2.5, 12], [3.25, 0]]) {
      const hz = frequency(bassNotes[bar % 4] + octave);
      event(1, base + beat * 0.5, 0.33, -0.08, (t, length) => {
        const envelope = Math.min(1, t / 0.009) * Math.min(1, (length - t) / 0.06) * Math.exp(-t * 3);
        return 0.23 * envelope * (Math.sin(TAU * hz * t) + 0.26 * Math.sin(TAU * hz * 2 * t) + 0.09 * Math.sin(TAU * hz * 3 * t));
      });
    }
    for (const beat of [0, 2.5]) {
      chord.forEach((midi, index) => {
        const hz = frequency(midi + 12);
        event(2, base + beat * 0.5 + index * 0.008, 0.75, 0.28, t =>
          0.066 * Math.min(1, t * 500) * Math.exp(-t * 4.6) * (Math.sin(TAU * hz * t) + 0.22 * Math.sin(TAU * hz * 2.003 * t)));
      });
    }
    for (let eighth = 0; eighth < 8; eighth++) {
      if (eighth === 0 || eighth === 4) continue;
      const hz = frequency(chord[(eighth + bar) % 4] + 12);
      event(3, base + eighth * 0.25, 0.4, -0.32, t => {
        const tone = Math.sin(TAU * hz * t) + 0.46 * Math.sin(TAU * hz * 2 * t) * Math.exp(-t * 7)
          + 0.19 * Math.sin(TAU * hz * 3 * t) * Math.exp(-t * 10);
        return 0.105 * Math.min(1, t * 1000) * Math.exp(-t * 9) * tone;
      });
    }
    chord.forEach((midi, index) => {
      const hz = frequency(midi);
      event(4, base, 2, index % 2 ? 0.65 : -0.65, (t, length) => {
        const envelope = Math.sin(Math.PI * t / length) ** 1.4;
        return 0.028 * envelope * (Math.sin(TAU * hz * t) + 0.4 * Math.sin(TAU * hz * 1.003 * t));
      });
    });
    const melody = bar % 2 ? [76, 74, 72, 69] : [69, 72, 76, 79];
    melody.forEach((midi, index) => {
      const hz = frequency(midi + (bar % 4 === 3 ? -2 : 0));
      event(5, base + 0.125 + index * 0.5, 0.34, 0.06, (t, length) => {
        const vibrato = 0.012 * Math.sin(TAU * 5.1 * t);
        const envelope = Math.min(1, t / 0.018) * Math.min(1, (length - t) / 0.08) * Math.exp(-t * 4);
        return 0.13 * envelope * (Math.sin(TAU * hz * t + vibrato) + 0.12 * Math.sin(TAU * hz * 2 * t));
      });
    });
  }
  const fadeFrames = Math.round(sampleRate * 0.008);
  for (const channels of channelData) {
    for (const samples of channels) {
      for (let i = 0; i < fadeFrames; i++) {
        const gain = i / fadeFrames;
        samples[i] *= gain;
        samples[frames - 1 - i] *= gain;
      }
    }
  }
  return tracks;
}
