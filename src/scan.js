// Photographed documents shown like a flatbed scan.
// The AI only says where the sheet lies in the photo (its corners and the middle of each edge). Everything
// after that is plain arithmetic on the photo's own pixels: the paper's border is followed closely, the sheet is
// unwarped (perspective, a curved page, folds and creases) and uneven lighting and crease shadows are evened
// out. Nothing is redrawn or filled in, so no word or number can change. Parts of the sheet the photo does
// not show stay grey, so a missing piece is visible. The photo is kept.
import { aiPageOutline } from './ai.js';

// ---------- images ----------
export function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    // an <img> applies the photo's orientation tag, so pixels come out upright
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Bild konnte nicht gelesen werden'));
    };
    img.src = url;
  });
}

function canvasOf(img, w, h) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return { cv, ctx };
}
const fit = (w, h, max) => {
  const s = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
};
const toBlob = (cv, type, q) => new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), type, q));
const pause = () => new Promise((r) => setTimeout(r, 0));

// The size the model looks at an image without resizing it: at most 1568 px a side and 1568 tiles of
// 28 px (the smallest vision limits of current models). Sending exactly this size keeps the returned
// coordinates in this image's pixels.
export function aiSize(w, h, edge = 1568, tokens = 1568) {
  const fits = (a, b) => Math.ceil(a / 28) * 28 <= edge && Math.ceil(b / 28) * 28 <= edge && Math.ceil(a / 28) * Math.ceil(b / 28) <= tokens;
  if (fits(w, h)) return [w, h];
  if (h > w) {
    const [b, a] = aiSize(h, w, edge, tokens);
    return [a, b];
  }
  const aspect = w / h;
  let lo = 1;
  let hi = w;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (fits(mid, Math.max(Math.round(mid / aspect), 1))) lo = mid;
    else hi = mid;
  }
  return [lo, Math.max(Math.round(lo / aspect), 1)];
}

// ---------- outline ----------
// An outline is { c: [tl, tr, br, bl], m: [top, right, bottom, left] }, each point [x, y] as a fraction of
// the photo's width and height. "Top" is the head of the document in reading direction.
const area = (c) => {
  let s = 0;
  for (let i = 0; i < 4; i++) s += c[i][0] * c[(i + 1) % 4][1] - c[(i + 1) % 4][0] * c[i][1];
  return s / 2;
};
const convex = (c) => {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b, d] = [c[i], c[(i + 1) % 4], c[(i + 2) % 4]];
    const z = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
    if (Math.abs(z) < 1e-9) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
};
const okPoint = (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]));
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const straightMids = (c) => [mid(c[0], c[1]), mid(c[1], c[2]), mid(c[2], c[3]), mid(c[3], c[0])];

