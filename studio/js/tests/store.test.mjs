import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilityChecks, classifyCapabilities, plainSummary } from '../store/capability.js';
import { validProjectName, safeRelPath, suggestProjectName, kindOfPreset } from '../store/vfs.js';
import {
  defaultPreset, normalizeKind, sanitizeMediaMeta, matchMediaFiles, bundleFromParts, parseProjectFile,
} from '../store/projects.js';
import { validatePicked, humanSize, extOf, isVideoName, isImageName } from '../store/files.js';

test('project names and relative paths are validated', () => {
  assert.equal(validProjectName('jane-tan_01'), true);
  assert.equal(validProjectName('../evil'), false);
  assert.equal(validProjectName(''), false);
  assert.equal(validProjectName('has space'), false);
  assert.equal(safeRelPath('src/talk.words.json'), 'src/talk.words.json');
  assert.throws(() => safeRelPath('../secret'));
  assert.throws(() => safeRelPath('/abs'));
  assert.throws(() => safeRelPath('a\\b'));
  assert.equal(suggestProjectName('Jane Tan — Interview!', ['Jane-Tan-Interview']), 'Jane-Tan-Interview-2');
  assert.equal(suggestProjectName('!!!', []), 'project');
});

test('preset kind detection mirrors studio.py', () => {
  assert.equal(kindOfPreset({ format: 'interview' }), 'interview');
  assert.equal(kindOfPreset({ format: 'presentation' }), 'presentation');
  assert.equal(kindOfPreset({ format: 'reel' }), 'reel');
  assert.equal(kindOfPreset({}), 'reel');
  assert.equal(normalizeKind('photo-recap', { format: 'reel' }), 'photo-recap');
  assert.equal(normalizeKind(undefined, { app_kind: 'photo-recap' }), 'photo-recap');
});

test('default presets are sensible and browser-marked', () => {
  const iv = defaultPreset('interview', 'talk', { destination: 'instagram' }, [{ name: 'a.mp4' }]);
  assert.equal(iv.format, 'interview');
  assert.equal(iv.video, 'a.mp4');
  assert.equal(iv.output.aspect, '9:16');
  assert.equal(iv.captions.mode, 'words');
  assert.equal(iv.punch.mode, 'alternate');
  const pr = defaultPreset('presentation', 'keynote', { destination: 'youtube' }, []);
  assert.equal(pr.format, 'presentation');
  assert.equal(pr.output.aspect, '16:9');
  assert.equal(pr.punch.mode, 'off');
  assert.equal(pr.captions.mode, 'lines');
  const pc = defaultPreset('photo-recap', 'recap', {}, []);
  assert.equal(pc.format, 'reel');
  assert.equal(pc.app_kind, 'photo-recap');
});

test('capabilities: required vs optional and plain summaries', () => {
  const fake = {
    isSecureContext: true, crossOriginIsolated: true, SharedArrayBuffer: function () {},
    navigator: { storage: { getDirectory() {} }, gpu: null },
    indexedDB: {}, Worker: function () {}, VideoDecoder: function () {}, VideoEncoder: function () {},
    AudioDecoder: undefined, AudioEncoder: undefined, WebAssembly: {}, showOpenFilePicker: () => {}, showDirectoryPicker: () => {},
  };
  const res = classifyCapabilities(capabilityChecks(fake));
  assert.equal(res.ok, true);
  assert.equal(res.level, 'warn');                          // webgpu / audio webcodecs optional missing
  assert.ok(res.warnings.length >= 1);
  assert.ok(plainSummary(res).title.includes('Ready'));

  const blocked = classifyCapabilities(capabilityChecks({ navigator: {} }));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.level, 'blocked');
  assert.ok(blocked.blockers.some(c => c.id === 'webcodecs'));
  assert.ok(plainSummary(blocked).title.includes('can’t run'));
});

