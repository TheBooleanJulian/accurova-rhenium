// Browser capability detection for the browser-only app. No DOM assumptions beyond feature checks.

export function capabilityChecks(env = globalThis) {
  const nav = env.navigator || {};
  const coi = !!env.crossOriginIsolated;
  const has = (name) => typeof env[name] !== 'undefined';
  const fsAccess = typeof env.showOpenFilePicker === 'function' && typeof env.showDirectoryPicker === 'function';
  return [
    { id: 'secure', label: 'Secure page', required: true, ok: env.isSecureContext !== false,
      detail: 'Rhenium keeps your projects on this device and needs a secure (https or localhost) page.',
      fix: 'Open https://rhenium.accurova.com in Chrome or Edge.' },
    { id: 'opfs', label: 'On-device storage', required: true,
      ok: !!(nav.storage && typeof nav.storage.getDirectory === 'function'),
      detail: 'Projects, edits and exports are stored in this browser (OPFS); nothing is uploaded.',
      fix: 'Use a current Chrome or Edge desktop browser (Firefox 111+ and Safari 16.4+ also work).' },
    { id: 'idb', label: 'Saved file references', required: true, ok: has('indexedDB'),
      detail: 'Remembers which file on your PC belongs to each project between visits.',
      fix: 'Turn off private/incognito mode or use a current desktop browser.' },
    { id: 'workers', label: 'Background processing', required: true, ok: has('Worker'),
      detail: 'Transcription and rendering run in background workers so the page stays responsive.',
      fix: 'Use a current desktop browser.' },
    { id: 'webcodecs', label: 'Video decoding and encoding (WebCodecs)', required: true,
      ok: has('VideoDecoder') && has('VideoEncoder'),
      detail: 'Used to decode your footage and encode the finished video in the browser. No ffmpeg install needed.',
      fix: 'Use Chrome or Edge 116+ on a desktop computer (or Safari 17+). On Firefox, update to 130+.' },
    { id: 'wasm', label: 'WebAssembly', required: true, ok: has('WebAssembly'),
      detail: 'Runs the fallback media and transcription engines.', fix: 'Use a current desktop browser.' },
    { id: 'file-access', label: 'File system access', required: false, ok: fsAccess,
      detail: fsAccess
        ? 'You can pick folders and files once; the app remembers them between visits.'
        : 'Your browser uses the standard file picker. After reloading, you may need to pick your files again (they are matched by name and size).',
      fix: 'For the smoothest experience use Chrome or Edge on desktop.' },
    { id: 'audio-webcodecs', label: 'Audio encoding (WebCodecs)', required: false,
      ok: has('AudioEncoder') && has('AudioDecoder'),
      detail: 'Encodes the finished audio track (AAC).', fix: 'Use a current Chrome or Edge desktop browser.' },
    { id: 'webgpu', label: 'WebGPU (faster transcription)', required: false,
      ok: !!nav.gpu, detail: 'Speeds up Whisper transcription. CPU fallback is available.',
      fix: 'Optional: update your browser or graphics driver, or continue with the slower CPU mode.' },
    { id: 'threads', label: 'Multithreaded processing', required: false,
      ok: coi && typeof env.SharedArrayBuffer !== 'undefined',
      detail: 'Speeds up transcoding and transcription.',
      fix: 'Optional: the app will still run, just slower.' },
  ];
}

// Returns {ok, level, checks, blockers, warnings, notes} without touching DOM.
export function classifyCapabilities(checks) {
  const blockers = checks.filter(c => c.required && !c.ok);
  const warnings = checks.filter(c => !c.required && !c.ok);
  return {
    checks,
    ok: blockers.length === 0,
    blockers,
    warnings,
    level: blockers.length ? 'blocked' : warnings.length ? 'warn' : 'ok',
  };
}

export function detectCapabilities(env = globalThis) {
  return classifyCapabilities(capabilityChecks(env));
}

export const CHECK_IDS = ['secure', 'opfs', 'idb', 'workers', 'webcodecs', 'wasm', 'file-access', 'audio-webcodecs', 'webgpu', 'threads'];

export function plainSummary(result) {
  if (!result.ok) return {
    title: 'This browser can’t run Rhenium yet',
    body: `Missing: ${result.blockers.map(c => c.label).join(', ')}. Use a current desktop version of Chrome or Edge; nothing needs to be installed.`,
  };
  if (result.warnings.length) return {
    title: 'Ready — with a few optional features off',
    body: `${result.warnings.map(c => c.label).join(', ')} missing. Everything still works; some jobs may be slower or ask you to pick files again after reloading.`,
  };
  return { title: 'This browser is ready', body: 'Everything Rhenium needs is available on this device.' };
}
