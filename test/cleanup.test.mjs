import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { redact } from '../cleanup.mjs';
import { systemProcesses, worktreeStates } from '../worktrees.mjs';

const ROOT = realpathSync(join(fileURLToPath(import.meta.url), '..', '..'));
const COS = join(ROOT, 'cos.mjs');
const DAY = 86_400_000;
const NOW = new Date(Date.now() + 3 * DAY).toISOString();

const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

// Folder under the fake LOCALAPPDATA, with its age in days.
const ASIDE = {
  'Docker/run': 30,
  'Docker/wsl': 30,
  'Docker/run.stale-20260101': 30,
  'Docker/run.broken-20260101b': 20,
  'Docker/run.stale-new': 2,
  'docker-secrets-engine': 30,
  'docker-secrets-engine.stale-20260101': 30,
  'docker-secrets-engine.broken-20260101': 3,
};

let tmp, repo, home, registry, processes, appData, user;
const cleanup = (...args) => {
  const fake = args.includes('--processes') ? [] : ['--processes', processes];
  const r = spawnSync(process.execPath, [COS, 'cleanup', '--json', '--now', NOW, '--registry', registry, ...fake, ...args], { cwd: tmp, encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: appData } });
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
  for (const name of ['done', 'served', 'dirty', 'ahead', 'held', 'notes']) git(repo, 'worktree', 'add', '-q', '-b', name, join(tmp, name));
  // Git ignores these. An install makes the first two again; the owner's files are not made again.
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'node_modules/\n__pycache__/\n.env\n*.local.md\n');
  for (const wt of ['done', 'notes']) {
    mkdirSync(join(tmp, wt, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(tmp, wt, 'node_modules', 'x', 'index.js'), '');
    mkdirSync(join(tmp, wt, 'app', '__pycache__'), { recursive: true });
    writeFileSync(join(tmp, wt, 'app', '__pycache__', 'm.pyc'), '');
  }
  writeFileSync(join(tmp, 'notes', '.env'), 'KEY=1');
  writeFileSync(join(tmp, 'notes', 'plan.local.md'), 'plan');
  // A process that works in a worktree. Its command line names no path, so only its working folder shows it.
  user = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: join(tmp, 'held'), stdio: 'ignore' });
  writeFileSync(join(tmp, 'dirty', 'scratch.txt'), 'x'.repeat(5000));
  // Clean, with a commit that main lacks: git would remove it, so only the plan keeps it.
  writeFileSync(join(tmp, 'ahead', 'b.txt'), 'b');
  git(join(tmp, 'ahead'), 'add', '-A');
  git(join(tmp, 'ahead'), 'commit', '-q', '-m', 'unmerged');
  mkdirSync(join(repo, '.claude', 'worktrees', 'orphan'), { recursive: true });
  writeFileSync(join(repo, '.claude', 'worktrees', 'orphan', 'big'), 'x'.repeat(100));
  // A junction (a symlink elsewhere) must not add the target to the size.
  symlinkSync(join(tmp, 'dirty'), join(repo, '.claude', 'worktrees', 'orphan', 'link'), 'junction');

  home = join(tmp, 'home');
  for (const dir of ['drafts', 'status', 'reports']) mkdirSync(join(home, dir), { recursive: true });
  file(join(home, 'board.md'), 'see drafts/named.md, [plan](drafts/my%20plan.md), drafts/Q1-PLAN.md and drafts/Q4%20plan.md', 90);
  file(join(home, 'drafts', 'old.md'), 'old', 30);
  file(join(home, 'drafts', 'named.md'), 'named', 30);
  file(join(home, 'drafts', 'my plan.md'), 'linked', 30);
  file(join(home, 'drafts', 'Q1-Plan.md'), 'other capitals', 30);
  file(join(home, 'drafts', 'Q4%20plan.md'), 'a name with %20 in it', 30);
  file(join(home, 'drafts', 'new.md'), 'new', 2);
  file(join(home, 'status', 'old.md'), 'old status', 30);
  file(join(home, 'reports', 'old.md'), 'old report', 30);

  appData = join(tmp, 'appdata');
  for (const [dir, ageDays] of Object.entries(ASIDE)) {
    mkdirSync(join(appData, dir), { recursive: true });
    file(join(appData, dir, 'engine.sock'), '', ageDays);
    const when = new Date(Date.parse(NOW) - ageDays * DAY);
    utimesSync(join(appData, dir), when, when);
  }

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
    { ...proc(user.pid, 'node.exe', 'node -e "setInterval(() => {}, 1000)"'), cwd: join(tmp, 'held') },
  ]));
});
after(async () => {
  user.kill();
  if (user.exitCode === null && user.signalCode === null) await new Promise((r) => user.on('close', r));
  rmSync(tmp, { recursive: true, force: true });
});

