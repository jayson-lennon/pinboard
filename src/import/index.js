// The import slice: drop, paste, and the file picker. It is TYPE-BLIND — it asks the
// registry which type wants a file (`forFile`), which file is a type's SIDECAR
// (`forSidecar`), clipboard text (`forText`), or clipboard HTML (`forHtml`), uploads the
// bytes, and asks that type how big a new item is (`create`). No item type is named
// anywhere in this file.
//
// A subtitle file dropped with a video of the same stem is never an item: it is written as
// the video's sidecar (`<video>.srt` in pins/), replacing whatever sat there, and the video
// reads it as captions. Whether the captions are ON is the user's saved setting, and no
// route here ever writes it. See sidecar.js for the pairing.
//
// Placing an item on the board is the board's job: the board publishes an `add` cell
// (item, screenPoint | null → placed item, at the point, or at the viewport centre).
//
// Paste is the one external input that is not a file, so it has ONE chokepoint (`onPaste`
// below): every paste is read once into a single form and resolved to at most one item, in a
// fixed order — image file, HTML image, URL, file path — before anything is converted. An
// unrecognised paste is never touched; the browser keeps it.
//
// A web address pasted as text is placed as a link at once and then captured: the server
// fetches the page (or the file) and the same item is rewritten into what it became — see
// capture.js for the flow.
//
// Key binding it owns: i (open the file picker).
import { byName, forFile, forHtml, forText } from '../items/index.js';
import { normalizeItem } from '../core/state.js';
import { upload, uploadSidecar, importByPath, importByUrl, importByJob, lookupStrip, lookupSubs } from './upload.js';
import { partitionDrop } from './sidecar.js';
import { startCapture } from './capture.js';
import { classify } from './clipboard.js';
import { isTextInput } from '../core/keymap.js';
import { bindBindings } from './keys.js';

// An item record for each file that imported OK. A file no type wants, or that failed to
// upload, is skipped. Items come back at the origin; the board places them.
export async function importFiles(files, put = upload) {
  const out = [];
  for (const file of files) {
    const type = forFile(file);
    if (!type) continue;
    // An upload that fails is reported by the caller (see importOne), so it propagates.
    // The uploader resolves the `pins/` path — or, from the real upload, a reply object
    // carrying the frame rate and the thumbnail sheet's state beside it. A bare string is a
    // path with nothing extra (a test's fake, or any uploader that knows only the path).
    const reply = await put(file);
    const { path: src, fps = null, strip = null } = typeof reply === 'string' ? { path: reply } : reply;
    let size;
    try { size = await type.create(src); } catch { size = { w: 480, h: 320 }; }
    // The size the item is created at IS its import size: the one a corner-grip double-click
    // restores. The fallback counts too — it is what this item had at import. The frame rate
    // the server measured rides along; a type that has no use for it drops it in normalize.
    const item = normalizeItem({ type: type.type, src, fps, x: 0, y: 0, w: size.w, h: size.h, rotation: 0, importSize: { w: size.w, h: size.h } });
    // The pair keeps the server's word on the thumbnail sheet OFF the item record: `strip` is
    // not a model field, and the view adopts its geometry — or asks by path — at mount.
    if (item) out.push({ item, strip });
  }
  return out;
}

// The text that might be a file path: a file manager copies a path as plain text, absolute or
// from `~`. Anything else is prose and is never sent to the server.
const mightBePath = (text) => text.startsWith('/') || text.startsWith('~');

