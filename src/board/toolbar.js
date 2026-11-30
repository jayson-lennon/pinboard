// The board slice's toolbar slot: creation actions (one button: add a note). It is an ACTION,
// not a tool — so the button carries `data-action`, never `data-tool` (the draw slice marks a
// tool button active by data-tool). `.tool-btn` is the shell's class: used here, never styled
// by the board's stylesheet (a slice styles only what it owns).
export function mountBoardToolbar(toolbar, { onNote }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tool-btn';
  b.dataset.action = 'note';
  b.textContent = 'Note';
  b.title = 'Note (T)';
  b.addEventListener('click', () => onNote());
  toolbar.appendChild(b);
  return { note: b };
}