// Checks and cleans an outline in pixel units (w x h). The corner order must go round clockwise: the other
// way round the result would be a mirror image, so then the corners are ordered by their place in the
// photo instead (the scan then keeps the photo's own orientation). Returns null when it is not usable.
export function cleanOutline(cIn, mIn, w, h) {
  if (!Array.isArray(cIn) || cIn.length !== 4 || !cIn.every(okPoint)) return null;
  let c = cIn.map((p) => [Number(p[0]), Number(p[1])]);
  // points far outside the photo are guesses that cannot be right
  if (c.some(([x, y]) => x < -0.25 * w || x > 1.25 * w || y < -0.25 * h || y > 1.25 * h)) return null;
  let m = Array.isArray(mIn) && mIn.length === 4 && mIn.every(okPoint) ? mIn.map((p) => [Number(p[0]), Number(p[1])]) : null;
  if (!(area(c) > 0) || !convex(c)) {
    const by = (f) => c.reduce((best, p) => (f(p) < f(best) ? p : best));
    const re = [by((p) => p[0] + p[1]), by((p) => p[1] - p[0]), by((p) => -(p[0] + p[1])), by((p) => p[0] - p[1])];
    if (new Set(re).size !== 4) return null;
    c = re.map((p) => [...p]);
    m = null;
    if (!(area(c) > 0) || !convex(c)) return null;
  }
  if (area(c) < 0.08 * w * h) return null;
  const sm = straightMids(c);
  // an edge point counts only near its edge (a curved page bends the edge by a few per cent)
  m = sm.map((s, i) => {
    const p = m?.[i];
    if (!p) return s;
    const [a, b] = [c[i], c[(i + 1) % 4]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return Math.hypot(p[0] - s[0], p[1] - s[1]) <= 0.1 * len ? p : s;
  });
  return { c, m };
}

const norm = (o, w, h) => ({ c: o.c.map(([x, y]) => [x / w, y / h]), m: o.m.map(([x, y]) => [x / w, y / h]) });
const pix = (o, w, h) => ({ c: o.c.map(([x, y]) => [x * w, y * h]), m: o.m.map(([x, y]) => [x * w, y * h]) });

// ---------- refinement: snap each edge to the paper's border ----------
// The AI's points are close; the border of the sheet is a step in brightness (paper on one side, table on the
// other). Along each edge the step is searched a little to both sides; a thin line on the paper (a table
// rule) has the same brightness on both sides and does not count. Weak or inconsistent edges stay as they are.
function grayOf(img, w, h) {
  const { ctx } = canvasOf(img, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  return g;
}
function sampler(g, w, h) {
  return (x, y) => {
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return NaN;
    const ix = Math.min(w - 2, Math.floor(x));
    const iy = Math.min(h - 2, Math.floor(y));
    const fx = x - ix;
    const fy = y - iy;
    const i = iy * w + ix;
    return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy;
  };
}
// The border near P, searched along N (pointing into the sheet) within ±R: a step in brightness with an
// even surface on both sides (a printed line or text next to it is not even). The paper's border is the
// outermost strong step: a dark bar or a frame printed near the border lies further in and must not be taken
// for it (that would cut off what lies outside of it). Returns { s, sign } with s to a tenth of a pixel.
function stepAt(at, P, N, R) {
  const n = 2 * R + 1;
  const score = new Float32Array(n).fill(NaN);
  const step = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = i - R;
    let ma = 0;
    let mb = 0;
    let qa = 0;
    let qb = 0;
    let bad = false;
    for (let q = 2; q <= 6; q++) {
      const a = at(P[0] + (s + q) * N[0], P[1] + (s + q) * N[1]);
      const b = at(P[0] + (s - q) * N[0], P[1] + (s - q) * N[1]);
      if (Number.isNaN(a) || Number.isNaN(b)) {
        bad = true;
        break;
      }
      ma += a;
      mb += b;
      qa += a * a;
      qb += b * b;
    }
    if (bad) continue;
    ma /= 5;
    mb /= 5;
    const sa = Math.sqrt(Math.max(0, qa / 5 - ma * ma));
    const sb = Math.sqrt(Math.max(0, qb / 5 - mb * mb));
    step[i] = ma - mb;
    score[i] = Math.abs(ma - mb) - 0.8 * (sa + sb);
  }
  const ok = (i) => i >= 0 && i < n && Math.abs(step[i]) >= 14 && score[i] >= 8;
  let top = 0;
  for (let i = 0; i < n; i++) if (ok(i)) top = Math.max(top, score[i]);
  if (!top) return null;
  let i = 0;
  while (!(ok(i) && score[i] >= 0.5 * top)) i++;
  // from the outermost strong step to the peak of that same edge
  while (ok(i + 1) && score[i + 1] > score[i]) i++;
  // a step at the very end of the search may lie beyond it: not found here
  if (i <= 0 || i >= n - 1) return null;
  let s = i - R;
  if (i > 0 && i < n - 1 && Number.isFinite(score[i - 1]) && Number.isFinite(score[i + 1])) {
    const den = score[i - 1] - 2 * score[i] + score[i + 1];
    if (den < 0) s += Math.max(-0.5, Math.min(0.5, (score[i - 1] - score[i + 1]) / (2 * den)));
  }
  return { s, sign: Math.sign(step[i]) };
}

// the edge from A to B as a curve through M (a quadratic Bezier with M at t = 0.5), with its normal into the sheet
function edgeCurve(A, B, M, C) {
  const Q = [2 * M[0] - (A[0] + B[0]) / 2, 2 * M[1] - (A[1] + B[1]) / 2];
  return (t) => {
    const u = 1 - t;
    const P = [u * u * A[0] + 2 * u * t * Q[0] + t * t * B[0], u * u * A[1] + 2 * u * t * Q[1] + t * t * B[1]];
    const T = [2 * u * (Q[0] - A[0]) + 2 * t * (B[0] - Q[0]), 2 * u * (Q[1] - A[1]) + 2 * t * (B[1] - Q[1])];
    const len = Math.hypot(T[0], T[1]) || 1;
    let N = [-T[1] / len, T[0] / len];
    if (N[0] * (C[0] - P[0]) + N[1] * (C[1] - P[1]) < 0) N = [-N[0], -N[1]];
    return { P, N };
  };
}

// Follows one edge closely (n pieces), so a fold or a crease that bends the border is followed too.
// Returns the offset from the curve at t = k / n for k = 0..n (NaN where no clear border was found) and how
// many points were found. Points that disagree with their neighbours are dropped (a shadow, a finger).
function traceEdge(at, A, B, M, C, R, n) {
  const curve = edgeCurve(A, B, M, C);
  const s = new Float64Array(n + 1).fill(NaN);
  const sign = new Int8Array(n + 1);
  for (let k = 1; k < n; k++) {
    const { P, N } = curve(k / n);
    const st = stepAt(at, P, N, R);
    if (st) {
      s[k] = st.s;
      sign[k] = st.sign;
    }
  }
  // the paper is brighter (or darker) than the table along the whole edge: keep the majority
  let pos = 0;
  let neg = 0;
  for (let k = 1; k < n; k++) if (sign[k] > 0) pos++;
  else if (sign[k] < 0) neg++;
  const keep = pos >= neg ? 1 : -1;
  for (let k = 1; k < n; k++) if (sign[k] !== keep) s[k] = NaN;
  // a point that jumps away from its neighbours is not the border
  const tol = Math.max(2, 0.004 * Math.hypot(B[0] - A[0], B[1] - A[1]));
  for (let round = 0; round < 2; round++) {
    const drop = [];
    for (let k = 1; k < n; k++) {
      if (Number.isNaN(s[k])) continue;
      const near = [];
      for (let j = k - 1; j >= 1 && near.length < 3; j--) if (!Number.isNaN(s[j])) near.push(s[j]);
      for (let j = k + 1; j < n && near.length < 6; j++) if (!Number.isNaN(s[j])) near.push(s[j]);
      if (near.length < 2) {
        drop.push(k);
        continue;
      }
      near.sort((a, b) => a - b);
      const med = near.length % 2 ? near[(near.length - 1) / 2] : (near[near.length / 2 - 1] + near[near.length / 2]) / 2;
      if (Math.abs(s[k] - med) > tol) drop.push(k);
    }
    for (const k of drop) s[k] = NaN;
  }
  let found = 0;
  for (let k = 1; k < n; k++) if (!Number.isNaN(s[k])) found++;
  return { s, found, curve };
}

// fills the gaps between found offsets in a straight line; the ends (the corners) stay where they are
function fillOffsets(s, n) {
  const out = Float64Array.from(s);
  out[0] = 0;
  out[n] = 0;
  let last = 0;
  for (let k = 1; k <= n; k++) {
    if (Number.isNaN(out[k])) continue;
    for (let j = last + 1; j < k; j++) out[j] = out[last] + ((out[k] - out[last]) * (j - last)) / (k - last);
    last = k;
  }
  return out;
}

// The found offsets with the jitter taken out (a textured table or a little blur moves single points by a pixel
// or two, and that would bend lines across the whole sheet) but with the kinks of folds kept: the closest line
// that bends at few points (an L1 trend filter, solved by reweighted least squares). With pin the corners stay
// at 0; gaps carry no weight.
function smoothOffsets(s, n, lam, pin = true) {
  const N = n + 1;
  const w = new Float64Array(N);
  const y = new Float64Array(N);
  for (let k = 1; k < n; k++)
    if (!Number.isNaN(s[k])) {
      w[k] = 1;
      y[k] = s[k];
    }
  if (pin) w[0] = w[n] = 1e6;
  let f = fillOffsets(s, n);
  const A = new Float64Array(N * N);
  const b = new Float64Array(N);
  for (let it = 0; it < 40; it++) {
    A.fill(0);
    for (let k = 0; k < N; k++) {
      A[k * N + k] = w[k];
      b[k] = w[k] * y[k];
    }
    for (let k = 1; k < n; k++) {
      const c = lam / 2 / Math.max(1e-3, Math.abs(f[k - 1] - 2 * f[k] + f[k + 1]));
      const idx = [k - 1, k, k + 1];
      const dv = [1, -2, 1];
      for (let a = 0; a < 3; a++) for (let bb = 0; bb < 3; bb++) A[idx[a] * N + idx[bb]] += c * dv[a] * dv[bb];
    }
    // symmetric and positive definite: plain elimination
    const M = Float64Array.from(A);
    const r = Float64Array.from(b);
    for (let i = 0; i < N; i++) {
      const p = M[i * N + i];
      for (let j = i + 1; j < Math.min(N, i + 3); j++) {
        const q = M[j * N + i] / p;
        if (!q) continue;
        for (let k = i; k < Math.min(N, i + 3); k++) M[j * N + k] -= q * M[i * N + k];
        r[j] -= q * r[i];
      }
    }
    const next = new Float64Array(N);
    for (let i = N - 1; i >= 0; i--) {
      let v = r[i];
      for (let k = i + 1; k < Math.min(N, i + 3); k++) v -= M[i * N + k] * next[k];
      next[i] = v / M[i * N + i];
    }
    let change = 0;
    for (let k = 0; k < N; k++) change = Math.max(change, Math.abs(next[k] - f[k]));
    f = next;
    if (change < 1e-3) break;
  }
  if (pin) f[0] = f[n] = 0;
  return f;
}

// straight line through points (least squares, both directions): centre and unit direction
function lineFit(pts) {
  if (pts.length < 3) return null;
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
  const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const [x, y] of pts) {
    sxx += (x - cx) ** 2;
    sxy += (x - cx) * (y - cy);
    syy += (y - cy) ** 2;
  }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { p: [cx, cy], d: [Math.cos(a), Math.sin(a)] };
}
function intersect(l1, l2) {
  const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
  if (Math.abs(den) < 0.2) return null; // nearly parallel
  const t = ((l2.p[0] - l1.p[0]) * l2.d[1] - (l2.p[1] - l1.p[1]) * l2.d[0]) / den;
  return [l1.p[0] + t * l1.d[0], l1.p[1] + t * l1.d[1]];
}

