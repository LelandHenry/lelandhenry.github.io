# UpDog Spatial Lab

Leland Henry's browser audio experiment: listen to an original six-track synth demo, import aligned stems, or estimate six instrument groups with Demucs, then position each source in a 3D headphone mix.

- [Open the studio](https://lelandhenry.github.io/updog-spatial-lab/)
- [Leland Henry's portfolio](https://lelandhenry.com/#updog-spatial-lab)
- [Browse the project source](https://github.com/LelandHenry/lelandhenry.github.io/tree/main/updog-spatial-lab)

## Run locally

No build or npm installation is needed. From this `updog-spatial-lab` directory:

```bash
python3 -m http.server 8000
```

Open `http://localhost:8000/` in a current browser and use headphones. The original synth demo and imported stems work without the AI model or runtime. Google Fonts is optional; system fonts are the fallback.

## Try it

1. Press **Play** for the original six-track, 16-second synth demo. Audio starts only after a user interaction.
2. Select a source and drag it, or use the left/right, front/back, and height sliders. Shift-drag lifts a source. Arrow keys move the selected source when the canvas has focus; Shift with up/down changes height.
3. Try Mute, Solo, source level, listener heading, and the Stereo/Spatial comparison. Empty-space drag rotates the view only; it does not rotate the listener.
4. Open a local song, then choose **Separate instruments**. Start with the eight- or thirty-second preview. Whole-song processing supports up to five minutes.
5. Import aligned stems from a DAW to place independently recorded sources. Shorter stems receive silence through the session duration to keep looping aligned.
6. **Export mix** renders the current static arrangement as stereo 16-bit PCM WAV. It includes a 100 ms processing tail.
7. **Motion** pauses decorative animation without stopping playback. The device's reduced-motion preference takes priority.

## Public hosting and embedding

This directory is a buildless static application published as a subdirectory of `LelandHenry/lelandhenry.github.io`. Keep relative files together; there are no root-absolute application paths, API keys, or backend endpoints to configure. Its existing GitHub Pages publishing process serves the directory at `/updog-spatial-lab/`.

Use `?embed=1` for the portfolio layout. This removes the repeated welcome section, compresses the header, and places the transport above the workspace. All studio controls remain available. Smaller screens scroll vertically. The layout does not autoplay or download the AI runtime/model merely because the frame loads.

```html
<iframe
  src="https://lelandhenry.github.io/updog-spatial-lab/?embed=1"
  title="UpDog Spatial Lab interactive headphone mixing studio"
  loading="lazy"
  allow="autoplay; fullscreen"
  style="display:block;width:100%;height:900px;border:0"
></iframe>
```

Provide an **Open full studio** link beside the frame. Browser privacy settings may prevent model caching in an embedded context; inference can still run without caching. No microphone permission is required. If the parent hides or removes the studio, its integration should handle playback lifecycle deliberately rather than leaving a playing frame hidden.

## Source layout

| File | Responsibility |
| --- | --- |
| `index.html` | Studio interface, upload/separation dialogs, explanation, and project links. |
| `style.css` | Responsive studio layout and controls. |
| `alive.css` | Matte controls, lighting, and reduced-motion styling. |
| `embed.css` | Public project links and optional portfolio frame layout. |
| `app.js` | Session state, transport UI, file decoding orchestration, worker messages, and downloads. |
| `audio-engine.js` | Synchronized Web Audio playback, original synth tracks, HRTF panners, resampling, and offline WAV rendering. |
| `spatial-scene.js` | 3D projection, source picking, camera orbit, dragging, and motion-aware rendering. |
| `separation-worker.js` | Runtime/model loading, integrity verification, optional model caching, and background inference. |
| `separation-core.js` | Fixed-shape chunking and edge-safe overlap-add. |
| `tests/separation-core.test.mjs` | Signal reconstruction, overlap boundaries, and input/output validation. |
| `vendor/` | Third-party attribution and original license texts; runtime binaries are not bundled. |
| `BUILD_GUIDE.html` | Beginner-friendly walkthrough and technical boundaries. |

## Signal path

Decoded audio → stereo 44.1 kHz resampling → overlapping 7.8-second Demucs windows → six estimated stereo stems → per-source gain/mute/solo → mono point-source HRTF branch or original stereo branch → master gain/compressor → two-channel output.

Positions are relative to the listener: positive x is right, positive y is up, and negative z is forward. Changes are smoothed. Distance attenuation is a gentle artistic model, not a room simulation. All stems use one playback clock. Offline export rebuilds the same static audio graph.

The model input is float32 `[1, 2, 343980]`; output is `[1, 6, 2, 343980]`, ordered drums, bass, other, vocals, guitar, piano. Windows overlap by 25%. Positive outer-edge weights preserve boundary samples. A dedicated worker performs inference; cancel terminates it. The worker is released after success or error to return its WASM memory.

## Dependencies and privacy

AI separation downloads the pinned ONNX Runtime Web **1.23.2** ES module and matching WASM from jsDelivr only when separation starts. It also downloads the approximately **136 MB** six-source Demucs model from Hugging Face. Model caching is optional and can be evicted or blocked. Demo playback and imported stems do not need either dependency.

- [Original Demucs](https://github.com/facebookresearch/demucs), MIT.
- [StemSplit ONNX conversion and browser guide](https://stemsplit.github.io/demucs-onnx/browser/), MIT.
- [Six-source model](https://huggingface.co/StemSplitio/htdemucs-6s-onnx), revision `49df9b6989cf2150840ea65b0bef77a2e471b678`, file `htdemucs_6s_fp16weights.onnx`, 136,428,532 bytes, SHA-256 `7ce55792e2231c93fbf92de95f5fd5b3a5e6c89f7db690dfd693e8f1dce56869`.
- [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html) 1.23.2, MIT. Exact runtime URLs and license texts are in `vendor/`.
- [Web Audio spatialization](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Web_audio_spatialization_basics).

Opening a file selects it locally; song bytes are not uploaded to an inference server. The browser contacts the runtime/model hosts for those dependencies and optionally Google Fonts for typography. This public copy does not contain model weights, runtime binaries, account credentials, or private ChatGPT Site configuration.

The worker uses one WASM thread when the hosting page is not cross-origin isolated, which avoids requiring custom COOP/COEP headers. Graph optimization and weight prepacking remain disabled for compatibility with the pinned graph's tested memory requirements.

## Boundaries

- Demucs estimates six groups. It does not isolate arbitrary named instruments or individual musicians; bleed and artifacts can remain.
- The original demo consists of separately synthesized tracks. Those demo stems are not an AI separation result.
- HRTFs are supplied by the browser and are not personalized. Front/back and height perception vary by listener. Spatial mode downmixes each stem to a mono point source; Stereo mode preserves its channels.
- Output is a two-channel binaural WAV, not Dolby Atmos/ADM, Ambisonics, or a multi-speaker output. There is no room reflection model, head tracking, movement automation, cloud storage, or session persistence.
- Supported audio formats depend on the browser. The app cannot fetch streaming-service songs or decode DRM-protected streams.
- A file can be up to 100 MB. Stem import allows up to 12 files, 250 MB combined, and ten minutes each. Song playback supports files under twenty minutes; whole-song AI processing is limited to five minutes.
- Six stereo stems and the neural model require substantial memory. A desktop browser and short preview are the intended starting point; processing may be slower than real time.

## Validation

Run the existing signal-processing checks and JavaScript syntax checks from this directory:

```bash
npm test
node --check app.js
node --check audio-engine.js
node --check spatial-scene.js
node --check separation-worker.js
```

The original Site release was exercised in Chrome on November 11, 2026 for eight-second model inference, movable stems, playback, solo, Stereo/Spatial comparison, single-file decoding, and WAV export. That historical verification applies to the original vendored-runtime distribution.

On November 30, 2026, the public GitHub Pages build was exercised inside the portfolio's cross-origin iframe. An eight-second synthesized mix ran through Demucs and returned six estimated stems; original and separated audio playback, keyboard source-position and height changes, and Stereo/Spatial switching worked. The Overhead preset worked in a 390px-wide frame, and there was no horizontal overflow at 375px content width. Closing the studio removed its iframe and returned keyboard focus; the control worked with Enter. Export reached “Mix exported,” but automated download-event capture timed out, so the downloaded WAV was not verified in this pass. Native fullscreen was unavailable in the automation environment; the fallback message and Open full studio link worked.
