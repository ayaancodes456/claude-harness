import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { redact } from '../cleanup.mjs';

const ROOT = realpathSync(join(fileURLToPath(import.meta.url), '..', '..'));
const COS = join(ROOT, 'cos.mjs');
const DAY = 86_400_000;
const NOW = new Date(Date.now() + 3 * DAY).toISOString();

const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

let tmp, repo, home, registry, processes;
const cleanup = (...args) => {
  const r = spawnSync(process.execPath, [COS, 'cleanup', '--json', '--now', NOW, '--registry', registry, '--processes', processes, ...args], { cwd: tmp, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const file = (path, text, ageDays) => {
  writeFileSync(path, text);
  const when = new Date(Date.parse(NOW) - ageDays * DAY);
  utimesSync(path, when, when);
};

before(() => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'clean-')));
  repo = join(tmp, 'repo');
  git(tmp, 'init', '-q', '-b', 'main', repo);
  writeFileSync(join(repo, 'a.txt'), 'a');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  for (const name of ['done', 'served', 'dirty']) git(repo, 'worktree', 'add', '-q', '-b', name, join(tmp, name));
  writeFileSync(join(tmp, 'dirty', 'scratch.txt'), 'x'.repeat(5000));
  mkdirSync(join(repo, '.claude', 'worktrees', 'orphan'), { recursive: true });
  writeFileSync(join(repo, '.claude', 'worktrees', 'orphan', 'big'), 'x'.repeat(100));
  // A junction (a symlink elsewhere) must not add the target to the size.
  symlinkSync(join(tmp, 'dirty'), join(repo, '.claude', 'worktrees', 'orphan', 'link'), 'junction');

  home = join(tmp, 'home');
  for (const dir of ['drafts', 'status', 'reports']) mkdirSync(join(home, dir), { recursive: true });
  file(join(home, 'board.md'), 'see drafts/named.md', 90);
  file(join(home, 'drafts', 'old.md'), 'old', 30);
  file(join(home, 'drafts', 'named.md'), 'named', 30);
  file(join(home, 'drafts', 'new.md'), 'new', 2);
  file(join(home, 'status', 'old.md'), 'old status', 30);
  file(join(home, 'reports', 'old.md'), 'old report', 30);

  registry = join(tmp, 'projects.json');
  writeFileSync(registry, JSON.stringify({ projects: [{ id: 'p', name: 'P', what: 'x', checkouts: [repo], home }] }));
  processes = join(tmp, 'processes.json');
  const proc = (pid, name, command, ports = []) => ({ pid, ppid: 1, name, command, started: new Date(Date.parse(NOW) - 5 * 3_600_000).toISOString(), ports });
  writeFileSync(processes, JSON.stringify([
    proc(11, 'node.exe', `node ${join(tmp, 'served', 'node_modules', 'next', 'dist', 'bin', 'next')} dev`, [3001]),
    proc(12, 'python.exe', 'python -m uvicorn app:app --api-key=abc123'),
    proc(13, 'python.exe', 'python other.py'),
    proc(14, 'node.exe', 'node tool.js'),
    proc(15, 'chrome.exe', 'chrome'),
  ]));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('cleanup', () => {
  test('secrets in command lines are hidden', () => {
    assert.equal(redact('node cos.mjs secrets --json'), 'node cos.mjs secrets --json');
    assert.equal(redact('curl -H "Authorization: Bearer abc"'), 'curl -H "Authorization: Bearer ***"');
    assert.equal(redact('x --token abc --password=p API_KEY="k" postgres://u:pw@host/db'), 'x --token *** --password=*** API_KEY="***" postgres://***@host/db');
  });

  test('a dry run sizes every folder, sorts worktrees and changes nothing', () => {
    const out = cleanup();
    const [c] = out.checkouts;
    const states = Object.fromEntries(c.worktrees.map((w) => [w.branch, w.state]));
    assert.deepEqual(states, { done: 'remove', served: 'keep', dirty: 'work' });
    assert.match(c.worktrees.find((w) => w.branch === 'served').why, /a process runs from it/);
    assert.equal(c.untracked[0].bytes, 100);
    assert.ok(c.worktrees.find((w) => w.branch === 'dirty').bytes > 5000);
    assert.equal(out.totalBytes, c.bytes + [...c.worktrees, ...c.untracked].reduce((a, w) => a + w.bytes, 0));
    assert.deepEqual(out.oldFiles.map((f) => f.path.slice(home.length + 1).replace(/\\/g, '/')), ['drafts/old.md', 'status/old.md']);
    assert.deepEqual(out.processes.list.map((p) => [p.pid, p.ports, p.ageHours]), [[11, [3001], 5], [12, [], 5]]);
    assert.ok(out.processes.list[1].command.endsWith('--api-key=***'));
    assert.equal(out.processes.other, 1);
    assert.ok(existsSync(join(tmp, 'done')) && existsSync(join(home, 'drafts', 'old.md')));
  });

  test('--apply removes only merged, idle worktrees and moves old files without overwriting', () => {
    const day = new Date(Date.parse(NOW)).toLocaleDateString('sv');
    const archive = join(home, 'archive', day, 'drafts');
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(archive, 'old.md'), 'earlier');
    const out = cleanup('--apply');
    assert.equal(out.done.removed.length, 1);
    assert.ok(!existsSync(join(tmp, 'done')));
    for (const keep of ['served', 'dirty']) assert.ok(existsSync(join(tmp, keep)), keep);
    assert.equal(readFileSync(join(archive, 'old.md'), 'utf8'), 'earlier');
    assert.equal(readFileSync(join(archive, 'old-2.md'), 'utf8'), 'old');
    assert.ok(existsSync(join(home, 'drafts', 'named.md')) && existsSync(join(home, 'reports', 'old.md')));
    git(repo, 'show-ref', '--verify', '--quiet', 'refs/heads/done');
    assert.equal(cleanup('--apply').done.moved.length, 0);
  });
});