const SMOOTH = 4; // how dearly a bend in a traced edge is paid for, in pixels of the grey copy
const FLAT = 0.75; // pixels of the grey copy: closer to the curve than this, an edge is taken as the curve
const MAX_BEND = 15; // degrees: folds of letters bend an edge by up to about 10° in a photo

// the largest change of direction along a polyline, in degrees, comparing the stretches k - step..k and k..k + step
function sharpestBend(pts, step) {
  let top = 0;
  for (let k = step; k + step < pts.length; k++) {
    const a = [pts[k][0] - pts[k - step][0], pts[k][1] - pts[k - step][1]];
    const b = [pts[k + step][0] - pts[k][0], pts[k + step][1] - pts[k][1]];
    const ang = Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
    top = Math.max(top, (ang * 180) / Math.PI);
  }
  return top;
}

// the found points of an edge, smoothed, without the corners (which may still be off)
function smoothedEdge(tr, n) {
  const off = smoothOffsets(tr.s, n, SMOOTH, false);
  const pts = [];
  for (let k = 1; k < n; k++) {
    const { P, N } = tr.curve(k / n);
    pts.push([P[0] + off[k] * N[0], P[1] + off[k] * N[1]]);
  }
  return pts;
}

// Snaps the outline to the paper's border: each edge is followed closely; the middle point is taken from
// there and each corner is where the last stretches of its two edges meet (a folded sheet bends its edges,
// so a curve through the whole edge would miss the corners). Weak or unclear edges stay as they are.
export function refineOutline(g, w, h, o) {
  const at = sampler(g, w, h);
  const R = Math.max(6, Math.round(0.02 * Math.hypot(w, h)));
  const C = [o.c.reduce((s, p) => s + p[0], 0) / 4, o.c.reduce((s, p) => s + p[1], 0) / 4];
  const n = 64;
  const ends = [];
  const m = o.m.map((p) => [...p]);
  let moved = 0;
  for (let e = 0; e < 4; e++) {
    const A = o.c[e];
    const B = o.c[(e + 1) % 4];
    const tr = traceEdge(at, A, B, o.m[e], C, R, n);
    if (tr.found < 0.4 * (n - 1) || sharpestBend(smoothedEdge(tr, n), 3) > MAX_BEND) {
      // no clear border, or the search jumped between borders (the sheet's and the table's)
      ends.push(null);
      continue;
    }
    moved++;
    const pt = (k) => {
      const { P, N } = tr.curve(k / n);
      return [P[0] + tr.s[k] * N[0], P[1] + tr.s[k] * N[1]];
    };
    // the last straight stretch before a corner: grown from the corner inwards while the points stay on a line
    // (a fold further in bends the edge)
    const tol = Math.max(1.5, 0.002 * dist(A, B));
    const stretch = (ks) => {
      const list = [];
      for (const k of ks) {
        if (Number.isNaN(tr.s[k])) continue;
        const p = pt(k);
        if (list.length >= 3) {
          const l = lineFit(list);
          if (Math.abs((p[0] - l.p[0]) * l.d[1] - (p[1] - l.p[1]) * l.d[0]) > tol) break;
        }
        list.push(p);
      }
      return list.length >= 3 ? lineFit(list) : null;
    };
    // searched from the corner over a quarter of the edge, or from the first found point on if the border
    // near the corner lies outside the search (the corner given is far off)
    const q = Math.round(n / 4);
    const from = (k0, dir) => {
      let k = k0;
      while (Number.isNaN(tr.s[k]) && Math.abs(k - k0) < n / 2) k += dir;
      if (Number.isNaN(tr.s[k])) return [];
      return Array.from({ length: q }, (_, i) => k + dir * i).filter((j) => j >= 1 && j <= n - 1);
    };
    ends.push({ a: stretch(from(1, 1)), b: stretch(from(n - 1, -1)) });
    // the middle: the found point there, or between its nearest neighbours
    const h2 = n / 2;
    let lo = h2;
    let hi = h2;
    while (lo > 0 && Number.isNaN(tr.s[lo])) lo--;
    while (hi < n && Number.isNaN(tr.s[hi])) hi++;
    if (lo > 0 && hi < n && hi - lo <= 6) {
      const off = lo === hi ? tr.s[lo] : tr.s[lo] + ((tr.s[hi] - tr.s[lo]) * (h2 - lo)) / (hi - lo);
      const { P, N } = tr.curve(0.5);
      m[e] = [P[0] + off * N[0], P[1] + off * N[1]];
    }
  }
  const c = o.c.map((p, i) => {
    const before = ends[(i + 3) % 4]?.b; // the edge that ends here
    const after = ends[i]?.a; // the edge that starts here
    let q = null;
    if (before && after) q = intersect(before, after);
    else if (before || after) {
      // only one edge is clear: slide the corner onto it
      const l = before || after;
      const t = (p[0] - l.p[0]) * l.d[0] + (p[1] - l.p[1]) * l.d[1];
      q = [l.p[0] + t * l.d[0], l.p[1] + t * l.d[1]];
    }
    return q && dist(q, p) <= 1.5 * R ? q : [...p];
  });
  return { c, m, moved };
}

