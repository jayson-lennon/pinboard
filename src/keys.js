// pinboard config values that are not key bindings.
export const CONFIG = {
  // Modifier that drops an item's pointer shield while held: 'alt' | 'ctrl' | 'shift' | 'meta'.
  // Alt is the default; some Wayland window managers grab Alt+drag (see README, "Interact").
  interactModifier: 'alt',
  // Palette shown in the toolbar. First entry is the default stroke color.
  palette: ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#32adee', '#4f8cff', '#af52de', '#ffffff', '#1b1d22'],
  defaultColor: '#ff3b30',
  defaultWidth: 4,
};

export const MOD_LABEL = { alt: 'Alt', ctrl: 'Ctrl', shift: 'Shift', meta: 'Meta' };
