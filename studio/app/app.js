// Accurova Rhenium — browser-only shell (Phase 1 foundation).
// Guided flow: Home -> Pick footage -> A few plain questions -> Project saved. Nothing here pairs with
// studio.py; projects live in OPFS and media stays on the visitor's device by file handle.

import { detectCapabilities, plainSummary } from './js/store/capability.js';
import { Vfs, suggestProjectName, validProjectName } from './js/store/vfs.js';
import {
  createProject, listProjects, readProject, mediaStatus, relinkMedia, deleteProjectFully,
  exportProjectBundle, importProjectBundle, saveNotes, savePreset,
  KIND_LABELS, ProjectExistsError, baseName,
} from './js/store/projects.js';
import {
  pickFootage, pickAnyFiles, validatePicked, normalizePicked,
  humanSize, extOf, isVideoName, isImageName,
} from './js/store/files.js';
import { exportProject } from './js/render/export.js';
import { parseWordsText } from './js/render/plan.js';

const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'disabled') el.disabled = !!v;
    else if (k === 'hidden') el.hidden = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const STORE_PREFIX = 'rhenium-';
const store = {
  get(k, d) { try { const v = localStorage.getItem(STORE_PREFIX + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(STORE_PREFIX + k, JSON.stringify(v)); } catch {} },
};

const state = {
  caps: null,
  vfs: null,
  vfsError: '',
  projects: [],
  projectErrors: [],
  account: { configured: false, user: null, loaded: false },
  wizard: null,
  current: null,
  currentMedia: null,
  currentError: '',
  previewUrl: null,
  latestExport: null,
  exportUrl: null,
  exportError: '',
  transcript: { count: 0, path: '' },
  job: null,
  route: parseRoute(),
  flash: null,
  renderSeq: 0,
  busy: false,
  confirm: null,
};

// ---- routes ------------------------------------------------------------------------------------

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean).map(decodeURIComponent);
  if (!parts.length) return { name: 'home' };
  if (parts[0] === 'new' && parts[1]) return { name: 'new', kind: parts[1] };
  if (parts[0] === 'project' && parts[1]) return { name: 'project', project: parts[1], advanced: parts[2] === 'advanced' };
  if (parts[0] === 'projects') return { name: 'projects' };
  if (parts[0] === 'setup') return { name: 'setup' };
  if (parts[0] === 'help') return { name: 'help' };
  return { name: 'home' };
}

function navigate(hash) {
  if (location.hash === hash) { state.route = parseRoute(); return render(); }
  location.hash = hash;
}

function goHome() { navigate('#/'); }

// ---- small UI helpers ------------------------------------------------------------------------

function badge(text, kind = '') { return h('span', { class: 'badge ' + (kind ? 'badge--' + kind : '') }, text); }
function kindLabel(kind) { return KIND_LABELS[kind] || kind; }

function alertBox(kind, title, body, actions) {
  const icon = { info: 'i', success: '✓', warning: '!', danger: '!' }[kind] || 'i';
  return h('div', { class: 'alert alert--' + kind, role: kind === 'danger' ? 'alert' : 'status' },
    h('div', { class: 'alert__icon', 'aria-hidden': 'true' }, icon),
    h('div', { class: 'col', style: 'gap: 6px; flex: 1 1 auto; min-width: 0' },
      h('div', { class: 'alert__title' }, title),
      body ? h('div', { class: 'alert__body' }, body) : null,
      actions ? h('div', { class: 'row', style: 'margin-top: 4px' }, actions) : null));
}

function setFlash(kind, title, body) { state.flash = { kind, title, body }; }

function flashView() {
  if (!state.flash) return null;
  const f = state.flash;
  const close = h('button', { class: 'btn btn--sm btn--ghost', type: 'button', onclick: () => { state.flash = null; render(); } }, 'Dismiss');
  return h('div', { class: 'flash', 'aria-live': 'polite' }, alertBox(f.kind, f.title, f.body, close));
}

function field(label, control, help, error) {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), control,
    help ? h('span', { class: 'field__help' }, help) : null,
    error ? h('span', { class: 'field__error' }, error) : null);
}

function selectInput(value, options, onchange) {
  const s = h('select', { class: 'input', onchange: e => onchange(e.target.value) },
    options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
  s.value = value;
  return s;
}

function toggleRow(label, checked, onchange, help) {
  return h('label', { class: 'field', style: 'gap: 4px' },
    h('span', { class: 'toggle' }, h('input', { type: 'checkbox', role: 'switch', checked, onchange: e => onchange(e.target.checked) }), h('span', null, label)),
    help ? h('span', { class: 'field__help', style: 'padding-left: 44px' }, help) : null);
}

function copyLinkButton(label = 'Copy site link') {
  return h('button', { class: 'btn btn--sm', type: 'button', onclick: async (e) => {
    try { await navigator.clipboard.writeText(location.origin); e.target.textContent = 'Copied'; }
    catch { e.target.textContent = 'Select the address bar to copy'; }
  } }, label);
}

function askConfirm({ title, body, okLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { 'aria-label': title });
    const close = (val) => { try { dlg.close(); } catch {} dlg.remove(); resolve(val); };
    dlg.append(h('div', { class: 'col', style: 'gap: 14px' },
      h('h3', { class: 'heading' }, title),
      h('div', { class: 'body-sm' }, body),
      h('div', { class: 'row', style: 'justify-content: flex-end; margin-top: 8px' },
        h('button', { class: 'btn', type: 'button', onclick: () => close(false) }, 'Cancel'),
        h('button', { class: 'btn ' + (danger ? 'btn--danger' : 'btn--primary'), type: 'button', onclick: () => close(true) }, okLabel))));
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(false); });
    document.body.append(dlg);
    dlg.showModal();
    dlg.querySelector('button.btn--primary, button.btn--danger')?.focus();
  });
}

function aspectSize(destination) {
  if (destination === 'youtube' || destination === 'room') return [30, 17];
  if (destination === 'square') return [24, 24];
  return [17, 30];
}

function aspectBox(destination) {
  const [w, hh] = aspectSize(destination);
  const max = 38;
  const scale = max / Math.max(w, hh);
  return h('span', { class: 'aspect-box', title: 'Output frame shape', 'aria-hidden': 'true' },
    h('i', { style: `width:${Math.round(w * scale)}px;height:${Math.round(hh * scale)}px` }));
}

// ---- data loading ----------------------------------------------------------------------------

async function refreshProjects() {
  if (!state.vfs) { state.projects = []; state.projectErrors = []; return; }
  try {
    const r = await listProjects(state.vfs);
    state.projects = r.projects;
    state.projectErrors = r.errors;
  } catch (e) {
    state.projects = []; state.projectErrors = [{ name: 'projects', error: String(e.message || e) }];
  }
}

async function loadAccount() {
  try {
    const r = await fetch('/auth/me', { credentials: 'same-origin' });
    if (!r.ok) { state.account = { configured: false, user: null, loaded: true }; return; }
    const j = await r.json();
    state.account = { configured: !!j.configured, user: j.user || null, loaded: true };
  } catch {
    state.account = { configured: false, user: null, loaded: true };
  }
}

function clearExportUrl() {
  if (state.exportUrl) { try { URL.revokeObjectURL(state.exportUrl); } catch {} }
  state.exportUrl = null;
  state.latestExport = null;
}

