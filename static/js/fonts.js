/** PDF Base 14 fonts supported by PyMuPDF insert_text */

export const FONT_GROUPS = [
  {
    label: 'Sans-serif',
    fonts: [
      { value: 'helv', label: 'Helvetica' },
      { value: 'heit', label: 'Helvetica Oblique' },
      { value: 'hebo', label: 'Helvetica Bold' },
      { value: 'hebi', label: 'Helvetica Bold Oblique' },
    ],
  },
  {
    label: 'Serif',
    fonts: [
      { value: 'tiro', label: 'Times Roman' },
      { value: 'tiit', label: 'Times Italic' },
      { value: 'tibo', label: 'Times Bold' },
      { value: 'tibi', label: 'Times Bold Italic' },
    ],
  },
  {
    label: 'Monospace',
    fonts: [
      { value: 'cour', label: 'Courier' },
      { value: 'coit', label: 'Courier Oblique' },
      { value: 'cobo', label: 'Courier Bold' },
      { value: 'cobi', label: 'Courier Bold Oblique' },
    ],
  },
  {
    label: 'Special',
    fonts: [
      { value: 'symb', label: 'Symbol' },
      { value: 'zadb', label: 'Zapf Dingbats' },
    ],
  },
];

export const FONT_OPTIONS = FONT_GROUPS.flatMap((g) => g.fonts);

export const DEFAULT_FONT = 'helv';

export function populateFontSelect(selectEl, selected = DEFAULT_FONT) {
  selectEl.innerHTML = '';
  FONT_GROUPS.forEach((group) => {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.label;
    group.fonts.forEach(({ value, label }) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      if (value === selected) option.selected = true;
      optgroup.appendChild(option);
    });
    selectEl.appendChild(optgroup);
  });
}

export function isValidFont(value) {
  return FONT_OPTIONS.some((f) => f.value === value);
}
