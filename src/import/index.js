// The import slice: drop, paste, and the file picker. It is TYPE-BLIND — it asks the
// registry which type wants a file (`forFile`), uploads the bytes, and asks that type how
// big a new item is (`create`). No item type is named anywhere in this file.
//
// Placing an item on the board is the board's job: the board publishes an `add` cell
// (item, screenPoint | null → placed item, at the point, or at the viewport centre).
//
// Key row it owns: i (open the file picker).
import { forFile } from '../items/index.js';
import { normalizeItem } from '../core/state.js';
import { upload } from './upload.js';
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
    const item = normalizeItem({ type: type.type, src, x: 0, y: 0, w: size.w, h: size.h, rotation: 0 });
    if (item) out.push(item);
  }
  return out;
}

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

  function onDrop(e) {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    addFiles([...e.dataTransfer.files], { x: e.clientX, y: e.clientY });
  }
  function onPaste(e) {
    // Only images are pasted as files: pasted text goes to whatever field has focus.
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addFiles(files, null);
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
