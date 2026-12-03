// The note's mini toolbar: font-size stepper, font face, colour, bold, italic. It floats above
// the note ONLY while that note is the single selected item (the board mounts it in #floating,
// the chrome band above strokes, and places it in screen coordinates so it stays upright), never
// in the shared toolbar — the user does not want note-only controls there.
//
// Built ONCE per mount and reused: the board rebuilds the overlay on every drag frame, and
// re-appending the same element is cheap and keeps a focused control's focus.
//
// Every control goes through api.set({ field: value }) — the board records ONE history entry
// per control use and tells the view to refresh. This module never touches the model itself.
// Pure at import: nothing here touches the DOM until mountNoteToolbar() is called.
import { NOTE_FONTS as FONTS, FONT_LABELS, SIZE_LADDER, stepSize } from './fonts.js';

const FONT_MIN = SIZE_LADDER[0];
const FONT_MAX = SIZE_LADDER[SIZE_LADDER.length - 1];

// api: { get(): item, set(patch), palette: string[] }
export function mountNoteToolbar(api) {
  const el = document.createElement('div');
  el.className = 'note-toolbar';
  el.setAttribute('role', 'toolbar');
  el.setAttribute('aria-label', 'Note formatting');

  // A press on the toolbar must never start a board drag. Keys are NOT swallowed: the app's
  // capture-phase listener already stands aside while an item is interacted, so a key pressed
  // inside a control belongs to the item — and Escape has to reach the item's wrapper so the
  // board can leave INTERACT. Swallowing it here left the note stuck after a toolbar click.
  el.addEventListener('pointerdown', (e) => e.stopPropagation());

  const btn = (label, cls, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.textContent = label;
    b.addEventListener('click', (e) => { e.preventDefault(); onClick(); });
    return b;
  };

  // ---------- size stepper ----------
  const group = document.createElement('span');
  group.className = 'note-tb-group';
  const minus = btn('−', 'note-tb-btn note-tb-step', 'Smaller text', () => api.set({ fontSize: stepSize(api.get().fontSize, -1) }));
  const size = document.createElement('input');
  size.type = 'number';
  size.className = 'note-tb-size';
  size.min = String(FONT_MIN);
  size.max = String(FONT_MAX);
  size.step = '1';
  size.title = 'Font size (px)';
  size.setAttribute('aria-label', 'Font size in pixels');
  size.addEventListener('change', () => {
    const v = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(Number(size.value) || 0)));
    api.set({ fontSize: v });
  });
  const plus = btn('+', 'note-tb-btn note-tb-step', 'Larger text', () => api.set({ fontSize: stepSize(api.get().fontSize, 1) }));
  group.append(minus, size, plus);
  el.appendChild(group);

  // ---------- font face ----------
  const face = document.createElement('select');
  face.className = 'note-tb-face';
  face.title = 'Font';
  face.setAttribute('aria-label', 'Font');
  for (const f of FONTS) {
    const o = document.createElement('option');
    o.value = f;
    o.textContent = FONT_LABELS[f];
    face.appendChild(o);
  }
  face.addEventListener('change', () => api.set({ font: face.value }));
  el.appendChild(face);

  // ---------- colour ----------
  const swatches = document.createElement('span');
  swatches.className = 'note-tb-swatches';
  swatches.setAttribute('role', 'group');
  swatches.setAttribute('aria-label', 'Text colour');
  // The palette is known only once the board places the toolbar, so the swatches are built on
  // the first sync() that has one (and never twice).
  let swatchesBuilt = false;
  function buildSwatches(palette) {
    if (swatchesBuilt || !palette?.length) return;
    swatchesBuilt = true;
    for (const c of palette) {
      const s = btn('', 'note-tb-swatch', c, () => api.set({ color: c }));
      s.dataset.color = c;
      s.style.background = c;
      swatches.insertBefore(s, custom);
    }
  }
  const custom = document.createElement('label');
  custom.className = 'note-tb-swatch note-tb-custom';
  custom.title = 'Custom colour';
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.className = 'note-tb-picker';
  picker.value = '#ff3b30';
  picker.title = 'Custom colour';
  picker.addEventListener('input', () => api.set({ color: picker.value }));
  custom.appendChild(picker);
  swatches.appendChild(custom);
  el.appendChild(swatches);

  // ---------- bold / italic ----------
  const bold = btn('B', 'note-tb-btn note-tb-bold', 'Bold', () => api.set({ bold: !api.get().bold }));
  const italic = btn('I', 'note-tb-btn note-tb-italic', 'Italic', () => api.set({ italic: !api.get().italic }));
  el.append(bold, italic);

  // Refresh the controls' displayed state from the item. Called whenever the toolbar is
  // (re)placed and after every change, so the stepper always shows the true size.
  function sync() {
    const it = api.get();
    buildSwatches(api.palette());
    if (document.activeElement !== size) size.value = String(Math.round(it.fontSize * 10) / 10);
    face.value = it.font;
    for (const s of swatches.querySelectorAll('.note-tb-swatch[data-color]')) s.classList.toggle('active', s.dataset.color.toLowerCase() === String(it.color).toLowerCase());
    bold.classList.toggle('active', !!it.bold);
    italic.classList.toggle('active', !!it.italic);
    bold.setAttribute('aria-pressed', String(!!it.bold));
    italic.setAttribute('aria-pressed', String(!!it.italic));
  }

  return { el, sync, destroy() { el.remove(); } };
}
