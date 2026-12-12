// Concatenate the per-slice stylesheets, in boot order, into one build/styles.css.
//
// Each slice owns one stylesheet at src/<slice>/<slice>.css (core's is src/core/base.css).
// They are concatenated in the order app/bootstrap.js activates the slices, so a later
// slice's rule wins a tie exactly as the one-file version did.
//
// The build FAILS on a stylesheet whose selector is rooted on ANOTHER slice's class or id:
// a slice styles only what it owns.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Boot order (see src/app/bootstrap.js). core first; app last.
export const SLICE_ORDER = ['core', 'shell', 'board', 'draw', 'connections', 'laser', 'notes', 'items', 'import', 'themes', 'sync', 'app'];

// The root each slice owns: a selector keyed on one of these belongs to that slice alone.
export const SLICE_ROOTS = {
  shell: [/#rail\b/, /#status\b/, /#toasts\b/, /#toolbar\b/, /#app\b/, /\.tab\b/, /\.status-/, /\.toast\b/, /\.tool-btn\b/],
  board: [/#board\b/, /#item-layer\b/, /\.board\b/, /\.grid-canvas\b/, /\.item\b/, /\.item-/, /\.handle\b/, /\.grip-/],
  draw: [/#draw-layer\b/, /\.konvajs/, /\.swatch/, /\.width-btn\b/],
  connections: [/\.connection-layer\b/, /\.connection\b/, /\.connection-/],
  // The cursor rule roots on html[data-laser], which belongs to no slice, so it needs no entry.
  laser: [/#laser-layer\b/, /\.laser-btn\b/, /\.laser-chip\b/],
  notes: [/#notes-/, /\.notes-/],
  themes: [/\.mode-btn\b/, /\.theme-select\b/],
  sync: [/\.role-btn\b/],
};

export function sliceCssPath(root, s) {
  return s === 'core' ? join(root, 'src/core/base.css') : join(root, 'src', s, `${s}.css`);
}

function firstRoot(sel) {
  for (const [s, res] of Object.entries(SLICE_ROOTS)) for (const re of res) if (re.test(sel)) return s;
  return null;
}

// Every top-level rule's selector in a stylesheet (at-rules are skipped: they are not
// rooted on a slice's element).
export function selectorsOf(css) {
  // Comments first: a header comment can mention any selector.
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (const m of stripped.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1].trim();
    if (sel && !sel.startsWith('@')) out.push(sel);
  }
  return out;
}

// Cross-slice violations: a rule in slice S whose first slice root belongs to another slice.
// core and app are allowed to style anything (core holds the base; app has no element).
export function crossSliceRules(slice, css) {
  const errs = [];
  if (slice === 'core' || slice === 'app') return errs;
  for (const sel of selectorsOf(css)) {
    const o = firstRoot(sel);
    if (o && o !== slice) errs.push({ slice, owner: o, sel });
  }
  return errs;
}

// Returns the concatenated stylesheet. Throws on a cross-slice rule.
export function concatStyles(root) {
  let css = '';
  for (const s of SLICE_ORDER) {
    const p = sliceCssPath(root, s);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    const bad = crossSliceRules(s, text);
    if (bad.length) throw new Error(`src/${s}/${s}.css styles a ${bad[0].owner} root: "${bad[0].sel.slice(0, 60)}" — a slice styles only what it owns (${bad.length} rule(s))`);
    css += `/* ---- ${s} ---- */\n${text.trimEnd()}\n\n`;
  }
  return css;
}
