import { pdfApi } from './api.js';
import { initSheet, localizeShortcuts } from './sheet.js';
import { DEFAULT_FONT, isValidFont, populateFontSelect } from './fonts.js';

const RESUME_KEY = 'pdf-editor.session';
const COMPOSE_DRAFT_KEY = 'pdf-editor.compose.v1';

const state = {
  sessionId: null,
  pageCount: 0,
  filename: null,
  mode: 'home',
  tool: 'select',
  selectedSpanId: null,
  selectedPageIndex: null,
  nudgeAnchor: null,
  clipboard: null,
  pastePos: null,
  pages: {},
  busy: false,
  canUndo: false,
  canRedo: false,
  metadataBaseline: null,
};

const META_FIELDS = ['title', 'author', 'subject', 'keywords'];
const META_READONLY_LABELS = {
  creator: 'Creator',
  producer: 'Producer',
  creationDate: 'Created',
  modDate: 'Modified',
  format: 'Format',
  encryption: 'Encryption',
};

let drag = null;
let lastTap = null;

const $ = (sel) => document.querySelector(sel);
const viewer = $('#viewer');
const canvasScroll = $('#canvas-scroll');
const uploadZone = $('#upload-zone');
const uploadDropzone = $('#upload-dropzone');
const toast = $('#toast');

let toastTimer;
function showToast(msg, isError = false) {
  toast.textContent = msg;
  toast.className = 'toast' + (isError ? ' error' : '');
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, isError ? 6000 : 3500);
}

function getStyle() {
  const raw = parseFloat($('#font-size').value);
  const fontSize = Number.isFinite(raw) ? Math.min(200, Math.max(1, raw)) : 14;
  return {
    font_family: $('#font-family').value || 'helv',
    font_size: fontSize,
    color: $('#font-color').value || '#000000',
  };
}

function setStyleFromSpan(span) {
  if (!span) return;
  const font = span.font_family || DEFAULT_FONT;
  populateFontSelect($('#font-family'), isValidFont(font) ? font : DEFAULT_FONT);
  const size = span.font_size || 14;
  $('#font-size').value = String(Number.isInteger(size) ? size : Math.round(size * 10) / 10);
  $('#font-color').value = span.color || '#000000';
}

function updateHistoryButtons(meta = {}) {
  if (meta.can_undo !== undefined) state.canUndo = meta.can_undo;
  if (meta.can_redo !== undefined) state.canRedo = meta.can_redo;
  $('#btn-undo').disabled = !state.canUndo || state.busy;
  $('#btn-redo').disabled = !state.canRedo || state.busy;
  updateClipboardButtons();
  updateMetadataSaveButton();
}

function getMetadataFormValues() {
  return {
    title: $('#meta-title').value.trim(),
    author: $('#meta-author').value.trim(),
    subject: $('#meta-subject').value.trim(),
    keywords: $('#meta-keywords').value.trim(),
  };
}

function isMetadataDirty() {
  if (!state.metadataBaseline) return false;
  const current = getMetadataFormValues();
  return META_FIELDS.some((key) => current[key] !== state.metadataBaseline[key]);
}

function updateMetadataSaveButton() {
  const btn = $('#btn-save-metadata');
  if (!btn) return;
  btn.disabled = !state.sessionId || state.busy || !isMetadataDirty();
}

function fillMetadataForm(data) {
  const editable = data?.editable || {};
  META_FIELDS.forEach((key) => {
    const el = $(`#meta-${key}`);
    if (el) el.value = editable[key] || '';
  });
  state.metadataBaseline = getMetadataFormValues();

  const readonlyEl = $('#meta-readonly');
  if (!readonlyEl) return;
  readonlyEl.innerHTML = '';
  const readonly = data?.readonly || {};
  let hasReadonly = false;
  Object.entries(META_READONLY_LABELS).forEach(([key, label]) => {
    const value = readonly[key];
    if (!value) return;
    hasReadonly = true;
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    readonlyEl.appendChild(dt);
    readonlyEl.appendChild(dd);
  });
  readonlyEl.hidden = !hasReadonly;
  updateMetadataSaveButton();
}

