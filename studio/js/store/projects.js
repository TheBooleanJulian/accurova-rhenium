// Browser projects: OPFS files (preset.json, meta.json, notes.md) + media referenced by handle.
// Pure bundle/validation helpers stay importable in Node; OPFS/IndexedDB parts are injected or default.

import { validProjectName } from './vfs.js';
import { deleteProjectRefs, getMediaRef, putMediaRef, resolveMediaRef } from './handles.js';

export const KINDS = ['interview', 'presentation', 'photo-recap', 'reel'];
export const KIND_LABELS = {
  interview: 'Interview',
  presentation: 'Presentation or talk',
  'photo-recap': 'Photo recap',
  reel: 'Branded reel',
};

export class ProjectExistsError extends Error {
  constructor(name) { super(`A project named "${name}" already exists on this device.`); this.name = 'ProjectExistsError'; this.code = 'EXISTS'; }
}

export function defaultPreset(kind, name, options = {}, media = []) {
  const aspect = options.destination === 'youtube' || options.destination === 'linkedin' ? '16:9'
    : options.destination === 'square' ? '1:1' : '9:16';
  if (kind === 'interview' || kind === 'presentation') {
    return {
      format: kind,
      name,
      video: media[0] ? media[0].name : '',
      transcript: '',
      output: { aspect, fps: 30, focus: [0.5, 0.4], zoom: 1, rotate: 0 },
      grade: { exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0, denoise: 0 },
      audio: { denoise: 'off', voice: 'off' },
      export: { short_side: 1080, fps: 30, quality: 'high', codec: 'h264', max_mbps: null, audio_kbps: 192, loudness: -14, file: '' },
      clip: { start: 0 },
      trim: { mode: 'words', max_gap: 0.6, lead: 0.12, tail: 0.22, fillers: true },
      cuts: [],
      punch: kind === 'interview' ? { mode: 'alternate', scale: 1.12, min_seg: 1.2 } : { mode: 'off' },
      captions: { mode: kind === 'interview' ? 'words' : 'lines' },
      intro: { title: '', subtitle: '', dur: 3 },
      lower_thirds: [],
      titles: [],
      texts: [],
      broll: [],
      music: { file: '', db: -24, duck: true, start: 0 },
      end: { lines: ['Thanks for watching'], handle: '@accurova', dur: 3 },
      _browser: { version: 1, options },
    };
  }
  if (kind === 'photo-recap') {
    return {
      format: 'reel',
      name,
      app_kind: 'photo-recap',
      output: { aspect: '9:16', fps: 30 },
      music: { file: '', db: -18 },
      end: { lines: ['Thanks for watching'], handle: '@accurova', dur: 2.5 },
      _browser: { version: 1, options },
    };
  }
  return {
    format: 'reel',
    name,
    video: media[0] ? media[0].name : '',
    output: { aspect, fps: 30 },
    captions: { mode: 'words' },
    grade: { exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0 },
    _browser: { version: 1, options },
  };
}

export function normalizeKind(kind, preset) {
  if (KINDS.includes(kind)) return kind;
  if (preset && preset.format === 'interview') return 'interview';
  if (preset && preset.format === 'presentation') return 'presentation';
  if (preset && preset.app_kind === 'photo-recap') return 'photo-recap';
  return 'reel';
}

export function isValidKind(kind) { return KINDS.includes(kind); }

export function sanitizeMediaMeta(list) {
  return (Array.isArray(list) ? list : []).filter(m => m && typeof m === 'object').map((m, i) => ({
    id: String(m.id || `m${i + 1}`),
    role: String(m.role || 'source'),
    name: String(m.name || 'media').split(/[\\/]/).pop(),
    size: typeof m.size === 'number' ? m.size : null,
    type: String(m.type || ''),
    linked: m.linked !== false,
  }));
}

// Pure: match picked files to media entries by base name (case-insensitive) + exact size, like studio.py find_media.
export function matchMediaFiles(media, pickedFiles) {
  const entries = Array.isArray(media) ? media : [];
  const files = Array.isArray(pickedFiles) ? pickedFiles : [];
  const fixed = [];
  const missing = [];
  const used = new Set();
  for (const m of entries) {
    const hit = files.find((f, idx) => !used.has(idx) && baseName(f.name).toLowerCase() === baseName(m.name).toLowerCase()
      && (m.size == null || f.size == null || f.size === m.size));
    if (hit) { used.add(files.indexOf(hit)); fixed.push({ media: m, picked: hit }); }
    else missing.push(m);
  }
  return { fixed, missing };
}

export function baseName(p) { return String(p || '').split(/[\\/]/).pop(); }

