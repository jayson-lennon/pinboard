// Card item: a blank card the user builds up out of rows — text rows and image rows — in the
// order they were added. The one item type that holds several pieces of content: a quote with
// its picture, a dated event with a line or two, a stat with a caption. Its height follows its
// rows at whatever width the user gave it; a corner or edge drag changes the width and the
// rows re-flow.
//
// A text row carries the label's own formatting fields (text, optional colour, size, face,
// bold, italic) and is edited where it sits while the card is interacted. The text-format
// toolbar (items/text-format.js) formats the row being edited, and every row keeps its own
// fields, so bolding one row never touches another. An image row is a `pins/` path, copied in
// like every other picked file.
//
// There is no date field. A card's date is a text row the user types.
//
// The contract half is pure and safe to import in Node (core/state.js imports every type).
// `mount` is the only DOM-touching export.
import { uid } from '../../core/ids.js';
import { CARD_PLACEHOLDER, DEFAULT_FONT_SIZE, FAMILIES, LABEL_FONTS } from '../text-fonts.js';
import { mountTextToolbar } from '../text-format.js';
import { isSubmitKey, pinsUrl } from '../common.js';

export const type = 'card';

// A card claims no file: it is created on the board, never imported.
export const extensions = [];
export const keys = [];

export const mime = () => false;

export const initialSize = () => ({ w: 340, h: 120 });

const FONT_MIN = 4;
const MAX_FONT = 400;

const num = (v, fallback) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const isColor = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

// ---------- rows ----------
// A text row is the label's record under a row id: the same six fields, with `color` optional —
// absent means "inherit the board's ink", which is what makes a card follow the theme. An
// image row is an id and a `pins/` path.

export function textRow(over = {}) {
  return {
    id: typeof over.id === 'string' && over.id ? over.id : uid('cr'),
    kind: 'text',
    text: typeof over.text === 'string' ? over.text : '',
    ...(isColor(over.color) ? { color: over.color.toLowerCase() } : {}),
    fontSize: Math.min(MAX_FONT, Math.max(FONT_MIN, num(over.fontSize, DEFAULT_FONT_SIZE))),
    font: LABEL_FONTS.includes(over.font) ? over.font : 'sans',
    bold: over.bold === true,
    italic: over.italic === true,
  };
}

export function imageRow(src) {
  return { id: uid('cr'), kind: 'image', src: typeof src === 'string' ? src : '' };
}

// One row from anything on disk, or null when it is not a row at all. Junk repairs to the
// default rather than throwing, so one bad row never blocks the card.
export function normalizeRow(r) {
  if (!r || typeof r !== 'object') return null;
  const id = typeof r.id === 'string' && r.id ? r.id : uid('cr');
  if (r.kind === 'image') {
    return { id, kind: 'image', src: typeof r.src === 'string' ? r.src : '' };
  }
  if (r.kind === 'text') {
    return textRow({ ...r, id });
  }
  return null;
}

export function normalize(n) {
  const rows = Array.isArray(n?.rows) ? n.rows.map(normalizeRow).filter(Boolean) : [];
  return { rows };
}

function serializeRow(r) {
  if (r.kind === 'image') return { id: r.id, kind: 'image', src: r.src };
  return {
    id: r.id,
    kind: 'text',
    text: r.text ?? '',
    ...(r.color ? { color: r.color } : {}),
    fontSize: r.fontSize ?? DEFAULT_FONT_SIZE,
    font: r.font ?? 'sans',
    bold: r.bold === true,
    italic: r.italic === true,
  };
}

export function serialize(it) {
  return { rows: (it.rows ?? []).map(serializeRow) };
}

// A new card is created with one empty text row, so the user is typing straight away (the
// board opens it for editing on creation).
export const defaults = () => ({ rows: [textRow()] });

// A card duplicate gets fresh row ids, so the copy's rows never collide with the original's in
// the DOM or in a history entry. The rows' contents are untouched.
export function copy(item) {
  return { ...item, rows: (item.rows ?? []).map((r) => ({ ...r, id: uid('cr') })) };
}

