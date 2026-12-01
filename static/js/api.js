/** HTTP client for the text editor API. */

const API_BASE = '/api/v1';

async function parseJson(res) {
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    if (text.trimStart().startsWith('<!')) {
      throw new Error(
        `Server error (${res.status}). Refresh the page and try again.`
      );
    }
    throw new Error(`Invalid server response (${res.status})`);
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const pdfApi = {
  async upload(file) {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${API_BASE}/upload`, { method: 'POST', body: form });
    return parseJson(res);
  },

  async getSession(sessionId) {
    const res = await fetch(`${API_BASE}/session/${sessionId}`);
    return parseJson(res);
  },

  async getPage(sessionId, pageIndex) {
    const res = await fetch(`${API_BASE}/session/${sessionId}/page/${pageIndex}`);
    return parseJson(res);
  },

  async edit(sessionId, payload) {
    const res = await fetch(`${API_BASE}/session/${sessionId}/edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson(res);
  },

  downloadUrl(sessionId) {
    return `${API_BASE}/session/${sessionId}/download`;
  },

  async undo(sessionId) {
    const res = await fetch(`${API_BASE}/session/${sessionId}/undo`, { method: 'POST' });
    return parseJson(res);
  },

  async redo(sessionId) {
    const res = await fetch(`${API_BASE}/session/${sessionId}/redo`, { method: 'POST' });
    return parseJson(res);
  },

  async getMetadata(sessionId) {
    const res = await fetch(`${API_BASE}/session/${sessionId}/metadata`);
    return parseJson(res);
  },

  async updateMetadata(sessionId, metadata) {
    const res = await fetch(`${API_BASE}/session/${sessionId}/metadata`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metadata),
    });
    return parseJson(res);
  },
};
