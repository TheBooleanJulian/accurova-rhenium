// Picking footage and plain-language validation. Uses the File System Access API when available (remembers
// handles) and falls back to <input type="file"> on other browsers.

export const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mts', 'm2ts', '3gp'];
export const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif'];
export const AUDIO_EXTS = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'];

export function baseName(p) { return String(p || '').split(/[\\/]/).pop(); }
export function extOf(name) { return (String(name || '').match(/\.([A-Za-z0-9]+)$/) || [])[1]?.toLowerCase() || ''; }
export function humanSize(bytes) {
  if (bytes == null || isNaN(bytes)) return '';
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  if (bytes >= 1e3) return Math.round(bytes / 1e3) + ' KB';
  return Math.max(1, Math.round(bytes)) + ' B';
}
export function humanDuration(sec) {
  if (sec == null || isNaN(sec)) return '';
  const m = Math.floor(sec / 60), s = Math.round(sec - m * 60);
  return m ? `${m} min ${s ? s + ' s' : ''}`.trim() : `${s} s`;
}

export function hasFileSystemAccess(env = globalThis) {
  return typeof env.showOpenFilePicker === 'function' && typeof env.showDirectoryPicker === 'function';
}

export function isVideoName(name) { return VIDEO_EXTS.includes(extOf(name)); }
export function isImageName(name) { return IMAGE_EXTS.includes(extOf(name)); }
export function isAudioName(name) { return AUDIO_EXTS.includes(extOf(name)); }

// Accepts [{name,size,type,file?,handle?}]. Returns plain messages (never raw errors).
export function validatePicked(kind, files) {
  const items = (files || []).filter(Boolean).map(f => ({
    name: f.name || f.handle?.name || f.file?.name || 'file',
    size: f.size ?? f.handle?.size ?? f.file?.size ?? null,
    type: f.type || f.file?.type || '',
    file: f.file || null, handle: f.handle || null,
  }));
  const videos = items.filter(f => isVideoName(f.name));
  const images = items.filter(f => isImageName(f.name));
  const audio = items.filter(f => isAudioName(f.name));
  const unknown = items.filter(f => !isVideoName(f.name) && !isImageName(f.name) && !isAudioName(f.name));
  const warnings = [];
  let media = [], ok = true, summary = '';
  if (kind === 'photo-recap') {
    media = images.map(f => ({ ...f, role: 'photo' }));
    if (images.length < 2) {
      ok = false;
      return { ok, media, summary: '', messages: [{ kind: 'error', title: 'Add at least two photos', body: 'Choose a folder of photos or select several image files (JPG, PNG, WebP, HEIC).' }] };
    }
    summary = `${images.length} photo${images.length === 1 ? '' : 's'} — looks good`;
    if (videos.length) warnings.push({ kind: 'warn', title: 'Video files will be ignored', body: `${videos.length} video file${videos.length === 1 ? '' : 's'} in the folder won’t be used for a photo recap.` });
  } else if (kind === 'interview' || kind === 'presentation') {
    media = videos.map((f, i) => ({ ...f, role: i === 0 ? 'main' : 'extra' }));
    if (!videos.length) {
      ok = false;
      return { ok, media, summary: '', messages: [{ kind: 'error', title: 'Choose a video recording', body: 'Pick the interview or talk recording (MP4, MOV, WebM and most camera files).' }] };
    }
    summary = `${videos.length} recording${videos.length === 1 ? '' : 's'} — ${humanSize(videos.reduce((n, f) => n + (f.size || 0), 0)) || 'ready'}`;
    if (videos.length > 1) warnings.push({ kind: 'warn', title: `Using “${videos[0].name}” as the main recording`, body: 'The other files stay in the project as extra clips.' });
  } else {
    media = [...videos.map((f, i) => ({ ...f, role: i === 0 ? 'main' : 'clip' })), ...images.map(f => ({ ...f, role: 'photo' }))];
    if (!media.length) {
      ok = false;
      return { ok, media, summary: '', messages: [{ kind: 'error', title: 'Choose footage', body: 'Pick at least one video or photo to build a branded reel from.' }] };
    }
    summary = `${media.length} file${media.length === 1 ? '' : 's'} — looks good`;
  }
  if (unknown.length) warnings.push({ kind: 'warn', title: `${unknown.length} file${unknown.length === 1 ? '' : 's'} skipped`, body: `${unknown.slice(0, 3).map(f => baseName(f.name)).join(', ')}${unknown.length > 3 ? '…' : ''} — not a supported video or photo.` });
  const big = media.filter(f => (f.size || 0) > 2e9);
  if (big.length) warnings.push({ kind: 'warn', title: 'Large files will use a lighter copy', body: `${big.length} file${big.length === 1 ? ' is' : 's are'} over 2 GB. Rhenium will make a smaller proxy first so editing stays smooth.` });
  const odd = media.filter(f => ['mov', 'mkv', 'avi', 'mts', 'm2ts', 'heic', 'heif'].includes(extOf(f.name)));
  if (odd.length) warnings.push({ kind: 'info', title: 'Some formats need converting first', body: `${odd.slice(0, 3).map(f => baseName(f.name)).join(', ')} may not play directly in the browser; Rhenium will convert ${odd.length === 1 ? 'it' : 'them'} to a working copy automatically.` });
  return { ok, media, summary, messages: warnings };
}

