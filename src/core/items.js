// Item conversions on the model: pure functions over an item and the type registry.
// No DOM, no store, no history — the caller (the import slice) owns the change and the emit.
//
// `core` is below every slice but may import the item contracts (the one sanctioned edge,
// see scripts/check_architecture.mjs), which is all this needs: the registry's `byName` and
// `forFile`.
import { byName, forFile } from '../items/index.js';

// The item type that handles a server's content type, or null when none does. Asks the
// registry, never a hand-kept table: a new type with a `mime()` is downloadable the moment
// it is registered. The name is empty so no extension can match first.
export function typeForMime(ctype) {
  const c = typeof ctype === 'string' ? ctype.split(';')[0].trim().toLowerCase() : '';
  if (!c) return null;
  return forFile({ name: '', type: c });
}

// Rewrite `item` in place into an item of `type` showing `src`: same id, same top-left
// corner, same rotation and pin; the box becomes `size` (the type's own answer for the file,
// from its `create`, which the caller awaits); the old type's own fields are dropped and the
// new type's defaults take their place. Returns the item, for chaining.
//
// In place, and with no history entry, because the item object is what the `add` history
// entry closes over: undo removes it, redo puts it back AS THE CAPTURED ITEM. The
// conversion is part of the same user action that placed the item.
//
// `size` is passed in rather than asked of the type here because a type's answer can be
// async (a PDF reads its first page's proportions): the caller runs `type.create(src)`, the
// same call a dropped file gets, and hands the result over. Without one, the type's
// argument-less `initialSize()` stands.
export function convertInPlace(item, type, src, size) {
  const to = byName(type);
  if (!to || !item) return item;
  const from = byName(item.type);
  // The old type's own fields go; the shared geometry stays and is then overwritten.
  if (from?.normalize) {
    for (const key of Object.keys(from.normalize({}, () => null))) delete item[key];
  }
  const s = size || (to.initialSize ? to.initialSize() : { w: item.w, h: item.h });
  item.type = to.type;
  item.src = typeof src === 'string' ? src : '';
  item.w = s.w;
  item.h = s.h;
  Object.assign(item, to.normalize ? to.normalize({}, () => null) : {});
  return item;
}
