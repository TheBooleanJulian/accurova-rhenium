// Edit decision list arithmetic, extracted from studio/index.html and mirrored from edl.py.
// Pure functions only: no DOM, no storage. Shared by the browser-only app, preview and tests.

export const TRANS = {
  fade: 'Dissolve',
  dip_black: 'Dip to black',
  dip_white: 'Dip to white',
  wipe_left: 'Wipe left',
  wipe_right: 'Wipe right',
  slide_left: 'Slide left',
  slide_up: 'Slide up',
  zoom: 'Zoom in',
  circle: 'Circle',
};

export const DEF_PUNCH = {
  interview: { mode: 'alternate', scale: 1.12, min_seg: 1.2 },
  presentation: { mode: 'off' },
};

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const round3 = x => Math.round(x * 1000) / 1000;

export function buildEdl(clips, fps) {
  const out = [];
  for (const c of clips) {
    const ka = Math.round(c.in * fps), kb = Math.round(c.out * fps);
    if (kb - ka >= 2) out.push({ ...c, ka, kb });
  }
  let start = 0, prev = 0;
  out.forEach((c, i) => {
    const n = c.kb - c.ka, t = c.transition || {};
    let ov = 0;
    if (i && TRANS[t.type]) ov = Math.max(0, Math.min(Math.round((t.dur ?? 0.5) * fps), Math.floor(n / 2), Math.floor(prev / 2)));
    c.ov = ov;
    start -= ov;
    c.sf = start;
    c.start = start / fps;
    c.dur = n / fps;
    c.end = c.start + c.dur;
    c.src_in = c.ka / fps;
    c.src_out = c.kb / fps;
    start += n;
    prev = n;
  });
  return { clips: out, fps, dur: start / fps };
}

export function clipAt(E, t) {
  const k = Math.floor(t * E.fps + 1e-6);
  let idx = 0;
  for (let i = 0; i < E.clips.length; i++) {
    if (E.clips[i].sf <= k) idx = i; else break;
  }
  return idx;
}

export function srcAt(E, t) {
  const i = clipAt(E, t), c = E.clips[i];
  if (!c) return [0, 0];
  const local = Math.min(Math.max(0, t - c.start), (c.kb - c.ka - 1) / E.fps);
  return [i, c.src_in + local];
}

export function toEdit(E, src) {
  for (const c of E.clips) if (c.src_in <= src && src <= c.src_out) return c.start + src - c.src_in;
  return null;
}

export function toEditFwd(E, src) {
  const t = toEdit(E, src);
  if (t !== null) return t;
  let best = null;
  for (const c of E.clips) if (c.src_in > src && (!best || c.ka < best.ka)) best = c;
  return best ? best.start : E.dur;
}

export function remapWords(E, words) {
  const out = [];
  for (const w of words || []) {
    const m = (w.start + w.end) / 2, a = toEdit(E, m);
    if (a === null) continue;
    const d = w.end - w.start;
    let st = toEdit(E, w.start);
    if (st === null) st = a - d / 2;
    out.push({ ...w, start: st, end: st + d });
  }
  return out.sort((x, y) => x.start - y.start);
}

export function snapFrame(x, fps) {
  return Math.round(x * fps) / fps;
}

export function cutRange(clips, a, b) {
  const out = [];
  for (const c of clips) {
    if (b <= c.in || a >= c.out) { out.push(c); continue; }
    if (a > c.in) out.push({ ...c, out: a });
    if (b < c.out) {
      const r = { ...c, in: b };
      delete r.transition;
      out.push(r);
    }
  }
  return out;
}

export function restoreRange(clips, a, b, fps) {
  if (clips.some(c => c.in <= a && b <= c.out)) return clips;
  let at = 0;
  clips.forEach((c, i) => { if (c.out <= a + 1e-6) at = i + 1; });
  const out = clips.slice();
  out.splice(at, 0, { in: a, out: b });
  const merged = [];
  for (const c of out) {                                     // join neighbours that now touch in source order
    const p = merged[merged.length - 1];
    if (p && c.in <= p.out + 1.5 / fps && c.in >= p.in && !c.transition) p.out = Math.max(p.out, c.out);
    else merged.push({ ...c });
  }
  return merged;
}

export function splitAt(clips, t, fps) {
  const E = buildEdl(clips, fps), [i, src0] = srcAt(E, t), c = E.clips[i];
  const src = snapFrame(src0, fps);
  if (!c || src - c.src_in < 2 / fps || c.src_out - src < 2 / fps) return null;
  const raw = E.clips.map(x => {
    const r = { ...x };
    for (const k of ['ka', 'kb', 'ov', 'sf', 'start', 'dur', 'end', 'src_in', 'src_out']) delete r[k];
    return r;
  });
  const left = { ...raw[i], out: src }, right = { ...raw[i], in: src };
  delete right.transition;
  return [...raw.slice(0, i), left, right, ...raw.slice(i + 1)];
}

export function rawClips(E) {
  return E.clips.map(x => {
    const r = { ...x, in: round3(x.src_in), out: round3(x.src_out) };
    for (const k of ['ka', 'kb', 'ov', 'sf', 'start', 'dur', 'end', 'src_in', 'src_out']) delete r[k];
    return r;
  });
}
