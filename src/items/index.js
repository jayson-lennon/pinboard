// The item registry. One line per item type, most-specific first.
//
// This is the only place item types are listed. core/state.js derives the type list from it,
// import/ asks it which type a dropped file is, and board/ mounts a type's view through it.
// It names no behaviour: everything a type knows lives in its own directory.
//
// ORDER MATTERS where extension tables overlap: `.md` is in both the markdown and the text
// tables, and forFile() returns the FIRST match, so markdown precedes text. A new type that
// overlaps an existing one's extensions goes before it. Audio claims `.ogg` where video
// claims `.ogv`, so the two tables do not overlap and audio's place after video is free.
import * as markdown from './markdown/index.js';
import * as text from './text/index.js';
import * as pdf from './pdf/index.js';
import * as image from './image/index.js';
import * as video from './video/index.js';
import * as audio from './audio/index.js';
import * as html from './html/index.js';
import * as link from './link/index.js';
import * as label from './label/index.js';
import * as card from './card/index.js';

// `label` and `card` claim no file (no extensions, no MIME), so their position never matters to
// forFile(); last keeps the file types' order intact.
const TYPES = [markdown, text, pdf, image, video, audio, html, link, label, card];

import { placeholder } from './common.js';
import { uid } from '../core/ids.js';

// Every item type, in registry order.
export function types() { return TYPES; }

// The type whose contract matches this file, or null when no type wants it. Extension
// match first (in registry order), then MIME type. Files with no useful extension are
// known by name (`Dockerfile`). A browser-reported "text/plain" with an unknown extension
// is NOT imported: it could be anything, and an unknown file should be ignored rather than
// guessed at — so no type's mime() claims a bare text/plain.
export function forFile(file) {
  const name = file?.name || '';
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (!name.includes('.')) {
    const byName = TYPES.find((t) => t.matchesName?.(name.toLowerCase()));
    if (byName) return byName;
  }
  return TYPES.find((t) => t.extensions.includes(ext))
      || TYPES.find((t) => t.mime(file))
      || null;
}

// The type that owns this file as a SIDECAR — a file that belongs beside one of the
// type's items and is never an item itself (a video's subtitles) — or null when none
// does. Asks each type's optional `sidecars` extension table in registry order. This is
// deliberately NOT part of `forFile`: a sidecar makes no item, so the import slice asks
// this of the files `forFile` refused.
export function forSidecar(file) {
  const name = file?.name || '';
  const ext = (name.split('.').pop() || '').toLowerCase();
  return TYPES.find((t) => t.sidecars?.includes(ext)) || null;
}

// The type whose contract wants this clipboard TEXT (a link for a bare http(s) URL), or null
// when none does. Asks each type's optional `fromText` in registry order and returns
// { type, value } — what the type recognised stays the type's business, so a caller never
// learns what a link "looks like".
export function forText(text) {
  for (const t of TYPES) {
    const v = t.fromText?.(text);
    if (v) return { type: t, value: v };
  }
  return null;
}

// The type whose contract wants this clipboard HTML (an image for an <img src>), or null.
// Asks each type's optional `fromHtml` in registry order; returns { type, value }.
export function forHtml(html) {
  for (const t of TYPES) {
    const v = t.fromHtml?.(html);
    if (v) return { type: t, value: v };
  }
  return null;
}

// The type contract named `type`, or null for an unknown name.
export function byName(type) { return TYPES.find((t) => t.type === type) || null; }

// Does an item's `src` name a file in the project rather than an address? Re-exported from
// common.js because the registry is the one face of `items` other slices may import: the
// board asks this before it names a file (the filename chip). Every imported file is copied
// into pins/ and referenced by a relative path; a link item's `src` is its URL, whose last
// path segment would read like a file name.
export { isFileSrc } from './common.js';

// Give an item copy fresh ids: a new item id, and — through the item's own type — fresh
// ids for anything inside it that is keyed on replay (a PDF's highlights: the viewer's
// replay replaces editors BY ID, so a shared id would make undo on the copy hit the
// original). The type's `copy(item)` does the inside work; a type without one is
// copied as-is. This is the only place an item is copied, board duplicate and tab duplicate
// both go through it.
export function freshCopy(item) {
  const c = { ...structuredClone(item), id: uid('it') };
  const type = byName(item.type);
  return type?.copy ? type.copy(c) : c;
}

// Mount an item's view. An unknown type is not an error: it renders the placeholder, so the
// board never needs to know a type name, nor what to do when one is missing.
export function mountView(item, ctx) {
  const type = byName(item.type);
  if (!type) return { el: placeholder(item, 'Unknown type'), destroy() {} };
  return type.mount(item, ctx);
}
