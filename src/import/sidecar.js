// Pairing a dropped subtitle file with its video, before anything is uploaded. Pure: it
// takes the dropped files and the registry's two answers — which files are items (`forFile`)
// and which are a type's sidecar (`forSidecar`) — and says, for every file, what it is.
//
//   { kind: 'item', file, type }                  an item to import as itself
//   { kind: 'sidecar', file, type, video }        a sidecar whose video is IN the drop:
//                                                `video` is that file's entry (above)
//   { kind: 'lone', file, type }                  a sidecar with no video in the drop
//
// A sidecar pairs with a video by STEM — the file name up to its extension, compared
// case-insensitively — exactly, never by prefix: `movie.mkv` pairs with `movie.srt`, and a
// language-tagged `movie.en.srt` pairs with nothing. The pairing must be UNIQUE on both
// sides or it is not made: two sidecars of one stem, or two videos of one stem, and every
// file of that stem is left `lone`, because either choice would be a guess. A lone file is
// still offered to the server, which finds the one video in pins/ with that stem or refuses
// with the reason a toast shows.
//
// No item type is named here. Which extensions are a video's is the registry's answer.
import { forFile, forSidecar } from '../items/index.js';

// A file name up to its last dot, lowercased — `Movie.MKV` → `movie`. `null` when the
// name has no extension or nothing before it, so such a file pairs with nothing.
export const stemOf = (name) => {
  const i = (name || '').lastIndexOf('.');
  return i > 0 ? name.slice(0, i).toLowerCase() : null;
};

export function partitionDrop(files) {
  const items = [], sidecars = [];
  for (const file of files) {
    const type = forSidecar(file);
    if (type) { sidecars.push({ kind: 'sidecar', file, type, video: null }); continue; }
    const itemType = forFile(file);
    if (itemType) items.push({ kind: 'item', file, type: itemType });
  }
  pairUp(sidecars, items);
  // Items keep their drop order; a sidecar precedes its video so it lands in pins/ first.
  const out = [];
  for (const it of items) {
    for (const sc of sidecars) if (sc.video === it) out.push(sc);
    out.push(it);
  }
  for (const sc of sidecars) if (!sc.video) out.push(sc);
  return out;
}

// Give every sidecar whose stem matches exactly one item — and where that item's stem has
// exactly one sidecar — that item as its video. The rest stay `lone`.
function pairUp(sidecars, items) {
  // A sidecar pairs only with an item of the TYPE THAT DECLARED IT: a `.srt` is the
  // video type's, so `movie.md` + `movie.srt` is not a pair. Grouped per type.
  const itemsByTypeStem = groupByTypeStem(items, (it) => [it.type, it.file.name]);
  const sidecarsByStem = groupByTypeStem(sidecars, (sc) => [sc.type, sc.file.name]);
  for (const sc of sidecars) {
    sc.kind = 'lone';
    const key = typeStemKey(sc.type, sc.file.name);
    if (key == null) continue;
    const videos = itemsByTypeStem.get(key) ?? [];
    if (videos.length !== 1 || sidecarsByStem.get(key)?.length !== 1) continue;
    sc.video = videos[0];
    sc.kind = 'sidecar';
  }
}

// `[type, stem]` for an entry, or null when the name has no stem.
const typeStemKey = (type, name) => {
  const stem = stemOf(name);
  return stem == null ? null : `${type.type}\u0000${stem}`;
};

function groupByTypeStem(list, keyOf) {
  const groups = new Map();
  for (const entry of list) {
    const [type, name] = keyOf(entry);
    const key = typeStemKey(type, name);
    if (key == null) continue;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return groups;
}
