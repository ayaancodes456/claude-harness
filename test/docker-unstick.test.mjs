// Dry runs only: -Apply would quit the Docker Desktop of this computer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(fileURLToPath(new URL('..', import.meta.url)), 'tools', 'docker-unstick.ps1');
const run = (root) => {
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-LocalAppData', root], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
};

describe('docker-unstick dry run', { skip: process.platform !== 'win32' && 'Windows PowerShell only' }, () => {
  let tmp;
  before(() => { tmp = mkdtempSync(join(tmpdir(), 'unstick-')); });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test('plans a rename for each folder with socket files and changes nothing', () => {
    const root = join(tmp, 'full');
    for (const dir of [join(root, 'Docker', 'run'), join(root, 'docker-secrets-engine')]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'engine.sock'), '');
    }
    const taken = new Date().toLocaleDateString('sv').replaceAll('-', '');
    mkdirSync(join(root, 'Docker', `run.stale-${taken}`));
    const out = run(root);
    assert.match(out, new RegExp(`Rename .*Docker\\\\run to .*run\\.stale-${taken}-2`));
    assert.match(out, new RegExp(`docker-secrets-engine to .*docker-secrets-engine\\.stale-${taken}`));
    assert.match(out, /Nothing changed\. Run again with -Apply/);
    assert.ok(existsSync(join(root, 'Docker', 'run', 'engine.sock')));
    assert.deepEqual(readdirSync(root).sort(), ['Docker', 'docker-secrets-engine']);
  });

  test('does nothing when there is no socket file', () => {
    const root = join(tmp, 'empty');
    mkdirSync(join(root, 'Docker', 'run'), { recursive: true });
    assert.match(run(root), /Nothing to fix/);
  });
});