// The two things a card's control bar offers: append a row of each kind. The board calls the
// named method on the item's view when no host cell claims the verb.
export const controls = Object.freeze([
  { kind: 'action', id: 'add-text', verb: 'addTextRow', glyph: 'T', label: 'Add a text row', title: 'Add text' },
  { kind: 'action', id: 'add-image', verb: 'addImageRow', glyph: '\u25A3', label: 'Add an image row', title: 'Add image' },
]);

// A stored face as a CSS family, falling back to sans. Shared with the label's rule by taking
// the same table.
export function fontFamily(face) { return FAMILIES[LABEL_FONTS.includes(face) ? face : 'sans']; }

export function mount(item, ctx = {}) {
  const store = ctx.board?.store;
  // The view's own root class is `card-body`, NOT `item-card`: the board names every wrapper
  // `item-<type>`, so `item-card` is already the card's WRAPPER. Same class on both would make
  // one selector mean two elements.
  const el = document.createElement('div');
  el.className = 'card-body';
  const stack = document.createElement('div');
  stack.className = 'card-stack';
  el.appendChild(stack);

  // The image row's file picker: one per view, reused. Its `change` is what appends the row;
  // a cancelled pick fires nothing.
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/*';
  picker.className = 'card-file-input';
  picker.setAttribute('aria-hidden', 'true');
  el.appendChild(picker);

  // The view's working array of rows. Every write mirrors it onto the item (`item.rows =
  // rowData`), so the model, the history entries and the save all see the same array — but the
  // view keeps its own reference because the board can hand the item a different one (undo,
  // redo, a duplicate) and a render must never depend on which copy arrived when.
  let rowData = Array.isArray(item.rows) ? item.rows : [];
  let editingRowId = null;   // the row whose textarea is open, or null
  let editBefore = '';       // the row's text at edit start (the undo entry's other side)
  let ta = null;
  let activeRowId = null;    // the row the text toolbar formats; defaults to the first text row
  let openAfterRender = null;// a row to open for editing once it is in the DOM

  const rows = () => rowData;
  const rowById = (id) => rows().find((r) => r.id === id) ?? null;
  const textRows = () => rows().filter((r) => r.kind === 'text');
  const activeRow = () => {
    const r = rowById(activeRowId);
    return r && r.kind === 'text' ? r : textRows()[0] ?? null;
  };

  function applyTextStyles(target, row) {
    target.style.color = row.color || '';
    target.style.fontSize = `${row.fontSize}px`;
    target.style.fontFamily = fontFamily(row.font);
    target.style.fontWeight = row.bold ? '600' : '400';
    target.style.fontStyle = row.italic ? 'italic' : 'normal';
  }

  // The box the rows call for at the current width: { w, h }, or null when the stored height
  // already matches. The stack is a normal block (not inset:0), so its offsetHeight is the
  // content's own height and ignores the item's rotation — a client rect would be the tilted
  // screen box.
  function measure() {
    const h = stack.offsetHeight;
    if (!h || Math.abs(h - item.h) < 1) return null;
    return { w: item.w, h };
  }
  function reportFit() { const f = measure(); if (f) ctx.onFit?.(item, f); }

  // Replace the rows array, live and on the model, as one history entry. The item's `rows` is
  // always the same array object the view reads from, so a write here is what the save sees.
  function setRows(label, next) {
    const before = rowData;
    const after = next;
    const apply = (list) => { rowData = list; item.rows = list; render(); ctx.emit?.(); };
    store?.history.push({ label, undo: () => apply(before), redo: () => apply(after) });
    apply(after);
  }

  // One row's text, live on the model. `row` is a member of `rowData`, so the assignment is a
  // mutation of the array the item holds.
  function setRowText(row, text) {
    row.text = text;
    item.rows = rowData;
  }

  // Fit a textarea to its content. It must already be in the document: a detached element
  // reports scrollHeight 0, and pinning the height to 0 collapses the row, the card, and every
  // row below it until the next edit. `height: auto` first, so scrollHeight is the content's
  // own height rather than the height we set last time.
  function autoSize(el) {
    if (!el || !el.isConnected) return;
    // Height is whatever the row's text takes, and `overflow: hidden` on the textarea means a
    // measurement can never feed back into layout as a scrollbar would.
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    el.style.overflowY = 'hidden';
  }

  // ---------- editing one text row ----------
  function enterEdit(row, selectAll = false) {
    if (editingRowId === row.id) return;
    leaveEdit();
    editingRowId = row.id;
    activeRowId = row.id;
    editBefore = row.text;
    const rowEl = stack.querySelector(`[data-row-id="${row.id}"]`);
    if (!rowEl) { editingRowId = null; return; }
    buildEditor(row);
    // Swap THIS row's static layer for the textarea in place — no full render, so the editor
    // is never detached from the document (which would read as zero height).
    buildEditingRow(rowEl, row);
    autoSize(ta);
    ta.focus();
    if (selectAll) ta.select();
    else ta.setSelectionRange(ta.value.length, ta.value.length);
    syncToolbar();
  }

  // Create the textarea for `row` (not yet attached). Its listeners close over the row.
  function buildEditor(row) {
    ta = document.createElement('textarea');
    ta.className = 'card-text-input';
    ta.value = row.text;
    ta.placeholder = CARD_PLACEHOLDER;
    ta.rows = 1;
    ta.setAttribute('spellcheck', 'false');
    applyTextStyles(ta, row);
    ta.addEventListener('input', () => {
      setRowText(row, ta.value);
      autoSize(ta);
      reportFit();
    });
    // Escape leaves editing and the card's INTERACT, exactly as a label's does, and so does
    // Ctrl+Enter, the deliberate finish. Stopping either here keeps it from the app's
    // bindings, which never see keys typed in a field.
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || isSubmitKey(e)) { e.preventDefault(); e.stopPropagation(); ctx.exitInteract?.(item); }
    });
    // A click on the row's own text must not re-enter it and tear down the textarea under the
    // cursor, so the row's click handler stands aside while one of its fields is the target.
    ta.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  // Turn a rendered text row into its editing form, in place: the row keeps its box and its
  // place in the stack, so nothing below it moves when the editor opens.
  function buildEditingRow(rowEl, row) {
    rowEl.classList.add('editing');
    rowEl.querySelector('.card-text')?.remove();
    rowEl.appendChild(ta);
    applyTextStyles(ta, row);
    autoSize(ta);
  }

  function leaveEdit() {
    if (!editingRowId) return;
    const row = rowById(editingRowId);
    const after = row ? row.text : editBefore;
    const before = editBefore;
    editingRowId = null;
    ta?.remove();
    ta = null;
    if (row && after !== before) {
      store?.history.push({
        label: 'edit card text',
        undo: () => { row.text = before; render(); ctx.emit?.(); },
        redo: () => { row.text = after; render(); ctx.emit?.(); },
      });
      row.text = after;
      item.rows = rowData;
      ctx.emit?.();
    }
    render();
    reportFit();
  }

  // ---------- rendering ----------
  function renderText(row) {
    const rowEl = document.createElement('div');
    rowEl.className = 'card-row card-row-text';
    rowEl.dataset.rowId = row.id;
    rowEl.dataset.kind = 'text';
    const text = document.createElement('div');
    text.className = 'card-text';
    applyTextStyles(text, row);
    const empty = !row.text;
    text.textContent = empty ? CARD_PLACEHOLDER : row.text;
    rowEl.dataset.empty = empty ? '1' : '0';
    rowEl.appendChild(text);
    // While the card is interacted the shield is down, so a click on a row opens (or moves)
    // the editor to that row.
    rowEl.addEventListener('click', () => { if (interacting) enterEdit(row); });
    rowEl.appendChild(removeButton(row));
    return rowEl;
  }

  function renderImage(row) {
    const rowEl = document.createElement('div');
    rowEl.className = 'card-row card-row-image';
    rowEl.dataset.rowId = row.id;
    rowEl.dataset.kind = 'image';
    if (!row.src) {
      const ph = document.createElement('div');
      ph.className = 'card-img-missing';
      ph.textContent = 'No image';
      rowEl.appendChild(ph);
    } else {
      const img = document.createElement('img');
      img.className = 'card-img';
      img.alt = '';
      img.draggable = false;
      img.addEventListener('load', () => reportFit());
      img.addEventListener('error', () => {
        const ph = document.createElement('div');
        ph.className = 'card-img-missing';
        ph.textContent = 'Image not found';
        img.replaceWith(ph);
        reportFit();
      });
      img.src = pinsUrl(row.src);
      rowEl.appendChild(img);
    }
    rowEl.appendChild(removeButton(row));
    return rowEl;
  }

  function removeButton(row) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'card-row-remove';
    b.title = 'Remove this row';
    b.setAttribute('aria-label', 'Remove this row');
    b.textContent = '\u00D7';
    b.addEventListener('click', (e) => { e.stopPropagation(); removeRow(row); });
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('dblclick', (e) => e.stopPropagation());
    return b;
  }

  function render() {
    const editing = editingRowId;
    // An open editor is a LIVE node: detach it before the wipe and put it back in its row
    // afterwards, so a formatting change re-renders every other row without blurring the
    // textarea or dropping the caret the user is typing at.
    if (ta) ta.remove();
    stack.innerHTML = '';
    const list = rows();
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'card-empty';
      empty.textContent = 'Empty card';
      stack.appendChild(empty);
    }
    for (const row of list) {
      if (row.kind === 'image') stack.appendChild(renderImage(row));
      else if (row.id === editing) stack.appendChild(renderEditingRow(row));
      else stack.appendChild(renderText(row));
    }
    // Only NOW, with every row in the document, is the editor measurable: a textarea that is
    // still detached reports scrollHeight 0, and sizing it there collapses the row and every
    // row below it until the next edit.
    if (ta?.isConnected) autoSize(ta);
    tb.sync();
    if (openAfterRender) {
      const id = openAfterRender;
      openAfterRender = null;
      const r = rowById(id);
      if (r && r.kind === 'text') enterEdit(r, true);
    }
    // An editor re-attached by renderEditingRow keeps its focus and its caret where they were.
    if (editing && ta && document.activeElement !== ta && interacting) ta.focus({ preventScroll: true });
  }

  // The row an open editor lives in, built fresh by a full render. The editor is re-attached
  // BEFORE the style is applied and sized afterwards, so it is in the document when measured.
  function renderEditingRow(row) {
    const rowEl = document.createElement('div');
    rowEl.className = 'card-row card-row-text editing';
    rowEl.dataset.rowId = row.id;
    rowEl.dataset.kind = 'text';
    rowEl.appendChild(removeButton(row));
    if (ta) {
      rowEl.appendChild(ta);
      applyTextStyles(ta, row);
    }
    return rowEl;
  }

  // ---------- row verbs ----------
  function removeRow(row) {
    if (!rows().includes(row)) return;
    if (editingRowId === row.id) { editingRowId = null; ta?.remove(); ta = null; }
    if (activeRowId === row.id) activeRowId = null;
    setRows('remove card row', rows().filter((r) => r !== row));
    reportFit();
  }

  function addTextRow() {
    const row = textRow();
    openAfterRender = row.id;
    setRows('add card text', [...rows(), row]);
    reportFit();
  }

  // The image control: open the picker; the chosen file is uploaded into pins/ and appended
  // as a row. The upload is the import slice's door — a cell, so this type never imports it.
  function addImageRow() {
    picker.value = '';
    picker.click();
  }

  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    if (!file) return;
    const up = ctx.upload;
    if (!up) { ctx.toast?.('Uploading is unavailable'); return; }
    let path;
    try {
      const reply = await up(file);
      path = typeof reply === 'string' ? reply : reply?.path;
    } catch (err) {
      ctx.toast?.(`Couldn't add the image: ${err?.message || err}`);
      return;
    }
    if (!path) return;
    setRows('add card image', [...rows(), imageRow(path)]);
    reportFit();
  });

  // ---------- the text-format toolbar ----------
  // It formats the ACTIVE row, never the card: each row's six fields are its own. The board's
  // api supplies the palette; the write is this view's, so one control use is one history
  // entry over that row.
  let tbApi = { palette: () => [] };
  const tb = mountTextToolbar({
    get: () => activeRow() ?? { text: '', fontSize: DEFAULT_FONT_SIZE, font: 'sans', bold: false, italic: false },
    set: (patch) => patchActiveRow(patch),
    palette: () => tbApi.palette(),
  });
  render();

  function patchActiveRow(patch) {
    const row = activeRow();
    if (!row) return;
    const keys = Object.keys(patch);
    const before = {};
    for (const k of keys) before[k] = row[k];
    const apply = (vals) => {
      for (const k of keys) { if (vals[k] === undefined) delete row[k]; else row[k] = vals[k]; }
      item.rows = rowData;
      render(); ctx.emit?.();
    };
    store?.history.push({ label: 'format card text', undo: () => apply(before), redo: () => apply(patch) });
    apply(patch);
  }

  function syncToolbar() {
    const hasText = textRows().length > 0;
    tb.el.style.display = hasText ? '' : 'none';
    tb.sync();
  }

  // ---------- the view ----------
  let interacting = false;
  // Built before the first render: render() syncs it, and a card always has a toolbar (its
  // rows' formatting) even while it holds no text row.

  const view = {
    el,
    kind: 'card',
    wantsEdgeGrip: true,
    // The text toolbar sits BELOW the card. The card's control bar (its add-row buttons) holds
    // the space above the top edge, so a toolbar there would overlap the buttons; below is
    // where a card's formatting reads anyway, and it is the board's existing `toolbarEdge`
    // route (an audio player's controls use it).
    toolbarEdge: 'bottom',
    // A card's height is its rows', so both grips set the WIDTH and the rows re-flow; the
    // height is then corrected from the measurement (reportFit). The corner geometry still
    // supplies x/y, so the corner opposite the grip stays put.
    applyGrip(handle, delta, _start, target) {
      if (delta.corner) { target.w = delta.corner.w; target.x = delta.corner.x; target.y = delta.corner.y; }
      else if (delta.edge) Object.assign(target, delta.edge);
      view.resize();
    },
    // The item's own keys, for the two surfaces the textarea is not: the wrapper and the
    // toolbar (which lives outside the wrapper). Ctrl+Enter finishes the open row's edit from
    // either, and the whole card leaves INTERACT.
    onKey(e) {
      if (!isSubmitKey(e)) return false;
      ctx.exitInteract?.(item);
      return true;
    },
    setInteract(on, opts) {
      interacting = !!on;
      if (on) {
        // Creation hands the card { selectAll: true }: the first text row opens and its text
        // is selected, so the user types straight over the placeholder, as a new label does.
        if (opts?.selectAll) {
          const row = activeRow() ?? textRows()[0];
          if (row) { openAfterRender = row.id; render(); }
        }
        // A double-click (no creation options) opens the first text row, so interacting a
        // card is one gesture to typing. The shield swallowed the press, so the row under the
        // pointer is not knowable here; clicking any row afterwards moves the editor to it.
        else {
          const row = textRows()[0];
          if (row) enterEdit(row);
        }
      } else leaveEdit();
    },
    resize() { render(); reportFit(); },
    // From the model (undo/redo, a patch, a duplicate): re-render, but never tear down the
    // textarea under the user's cursor.
    refresh() {
      // Take the model's array again: after undo/redo or a duplicate, the item holds a
      // different one, and the open edit session (if any) must continue against the row of
      // the same id in the new array.
      const incoming = Array.isArray(item.rows) ? item.rows : [];
      if (incoming !== rowData) {
        const open = editingRowId;
        rowData = incoming;
        editingRowId = null;
        if (open) openAfterRender = open;
      }
      render(); reportFit(); tb.sync();
    },
    toolbar(api) { tbApi = api; syncToolbar(); return tb.el; },
    addTextRow,
    addImageRow,
    destroy() { off?.(); leaveEdit(); tb.destroy(); },
  };

  Object.defineProperty(view, 'fit', { get: () => measure(), enumerable: true });
  const off = store?.on((kind) => { if (kind === 'change') render(); });

  return view;
}