export function bundleFromParts({ name, kind, preset, notes = '', meta = null }) {
  const detail = meta || {};
  const media = (detail.media || []).map(m => ({ path: m.name, size: m.size ?? null }));
  const b = {
    v: 1, name, kind: normalizeKind(kind, preset),
    preset: typeof preset === 'string' ? preset : JSON.stringify(preset, null, 2) + '\n',
    notes: String(notes || ''), transcript: null, media,
  };
  return {
    format: 'rhenium-project', v: 1, exportedAt: new Date().toISOString(),
    bundle: b,
    meta: {
      v: 1, name, title: detail.title || name, kind: b.kind,
      createdAt: detail.createdAt || '', updatedAt: detail.updatedAt || '',
      options: detail.options || {}, media: sanitizeMediaMeta(detail.media || []),
    },
  };
}

// Accepts our export wrapper, a raw bundle, or an object with .bundle; returns normalized project input.
export function parseProjectFile(input) {
  let obj = input;
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj); } catch { throw new Error('This project file is not valid JSON.'); }
  }
  if (!obj || typeof obj !== 'object') throw new Error('This project file is empty or not a Rhenium project.');
  const wrapper = obj.format === 'rhenium-project' ? obj : null;
  const bundle = wrapper ? obj.bundle : (obj.bundle && typeof obj.bundle === 'object' ? obj.bundle : obj);
  if (!bundle || bundle.v !== 1) throw new Error('Unsupported project file version.');
  const name = bundle.name;
  if (!validProjectName(name)) throw new Error('This project file has an invalid project name.');
  let preset;
  try { preset = typeof bundle.preset === 'string' ? JSON.parse(bundle.preset) : bundle.preset; }
  catch { throw new Error('This project file is damaged (preset is not valid JSON).'); }
  if (!preset || typeof preset !== 'object') throw new Error('This project file has no preset.');
  const metaIn = wrapper && obj.meta && typeof obj.meta === 'object' ? obj.meta : {};
  const kind = normalizeKind(metaIn.kind || bundle.kind, preset);
  const meta = {
    v: 1, name, title: String(metaIn.title || name), kind,
    createdAt: String(metaIn.createdAt || ''),
    updatedAt: String(metaIn.updatedAt || ''),
    options: metaIn.options && typeof metaIn.options === 'object' ? metaIn.options : {},
    media: sanitizeMediaMeta(metaIn.media || (Array.isArray(bundle.media) ? bundle.media.map((m, i) => ({
      id: `m${i + 1}`, name: m.path || m.name, size: m.size, role: 'source', linked: false,
    })) : [])).map(m => ({ ...m, linked: false })),
  };
  return { name, kind, preset, notes: String(bundle.notes || ''), meta };
}

// ---- OPFS / IndexedDB operations --------------------------------------------------------------

export async function createProject(vfs, { name, title, kind, options = {}, media = [] }, { put = putMediaRef } = {}) {
  if (!isValidKind(kind)) throw new Error(`Unknown project type: ${kind}`);
  if (!validProjectName(name)) throw new Error('Project names can use letters, numbers, dots, dashes and underscores (up to 80 characters, starting with a letter or number).');
  if (await vfs.existsProject(name)) throw new ProjectExistsError(name);
  await vfs.createProjectDir(name);
  try {
    const now = new Date().toISOString();
    const mediaMeta = [];
    for (let i = 0; i < media.length; i++) {
      const item = media[i];
      const id = `m${i + 1}`;
      const file = item.file || null;
      const handle = item.handle || null;
      const meta = {
        id, role: item.role || 'source',
        name: item.name || handle?.name || file?.name || `media-${id}`,
        size: item.size ?? handle?.size ?? file?.size ?? null,
        type: item.type || file?.type || '',
        linked: true,
      };
      if (!handle && !file) throw new Error(`No file was provided for ${meta.name}.`);
      await put(name, id, { name: meta.name, size: meta.size, type: meta.type, role: meta.role, ...(handle ? { handle } : { file }) });
      mediaMeta.push(meta);
    }
    const meta = { v: 1, name, title: String(title || name), kind, createdAt: now, updatedAt: now, options, media: mediaMeta };
    const preset = defaultPreset(kind, name, options, mediaMeta);
    await vfs.writeJson(name, 'preset.json', preset);
    await vfs.writeJson(name, 'meta.json', meta);
    await vfs.writeText(name, 'notes.md', '');
    return { name, meta, preset };
  } catch (e) {
    try { await vfs.deleteProject(name); } catch {}
    throw e;
  }
}

export async function savePreset(vfs, name, preset) {
  await vfs.writeJson(name, 'preset.json', preset);
  await touchMeta(vfs, name);
}

export async function saveMeta(vfs, name, meta) {
  meta.updatedAt = new Date().toISOString();
  await vfs.writeJson(name, 'meta.json', meta);
}