// Normalize picker results to [{name,size,type,file,handle}].
export function normalizePicked(items) {
  return (items || []).filter(Boolean).map(x => ({
    name: x.name || x.handle?.name || x.file?.name || 'file',
    size: x.size ?? x.handle?.size ?? x.file?.size ?? null,
    type: x.type || x.file?.type || '',
    file: x.file || null,
    handle: x.handle || null,
  }));
}

async function filesFromDirectoryHandle(dirHandle, accept) {
  const out = [];
  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind === 'file') {
      const acceptFn = accept || (() => true);
      if (!acceptFn(name)) continue;
      const file = await handle.getFile();
      out.push({ name, size: file.size, type: file.type, file, handle });
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return out;
}

function inputPick({ accept = '', multiple = true, directory = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (multiple) input.multiple = true;
    if (accept) input.accept = accept;
    if (directory) { input.webkitdirectory = true; }
    input.style.position = 'fixed'; input.style.left = '-9999px';
    document.body.append(input);
    let done = false;
    const finish = (files) => { if (done) return; done = true; input.remove(); resolve(files); };
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []).map(f => ({ name: f.name, size: f.size, type: f.type, file: f, handle: null }));
      finish(files);
    });
    input.addEventListener('cancel', () => finish([]));
    input.click();
  });
}

// Must be called from a user gesture. Returns {ok, files, cancelled, method, message}.
export async function pickFootage(kind, { env = globalThis, folder = false } = {}) {
  const wantImages = kind === 'photo-recap';
  const acceptExts = wantImages ? IMAGE_EXTS : (kind === 'reel' ? [...VIDEO_EXTS, ...IMAGE_EXTS] : VIDEO_EXTS);
  const accept = acceptExts.map(e => '.' + e).join(',');
  const isAccepted = (name) => acceptExts.includes(extOf(name));
  if (hasFileSystemAccess(env)) {
    try {
      if (folder && wantImages && typeof env.showDirectoryPicker === 'function') {
        const dir = await env.showDirectoryPicker({ mode: 'read', id: 'rhenium-footage' });
        const files = await filesFromDirectoryHandle(dir, isAccepted);
        return { ok: true, files, cancelled: false, method: 'directory-handle' };
      }
      const handles = await env.showOpenFilePicker({
        multiple: true,
        types: [{ description: wantImages ? 'Photos' : 'Videos and photos', accept: { [wantImages ? 'image/*' : 'video/*']: acceptExts.map(e => '.' + e) } }],
        excludeAcceptAllOption: false,
      });
      const files = [];
      for (const handle of handles) {
        const file = await handle.getFile();
        files.push({ name: handle.name, size: file.size, type: file.type, file, handle });
      }
      return { ok: true, files, cancelled: false, method: 'file-handles' };
    } catch (e) {
      if (e && (e.name === 'AbortError' || e.name === 'NotAllowedError')) {
        if (e.name === 'AbortError') return { ok: true, files: [], cancelled: true, method: 'file-handles' };
        return { ok: false, files: [], cancelled: false, method: 'file-handles', message: 'Your browser blocked the file picker. Click the button again and allow access, or use “Choose files”.' };
      }
      // Fall through to the standard input picker.
    }
  }
  const files = await inputPick({ accept, multiple: true, directory: folder && wantImages });
  if (!files.length) return { ok: true, files: [], cancelled: true, method: 'input' };
  return { ok: true, files, cancelled: false, method: 'input' };
}

// Re-pick missing media for an existing project (same picker; matches by name + size later).
export async function pickAnyFiles({ env = globalThis } = {}) {
  if (hasFileSystemAccess(env)) {
    try {
      const handles = await env.showOpenFilePicker({ multiple: true });
      const files = [];
      for (const handle of handles) {
        const file = await handle.getFile();
        files.push({ name: handle.name, size: file.size, type: file.type, file, handle });
      }
      return { ok: true, files, cancelled: false, method: 'file-handles' };
    } catch (e) {
      if (e && e.name === 'AbortError') return { ok: true, files: [], cancelled: true, method: 'file-handles' };
    }
  }
  const files = await inputPick({ multiple: true });
  if (!files.length) return { ok: true, files: [], cancelled: true, method: 'input' };
  return { ok: true, files, cancelled: false, method: 'input' };
}
