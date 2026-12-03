// The importing indicator: one persistent element that says an import is running and how
// many are. It is NOT a toast — a toast is a 1.6-second message, wrong for a counter that
// must stay up for as long as the work does and tick down as files land. The shell owns
// the element; the import slice drives it through the 'importing' cell, the same edge it
// places items through 'add'.
//
// The cell exposes one function, begin(), which increments the count and returns a done()
// that decrements it. done() is idempotent so a try/finally and an explicit call can never
// double-decrement. At zero the element is hidden by a class, not removed: it is built once
// and toggled, so an import never costs an append.
//
// The spinner is CSS (a ::before on .importing.on); this module writes only text.
export const IMPORTING_ONE = 'Importing 1 item…';
export const importingText = (n) => (n === 1 ? IMPORTING_ONE : `Importing ${n} items…`);

export class Importing {
  constructor(host) {
    this.el = document.getElementById('importing');
    this.count = 0;
    this.host = host;
    host.registerCell('importing', { begin: () => this.begin() });
    // Render once so the element's state is this object's, not its markup's.
    this.render();
  }

  // One import has started. Returns the handle that says it has finished, however it
  // finished — success, failure, or a skipped file — so the count can never leak.
  begin() {
    this.count += 1;
    this.render();
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      this.end();
    };
  }

  end() {
    this.count = Math.max(0, this.count - 1);
    this.render();
  }

  render() {
    const on = this.count > 0;
    this.el.classList.toggle('on', on);
    this.el.textContent = on ? importingText(this.count) : '';
    // Screen readers hear the count change; sighted users see it.
    this.el.setAttribute('aria-hidden', on ? 'false' : 'true');
  }
}
