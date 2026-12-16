// Canvas2D overlays for browser export: captions, text overlays, lower thirds, intro, end card and
// transitions. Uses the same maths/palette as the studio preview (core/subs.js + longform.py look).

import { captionsAt, textState } from '../core/subs.js';
import { clamp } from '../core/edl.js';

export const COLORS = { white: '#f0f8ff', cyan: '#00e5ff', magenta: '#ff2ed6', black: '#000000' };
const SAFE_MARGIN = 0.06;

function roundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function wrapLines(ctx, text, maxWidth) {
  const out = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (line && ctx.measureText(test).width > maxWidth) { out.push(line); line = w; }
      else line = test;
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}

export function drawCaption(ctx, cap, W, H) {
  if (!cap) return;
  const st = cap.st;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (cap.mode === 'lines') {
    const size = Math.max(8, Math.round(st.size * H));
    ctx.font = `${st.weight || 600} ${size}px ${st.family || '"IBM Plex Sans", sans-serif'}`;
    const lines = cap.lines || [];
    const lineH = size * 1.25;
    const boxPadX = size * 0.30, boxPadY = size * 0.14;
    const maxW = Math.min(W * (1 - 2 * SAFE_MARGIN), Math.max(...lines.map(l => ctx.measureText(l).width), 1));
    const boxW = maxW + boxPadX * 2, boxH = lineH * lines.length + boxPadY * 2;
    const bottom = clamp(st.y * H, boxH, H - 0.02 * H);
    const top = bottom - boxH;
    ctx.fillStyle = `rgba(0,0,0,${st.box ?? 0.62})`;
    if (Math.abs(st.y - 0.93) < 1e-6 || st.y > 0.85) {
      ctx.fillRect((W - boxW) / 2, top, boxW, boxH);
    } else {
      roundedRect(ctx, (W - boxW) / 2, top, boxW, boxH, size * 0.25);
      ctx.fill();
    }
    ctx.fillStyle = COLORS[st.color || 'white'] || COLORS.white;
    lines.forEach((line, i) => ctx.fillText(line, W / 2, top + boxPadY + lineH * (i + 0.5)));
  } else {
    const size = Math.max(8, Math.round(st.size * H));
    ctx.font = `${st.weight || 700} ${size}px ${st.family || '"Chakra Petch", sans-serif'}`;
    const words = cap.words || [];
    const space = ctx.measureText(' ').width;
    const widths = words.map(w => ctx.measureText(w).width);
    const total = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, words.length - 1);
    let x = (W - total) / 2;
    const y = clamp(st.y * H, size * 0.6, H - size * 0.6);
    const lw = Math.max(2, (st.outline ?? 0.0042) * H * 1.8);
    ctx.lineJoin = 'round';
    ctx.lineWidth = lw;
    words.forEach((w, i) => {
      ctx.strokeStyle = 'rgba(0,0,0,0.92)';
      ctx.strokeText(w, x + widths[i] / 2, y);
      x += widths[i];
      if (i < words.length - 1) { ctx.strokeText(' ', x + space / 2, y); x += space; }
    });
    x = (W - total) / 2;
    words.forEach((w, i) => {
      ctx.fillStyle = i === cap.on ? (COLORS[st.highlight || 'cyan'] || COLORS.cyan) : (COLORS[st.color || 'white'] || COLORS.white);
      ctx.fillText(w, x + widths[i] / 2, y);
      x += widths[i] + (i < words.length - 1 ? space : 0);
    });
  }
  ctx.restore();
}

