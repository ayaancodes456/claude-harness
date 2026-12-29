// Worktree state for `cos status`, `cos cleanup` and `cos worktrees`. Git reads only, except `removeWorktree`.
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, renameSync, statSync } from 'node:fs';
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

/** True when no folder between `root` and `root/rel` is a link or junction. */
const direct = (root, rel) => plain(canon(join(root, rel))) === plain(join(canon(root), rel));

/**
 * True when a removal of the ignored entry `rel` loses nothing: a regular file that a build writes again or that the
 * project checkout holds byte for byte at the same path, or a folder of such files. A link or junction is the owner's,
 * and so is a file that either side reaches through one: the two paths may name one file.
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
  return st.isFile() && (REBUILT_FILE.test(basename(rel)) || (checkout !== null && direct(cwd, rel) && direct(checkout, rel) && sameBytes(join(cwd, rel), join(checkout, rel), st.size)));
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

// Windows keeps the working folder of a process in its PEB. Git Bash writes its cd there too. The read needs
// PROCESS_VM_READ, so it works for the owner's own processes only, and it skips 32-bit ones. It reads the processes of
// this session only, so it never opens a service such as lsass.
const PS_PROCESSES = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$canRead = $true
try {
  Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ProcessFolder {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool wow);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr at, byte[] buf, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, IntPtr[] info, int size, out int ret);
  static byte[] Read(IntPtr h, IntPtr at, int n) {
    var b = new byte[n]; IntPtr got;
    if (!ReadProcessMemory(h, at, b, (IntPtr)n, out got) || (int)got != n) throw new Exception();
    return b;
  }
  public static string Of(int pid) {
    if (IntPtr.Size != 8) return null;
    IntPtr h = OpenProcess(0x1010, false, pid);
    if (h == IntPtr.Zero) return null;
    try {
      bool wow;
      if (!IsWow64Process(h, out wow) || wow) return null;
      var info = new IntPtr[6]; int ret;
      if (NtQueryInformationProcess(h, 0, info, 48, out ret) != 0) return null;
      IntPtr parameters = (IntPtr)BitConverter.ToInt64(Read(h, info[1] + 0x20, 8), 0);
      byte[] folder = Read(h, parameters + 0x38, 16);
      return System.Text.Encoding.Unicode.GetString(Read(h, (IntPtr)BitConverter.ToInt64(folder, 8), BitConverter.ToUInt16(folder, 0)));
    } catch { return null; } finally { CloseHandle(h); }
  }
}
'@
} catch { $canRead = $false }
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$ports = @{}
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $ports[[int]$_.OwningProcess] += @([int]$_.LocalPort) }
$rows = Get-CimInstance Win32_Process | ForEach-Object {
  $started = $null
  if ($_.CreationDate) { $started = $_.CreationDate.ToUniversalTime().ToString('o') }
  $row = @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; command = $_.CommandLine; exe = $_.ExecutablePath; started = $started; ports = @($ports[[int]$_.ProcessId] | Sort-Object -Unique) }
  if ($_.SessionId -eq $session) { $row.cwd = $null; if ($canRead) { $row.cwd = [ProcessFolder]::Of([int]$_.ProcessId) } }
  $row
}
ConvertTo-Json -InputObject @($rows) -Compress -Depth 3
`;

const psRows = (stdout) => stdout.split('\n').flatMap((line) => {
  const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]{8} \d{4})\s+(.*)$/);
  if (!m) return [];
  const [, pid, ppid, started, command] = m;
  return [{ pid: Number(pid), ppid: Number(ppid), name: command.split(' ')[0].split('/').pop(), command, started: new Date(started).toISOString(), ports: [] }];
});

const readLink = (path) => {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
};

/**
 * @returns {{pid, ppid, name, command, started, ports, exe?, cwd?}[] | null} null when the list failed. A list that is
 * empty, comes with an error or lacks this process failed too: a failed Get-CimInstance prints [] and exits with 0.
 * `cwd` is the working folder, null when it could not be read. Windows leaves it out for a process of another session.
 */
