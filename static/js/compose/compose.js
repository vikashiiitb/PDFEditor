/**
 * Compose canvas — a small Paint-like editor that builds PDFs.
 *
 * The document (pages → objects) lives here in the browser; binary content is
 * uploaded once as server-side assets. The server turns the model into a PDF
 * (see backend/services/compose_service.py).
 */
import { composeApi } from './api.js';
import * as M from './model.js';
import { initSheet, keys, localizeShortcuts } from '../sheet.js';

const $ = (sel) => document.querySelector(sel);
const SVGNS = 'http://www.w3.org/2000/svg';

const STORAGE_KEY = 'pdf-editor.compose.v1';
const CLIP_PREFIX = '__pdf-compose-clip:';
const MAX_UNDO = 100;
const REGION_ZOOM = 1 / 0.375; // pasted back as a Retina screenshot → same size on the page
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5];
const MIN_SIZE = 6;

const HINTS = {
  select: 'Select, move and resize · paste a screenshot or text with ⌘V',
  region: 'Drag over an area to cut or copy it as an image',
  text: 'Click to add text · double-click text to edit',
  pen: 'Draw freehand',
  line: 'Drag to draw a line · Shift snaps the angle',
  rect: 'Drag to draw a rectangle · Shift makes a square',
  ellipse: 'Drag to draw an ellipse · Shift makes a circle',
};

const S = {
  doc: M.newDoc(),
  zoom: 1.2,
  tool: 'select',
  sel: { pageId: null, ids: [] },
  undo: [],
  redo: [],
  clip: null,
  editing: null,
  region: null,
  gesture: null,
  busy: 0,
  lastKey: null,
  lastKeyTime: 0,
  pointerClient: null,
  style: {
    strokeColor: '#e11d48',
    strokeWidth: 3,
    strokeOn: true,
    fillColor: '#fde68a',
    fillOn: false,
    text: { font: 'sans', size: 16, color: '#111111', bold: false, italic: false, align: 'left', bgColor: '#ffffff', bgOn: false },
  },
};

const pagesEl = $('#pages');
const scrollEl = $('#scroll');
const toastEl = $('#toast');

/* ═════════════════════════ small helpers ═════════════════════════ */

function el(tag, className, attrs) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (attrs) Object.assign(node, attrs);
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVGNS, tag);
  Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
  return node;
}

let toastTimer;
function toast(msg, isError = false) {
  toastEl.textContent = keys(msg);
  toastEl.className = 'toast' + (isError ? ' error' : '');
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), isError ? 6000 : 3500);
}

function busy(delta) {
  S.busy = Math.max(0, S.busy + delta);
  $('#busy').hidden = S.busy === 0;
}

async function withBusy(fn) {
  busy(1);
  try {
    return await fn();
  } catch (err) {
    toast(err.message || String(err), true);
    return undefined;
  } finally {
    busy(-1);
  }
}

const findPage = (id) => S.doc.pages.find((p) => p.id === id);
const pageIndexOf = (id) => S.doc.pages.findIndex((p) => p.id === id);
const findObj = (page, id) => page?.objects.find((o) => o.id === id);
const pageWrap = (pageId) => pagesEl.querySelector(`.cpage-wrap[data-page="${pageId}"]`);
const pageEl = (pageId) => pageWrap(pageId)?.querySelector('.cpage') ?? null;
const objEl = (id) => pagesEl.querySelector(`.cobj[data-id="${id}"]`);
const pageOfEl = (pg) => findPage(pg.closest('.cpage-wrap').dataset.page);

function selectedObjs() {
  const page = findPage(S.sel.pageId);
  if (!page) return [];
  return S.sel.ids.map((id) => findObj(page, id)).filter(Boolean);
}

function pagePoint(e, pg) {
  const r = pg.getBoundingClientRect();
  return { x: (e.clientX - r.left) / S.zoom, y: (e.clientY - r.top) / S.zoom };
}

function pageUnder(clientX, clientY) {
  return document.elementFromPoint(clientX, clientY)?.closest('.cpage') ?? null;
}

function isTypingTarget(t) {
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

/* ═════════════════════════ history & persistence ═════════════════════════ */

const snapshot = () => JSON.stringify(S.doc);

function pushUndo(snap) {
  S.undo.push(snap);
  if (S.undo.length > MAX_UNDO) S.undo.shift();
  S.redo = [];
  S.lastKey = null;
  updateButtons();
}

/** Call BEFORE mutating. Repeated calls with the same `key` within ~1s collapse into one step. */
function checkpoint(key = null) {
  const now = Date.now();
  if (key && key === S.lastKey && now - S.lastKeyTime < 1200) {
    S.lastKeyTime = now;
    return;
  }
  pushUndo(snapshot());
  S.lastKey = key;
  S.lastKeyTime = now;
}

let saveTimer;
function changed() {
  if (!M.isPristine(S.doc)) pagesEl.querySelector('.empty-hint')?.remove();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
  updateButtons();
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ doc: S.doc, filename: $('#filename').value }));
  } catch {
    /* storage full or unavailable — autosave is best effort */
  }
}

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const pages = saved?.doc?.pages;
    if (!Array.isArray(pages) || !pages.length) return false;
    if (!pages.every((p) => p && p.width > 0 && p.height > 0 && Array.isArray(p.objects))) return false;
    S.doc = { pages };
    if (saved.filename) $('#filename').value = saved.filename;
    return !M.isPristine(S.doc);
  } catch {
    return false;
  }
}

function undo() {
  finishEdit();
  if (!S.undo.length) return;
  S.redo.push(snapshot());
  S.doc = JSON.parse(S.undo.pop());
  S.lastKey = null;
  setSelection(null, []);
  renderAll();
  changed();
}

function redo() {
  finishEdit();
  if (!S.redo.length) return;
  S.undo.push(snapshot());
  S.doc = JSON.parse(S.redo.pop());
  S.lastKey = null;
  setSelection(null, []);
  renderAll();
  changed();
}

function updateButtons() {
  $('#btn-undo').disabled = !S.undo.length;
  $('#btn-redo').disabled = !S.redo.length;
  const has = S.sel.ids.length > 0;
  ['#btn-copy', '#btn-duplicate', '#btn-front', '#btn-back', '#btn-delete'].forEach((id) => {
    $(id).disabled = !has;
  });
  // The selection bar and the tool hint share the same spot under the canvas.
  $('#arrange-section').hidden = !has;
  $('#canvas-hint').hidden = has;
}

/* ═════════════════════════ rendering ═════════════════════════ */

function bgPreviewUrl(bg) {
  const dpr = window.devicePixelRatio || 1;
  const zoom = Math.min(4, Math.max(1, Math.ceil(S.zoom * dpr * 2) / 2));
  return composeApi.pagePreviewUrl(bg.asset_id, bg.page, zoom);
}

function renderAll() {
  closeRegion();
  const total = S.doc.pages.length;
  pagesEl.replaceChildren(...S.doc.pages.map((page, i) => buildPage(page, i, total)));
  S.doc.pages.forEach(fitTextHeights);
  drawSelection();
  refreshPanel();
  updateButtons();
}

