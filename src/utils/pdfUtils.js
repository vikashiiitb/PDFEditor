import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

/** Clone buffer so PDF.js worker transfer does not detach the stored copy */
export function clonePdfBuffer(arrayBuffer) {
  return arrayBuffer.slice(0);
}

export async function loadPdfDocument(arrayBuffer) {
  const data = new Uint8Array(clonePdfBuffer(arrayBuffer));
  const loadingTask = pdfjsLib.getDocument({ data });
  return loadingTask.promise;
}

export async function renderPageToCanvas(page, canvas, scale = 1.5) {
  const viewport = page.getViewport({ scale });
  const context = canvas.getContext('2d');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  await page.render({
    canvasContext: context,
    viewport,
  }).promise;

  return viewport;
}

/** Extract editable text blocks from a PDF page */
export async function extractTextBlocks(page, viewport) {
  const textContent = await page.getTextContent();
  const items = textContent.items.filter((item) => 'str' in item && item.str.length > 0);

  const blocks = [];
  let current = null;
  let blockCounter = 0;

  for (const item of items) {
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontSize = Math.max(Math.hypot(tx[2], tx[3]), 8);
    const x = tx[4];
    const y = tx[5] - fontSize;
    const width = Math.max((item.width || 0) * viewport.scale, item.str.length * fontSize * 0.55);
    const height = fontSize * 1.35;

    const block = {
      id: `orig-${blockCounter++}`,
      text: item.str,
      x,
      y,
      width,
      height,
      fontSize,
      fontFamily: 'Helvetica',
      color: '#000000',
      pageIndex: page.pageNumber - 1,
      original: true,
      deleted: false,
      pdfX: item.transform[4],
      pdfY: item.transform[5],
      pdfFontSize: Math.abs(item.transform[3]) || fontSize / viewport.scale,
    };

    if (
      current &&
      Math.abs(current.y - block.y) < fontSize * 0.6 &&
      block.x - (current.x + current.width) < fontSize * 1.5
    ) {
      current.text += item.str;
      current.width = block.x + block.width - current.x;
      current.height = Math.max(current.height, height);
    } else {
      current = { ...block };
      blocks.push(current);
    }
  }

  return blocks;
}

export function viewportToPdfCoords(x, y, viewportHeight, scale) {
  return {
    pdfX: x / scale,
    pdfY: (viewportHeight - y) / scale,
  };
}

export function hexToRgb(hex) {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(result[1], 16) / 255,
    g: parseInt(result[2], 16) / 255,
    b: parseInt(result[3], 16) / 255,
  };
}
