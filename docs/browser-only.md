# Browser-only Accurova Rhenium — technical design

Status: **draft for approval** (2026-12-16). Phase 0 spike built and measured 2026-12-17 (§12).
Phase 1 foundation built and deployed 2026-12-17 (§13). Phase 2 first vertical slice (browser
draft/export pipeline) built 2026-12-17 (§14).
UX decisions confirmed 2026-12-17: timeline editor stays as the opt-in Advanced layer; guided flow is
the default for everyone; Julian Unified UI tokens stay on the hosted page.
Scope chosen: **all processing in the browser, no install, for clients / team / public.**
Companion to `docs/longform.md`; read `README.md` first for what the studio does today.

## 1. Goal

Open `https://rhenium.accurova.com` on any modern desktop browser and make a polaroid recap, an
interview/presentation edit, or a reel preset — **with no Python, no ffmpeg, no `studio.bat` on the
visitor's PC.** The page does the decoding, preview, transcription, compositing, encoding and file
saving itself. Footage never has to leave the visitor's machine.

Not in scope
- Cloud rendering/transcription containers (that was option A; this doc is option B).
- Real-time collaboration or shared media libraries.
- Phone/tablet editing as a supported target (best-effort only; memory and background limits).
- Replacing `studio.py` on Julian's own machines on day one. It stays as the reference engine and
  fallback until exports match.

What "zero install" does **not** change: the visitor still brings their own footage (local drive,
SD card, etc.). The site cannot see files the user has not picked. Existing cloud sync still stores
only the small project bundle (edit JSON, transcript, notes), not media; on a second device the
user picks that device's copy of the footage, as today.

## 2. What has to move

Current split (`studio.py`, `studio/index.html`, `reel.py`, `longform.py`, `polaroid-reel/`):

| Capability | Today | Browser-only replacement |
|---|---|---|
| UI, timeline, inspector, preview | Browser (already JS) | Keep; extract into modules, reuse as the export compositor |
| Project folder / media access | `studio.py` on `127.0.0.1` | OPFS + IndexedDB + File System Access handles (input fallback) |
| Decode / probe media | ffmpeg (`vio.py`, `longform.py`) | WebCodecs `VideoDecoder`/`AudioDecoder` via **Mediabunny** (see §10); ffmpeg.wasm fallback |
| Per-clip grade, crop, rotate, zoom, transitions | ffmpeg filters in `longform.py` | Canvas2D/WebGL2 + WebCodecs encode (reuse preview maths) |
| Captions, text overlays, cards (`.ass`, `cards.py`) | libass + Pillow | Canvas2D drawing with bundled fonts; Canvas port of `cards.py` |
| Audio cleanup, mix, loudness | ffmpeg filters, `-14 LUFS` | Web Audio / JS DSP in worker; BS.1770 loudness in JS; encode with `AudioEncoder` |
| Transcription | `faster-whisper` / WhisperX | whisper in a Worker: transformers.js (WebGPU, WASM fallback) or whisper.cpp-WASM |
| Beats | `beats.py` (numpy) | JS port of onset envelope + tempo + DP in a worker |
| Polaroid recap | Pillow + OpenCV (`polaroid_reel.py`, `polaroid_pile.py`) | Canvas2D/OffscreenCanvas port; drop OpenCV for 2D transforms/collage |
| Reel presets / HUD | Pillow frame-by-frame (`make_reel.py`, `reel.py`, `kit.py`) | Canvas2D port of `Overlay`/HUD helpers, rendered frame-by-frame |
| Stills, roughcut, draft, proxy | `studio.py` jobs | Same encoders at lower size; proxy = 540p OPFS copy |
| Jobs queue, logs, cancel | `studio.py` threads + subprocess | Web Workers pool, persistent job log in IndexedDB, cancel = terminate worker |
| Google sign-in, bundle sync | Worker + Hyperdrive (already written, not yet configured — see `pending.md`) | Keep as-is; optional on top of local-only anonymous mode |

The important asset: **the editor preview already mirrors the export maths** (`studio/index.html`
~line 1242 overlays / timeline; guarded by `tests/test_preview_parity.py` against `edl.py` and
`longform.py`). The export path should be built from that same JS, not a second implementation.
That removes the Python↔JS drift risk instead of doubling it.

## 3. Browser baseline and what users get

Hard requirements: an **evergreen desktop Chromium (Chrome/Edge 120+)** is the supported tier.
Everything else degrades or shows a friendly "unsupported browser" panel before any work starts.

| API | Chrome/Edge | Safari 18+ | Firefox 130+ | Use |
|---|---|---|---|---|
| WebCodecs `VideoDecoder`/`VideoEncoder` (H.264) | yes, HW | yes (H.264; HEVC varies) | yes (H.264 in FF 130+, HW OS-dependent) | core encode/decode |
| WebCodecs audio | yes | yes | yes | AAC/Opus mix encode |
| WebGL2 / OffscreenCanvas | yes | yes | yes | compositing in Worker |
| WebGPU | yes | 17+/26 | Windows 141+ | whisper acceleration, optional GPU filters |
| OPFS | yes | yes | yes | project files, chunked renders, model cache |
| File System Access (`showDirectoryPicker`, `showOpenFilePicker`) | yes | partial/no folder picker | no | folder pick + re-link across reloads |
| Fallback `<input type=file webkitdirectory multiple>` | yes | yes | yes | Safari/Firefox file picking (no persistent handles; user re-picks after reload) |
| `SharedArrayBuffer` (needs COOP/COEP) | yes | yes | yes | threaded WASM (ffmpeg.wasm, whisper.cpp) |
| Web Locks / Wake Lock | yes | partial | yes | keep screen awake during export |

Consequences for the public launch:
- Recommend Chrome/Edge desktop. Show a capability check on first load; block Export (with reason)
  rather than failing mid-render.
- **HEVC / ProRes / 10-bit / some MOVs**: browser decode support is inconsistent (HEVC
  hardware-dependent). Firefox cannot decode HEVC at all. Fallback: ffmpeg.wasm decode to H.264/AAC
  proxy in OPFS (slow), or ask the user to re-export as H.264. Same idea for odd audio codecs.
- **Mobile is not supported**: iOS Safari tab memory limits and background suspension kill long
  encodes. Detect coarse pointer / small viewport and show "open on a desktop browser".

## 4. Architecture

Static app under `rhenium.accurova.com` (Cloudflare assets, same Worker) — no processing server.

