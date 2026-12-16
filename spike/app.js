// Phase 0 spike: browser-only export (WebCodecs via Mediabunny) and Whisper transcription.
// Exposes window.SPIKE so the page buttons and bench.mjs drive the same code.

import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BlobSource, CanvasSink, CanvasSource,
  Input, Mp4OutputFormat, Output, Quality, StreamTarget,
} from '/vendor/mediabunny.mjs';

const logLines = [];
let lastExport = null;
let lastWhisper = null;
let whisperWorker = null;
let whisperSeq = 0;

function log(...args) {
  const line = args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  logLines.push(`${((performance.now()) / 1000).toFixed(2)}s  ${line}`);
  const el = document.getElementById('log');
  if (el) { el.textContent = logLines.slice(-200).join('\n'); el.scrollTop = el.scrollHeight; }
  return line;
}

async function envInfo() {
  const out = {
    userAgent: navigator.userAgent,
    crossOriginIsolated: self.crossOriginIsolated,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    storage: await navigator.storage?.estimate?.().catch(() => null),
    opfs: !!(navigator.storage && navigator.storage.getDirectory),
    webcodecs: {
      videoDecoder: typeof VideoDecoder !== 'undefined',
      videoEncoder: typeof VideoEncoder !== 'undefined',
      audioDecoder: typeof AudioDecoder !== 'undefined',
      audioEncoder: typeof AudioEncoder !== 'undefined',
    },
    webgpu: { available: !!navigator.gpu, adapter: null },
  };
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {});
        out.webgpu.adapter = {
          vendor: info.vendor || '', architecture: info.architecture || '', device: info.device || '',
          description: info.description || '',
          features: Array.from(adapter.features || []).slice(0, 20),
        };
      }
    } catch (e) { out.webgpu.error = String(e); }
  }
  // What the H.264 encoder actually supports on this machine (for both acceleration hints).
  if (typeof VideoEncoder !== 'undefined') {
    out.h264 = {};
    for (const [name, cfg] of Object.entries({
      'avc1.42001f (baseline)': { codec: 'avc1.42001f', width: 1080, height: 1920, bitrate: 8_000_000, framerate: 30 },
      'avc1.4d0028 (main)': { codec: 'avc1.4d0028', width: 1080, height: 1920, bitrate: 8_000_000, framerate: 30 },
      'avc1.640028 (high)': { codec: 'avc1.640028', width: 1080, height: 1920, bitrate: 8_000_000, framerate: 30 },
      'avc1.640033 (high 5.1 4K)': { codec: 'avc1.640033', width: 3840, height: 2160, bitrate: 30_000_000, framerate: 30 },
      'hvc1.1.6.L120.90 (HEVC)': { codec: 'hvc1.1.6.L120.90', width: 1080, height: 1920, bitrate: 8_000_000, framerate: 30 },
    })) {
      out.h264[name] = {};
      for (const accel of ['no-preference', 'prefer-hardware', 'prefer-software']) {
        try {
          const r = await VideoEncoder.isConfigSupported({ ...cfg, hardwareAcceleration: accel });
          out.h264[name][accel] = r.supported;
        } catch (e) { out.h264[name][accel] = false; }
      }
    }
    if (typeof VideoDecoder !== 'undefined') {
      out.h264.decode = {};
      for (const codec of ['avc1.42001f', 'avc1.640028', 'hvc1.1.6.L120.90', 'hev1.1.6.L120.90']) {
        try { out.h264.decode[codec] = (await VideoDecoder.isConfigSupported({ codec, codedWidth: 1080, codedHeight: 1920 })).supported; }
        catch (e) { out.h264.decode[codec] = false; }
      }
    }
  }
  return out;
}

function drawComposite(ctx, sourceCanvas, W, H, t, duration) {
  // Layer 1: the decoded frame (cover-fit, as CanvasSink already sized it to W x H).
  ctx.drawImage(sourceCanvas, 0, 0, W, H);

  // Layer 2: a translucent lower-third bar + accent line (represents a second canvas layer).
  const barH = Math.round(H * 0.19);
  const barY = H - barH - Math.round(H * 0.10);
  ctx.save();
  const grad = ctx.createLinearGradient(0, barY, W, barY);
  grad.addColorStop(0, 'rgba(5, 6, 13, 0.86)');
  grad.addColorStop(1, 'rgba(11, 14, 26, 0.55)');
  ctx.fillStyle = grad;
  ctx.fillRect(Math.round(W * 0.05), barY, Math.round(W * 0.90), barH);
  ctx.fillStyle = '#00e5ff';
  ctx.fillRect(Math.round(W * 0.05), barY, Math.max(4, Math.round(W * 0.012)), barH);

  // Layer 3 (caption / text drawn with Canvas2D, evoking the subs.py / cards.py replacement).
  const fontPx = Math.round(H * 0.027);
  ctx.font = `700 ${fontPx}px "Segoe UI", Arial, sans-serif`;
  ctx.textBaseline = 'middle';
  const x = Math.round(W * 0.09);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('BROWSER RENDER TEST', x, barY + barH * 0.36);
  ctx.font = `500 ${Math.round(fontPx * 0.78)}px "Segoe UI", Arial, sans-serif`;
  ctx.fillStyle = '#9fb0c8';
  ctx.fillText(`Canvas caption  |  ${t.toFixed(2)}s / ${duration.toFixed(1)}s`, x, barY + barH * 0.68);

  // A simple moving progress rule.
  const p = duration > 0 ? Math.min(1, t / duration) : 0;
  ctx.fillStyle = 'rgba(255, 43, 214, 0.9)';
  ctx.fillRect(Math.round(W * 0.05), barY + barH - Math.round(H * 0.008), Math.round(W * 0.90 * p), Math.max(3, Math.round(H * 0.006)));
  ctx.restore();
}

