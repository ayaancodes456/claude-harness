import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, sep } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { removeWorktree, worktreeStates } from '../worktrees.mjs';

const ROOT = realpathSync(join(fileURLToPath(import.meta.url), '..', '..'));
const COS = join(ROOT, 'cos.mjs');
const LATER = new Date(Date.now() + 3 * 86_400_000).toISOString();

const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const cos = (args, registry) => spawnSync('node', [COS, ...args, '--registry', registry], { encoding: 'utf8', env: { ...process.env, COS_UPTIME_SEC: '0', COS_TEST_FLAGS: '1' } });

let tmp, repo, registry, noProcesses;
before(() => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'wt-')));
  repo = join(tmp, 'repo');
  git(tmp, 'init', '-b', 'main', repo);
  writeFileSync(join(repo, 'a.txt'), 'a');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'init');
  const add = (name, commit) => {
    git(repo, 'worktree', 'add', '-b', name, join(tmp, name));
    if (commit) {
      writeFileSync(join(tmp, name, `${name}.txt`), name);
      git(join(tmp, name), 'add', '-A');
      git(join(tmp, name), 'commit', '-m', name);
    }
  };
  add('merged-clean', false);
  add('merged-dirty', false);
  writeFileSync(join(tmp, 'merged-dirty', 'scratch.txt'), 'x');
  add('has-work', true);
  add('fresh', false);
  add('squashed', true);
  git(repo, 'merge', '--squash', 'squashed');
  git(repo, 'commit', '-m', 'squash squashed');
  registry = join(tmp, 'projects.json');
  noProcesses = join(tmp, 'processes.json');
  writeFileSync(noProcesses, '[]');
  writeFileSync(registry, JSON.stringify({ projects: [{ id: 'p', name: 'P', what: 'x', checkouts: [repo] }] }));
});
after(() => {
  spawnSync('git', ['worktree', 'prune'], { cwd: repo });
  rmSync(tmp, { recursive: true, force: true });
});