```
┌──────────────────────────── Browser tab ─────────────────────────────┐
│ UI thread: studio shell (timeline, inspector, preview, jobs, auth)   │
│   │ postMessage / Comlink-style RPC                                 │
│   ├─ Render Worker (module)                                          │
│   │    demux (MP4Box.js) → VideoDecoder → frame scheduler            │
│   │    → compositor (OffscreenCanvas2D/WebGL2: grade, transforms,    │
│   │      transitions, captions/text, cards, b-roll, end card)        │
│   │    → VideoEncoder (avc1/hvc1) → mp4-muxer (streamed chunks)      │
│   │    audio: decoded PCM → mix/EQ/NR/loudness → AudioEncoder        │
│   ├─ Transcribe Worker (transformers.js / whisper.cpp WASM)          │
│   ├─ Analysis Worker (beats, loudness, audio audition, proxy)        │
│   └─ Fallback Worker (ffmpeg.wasm single/multi-thread)               │
│ Storage: OPFS (projects/, media-bound cache, renders/, models/)      │
│          IndexedDB (project index, settings, file handles, job log)  │
│ Service Worker: app shell cache, versioned; optional PWA install     │
└──────────────────────────────────────────────────────────────────────┘
        │ optional same-origin only: /auth/*, /cloud/projects (JSON)
        ▼
Cloudflare Worker (existing) + Hyperdrive/Postgres (small bundles only)
```

### 4.1 Project storage model

Keep the on-disk shape virtualised in OPFS so the same code paths and tests make sense:

```
OPFS /rhenium/projects/<name>/
  preset.json            edit + look + caption style
  src/<media>            media is *referenced* by FileSystemFileHandle in IndexedDB;
                         OPFS holds only generated files (proxy, words.json, work/, exports/)
  exports/<name>.mp4     written in chunks by the muxer sink
```

- Media files are **not copied** into OPFS (avoids doubling disk). IndexedDB stores handle +
  name + size; Chrome/Edge handles survive reloads, with a permission re-prompt. Safari/Firefox:
  re-pick after reload, resolved by name+size exactly like `find_media` in `studio.py`.
- Add `navigator.storage.persist()` request so the browser doesn't evict projects; show
  `navigator.storage.estimate()` usage in Setup.
- Backup/cross-device without cloud media: **Export project (.rheniumzip)** = preset + transcript +
  notes (+ optional media if the user ticks it). Keep JSON bundle format compatible with
  `/cloud/projects` so sync keeps working unchanged.
- VFS module gives the same primitives `studio.py` exposes (`readJson`, `writeAtomic`, media URL
  via `URL.createObjectURL` or OPFS `getFile`).

### 4.2 Code layout (no bundler needed)

Native ES modules + workers, served from `web/dist` (build.py extends to copy JS/WASM/vendor
assets). Proposed `studio/js/`:

```
core/       edl.js, grade.js, subs.js, captions.js, timing.js   ← pure functions, parity-tested
render/     canvas.js, cards.js, hud.js, transitions.js, mux.js, encoder.js
workers/    render.worker.js, transcribe.worker.js, analysis.worker.js, ffmpeg.worker.js
store/      vfs.js, handles.js, projects.js, jobs.js
ui/         existing shell split by tab; imports core/ instead of inline copies
vendors/    mp4box, mp4-muxer, transformers.js/ort, ffmpeg.wasm, whisper wasm (pinned, licensed)
```

- `core/` holds the maths currently duplicated between preview and Python; `render/` uses it for
  export frames; UI uses it for playback. One source of truth.
- Workers are classic module workers (`new Worker(url, {type:'module'})`), no framework.
- If module count hurts the single-file habit, build.py can inline the shell into `index.html` as
  today; workers and WASM stay separate files regardless.

### 4.3 Export pipeline (the hard part)

For each clip in the `Edl` (same plan JSON as today):
1. Demux with Mediabunny (`Input` + `BlobSource`/OPFS source; reads MP4/MOV/WebM/MKV etc. and
   wraps `VideoDecoder`); seek decoder to clip in-point; `VideoDecoder` outputs `VideoFrame`s.
   Frame scheduler requests the next `t = i / fps` frame (frame-accurate, no wall-clock drift).
2. Composite in an OffscreenCanvas/WebGL2:
   - crop/fit, zoom/focus interpolation per `longform.py` maths (already in preview JS);
   - rotation via canvas transform; grade (exposure/contrast/saturation/temperature/tint) via
     WebGL shader or Canvas2D matrix matching `grade_matrix`;
   - transitions: decode both neighbours and blend (`xfade` equivalents: dissolve, dip, wipes,
     slide, zoom, circle) — same list as `edl.TRANSITIONS`;
   - overlays per frame: captions (`subs.py` rules in `core/subs.js`), text animations, cards
     (Canvas port of `cards.py`), b-roll, end card, music beat markers where used.
3. `new VideoFrame(canvas, {timestamp})` → `VideoEncoder` (H.264 High, configured bitrate cap /
   quality, keyframe every 2 s or per clip start; H.265 where supported, else hide/disable option).
4. Mux video and encoded audio chunks with Mediabunny (`Output` + `Mp4OutputFormat` +
   `CanvasSource`/`AudioBufferSource`/stream target), streaming to an OPFS
   `FileSystemWritableFileStream` (backpressure-aware). **Nothing whole-file in RAM**;
   per-clip caching in OPFS reproduces
   `longform.py`'s cached-clip behaviour so text changes re-export fast.
5. Audio path: decode source audio → Float32 PCM; cut at sample-exact edit points with 12 ms fades;
   crossfade at transitions; optional RNNoise WASM + voice-clarity EQ per preset (presets
   off/light/medium/strong → map to filter settings); music bed ducking; BS.1770 loudness
   normalization to target; `AudioEncoder` AAC-LC (or Opus for WebM). Audio rendered in chunks
   matching the video timeline; muxer interleaves.
6. Thumbnails/stills: grab composited frames, JPEG encode via `canvas.convertToBlob` or
   `ImageEncoder`; storyboard sheet = small canvas grid, matching `make_reel.py --stills`.
7. Roughcut/draft/proxy = same pipeline with smaller dimensions/quality flags.

**Fallback**: ffmpeg.wasm (pinned `@ffmpeg/ffmpeg` core with libx264 + AAC) behind the same
`Exporter` interface, for containers/codecs WebCodecs can't handle and for odd filter cases.
It is slower and memory-bound (32-bit WASM heap; keep inputs chunked, work in OPFS), so it is a
compatibility path, not the default. Build with threads/SIMD when COOP/COEP is on; still works
single-threaded without them.

### 4.4 Transcription

- Worker + model cached in OPFS (IndexedDB Cache API fallback).
- First choice: **transformers.js / onnxruntime-web** Whisper (WebGPU EP, WASM fallback), models
  `tiny`/`base`/`small`/`medium` quantized; word-level timestamps via cross-attention or
  whisper.cpp DTW. Second choice: **whisper.cpp WASM** (threads, SIMD) if WebGPU timestamps/accuracy
  disappoint in the spike.
- Features to keep: model picker (default `small.en`), language, `--fillers` (keep um/uh), vocab
  prompt, progress with ETA, cancel. Output JSON must match `transcribe.py` schema exactly so
  `cuts.segments_from_words` and the editor transcript UI work unchanged.
