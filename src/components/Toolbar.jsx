const FONTS = [
  'Helvetica',
  'Times-Roman',
  'Courier',
  'Arial',
  'Georgia',
  'Verdana',
];

const FONT_SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 48, 72];

export default function Toolbar({
  pdfFile,
  onFileUpload,
  tool,
  onToolChange,
  textStyle,
  onStyleChange,
  onExport,
  isExporting,
  hasPdf,
  selectedId,
  onDelete,
}) {
  return (
    <div className="toolbar">
      <div className="toolbar-section">
        <label className="toolbar-btn secondary">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <path
              d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {pdfFile ? 'Change PDF' : 'Open PDF'}
          <input
            type="file"
            accept=".pdf,application/pdf"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onFileUpload(file);
            }}
          />
        </label>

        {hasPdf && (
          <>
            <div className="toolbar-divider" />

            <button
              className={`toolbar-btn ${tool === 'select' ? 'active' : ''}`}
              onClick={() => onToolChange('select')}
              title="Select & Edit Text"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                <path
                  d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Select
            </button>

            <button
              className={`toolbar-btn ${tool === 'add' ? 'active' : ''}`}
              onClick={() => onToolChange('add')}
              title="Add New Text"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                <path
                  d="M12 5v14M5 12h14"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              Add Text
            </button>
          </>
        )}
      </div>

      {hasPdf && (
        <div className="toolbar-section style-controls">
          <label className="control-group">
            <span>Font</span>
            <select
              value={textStyle.fontFamily}
              onChange={(e) => onStyleChange({ fontFamily: e.target.value })}
            >
              {FONTS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>

          <label className="control-group">
            <span>Size</span>
            <div className="size-input-wrap">
              <input
                type="number"
                list="font-size-presets"
                min="1"
                max="200"
                step="0.5"
                value={textStyle.fontSize}
                onChange={(e) => {
                  const raw = parseFloat(e.target.value);
                  const fontSize = Number.isFinite(raw)
                    ? Math.min(200, Math.max(1, raw))
                    : 14;
                  onStyleChange({ fontSize });
                }}
                aria-label="Font size in points"
              />
              <span className="size-unit">pt</span>
            </div>
            <datalist id="font-size-presets">
              {FONT_SIZES.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>

          <label className="control-group color-control">
            <span>Color</span>
            <input
              type="color"
              value={textStyle.color}
              onChange={(e) => onStyleChange({ color: e.target.value })}
            />
          </label>

          {selectedId && (
            <>
              <div className="toolbar-divider" />
              <button
                className="toolbar-btn danger"
                onClick={onDelete}
                title="Delete selected text"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6h14z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                Delete
              </button>
            </>
          )}
        </div>
      )}

      {hasPdf && (
        <div className="toolbar-section">
          <button
            className="toolbar-btn primary"
            onClick={onExport}
            disabled={isExporting}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path
                d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {isExporting ? 'Exporting…' : 'Download PDF'}
          </button>
        </div>
      )}
    </div>
  );
}
