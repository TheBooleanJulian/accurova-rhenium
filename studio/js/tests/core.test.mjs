import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRANS, buildEdl, clipAt, srcAt, toEdit, toEditFwd, remapWords, snapFrame,
  cutRange, restoreRange, splitAt, rawClips,
} from '../core/edl.js';
import { gradeMatrix, gradeNeutral, rotZoom } from '../core/grade.js';
import {
  cleanWord, prepWords, groupWords, splitLines, lineCues, wordEvents, textState, captionsAt,
} from '../core/subs.js';

const CASES = [
  [{ in: 0, out: 2 }, { in: 5, out: 6.5 }],
  [{ in: 10, out: 12.4 }, { in: 0.0333, out: 1.9, transition: { type: 'fade', dur: 0.5 } },
    { in: 3, out: 3.2, transition: { type: 'dip_black', dur: 1.0 } }, { in: 20, out: 25, transition: { type: 'zoom' } }],
  [{ in: 1, out: 1.03 }, { in: 4, out: 8, transition: { type: 'bogus', dur: 0.5 } }],
];

test('buildEdl handles overlaps, ignored tiny clips and unknown transitions', () => {
  const e0 = buildEdl(CASES[0], 30);
  assert.equal(e0.dur, 3.5);
  assert.deepEqual(e0.clips.map(c => c.ov), [0, 0]);
  const e1 = buildEdl(CASES[1], 30);
  assert.deepEqual(e1.clips.map(c => c.ov), [0, 15, 3, 3]);
  const e2 = buildEdl(CASES[2], 30);
  assert.equal(e2.clips.length, 1);
  assert.equal(e2.clips[0].ov, 0);
});

test('clip lookup, source mapping and remapWords round-trip through edits', () => {
  const E = buildEdl(CASES[1], 30);
  for (let t = 0; t < E.dur; t += 0.137) {
    const i = clipAt(E, t);
    const [j, src] = srcAt(E, t);
    assert.equal(j, i);
    assert.ok(src >= E.clips[i].src_in - 1e-9 && src <= E.clips[i].src_out + 1e-9);
  }
  const s = E.clips[0].src_in + 0.5;
  assert.ok(Math.abs(toEdit(E, s) - (E.clips[0].start + 0.5)) < 1e-9);
  assert.equal(toEditFwd(E, s), toEdit(E, s));
  const words = Array.from({ length: 70 }, (_, i) => ({ w: `w${i}`, start: i * 0.37, end: i * 0.37 + 0.3 }));
  const remapped = remapWords(E, words);
  assert.ok(remapped.length > 0 && remapped.length < words.length);
  for (let i = 1; i < remapped.length; i++) assert.ok(remapped[i].start >= remapped[i - 1].start);
});

test('cutRange / restoreRange / splitAt / rawClips are coherent', () => {
  const clips = [{ in: 0, out: 4 }, { in: 10, out: 14 }];
  const cut = cutRange(clips, 1, 2);
  assert.deepEqual(cut.map(c => [c.in, c.out]), [[0, 1], [2, 4], [10, 14]]);
  const restored = restoreRange(cut, 1, 2, 30);
  assert.deepEqual(restored.map(c => [c.in, c.out]), [[0, 4], [10, 14]]);
  const split = splitAt(clips, 2, 30);
  assert.deepEqual(split.map(c => [c.in, c.out]), [[0, 2], [2, 4], [10, 14]]);
  assert.deepEqual(rawClips(buildEdl(split, 30)).map(c => [c.in, c.out]), [[0, 2], [2, 4], [10, 14]]);
  assert.equal(splitAt(clips, 0.01, 30), null);
  assert.ok(Math.abs(snapFrame(0.1234, 30) - 4 / 30) < 1e-12);
});

