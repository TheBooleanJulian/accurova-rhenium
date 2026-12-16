# Collage layouts and per-cell controls

Date: 2026-12-15
Status: proposed (direction agreed; nothing built yet)
Idea source: ReelGrid (iOS multi-video collage app) listing, reviewed 2026-12-15

## Why

ReelGrid's one transferable idea is several clips playing at once in one frame, each cell its own
clip with its own trim, sound and look. Rhenium's longform engine already composites overlays over
a single primary recording (b-roll, slides + speaker inset in `longform.py`) and has per-clip
framing/colour, frame-exact cuts and a single ffmpeg export pass. What it cannot do is let two
full-size sources share the frame as equal members. For Accurova clients that covers two-camera
interview splits, before/after and comparison reels, reaction formats, multi-cam event highlights
and photo + video contact sheets.

The second transferable idea is per-cell sound: a gain and a mute per clip. That is small and
useful far beyond collages (any edit with more than one source).

Everything else in the ReelGrid listing is already in Rhenium or does not apply to it; see the
last two sections.

## Picks and order

| # | Feature | Size | Depends on |
|---|---|---|---|
| A | Per-clip audio gain + mute in interviews/presentations | S | - |
| B | Collage project format: layouts, video + photo cells, gaps / border / background | L | A for cell sound |
| C | Per-cell speed (collage); per-clip speed in the longform editor | S in collage, L in longform | B for cells |
| D | Split-ratio layouts, shuffle, drag dividers | M | B |
| E | 4:3 and 3:2 output sizes | XS | - |

Rough sizes: S = about a session, M = a day or two, L = several sessions with tests.

---

## A. Per-clip audio gain + mute (interview / presentation)

Smallest useful piece; ship first and independently of B.

**Preset / EDL.** Clips in `preset.json` (and the passthrough dicts in `edl.py`) gain two optional
keys:

- `"gain": 0` - dB, clamped to -24..+12
- `"mute": false`

`edl.py` already passes unknown keys through, so the EDL maths does not change.

**Audio (`longform.py`, `edited_audio`).** In the per-clip loop, scale `buf` right after it is
filled from the recording and before the 12 ms fades and equal-power crossfade mixing:

- gain: `buf *= 10 ** (gain_db / 20)`
- mute: write zeros (or skip the read)

Clean-up still runs once on the whole recording before it is cut (cached `voice_*.wav`); gain is
applied at the slice stage, so that cache is untouched. The final `loudnorm` still normalises the
project to its LUFS target: gain is mix balance, not absolute loudness. Say so in the field help.

**Plan JSON.** `Longform.plan()` already emits every clip key except `ka`, `kb`, `ov`, `sf`, so
`gain` and `mute` reach the studio unchanged.

**Studio (`studio/index.html`).** In the clip inspector, next to the existing per-clip framing and
grade fields, add **Volume** (dB, step 0.5 or 1, range -24..+12) and a **Mute** toggle.
Live preview: per-clip `video.volume = clamp(10 ** (db / 20), 0, 1)` and `video.muted = true` when
muted. Changes go through the existing `mutate` path, so undo/autosave work as for other clip keys.

**Tests.**

- `tests/test_audio.py` (or a new `tests/test_gain.py`): synthetic 48 kHz wav, two clips, one at
  -6 dB and one muted; measured RMS against an unscaled mix; crossfade edges unchanged.
- `tests/test_edl.py`: `gain` / `mute` pass through untouched.
- `tests/test_studio.py`: setting gain and mute writes them into `preset.json`.

**Risks.** None architectural. A muted clip still plays its video (silent), which is the
"mute the noisy ones" behaviour.

---

## B. Collage format (video and photo cells in one layout)

### What it is

A new project `"format": "collage"`. One fixed layout for the whole clip; each cell plays its own
source (video or still), trimmed, framed, graded, with its own gain and mute. No transcript, no
automatic cut, no transitions between cells. The timeline has one segment - the collage duration -
and the usual music, text and export layers sit on top.

### Preset shape

