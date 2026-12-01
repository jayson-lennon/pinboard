// pinboard config values that are not key bindings.
export const CONFIG = {
    // Modifier that drops an item's pointer shield while held: 'alt' | 'ctrl' | 'shift' | 'meta'.
    // Alt is the default; some Wayland window managers grab Alt+drag (see README, "Interact").
    interactModifier: 'alt',
    // Palette shown in the toolbar. First entry is the default stroke color.
    palette: ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#32adee', '#4f8cff', '#af52de', '#ffffff', '#1b1d22'],
    defaultColor: '#ff3b30',
    defaultWidth: 4,
    // Rotation of the board grid, in degrees from horizontal (1–89). The lattice is symmetric
    // under 90° turns, so only one quadrant matters: 45 is the symmetric diamond, 35 and 55
    // lean 10° either way, 0/90 would be an unrotated grid (clamped to 1/89).
    gridAngle: 35,
    // How long one mouse-wheel zoom takes to reach its result, in ms. A notch is one large
    // step, so it is eased over this duration instead of landing at once; 0 lands it at once.
    zoomDuration: 150,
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

export const MOD_LABEL = { alt: 'Alt', ctrl: 'Ctrl', shift: 'Shift', meta: 'Meta' };
