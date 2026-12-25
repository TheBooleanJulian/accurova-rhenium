# Accurova-Rhenium — One-Stop Video Production Suite Spec

**Date:** 26 Dec 2026 (revised same day) · **Status:** Spec only, no build · **Owner:** Julian
**Trigger:** Julian wants the Reddit local-animation workflow (Phosphene core, Remotion editing, Voicestudio voices, Ace Music/YUE2 music, Claude skills per film type, mistake-improvement loops, review agents scoring) built into Accurova-Rhenium.
**Revision (Julian, 26 Dec 07:31 SGT):** *All* options available in Rhenium, selectable per job. Rhenium is Accurova's **one-stop video production suite — AI and real**. No single "winning" engine: local ComfyUI/Wan, WanGP, Kling cloud, Claude×Blender procedural, Remotion, existing ffmpeg templates, VoiceStudio (allowlist), ACE-Step, and the existing real-footage templates all sit behind one engine registry, chosen per job (and per shot/stage within a job), with licence/cost/privacy disclosed before anything runs.
**Revision (review, 26 Dec):** M0 split into M0a (paper: licence reads + registry + CLI) and M0b (installs + smoke tests, M1-selected engines only). Registry and job specs are TOML (`tomllib`, stdlib) — no PyYAML. One stage vocabulary everywhere. Compliance is a deterministic manifest check, not an LLM score. LLM review scores are advisory and never advance a fallback chain. `local-only` behaviour for planning/review defined. Engine-state line no longer pins PR numbers.
**Rig:** Windows, Ryzen 7 5800X, RTX 3060 Ti 8GB VRAM, 48GB RAM (mixed DDR4 — NEF suspect, MemTest86 still pending), P3 Plus 1TB NVMe.
**Rhenium state:** polaroid 1/2 on main; montage, cinematic 2.5D ONNX, highlight_reel M1–M3, RHENIUM_ASSETS, and the browser-only app on dev; photo_cull.py standalone unmerged. Real-footage acceptance still owed; dev→main promotion gated on Julian's verdict. This spec must not block or bypass that gate.

---

## 1. Product definition

Rhenium = one suite, four production modes, one job format:

| Mode | What it makes | Engines |
|---|---|---|
| **Real** | Client photos/footage → highlight video, culls | polaroid, montage, cinematic 2.5D, highlight_reel, photo_cull, ffmpeg |
| **Design** | Brand-exact vector/text/3D animation | Remotion, Claude×Blender procedural, ffmpeg |
| **AI-generated** | AI motion, VO, music — local or cloud | ComfyUI/Wan, WanGP, Kling, VoiceStudio, ACE-Step |
| **Mixed** | Real + design + AI in one timeline (the default client job) | Any combination, per shot/stage |

Design principles:

1. **Selectable, never imposed.** Every engine is a registry entry. A job declares which engine runs each stage/shot; presets suggest, Julian decides. No engine is hard-coded as "the" pipeline.
2. **Disclosure before execution.** Before any run, Rhenium shows a disclosure card per selected engine: licence + commercial status, estimated cost, privacy class (what leaves the PC), speed/quality expectation, and gate status. Blocked engines cannot be selected for that job type — with the reason shown, not hidden.
3. **Cloud is a choice, not a fallback.** Cloud engines (Kling, planning LLM) run only under an explicit per-job consent gate (§6). Failure of a local engine never silently reroutes to cloud.
4. **Fallback chains are user-authored.** Julian writes the ordered chain; Rhenium executes it exactly, logging every transition. No silent substitution, ever (tbj-llm no-silent-fallback precedent).
5. **Real and AI share gates.** Stills/preview approval, venue-safe encode, loudnorm −14 LUFS, manifest + licence log apply to every mode identically.
6. **Engines are external.** Heavy engines are installs behind adapters, never vendored. Rhenium core runs with any subset installed; missing engine = clear probe status, not a crash (cinematic flat-move fallback precedent).
7. **Stdlib first.** Registry and job specs are TOML read with stdlib `tomllib`; no YAML parser, no new dependency for the suite shell.

