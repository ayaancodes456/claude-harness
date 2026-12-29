// `cos.mjs cleanup`: disk use of every checkout and worktree, old chief-of-staff files, old Docker
// aside folders and leftover agent processes. `--apply` moves old files and aside folders into an
// archive. It removes no worktree and stops no process: the report lists the stale worktrees and
// the one `cos.mjs worktrees --remove` command that the owner can say yes to.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegistry } from './cos.mjs';
import { canon, inside, linkedWorktrees, plain, systemProcesses, unreadShells, worktreeStates } from './worktrees.mjs';

const SELF = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REGISTRY = join(SELF, 'projects.json');
const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 14;
const AGED_DIRS = ['drafts', 'status'];
const LIVING_FILES = ['board.md', 'reminders.md', 'inbox-asks.md'];

/** Bytes of the files under `dir`. Links and junctions are not followed. Each pnpm hard link counts again. */
function sizeOf(dir, skip = new Set()) {
  let total = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink() || skip.has(plain(path))) continue;
    if (e.isDirectory()) total += sizeOf(path, skip);
    else {
      try {
        total += lstatSync(path).size;
      } catch {}
    }
  }
  return total;
}

// A value follows `name=`, `name:` or a `--name` flag. A bare word such as `cos.mjs secrets` is a command.
const KEY = String.raw`(?:token|secret|password|passwd|pwd|api[-_]?key|authorization)[\w-]*`;
const SECRET = new RegExp(String.raw`((?:--[\w-]*${KEY}\s+|${KEY}["']?[=:]\s*)["']?(?:bearer\s+)?)[^\s"']+`, 'gi');
const URL_LOGIN = /(\w+:\/\/)[^/\s:@]+:[^/\s@]+@/g;
export const redact = (text) => text.replace(SECRET, '$1***').replace(URL_LOGIN, '$1***@');

const AGENT_NAME = /^(node|python3?|uvicorn|pnpm)(\.exe)?$/i;
const DEV_COMMAND = /\bnext(\.js)?["']?\s+dev\b|[\\/]next[\\/]dist[\\/]|\buvicorn\b|\bpnpm\b/i;

/** node, Next.js, uvicorn and pnpm processes that look like project work: a dev command, a project path or an open port. */
function leftoverProcesses(all, roots, now) {
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const own = new Set();
  for (let pid = process.pid; byPid.has(pid) && !own.has(pid); pid = byPid.get(pid).ppid) own.add(pid);
  const list = [];
  let other = 0;
  for (const p of all) {
    const command = p.command ?? '';
    if (own.has(p.pid) || !AGENT_NAME.test(p.name ?? '') || /[\\/]WindowsApps[\\/]/i.test(command)) continue;
    if (/^python/i.test(p.name) && !/\buvicorn\b/i.test(command)) continue;
    const mentions = roots.some((r) => plain(command).includes(plain(r)));
    if (!mentions && !DEV_COMMAND.test(command) && !p.ports?.length) {
      other++;
      continue;
    }
    list.push({ pid: p.pid, name: p.name, ports: p.ports ?? [], ageHours: p.started ? Math.round((now - Date.parse(p.started)) / 3_600_000) : null, command: redact(command) });
  }
  return { list, other };
}

function collectCheckouts(projects, { now, cwd, processes }) {
  const states = worktreeStates(projects, { now, cwd, processes });
  const checkouts = [];
  for (const p of projects) {
    for (const checkout of p.checkouts.filter((c) => existsSync(c))) {
      const worktrees = states.filter((w) => w.project === p.id && w.repo === checkout).map(({ path, branch, state, why }) => ({ path, branch, bytes: sizeOf(path), state, why }));
      const registered = new Set(linkedWorktrees(checkout).map((w) => plain(canon(w.path))));
      const agentDir = join(canon(checkout), '.claude', 'worktrees');
      let untracked = [];
      try {
        untracked = readdirSync(agentDir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !registered.has(plain(join(agentDir, e.name))))
          .map((e) => ({ path: join(agentDir, e.name), bytes: sizeOf(join(agentDir, e.name)) }));
      } catch {}
      const nested = new Set([...registered, ...untracked.map((u) => plain(u.path))]);
      checkouts.push({ project: p.id, repo: checkout, bytes: sizeOf(canon(checkout), nested), worktrees, untracked });
    }
  }
  return checkouts;
}

const readOr = (file, fallback) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
};

// A link names a file in URL form (my%20plan.md). A malformed sequence stays as it is.
const decodeLinks = (text) => text.replace(/(?:%[0-9a-f]{2})+/gi, (m) => {
  try {
    return decodeURIComponent(m);
  } catch {
    return m;
  }
});

/**
 * Files in drafts/ and status/ unchanged for `days` days that no living file names, in any capitals. A name counts as
 * it stands and in URL form, so a file named Q4%20plan.md stays too.
 */
