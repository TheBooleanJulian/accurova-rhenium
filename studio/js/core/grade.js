// Colour grade matrix and rotation zoom compensation, mirrored from longform.py.

export function gradeMatrix(g) {
  g = g || {};
  const e = Math.pow(2, +(g.exposure || 0)), t = +(g.temperature || 0), ti = +(g.tint || 0), s = g.saturation ?? 1;
  const gains = [e * (1 + 0.25 * t), e * (1 - 0.15 * ti), e * (1 - 0.25 * t)];
  const lr = 0.2126, lg = 0.7152, lb = 0.0722;
  const S2 = [
    [lr + (1 - lr) * s, lg - lg * s, lb - lb * s],
    [lr - lr * s, lg + (1 - lg) * s, lb - lb * s],
    [lr - lr * s, lg - lg * s, lb + (1 - lb) * s],
  ];
  return S2.map(row => row.map((v, c) => v * gains[c]));
}

export function gradeNeutral(g) {
  const m = gradeMatrix(g);
  const c = g ? (g.contrast ?? 1) : 1;
  return Math.abs(c - 1) < 1e-4 && m.every((r, i) => r.every((v, k) => Math.abs(v - (i === k ? 1 : 0)) < 1e-4));
}

export function rotZoom(deg, w, h) {
  const a = Math.abs(deg) * Math.PI / 180;
  return Math.cos(a) + Math.max(w / h, h / w) * Math.sin(a);
}