async function loadMetadata() {
  if (!state.sessionId) return;
  try {
    const data = await pdfApi.getMetadata(state.sessionId);
    fillMetadataForm(data);
    updateHistoryButtons(data);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function saveMetadata() {
  if (!state.sessionId || state.busy || !isMetadataDirty()) return true;
  state.busy = true;
  updateMetadataSaveButton();
  try {
    const data = await pdfApi.updateMetadata(state.sessionId, getMetadataFormValues());
    fillMetadataForm(data);
    updateHistoryButtons(data);
    showToast('Document info saved');
    return true;
  } catch (err) {
    showToast(err.message, true);
    return false;
  } finally {
    state.busy = false;
    updateMetadataSaveButton();
  }
}

/** 'home' shows the start screen; 'edit' shows the document editor. */
function setMode(mode) {
  state.mode = mode;
  const isEditing = mode === 'edit';
  document.body.classList.toggle('is-home', !isEditing);
  document.body.classList.toggle('is-editing', isEditing);
  uploadZone.hidden = isEditing;
  viewer.hidden = !isEditing;
}

function setDocumentName(name) {
  const chip = $('#doc-name');
  const text = $('#doc-name-text');
  if (!name) {
    chip.hidden = true;
    return;
  }
  text.textContent = name;
  chip.hidden = false;
}

function setUploading(on) {
  uploadDropzone?.classList.toggle('is-loading', on);
  const label = $('#upload-label');
  if (label) label.textContent = on ? 'Opening…' : 'Choose a PDF';
}

async function uploadFile(file) {
  setUploading(true);
  try {
    const data = await pdfApi.upload(file);
    await openSession(data, file.name);
  } finally {
    setUploading(false);
  }
}

function rememberSession() {
  try {
    sessionStorage.setItem(RESUME_KEY, JSON.stringify({ id: state.sessionId, name: state.filename }));
  } catch {
    /* storage unavailable — resuming is optional */
  }
}

function forgetSession() {
  try {
    sessionStorage.removeItem(RESUME_KEY);
  } catch {
    /* ignore */
  }
  $('#btn-resume').hidden = true;
}

/** Offer to reopen the document from earlier in this tab (e.g. after a reload or a visit to Compose). */
function offerResume() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null');
  } catch {
    saved = null;
  }
  if (!saved?.id) return;
  const btn = $('#btn-resume');
  $('#resume-name').textContent = saved.name || 'your last PDF';
  btn.hidden = false;
  btn.addEventListener('click', () => {
    pdfApi
      .getSession(saved.id)
      .then((data) => openSession(data, saved.name))
      .catch((err) => {
        forgetSession();
        showToast(err.message, true);
      });
  });
}

function hasComposeDraft() {
  try {
    const pages = JSON.parse(localStorage.getItem(COMPOSE_DRAFT_KEY) || 'null')?.doc?.pages;
    if (!Array.isArray(pages) || !pages.length) return false;
    return pages.length > 1 || pages.some((p) => p?.bg || p?.objects?.length);
  } catch {
    return false;
  }
}

async function openSession(data, fallbackName = 'document.pdf') {
  state.sessionId = data.session_id;
  state.pageCount = data.page_count;
  state.filename = data.filename || fallbackName;
  state.pages = {};
  state.selectedSpanId = null;
  state.selectedPageIndex = null;
  updateHistoryButtons(data);

  setDocumentName(state.filename);
  rememberSession();
  setMode('edit');
  setActiveTool('select');
  canvasScroll.innerHTML = '<p class="loading">Loading pages…</p>';

  await loadAllPages();
  await loadMetadata();
}

async function loadPage(pageIndex) {
  const data = await pdfApi.getPage(state.sessionId, pageIndex);
  state.pages[pageIndex] = data;
  return data;
}

async function loadAllPages() {
  canvasScroll.innerHTML = '';
  const pages = await Promise.all(
    Array.from({ length: state.pageCount }, (_, i) => loadPage(i))
  );

  const totalSpans = pages.reduce((n, p) => n + p.spans.length, 0);
  if (totalSpans === 0) {
    const banner = document.createElement('div');
    banner.className = 'info-banner';
    banner.innerHTML =
      'No selectable text in this PDF (it may be scanned). Use <strong>Add text</strong> in the toolbar to place new text.';
    canvasScroll.appendChild(banner);
  }

  pages.forEach((pageData) => renderPage(pageData));
}