test('grade matrix and rotate zoom match known values', () => {
  assert.equal(gradeNeutral({}), true);
  assert.equal(gradeNeutral({ exposure: 0.5 }), false);
  const m = gradeMatrix({ exposure: 0.5, temperature: -0.4, tint: 0.3, saturation: 1.4 });
  assert.equal(m.length, 3);
  assert.ok(m.every(row => row.every(Number.isFinite)));
  assert.ok(Math.abs(rotZoom(0, 1920, 1080) - 1) < 1e-12);
  assert.ok(rotZoom(3, 1920, 1080) > 1);
  assert.ok(rotZoom(-7.5, 1080, 1920) > rotZoom(3, 1920, 1080));
});

test('caption grouping, lines, cues and word events', () => {
  const words = Array.from({ length: 10 }, (_, i) => ({ w: ['hello', 'world', 'this', 'is.', 'a', 'test', 'of', 'captions', 'today', 'ok'][i], start: i * 0.5, end: i * 0.5 + 0.4 }));
  const groups = groupWords(words, 3, 22);
  assert.equal(groups[0].words.length, 3);                 // maxWords caps the first group
  assert.equal(groups[1].words.map(w => w.w).join(' '), 'is.');   // sentence end flushes on the next word
  assert.ok(groups.every(g => g.words.length <= 3));
  assert.deepEqual(splitLines('hello world again', 10), ['hello', 'world again']);
  assert.deepEqual(splitLines('short', 10), ['short']);
  const cues = lineCues(words, 20, 2, 6, 0.8);
  assert.ok(cues.length > 0 && cues.every(c => Array.isArray(c.lines) && c.text === undefined));
  assert.ok(cues.every((c, i) => i === cues.length - 1 || c.end <= cues[i + 1].start + 1e-9));
  const ev = wordEvents(words, 2, 22);
  assert.ok(ev.length > 0 && ev.every(e => e[1] > e[0]));
  assert.equal(cleanWord('um,', {}, true), 'UM,');
  assert.equal(cleanWord('acurova', { acurova: 'Accurova' }), 'Accurova');
  assert.equal(prepWords([{ w: 'rhenium', start: 0, end: 1 }], {}, true)[0].w, 'RHENIUM');
});

test('textState animation and captionsAt lookup', () => {
  const item = { text: 'Hello world', anim_in: 'fade', anim_out: 'fade', anim_dur: 0.4 };
  const start = textState(item, 0.2, 0, 3, 1080, 1920);
  assert.ok(Math.abs(start.o - 0.5) < 1e-9);
  const hold = textState(item, 1.5, 0, 3, 1080, 1920);
  assert.deepEqual(hold, { o: 1, dx: 0, dy: 0, s: 1, chars: null });
  const end = textState(item, 2.8, 0, 3, 1080, 1920);
  assert.ok(end.o < 1 && end.o > 0);
  const typeItem = { text: 'Hello', anim_in: 'type', anim_out: 'none', anim_dur: 0.4 };
  assert.equal(textState(typeItem, 0.2, 0, 3, 1080, 1920).chars, 2);

  const words = [
    { w: 'Hello', start: 0, end: 0.4 }, { w: 'world', start: 0.5, end: 0.9 },
    { w: 'again', start: 1.0, end: 1.4 },
  ];
  const preset = { captions: { mode: 'words' } };
  const plan = { captions: 'words', caption_style: { max_words: 2, max_chars: 22, y: 0.8, size: 0.05, color: 'white', highlight: 'cyan' } };
  assert.equal(captionsAt(0.1, { preset, plan, words }).words[0], 'Hello');
  assert.equal(captionsAt(0.55, { preset, plan, words }).on, 1);
  assert.equal(captionsAt(5, { preset, plan, words }), null);
});

test('transition table is complete', () => {
  for (const k of ['fade', 'dip_black', 'dip_white', 'wipe_left', 'wipe_right', 'slide_left', 'slide_up', 'zoom', 'circle']) {
    assert.ok(TRANS[k], k);
  }
});
