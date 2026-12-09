// The draw slice's toolbar: the tool buttons (from the TOOLS table), the colour swatches,
// and the stroke widths. Everything dispatches through callbacks to the DrawLayer; nothing
// here reaches into any other slice.
import { CONFIG } from '../core/keys.js';

const WIDTHS = [2, 4, 8, 14];

function sep() {
  const d = document.createElement('div');
  d.className = 'tool-sep';
  return d;
}

// Builds the controls into `toolbar` and returns handles to mark the active swatch/width.
export function mountToolbar(toolbar, tools, { onTool, onColor, onWidth }) {
  const frag = document.createDocumentFragment();
  // A tool with `toolbar: false` has its button elsewhere (the connect tool's is the
  // connections slice's), so only its key binding is generated from TOOLS.
  for (const t of tools.filter((x) => x.toolbar !== false)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool-btn';
    b.dataset.tool = t.name;
    b.title = `${t.label} (${t.key.toUpperCase()})`;
    b.textContent = t.label;
    b.addEventListener('click', () => onTool(t.name));
    frag.appendChild(b);
  }
  frag.appendChild(sep());

  const swatches = document.createElement('div');
  swatches.className = 'swatches';
  for (const c of CONFIG.palette) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (c === CONFIG.defaultColor ? ' active' : '');
    b.style.background = c;
    b.title = c;
    b.dataset.color = c;
    b.addEventListener('click', () => onColor(c));
    swatches.appendChild(b);
  }
  const custom = document.createElement('label');
  custom.className = 'swatch swatch-custom';
  custom.title = 'Custom color';
  const inp = document.createElement('input');
  inp.type = 'color';
  inp.value = CONFIG.defaultColor;
  inp.addEventListener('input', () => onColor(inp.value));
  custom.appendChild(inp);
  swatches.appendChild(custom);
  frag.appendChild(swatches);
  frag.appendChild(sep());

  for (const w of WIDTHS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'width-btn' + (w === CONFIG.defaultWidth ? ' active' : '');
    b.dataset.width = String(w);
    b.title = `Stroke width ${w}`;
    const bar = document.createElement('i');
    bar.style.width = '18px';
    bar.style.height = `${Math.min(10, w)}px`;
    b.appendChild(bar);
    b.addEventListener('click', () => onWidth(w));
    frag.appendChild(b);
  }
  toolbar.appendChild(frag);
}

