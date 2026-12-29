import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  copyFileSync(join(ROOT, 'ready.mjs'), join(harness, 'ready.mjs'));
  copyFileSync(join(ROOT, 'extras.mjs'), join(harness, 'extras.mjs'));
  writeFileSync(join(harness, 'projects.json'), JSON.stringify({ projects: [{ id: 'app', checkouts: [repo] }] }));
  writeFileSync(join(harness, 'gates', 'app.json'), JSON.stringify({ steps: [{ name: 'held', run: 'echo "{harness}"; exit 1' }], local: ['.env.local'] }));
});
after(() => rmSync(base, { recursive: true, force: true }));

describe('gate resolver', () => {
  test('the harness gate is the fallback, with {harness} filled in', () => {
    const gate = loadGate(repo, { harness });
    assert.equal(gate.held, true);
    assert.equal(gate.config.steps[0].run, `echo "${harness.replaceAll('\\', '/')}"; exit 1`);
  });

  test('a linked worktree maps to its main checkout', () => {
    assert.equal(findGate(linked, { harness }).file, join(harness, 'gates', 'app.json'));
  });

  test('a folder inside a checkout maps to its project, as walls maps it (projectForFolder)', () => {
    const plain = join(base, 'plain');
    mkdirSync(join(plain, 'sub'), { recursive: true });
    const registry = join(base, 'plain.json');
    const listed = process.platform === 'win32' ? plain.toUpperCase() : plain;
    writeFileSync(registry, JSON.stringify({ projects: [{ id: 'app', checkouts: [listed] }] }));
    assert.equal(findGate(join(plain, 'sub'), { harness, registry })?.file, join(harness, 'gates', 'app.json'));
  });

  test('an unknown project has no gate', () => {
    assert.equal(findGate(unknown, { harness }), null);
    assert.equal(findGate(repo, { harness, registry: join(base, 'none.json') }), null);
  });

  test("the checkout's gate wins", () => {
    own(linked, { steps: [] });
    try {
      assert.deepEqual(findGate(linked, { harness }), { file: join(linked, '.claude', 'gate.json'), held: false });
    } finally {
      rmSync(join(linked, '.claude'), { recursive: true });
    }
  });

  test('the Stop hook runs a harness gate in a worktree', () => {
    mkdirSync(join(repo, '.claude', 'loop'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'loop', 's1.json'), JSON.stringify({ goal: 'g', dir: linked, attempts: 0 }));
    const r = spawnSync(process.execPath, [join(harness, 'gate', 'qa-gate.mjs')], { input: JSON.stringify({ session_id: 's1', cwd: linked }), encoding: 'utf8' });
    assert.match(JSON.parse(r.stdout).reason, /"held" failed/);
  });

  test('loop start hides the loop state from git status, once', () => {
    const file = excludeLoopState(linked);
    assert.equal(excludeLoopState(repo), null);
    assert.equal(readFileSync(file, 'utf8').match(/^\.claude\/loop\/$/gm).length, 1);
    mkdirSync(join(repo, '.claude', 'loop'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'loop', 's.json'), '{}');
    assert.equal(git(repo, 'status', '--porcelain'), '');
  });

  test('until-ready on starts from a harness gate in a worktree', () => {
    const r = spawnSync(process.execPath, [join(harness, 'gate', 'until-ready.mjs'), 'on', 'goal'], { cwd: linked, env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's2' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Gate held outside the repo/);
    assert.ok(existsSync(join(repo, '.claude', 'loop', 's2.json')));
    assert.equal(git(repo, 'status', '--porcelain'), '');
  });

  test('until-ready on starts the gate "prepare" command in the background', async () => {
    const done = join(base, 'prepared');
    own(linked, { prepare: `echo ready > "${done.replaceAll('\\', '/')}"`, steps: [] });
    try {
      const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's3', HARNESS_QUEUE_DIR: join(base, 'queue'), HARNESS_QUEUE_HELD: '' };
      const r = spawnSync(process.execPath, [join(harness, 'gate', 'until-ready.mjs'), 'on', 'goal'], { cwd: linked, env, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      for (let i = 0; i < 100 && !existsSync(done); i++) await new Promise((ok) => setTimeout(ok, 100));
      assert.ok(existsSync(done));
    } finally {
      rmSync(join(linked, '.claude'), { recursive: true });
    }
  });

  test("worktree.sh reads the gate's local files", () => {
    writeFileSync(join(repo, '.env.local'), 'x');
    const r = spawnSync('sh', [join(harness, 'gate', 'worktree.sh').replaceAll('\\', '/'), 'setup'], { cwd: linked, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(linked, '.env.local')));
  });
});

describe('extras folders', () => {
  const extrasRegistry = (extras) => {
    const registry = join(base, `extras-${extras.length}.json`);
    writeFileSync(registry, JSON.stringify({ extras, projects: [{ id: 'private-app', checkouts: [repo] }] }));
    return registry;
  };
  const extra = () => {
    const dir = join(base, 'extra');
    mkdirSync(join(dir, 'gates'), { recursive: true });
    writeFileSync(join(dir, 'gates', 'private-app.json'), JSON.stringify({ steps: [{ name: 'x', run: 'node "{here}/x.mjs" "{harness}"' }] }));
    return dir;
  };

  test('an extras folder can hold the gate, with {here} as its gates folder', () => {
    const dir = extra();
    const gate = loadGate(repo, { harness, registry: extrasRegistry([dir]) });
    assert.equal(gate.file, join(dir, 'gates', 'private-app.json'));
    const slash = (p) => p.replaceAll('\\', '/');
    assert.equal(gate.config.steps[0].run, `node "${slash(join(dir, 'gates'))}/x.mjs" "${slash(harness)}"`);
  });

  test('a listed extras folder that does not exist is skipped', () => {
    assert.equal(findGate(repo, { harness, registry: extrasRegistry([join(base, 'gone')]) }), null);
  });

  test('a harness gate wins over an extras gate with the same id', () => {
    const registry = extrasRegistry([extra()]);
    const mine = join(harness, 'gates', 'private-app.json');
    mkdirSync(join(harness, 'gates'), { recursive: true });
    writeFileSync(mine, JSON.stringify({ steps: [] }));
    try {
      assert.equal(findGate(repo, { harness, registry }).file, mine);
    } finally {
      rmSync(mine);
    }
  });

  test('extras that is not a list of folders fails with a message that names it', () => {
    const registry = join(base, 'extras-bad.json');
    writeFileSync(registry, JSON.stringify({ extras: '~/x', projects: [{ id: 'private-app', checkouts: [repo] }] }));
    assert.throws(() => findGate(repo, { harness, registry }), /"extras" must be a list of folders/);
  });
});

test('cos status shows a gate for a project whose gate an extras folder holds', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gatecos-')));
  try {
    const app = newRepo(join(dir, 'app'));
    mkdirSync(join(dir, 'extra', 'gates'), { recursive: true });
    writeFileSync(join(dir, 'extra', 'gates', 'private-app.json'), JSON.stringify({ steps: [] }));
    const registry = join(dir, 'projects.json');
    writeFileSync(registry, JSON.stringify({ extras: ['extra'], projects: [{ id: 'private-app', name: 'A', checkouts: [app] }] }));
    const r = spawnSync(process.execPath, [join(ROOT, 'cos.mjs'), 'status', '--no-gh', '--registry', registry], { encoding: 'utf8' });
    assert.match(r.stdout, /gate yes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
