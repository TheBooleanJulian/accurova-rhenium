// Captions and text-overlay timing, extracted from studio/index.html and mirrored from subs.py /
// captions.py. Pure functions only; canvas drawing lives in the render layer.

export const FONTS = { display: ['"Chakra Petch"', 700], sans: ['"IBM Plex Sans"', 600], mono: ['"Share Tech Mono"', 400] };
export const COLORS = { white: '#f0f8ff', cyan: '#00e5ff', magenta: '#ff2ed6', black: '#000000' };
export const ANIM_IN = [['none', 'None'], ['fade', 'Fade'], ['slide_up', 'Slide up'], ['slide_left', 'Slide in'], ['pop', 'Pop'], ['type', 'Typewriter']];
export const ANIM_OUT = [['none', 'None'], ['fade', 'Fade'], ['slide_down', 'Slide down'], ['slide_right', 'Slide out'], ['pop', 'Pop']];

export function cleanWord(word, fixes = {}, upper = false) {
  const core = String(word).replace(/^\W+|\W+$/g, '');
  const fixed = fixes[String(core).toLowerCase()];
  if (fixed) word = String(word).replace(core, fixed);
  return upper ? String(word).toUpperCase() : String(word);
}

export function prepWords(words, fixes = {}, uppercase = false) {
  return (words || []).map(w => ({ ...w, w: cleanWord(w.w, fixes, uppercase) }));
}

export function groupWords(ws, maxWords = 3, maxChars = 22, maxGap = 0.6) {
  const groups = [];
  let cur = [];
  for (const w of ws || []) {
    const chars = cur.reduce((n, x) => n + x.w.length + 1, 0) + w.w.length;
    const last = cur[cur.length - 1];
    if (cur.length && (cur.length >= maxWords || chars > maxChars || w.start - last.end > maxGap || /[.!?]$/.test(last.w))) {
      groups.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups.map(g => ({ words: g, start: g[0].start, end: g[g.length - 1].end }));
}

export function splitLines(text, maxChars) {
  if (text.length <= maxChars || !text.includes(' ')) return [text];
  let best = -1, bestScore = 1e9;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ' ') {
      const sc = Math.max(i, text.length - i - 1);
      if (sc < bestScore) { bestScore = sc; best = i; }
    }
  }
  return [text.slice(0, best), text.slice(best + 1)];
}

export function lineCues(ws, maxChars = 42, maxLines = 2, maxDur = 6, gap = 0.8, minDur = 1.0) {
  const cues = [];
  let cur = [];
  const txt = a => a.map(x => x.w).join(' ');
  const flush = () => { if (cur.length) cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: txt(cur) }); };
  for (const w of ws || []) {
    if (cur.length) {
      const len = txt(cur).length + 1 + w.w.length, last = cur[cur.length - 1];
      const done = /[.!?]$/.test(last.w) && txt(cur).length > maxChars * 0.5;
      if (len > maxChars * maxLines || w.start - last.end > gap || w.end - cur[0].start > maxDur || done) {
        flush();
        cur = [];
      }
    }
    cur.push(w);
  }
  flush();
  cues.forEach((c, i) => {
    const nxt = i + 1 < cues.length ? cues[i + 1].start - 0.04 : c.end + 2;
    c.end = Math.min(Math.max(c.end + 0.2, c.start + minDur), nxt);
    c.lines = splitLines(c.text, maxChars);
    delete c.text;
  });
  return cues;
}

// Mirror of subs.word_events: group stays up, highlight walks along its words.
export function wordEvents(ws, maxWords = 3, maxChars = 22, holdAfter = 0.25) {
  const groups = groupWords(ws, maxWords, maxChars);
  const ev = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const nxt = gi + 1 < groups.length ? groups[gi + 1].start : 1e9;
    const words = g.words;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const a = i === 0 ? g.start - 0.04 : w.start;
      const b = i + 1 < words.length ? words[i + 1].start : Math.min(g.end + holdAfter, nxt);
      if (b > a) ev.push([a, b, words.map((x, k) => [x.w, k === i]), i === 0]);
    }
  }
  for (let k = 0; k < ev.length - 1; k++) {
    const [a, b, parts, first] = ev[k];
    ev[k] = [a, Math.min(b, ev[k + 1][0]), parts, first];
  }
  return ev.filter(e => e[1] - e[0] > 0.005);
}

