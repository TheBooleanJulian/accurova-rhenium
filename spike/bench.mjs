// Runs the Phase 0 spike in a real Chromium (Edge) via playwright-core, writes results to
// spike/out/bench-results.json and verifies the exported MP4 with ffprobe.
//
//   node bench.mjs                         # export + whisper base.en on WebGPU and WASM
//   node bench.mjs --no-whisper            # export only
//   node bench.mjs --models Xenova/whisper-tiny.en,Xenova/whisper-base.en
//   node bench.mjs --node-modules <dir>    # where npm install put mediabunny/transformers

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');
const argv = process.argv.slice(2);
const flag = (name, def = null) => { const i = argv.indexOf(name); return i >= 0 ? (argv[i + 1] ?? true) : def; };
const has = (name) => argv.includes(name);

async function loadPlaywright(nodeModules) {
  const candidates = [
    nodeModules ? join(nodeModules, 'playwright-core', 'index.mjs') : null,
    join(HERE, 'node_modules', 'playwright-core', 'index.mjs'),
  ].filter(Boolean);
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error('playwright-core not found; run npm install in spike/ (or pass --node-modules)');
  return (await import(pathToFileURL(hit).href)).chromium;
}

function findEdge() {
  const candidates = [
    process.env.EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('No Edge/Chrome found; set EDGE_PATH');
  return found;
}

function startServer(nodeModules) {
  const args = [join(HERE, 'serve.py'), '--port', String(flag('--port', '8791')), '--quiet'];
  if (nodeModules) args.push('--node-modules', nodeModules);
  const proc = spawn('python', args, { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  proc.stderr.on('data', (d) => { err += d; });
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('server did not start: ' + err)), 10000);
    proc.stdout.on('data', (d) => {
      buf += d;
      const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) { clearTimeout(timer); resolve({ proc, url: m[0] }); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${err}`)); });
  });
}

function ffprobe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { encoding: 'utf8' });
  if (r.status !== 0) return { error: r.stderr || 'ffprobe failed' };
  const data = JSON.parse(r.stdout || '{}');
  return {
    format: {
      format_name: data.format?.format_name, duration: Number(data.format?.duration),
      size: Number(data.format?.size), bit_rate: Number(data.format?.bit_rate),
    },
    streams: (data.streams || []).map((s) => ({
      type: s.codec_type, codec: s.codec_name, profile: s.profile,
      width: s.width, height: s.height, pix_fmt: s.pix_fmt,
      r_frame_rate: s.r_frame_rate, avg_frame_rate: s.avg_frame_rate,
      nb_frames: s.nb_frames, sample_rate: s.sample_rate, channels: s.channels,
      duration: Number(s.duration), bit_rate: Number(s.bit_rate),
    })),
  };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const nodeModules = flag('--node-modules', process.env.RHENIUM_SPIKE_NODE_MODULES || null);
  const chromium = await loadPlaywright(nodeModules);
  const edge = findEdge();
  console.log('browser:', edge);
  const server = await startServer(nodeModules);
  console.log('server:', server.url);
  // (page.goto uses the URL printed by serve.py on the configured port)

  // Persistent profile: the Whisper model cache survives between bench runs.
  const profileDir = join(OUT, String(flag('--profile', 'browser-profile')));
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: edge,
    headless: true,
    acceptDownloads: true,
    args: [
      '--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11',
      '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    ],
  });
  const browser = context;
  const page = context.pages()[0] || await context.newPage();
  const browserLog = [];
  page.on('console', (m) => { const t = `[${m.type()}] ${m.text()}`; browserLog.push(t); if (has('--verbose') || m.type() === 'error') console.log('  page:', t.slice(0, 500)); });
  page.on('pageerror', (e) => { browserLog.push('[pageerror] ' + e.message); console.log('  pageerror:', e.message); });

  const results = { startedAt: new Date().toISOString(), browser: { executable: edge }, results: {} };
  try {
    await page.goto(server.url, { waitUntil: 'load' });
    await page.waitForFunction(() => window.SPIKE?.ready === true, null, { timeout: 15000 });
    const env = await page.evaluate(() => window.SPIKE.envInfo());
    results.env = env;
    console.log('env:', JSON.stringify({ coi: env.crossOriginIsolated, sab: env.sharedArrayBuffer, webgpu: env.webgpu, h264: env.h264 }));

    // ---- Export benchmark ----
    if (!has('--no-export')) {
      console.log('\n=== Export benchmark ===');
      const t0 = Date.now();
      const exp = await page.evaluate(() => window.SPIKE.runExport({ hardwareAcceleration: 'no-preference' }));
      results.results.export = exp;
      console.log(`export: ${exp.frames} frames, ${(exp.timings.totalMs / 1000).toFixed(2)} s total (video loop ${(exp.timings.videoMs / 1000).toFixed(2)} s, audio ${exp.timings.audioMs.toFixed(0)} ms, finalize ${exp.timings.finalizeMs.toFixed(0)} ms), ${(exp.speed.fps).toFixed(1)} fps, ${(exp.speed.realtimeFactor).toFixed(2)}x realtime, ${(exp.output.bytes / 1024 / 1024).toFixed(2)} MB`);
      console.log('encoder:', JSON.stringify(exp.encoderConfig));

      const b64 = await page.evaluate(() => window.SPIKE.getOutputBase64());
      const outFile = join(OUT, 'spike-export.mp4');
      writeFileSync(outFile, Buffer.from(b64, 'base64'));
      const probe = ffprobe(outFile);
      results.results.exportProbe = probe;
      console.log('ffprobe:', JSON.stringify(probe));
    }

    // ---- Whisper benchmark ----
    if (!has('--no-whisper')) {
      console.log('\n=== Whisper benchmark ===');
      const modelsArg = flag('--models', 'Xenova/whisper-base.en');
      const models = String(modelsArg).split(',').map((s) => s.trim()).filter(Boolean);
      const devices = String(flag('--devices', 'webgpu,wasm')).split(',').map((s) => s.trim());
      const wasmDtype = String(flag('--wasm-dtype', 'q8'));
      const webgpuDtype = String(flag('--webgpu-dtype', 'fp16'));
      const configs = [];
      for (const model of models) {
        if (devices.includes('webgpu')) configs.push({ model, device: 'webgpu', dtype: webgpuDtype, label: `webgpu/${webgpuDtype}` });
        if (devices.includes('wasm')) configs.push({ model, device: 'wasm', dtype: wasmDtype, label: `wasm/${wasmDtype}` });
      }
      results.results.whisper = [];
      for (const c of configs) {
        if (has('--warmup-skip') === false) { /* placeholder */ }
        for (const pass of ['cold', 'warm']) {
          if (pass === 'warm' && has('--no-warm')) continue;
          process.stdout.write(`whisper ${c.model} ${c.label} (${pass})... `);
          const started = Date.now();
          let r;
          try {
            r = await page.evaluate((o) => window.SPIKE.runWhisper(o), { model: c.model, device: c.device, dtype: c.dtype, wordTimestamps: true });
            r.pass = pass;
            console.log(`${(r.timings.loadMs / 1000).toFixed(1)}s load + ${(r.timings.transcribeMs / 1000).toFixed(1)}s transcribe = ${(r.speed.realtimeFactor).toFixed(2)}x realtime, ${r.chunks} chunks (${r.wordChunks} word-timed) [${((Date.now() - started) / 1000).toFixed(1)}s wall]`);
            console.log('   text:', (r.text || '').trim().slice(0, 160));
          } catch (e) {
            r = { model: c.model, device: c.device, dtype: c.dtype, pass, error: String(e) };
            console.log('ERROR:', String(e).slice(0, 400));
          }
          results.results.whisper.push(r);
        }
      }
    }
  } catch (e) {
    results.error = String(e?.stack || e);
    console.error('BENCH FAILED:', e);
  } finally {
    results.browserLog = browserLog.slice(-100);
    results.finishedAt = new Date().toISOString();
    writeFileSync(join(OUT, 'bench-results.json'), JSON.stringify(results, null, 2));
    await browser.close().catch(() => {});
    server.proc.kill();
  }
  console.log('\nwrote', join(OUT, 'bench-results.json'));
}

main().catch((e) => { console.error(e); process.exit(1); });
