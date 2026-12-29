// A port pair for each worktree, so two sessions can run the app at once.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const SLOTS = 100;
const pair = (slot) => ({ frontend: 3100 + slot, backend: 8300 + slot });
const free = (port) => new Promise((done) => {
  const server = createServer();
  server.once('error', () => done(false));
  server.listen(port, () => server.close(() => done(true)));
});

/**
 * The pair of a worktree. The first call claims a slot, chosen by the path, and
 * later calls return it. A slot of a removed worktree is free again.
 * @param {string} worktree the worktree's root folder
 * @returns {Promise<{frontend: number, backend: number}>}
 */
export async function portsFor(worktree, dir = join(homedir(), '.claude', 'harness-gate', 'aker-ai-platform', 'ports')) {
  const me = process.platform === 'win32' ? resolve(worktree).toLowerCase() : resolve(worktree);
  const owner = (slot) => {
    try { return readFileSync(join(dir, String(slot)), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const slots = [...Array(SLOTS).keys()];
  const mine = slots.find((slot) => owner(slot) === me);
  if (mine !== undefined) return pair(mine);
  mkdirSync(dir, { recursive: true });
  const start = createHash('sha1').update(me).digest().readUInt32BE(0) % SLOTS;
  for (const step of slots) {
    const slot = (start + step) % SLOTS;
    const held = owner(slot);
    if (held !== null && existsSync(held)) continue;
    if (!(await free(pair(slot).frontend)) || !(await free(pair(slot).backend))) continue;
    try {
      writeFileSync(join(dir, String(slot)), me, { flag: held === null ? 'wx' : 'w' });
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
    return pair(slot);
  }
  throw new Error(`no free port pair: ${dir} holds ${SLOTS} slots`);
}
