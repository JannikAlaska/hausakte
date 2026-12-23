// Photographed documents shown like a flatbed scan.
// The AI only says where the sheet lies in the photo (its corners and the middle of each edge). Everything
// after that is plain arithmetic on the photo's own pixels: the sheet is unwarped (perspective and a curved
// page) and uneven lighting is evened out. Nothing is redrawn or filled in, so no word or number can change.
// Parts of the sheet the photo does not show stay grey, so a missing piece is visible. The photo is kept.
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
// least squares s = a + b t + c t^2 (a straight edge gives c = 0, a curved page does not)
function curveFit(pts) {
  const S = [0, 0, 0, 0, 0];
  const T = [0, 0, 0];
  for (const p of pts) {
    let x = 1;
    for (let k = 0; k < 5; k++) {
      S[k] += x;
      if (k < 3) T[k] += x * p.s;
      x *= p.t;
    }
  }
  const M = [
    [S[0], S[1], S[2], T[0]],
    [S[1], S[2], S[3], T[1]],
    [S[2], S[3], S[4], T[2]],
  ];
  for (let i = 0; i < 3; i++) {
    let piv = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    [M[i], M[piv]] = [M[piv], M[i]];
    if (Math.abs(M[i][i]) < 1e-12) return null;
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const f = M[r][i] / M[i][i];
      for (let c = i; c < 4; c++) M[r][c] -= f * M[i][c];
    }
  }
  const [a, b, c] = [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
  return { at: (t) => a + b * t + c * t * t };
}
function edgeShift(at, A, B, M, C, R) {
  const Q = [2 * M[0] - (A[0] + B[0]) / 2, 2 * M[1] - (A[1] + B[1]) / 2];
  const found = [];
  for (let k = 1; k <= 12; k++) {
    const t = k / 13;
    const u = 1 - t;
    const P = [u * u * A[0] + 2 * u * t * Q[0] + t * t * B[0], u * u * A[1] + 2 * u * t * Q[1] + t * t * B[1]];
    const T = [2 * u * (Q[0] - A[0]) + 2 * t * (B[0] - Q[0]), 2 * u * (Q[1] - A[1]) + 2 * t * (B[1] - Q[1])];
    const len = Math.hypot(T[0], T[1]) || 1;
    let N = [-T[1] / len, T[0] / len];
    if (N[0] * (C[0] - P[0]) + N[1] * (C[1] - P[1]) < 0) N = [-N[0], -N[1]]; // pointing into the sheet
    const cand = [];
    for (let s = -R; s <= R; s += 1) {
      const a = [];
      const b = [];
      for (let q = 2; q <= 6; q++) {
        a.push(at(P[0] + (s + q) * N[0], P[1] + (s + q) * N[1]));
        b.push(at(P[0] + (s - q) * N[0], P[1] + (s - q) * N[1]));
      }
      if (a.some(Number.isNaN) || b.some(Number.isNaN)) continue;
      const ma = a.reduce((x, y) => x + y, 0) / 5;
      const mb = b.reduce((x, y) => x + y, 0) / 5;
      const sa = Math.sqrt(a.reduce((x, y) => x + (y - ma) ** 2, 0) / 5);
      const sb = Math.sqrt(b.reduce((x, y) => x + (y - mb) ** 2, 0) / 5);
      // a border has an even surface on both sides; a printed line or text next to it does not
      const score = Math.abs(ma - mb) - 0.8 * (sa + sb);
      if (Math.abs(ma - mb) >= 14 && score >= 8) cand.push({ s, step: ma - mb, score });
    }
    // the paper's border is the outermost strong step: a dark bar or a frame printed near the border is
    // further in and must not be taken for it (that would cut off what lies outside of it)
    const top = cand.reduce((m, c) => Math.max(m, c.score), 0);
    const strong = cand.filter((c) => c.score >= 0.5 * top);
    if (strong.length) {
      // from the outermost strong step to the peak of that same edge
      let i = cand.indexOf(strong.reduce((a, b) => (b.s < a.s ? b : a)));
      while (cand[i + 1] && cand[i + 1].s === cand[i].s + 1 && cand[i + 1].score > cand[i].score) i++;
      found.push({ t, s: cand[i].s, sign: Math.sign(cand[i].step), N });
    }
  }
  // the paper is brighter (or darker) than the table along the whole edge: keep the majority
  const pos = found.filter((p) => p.sign > 0);
  let pts = pos.length * 2 >= found.length ? pos : found.filter((p) => p.sign < 0);
  if (pts.length < 6) return null;
  let f = null;
  for (let round = 0; round < 3; round++) {
    f = curveFit(pts);
    if (!f) return null;
    const kept = pts.filter((p) => Math.abs(f.at(p.t) - p.s) <= 2.5);
    if (kept.length < 6) return null;
    if (kept.length === pts.length) break;
    pts = kept;
  }
  f = curveFit(pts);
  if (!f) return null;
  const clampR = (v) => Math.max(-R, Math.min(R, v));
  const chord = [B[0] - A[0], B[1] - A[1]];
  const cl = Math.hypot(chord[0], chord[1]) || 1;
  let Nc = [-chord[1] / cl, chord[0] / cl];
  if (Nc[0] * (C[0] - M[0]) + Nc[1] * (C[1] - M[1]) < 0) Nc = [-Nc[0], -Nc[1]];
  return { a: clampR(f.at(0)), b: clampR(f.at(1)), m: clampR(f.at(0.5)), N: Nc };
}
export function refineOutline(g, w, h, o) {
  const at = sampler(g, w, h);
  const R = Math.max(6, Math.round(0.02 * Math.hypot(w, h)));
  const C = [o.c.reduce((s, p) => s + p[0], 0) / 4, o.c.reduce((s, p) => s + p[1], 0) / 4];
  const c = o.c.map((p) => [...p]);
  const m = o.m.map((p) => [...p]);
  let moved = 0;
  for (let e = 0; e < 4; e++) {
    const [ia, ib] = [e, (e + 1) % 4];
    const sh = edgeShift(at, o.c[ia], o.c[ib], o.m[e], C, R);
    if (!sh) continue;
    moved++;
    c[ia][0] += sh.a * sh.N[0];
    c[ia][1] += sh.a * sh.N[1];
    c[ib][0] += sh.b * sh.N[0];
    c[ib][1] += sh.b * sh.N[1];
    m[e][0] += sh.m * sh.N[0];
    m[e][1] += sh.m * sh.N[1];
  }
  return { c, m, moved };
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
export function sheetAspect(c, u0, v0) {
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
  const f = Math.min(2 * d, Math.max(0.35 * d, Math.exp(logf)));
  const r = ratioAt(base, f * f);
  return Number.isFinite(r) && r > 0.1 && r < 10 ? r : null;
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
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
  // light tone curve: clean paper white, ink a little deeper
  const lut = new Uint8ClampedArray(512);
  for (let i = 0; i < 512; i++) lut[i] = Math.round(255 * Math.min(1, i / 243) ** 1.1);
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
        data[j + ch] = lut[Math.min(511, Math.round((data[j + ch] * 255) / Math.max(1, v)))];
      }
    }
  }
}