// Import one file and place what it makes. The one place a file import is counted: begin()
// is taken only after the registry has said a type wants the file, so a skipped file never
// ticks the counter, and released in finally, so a failure can never leak a count. A
// failure is a toast naming the file and the reason, never a silent skip.
//
// Dependencies are injected — the same seam startCapture uses — so the unit tier drives
// this with fakes and no document.
// `sidecar` is a subtitle file dropped with this file and paired with it by stem. It is
// written as the video's sidecar between the video's upload and the item's placement: the
// upload replies with the video's pins path — which a de-duplicated re-drop is the only
// way to learn — and the view mounts on the `add` that follows, so its first ask at mount
// finds the file. The sidecar's own failure is its own toast; the video still imports.
export async function importOne(file, { upload: put, importing, toast, add, at, sidecar = null, putSidecar = uploadSidecar }) {
  if (!forFile(file)) return;
  const done = importing.begin();
  try {
    const pairs = await importFiles([file], put);
    if (sidecar) await writeSidecar(sidecar, pairs[0]?.item.src, { putSidecar, toast });
    for (const { item, strip } of pairs) {
      const live = add({ ...item }, at);
      // Where a video's thumbnail sheet stands rides along as a transient on the LIVE item —
      // `add` returns the board's object, and the view mounts on the emit that follows, so the
      // view reads it at mount. Underscored because it is never persisted: the view adopts the
      // sheet's geometry into real fields, or asks the server by path.
      if (live && strip) live._stripJob = strip;
    }
  } catch (error) {
    toast(`Couldn't import \`${file.name}\`: ${error?.message || error}`);
  } finally {
    done();
  }
}

// Write one dropped subtitle file as the sidecar of the video at `src`, refusing nothing
// silently: a refusal is a toast naming the subtitle file and the server's reason.
async function writeSidecar(sidecar, src, { putSidecar, toast }) {
  try {
    await putSidecar(sidecar, src ?? null);
  } catch (error) {
    toast(`Couldn't add subtitles \`${sidecar.name}\`: ${error?.message || error}`);
  }
}

// A subtitle file dropped with no video in the drop: offered to the server with no video
// named, so it attaches to the one video in pins/ with the same stem, or the server's
// reason becomes the toast. One count under the importing indicator, released in finally.
// When it lands, every mounted view of that video is told to read it — through the board's
// cell, which is undefined until the board activates (it never is, by the time a drop
// arrives), so a missing cell is simply no view to tell.
export async function importLoneSidecar(file, { putSidecar = uploadSidecar, importing, toast, landed }) {
  const done = importing.begin();
  try {
    const { path } = await putSidecar(file, null);
    landed?.(videoOf(path));
  } catch (error) {
    toast(`Couldn't add subtitles \`${file.name}\`: ${error?.message || error}`);
  } finally {
    done();
  }
}

// The video a written sidecar belongs to: its own name without the `.srt` the server
// appended. `pins/movie.mkv.srt` → `pins/movie.mkv`.
export const videoOf = (sidecarPath) => sidecarPath.replace(/\.srt$/, '');

