// Toasts: transient messages in a corner of the shell. The shell owns the toast area and
// installs itself as the host's shower, so any slice can `host.toast(text)`.
export class Toasts {
  constructor(host) {
    this.host = host;
    this.el = document.getElementById('toasts');
    host.setToast((msg) => this.show(msg));
  }

  show(msg, ms = 1600) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    this.el.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }
}