function renderPage(pageData) {
  let wrap = document.getElementById(`page-wrap-${pageData.page_index}`);
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'page-wrap';
    wrap.id = `page-wrap-${pageData.page_index}`;
    canvasScroll.appendChild(wrap);
  }

  wrap.innerHTML = '';

  const label = document.createElement('div');
  label.className = 'page-label';
  label.textContent = `Page ${pageData.page_index + 1}`;
  wrap.appendChild(label);

  const container = document.createElement('div');
  container.className = `page-container ${state.tool === 'add' ? 'add-mode' : ''}`;
  container.id = `page-${pageData.page_index}`;
  container.style.aspectRatio = `${pageData.width} / ${pageData.height}`;

  const img = document.createElement('img');
  img.src = `data:image/png;base64,${pageData.image}`;
  img.alt = `Page ${pageData.page_index + 1}`;
  container.appendChild(img);

  const layer = document.createElement('div');
  layer.className = `text-layer ${state.tool === 'add' ? 'add-mode' : ''}`;

  pageData.spans.forEach((span) => {
    layer.appendChild(createSpanEl(span, pageData.page_index));
  });

  layer.addEventListener('click', (e) => {
    if (state.tool === 'select' && e.target === layer) clearSelection();
  });

  container.appendChild(layer);

  if (state.tool === 'add') {
    const interaction = document.createElement('div');
    interaction.className = 'interaction-layer';
    interaction.addEventListener('click', (e) => handleAddClick(e, pageData.page_index));
    container.appendChild(interaction);
  }

  wrap.appendChild(container);
}

function createSpanEl(span, pageIndex) {
  const page = state.pages[pageIndex];
  const pw = page.width;
  const ph = page.height;

  const el = document.createElement('div');
  el.className = 'text-span';
  el.dataset.spanId = span.id;
  el.dataset.pageIndex = String(pageIndex);
  el.dataset.text = span.text;
  el.setAttribute('aria-label', span.text);
  el.title = span.text;

  Object.assign(el.style, {
    left: `${(span.x / pw) * 100}%`,
    top: `${(span.y / ph) * 100}%`,
    width: `${(Math.max(span.width, 16) / pw) * 100}%`,
    height: `${(Math.max(span.height, 10) / ph) * 100}%`,
  });

  if (state.selectedSpanId === span.id && state.selectedPageIndex === pageIndex) {
    el.classList.add('selected');
  }

  el.addEventListener('click', (e) => {
    if (state.tool !== 'select') return;
    e.stopPropagation();
    selectSpan(span, pageIndex);
  });

  setupDrag(el, span, pageIndex);

  return el;
}

function setupDrag(el, span, pageIndex) {
  el.addEventListener('pointerdown', (e) => {
    if (state.tool !== 'select' || e.button !== 0 || state.busy) return;
    e.preventDefault();
    e.stopPropagation();
    selectSpan(span, pageIndex);

    const container = document.getElementById(`page-${pageIndex}`);
    const elRect = el.getBoundingClientRect();

    drag = {
      el,
      span,
      pageIndex,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - elRect.left,
      offsetY: e.clientY - elRect.top,
      moved: false,
      page: state.pages[pageIndex],
    };

    el.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.addEventListener('pointermove', onDragMove);
    document.addEventListener('pointerup', onDragEnd);
    document.addEventListener('pointercancel', onDragEnd);
  });
}

function onDragMove(e) {
  if (!drag) return;
  const dx = Math.abs(e.clientX - drag.startX);
  const dy = Math.abs(e.clientY - drag.startY);
  if (!drag.moved && dx < 8 && dy < 8) return;
  drag.moved = true;

  const container = document.getElementById(`page-${drag.pageIndex}`);
  const rect = container.getBoundingClientRect();
  let left = e.clientX - rect.left - drag.offsetX;
  let top = e.clientY - rect.top - drag.offsetY;

  left = Math.max(0, Math.min(left, rect.width - drag.el.offsetWidth));
  top = Math.max(0, Math.min(top, rect.height - drag.el.offsetHeight));

  drag.el.style.left = `${(left / rect.width) * 100}%`;
  drag.el.style.top = `${(top / rect.height) * 100}%`;
}