describe('cleanup', () => {
  test('secrets in command lines are hidden', () => {
    assert.equal(redact('node cos.mjs secrets --json'), 'node cos.mjs secrets --json');
    assert.equal(redact('curl -H "Authorization: Bearer abc"'), 'curl -H "Authorization: Bearer ***"');
    // Built at run time, so the key scan does not read a database password in this file.
    const login = ['u', 'pw'].join(':');
    assert.equal(redact(`x --token abc --password=p API_KEY="k" postgres://${login}@host/db`), 'x --token *** --password=*** API_KEY="***" postgres://***@host/db');
  });

  test('a dry run sizes every folder, sorts worktrees and changes nothing', () => {
    const out = cleanup();
    const [c] = out.checkouts;
    const states = Object.fromEntries(c.worktrees.map((w) => [w.branch, w.state]));
    assert.deepEqual(states, { done: 'stale', served: 'keep', dirty: 'work', ahead: 'work', held: 'keep', notes: 'work' });
    const quoted = (p) => `'${p.replace(/\\/g, '/')}'`;
    assert.equal(out.removeCommand, `node ${quoted(COS)} worktrees --registry ${quoted(registry)} --remove ${quoted(join(tmp, 'done'))}`);
    assert.equal(c.worktrees.find((w) => w.branch === 'notes').why, '2 ignored files git would delete (.env, plan.local.md)');
    assert.equal(c.worktrees.find((w) => w.branch === 'served').why, 'in use by node.exe pid 11');
    assert.equal(c.worktrees.find((w) => w.branch === 'held').why, `in use by node.exe pid ${user.pid}`);
    assert.equal(c.untracked[0].bytes, 100);
    assert.ok(c.worktrees.find((w) => w.branch === 'dirty').bytes > 5000);
    assert.equal(out.totalBytes, c.bytes + [...c.worktrees, ...c.untracked].reduce((a, w) => a + w.bytes, 0));
    assert.deepEqual(out.oldFiles.map((f) => f.path.slice(home.length + 1).replace(/\\/g, '/')), ['drafts/old.md', 'status/old.md']);
    assert.deepEqual(out.aside.folders.map((f) => [f.path.slice(appData.length + 1).replace(/\\/g, '/'), f.ageDays]), [
      ['Docker/run.broken-20260101b', 20],
      ['Docker/run.stale-20260101', 30],
      ['Docker/run.stale-new', 2],
      ['docker-secrets-engine.broken-20260101', 3],
      ['docker-secrets-engine.stale-20260101', 30],
    ]);
    assert.deepEqual(out.processes.list.map((p) => [p.pid, p.ports, p.ageHours]), [[11, [3001], 5], [12, [], 5]]);
    assert.ok(out.processes.list[1].command.endsWith('--api-key=***'));
    assert.equal(out.processes.other, 2);
    assert.ok(existsSync(join(tmp, 'done')) && existsSync(join(home, 'drafts', 'old.md')));
  });

  test('cos worktrees and cos status agree with the cleanup report', () => {
    const states = Object.fromEntries(cleanup().checkouts[0].worktrees.map((w) => [w.branch, w.state]));
    const cos = (...args) => spawnSync(process.execPath, [COS, ...args, '--registry', registry], { cwd: tmp, encoding: 'utf8', env: { ...process.env, COS_UPTIME_SEC: '0' } });
    const listed = JSON.parse(cos('worktrees', '--json', '--now', NOW, '--processes', processes).stdout);
    assert.deepEqual(listed.stale.map((w) => w.branch), ['done']);
    assert.deepEqual(Object.keys(states).filter((b) => states[b] === 'stale'), ['done']);
    const status = cos('status', '--no-gh').stdout;
    assert.match(status, /worktrees: 6, 3 with open work \(/);
    assert.ok(status.includes('notes 2 ignored files git would delete (.env, plan.local.md)'), status);
  });

  const realState = (branch) => worktreeStates([{ id: 'p', checkouts: [repo] }], { now: Date.parse(NOW), processes: systemProcesses() }).find((w) => w.branch === branch);
  const noFolders = process.platform === 'darwin' && 'macOS gives no working folder of a process';

  test('the real process list shows a process that works in a worktree', { skip: noFolders }, () => {
    const held = realState('held');
    assert.equal(held.state, 'keep');
    assert.match(held.why, new RegExp(`in use by node(\\.exe)? pid ${user.pid}`));
  });

  test('the real process list shows a Git Bash shell that changed into a worktree', { skip: noFolders }, async (t) => {
    const bash = process.platform === 'win32' ? join(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '..', '..', '..', 'usr', 'bin', 'bash.exe') : 'bash';
    if (process.platform === 'win32' && !existsSync(bash)) return t.skip('no Git Bash');
    // The path comes in an environment variable, so the command line does not name it.
    const shell = spawn(bash, ['-c', 'cd "$WT" && echo in && read x'], { cwd: tmp, env: { ...process.env, WT: join(tmp, 'done') }, stdio: ['pipe', 'pipe', 'ignore'] });
    try {
      await new Promise((ok, fail) => {
        shell.stdout.on('data', (d) => d.toString().includes('in') && ok());
        shell.on('exit', () => fail(new Error('the shell ended')));
      });
      const done = realState('done');
      assert.equal(done.state, 'keep');
      assert.match(done.why, new RegExp(`in use by bash(\\.exe)? pid ${shell.pid}`));
    } finally {
      shell.stdin.end();
      if (shell.exitCode === null) await new Promise((r) => shell.on('close', r));
    }
  });

  test('when the process list fails, no worktree is marked for removal', () => {
    const failed = join(tmp, 'no-processes.json');
    writeFileSync(failed, 'null');
    const [c] = cleanup('--processes', failed).checkouts;
    const done = c.worktrees.find((w) => w.branch === 'done');
    assert.equal(done.state, 'keep');
    assert.match(done.why, /the process list failed/);
  });

  test('--apply removes no worktree and moves old files without overwriting', () => {
    const day = new Date(Date.parse(NOW)).toLocaleDateString('sv');
    const archive = join(home, 'archive', day, 'drafts');
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(archive, 'old.md'), 'earlier');
    const aside = join(appData, 'docker-stale-archive');
    mkdirSync(join(aside, 'run.stale-20260101'), { recursive: true });
    cleanup('--apply');
    const listed = spawnSync('git', ['worktree', 'list'], { cwd: repo, encoding: 'utf8' }).stdout;
    for (const keep of ['done', 'served', 'dirty', 'ahead', 'held', 'notes']) {
      assert.ok(existsSync(join(tmp, keep, 'a.txt')), keep);
      assert.match(listed, new RegExp(`${keep} +\\w+ \\[${keep}\\]`));
    }
    assert.equal(readFileSync(join(archive, 'old.md'), 'utf8'), 'earlier');
    assert.equal(readFileSync(join(archive, 'old-2.md'), 'utf8'), 'old');
    for (const named of ['named.md', 'my plan.md', 'Q1-Plan.md', 'Q4%20plan.md']) assert.ok(existsSync(join(home, 'drafts', named)), named);
    assert.ok(existsSync(join(home, 'reports', 'old.md')));
    assert.deepEqual(readdirSync(aside).sort(), ['docker-secrets-engine.stale-20260101', 'run.broken-20260101b', 'run.stale-20260101', 'run.stale-20260101-2']);
    assert.ok(existsSync(join(aside, 'run.stale-20260101-2', 'engine.sock')));
    assert.deepEqual(readdirSync(join(appData, 'Docker')).sort(), ['run', 'run.stale-new', 'wsl']);
    assert.deepEqual(readdirSync(appData).sort(), ['Docker', 'docker-secrets-engine', 'docker-secrets-engine.broken-20260101', 'docker-stale-archive']);
    git(repo, 'show-ref', '--verify', '--quiet', 'refs/heads/done');
    assert.equal(cleanup('--apply').done.moved.length, 0);
  });
});