async function loadCurrent(name) {
  state.current = null; state.currentMedia = null; state.currentError = '';
  clearExportUrl();
  state.transcript = { count: 0, path: '' };
  state.exportError = '';
  if (!state.vfs) { state.currentError = 'On-device storage is not available in this browser.'; return; }
  try {
    const p = await readProject(state.vfs, name);
    const media = await mediaStatus(state.vfs, name);
    state.current = p;
    state.currentMedia = media;
    // Transcript: preset.transcript or src/words.json
    const candidates = [];
    if (typeof p.preset?.transcript === 'string' && p.preset.transcript.trim()) candidates.push(p.preset.transcript.trim());
    candidates.push('src/words.json');
    for (const rel of candidates) {
      try {
        const j = await state.vfs.readJson(name, rel);
        const ws = Array.isArray(j) ? j : (Array.isArray(j?.words) ? j.words : []);
        if (ws.length) { state.transcript = { count: ws.length, path: rel }; break; }
      } catch {}
    }
    // Latest finished render for playback/download.
    const exps = Array.isArray(p.meta.exports) ? p.meta.exports : [];
    if (exps.length) {
      const exp = exps.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
      try {
        const file = await state.vfs.readFile(name, exp.file);
        state.exportUrl = URL.createObjectURL(file);
        state.latestExport = { ...exp, url: state.exportUrl, fileHandle: file };
      } catch {}
    }
  } catch (e) {
    state.currentError = String(e.message || e);
  }
}

// ---- shell -----------------------------------------------------------------------------------

function renderTopbar() {
  const nav = $('#topnav');
  if (nav) {
    const route = state.route.name;
    const items = [
      ['#/', 'Home', route === 'home' || route === 'new' || route === 'project'],
      ['#/projects', 'Projects', route === 'projects'],
      ['#/setup', 'Browser check', route === 'setup'],
      ['#/help', 'Help', route === 'help'],
    ];
    nav.replaceChildren(...items.map(([href, label, cur]) => h('a', { href, 'aria-current': cur ? 'page' : null }, label)));
  }
  const right = $('#topbar-right');
  if (!right) return;
  const kids = [];
  if (state.account.configured) {
    if (state.account.user) {
      kids.push(h('span', { class: 'pill', title: 'Signed in for optional project sync' }, state.account.user.email || state.account.user.name || 'Signed in'));
      kids.push(h('a', { class: 'pill', href: '/auth/logout', title: 'Sign out' }, 'Sign out'));
    } else {
      kids.push(h('a', { class: 'pill', href: '/auth/login?next=%23%2F', title: 'Optional: sync project settings between devices' }, 'Sign in'));
    }
  }
  const cap = state.caps;
  if (cap) {
    const cls = cap.level === 'ok' ? 'pill--ok' : cap.level === 'warn' ? 'pill--warn' : 'pill--bad';
    const label = cap.level === 'ok' ? 'Browser ready' : cap.level === 'warn' ? 'Browser ready (limited)' : 'Browser not supported';
    kids.push(h('a', { class: 'pill ' + cls, href: '#/setup', title: 'See browser checks' }, label));
  }
  const theme = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  kids.push(h('button', { class: 'btn btn--sm btn--ghost', type: 'button', title: `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`, onclick: toggleTheme }, theme === 'dark' ? 'Light' : 'Dark'));
  right.replaceChildren(...kids);
}

function toggleTheme() {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('rhenium-theme', next); } catch {}
  renderTopbar();
}

// ---- home ------------------------------------------------------------------------------------

function capabilityGateView() {
  if (!state.caps || state.caps.ok) return null;
  const summary = plainSummary(state.caps);
  return h('div', { class: 'notice-banner' }, alertBox('danger', summary.title, summary.body, [
    copyLinkButton(),
    h('a', { class: 'btn btn--sm btn--primary', href: '#/setup' }, 'See what is missing'),
  ]));
}

function projectRow(p) {
  const when = p.updatedAt ? new Date(p.updatedAt).toLocaleString('en-SG', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  return h('div', { class: 'project-row' },
    h('div', { class: 'project-row__main' },
      h('span', { class: 'project-row__name' }, p.title || p.name),
      h('span', { class: 'project-row__meta' }, `${kindLabel(p.kind)}${p.mediaCount ? ` · ${p.mediaCount} file${p.mediaCount === 1 ? '' : 's'}` : ''}${when ? ` · ${when}` : ''}`)),
    badge(kindLabel(p.kind), p.kind === 'interview' || p.kind === 'presentation' ? 'cyan' : p.kind === 'photo-recap' ? 'magenta' : ''),
    h('a', { class: 'btn btn--sm btn--primary', href: `#/project/${encodeURIComponent(p.name)}` }, 'Open'));
}

async function onImportFile(file, { overwrite = false } = {}) {
  if (!file || !state.vfs) return;
  try {
    const text = await file.text();
    let r;
    try { r = await importProjectBundle(state.vfs, text, { overwrite }); }
    catch (e) {
      if (e instanceof ProjectExistsError && !overwrite) {
        const ok = await askConfirm({ title: 'Replace existing project?', body: `${e.message} Do you want to replace it with this project file?`, okLabel: 'Replace project', danger: true });
        if (ok) return onImportFile(file, { overwrite: true });
        return;
      }
      throw e;
    }
    await refreshProjects();
    setFlash('success', 'Project imported', r.missingMedia.length
      ? `“${r.name}” was saved on this device. ${r.missingMedia.length} media file${r.missingMedia.length === 1 ? '' : 's'} still need${r.missingMedia.length === 1 ? 's' : ''} to be found — open the project to link them.`
      : `“${r.name}” was saved on this device.`);
    navigate(`#/project/${encodeURIComponent(r.name)}`);
  } catch (e) {
    setFlash('danger', 'Could not import that project file', String(e.message || e));
    render();
  }
}

function hiddenImportInput() {
  const input = h('input', { type: 'file', accept: '.json,application/json', class: 'sr-only', 'aria-hidden': 'true', tabindex: '-1' });
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    input.value = '';
    if (f) onImportFile(f);
  });
  return input;
}

async function createSampleProject() {
  if (!state.vfs || !state.caps?.ok) return;
  setFlash('info', 'Setting up the sample project…', '');
  render();
  try {
    const [vres, ires] = await Promise.all([fetch('./sample/sample.mp4'), fetch('./sample/sample.jpg')]);
    if (!vres.ok) throw new Error('Sample video is missing from this build.');
    const vfile = new File([await vres.blob()], 'sample-interview.mp4', { type: 'video/mp4' });
    const media = [{ name: vfile.name, size: vfile.size, type: vfile.type, file: vfile, handle: null, role: 'main' }];
    if (ires.ok) {
      const ifile = new File([await ires.blob()], 'sample-photo.jpg', { type: 'image/jpeg' });
      media.push({ name: ifile.name, size: ifile.size, type: ifile.type, file: ifile, handle: null, role: 'photo' });
    }
    const name = suggestProjectName('sample-interview', state.projects.map(p => p.name));
    const p = await createProject(state.vfs, {
      name, title: 'Sample interview', kind: 'interview',
      options: { sample: true, destination: 'instagram', captions: true, filler: true, cleanSound: true, cut: 'balanced' },
      media,
    });
    await refreshProjects();
    setFlash('success', 'Sample project ready', 'This is a demo project with a short test clip. Editing and export are wired up in the next stage; your project is saved on this device now.');
    navigate(`#/project/${encodeURIComponent(p.name)}`);
  } catch (e) {
    setFlash('danger', 'Could not create the sample project', String(e.message || e));
    render();
  }
}

