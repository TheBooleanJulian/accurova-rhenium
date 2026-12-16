// Browser-only interview/presentation export: WebCodecs decode + Canvas2D composite + WebCodecs
// encode + Mediabunny mux, streamed to OPFS (exports/<name>.mp4). No server, no ffmpeg.

import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BlobSource, CanvasSink, CanvasSource,
  Input, Mp4OutputFormat, Output, Quality, StreamTarget,
} from '../../vendor/mediabunny.min.mjs';
import { readProject, saveMeta, mediaStatus } from '../store/projects.js';
import { isVideoName } from '../store/files.js';
import { buildRenderPlan, normalizeWords, even } from './plan.js';
import { drawOverlays, drawTransition } from './draw.js';

function makeAudioBuffer(channels, sampleRate, length) {
  const buf = new AudioBuffer({ length, numberOfChannels: channels.length, sampleRate });
  for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c].subarray(0, length), c);
  return buf;
}

async function decodeSourceAudio(audioTrack, duration) {
  const sink = new AudioBufferSink(audioTrack);
  const chunks = [];
  let maxChannels = 1, sampleRate = await audioTrack.getSampleRate();
  let total = 0;
  for await (const wrapped of sink.buffers(0, duration)) {
    chunks.push(wrapped);
    maxChannels = Math.max(maxChannels, wrapped.buffer.numberOfChannels);
    sampleRate = wrapped.buffer.sampleRate || sampleRate;
    total += wrapped.buffer.length;
  }
  // Use timestamps to place buffers accurately; allocate duration + 1s headroom then trim to plan length later.
  const length = Math.max(total, Math.ceil(duration * sampleRate));
  const channels = Array.from({ length: maxChannels }, () => new Float32Array(length + sampleRate));
  for (const { buffer, timestamp } of chunks) {
    const off = Math.max(0, Math.round((timestamp || 0) * sampleRate));
    const n = Math.min(buffer.length, channels[0].length - off);
    for (let c = 0; c < maxChannels; c++) {
      channels[c].set(buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)).subarray(0, n), off);
    }
  }
  return { sampleRate, channels, length: channels[0].length };
}

function buildTimelineAudio(srcAudio, plan) {
  const sr = srcAudio.sampleRate, fps = plan.fps;
  const outLen = Math.max(1, Math.ceil(plan.totalDur * sr));
  const out = srcAudio.channels.map(() => new Float32Array(outLen));
  const clips = plan.clips;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const ovIn = Math.max(0, c.ov || 0), ovOut = i + 1 < clips.length ? Math.max(0, clips[i + 1].ov || 0) : 0;
    const startSample = Math.round(c.start * sr);
    const srcStart = Math.round(c.src_in * sr);
    const span = Math.round((c.src_out - c.src_in) * sr);
    const fadeIn = Math.min(span, Math.round((ovIn / fps) * sr));
    const fadeOut = Math.min(span, Math.round((ovOut / fps) * sr));
    for (let j = 0; j < span; j++) {
      const srcIdx = srcStart + j;
      const dstIdx = startSample + j;
      if (dstIdx < 0 || dstIdx >= outLen) continue;
      let gain = 1;
      if (fadeIn && j < fadeIn) gain *= j / fadeIn;
      if (fadeOut && j >= span - fadeOut) gain *= (span - 1 - j) / Math.max(1, fadeOut);
      for (let ch = 0; ch < out.length; ch++) {
        const src = srcAudio.channels[Math.min(ch, srcAudio.channels.length - 1)];
        const v = srcIdx >= 0 && srcIdx < src.length ? src[srcIdx] : 0;
        out[ch][dstIdx] += v * gain;
      }
    }
  }
  return { sampleRate: sr, channels: out, length: outLen };
}

async function loadTranscript(vfs, name, preset) {
  const candidates = [];
  if (preset && typeof preset.transcript === 'string' && preset.transcript.trim()) candidates.push(preset.transcript.trim());
  candidates.push('src/words.json');
  for (const rel of candidates) {
    try {
      const j = await vfs.readJson(name, rel);
      const words = normalizeWords(j);
      if (words.length) return words;
    } catch {}
  }
  return [];
}

function safeBase(name, preset) {
  const raw = String(preset?.export?.file || name || 'export').replace(/\.mp4$/i, '');
  return raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '') || 'export';
}

function pickMainMedia(media) {
  const ok = media.filter(m => m.ok && m.file);
  return ok.find(m => m.role === 'main' && isVideoName(m.name)) || ok.find(m => isVideoName(m.name)) || null;
}

export function plannedModeSize(plan, mode) {
  if (mode === 'export') return [plan.width, plan.height];
  const factor = 540 / Math.min(plan.width, plan.height);
  return [even(plan.width * factor), even(plan.height * factor)];
}

