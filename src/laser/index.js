// The laser slice: a trailing pointer (a bright dot with a fading tail) that replaces the
// cursor while on, is drawn above every other layer, and never intercepts a click.
//
// It is a VIEW and nothing else: no store field, no history entry, no save. The slice reads
// the store only to learn when items were added or removed (it must re-attach its pointer
// listeners to new iframe documents). It names no tool, item type, or mode.
//
// Tracking inside iframes: a parent-level listener goes blind over an iframe, so the laser
// attaches a pointermove listener to each same-origin frame's OWN document (every frame
// pinboard embeds is same-origin). See laser.js for the attach/detach lifecycle.
import { Laser } from './laser.js';
import { bindBindings } from './keys.js';
import { mountLaserToolbar } from './toolbar.js';

export function activate(host) {
  const laser = new Laser(host);
  host.attachBindings(bindBindings(() => laser.toggle()));
  host.registerSlot('laser', (toolbar) => mountLaserToolbar(toolbar, {
    onToggle: () => laser.toggle(),
    onColor: (c) => laser.setColor(c),
  }));
  // The toolbar mounts after every slice has registered its slot (shell renders last); the
  // composition root hands the slot's handles back through attachUi() right after.
  laser.setOn(false);
  return laser;
}