function viewHome() {
  const main = [];
  main.push(flashView());
  main.push(capabilityGateView());
  if (state.vfsError) main.push(h('div', { class: 'notice-banner' }, alertBox('danger', 'Could not open on-device storage', state.vfsError, [
    h('button', { class: 'btn btn--sm', type: 'button', onclick: async () => { state.vfsError = ''; try { state.vfs = await Vfs.open(); await refreshProjects(); state.caps = detectCapabilities(); } catch (e) { state.vfsError = String(e.message || e); } render(); } }, 'Try again'),
  ])));

  if (!store.get('onboarding-dismissed', false)) {
    main.push(h('div', { class: 'onboarding', id: 'onboarding' },
      h('div', { class: 'col', style: 'gap: 8px' },
        h('span', { class: 'label' }, 'New here? Three steps'),
        h('div', { class: 'steps' },
          h('span', { class: 'step-chip' }, h('b', null, '1'), 'Pick your footage', h('span', null, '·')),
          h('span', { class: 'step-chip' }, h('b', null, '2'), 'Answer a few plain questions', h('span', null, '·')),
          h('span', { class: 'step-chip' }, h('b', null, '3'), 'Review the draft, then export'))),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--sm', type: 'button', disabled: state.caps && !state.caps.ok, onclick: createSampleProject }, 'Try a sample project'),
        h('button', { class: 'btn btn--sm btn--ghost', type: 'button', onclick: () => { store.set('onboarding-dismissed', true); render(); } }, 'Dismiss tips'))));
  }

  main.push(h('div', { class: 'hero' },
    h('div', null,
      h('h1', null, 'What do you want to make?'),
      h('p', null, 'Pick a card below. Rhenium asks a couple of simple questions, keeps your footage on this device, and saves your project in this browser. No installs, no uploads.')),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn--primary btn--lg', type: 'button', disabled: state.caps && !state.caps.ok, onclick: () => navigate('#/new/interview') }, 'Start a project'),
      h('a', { class: 'btn btn--lg', href: '#/projects' }, 'Open projects'))));

  const blocked = state.caps && !state.caps.ok;
  const cards = [
    ['photo-recap', 'FROM PHOTOS', 'Photo recap', 'Pick a folder of photos and get a shareable clip with music and an end card.', 'Start a photo recap'],
    ['interview', 'FROM A RECORDING', 'Interview or talk', 'Drop in a recording; we cut the pauses, add captions and get it ready to share.', 'Start an interview or talk'],
    ['reel', 'BRANDED REEL', 'Branded reel', 'Use a Rhenium style on your clips — HUD graphics, captions and your end card.', 'Start a branded reel'],
  ];
  main.push(h('div', { class: 'grid3' }, cards.map(([kind, kicker, title, desc, cta]) =>
    h('section', { class: 'panel card panel--bracket' },
      h('span', { class: 'card__kicker' }, kicker),
      h('h3', null, title),
      h('p', null, desc),
      h('button', { class: 'btn btn--primary', type: 'button', disabled: blocked, onclick: () => navigate(`#/new/${kind}`) }, cta)))));

  const importInput = hiddenImportInput();
  main.push(h('div', { class: 'section' },
    h('div', { class: 'section__head' },
      h('h2', null, 'Recent projects'),
      h('div', { class: 'row' },
        importInput,
        h('button', { class: 'btn btn--sm', type: 'button', disabled: !state.vfs, onclick: () => importInput.click() }, 'Import project file'),
        h('a', { class: 'btn btn--sm btn--ghost', href: '#/projects' }, 'All projects'))),
    state.projectErrors.length ? alertBox('warning', `${state.projectErrors.length} project folder${state.projectErrors.length === 1 ? '' : 's'} could not be read`, state.projectErrors.map(e => `${e.name}: ${e.error}`).join('\n')) : null,
    state.projects.length
      ? h('div', { class: 'project-list' }, state.projects.slice(0, 6).map(projectRow))
      : h('div', { class: 'panel col' },
        h('div', { class: 'body-sm' }, 'Nothing here yet. Start with the sample project or pick a card above — your projects will be listed here and stay in this browser.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn--sm', type: 'button', disabled: blocked, onclick: createSampleProject }, 'Try a sample project')))));
  return main;
}

// ---- wizard ----------------------------------------------------------------------------------

function defaultOptions(kind) {
  return {
    destination: kind === 'presentation' ? 'youtube' : 'instagram',
    cut: 'balanced', captions: true, filler: true, cleanSound: true, lowerThird: '',
    length: 30, endCard: true, style: 'signature',
  };
}

function startWizard(kind) {
  if (!state.wizard || state.wizard.routeKind !== kind) {
    const opts = defaultOptions(kind);
    state.wizard = { routeKind: kind, kind, step: 1, picked: [], validation: null, method: '', name: '', nameTouched: false, destTouched: kind === 'presentation', options: opts, nameError: '' };
  }
  return state.wizard;
}

function wizardNameError(w) {
  const name = (w.name || '').trim();
  if (!name) return 'Give your project a name.';
  if (!validProjectName(name)) return 'Use letters, numbers, dots, dashes and underscores only (start with a letter or number).';
  if (state.projects.some(p => p.name.toLowerCase() === name.toLowerCase())) return 'A project with this name already exists. Choose another name.';
  return '';
}

function autoNameFromFiles(w) {
  if (w.nameTouched && w.name) return;
  const first = w.picked[0];
  const base = first ? baseName(first.name).replace(/\.[^.]+$/, '') : '';
  const nice = base ? base.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') : '';
  w.name = suggestProjectName(nice || `${kindLabel(w.kind)} ${new Date().toISOString().slice(0, 10)}`, state.projects.map(p => p.name));
  w.nameError = '';
}

function addPickedFiles(w, items, method) {
  const norm = normalizePicked(items);
  const seen = new Set(w.picked.map(f => `${f.name.toLowerCase()}|${f.size}`));
  let added = 0;
  for (const f of norm) {
    const key = `${f.name.toLowerCase()}|${f.size}`;
    if (seen.has(key)) continue;
    seen.add(key); w.picked.push(f); added++;
  }
  if (method) w.method = method;
  w.validation = validatePicked(w.kind, w.picked);
  autoNameFromFiles(w);
  return added;
}

function removePicked(w, idx) {
  w.picked.splice(idx, 1);
  w.validation = validatePicked(w.kind, w.picked);
  if (!w.picked.length) w.name = w.nameTouched ? w.name : '';
}

async function wizardPick(kind, folder = false) {
  const w = state.wizard;
  if (!w) return;
  let res;
  try { res = await pickFootage(kind, { folder }); }
  catch (e) { setFlash('danger', 'Could not open the file picker', String(e.message || e)); render(); return; }
  if (!res.ok) { setFlash('warning', 'File picker blocked', res.message || 'Click the button again and allow file access.'); render(); return; }
  if (res.cancelled) return;
  addPickedFiles(w, res.files, res.method);
  render();
}

function onDropFiles(kind, ev) {
  ev.preventDefault();
  const zone = ev.currentTarget;
  zone.classList.remove('drag');
  const w = state.wizard;
  if (!w) return;
  const files = Array.from(ev.dataTransfer?.files || []).map(f => ({ name: f.name, size: f.size, type: f.type, file: f, handle: null }));
  if (!files.length) return;
  addPickedFiles(w, files, 'drop');
  render();
}

