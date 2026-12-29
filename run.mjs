// How a command name becomes a process on this OS.
// On POSIX these are Node's own functions. On Windows, Node finds only .exe files and
// refuses .cmd files and shebang scripts, so the command is resolved the way Git Bash
// does it: PATH from the child's env, PATHEXT, then the file's kind.
import * as cp from 'node:child_process';
import { accessSync, closeSync, constants as fsConstants, openSync, readSync, statSync } from 'node:fs';
import { basename, delimiter, extname, isAbsolute, join } from 'node:path';

/**
 * A command resolved to what Windows can start.
 * @typedef {{file: string, prefix: string[], viaCmd: boolean}} Resolved
 * `file` is the program to start, `prefix` goes before the caller's arguments, and
 * `viaCmd` says the program is a .cmd/.bat file that cmd.exe must run.
 */

const WIN = process.platform === 'win32';

/** The PATH value the child sees: Node keeps the first key in sort order of those equal to PATH, ignoring case. */
function pathOf(env) {
  const key = Object.keys(env).sort().find((k) => k.toUpperCase() === 'PATH');
  return key ? String(env[key] ?? '') : '';
}

function pathextOf(env) {
  const key = Object.keys(env).sort().find((k) => k.toUpperCase() === 'PATHEXT');
  const value = (key && env[key]) || '.COM;.EXE;.BAT;.CMD';
  return value.split(';').filter(Boolean).map((e) => e.toLowerCase());
}

// Windows has no execute bit: any file counts.
const runnable = (p) => {
  try {
    if (!statSync(p).isFile()) return false;
    if (!WIN) accessSync(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The full path `name` runs from: as given when it holds a slash, else the first PATH
 * dir that has it. On Windows each PATHEXT extension comes before the bare name. Null
 * when nothing matches.
 */
export function which(name, env = process.env) {
  const exts = WIN ? pathextOf(env) : [];
  const tryAt = (base) => [...exts.map((e) => base + e), base].find(runnable) ?? null;
  if (/[\\/]/.test(name)) return tryAt(name);
  for (const entry of pathOf(env).split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!dir || !isAbsolute(dir)) continue;
    const hit = tryAt(join(dir, name));
    if (hit) return hit;
  }
  return null;
}

function shebang(file) {
  const buf = Buffer.alloc(256);
  let n = 0;
  try {
    const fd = openSync(file, 'r');
    try {
      n = readSync(fd, buf, 0, buf.length, 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  const head = buf.subarray(0, n).toString('utf8');
  if (!head.startsWith('#!')) return null;
  const words = head.slice(2).split(/\r?\n/)[0].trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  if (basename(words[0]) === 'env') {
    words.shift();
    if (words[0] === '-S') words.shift();
  } else {
    words[0] = basename(words[0]);
  }
  return words.length ? words : null;
}

/**
 * How Windows starts `cmd`. Null when no file matches, so the caller makes the plain
 * call and the error stays ENOENT.
 * @returns {Resolved | null}
 */
export function resolveCommand(cmd, env = process.env) {
  const file = which(cmd, env);
  if (!file) return null;
  const ext = extname(file).toLowerCase();
  if (ext === '.exe' || ext === '.com') return { file, prefix: [], viaCmd: false };
  if (ext === '.cmd' || ext === '.bat') return { file, prefix: [], viaCmd: true };
  if (ext === '.mjs' || ext === '.cjs' || ext === '.js') return { file: process.execPath, prefix: [file], viaCmd: false };
  const words = shebang(file);
  if (!words) return { file, prefix: [], viaCmd: false };
  const [interpreter, ...flags] = words;
  if (interpreter === 'node') return { file: process.execPath, prefix: [...flags, file], viaCmd: false };
  const inner = resolveCommand(interpreter, env);
  if (!inner || inner.viaCmd) return null;
  return { file: inner.file, prefix: [...inner.prefix, ...flags, file], viaCmd: false };
}

// cmd.exe metacharacters. Each gets a caret; arguments to a .cmd file get two, since
// the batch file's own `%*` line is parsed again (the cross-spawn rule).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** One argument for a .cmd command line: quoted the way the C runtime reads it back, then caret-escaped for cmd.exe twice. */
function cmdArg(arg) {
  let s = String(arg);
  s = s.replace(/(\\*)"/g, '$1$1\\"');
  s = s.replace(/(\\*)$/, '$1$1');
  return `"${s}"`.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

function plan(cmd, args = [], options = {}) {
  if (!WIN) return [cmd, args, options];
  const r = resolveCommand(cmd, options.env ?? process.env);
  if (!r) return [cmd, args, options];
  if (!r.viaCmd) return [r.file, [...r.prefix, ...args], options];
  // cmd.exe stops reading its command line at a line break: the rest of the arguments would be dropped without an error.
  const broken = args.find((x) => /[\r\n]/.test(String(x)));
  if (broken !== undefined) throw new TypeError(`${r.file} is a batch file, and an argument for it holds a line break, which cmd.exe cannot pass on`);
  const line = [r.file.replace(CMD_META, '^$1'), ...args.map(cmdArg)].join(' ');
  const env = options.env ?? process.env;
  const comspec = env.ComSpec || env.COMSPEC || process.env.ComSpec || 'cmd.exe';
  return [comspec, ['/d', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true }];
}

/**
 * The POSIX sh that runs gate commands, and the env to run it with. On Windows outside Git Bash
 * (PowerShell 5.1), PATH holds only Git's cmd folder. Then it is the sh.exe of that Git, with
 * Git's usr/bin first on PATH as in Git Bash, so commands such as cat and sed run too.
 * @returns {{sh: string, env: object}}
 */
export function posixShell(env = process.env) {
  if (!WIN || which('sh', env)) return { sh: 'sh', env };
  const r = cp.spawnSync('git', ['--exec-path'], { encoding: 'utf8', env, windowsHide: true });
  if (r.status !== 0) return { sh: 'sh', env };
  // --exec-path is <Git>/mingw64/libexec/git-core.
  const bin = join(r.stdout.trim(), '..', '..', '..', 'usr', 'bin');
  if (!runnable(join(bin, 'sh.exe'))) return { sh: 'sh', env };
  const key = Object.keys(env).sort().find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { sh: join(bin, 'sh.exe'), env: { ...env, [key]: `${bin}${delimiter}${pathOf(env)}` } };
}

export const spawnSync = (cmd, args, options) => cp.spawnSync(...plan(cmd, args, options));
export const spawn = (cmd, args, options) => cp.spawn(...plan(cmd, args, options));
export const execFileSync = (cmd, args, options) => cp.execFileSync(...plan(cmd, args, options));
