// Toolbar slots. The shell owns the toolbar ELEMENT and nothing in it: a slice that wants
// toolbar controls registers a slot by name, and the shell calls mount(toolbarEl) with the
// toolbar's element. The shell never learns what a slot contains (no tool names, no theme
// modes). Slots render in registration order, separated by a rule.

export class Toolbar {
  constructor() {
    this.el = document.getElementById('toolbar');
    this._mounted = new Map(); // name -> what mount() returned
    // The toolbar's height is content-driven, and the rail must start below it: the two
    // share the top of the window and the toolbar is wide enough to reach the rail's top
    // row. So the toolbar publishes its bottom edge as --toolbar-b on #app, now and on
    // every later size change (a slot that grows, a theme's font metrics).
    this._publishBottom();
    new ResizeObserver(() => this._publishBottom()).observe(this.el);
  }

  _publishBottom() {
    document.getElementById('app').style.setProperty('--toolbar-b', `${this.el.getBoundingClientRect().bottom}px`);
  }

  // Render every slot host knows about, in registration order. Idempotent per name:
  // a slot already mounted is not mounted again.
  render(host) {
    for (const [name, mount] of host.slots()) {
      if (this._mounted.has(name)) continue;
      if (this._mounted.size) this.el.appendChild(sep());
      this._mounted.set(name, mount(this.el) ?? null);
    }
    this._publishBottom();
  }

  // The handle a slot's mount() returned, for the slice that registered it.
  handle(name) { return this._mounted.get(name); }
}

function sep() {
  const d = document.createElement('div');
  d.className = 'tool-sep';
  return d;
}
