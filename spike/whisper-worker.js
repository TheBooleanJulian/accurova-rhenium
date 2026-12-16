// Whisper transcription worker for the Phase 0 spike (transformers.js, WebGPU or WASM).
import { pipeline, env } from '/vendor/transformers.js';

let lastPost = 0;
function post(msg) { self.postMessage(msg); }

self.onmessage = async (ev) => {
  const m = ev.data;
  if (!m || m.type !== 'run') return;
  try {
    const tLoad = performance.now();
    post({ type: 'log', log: `worker start ${m.model} device=${m.device} dtype=${m.dtype}` });
    post({ type: 'log', log: `gpu in worker: ${!!self.navigator?.gpu}` });
    let lastPct = -1;
    const transcriber = await pipeline('automatic-speech-recognition', m.model, {
      device: m.device,
      dtype: m.dtype,
      progress_callback: (p) => {
        // Downloads/initialisation: throttle UI messages.
        const now = performance.now();
        if (now - lastPost < 250) return;
        lastPost = now;
        const label = `${p.status || ''} ${p.file || p.name || ''} ${typeof p.progress === 'number' ? Math.round(p.progress) + '%' : ''}`.trim();
        if (!self._seenDebug) self._seenDebug = new Set();
        const dbgKey = `${p.status}|${p.file || p.name || ''}`;
        if (!self._seenDebug.has(dbgKey)) { self._seenDebug.add(dbgKey); post({ type: 'log', log: label }); }
        post({ type: 'progress', progress: typeof p.progress === 'number' ? p.progress / 100 : 0, label });
      },
    });
    const loadMs = performance.now() - tLoad;
    post({ type: 'progress', progress: 1, label: 'model loaded — transcribing', log: `model loaded in ${(loadMs / 1000).toFixed(1)}s` });
    post({ type: 'log', log: `calling transcriber: ${m.audio?.length ?? m.audio?.byteLength} samples, duration ${m.audioDuration}s` });

    const audio = m.audio instanceof Float32Array ? m.audio : new Float32Array(m.audio);
    const tTx = performance.now();
    const output = await transcriber(audio, {
      return_timestamps: m.wordTimestamps ? 'word' : true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    const transcribeMs = performance.now() - tTx;
    const chunks = Array.isArray(output.chunks) ? output.chunks : [];
    const words = chunks.filter(c => Array.isArray(c.timestamp) && c.timestamp.length === 2 && typeof c.timestamp[0] === 'number').length;
    const result = {
      ok: true,
      model: m.model,
      device: m.device,
      dtype: m.dtype,
      audioDuration: m.audioDuration,
      timings: { loadMs, transcribeMs, totalMs: loadMs + transcribeMs },
      speed: {
        realtimeFactor: m.audioDuration / (transcribeMs / 1000),
        audioSecondsPerSecond: m.audioDuration / (transcribeMs / 1000),
        transcribeSecondsPerAudioMinute: (transcribeMs / 1000) / (m.audioDuration / 60),
      },
      text: output.text,
      chunks: chunks.length,
      wordTimestamps: m.wordTimestamps,
      wordChunks: words,
      chunksSample: chunks.slice(0, 10),
      backend: { crossOriginIsolated: self.crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined' },
    };
    post({ type: 'result', result });
  } catch (e) {
    post({ type: 'error', error: String(e?.stack || e) });
  }
};