- Audio prep: decode selected media to 16 kHz mono WAV/PCM in-worker (via WebCodecs + JS resample)
  instead of ffmpeg extraction.
- SRT import path unchanged. SRT export unchanged (JS port of `build_srt`/`chapter_lines`).
- Model hosting: Whisper quantized models exceed the 25 MB Workers-assets per-file limit, so host
  on an R2 bucket under `rhenium.accurova.com/models/...` (or Hugging Face with pinned revision).
  That is storage/egress only, no compute. Model license notices shipped with the page.

### 4.5 Analysis and small ports

- `beats.py` → JS FFT + onset envelope + tempo DP in Analysis Worker; return `{bpm, beats}` shaped
  like `beats.detect`. Parity test against Python output within tolerance.
- Audition (Sound → Listen): decode 10 s window, apply the same cleanup chain in JS, play via Web
  Audio, level-match; replaces `/api/audition`.
- Cards (`cards.py`) and subtitle layout (`subs.py`): Canvas ports; text measurement differs from
  Pillow — lock with golden-frame tests and a small visual tolerance.
- Reel presets: `Overlay` drawing helpers (`reel.py`/`kit.py`) → Canvas2D; `detect.py` and
  `ephemeris.py` are authoring-time only (coordinates in presets), not needed for render.
  `polaroid-reel`: 2D collage + photo ops in Canvas/ImageData; the `cv2` uses are resizing/warping
  and can be replaced with Canvas transforms/drawImage (verify against existing tests).

### 4.6 Identity, public users, sync

- Default: **anonymous local projects** (no sign-in, everything on-device). Fits "clients/team":
  they can edit immediately; accounts only add cross-device project sync.
- Optional sign-in reuses `web/worker/index.js` as written (`/auth/*`, `/cloud/projects`); finish
  the setup already listed in `pending.md`. Keep `MAX_BUNDLE` small and text-only: no media server.
- If shared media/vendor deliverables are later wanted, that needs cloud storage and is a
  separate decision (not this doc).
- Rate limits/abuse: none possible server-side because the server does no media work; the only
  server cost is model storage/download and auth.

### 4.7 Security, privacy, headers

- Footage never leaves the browser: drop `http://127.0.0.1:*` from CSP and pairing code in the
  hosted build; `connect-src 'self'` (+ model host if not same-origin) only.
- Update `web/build.py` CSP: add `'wasm-unsafe-eval'` to `script-src`, `worker-src 'self' blob:`,
  keep `frame-ancestors 'none'`; add `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` (plus CORP on assets/models) to enable
  SharedArrayBuffer threads. COEP affects any embedded cross-origin resource — we have none.
- Self-host vendor JS/WASM/model files from the same origin (pinned versions, licence files in
  `web/dist`), so no third-party scripts run on the page and CSP stays tight.
- File access is only through user-picked handles / `<input>`; no directory scanning.
- Keep the existing `studio.py` pairing mode for the local build; hosted page no longer calls it.

### 4.8 Offline / PWA

Service worker precaches the app shell, workers, fonts, WASM and model files (on demand), so the
tool works offline after first load. Version stamp (`API_VERSION`-like build id) in the shell and
in the service worker; prompt reload on update. Not strictly required for launch, but cheap and
valuable for clients with flaky connections.

### 4.9 Jobs and lifecycle

- Job queue in-page; a job is `{id, kind, title, progress, log[], cancel()}` mirroring the current
  Jobs tab. Workers are terminated on cancel.
- Warning banner on Export if `document.hidden` will pause timers (work still runs in a Worker while
  the tab stays open; closing the tab loses the job). Use Screen Wake Lock while rendering.
- Long exports checkpoint per clip in OPFS so a crash/tab close can resume cached clips.
- Show estimated size/time before starting (from bitrate × duration and a quick in-browser
  benchmark of encoder speed).

## 5. Performance expectations and hard limits

| Workload | Target on Chrome desktop (modern laptop, HW encode) | Notes |
|---|---|---|
| Preview / scrub | unchanged from now | already browser video |
| 20 s 1080×1920 interview export, clips cached | ≤ 30–60 s | vs ~5–10 s native ffmpeg |
| 20–30 s reel preset (frame-by-frame canvas) | comparable to native, CPU-bound | 1080×1920×30 fps ≈ 600–900 frames |
| 10–40 min presentation | feasible; 10–30 min, chunked | no full-file RAM; watch OPFS quota (ask for persist); HEVC sources may need proxy |
| 4K / 10-bit / HDR | best-effort only | decode support varies; default to 1080p/4K H.264 SDR presets |
| Transcription 10 min audio | `small` WebGPU: ~1–3 min (to benchmark in spike) | WASM fallback 3–10× slower; mobile not supported |
| Polaroid 50–100 photos | seconds | Canvas collage + encode |

Known hard limits to design around, not fight:
- 32-bit WASM memory cap (ffmpeg.wasm) ~2–4 GB → never load whole footage into WASM; chunk everything.
- Browser tab/background suspension; no background render service.
- Hardware encoder availability/quality varies by OS/GPU; allow software encode fallback (slower).
- Safari/Firefox need explicit capability gating; Firefox has no persistent file handles.

## 6. Delivery phases

Each phase ends with a go/no-go benchmark; no public switch until editor export parity is met.

**Phase 0 — capability spike (3–5 days)**
Tiny page: pick one MP4, decode with WebCodecs, composite two Canvas layers + caption, encode H.264,
mux with mp4-muxer to OPFS, verify with ffprobe. Whisper worker on 60 s audio (transformers.js
WebGPU + WASM). Measure speeds on Julian's machine + a typical client laptop. Output: numbers vs
targets above; picks final library versions.

**Phase 1 — foundation (1–2 weeks)**
Extract `core/` from `studio/index.html`; VFS + handles + project import/export; module shell loads
on hosted page without pairing; capability detection UI; build.py copies vendor assets + updated
headers/CSP; Playwright + node test scaffolding.

**Phase 2 — interview/presentation editor export (2–3 weeks)**
WebCodecs/Canvas export pipeline behind same plan JSON, transitions, captions, cards, audio
mix/loudness; proxies; stills/roughcut/draft/export; transcript worker; beats; audition. Parity
tests against `longform.py` golden frames/audio tolerances.

**Phase 3 — polaroid recap (1–2 weeks)**
Port collage/reel renderer to Canvas; photo picking via handles/input; music; progress + result
playback; tests against `polaroid-reel/tests` fixtures.

**Phase 4 — reel presets + reels UI (2–3 weeks)**
Port `reel.py`/`kit.py` HUD drawing to Canvas; build/only-scene; preset JSON editor; stills sheet;
parity sample presets.

