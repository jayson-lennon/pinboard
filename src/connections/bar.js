// The connection's floating bar: the arrowhead dropdown, a colour control, and a thickness
// control. It is mounted in #floating (the chrome layer, above strokes) and placed above the
// line's midpoint in screen coordinates. The bar takes pointer events only on its own
// controls: the wrapper is pointer-events: none, each control pointer-events: auto.
//
// The bar is built ONCE and re-used by re-appending the same node, exactly like an item's
// mini toolbar, so a focused control keeps focus across a re-render. Its values are written
// from the model on every update (show), never from local state.
import { CONNECTION_ARROWS, DEFAULT_CONNECTION_WIDTH, CONNECTION_WIDTH_MAX } from '../core/state.js';

export const BAR_CLASS = 'connection-bar';

export function mountBar({ onArrow, onColor, onWidth }) {
  const bar = document.createElement('div');
  bar.className = BAR_CLASS;

  const arrow = document.createElement('select');
  arrow.className = 'connection-arrow-select';
  arrow.title = 'Arrowhead';
  arrow.setAttribute('aria-label', 'Arrowhead');
  for (const [value, label] of [['none', '—'], ['from', '<'], ['to', '>'], ['both', '<->']]) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    arrow.appendChild(opt);
  }
  arrow.addEventListener('change', () => onArrow(arrow.value));
  for (const t of ['pointerdown', 'dblclick']) arrow.addEventListener(t, (e) => e.stopPropagation());
  bar.appendChild(arrow);

  const colour = document.createElement('input');
  colour.type = 'color';
  colour.className = 'connection-color';
  colour.title = 'Connection colour';
  colour.setAttribute('aria-label', 'Connection colour');
  colour.addEventListener('input', () => onColor(colour.value));
  for (const t of ['pointerdown', 'dblclick']) colour.addEventListener(t, (e) => e.stopPropagation());
  bar.appendChild(colour);

  // A default (accent) toggle beside the colour input: a connection with no stored colour
  // follows the theme, so this is how a user leaves that state after picking a colour.
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'connection-color-reset';
  reset.textContent = '⤺';
  reset.title = 'Use the theme accent';
  reset.setAttribute('aria-label', 'Use the theme accent');
  reset.addEventListener('click', (e) => { e.stopPropagation(); onColor(null); });
  for (const t of ['pointerdown', 'dblclick']) reset.addEventListener(t, (e) => e.stopPropagation());
  bar.appendChild(reset);

  const width = document.createElement('input');
  width.type = 'range';
  width.className = 'connection-width';
  width.min = '1';
  width.max = String(CONNECTION_WIDTH_MAX);
  width.step = '1';
  width.title = 'Thickness';
  width.setAttribute('aria-label', 'Thickness');
  width.addEventListener('input', () => onWidth(Number(width.value)));
  for (const t of ['pointerdown', 'dblclick']) width.addEventListener(t, (e) => e.stopPropagation());
  bar.appendChild(width);

  return {
    el: bar,
    // Show `connection` (or null to hide) and write every control from the model.
    show(connection) {
      if (!connection) { bar.hidden = true; return; }
      bar.hidden = false;
      const a = CONNECTION_ARROWS.includes(connection.arrow) ? connection.arrow : 'none';
      if (arrow.value !== a) arrow.value = a;
      const c = connection.color || accentColor();
      if (colour.value.toLowerCase() !== c.toLowerCase()) colour.value = c;
      colour.classList.toggle('default', !connection.color);
      width.value = String(connection.width ?? DEFAULT_CONNECTION_WIDTH);
    },
  };
}

// The theme accent as a hex string, for the colour input (which cannot take a CSS var). Read
// from the stylesheet's own resolved variables, so it follows the theme.
function accentColor() {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#4f8cff';
}

// Place the bar above a SCREEN point, clamped inside the viewport and below the app's
// toolbar when there is no room above. The element is measured so its own width/height
// decide the flip. Upright whatever the board's rotation: screen space only.
export function placeBar(el, point) {
  const gap = 8;
  const w = el.offsetWidth || 180;
  const h = el.offsetHeight || 30;
  const left = Math.max(8, Math.min(point.x - w / 2, window.innerWidth - w - 8));
  const chromeBottom = document.getElementById('toolbar')?.getBoundingClientRect().bottom ?? 0;
  let top = point.y - h - gap;
  let below = false;
  if (top < chromeBottom + 4) { top = point.y + gap; below = true; }
  el.style.left = `${left}px`;
  el.style.top = `${Math.max(0, top)}px`;
  el.classList.toggle('below', below);
}
