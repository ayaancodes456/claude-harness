// Worktree state for `cos status`, `cos cleanup` and `cos worktrees`. Git reads only, except `removeWorktree`.
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync, realpathSync, renameSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from './run.mjs';

const DAY_MS = 86_400_000;

function git(cwd, ...args) {
  // A removal of a worktree with node_modules takes minutes on Windows, and a kill would leave half of it.
  const timeout = args[1] === 'remove' ? 600_000 : 10_000;
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return { ok: r.status === 0, out: (r.stdout ?? '').trimEnd(), err: (r.stderr ?? '').trim(), timedOut: r.error?.code === 'ETIMEDOUT' };
}

const canon = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };

/** Paths compare without case and with one kind of slash, as Windows treats them. */
export const plain = (p) => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p);
export const inside = (child, parent) => plain(child) === plain(parent) || plain(child).startsWith(`${plain(parent)}/`);

/** The ref worktree branches are compared with: origin/<default> when present, else the local default. */
export function baseRefOf(repo) {
  const head = git(repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  const name = head.ok ? head.out.replace(/^origin\//, '') : ['main', 'master'].find((n) => git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${n}`).ok);
  if (!name) return null;
  return git(repo, 'show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`).ok ? `origin/${name}` : name;
}

/** Every linked worktree of the repo at `repo` (the main checkout is left out). */
export function linkedWorktrees(repo) {
  const r = git(repo, 'worktree', 'list', '--porcelain');
  if (!r.ok) return [];
  return r.out.split(/\n\n+/).slice(1).flatMap((block) => {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) return [];
    return [{ path, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, locked: /^locked/m.test(block), prunable: /^prunable/m.test(block) }];
  });
}

/** A squash-merged branch has commits the base lacks but merging it would change nothing. */
function addsNothing(cwd, baseRef) {
  const merged = git(cwd, 'merge-tree', '--write-tree', baseRef, 'HEAD');
  const base = git(cwd, 'rev-parse', `${baseRef}^{tree}`);
  return merged.ok && base.ok && merged.out.split('\n')[0] === base.out;
}

// Ignored folders that an install, a build or a test run makes again. Git names such a folder with a trailing slash
// only when it ignores the folder as a whole: a file it lists one by one, as in a tracked build/ folder, is the owner's.
const REBUILT = new Set(['node_modules', '.next', '__pycache__', '.pytest_cache', '.venv', 'dist', 'build', 'coverage']);
const rebuilt = (path) => (path.endsWith('/') && REBUILT.has(path.split('/').at(-2))) || path.endsWith('.pyc');
// Ignored files that a build writes again, wherever they are.
const REBUILT_FILE = /^(next-env\.d\.ts|.+\.tsbuildinfo)$/;

const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/** True when the regular files `a` and `b` hold the same `size` bytes. */
function sameBytes(a, b, size) {
  let fa, fb;
  try {
    const st = lstatSync(b);
    if (!st.isFile() || st.size !== size) return false;
    [fa, fb] = [openSync(a, 'r'), openSync(b, 'r')];
    const [x, y] = [Buffer.alloc(65_536), Buffer.alloc(65_536)];
    for (let at = 0; at < size; at += x.length) {
      const n = Math.min(x.length, size - at);
      if (readSync(fa, x, 0, n, at) !== n || readSync(fb, y, 0, n, at) !== n || !x.subarray(0, n).equals(y.subarray(0, n))) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    for (const fd of [fa, fb]) if (fd !== undefined) closeSync(fd);
  }
}

/**
 * True when a removal of the ignored entry `rel` loses nothing: a regular file that a build writes again or that the
 * project checkout holds byte for byte at the same path, or a folder of such files. A link or junction is the owner's.
 */
function spare(cwd, rel, checkout) {
  let st;
  try {
    st = lstatSync(join(cwd, rel));
  } catch {
    return false;
  }
  if (st.isDirectory()) {
    try {
      return readdirSync(join(cwd, rel)).every((name) => spare(cwd, `${rel}/${name}`, checkout));
    } catch {
      return false;
    }
  }
  return st.isFile() && (REBUILT_FILE.test(basename(rel)) || (checkout !== null && sameBytes(join(cwd, rel), join(checkout, rel), st.size)));
}

/**
 * Changed and untracked files, and the ignored files that a removal would lose: `git worktree remove` deletes those.
 * A config of status.showUntrackedFiles=no must not hide files here. Git lists an ignored folder, not its files.
 * A rebuilt folder is the owner's only when it is a link: git might follow it.
 */
function changes(cwd, checkout) {
  const r = git(cwd, 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=normal');
  if (!r.ok) return { dirty: 1, ignored: null };
  const entries = r.out.split('\0').filter(Boolean);
  let dirty = 0;
  const ignored = [];
  for (let i = 0; i < entries.length; i++) {
    const [xy, path] = [entries[i].slice(0, 2), entries[i].slice(3)];
    if (xy === '!!') {
      const rel = path.replace(/\/$/, '');
      if (rebuilt(path) ? isLink(join(cwd, rel)) : !spare(cwd, rel, checkout)) ignored.push(path);
    } else {
      dirty++;
      if (/[RC]/.test(xy)) i++; // the next entry is the old name
    }
  }
  return { dirty, ignored };
}

/**
 * Changed files that git status hides: skip-worktree (tag S) and assume-unchanged (lowercase tag) files whose content
 * differs from the index. `git worktree remove` deletes them too. Null when git could not compare them.
 */
function hiddenChanges(cwd) {
  const r = git(cwd, 'ls-files', '-v', '-s', '-z');
  if (!r.ok) return null;
  const flagged = r.out.split('\0').flatMap((entry) => {
    const m = entry.match(/^(\S) \d+ (\w+) \d\t(.+)$/s);
    return m && (m[1] === 'S' || /[a-z]/.test(m[1])) && existsSync(join(cwd, m[3])) ? [{ blob: m[2], path: m[3] }] : [];
  });
  if (!flagged.length) return [];
  const h = git(cwd, 'hash-object', '--', ...flagged.map((f) => f.path));
  if (!h.ok) return null;
  const blobs = h.out.split('\n');
  return flagged.filter((f, i) => blobs[i] !== f.blob).map((f) => f.path);
}

/**
 * @returns {{path, branch, dirty: number, ahead: number|null, merged: boolean, ageDays: number, locked: boolean, missing: boolean, ignored: string[]|null, hidden: string[]|null}}
 * `ahead` counts commits the worktree's HEAD has that the base ref lacks. `ignored` lists the ignored files of the owner's,
 * `hidden` the changed files that git status hides. `checkout` is the project checkout: an ignored file it holds byte for
 * byte is not the owner's.
 */
export function inspectWorktree(wt, baseRef, { now = Date.now(), checkout = null } = {}) {
  let ageDays = Infinity;
  let missing = false;
  try { ageDays = (now - statSync(wt.path).birthtimeMs) / DAY_MS; } catch { missing = true; }
  const base = { path: wt.path, branch: wt.branch, locked: wt.locked, missing, ageDays, dirty: 0, ahead: null, merged: false, ignored: [], hidden: [] };
  if (missing) return base;
  const ahead = baseRef ? git(wt.path, 'rev-list', '--count', `${baseRef}..HEAD`) : { ok: false };
  const aheadN = ahead.ok ? Number(ahead.out) : null;
  return { ...base, ...changes(wt.path, checkout), hidden: hiddenChanges(wt.path), ahead: aheadN, merged: aheadN === 0 || (aheadN > 0 && addsNothing(wt.path, baseRef)) };
}

const named = (files) => files.slice(0, 3).join(', ') + (files.length > 3 ? ', ...' : '');
const ownerFiles = ({ ignored, hidden }) => [
  !ignored ? 'git could not list its ignored files' : ignored.length > 0 && `${ignored.length} ignored files git would delete (${named(ignored)})`,
  !hidden ? 'git could not compare its skip-worktree files' : hidden.length > 0 && `${hidden.length} changed files that git status hides (${named(hidden)})`,
];

/**
 * The state of one inspected worktree. 'work': a removal would lose something. 'stale': nothing would be lost, it is
 * merged and older than a day (a fresh one may belong to a session just starting), so the owner may say yes to its
 * removal. 'keep': neither. `holds` are the caller's reasons to keep it, such as a process that uses it.
 * @returns {{state: 'work' | 'stale' | 'keep', why: string}}
 */
export function worktreeState(w, holds = []) {
  const work = [w.dirty > 0 && `${w.dirty} uncommitted`, !w.merged && w.ahead > 0 && `${w.ahead} unmerged`, ...ownerFiles(w)].filter(Boolean);
  if (work.length) return { state: 'work', why: work.join(', ') };
  const keep = [...holds, w.missing && 'missing', w.locked && 'locked', w.ageDays < 1 && 'less than a day old', !w.merged && 'not merged'].filter(Boolean);
  if (keep.length) return { state: 'keep', why: keep.join(', ') };
  return { state: 'stale', why: w.branch ? `branch ${w.branch} is merged` : 'detached HEAD is merged' };
}

const PS_PROCESSES = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ports = @{}
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $ports[[int]$_.OwningProcess] += @([int]$_.LocalPort) }
$rows = Get-CimInstance Win32_Process | ForEach-Object {
  $started = $null
  if ($_.CreationDate) { $started = $_.CreationDate.ToUniversalTime().ToString('o') }
  @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; command = $_.CommandLine; started = $started; ports = @($ports[[int]$_.ProcessId] | Sort-Object -Unique) }
}
ConvertTo-Json -InputObject @($rows) -Compress -Depth 3
`;

const psRows = (stdout) => stdout.split('\n').flatMap((line) => {
  const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]{8} \d{4})\s+(.*)$/);
  if (!m) return [];
  const [, pid, ppid, started, command] = m;
  return [{ pid: Number(pid), ppid: Number(ppid), name: command.split(' ')[0].split('/').pop(), command, started: new Date(started).toISOString(), ports: [] }];
});

/**
 * @returns {{pid, ppid, name, command, started, ports}[] | null} null when the list failed. A list that is empty,
 * comes with an error or lacks this process failed too: a failed Get-CimInstance prints [] and exits with 0.
 */
export function systemProcesses() {
  const opts = { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 };
  const win = process.platform === 'win32';
  const r = win
    ? spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', PS_PROCESSES], opts)
    : spawnSync('ps', ['-axo', 'pid=,ppid=,lstart=,command='], { ...opts, env: { ...process.env, LC_ALL: 'C' } });
  if (r.status !== 0 || r.stderr?.trim()) return null;
  try {
    const list = win ? JSON.parse(r.stdout) : psRows(r.stdout);
    return Array.isArray(list) && list.some((p) => p.pid === process.pid) ? list : null;
  } catch {
    return null;
  }
}

/**
 * The state of the worktree `wt` now. `processes` is the process list, or null when it failed: then it is not stale.
 * A project checkout, the folder this command runs in and a folder that a command line names are not stale either.
 */
function stateNow(wt, baseRef, { projects, checkout, now = Date.now(), cwd = process.cwd(), processes }) {
  const path = canon(wt.path);
  const commands = processes?.map((p) => plain(p.command ?? '')) ?? null;
  const holds = [
    projects.some((p) => p.checkouts.some((c) => plain(canon(c)) === plain(path))) && 'a project checkout',
    inside(canon(cwd), path) && 'this command runs in it',
    !commands ? 'the process list failed' : commands.some((c) => c.includes(`${plain(path)}/`)) && 'a process runs from it',
  ].filter(Boolean);
  return worktreeState(inspectWorktree(wt, baseRef, { now, checkout }), holds);
}

/**
 * Every linked worktree of the projects' checkouts, once each, with its state. `cos cleanup` and `cos worktrees` list
 * from here, so they agree.
 * @returns {{project: string, repo: string, path: string, branch: string|null, state: string, why: string}[]}
 */
export function worktreeStates(projects, opts) {
  const seen = new Set();
  return projects.flatMap((p) => p.checkouts.filter((c) => existsSync(join(c, '.git'))).flatMap((repo) => {
    const baseRef = baseRefOf(repo);
    return linkedWorktrees(repo).flatMap((wt) => {
      const path = canon(wt.path);
      if (seen.has(plain(path)) || !existsSync(path)) return [];
      seen.add(plain(path));
      return [{ project: p.id, repo, path, branch: wt.branch, ...stateNow(wt, baseRef, { ...opts, projects, checkout: repo }) }];
    });
  }));
}

/**
 * Why a process may still use the folder, or null when none does. Windows refuses to rename a folder that
 * holds the working folder or an open file of a process. On other systems lsof lists those processes.
 */
function usedBy(path) {
  if (process.platform === 'win32') {
    const probe = `${path}.in-use-check-${process.pid}`;
    try {
      renameSync(path, probe);
    } catch (e) {
      return `a process uses it (${e.code})`;
    }
    try {
      renameSync(probe, path);
    } catch (e) {
      return `left at ${probe} (${e.code}): rename it back`;
    }
    return null;
  }
  const r = spawnSync('lsof', ['-t', '+D', path], { encoding: 'utf8', timeout: 120_000 });
  if (r.error) return `no check for processes ran (lsof: ${r.error.code})`;
  const pids = r.stdout.trim().split('\n').filter(Boolean);
  return pids.length ? `a process uses it (pid ${pids.join(', ')})` : null;
}

/**
 * Removes the worktree at `path` after the owner's yes, only when it is stale right now: it reads the process list and
 * inspects the worktree again first, since an earlier list may be hours old. `out` says why when the worktree stays.
 */
export function removeWorktree(repo, path, { projects, now = Date.now(), cwd = process.cwd(), listProcesses = systemProcesses }) {
  const wt = linkedWorktrees(repo).find((w) => plain(canon(w.path)) === plain(canon(path)));
  if (!wt) return { ok: false, out: 'not a linked worktree of a project' };
  const { state, why } = stateNow(wt, baseRefOf(repo), { projects, checkout: repo, now, cwd, processes: listProcesses() });
  if (state !== 'stale') return { ok: false, out: why };
  const used = usedBy(path);
  if (used) return { ok: false, out: used };
  const r = git(repo, 'worktree', 'remove', path);
  if (r.ok) return { ok: true, out: '' };
  // After its checks git deletes the files, then drops the worktree from its list even when a file stays.
  const listed = linkedWorktrees(repo).some((w) => plain(canon(w.path)) === plain(canon(path)));
  if (listed && existsSync(join(path, '.git')) && !r.timedOut) return { ok: false, out: `git refused: "${r.err}"` };
  return {
    ok: false,
    half: true,
    out: [
      `git deleted part of it${listed ? '' : ' and no longer lists it as a worktree'}.`,
      r.timedOut ? 'git did not end in time.' : `git said: "${r.err}".`,
      `Left: the folder with the files git did not delete${listed ? ', its worktree entry' : ''} and the branch.`,
    ].join(' '),
  };
}

export { canon };