**Phase 5 — polish, launch, sync (1–2 weeks)**
Service worker/offline, resume, wake lock, storage management, error/unsupported-browser UX,
finish sign-in/sync setup from `pending.md`, docs, deprecate hosted pairing calls (studio.py local
mode stays). Decide whether the Python engine remains the official reference for new features.

Total rough effort: **8–12 weeks** of focused work for one developer, with Phase 0 able to kill or
narrow the plan early.

## 7. Testing and parity

- Pure `core/` functions: node tests + shared vectors generated from Python (`edl.py`, `subs.py`,
  `grade_matrix`, `beats`), so Python stays the reference oracle.
- Golden-media tests: small generated fixtures rendered by both engines; compare frame PSNR/SSIM
  above threshold (codec differences) and audio RMS/loudness within tolerance; container timing
  exact.
- Browser integration: Playwright Chromium (required), Firefox/WebKit smoke with capability skips;
  OPFS/worker/mux paths exercised; run in CI on the repo's small fixtures (no real client footage).
- Keep `pytest` suite green; `test_preview_parity.py` becomes a test of `core/` imported by both
  preview and export.
- Manual acceptance per phase: export the sample projects (moon-jupiter reel, a short interview, a
  5-min presentation, a 40-photo recap) and compare with the Python outputs side by side.

