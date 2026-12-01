// The rule for an item's chip-row capture controls, apart from the DOM so the unit tier can
// prove it: what to show is the TYPE's declaration applied to the item — the board never
// decides it, and never names a type. Returns { spinner, redo }: whether the capture spinner
// is shown and whether the re-download button is. A type with no capture control shows
// neither, whatever the item carries.
import { byName } from '../items/index.js';

export function captureControls(item) {
  const ctl = item && byName(item.type)?.chipControls?.capture;
  if (!ctl) return { spinner: false, redo: false };
  return {
    spinner: !!item.capturing && !!ctl.spinner(item),
    redo: !item.capturing && !!ctl.redo(item),
  };
}