async function onDragEnd() {
  if (!drag) return;
  document.removeEventListener('pointermove', onDragMove);
  document.removeEventListener('pointerup', onDragEnd);
  document.removeEventListener('pointercancel', onDragEnd);
  document.body.style.userSelect = '';

  const { el, span, pageIndex, moved, page } = drag;
  el.classList.remove('dragging');

  if (!moved) {
    // Touch screens have no reliable double-click, so a second quick tap edits the text.
    const now = Date.now();
    const again = lastTap && lastTap.id === span.id && lastTap.page === pageIndex && now - lastTap.time < 400;
    lastTap = again ? null : { id: span.id, page: pageIndex, time: now };
    if (again && state.tool === 'select') startEditing(el, span, pageIndex);
  } else {
    lastTap = null;
  }

  if (moved) {
    const leftPct = parseFloat(el.style.left);
    const topPct = parseFloat(el.style.top);
    await applyEdit(
      {
        action: 'move',
        page_index: pageIndex,
        span_id: span.id,
        x: (leftPct / 100) * page.width,
        y: (topPct / 100) * page.height,
      },
      'Text moved'
    );
  }

  drag = null;
}

function selectSpan(span, pageIndex) {
  state.selectedSpanId = span.id;
  state.selectedPageIndex = pageIndex;
  // Anchor nudging at the span's true position; advanced locally per keystroke.
  state.nudgeAnchor = { x: span.x, y: span.y };
  setStyleFromSpan(span);
  document.querySelectorAll('.text-span.selected').forEach((el) => el.classList.remove('selected'));
  const el = document.querySelector(`[data-span-id="${span.id}"][data-page-index="${pageIndex}"]`);
  if (el) el.classList.add('selected');
  updateClipboardButtons();
}

function clearSelection() {
  state.selectedSpanId = null;
  state.selectedPageIndex = null;
  state.nudgeAnchor = null;
  document.querySelectorAll('.text-span.selected').forEach((el) => el.classList.remove('selected'));
  updateClipboardButtons();
}

function getSelectedSpan() {
  if (!state.selectedSpanId || state.selectedPageIndex === null) return null;
  const page = state.pages[state.selectedPageIndex];
  return page?.spans.find((s) => s.id === state.selectedSpanId) || null;
}

function updateClipboardButtons() {
  const copyBtn = $('#btn-copy');
  const pasteBtn = $('#btn-paste');
  if (copyBtn) copyBtn.disabled = !state.selectedSpanId || state.busy;
  if (pasteBtn) pasteBtn.disabled = !state.clipboard || state.busy;
  $('#btn-delete').disabled = !state.selectedSpanId || state.busy;
  viewer.classList.toggle('has-selection', !!state.selectedSpanId);
}

function copySelected() {
  const span = getSelectedSpan();
  if (!span) return;
  state.clipboard = {
    text: span.text,
    font_family: span.font_family,
    font_size: span.font_size,
    color: span.color,
  };
  updateClipboardButtons();
  showToast('Copied');
}

// Paste a duplicate just below the reference span. Uses the 'add' action which
// never covers/whiteouts, so duplicating cannot create a white patch.
async function pasteClipboard() {
  if (state.busy || !state.clipboard) return;

  const ref = getSelectedSpan();
  const pageIndex = ref ? state.selectedPageIndex : state.selectedPageIndex ?? 0;
  const page = state.pages[pageIndex] ?? state.pages[0];
  if (!page) return;

  const clip = state.clipboard;
  const lineHeight = ref
    ? ref.height
    : clip.font_size * (page.scale || 1) * 1.2;
  const gap = clip.font_size * (page.scale || 1) * 0.25;

  const baseX = ref ? ref.x : (state.pastePos?.x ?? page.width * 0.1);
  const baseY = ref ? ref.y : (state.pastePos?.y ?? page.height * 0.1);
  const newX = Math.max(0, Math.min(baseX, page.width - 1));
  const newY = Math.max(0, Math.min(baseY + lineHeight + gap, page.height - 1));

  const overlaysBefore = new Set(
    (page.spans || []).filter((s) => !s.original).map((s) => s.id)
  );

  const data = await applyEdit(
    {
      action: 'add',
      page_index: pageIndex,
      x: newX,
      y: newY,
      text: clip.text,
      font_family: clip.font_family,
      font_size: clip.font_size,
      color: clip.color,
    },
    'Pasted'
  );
  if (!data) return;

  const newSpan = data.spans.find((s) => !s.original && !overlaysBefore.has(s.id));
  Object.values(state.pages).forEach((p) => renderPage(p));
  if (newSpan) {
    // Select the new copy so repeated paste stacks downward.
    selectSpan(newSpan, pageIndex);
    state.pastePos = { x: newSpan.x, y: newSpan.y };
  }
}