// The border followed closely for rendering: n + 1 points per edge in the photo's pixels (the corners
// themselves stay as given), or null for an edge without a clear border. Searched only a little to both sides,
// so an outline set by hand is not pulled away.
export function edgeDetail(g, w, h, o, n = 64) {
  const at = sampler(g, w, h);
  const R = Math.max(4, Math.round(0.012 * Math.hypot(w, h)));
  const C = [o.c.reduce((s, p) => s + p[0], 0) / 4, o.c.reduce((s, p) => s + p[1], 0) / 4];
  return [0, 1, 2, 3].map((e) => {
    const tr = traceEdge(at, o.c[e], o.c[(e + 1) % 4], o.m[e], C, R, n);
    if (tr.found < 0.3 * (n - 1)) return null;
    const off = smoothOffsets(tr.s, n, SMOOTH);
    // an edge that runs along the curve anyway keeps the curve
    if (off.every((x) => Math.abs(x) < FLAT)) return null;
    // the border stops being found well before a corner while running away from it: the corner is off, and
    // the edge would have to be bent towards it on a guess
    let first = 1;
    let last = n - 1;
    while (first < n && Number.isNaN(tr.s[first])) first++;
    while (last > 0 && Number.isNaN(tr.s[last])) last--;
    if ((first > 3 && Math.abs(off[first]) > 4 * FLAT) || (last < n - 3 && Math.abs(off[last]) > 4 * FLAT)) return null;
    const pts = [];
    for (let k = 0; k <= n; k++) {
      const { P, N } = tr.curve(k / n);
      pts.push([P[0] + off[k] * N[0], P[1] + off[k] * N[1]]);
    }
    // a sheet's edge bends gently even at a fold; a sharp bend means the search jumped to another border (the
    // table's edge, a sheet underneath), and following it would bend the whole page: keep the curve then
    return sharpestBend(pts, 3) > MAX_BEND ? null : pts;
  });
}

// ---------- detection ----------
// Asks the AI where the sheet is, then snaps the edges. Returns { found, flat, outline, format, moved }.
export async function detectOutline(blob, opts = {}) {
  const img = await loadImage(blob);
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const [aw, ah] = aiSize(W, H);
  const { cv } = canvasOf(img, aw, ah);
  const small = await toBlob(cv, 'image/jpeg', 0.85);
  const r = (await aiPageOutline(small, aw, ah, opts)) || {};
  if (r.found === false) return { found: false };
  if (r.flat === true) return { found: true, flat: true };
  // some answers come as fractions of the image instead of pixels
  const pts = [...(r.corners || []), ...(r.mids || [])].flat().map(Number);
  const frac = pts.length >= 8 && pts.every((v) => Number.isFinite(v) && v >= -0.3 && v <= 1.3);
  const scale = (list) => (frac && Array.isArray(list) ? list.map((p) => (Array.isArray(p) ? [p[0] * aw, p[1] * ah] : p)) : list);
  const o = cleanOutline(scale(r.corners), scale(r.mids), aw, ah);
  if (!o) return { found: false };
  const format = typeof r.format === 'string' ? r.format : null;
  // the edges are searched on a sharper copy of the photo
  const [gw, gh] = fit(W, H, 1600);
  const g = grayOf(img, gw, gh);
  const ref = refineOutline(g, gw, gh, pix(norm(o, aw, ah), gw, gh));
  const back = cleanOutline(ref.c, ref.m, gw, gh);
  const outline = back ? norm(back, gw, gh) : norm(o, aw, ah);
  return { found: true, flat: false, outline, format, moved: back ? ref.moved : 0 };
}

// ---------- geometry ----------
// homography of the unit square onto the quad tl, tr, br, bl (Heckbert)
function squareToQuad(c) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  let g = 0;
  let h = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
  }
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}
function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
const apply = (m, x, y) => {
  const z = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z];
};

// Width : height of the real sheet, from the perspective of its four corners (Zhang & He, whiteboard
// scanning) with the camera's centre in the middle of the photo. The focal length that formula needs is
// poorly fixed by slightly misplaced corners when the photo is taken almost straight from above, so its
// estimate is weighed against a phone camera's usual one (about 0.65 x the photo's diagonal) by how much it
// moves when a corner moves by 0.1 %. In simulated photos of A4 sheets this keeps 96 % within 5 %.
function zhang(c, u0, v0) {
  const P = c.map(([x, y]) => [x - u0, y - v0, 1]);
  const [m1, m2, m4, m3] = P; // tl, tr, br, bl
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
  const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  return { n2, n3, f2: -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]) };
}
const ratioAt = ({ n2, n3 }, f2) => Math.sqrt((n2[0] ** 2 + n2[1] ** 2) / f2 + n2[2] ** 2) / Math.sqrt((n3[0] ** 2 + n3[1] ** 2) / f2 + n3[2] ** 2);
// the camera's focal length in pixels, as weighed above
export function focalOf(c, u0, v0) {
  const d = Math.hypot(2 * u0, 2 * v0);
  const base = zhang(c, u0, v0);
  const prior = Math.log(0.65 * d);
  const priorSpread = 0.35;
  let logf = prior;
  if (base.f2 > 0 && Number.isFinite(base.f2)) {
    const est = 0.5 * Math.log(base.f2);
    const eps = 0.001 * d;
    let ss = 0;
    let ok = true;
    for (let i = 0; i < 4 && ok; i++)
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const moved = c.map((p) => [...p]);
        moved[i][0] += dx * eps;
        moved[i][1] += dy * eps;
        const z = zhang(moved, u0, v0);
        if (!(z.f2 > 0) || !Number.isFinite(z.f2)) {
          ok = false;
          break;
        }
        ss += (0.5 * Math.log(z.f2) - est) ** 2;
      }
    if (ok) {
      const s2 = Math.max(1e-6, ss / 2);
      logf = (est / s2 + prior / priorSpread ** 2) / (1 / s2 + 1 / priorSpread ** 2);
    }
  }
  return Math.min(2 * d, Math.max(0.35 * d, Math.exp(logf)));
}
export function sheetAspect(c, u0, v0) {
  const f = focalOf(c, u0, v0);
  const r = ratioAt(zhang(c, u0, v0), f * f);
  return Number.isFinite(r) && r > 0.1 && r < 10 ? r : null;
}
export function scanAspect(c, W, H, format) {
  let r = sheetAspect(c, W / 2, H / 2) || (dist(c[0], c[1]) + dist(c[3], c[2])) / (dist(c[0], c[3]) + dist(c[1], c[2]));
  // DIN paper (A4, A5): the exact ratio when the estimate is close
  const iso = r < 1 ? Math.SQRT1_2 : Math.SQRT2;
  const tol = /^(A4|A5|A3)$/i.test(format || '') ? 0.08 : 0.05;
  if (Math.abs(r / iso - 1) < tol) r = iso;
  return r;
}

