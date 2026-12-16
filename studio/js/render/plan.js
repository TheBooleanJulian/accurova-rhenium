// Builds a browser render plan from a project's preset + media + transcript words.
// Mirrors the relevant parts of cuts.py / longform.py closely enough for the browser export.

import { buildEdl, remapWords, toEditFwd, cutRange, clamp } from '../core/edl.js';

export const FILLERS = new Set(['um', 'uh', 'umm', 'uhh', 'erm', 'er', 'ah', 'ahh', 'mm', 'mmm', 'uhm']);

export function round2(x) { return Math.round(x * 100) / 100; }
export function even(v) { return Math.max(2, Math.round(v / 2) * 2); }

export function cleanWord(w) {
  return String(w || '').replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toLowerCase();
}

export function normalizeWords(input) {
  const arr = Array.isArray(input) ? input : (input && Array.isArray(input.words) ? input.words : []);
  const out = [];
  for (const w of arr) {
    if (!w || typeof w !== 'object') continue;
    const text = String(w.w ?? w.word ?? w.text ?? '').trim();
    const start = Number(w.start ?? w.start_time ?? w.startTime);
    const end = Number(w.end ?? w.end_time ?? w.endTime);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    out.push({ ...w, w: text, start, end });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

function mergeSegs(segs, pad) {
  const out = [];
  for (const [a, b] of segs.slice().sort((x, y) => x[0] - y[0])) {
    if (out.length && a - out[out.length - 1][1] <= pad * 2) out[out.length - 1] = [out[out.length - 1][0], Math.max(out[out.length - 1][1], b)];
    else out.push([a, b]);
  }
  return out;
}

function applyCuts(segs, cuts) {
  let cur = segs;
  for (const [c0, c1] of cuts) {
    const nxt = [];
    for (const [a, b] of cur) {
      if (c1 <= a || c0 >= b) { nxt.push([a, b]); continue; }
      if (c0 > a) nxt.push([a, c0]);
      if (c1 < b) nxt.push([c1, b]);
    }
    cur = nxt;
  }
  return cur;
}

// Port of cuts.segments_from_words (plus optional filler removal). Returns [[start, end], ...] source seconds.
export function segmentsFromWords(words, { maxGap = 0.5, pad = 0.12, lead = 0.15, tail = 0.25, breaks = [], fillers = false, fillerWords = FILLERS } = {}) {
  const ws = normalizeWords(words);
  if (!ws.length) return [];
  let kept = ws, cutBreaks = breaks.map(b => [Number(b[0] ?? b.start), Number(b[1] ?? b.end)]).filter(b => b[1] > b[0]);
  if (fillers) {
    kept = ws.filter(w => !fillerWords.has(cleanWord(w.w)));
    for (const w of ws) if (fillerWords.has(cleanWord(w.w))) cutBreaks.push([w.start, w.end]);
  }
  if (!kept.length) return [];
  const segs = [];
  let s = kept[0].start, e = kept[0].end;
  for (const w of kept.slice(1)) {
    const removed = cutBreaks.some(([b0, b1]) => e - 0.01 <= b0 && b1 <= w.start + 0.01);
    if (w.start - e > maxGap || removed) {
      segs.push([Math.max(0, s - lead), e + tail]);
      s = w.start;
    }
    e = Math.max(e, w.end);
  }
  segs.push([Math.max(0, s - lead), e + tail]);
  const out = mergeSegs(segs, pad);
  return cutBreaks.length ? applyCuts(out, cutBreaks) : out;
}

export function sizeForAspect(aspect, shortSide = 1080) {
  const a = String(aspect || '9:16').trim();
  const ratio = ({ '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1], '4:5': [4, 5], '4:3': [4, 3], '3:4': [3, 4] })[a];
  if (!ratio) return [even(shortSide), even(shortSide)];
  const [rw, rh] = ratio;
  if (rw === rh) return [even(shortSide), even(shortSide)];
  if (rh > rw) return [even(shortSide), even(shortSide * rh / rw)];
  return [even(shortSide * rw / rh), even(shortSide)];
}

export function defaultCaptionStyle(mode, vertical) {
  if (mode === 'lines') {
    return {
      family: '"IBM Plex Sans", "Segoe UI", sans-serif', weight: 600,
      size: vertical ? 0.03 : 0.042, y: vertical ? 0.72 : 0.93,
      color: 'white', box: 0.62,
      max_chars: vertical ? 28 : 42, max_lines: 2, max_dur: 6.0, gap: 0.8,
    };
  }
  return {
    family: '"Chakra Petch", "Segoe UI", sans-serif', weight: 700,
    size: vertical ? 0.044 : 0.06, y: vertical ? 0.7 : 0.87,
    color: 'white', highlight: 'cyan', outline: 0.0042,
    max_words: 3, max_chars: 22, hold_after: 0.25, uppercase: false,
  };
}

function spanFor(E, item, defDur) {
  let t = item.at_src !== undefined ? toEditFwd(E, +item.at_src) : +(item.at ?? 0);
  let d = item.end_src !== undefined ? toEditFwd(E, +item.end_src) - t : +(item.dur ?? defDur);
  t = clamp(t, 0, E.dur);
  return [t, Math.max(0, Math.min(d, E.dur - t))];
}

export function buildRenderPlan({ preset = {}, meta = {}, words = [], sourceDuration = 0, hasAudio = false } = {}) {
  const fps = Math.max(1, Math.round(Number(preset.output?.fps || preset.export?.fps || 30)));
  const kind = meta.kind || (preset.format === 'presentation' ? 'presentation' : preset.format === 'interview' ? 'interview' : 'reel');
  const aspect = preset.output?.aspect || (kind === 'presentation' ? '16:9' : '9:16');
  const shortSide = Number(preset.export?.short_side || 1080);
  const size = sizeForAspect(aspect, shortSide);
  const vertical = size[1] > size[0];
  const srcWords = normalizeWords(words);

  let clips;
  if (Array.isArray(preset.clips) && preset.clips.length) {
    clips = preset.clips.map(c => ({ ...c }));
  } else {
    const trim = preset.trim || {};
    const mode = trim.mode || 'words';
    const start = Math.max(0, +(preset.clip?.start || 0));
    const full = { in: start, out: Math.max(start, +(sourceDuration || 0)) };
    if (mode !== 'none' && srcWords.length) {
      const segs = segmentsFromWords(srcWords, {
        maxGap: trim.max_gap ?? 0.6, lead: trim.lead ?? 0.12, tail: trim.tail ?? 0.22,
        fillers: !!trim.fillers,
      });
      clips = segs.filter(([a, b]) => b - a > 0.02).map(([a, b]) => ({ in: Math.max(start, a), out: Math.min(full.out || Infinity, b) }))
        .filter(c => c.out - c.in > 0.02);
      if (!clips.length) clips = [full];
    } else {
      clips = [full];
    }
    if (Array.isArray(preset.cuts) && preset.cuts.length) {
      clips = cutRange(clips, preset.cuts[0][0], preset.cuts[0][1]);
    }
  }
  const edl = buildEdl(clips, fps);
  const editedWords = remapWords(edl, srcWords);

  const capCfg = preset.captions && typeof preset.captions === 'object' ? preset.captions : {};
  const capMode = preset.captions === 'off' ? 'off' : (capCfg.mode || (kind === 'presentation' ? 'lines' : 'words'));
  const style = { ...defaultCaptionStyle(capMode, vertical) };
  for (const [k, v] of Object.entries(capCfg)) if (k !== 'mode' && k !== '_doc') style[k] = v;
  if (style.family === undefined) style.family = defaultCaptionStyle(capMode, vertical).family;

  const texts = (preset.texts || []).map(item => {
    const [t, d] = spanFor(edl, item, 3);
    return { ...item, at: t, dur: d };
  });
  const lowerThirds = (preset.lower_thirds || []).map(item => {
    const [t, d] = spanFor(edl, item, 4.5);
    return { ...item, at: t, dur: d };
  }).filter(item => item.name || item.title);

  const intro = preset.intro && String(preset.intro.title || '').trim()
    ? { ...preset.intro, dur: Math.max(0.5, +(preset.intro.dur || 3)) } : null;
  const end = preset.end === null ? null : {
    lines: Array.isArray(preset.end?.lines) ? preset.end.lines : [String(preset.end?.lines || 'Thanks for watching')],
    handle: preset.end?.handle ?? '',
    dur: Math.max(0, +(preset.end?.dur ?? 3)),
  };
  const endCard = end && end.dur > 0 ? end : null;
  const duration = edl.dur;
  const totalDur = duration + (endCard ? endCard.dur : 0);

  return {
    kind, fps, size, width: size[0], height: size[1], vertical, aspect,
    edl, clips: edl.clips, duration, totalDur, endCard, intro,
    words: editedWords, sourceWords: srcWords,
    captions: { mode: capMode, style },
    texts, lowerThirds, hasAudio,
    preset,
  };
}

// ---- transcript import ------------------------------------------------------------------------

export function parseSrt(text) {
  const blocks = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const words = [];
  const ts = (s) => {
    const m = String(s).trim().match(/(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/);
    return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + parseInt(m[4].padEnd(3, '0'), 10) / 1000 : NaN;
  };
  for (const b of blocks) {
    const lines = b.split('\n').map(l => l.trim()).filter(Boolean);
    const tIdx = lines.findIndex(l => l.includes('-->'));
    if (tIdx < 0) continue;
    const [a, bb] = lines[tIdx].split('-->').map(ts);
    if (!Number.isFinite(a) || !Number.isFinite(bb) || bb <= a) continue;
    const toks = lines.slice(tIdx + 1).join(' ').split(/\s+/).filter(Boolean);
    if (!toks.length) continue;
    const step = (bb - a) / toks.length;
    toks.forEach((w, i) => words.push({ w, start: round3(a + i * step), end: round3(a + (i + 1) * step) }));
  }
  return words;
}
function round3(x) { return Math.round(x * 1000) / 1000; }

export function parseWordsText(text, filename = '') {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('The transcript file is empty.');
  const isSrt = /\.srt$/i.test(filename) || /-->/.test(raw);
  if (isSrt) {
    const words = parseSrt(raw);
    if (!words.length) throw new Error('No timed captions were found in that .srt file.');
    return words;
  }
  let obj;
  try { obj = JSON.parse(raw); } catch { throw new Error('This transcript is not valid JSON or SRT.'); }
  const words = normalizeWords(obj);
  if (!words.length) throw new Error('This JSON file has no words with start/end times (expected { "words": [{ "w", "start", "end" }] }).');
  return words;
}