// Text overlay in/out animation state. W/H are the output frame size (mirrors subs.text_events timing).
export function textState(item, t, a, d, W, H) {
  const ain = item.anim_in || 'fade', aout = item.anim_out || 'fade';
  let din = +(item.anim_dur || 0.4), dout = din;
  if (ain === 'type') din = Math.max(din, Math.min(2.5, 0.045 * String(item.text || '').length));
  din = ain === 'none' ? 0 : Math.min(din, d * 0.45);
  dout = aout === 'none' ? 0 : Math.min(dout, d * 0.45);
  const st = { o: 1, dx: 0, dy: 0, s: 1, chars: null };
  const dy = H * 0.04, dx = W * 0.05;
  if (din && t < a + din) {
    const p = Math.min(1, Math.max(0, (t - a) / din));
    if (ain === 'fade') st.o = p;
    else if (ain === 'slide_up') { st.o = p; st.dy = (1 - p) * dy; }
    else if (ain === 'slide_left') { st.o = p; st.dx = (1 - p) * dx; }
    else if (ain === 'pop') { st.o = Math.min(1, p / 0.6); st.s = 0.7 + 0.3 * Math.pow(p, 0.6); }
    else if (ain === 'type') st.chars = Math.floor(p * String(item.text || '').length);
  } else if (dout && t > a + d - dout) {
    const p = Math.min(1, Math.max(0, (t - (a + d - dout)) / dout));
    st.o = 1 - p;
    if (aout === 'slide_down') st.dy = p * dy;
    else if (aout === 'slide_right') st.dx = p * dx;
    else if (aout === 'pop') st.s = 1 - 0.3 * p;
  }
  return st;
}

export function outlineShadow(px, color = '#000') {
  const o = Math.max(0.5, px), s = [];
  for (let a = 0; a < 16; a++) {
    const r = a * Math.PI / 8;
    s.push(`${(Math.cos(r) * o).toFixed(2)}px ${(Math.sin(r) * o).toFixed(2)}px 0 ${color}`);
  }
  return s.join(',');
}

// Pure caption lookup (mirrors studio/index.html captionsAt but takes state explicitly).
export function captionsAt(t, { preset = {}, plan = {}, words = [] } = {}) {
  const cc = preset.captions, mode = plan.captions;
  const base0 = plan.caption_style;
  const st = base0 ? { ...base0, ...(cc && typeof cc === 'object' ? Object.fromEntries(Object.entries(cc).filter(([k]) => k !== 'mode')) : {}) } : null;
  if (!st || mode === 'off' || !words.length) return null;
  const up = !!st.uppercase;
  const wds = words.map(w => ({ ...w, w: up ? w.w.toUpperCase() : w.w }));
  if (mode === 'lines') {
    const cues = lineCues(wds, st.max_chars, st.max_lines || 2, st.max_dur || 6);
    const c = cues.find(c => t >= c.start && t < c.end);
    return c ? { mode, st, lines: c.lines } : null;
  }
  const groups = groupWords(wds, st.max_words || 3, st.max_chars || 22);
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i], nxt = i + 1 < groups.length ? groups[i + 1].start - 0.04 : 1e9;
    if (t >= g.start - 0.04 && t < Math.min(g.end + (st.hold_after ?? 0.25), nxt)) {
      let on = 0;
      g.words.forEach((w, k) => { if (w.start <= t) on = k; });
      return { mode, st, words: g.words.map(w => w.w), on };
    }
  }
  return null;
}