```json
{
  "format": "collage",
  "name": "summit-split",
  "output": { "aspect": "9:16", "fps": 30 },
  "duration": 12.0,
  "layout": { "name": "2-up-70-30", "gap": 8, "border": 0, "bg": "#05060d" },
  "cells": [
    { "video": "raw/a.mp4", "in": 3.0, "out": 15.0, "zoom": 1.1, "focus": [0.5, 0.4], "rotate": 0,
      "grade": {}, "gain": 0, "mute": false, "speed": 1.0 },
    { "image": "src/event.jpg", "zoom": 1.0, "focus": [0.5, 0.5], "rotate": 0, "grade": {}, "mute": true }
  ],
  "music": { "file": "track.mp3", "start": 0, "db": -24 },
  "export": { "file": "summit-split", "quality": "high", "codec": "h264" }
}
```

- **Layouts are data, not code.** The built-in catalogue lives in `style/signature.json` under
  `collage.layouts` (CLAUDE.md: the look lives in the signature file). A layout is a list of
  cells in frame fractions, aspect-independent:
  `[{"x": 0, "y": 0, "w": 0.7, "h": 1}, {"x": 0.7, "y": 0, "w": 0.3, "h": 1}]`.
  v1 catalogue: `2-up-50-50` (vertical and horizontal variants), `2-up-70-30` (both), `2x2`,
  `3x3`, `filmstrip-3` (1x3 and 3x1). Same layout file used in every aspect.
- **Gap, border and background** are `collage` defaults in `signature.json` (`gap` px, `border`
  px, `bg`, optional `border_color`), overridable per project in the preset's `layout` object.
  `bg` defaults to the house `#05060d`.
- **Cells match layout cells by index.** Fewer cells than layout cells leaves the rest as
  background; more cells is an error. A cell has `video` or `image` (not both), plus the same
  optional look keys as longform clips (`zoom`, `focus`, `rotate`, `grade`) and the audio keys
  from A (`gain`, `mute`).
- **Duration.** Explicit `duration` seconds, frame-snapped; or omitted -> longest video cell
  `(out - in) / speed`. A project with any image cell must give `duration`. `in`/`out` default to
  the whole source; clamp to the probed source duration.
- **A cell shorter than the timeline holds its last frame** (v1; no loop, no error). Photos hold
  naturally for the whole duration.
- **Audio:** a video cell includes its own source audio when the file has sound; `mute: true`
  silences it; stills are silent. Default include-if-present means ReelGrid's "mute the noisy
  ones" needs no setup.

### Renderer: `collage.py` (new module)

`collage.py` is its own entry point with the same CLI flags as `longform.py` (`--plan`, `--stills`,
`--roughcut`, `--build`, `--build --draft`, and a `--proxy` that makes 540p copies of cell videos
for the studio player). `make_reel.py` routes `format == "collage"` to it with the same 5-line
block it uses for longform (lines 127-132). `new_reel.py` gets a `collage` template via
`presets/collage.json`.

Why a separate module rather than a third `FORMATS` value in `longform.py`: `Longform` is built
around one primary `video`, a transcript and an EDL of source-time clips. A collage has N equal
sources and no transcript. `collage.py` imports the pure helpers that already exist in
`longform.py` (`probe`, `even`, `grade_filter`, `denoise_filter`, `rotate_zoom`, `SIZES`, `SR`,
`QUALITY`, `graph_flag`, `cards`) and the text-overlay part of the finish pass is extracted from
`Longform` methods into module-level helpers shared by both, with no behaviour change (the
existing `tests/test_longform.py` is the guard).

**Render stages** (same proven pattern as longform: per-piece renders in parallel, cached, then
one finish pass):

1. **Cell renders** - one H.264 intermediate per cell at its pixel rectangle `cell_w x cell_h`,
   cached in `~/.accurova-rhenium/cache/<project>/cells/<hash>.mp4` with a key over source
   path + mtime, `in`/`out`, `speed`, look, cell size, fps, crf/preset (same pattern as
   `_clip_job`). Worker pool and pruning mirror `render_clips`.
   - video source: `-ss in -t out-in -i <file>`; image source: `-loop 1 -framerate f -t <dur> -i <file>`.
   - chain: speed (`setpts=PTS/speed`) -> denoise -> rotate -> grade -> cover-fit at `zoom`/`focus`
     to `cell_w x cell_h` - the existing `_frame_chain` maths, unchanged.
   - hold the last frame to the timeline length with `tpad=stop_mode=clone:stop_duration=...`.
