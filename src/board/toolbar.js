// The board slice's toolbar slot: creation actions (a label, a card). Each is an ACTION, not a
// tool — so a button carries `data-action`, never `data-tool` (the draw slice marks a tool
// button active by data-tool). `.tool-btn` is the shell's class: used here, never styled by
// the board's stylesheet (a slice styles only what it owns).
export function mountBoardToolbar(toolbar, { onLabel, onCard }) {
  const labelBtn = document.createElement('button');
  labelBtn.type = 'button';
  labelBtn.className = 'tool-btn';
  labelBtn.dataset.action = 'label';
  labelBtn.textContent = 'Label';
  labelBtn.title = 'Label (T)';
  labelBtn.addEventListener('click', () => onLabel());
  toolbar.appendChild(labelBtn);
  const cardBtn = document.createElement('button');
  cardBtn.type = 'button';
  cardBtn.className = 'tool-btn';
  cardBtn.dataset.action = 'card';
  cardBtn.textContent = 'Card';
  cardBtn.title = 'Card (text and image rows)';
  cardBtn.addEventListener('click', () => onCard());
  toolbar.appendChild(cardBtn);
  return { label: labelBtn, card: cardBtn };
}
