// The import slice: drop, paste, and the file picker. It is TYPE-BLIND — it asks the
// registry which type wants a file (`forFile`), clipboard text (`forText`), or clipboard
// HTML (`forHtml`), uploads the bytes, and asks that type how big a new item is (`create`).
// No item type is named anywhere in this file.
//
// Placing an item on the board is the board's job: the board publishes an `add` cell
// (item, screenPoint | null → placed item, at the point, or at the viewport centre).
//
// Paste is the one external input that is not a file, so it has ONE chokepoint (`onPaste`
// below): every paste is read once into a single form and resolved to at most one item, in a
// fixed order — image file, HTML image, URL, file path — before anything is converted. An
// unrecognised paste is never touched; the browser keeps it.
//
// Key row it owns: i (open the file picker).
import { forFile, forHtml, forText } from '../items/index.js';
import { isTextInput } from '../core/keymap.js';
import { normalizeItem } from '../core/state.js';
import { upload, importByPath, importByUrl } from './upload.js';
import { classify } from './clipboard.js';
import { bindRows } from './keys.js';

// An item record for each file that imported OK. A file no type wants, or that failed to
// upload, is skipped. Items come back at the origin; the board places them.
export async function importFiles(files) {
  const out = [];
  for (const file of files) {
    const type = forFile(file);
    if (!type) continue;
    let src;
    try { src = await upload(file); } catch { continue; }
    let size;
    try { size = await type.create(src); } catch { size = { w: 480, h: 320 }; }
    // The size the item is created at IS its import size: the one a corner-grip double-click
    // restores. The fallback counts too — it is what this item had at import.
    const item = normalizeItem({ type: type.type, src, x: 0, y: 0, w: size.w, h: size.h, rotation: 0, importSize: { w: size.w, h: size.h } });
    if (item) out.push(item);
  }
  return out;
}

// The text that might be a file path: a file manager copies a path as plain text, absolute or
// from `~`. Anything else is prose and is never sent to the server.
const mightBePath = (text) => text.startsWith('/') || text.startsWith('~');

export function activate(host) {
  const picker = document.getElementById('file-input');
  const app = document.getElementById('app');

  // Each file imports on its own (one upload, one item), then the board places it: at
  // the pointer for a drop, at the viewport centre for paste and the picker.
  async function addFiles(files, at) {
    const add = host.cell('add');
    for (const f of files) {
      const items = await importFiles([f]);
      for (const it of items) add({ ...it }, at);
    }
    host.emit('change');
  }

  // Place a file that is ALREADY in media/ (its `media/` path) as a new item at the viewport
  // centre. `type` is the registry's choice when it already made one (the image in pasted
  // HTML); null asks `forFile` from the stored file's name, exactly as for a drop.
  async function place(type, src) {
    const name = src.slice(src.lastIndexOf('/') + 1);
    const chosen = type || forFile({ name, type: '' });
    if (!chosen) return;
    let size;
    try { size = await chosen.create(src); } catch { size = { w: 480, h: 320 }; }
    const item = normalizeItem({ type: chosen.type, src, x: 0, y: 0, w: size.w, h: size.h, rotation: 0, importSize: { w: size.w, h: size.h } });
    if (item) host.cell('add')({ ...item }, null);
    host.emit('change');
  }

  function onDrop(e) {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    addFiles([...e.dataTransfer.files], { x: e.clientX, y: e.clientY });
  }

  // One paste makes at most one item. The event is suppressed ONLY once the paste is
  // recognised — and that has to happen synchronously, before any await, because a paste
  // event cannot be cancelled after its handler has yielded. So a recognised paste whose
  // download then fails is still suppressed; the toast says why, and nothing is added.
  async function onPaste(e) {
    const cd = e.clipboardData;
    if (!cd || isTextInput(e.target)) return;
    const form = classify([...cd.types], (t) => cd.getData(t), [...(cd.files || [])]);
    if (!form) return;

    if (form.kind === 'file') {
      e.preventDefault();
      await addFiles([form.file], null);
      return;
    }

    if (form.kind === 'html') {
      const hit = forHtml(form.html);
      if (!hit) return;                               // HTML with no image: not ours
      e.preventDefault();
      let src;
      try { src = await importByUrl(hit.value); } catch { host.toast('Could not fetch image'); return; }
      await place(hit.type, src);
      return;
    }

    // Plain text: a URL, else a file path, else nothing. A URL is placed like the HTML
    // image: the type's own create() sizes the new item from what it recognised.
    const hit = forText(form.text);
    if (hit) {
      e.preventDefault();
      await place(hit.type, hit.value);
      return;
    }
    const path = form.text.trim();
    if (!mightBePath(path)) return;                   // not a path: leave it to the browser
    e.preventDefault();
    let src;
    try { src = await importByPath(path); } catch { return; }   // missing file: nothing
    await place(null, src);
  }

  function onPick() {
    if (picker.files?.length) addFiles([...picker.files], null);
    picker.value = '';
  }

  app.addEventListener('drop', onDrop);
  app.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('paste', onPaste);
  picker.addEventListener('change', onPick);

  host.attachRows(bindRows(() => picker.click()));
  return { importFiles };
}