function wizardStep1(w, disabled) {
  const kind = w.kind;
  const drop = h('div', { class: 'dropzone', tabindex: '0', role: 'button', 'aria-label': 'Drop files here or choose files',
    onclick: () => wizardPick(kind),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); wizardPick(kind); } },
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('drag'); },
    ondragleave: (e) => e.currentTarget.classList.remove('drag'),
    ondrop: (e) => onDropFiles(kind, e) },
    h('strong', null, kind === 'photo-recap' ? 'Drop photos here' : 'Drop footage here'),
    h('span', null, kind === 'photo-recap' ? 'or choose photos / a folder below · JPG, PNG, WebP, HEIC' : 'or choose files below · MP4, MOV, WebM and most camera files'),
    h('span', { class: 'mono-sm' }, 'Your files stay on this computer — they are never uploaded.'));

  const v = w.validation;
  return h('div', { class: 'wizard' },
    h('div', { class: 'panel col' },
      h('h2', { class: 'heading' }, kind === 'photo-recap' ? 'Pick your photos' : kind === 'interview' || kind === 'presentation' ? 'Bring your recording' : 'Bring your clips or photos'),
      h('p', { class: 'body-sm' }, kind === 'photo-recap' ? 'Choose a folder or select the photos that should go into the recap. You can remove any photo before continuing.' : 'Choose the recording (or clips) you want to work on. Nothing leaves this device.'),
      drop,
      h('div', { class: 'row', style: 'margin-top: 2px' },
        h('button', { class: 'btn btn--primary', type: 'button', disabled, onclick: () => wizardPick(kind) }, kind === 'photo-recap' ? 'Choose photos' : 'Choose files'),
        kind === 'photo-recap' ? h('button', { class: 'btn', type: 'button', disabled, onclick: () => wizardPick(kind, true) }, 'Choose a folder') : null,
        w.picked.length ? h('button', { class: 'btn btn--ghost', type: 'button', onclick: () => { w.picked = []; w.validation = null; if (!w.nameTouched) w.name = ''; render(); } }, 'Clear all') : null),
      !hasFileAccess() ? h('p', { class: 'body-sm' }, 'Your browser uses the standard file picker. After reloading, you may need to choose these files again — they are matched by name and size.') : null),
    w.picked.length ? h('div', { class: 'panel col' },
      h('div', { class: 'row', style: 'justify-content: space-between' },
        h('h2', { class: 'heading', style: 'font-size: 16px' }, `${w.picked.length} file${w.picked.length === 1 ? '' : 's'} chosen`),
        v?.summary ? badge(v.summary, v.ok ? 'success' : 'warning') : null),
      h('ul', { class: 'picked' }, w.picked.map((f, i) => h('li', null,
        badge(isVideoName(f.name) ? 'video' : isImageName(f.name) ? 'photo' : 'file', ''),
        h('span', { class: 'grow' }, f.name, f.size != null ? h('span', { class: 'mono-sm muted' }, ` · ${humanSize(f.size)}`) : null),
        h('button', { class: 'btn btn--sm btn--ghost', type: 'button', 'aria-label': `Remove ${f.name}`, onclick: () => { removePicked(w, i); render(); } }, 'Remove')))),
      ...(v?.messages || []).map(m => alertBox(m.kind === 'error' ? 'danger' : m.kind === 'warn' ? 'warning' : 'info', m.title, m.body))) : null,
    h('div', { class: 'wizard__actions' },
      h('a', { class: 'btn btn--ghost', href: '#/' }, 'Cancel'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn btn--primary btn--lg', type: 'button', disabled: disabled || !v?.ok, onclick: () => { w.step = 2; w.nameError = wizardNameError(w); render(); } }, 'Next: a few questions')));
}

function hasFileAccess() { return typeof window.showOpenFilePicker === 'function' && typeof window.showDirectoryPicker === 'function'; }

function wizardStep2(w, disabled) {
  const o = w.options;
  const isTalk = w.kind === 'interview' || w.kind === 'presentation';
  const nameErr = w.nameError || wizardNameError(w);
  const nameInput = h('input', { class: 'input', type: 'text', value: w.name, maxlength: '80', autocomplete: 'off', placeholder: 'e.g. jane-tan-interview', 'aria-invalid': nameErr ? 'true' : null,
    oninput: (e) => { w.name = e.target.value; w.nameTouched = true; w.nameError = wizardNameError(w); const err = $('#name-error'); if (err) err.textContent = w.nameError; } });

  const destSel = selectInput(o.destination, [
    ['instagram', 'Instagram Reel or TikTok — vertical 9:16'],
    ['youtube', 'YouTube or LinkedIn — wide 16:9'],
    ['room', 'Screen in a room — wide 16:9'],
    ['square', 'Square post — 1:1'],
  ], (v) => { o.destination = v; w.destTouched = true; render(); });

  const styleField = isTalk ? field('Recording style',
    selectInput(w.kind, [
      ['interview', 'Interview — vertical with jump cuts (9:16)'],
      ['presentation', 'Presentation or talk — wide with subtitle lines (16:9)'],
    ], (v) => { w.kind = v; if (!w.destTouched) { o.destination = v === 'presentation' ? 'youtube' : 'instagram'; } render(); }),
    'Changes how it is framed, captioned and cut.') : null;

  const dest = field('Where will it go?',
    h('div', { class: 'row', style: 'flex-wrap: nowrap' }, aspectBox(o.destination), h('div', { class: 'grow' }, destSel)),
    'Sets the shape of the finished video and keeps captions inside the safe area.');

  const questions = [];
  if (isTalk) {
    questions.push(field('How tightly should we cut it?',
      selectInput(o.cut, [
        ['balanced', 'Balanced — remove pauses, keep it natural'],
        ['tighter', 'Tighter — remove more pauses and repeated starts'],
        ['natural', 'More natural — keep more breathing room'],
      ], (v) => { o.cut = v; }),
      'You can change this later in the full editor.'));
  } else if (w.kind === 'photo-recap') {
    questions.push(field('How long should the recap be?',
      selectInput(String(o.length), [['15', 'About 15 seconds'], ['30', 'About 30 seconds'], ['45', 'About 45 seconds']], (v) => { o.length = Number(v); }),
      'A good length for sharing on Instagram or TikTok.'));
  } else {
    questions.push(field('What style should we use?',
      selectInput(o.style, [['signature', 'Accurova signature — clean HUD look']], (v) => { o.style = v; }),
      'More styles can be added later.'));
  }

  const extras = [];
  if (isTalk) {
    extras.push(toggleRow('Add captions', o.captions, v => { o.captions = v; }, 'Words appear on screen, timed to the speech. You can change the look later.'));
    extras.push(toggleRow('Remove filler words (um, uh)', o.filler, v => { o.filler = v; }, 'Cuts the “um” and “uh” moments while keeping the meaning.'));
    extras.push(toggleRow('Clean up the sound', o.cleanSound, v => { o.cleanSound = v; }, 'Reduces background hiss and makes voices clearer.'));
    extras.push(field('Name and title on screen (optional)',
      h('input', { class: 'input', type: 'text', value: o.lowerThird || '', placeholder: 'e.g. Jane Tan — Founder, Studio', oninput: e => { o.lowerThird = e.target.value; } }),
      'Leave blank if you don’t want a lower-third caption.'));
  } else if (w.kind === 'photo-recap') {
    extras.push(toggleRow('Add a closing card', o.endCard, v => { o.endCard = v; }, 'A short end card with your handle.'));
  } else {
    extras.push(toggleRow('Add captions', o.captions, v => { o.captions = v; }, 'You can change the style later.'));
  }

  return h('div', { class: 'wizard' },
    h('div', { class: 'panel col' },
      h('h2', { class: 'heading' }, 'A few quick questions'),
      h('p', { class: 'body-sm' }, 'Everything has a sensible default — change only what you want. You can fine-tune later.'),
      h('div', { class: 'form-grid' },
        field('Project name', nameInput, 'How it will appear in your project list.', nameErr ? '' : null),
        styleField || dest),
      h('div', { id: 'name-error', class: 'field__error', role: 'alert' }, nameErr || ''),
      styleField ? dest : null,
      h('div', { class: 'form-grid' }, questions),
      h('div', { class: 'col', style: 'gap: 12px' }, extras),
      h('details', { class: 'fine' },
        h('summary', null, 'What happens next?'),
        h('p', { class: 'body-sm', style: 'margin: 0' }, 'Rhenium saves this project in your browser and links the footage you chose. You can review the settings on the next screen. Nothing is uploaded and no files are changed on your computer.'))),
    h('div', { class: 'wizard__actions' },
      h('button', { class: 'btn btn--ghost', type: 'button', onclick: () => { w.step = 1; render(); } }, 'Back'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn btn--primary btn--lg', type: 'button', disabled: disabled || !!nameErr || state.busy, onclick: submitWizard },
        state.busy ? h('span', { class: 'spinner' }) : null, state.busy ? 'Saving…' : 'Create project')));
}

async function submitWizard() {
  const w = state.wizard;
  if (!w || state.busy) return;
  const name = (w.name || '').trim();
  const err = wizardNameError(w);
  if (err) { w.nameError = err; render(); return; }
  if (!w.validation?.ok) { w.step = 1; render(); return; }
  if (!state.vfs) { setFlash('danger', 'Storage is not available', state.vfsError || 'On-device storage could not be opened in this browser.'); render(); return; }
  state.busy = true; w.nameError = ''; render();
  try {
    try { await navigator.storage.persist?.(); } catch {}
    const kind = w.kind;
    const options = { ...w.options, kind };
    const media = w.validation.media.map(m => ({ name: m.name, size: m.size, type: m.type, role: m.role, file: m.file, handle: m.handle }));
    const created = await createProject(state.vfs, { name, title: name, kind, options, media });
    state.wizard = null; state.busy = false;
    await refreshProjects();
    setFlash('success', 'Project created', `“${name}” is saved on this device with ${created.meta.media.length} linked file${created.meta.media.length === 1 ? '' : 's'}.`);
    navigate(`#/project/${encodeURIComponent(name)}`);
  } catch (e) {
    state.busy = false;
    if (e instanceof ProjectExistsError) { w.nameError = 'A project with this name already exists. Choose another name.'; w.step = 2; render(); return; }
    setFlash('danger', 'Could not save the project', String(e.message || e));
    render();
  }
}

function viewWizard(kind) {
  if (!['interview', 'presentation', 'photo-recap', 'reel'].includes(kind)) return [alertBox('warning', 'Unknown project type', 'Go back to the home page and pick a card.'), h('a', { class: 'btn btn--sm', href: '#/' }, 'Back to home')];
  const w = startWizard(kind);
  const disabled = !!(state.caps && !state.caps.ok) || !state.vfs;
  const stepDone = w.step > 1;
  return [
    flashView(),
    disabled ? capabilityGateView() : null,
    h('div', { class: 'wizard' },
      h('div', { class: 'row', style: 'justify-content: space-between' },
        h('div', { class: 'col', style: 'gap: 4px' },
          h('span', { class: 'label' }, 'New project'),
          h('h1', { class: 'heading', style: 'font-size: 24px; line-height: 30px' }, kind === 'photo-recap' ? 'Photo recap' : (w.kind === 'presentation' ? 'Presentation or talk' : w.kind === 'interview' ? 'Interview or talk' : 'Branded reel'))),
        h('a', { class: 'btn btn--sm btn--ghost', href: '#/' }, 'Back to home')),
      h('div', { class: 'wizard__bar', 'aria-label': 'Progress' },
        h('span', { class: 'wizard__step ' + (w.step === 1 ? 'active' : 'done') }, h('b', null, w.step === 1 ? '1' : '✓'), 'Pick footage'),
        h('span', { class: 'muted', 'aria-hidden': 'true' }, '→'),
        h('span', { class: 'wizard__step ' + (w.step === 2 ? 'active' : '') }, h('b', null, '2'), 'A few questions'),
        h('span', { class: 'muted', 'aria-hidden': 'true' }, '→'),
        h('span', { class: 'wizard__step' }, h('b', null, '3'), 'Saved')),
      w.step === 1 ? wizardStep1(w, disabled) : wizardStep2(w, disabled)),
  ];
}

// ---- project view ----------------------------------------------------------------------------

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename, class: 'sr-only' });
  document.body.append(a); a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
}

