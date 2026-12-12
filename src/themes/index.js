// The themes slice: discovery, the 3-way mode, the toolbar controls, and the one place a
// theme/mode change lands — whether it came from the toolbar, a saved board.json on boot,
// or the OS flipping while in system mode. Not undoable (like railSide).
//
// Other slices learn of a change through host.onTheme(fn); the board redraws its grid and
// re-skins its views from it. This slice never reaches into the board or the shell.
import { Themes } from './themes.js';
import { ThemeControls } from './toggle.js';
import { DEFAULT_PALETTE } from '../core/palettes.js';

export function activate(host) {
  const store = host.store();
  const themes = new Themes([]);
  const controls = new ThemeControls({ onCycleMode: cycleMode, onPickTheme: pickTheme });

  // The two TextMate palettes documents are built for: the installed light theme's palette.json
  // and the installed dark theme's. This is the only place the pair is decided, and it asks the
  // theme folders — not the mode — for the colours; the mode is consulted only to pick which
  // theme of each half is installed, and as the fallback when a theme ships no palette.
  function palettePair() {
    const pick = (mode) => {
      const t = themes.resolve(mode, store.board.theme);
      return t?.palette || DEFAULT_PALETTE[mode];
    };
    return { light: pick('light'), dark: pick('dark') };
  }

  // The one place a change is announced. The toolbar controls and every subscribed slice
  // get the same facts: the theme on screen, its mode, the user's chosen mode, the palettes.
  function publish() {
    const theme = themes.get(themes.current) || { id: store.board.theme, mode: 'dark' };
    controls.render(theme.id, themes.mode, themes.ofMode(theme.mode));
    host.publishTheme(themes.current, theme.mode, themes.mode, palettePair());
  }

  // Apply a mode (keeping the saved theme when it fits) and remember what is on screen.
  // A saved theme that is not installed resolved to the fallback; write THAT back so
  // board.json never names a missing theme.
  async function applyThemeState(mode, preferred) {
    const theme = await themes.setMode(mode, preferred);
    if (!theme) return theme;
    store.board.theme = theme.id;
    store.board.mode = themes.mode;
    store.dirty = true;
    host.emit('change');
    return theme;
  }
  function cycleMode(mode) { applyThemeState(mode, store.board.theme).then(publish); }
  function pickTheme(id) { applyThemeState(store.board.mode, id).then(publish); }

  // A board that arrived from the leader carries its own theme and mode. Put them on screen
  // through the registry's own apply — the same call a click makes — but write nothing back
  // and emit nothing: those are an edit, and this page is only following. `apply` announces
  // through themes.onChange, so every slice hears it exactly as it hears a click.
  function adoptArrived() {
    const { theme, mode } = store.board;
    if (theme === themes.current && mode === themes.mode) return;
    themes.setMode(mode, theme).catch((e) => console.warn('pinboard: theme could not be applied:', e?.message || e));
  }
  store.on((kind) => { if (kind === 'change') adoptArrived(); });

  host.registerSlot('themes', (toolbar) => controls.mount(toolbar));

  // Boot: discover from build/themes/ (GET /themes — no manifest), apply the saved choice,
  // and arm the OS-scheme listener so 'system' tracks the OS live (Themes.onChange fires
  // on an OS flip; route it through the same publish).
  return Themes.discover().then((records) => {
    themes.themes = new Map(records.map((t) => [t.id, t]));
    themes.onChange = () => publish();
    return applyThemeState(store.board.mode, store.board.theme).then(publish).then(() => themes);
  });
}