// Renders the scan from the photo and an outline (fractions of the photo). Returns { blob, w, h }.
export async function renderScan(blob, outline, { format = null, maxSide = 2800 } = {}) {
  const img = await loadImage(blob);
  const [sw, sh] = fit(img.naturalWidth, img.naturalHeight, 3600);
  const { ctx } = canvasOf(img, sw, sh);
  const src = ctx.getImageData(0, 0, sw, sh).data;
  const c = outline.c.map(([x, y]) => [x * sw, y * sh]);
  const m = outline.m.map(([x, y]) => [x * sw, y * sh]);
  const Hm = squareToQuad(c);
  const Hi = invert3(Hm);
  // how far each edge bends, measured in the flattened sheet (0 = straight)
  const lim = (v) => Math.max(-0.06, Math.min(0.06, v));
  const [mt, mr, mb, ml] = m.map((p) => apply(Hi, p[0], p[1]));
  const dt = lim(mt[1]);
  const dr = lim(mr[0] - 1);
  const db = lim(mb[1] - 1);
  const dl = lim(ml[0]);
  const ratio = scanAspect(c, sw, sh, format);
  const longSrc = Math.max(dist(c[0], c[1]), dist(c[3], c[2]), dist(c[0], c[3]), dist(c[1], c[2]));
  const L = Math.round(Math.max(1200, Math.min(maxSide, longSrc)));
  const W = ratio >= 1 ? L : Math.round(L * ratio);
  const H = ratio >= 1 ? Math.round(L / ratio) : L;
  // where each point of the scan comes from in the photo: the edges are curved (Coons patch) inside the
  // flattened sheet, then the perspective is applied; computed on a grid and interpolated in between
  const G = 8;
  const gx = Math.ceil(W / G) + 1;
  const gy = Math.ceil(H / G) + 1;
  const map = new Float32Array(gx * gy * 2);
  for (let j = 0; j < gy; j++)
    for (let i = 0; i < gx; i++) {
      // a hair inside the sheet's border, so no strip of the table shows (printers leave a wider margin)
      const u = EDGE + (1 - 2 * EDGE) * Math.min(1, (i * G) / W);
      const v = EDGE + (1 - 2 * EDGE) * Math.min(1, (j * G) / H);
      const x = u + 4 * v * (1 - v) * ((1 - u) * dl + u * dr);
      const y = v + 4 * u * (1 - u) * ((1 - v) * dt + v * db);
      const [px, py] = apply(Hm, x, y);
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
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  cv.getContext('2d').putImageData(out, 0, 0);
  return { blob: await toBlob(cv, 'image/jpeg', 0.9), w: W, h: H };
}

// the outline rotated by a quarter turn (the scan turns 90° clockwise)
export const turnOutline = (o) => ({ c: [o.c[3], o.c[0], o.c[1], o.c[2]], m: [o.m[3], o.m[0], o.m[1], o.m[2]] });
