import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { clonePdfBuffer, hexToRgb } from './pdfUtils';

const FONT_MAP = {
  Helvetica: StandardFonts.Helvetica,
  'Times-Roman': StandardFonts.TimesRoman,
  Courier: StandardFonts.Courier,
  Arial: StandardFonts.Helvetica,
  Georgia: StandardFonts.TimesRoman,
  Verdana: StandardFonts.Helvetica,
};

async function getFont(pdfDoc, fontFamily) {
  const standard = FONT_MAP[fontFamily] || StandardFonts.Helvetica;
  return pdfDoc.embedFont(standard);
}

export async function exportEditedPdf(originalBuffer, pagesData) {
  const pdfDoc = await PDFDocument.load(clonePdfBuffer(originalBuffer));
  const pages = pdfDoc.getPages();

  for (const pageData of pagesData) {
    const page = pages[pageData.pageIndex];
    if (!page) continue;

    const { height: pageHeight } = page.getSize();
    const scale = pageData.scale;

    for (const block of pageData.blocks) {
      if (block.deleted) {
        const pdfX = block.pdfX ?? block.x / scale;
        const pdfY = block.pdfY ?? (pageData.viewportHeight - block.y - block.height) / scale;
        const pdfW = block.width / scale;
        const pdfH = (block.height || block.fontSize * 1.2) / scale;

        page.drawRectangle({
          x: pdfX - 1,
          y: pdfY - 2,
          width: pdfW + 4,
          height: pdfH + 4,
          color: rgb(1, 1, 1),
          borderWidth: 0,
        });
        continue;
      }

      if (!block.original || block.modified) {
        if (block.original && block.modified) {
          const pdfX = block.pdfX ?? block.x / scale;
          const pdfY = block.pdfY ?? (pageData.viewportHeight - block.y - block.height) / scale;
          const pdfW = (block.originalWidth || block.width) / scale;
          const pdfH = (block.originalHeight || block.height) / scale;

          page.drawRectangle({
            x: pdfX - 1,
            y: pdfY - 2,
            width: pdfW + 4,
            height: pdfH + 4,
            color: rgb(1, 1, 1),
            borderWidth: 0,
          });
        }

        const font = await getFont(pdfDoc, block.fontFamily);
        const color = hexToRgb(block.color);
        const fontSize = (block.fontSize || 14) / scale;
        const pdfX = block.pdfX ?? block.x / scale;
        const pdfY =
          block.pdfY ??
          (pageData.viewportHeight - block.y - block.fontSize) / scale;

        page.drawText(block.text, {
          x: pdfX,
          y: pdfY,
          size: fontSize,
          font,
          color: rgb(color.r, color.g, color.b),
        });
      }
    }
  }

  return pdfDoc.save();
}

export function downloadPdf(bytes, filename = 'edited.pdf') {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