function mediaKindLabel(m) {
  if (isVideoName(m.name)) return 'video';
  if (isImageName(m.name)) return 'photo';
  return 'file';
}

function mediaStatusText(m) {
  if (m.ok) return 'Linked';
  if (m.reason === 'permission') return 'Needs permission';
  if (m.reason === 'gone') return 'File moved or renamed';
  return 'Not linked on this device';
}

function updateJobUI() {
  const j = state.job;
  if (!j) return;
  const msg = $('#job-msg'), meta = $('#job-meta'), fill = $('#job-fill');
  if (msg) msg.textContent = j.message || 'Working…';
  if (fill) fill.style.width = Math.round((j.pct || 0) * 100) + '%';
  if (meta) meta.textContent = j.totalFrames ? `frame ${j.frame || 0} / ${j.totalFrames} · ${Math.round(j.pct * 100)}%` : `${Math.round((j.pct || 0) * 100)}%`;
}

function jobPanelView() {
  const j = state.job;
  const pct = Math.round((j.pct || 0) * 100);
  return h('div', { class: 'col', style: 'gap: 10px' },
    h('div', { class: 'row', style: 'justify-content: space-between' },
      h('div', { class: 'row' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('strong', null, j.mode === 'export' ? 'Exporting full quality' : j.mode === 'roughcut' ? 'Rough cut' : 'Creating draft')),
      h('button', { class: 'btn btn--sm btn--danger', type: 'button', onclick: () => { try { j.controller?.abort(); } catch {} } }, 'Cancel')),
    h('div', { class: 'progress' },
      h('div', { class: 'progress__meta' }, h('span', { id: 'job-msg' }, j.message || 'Working…'), h('span', { id: 'job-meta' }, j.totalFrames ? `frame ${j.frame || 0} / ${j.totalFrames} · ${pct}%` : `${pct}%`)),
      h('div', { class: 'progress__track' }, h('div', { class: 'progress__fill', id: 'job-fill', style: `width:${pct}%` }))),
    h('p', { class: 'body-sm', style: 'margin: 0' }, 'Keep this tab open while it renders. Everything happens on this device; your footage stays in the browser.'));
}

async function startRender(name, mode) {
  if (state.job || !state.vfs) return;
  const controller = new AbortController();
  state.job = { name, mode, stage: 'prepare', pct: 0, message: 'Starting…', frame: 0, totalFrames: 0, controller };
  state.exportError = '';
  render();
  try {
    const res = await exportProject({
      vfs: state.vfs, name, mode, signal: controller.signal,
      onProgress: (p) => {
        if (!state.job || state.job.controller !== controller) return;
        Object.assign(state.job, { stage: p.stage, pct: p.pct, message: p.message, frame: p.frame || 0, totalFrames: p.totalFrames || 0 });
        updateJobUI();
      },
    });
    state.job = null;
    await loadCurrent(name);
    await refreshProjects();
    setFlash('success', mode === 'export' ? 'Export finished' : 'Draft ready',
      `${res.width}×${res.height} · ${res.duration.toFixed(1)} s · ${humanSize(res.bytes)} · rendered in ${(res.timing.totalMs / 1000).toFixed(1)} s. Play it below or download it.`);
    render();
  } catch (e) {
    const aborted = e?.name === 'AbortError';
    state.job = null;
    if (aborted) {
      setFlash('info', 'Render cancelled', 'Nothing was saved. You can start another render whenever you are ready.');
      try { await loadCurrent(name); } catch {}
    } else {
      state.exportError = String(e?.message || e);
      setFlash('danger', 'Render failed', state.exportError);
      try { await loadCurrent(name); } catch {}
    }
    render();
  }
}

async function handleTranscriptFile(name, file) {
  try {
    const words = parseWordsText(await file.text(), file.name);
    await state.vfs.writeJson(name, 'src/words.json', { words });
    const fresh = await readProject(state.vfs, name);
    fresh.preset.transcript = 'src/words.json';
    await savePreset(state.vfs, name, fresh.preset);
    await loadCurrent(name);
    await refreshProjects();
    setFlash('success', 'Transcript ready', `${words.length} words loaded. The draft will cut pauses and draw captions from them.`);
    render();
  } catch (e) {
    setFlash('danger', 'Could not read that transcript', String(e?.message || e));
    render();
  }
}

function viewProject() {
  const p = state.current;
  if (state.currentError || !p) {
    return [flashView(), alertBox('danger', 'Could not open this project', state.currentError || 'The project was not found on this device.', [
      h('a', { class: 'btn btn--sm btn--primary', href: '#/projects' }, 'Back to projects'),
    ])];
  }
  const name = p.name;
  const meta = p.meta;
  const media = state.currentMedia || [];
  const linked = media.filter(m => m.ok).length;
  const missing = media.filter(m => !m.ok);
  const isTalk = meta.kind === 'interview' || meta.kind === 'presentation';
  const mainVideo = media.find(m => m.ok && m.file && isVideoName(m.name));
  if (state.previewUrl) { try { URL.revokeObjectURL(state.previewUrl); } catch {} state.previewUrl = null; }
  const firstAvail = media.find(m => m.ok && m.file);
  let preview = null;
  if (firstAvail) {
    state.previewUrl = URL.createObjectURL(firstAvail.file);
    if (isVideoName(firstAvail.name)) preview = h('video', { src: state.previewUrl, controls: true, preload: 'metadata', style: 'width: 100%; max-height: 360px; border-radius: var(--radius-md); background: #000; margin-top: var(--space-3)' });
    else if (isImageName(firstAvail.name)) preview = h('img', { src: state.previewUrl, alt: firstAvail.name, style: 'max-width: 100%; max-height: 320px; border-radius: var(--radius-md); margin-top: var(--space-3)' });
  }
  const when = meta.updatedAt ? new Date(meta.updatedAt).toLocaleString('en-SG', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

  const exportBtn = h('button', { class: 'btn btn--sm', type: 'button', disabled: !!state.job, onclick: async () => {
    try {
      const bundle = await exportProjectBundle(state.vfs, name);
      downloadJson(`${name}.rhenium.json`, bundle);
      setFlash('success', 'Project file downloaded', `${name}.rhenium.json contains the project settings and notes (not the footage). Keep it as a backup or move it to another device.`);
      render();
    } catch (e) { setFlash('danger', 'Could not export the project', String(e.message || e)); render(); }
  } }, 'Export project file');

  const deleteBtn = h('button', { class: 'btn btn--sm btn--danger', type: 'button', disabled: !!state.job, onclick: async () => {
    const ok = await askConfirm({ title: 'Delete this project?', body: `“${meta.title || name}” and its notes/settings will be removed from this browser. Your original footage files are not touched.`, okLabel: 'Delete project', danger: true });
    if (!ok) return;
    try {
      await deleteProjectFully(state.vfs, name);
      await refreshProjects();
      setFlash('success', 'Project deleted', `“${meta.title || name}” was removed from this browser. Your footage is untouched.`);
      navigate('#/projects');
    } catch (e) { setFlash('danger', 'Could not delete the project', String(e.message || e)); render(); }
  } }, 'Delete project');

  const findFilesBtn = h('button', { class: 'btn btn--sm btn--primary', type: 'button', onclick: async () => {
    try {
      const res = await pickAnyFiles();
      if (!res.ok) { setFlash('warning', 'File picker blocked', res.message || 'Click the button again and allow file access.'); render(); return; }
      if (res.cancelled || !res.files.length) return;
      const r = await relinkMedia(state.vfs, name, res.files);
      await loadCurrent(name);
      await refreshProjects();
      if (r.fixed && !r.missing.length) setFlash('success', 'Files found', `Linked ${r.fixed} file${r.fixed === 1 ? '' : 's'}. Everything this project uses is ready.`);
      else if (r.fixed) setFlash('warning', `Linked ${r.fixed} file${r.fixed === 1 ? '' : 's'}`, `${r.missing.length} still missing: ${r.missing.join(', ')}`);
      else setFlash('warning', 'No matching files found', 'Choose the same files as before (they are matched by file name and size).');
      render();
    } catch (e) { setFlash('danger', 'Could not link the files', String(e.message || e)); render(); }
  } }, 'Find files');

  const latest = state.latestExport;
  const checklist = [
    ['ok', 'Project saved in this browser', 'Settings and notes live in on-device storage.'],
    [media.length && linked === media.length ? 'ok' : 'warn', `${linked} of ${media.length || 0} media file${media.length === 1 ? '' : 's'} linked`, media.length ? (linked === media.length ? 'All footage is connected.' : 'Some files need to be found again before rendering.') : 'No footage is linked to this project.'],
    isTalk
      ? (latest
        ? ['ok', 'Video rendered', `${latest.width}×${latest.height} · ${Number(latest.duration || 0).toFixed(1)} s · ${humanSize(latest.bytes)} · ${kindLabel(latest.kind === 'export' ? meta.kind : meta.kind)} ${latest.kind === 'export' ? 'full export' : latest.kind === 'roughcut' ? 'rough cut' : 'draft'}.`]
        : ['warn', 'Ready to make the video', mainVideo ? 'Use “Create draft” below to render a preview in this browser. The full editor is available under Advanced.' : 'Link your recording first, then create a draft.'])
      : ['warn', 'Editing and export for this type — next stage', 'Photo recaps and branded reels are wired up in later stages. Your project is saved now.'],
  ];

  // ---- Make the video panel (interview / presentation) ----
  let makePanel = null;
  if (isTalk) {
    const makeChildren = [
      h('h2', { class: 'panel__title' }, 'Make the video',
        state.job ? badge('Rendering', 'cyan') : latest ? badge('Ready', 'success') : badge('Not rendered', 'warning')),
    ];
    if (state.job) {
      makeChildren.push(jobPanelView());
    } else if (!mainVideo) {
      makeChildren.push(alertBox('warning', 'Link your recording first', 'We need the original recording on this device before a draft can be rendered.', findFilesBtn));
    } else {
      const captionNote = state.transcript.count
        ? `Transcript ready (${state.transcript.count} words): pauses are cut and captions are drawn from it.`
        : 'No transcript yet — the draft uses the full recording and shows no captions. Import a transcript below to cut pauses and add captions.';
      makeChildren.push(h('p', { class: 'body-sm', style: 'margin: 0' }, captionNote));
      makeChildren.push(h('div', { class: 'row' },
        h('button', { class: 'btn btn--primary btn--lg', type: 'button', onclick: () => startRender(name, 'draft') }, 'Create draft'),
        h('button', { class: 'btn btn--lg', type: 'button', onclick: () => startRender(name, 'export') }, 'Export full quality'),
        h('button', { class: 'btn btn--sm btn--ghost', type: 'button', title: 'Video only, half size, no captions or cards', onclick: () => startRender(name, 'roughcut') }, 'Rough cut (no overlays)')));
      makeChildren.push(h('p', { class: 'body-sm', style: 'margin: 0' }, 'Draft renders at half size (540p) so you can check the edit quickly. Full quality renders at the project resolution. Everything runs in this tab.'));
    }
    if (state.exportError) makeChildren.push(alertBox('danger', 'Last render did not finish', state.exportError));
    if (latest) {
      makeChildren.push(h('div', { class: 'col', style: 'gap: 8px; margin-top: var(--space-2)' },
        h('div', { class: 'progress__meta' }, h('span', null, `Latest: ${latest.kind === 'export' ? 'full export' : latest.kind === 'roughcut' ? 'rough cut' : 'draft'} · ${latest.width}×${latest.height} · ${latest.fps} fps · ${latest.frames} frames · ${Number(latest.duration || 0).toFixed(2)} s`), h('span', null, humanSize(latest.bytes))),
        h('video', { src: latest.url, controls: true, preload: 'metadata', style: 'width: 100%; max-height: 420px; border-radius: var(--radius-md); background: #000' }),
        h('div', { class: 'row' },
          h('a', { class: 'btn btn--sm btn--primary', href: latest.url, download: latest.file.split('/').pop() }, 'Download video'),
          h('span', { class: 'body-sm' }, 'Saved in this browser (exports folder).'))));
    }
    makePanel = h('section', { class: 'panel col', style: 'margin-top: var(--space-5)' }, ...makeChildren);
  }

  // ---- Transcript panel (interview / presentation) ----
  let transcriptPanel = null;
  if (isTalk) {
    const trInput = h('input', { type: 'file', accept: '.srt,.json,application/json', style: 'display:none', 'aria-hidden': 'true' });
    trInput.addEventListener('change', async () => {
      const f = trInput.files?.[0];
      trInput.value = '';
      if (f) await handleTranscriptFile(name, f);
    });
    transcriptPanel = h('section', { class: 'panel col' },
      h('h2', { class: 'panel__title' }, 'Transcript'),
      state.transcript.count
        ? h('div', { class: 'row' }, badge(`${state.transcript.count} words`, 'success'), h('span', { class: 'body-sm' }, state.transcript.path))
        : h('p', { class: 'body-sm', style: 'margin: 0' }, 'No transcript yet. Import an .srt subtitle file or a words JSON file to cut pauses and draw captions. (Browser transcription is waiting on model hosting; for now use the local studio or import a transcript.)'),
      h('div', { class: 'row' },
        trInput,
        h('button', { class: 'btn btn--sm', type: 'button', disabled: !!state.job, onclick: () => trInput.click() }, state.transcript.count ? 'Replace transcript' : 'Import transcript (.srt or .json)')));
  }

  return [
    flashView(),
    h('div', { class: 'row', style: 'justify-content: space-between; align-items: flex-start; flex-wrap: wrap' },
      h('div', { class: 'col', style: 'gap: 6px' },
        h('div', { class: 'row' },
          h('a', { class: 'btn btn--sm btn--ghost', href: '#/projects' }, '← Projects'),
          badge(kindLabel(meta.kind), meta.kind === 'interview' || meta.kind === 'presentation' ? 'cyan' : meta.kind === 'photo-recap' ? 'magenta' : '')),
        h('h1', { class: 'heading', style: 'font-size: 26px; line-height: 32px' }, meta.title || name),
        h('span', { class: 'mono-sm muted' }, `${name}${when ? ` · saved ${when}` : ''}`)),
      h('div', { class: 'row' }, exportBtn, deleteBtn)),
    makePanel,
    h('div', { class: 'form-grid', style: 'margin-top: var(--space-5); align-items: start' },
      h('section', { class: 'panel col' },
        h('h2', { class: 'panel__title' }, 'Saved on this device'),
        h('div', { class: 'summary-list' }, checklist.map(([kind, title, body]) => h('div', { class: 'summary-item' },
          h('span', { class: 'mark ' + kind }, kind === 'ok' ? '✓' : '!'),
          h('div', null, h('div', { style: 'font-weight: 600' }, title), h('div', { class: 'body-sm' }, body))))),
        h('div', { class: 'row', style: 'margin-top: var(--space-2)' },
          h('a', { class: 'btn btn--sm', href: `#/project/${encodeURIComponent(name)}/advanced` }, 'Open full editor (Advanced)'))),
      h('section', { class: 'panel col' },
        h('h2', { class: 'panel__title' }, `Footage (${media.length})`),
        missing.length ? alertBox('warning', `${missing.length} file${missing.length === 1 ? '' : 's'} need${missing.length === 1 ? 's' : ''} finding`,
          `We couldn’t open ${missing.map(m => `“${m.name}”`).join(', ')} from this browser. This happens after clearing site data, moving the file, or when the browser asks for permission again.`,
          findFilesBtn) : null,
        media.length
          ? h('ul', { class: 'picked' }, media.map(m => h('li', null,
            badge(mediaKindLabel(m), ''),
            h('span', { class: 'grow' }, m.name, h('span', { class: 'mono-sm muted' }, ` · ${humanSize(m.size) || m.role}`)),
            badge(mediaStatusText(m), m.ok ? 'success' : 'warning'))))
          : h('p', { class: 'body-sm' }, 'No footage is attached to this project.'),
        preview)),
    transcriptPanel ? h('div', { style: 'margin-top: var(--space-4)' }, transcriptPanel) : null,
    h('section', { class: 'panel col', style: 'margin-top: var(--space-4)' },
      h('h2', { class: 'panel__title' }, 'Project notes'),
      h('textarea', { class: 'input', rows: '4', placeholder: 'Anything to remember about this edit…', id: 'notes-box' }, p.notes || ''),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--sm', type: 'button', onclick: async () => {
          try { await saveNotes(state.vfs, name, $('#notes-box')?.value || ''); setFlash('success', 'Notes saved', ''); await loadCurrent(name); await refreshProjects(); render(); }
          catch (e) { setFlash('danger', 'Could not save notes', String(e.message || e)); render(); }
        } }, 'Save notes'))),
  ];
}

