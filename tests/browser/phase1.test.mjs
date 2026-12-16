// Browser smoke test for the Phase 1 browser-only shell. Builds web/dist, serves it with the same
// isolation headers as production, and drives headless Edge/Chrome with playwright-core.
//
//   PLAYWRIGHT_CORE=<path to playwright-core/index.mjs> node tests/browser/phase1.test.mjs
// Skips (exit 0) when playwright-core or a Chromium browser is not available.

import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const DIST = join(ROOT, 'web', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.mp4': 'video/mp4',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm', '.license': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE,
    process.env.RHENIUM_SPIKE_DEPS ? join(process.env.RHENIUM_SPIKE_DEPS, 'playwright-core', 'index.mjs') : null,
    join(ROOT, 'spike', 'node_modules', 'playwright-core', 'index.mjs'),
    'C:/Users/Temp/dev/rhenium-spike-deps/node_modules/playwright-core/index.mjs',
  ].filter(Boolean);
  for (const c of candidates) {
    if (c && existsSync(c)) return (await import(pathToFileURL(c).href)).chromium;
  }
  return null;
}

function findBrowser() {
  const candidates = [
    process.env.EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  return candidates.find(p => existsSync(p)) || null;
}

const HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function startServer() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/auth/me') {
        res.writeHead(200, { 'Content-Type': 'application/json', ...HEADERS });
        return res.end(JSON.stringify({ configured: false, user: null }));
      }
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      const file = normalize(join(DIST, rel));
      if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain', ...HEADERS });
        return res.end('not found');
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', ...HEADERS });
      res.end(readFileSync(file));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain', ...HEADERS }); res.end(String(e));
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

let passed = 0, failed = 0;
function ok(cond, label, extra = '') {
  if (cond) { passed++; console.log('  PASS', label); }
  else { failed++; console.log('  FAIL', label, extra); }
}