function buildPage(page, index, total) {
  const z = S.zoom;
  const wrap = el('div', 'cpage-wrap');
  wrap.dataset.page = page.id;

  const bar = el('div', 'cpage-bar');
  const icon = (d) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="${d}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  bar.innerHTML = `
    <span class="pg-num">Page ${index + 1} <span class="pg-of">of ${total}</span></span>
    <span class="pg-size">${Math.round(page.width)} × ${Math.round(page.height)} pt${page.bg ? ' · imported' : ''}</span>
    <span class="spacer"></span>
    <button type="button" data-act="up" title="Move page up" aria-label="Move page up" ${index === 0 ? 'disabled' : ''}>${icon('M12 19V5M5 12l7-7 7 7')}</button>
    <button type="button" data-act="down" title="Move page down" aria-label="Move page down" ${index === total - 1 ? 'disabled' : ''}>${icon('M12 5v14M19 12l-7 7-7-7')}</button>
    <button type="button" data-act="dup" title="Duplicate page" aria-label="Duplicate page">${icon('M8 8h12v12H8zM4 16V4h12')}</button>
    <button type="button" data-act="del" class="del" title="Delete page" aria-label="Delete page">${icon('M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6')}</button>`;

  const pg = el('div', 'cpage');
  pg.dataset.tool = S.tool;
  pg.style.width = `${page.width * z}px`;
  pg.style.height = `${page.height * z}px`;

  if (page.bg) {
    const img = el('img', 'cpage-bg');
    img.draggable = false;
    img.alt = '';
    img.src = bgPreviewUrl(page.bg);
    pg.appendChild(img);
  }
  const objs = el('div', 'cobjs');
  page.objects.forEach((o) => objs.appendChild(buildObj(o)));
  pg.append(objs, el('div', 'sel-layer'), el('div', 'draft-layer'));
  if (index === 0 && M.isPristine(S.doc)) pg.appendChild(emptyHint());

  wrap.append(bar, pg);
  return wrap;
}

function emptyHint() {
  const hint = el('div', 'empty-hint');
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const steps = [
    ['Drop PDFs or images here', 'or use Insert → PDF / Image above'],
    touch ? ['Paste a screenshot or text', 'with Insert → Paste'] : [keys('Press ⌘V to paste'), 'a screenshot or copied text'],
    ['Pick a tool', touch ? 'below to write, draw or cut areas' : 'on the left to write, draw or cut areas'],
  ];
  const title = el('p', 'empty-hint-title', { textContent: 'Start your PDF' });
  const list = el('ol', 'empty-hint-list');
  steps.forEach(([strong, rest]) => {
    const li = el('li');
    li.append(el('strong', '', { textContent: strong }), el('span', '', { textContent: rest }));
    list.appendChild(li);
  });
  hint.append(title, list);
  return hint;
}

function placeEl(e, o) {
  const z = S.zoom;
  e.style.left = `${o.x * z}px`;
  e.style.top = `${o.y * z}px`;
  e.style.width = `${o.w * z}px`;
  if (o.type === 'text') {
    e.style.height = 'auto';
    e.style.minHeight = `${o.size * M.TEXT_LINE_HEIGHT * z}px`;
  } else {
    e.style.height = `${o.h * z}px`;
  }
}

function buildObj(o) {
  const e = el('div', `cobj t-${o.type}`);
  e.dataset.id = o.id;
  fillObjEl(e, o);
  return e;
}

/** (Re)build the inside of an object's element and position it. */
function fillObjEl(e, o) {
  placeEl(e, o);
  if (o.type === 'image') {
    if (!e.firstChild) {
      const img = el('img');
      img.draggable = false;
      img.alt = '';
      img.src = composeApi.assetUrl(o.asset_id);
      e.appendChild(img);
    }
  } else if (o.type === 'text') {
    styleText(e, o);
    if (!e.classList.contains('editing')) e.textContent = o.text;
  } else if (o.type === 'shape') {
    e.replaceChildren(shapeSvg(o));
  } else if (o.type === 'stroke') {
    e.replaceChildren(strokeSvg(o));
  }
}

function styleText(e, o) {
  const z = S.zoom;
  Object.assign(e.style, {
    fontFamily: M.CSS_FONTS[o.font] || M.CSS_FONTS.sans,
    fontSize: `${o.size * z}px`,
    color: o.color,
    fontWeight: o.bold ? '700' : '400',
    fontStyle: o.italic ? 'italic' : 'normal',
    textAlign: o.align || 'left',
    background: o.bg || 'transparent',
    lineHeight: String(M.TEXT_LINE_HEIGHT),
  });
}

function shapeSvg(o) {
  const z = S.zoom;
  const sw = o.stroke ? o.width : 0;
  const svg = svgEl('svg', { viewBox: `0 0 ${o.w} ${o.h}`, preserveAspectRatio: 'none' });
  const common = {
    fill: o.fill || 'none',
    stroke: o.stroke || 'none',
    'stroke-width': sw * z,
    'vector-effect': 'non-scaling-stroke',
    'data-filled': o.fill ? '1' : '0',
  };
  const w = Math.max(o.w - sw, 0.1);
  const h = Math.max(o.h - sw, 0.1);
  svg.appendChild(
    o.kind === 'ellipse'
      ? svgEl('ellipse', { ...common, cx: o.w / 2, cy: o.h / 2, rx: w / 2, ry: h / 2 })
      : svgEl('rect', { ...common, x: sw / 2, y: sw / 2, width: w, height: h })
  );
  return svg;
}

function strokeSvg(o) {
  const z = S.zoom;
  const svg = svgEl('svg', { viewBox: `0 0 ${o.vb[0]} ${o.vb[1]}`, preserveAspectRatio: 'none' });
  const d = M.strokePath(o.points);
  const base = {
    d,
    fill: 'none',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'vector-effect': 'non-scaling-stroke',
  };
  svg.appendChild(svgEl('path', { ...base, stroke: 'transparent', 'stroke-width': Math.max(o.width * z, 12) }));
  svg.appendChild(svgEl('path', { ...base, stroke: o.color, 'stroke-width': o.width * z }));
  return svg;
}

/** Text boxes grow with their content; read the rendered height back into the model. */
function fitTextHeights(page) {
  page.objects.forEach((o) => {
    if (o.type !== 'text') return;
    const e = objEl(o.id);
    if (e) o.h = M.round(e.offsetHeight / S.zoom);
  });
}

function refreshObjects(page) {
  const layer = pageEl(page.id)?.querySelector('.cobjs');
  if (!layer) return;
  layer.replaceChildren(...page.objects.map(buildObj));
  fitTextHeights(page);
  drawSelection();
}

function refreshObj(page, obj) {
  const e = objEl(obj.id);
  if (!e) return;
  fillObjEl(e, obj);
  if (obj.type === 'text') obj.h = M.round(e.offsetHeight / S.zoom);
}

/* ═════════════════════════ selection ═════════════════════════ */

const HANDLES = {
  nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5],
};

function setSelection(pageId, ids) {
  S.sel = { pageId: ids.length ? pageId : null, ids: ids.slice() };
  drawSelection();
  refreshPanel();
  updateButtons();
}

function drawSelection() {
  pagesEl.querySelectorAll('.sel-layer').forEach((l) => l.replaceChildren());
  const objs = selectedObjs();
  if (!objs.length) return;
  const layer = pageEl(S.sel.pageId)?.querySelector('.sel-layer');
  if (!layer) return;
  const z = S.zoom;
  objs.forEach((o) => {
    const box = el('div', 'sel-box' + (objs.length > 1 ? ' multi' : ''));
    Object.assign(box.style, {
      left: `${o.x * z}px`, top: `${o.y * z}px`, width: `${o.w * z}px`, height: `${o.h * z}px`,
    });
    layer.appendChild(box);
  });
  if (objs.length === 1 && !S.editing) {
    const o = objs[0];
    const keys = o.type === 'text' ? ['w', 'e'] : Object.keys(HANDLES);
    keys.forEach((key) => {
      const [fx, fy] = HANDLES[key];
      const h = el('div', 'sel-handle');
      h.dataset.h = key;
      h.style.left = `${(o.x + o.w * fx) * z}px`;
      h.style.top = `${(o.y + o.h * fy) * z}px`;
      layer.appendChild(h);
    });
  }
}

/* ═════════════════════════ tools ═════════════════════════ */

function setTool(tool) {
  finishEdit();
  closeRegion();
  S.tool = tool;
  document.querySelectorAll('.ctool').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === tool);
    b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  });
  pagesEl.querySelectorAll('.cpage').forEach((p) => (p.dataset.tool = tool));
  $('#canvas-hint').textContent = keys(HINTS[tool]);
  if (tool !== 'select') setSelection(null, []);
  else refreshPanel();
}

/* ═════════════════════════ gestures ═════════════════════════ */

function startGesture(e, pg, handlers) {
  const g = { pg, pointerId: e.pointerId, ...handlers };
  S.gesture = g;
  try {
    pg.setPointerCapture(e.pointerId);
  } catch {
    /* capture is optional */
  }
  window.addEventListener('pointermove', onGestureMove);
  window.addEventListener('pointerup', onGestureEnd);
  window.addEventListener('pointercancel', onGestureCancel);
}

function stopGesture() {
  window.removeEventListener('pointermove', onGestureMove);
  window.removeEventListener('pointerup', onGestureEnd);
  window.removeEventListener('pointercancel', onGestureCancel);
  S.gesture = null;
}

function onGestureMove(e) {
  S.gesture?.move?.(e);
}

function onGestureEnd(e) {
  const g = S.gesture;
  stopGesture();
  g?.up?.(e);
}

function onGestureCancel() {
  const g = S.gesture;
  stopGesture();
  g?.cancel?.();
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  S.pointerClient = { x: e.clientX, y: e.clientY };
  const pg = e.target.closest('.cpage');

  if (!pg) {
    if (e.target.closest('.region-pop') || e.target.closest('.cpage-bar')) return;
    if (e.target.closest('#scroll')) {
      finishEdit();
      closeRegion();
      if (S.tool === 'select') setSelection(null, []);
    }
    return;
  }

  if (S.editing) {
    if (e.target.closest('.cobj.editing')) return; // let the caret move
    finishEdit();
  }
  closeRegion();

  const page = pageOfEl(pg);
  const p = pagePoint(e, pg);
  e.preventDefault();

  switch (S.tool) {
    case 'select': return pointerSelect(e, pg, page, p);
    case 'text': return pointerText(e, pg, page, p);
    case 'pen': return drawPen(e, pg, page, p);
    case 'line': return drawLine(e, pg, page, p);
    case 'rect':
    case 'ellipse': return drawShape(e, pg, page, p);
    case 'region': return pickRegion(e, pg, page, p);
    default:
  }
}

function pointerSelect(e, pg, page, p) {
  const handle = e.target.closest('.sel-handle');
  if (handle) return startResize(e, pg, page, handle.dataset.h);

  const target = e.target.closest('.cobj');
  if (target) {
    const id = target.dataset.id;
    const inSel = S.sel.pageId === page.id && S.sel.ids.includes(id);
    if (e.shiftKey) {
      const ids = S.sel.pageId === page.id ? S.sel.ids.slice() : [];
      const next = inSel ? ids.filter((x) => x !== id) : [...ids, id];
      setSelection(page.id, next);
      if (inSel) return;
    } else if (!inSel) {
      setSelection(page.id, [id]);
    }
    const tapToEdit = inSel && !e.shiftKey && S.sel.ids.length === 1 && target.classList.contains('t-text');
    return startMove(e, pg, page, tapToEdit);
  }

  if (!e.shiftKey) setSelection(null, []);
  startRubberBand(e, pg, page, p);
}

function startMove(e, pg, page, tapToEdit = false) {
  const items = selectedObjs().map((o) => ({ o, x: o.x, y: o.y }));
  const before = snapshot();
  const sx = e.clientX;
  const sy = e.clientY;
  let moved = false;
  let hover = null;

  const clearHover = () => {
    hover?.classList.remove('is-drop-target');
    hover = null;
  };

  startGesture(e, pg, {
    move(ev) {
      if (!moved) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
        moved = true;
        pg.classList.add('is-source');
      }
      const dx = (ev.clientX - sx) / S.zoom;
      const dy = (ev.clientY - sy) / S.zoom;
      items.forEach(({ o, x, y }) => {
        o.x = M.round(x + dx);
        o.y = M.round(y + dy);
        const node = objEl(o.id);
        if (node) placeEl(node, o);
      });
      drawSelection();
      const under = pageUnder(ev.clientX, ev.clientY);
      const next = under && under !== pg ? under : null;
      if (next !== hover) {
        clearHover();
        hover = next;
        hover?.classList.add('is-drop-target');
      }
    },
    up(ev) {
      pg.classList.remove('is-source');
      clearHover();
      if (!moved) {
        const obj = items[0]?.o;
        if (tapToEdit && obj) startEdit(page, obj);
        return;
      }
      pushUndo(before);
      const under = pageUnder(ev.clientX, ev.clientY);
      if (under && under !== pg) moveToPage(items.map((i) => i.o), page, pageOfEl(under), pg, under);
      changed();
    },
    cancel() {
      pg.classList.remove('is-source');
      clearHover();
      items.forEach(({ o, x, y }) => Object.assign(o, { x, y }));
      refreshObjects(page);
    },
  });
}

/** Re-parent objects dropped onto another page, keeping their on-screen position. */
function moveToPage(objs, from, to, fromEl, toEl) {
  const a = fromEl.getBoundingClientRect();
  const b = toEl.getBoundingClientRect();
  const z = S.zoom;
  const ids = new Set(objs.map((o) => o.id));
  from.objects = from.objects.filter((o) => !ids.has(o.id));
  objs.forEach((o) => {
    o.x = M.round((a.left + o.x * z - b.left) / z);
    o.y = M.round((a.top + o.y * z - b.top) / z);
    to.objects.push(o);
  });
  refreshObjects(from);
  refreshObjects(to);
  setSelection(to.id, objs.map((o) => o.id));
}

function startResize(e, pg, page, handle) {
  const o = selectedObjs()[0];
  if (!o) return;
  const orig = { x: o.x, y: o.y, w: o.w, h: o.h };
  const before = snapshot();
  const sx = e.clientX;
  const sy = e.clientY;
  const corner = handle.length === 2;
  const min = o.type === 'stroke' ? 2 : MIN_SIZE;
  let moved = false;

  startGesture(e, pg, {
    move(ev) {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 2) return;
      moved = true;
      const dx = (ev.clientX - sx) / S.zoom;
      const dy = (ev.clientY - sy) / S.zoom;
      let { x, y, w, h } = orig;

      if (handle.includes('e')) w = orig.w + dx;
      if (handle.includes('w')) { x = orig.x + dx; w = orig.w - dx; }
      if (handle.includes('s')) h = orig.h + dy;
      if (handle.includes('n')) { y = orig.y + dy; h = orig.h - dy; }

      // Images keep their proportions on corners (Shift toggles that).
      const lock = corner && (o.type === 'image' ? !ev.shiftKey : ev.shiftKey) && orig.h > 0;
      if (lock) {
        const ratio = orig.w / orig.h;
        // Follow whichever axis the pointer has moved furthest, relative to its size.
        const sw = w / orig.w;
        const sh = h / orig.h;
        const scale = Math.abs(sw - 1) >= Math.abs(sh - 1) ? sw : sh;
        w = Math.max(orig.w * scale, min);
        h = w / ratio;
        if (handle.includes('w')) x = orig.x + orig.w - w;
        if (handle.includes('n')) y = orig.y + orig.h - h;
      }

      if (w < min) { if (handle.includes('w')) x = orig.x + orig.w - min; w = min; }
      if (h < min) { if (handle.includes('n')) y = orig.y + orig.h - min; h = min; }

      Object.assign(o, { x: M.round(x), y: M.round(y), w: M.round(w) });
      if (o.type !== 'text') o.h = M.round(h);
      refreshObj(page, o);
      drawSelection();
    },
    up() {
      if (!moved) return;
      pushUndo(before);
      changed();
    },
    cancel() {
      Object.assign(o, orig);
      refreshObj(page, o);
      drawSelection();
    },
  });
}

function startRubberBand(e, pg, page, start) {
  const layer = pg.querySelector('.draft-layer');
  const box = el('div', 'rubber');
  layer.appendChild(box);
  const base = e.shiftKey && S.sel.pageId === page.id ? S.sel.ids.slice() : [];
  let rect = { x: start.x, y: start.y, w: 0, h: 0 };

  startGesture(e, pg, {
    move(ev) {
      rect = M.rectFrom(start, pagePoint(ev, pg));
      Object.assign(box.style, {
        left: `${rect.x * S.zoom}px`, top: `${rect.y * S.zoom}px`,
        width: `${rect.w * S.zoom}px`, height: `${rect.h * S.zoom}px`,
      });
    },
    up() {
      box.remove();
      if (rect.w * S.zoom < 3 && rect.h * S.zoom < 3) return;
      const hit = page.objects.filter((o) => M.intersects(rect, o)).map((o) => o.id);
      setSelection(page.id, [...new Set([...base, ...hit])]);
    },
    cancel: () => box.remove(),
  });
}

/* ── Draw tools ── */

function draftSvg(pg) {
  const layer = pg.querySelector('.draft-layer');
  const svg = svgEl('svg', { width: pg.clientWidth, height: pg.clientHeight });
  layer.appendChild(svg);
  return svg;
}

function penStyle() {
  return { color: S.style.strokeColor, width: S.style.strokeWidth };
}

function drawPen(e, pg, page, start) {
  const svg = draftSvg(pg);
  const z = S.zoom;
  const { color, width } = penStyle();
  const path = svgEl('path', {
    fill: 'none', stroke: color, 'stroke-width': width * z, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  });
  svg.appendChild(path);
  const points = [start];
  const render = () => path.setAttribute('d', M.strokePath(points.map((p) => [p.x * z, p.y * z])));
  render();

  startGesture(e, pg, {
    move(ev) {
      const p = pagePoint(ev, pg);
      const last = points[points.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) * z < 1.5) return;
      points.push(p);
      render();
    },
    up() {
      svg.remove();
      const pts = M.simplifyPoints(points, 0.6);
      addObjects(page, [M.makeStroke(pts, { color, width, kind: 'pen' })], { select: false });
    },
    cancel: () => svg.remove(),
  });
}

function drawLine(e, pg, page, start) {
  const svg = draftSvg(pg);
  const z = S.zoom;
  const { color, width } = penStyle();
  const line = svgEl('line', { stroke: color, 'stroke-width': width * z, 'stroke-linecap': 'round' });
  svg.appendChild(line);
  let end = start;

  const place = (ev) => {
    let p = pagePoint(ev, pg);
    if (ev.shiftKey) {
      const ang = Math.round(Math.atan2(p.y - start.y, p.x - start.x) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(p.x - start.x, p.y - start.y);
      p = { x: start.x + len * Math.cos(ang), y: start.y + len * Math.sin(ang) };
    }
    end = p;
    line.setAttribute('x1', start.x * z);
    line.setAttribute('y1', start.y * z);
    line.setAttribute('x2', p.x * z);
    line.setAttribute('y2', p.y * z);
  };
  place(e);

  startGesture(e, pg, {
    move: place,
    up() {
      svg.remove();
      if (Math.hypot(end.x - start.x, end.y - start.y) * z < 3) return;
      addObjects(page, [M.makeStroke([start, end], { color, width, kind: 'line' })], { select: false });
    },
    cancel: () => svg.remove(),
  });
}

function drawShape(e, pg, page, start) {
  const z = S.zoom;
  const kind = S.tool;
  const box = el('div', 'rubber');
  box.style.borderRadius = kind === 'ellipse' ? '50%' : '0';
  pg.querySelector('.draft-layer').appendChild(box);
  let rect = { x: start.x, y: start.y, w: 0, h: 0 };

  startGesture(e, pg, {
    move(ev) {
      const p = pagePoint(ev, pg);
      if (ev.shiftKey) {
        const side = Math.max(Math.abs(p.x - start.x), Math.abs(p.y - start.y));
        p.x = start.x + Math.sign(p.x - start.x || 1) * side;
        p.y = start.y + Math.sign(p.y - start.y || 1) * side;
      }
      rect = M.rectFrom(start, p);
      Object.assign(box.style, {
        left: `${rect.x * z}px`, top: `${rect.y * z}px`, width: `${rect.w * z}px`, height: `${rect.h * z}px`,
      });
    },
    up() {
      box.remove();
      if (rect.w * z < 4 || rect.h * z < 4) return;
      const st = S.style;
      const stroke = st.strokeOn || !st.fillOn ? st.strokeColor : null;
      addObjects(page, [{
        id: M.uid(), type: 'shape', kind, ...roundRect(rect),
        stroke, fill: st.fillOn ? st.fillColor : null, width: st.strokeWidth,
      }], { select: false });
    },
    cancel: () => box.remove(),
  });
}

const roundRect = (r) => ({ x: M.round(r.x), y: M.round(r.y), w: M.round(r.w), h: M.round(r.h) });

/* ── Text tool ── */

function pointerText(e, pg, page, start) {
  const hit = e.target.closest('.cobj.t-text');
  if (hit) {
    const obj = findObj(page, hit.dataset.id);
    startGesture(e, pg, { up: () => { setSelection(page.id, [obj.id]); startEdit(page, obj); } });
    return;
  }

  const z = S.zoom;
  const box = el('div', 'rubber');
  pg.querySelector('.draft-layer').appendChild(box);
  let rect = { x: start.x, y: start.y, w: 0, h: 0 };

  startGesture(e, pg, {
    move(ev) {
      rect = M.rectFrom(start, pagePoint(ev, pg));
      Object.assign(box.style, {
        left: `${rect.x * z}px`, top: `${rect.y * z}px`, width: `${rect.w * z}px`, height: `${rect.h * z}px`,
      });
    },
    up() {
      box.remove();
      const dragged = rect.w * z >= 24;
      const width = dragged ? rect.w : Math.max(40, Math.min(240, page.width - start.x - 8));
      const x = dragged ? rect.x : start.x;
      const y = dragged ? rect.y : start.y - S.style.text.size * 0.6;
      const obj = newTextObject('', x, Math.max(0, y), width);
      const before = snapshot();
      page.objects.push(obj);
      refreshObjects(page);
      setTool('select');
      setSelection(page.id, [obj.id]);
      startEdit(page, obj, { isNew: true, before });
    },
    cancel: () => box.remove(),
  });
}

function newTextObject(text, x, y, w) {
  const t = S.style.text;
  return {
    id: M.uid(), type: 'text', x: M.round(x), y: M.round(y), w: M.round(w),
    h: t.size * M.TEXT_LINE_HEIGHT, text,
    font: t.font, size: t.size, color: t.color, bold: t.bold, italic: t.italic, align: t.align,
    bg: t.bgOn ? t.bgColor : null,
  };
}

/* ═════════════════════════ text editing ═════════════════════════ */

function readText(e) {
  return e.innerText.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
}

function startEdit(page, obj, { isNew = false, before = null } = {}) {
  finishEdit();
  const e = objEl(obj.id);
  if (!e) return;
  S.editing = { pageId: page.id, id: obj.id, before: before ?? snapshot(), isNew, orig: obj.text };
  e.classList.add('editing');
  e.contentEditable = 'plaintext-only';
  if (e.contentEditable !== 'plaintext-only') e.contentEditable = 'true';
  e.addEventListener('input', onEditInput);
  e.addEventListener('keydown', onEditKey);
  e.addEventListener('paste', onEditPaste);
  e.addEventListener('blur', finishEdit);
  e.focus();
  const range = document.createRange();
  range.selectNodeContents(e);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  drawSelection();
}

function onEditInput(ev) {
  const page = findPage(S.editing?.pageId);
  const obj = findObj(page, S.editing?.id);
  if (!obj) return;
  obj.text = readText(ev.currentTarget);
  obj.h = M.round(ev.currentTarget.offsetHeight / S.zoom);
  drawSelection();
}

function onEditKey(ev) {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.currentTarget.blur();
  }
  ev.stopPropagation(); // keep tool shortcuts and Delete out of the text box
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') {
    ev.preventDefault(); // native text undo is unreliable once we re-render; use canvas history
    ev.currentTarget.blur();
    undo();
  }
}

function onEditPaste(ev) {
  ev.preventDefault();
  ev.stopPropagation();
  const text = ev.clipboardData.getData('text/plain');
  if (text) document.execCommand('insertText', false, text);
}

function finishEdit() {
  const ed = S.editing;
  if (!ed) return;
  S.editing = null;
  const e = objEl(ed.id);
  if (e) {
    e.removeEventListener('input', onEditInput);
    e.removeEventListener('keydown', onEditKey);
    e.removeEventListener('paste', onEditPaste);
    e.removeEventListener('blur', finishEdit);
    e.contentEditable = 'false';
    e.classList.remove('editing');
  }
  const page = findPage(ed.pageId);
  const obj = findObj(page, ed.id);
  if (!obj) return;
  const text = e ? readText(e) : obj.text;
  obj.text = text;

  if (!text.trim()) {
    page.objects = page.objects.filter((o) => o.id !== obj.id);
    if (!ed.isNew) pushUndo(ed.before);
    setSelection(null, []);
  } else if (ed.isNew || text !== ed.orig) {
    pushUndo(ed.before);
  }
  refreshObjects(page);
  changed();
}

/* ═════════════════════════ region (cut / copy as image) ═════════════════════════ */

function pickRegion(e, pg, page, start) {
  const z = S.zoom;
  const box = el('div', 'marquee');
  pg.querySelector('.draft-layer').appendChild(box);
  let rect = { x: start.x, y: start.y, w: 0, h: 0 };

  startGesture(e, pg, {
    move(ev) {
      const p = pagePoint(ev, pg);
      rect = M.rectFrom(start, { x: M.clamp(p.x, 0, page.width), y: M.clamp(p.y, 0, page.height) });
      Object.assign(box.style, {
        left: `${rect.x * z}px`, top: `${rect.y * z}px`, width: `${rect.w * z}px`, height: `${rect.h * z}px`,
      });
    },
    up() {
      if (rect.w * z < MIN_SIZE || rect.h * z < MIN_SIZE) return box.remove();
      S.region = { pageId: page.id, rect: roundRect(rect), box };
      showRegionPop(pg);
    },
    cancel: () => box.remove(),
  });
}

function showRegionPop(pg) {
  const { rect } = S.region;
  const pop = el('div', 'region-pop');
  const mk = (label, title, fn) => {
    const b = el('button', 'btn ghost', { type: 'button', textContent: label, title });
    b.addEventListener('click', fn);
    pop.appendChild(b);
  };
  mk('Copy image', 'Copy this area as an image', () => regionAction('copy'));
  mk('Cut', 'Whiten the area and lift it as a movable image', () => regionAction('cut'));
  mk('Copy text', 'Copy the text inside this area', () => regionAction('text'));
  mk('✕', 'Dismiss (Esc)', closeRegion);
  pop.style.left = `${pg.offsetLeft + rect.x * S.zoom}px`;
  pop.style.top = `${pg.offsetTop + (rect.y + rect.h) * S.zoom + 6}px`;
  pg.parentElement.appendChild(pop);
  S.region.pop = pop;
}

function closeRegion() {
  if (!S.region) return;
  S.region.box?.remove();
  S.region.pop?.remove();
  S.region = null;
}

async function regionAction(kind) {
  const region = S.region;
  const page = findPage(region?.pageId);
  if (!page) return;
  const { rect } = region;

  await withBusy(async () => {
    if (kind === 'text') {
      const { text } = await composeApi.capture(page, rect, 'text');
      if (!text.trim()) return toast('No selectable text in that area (it may be an image)', true);
      await writeTextToClipboard(text);
      closeRegion();
      return toast('Text copied — press ⌘V on the canvas to drop it in as a text box');
    }

    const { asset, rect: r } = await composeApi.capture(page, rect, 'image', REGION_ZOOM);
    const image = makeImage(asset, r.x, r.y, r.w, r.h);
    S.clip = { token: M.uid(), objects: [image], pastes: 0 };
    const sysOk = await writeImageToClipboard(asset.asset_id);
    closeRegion();

    if (kind === 'cut') {
      checkpoint();
      page.objects.push(
        { id: M.uid(), type: 'shape', kind: 'rect', ...roundRect(r), stroke: null, fill: '#ffffff', width: 0 },
        image
      );
      refreshObjects(page);
      setTool('select');
      setSelection(page.id, [image.id]);
      changed();
      toast('Cut — drag it where you want it, or paste it on another page with ⌘V');
    } else {
      toast(sysOk ? 'Image copied — press ⌘V to paste it' : 'Image copied — use Insert → Paste to place it');
    }
  });
}

function makeImage(asset, x, y, w, h) {
  return { id: M.uid(), type: 'image', asset_id: asset.asset_id, x: M.round(x), y: M.round(y), w: M.round(w), h: M.round(h) };
}

/* ═════════════════════════ clipboard ═════════════════════════ */

async function writeTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function writeImageToClipboard(assetId) {
  try {
    const blob = await (await fetch(composeApi.assetUrl(assetId))).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    if (S.clip) S.clip.sysImageBytes = blob.size;
    return true;
  } catch {
    return false;
  }
}

function copySelection({ cut = false } = {}) {
  const objs = selectedObjs();
  if (!objs.length) return null;
  const page = findPage(S.sel.pageId);
  S.clip = { token: M.uid(), objects: JSON.parse(JSON.stringify(objs)), pastes: 0 };
  if (cut) deleteSelection();
  return page ? CLIP_PREFIX + S.clip.token : null;
}

function onCopy(ev) {
  if (isTypingTarget(ev.target) || !S.sel.ids.length) return;
  const token = copySelection();
  if (!token) return;
  ev.clipboardData.setData('text/plain', token);
  ev.preventDefault();
}

function onCut(ev) {
  if (isTypingTarget(ev.target) || !S.sel.ids.length) return;
  const token = copySelection({ cut: true });
  if (!token) return;
  ev.clipboardData.setData('text/plain', token);
  ev.preventDefault();
}

async function onPaste(ev) {
  if (isTypingTarget(ev.target)) return;
  const data = ev.clipboardData;
  if (!data) return;
  ev.preventDefault();

  const files = [...data.files];
  const text = data.getData('text/plain');

  if (text.startsWith(CLIP_PREFIX)) return pasteInternal(text.slice(CLIP_PREFIX.length));
  if (files.length) {
    // Our own "copy image" wrote this exact PNG; reuse the asset instead of uploading again.
    if (S.clip?.sysImageBytes && files.length === 1 && files[0].size === S.clip.sysImageBytes) return pasteInternal(S.clip.token);
    return addFiles(files, { fromClipboard: true });
  }
  if (text.trim()) return addPastedText(text);
  toast('Nothing to paste — the clipboard has no image or text', true);
}

function pasteInternal(token) {
  if (!S.clip || (token && token !== S.clip.token)) return toast('That copied selection is no longer available', true);
  const objs = S.clip.objects.map(M.cloneObject);
  const box = M.bounds(objs);
  const spot = placement(box.w, box.h, S.clip.pastes++);
  objs.forEach((o) => {
    o.x = M.round(o.x - box.x + spot.x);
    o.y = M.round(o.y - box.y + spot.y);
  });
  addObjects(spot.page, objs);
}

async function pasteFromButton() {
  finishEdit();
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((t) => t.startsWith('image/'));
      if (imageType) {
        const blob = await item.getType(imageType);
        if (S.clip?.sysImageBytes === blob.size) return pasteInternal(S.clip.token);
        return addFiles([new File([blob], 'pasted.png', { type: imageType })], { fromClipboard: true });
      }
      if (item.types.includes('text/plain')) {
        const text = await (await item.getType('text/plain')).text();
        if (text.startsWith(CLIP_PREFIX)) return pasteInternal(text.slice(CLIP_PREFIX.length));
        if (text.trim()) return addPastedText(text);
      }
    }
    toast('Nothing to paste — the clipboard has no image or text', true);
  } catch {
    if (S.clip) return pasteInternal(S.clip.token);
    toast('The browser blocked clipboard access — press ⌘V on the canvas instead', true);
  }
}

/** Where new content lands: under the mouse if it is over a page, else top-left of the visible page. */
function placement(w, h, pastes = 0) {
  let page;
  let x;
  let y;
  const pc = S.pointerClient;
  const pg = pc ? pageUnder(pc.x, pc.y) : null;
  if (pg) {
    page = pageOfEl(pg);
    ({ x, y } = pagePoint({ clientX: pc.x, clientY: pc.y }, pg));
  } else {
    page = S.doc.pages[currentPageIndex()];
    const r = pageEl(page.id).getBoundingClientRect();
    const top = scrollEl.getBoundingClientRect().top;
    x = 24;
    y = Math.max(0, (top - r.top) / S.zoom) + 24;
  }
  const off = pastes * 14;
  return {
    page,
    x: M.clamp(x + off, 0, Math.max(0, page.width - w)),
    y: M.clamp(y + off, 0, Math.max(0, page.height - h)),
  };
}

function currentPageIndex() {
  const top = scrollEl.getBoundingClientRect().top + scrollEl.clientHeight * 0.35;
  const wraps = [...pagesEl.children];
  const i = wraps.findIndex((w) => w.getBoundingClientRect().bottom > top);
  return i === -1 ? Math.max(0, wraps.length - 1) : i;
}

/** Add objects to a page as one undo step, and select them. */
function addObjects(page, objs, { select = true } = {}) {
  checkpoint();
  page.objects.push(...objs);
  refreshObjects(page);
  if (select) {
    setTool('select');
    setSelection(page.id, objs.map((o) => o.id));
  }
  changed();
}

function addPastedText(text) {
  const clean = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const page = placement(0, 0).page;
  const width = Math.min(420, page.width - 48);
  const lines = clean.split('\n').length;
  const obj = newTextObject(clean, 0, 0, width);
  obj.h = lines * obj.size * M.TEXT_LINE_HEIGHT;
  const spot = placement(width, obj.h);
  obj.x = M.round(spot.x);
  obj.y = M.round(spot.y);
  addObjects(spot.page, [obj]);
}

/* ═════════════════════════ files, images, PDFs ═════════════════════════ */

async function addFiles(files, { fromClipboard = false } = {}) {
  for (const file of files) {
    if (M.isPdfFile(file)) await importPdf(file);
    else if (M.isImageFile(file)) await addImage(file, fromClipboard);
    else toast(`“${file.name}” isn't a PDF or image`, true);
  }
}

