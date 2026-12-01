import { useRef, useEffect, useState } from 'react';

export default function TextBlock({
  block,
  isSelected,
  onSelect,
  onUpdate,
  tool,
  autoEdit,
}) {
  const inputRef = useRef(null);
  const [isEditing, setIsEditing] = useState(Boolean(autoEdit));

  useEffect(() => {
    if (autoEdit) setIsEditing(true);
  }, [autoEdit]);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const startEditing = (e) => {
    if (e) e.stopPropagation();
    if (tool !== 'select') return;
    onSelect();
    setIsEditing(true);
  };

  const handleClick = (e) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    onSelect();
  };

  const handleDoubleClick = (e) => {
    e.stopPropagation();
    startEditing(e);
  };

  const handleBlur = () => {
    setIsEditing(false);
  };

  const handleKeyDown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      setIsEditing(false);
    }
    if (e.key === 'Escape') {
      setIsEditing(false);
    }
  };

  const fontSize = Math.max(block.fontSize || 12, 8);

  const style = {
    left: block.x,
    top: block.y,
    minWidth: Math.max(block.width || 40, 20),
    minHeight: Math.max(block.height || fontSize * 1.2, fontSize * 1.2),
    fontSize,
    fontFamily: 'Helvetica, Arial, sans-serif',
    color: block.color,
    lineHeight: 1.2,
  };

  if (isEditing) {
    return (
      <textarea
        ref={inputRef}
        className="text-block editing"
        style={style}
        value={block.text}
        onChange={(e) => onUpdate({ text: e.target.value })}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      />
    );
  }

  return (
    <div
      className={`text-block ${isSelected ? 'selected' : ''} ${!block.original ? 'new-text' : ''}`}
      style={style}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      title="Click to select · double-click to edit"
    >
      {block.text || '\u00A0'}
    </div>
  );
}