// ---------- rendering ----------
const OUTSIDE = 217; // grey for parts of the sheet the photo does not show
const EDGE = 0.003;

// Even out the lighting: the paper's colour is estimated in blocks (the brightest tenth of each block,
// widened to the neighbours so text and small logos don't count, never darker than half the paper),
// smoothed, and each pixel divided by it. Ink keeps its share of the paper's brightness and its colour;
// nothing is thresholded away.
function evenLight(img, mask) {
  const { width: W, height: H, data } = img;
  const b = Math.max(12, Math.round(Math.max(W, H) / 110));
  const gw = Math.ceil(W / b);
  const gh = Math.ceil(H / b);
  const bg = new Float32Array(gw * gh * 3);
  const has = new Uint8Array(gw * gh);
  const hist = new Uint32Array(256);
  for (let by = 0; by < gh; by++)
    for (let bx = 0; bx < gw; bx++) {
      hist.fill(0);
      let n = 0;
      const x1 = Math.min(W, (bx + 1) * b);
      const y1 = Math.min(H, (by + 1) * b);
      for (let y = by * b; y < y1; y++)
        for (let x = bx * b, i = y * W + x; x < x1; x++, i++) {
          if (mask[i]) continue;
          const j = i * 4;
          hist[(data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8]++;
          n++;
        }
      if (n < b * b * 0.3) continue;
      let need = Math.max(1, Math.round(n * 0.1));
      let p = 255;
      for (; p > 0; p--) {
        need -= hist[p];
        if (need <= 0) break;
      }
      let r = 0;
      let g = 0;
      let bl = 0;
      let k = 0;
      for (let y = by * b; y < y1; y++)
        for (let x = bx * b, i = y * W + x; x < x1; x++, i++) {
          if (mask[i]) continue;
          const j = i * 4;
          if ((data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8 < p) continue;
          r += data[j];
          g += data[j + 1];
          bl += data[j + 2];
          k++;
        }
      const q = (by * gw + bx) * 3;
      bg[q] = r / k;
      bg[q + 1] = g / k;
      bg[q + 2] = bl / k;
      has[by * gw + bx] = 1;
    }
  const lum = (q) => 0.299 * bg[q] + 0.587 * bg[q + 1] + 0.114 * bg[q + 2];
  // widen: each block takes the brightest of its neighbours
  const wide = new Float32Array(bg.length);
  const wideHas = new Uint8Array(has.length);
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      let best = -1;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= gw || yy >= gh || !has[yy * gw + xx]) continue;
          const q = (yy * gw + xx) * 3;
          if (best < 0 || lum(q) > lum(best)) best = q;
        }
      if (best < 0) continue;
      const q = (y * gw + x) * 3;
      wide[q] = bg[best];
      wide[q + 1] = bg[best + 1];
      wide[q + 2] = bg[best + 2];
      wideHas[y * gw + x] = 1;
    }
  const lums = [];
  for (let i = 0; i < gw * gh; i++) if (wideHas[i]) lums.push(0.299 * wide[i * 3] + 0.587 * wide[i * 3 + 1] + 0.114 * wide[i * 3 + 2]);
  if (!lums.length) return;
  lums.sort((x, y) => x - y);
  const paper = Math.max(60, lums[Math.floor(lums.length * 0.8)]);
  // blocks without paper (or none at all) take the paper's colour; dark areas (a big logo) are not
  // brightened beyond half the paper's brightness
  let pr = 0;
  let pg = 0;
  let pb = 0;
  let pn = 0;
  for (let i = 0; i < gw * gh; i++)
    if (wideHas[i]) {
      pr += wide[i * 3];
      pg += wide[i * 3 + 1];
      pb += wide[i * 3 + 2];
      pn++;
    }
  for (let i = 0; i < gw * gh; i++) {
    const q = i * 3;
    if (!wideHas[i]) {
      wide[q] = pr / pn;
      wide[q + 1] = pg / pn;
      wide[q + 2] = pb / pn;
    }
    const l = 0.299 * wide[q] + 0.587 * wide[q + 1] + 0.114 * wide[q + 2];
    if (l < 0.5 * paper) {
      const s = (0.5 * paper) / Math.max(1, l);
      wide[q] *= s;
      wide[q + 1] *= s;
      wide[q + 2] *= s;
    }
  }
  // smooth twice with a 3 x 3 box
  let cur = wide;
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(cur.length);
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        let r = 0;
        let g = 0;
        let bl = 0;
        let k = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
            const q = (yy * gw + xx) * 3;
            r += cur[q];
            g += cur[q + 1];
            bl += cur[q + 2];
            k++;
          }
        const q = (y * gw + x) * 3;
        next[q] = r / k;
        next[q + 1] = g / k;
        next[q + 2] = bl / k;
      }
    cur = next;
  }
  for (let y = 0; y < H; y++) {
    const fy = Math.max(0, Math.min(gh - 1, (y + 0.5) / b - 0.5));
    const iy = Math.min(gh - 2, Math.floor(fy));
    const ty = gh > 1 ? fy - iy : 0;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (mask[i]) continue;
      const fx = Math.max(0, Math.min(gw - 1, (x + 0.5) / b - 0.5));
      const ix = Math.min(gw - 2, Math.floor(fx));
      const tx = gw > 1 ? fx - ix : 0;
      const q00 = (Math.max(0, iy) * gw + Math.max(0, ix)) * 3;
      const q01 = q00 + (gw > 1 ? 3 : 0);
      const q10 = q00 + (gh > 1 ? gw * 3 : 0);
      const q11 = q10 + (gw > 1 ? 3 : 0);
      const j = i * 4;
      for (let ch = 0; ch < 3; ch++) {
        const v = (cur[q00 + ch] * (1 - tx) + cur[q01 + ch] * tx) * (1 - ty) + (cur[q10 + ch] * (1 - tx) + cur[q11 + ch] * tx) * ty;
        data[j + ch] = (data[j + ch] * 255) / Math.max(1, v);
      }
    }
  }
}

