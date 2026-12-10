// The folder guard: the one place that decides whether this page still belongs to the
// project folder its server is serving.
//
// A page records the folder token its server reported at boot (the `x-pinboard-folder`
// header on `/ping`). Every later probe reports the folder again; the moment one differs,
// the page is stale — its board belongs to a folder the server no longer serves — and the
// guard latches: `token()` answers null for good, so nothing this page does can write into
// the new folder, and `onMismatch` fires once so the page can reload.
//
// Two signals feed it, and they do not mean the same thing:
//   observe(reported)  a probe's answer. Before the page has a token, the first folder it is
//                      told is ADOPTED (the boot ping failed but a later one answered, so
//                      this page belongs to whatever folder its server reports first).
//   refuse(reported)   the server refused a save naming this page's folder. The page and the
//                      server already disagreed about where its board belongs, so adoption
//                      would be wrong even before the page had a token: a refusal always
//                      makes the page stale, never anchored.
//
// A plain module like persist.js and heartbeat.js: the caller injects everything, and
// nothing here touches the DOM, so the state machine is unit-testable in Node.
export function installFolderGuard({ token = null, onMismatch = () => {} } = {}) {
  let current = token;
  let stale = false;

  function mismatch() {
    stale = true;
    current = null;
    onMismatch();
  }

  // Called with each `/ping` answer's folder (null when the probe carried none).
  function observe(reported) {
    if (stale || reported == null) return;
    if (current == null) { current = reported; return; }
    if (reported !== current) mismatch();
  }

  // Called with the folder a refused save's reply names. Always a mismatch: the save was
  // meant for a folder this server does not serve.
  function refuse() {
    if (stale) return;
    mismatch();
  }

  // The folder a save may name, or null when this page must not save: either no folder has
  // been reported yet, or the server has moved to another one.
  return { observe, refuse, token: () => current, stale: () => stale };
}
