// Hide-for-recording: collapses rail, status strip, and toolbar to the screen edge, and
// slides them out again on pointer approach. State lives on #app as data-hidden / data-reveal.
const EDGE_ZONE = 24; // px from the rail's edge that reveals chrome while hidden

export class Hide {
  constructor(host) {
    this.host = host;
    this.app = document.getElementById('app');
    this.hidden = false;
    this.bind();
  }

  setHidden(v) {
    this.hidden = !!v;
    this.app.dataset.hidden = this.hidden ? '1' : '0';
    if (!this.hidden) this.app.dataset.reveal = '1';
    else delete this.app.dataset.reveal;
    this.host.emit('change');
  }

  toggle() { this.setHidden(!this.hidden); }

  bind() {
    // Reveal chrome while the pointer is within EDGE_ZONE of the rail's edge.
    this.app.addEventListener('pointermove', (e) => {
      if (!this.hidden) return;
      const side = this.host.store().board.railSide;
      const near = side === 'right' ? e.clientX > window.innerWidth - EDGE_ZONE : e.clientX < EDGE_ZONE;
      const top = e.clientY < EDGE_ZONE;
      if (near || top) this.app.dataset.reveal = '1';
      else delete this.app.dataset.reveal;
    });
    this.app.addEventListener('pointerleave', () => { if (this.hidden) delete this.app.dataset.reveal; });
  }
}
