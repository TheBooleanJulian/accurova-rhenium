// Browser smoke test for Phase 2: in-browser draft/export rendering (WebCodecs + Mediabunny +
// Canvas overlays), transcript import, auto-cut, full export and a manual fade transition.
//
//   PLAYWRIGHT_CORE=<path to playwright-core/index.mjs> node tests/browser/phase2.test.mjs

import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const DIST = join(ROOT, 'web', 'dist');
const OUT = join(os.tmpdir(), 'rhenium-phase2-test');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.md': 'text/plain; charset=utf-8' };
const HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_CORE, process.env.RHENIUM_SPIKE_DEPS ? join(process.env.RHENIUM_SPIKE_DEPS, 'playwright-core', 'index.mjs') : null, join(ROOT, 'spike', 'node_modules', 'playwright-core', 'index.mjs'), 'C:/Users/Temp/dev/rhenium-spike-deps/node_modules/playwright-core/index.mjs'].filter(Boolean);
  for (const c of candidates) if (c && existsSync(c)) return (await import(pathToFileURL(c).href)).chromium;
  return null;
}
function findBrowser() {
  return [process.env.EDGE_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find(p => existsSync(p)) || null;
}
function startServer() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/auth/me') { res.writeHead(200, { 'Content-Type': 'application/json', ...HEADERS }); return res.end(JSON.stringify({ configured: false, user: null })); }
      let rel = decodeURIComponent(url.pathname); if (rel === '/') rel = '/index.html';
      const file = normalize(join(DIST, rel));
      if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain', ...HEADERS }); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', ...HEADERS });
      res.end(readFileSync(file));
    } catch (e) { res.writeHead(500, { 'Content-Type': 'text/plain', ...HEADERS }); res.end(String(e)); }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
let passed = 0, failed = 0;
function ok(cond, label, extra = '') { if (cond) { passed++; console.log('  PASS', label); } else { failed++; console.log('  FAIL', label, extra); } }
function ffprobe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { encoding: 'utf8' });
  if (r.status !== 0) return { error: r.stderr };
  const d = JSON.parse(r.stdout || '{}');
  return { duration: Number(d.format?.duration), size: Number(d.format?.size), streams: (d.streams || []).map(s => ({ type: s.codec_type, codec: s.codec_name, width: s.width, height: s.height, fps: s.avg_frame_rate, frames: Number(s.nb_frames), sample_rate: s.sample_rate, channels: s.channels, duration: Number(s.duration) })) };
}
function ffmpegCheck(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  return r.status === 0 && !r.stderr.trim();
}
async function saveExport(page, name, relFile, outFile) {
  const b64 = await page.evaluate(async ({ name, relFile }) => {
    const f = await window.RHENIUM.state.vfs.readFile(name, relFile);
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = ''; const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    return btoa(bin);
  }, { name, relFile });
  writeFileSync(outFile, Buffer.from(b64, 'base64'));
  return outFile;
}

