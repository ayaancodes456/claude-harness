import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { portsFor } from '../skills/aker-verify/ports.mjs';

test('each worktree keeps its own port pair, and two never share one', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ports-'));
  try {
    const claims = join(base, 'ports');
    // More worktrees than a hash alone could keep apart.
    const trees = Array.from({ length: 40 }, (_, i) => join(base, `wt${i}`));
    for (const tree of trees) mkdirSync(tree);
    const first = [];
    for (const tree of trees) first.push(await portsFor(tree, claims));
    assert.equal(new Set(first.map((p) => p.frontend)).size, trees.length);
    assert.equal(new Set(first.map((p) => p.backend)).size, trees.length);
    assert.deepEqual(await portsFor(trees[7], claims), first[7]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