async function toPngIfNeeded(file) {
  if (M.isServerImage(file) || !M.isImageFile(file)) return file;
  const bitmap = await createImageBitmap(file);
  const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new File([blob], file.name.replace(/\.\w+$/, '') + '.png', { type: 'image/png' });
}

async function addImage(file, fromClipboard) {
  await withBusy(async () => {
    const asset = await composeApi.uploadAsset(await toPngIfNeeded(file));
    // Screenshots from Retina displays have 2× the pixels of what you saw on screen.
    const retina = fromClipboard && (window.devicePixelRatio || 1) >= 2;
    const probe = placement(0, 0).page;
    const size = M.fitImage(asset.width, asset.height, probe, retina ? 0.375 : 0.75);
    const spot = placement(size.w, size.h);
    const fitted = spot.page === probe ? size : M.fitImage(asset.width, asset.height, spot.page, retina ? 0.375 : 0.75);
    addObjects(spot.page, [makeImage(asset, spot.x, spot.y, fitted.w, fitted.h)]);
  });
}

async function importPdf(file) {
  await withBusy(async () => {
    const asset = await composeApi.uploadAsset(file);
    if (asset.kind !== 'pdf') throw new Error(`“${file.name}” is not a PDF`);
    const pages = asset.pages.map((pg, i) => M.newPage(pg.width, pg.height, { asset_id: asset.asset_id, page: i }));
    checkpoint();
    if (M.isPristine(S.doc)) {
      S.doc.pages = pages;
    } else {
      S.doc.pages.splice(currentPageIndex() + 1, 0, ...pages);
    }
    setSelection(null, []);
    renderAll();
    changed();
    scrollToPage(pages[0].id);
    toast(`Added ${pages.length} page${pages.length === 1 ? '' : 's'} from ${file.name}`);
  });
}