// Creases. A fold leaves a narrow shadow across the sheet, too narrow for evenLight's estimate of the paper.
// The paper's brightness is measured along the scan in strips (the brighter quarter of each strip's row, so
// text in between does not count); a dip that runs through the strips from one border of the sheet to the
// other is a crease and is lifted back to the paper's brightness, ink included. Printed lines are too thin
// to count; grey bands, tables and text stop short of the borders and stay as they are.
function evenFolds(img, mask) {
  const { width: W, height: H, data } = img;
  const mm = Math.max(W, H) / 297; // about one millimetre (A4)
  const lum = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < lum.length; i++, j += 4) lum[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  for (const vertical of [false, true]) {
    const len = vertical ? W : H; // positions along the profile
    const span = vertical ? H : W; // the extent a crease crosses
    // strips across: a narrow one at each border (where nothing is printed) and ten in between
    const edge = Math.max(3, Math.round(0.03 * span));
    const cuts = [0, edge];
    for (let k = 1; k < 10; k++) cuts.push(Math.round(edge + ((span - 2 * edge) * k) / 10));
    cuts.push(span - edge, span);
    const S = cuts.length - 1;
    const prof = Array.from({ length: S }, () => new Float32Array(len).fill(NaN));
    const hist = new Uint32Array(256);
    for (let pos = 0; pos < len; pos++)
      for (let s = 0; s < S; s++) {
        hist.fill(0);
        let n = 0;
        for (let a = cuts[s]; a < cuts[s + 1]; a++) {
          const i = vertical ? a * W + pos : pos * W + a;
          if (mask[i]) continue;
          hist[lum[i]]++;
          n++;
        }
        if (n < 0.3 * (cuts[s + 1] - cuts[s])) continue;
        let need = Math.max(1, Math.round(0.25 * n));
        let v = 255;
        for (; v > 0; v--) {
          need -= hist[v];
          if (need <= 0) break;
        }
        prof[s][pos] = v;
      }
    // closing (largest, then smallest nearby): printed lines thinner than about a millimetre drop out
    const run = (arr, r, pick) => {
      const out = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        let best = NaN;
        for (let j = Math.max(0, i - r); j <= Math.min(len - 1, i + r); j++) {
          const v = arr[j];
          if (Number.isNaN(v)) continue;
          if (Number.isNaN(best) || pick(v, best)) best = v;
        }
        out[i] = best;
      }
      return out;
    };
    const r1 = Math.max(2, Math.round(0.45 * mm));
    const r2 = Math.round(15 * mm);
    const ratio = prof.map((p) => {
      const closed = run(run(p, r1, (a, b) => a > b), r1, (a, b) => a < b);
      const base = run(closed, r2, (a, b) => a > b);
      return closed.map((v, i) => (Number.isNaN(v) || !(base[i] > 0) ? NaN : Math.min(1, v / base[i])));
    });
    // a crease may run a little slanted: each strip's dip is widened before the strips are compared
    const slant = Math.max(3, Math.round(0.004 * span));
    const dips = ratio.map((d) => {
      const out = new Uint8Array(len);
      for (let i = 0; i < len; i++) if (d[i] < 0.97) for (let j = Math.max(0, i - slant); j <= Math.min(len - 1, i + slant); j++) out[j] = 1;
      return out;
    });
    const line = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      let measured = 0;
      let dipping = 0;
      for (let s = 0; s < S; s++) {
        if (Number.isNaN(ratio[s][i])) continue;
        measured++;
        if (dips[s][i]) dipping++;
      }
      const outer = (s) => Number.isNaN(ratio[s][i]) || dips[s][i];
      line[i] = measured >= 6 && dipping >= measured - 1 && outer(0) && outer(S - 1) ? 1 : 0;
    }
    // each run of crease positions: not too wide (that is a lighting matter) and not too dark (that is print)
    for (let i = 0; i < len; ) {
      if (!line[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j < len && line[j]) j++;
      const a = Math.max(0, i - slant);
      const b = Math.min(len, j + slant);
      let deepest = 1;
      let at = a;
      for (let k = a; k < b; k++) {
        const ds = ratio.map((d) => d[k]).filter((v) => !Number.isNaN(v)).sort((x, y) => x - y);
        if (ds.length && ds[ds.length >> 1] < deepest) {
          deepest = ds[ds.length >> 1];
          at = k;
        }
      }
      // a shadow keeps the paper's colour; a coloured band at the border does not
      const rgb = [0, 0, 0];
      for (const [t0, t1] of [[0, cuts[1]], [cuts[S - 1], span]])
        for (let t = t0; t < t1; t++) {
          const idx = vertical ? t * W + at : at * W + t;
          if (mask[idx]) continue;
          for (let ch = 0; ch < 3; ch++) rgb[ch] += data[idx * 4 + ch];
        }
      const hue = (Math.max(...rgb) - Math.min(...rgb)) / Math.max(1, (rgb[0] + rgb[1] + rgb[2]) / 3);
      if (j - i <= 25 * mm && deepest >= 0.6 && hue <= 0.06) {
        const centre = cuts.slice(0, S).map((c, s) => (c + cuts[s + 1]) / 2);
        for (let k = a; k < b; k++) {
          const f = ratio.map((d) => (Number.isNaN(d[k]) ? 1 : 1 / Math.max(0.6, d[k])));
          for (let t = 0; t < span; t++) {
            const idx = vertical ? t * W + k : k * W + t;
            if (mask[idx]) continue;
            let s = 0;
            while (s < S - 2 && centre[s + 1] < t) s++;
            const w = Math.max(0, Math.min(1, (t - centre[s]) / (centre[s + 1] - centre[s])));
            const g = f[s] * (1 - w) + f[s + 1] * w;
            if (g <= 1.001) continue;
            const q = idx * 4;
            data[q] *= g;
            data[q + 1] *= g;
            data[q + 2] *= g;
            lum[idx] = Math.min(255, lum[idx] * g);
          }
        }
      }
      i = j;
    }
  }
}