const NUDGE_POINTS = 1;
const NUDGE_POINTS_LARGE = 10;

// Moving a span replaces it with a fresh overlay (new id), so after each
// nudge we re-select the closest matching span to allow repeated nudging.
function reselectMovedSpan(data, pageIndex, text, targetX, targetY) {
  const candidates = (data.spans || []).filter((s) => s.text === text);
  if (!candidates.length) return;
  let best = candidates[0];
  let bestDist = Infinity;
  for (const s of candidates) {
    const dist = Math.hypot(s.x - targetX, s.y - targetY);
    if (dist < bestDist) {
      bestDist = dist;
      best = s;
    }
  }
  selectSpan(best, pageIndex);
}

async function nudgeSelected(dirX, dirY, large) {
  if (state.busy || !state.selectedSpanId || state.selectedPageIndex === null) return;

  const pageIndex = state.selectedPageIndex;
  const page = state.pages[pageIndex];
  const span = page?.spans.find((s) => s.id === state.selectedSpanId);
  if (!span) return;

  // Advance from the locally tracked anchor (not the round-tripped span
  // position) so repeated nudges don't accumulate the backend baseline offset.
  const anchor = state.nudgeAnchor || { x: span.x, y: span.y };
  const stepPts = large ? NUDGE_POINTS_LARGE : NUDGE_POINTS;
  const delta = stepPts * (page.scale || 1);
  const newX = Math.max(0, Math.min(anchor.x + dirX * delta, page.width - 1));
  const newY = Math.max(0, Math.min(anchor.y + dirY * delta, page.height - 1));
  const text = span.text;

  const data = await applyEdit(
    {
      action: 'move',
      page_index: pageIndex,
      span_id: span.id,
      x: newX,
      y: newY,
    },
    null
  );

  if (data) {
    reselectMovedSpan(data, pageIndex, text, newX, newY);
    // Keep the anchor at the values we sent so the next step is exact.
    state.nudgeAnchor = { x: newX, y: newY };
  }
}

function startEditing(el, span, pageIndex) {
  const page = state.pages[pageIndex];
  const scale = page.scale || 2.5;
  const containerWidth = el.parentElement?.clientWidth || page.width;
  const fontPx = span.font_size * scale * (containerWidth / page.width);

  const textarea = document.createElement('textarea');
  textarea.className = 'text-span editing';
  textarea.value = span.text;
  textarea.style.left = el.style.left;
  textarea.style.top = el.style.top;
  textarea.style.width = el.style.width;
  textarea.style.height = el.style.height;
  textarea.style.fontSize = `${Math.max(fontPx, 10)}px`;
  textarea.style.color = span.color || '#000000';
  textarea.style.fontFamily = 'Helvetica, Arial, sans-serif';

  el.replaceWith(textarea);
  textarea.focus();
  textarea.select();

  const finish = async (save) => {
    if (save && textarea.value !== span.text) {
      await applyEdit({
        action: 'replace',
        page_index: pageIndex,
        span_id: span.id,
        text: textarea.value,
        ...getStyle(),
      });
    } else {
      renderPage(state.pages[pageIndex]);
    }
  };

  textarea.addEventListener('blur', () => finish(true));
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      textarea.blur();
    }
    if (e.key === 'Escape') {
      textarea.removeEventListener('blur', () => finish(true));
      finish(false);
    }
  });
}

async function handleAddClick(e, pageIndex) {
  if (state.busy) return;
  e.stopPropagation();

  const container = document.getElementById(`page-${pageIndex}`);
  const rect = container.getBoundingClientRect();
  const page = state.pages[pageIndex];
  const x = ((e.clientX - rect.left) / rect.width) * page.width;
  const y = ((e.clientY - rect.top) / rect.height) * page.height;

  const overlaysBefore = new Set(
    (page?.spans || []).filter((s) => !s.original).map((s) => s.id)
  );

  const data = await applyEdit(
    {
      action: 'add',
      page_index: pageIndex,
      x,
      y,
      text: 'New text',
      ...getStyle(),
    },
    'Text added'
  );
  if (!data) return;

  const newSpan = data.spans.find((s) => !s.original && !overlaysBefore.has(s.id));
  setActiveTool('select');

  if (newSpan) {
    selectSpan(newSpan, pageIndex);
    requestAnimationFrame(() => {
      const el = document.querySelector(
        `[data-span-id="${CSS.escape(newSpan.id)}"][data-page-index="${pageIndex}"]`
      );
      if (el) startEditing(el, newSpan, pageIndex);
    });
  }
}