function scrollToPage(pageId) {
  pageWrap(pageId)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/* ═════════════════════════ pages ═════════════════════════ */

function addBlankPage() {
  const preset = M.PAGE_PRESETS[$('#page-preset').value] || M.PAGE_PRESETS.a4;
  finishEdit();
  checkpoint();
  const page = M.newPage(preset.width, preset.height);
  S.doc.pages.splice(currentPageIndex() + 1, 0, page);
  renderAll();
  changed();
  scrollToPage(page.id);
}

function pageAction(act, pageId) {
  finishEdit();
  const i = pageIndexOf(pageId);
  if (i < 0) return;
  const pages = S.doc.pages;
  checkpoint();
  if (act === 'up' && i > 0) [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]];
  else if (act === 'down' && i < pages.length - 1) [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]];
  else if (act === 'dup') pages.splice(i + 1, 0, M.clonePage(pages[i]));
  else if (act === 'del') {
    pages.splice(i, 1);
    if (!pages.length) pages.push(M.newDoc().pages[0]);
  }
  setSelection(null, []);
  renderAll();
  changed();
}

/* ═════════════════════════ selection actions ═════════════════════════ */

function deleteSelection() {
  const page = findPage(S.sel.pageId);
  if (!page || !S.sel.ids.length) return;
  finishEdit();
  checkpoint();
  const ids = new Set(S.sel.ids);
  page.objects = page.objects.filter((o) => !ids.has(o.id));
  setSelection(null, []);
  refreshObjects(page);
  changed();
}