describe('the remove command', () => {
  // A quote ends a single-quoted word in Git Bash, and PowerShell also reads ‘ as a quote.
  const names = ['plain', "wt'; echo PWNED; echo '", 'it‘s'];
  let q, folders;
  before(() => {
    q = join(tmp, 'quotes');
    git(tmp, 'init', '-q', '-b', 'main', q);
    writeFileSync(join(q, 'a.txt'), 'a');
    git(q, 'add', '-A');
    git(q, 'commit', '-q', '-m', 'init');
    folders = names.map((name) => join(tmp, 'quote-wt', name));
    folders.forEach((path, i) => git(q, 'worktree', 'add', '-q', '-b', `q${i}`, path));
  });
  const report = (registryDir) => {
    mkdirSync(registryDir, { recursive: true });
    const file = join(registryDir, 'projects.json');
    writeFileSync(file, JSON.stringify({ projects: [{ id: 'q', name: 'Q', what: 'x', checkouts: [q] }] }));
    const run = (...args) => spawnSync(process.execPath, [COS, 'cleanup', '--now', NOW, '--registry', file, '--processes', processes, ...args], { cwd: tmp, encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: appData } });
    const [json, text] = [run('--json'), run()];
    assert.equal(json.status, 0, json.stderr);
    return { file, ...JSON.parse(json.stdout), text: text.stdout };
  };

  test('names only the paths that hold no quote, and lists the others with no command', () => {
    const { file, removeCommand, noCommand, text } = report(join(tmp, 'registry-plain'));
    const slashed = (p) => p.replace(/\\/g, '/');
    assert.equal(removeCommand, `node '${slashed(COS)}' worktrees --registry '${slashed(file)}' --remove '${slashed(folders[0])}'`);
    assert.deepEqual(noCommand.map((x) => x.path).sort(), folders.slice(1).sort());
    assert.ok(text.includes(removeCommand), text);
    assert.match(text, /The checks do not see all of them, for example a PowerShell 5\.1 window/);
    assert.match(text, /PWNED[^\n]*: no command, the path holds a quote or a control character/);
  });

  test('prints no command when the registry path holds a quote', () => {
    const { removeCommand, noCommand, text } = report(join(tmp, "registry's"));
    assert.equal(removeCommand, null);
    assert.deepEqual(noCommand.map((x) => x.path).sort(), [...folders].sort());
    assert.doesNotMatch(text, /--remove/);
    assert.match(text, /plain: no command, the registry path or the path of cos\.mjs holds a quote or a control character/);
  });
});
