// The board slice's toolbar slot: creation actions (a note, a card). Each is an ACTION, not a
// tool — so a button carries `data-action`, never `data-tool` (the draw slice marks a tool
// button active by data-tool). `.tool-btn` is the shell's class: used here, never styled by
// the board's stylesheet (a slice styles only what it owns).
export function mountBoardToolbar(toolbar, { onNote, onCard }) {
  const note = document.createElement('button');
  note.type = 'button';
  note.className = 'tool-btn';
  note.dataset.action = 'note';
  note.textContent = 'Note';
  note.title = 'Note (T)';
  note.addEventListener('click', () => onNote());
  toolbar.appendChild(note);
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'tool-btn';
  card.dataset.action = 'card';
  card.textContent = 'Card';
  card.title = 'Card (text and image rows)';
  card.addEventListener('click', () => onCard());
  toolbar.appendChild(card);
  return { note, card };
}
