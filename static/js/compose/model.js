/** Pure document-model helpers for the compose canvas (no DOM access). */

/** Keep in sync with TEXT_LINE_HEIGHT in backend/services/compose_service.py */
export const TEXT_LINE_HEIGHT = 1.25;

export const PAGE_PRESETS = {
  a4: { label: 'A4 portrait', width: 595.28, height: 841.89 },
  'a4-landscape': { label: 'A4 landscape', width: 841.89, height: 595.28 },
  letter: { label: 'Letter portrait', width: 612, height: 792 },
  'letter-landscape': { label: 'Letter landscape', width: 792, height: 612 },
  legal: { label: 'Legal portrait', width: 612, height: 1008 },
  square: { label: 'Square', width: 600, height: 600 },
};

export const FONT_LABELS = { sans: 'Sans-serif', serif: 'Serif', mono: 'Monospace' };
export const CSS_FONTS = {
  sans: 'Helvetica, Arial, "Liberation Sans", sans-serif',
  serif: '"Times New Roman", Times, "Liberation Serif", serif',
  mono: '"Courier New", Courier, "Liberation Mono", monospace',
};

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function newPage(width, height, bg = null) {
  return { id: uid(), width, height, bg, objects: [] };
}

export function newDoc() {
  const { width, height } = PAGE_PRESETS.a4;
  return { pages: [newPage(width, height)] };
}

/** A document with one untouched blank page — importing a PDF replaces it. */
export function isPristine(doc) {
  return doc.pages.length === 1 && !doc.pages[0].bg && doc.pages[0].objects.length === 0;
}

export function cloneObject(obj) {
  return { ...JSON.parse(JSON.stringify(obj)), id: uid() };
}

export function clonePage(page) {
  return {
    ...JSON.parse(JSON.stringify(page)),
    id: uid(),
    objects: page.objects.map(cloneObject),
  };
}

export function bounds(objects) {
  if (!objects.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x0 = Math.min(...objects.map((o) => o.x));
  const y0 = Math.min(...objects.map((o) => o.y));
  const x1 = Math.max(...objects.map((o) => o.x + o.w));
  const y1 = Math.max(...objects.map((o) => o.y + o.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function rectFrom(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

export function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * Natural size of an image in points, shrunk to fit the page.
 * `ptPerPx` is 0.75 for 96-dpi images; Retina screenshots use half that.
 */
export function fitImage(pxW, pxH, page, ptPerPx = 0.75) {
  let w = pxW * ptPerPx;
  let h = pxH * ptPerPx;
  const maxW = Math.max(page.width - 48, 48);
  const maxH = Math.max(page.height - 48, 48);
  const scale = Math.min(1, maxW / w, maxH / h);
  w *= scale;
  h *= scale;
  return { w, h };
}

/** Drop points closer than `minDist` to the previous kept point. */
export function simplifyPoints(points, minDist) {
  if (points.length < 3) return points.slice();
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = out[out.length - 1];
    if (Math.hypot(points[i].x - last.x, points[i].y - last.y) >= minDist) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** Build a stroke object (freehand or straight line) from absolute page points. */
export function makeStroke(points, { color, width, kind = 'pen' }) {
  const pad = width / 2 + 1;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  const w = Math.max(...xs) - Math.min(...xs) + pad * 2;
  const h = Math.max(...ys) - Math.min(...ys) + pad * 2;
  return {
    id: uid(),
    type: 'stroke',
    kind,
    x,
    y,
    w,
    h,
    vb: [w, h],
    points: points.map((p) => [round(p.x - x), round(p.y - y)]),
    color,
    width,
  };
}

/** SVG path for stroke points, smoothed with quadratic midpoints. */
export function strokePath(points) {
  if (!points.length) return '';
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M${x} ${y}l0.01 0`;
  }
  let d = `M${points[0][0]} ${points[0][1]}`;
  if (points.length === 2) return `${d}L${points[1][0]} ${points[1][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const mx = (points[i][0] + points[i + 1][0]) / 2;
    const my = (points[i][1] + points[i + 1][1]) / 2;
    d += `Q${points[i][0]} ${points[i][1]} ${round(mx)} ${round(my)}`;
  }
  const last = points[points.length - 1];
  return `${d}L${last[0]} ${last[1]}`;
}

export function round(n, digits = 2) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function isPdfFile(file) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
}

export function isImageFile(file) {
  return (file.type || '').startsWith('image/') || /\.(png|jpe?g|gif|bmp|tiff?|webp|avif)$/i.test(file.name || '');
}

/** Formats the server can read directly; anything else is converted to PNG first. */
export function isServerImage(file) {
  return /^image\/(png|jpeg|gif|bmp|tiff)$/.test(file.type || '');
}