export function systemProcesses() {
  const opts = { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 };
  const win = process.platform === 'win32';
  const r = win
    ? spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', PS_PROCESSES], opts)
    : spawnSync('ps', ['-axo', 'pid=,ppid=,lstart=,command='], { ...opts, env: { ...process.env, LC_ALL: 'C' } });
  if (r.status !== 0 || r.stderr?.trim()) return null;
  try {
    // Linux shows the working folder and the program of a process in /proc. Other systems give null.
    const list = win ? JSON.parse(r.stdout) : psRows(r.stdout).map((p) => ({ ...p, cwd: readLink(`/proc/${p.pid}/cwd`), exe: readLink(`/proc/${p.pid}/exe`) }));
    return Array.isArray(list) && list.some((p) => p.pid === process.pid) ? list : null;
  } catch {
    return null;
  }
}

/** True when `text` names the folder `path` up to a word end. Git Bash also writes C:/x as /c/x. */
function names(text, path) {
  const t = plain(text);
  const forms = process.platform === 'win32' ? [plain(path), plain(path).replace(/^([a-z]):/, '/$1')] : [path];
  return forms.some((f) => {
    for (let at = t.indexOf(f); at >= 0; at = t.indexOf(f, at + 1)) if (!/[\w.+@~-]/.test(t[at + f.length] ?? '')) return true;
    return false;
  });
}

/**
 * The processes that work in the folder `path`, run a program from it, or name it on their command line. This process
 * and the shells that started it name the paths it was given: on their command lines only a path below the folder counts.
 */
function usersOf(processes, path) {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const own = new Set();
  // A parent that started after its child is a later process with a reused pid.
  for (let p = byPid.get(process.pid); p && !own.has(p.pid); p = byPid.get(p.ppid)) {
    own.add(p.pid);
    if (Date.parse(byPid.get(p.ppid)?.started) > Date.parse(p.started)) break;
  }
  const named = (p) => (own.has(p.pid) ? plain(p.command ?? '').includes(`${plain(path)}/`) : names(p.command ?? '', path));
  return processes.filter((p) => [p.cwd, p.exe].some((f) => f && inside(f.replace(/[\\/]$/, ''), path)) || named(p));
}

const SHELL = /^-?(bash|sh|zsh|fish|dash|ksh|pwsh|powershell|cmd)(\.exe)?$/i;

/** A note on the shells whose working folder could not be read, or null when there is none. */
export function unreadShells(processes) {
  const shells = (processes ?? []).filter((p) => p.cwd === null && SHELL.test(p.name ?? ''));
  if (!shells.length) return null;
  return `The working folder of ${shells.length} shells could not be read (${shells.slice(0, 5).map((p) => `${p.name} pid ${p.pid}`).join(', ')}${shells.length > 5 ? ', ...' : ''}). Close each one that sits in a worktree before a removal.`;
}

/**
 * The state of the worktree `wt` now. `processes` is the process list, or null when it failed: then it is not stale.
 * A project checkout, the folder this command runs in and a folder that a process uses are not stale either.
 */
function stateNow(wt, baseRef, { projects, checkout, now = Date.now(), cwd = process.cwd(), processes }) {
  const path = canon(wt.path);
  const users = processes && usersOf(processes, path);
  const holds = [
    projects.some((p) => p.checkouts.some((c) => plain(canon(c)) === plain(path))) && 'a project checkout',
    inside(canon(cwd), path) && 'this command runs in it',
    !users ? 'the process list failed' : users.length > 0 && `in use by ${users.slice(0, 3).map((p) => `${p.name ?? 'a process'} pid ${p.pid}`).join(', ')}${users.length > 3 ? ', ...' : ''}`,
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
  if (r.ok && !existsSync(path)) return { ok: true, out: '' };
  // After its checks git deletes the files, then drops the worktree from its list even when a file stays. It can also end
  // with no error and leave the folder: git for Windows does not delete a junction inside an ignored folder.
  const listed = linkedWorktrees(repo).some((w) => plain(canon(w.path)) === plain(canon(path)));
  if (listed && existsSync(join(path, '.git')) && !r.timedOut) return { ok: false, out: `git refused: "${r.err}"` };
  return {
    ok: false,
    half: true,
    out: [
      `git deleted part of it${listed ? '' : ' and no longer lists it as a worktree'}.`,
      r.timedOut ? 'git did not end in time.' : r.ok ? 'git reported no error.' : `git said: "${r.err}".`,
      `Left: the folder with the files git did not delete${listed ? ', its worktree entry' : ''} and the branch.`,
    ].join(' '),
  };
}

export { canon };
