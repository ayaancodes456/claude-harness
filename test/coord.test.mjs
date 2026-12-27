import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { harnessWorktrees, liveClaims, openLoops, recentClaims, renderCoord, sharedQueue } from '../coord.mjs';

test('recentClaims keeps claude and cos notes from the last 3 days only', () => {
  const text = ['- 2026-12-16 09:00 claude | shop | login bug', '- 2026-12-15 cos | harness | review', '- 2026-12-01 10:00 claude | old', '- 2026-12-16 | no session name', '| 12-16 | table row'].join('\n');
  assert.deepEqual(recentClaims(text, new Date('2026-12-16T12:00:00Z')), ['- 2026-12-16 09:00 claude | shop | login bug', '- 2026-12-15 cos | harness | review']);
});

test('CRLF, malformed notes and impossible dates do not stop the parse', () => {
  const now = new Date('2026-03-01T08:00:00Z');
  assert.equal(recentClaims('- 2026-03-01 cos | a\r\n- 2026-03-01 claude\r\n- 2026-03-01 claude | b\r\n', now).length, 3);
  for (const date of ['2026-02-29', '2026-02-29T06:00Z', '2026-03-01T25:10Z']) assert.deepEqual(recentClaims('- ' + date + ' cos | shop', now), []);
});

test('a claim lives 12 hours, renewal resets it, release ends it, a future line does not count', () => {
  const row = (hour, state = 'working') => `- 2026-12-20T${hour}:00:00Z cos | x:1 | claude/a | ${state}`;
  const now = new Date('2026-12-20T13:00:00Z');
  assert.equal(liveClaims(row('01'), now).length, 0);
  assert.equal(liveClaims(row('01') + '\n' + row('02'), now).length, 1);
  assert.equal(liveClaims(row('02') + '\n' + row('03', 'released'), now).length, 0);
  assert.equal(liveClaims(row('14'), now).length, 0);
});

test('openLoops lists recent unfinished loops and skips done, old, gone, pstack and broken files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coord-'));
  const loop = join(dir, '.claude', 'loop');
  mkdirSync(loop, { recursive: true });
  writeFileSync(join(loop, 'a.json'), JSON.stringify({ goal: 'fix login bug', dir: dir, started: '2026-12-15T10:00:00Z', done: false }));
  writeFileSync(join(loop, 'b.json'), JSON.stringify({ goal: 'finished', started: '2026-12-15T10:00:00Z', done: true }));
  writeFileSync(join(loop, 'd.json'), JSON.stringify({ goal: 'old', started: '2026-11-01T10:00:00Z', done: false }));
  writeFileSync(join(loop, 'e.json'), JSON.stringify({ goal: 'folder gone', dir: join(dir, 'gone'), started: '2026-12-15T10:00:00Z', done: false }));
  writeFileSync(join(loop, 'a.pstack.json'), '{}');
  writeFileSync(join(loop, 'c.json'), '{not json');
  assert.deepEqual(openLoops(dir, new Date('2026-12-16T12:00:00Z')).map((l) => l.goal), ['fix login bug']);
  assert.deepEqual(openLoops(join(dir, 'missing')), []);
});

test('harnessWorktrees keeps claude/ and task/ branches only', () => {
  const porcelain = 'worktree /a\nbranch refs/heads/main\n\nworktree /b\nbranch refs/heads/claude/coord-check\n\nworktree /d\nbranch refs/heads/task/x\n\nworktree /e\nbranch refs/heads/feature/y\n';
  assert.deepEqual(harnessWorktrees(porcelain).map((w) => w.branch), ['claude/coord-check', 'task/x']);
  assert.equal(harnessWorktrees(porcelain)[0].path, '/b');
});

test('renderCoord lists live claims, loops and worktrees, and says when open PRs could not be checked', () => {
  const out = renderCoord({
    live: [{ item: 'shop:pr-9', branch: 'claude/fix', time: '2026-12-20T02:00:00Z' }],
    claims: [],
    perProject: [{ id: 'shop', loops: [{ goal: 'g', dir: '/w' }], branches: ['task/x'] }],
    prs: null,
  });
  assert.match(out, /shop:pr-9 \| claude\/fix/);
  assert.match(out, /shop: loop "g" in \/w/);
  assert.match(out, /shop: task\/x/);
  assert.match(out, /Open PRs: not checked/);
});

