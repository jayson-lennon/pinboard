// Colour maths for the theme's range palette, shared by the build-time test that measures it
// (src/themes/themes.test.mjs) and by anything that later needs to ask how far apart two
// theme colours are. Pure at import — no DOM, no canvas — so it runs in Node, which is where
// the palette is proved.

// '#rrggbb' -> [r, g, b], each 0..255. Anything else throws: a theme colour is a hex triple.
export function hexToRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// WCAG relative luminance (0..1) of an sRGB triple.
export function luminance([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

// WCAG contrast ratio (1..21) between two colours, either form.
export function contrastRatio(a, b) {
  const la = luminance(typeof a === 'string' ? hexToRgb(a) : a) + 0.05;
  const lb = luminance(typeof b === 'string' ? hexToRgb(b) : b) + 0.05;
  return la > lb ? la / lb : lb / la;
}

// sRGB -> CIE L*a*b* (D65).
export function rgbToLab([r, g, b]) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const pivot = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = pivot(x), fy = pivot(y), fz = pivot(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// CIEDE2000 colour difference (ΔE2000) between two Lab colours — the perceptual distance the
// palette's separation is measured in. 0 is the same colour; under about 2.3 no eye sees a
// difference; 15 and over reads as two distinct colours side by side.
export function deltaE2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180, deg = 180 / Math.PI;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hue = (b, a) => { let h = Math.atan2(b, a) * deg; return h < 0 ? h + 360 : h; };
  const h1p = C1p === 0 ? 0 : hue(b1, a1p);
  const h2p = C2p === 0 ? 0 : hue(b2, a2p);
  const dL = L2 - L1, dC = C2p - C1p;
  let dh = h2p - h1p;
  if (C1p * C2p !== 0) { if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh / 2 * rad);
  const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
  let hb = h1p + h2p;
  if (C1p * C2p !== 0) {
    hb /= 2;
    if (Math.abs(h1p - h2p) > 180) hb += (h1p + h2p < 360) ? 180 : -180;
  }
  const T = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad)
    + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.20 * Math.cos((4 * hb - 63) * rad);
  const dT = 30 * Math.exp(-(((hb - 275) / 25) ** 2));
  const RC = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const SL = 1 + (0.015 * (Lb - 50) ** 2) / Math.sqrt(20 + (Lb - 50) ** 2);
  const SC = 1 + 0.045 * Cbp;
  const SH = 1 + 0.015 * Cbp * T;
  const RT = -Math.sin(2 * dT * rad) * RC;
  const sl = dL / SL, sc = dC / SC, sh = dH / SH;
  return Math.sqrt(sl * sl + sc * sc + sh * sh + RT * sc * sh);
}

// ΔE2000 between two CSS colours, either '#rrggbb' strings or Lab triples.
export function colourDistance(a, b) {
  const lab = (c) => (Array.isArray(c) ? c : rgbToLab(hexToRgb(c)));
  return deltaE2000(lab(a), lab(b));
}
