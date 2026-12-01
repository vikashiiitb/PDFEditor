/** HTTP client for the compose canvas (see backend/controllers/compose_api.py). */

const BASE = '/api/v1/compose';

async function parse(res) {
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Invalid server response (${res.status}). Restart the app and try again.`);
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function postJson(path, body) {
  return fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const composeApi = {
  async uploadAsset(file) {
    const form = new FormData();
    form.append('file', file, file.name || 'pasted.png');
    return parse(await fetch(`${BASE}/assets`, { method: 'POST', body: form }));
  },

  assetUrl(assetId) {
    return `${BASE}/assets/${assetId}`;
  },

  pagePreviewUrl(assetId, pageIndex, zoom) {
    return `${BASE}/assets/${assetId}/page/${pageIndex}.png?zoom=${zoom}`;
  },

  async capture(page, rect, want, zoom = 3) {
    return parse(await postJson('/capture', { page, rect, want, zoom }));
  },

  /** Returns the PDF as a Blob. */
  async exportPdf(document, filename) {
    const res = await postJson('/export', { document, filename });
    if (!res.ok) return parse(res);
    return res.blob();
  },

  async exportToEditor(document, filename) {
    return parse(await postJson('/export-to-editor', { document, filename }));
  },
};
