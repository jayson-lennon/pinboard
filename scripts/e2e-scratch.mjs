// The e2e tier's scratch root, and the sweep that removes what a killed worker leaves.
//
// Every worker's project lives under ONE root per worktree: <tmpdir>/pinboard-e2e/<slug>/run-*.
// The slug is the worktree's directory name, so two checkouts of this repo never share a root
// and a sweep in one can never see the other's live project. A worker that exits normally
// removes its own project (e2e/fixture.mjs); one that is killed — Ctrl-C, a crash, SIGKILL —
// runs no teardown, and its project and server stay behind until `just e2e-clean` runs, which
// every recipe that starts Playwright does first.
//
// Run as a program (`node scripts/e2e-scratch.mjs --clean`) from the justfile; imported for
// `makeRunDir`/`scratchRoot` from e2e/harness.mjs. The one derivation of the root lives here.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The head every e2e scratch directory carries, under the OS temp dir.
const SCRATCH_HEAD = 'pinboard-e2e';
// The head every per-worker project carries under the worktree's root. The sweep keys on it,
// so a future non-scratch entry under the root has a name it can be excluded by.
const RUN_PREFIX = 'run-';
// How long a SIGTERMed server has to exit before it is SIGKILLed. jinn's recipe allows 0.5 s.
const TERM_GRACE_MS = 500;

// The worktree's scratch root: <tmpdir>/pinboard-e2e/<slug>. The slug is the basename of the
// worktree's top level (so `e2e-leak` and `pinboard` never collide); when git cannot answer —
// not a repo, no git — the basename of `repoRoot` stands in.
export function scratchRoot(repoRoot) {
  let slug;
  try {
    slug = basename(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    slug = basename(repoRoot);
  }
  return join(tmpdir(), SCRATCH_HEAD, slug);
}

// A fresh per-worker project dir under `root`: <root>/run-<rand>. The root is made on demand,
// since mkdtempSync needs its parent to exist.
export function makeRunDir(root) {
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, RUN_PREFIX));
}

// Whether `pid` is still running. signal 0 probes without delivering anything.
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// Parse `ps -eo pid=,args=` into [{ pid, args }]. Null when ps cannot be run, so the caller
// can skip the kill step rather than fail a run over it.
function listProcesses() {
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').flatMap((line) => {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      return m ? [{ pid: Number(m[1]), args: m[2] }] : [];
    });
  } catch {
    return null;
  }
}

// The servers of THIS root's projects: argv carries the token (the binary's name) AND the
// `-d <root>/run-` the harness passes. Matching on the full flag-plus-path — never the bare
// slug — is what keeps a process that merely mentions the root somewhere else out of the set.
function strayServers(procs, token, needle) {
  return procs.filter((p) => p.pid !== process.pid && p.args.includes(token) && p.args.includes(needle));
}

// SIGTERM each, give them TERM_GRACE_MS to exit, SIGKILL the survivors. Returns how many were
// signalled.
function killServers(servers) {
  for (const p of servers) { try { process.kill(p.pid, 'SIGTERM'); } catch { /* already gone */ } }
  const deadline = Date.now() + TERM_GRACE_MS;
  const stragglers = () => servers.filter((p) => alive(p.pid));
  while (stragglers().length > 0 && Date.now() < deadline) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  for (const p of stragglers()) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* already gone */ } }
  return servers.length;
}

// Every `run-*` directory directly under `root`, as full paths. One entry per name, so the
// removal is one exact path at a time and never a glob.
function runDirs(root) {
  return readdirSync(root)
    .filter((name) => name.startsWith(RUN_PREFIX))
    .map((name) => join(root, name))
    .filter((p) => statSync(p, { throwIfNoEntry: false })?.isDirectory());
}

// Remove each by its exact path; a failure on one is logged and the rest go on.
function removeDirs(dirs, log) {
  let removed = 0;
  for (const p of dirs) {
    try { rmSync(p, { recursive: true, force: true }); removed += 1; } catch (e) { log(`e2e-clean: could not remove ${p}: ${e.message}`); }
  }
  return removed;
}

// Playwright's own per-launch browser profiles, `playwright_chromiumdev_profile-*` in the
// shared temp dir. Playwright removes them when a worker exits; a worker that is SIGKILLed
// (Playwright's own 30 s interrupt window, then a hard kill) never gets to, and they are
// debris of a pinboard run even though pinboard's code did not make them. They are NOT under
// the worktree's root, so the slug cannot scope them: a live one is told apart by being held
// — its path is in a running browser's argv — and only an unheld one is removed. Since the
// sweep runs BEFORE Playwright starts, nothing of this run's exists yet; a concurrent run in
// another worktree keeps its live profiles by this rule. The transform cache is never touched.
const PLAYWRIGHT_PROFILE_PREFIX = 'playwright_chromiumdev_profile-';

export function orphanedPlaywrightProfiles(procs, tmp) {
  if (procs === null) return [];
  // A profile path appears in a browser's argv as a flag VALUE (`--user-data-dir=<p>` or
  // `--user-data-dir <p>`), so the test is "some argv contains this path", never "some token
  // starts with it" — the token starts with the flag name.
  const argvs = procs.map((p) => p.args);
  const held = (p) => argvs.some((a) => a.includes(p + '/') || a.endsWith(p));
  let names;
  try { names = readdirSync(tmp); } catch { return []; }
  return names
    .filter((n) => n.startsWith(PLAYWRIGHT_PROFILE_PREFIX))
    .map((n) => join(tmp, n))
    .filter((p) => statSync(p, { throwIfNoEntry: false })?.isDirectory())
    .filter((p) => !held(p));
}

// The sweep: this worktree's stray servers first (one holds its project as cwd, and a live one
// would re-create board.json mid-removal), then its `run-*` dirs, then Playwright's orphaned
// profiles. Best-effort throughout — a sweep must never be the reason a run fails. `root` is
// an override for the tests, so they can point the sweep at a fixture instead of the real
// scratch root.
export function clean(repoRoot, { log = () => {}, processToken = 'pinboard', root = null } = {}) {
  const procs = listProcesses();
  if (procs === null) log('e2e-clean: ps unavailable, skipping the server sweep');
  const target = root ?? scratchRoot(repoRoot);
  let killed = 0;
  let removed = 0;
  if (existsSync(target)) {
    const needle = `-d ${join(target, RUN_PREFIX)}`;
    killed = procs === null ? 0 : killServers(strayServers(procs, processToken, needle));
    removed = removeDirs(runDirs(target), log);
  }
  // The profiles are swept even when the worktree root is empty: a SIGKILLed worker can leave
  // a profile behind after its run-* dir was already cleaned by a later worker. Skipped under
  // the tests' `root` override, which must never reach into the real temp dir.
  if (root === null) removed += removeDirs(orphanedPlaywrightProfiles(procs, tmpdir()), log);
  return { killed, removed };
}

// The justfile's entry: `node scripts/e2e-scratch.mjs --clean`.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--clean')) {
  const repoRoot = join(fileURLToPath(import.meta.url), '..', '..');
  const { killed, removed } = clean(repoRoot, { log: (m) => console.error(m) });
  console.log(`e2e-clean: killed ${killed} server(s), removed ${removed} dir(s)`);
}
