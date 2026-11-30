// The laser slice's toolbar slot: a Laser button (on/off, same as K) and, beside it, a
// colour chip that opens the native colour dialog. The chip changes the colour only — it
// never toggles. Everything dispatches through callbacks; nothing here reaches into any
// other slice.
import { DEFAULT_COLOR } from './laser.js';

export function mountLaserToolbar(toolbar, { onToggle, onColor }) {
  const sep = document.createElement('div');
  sep.className = 'tool-sep';
  toolbar.appendChild(sep);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'laser-btn';
  btn.title = 'Laser pointer (K)';
  const dot = document.createElement('span');
  dot.className = 'laser-dot';
  btn.appendChild(dot);
  btn.appendChild(document.createTextNode('Laser'));
  btn.addEventListener('click', () => onToggle());
  toolbar.appendChild(btn);

  const chip = document.createElement('label');
  chip.className = 'laser-chip';
  chip.title = 'Laser colour';
  const inp = document.createElement('input');
  inp.type = 'color';
  inp.value = DEFAULT_COLOR;
  inp.addEventListener('input', () => onColor(inp.value));
  chip.appendChild(inp);
  toolbar.appendChild(chip);

  // Handles for the slice to mark the active state and repaint the colour.
  return {
    setActive(v) { btn.classList.toggle('active', v); },
    setColor(c) { dot.style.background = c; chip.style.background = c; },
  };
}