export async function exportProject({ vfs, name, mode = 'export', onProgress = () => {}, signal = null }) {
  if (!vfs) throw new Error('On-device storage is not available.');
  const aborted = () => {
    if (signal?.aborted) { const e = new Error('Export cancelled.'); e.name = 'AbortError'; throw e; }
  };
  const progress = (stage, pct, message, extra = {}) => { try { onProgress({ stage, pct: Math.max(0, Math.min(1, pct)), message, ...extra }); } catch {} };
  progress('prepare', 0.01, 'Opening project…');

  const project = await readProject(vfs, name);
  const media = await mediaStatus(vfs, name);
  const main = pickMainMedia(media);
  if (!main) {
    throw new Error('No linked video recording was found. Go back to the project page and use “Find files” to link your recording first.');
  }
  const words = await loadTranscript(vfs, name, project.preset);
  aborted();
  progress('prepare', 0.03, 'Reading the recording…');

  const blob = main.file;
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const fmt = await input.getFormat();
  const videoTrack = await input.getPrimaryVideoTrack();
  if (!videoTrack) throw new Error('The linked recording has no video track.');
  const audioTrack = await input.getPrimaryAudioTrack();
  const sourceDuration = await input.computeDuration();
  const plan = buildRenderPlan({ preset: project.preset, meta: project.meta, words, sourceDuration, hasAudio: !!audioTrack });
  if (!(plan.totalDur > 0)) throw new Error('Nothing to export: the edit has no duration.');

  const [W, H] = plannedModeSize(plan, mode);
  const fps = plan.fps;
  const isDraft = mode !== 'export';
  const bitrate = isDraft
    ? Math.max(1_200_000, Math.round(3_000_000 * (W * H) / (540 * 960)))
    : Math.max(2_000_000, Math.round(8_000_000 * (W * H) / (1080 * 1920)));
  const base = safeBase(name, project.preset);
  const filename = mode === 'export' ? `${base}.mp4` : `${base}.${mode}.mp4`;
  const relPath = `exports/${filename}`;
  const withOverlays = mode !== 'roughcut';

  // OPFS destination, streamed via StreamTarget (no whole file in RAM).
  const pdir = await vfs.projectDir(name);
  const expDir = await pdir.getDirectoryHandle('exports', { create: true });
  const fh = await expDir.getFileHandle(filename, { create: true });
  const writable = await fh.createWritable();

  const outCanvas = new OffscreenCanvas(W, H);
  const outCtx = outCanvas.getContext('2d', { alpha: false });
  const baseCanvas = new OffscreenCanvas(W, H);
  const baseCtx = baseCanvas.getContext('2d', { alpha: false });
  const frameCanvas = new OffscreenCanvas(W, H);
  const frameCtx = frameCanvas.getContext('2d', { alpha: false });

  let encoderConfig = null;
  const videoSource = new CanvasSource(outCanvas, {
    codec: 'avc',
    quality: new Quality({ bitrate }),
    keyFrameInterval: 2,
    hardwareAcceleration: 'no-preference',
    latencyMode: 'quality',
    onEncoderConfig: c => { encoderConfig = c; },
  });
  const target = new StreamTarget(writable, { chunked: true });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  output.addVideoTrack(videoSource, { frameRate: fps });
  let audioSource = null;
  if (audioTrack) {
    audioSource = new AudioBufferSource({ codec: 'aac', quality: new Quality({ bitrate: 128_000 }) }, { startTimestamp: 0 });
    output.addAudioTrack(audioSource);
  }

  const startedAt = performance.now();
  let outN = 0, audioMs = 0, videoMs = 0;
  const totalFrames = Math.round(plan.duration * fps) + (plan.endCard ? Math.round(plan.endCard.dur * fps) : 0);
  const copyCanvas = (src) => {
    const c = new OffscreenCanvas(W, H);
    c.getContext('2d', { alpha: false }).drawImage(src, 0, 0);
    return c;
  };

  try {
    aborted();
    progress('prepare', 0.06, 'Starting the encoder…');
    await output.start();

    // ---- Audio timeline (cuts, transition crossfades, end-card silence) ----
    if (audioSource && audioTrack) {
      progress('audio', 0.1, 'Preparing the sound…');
      const ta = performance.now();
      const srcAudio = await decodeSourceAudio(audioTrack, sourceDuration);
      aborted();
      const mix = buildTimelineAudio(srcAudio, plan);
      const chunkSamples = mix.sampleRate;                 // 1 second per chunk
      for (let off = 0; off < mix.length; off += chunkSamples) {
        aborted();
        const len = Math.min(chunkSamples, mix.length - off);
        const chunk = makeAudioBuffer(mix.channels.map(c => c.subarray(off, off + len)), mix.sampleRate, len);
        await audioSource.add(chunk);
        progress('audio', 0.1 + 0.12 * ((off + len) / mix.length), 'Preparing the sound…');
      }
      audioMs = performance.now() - ta;
    }

    // ---- Video: per-clip decode/composite, transitions with deferred overlap frames ----
    progress('render', 0.25, 'Rendering frames…', { frame: 0, totalFrames });
    const tv = performance.now();
    const sink = new CanvasSink(videoTrack, { width: W, height: H, fit: 'cover', poolSize: 2 });
    let prevBuffer = [];
    let lastProgressAt = 0;
    const emit = async (canvas) => {
      outCtx.drawImage(canvas, 0, 0);
      const t = outN / fps;
      if (withOverlays) drawOverlays(outCtx, plan, t);
      await videoSource.add(t, 1 / fps);
      outN++;
      const now = performance.now();
      if (now - lastProgressAt > 60 || outN === totalFrames) {
        lastProgressAt = now;
        progress('render', 0.25 + 0.65 * (outN / Math.max(1, totalFrames)), 'Rendering frames…', { frame: outN, totalFrames });
      }
    };
    for (let i = 0; i < plan.clips.length; i++) {
      aborted();
      const clip = plan.clips[i];
      const n = clip.kb - clip.ka;
      if (n <= 0) continue;
      const nextOv = i + 1 < plan.clips.length ? Math.max(0, plan.clips[i + 1].ov || 0) : 0;
      const ovIn = Math.max(0, clip.ov || 0);
      const pendingNext = new Array(nextOv);
      const iterator = sink.canvases(clip.src_in, clip.src_out)[Symbol.asyncIterator]();
      let exhausted = false, lastCanvas = null;
      expectFrames: for (let j = 0; j < n; j++) {
        aborted();
        if (!exhausted) {
          const r = await iterator.next();
          if (r.done) exhausted = true; else lastCanvas = r.value.canvas;
        }
        if (!lastCanvas) throw new Error('The recording could not be decoded into frames.');
        baseCtx.drawImage(lastCanvas, 0, 0, W, H);
        if (j < ovIn && prevBuffer[j]) {
          const p = (j + 1) / (ovIn + 1);
          frameCtx.clearRect(0, 0, W, H);
          drawTransition(frameCtx, prevBuffer[j], baseCanvas, clip.transition?.type || 'fade', p, W, H);
        } else {
          frameCtx.drawImage(baseCanvas, 0, 0);
        }
        if (nextOv && j >= n - nextOv) pendingNext[j - (n - nextOv)] = copyCanvas(frameCanvas);
        if (j < n - nextOv) await emit(frameCanvas);
      }
      try { await iterator.return?.(); } catch {}
      prevBuffer = pendingNext;
    }
    if (plan.endCard) {
      const endFrames = Math.round(plan.endCard.dur * fps);
      for (let e = 0; e < endFrames; e++) {
        aborted();
        frameCtx.fillStyle = '#05060d';
        frameCtx.fillRect(0, 0, W, H);
        await emit(frameCanvas);
      }
    }
    videoMs = performance.now() - tv;
    aborted();
    progress('finalize', 0.93, 'Finishing the video file…');
    await output.finalize();
    try { await writable.close(); } catch {}
    const outFile = await fh.getFile();
    const actualDuration = outN / fps;
    const result = {
      ok: true, kind: mode, file: relPath, filename,
      width: W, height: H, fps, frames: outN, duration: actualDuration,
      durationPlanned: plan.totalDur, bytes: outFile.size,
      clips: plan.clips.length, words: plan.words.length, captions: plan.captions.mode,
      timing: { totalMs: performance.now() - startedAt, audioMs, videoMs },
      encoderConfig, createdAt: new Date().toISOString(),
    };
    // Record in meta.json (keep the last few entries, one per kind+file).
    try {
      const fresh = await readProject(vfs, name);
      const list = Array.isArray(fresh.meta.exports) ? fresh.meta.exports : [];
      const next = list.filter(e => !(e.kind === mode && e.file === relPath));
      next.unshift({ kind: mode, file: relPath, bytes: result.bytes, duration: result.duration, width: W, height: H, fps, frames: outN, words: result.words, captions: result.captions, createdAt: result.createdAt });
      fresh.meta.exports = next.slice(0, 12);
      await saveMeta(vfs, name, fresh.meta);
    } catch {}
    progress('done', 1, 'Done', { result });
    input.dispose?.();
    return result;
  } catch (e) {
    try { await output.cancel(); } catch {}
    try { await writable.abort(); } catch { try { await writable.close(); } catch {} }
    try { await expDir.removeEntry(filename); } catch {}
    input.dispose?.();
    throw e;
  }
}