function oldHomeFiles(home, { now, days }) {
  const raw = LIVING_FILES.map((f) => readOr(join(home, f), '')).join('\n');
  const living = `${raw}\n${decodeLinks(raw)}`.toLowerCase();
  return AGED_DIRS.flatMap((dir) => {
    let entries = [];
    try {
      entries = readdirSync(join(home, dir), { withFileTypes: true });
    } catch {}
    return entries.flatMap((e) => {
      if (!e.isFile() || living.includes(e.name.toLowerCase())) return [];
      const age = (now - statSync(join(home, dir, e.name)).mtimeMs) / DAY_MS;
      return age >= days ? [{ home, path: join(home, dir, e.name), ageDays: Math.floor(age) }] : [];
    });
  });
}

// The folders that tools/docker-unstick.ps1, or a repair by hand, renamed aside.
const ASIDE = [['Docker', /^run\.(stale|broken)-/], ['', /^docker-secrets-engine\.(stale|broken)-/]];

/** Old Docker socket folders. The code reads the date of each folder and never opens it: Windows may not open a file inside. */
function asideFolders(localAppData, now) {
  if (!localAppData) return [];
  return ASIDE.flatMap(([dir, name]) => {
    let entries = [];
    try {
      entries = readdirSync(join(localAppData, dir), { withFileTypes: true });
    } catch {}
    return entries.filter((e) => e.isDirectory() && name.test(e.name)).map((e) => {
      const path = join(localAppData, dir, e.name);
      return { path, ageDays: Math.floor((now - statSync(path).mtimeMs) / DAY_MS) };
    });
  });
}

/** Renames one aside folder into `into`, on the same drive, under a new name when that one is taken. */
function archiveFolder(path, into) {
  const wanted = join(into, basename(path));
  let target = wanted;
  for (let n = 2; existsSync(target); n++) target = `${wanted}-${n}`;
  mkdirSync(into, { recursive: true });
  renameSync(path, target);
  return target;
}

/** Moves one file to <home>/archive/<day>/, under a new name when that one is taken. */
function archive({ home, path }, day) {
  const wanted = join(home, 'archive', day, relative(home, path));
  const ext = extname(wanted);
  let target = wanted;
  for (let n = 2; existsSync(target); n++) target = `${wanted.slice(0, wanted.length - ext.length)}-${n}${ext}`;
  mkdirSync(dirname(target), { recursive: true });
  renameSync(path, target);
  return target;
}