async function reloadAllPages() {
  canvasScroll.innerHTML = '<p class="loading">Updating…</p>';
  state.pages = {};
  clearSelection();
  await loadAllPages();
}

function setupUploadDropzone() {
  if (!uploadDropzone) return;

  // The whole start screen accepts the drop, so a near miss never opens the PDF in the browser instead.
  ['dragenter', 'dragover'].forEach((evt) => {
    uploadZone.addEventListener(evt, (e) => {
      e.preventDefault();
      uploadDropzone.classList.add('is-dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    uploadZone.addEventListener(evt, (e) => {
      e.preventDefault();
      if (evt === 'dragleave' && uploadZone.contains(e.relatedTarget)) return;
      uploadDropzone.classList.remove('is-dragover');
    });
  });

  uploadZone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file?.type === 'application/pdf' || file?.name?.toLowerCase().endsWith('.pdf')) {
      uploadFile(file).catch((err) => showToast(err.message, true));
    } else {
      showToast('Please drop a PDF file', true);
    }
  });
}

async function applyEdit(payload, successMsg = 'Changes applied') {
  if (state.busy) return null;
  state.busy = true;
  updateHistoryButtons({});
  try {
    const data = await pdfApi.edit(state.sessionId, payload);
    state.pages[data.page_index] = data;
    renderPage(data);
    if (payload.action !== 'move') clearSelection();
    updateHistoryButtons(data);
    if (successMsg) showToast(successMsg);
    return data;
  } catch (err) {
    showToast(err.message, true);
    return null;
  } finally {
    state.busy = false;
    updateHistoryButtons({});
  }
}

async function performUndoRedo(action) {
  if (state.busy || !state.sessionId) return;
  if (action === 'undo' && !state.canUndo) return;
  if (action === 'redo' && !state.canRedo) return;

  state.busy = true;
  updateHistoryButtons({});
  try {
    const data = action === 'undo'
      ? await pdfApi.undo(state.sessionId)
      : await pdfApi.redo(state.sessionId);
    state.pageCount = data.page_count;
    updateHistoryButtons(data);
    await reloadAllPages();
    await loadMetadata();
    showToast(action === 'undo' ? 'Undone' : 'Redone');
  } catch (err) {
    showToast(err.message, true);
  } finally {
    state.busy = false;
    updateHistoryButtons({});
  }
}

function setActiveTool(tool) {
  state.tool = tool;
  [['#btn-select', 'select'], ['#btn-add', 'add']].forEach(([sel, name]) => {
    $(sel).classList.toggle('active', tool === name);
    $(sel).setAttribute('aria-pressed', String(tool === name));
  });
  const hint = $('#canvas-hint');
  if (hint) {
    const touch = window.matchMedia('(pointer: coarse)').matches;
    if (tool === 'add') hint.textContent = `${touch ? 'Tap' : 'Click'} anywhere on the page to place text · Esc to cancel`;
    else hint.textContent = touch ? 'Double-tap text to edit · Drag to move' : 'Double-click text to edit · Drag or arrow keys to move';
    hint.classList.toggle('is-accent', tool === 'add');
  }
  Object.values(state.pages).forEach((p) => renderPage(p));
}

async function deleteSelected() {
  if (!state.selectedSpanId || state.selectedPageIndex === null) return;
  await applyEdit(
    {
      action: 'delete',
      page_index: state.selectedPageIndex,
      span_id: state.selectedSpanId,
    },
    'Text deleted'
  );
}

function handleFileInput(e) {
  const file = e.target.files?.[0];
  if (file) uploadFile(file).catch((err) => showToast(err.message, true));
  e.target.value = '';
}