function viewProjectAdvanced() {
  const p = state.current;
  if (state.currentError || !p) return [alertBox('danger', 'Could not open this project', state.currentError || 'The project was not found.')];
  const name = p.name;
  return [
    flashView(),
    h('div', { class: 'row', style: 'justify-content: space-between' },
      h('div', { class: 'col', style: 'gap: 6px' },
        h('div', { class: 'row' },
          h('a', { class: 'btn btn--sm btn--ghost', href: `#/project/${encodeURIComponent(name)}` }, '← Project'),
          badge('Advanced', 'cyan')),
        h('h1', { class: 'heading', style: 'font-size: 24px; line-height: 30px' }, `${p.meta.title || name} — full editor`)),
      h('a', { class: 'btn btn--sm', href: '#/help' }, 'Help')),
    alertBox('info', 'The timeline editor is the next stage of the browser app',
      'This Advanced layer will hold the timeline, transcript and timeline-style editing. For now you can inspect and edit the project settings file it uses (preset.json) and your notes — nothing is lost when the editor arrives.'),
    h('section', { class: 'panel col', style: 'margin-top: var(--space-4)' },
      h('h2', { class: 'panel__title' }, 'Project settings (preset.json)'),
      h('textarea', { class: 'input input--mono', rows: '18', id: 'preset-box', spellcheck: 'false' }, JSON.stringify(p.preset, null, 2)),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--sm btn--primary', type: 'button', onclick: async () => {
          try {
            const val = JSON.parse($('#preset-box')?.value || '');
            if (!val || typeof val !== 'object' || Array.isArray(val)) throw new Error('The settings must be a JSON object.');
            await savePreset(state.vfs, name, val);
            setFlash('success', 'Settings saved', 'preset.json was updated.');
            await loadCurrent(name); await refreshProjects(); render();
          } catch (e) { setFlash('danger', 'Could not save these settings', String(e.message || e)); render(); }
        } }, 'Save settings'))),
    h('section', { class: 'panel col', style: 'margin-top: var(--space-4)' },
      h('h2', { class: 'panel__title' }, 'Project notes'),
      h('textarea', { class: 'input', rows: '4', id: 'adv-notes-box' }, p.notes || ''),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--sm', type: 'button', onclick: async () => {
          try { await saveNotes(state.vfs, name, $('#adv-notes-box')?.value || ''); setFlash('success', 'Notes saved', ''); await loadCurrent(name); render(); }
          catch (e) { setFlash('danger', 'Could not save notes', String(e.message || e)); render(); }
        } }, 'Save notes'))),
  ];
}