async function main() {
  const chromium = await loadPlaywright();
  const browserPath = findBrowser();
  if (!chromium || !browserPath) { console.log('SKIP browser test: playwright-core or Edge/Chrome not available'); return; }
  mkdirSync(OUT, { recursive: true });
  console.log('building web/dist...');
  execFileSync('python', [join(ROOT, 'web', 'build.py')], { cwd: ROOT, stdio: 'pipe' });
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/`;
  console.log('serving', base);
  const browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('request', r => requests.push(r.url()));
  const waitDraft = async (label) => {
    await page.waitForFunction(() => window.RHENIUM.state.job === null && window.RHENIUM.state.latestExport && window.RHENIUM.state.flash?.title === 'Draft ready', null, { timeout: 60000 });
    console.log('  ', label, await page.evaluate(() => window.RHENIUM.state.flash.body));
  };

  try {
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForFunction(() => window.RHENIUM?.state?.caps?.ok, null, { timeout: 15000 });
    await page.waitForSelector('h1');
    ok(await page.evaluate(() => window.RHENIUM.state.caps.ok === true && !!window.RHENIUM.state.vfs), 'browser ready + OPFS store open');

    console.log('\nSample project: create draft');
    await page.getByRole('button', { name: /try a sample project/i }).first().click();
    await page.waitForFunction(() => location.hash === '#/project/sample-interview', null, { timeout: 15000 });
    await page.waitForFunction(() => /make the video/i.test(document.querySelector('#main')?.innerText || '') && /create draft/i.test(document.querySelector('#main')?.innerText || ''), null, { timeout: 10000 });
    ok(true, 'project page shows Make the video panel');
    await page.getByRole('button', { name: /^create draft$/i }).click();
    await page.waitForFunction(() => !!window.RHENIUM.state.job, null, { timeout: 5000 });
    ok(true, 'render starts and shows progress panel');
    await waitDraft('draft:');
    const firstMeta = await page.evaluate(() => window.RHENIUM.state.latestExport);
    ok(firstMeta.width === 540 && firstMeta.height === 960, 'draft is half size 540x960', JSON.stringify({ w: firstMeta.width, h: firstMeta.height }));
    ok(firstMeta.kind === 'draft' && firstMeta.file.endsWith('.draft.mp4'), 'draft recorded in meta.json', firstMeta.file);
    ok(Math.abs(firstMeta.duration - 7) < 0.25, 'draft includes 4 s clip + 3 s end card (~7 s)', String(firstMeta.duration));
    const draftFile = await saveExport(page, 'sample-interview', firstMeta.file, join(OUT, 'sample-draft.mp4'));
    const probe1 = ffprobe(draftFile);
    ok(probe1.streams?.some(s => s.type === 'video' && s.codec === 'h264' && s.width === 540 && s.height === 960), 'ffprobe: draft video is H.264 540x960', JSON.stringify(probe1.streams));
    ok(probe1.streams?.some(s => s.type === 'audio' && s.codec === 'aac'), 'ffprobe: draft has AAC audio', JSON.stringify(probe1.streams?.filter(s => s.type === 'audio')));
    ok(Math.abs(probe1.duration - 7) < 0.3, 'ffprobe: draft duration ~7.0 s', String(probe1.duration));
    ok(ffmpegCheck(draftFile), 'ffmpeg full decode check passes on draft');
    ok(await page.locator('#main video').count() >= 1, 'rendered draft plays in the page');

    console.log('\nTranscript import + auto cut');
    const srt = '1\n00:00:00,500 --> 00:00:01,500\nHello world this is a test.\n';
    const srtPath = join(OUT, 'sample.srt'); writeFileSync(srtPath, srt);
    await page.locator('input[type=file][accept*=".srt"]').setInputFiles(srtPath);
    await page.waitForFunction(() => window.RHENIUM.state.flash?.title === 'Transcript ready', null, { timeout: 10000 });
    ok((await page.evaluate(() => window.RHENIUM.state.transcript.count)) === 6, 'transcript imported (6 words)');
    const wordsSaved = await page.evaluate(async () => await window.RHENIUM.state.vfs.readJson('sample-interview', 'src/words.json'));
    ok(Array.isArray(wordsSaved.words) && wordsSaved.words.length === 6, 'words saved in OPFS src/words.json');
    await page.getByRole('button', { name: /^create draft$/i }).click();
    await waitDraft('auto-cut draft:');
    const secondMeta = await page.evaluate(() => window.RHENIUM.state.latestExport);
    ok(secondMeta.duration < 5.5, 'auto-cut draft is shorter after cutting to the words + end card', String(secondMeta.duration));
    ok(secondMeta.words > 0 && secondMeta.captions !== 'off', 'draft used transcript words/captions');
    const cutFile = await saveExport(page, 'sample-interview', secondMeta.file, join(OUT, 'sample-cut-draft.mp4'));
    const probe2 = ffprobe(cutFile);
    ok(Math.abs(probe2.duration - secondMeta.duration) < 0.15 && ffmpegCheck(cutFile), 'ffprobe/ffmpeg: auto-cut draft valid', JSON.stringify({ dur: probe2.duration, meta: secondMeta.duration }));
    // Pixel check: frame around 1.0 s should contain cyan caption highlight (or white outline) drawn over the test pattern.
    const frameAt = join(OUT, 'cut-frame.jpg');
    spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '0.9', '-i', cutFile, '-frames:v', '1', '-q:v', '2', frameAt]);
    ok(existsSync(frameAt) && statSync(frameAt).size > 3000, 'extracted a frame from the captioned draft');

    console.log('\nFull quality export');
    await page.getByRole('button', { name: /export full quality/i }).click();
    await page.waitForFunction(() => window.RHENIUM.state.job === null && window.RHENIUM.state.flash?.title === 'Export finished', null, { timeout: 90000 });
    const fullMeta = await page.evaluate(() => window.RHENIUM.state.latestExport);
    ok(fullMeta.kind === 'export' && fullMeta.file === 'exports/sample-interview.mp4', 'full export saved to exports/sample-interview.mp4', fullMeta.file);
    ok(fullMeta.width === 1080 && fullMeta.height === 1920, 'full export is 1080x1920', JSON.stringify({ w: fullMeta.width, h: fullMeta.height }));
    const fullFile = await saveExport(page, 'sample-interview', fullMeta.file, join(OUT, 'sample-full.mp4'));
    const probe3 = ffprobe(fullFile);
    ok(probe3.streams?.some(s => s.type === 'video' && s.codec === 'h264' && s.width === 1080 && s.height === 1920), 'ffprobe: full export H.264 1080x1920', JSON.stringify(probe3.streams));
    ok(ffmpegCheck(fullFile), 'ffmpeg full decode check passes on full export');
    const projectExports = await page.evaluate(async () => await window.RHENIUM.state.vfs.readJson('sample-interview', 'meta.json'));
    ok(projectExports.exports.length === 2 && projectExports.exports.some(e => e.kind === 'export') && projectExports.exports.some(e => e.kind === 'draft'), 'meta.json lists draft and full export');

    console.log('\nManual two-clip fade transition export');
    const fadeRes = await page.evaluate(async () => {
      const { createProject, readProject, savePreset } = await import('/js/store/projects.js');
      const { exportProject } = await import('/js/render/export.js');
      const vfs = window.RHENIUM.state.vfs;
      const blob = await (await fetch('/sample/sample.mp4')).blob();
      const file = new File([blob], 'fade-sample.mp4', { type: 'video/mp4' });
      await createProject(vfs, { name: 'fade-test', title: 'Fade test', kind: 'interview', options: {}, media: [{ name: file.name, size: file.size, type: file.type, file, handle: null, role: 'main' }] });
      const fresh = await readProject(vfs, 'fade-test');
      fresh.preset.clips = [
        { in: 0, out: 2 },
        { in: 2, out: 4, transition: { type: 'fade', dur: 0.5 } },
      ];
      fresh.preset.end = null;
      fresh.preset.captions = { mode: 'off' };
      await savePreset(vfs, 'fade-test', fresh.preset);
      const res = await exportProject({ vfs, name: 'fade-test', mode: 'draft' });
      return res;
    });
    ok(Math.abs(fadeRes.duration - 3.5) < 0.2, 'two 2 s clips with a 0.5 s fade render to ~3.5 s', String(fadeRes.duration));
    ok(fadeRes.frames >= 100 && fadeRes.frames <= 110, 'fade export frame count ~105', String(fadeRes.frames));
    const fadeFile = await saveExport(page, 'fade-test', fadeRes.file, join(OUT, 'fade-test.mp4'));
    const probe4 = ffprobe(fadeFile);
    ok(Math.abs(probe4.duration - 3.5) < 0.2 && probe4.streams?.some(s => s.type === 'video' && s.width === 540 && s.height === 960), 'ffprobe: fade transition export valid 540x960 ~3.5 s', JSON.stringify({ dur: probe4.duration, streams: probe4.streams }));
    ok(ffmpegCheck(fadeFile), 'ffmpeg full decode check passes on fade export');

    console.log('\nNo off-origin requests / console errors');
    ok(requests.filter(u => !u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:')).length === 0, 'page only talks to its own origin');
    ok(errors.length === 0, 'no page or console errors', JSON.stringify(errors.slice(0, 5)));
  } catch (e) {
    failed++;
    console.log('TEST FAILED:', e.stack || e);
    try { console.log('PAGE TEXT:\n', (await page.locator('body').innerText()).slice(0, 1500)); } catch {}
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