$('#file-input').addEventListener('change', handleFileInput);
$('#file-input-main').addEventListener('change', handleFileInput);
$('#btn-select').addEventListener('click', () => setActiveTool('select'));
$('#btn-add').addEventListener('click', () => setActiveTool('add'));
$('#btn-undo').addEventListener('click', () => performUndoRedo('undo'));
$('#btn-redo').addEventListener('click', () => performUndoRedo('redo'));
$('#btn-copy').addEventListener('click', () => copySelected());
$('#btn-paste').addEventListener('click', () => pasteClipboard());
$('#btn-save-metadata').addEventListener('click', () => saveMetadata());

META_FIELDS.forEach((key) => {
  const el = $(`#meta-${key}`);
  if (el) {
    el.addEventListener('input', updateMetadataSaveButton);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveMetadata();
      }
    });
  }
});

const NUDGE_DIRECTIONS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

document.addEventListener('keydown', (e) => {
  if (!state.sessionId) return;
  const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

  const mod = e.metaKey || e.ctrlKey;
  if (mod && !inField && !state.busy) {
    if (e.key === 'z' && !e.shiftKey) {
      e.preventDefault();
      performUndoRedo('undo');
      return;
    }
    if ((e.key === 'z' && e.shiftKey) || e.key === 'y') {
      e.preventDefault();
      performUndoRedo('redo');
      return;
    }
    if (e.key === 'c' && state.selectedSpanId) {
      e.preventDefault();
      copySelected();
      return;
    }
    if (e.key === 'v' && state.clipboard) {
      e.preventDefault();
      pasteClipboard();
      return;
    }
  }

  if (inField || mod) return;

  if (e.key === 'Escape') {
    if (state.tool !== 'select') setActiveTool('select');
    else clearSelection();
    return;
  }

  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedSpanId && !state.busy) {
    e.preventDefault();
    deleteSelected();
    return;
  }

  // Arrow keys nudge the selected text by a small unit (Shift = larger step).
  const dir = NUDGE_DIRECTIONS[e.key];
  if (dir && state.selectedSpanId && state.selectedPageIndex !== null) {
    e.preventDefault();
    nudgeSelected(dir[0], dir[1], e.shiftKey);
  }
});

$('#btn-delete').addEventListener('click', deleteSelected);

['font-family', 'font-color'].forEach((id) => {
  document.getElementById(id).addEventListener('change', async () => {
    if (!state.selectedSpanId || state.selectedPageIndex === null) return;
    const page = state.pages[state.selectedPageIndex];
    const span = page?.spans.find((s) => s.id === state.selectedSpanId);
    if (!span) return;
    await applyEdit({
      action: 'replace',
      page_index: state.selectedPageIndex,
      span_id: state.selectedSpanId,
      text: span.text,
      ...getStyle(),
    });
  });
});

const fontSizeInput = $('#font-size');
fontSizeInput.addEventListener('change', async () => {
  const style = getStyle();
  fontSizeInput.value = String(style.font_size);
  if (!state.selectedSpanId || state.selectedPageIndex === null) return;
  const page = state.pages[state.selectedPageIndex];
  const span = page?.spans.find((s) => s.id === state.selectedSpanId);
  if (!span) return;
  await applyEdit({
    action: 'replace',
    page_index: state.selectedPageIndex,
    span_id: state.selectedSpanId,
    text: span.text,
    ...style,
  });
});

$('#btn-download').addEventListener('click', async () => {
  if (!state.sessionId) return;
  if (!(await saveMetadata())) return;
  window.location.href = pdfApi.downloadUrl(state.sessionId);
  showToast('Download started');
});

// "Edit PDF" is this page; with a document open, following the link would only reload and close it.
$('#nav-edit').addEventListener('click', (e) => {
  if (state.sessionId) e.preventDefault();
});

setMode('home');
populateFontSelect($('#font-family'));
setupUploadDropzone();
if (hasComposeDraft()) $('#compose-cta').textContent = 'Continue your draft';

// Hand-off from the Compose canvas: /?session=<id> opens an already-created session.
const handoffSession = new URLSearchParams(window.location.search).get('session');
if (handoffSession) {
  window.history.replaceState(null, '', window.location.pathname);
  pdfApi
    .getSession(handoffSession)
    .then((data) => openSession(data))
    .catch((err) => showToast(err.message, true));
} else {
  offerResume();
}

initSheet('#btn-sheet', '#sidebar');
localizeShortcuts();