async function runExport(opts = {}) {
  const cfg = {
    fixture: '/fixtures/sample-1080x1920.mp4',
    file: null,
    width: 1080, height: 1920, fps: 30,
    videoBitrate: 8_000_000, audioBitrate: 128_000,
    hardwareAcceleration: 'no-preference',
    outName: 'spike-export.mp4',
    ...opts,
  };
  log('export: start', cfg.fixture, `${cfg.width}x${cfg.height}@${cfg.fps}`, `${(cfg.videoBitrate / 1e6).toFixed(1)} Mbps`, cfg.hardwareAcceleration);
  const tAll = performance.now();

  // Input bytes: fixture fetch or caller-supplied File/Blob.
  let blob = cfg.file;
  if (!blob) {
    const r = await fetch(cfg.fixture);
    if (!r.ok) throw new Error(`fixture fetch failed: ${r.status}`);
    blob = await r.blob();
  }
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const fmt = await input.getFormat();
  const videoTrack = await input.getPrimaryVideoTrack();
  const audioTrack = await input.getPrimaryAudioTrack();
  const duration = await input.computeDuration();
  const canDecode = videoTrack ? await videoTrack.canDecode() : false;
  log(`export: input ${fmt.name} ${blob.size} bytes, ${duration.toFixed(2)}s, video=${videoTrack ? await videoTrack.getCodec() : 'none'} (canDecode=${canDecode}), audio=${audioTrack ? await audioTrack.getCodec() : 'none'}`);
  if (!videoTrack) throw new Error('no video track in input');

  const W = cfg.width, H = cfg.height;
  const outCanvas = new OffscreenCanvas(W, H);
  const ctx = outCanvas.getContext('2d', { alpha: false });

  // OPFS destination, streamed through Mediabunny's StreamTarget (no whole file in RAM).
  const root = await navigator.storage.getDirectory();
  const fileHandle = await root.getFileHandle(cfg.outName, { create: true });
  const writable = await fileHandle.createWritable();
  let bytesWritten = 0;
  const target = new StreamTarget(writable, { chunked: true });
  target.on('write', ({ start, end }) => { bytesWritten = Math.max(bytesWritten, end); });

  let encoderConfig = null;
  const videoSource = new CanvasSource(outCanvas, {
    codec: 'avc',
    quality: new Quality({ bitrate: cfg.videoBitrate }),
    keyFrameInterval: 2,
    hardwareAcceleration: cfg.hardwareAcceleration,
    latencyMode: 'quality',
    onEncoderConfig: c => { encoderConfig = c; },
  });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  output.addVideoTrack(videoSource, { frameRate: cfg.fps });

  let audioSource = null;
  if (audioTrack) {
    audioSource = new AudioBufferSource(
      { codec: 'aac', quality: new Quality({ bitrate: cfg.audioBitrate }) },
      { startTimestamp: 0 },
    );
    output.addAudioTrack(audioSource);
  }

  const tStart = performance.now();
  await output.start();
  const tStarted = performance.now();

  // Audio: decode all buffers, then encode/mux them.
  let audioChunks = 0, audioSamples = 0, audioMs = 0;
  if (audioSource) {
    const ta = performance.now();
    const audioSink = new AudioBufferSink(audioTrack);
    for await (const wrapped of audioSink.buffers(0, duration)) {
      await audioSource.add(wrapped.buffer);
      audioChunks++;
      audioSamples += wrapped.buffer.length;
    }
    audioMs = performance.now() - ta;
    log(`export: audio ${audioChunks} buffers, ${audioSamples} samples in ${audioMs.toFixed(0)} ms`);
  }

  // Video: decode with CanvasSink (WebCodecs), composite, encode, mux, stream to OPFS.
  const sink = new CanvasSink(videoTrack, { width: W, height: H, fit: 'cover', poolSize: 2 });
  const tv0 = performance.now();
  let frames = 0, firstTs = null, lastTs = 0, progressAt = 0;
  for await (const wrapped of sink.canvases(0, duration)) {
    if (firstTs === null) firstTs = wrapped.timestamp;
    const t = wrapped.timestamp - firstTs;
    drawComposite(ctx, wrapped.canvas, W, H, t, duration);
    await videoSource.add(t, 1 / cfg.fps);
    frames++;
    lastTs = t;
    if (frames === 1 || performance.now() - progressAt > 500) {
      progressAt = performance.now();
      setProgress('export', frames, Math.max(1, Math.round(duration * cfg.fps)), 'frames');
    }
  }
  const videoMs = performance.now() - tv0;
  const tf0 = performance.now();
  await output.finalize();
  try { await writable.close(); } catch (e) { /* StreamTarget may already have closed it */ }
  const finalizeMs = performance.now() - tf0;
  const totalMs = performance.now() - tAll;

  const outFile = await fileHandle.getFile();
  lastExport = {
    ok: true,
    input: { bytes: blob.size, duration, container: fmt.name, videoCodec: await videoTrack.getCodec(), audioCodec: audioTrack ? await audioTrack.getCodec() : null },
    settings: { width: W, height: H, fps: cfg.fps, videoBitrate: cfg.videoBitrate, audioBitrate: audioTrack ? cfg.audioBitrate : null, hardwareAcceleration: cfg.hardwareAcceleration, keyFrameInterval: 2 },
    encoderConfig,
    frames, firstTimestamp: 0, lastFrameTimestamp: lastTs,
    timings: { startMs: tStarted - tStart, audioMs, videoMs, finalizeMs, totalMs },
    speed: { fps: frames / (videoMs / 1000), realtimeFactor: duration / (totalMs / 1000), videoRealtimeFactor: duration / (videoMs / 1000) },
    output: { bytes: outFile.size, name: cfg.outName, chunksSeen: bytesWritten > 0 },
    audio: { chunks: audioChunks, samples: audioSamples },
  };
  setProgress('export', 1, 1, 'done');
  log(`export: done ${frames} frames in ${(totalMs / 1000).toFixed(2)}s (${(frames / (videoMs / 1000)).toFixed(1)} fps, ${(duration / (totalMs / 1000)).toFixed(2)}x realtime), ${outFile.size} bytes`);
  log('export: encoder config', encoderConfig);
  input.dispose?.();
  return lastExport;
}