export function activate(host) {
  const picker = document.getElementById('file-input');
  const app = document.getElementById('app');
  const importing = host.cell('importing');

  // A drop: partitioned by the registry, so a subtitle file never becomes an item. Each
  // paired sidecar precedes its video in that order and is handed to the video's import,
  // which writes it between the upload and the placement. A lone sidecar goes to the
  // server on its own. Every file is still one counted import.
  async function addFiles(files, at) {
    let pending = null;
    for (const entry of partitionDrop(files)) {
      if (entry.kind === 'sidecar') { pending = entry.file; continue; }
      if (entry.kind === 'lone') {
        await importLoneSidecar(entry.file, { importing, toast: (t) => host.toast(t), landed: (src) => host.cell('subsLanded')?.(src) });
        continue;
      }
      await importOne(entry.file, { upload, importing, toast: (t) => host.toast(t), add: host.cell('add'), at, sidecar: pending });
      pending = null;
    }
    host.emit('change');
  }

  // Place a file that is ALREADY in pins/ (its `pins/` path) as a new item at the viewport
  // Run one download under the importing indicator: counted from before the first byte
  // until the await settles, released in finally, so a failed fetch never leaks a count.
  // The failure message is the caller's — each paste branch says what it could not fetch.
  async function withImport(run) {
    const done = importing.begin();
    try { return await run(); } finally { done(); }
  }

  // centre. `type` is the registry's choice when it already made one (the image in pasted
  // HTML); null asks `forFile` from the stored file's name, exactly as for a drop.
  // Returns the item the board placed — the object its `add` history entry closes over, which
  // a capture then rewrites in place.
  async function place(type, src, fps = null, strip = null) {
    const name = src.slice(src.lastIndexOf('/') + 1);
    const chosen = type || forFile({ name, type: '' });
    if (!chosen) return null;
    let size;
    try { size = await chosen.create(src); } catch { size = { w: 480, h: 320 }; }
    const item = normalizeItem({ type: chosen.type, src, fps, x: 0, y: 0, w: size.w, h: size.h, rotation: 0, importSize: { w: size.w, h: size.h } });
    const placed = item ? host.cell('add')({ ...item }, null) : null;
    if (placed && strip) placed._stripJob = strip; // a transient on the live item, read at mount
    host.emit('change');
    return placed;
  }

  // One capture for an item: the server's job does the work; the flow rewrites the item.
  // The type's own `create` sizes the result, looked up by name so this slice never names a
  // type. A failure is a toast and a console.warn — never a console.error, which the e2e
  // fixture counts as a test failure.
  function capture(item, url) {
    return startCapture(item, url, {
      job: importByJob,
      create: async (type, src) => byName(type)?.create?.(src),
      emit: () => host.emit('change'),
      toast: (msg) => host.toast(msg),
      warn: (e) => console.warn('pinboard: capture failed:', e?.message || e),
    });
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
    // A paste addressed to a text field belongs to that field — an interacted item's (a
    // label's textarea, a viewer), or any other input the user is typing in (the tab-rename
    // field), which is not an item at all. The target decides, not the interact state.
    if (!cd || isTextInput(e.target) || host.cell('interacted')?.get()) return;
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
      try { ({ path: src } = await withImport(() => importByUrl(hit.value))); } catch { host.toast('Could not fetch image'); return; }
      await place(hit.type, src);
      return;
    }

    // Plain text: a URL, else a file path, else nothing. A URL is placed like the HTML
    // image: the type's own create() sizes the new item from what it recognised.
    const hit = forText(form.text);
    if (hit) {
      e.preventDefault();
      const placed = await place(hit.type, hit.value);
      if (placed) capture(placed, hit.value);   // not awaited: the link is on the board now
      return;
    }
    const path = form.text.trim();
    if (!mightBePath(path)) return;                   // not a path: leave it to the browser
    e.preventDefault();
    let imported;
    try { imported = await withImport(() => importByPath(path)); } catch { return; }   // missing file: nothing
    await place(null, imported.path, imported.fps, imported.strip);
  }

  function onPick() {
    if (picker.files?.length) addFiles([...picker.files], null);
    picker.value = '';
  }

  app.addEventListener('drop', onDrop);
  app.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('paste', onPaste);
  picker.addEventListener('change', onPick);

  // The chip row's re-download button calls this with the item: a capture from its remembered
  // address that overwrites its file. A cell, so the board never imports this slice.
  host.registerCell('capture', (item) => (item?.url ? capture(item, item.url) : Promise.resolve(false)));
  // Where a video's thumbnail sheet stands, by pins path — the one door a view has to the
  // sheet. It resolves the sheet's geometry once rendered, or null when there is none.
  host.registerCell('strip', (src) => lookupStrip(src));
  // Where a video's subtitles stand, by pins path — the one door a view has to the sidecar.
  // The first ask is what starts the extraction of an embedded track, so there is no button:
  // a view asks at mount. Resolves { status, path } once the sidecar is there, or null.
  host.registerCell('subs', (src) => lookupSubs(src));
  // One picked file into pins/ — the door a view uses to copy an image it picked (a card's
  // image row). The same uploader a drop uses, so de-dupe and the reply's shape are shared.
  host.registerCell('upload', (file) => upload(file));

  host.attachBindings(bindBindings(() => picker.click()));
  return { importFiles };
}