function duplicateSelection() {
  const page = findPage(S.sel.pageId);
  const objs = selectedObjs();
  if (!page || !objs.length) return;
  const copies = objs.map((o) => {
    const c = M.cloneObject(o);
    c.x = M.round(o.x + 14);
    c.y = M.round(o.y + 14);
    return c;
  });
  addObjects(page, copies);
}

function reorderSelection(toFront) {
  const page = findPage(S.sel.pageId);
  if (!page) return;
  const ids = new Set(S.sel.ids);
  checkpoint();
  const picked = page.objects.filter((o) => ids.has(o.id));
  const rest = page.objects.filter((o) => !ids.has(o.id));
  page.objects = toFront ? [...rest, ...picked] : [...picked, ...rest];
  refreshObjects(page);
  changed();
}

function nudgeSelection(dx, dy) {
  const objs = selectedObjs();
  if (!objs.length) return;
  checkpoint('nudge');
  objs.forEach((o) => {
    o.x = M.round(o.x + dx);
    o.y = M.round(o.y + dy);
    const node = objEl(o.id);
    if (node) placeEl(node, o);
  });
  drawSelection();
  changed();
}

function selectAll() {
  const idx = currentPageIndex();
  const page = S.doc.pages[idx];
  if (!page) return;
  setTool('select');
  setSelection(page.id, page.objects.map((o) => o.id));
}