2. **Composite + finish pass** - one ffmpeg run:
   - base: `color=c=<bg>:s=WxH:r=f:d=<dur>`;
   - overlay each rendered cell at its pixel `(x, y)`; a `border > 0` pads the cell stream with
     `pad=iw+2b:ih+2b:b:b:color=<border_color>` and shifts it by `-b`;
   - `resolve_layout(cells, W, H, gap, border)` (new, shared) turns fractional rects into even
     pixel boxes: shrink internal edges by `gap/2`, round to even pixels, assign the leftover
     pixels to the last column/row so cells cover the frame exactly with no background seam.
     The same resolution is mirrored in the studio preview (see below);
   - on top: existing text titles/labels (PNG card layers or libass, shared with longform),
     optional end card, music (`_music`), `loudnorm`, `encode_args`, `-progress`, no `.srt` /
     `.chapters.txt` sidecars for collage;
   - audio (in the same pass; no numpy slicing needed because there are no cuts): per audible
     cell `[i:a]atrim=start=in:end=out,asetpts=PTS-STARTPTS,[atempo=speed,]volume=<gain>dB,`
     `afade=t=in:d=0.012,afade=t=out:st=<dur-0.012>:d=0.012,apad,atrim=0:<dur>` then
     `amix=inputs=N:duration=longest:normalize=0`. `normalize=0` is required or ffmpeg divides
     the mix by N. No audible cells -> `anullsrc`; music and loudness still run.
   - loudness target: add `collage` to `style/signature.json -> longform.loudness` (suggest -14
     for social, like interview).
3. **Stills** (`--stills`): half-size frames at a few points across the timeline composited with
   Pillow from the same cell renders and `resolve_layout` rects, for the WORKFLOW approval sheet.

**WORKFLOW.md gates stay as they are:** roughcut (half size, cells + sound) -> approve; stills
sheet -> approve; `--build --draft` (half size, everything) -> check timing; full `--build` ->
check frames from the finished file -> log in `projects/<name>/notes.md`.

### Studio

**`studio.py`** - `kind_of(cfg)` returns `collage`; every place that treats "not reel" as
"interview/presentation" must accept it (it becomes a longform-like project):
`kind_of`, the `/api/state` and `/api/project` plan calls, the `/api/run` flag table, and the sync
guards (upload/download currently check `kind_of(cfg) == 'reel'`, so collage syncs like
interviews once its media paths are known). `media_refs` and the `/media` allowlist gain every
`cells[i].video` and `cells[i].image` path, so missing-file checks, `/api/relink`, bundles and
cloud sync include cell files. `transcript_path` is not used for collage.

**`studio/index.html`** - new **Collage** tab beside Polaroid / Interview / Presentation / Reel /
Projects:

- new project: pick a layout from thumbnails drawn from the same fractional rects, aspect
  (9:16, 16:9, 1:1, 4:5, 4:3, 3:2), duration, gap/border/bg;
- cell list: per cell choose Video or Image (existing picker), `in`/`out` (video), Zoom / Focus /
  Rotate, grade, Volume / Mute, Speed;
- preview: a stage at the export aspect with one `<video>`/`<img>` per cell, absolutely
  positioned from the shared layout resolver, `overflow: hidden`, CSS transform for cover-fit at
  zoom/focus/rotate and the existing SVG `feColorMatrix` grade path; play/pause, and
  `playbackRate` / `volume` / `muted` per cell from the preset;
- export buttons reuse the existing job runner (`/api/run`: roughcut, stills, draft, build).

**Preview parity.** `resolve_layout` is mirrored in JS and added to `tests/test_preview_parity.py`
(fractional rects, gap, border, pixel rounding, every aspect); grade parity already exists.

### Tests (`tests/test_collage.py`)

- `resolve_layout`: even pixel rects, inside the frame, no overlap, exact gaps, full coverage for
  every layout in 9:16, 16:9, 1:1, 4:5, 4:3, 3:2.
- plan JSON shape and duration resolution.
- synthetic render with solid-colour lavfi sources (red, green, blue): build a 2x2, pull frames
  with ffmpeg and sample pixels in each quadrant (each cell shows its own source), in the gap
  (`bg` colour) and on a border; decode the audio and measure RMS for gain/mute.
