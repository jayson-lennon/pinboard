// The e2e environment itself: what only a real worker can prove — that a project lands under
// this worktree's scratch root, never loose in the temp dir. The root's derivation and the
// sweep are unit-tested beside scripts/e2e-scratch.mjs; this is the one screen-side fact that
// they exist at all, which is where `pinboard.root` points and what the server writes there.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { test, expect } from './fixture.mjs';

test.describe('e2e scratch root', () => {
  test('a worker\'s project lives under this worktree\'s scratch root and the server writes its board there', async ({ page, pinboard }) => {
    // Given a seeded board and the page open over it
    pinboard.seedBoard([{ name: 'Tab 1' }]);
    await pinboard.openPage();

    // When the worker's project root is inspected
    const root = pinboard.root;

    // Then it is a run-* dir under <tmpdir>/pinboard-e2e/<worktree slug>/
    expect(root.startsWith(join(tmpdir(), 'pinboard-e2e'))).toBe(true);
    expect(root.split('/').at(-1).startsWith('run-')).toBe(true);
    // And the board the app loaded is on disk inside it
    expect(existsSync(join(root, 'board.json'))).toBe(true);
  });
});
