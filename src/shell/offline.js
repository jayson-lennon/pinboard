// The server-offline overlay: a full-screen backdrop with one line of text, raised by the
// heartbeat's offline edge and lowered by its online edge (app wires the two; see
// app/bootstrap.js). It is modal with NO escape — no close button, no outside-click, no
// key — because its whole purpose is to stop the user working on a board whose saves are
// failing. It lifts by itself when the server answers again.
//
// Pointer events need no handling: the backdrop covers everything at a z-index above the
// help popup and the toasts, so every click lands on it and goes no further. Keys are
// swallowed by app's dispatcher through the 'offline' cell, the same way 'helpOpen' is.
//
// The text is set through textContent and the backdrop is removed outright (not hidden) on
// hide, so nothing is left to intercept a click or take a tab stop.
export const OFFLINE_TEXT = 'Server offline. Restart pinboard server';

export class Offline {
  constructor(host) {
    this.host = host;
    this.app = document.getElementById('app');
    this.up = false;
    this.el = null;
    // Read by app's key dispatcher: while true, every key is swallowed. A getter, like
    // 'helpOpen', because the value changes at runtime.
    host.registerCell('offline', { get: () => this.up });
  }

  show() {
    if (this.up) return;
    const backdrop = document.createElement('div');
    backdrop.className = 'offline-backdrop';
    const panel = document.createElement('div');
    panel.className = 'offline-panel';
    panel.setAttribute('role', 'alert');
    panel.textContent = OFFLINE_TEXT;
    backdrop.appendChild(panel);
    this.app.appendChild(backdrop);
    this.el = backdrop;
    this.up = true;
  }

  hide() {
    if (!this.up) return;
    this.el.remove();
    this.el = null;
    this.up = false;
  }
}
