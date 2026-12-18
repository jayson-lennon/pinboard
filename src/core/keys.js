// pinboard config values that are not key bindings.
//
// Four of them — zoomStep, zoomDuration, gridAngle and interactModifier — are the user's,
// read by the server from pinboard.toml in the user's config directory and carried to the
// page as one inline JSON <script> ahead of this bundle (the server has validated every
// value already). The defaults below are what the server uses when the file is absent, so
// a page with no script behaves exactly as one served with none — which is every unit test,
// where there is no document at all.

export const MOD_LABEL = { alt: 'Alt', ctrl: 'Ctrl', shift: 'Shift', meta: 'Meta' };

// The scale one wheel notch multiplies by when the user has not set one: exp(0.15), the
// amount the board has zoomed per notch since the glide existed, kept to the bit so the
// settled camera is where it always was.
export const DEFAULT_ZOOM_STEP = Math.exp(0.15);

// The four configurable values as the server sent them, or {} when the document carries
// none (Node, a test, a page served by something else). The server has already turned the
// file's zoomStep — a percentage — into the multiplier the zoom maths wants, so what is read
// here is the multiplier, over the same range the file accepts: 1.001 (a tenth of a percent)
// to 32 (3100%). The bounds are the server's; this is the second gate, for a hand-edited
// document, and must not be looser than the first. Pure: reads one element by id and
// parses it; nothing here fetches. A value of the wrong shape is dropped here as well, so
// a hand-edited document cannot put a string where a number belongs.
export function readUserConfig(doc = typeof document === 'undefined' ? null : document) {
  const el = doc?.getElementById?.('pinboard-config');
  if (!el) return {};
  let raw;
  try { raw = JSON.parse(el.textContent); } catch { return {}; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (Number.isFinite(raw.zoomStep) && raw.zoomStep >= 1.001 && raw.zoomStep <= 32) out.zoomStep = raw.zoomStep;
  if (Number.isInteger(raw.zoomDuration) && raw.zoomDuration >= 0 && raw.zoomDuration <= 5000) out.zoomDuration = raw.zoomDuration;
  if (Number.isFinite(raw.gridAngle) && raw.gridAngle >= 1 && raw.gridAngle <= 89) out.gridAngle = raw.gridAngle;
  if (Object.hasOwn(MOD_LABEL, raw.interactModifier)) out.interactModifier = raw.interactModifier;
  return out;
}

const USER = readUserConfig();

export const CONFIG = {
    // Modifier that drops an item's pointer shield while held: 'alt' | 'ctrl' | 'shift' | 'meta'.
    // Alt is the default; some Wayland window managers grab Alt+drag, and those users set
    // `interactModifier` in pinboard.toml (see README, "Configuration").
    interactModifier: USER.interactModifier ?? 'alt',
    // Palette shown in the toolbar. First entry is the default stroke color.
    palette: ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#32adee', '#4f8cff', '#af52de'],
    defaultColor: '#ff3b30',
    defaultWidth: 4,
    // Rotation of the board grid, in degrees from horizontal (1–89). The lattice is symmetric
    // under 90° turns, so only one quadrant matters: 45 is the symmetric diamond, 35 and 55
    // lean 10° either way, 0/90 would be an unrotated grid (clamped to 1/89).
    gridAngle: USER.gridAngle ?? 35,
    // How far one wheel notch zooms: the scale is multiplied by this per notch (divided when
    // zooming out), around the cursor, before the camera's own clamp.
    zoomStep: USER.zoomStep ?? DEFAULT_ZOOM_STEP,
    // How long one mouse-wheel zoom takes to reach its result, in ms. A notch is one large
    // step, so it is eased over this duration instead of landing at once; 0 lands it at once.
    zoomDuration: USER.zoomDuration ?? 150,
    // Selection handles, in SCREEN pixels so the grab area is about the hand and not the
    // board: a resize grip's diameter, and a rotation zone's (the zone is centred on the same
    // corner and painted UNDER the grip, so only its outer ring is live). The ring that
    // rotates is (handleRotate - handleResize) / 2 wide: 56px here, a comfortable grab. Both
    // are clamped to a fraction of the item's shorter edge at low zoom (see board/handles.js).
    handleResize: 32,
    handleRotate: 144,
    // Debug: tint every handle's grab area and grip so the geometry can be eyeballed. Applied
    // as data-debug-handles on <html> at boot (also on for a page opened with ?debugHandles,
    // which needs no rebuild); the stylesheet does the tinting.
    debugHandles: false,
};
