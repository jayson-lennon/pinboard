// The scratch root and its sweep, proved in Node. Each test builds its own fixture and
// removes it in its own body — nothing is shared, so the randomized order cannot matter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { clean, makeRunDir, scratchRoot } from './e2e-scratch.mjs';

// A fresh dir directly under the OS temp dir — outside any git repo, which is what case 1
// needs: git walks UP from cwd, so a fixture under this worktree would find the repo.
function fixture() {
  return mkdtempSync(join(tmpdir(), 'e2e-scratch-test-'));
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

test('scratchRoot is <tmpdir>/pinboard-e2e/<basename of the repo root> when git cannot name a worktree', () => {
  // Given a directory outside any git repo, named like a worktree
  const base = fixture();
  const repoRoot = join(base, 'wt-a');
  mkdirSync(repoRoot);

  // When the scratch root is derived for it
  const root = scratchRoot(repoRoot);

  // Then it is the OS temp dir's pinboard-e2e/<basename>
  assert.equal(root, join(tmpdir(), 'pinboard-e2e', 'wt-a'));
  rmSync(base, { recursive: true, force: true });
});

test('clean removes only the run-* directories under the root', () => {
  // Given a scratch root holding two run-* dirs and one unrelated sibling
  const base = fixture();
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
  rmSync(base, { recursive: true, force: true });
});

test('clean for one worktree leaves another worktree\'s run-* dir untouched', () => {
  // Given two scratch roots under one base, each holding a run-* dir
  const base = fixture();
  const a = rootWith(base, 'wt-a', ['run-a']);
  const b = rootWith(base, 'wt-b', ['run-b']);

  // When the sweep runs for wt-a only
  clean('/nonexistent-repo', { root: a });

  // Then wt-b's run-* dir is still there
  assert.equal(existsSync(join(b, 'run-b')), true);
  rmSync(base, { recursive: true, force: true });
});

test('clean kills a server whose argv names this root with -d and leaves a sibling without it alive', async () => {
  // Given a process whose argv carries `-d <root>/run-x`, beside a sibling whose does not.
  // The stand-in is a node process that sleeps: it must accept arbitrary argv, which GNU
  // `sleep` does not (it rejects `-d`), and the match token is the unique marker in its argv.
  // `exited` resolves on the child's exit event, since a killed-but-unreaped child still
  // answers signal 0 and would read as alive.
  const base = fixture();
  const root = rootWith(base, 'wt-a', ['run-x']);
  const MARKER = 'e2e-scratch-fake-server';
  const stray = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)', MARKER, '-d', join(root, 'run-x')], { stdio: 'ignore' });
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)', MARKER], { stdio: 'ignore' });
  const strayExited = new Promise((r) => stray.once('exit', r));

  try {
    // When the sweep runs, matching the marker as the binary name
    const result = clean('/nonexistent-repo', { root, processToken: MARKER });

    // Then the flagged process is gone, the bystander is alive, and one was counted
    await strayExited;
    assert.equal(alive(bystander.pid), true);
    assert.equal(result.killed, 1);
  } finally {
    for (const p of [stray, bystander]) { try { p.kill('SIGKILL'); } catch { /* already gone */ } }
    rmSync(base, { recursive: true, force: true });
  }
});

test('makeRunDir creates a run- prefixed dir directly under the root', () => {
  // Given a scratch root that does not exist yet
  const base = fixture();
  const root = join(base, 'pinboard-e2e', 'wt-a');

  // When a run dir is made under it
  const dir = makeRunDir(root);

  // Then it is a directory named run-* directly under the root
  assert.equal(existsSync(dir), true);
  assert.ok(basename(dir).startsWith('run-'));
  assert.equal(dirname(dir), root);
  rmSync(base, { recursive: true, force: true });
});