async function main() {
  const chromium = await loadPlaywright();
  const browserPath = findBrowser();
  if (!chromium || !browserPath) {
    console.log('SKIP browser test: playwright-core or Edge/Chrome not available');
    console.log('  install playwright-core (spike/package.json) and set PLAYWRIGHT_CORE / EDGE_PATH to run it.');
    return;
  }
  console.log('building web/dist...');
  execFileSync('python', [join(ROOT, 'web', 'build.py')], { cwd: ROOT, stdio: 'pipe' });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/`;
  console.log('serving', base);

  const browser = await chromium.launch({
    executablePath: browserPath, headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => { errors.push('pageerror: ' + e.message); });
  page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('request', r => requests.push(r.url()));

  try {
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForFunction(() => window.RHENIUM && window.RHENIUM.state && window.RHENIUM.state.caps, null, { timeout: 15000 });
    await page.waitForSelector('h1');

    console.log('\nHome + capability check');
    const caps = await page.evaluate(() => ({ ok: window.RHENIUM.state.caps.ok, level: window.RHENIUM.state.caps.level, blockers: window.RHENIUM.state.caps.blockers.map(b => b.id), warnings: window.RHENIUM.state.caps.warnings.map(w => w.id), vfs: !!window.RHENIUM.state.vfs, vfsError: window.RHENIUM.state.vfsError }));
    ok(caps.ok === true, 'browser passes required capability checks', JSON.stringify(caps));
    ok(caps.vfs === true, 'OPFS project store opened', caps.vfsError);
    ok((await page.locator('h1').first().textContent()).includes('What do you want to make?'), 'home heading shown');
    const bodyText = await page.locator('body').innerText();
    ok(/photo recap/i.test(bodyText) && /interview or talk/i.test(bodyText) && /branded reel/i.test(bodyText), 'three guided cards shown');
    ok(/new here\? three steps/i.test(bodyText), 'onboarding strip shown on first visit');
    ok(/browser ready/i.test(bodyText), 'capability pill shown in top bar');

    console.log('\nTheme toggle');
    const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
    const themeBtn = page.locator('#topbar-right button');
    await themeBtn.click();
    const themeAfter = await page.evaluate(() => document.documentElement.dataset.theme);
    ok(themeAfter !== themeBefore && ['light', 'dark'].includes(themeAfter), 'theme switches', `${themeBefore} -> ${themeAfter}`);
    await themeBtn.click();
    const themeBack = await page.evaluate(() => document.documentElement.dataset.theme);
    ok(themeBack === themeBefore, 'theme switches back', `${themeAfter} -> ${themeBack}`);

    console.log('\nSample project + persistence');
    await page.getByRole('button', { name: /try a sample project/i }).first().click();
    await page.waitForFunction(() => location.hash.startsWith('#/project/'), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('Sample interview'), null, { timeout: 10000 });
    await page.waitForFunction(() => /linked/.test(document.querySelector('#main')?.innerText || ''), null, { timeout: 10000 });
    let txt = await page.locator('#main').innerText();
    ok(txt.includes('2 of 2 media files linked'), 'sample project has 2 linked media files');
    let exists = await page.evaluate(async () => await window.RHENIUM.state.vfs.existsProject('sample-interview'));
    ok(exists === true, 'project directory exists in OPFS');
    const files = await page.evaluate(async () => await window.RHENIUM.state.vfs.listFiles('sample-interview'));
    ok(files.includes('preset.json') && files.includes('meta.json') && files.includes('notes.md'), 'project files written to OPFS', JSON.stringify(files));

    console.log('\nAdvanced view (settings + notes)');
    await page.getByRole('link', { name: /open full editor/i }).click();
    await page.waitForSelector('#preset-box');
    const preset = JSON.parse(await page.locator('#preset-box').inputValue());
    ok(preset.format === 'interview' && preset.output?.aspect === '9:16', 'preset.json is an interview 9:16 draft');
    await page.locator('#adv-notes-box').fill('Remember: client wants it short');
    await page.getByRole('button', { name: /save notes/i }).click();
    await page.waitForFunction(() => window.RHENIUM.state.flash?.title === 'Notes saved');
    const notes = await page.evaluate(async () => await window.RHENIUM.state.vfs.readText('sample-interview', 'notes.md'));
    ok(notes === 'Remember: client wants it short', 'notes saved to OPFS');

    console.log('\nExport project file');
    await page.locator('#main a[href="#/project/sample-interview"]').click();
    await page.waitForSelector('#notes-box');
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByRole('button', { name: /export project file/i }).click(),
    ]);
    const outDir = join(os.tmpdir(), 'rhenium-phase1-test');
    mkdirSync(outDir, { recursive: true });
    const exportPath = join(outDir, 'sample-interview.rhenium.json');
    await download.saveAs(exportPath);
    const exported = JSON.parse(readFileSync(exportPath, 'utf8'));
    ok(download.suggestedFilename() === 'sample-interview.rhenium.json', 'download file name', download.suggestedFilename());
    ok(exported.format === 'rhenium-project' && exported.bundle?.name === 'sample-interview' && exported.bundle?.preset?.includes('"format": "interview"'), 'export wrapper + bundle format');
    ok(exported.bundle?.notes === 'Remember: client wants it short', 'notes included in export');
    ok(Array.isArray(exported.bundle?.media) && exported.bundle.media.length === 2, 'media metadata listed without bytes');

    console.log('\nGuided photo-recap wizard via drag-and-drop');
    await page.evaluate(() => window.RHENIUM.navigate('#/new/photo-recap'));
    await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('Photo recap'));
    await page.evaluate(async () => {
      const blob = await (await fetch('./sample/sample.jpg')).blob();
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'photo-a.jpg', { type: 'image/jpeg' }));
      dt.items.add(new File([blob], 'photo-b.jpg', { type: 'image/jpeg' }));
      const zone = document.querySelector('.dropzone');
      zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.querySelectorAll('.picked li').length === 2, null, { timeout: 10000 });
    txt = await page.locator('#main').innerText();
    ok(/2 photos — looks good/i.test(txt), 'plain validation summary after drop', txt.slice(0, 300));
    await page.getByRole('button', { name: /next: a few questions/i }).click();
    await page.waitForFunction(() => document.querySelector('h1')?.textContent.includes('Photo recap') && !!document.querySelector('input.input[type=text]'));
    const nameInput = page.locator('input.input[type=text]').first();
    await nameInput.fill('photo-test');
    await page.getByRole('button', { name: /create project/i }).click();
    await page.waitForFunction(() => location.hash === '#/project/photo-test', null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'photo-test');
    const photoMeta = await page.evaluate(async () => await window.RHENIUM.state.vfs.readJson('photo-test', 'meta.json'));
    ok(photoMeta.kind === 'photo-recap' && photoMeta.media.length === 2 && photoMeta.options.length === 30, 'photo-recap project saved with defaults', JSON.stringify(photoMeta.options));
    const photoPreset = await page.evaluate(async () => await window.RHENIUM.state.vfs.readJson('photo-test', 'preset.json'));
    ok(photoPreset.app_kind === 'photo-recap' && photoPreset.format === 'reel', 'photo-recap preset draft');

    console.log('\nProjects list + delete');
    await page.locator('#topnav a[href="#/projects"]').click();
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Your projects');
    let rows = await page.locator('.project-row').count();
    ok(rows === 2, 'two projects listed', String(rows));
    const photoRow = page.locator('.project-row', { hasText: 'photo-test' });
    await photoRow.getByRole('button', { name: /delete/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /delete project/i }).click();
    await page.waitForFunction(() => !window.RHENIUM.state.projects.some(p => p.name === 'photo-test') && window.RHENIUM.state.flash?.title === 'Project deleted');
    ok(await page.evaluate(async () => await window.RHENIUM.state.vfs.existsProject('photo-test')) === false, 'photo-test removed from OPFS');
    const photoRef = await page.evaluate(async () => await (await import('./js/store/handles.js')).getMediaRef('photo-test', 'm1'));
    ok(photoRef === null, 'file references cleaned from IndexedDB');

    console.log('\nReload persistence');
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.RHENIUM?.state?.caps, null, { timeout: 15000 });
    await page.waitForFunction(() => location.hash === '#/projects');
    await page.waitForFunction(() => document.querySelectorAll('.project-row').length === 1, null, { timeout: 10000 });
    txt = await page.locator('#main').innerText();
    ok(txt.includes('Sample interview'), 'project survives reload');

    console.log('\nDelete + import project file');
    await page.locator('.project-row').getByRole('button', { name: /delete/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: /delete project/i }).click();
    await page.waitForFunction(() => window.RHENIUM.state.projects.length === 0);
    await page.locator('input[type=file][accept*="json"]').setInputFiles(exportPath);
    await page.waitForFunction(() => location.hash === '#/project/sample-interview', null, { timeout: 10000 });
    await page.waitForFunction(() => /need.*finding/i.test(document.querySelector('#main')?.innerText || ''), null, { timeout: 10000 });
    txt = await page.locator('#main').innerText();
    ok(/2 files need finding/i.test(txt), 'imported project flags missing media for relinking', txt.slice(0, 400));
    const importedNotes = await page.evaluate(async () => await window.RHENIUM.state.vfs.readText('sample-interview', 'notes.md'));
    ok(importedNotes === 'Remember: client wants it short', 'import restores notes');
    ok((await page.locator('#notes-box').inputValue()) === 'Remember: client wants it short', 'notes shown on project page');

    console.log('\nNo local-studio pairing or external requests');
    const offOrigin = requests.filter(u => !u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:'));
    ok(offOrigin.length === 0, 'page only talks to its own origin', JSON.stringify(offOrigin));
    ok(!requests.some(u => /:87\d\d\/|\/api\/pair/.test(u)), 'no calls to 127.0.0.1 studio ports');

    console.log('\nBlocked-browser capability fix card');
    const page2 = await context.newPage();
    await page2.addInitScript(() => {
      for (const k of ['VideoEncoder', 'VideoDecoder', 'AudioEncoder', 'AudioDecoder']) {
        try { Object.defineProperty(window, k, { value: undefined, configurable: true }); } catch {}
      }
    });
    await page2.goto(base, { waitUntil: 'load' });
    await page2.waitForFunction(() => window.RHENIUM?.state?.caps, null, { timeout: 15000 });
    await page2.waitForSelector('h1');
    const blockedText = await page2.locator('#main').innerText();
    ok(/this browser can’t run rhenium yet/i.test(blockedText), 'blocked browser shows fix card', blockedText.slice(0, 200));
    ok(await page2.getByRole('button', { name: /start a project/i }).isDisabled(), 'start actions disabled when blocked');
    await page2.getByRole('link', { name: /see what is missing/i }).click();
    await page2.waitForFunction(() => document.querySelector('h1')?.textContent === 'Browser check');
    const setupText = await page2.locator('#main').innerText();
    ok(/video decoding and encoding \(webcodecs\)/i.test(setupText) && /use chrome or edge 116\+/i.test(setupText), 'browser check lists missing feature + fix');

    console.log('\nConsole/page errors:', errors.length ? errors : 'none');
    ok(errors.length === 0, 'no page errors or console errors');
  } catch (e) {
    failed++;
    console.log('TEST FAILED:', e.stack || e);
    try { console.log('PAGE TEXT:\n', (await page.locator('body').innerText()).slice(0, 1200)); } catch {}
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
