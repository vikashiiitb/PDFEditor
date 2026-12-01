/** Mobile bottom sheet: the sidebar collapses to a compact bar and expands on demand. */

export function initSheet(buttonSelector, sidebarSelector) {
  const button = document.querySelector(buttonSelector);
  const sidebar = document.querySelector(sidebarSelector);
  if (!button || !sidebar) return;

  const set = (open) => {
    sidebar.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Close' : 'Options';
  };
  button.addEventListener('click', () => set(!sidebar.classList.contains('is-open')));
  window.matchMedia('(min-width: 769px)').addEventListener('change', () => set(false));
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