/* ═════════════════════════ style panel ═════════════════════════ */

function panelContext() {
  const objs = selectedObjs();
  const types = new Set(objs.map((o) => o.type));
  if (!objs.length) {
    if (S.tool === 'text') types.add('text');
    if (S.tool === 'pen' || S.tool === 'line') types.add('stroke');
    if (S.tool === 'rect' || S.tool === 'ellipse') types.add('shape');
  }
  return { objs, types };
}

/** Set a form field's value unless the user is currently typing in it. */
function setVal(sel, value) {
  const input = $(sel);
  if (document.activeElement !== input) input.value = value;
}

function refreshPanel() {
  const { objs, types } = panelContext();
  const showText = types.has('text');
  const showStroke = types.has('stroke') || types.has('shape');
  const showFill = types.has('shape');

  $('#grp-text').hidden = !showText;
  $('#grp-stroke').hidden = !showStroke;
  $('#grp-fill').hidden = !showFill;
  $('#style-empty').hidden = showText || showStroke || showFill;
  $('#p-stroke-on-wrap').hidden = !showFill;
  $('#p-stroke-label').textContent = showFill ? 'Outline color' : 'Line color';
  $('#style-title').textContent = objs.length ? (objs.length > 1 ? `Style · ${objs.length} selected` : 'Style · selection') : 'Style · new objects';

  const st = S.style;
  const textObj = objs.find((o) => o.type === 'text');
  const t = textObj || st.text;
  if (showText) {
    setVal('#p-font', t.font);
    setVal('#p-size', t.size);
    setVal('#p-color', t.color);
    $('#p-bold').classList.toggle('on', !!t.bold);
    $('#p-italic').classList.toggle('on', !!t.italic);
    document.querySelectorAll('[data-align]').forEach((b) => b.classList.toggle('on', b.dataset.align === (t.align || 'left')));
    const bg = textObj ? textObj.bg : st.text.bgOn ? st.text.bgColor : null;
    $('#p-bg-on').checked = !!bg;
    setVal('#p-bg', bg || st.text.bgColor);
  }

  const lineObj = objs.find((o) => o.type === 'stroke' || o.type === 'shape');
  if (showStroke) {
    const color = lineObj ? (lineObj.type === 'stroke' ? lineObj.color : lineObj.stroke) : st.strokeColor;
    setVal('#p-stroke', color || st.strokeColor);
    setVal('#p-width', lineObj ? lineObj.width || st.strokeWidth : st.strokeWidth);
    $('#p-stroke-on').checked = lineObj?.type === 'shape' ? !!lineObj.stroke : st.strokeOn;
  }
  const shapeObj = objs.find((o) => o.type === 'shape');
  if (showFill) {
    $('#p-fill-on').checked = shapeObj ? !!shapeObj.fill : st.fillOn;
    setVal('#p-fill', shapeObj?.fill || st.fillColor);
  }
}

