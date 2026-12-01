import { useState, useCallback } from 'react';
import Toolbar from './components/Toolbar';
import PDFViewer from './components/PDFViewer';
import { exportEditedPdf, downloadPdf } from './utils/pdfExporter';
import './App.css';

const DEFAULT_STYLE = {
  fontFamily: 'Helvetica',
  fontSize: 16,
  color: '#000000',
};

export default function App() {
  const [pdfFile, setPdfFile] = useState(null);
  const [pdfBuffer, setPdfBuffer] = useState(null);
  const [pagesData, setPagesData] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [tool, setTool] = useState('select');
  const [textStyle, setTextStyle] = useState(DEFAULT_STYLE);
  const [isExporting, setIsExporting] = useState(false);
  const [pendingEditId, setPendingEditId] = useState(null);

  const handleFileUpload = useCallback(async (file) => {
    const buffer = (await file.arrayBuffer()).slice(0);
    setPdfFile(file);
    setPdfBuffer(buffer);
    setPagesData([]);
    setSelectedId(null);
    setTool('select');
  }, []);

  const handlePagesReady = useCallback((data) => {
    setPagesData(data);
  }, []);

  const updateBlock = useCallback((pageIndex, blockId, updates) => {
    setPagesData((prev) =>
      prev.map((page) => {
        if (page.pageIndex !== pageIndex) return page;
        return {
          ...page,
          blocks: page.blocks.map((block) => {
            if (block.id !== blockId) return block;
            const updated = { ...block, ...updates };
            if (block.original && !block.modified) {
              updated.modified = true;
              updated.originalWidth = block.width;
              updated.originalHeight = block.height;
            }
            return updated;
          }),
        };
      })
    );
  }, []);

  const deleteBlock = useCallback((pageIndex, blockId) => {
    setPagesData((prev) =>
      prev.map((page) => {
        if (page.pageIndex !== pageIndex) return page;
        return {
          ...page,
          blocks: page.blocks.map((block) =>
            block.id === blockId ? { ...block, deleted: true, text: '' } : block
          ),
        };
      })
    );
    setSelectedId(null);
  }, []);

  const addTextBlock = useCallback(
    (pageIndex, x, y) => {
      const id = `new-${Date.now()}`;
      const newBlock = {
        id,
        text: 'New text',
        x,
        y,
        width: 140,
        height: textStyle.fontSize * 1.4,
        fontSize: textStyle.fontSize,
        fontFamily: textStyle.fontFamily,
        color: textStyle.color,
        pageIndex,
        original: false,
        deleted: false,
        modified: true,
      };

      setPagesData((prev) => {
        const existing = prev.find((p) => p.pageIndex === pageIndex);
        if (existing) {
          return prev.map((page) =>
            page.pageIndex === pageIndex
              ? { ...page, blocks: [...page.blocks, newBlock] }
              : page
          );
        }
        return [
          ...prev,
          {
            pageIndex,
            scale: 1.5,
            viewportHeight: 0,
            viewportWidth: 0,
            blocks: [newBlock],
          },
        ];
      });
      setSelectedId(id);
      setPendingEditId(id);
      setTool('select');
    },
    [textStyle]
  );

  const handleSelect = useCallback(
    (blockId, block) => {
      setSelectedId(blockId);
      setPendingEditId(null);
      if (block) {
        setTextStyle({
          fontFamily: block.fontFamily || 'Helvetica',
          fontSize: block.fontSize || 16,
          color: block.color || '#000000',
        });
      }
    },
    []
  );

  const applyStyleToSelected = useCallback(
    (styleUpdates) => {
      setTextStyle((prev) => ({ ...prev, ...styleUpdates }));
      if (!selectedId) return;

      setPagesData((prev) =>
        prev.map((page) => ({
          ...page,
          blocks: page.blocks.map((block) => {
            if (block.id !== selectedId) return block;
            const updated = { ...block, ...styleUpdates };
            if (block.original && !block.modified) {
              updated.modified = true;
              updated.originalWidth = block.width;
              updated.originalHeight = block.height;
            }
            return updated;
          }),
        }))
      );
    },
    [selectedId]
  );

  const handleExport = async () => {
    if (!pdfBuffer) return;
    setIsExporting(true);
    try {
      const bytes = await exportEditedPdf(pdfBuffer, pagesData);
      const name = pdfFile?.name?.replace(/\.pdf$/i, '') || 'document';
      downloadPdf(bytes, `${name}-edited.pdf`);
    } catch (err) {
      console.error('Export failed:', err);
      alert('Failed to export PDF. Please try again.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="app">
      <header className="app-header">
        <div className="logo">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
            <path
              d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6z"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M14 2v6h6M16 13H8M16 17H8M10 9H8"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <h1>PDF Text Editor</h1>
        </div>
        <p className="tagline">Select, edit, and add text with custom styling</p>
      </header>

      <Toolbar
        pdfFile={pdfFile}
        onFileUpload={handleFileUpload}
        tool={tool}
        onToolChange={setTool}
        textStyle={textStyle}
        onStyleChange={applyStyleToSelected}
        onExport={handleExport}
        isExporting={isExporting}
        hasPdf={!!pdfBuffer}
        selectedId={selectedId}
        onDelete={() => {
          if (!selectedId) return;
          for (const page of pagesData) {
            const block = page.blocks.find((b) => b.id === selectedId);
            if (block) {
              deleteBlock(page.pageIndex, selectedId);
              break;
            }
          }
        }}
      />

      <main className="app-main">
        {!pdfBuffer ? (
          <div className="upload-zone">
            <div className="upload-card">
              <svg width="64" height="64" viewBox="0 0 24 24" fill="none">
                <path
                  d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <h2>Upload a PDF to get started</h2>
              <p>Click text to edit it, or add new text anywhere on the page</p>
              <label className="upload-btn">
                Choose PDF File
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleFileUpload(file);
                  }}
                />
              </label>
            </div>
          </div>
        ) : (
          <PDFViewer
            pdfBuffer={pdfBuffer}
            pagesData={pagesData}
            selectedId={selectedId}
            tool={tool}
            textStyle={textStyle}
            onPagesReady={handlePagesReady}
            onSelect={handleSelect}
            onUpdateBlock={updateBlock}
            onAddText={addTextBlock}
            onDeselect={() => setSelectedId(null)}
            pendingEditId={pendingEditId}
          />
        )}
      </main>
    </div>
  );
}