// ---- other views -----------------------------------------------------------------------------

function projectActionsRow(p) {
  const name = p.name;
  return h('div', { class: 'project-row' },
    h('div', { class: 'project-row__main' },
      h('span', { class: 'project-row__name' }, p.title || p.name),
      h('span', { class: 'project-row__meta' }, `${name} · ${kindLabel(p.kind)}${p.mediaCount ? ` · ${p.mediaCount} file${p.mediaCount === 1 ? '' : 's'}` : ''}`)),
    badge(kindLabel(p.kind), p.kind === 'interview' || p.kind === 'presentation' ? 'cyan' : p.kind === 'photo-recap' ? 'magenta' : ''),
    h('a', { class: 'btn btn--sm btn--primary', href: `#/project/${encodeURIComponent(name)}` }, 'Open'),
    h('button', { class: 'btn btn--sm', type: 'button', onclick: async () => {
      try { const bundle = await exportProjectBundle(state.vfs, name); downloadJson(`${name}.rhenium.json`, bundle); setFlash('success', 'Project file downloaded', `${name}.rhenium.json`); render(); }
      catch (e) { setFlash('danger', 'Could not export the project', String(e.message || e)); render(); }
    } }, 'Export'),
    h('button', { class: 'btn btn--sm btn--danger', type: 'button', onclick: async () => {
      const ok = await askConfirm({ title: 'Delete this project?', body: `“${p.title || name}” will be removed from this browser. Your original footage is not touched.`, okLabel: 'Delete project', danger: true });
      if (!ok) return;
      try { await deleteProjectFully(state.vfs, name); await refreshProjects(); setFlash('success', 'Project deleted', `“${p.title || name}” was removed.`); render(); }
      catch (e) { setFlash('danger', 'Could not delete the project', String(e.message || e)); render(); }
    } }, 'Delete'));
}

