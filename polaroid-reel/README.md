# Polaroid Reel

Five templates: **template 1** (`polaroid_reel.py`, below) floats prints over a title frame;
**template 2** (`polaroid_pile.py`, see [Template 2](#template-2-pile--instant-camera-polaroid_pilepy))
piles them on a desk and ends on an instant camera printing the end card;
**template 3** (`montage_reel.py`, see [Template 3](#template-3-montage-montage_reelpy)) is a clean corporate
slideshow that fades to white on the event logo ("simple" mode); **template 4** (`cinematic_reel.py`, see
[Template 4](#template-4-cinematic-cinematic_reelpy)) is its cinematic version: 3D camera moves, a title behind the
people, depth transitions and cuts on the beat; **template 5** (`highlight_reel.py`, see
[Template 5](#template-5-video-highlights-highlight_reelpy--m1)) takes a folder of event **videos**
instead of photos (M1: shot segmentation + stills sheet; scoring and rendering follow).

Template 1 turns a folder of event photos into a highlight video: photos float in as polaroid prints over the
event background, rest with a gentle bob, then float back out. Photos play in the order they were
taken (EXIF capture time), so the video follows the day.

## Setup (once per laptop)

**Windows: double-click `setup.bat`.** It installs Python 3.12 with winget if no Python 3.10+ is
found, then installs the packages (plus `pillow-heif` for iPhone HEIC photos) into a private
environment at `%USERPROFILE%\.polaroid-reel\venv`. That folder is on the laptop, not in the synced
Drive folder, and not under AppData, because Microsoft Store Python silently redirects AppData writes
into its own sandbox folder. ffmpeg comes bundled with `imageio-ffmpeg`, so nothing else is needed. It's safe to run
again (e.g. after a failed download). `make_reel.bat` / `make_reel_2.bat` use that environment
automatically, and fall back to plain `python` if it doesn't exist.

If the laptop has no winget, setup opens python.org instead. Install Python, tick "Add python.exe to
PATH", then run `setup.bat` again.

Manual / other OS:

```bash
pip install -r requirements.txt
```

ffmpeg is used for encoding. If it isn't on your PATH, `imageio-ffmpeg` (in requirements) provides it.
For iPhone HEIC photos also run `pip install pillow-heif`.

`background.png` next to the script is the default background — swap it for another event's
title frame (any size; it's cover-fitted). A looping video works too: `-b loop.mp4`.

## Use

```bash
# basic: every photo, ~1.2 s apart
python polaroid_reel.py "D:/Event/selects" -o recap.mp4

# fit to a set length with music (photos are picked evenly across the day if too many)
python polaroid_reel.py "D:/Event/selects" -o recap.mp4 -d 90 -m track.mp3

# quick half-res draft to check pacing
python polaroid_reel.py "D:/Event/selects" -o draft.mp4 -d 90 --preview

# live offload: re-renders automatically 20 s after new photos stop arriving
python polaroid_reel.py "D:/Event/selects" -o recap.mp4 -d 90 -m track.mp3 --watch
```

On Windows you can also drag a photo folder onto `make_reel.bat`.

## Options

| Option | Default | What it does |
|---|---|---|
| `-d, --duration` | auto | Target length in seconds; spacing and hold adapt to the photo count |
| `-m, --music` | — | Audio track, looped or trimmed to fit, faded in and out |
| `-b, --background` | `background.png` | Background image or looping video |
| `--limit N` | all | Use at most N photos, picked evenly through the day |
| `--order` | `time` | `time` (EXIF), `name`, or `random` |
| `--interval` | 1.2 | Seconds between card entrances (when no `-d`) |
| `--hold` | 3.0 | Seconds each card rests on screen |
| `--intro` / `--outro` | 2.0 / 1.5 | Background-only time at start / end |
| `--card-scale` | 1.0 | Bigger or smaller polaroids |
| `--grain` | 6 | Animated film grain strength, 0 = off |
| `--no-zoom` | — | Turn off the slow background push-in |
| `--seed` | 7 | Change for a different card layout and tilt |
| `--size` / `--fps` | 1920x1080 / 30 | Output size (e.g. 3840x2160) and frame rate |
| `--preview` | — | 960×540, 24 fps, fast encode |
| `--best` | — | Slower encode, best quality |
| `--watch`, `--settle` | —, 20 | Keep watching the folder; seconds of quiet before re-rendering |

## Notes for live events

- Point it at a **selects** folder rather than the raw card dump, so only keepers make the cut.
- If two cameras' clocks differ, sync them beforehand, or use `--order name`.
- Files still copying are skipped and picked up on the next render; the previous video stays
  playable until the new one finishes (it renders to a temp file and swaps it in).
- Card spots are the `SLOTS` list near the top of the script (x, y as fractions of the frame) —
  edit them to keep cards clear of a different title layout.

## Template 2: pile + instant camera (`polaroid_pile.py`)

Modelled on the GLS26 "Polaroid_Long" bumper. Captioned polaroids slide in from the edges and pile
up on a desk, with motion blur. When a pile is full (9 cards by default) the view pans down to a
fresh patch of desk and the next pile starts. After the last pile the pan lands on an instant
camera, a flash cuts to a close-up, and the camera ejects a print that develops into the end card.

```bash
python polaroid_pile.py "D:/Event/selects" -o recap.mp4                  # natural pace
python polaroid_pile.py "D:/Event/selects" -o recap.mp4 -d 60 -m track.mp3
python polaroid_pile.py "D:/Event/selects" -o draft.mp4 --preview
```

Or drag a photo folder onto `make_reel_2.bat`.

**Captions** (optional): a `captions.txt` in the photo folder, one per line. Photos without a line
get a blank margin.

```
Accurova_850_7896.jpg = Wichita, KS
Accurova_850_7897 = Cambodia
```

| Option | Default | What it does |
|---|---|---|
| `-d, --duration` | auto | Target length; card spacing and pile rest time adapt, extra photos are dropped evenly |
| `-m, --music` | — | Audio track, looped or trimmed to fit, faded in and out |
| `-e, --end-card` | `template2/end_card.png` | Image the final print develops into. Square works best; wide images are letterboxed |
| `--desk` | `template2/desk.jpg` | Desk background. It is mirror-tiled downwards, so avoid text in it |
| `--captions` | `<photos>/captions.txt` | Captions file elsewhere |
| `--per-page` | 9 | Cards per pile |
| `--interval` | 0.45 | Seconds between cards (when no `-d`) |
| `--grade` | 1.0 | Warm, slightly faded photo look; 0 = untouched |
| `--limit`, `--order`, `--card-scale`, `--grain`, `--seed`, `--size`, `--fps`, `--preview`, `--best` | | Same as template 1. `--size 1080x1920` works for vertical |

**Not in the public GitHub repo:** `background.png` and the `template2/` artwork (everything except
`DancingScript.ttf`) carry client branding, so they live outside the clone. Point the tools at them
with the `RHENIUM_ASSETS` environment variable — a Drive-synced assets folder works well, as long
as no `.git` lives inside it:

```powershell
# PowerShell (persist with setx, or set per session)
$env:RHENIUM_ASSETS = "D:\My Drive\AccurovaAssets\rhenium"
```

Expected layout mirrors the repo paths: `$RHENIUM_ASSETS\background.png`,
`$RHENIUM_ASSETS\template2\polaroid.png`, `camera.png`, `desk.jpg`, `end_card.png`. Resolution
order per file: `$RHENIUM_ASSETS` first, then the in-repo spot (so an old in-repo copy still works).
Explicit `-b` / `-e` / `--desk` flags always win. The Studio honours the same variable. Why:
clones inside synced folders corrupt — Drive drops `desktop.ini` into `.git\refs` and git fetch
fails with "bad object refs/...". Keep clones in a plain folder (e.g. `C:\dev`) and sync only the
assets. See `docs/dev-setup.md` in the repo root for the full clone-migration checklist.

Assets in `template2/` came from the GLS26 project files (`GLS26_GLS Bumper - Polaroid_Long`):
the desk (base colour, shading and paper texture, without the handwritten quotes), the polaroid
frame, the camera and the GLS end card. The caption font is Dancing Script (SIL Open Font License).

## Template 3: montage (`montage_reel.py`)

Post-event highlight montage for corporate clients. Each photo drifts with a slow push, pull or pan (never the
same move twice in a row), photos crossfade, the event name sits over the opening shot, and the last photo fades
to white into an end card with the event logo (or the event name in text if there is no logo), a second line and
an optional credit. Built for landscape 3:2 camera photos in a 16:9 video (a light crop that keeps the upper part,
where heads are). Portrait photos, or landscape photos in a vertical video, are shown whole over a blurred copy of
themselves instead of being cropped hard.

```bash
python montage_reel.py "D:/Event/selects" -o recap.mp4 -t "Event Name 2026" -s "5 December 2026 | Singapore" \
    -l "D:/Event/logo.png" -d 60 -m track.mp3
python montage_reel.py "D:/Event/selects" -o draft.mp4 -t "Event Name 2026" --preview
```

Or drag a photo folder onto `make_reel_3.bat` (edit its `OPTIONS` line per event), or use the **Montage** tab of the
Studio's Polaroid recap page.

| Option | Default | What it does |
|---|---|---|
| `-t, --title` | none | Event name: over the first photo, and on the end card (as text if no logo, under the logo if there is one) |
| `-s, --subtitle` | none | Second line, e.g. date and city |
| `-l, --logo` | none | End-card logo. PNG with transparency is best; empty margins are trimmed |
| `--credit` | none | Small line at the bottom of the end card, e.g. `Photography by Accurova` |
| `--no-intro-title` | | No title over the first photo |
| `--ink` | `#0b1030` | End-card text colour on white |
| `-d, --duration` | auto | Target length; per-photo time adapts (1.4 to 5 s), extra photos are dropped evenly |
| `--hold` | 2.6 | Seconds per photo, crossfades included (when no `-d`) |
| `--xfade` | 0.6 | Crossfade seconds; 0 = hard cuts |
| `--zoom` | 0.10 | How far each photo pushes / pulls; 0 = still photos |
| `--end-hold` | 3.4 | Seconds on the white end card |
| `--seed` | 7 | Change for a different set of moves |
| `-m`, `--limit`, `--order`, `--size`, `--fps`, `--preview`, `--best` | | Same as template 1 |

Order is capture time (EXIF), like the other templates, so sync camera clocks or use `--order name`.
Renders at about real time at 1080p (a 26 s sample took 26 s).

**Trying it without photos:** `python samples/make_samples.py` draws 11 labelled placeholder event scenes (3:2, one
portrait) and a fictional sample logo into `samples/` (not committed), then:

```bash
python montage_reel.py samples/photos -o sample_montage.mp4 --order name -l samples/sample_logo.png \
    -t "Horizon Leaders Summit 2026" -s "5 December 2026 | Singapore" --credit "Photography by Accurova"
```

## Template 4: cinematic (`cinematic_reel.py`)

The fancy version of template 3: same input, same white end card, but the photos stop being flat slides. Each photo
is analysed locally (`vision.py`): a **depth map** (Depth Anything V2 Small) and a **people mask** (U2-Net human
segmentation), both through ONNX Runtime on this machine. That analysis drives everything below. **Nothing is
generated**: every pixel in the video is still the photo, only moved, layered and revealed.

| Effect | What it does |
|---|---|
| 3D camera moves | Dolly in / out, orbit left / right, crane up: near things move against the room (2.5D parallax). People are kept as rigid layers so faces never bend |
| Title behind the people | The event name sits between the people and the room on the opening shot. The best "people in front of a room" photo among the first four opens the video |
| Depth swap | The next photo replaces this one background-first: the room changes, then the people |
| Depth reveal | The next photo builds up far to near: room first, people last |
| Zoom-through | The camera rushes into the subject, a flash, and the next photo arrives from inside its subject |
| Match cut | Two similar-looking shots in a row: the new subject starts where the old one was, then settles |
| Cuts on the beat | With `-m`, every cut lands on a beat (Rhenium's `beats.py`), in even groups of beats |
| Depth whiteout | The last photo turns white from the back of the room to the front, then the logo |

```bash
python cinematic_reel.py "D:/Event/selects" -o recap.mp4 --stills -t "Event Name 2026"    # contact sheet first
python cinematic_reel.py "D:/Event/selects" -o recap.mp4 -t "Event Name 2026" -s "5 December 2026 | Singapore" \
    -l "D:/Event/logo.png" -m track.mp3
```

Or `make_reel_4.bat`, or the **Cinematic** tab in the Studio (with a **Stills** button).

| Option | Default | What it does |
|---|---|---|
| `-t`, `-s`, `-l`, `--credit`, `--no-intro-title`, `--ink`, `--end-hold` | | Same as template 3 |
| `-m, --music` | none | Cuts land on its beats; the music fades out at the end |
| `--hold` | 2.8 | Seconds per photo (with music: rounded to an even number of beats) |
| `--beats-per-shot` | auto | Force the beats per photo, e.g. 4 |
| `--trans` | 0.8 | Transition seconds |
| `--depth` | 1.0 | Strength of the 3D moves; 0 = flat |
| `-d, --duration` | auto | Target length without music |
| `--stills` | | Contact sheet (`<output>.stills.jpg`) of every shot, transition, the whiteout and the end card: no video |
| `--seed` | 7 | Different moves and transitions |
| `--limit`, `--order`, `--size`, `--fps`, `--preview`, `--best` | | Same as template 1 |

**Setup:** `setup.bat` installs `onnxruntime` (`requirements-ai.txt`) and downloads the two models (~280 MB, once) into
`%USERPROFILE%\.accurova-rhenium\models`. Analysis is cached per photo, so only the first render of a folder pays for
it (about 2 s a photo on a 2-core CPU). On a Windows PC with a DirectX 12 GPU, `pip install onnxruntime-directml` in
place of `onnxruntime` makes it faster. Without onnxruntime or the models the template still runs: flat moves and
dissolves only.

**Speed:** about 10 frames a second at 1080p on 2 CPU cores (a 37 s video in ~2 minutes); faster on more cores.

**Limits:** depth is estimated from a single photo, so the 3D move is kept small; very busy foregrounds can show a
slight stretch at their edges during orbits (lower `--depth`). Drawn or graphic images (slides, logos) have little
depth and get flatter moves. The people mask is trained on real photos: on illustrations it finds nobody and the
title uses the nearest layer instead.

Model licences: Depth Anything V2 Small, Apache-2.0; U2-Net, Apache-2.0. The models are downloaded, not committed.

## Template 5: video highlights (`highlight_reel.py`) — M1+M2+M3

Post-event highlights from a folder of **unculled event videos** (the other templates take photos).
M1: folder ingest, one cached ffmpeg analysis pass per file (shot detection, exposure/motion/blur
series, loudness + silences), shot segmentation with flash and pan guards. M2: every shot is scored
(sharpness, exposure, audio energy, motion, duration fit; black/frozen/silent-dead shots are
hard-rejected with the reason recorded) and a greedy diversity selection picks the best seconds
across the whole event — per-source caps, temporal-bucket coverage, near-duplicate suppression,
best sub-window per shot snapped to silence boundaries. M3: rendering — per-shot normalised clips
(cover-crop, or blurred-fill plate for mismatched aspects like portrait phone clips), crossfade
joins, optional title overlay and white logo end card, three audio modes, two-pass loudnorm, and
the venue-safe encode. The workflow stays approval-gated: run without `--render` first, approve
the selected-shots sheet, then render (use `--preview` for the draft).

```bash
python highlight_reel.py "D:/Event/videos" --stills            # 60 s selection, sheet + manifest
python highlight_reel.py "D:/Event/videos" -d 90 --stills      # longer target (30/60/90 presets)
python highlight_reel.py "D:/Event/videos" --exclude f01s003 --pin f02s000   # operator overrides
python highlight_reel.py "D:/Event/videos" --all               # M1 view: every detected shot
python highlight_reel.py "D:/Event/videos" --render --preview -t "Event Name 2026" -m track.mp3
python highlight_reel.py "D:/Event/videos" --render -t "Event Name 2026" -l logo.png -m track.mp3
python highlight_reel.py "D:/Event/videos" --render --size 1080x1920 --loudness -16   # vertical, client loudness
```

Audio modes (`--audio`): `duck` (default) keeps source audio over music ducked by sidechain;
`music` is music only; `source` drops the music. With music, cut points snap to Rhenium's beat
grid (`--no-beat-cuts` disables). Music licensing is the operator's responsibility. The render
writes `<output>.rendering.mp4` and swaps it in only on success; the manifest records the
measured loudness against target.

Or drag a video folder onto `make_reel_5.bat`. Analysis is cached per file under
`~/.accurova-rhenium/cache/highlights/` (path + size + mtime + params), so re-runs are seconds.
Needs ffmpeg ≥ 5.1 (`blurdetect`); without it, sharpness falls back to a Laplacian estimate and the
manifest says so. Shots under 0.8 s merge into a neighbour; the sheet flags shots too short to use
after 0.4 s handles. Chronology: `creation_time` tag, then file mtime, then name (`--order name`
forces name order; `--recursive` scans subfolders).

## Output format (all templates)

Always an `.mp4` (any other extension given to `-o` is swapped for `.mp4`), encoded for playback on
anything, including venue / projector media players: H.264 High profile, yuv420p, AAC 48 kHz,
a keyframe every 2 s, faststart. Quality is CRF 18 with a bitrate ceiling of 24 Mbps at 1080p30
(scaled with resolution and frame rate, 60 Mbps max for 4K). Without the ceiling the film grain pushes
1080p past 50 Mbps, which some players stutter on. `--grain 0` gives a lighter file if a venue still
struggles.

## Tests

```bash
pip install pytest
pytest -q
```
