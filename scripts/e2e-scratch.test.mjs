// The scratch root and its sweep, proved in Node. Each test builds its own fixture and
// removes it through the test context's `after` hook, so a FAILING assertion still cleans up
// — nothing is shared, so the randomized order cannot matter, and nothing leaks on red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { clean, makeRunDir, scratchRoot } from './e2e-scratch.mjs';

// A fresh dir directly under the OS temp dir — outside any git repo, which is what case 1
// needs: git walks UP from cwd, so a fixture under this worktree would find the repo.
// Registered for removal on `t`'s after-hook, so the test that leaks nothing is the test that
// fails too.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-scratch-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A scratch root holding `names` as subdirectories, under `base`.
function rootWith(base, slug, names) {
  const root = join(base, 'pinboard-e2e', slug);
  for (const n of names) mkdirSync(join(root, n), { recursive: true });
  return root;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// Resolve once `ps` lists `pid` with `marker` in its argv. A freshly spawned child can be
// mid-exec when the sweep's one `ps` runs — listed, but without its argv — so a test that
// sweeps the instant after spawn is racing the kernel. This waits on the condition the
// sweep actually depends on, bounded, so the test asserts the sweep, not the spawn.
function visibleToPs(pid, marker) {
  const deadline = Date.now() + 10000;
  return new Promise((resolve, reject) => {
    const poll = () => {
      let seen = false;
      try {
        const out = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        seen = out.split('\n').some((line) => { const m = line.trim().match(/^(\d+)\s+(.*)$/); return m && Number(m[1]) === pid && m[2].includes(marker); });
      } catch { /* ps unavailable: let the sweep's own null path handle it */ }
      if (seen) return resolve();
      if (Date.now() > deadline) return reject(new Error(`ps never listed ${pid} with ${marker}`));
      setTimeout(poll, 20);
    };
    poll();
  });
}

test('scratchRoot is <tmpdir>/pinboard-e2e/<basename of the repo root> when git cannot name a worktree', (t) => {
  // Given a directory outside any git repo, named like a worktree
  const base = fixture(t);
  const repoRoot = join(base, 'wt-a');
  mkdirSync(repoRoot);

  // When the scratch root is derived for it
  const root = scratchRoot(repoRoot);

  // Then it is the OS temp dir's pinboard-e2e/<basename>
  assert.equal(root, join(tmpdir(), 'pinboard-e2e', 'wt-a'));
});

test('clean removes only the run-* directories under the root', (t) => {
  // Given a scratch root holding two run-* dirs and one unrelated sibling
  const base = fixture(t);
  const root = rootWith(base, 'wt-a', ['run-1', 'run-2', 'keep']);

  // When the sweep runs over that root
  const result = clean('/nonexistent-repo', { root });

  // Then both run-* dirs are gone
  assert.equal(existsSync(join(root, 'run-1')), false);
  assert.equal(existsSync(join(root, 'run-2')), false);
  // And the sibling and the root itself remain
  assert.equal(existsSync(join(root, 'keep')), true);
  assert.equal(existsSync(root), true);
  assert.equal(result.removed, 2);
});

test('clean for one worktree leaves another worktree\'s run-* dir untouched', (t) => {
  // Given two scratch roots under one base, each holding a run-* dir
  const base = fixture(t);
  const a = rootWith(base, 'wt-a', ['run-a']);
  const b = rootWith(base, 'wt-b', ['run-b']);

  // When the sweep runs for wt-a only
  clean('/nonexistent-repo', { root: a });

  // Then wt-b's run-* dir is still there
  assert.equal(existsSync(join(b, 'run-b')), true);
});

test('clean kills a server whose argv names this root with -d and leaves a sibling without it alive', async (t) => {
  // Given a process whose argv carries `-d <root>/run-x`, beside a sibling whose does not.
  // The stand-in is a node process that sleeps: it must accept arbitrary argv, which GNU
  // `sleep` does not (it rejects `-d`), and the match token is the unique marker in its argv.
  const base = fixture(t);
  const root = rootWith(base, 'wt-a', ['run-x']);
  const MARKER = 'e2e-scratch-fake-server';
  const stray = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)', MARKER, '-d', join(root, 'run-x')], { stdio: 'ignore' });
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)', MARKER], { stdio: 'ignore' });
  // Both are killed on the way out whatever happens, and `exited` resolves on the child's exit
  // event: a killed-but-unreaped child still answers signal 0 and would read as alive.
  t.after(() => { for (const p of [stray, bystander]) { try { p.kill('SIGKILL'); } catch { /* already gone */ } } });
  const strayExited = new Promise((r) => stray.once('exit', r));
  await visibleToPs(stray.pid, MARKER);

  // When the sweep runs, matching the marker as the binary name
  const result = clean('/nonexistent-repo', { root, processToken: MARKER });

  // Then the flagged process is gone, the bystander is alive, and one was counted
  await strayExited;
  assert.equal(alive(bystander.pid), true);
  assert.equal(result.killed, 1);
});

test('makeRunDir creates a run- prefixed dir directly under the root', (t) => {
  // Given a scratch root that does not exist yet
  const base = fixture(t);
  const root = join(base, 'pinboard-e2e', 'wt-a');

  // When a run dir is made under it
  const dir = makeRunDir(root);

  // Then it is a directory named run-* directly under the root
  assert.equal(existsSync(dir), true);
  assert.ok(basename(dir).startsWith('run-'));
  assert.equal(dirname(dir), root);
});

// The profile sweep reaches into the real temp dir, so it is proved through
// `orphanedPlaywrightProfiles` directly with a fake process list: one profile is named in a
// live process's argv, one is not.
test('an orphaned Playwright profile is swept and a held one is left alone', async (t) => {
  // Given two playwright profile dirs in a temp dir, and a process list that names one of them
  const { orphanedPlaywrightProfiles } = await import('./e2e-scratch.mjs');
  const tmp = fixture(t);
  const held = join(tmp, 'playwright_chromiumdev_profile-HELD1');
  const orphan = join(tmp, 'playwright_chromiumdev_profile-ORPHAN');
  const other = join(tmp, 'playwright-transform-cache-0');
  for (const d of [held, orphan, other]) mkdirSync(d, { recursive: true });
  const procs = [{ pid: 1, args: `/usr/bin/chromium --user-data-dir=${held}/Default about:blank` }];

  // When the orphaned profiles are listed
  const found = orphanedPlaywrightProfiles(procs, tmp);

  // Then only the unheld profile is in the set
  assert.deepEqual(found, [orphan]);
});