function drawOutlinedText(ctx, text, x, y, { stroke = 'rgba(0,0,0,0.85)', fill = '#fff', lw = 3 } = {}) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineWidth = lw;
  ctx.strokeStyle = stroke;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function drawTextItem(ctx, item, state, W, H) {
  const text = String(item.text ?? '');
  if (!text.trim()) return;
  const size = Math.max(8, +(item.size || 0.06) * H);
  const fam = item.font === 'sans' ? '"IBM Plex Sans", "Segoe UI", sans-serif' : item.font === 'mono' ? '"Share Tech Mono", monospace' : '"Chakra Petch", "Segoe UI", sans-serif';
  const weight = item.font === 'sans' ? 600 : item.font === 'mono' ? 400 : 700;
  ctx.save();
  ctx.globalAlpha = clamp(state.o, 0, 1);
  ctx.translate(+(item.x ?? 0.5) * W + state.dx, +(item.y ?? 0.5) * H + state.dy);
  ctx.scale(state.s || 1, state.s || 1);
  ctx.font = `${weight} ${size}px ${fam}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let shown = state.chars === null || state.chars === undefined ? text : text.slice(0, state.chars);
  const lines = shown.split('\n');
  const lineH = size * 1.2;
  const box = +(item.box || 0);
  if (box > 0) {
    const widths = lines.map(l => ctx.measureText(l).width);
    const maxW = Math.max(...widths, 1) + size * 0.56, maxH = lineH * lines.length + size * 0.24;
    ctx.fillStyle = `rgba(0,0,0,${box})`;
    ctx.fillRect(-maxW / 2, -maxH / 2, maxW, maxH);
  }
  lines.forEach((line, i) => {
    const y = (i - (lines.length - 1) / 2) * lineH;
    if (box > 0) {
      ctx.fillStyle = COLORS[item.color || 'white'] || COLORS.white;
      ctx.fillText(line, 0, y);
    } else {
      drawOutlinedText(ctx, line, 0, y, { fill: COLORS[item.color || 'white'] || COLORS.white, lw: Math.max(2, H * 0.003 * 1.8) });
    }
  });
  ctx.restore();
}

export function drawLowerThird(ctx, item, W, H, vertical) {
  const p = clamp(Math.min((item._t || 0) / 0.4, (item.dur - (item._t || 0)) / 0.4, 1), 0, 1);
  if (p <= 0) return;
  const x = W * SAFE_MARGIN;
  const baseY = H * (vertical ? 0.575 : 0.8);
  const nameSize = Math.max(12, Math.round(H * 0.04));
  const titleSize = Math.max(10, Math.round(H * 0.024));
  ctx.save();
  ctx.globalAlpha = p;
  ctx.translate(-(1 - p) * W * 0.05, 0);
  ctx.font = `700 ${nameSize}px "Chakra Petch", "Segoe UI", sans-serif`;
  const nameW = ctx.measureText(item.name || '').width;
  ctx.font = `600 ${titleSize}px "IBM Plex Sans", "Segoe UI", sans-serif`;
  const titleW = ctx.measureText(item.title || '').width;
  const boxW = Math.min(W * 0.88, Math.max(nameW, titleW) + nameSize * 1.6);
  const pad = nameSize * 0.55;
  const boxH = nameSize + (item.title ? titleSize * 1.5 : 0) + pad * 2;
  // baseY is the bottom line of the lower third, like the preview's y fraction
  const top = baseY - boxH;
  ctx.fillStyle = 'rgba(8,10,20,0.68)';
  ctx.fillRect(x, top, boxW, boxH);
  ctx.fillStyle = COLORS.cyan;
  ctx.fillRect(x, top, Math.max(3, W * 0.006), boxH);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${nameSize}px "Chakra Petch", "Segoe UI", sans-serif`;
  ctx.fillStyle = COLORS.white;
  ctx.fillText(item.name || '', x + nameSize * 0.75, top + pad + nameSize * 0.48);
  if (item.title) {
    ctx.font = `600 ${titleSize}px "IBM Plex Sans", "Segoe UI", sans-serif`;
    ctx.fillStyle = '#c8d4ea';
    ctx.fillText(item.title, x + nameSize * 0.75, top + pad + nameSize + titleSize * 0.65);
  }
  ctx.restore();
}