export async function saveNotes(vfs, name, text) {
  await vfs.writeText(name, 'notes.md', String(text || ''));
  await touchMeta(vfs, name);
}

async function touchMeta(vfs, name) {
  try {
    const meta = await vfs.readJson(name, 'meta.json');
    meta.updatedAt = new Date().toISOString();
    await vfs.writeJson(name, 'meta.json', meta);
  } catch {}
}

export async function readProject(vfs, name) {
  let meta = null, preset = null, notes = '';
  try { meta = await vfs.readJson(name, 'meta.json'); } catch {}
  try { preset = await vfs.readJson(name, 'preset.json'); } catch { preset = null; }
  try { notes = await vfs.readText(name, 'notes.md'); } catch {}
  if (!preset) throw new Error('This project is missing its preset.json.');
  if (!meta) {
    meta = {
      v: 1, name, title: name, kind: normalizeKind(null, preset),
      createdAt: '', updatedAt: '', options: preset._browser?.options || {}, media: [],
    };
  } else {
    meta.kind = normalizeKind(meta.kind, preset);
    meta.media = sanitizeMediaMeta(meta.media);
  }
  return { name, meta, preset, notes };
}

export async function listProjects(vfs) {
  const names = await vfs.listProjectNames();
  const projects = [], errors = [];
  for (const name of names) {
    try {
      const p = await readProject(vfs, name);
      projects.push({
        name, title: p.meta.title || name, kind: p.meta.kind,
        createdAt: p.meta.createdAt || '', updatedAt: p.meta.updatedAt || p.meta.createdAt || '',
        mediaCount: p.meta.media.length, mediaNames: p.meta.media.map(m => m.name),
      });
    } catch (e) {
      errors.push({ name, error: String(e.message || e) });
    }
  }
  projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { projects, errors };
}

export async function deleteProjectFully(vfs, name, { removeRefs = deleteProjectRefs } = {}) {
  let ids = [];
  try {
    const rel = await readProject(vfs, name);
    ids = rel.meta.media.map(m => m.id);
  } catch {}
  await vfs.deleteProject(name);
  try { await removeRefs(name, ids); } catch {}
  return { ok: true, name };
}

export async function mediaStatus(vfs, name, { getRef = getMediaRef, resolve = resolveMediaRef } = {}) {
  const p = await readProject(vfs, name);
  const out = [];
  for (const m of p.meta.media) {
    let ref = null;
    try { ref = await getRef(name, m.id); } catch {}
    const r = await resolve(ref);
    out.push({ ...m, ok: r.ok, reason: r.ok ? null : r.reason, file: r.ok ? r.file : null });
  }
  return out;
}

export async function relinkMedia(vfs, name, pickedFiles, { put = putMediaRef } = {}) {
  const p = await readProject(vfs, name);
  const picked = pickedFiles.map(f => ({ ...f, name: f.name || f.file?.name || f.handle?.name || '', size: f.size ?? f.file?.size ?? f.handle?.size ?? null }));
  const { fixed, missing } = matchMediaFiles(p.meta.media, picked);
  for (const { media, picked: hit } of fixed) {
    await put(name, media.id, {
      name: media.name, size: hit.size ?? media.size, type: hit.type || media.type || '', role: media.role,
      ...(hit.handle ? { handle: hit.handle } : { file: hit.file }),
    });
    media.linked = true;
  }
  for (const m of p.meta.media) if (missing.includes(m)) m.linked = false;
  await saveMeta(vfs, name, p.meta);
  return { fixed: fixed.length, missing: missing.map(m => m.name) };
}

export async function exportProjectBundle(vfs, name) {
  const p = await readProject(vfs, name);
  return bundleFromParts({ name, kind: p.meta.kind, preset: p.preset, notes: p.notes, meta: p.meta });
}

export async function importProjectBundle(vfs, input, { overwrite = false } = {}) {
  const parsed = parseProjectFile(input);
  if (!parsed.meta.updatedAt) parsed.meta.updatedAt = new Date().toISOString();
  if (!parsed.meta.createdAt) parsed.meta.createdAt = parsed.meta.updatedAt;
  if (await vfs.existsProject(parsed.name)) {
    if (!overwrite) throw new ProjectExistsError(parsed.name);
  } else {
    await vfs.createProjectDir(parsed.name);
  }
  await vfs.writeJson(parsed.name, 'preset.json', parsed.preset);
  await vfs.writeJson(parsed.name, 'meta.json', parsed.meta);
  await vfs.writeText(parsed.name, 'notes.md', parsed.notes);
  return { name: parsed.name, meta: parsed.meta, preset: parsed.preset, missingMedia: parsed.meta.media.filter(m => !m.linked).map(m => m.name) };
}
