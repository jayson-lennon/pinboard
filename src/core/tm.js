// TextMate palette id resolution: which bundled palette a theme file's `tm=` names. Pure —
// only the generated registry is read, never Shiki itself — so both the themes slice and
// the items' doc frames can import it, in Node or the browser.

import { PUBLISHED_TM_IDS } from './tm-registry.generated.js';

// The fallback palette when a theme file's `tm=` names nothing that is bundled. A per-mode
// default is the ONE place a mode is consulted, and only after the file's own declaration
// failed to resolve; the warning below makes that visible rather than silent.
export const FALLBACK_TM = { light: 'one-light', dark: 'sonokai' };
// The pair a frame is built for before the theme files have been read, and the fallback for a
// board that has none. Equals FALLBACK_TM by construction — a theme-less app still has colours.
export const DEFAULT_PALETTE = { light: FALLBACK_TM.light, dark: FALLBACK_TM.dark };

// Every palette id a `tm=` may legally name: all of @shikijs/themes plus the vendored Sonokai.
export function tmIds() {
  return [...PUBLISHED_TM_IDS, 'sonokai'].sort();
}

export function isTm(id) {
  return typeof id === 'string' && (id === 'sonokai' || PUBLISHED_TM_IDS.includes(id));
}

// Resolve a theme file's `tm=` to an id Shiki can load: the named palette when it is bundled,
// else the fallback for the theme file's mode (the only time mode is consulted). A theme file
// whose `tm=` is unknown is reported, never silently recoloured without a trace.
export function resolveTm(tm, mode = 'dark') {
  if (isTm(tm)) return tm;
  if (tm) console.warn(`themes: tm=${tm} is not a bundled TextMate theme; using ${FALLBACK_TM[mode === 'light' ? 'light' : 'dark']}`);
  return mode === 'light' ? FALLBACK_TM.light : FALLBACK_TM.dark;
}