async function getOutputBytes(name = 'spike-export.mp4') {
  const root = await navigator.storage.getDirectory();
  const fh = await root.getFileHandle(name);
  const file = await fh.getFile();
  return new Uint8Array(await file.arrayBuffer());
}

async function getOutputBase64(name = 'spike-export.mp4') {
  const bytes = await getOutputBytes(name);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

// ---- Whisper (transformers.js worker) -------------------------------------------------------

function parsePcm16Wav(buf) {
  const dv = new DataView(buf);
  const tag = (o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let off = 12, fmt = null, dataOff = -1, dataLen = 0;
  while (off + 8 <= dv.byteLength) {
    const id = tag(off), size = dv.getUint32(off + 4, true);
    if (id === 'fmt ') fmt = { format: dv.getUint16(off + 8, true), channels: dv.getUint16(off + 10, true), sampleRate: dv.getUint32(off + 12, true), bits: dv.getUint16(off + 22, true) };
    if (id === 'data') { dataOff = off + 8; dataLen = Math.min(size, dv.byteLength - dataOff); break; }
    off += 8 + size + (size % 2);
  }
  if (!fmt || dataOff < 0) throw new Error('WAV missing fmt/data');
  if (fmt.format !== 1 || fmt.bits !== 16) throw new Error(`unsupported WAV format ${fmt.format}/${fmt.bits}bit`);
  const frames = Math.floor(dataLen / (2 * fmt.channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = dv.getInt16(dataOff + i * 2 * fmt.channels, true) / 32768;
  return { samples: out, sampleRate: fmt.sampleRate, channels: fmt.channels, duration: frames / fmt.sampleRate };
}

async function loadSpeechFixture(url = '/fixtures/speech-60s.wav') {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`speech fixture fetch failed: ${r.status}`);
  const parsed = parsePcm16Wav(await r.arrayBuffer());
  if (parsed.sampleRate !== 16000 || parsed.channels !== 1) throw new Error(`expected 16 kHz mono WAV, got ${parsed.sampleRate}/${parsed.channels}`);
  return parsed;
}

function ensureWorker() {
  if (whisperWorker) return whisperWorker;
  whisperWorker = new Worker('/whisper-worker.js', { type: 'module' });
  whisperWorker.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'progress') {
      setProgress('whisper', m.progress || 0, 1, m.label || '');
      if (m.log) { log('whisper: ' + m.log); if (m.type === 'progress' && m.log.startsWith('model')) console.log('whisper:', m.log); }
      if (m.status && m.file) console.debug(`[whisper ${m.status}] ${m.file} ${m.pct || ''}`);
    } else if (m.type === 'log') {
      log('whisper: ' + m.log);
      console.log('whisper:', m.log);
    } else if (m.type === 'result' || m.type === 'error') {
      const pending = whisperWorker._pending;
      whisperWorker._pending = null;
      if (m.type === 'error') pending?.reject(new Error(m.error));
      else pending?.resolve(m.result);
    }
  });
  whisperWorker.addEventListener('error', (ev) => {
    const pending = whisperWorker._pending;
    whisperWorker._pending = null;
    pending?.reject(new Error(ev.message || 'worker error'));
  });
  return whisperWorker;
}