test('media matching is by base name (case-insensitive) and exact size', () => {
  const media = [
    { id: 'm1', name: 'C0001.MP4', size: 1000 },
    { id: 'm2', name: 'crowd.jpg', size: 50 },
  ];
  const picked = [{ name: 'c0001.mp4', size: 1000 }, { name: 'crowd.jpg', size: 51 }, { name: 'other.bin', size: 5 }];
  const r = matchMediaFiles(media, picked);
  assert.equal(r.fixed.length, 1);
  assert.equal(r.fixed[0].media.id, 'm1');
  assert.deepEqual(r.missing.map(m => m.id), ['m2']);
});

test('bundle export/import round-trip keeps settings, notes and media metadata', () => {
  const preset = defaultPreset('presentation', 'keynote', { destination: 'youtube' });
  const meta = {
    name: 'keynote', title: 'Opening Keynote', kind: 'presentation',
    createdAt: '2026-12-17T10:00:00Z', updatedAt: '2026-12-17T10:05:00Z', options: { captions: true },
    media: sanitizeMediaMeta([{ id: 'm1', name: 'C0001.MP4', size: 1000, role: 'main' }, { id: 'm2', name: 'crowd.jpg', size: 50, role: 'photo' }]),
  };
  const wrapper = bundleFromParts({ name: 'keynote', kind: 'presentation', preset, notes: 'client note', meta });
  assert.equal(wrapper.bundle.v, 1);
  assert.equal(wrapper.bundle.kind, 'presentation');
  assert.equal(wrapper.bundle.notes, 'client note');
  assert.deepEqual(wrapper.bundle.media.map(m => m.path), ['C0001.MP4', 'crowd.jpg']);
  const parsed = parseProjectFile(JSON.stringify(wrapper));
  assert.equal(parsed.name, 'keynote');
  assert.equal(parsed.kind, 'presentation');
  assert.equal(parsed.notes, 'client note');
  assert.deepEqual(parsed.meta.media.map(m => [m.id, m.linked]), [['m1', false], ['m2', false]]);
  assert.equal(parsed.preset.format, 'presentation');
  // Raw bundle (from studio.py / cloud sync) is accepted too.
  const raw = parseProjectFile({ v: 1, name: 'raw-talk', kind: 'interview', preset: '{"format":"interview"}', notes: '', media: [] });
  assert.equal(raw.kind, 'interview');
  assert.throws(() => parseProjectFile('not json'), /valid JSON/);
  assert.throws(() => parseProjectFile({ v: 1, name: '..', preset: '{}' }), /invalid project name/);
  assert.throws(() => parseProjectFile({ v: 1, name: 'ok', preset: '{bad' }), /damaged/);
});

test('picked-file validation gives plain messages', () => {
  const photoOk = validatePicked('photo-recap', [{ name: 'a.jpg', size: 120 }, { name: 'b.png', size: 80 }, { name: 'notes.txt', size: 5 }]);
  assert.equal(photoOk.ok, true);
  assert.equal(photoOk.media.length, 2);
  assert.ok(photoOk.messages.some(m => /skipped/.test(m.title)));
  const photoBad = validatePicked('photo-recap', [{ name: 'a.jpg', size: 120 }]);
  assert.equal(photoBad.ok, false);
  assert.ok(photoBad.messages[0].title.includes('two photos'));
  const talkBad = validatePicked('interview', [{ name: 'cover.jpg', size: 120 }]);
  assert.equal(talkBad.ok, false);
  const talkOk = validatePicked('presentation', [{ name: 'C0001.MP4', size: 1000 }]);
  assert.equal(talkOk.ok, true);
  assert.equal(talkOk.media[0].role, 'main');
  const big = validatePicked('reel', [{ name: 'huge.mov', size: 3e9 }]);
  assert.equal(big.ok, true);
  assert.ok(big.messages.some(m => /Large files/.test(m.title)));
  assert.equal(extOf('A.MP4'), 'mp4');
  assert.equal(isVideoName('a.mov'), true);
  assert.equal(isImageName('b.JPEG'), true);
  assert.equal(humanSize(1500000), '1.5 MB');
});