function claimFixture(notes) {
  const dir = mkdtempSync(join(tmpdir(), 'claims-'));
  execFileSync('git', ['init', '-q', dir]);
  for (const script of ['claim.mjs', 'coord.mjs', 'run.mjs']) copyFileSync(new URL('../' + script, import.meta.url), join(dir, script));
  const file = join(dir, 'wiki/topics/owner-requests.md');
  if (notes !== undefined) {
    mkdirSync(join(dir, 'wiki/topics'), { recursive: true });
    writeFileSync(file, notes);
  }
  writeFileSync(join(dir, 'projects.json'), JSON.stringify({ projects: [{ id: 'shop', repos: ['example/store'] }] }));
  const run = (args, { cwd = dir, env = {} } = {}) => spawnSync(process.execPath, [join(dir, 'claim.mjs'), ...args], {
    cwd, encoding: 'utf8', timeout: 6000, env: { ...process.env, ...env },
  });
  return { dir, file, run };
}

const take = ['shop:pr-9', 'claude/fix'];

test('a second session cannot claim the same item or branch until release', () => {
  const { file, run } = claimFixture('old notes');
  assert.equal(run(take).status, 0, run(take).stderr);
  assert.equal(run(take).status, 0, 'the holder renews its claim');
  for (const [item, branch] of [['shop:pr-9', 'claude/other'], ['shop:pr/9', 'task/b'], ['shop:pr-#9', 'task/b'], ['shop:pull-9', 'task/b'], ['store:9', 'task/b'], ['shop:other', 'claude/FIX']]) {
    const refused = run([item, branch]);
    assert.equal(refused.status, 1, `${item} on ${branch}`);
    assert.match(refused.stderr, /Already claimed/);
  }
  assert.equal(run(['shop:10', 'claude/other', 'released']).status, 1);
  assert.equal(run([...take, 'released']).status, 0);
  assert.equal(run(['shop:9', 'claude/other']).status, 0);
  assert.ok(readFileSync(file, 'utf8').startsWith('old notes\n- '));
});

test('claim refuses a branch without a claude/ or task/ prefix and values that are not plain ASCII', () => {
  const { run } = claimFixture();
  for (const args of [['shop:1', 'main'], ['shop:1', '-claude/a'], ['shop:répair', 'claude/a'], ['shop:1', 'claude/a​b'], ['shop:1']]) {
    assert.equal(run(args).status, 1, JSON.stringify(args));
  }
});

test('the first claim makes the queue file when it is missing', () => {
  const { file, run } = claimFixture();
  assert.equal(existsSync(file), false);
  assert.equal(run(take).status, 0);
  assert.match(readFileSync(file, 'utf8'), /^- \S+ cos \| shop:pr-9 \| claude\/fix \| working\n$/);
});

test('a linked worktree writes to the main checkout queue', () => {
  const { dir, file, run } = claimFixture('');
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  const linked = join(dir, 'linked');
  git('worktree', 'add', '--detach', linked);
  assert.equal(run(take, { cwd: linked }).status, 0);
  assert.match(readFileSync(file, 'utf8'), /shop:pr-9/);
});

test('a second writer waits for the lock, then reports a busy queue', () => {
  const { dir, file, run } = claimFixture('');
  const db = new DatabaseSync(join(dir, '.git/claims.sqlite'));
  try {
    db.exec('BEGIN EXCLUSIVE');
    const result = run(take);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Queue busy/);
    assert.equal(readFileSync(file, 'utf8'), '');
  } finally {
    db.close();
  }
  assert.equal(run(take).status, 0);
});

test('inherited Git directory variables cannot redirect the queue', () => {
  const real = claimFixture('');
  const other = claimFixture('unrelated');
  const result = real.run(take, { env: { GIT_DIR: join(other.dir, '.git'), GIT_WORK_TREE: other.dir, GIT_COMMON_DIR: join(other.dir, '.git') } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(other.file, 'utf8'), 'unrelated');
  assert.match(readFileSync(real.file, 'utf8'), /shop:pr-9/);
});

test('claim diagnostics name a broken registry or SQLite database', () => {
  for (const broken of ['projects.json', '.git/claims.sqlite']) {
    const { dir, run } = claimFixture('');
    writeFileSync(join(dir, broken), 'not valid '.repeat(20));
    const r = run(take);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes(broken.split('/').at(-1)), r.stderr);
  }
});

test('coord can read the local queue outside Git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plain-'));
  assert.equal(sharedQueue(dir), join(dir, 'wiki/topics/owner-requests.md'));
});