describe('worktrees', () => {
  test('lists only merged, clean worktrees older than a day and removes nothing without --remove', () => {
    const listed = (...args) => {
      const r = cos(['worktrees', '--json', '--processes', noProcesses, ...args], registry);
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    assert.deepEqual(listed().stale, []);
    const out = listed('--now', LATER);
    assert.equal(out.total, 5);
    assert.deepEqual(out.stale.map((w) => w.branch).sort(), ['fresh', 'merged-clean', 'squashed']);
    assert.ok(existsSync(join(tmp, 'merged-clean')));
  });
});

describe('processes that use a worktree', () => {
  const stateWith = (...processes) => worktreeStates([{ id: 'p', checkouts: [repo] }], { now: Date.parse(LATER), processes }).find((w) => w.branch === 'merged-clean');
  const proc = (pid, more) => ({ pid, ppid: 1, name: 'x.exe', command: 'x', started: LATER, ports: [], ...more });

  test('a process that works in a worktree, runs a program from it or names it on its command line holds it', () => {
    const wt = join(tmp, 'merged-clean');
    assert.equal(stateWith().state, 'stale');
    for (const p of [
      proc(21, { name: 'bash.exe', cwd: `${wt}${sep}` }),
      proc(22, { exe: join(wt, 'node_modules', '.bin', 'tool.exe') }),
      proc(23, { name: 'code.exe', command: `code ${wt}` }),
      proc(24, { command: `cmd /c "cd /d ${wt}"` }),
    ]) {
      const w = stateWith(p);
      assert.equal(w.state, 'keep');
      assert.equal(w.why, `in use by ${p.name} pid ${p.pid}`);
    }
  });

  test('a process that names the worktree by a path relative to its working folder holds it', () => {
    assert.equal(stateWith(proc(31, { name: 'node.exe', command: 'node -e "setInterval(() => {})" merged-clean', cwd: `${tmp}${sep}` })).why, 'in use by node.exe pid 31');
    assert.equal(stateWith(proc(32, { command: 'node x.mjs merged-clean', cwd: repo })).state, 'stale');
  });

  test('a process that names another folder with the same start does not hold it', () => {
    const wt = join(tmp, 'merged-clean');
    assert.equal(stateWith(proc(25, { command: `code ${wt}-copy ${wt}.bak`, cwd: tmp })).state, 'stale');
  });

  test('this process and the shells that started it hold a worktree only with a path below it', () => {
    const wt = join(tmp, 'merged-clean');
    const self = proc(process.pid, { ppid: 40, command: `node cos.mjs worktrees --remove ${wt}`, started: '2026-01-02T00:00:00Z' });
    const shell = proc(40, { name: 'bash.exe', command: `bash -c "node cos.mjs worktrees --remove ${wt}"`, started: '2026-01-01T00:00:00Z' });
    assert.equal(stateWith(self, shell).state, 'stale');
    assert.equal(stateWith(self, { ...shell, command: `node ${join(wt, 'x.mjs')}` }).why, 'in use by bash.exe pid 40');
    // A process that started after this one is not its parent: the pid was used again.
    assert.equal(stateWith(self, { ...shell, started: '2026-01-03T00:00:00Z' }).why, 'in use by bash.exe pid 40');
  });

  test('a command line that names the worktree in the Git Bash form holds it', { skip: process.platform !== 'win32' && 'Git Bash runs on Windows only' }, () => {
    const msys = join(tmp, 'merged-clean').replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    assert.equal(stateWith(proc(26, { command: `bash -c 'cd ${msys}'` })).state, 'keep');
  });

  test('a process that names the worktree by its 8.3 short name holds it', { skip: process.platform !== 'win32' && '8.3 short names are a Windows thing' }, (t) => {
    const wt = join(tmp, 'merged-clean');
    const short = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${wt}').ShortPath`], { encoding: 'utf8' }).stdout.trim();
    if (!short || short.toLowerCase() === wt.toLowerCase()) return t.skip('this volume makes no 8.3 short names');
    for (const p of [proc(33, { command: `code ${short}` }), proc(34, { command: `node "${join(short, 'a.txt')}"` }), proc(35, { name: 'bash.exe', cwd: short })]) assert.equal(stateWith(p).why, `in use by ${p.name} pid ${p.pid}`, short);
  });

  test('the list names each shell whose working folder could not be read', () => {
    const list = join(tmp, 'unread.json');
    writeFileSync(list, JSON.stringify([proc(27, { name: 'bash.exe', cwd: null }), proc(28, { name: 'pwsh.exe', cwd: null }), proc(29, { name: 'node.exe', cwd: null }), proc(30, { name: 'bash.exe' })]));
    const note = 'The working folder of 2 shells could not be read (bash.exe pid 27, pwsh.exe pid 28). Close each one that sits in a worktree before a removal.';
    assert.equal(JSON.parse(cos(['worktrees', '--json', '--now', LATER, '--processes', list], registry).stdout).unreadShells, note);
    const text = cos(['worktrees', '--now', LATER, '--processes', list], registry).stdout;
    assert.ok(text.includes(note));
    assert.match(text, /The checks do not see all of them, for example a PowerShell 5\.1 window that went into it with cd or Set-Location, or a file watcher\./);
    assert.equal(JSON.parse(cos(['worktrees', '--json', '--now', LATER, '--processes', noProcesses], registry).stdout).unreadShells, null);
  });
});

describe('worktrees --remove and compact status', () => {
  test('status counts worktrees and names only those with open work; --full lists all', () => {
    const compact = cos(['status', '--no-gh'], registry).stdout;
    assert.match(compact, /worktrees: 5, 2 with open work \(has-work 1 unmerged, merged-dirty 1 uncommitted\)/);
    assert.ok(!compact.includes('merged-clean'));
    const full = cos(['status', '--no-gh', '--full'], registry).stdout;
    assert.ok(full.includes('merged-clean') && full.includes('fresh'));
  });

  test('--remove with paths removes only those, and only when stale', () => {
    const r = cos(['worktrees', '--remove', join(tmp, 'merged-clean'), join(tmp, 'has-work'), join(tmp, 'nowhere'), '--now', LATER, '--processes', noProcesses], registry);
    assert.match(r.stdout, /Removed 1 of 3/);
    assert.match(r.stdout, /not removed: .*has-work \(1 unmerged\)/);
    assert.match(r.stdout, /not removed: .*nowhere \(not a linked worktree of a project\)/);
    assert.ok(!existsSync(join(tmp, 'merged-clean')));
    for (const keep of ['squashed', 'fresh', 'has-work']) assert.ok(existsSync(join(tmp, keep)), keep);
  });

  test('--remove refuses a --now that is not a time', () => {
    const r = cos(['worktrees', '--remove', '--now', 'later', '--processes', noProcesses], registry);
    assert.equal(r.status, 2);
    for (const keep of ['squashed', 'fresh']) assert.ok(existsSync(join(tmp, keep)), keep);
  });

  test('--remove refuses the test flags --processes and --now outside a test run, also under node --test', () => {
    for (const extra of [['--now', LATER], ['--processes', noProcesses], ['--now', LATER, '--processes', noProcesses]]) {
      const r = spawnSync(process.execPath, [COS, 'worktrees', '--remove', join(tmp, 'fresh'), ...extra, '--registry', registry], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8', COS_UPTIME_SEC: '0' } });
      assert.equal(r.status, 2, extra.join(' '));
      assert.match(r.stderr, /--processes and --now are for tests only/);
      assert.ok(existsSync(join(tmp, 'fresh')), extra.join(' '));
    }
  });

  test('--remove with no paths removes nothing: the owner names the paths', () => {
    const r = cos(['worktrees', '--remove', '--now', LATER, '--processes', noProcesses], registry);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--remove needs the paths of the worktrees that the owner said yes to/);
    for (const keep of ['squashed', 'fresh', 'merged-dirty', 'has-work']) assert.ok(existsSync(join(tmp, keep)), keep);
  });
});

// Stands in for PowerShell's process list on Windows and for ps elsewhere. Its parent is the cos process.
const FAKE_PROCESSES = `#!/usr/bin/env node
const mode = process.env.FAKE_PROCESSES;
const rows = mode === 'empty' ? [] : [{ pid: mode === 'stranger' ? 1 : process.ppid, ppid: 1, name: 'node', command: 'node cos.mjs worktrees' }];
if (mode === 'stderr') process.stderr.write('Get-CimInstance : Invalid class\\n');
if (process.argv[1].split(/[\\\\/]/).pop() === 'ps') for (const r of rows) console.log(\`\${r.pid} \${r.ppid} Mon Dec 28 10:00:00 2026 \${r.command}\`);
else console.log(JSON.stringify(rows));
`;

describe('worktrees --remove reads the process list', () => {
  const removeWith = (mode, path) => {
    const bin = join(tmp, 'bin');
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, process.platform === 'win32' ? 'powershell' : 'ps');
    writeFileSync(fake, FAKE_PROCESSES);
    chmodSync(fake, 0o755);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
    return spawnSync(process.execPath, [COS, 'worktrees', '--remove', path, '--now', LATER, '--registry', registry], { encoding: 'utf8', env: { ...env, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_PROCESSES: mode, COS_UPTIME_SEC: '0', COS_TEST_FLAGS: '1' } });
  };

  test('removes nothing when the list is empty, has errors or lacks this process', () => {
    const idle = join(tmp, 'idle');
    git(repo, 'worktree', 'add', '-b', 'idle', idle);
    for (const mode of ['empty', 'stderr', 'stranger']) {
      const r = removeWith(mode, idle);
      assert.match(r.stdout, /not removed: .*idle \(the process list failed\)/, mode);
      assert.ok(existsSync(join(idle, 'a.txt')), mode);
    }
    assert.match(removeWith('good', idle).stdout, /Removed 1 of 1/);
    assert.ok(!existsSync(idle));
  });
});