/** Apply a style change to the selection (if any) and remember it for new objects. */
function applyStyle(group, patch) {
  Object.assign(group === 'text' ? S.style.text : S.style, patch.defaults ?? {});

  const objs = selectedObjs().filter(patch.applies);
  if (objs.length) {
    checkpoint(`style:${group}:${Object.keys(patch.defaults ?? {}).join(',')}`);
    const page = findPage(S.sel.pageId);
    objs.forEach((o) => {
      patch.set(o);
      refreshObj(page, o);
    });
    drawSelection();
    changed();
  }
  refreshPanel();
}

function bindPanel() {
  const textPatch = (defaults, set) => applyStyle('text', { defaults, set, applies: (o) => o.type === 'text' });

  const fonts = $('#p-font');
  Object.entries(M.FONT_LABELS).forEach(([value, label]) => fonts.appendChild(el('option', '', { value, textContent: label })));
  fonts.addEventListener('change', () => textPatch({ font: fonts.value }, (o) => (o.font = fonts.value)));
  $('#p-size').addEventListener('input', (e) => {
    const size = M.clamp(parseFloat(e.target.value) || 0, 4, 300);
    if (size) textPatch({ size }, (o) => (o.size = size));
  });
  $('#p-color').addEventListener('input', (e) => textPatch({ color: e.target.value }, (o) => (o.color = e.target.value)));
  $('#p-bold').addEventListener('click', () => {
    const on = !$('#p-bold').classList.contains('on');
    textPatch({ bold: on }, (o) => (o.bold = on));
  });
  $('#p-italic').addEventListener('click', () => {
    const on = !$('#p-italic').classList.contains('on');
    textPatch({ italic: on }, (o) => (o.italic = on));
  });
  document.querySelectorAll('[data-align]').forEach((b) =>
    b.addEventListener('click', () => textPatch({ align: b.dataset.align }, (o) => (o.align = b.dataset.align)))
  );
  const bgChange = () => {
    const on = $('#p-bg-on').checked;
    const color = $('#p-bg').value;
    textPatch({ bgOn: on, bgColor: color }, (o) => (o.bg = on ? color : null));
  };
  $('#p-bg').addEventListener('input', () => {
    $('#p-bg-on').checked = true;
    bgChange();
  });
  $('#p-bg-on').addEventListener('change', bgChange);

  const strokeApplies = (o) => o.type === 'stroke' || o.type === 'shape';
  const strokePatch = (defaults, set) => applyStyle('stroke', { defaults, set, applies: strokeApplies });
  const setStrokeColor = (o, color) => (o.type === 'stroke' ? (o.color = color) : (o.stroke = color));
  $('#p-stroke').addEventListener('input', (e) => {
    const color = e.target.value;
    $('#p-stroke-on').checked = true;
    strokePatch({ strokeColor: color, strokeOn: true }, (o) => setStrokeColor(o, color));
  });
  $('#p-width').addEventListener('input', (e) => {
    const width = M.clamp(parseFloat(e.target.value) || 0, 0.5, 60);
    if (width) strokePatch({ strokeWidth: width }, (o) => (o.width = width));
  });
  $('#p-stroke-on').addEventListener('change', (e) => {
    const on = e.target.checked;
    strokePatch({ strokeOn: on }, (o) => {
      if (o.type === 'shape') o.stroke = on ? $('#p-stroke').value : null;
    });
  });

  const fillPatch = (defaults, set) => applyStyle('fill', { defaults, set, applies: (o) => o.type === 'shape' });
  $('#p-fill').addEventListener('input', (e) => {
    const color = e.target.value;
    $('#p-fill-on').checked = true;
    fillPatch({ fillColor: color, fillOn: true }, (o) => (o.fill = color));
  });
  $('#p-fill-on').addEventListener('change', (e) => {
    const on = e.target.checked;
    fillPatch({ fillOn: on }, (o) => (o.fill = on ? $('#p-fill').value : null));
  });
}

/* ═════════════════════════ zoom ═════════════════════════ */

function setZoom(z) {
  finishEdit();
  const ratio = scrollEl.scrollHeight ? scrollEl.scrollTop / scrollEl.scrollHeight : 0;
  S.zoom = M.clamp(M.round(z, 3), 0.25, 3);
  renderAll();
  scrollEl.scrollTop = ratio * scrollEl.scrollHeight;
  syncZoomSelect();
}

function fitZoom() {
  const widest = Math.max(...S.doc.pages.map((p) => p.width));
  return M.clamp(Math.floor(((scrollEl.clientWidth - 64) / widest) * 20) / 20, 0.4, 2);
}

function syncZoomSelect() {
  const sel = $('#zoom');
  const pct = Math.round(S.zoom * 100);
  if (![...sel.options].some((o) => o.value === String(S.zoom))) {
    sel.appendChild(el('option', '', { value: String(S.zoom), textContent: `${pct}%` }));
  }
  sel.value = String(S.zoom);
}