// Single quotes and forward slashes read the same in Git Bash and in PowerShell 5.1. A quote (PowerShell also reads
// ‘ ’ ‚ ‛ as one) or a control character can end the word or the line, so such a path gets no quoted form.
const quoted = (p) => (/[\x00-\x1f\x7f'‘’‚‛]/.test(p) ? null : `'${process.platform === 'win32' ? p.replace(/\\/g, '/') : p}'`);

/**
 * The command that removes the stale worktrees after the owner's yes (null when it names none), and the stale paths
 * it leaves out, each with the reason: no quoted form of the path, of cos.mjs or of the registry is safe.
 */
function removeCommand(checkouts, registryFile) {
  const stale = checkouts.flatMap((c) => c.worktrees.filter((w) => w.state === 'stale').map((w) => w.path));
  const registry = plain(resolve(registryFile)) === plain(DEFAULT_REGISTRY) ? '' : quoted(resolve(registryFile));
  const cos = quoted(join(SELF, 'cos.mjs'));
  const named = cos && registry !== null ? stale.filter(quoted) : [];
  const command = named.length ? `node ${cos} worktrees${registry ? ` --registry ${registry}` : ''} --remove ${named.map(quoted).join(' ')}` : null;
  const why = (p) => `${quoted(p) === null ? 'the path' : cos === null ? 'the path of cos.mjs' : 'the registry path'} holds a quote or a control character`;
  return { command, left: stale.filter((p) => !named.includes(p)).map((path) => ({ path, why: why(path) })) };
}

export function collect(registryFile, { now = Date.now(), days = DEFAULT_DAYS, cwd = process.cwd(), processes = systemProcesses(), localAppData = process.env.LOCALAPPDATA } = {}) {
  const projects = loadRegistry(registryFile);
  const raw = JSON.parse(readOr(registryFile, '{"projects":[]}'));
  const homes = raw.projects.flatMap((p) => (typeof p.home === 'string' ? [resolve(p.home.replace(/^~(?=\/|$)/, homedir()))] : []));
  const checkouts = collectCheckouts(projects, { now, cwd, processes });
  const roots = [...projects.flatMap((p) => p.checkouts), ...homes, SELF, join(homedir(), 'Projects')];
  const totalBytes = checkouts.reduce((sum, c) => sum + c.bytes + [...c.worktrees, ...c.untracked].reduce((a, w) => a + w.bytes, 0), 0);
  const remove = removeCommand(checkouts, registryFile);
  return {
    days,
    totalBytes,
    checkouts,
    removeCommand: remove.command,
    noCommand: remove.left,
    unreadShells: unreadShells(processes),
    oldFiles: homes.flatMap((home) => oldHomeFiles(home, { now, days })),
    aside: { archive: localAppData ? join(localAppData, 'docker-stale-archive') : null, folders: asideFolders(localAppData, now) },
    reports: homes.map((home) => ({ path: join(home, 'reports'), bytes: sizeOf(join(home, 'reports')) })),
    processes: processes ? leftoverProcesses(processes, roots, now) : null,
  };
}

export function apply(report, now = Date.now()) {
  const done = { moved: [], notMoved: [] };
  const move = (from, to) => {
    try {
      done.moved.push({ from, to: to() });
    } catch (e) {
      done.notMoved.push({ from, error: e.message });
    }
  };
  const day = new Date(now).toLocaleDateString('sv');
  for (const f of report.oldFiles) move(f.path, () => archive(f, day));
  for (const f of report.aside.folders.filter((x) => x.ageDays >= report.days)) move(f.path, () => archiveFolder(f.path, report.aside.archive));
  return done;
}

const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(1)} MB`);
const short = (path) => (inside(path, homedir()) ? `~${path.slice(homedir().length).replace(/\\/g, '/')}` : path);

export function render(report) {
  const { done } = report;
  const lines = [`# Cleanup`, '', `Disk use of all checkouts and worktrees: ${size(report.totalBytes)}.`];
  for (const c of report.checkouts) {
    lines.push('', `## ${c.project}: ${short(c.repo)} (${size(c.bytes)} without worktrees)`);
    for (const w of [...c.worktrees].sort((a, b) => b.bytes - a.bytes)) lines.push(`- ${w.state} ${size(w.bytes)} ${short(w.path)} [${w.branch ?? 'detached'}]: ${w.why}`);
    for (const u of c.untracked) lines.push(`- not a worktree ${size(u.bytes)} ${short(u.path)}`);
  }
  lines.push('', `## Old chief-of-staff files (${report.days} days or more): ${report.oldFiles.length}`);
  for (const f of report.oldFiles) lines.push(`- ${short(f.path)} (${f.ageDays} days)`);
  for (const r of report.reports) lines.push(`- reports are not moved: ${short(r.path)} holds ${size(r.bytes)}`);
  lines.push('', `## Old Docker aside folders: ${report.aside.folders.length}`);
  for (const f of report.aside.folders) lines.push(`- ${short(f.path)} (not changed for ${f.ageDays} days)`);
  if (report.aside.folders.length) lines.push(`- --apply moves a folder of ${report.days} days or more to ${short(report.aside.archive)}. It deletes none.`);
  lines.push('', '## Processes (none is stopped)');
  if (!report.processes) lines.push('- The process list failed.');
  else {
    for (const p of report.processes.list) lines.push(`- pid ${p.pid} ${p.name}, ${p.ageHours ?? '?'} h${p.ports.length ? `, port ${p.ports.join(', ')}` : ''}: ${p.command.slice(0, 200)}`);
    lines.push(`- Other node or uvicorn processes with no project path and no port: ${report.processes.other}`);
  }
  lines.push('');
  if (!done) lines.push('Nothing changed. Run with --apply to archive the old files and folders. It removes no worktree.');
  else {
    lines.push(`Moved ${done.moved.length} old files and folders to an archive. No worktree was removed.`);
    for (const f of done.notMoved) lines.push(`- not moved: ${short(f.from)} (${f.error})`);
  }
  const stale = report.checkouts.flatMap((c) => c.worktrees.filter((w) => w.state === 'stale'));
  if (stale.length) lines.push('', `## Stale worktrees: ${stale.length} (${size(stale.reduce((a, w) => a + w.bytes, 0))})`);
  if (stale.length && report.unreadShells) lines.push(report.unreadShells);
  if (report.removeCommand) {
    lines.push('Only the owner says yes to their removal. First close each shell, editor, dev server and file watcher that uses one. The checks do not see all of them, for example a PowerShell 5.1 window that went into one with cd or Set-Location, or a file watcher. Then run:');
    lines.push(report.removeCommand);
  }
  for (const { path, why } of report.noCommand) lines.push(`- ${short(path)}: no command, ${why}`);
  return lines.join('\n');
}

export function main(argv = process.argv.slice(2)) {
  const value = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const days = Number(value('--days') ?? DEFAULT_DAYS);
  const now = value('--now') ? Date.parse(value('--now')) : Date.now();
  if (!Number.isFinite(days) || days < 1 || !Number.isFinite(now)) {
    console.error('cos cleanup: --days needs a number of 1 or more, --now an ISO time');
    process.exitCode = 2;
    return;
  }
  const fake = value('--processes');
  const report = collect(value('--registry') ?? DEFAULT_REGISTRY, { now, days, ...(fake ? { processes: JSON.parse(readFileSync(fake, 'utf8')) } : {}) });
  if (argv.includes('--apply')) report.done = apply(report, now);
  console.log(argv.includes('--json') ? JSON.stringify(report, null, 2) : render(report));
}