export function drawIntro(ctx, intro, t, W, H) {
  const p = clamp(Math.min(t / 0.45, (intro.dur - t) / 0.45, 1), 0, 1);
  if (p <= 0) return;
  ctx.save();
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, `rgba(5,6,13,${0.72 * p})`);
  g.addColorStop(1, `rgba(5,6,13,${0.46 * p})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = p;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const titleSize = Math.max(16, Math.round(H * 0.062));
  ctx.font = `700 ${titleSize}px "Chakra Petch", "Segoe UI", sans-serif`;
  drawOutlinedText(ctx, String(intro.title || ''), W / 2, H * 0.45, { fill: COLORS.white, lw: Math.max(2, H * 0.005) });
  if (intro.subtitle) {
    const subSize = Math.max(12, Math.round(H * 0.028));
    ctx.font = `600 ${subSize}px "IBM Plex Sans", "Segoe UI", sans-serif`;
    drawOutlinedText(ctx, String(intro.subtitle), W / 2, H * 0.45 + titleSize * 1.3, { fill: '#c8d4ea', lw: Math.max(2, H * 0.003) });
  }
  ctx.restore();
}

export function drawEndCard(ctx, end, tLocal, W, H) {
  ctx.save();
  ctx.fillStyle = '#05060d';
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, 'rgba(0,229,255,0.16)');
  g.addColorStop(1, 'rgba(255,43,214,0.18)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const total = Math.max(0.1, end.dur);
  const alpha = clamp(Math.min(tLocal / 0.6, (total - tLocal) / 0.6, 1), 0, 1);
  ctx.globalAlpha = alpha;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = end.lines || ['Thanks for watching'];
  const size = Math.max(18, Math.round(H * 0.052));
  ctx.font = `700 ${size}px "Chakra Petch", "Segoe UI", sans-serif`;
  lines.forEach((line, i) => {
    const y = H * 0.44 + (i - (lines.length - 1) / 2) * size * 1.35;
    drawOutlinedText(ctx, String(line), W / 2, y, { fill: COLORS.white, lw: Math.max(2, H * 0.004) });
  });
  if (end.handle) {
    const hs = Math.max(12, Math.round(H * 0.026));
    ctx.font = `600 ${hs}px "IBM Plex Sans", "Segoe UI", sans-serif`;
    ctx.fillStyle = COLORS.cyan;
    ctx.fillText(String(end.handle), W / 2, H * 0.61);
  }
  // accent rule
  ctx.fillStyle = COLORS.magenta;
  const rw = W * 0.16;
  ctx.fillRect((W - rw) / 2, H * 0.56, rw, Math.max(3, H * 0.004));
  ctx.restore();
}

export function drawOverlays(ctx, plan, t) {
  const W = plan.width, H = plan.height;
  if (t >= plan.duration) {
    if (plan.endCard) drawEndCard(ctx, plan.endCard, t - plan.duration, W, H);
    return;
  }
  if (plan.intro && t < plan.intro.dur) drawIntro(ctx, plan.intro, t, W, H);
  for (const item of plan.lowerThirds) {
    if (t >= item.at && t < item.at + item.dur) {
      drawLowerThird(ctx, { ...item, _t: t - item.at }, W, H, plan.vertical);
    }
  }
  for (const item of plan.texts) {
    if (t >= item.at && t < item.at + item.dur) {
      drawTextItem(ctx, item, textState(item, t, item.at, item.dur, W, H), W, H);
    }
  }
  if (plan.captions.mode !== 'off' && plan.words.length) {
    const cap = captionsAt(t, {
      preset: { captions: {} },
      plan: { captions: plan.captions.mode, caption_style: plan.captions.style },
      words: plan.words,
    });
    if (cap) drawCaption(ctx, cap, W, H);
  }
}

// Draw a transition between the previous clip's frame (`prev`) and the current base frame (`next`).
// Both inputs are canvases of W x H. `type` is one of TRANS keys; `p` is 0..1.
export function drawTransition(ctx, prev, next, type, p, W, H) {
  p = clamp(p, 0, 1);
  const wipe = () => {
    ctx.drawImage(prev, 0, 0, W, H);
    ctx.save();
    if (type === 'wipe_right') ctx.rect(W * (1 - p), 0, W * p, H);
    else ctx.rect(0, 0, W * p, H);
    ctx.clip();
    ctx.drawImage(next, 0, 0, W, H);
    ctx.restore();
  };
  switch (type) {
    case 'dip_black':
    case 'dip_white': {
      const col = type === 'dip_black' ? '#000000' : '#ffffff';
      ctx.drawImage(p < 0.5 ? prev : next, 0, 0, W, H);
      ctx.save();
      ctx.globalAlpha = p < 0.5 ? p * 2 : (1 - p) * 2;
      ctx.fillStyle = col;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      break;
    }
    case 'wipe_left':
    case 'wipe_right': wipe(); break;
    case 'slide_left': {
      ctx.drawImage(prev, -W * p, 0, W, H);
      ctx.drawImage(next, W * (1 - p), 0, W, H);
      break;
    }
    case 'slide_up': {
      ctx.drawImage(prev, 0, -H * p, W, H);
      ctx.drawImage(next, 0, H * (1 - p), W, H);
      break;
    }
    case 'zoom': {
      ctx.drawImage(prev, 0, 0, W, H);
      const s = 0.82 + 0.18 * p;
      ctx.save();
      ctx.globalAlpha = p;
      ctx.translate(W / 2, H / 2);
      ctx.scale(s, s);
      ctx.drawImage(next, -W / 2, -H / 2, W, H);
      ctx.restore();
      break;
    }
    case 'circle': {
      ctx.drawImage(prev, 0, 0, W, H);
      const r = Math.hypot(W, H) / 2 * p;
      ctx.save();
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(next, 0, 0, W, H);
      ctx.restore();
      break;
    }
    default: { // fade / dissolve
      ctx.drawImage(prev, 0, 0, W, H);
      ctx.save();
      ctx.globalAlpha = p;
      ctx.drawImage(next, 0, 0, W, H);
      ctx.restore();
    }
  }
}