### What Accurova sells with it (positioning, Julian to confirm)
- Event coverage end-to-end: shoot → cull → highlight reel → animated opener/lower-thirds/end card → social cuts, one suite, one manifest.
- Animated event openers / logo stings / lower-thirds (Remotion/Blender — brand-exact, no AI-video uncanny risk).
- Photo-to-motion social cuts (cinematic 2.5D local, Wan I2V local, or Kling cloud — client picks the tier, disclosure per job).
- Explainer/product animation with VO + music bed (licence-clean chain selectable per job).
- Internal: @museku39/MV-style diary animation without platform dependence ("no matter who is stopping me" — the thread's actual point).
- **Not** a client promise per engine until that engine passes its acceptance milestone, same discipline as auto-culling.

---

## 2. Engine catalogue (all options, selectable)

Licence/hardware facts verified 26 Dec 2026 for local engines; cloud terms/pricing move fast and are re-verified at M0a (licence reads) and shown live in the disclosure card — never hard-coded into marketing copy. Timings/VRAM/disk are measured at M0b.

Every `planned` or `gated` entry below is **registry data only** — no adapter module is written for an engine until its milestone has a real job selecting it (§3.2). This is deliberate: 16 adapters against moving external APIs is more maintenance than one developer should carry, so adapter code is earned per engine, not granted by catalogue inclusion.

### 2.1 Real-footage engines (existing)

| Engine ID | Job | Licence / cost | Privacy | Status |
|---|---|---|---|---|
| `polaroid` | Photo folder → highlight video (EXIF order, music, venue-safe) | Own code; music licence per track | Local | On main |
| `montage` | Full-frame moves, crossfades, title, logo end card | Own code | Local | Dev |
| `cinematic` | 2.5D dolly/orbit from ONNX depth maps, beat cuts | Own code + local ONNX models | Local | Dev |
| `highlight-reel` | Video folder → scored/selected highlights, duck/music audio, loudnorm | Own code; music licence per track | Local | Dev M1–M3, acceptance owed |
| `photo-cull` | Album → best-N unique moments | Own code | Local | Standalone, unmerged — registry entry forces the merge decision |
| `ffmpeg` | Assembly, encode, loudnorm, beat-grid cuts, format variants | LGPL/GPL build-dependent; output unrestricted | Local | Everywhere; also the final normalise step for all engines |

### 2.2 Design / procedural engines

| Engine ID | Job | Licence / cost | Privacy | Rig fit |
|---|---|---|---|---|
| `remotion` | React/TSX vector/text animation, titles, captions, aspect variants, Studio preview | Source-available. **Free incl. commercial + automation for orgs ≤3 people**; 4+ people: Creators $25/seat/mo or Automators $0.01/render, $100/mo min (risk R2) | Local (Lambda/CloudRun render = cloud, separate consent) | ✅ Windows x64, Node 20 LTS, CPU-bound ~40–100ms/frame |
| `blender` | Claude×Blender procedural 3D: product spins, venue flythroughs, data-viz motion, kinetic type | Blender GPL, output unrestricted; agent authoring via saved `bpy` scripts (deterministic, re-runnable); MCP live control optional authoring aid, never a runtime dependency | Local | ✅ Eevee for turnaround, Cycles for hero frames; 8GB fine at Rhenium scale |

Claude×Blender rule: the deliverable artefact is the **saved Python scene script + .blend**, versioned in the job folder — not a chat session. Agent writes/revises the script, Rhenium renders headless (`blender -b`), stills gate applies before full render. Same job re-runs identically without the agent.

### 2.3 AI video engines

| Engine ID | Job | Licence / cost | Privacy | Rig fit |
|---|---|---|---|---|
| `comfyui-wan` | Local T2V/I2V/FLF2V, Wan 2.2 TI2V-5B primary; 14B GGUF experiment tier | **Apache 2.0, clean commercial, no watermark.** Electricity/time only | Local | ✅ slow: 5B fits 8GB with offload into 48GB RAM; 480p drafts, 720p finals, minutes/clip; ~18GB disk |
| `wangp` | Low-VRAM GUI front-end bundling Wan/LTX/Hunyuan/FLUX-class models, quantised profiles | **WanGP Community License 2.0 — non-standard, must read at M0a before client dependence**; each bundled model keeps its own licence, shown per sub-engine | Local | ✅ 8GB = small-model/quantised tier |
| `kling` | Cloud T2V/I2V hero shots, character consistency, fast turnaround | Paid plan/API required for commercial output (free tier not commercial — verify current terms at M0a and per disclosure); per-second/credit cost estimated before run, capped per job | **Cloud upload** — prompts + reference assets leave the PC; training-use/retention terms disclosed on the card; consent gate §6 | N/A (cloud) |
| `ltx` (via WanGP/ComfyUI) | Fast video + synchronised audio/dialogue | Models under LTX Community License, free below $10M revenue; official ComfyUI path wants 32GB+ VRAM | Local | ⚠️ quantised WanGP path only at 8GB; gated entry |
| `phosphene` | Thread's original core (LTX/MiniMax-class studio) | App MIT; per-model licences, some non-commercial; some models region-excluded | Local (on a Mac) | ❌ **Apple Silicon Mac only — registered as unavailable on this rig** with reason shown; becomes selectable only if a Mac joins the fleet. Registered so the catalogue is complete and the gap is explicit, not forgotten |

### 2.4 Audio engines

| Engine ID | Job | Licence / cost | Privacy | Rig fit |
|---|---|---|---|---|
| `voicestudio` | TTS, voice clone/design, dubbing | App AGPL-3.0 (arm's-length external engine; Pro licence for closed embedding). **Per-model allowlist:** default OmniVoice weights are CC-BY-NC — **blocked for client work**; Apache-2.0-class engines (e.g. KittenTTS) allowed. Voice consent record required per cloned voice | Local | ✅ ~2.4GiB VRAM measured; Docker route ~25GB disk |
| `ace-step` | Music beds, full songs, stems/extend | **ACE-Step 1.5 MIT code + weights, commercial output**; similarity risk managed by generic prompts + prompt log | Local | ✅ 2B + 0.6B planner in 6–8GB band; ~10GB disk |
| `yue2` | Highest-quality full songs | Weights **CC BY-NC**; companies need commercial licence | Local | ❌ 24GB VRAM official — **registered as blocked** (licence + hardware) for Accurova client work; selectable only if both gates clear |
| `library-audio` | Licensed stock music/SFX, client-supplied tracks | Per-track licence logged in manifest | Local | ✅ |

### 2.5 Planning / review engine

| Engine ID | Job | Licence / cost | Privacy |
|---|---|---|---|
| `tbj-llm` | Script/storyboard text, shot planning, review scoring text passes | Via Julian's gateway (DeepSeek etc.), metered | **Cloud text-only** — brief/script text only, never client assets; disclosed on card. Local Qwen-class planning won't fit 8GB usefully; revisit if GPU changes |

Every catalogue entry exists in the registry from M0a — including blocked/unavailable ones — so selection UI shows the full option space with honest status, and unblocking is a registry edit, not a redesign.

---

## 3. Engine registry & adapter interface

### 3.1 Registry (`rhenium/engines/registry.toml`, versioned in-repo)

TOML, not YAML: `tomllib` is stdlib from Python 3.11, so the registry adds no dependency. One `[[engine]]` entry per engine (sub-engines where licences differ per model, e.g. `voicestudio:kitten-tts`, `wangp:ltx-2.5`):

```toml
[[engine]]
id = "comfyui-wan"
name = "ComfyUI + Wan 2.2"
kind = "ai-video"            # real | design | ai-video | audio | planning | assembly
stages = ["clips"]           # plan | stills | clips | audio | edit | deliver
substages = []               # audio only: voice | music
locality = "local"           # local | cloud-upload | cloud-text
status = "planned"           # live | dev | planned | gated | unavailable
# gate omitted when none — TOML has no null. e.g. gate = "licence-read"

[engine.licence]
name = "Apache-2.0 (Wan weights); GPL-3.0 (ComfyUI, arm's-length API)"
commercial = "allowed"       # allowed | allowed-with-conditions | blocked-client | blocked
conditions = []
verified = 2026-12-26

[engine.cost]
model = "time"               # free | time | per-second | per-credit | subscription
estimate = "minutes/clip at 480p (M0b-measured)"

[engine.privacy]
leaves_pc = "nothing"        # nothing | text-only | assets
retention = "n/a"
training_use = "n/a"

[engine.requirements]
vram_gb = 8
ram_gb = 32
disk_gb = 20
os = ["windows"]

[engine.quality]
tier = "draft-to-good"
notes = "480p drafts, 720p finals, silent clips"
```

TOML table order matters: scalar keys (`id` … `gate`) must come before the `[engine.*]` sub-tables, because every key after a table header belongs to that table.

Stage vocabulary is fixed and identical across registry, job spec (§3.3), adapters, pipeline (§7) and manifest: **`plan | stills | clips | audio | edit | deliver`**. Audio engines list `stages = ["audio"]` plus `substages = ["voice"]` or `["music"]`; there is no `assemble` stage — assembly is `deliver` (ffmpeg).

Registry is the single source for: selection UI cards, CLI `--list-engines`, disclosure cards, manifest licence log, and compliance review. Licence/cost/privacy text is **data, reviewed in PRs** — not strings scattered through adapters.

### 3.2 Adapter interface (Python, one module per engine)

```python
class EngineAdapter(Protocol):
    id: str
    def probe(self) -> ProbeResult:
        """Installed? version? VRAM/disk headroom? account/credits (cloud)?
        Returns status + reason. Never raises for 'not installed'."""
    def disclose(self, job: JobSpec) -> Disclosure:
        """Licence, commercial status, cost estimate for THIS job
        (seconds/credits/renders), privacy class, expected time.
        Pure function of registry + job — shown before consent/run."""
    def estimate(self, job: JobSpec) -> Estimate:
        """Time + cost + disk for this job; used by plan approval + caps."""
    def run(self, job: JobSpec, ctx: RunContext) -> Artefacts:
        """Execute one stage/shot. Writes outputs + per-run log;
        raises EngineFailure with class: unavailable | failed |
        timeout | quality-reject | cost-exceeded (drives fallback chain)."""
```

Rules:
- Adapters are thin: subprocess/API calls to external installs (`blender -b`, `npx remotion render`, ComfyUI headless API queue, WanGP, Kling API, ffmpeg). No vendoring, no model weights in git (setup script downloads; cinematic setup.bat precedent).
- Cloud adapters hold **no credentials in repo** — keys via env/vault, named in registry, values never logged.
- Every run returns artefacts + provenance (engine, model+version, seed/prompt/script hash) written to the job manifest.
- `probe()` results cached per session; selection UI greys out uninstalled engines with the install step named.
- **No adapter code for `planned`/`gated`/`unavailable` entries.** They are registry data, listed by `engines list/show`, and `plan` refuses them with the reason. An adapter is written in the milestone that first has a job for that engine.

### 3.3 Job spec — engine selection per stage and per shot

TOML, one file per job (`.toml`; `tomllib`-read, no PyYAML):

```toml
job = "acme-gala-2027-opener"
client = "Acme"
preset = "event-package"       # suggestion only; fields below win

[consent]
ai-motion = true
cloud-upload = false
# cloud-text = false          # required as false under local-only

[stages.plan]
engine = "tbj-llm"

[stages.stills]
engine = "remotion"

[stages.clips]
default = { engine = "cinematic" }              # real selects, 2.5D

[stages.clips.shots.hero-logo]
engine = "blender"

[stages.clips.shots.crowd-sweep]
engine = "comfyui-wan"
chain = ["comfyui-wan", "cinematic"]

[stages.audio.voice]
engine = "voicestudio:kitten-tts"

[stages.audio.music]
engine = "ace-step"

[stages.edit]
engine = "remotion"

[stages.deliver]
engine = "ffmpeg"

[caps]
cloud_cost_usd = 0
wall_clock_min = 240
```

Selection precedence: **per-shot > per-stage > preset > user profile default**. Presets (`event-package`, `local-only`, `fast-turnaround`, `hero-quality`, `internal-mv`) are named bundles of stage/shot choices + caps — starting points Julian edits, never locks. `local-only` preset = hard filter: cloud engines (including `tbj-llm` for plan/review) unselectable for that job; `plan` and `review` then run without an LLM — templates + deterministic checks only (§9).

### 3.4 Selection surfaces

**CLI** (primary, scriptable, .bat-launcher friendly):
```
rhenium engines list [--kind ai-video]        # catalogue + probe status
rhenium engines show kling                    # full disclosure card
rhenium plan  job.toml                        # disclosure + estimates, no run
rhenium run   job.toml [--engine clips=kling] [--chain clips=kling,comfyui-wan]
                       [--preset local-only] [--dry-run]
```
`--dry-run` prints the full plan: per-stage/shot engine, disclosure cards, cost/time totals, fallback chains, consent requirements. **A run without a reviewed plan is not possible for cloud or paid engines** (§6); local free engines may run direct.

**Studio UI** (M4, builds on highlight_reel Studio tab): engine cards per stage with badges — `LOCAL`/`CLOUD`, licence status (green/amber/red), cost estimate, speed/quality note, probe status. Blocked cards visible with reason (e.g. YuE2: "CC BY-NC + 24GB VRAM"). Chain editor = ordered list Julian arranges. Disclosure panel mirrors CLI plan output exactly — one renderer, two surfaces.

---

## 4. Disclosure, licence gates, cost caps

Before execution, `rhenium plan` renders one disclosure card per selected engine **for this job**:

```
┌ kling (clips: hero-shot, 5s 1080p) ─────────────────────────────
│ Licence:  Paid plan — commercial output allowed (verify at run)
│ Cost:     est. US$X.XX (per-second rate × 5s, 1 take; retakes extra)
│ Privacy:  CLOUD UPLOAD — prompt + 1 reference still leave this PC
│           Retention/training terms: <registry text, verified date>
│ Consent:  REQUIRED — client cloud-upload consent + Julian approval
│ Fallback: none (chain: [kling] — failure stops the job)
└──────────────────────────────────────────────────────────────────
```

Gate states (from registry `licence.commercial` + job context):
- **allowed** — runs after plan review.
- **allowed-with-conditions** — conditions listed on card (consent record, disclosure wording, headcount, revenue threshold); each condition must be checked off in job spec (`consent:`, `disclosure:` fields) or plan fails.
- **blocked-client** — selectable for internal/personal jobs only; plan fails if `client:` set (e.g. `voicestudio:omnivoice`, `yue2`).
- **blocked / unavailable** — visible in catalogue, unselectable, reason shown (`phosphene` on this rig, `yue2` hardware).

Cost caps: job-level `caps.cloud_cost_usd` + per-engine estimate; adapter must refuse to start a take that would exceed cap, and report actuals into manifest. Retakes are explicit new takes (each costed), never auto-retried on paid engines. Subscription engines (Kling plan, Remotion if headcount flips) disclose amortised note + renewal risk on card.

Privacy classes are enforced, not just labelled: `local-only` preset or `cloud-upload=no` consent makes cloud-upload engines fail plan validation even if named in a chain.

---

## 5. Fallback chains (user-chosen, never silent)

- Chain = ordered engine list per stage/shot, authored by Julian in job spec or `--chain`. Default chain length 1 (fail = stop and report). Rhenium never invents a chain.
- Trigger classes (adapter `EngineFailure`): `unavailable` (probe fail), `failed` (crash/API error), `timeout` (job wall-clock), `quality-reject` (Julian rejects at Gate B), `cost-exceeded` (estimate/actual over cap).
- **`quality-reject` means Julian only.** LLM review scores (§9) are advisory notes and never trigger a chain advance, never reject a shot, and never spend money on the next engine. Only Julian at Gate B can advance a chain on quality.
- Each chain step may declare which triggers advance it: e.g. `chain: [kling, comfyui-wan, cinematic]` with `advance_on: [failed, timeout]` — a quality-reject stops for Julian instead of burning the next engine.
- **Cloud in a chain requires consent at plan time** (§6), covering the worst case (cloud step actually runs, at capped cost). No mid-job consent surprises; if consent wasn't granted, plan validation fails before anything runs.
- Every transition logged in manifest: from-engine, trigger, time, cost incurred, to-engine. Disclosure card shows the full chain with per-step licence/cost/privacy — Julian approves the whole decision tree up front.
- Quality-reject fallback reuses approved stills (Gate A) where the next engine accepts reference frames; otherwise stills gate re-runs for that shot. No engine swap changes the approved look silently.

---

## 6. Cloud consent gate

Applies to any `cloud-upload` or paid engine step, including inside fallback chains:

1. **Plan** renders disclosure cards + total worst-case cost (all chain steps that could run).
2. **Client consent** recorded in job spec: `cloud-upload: yes/no`, scope (which assets), AI disclosure wording agreed. No consent field = plan fails for cloud steps.
3. **Julian approval** of the exact plan (hash of job spec + disclosure). Approval is per-job, per-plan-hash; editing engines/caps/assets invalidates it.
4. **Asset minimisation:** adapter uploads only the named shot's prompt/reference, never the whole client folder; upload list shown on card, hashed in manifest.
5. **Training-use check:** registry carries each cloud engine's input-training/retention terms + opt-out state; card shows it; if opt-out not confirmed, card flags amber and Julian decides explicitly.
6. Credentials via env/vault only; spend actuals reconciled into manifest + licence log at delivery.

Text-only cloud (`tbj-llm` planning/review) follows the same plan disclosure with `leaves_pc: text-only`; client-identifying text minimised, assets never attached. Under the `local-only` preset (or `cloud-text = false`) `tbj-llm` is unselectable: `plan` uses skill templates and the job spec directly, and `review` runs deterministic checks only — no fallback to another provider, and no plan failure just because the user picked local-only.

---

## 7. Pipeline (engine-agnostic stages)

Stages use the fixed vocabulary from §3.1: `plan → stills → clips → audio → edit → deliver`.

```
brief.md + assets (photos, footage, logo SVG, brand, script)
   │
   ├─ 1. PLAN     skill (film type) + engine selection (§3.3)
   │              → disclosure cards, estimates, chains, consent checks
   │              ★ GATE 0: Julian approves plan (mandatory if cloud/paid)
   ├─ 2. STILLS   keyframes from selected stills engine(s):
   │              remotion still / blender still / wan first-frame /
   │              cinematic frame / real select → contact sheet
   │              ★ GATE A: Julian approves exact stills
   ├─ 3. CLIPS    per-shot engines (real/design/AI, mixed freely)
   │              ★ GATE B: preview draft approval (per shot or reel)
   ├─ 4. AUDIO    voice engine + music engine (selected, allowlisted)
   │              duck + loudnorm −14 LUFS
   ├─ 5. EDIT     remotion composition or ffmpeg assembly (selected)
   ├─ 6. REVIEW   deterministic checks first, LLM notes advisory (§9);
   │              fix loop, max rounds capped
   └─ 7. DELIVER  ffmpeg venue-safe encode, manifest.json (engines,
                  models, licences, costs, consent, chains taken),
                  licence log, learnings appended
```

8GB reality (RTX 3060 Ti + 48GB RAM): Remotion/Blender/ffmpeg ✅ CPU/Eevee; Wan 5B ✅ slow (offload, overnight batch); WanGP quantised ✅ small tier; VoiceStudio ✅ ~2.4GiB; ACE-Step ✅ 6–8GB band; LTX official ❌ / WanGP-quantised ⚠️; YuE2 ❌; Kling ✅ cloud (consent+cost). Disk ~55–60GB for full local set — confirm NVMe headroom at M0b, engines install independently and only for M1-selected engines first. Mixed-RAM caution: MemTest86 before overnight offload-heavy batches; output checksums until cleared.

---

## 8. Skills per film type

One skill file per film type under `rhenium/skills/`, agent-readable: when to use, brief template, shot grammar, **recommended engine presets + chain patterns**, prompt/script patterns per engine, gate checklist, known failure modes (fed by §9), licence constraints. Skills recommend; job spec decides. Skills also carry the no-LLM fallback path: the brief template and shot grammar are usable as plain templates when `tbj-llm` is filtered out (`local-only`).

1. `event-package` — real highlight + Remotion opener/lower-thirds/end card + ACE-Step bed. **M1 candidate, highest client value.**
2. `photo-motion` — cinematic vs Wan I2V vs Kling tiers for the same selects; consent/disclosure per tier.
3. `explainer` — Remotion/Blender + VoiceStudio VO + ACE-Step; script→stills→render.
4. `social-cut` — aspect variants, captions, beat cuts (highlight_reel beat grid).
5. `character-mv` — internal Museku/xymiku: reference-anchored stills → Wan/Kling clips → stitch. Internal only.
6. `procedural-blender` — Claude×Blender product/venue/data-viz; saved-script discipline.

---

## 9. Mistake loop + review

**Mistake loop:** every fixed defect → one line in `rhenium/learnings.md` (date, film type, engine, symptom, root cause, fix, skill/registry updated Y/N). Promotions to skills/registry via PR. Engine-specific learnings (e.g. Wan hand artefacts, Kling prompt patterns, Blender script idioms) tagged by engine ID so selection advice improves with use.

**Review — deterministic gates ship, LLM advises:**
- **Deterministic checks (hard gate):** black/frozen frames (`highlight_reel` signalstats), loudnorm −14 LUFS, safe margins, and **compliance** — manifest licence/consent/disclosure completeness for every engine that ran. Compliance is a data check computed from the manifest, not an LLM axis, and must pass. A failed deterministic check stops delivery.
- **LLM review (`tbj-llm`, advisory):** text/script/caption notes and frame-sheet vision notes where available, scored on script, visual/brand, edit rhythm, audio. Output is a list of suggested fixes and a written note — never a gate, never a chain trigger (§5). No `tbj-llm` under `local-only`; review is then deterministic-only.
- **Fix loop:** max 2 rounds, Julian-set; each round ends at Julian. Agents advise; Julian's Gate B decides. LLM cost is capped via tbj-llm metering and disclosed like any engine.

---

## 10. Milestones (MVP first, gates throughout)

**M0a — Registry & licence reads (paper, ≤1 day, no installs, no adapters)**
- Registry v1 with **every** catalogue entry (§2), incl. blocked/unavailable with reasons, in TOML.
- Licence reads: WanGP Community License 2.0, LTX Community License, Kling current paid/API terms (commercial, training-use, retention, pricing), Remotion headcount re-check, VoiceStudio model inventory.
- `rhenium engines list/show` + `rhenium plan` disclosure renderer (CLI only), reading the registry.
- Deliverable: M0a report — per-engine licence go/gated/no-go, registry data, no measured numbers yet. **Kill criteria per engine, not per suite** (e.g. Kling terms unacceptable → `kling` stays gated, suite proceeds).

**M0b — Installs + smoke tests (only engines M1 selects; timings/VRAM/disk measured honestly)**
- Install and probe M1 engines only first: Remotion hello render, Blender headless still, ACE-Step 10s bed, ffmpeg normalise. Later milestones add Wan 5B 3s 480p I2V, WanGP launch, VoiceStudio allowlisted TTS at their own milestone.
- Per-engine go/gated/no-go with measured numbers; e.g. Wan 5B >15 min/clip at 480p → `comfyui-wan` marked draft-only/overnight, suite proceeds.
- Disk headroom confirmed here; remaining installs staged per milestone (D4).

**M1 — Suite shell + real/design core (the sellable MVP)**
- Job spec schema (TOML), selection precedence, presets (`event-package`, `local-only`), plan/Gate 0/A/B, manifest + licence log.
- Register existing engines (`polaroid`, `montage`, `cinematic`, `highlight-reel`, `photo-cull` merge decision, `ffmpeg`) behind adapters — no behaviour change, acceptance gate untouched.
- `remotion` adapter + `event-package` skill (opener/lower-third/end card, brand props) + `ace-step` bed.
- Tests: registry schema, disclosure rendering, plan validation (blocked engine, missing consent, cap exceeded, local-only rejects tbj-llm and cloud), stills/manifest/encode probes.
- Acceptance: one real/mock event package end-to-end, Julian verdict.

**M2 — Blender + voice + review**
- `blender` adapter (saved-script discipline, headless render, stills gate) + `procedural-blender` skill.
- `voicestudio` adapter with model allowlist + consent records; `explainer` + `social-cut` skills.
- Deterministic review + learnings loop live; LLM advisory notes; fallback chains (local engines) exercised.
- Acceptance: one explainer + one Blender piece delivered (internal or client), review reports attached.

**M3 — Local AI video**
- `comfyui-wan` adapter (headless queue, overnight batch + checksums), `wangp` adapter (sub-engine licence cards), `ltx` gated entry if M0a allows.
- `photo-motion` + `character-mv` skills; tier comparison (cinematic/Wan/WanGP) on same selects.
- Acceptance: photo-motion cut from real selects, disclosure wording approved.

**M4 — Cloud tier + Studio UI**
- `kling` adapter behind full §6 consent gate: plan-hash approval, asset minimisation, cost caps, actuals reconciliation.
- Mixed-engine hero job (real + Blender + Kling + Remotion) as acceptance.
- Studio UI engine cards + chain editor over the same registry/disclosure renderer.
- Acceptance: one cloud-consented job end-to-end with manifest audit; one `local-only` job proving cloud hard-block.

Each milestone: feature → dev PR with tests + measured timings → Julian gate → merge. Main promotion follows Rhenium acceptance, not this suite's enthusiasm. Engine order within milestones is Julian's call — registry makes reordering cheap.

---

## 11. Risks & licensing register

- **R1 Catalogue honesty:** blocked/unavailable engines (Phosphene/Mac, YuE2) stay visible with reasons; never marketed as available. Unblocking = registry PR with evidence.
- **R2 Remotion headcount:** free ≤3-person org; hiring/contractors (v5 draft counts them) may flip to $25/seat or $100/mo min. Re-check at hire time + Remotion 5.0. Never sell Remotion itself or render arbitrary client-submitted Remotion projects.
- **R3 VoiceStudio model trap:** OmniVoice CC-BY-NC blocked-client in registry; allowlist enforced at plan validation, not by convention. Voice cloning: written consent per voice, PDPA-aware reference storage.
- **R4 Cloud terms drift (Kling):** pricing/licence/training-use change without notice; registry `verified` date + disclosure re-check at plan time; caps + per-job approval bound the blast radius. Free-tier output never used commercially.
- **R5 WanGP/LTX/MiniMax-class licences:** non-standard/community licences gated until read at M0a; sub-engine cards prevent a clean front-end hiding a dirty model licence.
- **R6 Music similarity:** ACE-Step MIT, similarity risk is Julian's; generic prompts, prompt log, instrumental beds default for client work.
- **R7 AGPL/GPL arm's-length:** VoiceStudio (AGPL), ComfyUI/Blender/ffmpeg (GPL-family) called as external processes/APIs only; no closed embedding/redistribution without licence review.
- **R8 Privacy/consent failure:** cloud upload without client consent is the suite's worst failure mode — hence plan-hash approval, asset minimisation, `local-only` hard filter, manifest audit. xymiku human-made morals govern @xymiku.39; Accurova AI disclosure line is Julian decision D6.
- **R9 Hardware:** 8GB VRAM ceiling, mixed-RAM suspect, ~60GB disk. MemTest86, checksums, staged installs, overnight batches. GPU upgrade = separate purchase decision; registry requirements make its benefit computable per engine.
- **R10 Scope vs acceptance debt:** Rhenium acceptance + Zeabur 31 Dec + EOY/RGBC/Exam Bank load. M0a is the only near-term ask; milestones queue behind acceptance unless Julian reprioritises.
- **R11 Engine churn:** models/terms move monthly; pin versions in manifest, upgrade via M0-style spike, never mid-job. Registry `verified` dates expire visibly in `engines list`.
- **R12 Choice overload:** full catalogue could slow job setup — presets + skill recommendations carry the default path; full selection is there when Julian wants it.
- **R13 Adapter treadmill:** 16 adapters against moving external engines is too much solo maintenance. Only `planned`/`gated` entries stay data; an adapter is written when its milestone has a real job (§3.2).

## 12. Owner decisions (Julian)

Answered 26 Dec 2026 (recommended options accepted):

- **D1 — Default preset & chain policy: DECIDED.** `event-package` is the default for client jobs; default chain policy is length-1 fail-stop. Longer chains are opt-in per shot.
- **D2 — M1 order: DECIDED.** M1 = suite shell + real-engine registration + Remotion `event-package` + ACE-Step bed first. Blender/Kling stay at M2/M4.
- **D3 — Timing: DECIDED.** M0a only may start once Rhenium real-footage acceptance and the 31 Dec Zeabur deadline are cleared. No M0b installs and no M1 code before acceptance. If the personal animation urge comes first, do one `internal-mv`/procedural piece directly in Remotion or Blender with a learnings file — no suite shell, no registry.
- **D4 — Disk: DECIDED.** Stage installs per milestone; M0b installs only M1-selected engines; confirm NVMe headroom at M0b.

Still open:

- **D5** Kling: account/plan appetite (paid tier for commercial + API), monthly spend ceiling, training-use opt-out stance?
- **D6** Client disclosure line for AI motion/VO/music + cloud-upload consent wording — mandatory when?
- **D7** Voice cloning scope: Julian only, or clients with consent form (template before M2)?
- **D8** Review fix rounds (deterministic checks hard-gate; LLM notes advisory). Proposed: max 2 rounds. Confirm?
- **D9** GPU upgrade appetite if M0b shows 8GB too slow — or accept overnight batching + Kling hero tier?
- **D10** Pricing per tier (real / design / local-AI / cloud-AI) — set after M1 acceptance, not before.
- **D11** `photo-cull` merge into Rhenium as registered engine at M1 (recommended) or keep standalone?

## 13. Explicit non-goals
No Mac/Phosphene purchase. No YuE2 client use while NC/hardware gates stand. No SaaS/render service for third parties. No silent engine substitution or silent cloud reroute — ever. No adapter code for engines no job has selected. No LLM score as a ship gate or chain trigger. No replacement of existing templates; they become registered engines. No build before D1–D3 answered (answered 26 Dec — see §12; M0a may start only once Rhenium acceptance and the 31 Dec Zeabur deadline clear).