// light tone curve: clean paper white, ink a little deeper
function toneCurve(img, mask) {
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(255 * Math.min(1, i / 243) ** 1.1);
  const d = img.data;
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) {
    if (mask[i]) continue;
    d[j] = lut[d[j]];
    d[j + 1] = lut[d[j + 1]];
    d[j + 2] = lut[d[j + 2]];
  }
}

// Where each point of the scan lies in the photo. The sheet is first flattened by the perspective of its four
// corners (the unit square); inside that square each edge is bent as the paper's border runs (the followed
// border where there is one, else the curve through the edge's middle point), and the inside follows its edges
// (a Coons patch). A folded sheet is not flat: a part that rises towards the camera looks bigger and a tilted
// part shorter, so the points along each edge are spaced by their true distance on the paper. That distance
// comes from the camera's view: across the sheet, every row has the sheet's width and runs in the same
// direction (the direction of the top and bottom edges), which fixes how far away each row is.
// detail: the followed border per edge (edgeDetail) in the same pixels as c and m, or null.
// center, focal: the camera's centre and focal length in those pixels (omitted: no spacing by true distance).
export function sheetMap(c, m, detail, center = null, focal = 0) {
  const Hm = squareToQuad(c);
  const Hi = invert3(Hm);
  const K = 256;
  const lim = (v) => Math.max(-0.08, Math.min(0.08, v));
  // per edge: how far it lies off the square, sampled along it (top, right, bottom, left)
  const tables = [0, 1, 2, 3].map((e) => {
    const along = e % 2 ? 1 : 0; // the coordinate along the edge in the square
    const base = e === 1 || e === 2 ? 1 : 0; // where the straight edge would be
    const tab = new Float64Array(K + 1);
    const pts = detail?.[e]?.map((p) => apply(Hi, p[0], p[1])).filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]));
    if (pts && pts.length >= 3) {
      const list = pts.map((q) => [q[along], lim(q[1 - along] - base)]).filter((q) => q[0] > 0 && q[0] < 1);
      list.push([0, 0], [1, 0]);
      list.sort((a, b) => a[0] - b[0]);
      let j = 0;
      for (let i = 0; i <= K; i++) {
        const t = i / K;
        while (j < list.length - 2 && list[j + 1][0] < t) j++;
        const [t0, v0] = list[j];
        const [t1, v1] = list[j + 1];
        tab[i] = t1 > t0 ? v0 + ((v1 - v0) * Math.max(0, Math.min(1, (t - t0) / (t1 - t0)))) : v0;
      }
    } else {
      const q = apply(Hi, m[e][0], m[e][1]);
      const d = lim(q[1 - along] - base);
      for (let i = 0; i <= K; i++) tab[i] = (4 * i * (K - i) * d) / (K * K);
    }
    return tab;
  });
  const look = (tab, t) => {
    const f = Math.max(0, Math.min(K, t * K));
    const i = Math.min(K - 1, Math.floor(f));
    return tab[i] + (tab[i + 1] - tab[i]) * (f - i);
  };
  const [top, right, bottom, left] = tables;
  // each edge as a point in the square at its own parameter t
  const edgePt = [
    (t) => [t, look(top, t)],
    (t) => [1 + look(right, t), t],
    (t) => [t, 1 + look(bottom, t)],
    (t) => [look(left, t), t],
  ];
  // for each edge: the parameter t at a given share of its true length (identity when unknown)
  const spacing = [null, null, null, null];
  if (center && focal > 0) {
    const ray = (q) => {
      const [x, y] = apply(Hm, q[0], q[1]);
      return [(x - center[0]) / focal, (y - center[1]) / focal, 1];
    };
    const dir = (h) => {
      const v = [(h[0] - center[0] * h[2]) / focal, (h[1] - center[1] * h[2]) / focal, h[2]];
      const l = Math.hypot(v[0], v[1], v[2]);
      return l > 0 ? v.map((x) => x / l) : null;
    };
    // the directions of the sheet's rows and columns in space (the vanishing points of opposite edges)
    const du = dir([Hm[0], Hm[3], Hm[6]]);
    const dv = dir([Hm[1], Hm[4], Hm[7]]);
    // pairs of opposite edges: left/right are spaced by rows (direction du), top/bottom by columns (dv)
    for (const [ea, eb, d] of [[3, 1, du], [0, 2, dv]]) {
      if (!d) continue;
      const lenA = [0];
      const lenB = [0];
      let prevA = null;
      let prevB = null;
      let ok = true;
      for (let k = 0; k <= K && ok; k++) {
        const t = k / K;
        const ra = ray(edgePt[ea](t));
        const rb = ray(edgePt[eb](t));
        // za * ra + d = zb * rb (the row from a to b has the sheet's size and runs along d): least squares
        const a11 = ra[0] * ra[0] + ra[1] * ra[1] + ra[2] * ra[2];
        const a12 = -(ra[0] * rb[0] + ra[1] * rb[1] + ra[2] * rb[2]);
        const a22 = rb[0] * rb[0] + rb[1] * rb[1] + rb[2] * rb[2];
        const b1 = -(ra[0] * d[0] + ra[1] * d[1] + ra[2] * d[2]);
        const b2 = rb[0] * d[0] + rb[1] * d[1] + rb[2] * d[2];
        const det = a11 * a22 - a12 * a12;
        const za = (b1 * a22 - a12 * b2) / det;
        const zb = (a11 * b2 - a12 * b1) / det;
        if (!(za > 0) || !(zb > 0) || !Number.isFinite(za) || !Number.isFinite(zb)) ok = false;
        const pa = ra.map((x) => x * za);
        const pb = rb.map((x) => x * zb);
        if (prevA) {
          lenA.push(lenA[k - 1] + Math.hypot(pa[0] - prevA[0], pa[1] - prevA[1], pa[2] - prevA[2]));
          lenB.push(lenB[k - 1] + Math.hypot(pb[0] - prevB[0], pb[1] - prevB[1], pb[2] - prevB[2]));
        }
        prevA = pa;
        prevB = pb;
      }
      if (!ok) continue;
      for (const [e, len] of [[ea, lenA], [eb, lenB]]) {
        const total = len[K];
        if (!(total > 0)) continue;
        // invert: t at each share of the length
        const inv = new Float64Array(K + 1);
        let j = 0;
        let worst = 0;
        for (let i = 0; i <= K; i++) {
          const want = (i / K) * total;
          while (j < K - 1 && len[j + 1] < want) j++;
          const span = len[j + 1] - len[j];
          inv[i] = (j + (span > 0 ? Math.max(0, Math.min(1, (want - len[j]) / span)) : 0)) / K;
          worst = Math.max(worst, Math.abs(inv[i] - i / K));
        }
        // a spacing that differs wildly from the perspective's is a wrong reading, not a fold
        if (worst <= 0.12) spacing[e] = inv;
      }
    }
  }
  const param = (e, t) => (spacing[e] ? look(spacing[e], t) : t);
  return (u, v) => {
    const L = edgePt[3](param(3, v));
    const R = edgePt[1](param(1, v));
    const T = edgePt[0](param(0, u));
    const B = edgePt[2](param(2, u));
    const x = (1 - u) * L[0] + u * R[0] + (1 - v) * T[0] + v * B[0] - u;
    const y = (1 - u) * L[1] + u * R[1] + (1 - v) * T[1] + v * B[1] - v;
    return apply(Hm, x, y);
  };
}