describe('removeWorktree', () => {
  test('inspects the worktree again right before it removes it', () => {
    const projects = [{ id: 'p', checkouts: [repo] }];
    const opts = { projects, now: Date.parse(LATER), listProcesses: () => [] };
    const late = join(tmp, 'late');
    git(repo, 'worktree', 'add', '-b', 'late', late);
    const listed = worktreeStates(projects, { ...opts, processes: [] }).find((w) => w.branch === 'late');
    assert.equal(listed.state, 'stale');
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '.env*\n');
    writeFileSync(join(late, '.env.local'), 'KEY=1');
    const r = removeWorktree(repo, listed.path, opts);
    assert.equal(r.ok, false);
    assert.match(r.out, /1 ignored files git would delete \(\.env\.local\)/);
    assert.ok(existsSync(join(late, '.env.local')));
  });

  test('a detached HEAD is stale only when a remote-tracking branch holds its commit', () => {
    const path = join(tmp, 'detached');
    git(repo, 'worktree', 'add', '--detach', path);
    writeFileSync(join(path, 'work.md'), 'unpushed');
    git(path, 'add', 'work.md');
    git(path, 'commit', '-m', 'work on a detached HEAD');
    // The commit is now only in this worktree's HEAD reflog.
    git(path, 'checkout', '--detach', 'main');
    const state = () => worktreeStates([{ id: 'p', checkouts: [repo] }], { now: Date.parse(LATER), processes: [] }).find((w) => w.path.endsWith(`${sep}detached`));
    assert.deepEqual(state(), { ...state(), state: 'keep', why: 'detached HEAD on no remote-tracking branch' });
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
    try {
      assert.deepEqual(state(), { ...state(), state: 'stale', why: 'detached HEAD is merged' });
    } finally {
      git(repo, 'update-ref', '-d', 'refs/remotes/origin/main');
    }
  });

  test('a per-worktree ref is the owner\'s: it may hold the only way back to a commit', () => {
    const path = join(tmp, 'own-ref');
    git(repo, 'worktree', 'add', '-b', 'own-ref', path);
    const state = () => worktreeStates([{ id: 'p', checkouts: [repo] }], { now: Date.parse(LATER), processes: [] }).find((w) => w.branch === 'own-ref');
    assert.equal(state().state, 'stale');
    for (const ref of ['refs/worktree/keep', 'refs/bisect/bad']) {
      git(path, 'update-ref', ref, git(path, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'only here'));
      assert.deepEqual(state(), { ...state(), state: 'work', why: `1 per-worktree refs git would delete (${ref})` });
      git(path, 'update-ref', '-d', ref);
    }
  });

  test('a worktree with a stopped rebase --autostash is the owner\'s, and --remove keeps it and the edit', () => {
    const path = join(tmp, 'rebasing');
    git(repo, 'worktree', 'add', '-b', 'rebasing', path);
    writeFileSync(join(path, 'r.txt'), 'r');
    git(path, 'add', 'r.txt');
    git(path, 'commit', '-m', 'r');
    writeFileSync(join(path, 'a.txt'), 'the owner\'s edit');
    git(path, '-c', 'sequence.editor=sed -i -e s/^pick/edit/', 'rebase', '-i', '--autostash', 'HEAD~1');
    assert.equal(git(path, 'status', '--porcelain'), '', 'the autostash leaves a clean tree');
    const projects = [{ id: 'p', checkouts: [repo] }];
    const [w] = worktreeStates(projects, { now: Date.parse(LATER), processes: [] }).filter((x) => x.path.endsWith(`${sep}rebasing`));
    assert.equal(w.state, 'work');
    assert.match(w.why, /an operation in progress \(rebase-merge\)/);
    assert.equal(removeWorktree(repo, path, { projects, now: Date.parse(LATER), listProcesses: () => [] }).ok, false);
    git(path, 'rebase', '--continue');
    assert.equal(readFileSync(join(path, 'a.txt'), 'utf8'), 'the owner\'s edit', 'the edit comes back');
  });

  test('a worktree with a stopped merge --squash --autostash is the owner\'s: the edit is only in MERGE_AUTOSTASH', () => {
    const path = join(tmp, 'squashing');
    git(repo, 'worktree', 'add', '-b', 'squashing', path);
    git(path, 'branch', 'side');
    writeFileSync(join(path, 'c.txt'), 'ours');
    git(path, 'add', 'c.txt');
    git(path, 'commit', '-m', 'ours');
    git(path, 'switch', 'side');
    writeFileSync(join(path, 'c.txt'), 'theirs');
    git(path, 'add', 'c.txt');
    git(path, 'commit', '-m', 'theirs');
    git(path, 'switch', 'squashing');
    writeFileSync(join(path, 'a.txt'), 'the owner\'s edit');
    assert.throws(() => git(path, 'merge', '--squash', '--autostash', 'side'), 'the merge stops on the conflict');
    writeFileSync(join(path, 'c.txt'), 'ours');
    git(path, 'add', 'c.txt');
    assert.equal(git(path, 'status', '--porcelain'), '', 'resolved to ours, the tree is clean');
    const projects = [{ id: 'p', checkouts: [repo] }];
    const [w] = worktreeStates(projects, { now: Date.parse(LATER), processes: [] }).filter((x) => x.path.endsWith(`${sep}squashing`));
    assert.equal(w.state, 'work');
    assert.match(w.why, /an operation in progress \(MERGE_AUTOSTASH\)/);
    assert.equal(removeWorktree(repo, path, { projects, now: Date.parse(LATER), listProcesses: () => [] }).ok, false);
  });

  test('a worktree whose refs git cannot read is the owner\'s', () => {
    const main = join(tmp, 'broken-refs');
    git(tmp, 'init', '-b', 'main', main);
    git(main, 'commit', '--allow-empty', '-m', 'init');
    const path = join(tmp, 'broken-refs-wt');
    git(main, 'worktree', 'add', '-b', 'wt', path);
    writeFileSync(join(main, '.git', 'packed-refs'), '# pack-refs with: peeled fully-peeled sorted \nnot a ref line\n');
    const [w] = worktreeStates([{ id: 'b', checkouts: [main] }], { now: Date.parse(LATER), processes: [] }).filter((x) => x.path.endsWith(`${sep}broken-refs-wt`));
    assert.equal(w.state, 'work');
    assert.match(w.why, /git could not list its per-worktree refs/);
  });

  test('names a worktree that git leaves on disk with no error as half removed', { skip: process.platform !== 'win32' && 'git for Windows only' }, () => {
    const left = join(tmp, 'left');
    git(repo, 'worktree', 'add', '-b', 'left', left);
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '.env*\nnode_modules/\n');
    const outside = join(tmp, 'left-outside');
    mkdirSync(outside);
    mkdirSync(join(left, 'node_modules'));
    symlinkSync(outside, join(left, 'node_modules', 'link'), 'junction');
    const r = removeWorktree(repo, left, { projects: [{ id: 'p', checkouts: [repo] }], now: Date.parse(LATER), listProcesses: () => [] });
    assert.ok(existsSync(left));
    assert.equal(r.ok, false);
    assert.equal(r.half, true, r.out);
    assert.match(r.out, /git reported no error\. Left: the folder/);
  });

  test('names a half-removed worktree, what git said and what is left, and gives no delete command', { skip: process.platform !== 'win32' && process.getuid() === 0 && 'root deletes any file' }, async () => {
    const half = join(tmp, 'half');
    git(repo, 'worktree', 'add', '-b', 'half', half);
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '.env*\nnode_modules/\n');
    const bin = join(half, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    let holder;
    if (process.platform === 'win32') {
      // Windows renames the folder of a running program, but deletes none of its files.
      copyFileSync(process.execPath, join(bin, 'tool.exe'));
      holder = spawn(join(bin, 'tool.exe'), ['-e', 'setInterval(() => {}, 1000)'], { cwd: tmp, stdio: 'ignore' });
      await once(holder, 'spawn');
    } else {
      writeFileSync(join(bin, 'tool'), '');
      chmodSync(bin, 0o555);
    }
    try {
      const r = removeWorktree(repo, half, { projects: [{ id: 'p', checkouts: [repo] }], now: Date.parse(LATER), listProcesses: () => [] });
      assert.equal(r.ok, false);
      assert.equal(r.half, true, r.out);
      assert.match(r.out, /failed to delete/);
      assert.match(r.out, /Left: the folder with the files git did not delete(, its worktree entry)? and the branch\.$/);
      assert.doesNotMatch(r.out, /rm -rf|Remove-Item|worktree prune/);
      git(repo, 'rev-parse', '--verify', 'refs/heads/half');
    } finally {
      if (holder) {
        holder.kill();
        await once(holder, 'close');
      } else chmodSync(bin, 0o755);
    }
  });
});