function viewProjects() {
  const importInput = hiddenImportInput();
  return [
    flashView(),
    h('div', { class: 'row', style: 'justify-content: space-between' },
      h('div', { class: 'col', style: 'gap: 4px' },
        h('span', { class: 'label' }, 'On this device'),
        h('h1', { class: 'heading', style: 'font-size: 24px; line-height: 30px' }, 'Your projects')),
      h('div', { class: 'row' },
        importInput,
        h('button', { class: 'btn btn--sm', type: 'button', disabled: !state.vfs, onclick: () => importInput.click() }, 'Import project file'),
        h('a', { class: 'btn btn--sm btn--primary', href: '#/' }, 'Start a new project'))),
    state.projectErrors.length ? alertBox('warning', `${state.projectErrors.length} project folder${state.projectErrors.length === 1 ? '' : 's'} could not be read`, state.projectErrors.map(e => `${e.name}: ${e.error}`).join('\n')) : null,
    state.projects.length
      ? h('div', { class: 'project-list', style: 'margin-top: var(--space-4)' }, state.projects.map(projectActionsRow))
      : h('div', { class: 'panel col', style: 'margin-top: var(--space-4)' },
        h('div', { class: 'body-sm' }, 'No projects yet. Start something from the home page — your projects stay in this browser and nothing is uploaded.'),
        h('div', { class: 'row' }, h('a', { class: 'btn btn--sm btn--primary', href: '#/' }, 'Go to home'))),
  ];
}

function viewSetup() {
  const cap = state.caps;
  const summary = cap ? plainSummary(cap) : { title: 'Checking…', body: '' };
  const kind = cap?.level === 'blocked' ? 'danger' : cap?.level === 'warn' ? 'warning' : 'success';
  return [
    flashView(),
    h('div', { class: 'row', style: 'justify-content: space-between' },
      h('div', { class: 'col', style: 'gap: 4px' },
        h('span', { class: 'label' }, 'Setup'),
        h('h1', { class: 'heading', style: 'font-size: 24px; line-height: 30px' }, 'Browser check')),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--sm', type: 'button', onclick: async () => { state.caps = detectCapabilities(); render(); } }, 'Check again'),
        !cap?.ok ? copyLinkButton() : null)),
    alertBox(kind, summary.title, summary.body),
    h('ul', { class: 'check-list', style: 'margin-top: var(--space-4)' }, (cap?.checks || []).map(c => {
      const cls = c.ok ? (c.required ? '' : '') : c.required ? 'bad' : 'warn';
      const label = c.ok ? 'Ready' : c.required ? 'Missing' : 'Optional';
      return h('li', { class: 'check-row ' + cls },
        h('span', { class: 'dot', 'aria-hidden': 'true' }),
        h('div', { class: 'col', style: 'gap: 3px; flex: 1 1 auto' },
          h('div', { class: 'row', style: 'justify-content: space-between; gap: 8px' },
            h('strong', null, c.label),
            h('div', { class: 'row' }, c.required ? badge('Required', '') : badge('Optional', ''), badge(label, c.ok ? (c.required ? 'success' : 'success') : c.required ? 'danger' : 'warning'))),
          h('div', { class: 'body-sm' }, c.detail),
          !c.ok && c.fix ? h('div', { class: 'fix' }, c.fix) : null));
    })),
    h('div', { class: 'panel col', style: 'margin-top: var(--space-4)' },
      h('h2', { class: 'panel__title' }, 'This browser'),
      h('div', { class: 'body-sm' }, navigator.userAgent),
      h('div', { class: 'body-sm' }, 'Storage: projects are kept in this browser profile (not in a folder you browse to). Export a project file from any project page to keep a backup.'),
    ),
  ];
}

function viewHelp() {
  const faq = [
    ['Do I need to install anything?', 'No. Everything runs in this browser tab. There is no Python, ffmpeg or studio app to install, and your footage is never uploaded.'],
    ['Where are my projects stored?', 'In this browser’s on-device storage. They stay available when you come back on the same browser and computer. Clearing site data or using a different browser/computer starts with an empty list — use “Export project file” to move a project’s settings.'],
    ['Why does it ask me to find files again?', 'Browsers only let a page read a file you picked. After clearing data, moving the file, or when the browser asks again, click “Find files” and choose the same files. They are matched by file name and size — the original file is never modified.'],
    ['Which browsers are supported?', 'A current desktop version of Chrome or Edge is recommended. Firefox 130+ and Safari 17+ work with a few optional features off. Phones and tablets are not supported yet.'],
    ['What happens next?', 'This is the guided start of the browser studio: projects are saved and footage is linked. Automatic cutting, transcription, previews and export are the next stages of the build.'],
  ];
  return [
    flashView(),
    h('div', { class: 'col', style: 'gap: 4px' },
      h('span', { class: 'label' }, 'Help'),
      h('h1', { class: 'heading', style: 'font-size: 24px; line-height: 30px' }, 'How Rhenium works')),
    h('div', { class: 'col', style: 'gap: 12px; margin-top: var(--space-4)' }, faq.map(([q, a]) => h('details', { class: 'fine' },
      h('summary', null, q),
      h('p', { class: 'body-sm', style: 'margin: 0' }, a)))),
    h('div', { class: 'row', style: 'margin-top: var(--space-4)' },
      h('button', { class: 'btn btn--sm', type: 'button', onclick: () => { store.set('onboarding-dismissed', false); setFlash('success', 'Tips turned back on', 'The three-step getting-started strip is back on the home page.'); navigate('#/'); } }, 'Reset tips'),
      h('a', { class: 'btn btn--sm', href: '#/setup' }, 'Run browser check')),
  ];
}

// ---- render ----------------------------------------------------------------------------------

async function render() {
  const seq = ++state.renderSeq;
  state.route = parseRoute();
  // Load route data (async) before painting.
  if (state.route.name === 'project' && state.vfs) {
    if (!state.current || state.current.name !== state.route.project || !state.currentMedia) await loadCurrent(state.route.project);
  }
  if (seq !== state.renderSeq) return;
  const main = $('#main');
  if (!main) return;
  renderTopbar();
  let content;
  switch (state.route.name) {
    case 'new': content = viewWizard(state.route.kind); break;
    case 'project': content = state.route.advanced ? viewProjectAdvanced() : viewProject(); break;
    case 'projects': content = viewProjects(); break;
    case 'setup': content = viewSetup(); break;
    case 'help': content = viewHelp(); break;
    default: content = viewHome();
  }
  main.replaceChildren(...content.filter(Boolean));
  try { main.focus({ preventScroll: true }); } catch {}
}

// ---- boot ------------------------------------------------------------------------------------

async function boot() {
  state.caps = detectCapabilities();
  if (state.caps.ok) {
    try {
      state.vfs = await Vfs.open();
      await refreshProjects();
    } catch (e) {
      state.vfsError = String(e.message || e);
    }
  }
  await loadAccount();
  window.addEventListener('hashchange', () => { state.wizard = null; state.current = null; state.currentMedia = null; state.job = null; clearExportUrl(); render(); });
  window.addEventListener('beforeunload', () => {
    if (state.previewUrl) try { URL.revokeObjectURL(state.previewUrl); } catch {}
    clearExportUrl();
  });
  await render();
  // Expose for Playwright smoke tests and debugging (not used by the page itself).
  window.RHENIUM = { state, render, navigate, onImportFile, createSampleProject };
}

boot();
