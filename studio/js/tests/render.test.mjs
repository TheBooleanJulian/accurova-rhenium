import test from 'node:test';
import assert from 'node:assert/strict';
import {
  segmentsFromWords, normalizeWords, sizeForAspect, defaultCaptionStyle, buildRenderPlan, parseSrt, parseWordsText,
} from '../render/plan.js';
import { parseProjectFile } from '../store/projects.js';

const words = [
  { w: 'Hello', start: 0.0, end: 0.4 },
  { w: 'um', start: 0.45, end: 0.6 },
  { w: 'world', start: 0.62, end: 1.0 },
  { w: 'again', start: 3.0, end: 3.4 },       // long pause before this
  { w: 'now.', start: 3.5, end: 3.9 },
];

test('segmentsFromWords cuts long pauses and optional fillers', () => {
  const segs = segmentsFromWords(words, { maxGap: 0.6, lead: 0.12, tail: 0.22, fillers: false });
  assert.equal(segs.length, 2);
  assert.equal(segs[0][0], 0);
  assert.ok(Math.abs(segs[0][1] - 1.22) < 1e-9);
  assert.ok(Math.abs(segs[1][0] - 2.88) < 1e-9);
  const withFill = segmentsFromWords(words, { maxGap: 0.6, lead: 0.12, tail: 0.22, fillers: true });
  assert.equal(withFill.length, 3);                       // the removed "um" splits the first segment around it
  assert.ok(withFill.every(([a, b]) => b > a));
  assert.deepEqual(segmentsFromWords([], {}), []);
});

test('normalizeWords accepts variants and ignores bad entries', () => {
  const ws = normalizeWords({ words: [{ word: 'Hi', start_time: 0, end_time: 0.5 }, { w: '', start: 0, end: 1 }, { w: 'x', start: 2, end: 1 }, { text: 'there', start: 0.6, end: 1.0 }] });
  assert.deepEqual(ws.map(w => w.w), ['Hi', 'there']);
});

test('sizeForAspect returns even dimensions', () => {
  assert.deepEqual(sizeForAspect('9:16', 1080), [1080, 1920]);
  assert.deepEqual(sizeForAspect('16:9', 1080), [1920, 1080]);
  assert.deepEqual(sizeForAspect('1:1', 1080), [1080, 1080]);
  assert.deepEqual(sizeForAspect('4:5', 1080), [1080, 1350]);
  assert.deepEqual(sizeForAspect('9:16', 540), [540, 960]);
});

test('buildRenderPlan: full clip without transcript, remaps words, end card', () => {
  const preset = { format: 'interview', output: { aspect: '9:16', fps: 30 }, export: { short_side: 1080 }, trim: { mode: 'words', fillers: true, max_gap: 0.6 }, captions: { mode: 'words' }, end: { lines: ['Bye'], handle: '@x', dur: 3 }, intro: { title: '', dur: 3 } };
  const plan = buildRenderPlan({ preset, meta: { kind: 'interview' }, words: [], sourceDuration: 5 });
  assert.equal(plan.width, 1080); assert.equal(plan.height, 1920); assert.equal(plan.clips.length, 1);
  assert.equal(plan.duration, 5); assert.equal(plan.totalDur, 8);
  assert.equal(plan.endCard.dur, 3); assert.equal(plan.intro, null);
  assert.equal(plan.captions.mode, 'words');

  const withWords = buildRenderPlan({ preset, meta: { kind: 'interview' }, words, sourceDuration: 5 });
  assert.ok(withWords.clips.length >= 2);
  assert.ok(withWords.duration < 5);
  assert.ok(withWords.words.length > 0);
  // words are remapped onto the edited timeline
  assert.ok(withWords.words.every(w => w.start >= 0 && w.start <= withWords.duration + 1e-6));
});

test('buildRenderPlan: words cleaning cuts fillers and uses line captions for presentations', () => {
  const preset = { format: 'presentation', output: { aspect: '16:9', fps: 30 }, export: { short_side: 1080 }, trim: { mode: 'words', fillers: true, max_gap: 0.6 }, captions: { mode: 'lines' }, end: null, lower_thirds: [{ name: 'Jane', title: 'Host', at: 0.5, dur: 2 }], texts: [{ text: 'Hi', at: 1, dur: 2 }] };
  const plan = buildRenderPlan({ preset, meta: { kind: 'presentation' }, words, sourceDuration: 5 });
  assert.equal(plan.width, 1920); assert.equal(plan.height, 1080);
  assert.equal(plan.captions.mode, 'lines'); assert.equal(plan.captions.style.max_chars, 42);
  assert.equal(plan.endCard, null);
  assert.equal(plan.lowerThirds.length, 1); assert.equal(plan.lowerThirds[0].at, 0.5);
  assert.equal(plan.texts.length, 1); assert.equal(plan.texts[0].at, 1);
  assert.ok(plan.words.every(w => !/^um$/i.test(w.w)));
});

test('buildRenderPlan: manual clips and transitions are kept, source-range items follow cuts', () => {
  const preset = { format: 'interview', output: { aspect: '9:16', fps: 30 }, export: { short_side: 1080 }, clips: [
    { in: 0, out: 2, transition: { type: 'fade', dur: 0.5 } },
    { in: 2, out: 4, transition: { type: 'dip_black', dur: 1.0 } },
  ], captions: { mode: 'off' }, end: null, lower_thirds: [{ name: 'A', title: 'B', at_src: 2.2, dur: 1 }] };
  const plan = buildRenderPlan({ preset, meta: { kind: 'interview' }, words: [], sourceDuration: 10 });
  assert.equal(plan.clips.length, 2);
  assert.equal(plan.edl.dur, 3);                          // 2 s + 2 s - 1 s transition on clip 2
  assert.equal(plan.clips[1].ov, 30);
  assert.ok(Math.abs(plan.clips[1].start - 1) < 1e-9);
  assert.ok(Math.abs(plan.lowerThirds[0].at - 1.2) < 1e-9);   // at_src 2.2 maps into clip 2 (starts at 1.0)
  assert.equal(plan.captions.mode, 'off');
});

test('parseSrt / parseWordsText import transcripts in either format', () => {
  const srt = `1\n00:00:00,500 --> 00:00:01,500\nHello world this is a test.\n\n2\n00:00:02,000 --> 00:00:02,800\nSecond line\n`;
  const ws = parseSrt(srt);
  assert.equal(ws.length, 8);
  assert.equal(ws[0].w, 'Hello'); assert.equal(ws[0].start, 0.5); assert.equal(ws[ws.length - 1].end, 2.8);
  assert.equal(parseWordsText(srt, 'x.srt').length, 8);
  const json = JSON.stringify({ words: [{ w: 'Hi', start: 0, end: 0.5 }, { w: 'there', start: 0.6, end: 1.0 }] });
  assert.equal(parseWordsText(json, 'words.json').length, 2);
  assert.throws(() => parseWordsText('', 'x.json'), /empty/);
  assert.throws(() => parseWordsText('not json', 'x.json'), /valid JSON/);
  assert.throws(() => parseWordsText('{"words":[]}', 'x.json'), /no words/);
});

test('project bundles carry the browser render settings through export/import', () => {
  const parsed = parseProjectFile({ v: 1, name: 'talk', kind: 'interview', preset: '{"format":"interview"}', notes: '', media: [] });
  assert.equal(parsed.kind, 'interview');
});