async function runWhisper(opts = {}) {
  const cfg = {
    model: 'Xenova/whisper-base.en',
    device: 'webgpu',
    dtype: 'fp16',
    wordTimestamps: true,
    audio: null,
    audioDuration: null,
    fixture: '/fixtures/speech-60s.wav',
    ...opts,
  };
  log(`whisper: run ${cfg.model} device=${cfg.device} dtype=${cfg.dtype}`);
  let audio = cfg.audio, audioDuration = cfg.audioDuration;
  if (!audio) {
    const parsed = await loadSpeechFixture(cfg.fixture);
    audio = parsed.samples; audioDuration = parsed.duration;
  }
  const w = ensureWorker();
  const result = await new Promise((resolve, reject) => {
    w._pending = { resolve, reject };
    w.postMessage({
      type: 'run', model: cfg.model, device: cfg.device, dtype: cfg.dtype,
      wordTimestamps: cfg.wordTimestamps, audio, audioDuration,
    }, [audio.buffer]);
  });
  lastWhisper = result;
  log(`whisper: done ${cfg.model} ${cfg.device} load=${(result.timings.loadMs / 1000).toFixed(1)}s transcribe=${(result.timings.transcribeMs / 1000).toFixed(1)}s rtf=${result.speed.realtimeFactor.toFixed(2)}x chunks=${result.chunks}`);
  return result;
}

function setProgress(kind, a, b, label) {
  const el = document.querySelector(`[data-progress="${kind}"]`);
  if (!el) return;
  const pct = b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0;
  el.textContent = `${kind}: ${pct}% ${label || ''}`;
  const bar = el.querySelector('i');
  if (bar) bar.style.width = pct + '%';
}

window.SPIKE = {
  envInfo, runExport, runWhisper, getOutputBytes, getOutputBase64,
  getState: () => ({ log: logLines.slice(), lastExport, lastWhisper }),
  ready: true,
};

// ---- Page wiring (only when opened in a browser tab) ---------------------------------------
if (typeof document !== 'undefined') {
  const $ = (s) => document.querySelector(s);
  const show = (id, obj) => { const el = $(id); if (el) el.textContent = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2); };
  (async () => {
    const info = await envInfo();
    show('#env', info);
    const sel = $('#w-model');
    if (sel) sel.innerHTML = ['Xenova/whisper-tiny.en', 'Xenova/whisper-base.en', 'Xenova/whisper-small.en', 'onnx-community/whisper-base.en'].map(m => `<option ${m === 'Xenova/whisper-base.en' ? 'selected' : ''}>${m}</option>`).join('');
  })();
  $('#run-export')?.addEventListener('click', async () => {
    try {
      const fileInput = $('#export-file');
      const res = await runExport({
        file: fileInput?.files?.[0] || null,
        hardwareAcceleration: $('#hw')?.value || 'no-preference',
      });
      show('#export-result', res);
      const bytes = await getOutputBytes();
      const blob = new Blob([bytes], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);
      const v = $('#export-video'); if (v) { v.src = url; v.hidden = false; }
      const dl = $('#export-download'); if (dl) { dl.href = url; dl.download = 'spike-export.mp4'; dl.hidden = false; }
    } catch (e) { console.error(e); log('export error: ' + e); show('#export-result', { error: String(e), stack: e?.stack }); }
  });
  $('#run-whisper')?.addEventListener('click', async () => {
    try {
      const res = await runWhisper({
        model: $('#w-model')?.value || 'Xenova/whisper-base.en',
        device: $('#w-device')?.value || 'webgpu',
        dtype: $('#w-dtype')?.value || 'fp16',
      });
      show('#whisper-result', res);
    } catch (e) { console.error(e); log('whisper error: ' + e); show('#whisper-result', { error: String(e), stack: e?.stack }); }
  });
}
