import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { excludeLoopState, findGate, loadGate } from '../gate/gate-config.mjs';

const ROOT = realpathSync(join(fileURLToPath(import.meta.url), '..', '..'));

let base, harness, repo, linked, unknown;
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const newRepo = (dir) => {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
  return dir;
};
const own = (dir, gate) => {
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'gate.json'), JSON.stringify(gate));
};

before(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'gatecfg-')));
  harness = join(base, 'harness');
  repo = newRepo(join(base, 'repo'));
  unknown = newRepo(join(base, 'unknown'));
  linked = join(base, 'elsewhere', 'wt');
  git(repo, 'worktree', 'add', '-q', linked, '-b', 'side');
  mkdirSync(join(harness, 'gates'), { recursive: true });
  cpSync(join(ROOT, 'gate'), join(harness, 'gate'), { recursive: true });
  copyFileSync(join(ROOT, 'run.mjs'), join(harness, 'run.mjs'));
  writeFileSync(join(harness, 'projects.json'), JSON.stringify({ projects: [{ id: 'app', checkouts: [repo] }] }));
  writeFileSync(join(harness, 'gates', 'app.json'), JSON.stringify({ steps: [{ name: 'held', run: 'echo "{harness}"; exit 1' }], local: ['.env.local'] }));
});
after(() => rmSync(base, { recursive: true, force: true }));

describe('gate resolver', () => {
  test('the harness gate is the fallback, with {harness} filled in', () => {
    const gate = loadGate(repo, { harness });
    assert.equal(gate.fromHarness, true);
    assert.equal(gate.config.steps[0].run, `echo "${harness.replaceAll('\\', '/')}"; exit 1`);
  });

  test('a linked worktree maps to its main checkout', () => {
    assert.equal(findGate(linked, { harness }).file, join(harness, 'gates', 'app.json'));
  });

  test('an unknown project has no gate', () => {
    assert.equal(findGate(unknown, { harness }), null);
    assert.equal(findGate(repo, { harness, registry: join(base, 'none.json') }), null);
  });

  test("the checkout's gate wins", () => {
    own(linked, { steps: [] });
    try {
      assert.deepEqual(findGate(linked, { harness }), { file: join(linked, '.claude', 'gate.json'), fromHarness: false });
    } finally {
      rmSync(join(linked, '.claude'), { recursive: true });
    }
  });

  test('loop start hides the loop state from git status, once', () => {
    const file = excludeLoopState(linked);
    assert.equal(excludeLoopState(repo), null);
    assert.equal(readFileSync(file, 'utf8').match(/^\.claude\/loop\/$/gm).length, 1);
    mkdirSync(join(repo, '.claude', 'loop'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'loop', 's.json'), '{}');
    assert.equal(git(repo, 'status', '--porcelain'), '');
  });
});