describe('owner files', () => {
  // A repo whose build/ folder is ignored but holds a tracked file, so git lists the ignored files in it one by one.
  let own;
  before(() => {
    own = join(tmp, 'own');
    git(tmp, 'init', '-b', 'main', own);
    mkdirSync(join(own, 'build'));
    writeFileSync(join(own, '.gitignore'), 'build/\nnode_modules/\ndist/\n.venv/\n__pycache__/\n*.pyc\n.env*\nreports/\ndata/\n*.tsbuildinfo\nnext-env.d.ts\n');
    writeFileSync(join(own, 'build', 'keep.txt'), 'k');
    writeFileSync(join(own, 'a.txt'), 'a');
    writeFileSync(join(own, 'b.txt'), 'b');
    git(own, 'add', '-f', '.gitignore', 'build/keep.txt', 'a.txt', 'b.txt');
    git(own, 'commit', '-m', 'init');
    // Ignored files of the main checkout. The same bytes in a worktree are still the owner's: the two paths may name one file.
    writeFileSync(join(own, '.env'), 'KEY=1');
    mkdirSync(join(own, 'reports', 'old'), { recursive: true });
    writeFileSync(join(own, 'reports', 'r.md'), 'r');
    writeFileSync(join(own, 'reports', 'old', 'o.md'), 'o');
  });
  const stateWith = (name, files, flags = {}) => {
    const path = join(tmp, name);
    git(own, 'worktree', 'add', '-b', name, path);
    for (const [file, flag] of Object.entries(flags)) git(path, 'update-index', flag, file);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(path, file, '..'), { recursive: true });
      writeFileSync(join(path, file), text);
    }
    const [w] = worktreeStates([{ id: 'o', checkouts: [own] }], { now: Date.parse(LATER), processes: [] }).filter((x) => x.branch === name);
    return w;
  };

  test('a .env file in a build folder is the owner\'s', () => {
    const w = stateWith('env-in-build', { 'build/.env': 'KEY=1' });
    assert.equal(w.state, 'work');
    assert.match(w.why, /build\/\.env/);
  });

  test('a file in a folder that git does not ignore as a whole is the owner\'s', () => {
    const w = stateWith('creds-in-build', { 'build/creds.json': '{}' });
    assert.equal(w.state, 'work');
    assert.match(w.why, /build\/creds\.json/);
  });

  test('a changed file that git status hides is the owner\'s', () => {
    const w = stateWith('hidden', { 'a.txt': 'mine', 'b.txt': 'mine' }, { 'a.txt': '--skip-worktree', 'b.txt': '--assume-unchanged' });
    assert.equal(w.state, 'work');
    assert.match(w.why, /2 changed files that git status hides \(a\.txt, b\.txt\)/);
    assert.equal(stateWith('hidden-same', {}, { 'a.txt': '--skip-worktree' }).state, 'stale');
  });

  test('a folder that git ignores as a whole and an install makes again is not', () => {
    assert.equal(stateWith('modules', { 'node_modules/x/index.js': 'x', 'dist/app.js': 'x', 'tools/__pycache__/t.pyc': 'x' }).state, 'stale');
  });

  test('an ignored file is the owner\'s, also when the main checkout holds the same bytes', () => {
    const same = stateWith('same-env', { '.env': 'KEY=1' });
    assert.equal(same.state, 'work');
    assert.match(same.why, /1 ignored files git would delete \(\.env\)/);
    assert.equal(stateWith('same-reports', { 'reports/r.md': 'r', 'reports/old/o.md': 'o' }).state, 'work');
    assert.equal(stateWith('new-env', { '.env.local': 'KEY=1' }).state, 'work');
  });

  test('a .git folder or file below the root is the owner\'s: git status never shows one', () => {
    for (const [name, file] of [['nested-dir', 'build/.git/notes.md'], ['nested-file', 'build/.git'], ['nested-new', 'new/.git/notes.md']]) {
      const w = stateWith(name, { [file]: 'only copy' });
      assert.equal(w.state, 'work', name);
      assert.match(w.why, new RegExp(`1 nested \\.git entries git would delete \\(${file.split('/')[0]}/\\.git\\)`), name);
    }
  });

  test('a .git entry in any case is the owner\'s: Windows git reads .GIT as a repo', () => {
    const w = stateWith('nested-upper', { 'dist/.GIT/HEAD': 'only copy', 'dist/index.html': 'built' });
    assert.equal(w.state, 'work');
    assert.match(w.why, /1 nested \.git entries git would delete \(dist\/\.GIT\)/);
  });

  test('a .git entry at any depth of a rebuilt folder is the owner\'s', () => {
    // A gh-pages clone, a `pip install -e git+...` checkout and a clone into node_modules: git lists each folder whole.
    for (const [name, file] of [['nested-dist', 'dist/.git/notes.md'], ['dist-site', 'dist/site/.git/HEAD'], ['venv-src', '.venv/src/mylib/.git/HEAD'], ['modules-clone', 'node_modules/mylib/.git']]) {
      const w = stateWith(name, { [file]: 'only copy', 'dist/index.html': 'built' });
      assert.equal(w.state, 'work', name);
      assert.match(w.why, new RegExp(`1 nested \\.git entries git would delete \\(${file.replace(/(\.git).*/, '$1').replace(/\./g, '\\.')}\\)`), name);
    }
  });

  test('an ignored folder off the list is the owner\'s, also when it holds a name on the list, and --remove keeps it', () => {
    const w = stateWith('data-build', { 'data/build/report.csv': 'only copy' });
    assert.equal(w.state, 'work');
    assert.match(w.why, /1 ignored files git would delete \(data\/\)/);
    assert.equal(removeWorktree(own, w.path, { projects: [{ id: 'o', checkouts: [own] }], now: Date.parse(LATER), listProcesses: () => [] }).ok, false);
    assert.ok(existsSync(join(w.path, 'data', 'build', 'report.csv')));
  });

  test('a file that a build writes again is not the owner\'s', () => {
    assert.equal(stateWith('built', { 'tsconfig.tsbuildinfo': '{}', 'frontend/next-env.d.ts': '/// x', 'frontend/tsconfig.app.tsbuildinfo': '{}', 'tools/cache.pyc': 'x' }).state, 'stale');
  });

  test('a project checkout named by its 8.3 short path is held, and --remove keeps its ignored files', { skip: process.platform !== 'win32' && '8.3 short names are a Windows thing' }, (t) => {
    const path = join(tmp, 'second-checkout');
    git(own, 'worktree', 'add', '-b', 'second', path);
    const short = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${path}').ShortPath`], { encoding: 'utf8' }).stdout.trim();
    if (!short || short.toLowerCase() === path.toLowerCase()) return t.skip('this volume makes no 8.3 short names');
    const shortRegistry = join(tmp, 'short.json');
    writeFileSync(shortRegistry, JSON.stringify({ projects: [{ id: 's', name: 'S', what: 'x', checkouts: [short] }] }));
    writeFileSync(join(path, '.env'), 'API_KEY=only-copy');
    const r = cos(['worktrees', '--remove', path, '--now', LATER, '--processes', noProcesses], shortRegistry);
    assert.match(r.stdout, /not removed: .*second-checkout \(1 ignored files git would delete \(\.env\)\)/);
    assert.ok(existsSync(join(path, '.env')));
    rmSync(join(path, '.env'));
    const [w] = worktreeStates([{ id: 's', checkouts: [short] }], { now: Date.parse(LATER), processes: [] }).filter((x) => x.branch === 'second');
    assert.equal(w.why, 'a project checkout');
  });

  test('a link or junction is the owner\'s, even where a copy or a rebuilt folder would not be', () => {
    const outside = join(tmp, 'outside');
    mkdirSync(join(outside, 'x'), { recursive: true });
    writeFileSync(join(outside, 'x', 'index.js'), 'x');
    for (const [name, link] of [['linked-modules', 'node_modules'], ['linked-reports', 'reports']]) {
      const path = join(tmp, name);
      git(own, 'worktree', 'add', '-b', name, path);
      symlinkSync(link === 'reports' ? join(own, 'reports') : outside, join(path, link), 'junction');
      const [w] = worktreeStates([{ id: 'o', checkouts: [own] }], { now: Date.parse(LATER), processes: [] }).filter((x) => x.branch === name);
      assert.equal(w.state, 'work', name);
      // Git for Windows lists a junction as an ignored folder. On Linux it is a link that a folder pattern does not ignore.
      if (process.platform === 'win32') assert.match(w.why, new RegExp(`1 ignored files git would delete \\(${link}/\\)`), name);
    }
  });

  test('a file that the main checkout reaches through a link is the owner\'s, and --remove keeps it', () => {
    // The main checkout's data folder is a junction into the worktree's data folder, so both paths name one file.
    const path = join(tmp, 'linked-data');
    git(own, 'worktree', 'add', '-b', 'linked-data', path);
    mkdirSync(join(path, 'data'));
    writeFileSync(join(path, 'data', 'd.txt'), 'the only copy');
    symlinkSync(join(path, 'data'), join(own, 'data'), 'junction');
    const projects = [{ id: 'o', checkouts: [own] }];
    const [w] = worktreeStates(projects, { now: Date.parse(LATER), processes: [] }).filter((x) => x.branch === 'linked-data');
    assert.equal(w.state, 'work');
    assert.match(w.why, /1 ignored files git would delete \(data\/\)/);
    assert.equal(removeWorktree(own, path, { projects, now: Date.parse(LATER), listProcesses: () => [] }).ok, false);
    assert.ok(existsSync(join(path, 'data', 'd.txt')));
  });
});