- cache reuse: a second render reuses the cell files; a changed cell re-renders only that cell.
- `tests/test_studio.py` / `tests/test_sync.py`: collage kind, plan, media allowlist and bundle
  including cell files.

### Open decisions (confirm before building B)

1. Layout catalogue in `style/signature.json -> collage.layouts` (recommended, matches CLAUDE.md)
   vs a new `layouts/` folder.
2. Cell audio on-by-default for video cells with sound (recommended) vs silent unless enabled.
3. Shorter cell holds its last frame (recommended) vs loops vs errors.
4. Collage cloud sync: include in the interview/presentation sync (recommended) vs device-local
   in v1.
5. Separate `collage.py` + small shared helper extraction (recommended) vs folding `collage` into
   `longform.py`.

---

## C. Speed

### Collage cells (part of B, small)

Cell key `"speed": 1.0`, range 0.5-2.0. Video: `setpts=PTS/speed` in the cell chain, cell duration
`(out - in) / speed`, audio `atempo=speed` (single filter covers 0.5-2). Stills ignore speed.
Cache key includes speed. Studio: Speed field per cell; preview `video.playbackRate = speed`.

### Longform editor per-clip speed (separate, later)

Not just a filter: `Edl` maps source frames 1:1 to output frames today.

- `edl.py`: clip output length `ceil((kb - ka) / speed)` frames; `src_time`, `to_edit`,
  `to_edit_forward`, `ranges` and the transition overlap clamps use output frames with an affine
  local time <-> source time map. `remap_words` follows automatically (it uses `to_edit`).
- `longform.py`: `setpts=(PTS-STARTPTS)/speed` in the clip chain before rotate/grade; cache key
  includes speed.
- `edited_audio`: a sped clip needs time-stretched audio. Pre-render a per-clip speed-adjusted
  slice with ffmpeg (`atrim` + `atempo` to 48 kHz stereo wav, cached by source signature + in/out
  + speed) and read that instead of the `r.setpos` slice when `speed != 1`; fades and crossfades
  unchanged.
- `studio/index.html`: mirror the length/time maths and `playbackRate`; extend
  `tests/test_preview_parity.py` and `tests/test_edl.py` for speed != 1; add a synthetic
  duration/audio test.
- Start only when a real project asks for it: it touches the frame-exact invariants the rest of
  longform leans on.

---

## D. Split-ratio layouts, shuffle, drag dividers

After v1 collage is in real use.

- **Parametric layout tree** alongside fixed rect lists:
  `{"split": "v", "at": 0.7, "a": <layout>, "b": <layout>}` or `{"cell": n}`. Resolves to the same
  fractional rects, so renderer and preview do not change; `2-up-50-50`, `2-up-70-30`, `2x2`
  and `3x3` are all trees. Shared resolver in Python + JS (parity test). Fixed lists stay
  supported.
- **Drag dividers:** in the Collage preview, drag a split line to change `at` (clamp 0.1-0.9,
  snap 5 % unless Alt) - ReelGrid's "cells give and take". Committed as a normal preset edit
  (undo/autosave).
- **Shuffle:** "Shuffle clips" permutes the cell objects (each source keeps its trim and look);
  "Shuffle layout" picks a random split-ratio variant of the same family. The seed is stored in
  the preset so the render is reproducible and preview and render resolve the same layout.
- Out of scope: arbitrary freeform rectangles pulled from any edge (ReelGrid's touch gesture).
  The split tree plus per-cell zoom/focus covers the useful cases without a second layout model.

---

## E. 4:3 and 3:2 output sizes

- `longform.py SIZES` gains `'4:3': (1440, 1080)` and `'3:2': (1620, 1080)`; `collage.py` imports
  the same table.
- Update the studio aspect lists (Export + Collage tab) and the `_doc` notes in the presets.

---

## Already in Rhenium (do not rebuild)

Trim in place (timeline + cut to card), video and photos in one edit, captions, titles, labels
anywhere (text overlays, lower thirds, cards), music bed with start offset, fade in/out and
ducking, colour grade (exposure, contrast, saturation, temperature, tint, video denoise), per-clip
zoom / focus / rotate, 9:16 / 16:9 / 1:1 / 4:5 export, stills storyboard sheets, on-device
rendering.

## Not applicable

Subscriptions, watermarks, Pro gating, 60 s clip caps, HDR / 4K capture. iPhone-first UX.
