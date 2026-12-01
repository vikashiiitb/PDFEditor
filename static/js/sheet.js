/**
 * Toggleable panel: a side panel on wide screens, a bottom sheet on phones.
 * Elements inside the panel with [data-close-sheet] close it. Returns a setter.
 */
export function initSheet(buttonSelector, sidebarSelector) {
  const button = document.querySelector(buttonSelector);
  const sidebar = document.querySelector(sidebarSelector);
  if (!button || !sidebar) return () => {};

  const set = (open) => {
    sidebar.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('on', open);
  };
  button.addEventListener('click', () => set(!sidebar.classList.contains('is-open')));
  sidebar.querySelectorAll('[data-close-sheet]').forEach((b) => b.addEventListener('click', () => set(false)));
  return set;
}

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Shortcut labels are written with Mac symbols; show Ctrl-style labels elsewhere. */
export function keys(text) {
  if (IS_MAC) return text;
  return text.replace(/⌘⇧/g, 'Ctrl+Shift+').replace(/⌘/g, 'Ctrl+');
}

/** Rewrites shortcut labels already present in the page (tooltips and tip text). */
export function localizeShortcuts() {
  if (IS_MAC) return;
  document.querySelectorAll('[title*="⌘"]').forEach((n) => n.setAttribute('title', keys(n.getAttribute('title'))));
  document.querySelectorAll('.panel-note').forEach((n) => {
    if (n.innerHTML.includes('⌘')) n.innerHTML = keys(n.innerHTML); // static, trusted markup
  });
}
