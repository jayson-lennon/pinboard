// The capture flow: an item placed from a web address is fetched through the server's job
// and rewritten in place into the item it becomes. Pure of the DOM: it takes the item, the
// address, and what it needs ({ job, add history-free emit, toast, warn }), and mutates the
// item; the import slice supplies those from the host. So the state machine is testable in
// Node with fakes, and index.js only wires.
//
// The invariant that makes undo simple: the item object is the one the board's `add` history
// entry closes over. Mutating it in place means undo removes the CAPTURED item and redo
// restores it, with no history entry of its own — the capture is part of the paste.
import { convertInPlace, typeForMime } from '../core/items.js';

// The host's name for the address, for the toast.
export function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url || ''); }
}

// The media/ file name of an item that has one (a link's src is its URL and has none).
export const fileOf = (item) => (item && item.src && !/^(https?:|data:|blob:)/i.test(item.src) ? item.src.slice(item.src.lastIndexOf('/') + 1) : undefined);

// Run one capture for `item` from `url`. Returns a promise that settles when the item has
// been rewritten or the failure has been reported; never throws to the caller.
//
//   item.capturing  true while the job runs (transient: never serialised)
//   item.url        set on success, so the chip row can offer a re-download
//
// On success the item becomes an html item (a page) or the type the registry gives for the
// server's content type (a file), sized by that type's own `create` — the same call a
// dropped file gets — and the file already in media/ is overwritten when `item.src` names
// one (a re-download), so every item referencing it sees the new bytes.
export async function startCapture(item, url, { job, create, emit, toast, warn, typeFor = typeForMime, convert = convertInPlace }) {
  if (!item || item.capturing) return false;
  item.capturing = true;
  emit();
  try {
    const r = await job(url, { name: fileOf(item), scripts: item.scripts === true });
    const to = r.kind === 'page' ? 'html' : typeFor(r.type)?.type;
    if (!to) throw new Error(`unsupported type ${r.type || '(none)'}`);
    let size;
    try { size = await create(to, r.path); } catch { size = undefined; }
    convert(item, to, r.path, size);
    item.url = url;
    // The file at item.src is new (a first capture, or a re-download over the same path).
    // A view already mounted for that path cannot tell from the path alone, so the item
    // counts its reloads; the board compares against the count its view was mounted for.
    item.reloads = (item.reloads || 0) + 1;
  } catch (e) {
    item.capturing = false;
    warn(e);
    toast(`Could not capture ${hostOf(url)}`);
    emit();
    return false;
  }
  item.capturing = false;
  emit();
  return true;
}