// The photo at working size and where each point of the scan comes from: at(u, v) for u, v in 0..1, in the
// working photo's pixels; W x H is the scan's size.
export async function scanGeometry(blob, outline, { format = null, maxSide = 2800 } = {}) {
  const img = await loadImage(blob);
  const [sw, sh] = fit(img.naturalWidth, img.naturalHeight, 3600);
  const c = outline.c.map(([x, y]) => [x * sw, y * sh]);
  const m = outline.m.map(([x, y]) => [x * sw, y * sh]);
  // the paper's border, followed on a smaller grey copy
  const [gw, gh] = fit(img.naturalWidth, img.naturalHeight, 1600);
  const [kx, ky] = [gw / sw, gh / sh];
  const small = (list) => list.map(([x, y]) => [x * kx, y * ky]);
  const detail = edgeDetail(grayOf(img, gw, gh), gw, gh, { c: small(c), m: small(m) });
  const edges = detail.map((pts) => pts && pts.map(([x, y]) => [x / kx, y / ky]));
  const at = sheetMap(c, m, edges, [sw / 2, sh / 2], focalOf(c, sw / 2, sh / 2));
  const ratio = scanAspect(c, sw, sh, format);
  const longSrc = Math.max(dist(c[0], c[1]), dist(c[3], c[2]), dist(c[0], c[3]), dist(c[1], c[2]));
  const L = Math.round(Math.max(1200, Math.min(maxSide, longSrc)));
  const W = ratio >= 1 ? L : Math.round(L * ratio);
  const H = ratio >= 1 ? Math.round(L / ratio) : L;
  return { img, sw, sh, at, W, H, edges };
}

// Renders the scan from the photo and an outline (fractions of the photo). Returns { blob, w, h }.
export async function renderScan(blob, outline, opts = {}) {
  const { img, sw, sh, at, W, H } = await scanGeometry(blob, outline, opts);
  const { ctx } = canvasOf(img, sw, sh);
  const src = ctx.getImageData(0, 0, sw, sh).data;
  // computed on a grid and interpolated in between
  const G = 8;
  const gx = Math.ceil(W / G) + 1;
  const gy = Math.ceil(H / G) + 1;
  const map = new Float32Array(gx * gy * 2);
  for (let j = 0; j < gy; j++)
    for (let i = 0; i < gx; i++) {
      // a hair inside the sheet's border, so no strip of the table shows (printers leave a wider margin)
      const u = EDGE + (1 - 2 * EDGE) * Math.min(1, (i * G) / W);
      const v = EDGE + (1 - 2 * EDGE) * Math.min(1, (j * G) / H);
      const [px, py] = at(u, v);
      map[(j * gx + i) * 2] = px;
      map[(j * gx + i) * 2 + 1] = py;
    }
  const out = new ImageData(W, H);
  const o = out.data;
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const j = Math.min(gy - 2, Math.floor(y / G));
    const ty = (y - j * G) / G;
    for (let x = 0; x < W; x++) {
      const i = Math.min(gx - 2, Math.floor(x / G));
      const tx = (x - i * G) / G;
      const a = (j * gx + i) * 2;
      const bq = a + 2;
      const cq = a + gx * 2;
      const dq = cq + 2;
      const sx = (map[a] * (1 - tx) + map[bq] * tx) * (1 - ty) + (map[cq] * (1 - tx) + map[dq] * tx) * ty;
      const sy = (map[a + 1] * (1 - tx) + map[bq + 1] * tx) * (1 - ty) + (map[cq + 1] * (1 - tx) + map[dq + 1] * tx) * ty;
      const k = (y * W + x) * 4;
      o[k + 3] = 255;
      if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) {
        o[k] = o[k + 1] = o[k + 2] = OUTSIDE;
        mask[y * W + x] = 1;
        continue;
      }
      const ix = Math.min(sw - 2, Math.floor(sx));
      const iy = Math.min(sh - 2, Math.floor(sy));
      const fx = sx - ix;
      const fy = sy - iy;
      const p = (iy * sw + ix) * 4;
      const q = p + sw * 4;
      for (let ch = 0; ch < 3; ch++) o[k + ch] = (src[p + ch] * (1 - fx) + src[p + 4 + ch] * fx) * (1 - fy) + (src[q + ch] * (1 - fx) + src[q + 4 + ch] * fx) * fy;
    }
    if (y % 256 === 255) await pause();
  }
  await pause();
  evenLight(out, mask);
  evenFolds(out, mask);
  toneCurve(out, mask);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  cv.getContext('2d').putImageData(out, 0, 0);
  return { blob: await toBlob(cv, 'image/jpeg', 0.9), w: W, h: H };
}

// the outline rotated by a quarter turn (the scan turns 90° clockwise)
export const turnOutline = (o) => ({ c: [o.c[3], o.c[0], o.c[1], o.c[2]], m: [o.m[3], o.m[0], o.m[1], o.m[2]] });
