# Phase 0 spike — browser-only Rhenium

Isolated proof-of-concept for `docs/browser-only.md` §6 Phase 0. Nothing here is wired into
`studio/`, `web/` or `studio.py`; it only answers two questions with real numbers:

1. **Export:** can the browser decode a 20 s 1080×1920 H.264/AAC clip, composite two Canvas layers
   plus a caption, encode H.264/AAC with WebCodecs, mux with Mediabunny and stream the result to
   OPFS? How fast?
2. **Transcription:** can a Worker run Whisper (transformers.js) on 60 s of speech with word
   timestamps on WebGPU and on WASM? How fast?

It uses **Mediabunny 1.66.8** (`mediabunny`), **transformers.js 4.3.2**
(`@huggingface/transformers`) and **playwright-core 1.66.0** (dev only, drives the installed Edge).

## Run

```bash
cd spike
npm install                      # if Drive sync breaks npm, install outside Drive and pass --node-modules
python make_fixtures.py          # writes spike/fixtures/ (ffmpeg + Windows TTS, ~25 MB)
node bench.mjs --no-whisper      # export benchmark only (~10 s)
node bench.mjs --models Xenova/whisper-base.en --no-warm   # + whisper cold run
python serve.py                  # manual use: http://127.0.0.1:8790/
```

`node bench.mjs` launches headless Microsoft Edge (or `EDGE_PATH`), runs the page, writes
`spike/out/bench-results.json`, `spike/out/spike-export.mp4` and checks the MP4 with `ffprobe`.
Options: `--no-export`, `--no-warm`, `--devices webgpu,wasm`, `--models m1,m2`, `--verbose`,
`--node-modules <dir>` / `RHENIUM_SPIKE_NODE_MODULES`.

Notes
- Browser profile lives in `spike/out/browser-profile/`, so downloaded Whisper models are cached
  between runs. First run needs network access to `huggingface.co` (models) and `cdn.jsdelivr.net`
  (onnxruntime WASM, transformers.js default).
- `spike/fixtures/` and `spike/out/` are gitignored; fixtures are reproducible with
  `make_fixtures.py` (`sample-1080x1920.mp4` = ffmpeg `testsrc2` + sine, 20 s 30 fps;
  `speech-60s.wav` = Windows SAPI voice, 16 kHz mono).
- Server sends `COOP: same-origin` + `COEP: require-corp` so SharedArrayBuffer is available
  (threaded WASM). `web/build.py` does not send these yet; production will need them (see
  `docs/browser-only.md` §4.7).
- Results and conclusions: `docs/browser-only.md` §12.
