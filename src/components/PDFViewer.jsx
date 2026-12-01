import { useRef, useEffect, useState, useCallback } from 'react';
import TextBlock from './TextBlock';
import {
  loadPdfDocument,
  renderPageToCanvas,
  extractTextBlocks,
} from '../utils/pdfUtils';

const SCALE = 1.5;

function PDFPage({
  page,
  pageIndex,
  pageData,
  selectedId,
  tool,
  onSelect,
  onUpdateBlock,
  onAddText,
  onDeselect,
  pendingEditId,
}) {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function render() {
      const canvas = canvasRef.current;
      if (!canvas) return;

      await renderPageToCanvas(page, canvas, SCALE);
      if (!cancelled) setReady(true);
    }

    render();
    return () => {
      cancelled = true;
    };
  }, [page]);

  const getCoords = useCallback((e) => {
    const rect = containerRef.current.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }, []);

  const handleAddClick = useCallback(
    (e) => {
      e.stopPropagation();
      const { x, y } = getCoords(e);
      onAddText(pageIndex, x, y);
    },
    [getCoords, onAddText, pageIndex]
  );

  const handleSelectClick = useCallback(
    (e) => {
      if (tool !== 'select') return;
      if (e.target === e.currentTarget) {
        onDeselect();
      }
    },
    [tool, onDeselect]
  );

  const blocks = (pageData?.blocks || []).filter((b) => !b.deleted);
  const isAddMode = tool === 'add';

  return (
    <div className="pdf-page-wrapper">
      <div className="page-label">Page {pageIndex + 1}</div>
      <div
        ref={containerRef}
        className={`pdf-page ${isAddMode ? 'add-mode' : 'select-mode'}`}
      >
        <canvas ref={canvasRef} className="pdf-canvas" />

        {ready && (
          <div
            className={`text-layer ${isAddMode ? 'pass-through' : ''}`}
            onClick={handleSelectClick}
          >
            {blocks.map((block) => (
              <TextBlock
                key={block.id}
                block={block}
                isSelected={selectedId === block.id}
                onSelect={() => onSelect(block.id, block)}
                onUpdate={(updates) => onUpdateBlock(pageIndex, block.id, updates)}
                tool={tool}
                autoEdit={pendingEditId === block.id}
              />
            ))}
          </div>
        )}

        {ready && isAddMode && (
          <div
            className="interaction-layer"
            onClick={handleAddClick}
            onMouseDown={(e) => e.preventDefault()}
          />
        )}

        {isAddMode && ready && (
          <div className="add-hint">Click anywhere on the page to add text</div>
        )}
      </div>
    </div>
  );
}

export default function PDFViewer({
  pdfBuffer,
  pagesData,
  selectedId,
  tool,
  onPagesReady,
  onSelect,
  onUpdateBlock,
  onAddText,
  onDeselect,
  pendingEditId,
}) {
  const [pages, setPages] = useState([]);
  const [loadedPagesData, setLoadedPagesData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const displayPagesData = pagesData.length > 0 ? pagesData : loadedPagesData;

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      setPages([]);

      try {
        const doc = await loadPdfDocument(pdfBuffer);
        if (cancelled) return;

        const pageList = [];
        for (let i = 1; i <= doc.numPages; i++) {
          pageList.push(await doc.getPage(i));
        }

        const data = [];
        for (let i = 0; i < pageList.length; i++) {
          const page = pageList[i];
          const vp = page.getViewport({ scale: SCALE });
          const blocks = await extractTextBlocks(page, vp);
          data.push({
            pageIndex: i,
            scale: SCALE,
            viewportHeight: vp.height,
            viewportWidth: vp.width,
            blocks,
          });
        }

        if (cancelled) return;

        setPages(pageList);
        setLoadedPagesData(data);
        onPagesReady(data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Failed to load PDF');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [pdfBuffer, onPagesReady]);

  if (loading) {
    return (
      <div className="loading-state">
        <div className="spinner" />
        <p>Loading PDF…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="error-state">
        <p>Failed to load PDF: {error}</p>
      </div>
    );
  }

  const totalBlocks = displayPagesData.reduce(
    (sum, p) => sum + p.blocks.filter((b) => !b.deleted).length,
    0
  );

  return (
    <div className="pdf-viewer">
      {totalBlocks === 0 && tool === 'select' && (
        <div className="info-banner">
          No selectable text found in this PDF. Switch to <strong>Add Text</strong> and click on
          the page to place text.
        </div>
      )}

      {pages.map((page, index) => (
        <PDFPage
          key={index}
          page={page}
          pageIndex={index}
          pageData={displayPagesData.find((p) => p.pageIndex === index)}
          selectedId={selectedId}
          tool={tool}
          onSelect={onSelect}
          onUpdateBlock={onUpdateBlock}
          onAddText={onAddText}
          onDeselect={onDeselect}
          pendingEditId={pendingEditId}
        />
      ))}
    </div>
  );
}