## 8. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Whisper WebGPU accuracy/speed/word timings not good enough | transcripts/captions poor | Phase 0 benchmark; whisper.cpp WASM option; keep SRT import; model size picker |
| HEVC/ProRes/10-bit footage from cameras/phones | some users can't decode | ffmpeg.wasm proxy fallback; clear "make proxy" flow; document supported codecs |
| WebCodecs encode quality/config differences | output differs from native | parity thresholds, bitrate presets tuned per browser, option to fall back to ffmpeg.wasm |
| Memory/disk limits on long presentations | tab crash, quota exceeded | streaming to OPFS, per-clip cache/checkpoint, proxy default for >1080p/long, storage estimate + persist |
| Dual maintenance (Python studio + JS engine) | drift/bugs | JS `core/` becomes the only front-end logic; Python kept as oracle/tests; either freeze new Python-only features or require both (like today's parity rule) |
| Browser API churn / Safari-Firefox gaps | support burden | single supported tier (Chromium desktop) clearly stated; capability gate |
| Canvas text/layout differs from Pillow/libass | captions/cards look off | golden frames + font metrics tests, visual tolerance, preview==export same code |
| Vendor/WASM supply chain and bundle size | security, page weight | pinned self-hosted files with licences, lazy-load workers/WASM/models only on first use |
| Scope creep into cloud media storage | back to infra option A | explicitly out of scope; project archive + sync of JSON only |

## 9. Decisions / approvals needed before Phase 0

1. **Dependencies (new, third-party, bundled self-hosted):** Mediabunny (MPL-2.0, zero-dep,
   TypeScript; media read/write/convert), `@ffmpeg/ffmpeg` (+ core) fallback,
   transformers.js/onnxruntime-web or whisper.cpp WASM, optionally rnnoise-wasm; dev-only
   Playwright. No UI framework, no bundler (native ES modules).
2. **Model hosting:** R2 bucket (or Hugging Face pinned) for Whisper models — storage/egress only;
   confirm that's acceptable vs. keeping models small (`base`/`small` quantized).
3. **Browser support policy:** Chromium desktop required for full features; Safari/Firefox
   best-effort; mobile out of scope. OK?
4. **Cross-origin isolation headers** (COOP/COEP) on the site — needed for threaded WASM.
5. **Sync/sign-in setup** from `pending.md` (Google OAuth client, DB migrations) — needed only for
   optional cloud project sync, can land in Phase 5.
6. **Python engine status:** reference oracle + local fast path indefinitely, or eventually retire
   `studio.py`? Affects maintenance budget.
7. **Phase 0 budget:** approve the 3–5 day spike first, review its benchmark numbers, then commit to
   Phases 1–2.

## 10. Evaluation: OpenCut (opencut.app) as a possible base

Checked 2026-12-17. OpenCut is a strong existence proof that browser-only video editing works
(Browser WebCodecs/WASM, footage stays on device, MIT licensed). Recommendation: **do not fork it
as the Rhenium editor; borrow its stack lessons and the underlying media library instead.**

What it is today
- `opencut.app` runs the **classic** version, archived at `OpenCut-app/opencut-classic` (React/
  Next.js/Tailwind, Bun/Turbo, Rust+WASM GPU compositor, local DB/Redis in dev). No longer
  maintained. Its README says export/preview rendering is being refactored and contributors should
  avoid it.
- `OpenCut-app/OpenCut` (main, 100k+ stars) is a **ground-up rewrite** around a Rust core, plugin
  API, desktop/mobile/browser from one codebase. Not ready to take over yet, not accepting outside
  contributions while the architecture is designed.

Why it is not a drop-in for Rhenium
- It is a **generic CapCut-style timeline editor**. Rhenium's value is the preset-driven pipeline:
  transcript-based auto cuts (`cuts.py`), captions/chapter rules (`subs.py`), branded cards
  (`cards.py`), reel HUD presets (`reel.py`, `kit.py`), polaroid recap, beat snapping, and the
  project JSON/bundle model. None of that exists in OpenCut; porting it is the same JS rewrite
  described in §4 either way.
- Stack and repo conventions clash: React/Next/Tailwind/Bun/Turbo (and Rust on main) vs. this
  repo's no-framework/no-bundler/stdlib-first preference and Julian Unified UI. Adopting it adds a
  frontend framework + bundler + large upstream to track, which needs explicit approval and a long
  maintenance tail.
- Tracking a repo mid-rewrite (classic frozen, new architecture in flux) puts the hosted product on
  a moving dependency we don't control; merge/upstream friction is likely.

What to take from it
- **Mediabunny** (MPL-2.0, zero dependencies, pure TypeScript) is the modern replacement for
  the MP4Box.js + mp4-muxer pairing in §4.3: reads/writes MP4/MOV/WebM/
  MKV/HLS/WAV/MP3/FLAC and more, wraps WebCodecs for hardware decode/encode, streams I/O for
  low memory, and has a `Conversion` API that fits proxies/transcodes. It slots behind our
  `Input`/`Output` without changing the architecture. (Weak copyleft: only modifications to
  Mediabunny itself must be published; using it unmodified is fine for any project.)
- Patterns worth copying: canvas/WebGPU compositor in a worker, OPFS/IndexedDB project store,
  capability gating, and timeline UX cues.
- **Do not** depend on OpenCut itself in Phase 0–2. Re-assess its rewrite after our Phase 0 spike if
  a general-purpose editor UI ever looks worth embedding; by then our core/storage/render split
  makes that a UI-layer swap rather than a rewrite.

## 11. UX: dummy-proof by default, editor on demand

Without a familiar CapCut-style editor as the front door, Rhenium's own UI has to carry the user.
The rule: **nobody should need to know what an EDL, preset, proxy, lower third, LUFS or b-roll is.**
They choose what they're making, hand over footage, answer two or three plain questions, watch a
preview, and export. The existing timeline/transcript editor does not go away — it becomes the
opt-in "Advanced" layer for power users; the guided flow is the default surface for clients/team.

### 11.1 Two layers over the same project

| Layer | Who | What they see |
|---|---|---|
| **Guided flow** (default) | clients, first-timers, 90% of jobs | Home → Pick footage → a few plain questions → Review draft → Export, with live preview and a plain-language checklist |
| **Full editor** (opt-in) | Julian / power users | Today's editor: timeline, inspector, transcript, graphics, export settings — entered from "Edit details" on a project, never forced |

Both read/write the same project JSON; switching layers loses nothing. The guided flow is not a
separate toy renderer — it sets the same preset fields the editor does, with good defaults.

### 11.2 The guided flow (happy path, 3 decisions to done)

1. **Home — "What do you want to make?"** Three big cards with illustrations, each says in one line
   what it produces and what to bring:
   - **Photo recap** — "Photos in, a shareable clip with music out" (pick a folder).
   - **Interview or talk** — "Drop in a recording; we cut the pauses, add captions and chapters"
     (pick a video; presentation vs interview auto-suggested from orientation/length, user can
     override).
   - **Branded reel** — "Use one of your Rhenium styles" (preset gallery with preview thumbnails).
   Below: **Recent projects** (thumbnail, "last opened", resume button), plus a small
   "Recent/Trash" and sign-in status. No empty dashboard: first visit shows a 3-step strip
   ("Pick footage → Review the draft → Export") and an optional "Try a sample project" button with
   bundled sample media so users can learn with zero risk.
2. **Bring footage.** One large drop zone + "Choose files" / "Choose folder" buttons. Immediately
   after pick, show plain validation: "3 clips · 14 min · 1080p — looks good", or a clear fix card:
   "This file is HEVC. We'll convert it first so it plays smoothly (~2 min)." Unsupported browser
   is caught here, before any work. Permissions/re-pick is explained once, in one sentence.
3. **A few plain questions, all with sensible defaults.** Everything is pre-answered so "Next" is
   always safe:
   - **Where will it go?** Instagram Reel / TikTok / YouTube / LinkedIn / Screen in a room → sets
     aspect, resolution and safe zones, with a mini frame diagram (no "1080×1920" required).
   - **How long / what to keep?** Plain choices ("30–60 s", "Keep it under 2 min", "Full talk")
     and for interviews a simple "Tighter / Balanced / More natural" cut-strength choice.
   - **Extras as plain toggles** with live examples: "Remove filler words (um, uh)", "Clean up
     the sound" (with a Listen button comparing A/B), "Captions" (live styled sample),
     "Music" (pick a file or none), "My name/title on screen" (type it once).
   No settings wall: text fields only when relevant, advanced options collapsed under
   "Fine-tune (optional)" with tooltips in everyday words.
4. **Review draft.** The app runs the existing pipeline (transcribe → auto cut → captions →
   graphics) as one visible progress job with stages and honest time remaining. When it finishes,
   land on a **review screen**, not a timeline:
   - A big preview that plays the actual draft (same compositor as export).
   - A short checklist of what was done in plain words: "Cut 14 pauses · removed 38 filler words ·
     6 captions styled · 4 chapters added · end card ready" — each row links to a single
     affordance ("Tighter / Looser", "Change caption look", "Edit words").
   - Primary button **Export**, secondary **Tweak style**, link **Open full editor** for anything
     deeper.
   - From here every change is one click away, and "Back" never discards work.
5. **Export.** Preset outcome chosen in plain language (already selected from step 3), estimated
   file size and time shown before starting, then a progress view with stage names, speed, cancel
   and "keep this tab open" notice. On finish: plays the result in-page with **Save** (OPFS or
   download) and **Share/Download**; the project stays in Recent projects.

**Target: a first-time non-editor goes from landing to finished export in under 5 minutes with
zero help and without opening Advanced.**

### 11.3 Dummy-proof rules (apply to every screen)

- **Defaults always produce a good result.** No required field is empty; "Next"/"Export" works
  without opening a single setting.
- **No jargon on first-layer surfaces.** "Captions", "Cut", "Style", "Export", "Where will it
  go?" — not EDL, preset, render, transcode, proxy, asset, b-roll, lower third, LUFS. Technical
  values appear only in Advanced, with a plain explanation.
- **Explain in place, briefly.** One-line helper text under anything non-obvious; tooltips use a
  concrete example ("Tighter removes more pauses and repeated takes").
- **Every error is a fix card.** State what happened in one sentence, why it matters, and give the
  button that resolves it ("Make a lighter version", "Find missing files", "Use another browser —
  copy link"). No raw tracebacks, ffmpeg output or "undefined". Log detail lives under "Details"
  for support.
- **Confirm only destruction, never routine steps.** Undo is always available (Ctrl+Z + visible
  Undo); autosave indicator ("All changes saved") is always visible; closing mid-edit warns only
  if a job is running.
- **Validate early, not at export.** Check browser capability, codecs, disk space
  (`storage.estimate()`), and likely long renders before the user invests time. Warn before a
  very slow export and offer the smaller option with a one-line explanation.
- **Honest progress.** Stages in human words ("Listening to the audio… 40% · about 2 min left"),
  never fake-spinning bars; cancel works and resumes cleanly; closing the tab mid-export prompts,
  and reopening the site restores the project with unfinished jobs marked.
- **Resilient by design.** Missing media → guided "Find files" card (same name+size matching).
  Browser denies handles after reload → one explanation + re-pick button. Export crash → cached
  clips survive, "Try again" resumes from the unfinished step.
- **Accessible and consistent.** Keyboard reachable, visible focus, WCAG AA contrast, respects
  reduced motion, captions/transcript view for tutorial videos, single design language (Julian
  Unified UI tokens). Light/dark parity.
- **Never a dead end.** Every screen has one obvious primary action; empty states have one
  call-to-action and one sentence; disabled buttons say why on hover/focus.

### 11.4 Learnability

- First visit: a dismissible 3-panel "How it works" strip (not a blocking modal) and a
  **sample project** that runs the whole flow on bundled tiny media.
- Contextual one-time tips keyed by step, stored in localStorage; a persistent **? Help** drawer
  with short answers and a "reset tips" link.
- A "What's new" note on version updates only when behaviour changes.
- User-testing plan before launch: 4–5 non-editors on a fresh laptop, task = "turn this interview
  into a 45-second vertical clip with captions and export it". Success = completed without
  moderator help; log every hesitation/confusion and rename or remove that label. Also test
  recovery tasks: re-pick missing files, cancel mid-export, unsupported browser.
- Measure: completion rate, time-to-first-export, drop-off step, error-card encounter rate
  (local counters, opt-in only; no media or content ever reported).

### 11.5 UX work folded into the phases

- **Phase 0**: include a clickable wireframe of Home → Footage → Questions → Review → Export in
  the spike review (static HTML, no backend) to agree the flow before building.
- **Phase 1**: guided-flow shell, home, capability/fix cards, onboarding/sample, VFS-backed
  project list; keep Advanced reachable.
- **Phase 2**: interview/presentation guided path + review checklist + stage progress + export
  summary + recovery flows; add the "Open full editor" bridge onto the existing editor.
- **Phase 3**: photo-recap guided path (folder pick, photo grid reorder/remove, music, length).
- **Phase 4**: branded-reel guided path (style gallery, per-style plain description, "only scene
  N" hidden under Fine-tune).
- **Phase 5**: usability testing rounds, copy pass (no jargon), accessibility audit, help
  content, polish.

### 11.6 Decisions (confirmed 2026-12-17)

1. **Keep the timeline editor** as the opt-in **Advanced** layer; nothing is removed from it, and
   the guided flow always links "Open full editor".
2. **Guided flow is the default** landing experience at `rhenium.accurova.com` for everyone,
   signed in or not (Julian's own projects start there too). Sign-in only adds cloud bundle sync.
3. **Julian Unified UI stays** for the hosted page as well (dark default + light mode, existing
   tokens); no Accurova palette move. The open palette question in `pending.md` §3 is settled.

## 12. Phase 0 spike results (2026-12-17)

Prototype lives in [`spike/`](../spike/README.md), isolated from `studio/` and `web/` on branch
`feature/browser-only-spike`. It ran in real headless Microsoft Edge 158.0.4370.45 driven by
playwright-core 1.66.0.

Machine: AMD Ryzen 7 5800X (8C/16T), 47.9 GB RAM, NVIDIA GeForce RTX 3060 Ti, Windows,
Edge headless with `--enable-unsafe-webgpu --enable-gpu --use-angle=d3d11`.
Pinned in the spike: **Mediabunny 1.66.8**, **@huggingface/transformers 4.3.2** (which bundles
onnxruntime-web 1.31.0-dev.20260914), **playwright-core 1.66.0**.

### 12.1 Export: WebCodecs + Mediabunny + OPFS

Input: `sample-1080x1920.mp4`, 20.0 s, 30 fps, 1080×1920, H.264 High + AAC, 19.75 MB
(ffmpeg `testsrc2` + 440 Hz sine). Pipeline: `Input(BlobSource)` → `CanvasSink` decode →
OffscreenCanvas composite (decoded frame + translucent lower-third + caption/progress text) →
`CanvasSource` H.264 8 Mbps, 2 s keyframes → `AudioBufferSink`/`AudioBufferSource` AAC 128 kbps →
`Output(Mp4OutputFormat)` + `StreamTarget` writing directly to an OPFS
`FileSystemWritableFileStream` (chunked) → `finalize()`.

| Run | Total | Video loop | Audio | Finalize | Speed | Output |
|---|---|---|---|---|---|---|
| 1 | 3.12 s | 2.64 s | 102 ms | 77 ms | 226.9 fps, 6.41× realtime | 20.28 MB |
| 2 | 2.78 s | 2.55 s | 100 ms | 70 ms | 235.1 fps, 7.20× realtime | 20.28 MB |
| 3 (same run as whisper) | 4.36 s | 3.80 s | 122 ms | 129 ms | 157.8 fps, 4.59× realtime | 20.28 MB |

- **Target in §5 was ≤ 30–60 s for a 20 s 1080×1920 export; measured 2.8–4.4 s (4.6–7.2×
  realtime)**, comfortably above target even with software/unspecified H.264 encode.
- `ffprobe` on the output: MP4, duration 20.011 s, H.264 High yuv420p 1080×1920, 30/1 fps,
  600 frames, ~7.98 Mbps video; AAC LC 48 kHz mono, ~130 kbps, 20.011 s. Full decode check
  (`ffmpeg -f null -`) exit 0. Extracted frame at 5 s confirmed the cyan accent bar, lower-third
  and progress rule were composited (pixel check).
- Encoder config chosen by Mediabunny: `avc1.640028`, 1080×1920, 8 Mbps VBR, `latencyMode:
  quality`, `hardwareAcceleration: 'no-preference'`. In this headless Edge, `VideoEncoder
  .isConfigSupported` reported H.264 High/Main supported with `no-preference` and
  `prefer-software`, but **not** with `prefer-hardware`; HEVC encode and decode were unsupported.
  So 4.6–7.2× realtime here is a conservative (not hardware-accelerated) figure.
- SharedArrayBuffer / crossOriginIsolated were available with `COOP: same-origin` +
  `COEP: require-corp`; WebGPU adapter reported NVIDIA Ampere in the page and in the worker.
- **Verdict: WebCodecs + Canvas2D + Mediabunny is fast enough and the API fits the planned
  worker/render architecture.** The spike ran the render loop on the main thread (OffscreenCanvas
  + Canvas2D) and did not yet exercise multi-clip EDL, transitions, text metrics parity, audio
  cleanup/loudness, HEVC/ProRes inputs, 4K, or longform memory. Those are Phase 1–2 work.

### 12.2 Transcription: Whisper in a Worker

Fixture: `speech-60s.wav` (Windows SAPI voice reading benchmark sentences, 16 kHz mono PCM16,
58.2 s). Worker imports the self-hosted `transformers.min.js` bundle; audio passed as Float32Array;
`pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny.en', {device, dtype})` then
`return_timestamps: 'word'`, `chunk_length_s: 30`, `stride_length_s: 5`.
Model files cached in the browser profile between runs.

| Config | Model load (cached) | Transcribe 58.2 s | Speed | Chunks |
|---|---|---|---|---|
| WebGPU, fp16 | 1.3–1.7 s cold browser, 0.6 s warm | 13.2–14.1 s | 4.1–4.4× realtime | 136, all word-timed |
| WASM, fp16 | 0.5 s | 13.0–13.6 s | 4.3–4.5× realtime | 136, all word-timed |

- **Word timestamps work** with `return_timestamps: 'word'` (136 chunks with `[start, end]` pairs),
  which is what `cuts.py` / captions need.
- **WebGPU and WASM were within noise of each other on `tiny.en`** (~4.2–4.5× realtime, ~13–14 s
  per audio minute 58 s). That suggests the tiny model's token/decoder loop dominates rather than
  matmul; **`base.en` and `small.en` must be measured before choosing the default production
  runtime/model** (see follow-ups below).
- **Model download is the real bottleneck, not inference.** The first WebGPU cold run spent
  826.6 s (~14 min) mostly downloading the ~70 MB fp16 model over a slow link (~85 KB/s), while
  cached load is 0.6–1.7 s. `base.en` is ~139 MB fp16 / ~73 MB q8 and `small.en` is larger still.
  Hosting models ourselves (R2/CDN, §9.2) with progress, size warning, cancel/resume and browser
  cache is a **must**, not an optimization.
- **Accuracy:** `tiny.en` misheard "Accurova Rhenium" as "Acurovarinium"/"Acurovariniam" (and
  "browser" as "Browser" etc.), which is fine for a speed probe but not acceptable for brand-name
  captions. Default should be `base.en`/`small.en`; keep the model picker and SRT import.
- **Verdict: Whisper in a Worker is feasible with good speed and word timings.** The `wasm`
  result used `dtype: 'fp16'` with the cached model; `q8` on WASM was not completed in the spike
  (slow model download) and remains a quick follow-up once models are hosted locally/fast.

### 12.3 Findings and decisions

- **Go to Phase 1.** Both core risk areas (browser export speed, in-browser transcription with
  word timestamps) cleared their go/no-go targets on the first try.
- Pin **Mediabunny** for demux/decode/encode/mux/OPFS streaming; it behaved as documented
  (StreamTarget accepted the OPFS writable directly; no whole file in RAM).
- Pin **transformers.js** for the worker prototype; do a focused follow-up benchmark of
  `whisper-base.en`/`whisper-small.en` (WebGPU fp16 vs WASM q8) and compare with whisper.cpp-WASM
  before freezing the production transcriber. Self-host model files behind a CDN/R2 bucket.
- `COOP`/`COEP` and the CSP additions from §4.7 are confirmed necessary and sufficient for the
  worker/WASM paths exercised. `transformers.min.js` is self-contained (bundles onnxruntime-web);
  it fetched the ONNX WASM binary from jsDelivr by default in the spike — production must
  self-host that binary too (config `env.backends.onnx.wasm.wasmPaths`).
- Export spike ran on the main thread; Phase 1 should move it into a Worker as designed and
  re-measure (plus test OffscreenCanvas in worker).
- **Follow-ups before Phase 2 sign-off:** base/small Whisper speed+accuracy with hosted models;
  multi-clip EDL/transition parity; Safari/Firefox capability smoke; HEVC/ProRes proxy path;
  4K and 40-minute presentation memory/OPFS quota test; audio cleanup + loudness port.
- Spike artifacts: `spike/package.json`, `spike/serve.py`, `spike/index.html`, `spike/app.js`,
  `spike/whisper-worker.js`, `spike/bench.mjs`, `spike/make_fixtures.py`, `spike/make_speech.ps1`;
  generated results in `spike/out/bench-results.json` and `spike/out/bench-run.log` (gitignored).

## 13. Phase 1 built: browser app foundation (2026-12-17)

Branch `feature/browser-only-phase1` (stacked on `feature/browser-only-spike`).

### 13.1 What is in place

- **Shared core modules** (`studio/js/core/`): `edl.js`, `grade.js`, `subs.js` — pure ES modules
  extracted from `studio/index.html` / mirrored from `edl.py`, `longform.py`, `subs.py`,
  `captions.py`. Covered by Node unit tests and a Python parity test; the legacy single-file
  `studio/index.html` used by `studio.py --local` is untouched.
- **On-device store** (`studio/js/store/`):
  - `vfs.js` — OPFS `rhenium/projects/<name>/` with safe path/name validation, atomic-ish text
    writes, listing, delete, same project-name rules as `studio.py`.
  - `handles.js` — IndexedDB file-reference store (`project:<name>:media:<id>`) holding
    `FileSystemFileHandle`s (or `File` blobs on the plain picker fallback), with permission
    queries and cleanup on project delete.
  - `projects.js` — project creation with draft presets (`interview`, `presentation`,
    `photo-recap`, `reel`), `meta.json`/`preset.json`/`notes.md`, media status/relink by
    name+size, bundle export/import compatible with `studio.py`'s `{v:1, ...}` bundle plus a
    `rhenium-project` wrapper carrying title/options/media metadata.
  - `files.js` — File System Access pickers (`showOpenFilePicker` / `showDirectoryPicker`) with
    `<input type=file>` fallback, drop handling, and plain-language footage validation/fix cards
    (missing files, skipped types, >2 GB proxies, odd formats).
  - `capability.js` — required vs optional browser checks and plain summaries/fixes.
- **Browser-only hosted app** (`studio/app/`, published from `web/build.py` to `web/dist`):
  - Guided shell in Julian Unified UI (dark default + light toggle, stored theme): Home with
    the three cards (Photo recap, Interview or talk, Branded reel), dismissible 3-step onboarding,
    sample project, recent projects, import/export project file.
  - Guided flow: drag/drop or picker → validation → a few plain questions (name, destination/
    aspect, recording style, cut strength, captions/filler/sound toggles, optional lower third;
    sensible defaults) → project saved to OPFS with linked media.
  - Project page: saved-state checklist, media linked/missing status with **Find files** relink,
    footage preview, editable notes, export `.rhenium.json`, delete confirmation.
  - Advanced project view: editable `preset.json` + notes (the opt-in timeline editor slot for
    Phase 2; no fake controls).
  - Projects list, Browser check page (full capability list + fixes + copy link), Help page.
  - Blocked-browser fix card disables starting work; optional sign-in chip appears only when
    `/auth/me` says Google sign-in is configured.
- **Build/headers** (`web/build.py`): publishes `studio/app` as root, `studio/js` as `/js`,
  fonts + OFL texts, and pinned `web/vendor/` assets (Mediabunny 1.66.8 browser bundle + MPL
  licence); `_headers` now sets the browser-only CSP (`connect-src 'self'`,
  `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self' blob:`, no `127.0.0.1`),
  `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`,
  `Cross-Origin-Resource-Policy: same-origin`. The inline theme script moved to `theme-init.js`.
- **Tests**:
  - Node: `node --test studio/js/tests/core.test.mjs studio/js/tests/store.test.mjs` — 14 tests
    covering EDL arithmetic, grade/rotation, caption helpers, validation, capability classification,
    bundle round-trip and media matching.
  - Python: `tests/test_core_parity.py` (core JS vs Python engine), updated `tests/test_web.py`
    (build manifest, headers, no pairing/token code, legacy page version check) — 33 passed
    together with `tests/test_studio.py`.
  - Browser: `tests/browser/phase1.test.mjs` drives headless Edge via playwright-core against the
    built `web/dist` with production isolation headers — **33 assertions pass**: home/capability
    UI, theme toggle, sample project in OPFS, advanced notes save, export download, drag-drop
    photo-recap wizard, projects list + delete cleanup in IndexedDB, reload persistence, delete +
    import project file with missing-media fix state, no off-origin/local-studio requests, and the
    blocked-browser fix card. Skips cleanly when playwright-core/browser is absent.

### 13.2 Notes / transition

- The hosted build (`web/dist/index.html`) is now the browser-only guided shell; it no longer
  contains the pairing code or token path. `studio.py` and `studio/index.html` still work for
  local studio use (`python studio.py --local`); the hosted pairing workflow (`studio.bat` opening
  `rhenium.accurova.com` without `--local`) is retired by design and should move to local mode or
  wait until the browser editor replaces it in Phase 2. Nothing was deployed or merged.
- Phase 1 does not yet render, transcribe or edit; the project page says so plainly and the
  Advanced view exposes the preset JSON/notes as the seam for Phase 2.
- Remaining Phase 2+ items unchanged: Worker render/transcribe pipeline, ported timeline editor,
  audio cleanup/loudness, polaroid recap renderer, reel HUD renderer, model hosting, full UX
  polish/usability testing.

## 14. Phase 2 built: browser draft/export slice (2026-12-17)

Branch `feature/browser-only-phase2`, based on `main` after Phase 1 was merged (PRs #30/#31) and
deployed to `rhenium.accurova.com` (Worker version `3b3e8594-ae7d-415c-bc38-6465394d78aa`).

### 14.1 What is in place

- **Render plan** (`studio/js/render/plan.js`):
  - `segmentsFromWords` — port of `cuts.segments_from_words` (pauses, lead/tail, merge, optional
    filler removal with clean breaks; verified by Node tests).
  - `buildRenderPlan` — from preset + media metadata + transcript words: manual `preset.clips` or
    auto cuts from words (or full recording when there is no transcript), `edl.buildEdl`, remapped
    words, caption mode/style defaults for interview vs presentation (vertical/landscape aware),
    lower thirds, text overlays, intro, end card and total duration.
  - Transcript import: `parseSrt` (word timings distributed across each cue) and
    `parseWordsText` (`.srt` or `{words:[{w,start,end}]}` JSON).
- **Canvas overlays / transitions** (`studio/js/render/draw.js`):
  - Word-highlight captions (Chakra Petch, cyan spoken word, outline) and subtitle lines (IBM Plex
    Sans, dark box), text overlays with fade/slide/pop/typewriter state, lower thirds, intro title
    and end card; palette/fonts follow the studio look.
  - Transitions: dissolve, dip to black/white, wipe left/right, slide left/up, zoom, circle.
- **Browser export engine** (`studio/js/render/export.js`):
  - Mediabunny `Input(BlobSource)` + `CanvasSink` decode → OffscreenCanvas composite (clip frames
    + deferred overlap-frame transition blending + overlays) → `CanvasSource` H.264 (8 Mbps
    full / 3 Mbps draft, 2 s keyframes) + `AudioBufferSource` AAC 128 kbps → `StreamTarget`
    streamed to OPFS `exports/<name>.mp4` (no whole file in RAM).
  - Audio: source decode via `AudioBufferSink`, per-clip source slices placed on the edited
    timeline with linear crossfades at transitions, end-card silence, 1 s chunks encoded.
  - Modes: `draft` (540p half size with overlays), `export` (project resolution, full quality),
    `roughcut` (540p video only, no overlays). Progress events (prepare/audio/render/finalize,
    frame count), cancel via AbortController with partial-file cleanup; export records saved in
    `meta.json` (`kind`, `file`, bytes, duration, dimensions, frames, words, captions).
- **Project page UI** (`studio/app/app.js` + `app.css`):
  - Interview/presentation projects: **Make the video** panel with **Create draft**, **Export full
    quality**, **Rough cut**, live progress bar (frame/total/%), Cancel, error fix card.
  - Latest render plays in-page (`<video>` from OPFS blob) with **Download video** and summary
    line; checklist reflects rendered state.
  - **Transcript** panel: Import/Replace transcript (`.srt` or words `.json`), saved to OPFS
    `src/words.json`, reflected in preset as `transcript`; copy tells the user when a draft will use
    the full recording because no transcript is present.
  - Notes still editable; Advanced preset/notes view intact.

### 14.2 Tests

- Node: `studio/js/tests/render.test.mjs` (8 tests) added to core/store suite → **22 Node tests
  pass** (segments/fillers, plan variants, caption styles, manual clips/transitions, SRT/JSON
  import).
- Python: `tests/test_web.py`, `tests/test_core_parity.py`, `tests/test_studio.py` → **36 pass**.
- Browser (`tests/browser/phase2.test.mjs`, headless Edge + playwright-core, production-like
  headers) → **28 assertions pass**:
  - Sample interview project (4 s clip) → **Create draft**: 540×960 H.264/AAC, 7.0 s including
    3 s end card, ffprobe + full ffmpeg decode check, plays in page.
  - Import `.srt` transcript (6 words) → auto-cut draft shrinks to **4.4 s**, uses captions/words,
    valid output; frame extracted for pixel sanity.
  - **Export full quality**: 1080×1920 H.264/AAC in `exports/sample-interview.mp4`, ffmpeg
    decode check passes; `meta.json` lists draft + export.
  - Manual two-clip project with a 0.5 s fade: 3.5 s output, 105 frames, valid H.264/AAC.
  - No off-origin/studio requests, no page or console errors.
- Observed speed on the test machine: 4 s→7 s draft rendered in ~0.9 s, auto-cut draft in ~0.5 s,
  full 1080×1920 export similarly fast (hardware/unspecified H.264 encoder).

### 14.3 Still open for Phase 2+ (not built yet)

- **Browser transcription worker** (transformers.js / Whisper): worker code and model hosting are
  pending; production currently relies on transcript import (`.srt` / words JSON) or the local
  studio's transcript. Model hosting decision (R2/CDN) and transformers/ONNX WASM vendoring still
  to do. This is the largest remaining Phase 2 gap.
- **Moved to Worker**: export currently runs on the main thread (uses OffscreenCanvas/Canvas2D);
  moving it into a module Worker with the same interface is planned and should preserve timings.
- **Timeline editor** (port of preview timeline/transcript/inspector UI) and full Guided review
  checklist/tweaks (style changes, caption look) not yet ported; Advanced view is still preset JSON.
- **Audio extras**: music bed, beat detection/snapping (`beats.py`), noise reduction/voice
  clarity, BS.1770 loudness normalisation (currently audio is cut/faded/encoded, source level kept).
- **Media extras**: proxies for HEVC/ProRes/huge files, b-roll cutaways, chapters/cards beyond
  intro/lower-thirds/text/end card, stills/storyboard export, cover/image export.
- **Other media types**: photo-recap and branded-reel renderers (Phase 3/4), plus usability
  testing, accessibility audit and copy pass (Phase 5).
- Cloud project sync (`/auth`, `/cloud`) not yet wired into the new shell; sign-in remains hidden
  unless configured.