function stepZoom(dir) {
  const steps = [...new Set([...ZOOM_STEPS, S.zoom])].sort((a, b) => a - b);
  const i = steps.indexOf(S.zoom);
  const next = steps[M.clamp(i + dir, 0, steps.length - 1)];
  if (next !== S.zoom) setZoom(next);
}

/* ═════════════════════════ export ═════════════════════════ */

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', '', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const exportName = () => ($('#filename').value || 'composed').replace(/\.pdf$/i, '').trim() || 'composed';

async function exportPdf() {
  finishEdit();
  await withBusy(async () => {
    const blob = await composeApi.exportPdf(S.doc, exportName());
    download(blob, `${exportName()}.pdf`);
    toast('PDF exported');
  });
}

async function openInTextEditor() {
  finishEdit();
  await withBusy(async () => {
    save();
    const data = await composeApi.exportToEditor(S.doc, exportName());
    window.location.href = `/?session=${encodeURIComponent(data.session_id)}`;
  });
}

function startOver() {
  if (!M.isPristine(S.doc) && !window.confirm('Clear all pages and start a new blank canvas? (You can undo this.)')) return;
  finishEdit();
  checkpoint();
  S.doc = M.newDoc();
  setSelection(null, []);
  renderAll();
  changed();
}

/* ═════════════════════════ events ═════════════════════════ */

function onKeyDown(ev) {
  if (isTypingTarget(ev.target)) return;
  const mod = ev.metaKey || ev.ctrlKey;
  const key = ev.key.toLowerCase();

  if (mod) {
    if (key === 'z') { ev.preventDefault(); return ev.shiftKey ? redo() : undo(); }
    if (key === 'y') { ev.preventDefault(); return redo(); }
    if (key === 'd') { ev.preventDefault(); return duplicateSelection(); }
    if (key === 'a') { ev.preventDefault(); return selectAll(); }
    return; // copy / cut / paste are handled by their own events
  }
  if (ev.altKey) return;

  if (key === 'escape') {
    if (S.gesture) {
      const g = S.gesture;
      stopGesture();
      g.cancel?.();
    }
    closeRegion();
    return setSelection(null, []);
  }
  if (key === 'delete' || key === 'backspace') {
    if (!S.sel.ids.length) return;
    ev.preventDefault();
    return deleteSelection();
  }
  if (key === 'enter') {
    const objs = selectedObjs();
    if (objs.length === 1 && objs[0].type === 'text') {
      ev.preventDefault();
      return startEdit(findPage(S.sel.pageId), objs[0]);
    }
    return;
  }
  const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
  if (arrows[key] && S.sel.ids.length) {
    ev.preventDefault();
    const step = ev.shiftKey ? 10 : 1;
    return nudgeSelection(arrows[key][0] * step, arrows[key][1] * step);
  }
  const tools = { v: 'select', m: 'region', t: 'text', p: 'pen', l: 'line', r: 'rect', o: 'ellipse' };
  if (tools[key]) {
    ev.preventDefault();
    setTool(tools[key]);
  }
}

function bindDropTarget() {
  const veil = $('#drop-veil');
  const ws = $('#workspace');
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');

  ws.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    veil.hidden = false;
  });
  ws.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  ws.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) veil.hidden = true;
  });
  ws.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    veil.hidden = true;
    S.pointerClient = { x: e.clientX, y: e.clientY };
    addFiles([...e.dataTransfer.files]);
  });
  // A dropped file anywhere else must not navigate away from the canvas.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
}

function bindEvents() {
  pagesEl.addEventListener('pointerdown', onPointerDown);
  scrollEl.addEventListener('pointerdown', (e) => {
    if (e.target === scrollEl) onPointerDown(e);
  });
  pagesEl.addEventListener('pointermove', (e) => (S.pointerClient = { x: e.clientX, y: e.clientY }));
  pagesEl.addEventListener('dblclick', (e) => {
    const t = e.target.closest('.cobj.t-text');
    if (!t || !['select', 'text'].includes(S.tool)) return;
    const page = pageOfEl(t.closest('.cpage'));
    const obj = findObj(page, t.dataset.id);
    setSelection(page.id, [obj.id]);
    startEdit(page, obj);
  });
  pagesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.cpage-bar button[data-act]');
    if (btn) pageAction(btn.dataset.act, btn.closest('.cpage-wrap').dataset.page);
  });

  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('copy', onCopy);
  document.addEventListener('cut', onCut);
  document.addEventListener('paste', onPaste);

  document.querySelectorAll('.ctool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  $('#btn-copy').addEventListener('click', async () => {
    const token = copySelection();
    if (token) {
      await writeTextToClipboard(token);
      toast('Copied — press ⌘V to paste');
    }
  });
  $('#btn-paste').addEventListener('click', pasteFromButton);
  $('#btn-duplicate').addEventListener('click', duplicateSelection);
  $('#btn-front').addEventListener('click', () => reorderSelection(true));
  $('#btn-back').addEventListener('click', () => reorderSelection(false));
  $('#btn-delete').addEventListener('click', deleteSelection);
  $('#btn-add-page').addEventListener('click', addBlankPage);
  $('#btn-new').addEventListener('click', startOver);
  $('#btn-export').addEventListener('click', exportPdf);
  $('#btn-to-editor').addEventListener('click', openInTextEditor);
  $('#file-images').addEventListener('change', (e) => {
    addFiles([...e.target.files]);
    e.target.value = '';
  });
  $('#file-pdfs').addEventListener('change', (e) => {
    addFiles([...e.target.files]);
    e.target.value = '';
  });

  $('#zoom-in').addEventListener('click', () => stepZoom(1));
  $('#zoom-out').addEventListener('click', () => stepZoom(-1));
  $('#zoom').addEventListener('change', (e) => (e.target.value === 'fit' ? setZoom(fitZoom()) : setZoom(parseFloat(e.target.value))));
  $('#filename').addEventListener('input', changed);

  bindPanel();
  bindDropTarget();
  initSheet('#btn-sheet', '#compose-sidebar');
  localizeShortcuts();
}

/**
 * Uploaded files only live on the server for a limited time (and are lost on restart),
 * so a restored draft can point at files that no longer exist. Drop those references.
 */
async function dropMissingAssets() {
  const ids = new Set();
  S.doc.pages.forEach((p) => {
    if (p.bg) ids.add(p.bg.asset_id);
    p.objects.forEach((o) => o.type === 'image' && ids.add(o.asset_id));
  });
  const missing = new Set();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const res = await fetch(composeApi.assetUrl(id), { method: 'HEAD', cache: 'no-store' });
        if (res.status === 404) missing.add(id);
      } catch {
        /* offline: leave the draft alone */
      }
    }),
  );
  if (!missing.size) return;
  S.doc.pages.forEach((p) => {
    if (p.bg && missing.has(p.bg.asset_id)) p.bg = null;
    p.objects = p.objects.filter((o) => !(o.type === 'image' && missing.has(o.asset_id)));
  });
  setSelection(null, []);
  renderAll();
  changed();
  toast('Some images from your last session expired and were removed');
}

/* ═════════════════════════ init ═════════════════════════ */

function init() {
  const presets = $('#page-preset');
  Object.entries(M.PAGE_PRESETS).forEach(([key, p]) => presets.appendChild(el('option', '', { value: key, textContent: p.label })));

  const zoom = $('#zoom');
  zoom.appendChild(el('option', '', { value: 'fit', textContent: 'Fit width' }));
  ZOOM_STEPS.forEach((z) => zoom.appendChild(el('option', '', { value: String(z), textContent: `${Math.round(z * 100)}%` })));

  const restored = restore();
  bindEvents();
  S.zoom = fitZoom();
  renderAll();
  syncZoomSelect();
  setTool('select');
  if (restored) {
    toast('Restored your last canvas');
    dropMissingAssets();
  }
}

init();
