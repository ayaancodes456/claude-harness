#!/usr/bin/env node
// PreToolUse hook on the Bash and PowerShell tools: turns CLAUDE.md rules into walls. A PowerShell command is first
// rewritten as sh text (fromPowerShell), so both tools meet the same checks; `cmd /c` and `powershell -Command` strings
// are read like `sh -c`. On Windows a command name is read without case or a .exe ending (commandName).
//   1. `git push` goes only to `origin` (a named remote, a URL, or the branch's default push remote).
//   2. `gh pr ...` and `gh repo ...` name the repo (-R/--repo) and it is the owner/repo of the folder's origin.
//   3. `cos.mjs pr-automerge` and `HARNESS_AUTOMERGE=1 gh pr merge` are refused: the PR steward never merges.
//      `gh pr merge` runs only when `cos.mjs pr-check` passes: checks green, a named reviewer (Opus for large or risky
//      diffs), two Opus senior review records for a risky diff, Asked vs delivered with a scope pass, a Security audit
//      line, and no open owner questions on a public base.
//   4. `vercel` never creates a project (the owner does) and never goes to production without the owner's go-ahead
//      (HARNESS_OWNER_GO_LIVE=1 on that one command, set by the hub after the owner says yes in chat). For a real-data
//      project that is not live yet, the flag is accepted only when `cos.mjs ready <project>` passes; live projects are report only.
//   5. Commands that upgrade a plan, add billing or create a paid resource on a service the projects use (vercel, GitHub
//      billing) need HARNESS_OWNER_SPEND=1 on that one command, set by the hub after the owner says yes in chat.
//   6. `git push` (git aliases read first) or a `gh api` write (merges, refs, contents, GraphQL ref and commit mutations) to a
//      branch projects.json declares public needs HARNESS_OWNER_PUSH=1 on that one command, set the same way; `gh api` calls
//      that merge a PR, and GraphQL the wall can't read, are refused, so every PR merge goes through rule 3.
//   7. `vercel curl` is refused for every session: it auto-creates a deployment-protection bypass secret on the project.
//   8. Git commands that throw away work are refused: `reset --hard`, `clean`, `checkout` with paths (`--`, `.`, or a
//      word that is a path and not a ref), `restore` and `stash drop`. `checkout -p` with paths stays allowed;
//      --ours, --theirs, -m, --merge and --conflict stay allowed only when every named path is an unmerged file
//      (`git ls-files -u`); a folder or a glob is refused.
//   9. Printing a secret env file (`.env`, `.env.<suffix>`, not an example, sample or template, or a glob that can match
//      one) with a reader such as cat, grep, type or Get-Content is refused. `< file` and `$(< file)` are refused for
//      every command, loops included (`while read l; do ...; done < .env`). Rule 9 reads what the agent typed, not the
//      text of a script file or package script it runs. Allowed: grep and rg with -q, -c or -l (or --quiet, --silent,
//      --count, --files-with-matches) and no long option that takes the next word, Select-String -Quiet, wc and such
//      a quiet grep or rg on `< file`, a grep --exclude, --exclude-dir or --include or an rg -g or --glob that names
//      the file, `source .env`, `set -a; . ./.env; set +a`, a program's --env-file flag, and cp, ls, test -f and
//      writes. A reader piped into another command (`export $(cat .env | xargs)`) is refused: its output may reach
//      the chat log.
//   Rules 8 and 9 have no override: the owner runs such a command in their own terminal.
//   10. In a project whose `steward` in projects.json is an object, `gh pr merge`, `gh pr ready`, adding a reviewer, a
//      force push and every `gh` write that posts or changes something on GitHub (pr comment or review, issue comment,
//      `gh api` writes to its repo) need HARNESS_OWNER_PR=1 on that one command, set by the hub after the owner says yes
//      in chat. `"post": true` there lets comments and reviews through. One post needs no flag: a one-line
//      "Reviewed by Ayaan:" reply on a review thread of a PR that a listed author opened, typed alone on its line.
//   11. In a project whose gate has a step with "full": true, `gh pr create` needs --draft, and `gh pr ready` needs a
//      full gate pass (`gate/qa-gate.mjs full`) of the PR's head commit, typed alone on its line. No override. There,
//      `gh api graphql` with markPullRequestReadyForReview is refused too.
// Every rule also reads the commands a shell with no -c gets on stdin from a heredoc (`bash <<EOF`) or from echo
// (`echo '...' | bash`).
// Any error of its own lets the command through (exit 0, no output), so a bug here never blocks a shell command.
import { spawnSync } from './run.mjs';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goLiveBlockMessage, goLiveVerdict, projectForFolder } from './ready.mjs';
import { FULL_RUN, hasFullPass, anyFullGate, needsFullPass } from './gate/full-pass.mjs';

const HARNESS = dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
// Git Bash sets HOME on Windows, and tests set it everywhere; homedir() ignores it on Windows.
const homeDir = () => process.env.HOME || homedir();
/** The program a command word runs: its last path part; on Windows also lower case, without .exe, .cmd, .bat or .com. */
export const commandName = (word) => {
  const name = basename(word);
  return WIN ? name.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '') : name;
};

// cos.mjs is loaded inside try/catch so a failure there can only break the go-live check (which then fails closed), never every wall.
let loadRegistry = null;
let registryLoadError = null;
try {
  ({ loadRegistry } = await import('./cos.mjs'));
} catch (e) {
  registryLoadError = e;
}
const registryError = (e) => `${REGISTRY_UNREADABLE} (${String(e?.message ?? e).replace(/\s+/g, ' ').trim().slice(0, 200)})`;
const REGISTRY_UNREADABLE = 'the registry could not be read, so the harness cannot tell whether this project is ready: fix projects.json';

export const OPEN = '(';
export const CLOSE = ')';

const HEREDOC = /^<<(-?)[ \t]*(['"]?)([A-Za-z0-9_.-]+)\2/;

/** At a `<<`, the heredoc it starts ({delim, strip, end: index past the delimiter word}), or null. */
function heredocAt(src, i) {
  if (src[i + 2] === '<' || src[i - 1] === '<') return null;
  const m = src.slice(i, i + 200).match(HEREDOC);
  return m ? { delim: m[3], strip: m[1] === '-', end: i + m[0].length } : null;
}

function skipBodies(src, nl, pending) {
  let i = nl;
  for (const h of pending.splice(0)) {
    const lines = [];
    while (i < src.length) {
      const next = src.indexOf('\n', i + 1);
      const line = src.slice(i + 1, next < 0 ? src.length : next);
      i = next < 0 ? src.length : next;
      const text = h.strip ? line.replace(/^\t+/, '') : line;
      if (text === h.delim) break;
      lines.push(text);
    }
    h.text = lines.join('\n');
  }
  return i;
}

/** Index just past the `)` that closes the `$(` whose `(` is at `at`. Skips quoted text and heredoc bodies. */
function closeParen(src, at) {
  let depth = 0;
  const pending = [];
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') i++;
    else if (c === "'") {
      const j = src.indexOf("'", i + 1);
      i = j < 0 ? src.length : j;
    } else if (c === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === '\\') i++;
    } else if (c === '<' && src[i + 1] === '<') {
      const h = heredocAt(src, i);
      if (h) {
        pending.push(h);
        i = h.end - 1;
      } else i += 2;
    } else if (c === '\n' && pending.length) i = skipBodies(src, i, pending);
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return src.length;
}

/** Index of the backtick that closes the one at `at`. */
function closeTick(src, at) {
  for (let i = at + 1; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === '`') return i;
  }
  return src.length;
}

/**
 * Splits a shell command into simple commands, each a list of words, with quotes removed.
 * Separators: && || ; | & newline. A subshell `( ... )` comes out as [OPEN], its commands, [CLOSE];
 * so does a `$( ... )` or backtick substitution, even inside double quotes. Heredoc bodies are
 * text, not commands, and are skipped. Best effort: no globbing. When `inputs` is given, what each command reads on
 * stdin is pushed to it, with `words` the command's own word list: `{words, file}` for `< file`, `{words, text}`
 * for a heredoc body, and `{words, from}` for a pipe, with `from` the words of the command before the `|`.
 * @returns {string[][]}
 */
export function splitCommands(src, inputs = null) {
  const cmds = [];
  const subs = [];
  const heredocs = [];
  let words = [];
  let word = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endCmd = () => {
    endWord();
    if (words.length) cmds.push(words);
    words = [];
    for (const inner of subs.splice(0)) cmds.push([OPEN], ...splitCommands(inner, inputs), [CLOSE]);
  };
  const substitution = (i) => {
    const end = src[i] === '`' ? closeTick(src, i) : closeParen(src, i + 1);
    subs.push(src[i] === '`' ? src.slice(i + 1, end) : src.slice(i + 2, end - 1));
    word += src.slice(i, end + (src[i] === '`' ? 1 : 0));
    inWord = true;
    return src[i] === '`' ? end : end - 1;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      word += j < 0 ? src.slice(i + 1) : src.slice(i + 1, j);
      inWord = true;
      i = j < 0 ? src.length : j;
    } else if (c === '"') {
      inWord = true;
      for (i++; i < src.length && src[i] !== '"'; i++) {
        if (src[i] === '`' || (src[i] === '$' && src[i + 1] === '(')) {
          i = substitution(i);
          continue;
        }
        if (src[i] === '\\' && i + 1 < src.length && '"\\$`\n'.includes(src[i + 1])) i++;
        word += src[i];
      }
    } else if (c === '`') i = substitution(i);
    else if (c === '$' && (src[i + 1] === "'" || src[i + 1] === '"')) continue;
    else if (c === '$' && src[i + 1] === '(' && src[i + 2] === '(') {
      const end = closeParen(src, i + 1);
      word += src.slice(i, end);
      inWord = true;
      i = end - 1;
    } else if (c === '$' && src[i + 1] === '(') i = substitution(i);
    else if (c === '\\') {
      if (src[i + 1] !== '\n') {
        word += src[i + 1] ?? '';
        inWord = true;
      }
      i++;
    } else if (c === '#' && !inWord) {
      while (i < src.length && src[i] !== '\n') i++;
      endCmd();
    } else if (c === '<' && src[i + 1] === '<' && heredocAt(src, i)) {
      endWord();
      const h = heredocAt(src, i);
      heredocs.push(h);
      inputs?.push(Object.assign(h, { words }));
      i = h.end - 1;
    } else if ((c === '>' || c === '<') && src[i + 1] !== '(') {
      // A redirection ends the word (`vercel>log`) and its target is not part of the command.
      if (inWord && /^\d+$/.test(word)) {
        word = '';
        inWord = false;
      } else endWord();
      let op = c;
      while ('<>&|'.includes(src[i + 1] ?? 'x')) op += src[++i];
      while (src[i + 1] === ' ' || src[i + 1] === '\t') i++;
      let target = '';
      for (i++; i < src.length && !' \t\n;&|()<>'.includes(src[i]); i++) {
        if (src[i] === '\\') target += src[++i] ?? '';
        else if (src[i] === '`' || (src[i] === '$' && src[i + 1] === '(')) i = substitution(i);
        else if (src[i] === '"') {
          for (i++; i < src.length && src[i] !== '"'; i++) {
            if (src[i] === '\\') target += src[++i] ?? '';
            else if (src[i] === '`' || (src[i] === '$' && src[i + 1] === '(')) i = substitution(i);
            else target += src[i];
          }
        } else if (src[i] === "'") {
          const j = src.indexOf("'", i + 1) < 0 ? src.length : src.indexOf("'", i + 1);
          target += src.slice(i + 1, j);
          i = j;
        } else target += src[i];
      }
      if (inputs && (op === '<' || op === '<>')) inputs.push({ words, file: target });
      word = '';
      inWord = false;
      i--;
    } else if (c === '\n') {
      endCmd();
      if (heredocs.length) i = skipBodies(src, i, heredocs);
    } else if (' \t'.includes(c)) endWord();
    else if (c === '(' || c === ')') {
      endCmd();
      cmds.push([c === '(' ? OPEN : CLOSE]);
    } else if (c === '|' && src[i + 1] !== '|' && src[i - 1] !== '|') {
      const from = words;
      endCmd();
      inputs?.push({ words, from });
    } else if (';&|\n'.includes(c)) endCmd();
    else {
      word += c;
      inWord = true;
    }
  }
  endCmd();
  return cmds;
}

const ENV_ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=/;
// Prefix commands that run the rest of the line, with the options of theirs that take a value.
const WRAPPERS = {
  command: [],
  builtin: [],
  exec: ['-a'],
  time: [],
  nohup: [],
  env: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'],
  sudo: ['-u', '--user', '-g', '--group', '-U', '--other-user', '-C', '--close-from', '-D', '--chdir', '-h', '--host', '-p', '--prompt', '-r', '--role', '-t', '--type', '-T', '--command-timeout'],
  nice: ['-n', '--adjustment'],
  stdbuf: ['-i', '-o', '-e', '--input', '--output', '--error'],
  caffeinate: ['-t', '-w'],
  arch: ['-arch'],
  script: ['-t'],
  flock: ['-w', '-E'],
  watch: ['-n', '-d'],
  unbuffer: [],
  doas: ['-u', '-C'],
  noglob: [],
  nocorrect: [],
  corepack: [],
  busybox: [],
  'cross-env': [],
  dotenv: ['-e', '-p', '--path', '-c'],
  'env-cmd': ['-f', '-e'],
  xargs: ['-I', '-J', '-L', '-n', '-P', '-R', '-s', '-S', '-d', '-E', '-a'],
  parallel: ['-I', '-j', '-n', '-P', '-S', '-a'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
};
// Shell syntax that can stand before the command it runs: `if x; then vercel ...; fi`, `{ vercel ...; }`, `! vercel ...`.
const SHELL_WORDS = new Set(['{', '}', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'fi', 'done']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'fish']);
const REMOTE_CONFIG = /^(remote\.|url\.|branch\.[^=]*\.(remote|pushremote)=)/i;

/** Drops `FOO=1`, `env`, `sudo`, `timeout 30` and similar prefixes. Returns {env, words}; xargs is true when xargs or parallel adds arguments the wall can't see. */
function unwrap(words) {
  const env = {};
  let chdir = null;
  let inner = null;
  let xargs = false;
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const assign = w.match(ENV_ASSIGN);
    if (assign) {
      // `NAME+=x` adds to a value the wall can't read.
      env[assign[1]] = `${assign[2] ? `$${assign[1]}` : ''}${w.slice(assign[0].length)}`;
      i++;
      continue;
    }
    if (SHELL_WORDS.has(w)) {
      i++;
      continue;
    }
    if (commandName(w) === 'node') {
      // `node [options] .../queue.mjs run [--] cmd`: the command after it is what runs.
      let j = i + 1;
      while (j < i + 7 && j < words.length && !(/(^|\/)queue\.mjs$/.test(words[j]) && words[j + 1] === 'run')) j++;
      if (j < i + 7 && j < words.length) {
        i = words[j + 2] === '--' ? j + 3 : j + 2;
        continue;
      }
    }
    const wrapper = commandName(w);
    const valued = Object.hasOwn(WRAPPERS, wrapper) ? WRAPPERS[wrapper] : null;
    if (!valued) break;
    if (['xargs', 'parallel'].includes(wrapper)) xargs = true;
    for (i++; i < words.length && words[i].startsWith('-'); i++) {
      const isEnvSudo = ['env', 'sudo'].includes(wrapper);
      const attached = words[i].match(/^--chdir=(.*)$/) ?? (isEnvSudo ? words[i].match(/^-[CD](.+)$/) : null);
      if (attached && isEnvSudo) chdir = attached[1];
      if (['script', 'flock'].includes(wrapper) && words[i] === '-c') {
        inner = words[++i] ?? null;
        continue;
      }
      if (!valued.includes(words[i])) continue;
      if (['env', 'sudo'].includes(wrapper) && ['-C', '--chdir', '-D'].includes(words[i]) && !(wrapper === 'sudo' && words[i] === '-C')) chdir = words[i + 1] ?? '';
      i++;
    }
    if (['timeout', 'script', 'flock'].includes(wrapper)) i++;
    if (wrapper === 'flock' && words[i] === '-c') {
      inner = words[i + 1] ?? null;
      i += 2;
    }
  }
  return { env, words: words.slice(i), chdir, inner, xargs };
}

/** `owner/repo` (lowercase) from `[HOST/]OWNER/REPO`, a github URL or an scp-style remote; null otherwise. */
export function repoOf(s) {
  const t = String(s ?? '').trim().replace(/\.git\/?$/, '').replace(/\/$/, '');
  const url = t.match(/github\.com[:/]+([^/\s]+)\/([^/\s#?]+)/i);
  if (url) return `${url[1]}/${url[2]}`.toLowerCase();
  const bare = t.match(/^(?:[\w.-]+\/)?([\w.-]+)\/([\w.-]+)$/);
  if (bare && !t.includes(':')) return `${bare[1]}/${bare[2]}`.toLowerCase();
  return null;
}

const looksLikeUrl = (s) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[^/\s]+@[^:\s]+:/.test(s) || /^file:/.test(s) || s.startsWith('/') || s.startsWith('.') || s.startsWith('~');

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

const FRESH_FIX = (b) => `Fix: \`git switch ${b} && git fetch origin && git merge --ff-only origin/${b}\`, then check that \`git rev-parse HEAD origin/${b}\` prints the same commit twice, and run the deploy again.`;

/**
 * Is the checkout a production deploy would build from exactly origin's default branch? Fetches first.
 * @returns {{ok: true} | {problem: string} | null} null when there is no git repo or no origin to compare with
 */
export function checkDeployFreshness(dir) {
  // One verdict per folder per hook call: two deploys on one line must not each pay for a fetch.
  if (freshnessCache.has(dir)) return freshnessCache.get(dir);
  const v = freshnessOf(dir);
  freshnessCache.set(dir, v);
  return v;
}
const freshnessCache = new Map();

// Git with the hook's own environment cleaned: no GIT_DIR or GIT_WORK_TREE from outside, no index rewrite, no prompts, no waiting on an ssh host-key question.
const cleanGitEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10' });
const runGit = (top, args, cap = 5000) => {
  const timeout = Math.min(cap, vercelDeadline - Date.now());
  if (timeout < 1000) return { status: null, stdout: '', stderr: 'the hook time budget ran out', budget: true };
  return spawnSync('git', ['-C', top, ...args], { encoding: 'utf8', timeout, env: cleanGitEnv() });
};

const hasGitMarker = (d) => {
  for (let at = resolve(d); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true;
    if (dirname(at) === at) return false;
  }
};

function freshnessOf(dir) {
  const fail = (what, reason) => ({ problem: `${what} failed in ${dir} (${String(reason || 'no reason given').replace(/\s+/g, ' ').trim().slice(0, 160)}), so the wall can't tell whether this copy is current. It refuses rather than guess. Get online or fix the repo, run \`git fetch origin && git merge --ff-only origin/<default branch>\`, then deploy again.` });
  const out = (r) => (r.status === 0 ? r.stdout.trim() : null);
  const toplevel = (d) => {
    const r = runGit(d, ['rev-parse', '--show-toplevel']);
    return r.status === 0 ? r.stdout.trim() : r;
  };
  let top = toplevel(dir);
  if (typeof top !== 'string') {
    // Only a folder with no .git anywhere above it counts as "no repo": a broken .git or a timeout must not switch the check off.
    return hasGitMarker(dir) ? fail('`git rev-parse`', top.stderr || top.error?.message) : null;
  }
  // A repo with no origin (even a nested `git init`) has nothing to compare with: the enclosing repo, if any, is the one checked.
  for (;;) {
    const remoteUrl = runGit(top, ['remote', 'get-url', 'origin']);
    if (remoteUrl.status === 0) break;
    const remotes = runGit(top, ['remote']);
    if (remoteUrl.budget || remotes.status !== 0) return fail('`git remote get-url origin`', remoteUrl.stderr || remotes.stderr);
    if (remotes.stdout.split('\n').includes('origin')) return fail('`git remote get-url origin`', remoteUrl.stderr);
    const up = toplevel(dirname(top));
    if (typeof up !== 'string') return up.budget ? fail('`git rev-parse`', up.stderr) : null;
    top = up;
  }
  const fetched = runGit(top, ['fetch', '--quiet', '--no-recurse-submodules', 'origin'], 20_000);
  if (fetched.status !== 0) return fail('`git fetch origin`', fetched.stderr || fetched.error?.message);
  // Ask the remote for its default branch: the local origin/HEAD is never updated by fetch and can be edited.
  const ls = runGit(top, ['ls-remote', '--symref', 'origin', 'HEAD'], 20_000);
  const def = ls.status === 0 ? ls.stdout.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1] ?? null : null;
  if (!def) return fail('`git ls-remote --symref origin HEAD`', ls.stderr || 'origin names no default branch');
  const branch = out(runGit(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']));
  if (branch !== def) return { problem: `${top} is on ${branch ? `branch "${branch}"` : 'a detached HEAD'}, not origin's default branch "${def}". ${FRESH_FIX(def)}` };
  // A folder git ignores (a build output with its own link) is not covered by the checkout's state.
  if (dir !== top && runGit(top, ['check-ignore', '-q', dir]).status === 0) return { problem: `${dir} is ignored by git, so its content is not what is on ${def}. Deploy from the repo's own folder: ${FRESH_FIX(def)}` };
  const status = runGit(top, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none', '--', '.', ':(exclude,glob)**/.vercel/**']);
  if (status.status !== 0) return fail('`git status`', status.stderr);
  if (status.stdout.trim()) return { problem: `${top} has uncommitted or untracked files, so what would go live is not what is on ${def}. Commit them through a PR or discard them, then ${FRESH_FIX(def)}` };
  const head = out(runGit(top, ['rev-parse', 'HEAD']));
  const remote = out(runGit(top, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${def}`]));
  if (!head || !remote) return { problem: `origin/${def} is missing in ${top} after the fetch. ${FRESH_FIX(def)}` };
  if (head === remote) return { ok: true };
  const behind = out(runGit(top, ['rev-list', '--count', `HEAD..${remote}`]));
  const ahead = out(runGit(top, ['rev-list', '--count', `${remote}..HEAD`]));
  return { problem: `${top} is not at origin/${def}: ${behind ?? '?'} commit(s) behind and ${ahead ?? '?'} ahead (HEAD ${head.slice(0, 9)}, origin/${def} ${remote.slice(0, 9)}). ${FRESH_FIX(def)}` };
}

/** The default deps: real git and the real pr-check. Tests swap pr-check through GH_BIN (cos-tools reads it). */
export const realDeps = {
  originUrl: (cwd) => git(cwd, ['remote', 'get-url', 'origin']),
  config: (cwd, key) => git(cwd, ['config', '--get', key]),
  linked: (dir) => existsSync(join(dir, '.vercel', 'project.json')),
  // Read-only: asks Vercel whether the owner's scope already has this project (name or id). Any failure counts as "no".
  projectExists: (name, scope) => {
    const timeout = vercelTimeLeft(20_000);
    if (!timeout) return false;
    const r = spawnSync(vercelBin(), ['project', 'inspect', name, ...(scope ? ['--scope', scope] : [])], { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
    return r.status === 0;
  },
  // Read-only GET of the project a linked folder points at. Returns null when it can't be read.
  vercelProject: (dir) => {
    let link;
    try {
      link = JSON.parse(readFileSync(join(dir, '.vercel', 'project.json'), 'utf8'));
    } catch {
      return null;
    }
    if (typeof link.projectId !== 'string' || !/^[\w-]+$/.test(link.projectId)) return null;
    const team = typeof link.orgId === 'string' && /^team_[\w-]+$/.test(link.orgId) ? `?teamId=${link.orgId}` : '';
    const key = `${link.projectId}${team}`;
    if (vercelLookups.has(key)) return vercelLookups.get(key);
    const timeout = vercelTimeLeft(15_000);
    if (!timeout) return null;
    const r = spawnSync(vercelBin(), ['api', `/v9/projects/${key}`], { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) return null;
    try {
      const p = JSON.parse(r.stdout);
      const guards = (x) => PROTECTED_TYPES.has(x?.deploymentType);
      const project = { name: p.name ?? link.projectId, protected: guards(p.ssoProtection) || guards(p.passwordProtection), hasProduction: Boolean(p.targets?.production) };
      vercelLookups.set(key, project);
      return project;
    } catch {
      return null;
    }
  },
  deployFreshness: (dir) => checkDeployFreshness(dir),
  branch: (cwd) => git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
  pathExists: (cwd, p) => existsSync(resolve(cwd, hostPath(p))),
  isRef: (cwd, name) => git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`]) !== null,
  // The unmerged files that the pathspecs name, as paths from cwd. null when git can't tell.
  unmergedFiles: (cwd, paths) => {
    const out = git(cwd, ['ls-files', '-u', '-z', '--', ...paths]);
    return out === null ? null : out.split('\0').filter(Boolean).map((entry) => entry.slice(entry.indexOf('\t') + 1));
  },
  branchExists: (cwd, name) => git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null,
  configAll: (cwd, key) => git(cwd, ['config', '--get-all', key])?.split('\n') ?? [],
  // The main checkout of a linked worktree, which may sit outside the folder the registry lists.
  mainCheckout: (cwd) => {
    const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    return common ? dirname(common) : null;
  },
  defaultBranch: (cwd) => git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])?.replace(/^origin\//, '') ?? null,
  registry: () => {
    if (!loadRegistry) throw registryLoadError ?? new Error('registry loader missing');
    return loadRegistry(join(HARNESS, 'projects.json'));
  },
  prAuthor: (repo, number, timeout) => {
    const r = spawnSync(process.env.GH_BIN || 'gh', ['api', `repos/${repo}/pulls/${number}`, '--jq', '.user.login'], { encoding: 'utf8', timeout });
    return r.status === 0 ? r.stdout.trim() : null;
  },
  prHead: (repo, number, timeout) => {
    const r = spawnSync(process.env.GH_BIN || 'gh', ['api', `repos/${repo}/pulls/${number}`, '--jq', '.head.sha'], { encoding: 'utf8', timeout });
    return r.status === 0 ? r.stdout.trim() : null;
  },
  hasFullPass,
  prCheck: (ref) => {
    const r = spawnSync(process.execPath, [join(HARNESS, 'cos.mjs'), 'pr-check', ref], { encoding: 'utf8', timeout: 60_000 });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, error: r.error?.message };
  },
  // null when no go-live rule applies, else {project, ok, lines} from `cos.mjs ready`'s own logic, or {error} when the registry can't be read.
  goLiveReady: (folder, args) => {
    try {
      if (!loadRegistry) throw registryLoadError ?? new Error('registry loader missing');
      return goLiveVerdict(loadRegistry(join(HARNESS, 'projects.json')), folder, undefined, args);
    } catch (e) {
      return { error: registryError(e) };
    }
  },
};

// Every value Vercel documents for Deployment Protection covers preview URLs. Anything else counts as unprotected.
const PROTECTED_TYPES = new Set(['all', 'preview', 'prod_deployment_urls_and_all_previews', 'all_except_custom_domains']);
// Vercel lookups share one time budget per hook call, kept well under the 45s hook timeout: a killed hook lets the command run.
let vercelDeadline = 0;
let vercelIdsNamed = false;
let lineSawOther = false;
let deployPrior = false;
let lineText = '';
// The command as the session typed it, before a PowerShell line is rewritten; '' when the two differ.
let lineTyped = '';
const LINE_HAS_PLUMBING = /[`<>|]|\$[('"]|(?<!&)&(?!&)/;
const HARMLESS_BEFORE = new Set(['cd', 'pushd', 'popd', 'export', 'true', ':', 'set', 'unset']);
// A shell startup file can export the ids for every later command, where no one command shows them.
const rcNamesVercelIds = () => ['.zshenv', '.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile'].some((f) => {
  try {
    return /VERCEL_(PROJECT|ORG)_ID/.test(readFileSync(join(homeDir(), f), 'utf8'));
  } catch {
    return false;
  }
});
const vercelLookups = new Map();
const vercelTimeLeft = (cap) => {
  const left = Math.min(cap, vercelDeadline - Date.now());
  return left >= 1000 ? left : 0;
};
const vercelBin = () => process.env.VERCEL_BIN || (existsSync(join(homeDir(), '.local', 'bin', 'vercel')) ? join(homeDir(), '.local', 'bin', 'vercel') : 'vercel');

/**
 * A folder or file word from a command as a path on this machine. `~`, $HOME and ${HOME}
 * are the home folder. On Windows the hook's commands run in Git Bash, so /c/x is C:\\x
 * and /tmp is the temp folder.
 */
const hostPath = (p) => {
  const t = p.replace(/^(\$HOME|\$\{HOME\})(?=\/|$)/, '~');
  const word = t === '~' ? homeDir() : t.startsWith('~/') ? join(homeDir(), t.slice(2)) : t;
  if (!WIN) return word;
  const drive = word.match(/^\/([a-z])(?=\/|$)/i);
  if (drive) return `${drive[1].toUpperCase()}:\\${word.slice(3)}`;
  if (/^\/tmp(?=\/|$)/.test(word)) return join(tmpdir(), word.slice(4));
  return word;
};
const absWord = (t) => /^[/~]/.test(t) || isAbsolute(t);

// ---- git push ----

const GIT_GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const PUSH_VALUE = new Set(['-o', '--push-option', '--receive-pack', '--exec']);

/** Returns a reason string when this `git ...` invocation pushes somewhere other than origin, else null. */
function checkGit(args, cwd, deps) {
  let dir = cwd;
  let override = null;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) break;
    if (a === '-C') dir = resolve(dir, hostPath(args[++i] ?? '.'));
    else if (a === '-c' && REMOTE_CONFIG.test(args[i + 1] ?? '')) override = args[++i];
    else if (GIT_GLOBAL_VALUE.has(a)) i++;
  }
  if (args[i] !== 'push') return null;
  if (override) return `\`git -c ${override} push\` changes where the push goes. Push only to origin as configured: \`git push origin <branch>\`.`;
  let remote = null;
  for (let j = i + 1; j < args.length; j++) {
    const a = args[j];
    if (a === '--') {
      remote ??= args[j + 1] ?? null;
      break;
    }
    if (a.startsWith('--repo=')) remote = a.slice(7);
    else if (a === '--repo') remote = args[++j] ?? null;
    else if (PUSH_VALUE.has(a)) j++;
    else if (!a.startsWith('-')) {
      remote ??= a;
      break;
    }
  }
  if (remote === null) {
    const b = deps.branch(dir);
    remote = (b && deps.config(dir, `branch.${b}.pushRemote`)) || deps.config(dir, 'remote.pushDefault') || (b && deps.config(dir, `branch.${b}.remote`)) || 'origin';
    if (remote === 'origin') return null;
    return `\`git push\` with no remote would push to "${remote}" (this branch's default push remote), not origin. Push only to origin: \`git push origin <branch>\`.`;
  }
  if (remote === 'origin') return null;
  if (looksLikeUrl(remote)) {
    const target = repoOf(remote);
    const origin = repoOf(deps.originUrl(dir));
    if (target && origin && target === origin) return null;
    return `\`git push ${remote}\` pushes to a URL, not to origin${origin ? ` (${origin})` : ''}. Push only to origin: \`git push origin <branch>\`.`;
  }
  return `\`git push ${remote}\` pushes to the "${remote}" remote. Push only to origin, never to another remote such as someone else's upstream: \`git push origin <branch>\`.`;
}

const OWNER_RUNS_IT = 'If the owner really wants it, the owner runs it in their own terminal.';
const DISCARD_FIX = `To set work aside, use \`git stash\` (and \`git stash pop\` to get it back); to undo a commit and keep its changes, use \`git reset --soft HEAD~1\`. ${OWNER_RUNS_IT}`;
const discard = (what, why, fix = DISCARD_FIX) => `Rule 8: \`${what}\` ${why}, and nothing can bring that work back. ${fix}`;
const CHECKOUT_PATCH = /^(-p|--patch)$/;
// checkout options that resolve a conflict. On a path that is not an unmerged file, git restores it from the index and unstaged edits are lost.
const CHECKOUT_CONFLICT = /^(--ours|--theirs|-m|--merge|--conflict(=.*)?)$/;
const CHECKOUT_CREATE = new Set(['-b', '-B', '--orphan', '-t', '--track']);
const CHECKOUT_VALUE = new Set(['-b', '-B', '--orphan', '--conflict', '--pathspec-from-file']);
const XARGS_INPUT = '<xargs input>';

function checkoutNamesPaths(rest, dir, deps) {
  if (rest.some((a) => CHECKOUT_PATCH.test(a))) return false;
  const dashes = rest.indexOf('--');
  const opts = dashes < 0 ? rest : rest.slice(0, dashes);
  if (dashes >= 0 && rest.length > dashes + 1) return true;
  if (opts.some((a) => a === '--pathspec-from-file' || a.startsWith('--pathspec-from-file='))) return true;
  const positionals = [];
  for (let j = 0; j < opts.length; j++) {
    if (CHECKOUT_VALUE.has(opts[j])) j++;
    else if (!opts[j].startsWith('-') || opts[j] === '-') positionals.push(opts[j]);
  }
  if (positionals.length >= 2) return !opts.some((a) => CHECKOUT_CREATE.has(a) || a.startsWith('--track='));
  if (positionals.length !== 1) return false;
  const [word] = positionals;
  // A ref never holds `*`, `?` or `[` (git check-ref-format), so such a word is a pathspec, as is one with pathspec magic (`:/src`).
  if (word === '.' || word === XARGS_INPUT || /[*?[]/.test(word) || word.startsWith(':')) return true;
  if (word === '-' || dir === null || /[$`]/.test(word)) return false;
  return deps.pathExists(dir, word) && !deps.isRef(dir, word);
}

function checkDiscard(sub, rest, dir, deps) {
  const dashes = rest.indexOf('--');
  const opts = dashes < 0 ? rest : rest.slice(0, dashes);
  // git takes a prefix of a long option, so `--har` is `--hard`.
  if (sub === 'reset' && opts.some((a) => a.length > 2 && '--hard'.startsWith(a))) return discard('git reset --hard', 'overwrites every uncommitted change in the work tree and the index');
  if (sub === 'clean') return discard(`git clean ${rest.join(' ')}`.trim(), 'deletes untracked files, which git never saved', `To set untracked files aside, use \`git stash -u\`. ${OWNER_RUNS_IT}`);
  if (sub === 'restore') return discard(`git restore ${rest.join(' ')}`.trim(), 'overwrites the named files with their saved version');
  if (sub === 'stash' && opts.find((a) => !a.startsWith('-')) === 'drop') return discard(`git stash ${rest.join(' ')}`, 'deletes a stash', `Leave the stash in place; \`git stash list\` shows it and \`git stash pop\` applies it. ${OWNER_RUNS_IT}`);
  if (sub !== 'checkout' || !checkoutNamesPaths(rest, dir, deps)) return null;
  const what = `git checkout ${rest.join(' ')}`;
  if (!opts.some((a) => CHECKOUT_CONFLICT.test(a))) return discard(what, 'overwrites the named paths with their saved version', `To switch branches, use \`git switch <branch>\`; to set work aside, use \`git stash\`. ${OWNER_RUNS_IT}`);
  const paths = checkoutPaths(rest);
  const unmerged = paths.length && dir !== null ? deps.unmergedFiles(dir, paths)?.map(plainPath) : null;
  // git reads a path as a glob, so `h[1].txt` would also take `h1.txt`.
  if (unmerged && paths.every((p) => !/[*?[]/.test(p) && unmerged.includes(plainPath(p)))) return null;
  return discard(what, 'overwrites every named path that is not an unmerged file with its saved version', `To resolve a conflict, name each conflicted file: \`git checkout --theirs <file>\` (\`git status\` lists them), never a folder or a glob. ${OWNER_RUNS_IT}`);
}

const plainPath = (p) => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '');

function checkoutPaths(rest) {
  const dashes = rest.indexOf('--');
  if (dashes >= 0) return rest.slice(dashes + 1);
  const paths = [];
  for (let j = 0; j < rest.length; j++) {
    if (CHECKOUT_VALUE.has(rest[j])) j++;
    else if (!rest[j].startsWith('-')) paths.push(rest[j]);
  }
  return paths;
}

const FILE_READERS = new Set(['cat', 'bat', 'less', 'more', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'gawk', 'cut', 'sort', 'uniq', 'nl', 'tac', 'strings', 'xxd', 'od', 'hexdump', 'base64', 'type', 'findstr', 'get-content', 'gc', 'select-string', 'sls']);

const SECRET_ENV_NAMES = ['.env', '.env.x', '.env.local', '.env.x.local', '.env.development.local', '.env.production.local', '.env.test.local', '.env.development', '.env.dev', '.env.production', '.env.prod', '.env.staging', '.env.test'];

function braceParts(word) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < word.length; i++) {
    if (word[i] !== '{') continue;
    let j = i + 1;
    while (j < word.length && word[j] !== '{' && word[j] !== '}') j++;
    if (word[j] === '}' && word.slice(i + 1, j).includes(',')) {
      parts.push(word.slice(from, i), word.slice(i + 1, j).split(','));
      from = j + 1;
      i = j;
    } else i = j - 1;
  }
  parts.push(word.slice(from));
  return parts;
}

function braces(word) {
  let words = [word];
  for (let level = 0; level < 8; level++) {
    const next = [];
    let grew = false;
    for (const w of words) {
      if (next.length >= 64) break;
      const parts = braceParts(w);
      if (parts.length === 1) {
        next.push(w);
        continue;
      }
      grew = true;
      // An odometer over the groups, the last one turning fastest: the order bash prints them in.
      const pick = new Array((parts.length - 1) / 2).fill(0);
      for (let g = 0; g >= 0 && next.length < 64; ) {
        next.push(parts.map((p, k) => (k % 2 ? p[pick[(k - 1) / 2]] : p)).join(''));
        for (g = pick.length - 1; g >= 0 && ++pick[g] === parts[2 * g + 1].length; g--) pick[g] = 0;
      }
    }
    words = next;
    if (!grew) break;
  }
  return words;
}

function globTokens(glob) {
  const tokens = [];
  for (let i = 0; i < glob.length; i++) {
    const close = glob[i] === '[' ? glob.indexOf(']', i + 1 + (glob[i + 1] === '!')) : -1;
    if (close < 0) tokens.push(glob[i].toLowerCase());
    else {
      tokens.push({ not: glob[i + 1] === '!', set: glob.slice(i + 1 + (glob[i + 1] === '!'), close) });
      i = close;
    }
  }
  return tokens;
}

const inSet = ({ not, set }, c) => {
  let hit = false;
  for (let k = 0; k < set.length && !hit; k++) {
    const lo = set[k];
    const hi = set[k + 1] === '-' && k + 2 < set.length ? set[(k += 2)] : lo;
    hit = [c, c.toUpperCase()].some((x) => lo <= x && x <= hi);
  }
  return hit !== not;
};

function globMatches(tokens, name) {
  let t = 0;
  let n = 0;
  let star = -1;
  let starN = 0;
  while (n < name.length) {
    const tok = tokens[t];
    if (tok === '*') {
      star = t++;
      starN = n;
    } else if (t < tokens.length && (tok === '?' || (typeof tok === 'object' ? inSet(tok, name[n]) : tok === name[n]))) {
      t++;
      n++;
    } else if (star >= 0) {
      t = star + 1;
      n = ++starN;
    } else return false;
  }
  while (tokens[t] === '*') t++;
  return t === tokens.length;
}

/**
 * A file named `.env` or `.env.<suffix>`, where the suffix does not mark an example file. A glob word (`.env*`, `.e?v`,
 * `.env{,}`) counts when it can match a secret env file; as in the shell, only a glob that starts with `.` matches one.
 */
export function isSecretEnvFile(word) {
  return braces(String(word)).some((w) => {
    const name = basename(w.replace(/[\\/]+$/, '')).replace(/[. ]+$/, '');
    if (/[*?[]/.test(name)) {
      const tokens = globTokens(name);
      return name.startsWith('.') && SECRET_ENV_NAMES.some((n) => globMatches(tokens, n));
    }
    const m = name.match(/^\.env(\..*)?$/i);
    return Boolean(m) && !/example|sample|template|dist|defaults|schema/i.test(m[1] ?? '');
  });
}

// grep and rg print no line of the file with these options: a match test, a count, or the file names.
const GREP_QUIET = /^--(quiet|silent|count|files-with-matches)$/;
// For each, the short options that take a value: the letters after one are its value.
const GREP_VALUE_LETTERS = { grep: 'efmABCdD', egrep: 'efmABCdD', fgrep: 'efmABCdD', rg: 'efmABCgtTMjEr' };
// Long options of grep and rg that take no value. Any other long option without `=` may take the next word as its value.
const GREP_FLAGS = new Set(['--extended-regexp', '--fixed-strings', '--basic-regexp', '--perl-regexp', '--ignore-case', '--no-ignore-case', '--word-regexp', '--line-regexp', '--no-messages', '--invert-match', '--byte-offset', '--line-number', '--with-filename', '--no-filename', '--only-matching', '--text', '--recursive', '--dereference-recursive', '--line-buffered', '--initial-tab', '--null', '--null-data', '--files-without-match', '--smart-case', '--case-sensitive', '--hidden', '--no-ignore', '--follow', '--no-line-number', '--multiline', '--pcre2', '--search-zip', '--unrestricted', '--no-heading', '--no-config', '--color', '--colour']);
// grep options whose value names files to leave out, so it is not a file the command prints. The value of --include, and of
// an rg glob, picks the files that are printed: it is read as a file.
const GREP_EXCLUDES = ['--exclude', '--exclude-dir'];

function printsNothing(reader, args) {
  if (reader === 'select-string' || reader === 'sls') return args.some((a) => /^-q(u(i(et?)?)?)?(:\$true)?$/i.test(a));
  const valued = GREP_VALUE_LETTERS[reader];
  if (!valued) return false;
  let quiet = false;
  for (let j = 0; j < args.length && args[j] !== '--'; j++) {
    if (args[j].startsWith('--')) {
      if (GREP_QUIET.test(args[j])) quiet = true;
      else if (!args[j].includes('=') && !GREP_FLAGS.has(args[j])) return false;
      continue;
    }
    if (!/^-[^-]/.test(args[j])) continue;
    for (let k = 1; k < args[j].length; k++) {
      if ('qcl'.includes(args[j][k])) quiet = true;
      if (valued.includes(args[j][k])) {
        if (k === args[j].length - 1) j++;
        break;
      }
    }
  }
  return quiet;
}

function checkSecretRead(name, word0, args) {
  const reader = name.toLowerCase();
  if (!FILE_READERS.has(reader) || printsNothing(reader, args)) return null;
  // `sed -i` edits the file in place and prints nothing.
  if (reader === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) return null;
  const excludes = /^[ef]?grep$/.test(reader) ? GREP_EXCLUDES : [];
  for (let j = 0; j < args.length; j++) {
    if (excludes.includes(args[j])) j++;
    else if (!excludes.includes(args[j].split('=')[0])) {
      const glob = reader === 'rg' && /^-g./.test(args[j]) ? args[j].slice(2) : null;
      const file = glob ?? (args[j].startsWith('-') ? args[j].replace(/^[^=:]*[=:]?/, '') : args[j]);
      if (isSecretEnvFile(file)) return secretRead(`${basename(word0)} ${file}`, file);
    }
  }
  return null;
}

function checkSecretStdin(words, raw, files) {
  const input = files.find(isSecretEnvFile);
  if (input === undefined) return null;
  const reader = words.length ? commandName(words[0]).toLowerCase() : '';
  if (reader === 'wc' || (['grep', 'egrep', 'fgrep', 'rg'].includes(reader) && printsNothing(reader, words.slice(1)))) return null;
  return secretRead([...raw, '<', input].join(' '), input);
}

let lineLate = null;
const secretRead = (what, file) => `Rule 9: \`${what}\` prints the secret env file ${basename(file)} into the chat log, where its keys can leak. Read \`.env.example\` for the variable names. To load the file without printing it, use \`set -a; . ./.env; set +a\` in Bash, or the program's own \`--env-file\` flag. ${OWNER_RUNS_IT}`;
let scriptLevel = 0;

// ---- git aliases ----

// Builtins git runs before it looks for an alias of the same name; skipping them saves a `git config` call.
const GIT_BUILTINS = new Set(['add', 'branch', 'checkout', 'cherry-pick', 'clean', 'clone', 'commit', 'config', 'describe', 'diff', 'fetch', 'grep', 'init', 'log', 'ls-files', 'merge', 'mv', 'pull', 'push', 'rebase', 'remote', 'reset', 'restore', 'rev-parse', 'rm', 'send-pack', 'show', 'stash', 'status', 'switch', 'symbolic-ref', 'tag', 'worktree']);
const CONFIG_VALUE = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value']);
const CONFIG_VERBS = new Set(['set', 'unset', 'get', 'list', 'edit', 'rename-section', 'remove-section', 'get-color', 'get-colorbool']);
const UNREADABLE_ALIAS = (sub) => `\`git ${sub}\` runs an alias set from a variable or substitution, which the wall can't read. Run the git command it stands for by its plain name.`;

/** Aliases set by `git config alias.x ...` earlier on the line, which `git config --get` can't see yet. null means unreadable. */
let lineAliases = new Map();

/**
 * Replaces a git alias with what it runs, as git does: `-c alias.x=...` first, then this line's `git config`, then the
 * repo's config. Returns {args}, {shell} for a `!` alias, or {refuse}.
 */
function expandAlias(args, dir, deps) {
  for (let hops = 0; hops < 10; hops++) {
    const inline = new Map();
    let i = 0;
    for (; i < args.length && args[i].startsWith('-'); i++) {
      const a = args[i];
      if (a === '-c') {
        const set = (args[++i] ?? '').match(/^alias\.([^=]+)=([\s\S]*)$/i);
        if (set) inline.set(set[1].toLowerCase(), set[2]);
      } else if (a === '--config-env' || a.startsWith('--config-env=')) {
        // The value comes from an environment variable.
        const key = (a === '--config-env' ? (args[++i] ?? '') : a.slice(13)).match(/^alias\.([^=]+)=/i);
        if (key) inline.set(key[1].toLowerCase(), null);
      } else if (GIT_GLOBAL_VALUE.has(a)) i++;
    }
    const sub = args[i];
    if (!sub || GIT_BUILTINS.has(sub)) return { args };
    const name = sub.toLowerCase();
    let value;
    if (inline.has(name)) value = inline.get(name);
    else if (lineAliases.has(name)) value = lineAliases.get(name);
    else value = deps.config(parseGit(args, dir).dir ?? dir, `alias.${name}`) ?? undefined;
    if (value === null) return { refuse: UNREADABLE_ALIAS(sub) };
    if (!value) return { args };
    // git appends the words after the alias to a `!` command, so they are checked with it.
    if (value.startsWith('!')) return { shell: [value.slice(1), ...args.slice(i + 1).map((w) => `'${w.replace(/'/g, `'\\''`)}'`)].join(' ') };
    const words = splitCommands(value)[0] ?? [];
    args = [...args.slice(0, i), ...words, ...args.slice(i + 1)];
  }
  return { args };
}

/** Records `git config [set] alias.x value` for later commands on the line. @returns {string | null} a refusal for a key the wall can't read */
function noteAliasConfig(rest) {
  const positionals = [];
  for (let j = 0; j < rest.length; j++) {
    if (CONFIG_VALUE.has(rest[j])) j++;
    else if (!rest[j].startsWith('-')) positionals.push(rest[j]);
  }
  if (CONFIG_VERBS.has(positionals[0])) positionals.shift();
  const [key, value] = positionals;
  if (key === undefined) return null;
  if (/[$`]/.test(key)) return "`git config` sets a key the wall can't read, so it may be an alias or a remote. Write the key out.";
  const alias = key.match(/^alias\.(.+)$/i);
  if (alias && value !== undefined) lineAliases.set(alias[1].toLowerCase(), /[$`]/.test(value) ? null : value);
  return null;
}

// ---- git push to a public branch ----

/** Skips git's global options. Returns the subcommand, its arguments, the folder it acts on and any `-c push.default`. */
function parseGit(args, cwd) {
  let dir = cwd;
  let pushDefault = null;
  const move = (to) => {
    dir = /[$`]/.test(hostPath(to)) || (dir === null && !absWord(hostPath(to))) ? null : resolve(dir ?? '/', hostPath(to));
  };
  let i = 0;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    const a = args[i];
    if (a === '-C') move(args[++i] ?? '.');
    else if (a === '--git-dir') move(args[++i] ?? '.');
    else if (a.startsWith('--git-dir=')) move(a.slice(10));
    else if (a === '-c' && /^push\.default=/i.test(args[i + 1] ?? '')) pushDefault = args[++i].slice(13);
    else if (GIT_GLOBAL_VALUE.has(a)) i++;
  }
  return { sub: args[i], rest: args.slice(i + 1), dir, pushDefault };
}

/**
 * Which branches may be current after `git switch` / `git checkout` earlier on the same line. null means unknown.
 * `-b`/`-c`, `switch` and `checkout <an existing branch>` name the new branch for sure; any other bare `checkout x` may be a
 * file, so the old branch stays possible.
 */
function trackSwitch(args, cwd, deps, heads) {
  const { sub, rest, dir } = parseGit(args, cwd);
  if (dir === null || (sub !== 'switch' && sub !== 'checkout') || rest.includes('--')) return;
  const create = rest.findIndex((a) => ['-b', '-B', '-c', '-C', '--orphan', '--create', '--force-create'].includes(a));
  if (create >= 0) return void heads.set(dir, [rest[create + 1] ?? null]);
  const named = rest.filter((a) => a === '-' || !a.startsWith('-'));
  if (named.length !== 1) return;
  const to = named[0] === '-' || /[$`]/.test(named[0]) ? null : named[0];
  heads.set(dir, sub === 'switch' || (to && deps.branchExists(dir, to)) ? [to] : [...(heads.get(dir) ?? [deps.branch(dir)]), to]);
}

/**
 * The branches projects.json declares public for the repo in `dir`, or for `repo` (owner/repo) when it is named.
 * Every project's, when the folder or the named repo is unknown (null).
 */
function publicBranchesFor(dir, deps, repo) {
  let projects;
  try {
    projects = deps.registry();
  } catch {
    return { branches: ['main', 'master'], name: 'this repo (projects.json could not be read)' };
  }
  const origin = dir === null ? null : repoOf(deps.originUrl(dir));
  if (repo === null) dir = null;
  else if (repo !== undefined && repo !== origin) {
    const named = projects.filter((p) => p.repos.some((r) => repoOf(r) === repo));
    return { branches: [...new Set(named.flatMap((p) => p.public?.branches ?? ['main']))], name: named.map((p) => p.name).join(', ') };
  }
  let matches = projects;
  if (dir !== null) {
    const main = deps.mainCheckout(dir);
    const found = [projectForFolder(projects, dir), main && projectForFolder(projects, main), ...projects.filter((p) => origin && p.repos.some((r) => repoOf(r) === origin))];
    matches = [...new Set(found.filter(Boolean))];
  }
  // A project with no "public" block counts its default branch as public, as cos.mjs does.
  const branches = matches.flatMap((p) => p.public?.branches ?? [(dir && deps.defaultBranch(dir)) || 'main']);
  return { branches: [...new Set(branches)], name: repo === null ? 'a repo named by a variable' : dir === null ? 'a folder named by a variable' : matches.map((p) => p.name).join(', ') };
}

const PUSH_RULE = 'Push your own branch instead: `git push origin HEAD:<your-branch>`, then ask the owner before any draft PR. Only the owner can approve a direct push: ask the owner in chat. The hub runs it after their go-ahead, with HARNESS_OWNER_PUSH=1 on that one command.';

const CURRENT_BRANCH_SUB = /^(\$\(|`)\s*git\s+(branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD|symbolic-ref\s+--short\s+HEAD)\s*(\)|`)$/;

/** @returns {string | null} why this `git push` may not run without the owner's go-ahead, or null */
function checkPublicPush(args, env, cwd, deps, heads) {
  if (env.HARNESS_OWNER_PUSH === '1') return null;
  const { sub, rest, dir, pushDefault } = parseGit(args, cwd);
  if (sub !== 'push') return null;
  const { branches, name } = publicBranchesFor(dir, deps);
  if (!branches.length) return null;

  const positionals = [];
  let repoFlag = false;
  let everything = null;
  let tagsOnly = false;
  let followTags = false;
  for (let j = 0; j < rest.length; j++) {
    const a = rest[j];
    if (a === '--') {
      positionals.push(...rest.slice(j + 1));
      break;
    }
    if (a === '--repo' || a.startsWith('--repo=')) {
      repoFlag = true;
      if (a === '--repo') j++;
    } else if (PUSH_VALUE.has(a)) j++;
    // git accepts any unambiguous prefix of a long option.
    else if (a.length > 3 && ['--all', '--mirror', '--branches'].some((o) => o.startsWith(a))) everything = a;
    else if (a === '--tags') tagsOnly = true;
    else if (a === '--follow-tags') followTags = true;
    else if (!a.startsWith('-')) positionals.push(a);
  }
  const deny = (what) => `\`git push\` ${what} (public in ${name}: ${branches.join(', ')}). ${PUSH_RULE}`;
  if (everything) return deny(`${everything} pushes every branch, public ones included`);
  if (dir !== null && deps.config(dir, 'remote.origin.mirror') === 'true') return deny('to a mirror remote pushes every branch, public ones included');

  const mode = pushDefault ?? (dir === null ? null : deps.config(dir, 'push.default'));
  const current = () => (dir === null ? [null] : (heads.get(dir) ?? [deps.branch(dir) ?? undefined]));
  const upstreamOf = (b) => (['upstream', 'tracking'].includes(mode) && dir !== null && b ? (deps.config(dir, `branch.${b}.merge`) ?? undefined) : undefined);
  let refspecs = repoFlag ? positionals : positionals.slice(1);
  const targets = [];
  if (!refspecs.length) {
    const configured = dir === null ? [] : deps.configAll(dir, 'remote.origin.push');
    if (configured.length) refspecs = configured;
    else if (!tagsOnly || followTags) {
      if (mode === 'matching') return deny('with push.default=matching pushes every matching branch');
      for (const b of current()) targets.push(b, upstreamOf(b));
    }
  }
  for (let j = 0; j < refspecs.length; j++) {
    if (refspecs[j] === 'tag') {
      j++;
      continue;
    }
    const spec = refspecs[j].replace(/^\+/, '');
    if (spec.startsWith('^')) continue;
    if (spec === ':') return deny('":" pushes every matching branch, public ones included');
    if (CURRENT_BRANCH_SUB.test(spec)) {
      targets.push(...current());
      continue;
    }
    const colon = spec.lastIndexOf(':');
    const dst = colon < 0 ? spec : spec.slice(colon + 1) || spec.slice(0, colon);
    if (dst === 'HEAD' || dst === '@' || CURRENT_BRANCH_SUB.test(dst)) targets.push(...current());
    else if (/[$`]|\{.*(,|\.\.).*\}/.test(dst)) return deny(`to "${dst}": the wall can't read that branch name, so write it out`);
    else targets.push(dst, colon < 0 ? upstreamOf(dst) : undefined);
  }
  for (const target of targets) {
    if (target === undefined) continue;
    if (target === null) return deny("with a branch the wall can't read: name the branch, as in `git push origin <your-branch>`");
    const branch = target.replace(/^(refs\/)?heads\//, '');
    const glob = new RegExp(`^${branch.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    const hit = branches.find((b) => glob.test(b) || glob.test(`refs/heads/${b}`));
    if (hit) return deny(`to ${hit}, a public branch`);
  }
  return null;
}

// ---- pr-automerge ----

// `cos.mjs pr-automerge` merged with no yes from the owner. cos.mjs no longer has it, and the wall still refuses it.
const AUTOMERGE_RULE = 'No session runs `cos.mjs pr-automerge`: the PR steward never merges. Tell the hub that the PR is ready.';
const AUTOMERGE_UNREAD = `The wall cannot tell which cos.mjs command this runs, so it may be pr-automerge. Write the command out. ${AUTOMERGE_RULE}`;
const COS_SCRIPT = /cos\.mjs$/i;
const NODE_BIN = /^(node|nodejs|bun|deno)$/i;
// Commands that only name the file or the word.
const NAMES_ONLY = new Set(['git', 'gh', 'echo', 'printf']);
const unreadArg = (w) => UNREAD.test(w) || /%\w+%|!\w+!|^@/.test(w);

/** @returns {string | null} why this command may run pr-automerge, or null. `texts` is what the command reads on stdin. */
function checkPrAutomerge(words, xargs, line, texts) {
  const [first, ...rest] = words.map(unescaped);
  const name = commandName(first);
  if (/^(start-process|saps|start|iex|invoke-expression)$/i.test(name) && /pr-automerge/.test(line)) return AUTOMERGE_UNREAD;
  if (UNREAD.test(first) && /pr-automerge/.test(line)) return AUTOMERGE_UNREAD;
  if (FILE_READERS.has(name) || NAMES_ONLY.has(name)) return null;
  const all = [first, ...rest];
  const at = all.findIndex((w) => COS_SCRIPT.test(w));
  const sub = at < 0 ? undefined : all[at + 1];
  if (sub === 'pr-automerge') return AUTOMERGE_RULE;
  if (at >= 0 && (sub === undefined ? xargs : unreadArg(sub))) return AUTOMERGE_UNREAD;
  if (!NODE_BIN.test(name)) return null;
  const code = [...rest.filter((_, j) => /^(-e|-p|-pe|--eval|--print)$/.test(rest[j - 1] ?? '')), ...rest.filter((a) => /^--(eval|print)=/.test(a)), ...texts];
  if (rest.includes('pr-automerge') || code.some((t) => /pr-automerge|runAutoMerge/.test(t))) return AUTOMERGE_RULE;
  const script = rest.find((a) => !a.startsWith('-'));
  return at < 0 && script !== undefined && unreadArg(script) && /cos\.mjs|pr-automerge/.test(line) ? AUTOMERGE_UNREAD : null;
}

// ---- steward limits ----

const LIMIT_RULE = "Only the owner's yes in this session allows it: ask the owner in chat. The hub then runs it with HARNESS_OWNER_PR=1 on that one command.";
const LIMITS = 'projects.json limits its PR steward (no merge, no mark ready, no reviewer, no GitHub post, no force push, no branch delete, no PR close, no workflow or run change).';

// The one post every session may make in a limited project, by the owner's standing approval: a one-line reply on a
// review thread of the owner's own PR. The whole line as typed must match, so nothing on it can expand in either shell.
// The body is printable ASCII with no quote and no backslash: PowerShell reads curly quotes as quotes, and passes `"`
// to a program in a way that can split the argument.
const REPLY_LINE = /^gh api repos\/([\w.-]+\/[\w.-]+)\/pulls\/(\d+)\/comments\/\d+\/replies(?: -X POST)? (?:-f|--raw-field) body='(Reviewed by Ayaan:[ !#-&(-[\]-~]*)'$/;
const REPLY_MAX = 280;
const REPLY_PATH = /^repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/comments\/[^/]+\/replies$/i;
const REPLY_RULE = `The one post allowed here is a reply on a review thread of the owner's own PR, alone on its line: \`gh api repos/<owner>/<repo>/pulls/<n>/comments/<id>/replies -f body='Reviewed by Ayaan: ...'\` (one line, at most ${REPLY_MAX} characters, plain ASCII, no quote or backslash).`;

function isStewardReply(deps) {
  // Only a space, tab or newline separates words in Bash. Any other character after the closing quote joins the body.
  const [, repo, number, body] = lineTyped.replace(/^[ \t\n]+|[ \t\n]+$/g, '').match(REPLY_LINE) ?? [];
  if (!body || body.length > REPLY_MAX) return false;
  try {
    const owners = deps.registry().filter((p) => p.stewardLimits && (p.repos ?? []).some((r) => repoOf(r) === repo.toLowerCase()));
    const timeout = Math.min(10_000, lineDeadline - Date.now());
    if (!owners.length || timeout <= 0) return false;
    const author = deps.prAuthor(repo, number, timeout)?.toLowerCase();
    return owners.every((p) => p.stewardLimits.authors.some((a) => a.toLowerCase() === author));
  } catch {
    return false;
  }
}
const limitReason = (what, project) =>
  project.blind
    ? `\`${what}\` is not allowed here: the wall cannot tell the target (${project.blind}), and it may be ${project.name}, where ${LIMITS} Write the folder and the repo out. ${LIMIT_RULE}`
    : `\`${what}\` is not allowed in ${project.name}: ${LIMITS} ${LIMIT_RULE}`;

// What the walk of one command line has seen, for the steward rule: each folder it entered (null for one it can't read),
// each text it read, the first command that can change a later target unseen, the first that can change git config, and
// the git facts read for each folder, so that each folder costs its git calls once per line.
let lineFolders = [];
let lineTexts = [];
let lineBlind = null;
let lineConfig = null;
let lineGit = new Map();
const gitOnce = (deps, read, folder) => {
  const key = `${read} ${folder}`;
  if (!lineGit.has(key)) lineGit.set(key, deps[read](folder));
  return lineGit.get(key);
};
// The most folders the steward rule reads on one line. Each costs two git calls, and a hook killed at its timeout lets
// the command run.
const MAX_FOLDERS = 20;

// PowerShell and cmd ways to set an env variable: env:, SetEnvironmentVariable, a member name or a Set-Item or New-Item
// with a word built at run time (its path may be one), and cmd `set /p`.
const ENV_WRITE = /env:|setenvironmentvariable|\[environment\]::\(|\b(set-item|si|new-item|ni)\b[^;&|\n]*\s[($]|\bset\s+\/p\b/i;

// Variables that point cd, gh or git at another folder, repo or config, in any case: Windows ignores the case of names.
const TARGET_NAME = /^(pwd|oldpwd|cdpath|home|userprofile|xdg_config_home|gh_\w+|git_\w+)$/i;
// GH_* and GIT_* names that change no folder, repo, remote or config: editors, pagers, prompts, tracing and authors.
const QUIET_NAME = /^(git_(editor|sequence_editor|pager|terminal_prompt|merge_autoedit|trace\w*|author_\w+|committer_\w+)|gh_(pager|prompt_disabled|no_update_notifier|debug|force_tty|spinner_disabled))$/i;
// A word that names a target variable outside `$NAME` and `${NAME}`. The command may set it in a way the wall can't read:
// `declare -n r=GH_REPO`, `for GH_REPO in`, `trap`, cmd `set` in a `for /f`, or a PowerShell env: path built at run time.
const TARGET_WORD = /(?<![\w${])(gh_\w+|git_\w+|bash_env|cdpath|xdg_config_home|userprofile|oldpwd)(?!\w)/gi;
// The ones that also change the git config a push reads.
const CONFIG_NAME = /^(home|userprofile|xdg_config_home|git_dir|git_common_dir|git_config\w*)$/i;
// Git config keys that change where a push goes or what it overwrites.
const CONFIG_KEY = /^(include|remote\.|url\.|branch\.)|[$`]/i;
// Commands that run text or set a variable from text, so the wall can't read what they change.
const RUNS_TEXT = new Set(['eval', 'source', '.', 'read', 'mapfile', 'readarray', 'iex', 'invoke-expression', 'set-variable', 'sv', 'new-variable', 'nv', 'set-alias', 'new-alias', 'function']);
const SETS_VAR = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
// A word the wall can't read: a variable, a command substitution or a brace expansion.
const UNREAD = /[$`]|\{[^{}\s]*(,|\.\.)[^{}\s]*\}/;

/** Notes a command that can change the folder, repo or git config of later commands in a way the wall can't read. */
function noteHidden(name, args, env) {
  const n = name.toLowerCase();
  const assigned = SETS_VAR.has(n) ? args.filter((a) => !a.startsWith('-')).map((a) => a.split(/\+?=/)[0]) : n === ':' ? [args.join('').match(/^\$([\w:]+)=/)?.[1] ?? ''] : [];
  // `${NAME:=value}` sets NAME in any command.
  const expanded = args.flatMap((a) => [...a.matchAll(/\$\{(\w+):?=/g)].map((m) => m[1]));
  // A shell first runs the file that BASH_ENV, ENV, --rcfile or --init-file names.
  const runs = RUNS_TEXT.has(n) || (n === 'printf' && args.some((a) => a.startsWith('-v'))) || /\.ps1$/i.test(name) || (SHELLS.has(n) && args.some((a) => /^--(rcfile|init-file)$/.test(a)));
  const set = [...Object.keys(env), ...assigned, ...expanded].find((k) => (TARGET_NAME.test(k) && !QUIET_NAME.test(k)) || /^(env:|bash_env$|env$)|[$`{]/i.test(k));
  // git and gh set no variable of the line, and their words are messages and bodies.
  const word = ['unset', 'git', 'gh'].includes(n) ? undefined : [name, ...args].flatMap((a) => [...a.matchAll(TARGET_WORD)].map((m) => m[1])).find((k) => !QUIET_NAME.test(k));
  const key = set ?? word;
  const why = runs ? `\`${name}\` runs or reads text` : set !== undefined ? `it sets ${set}` : word !== undefined ? `a word names ${word.toUpperCase()}` : null;
  if (!why) return;
  lineBlind ??= why;
  if (runs || !TARGET_NAME.test(key) || CONFIG_NAME.test(key)) lineConfig ??= why;
}

const flatPath = (s) => s.toLowerCase().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^([a-z]:|\/[a-z](?=\/))/, '').replace(/\/$/, '');
// A text as gh or git may read it: any case, %XX decoded, quotes dropped, a backslash read as a slash (`slash`) or dropped.
const flatText = (t, slash) => t.toLowerCase().replace(/%([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/['"`]/g, '').replace(/\\/g, slash).replace(/\/+/g, '/');
const reText = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** owner/name of each repo of a limited project (its checkouts' origins when it lists none), and its folders as text. */
function projectNames(p, deps) {
  const repos = (p.repos?.length ? p.repos : (p.checkouts ?? []).map((c) => gitOnce(deps, 'originUrl', c))).map(repoOf).filter(Boolean);
  const home = flatPath(homeDir());
  const folders = (p.checkouts ?? []).map(flatPath).filter(Boolean).flatMap((f) => (f.startsWith(`${home}/`) ? [f, ...['~', '$home', '${home}'].map((h) => h + f.slice(home.length))] : [f]));
  return { repos, folders };
}

/**
 * The limited project that a limited action may act on, or null. One rule, which only refuses more. The action may act on
 * a limited project when (1) `dir` or a folder the line entered is in one, or can't be read; (2) any word on the line, raw
 * or as the shell gives it, inside quotes too, names one: its repo on any host, in any case, or its folder (-R, --repo,
 * GH_REPO, a URL and an API path are words on the line too); or (3) the line can change the target in a way the wall
 * can't read: `blind` says how for this command, lineBlind for an earlier one. A limited project that lists no repos may
 * own any repo in `named` (the repos the parser read) but the origin of `dir`.
 */
function stewardTarget(dir, deps, blind = null, named = []) {
  let projects;
  try {
    projects = deps.registry();
  } catch {
    return { name: 'any project while projects.json cannot be read (fix it)', stewardLimits: { post: false } };
  }
  const limited = projects.filter((p) => p.stewardLimits);
  if (!limited.length) return null;
  const folders = [...new Set([...lineFolders, dir])];
  const paths = folders.filter((f) => f !== null);
  const many = paths.length > MAX_FOLDERS;
  const known = [];
  for (const f of many ? [] : paths) {
    if (Date.now() > lineDeadline) break;
    known.push({ dirs: [f, gitOnce(deps, 'mainCheckout', f)].filter(Boolean), origin: repoOf(gitOnce(deps, 'originUrl', f)) });
  }
  const late = !many && known.length < paths.length;
  const text = lineTexts.join('\n');
  const texts = [text, unescaped(text)].flatMap((t) => [flatText(t, '/'), flatText(t, '')]);
  const names = limited.map((p) => ({ p, ...projectNames(p, deps) }));
  const hit = names
    .filter(({ p, repos, folders: forms }) =>
      known.some((f) => repos.includes(f.origin) || f.dirs.some((d) => projectForFolder([{ checkouts: p.checkouts ?? [] }], d))) ||
      // A repo word may be glued to a short flag: `-Rorg/app`, `-dRorg/app`.
      texts.some((t) => repos.some((r) => new RegExp(`(?:(?<![\\w.-])|(?<=(?:^|[^\\w.-])-[a-z]+))${reText(r)}(?![\\w-])`).test(t)) || forms.some((f) => new RegExp(`${reText(f)}(?![\\w.-])`).test(t))),
    )
    .map(({ p }) => p);
  const why = hit.length
    ? null
    : (blind ??
      lineBlind ??
      (many ? `the line reads more than ${MAX_FOLDERS} folders, the start folder included` : null) ??
      (late ? 'the line is too slow to check' : null) ??
      (folders.includes(null) ? 'a folder named by a variable, a command or `cd -`' : null) ??
      (ENV_WRITE.test(text) ? 'a PowerShell or cmd env write' : null) ??
      (names.some((x) => !x.repos.length) ? 'a limited project with no repo the wall can read' : null) ??
      (limited.some((p) => !p.repos?.length) && named.some((r) => r !== repoOf(gitOnce(deps, 'originUrl', dir))) ? 'a repo that a limited project with no repos listed may own' : null));
  if (!hit.length && !why) return null;
  const ps = hit.length ? hit : limited;
  return { name: ps.map((p) => p.name).join(' or '), stewardLimits: { post: ps.every((p) => p.stewardLimits.post) }, blind: why };
}

// gh's own commands, their aliases and its help topics (gh 2.101). Any other first word is a user alias or an extension,
// which can run a limited command. `co` is left out: it is a default alias that `gh alias set --clobber` can change.
const GH_COMMANDS = new Set(
  ('auth browse codespace cs discussion gist issue org pr project release repo skill skills cache run workflow agent-task agent-tasks agent agents ' +
    'alias api attestation at completion config copilot extension extensions ext gpg-key label licenses preview ruleset rs search secret ssh-key ' +
    'status variable help accessibility actions environment exit-codes formatting mintty reference telemetry').split(' '),
);
// The subcommands of the gh groups that hold limited commands (gh 2.101). Any other word there is read as a limited one.
const GH_SUBCOMMANDS = Object.fromEntries(
  Object.entries({
    pr: 'create new list ls status checkout checks close comment diff edit lock merge ready reopen revert review unlock update-branch view help',
    issue: 'create new list ls status close comment delete develop edit lock pin reopen transfer unlock unpin view help',
    repo: 'create new list ls archive autolink clone delete deploy-key edit fork gitignore license read-dir read-file rename set-default sync unarchive view help',
    run: 'cancel delete download list ls rerun view watch help',
    workflow: 'disable enable list ls run view help',
    alias: 'delete import list ls set help',
  }).map(([group, subs]) => [group, new Set(subs.split(' '))]),
);

/** What a gh command does that steward limits refuse: {what, post, blind} (post: a comment or review), or null. */
function limitedGhAct(group, sub, rest) {
  const has = (re) => rest.some((a) => re.test(a));
  const cmd = `gh ${group} ${sub}`;
  if (!GH_COMMANDS.has(group)) return { what: `gh ${group}`, blind: 'gh runs an alias or extension the wall cannot read' };
  if (GH_SUBCOMMANDS[group] && !GH_SUBCOMMANDS[group].has(sub)) return { what: cmd };
  if (group === 'alias') return ['set', 'import'].includes(sub) ? { what: cmd, blind: 'a gh alias acts in every folder' } : null;
  if (group === 'workflow') return ['disable', 'enable', 'run'].includes(sub) ? { what: cmd } : null;
  if (group === 'run') return ['cancel', 'rerun', 'delete'].includes(sub) ? { what: cmd } : null;
  if (group === 'pr') {
    if (sub === 'merge' || sub === 'ready' || sub === 'close') return { what: cmd };
    if (sub === 'comment' || sub === 'review') return { what: cmd, post: true };
    if ((sub === 'create' || sub === 'new') && has(/^(--reviewer(=|$)|-[dfwe]*r)/)) return { what: `${cmd} --reviewer` };
    if (sub === 'edit' && has(/^--add-reviewer(=|$)/)) return { what: `${cmd} --add-reviewer` };
    if (sub === 'update-branch' && has(/^--rebase(=|$)/)) return { what: `${cmd} --rebase` };
  }
  if (group === 'repo') {
    if (['delete', 'archive', 'rename', 'edit'].includes(sub)) return { what: cmd };
    return sub === 'sync' && has(/^--force(=|$)/) ? { what: `${cmd} --force` } : null;
  }
  if (group === 'issue' && ['comment', 'create', 'new'].includes(sub)) return { what: cmd, post: true };
  if (['close', 'reopen'].includes(sub) && has(/^(--comment(=|$)|-[a-zA-Z]*c)/)) return { what: `${cmd} --comment`, post: true };
  return null;
}

const COMMENT_PATH = /\/(comments|reviews|replies|reactions)(\/|$)/i;

/** @returns {string | null} why steward limits refuse this `gh api` write, or null */
function ghApiLimited(api, repoFlag, env, cwd, deps, command) {
  const { endpoint, verb } = api;
  if (env.HARNESS_OWNER_PR === '1' || !endpoint) return null;
  const named = repoFlag ?? env.GH_REPO;
  const unreadRepo = named != null && !repoOf(named) ? 'a repo name the wall cannot read' : null;
  if (isGraphql(endpoint)) {
    const texts = graphqlTexts(api, cwd, command);
    // ghApiMerge refuses a query the wall can't read. A mutation names node ids, so only the folder and the text say whose.
    // A shell variable in the query (`${a}tation`) can make a mutation the text does not show.
    if (typeof texts === 'string') return null;
    const hidden = api.fields.some((f) => f.name === 'query' && f.file === undefined && shellVariable(f.value));
    if (!hidden && !texts.some((t) => /\bmutation\b/.test(t))) return null;
    lineTexts.push(...texts);
    const project = stewardTarget(cwd, deps, unreadRepo, [repoOf(named)].filter(Boolean));
    return project ? limitReason(hidden ? 'gh api graphql with a shell variable in the query' : 'gh api graphql mutation', project) : null;
  }
  if (verb === 'GET' || verb === 'HEAD') return null;
  const path = apiPath(endpoint, repoFlag, env, cwd, deps);
  const m = path.match(/^repos\/([^/]+\/[^/]+)/i);
  if (!m && !/^(repositories\/|[$`])/i.test(path)) return null;
  const blind = !m || /[$`]/.test(m[1]) ? 'an API path with a repo number or a variable' : unreadRepo;
  const project = stewardTarget(cwd, deps, blind, m ? [m[1].toLowerCase()] : []);
  if (!project || (project.stewardLimits.post && COMMENT_PATH.test(path))) return null;
  if (!REPLY_PATH.test(path)) return limitReason(`gh api ${verb} ${endpoint}`, project);
  return isStewardReply(deps) ? null : `${limitReason(`gh api ${verb} ${endpoint}`, project)} ${REPLY_RULE}`;
}

// git takes any unique start of a long option (`--m` is `--mirror`), so each of these counts from its first letters.
const PUSH_REWRITE = ['force', 'force-with-lease', 'force-if-includes', 'mirror', 'delete', 'prune'];
// A refspec that forces (`+task`) or deletes (`:task`). A lone `:` pushes the matching branches.
const REWRITE_REFSPEC = /^(\+|:.)/;

/**
 * Reads `git push` arguments: `rewrite` when it may overwrite or delete a remote branch (a force, mirror, delete or prune
 * option, or a `+` or `:` refspec typed or configured), `unread` when a remote or refspec is a word the wall can't read
 * (it may be one of those), and the remote it names.
 */
function readPush(rest, dir, deps) {
  const positionals = [];
  let rewrite = false;
  let repo = null;
  for (let j = 0; j < rest.length; j++) {
    const a = rest[j];
    const long = a.match(/^--([^=]+)/)?.[1];
    if ((long && PUSH_REWRITE.some((o) => o.startsWith(long))) || /^-[^-o]*[fd]/.test(a)) rewrite = true;
    if (a === '--repo') repo = rest[++j] ?? '';
    else if (a.startsWith('--repo=')) repo = a.slice(7);
    else if (PUSH_VALUE.has(a)) j++;
    else if (!a.startsWith('-')) positionals.push(a);
  }
  if (positionals.some((a) => REWRITE_REFSPEC.test(a))) rewrite = true;
  if (positionals.length < 2 && dir !== null && deps.configAll(dir, 'remote.origin.push').some((r) => REWRITE_REFSPEC.test(r))) rewrite = true;
  return { rewrite, unread: positionals.some((a) => UNREAD.test(a)), remote: positionals[0] ?? repo };
}

/** @returns {string | null} why steward limits refuse this force push, branch delete or push with unread config, or null */
function checkLimitedPush(args, env, cwd, deps) {
  if (env.HARNESS_OWNER_PR === '1') return null;
  const { sub, rest, dir } = parseGit(args, cwd);
  if (sub !== 'push') return null;
  const globals = args.slice(0, args.length - rest.length - 1);
  const config = globals.some((a, j) => a.startsWith('--config-env') || (globals[j - 1] === '-c' && CONFIG_KEY.test(a)));
  const push = readPush(rest, dir, deps);
  const what = push.rewrite ? 'git push --force or --delete' : push.unread ? 'git push of a remote or branch that the wall cannot read' : config || lineConfig ? 'git push with git config the wall cannot read' : null;
  if (!what) return null;
  const blind = config ? 'git config set on the command' : UNREAD.test(push.remote ?? '') ? 'a remote named by a variable' : null;
  const project = stewardTarget(dir, deps, blind);
  return project ? limitReason(what, project) : null;
}

// ---- gh pr / gh repo ----

// `gh repo` subcommands that don't act on the folder's repo: making a new one, listing, copying someone else's.
const REPO_FREE = new Set(['create', 'new', 'list', 'ls', 'clone', 'fork', 'gitignore', 'license', 'help']);
const MERGE_VALUE = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit', '-R', '--repo']);
const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i;
const TEXT_VALUE = new Set(['-b', '--body', '-t', '--title', '--subject', '-c', '--comment', '-F', '--body-file']);
/**
 * The arguments that can select a PR, issue or repo, read as gh reads flags: not a body, title, subject or comment. In
 * `gh pr review` (`review`), -c and --comment take no value.
 */
function selectors(args, review) {
  const text = (f) => TEXT_VALUE.has(f) && !(review && (f === '-c' || f === '--comment'));
  const out = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (text(a)) j++;
    else if (!text(a.split('=')[0]) && !text(a.slice(0, 2))) out.push(a);
  }
  return out;
}

/** Takes -R/--repo out of the arguments wherever it sits (gh accepts it before the subcommand too). */
function takeRepoFlag(args) {
  let repo = null;
  const rest = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === '-R' || a === '--repo') repo = args[++j] ?? '';
    else if (a.startsWith('--repo=')) repo = a.slice(7);
    else if (/^-R[^-\s]*\/./.test(a)) repo = a.slice(2);
    else rest.push(a);
  }
  return { repo, rest };
}

/** @returns {string | null} a reason to block, or null */
function checkGh(all, env, cwd, deps, command) {
  const { repo: flagged, rest } = takeRepoFlag(all);
  // Flags before `api` (`gh -XPUT api ...`) are read as flags of `gh api`.
  const at = rest.indexOf('api');
  const apiArgs = at > 0 && ghReadings(rest).some((r) => r[0] === 'api') ? ['api', ...rest.slice(0, at), ...rest.slice(at + 1)] : rest;
  const api = parseGhApi(apiArgs);
  const refused = api && (ghSpend(api, env) ?? ghApiMerge(api, cwd, command) ?? ghApiBranchWrite(api, flagged, env, cwd, deps, command) ?? ghApiLimited(api, flagged, env, cwd, deps, command) ?? ghApiReady(api, cwd, command, deps));
  if (refused) return refused;
  for (const args of ghReadings(rest)) {
    const reason = checkGhCommand(args, flagged, env, cwd, deps);
    if (reason) return reason;
  }
  return null;
}

/**
 * Finds gh's command words two ways, since flags can come before them: as gh does, where a flag with no `=` takes the
 * next word as its value (`gh pr --body view merge 7` merges), and as the first two words that are not flags.
 * @returns {string[][]} each reading as [command, subcommand, ...the other arguments]
 */
function ghReadings(args) {
  const plain = args.flatMap((a, j) => (a.startsWith('-') ? [] : [j])).slice(0, 2);
  const cobra = [];
  for (let j = 0; j < args.length && cobra.length < 2 && args[j] !== '--'; j++) {
    const a = args[j];
    if (!a.startsWith('-')) cobra.push(j);
    else if (!a.includes('=') && (a.startsWith('--') || a.length === 2) && !/^(-h|--help|--version)$/.test(a)) j++;
  }
  const readings = String(plain) === String(cobra) ? [plain] : [plain, cobra];
  return readings.filter((at) => at.length).map((at) => [...at.map((j) => args[j]), ...args.filter((_, j) => !at.includes(j))]);
}

/** @returns {string | null} why one reading of a gh command is blocked, or null */
function checkGhCommand(args, flagged, env, cwd, deps) {
  const [group, sub] = args;
  // `gh repo edit -h` and `gh repo create -h` set the homepage.
  const help = (a) => a === '--help' || (a === '-h' && group !== 'repo');
  if (GH_COMMANDS.has(group) && (sub === undefined || sub === 'help' || help(args[2] ?? '') || (help(args.at(-1)) && !args.at(-2).startsWith('-'))) && !args.some((a) => /^(-h|--help)=/.test(a))) return null;
  const rest = args.slice(2);
  // Most `gh repo` subcommands take the repo as an argument instead of -R. Every repo-shaped argument
  // must be the origin, since an option value (`--source x/y`) can name a repo too.
  const repoArgs = group === 'repo' ? rest.filter((a) => !a.startsWith('-') && repoOf(a)) : [];
  const act = env.HARNESS_OWNER_PR === '1' ? null : limitedGhAct(group, sub, rest);
  const picks = selectors(rest, group === 'pr' && sub === 'review');
  if (act) {
    const repos = [flagged, env.GH_REPO].filter((r) => r != null);
    const unread = [...repos, ...picks].some((w) => UNREAD.test(w)) ? 'a repo, PR or issue named by a variable or a brace' : repos.some((r) => !repoOf(r)) ? 'a repo name the wall cannot read' : null;
    const namedRepos = [...repos, ...picks.filter((w) => /github\.com[:/]/i.test(w))].map(repoOf).filter(Boolean);
    const project = stewardTarget(cwd, deps, act.blind ?? unread, namedRepos);
    if (project && !(act.post && project.stewardLimits.post)) return limitReason(act.what, project);
  }
  if (group !== 'pr' && group !== 'repo') return null;
  if (group === 'repo' && REPO_FREE.has(sub)) return null;

  const cmd = `gh ${group} ${sub}`;
  const review = goesToReview(group, sub, picks);
  const url = picks.map((a) => a.match(PR_URL)).find(Boolean);
  const named = flagged ?? env.GH_REPO ?? url?.[1] ?? repoArgs[0] ?? null;
  // After `cd $X` the folder is unknown: trust the named repo, but a merge still goes through pr-check.
  const origin = cwd === null ? repoOf(named) : repoOf(deps.originUrl(cwd));
  if (cwd === null && !origin) return review ? `\`${cmd}\`: the wall cannot tell the folder or the repo, so it cannot check the full gate. Write out the folder and -R <owner/repo>.` : null;
  if (!origin) return `\`${cmd}\` runs in ${cwd}, which has no GitHub origin remote, so its repo can't be checked. cd into the project's folder first and pass -R <owner/repo of its origin>.`;
  if (named === null) return `\`${cmd}\` names no repo. Pass ${group === 'repo' ? 'as its argument the repo' : '-R'} ${origin}, the owner/repo of this folder's origin; without it gh may pick another remote such as upstream.`;
  const other = [named, ...repoArgs].find((r) => repoOf(r) !== origin);
  if (other) return `\`${cmd}\` targets ${other}, but this folder's origin is ${origin}. Act only on your own repo: pass -R ${origin}, or cd into that repo's folder first.`;
  // A PR URL of another repo anywhere on the command, a body included, may be the PR gh acts on.
  const foreign = rest.map((a) => a.match(PR_URL)).find((m) => m && m[1].toLowerCase() !== origin);
  if (foreign) return `\`${cmd}\` names a PR in ${foreign[1]}, but this folder's origin is ${origin}.`;

  if (group === 'pr' && sub === 'merge') return checkMerge(rest, origin, url, deps, env);
  return review ? checkFullGate(sub, rest, origin, url, cwd, deps) : null;
}

// ---- full gate ----

// Only gh pr create's boolean short flags may group with -d: `-Bdev` names a base branch.
const DRAFT_FLAG = /^(--draft(=true)?|-[defw]*d[defw]*)$/;
const DRAFT_OFF = /^(--draft|-[defw]*d)=(?!true$)/;
// `gh pr ready` alone on its line: a `git push` before it on the same line would move the head after the wall read it.
const READY_LINE = /^(cd[ \t]+("[^"$`]*"|'[^']*'|[^\s;&|<>$`"'()]+)[ \t]*(&&|;)[ \t]*)?(HARNESS_OWNER_PR=1[ \t]+)?gh[ \t]+pr[ \t]+ready([ \t]+("[^"$`\\]*"|'[^']*'|[^\s;&|<>$`"'()]+))*([ \t]+2>&1)?$/;

// The `gh pr create` and `gh pr ready` options whose value a variable may fill.
const PR_VALUE = new Set(['-R', '--repo', '-B', '--base', '-H', '--head', '-a', '--assignee', '-l', '--label', '-r', '--reviewer', '-m', '--milestone', '-p', '--project', '-T', '--template']);
// Elsewhere, a variable or a brace can stand for `--draft=false` or `--undo=false`.
const hidesFlag = (picks) => picks.some((a, j) => UNREAD.test(a) && !PR_VALUE.has(a.split('=')[0]) && !PR_VALUE.has(picks[j - 1]));

/** True when this reading of a gh command puts a PR up for review: `pr ready`, or `pr create` with no draft flag. */
function goesToReview(group, sub, picks) {
  if (group !== 'pr') return false;
  if (sub === 'ready') return !picks.includes('--undo') || picks.some((a) => a.startsWith('--undo=')) || hidesFlag(picks);
  return (sub === 'create' || sub === 'new') && (!picks.some((a) => DRAFT_FLAG.test(a)) || picks.some((a) => DRAFT_OFF.test(a)) || hidesFlag(picks));
}

/** @returns {string | null} why a project with full gate steps may not put this PR up for review */
function checkFullGate(sub, rest, origin, url, cwd, deps) {
  try {
    if (!needsFullPass(deps.registry(), origin, cwd)) return null;
  } catch (e) {
    return `\`gh pr ${sub}\`: the wall cannot tell whether this project needs a full gate pass, because projects.json or a gate file cannot be read (${String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 200)}). Fix that file.`;
  }
  const run = `commit, then run \`${FULL_RUN}\` in the PR's checkout`;
  if (sub !== 'ready') return `\`gh pr ${sub}\` is refused: this project's gate has full steps, so it needs --draft, with no variable that could turn it off. Before the PR goes ready, ${run}.`;
  if (!READY_LINE.test(lineTyped.trim())) return `\`gh pr ready\` must be alone on its line, so no push can move the head first. Run only \`gh pr ready <number> -R ${origin}\` (in Bash, \`cd <folder> &&\` may come first).`;
  const ref = rest.find((a) => !a.startsWith('-'));
  const number = ref?.match(/^#?(\d+)$/)?.[1] ?? url?.[2];
  if (!number) return `\`gh pr ready\`: name the PR by number or URL, so its head commit can be read: \`gh pr ready <number> -R ${origin}\`.`;
  const timeout = Math.min(10_000, lineDeadline - Date.now());
  const head = timeout > 0 ? deps.prHead(origin, number, timeout) : null;
  if (deps.hasFullPass(head)) return null;
  const why = head ? `has no full gate pass for its head commit ${head.slice(0, 7)}` : 'has a head commit that the wall could not read';
  return `\`gh pr ready\` blocked: ${origin}#${number} ${why}. Check out that commit with no uncommitted files, run \`${FULL_RUN}\` there, then run \`gh pr ready ${number} -R ${origin}\`.`;
}

function checkMerge(rest, origin, url, deps, env = {}) {
  let number = url ? url[2] : null;
  for (let j = 0; j < rest.length && !number; j++) {
    const a = rest[j];
    if (MERGE_VALUE.has(a)) j++;
    else if (/^#?\d+$/.test(a)) number = a.replace('#', '');
    else if (!a.startsWith('-')) return `\`gh pr merge ${a}\`: name the PR by number so its checks can be read first.`;
  }
  if (!number) return '`gh pr merge` with no PR number: name the PR by number so its checks can be read first.';
  const ref = `${origin}#${number}`;
  if (env.HARNESS_AUTOMERGE === '1') return `auto-merge of ${ref} blocked: the PR steward never merges. It tells the hub that the PR is ready, and the owner decides.`;
  const r = deps.prCheck(ref);
  const out = (r.out ?? '').split('\n');
  if (r.code === 0 && /^pr-check \S+: PASS\b/.test(out[0] ?? '')) return null;
  // Only lines before the fenced PR text are check output; the PR body itself is untrusted.
  const fence = out.findIndex((l) => l.startsWith('--- BEGIN'));
  const failing = out.slice(1, fence < 0 ? undefined : fence).filter((l) => /^[\w-]+: FAIL\b/.test(l));
  const why = failing.length ? failing.join('; ') : r.error ? `pr-check did not finish (${r.error})` : out.join(' ').trim().slice(0, 300) || `pr-check exited ${r.code}`;
  return `\`gh pr merge\` blocked: ${ref} is not ready. pr-check says ${why}. Fix each FAIL line as it says, then run \`node ${join(HARNESS, 'cos.mjs')} pr-check ${ref}\` and merge once it shows PASS.`;
}

// ---- vercel ----

// Options that take a value, so the value is not mistaken for the subcommand or the path.
const VERCEL_VALUE = new Set(['--cwd', '-A', '--local-config', '-Q', '--global-config', '-t', '--token', '-S', '--scope', '--team', '-T', '-e', '--env', '-b', '--build-env', '-m', '--meta', '--target', '--environment', '--regions', '-n', '--name', '-p', '--project', '--archive', '--delete-project-after', '-X', '--method', '-F', '-f', '--field', '--raw-field', '--input', '-H', '--header']);
const VERCEL_SUBCOMMANDS = new Set(['deploy', 'bisect', 'build', 'ci', 'curl', 'dev', 'httpstat', 'init', 'inspect', 'list', 'ls', 'promote', 'redeploy', 'remove', 'rm', 'rollback', 'rolling-release', 'templates', 'cache', 'deploy-hooks', 'env', 'environments', 'flags', 'git', 'link', 'microfrontends', 'open', 'project', 'projects', 'pull', 'alias', 'aliases', 'certs', 'cert', 'dns', 'domains', 'domain', 'redirects', 'routes', 'ai-gateway', 'blob', 'crons', 'daemons', 'global-config', 'sandbox', 'schedules', 'storage', 'vcr', 'activity', 'agent-runs', 'alerts', 'comments', 'drains', 'firewall', 'health', 'kms', 'logs', 'metrics', 'monitors', 'security', 'traces', 'webhooks', 'billing', 'buy', 'login', 'logout', 'organizations', 'organization', 'pricing', 'signup', 'switch', 'teams', 'team', 'telemetry', 'whoami', 'help', 'upgrade', 'install', 'integration', 'mcp', 'secrets', 'agent', 'api', 'changelog', 'connect', 'docs', 'doctor', 'dr', 'feedback', 'kb', 'setup', 'skills', 'tokens', 'token-pass', 'tokenpass', 'version', 'versions', 'ln', 'log', 'develop', 'i', 'ir', 'integration-resource', 'mf', 'rr', 'cron', 'daemon', 'drain', 'deploy-hook', 'edge-config', 'status-page', 'redirect', 'webhook', 'environment', 'target', 'targets']);
const VERCEL_ALIAS = { ln: 'link', rr: 'rolling-release', develop: 'dev', 'deploy-hook': 'deploy-hooks', domain: 'domains', aliases: 'alias', projects: 'project', team: 'teams', organization: 'organizations', ir: 'integration-resource' };
// Flags whose only job is to make a project.
const VERCEL_CREATES = new Set(['--create-if-missing', '--temporary', '--delete-project-after']);
const VERCEL_RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'pnpm', 'yarn', 'npm', 'bun', 'npm-run-all', 'run-s', 'run-p', 'turbo', 'nx', 'lerna']);
const STRING_RUNNERS = new Set(['watch', 'tmux', 'concurrently', 'parallel', 'screen']);
// Package-manager verbs that handle `vercel` as a package, not as a program to run.
const RUNNER_NOT_RUN = new Set(['install', 'i', 'add', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade', 'info', 'view', 'show', 'why', 'list', 'ls', 'init', 'publish', 'pack', 'link', 'unlink', 'audit', 'outdated', 'cache', 'config', 'set', 'get', 'search']);
// Runner options that take a value, so the value is not mistaken for the verb (`npm --loglevel info run x`).
const RUNNER_VALUE = new Set(['--loglevel', '--prefix', '-C', '--dir', '--cwd', '--filter', '-F', '--workspace', '-w', '--registry', '--cache', '--userconfig', '--script-shell', '-p', '--package', '-c', '--call', '--reporter', '--config']);
/** The package manager's own verb: the first word that is not an option or an option's value. */
const runnerVerb = (args) => {
  for (let j = 0; j < args.length; j++) {
    if (!args[j].startsWith('-')) return args[j];
    if (!args[j].includes('=') && RUNNER_VALUE.has(args[j])) j++;
  }
  return undefined;
};
const RUNNER_CHDIR = /^(-C|--dir|--prefix|--cwd|--filter|-F|--workspace|-w|--workspaces|-r|--recursive|-A|--all)(=|$)/;
const MONOREPO_TOOLS = new Set(['workspace', 'workspaces', 'turbo', 'nx', 'lerna', 'foreach']);
const isVercelBin = (w) => /^(vercel|vc)$/i.test(commandName(w.replace(/@[^/]*$/, '')));

const VERCEL_NO_PROJECT = 'creating a Vercel project is the owner\'s step; the owner creates it and turns on Deployment Protection';

function parseVercel(args) {
  const out = { positionals: [], flags: new Map(), help: false };
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === '--') {
      out.positionals.push(...args.slice(j + 1));
      break;
    }
    if (!a.startsWith('-')) {
      out.positionals.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const key = eq > 0 ? a.slice(0, eq) : a;
    const value = eq > 0 ? a.slice(eq + 1) : VERCEL_VALUE.has(a) ? (args[++j] ?? '') : true;
    out.flags.set(key, value);
    if (['--help', '-h', '--version', '-v'].includes(key)) out.help = true;
  }
  return out;
}

/** @returns {string | null} a reason to block this `vercel ...` invocation, or null */
function checkVercel(args, env, dir, deps) {
  const p = parseVercel(args);
  if (p.help) return null;
  const flag = (...names) => names.map((n) => p.flags.get(n)).find((v) => v !== undefined);
  const first = p.positionals[0];
  const implicit = !first || !VERCEL_SUBCOMMANDS.has(first);
  const sub = implicit ? 'deploy' : (VERCEL_ALIAS[first] ?? first);
  const second = p.positionals[implicit ? 99 : 1];
  const goLive = env.HARNESS_OWNER_GO_LIVE === '1';
  // The flag is the owner's yes. For a real-data project that is not live yet it also needs `ready` to pass. Other projects are report only.
  const cwdFlag = flag('--cwd');
  const cwdBase = typeof cwdFlag === 'string' ? (dir === null ? (absWord(cwdFlag) ? resolve(hostPath(cwdFlag)) : null) : resolve(dir, hostPath(cwdFlag))) : dir;
  const readyGate = (folder, why, named = null) => {
    let v;
    try {
      v = folder || named ? deps.goLiveReady?.(folder, named) : null;
    } catch (e) {
      v = { error: registryError(e) };
    }
    if (v?.error) return `${why} was stopped: ${v.error}.`;
    return v && !v.ok ? goLiveBlockMessage(v, why) : null;
  };
  // A production deploy builds the working tree, so it must be exactly origin's default branch. Other production commands act on an existing deployment, not the checkout.
  const fresh = (folder) => {
    if (LINE_HAS_PLUMBING.test(lineText)) return '`vercel deploy` for production can\'t share a line with a pipe, a redirection, a background `&`, a command substitution or a dollar-quote string (these characters count even inside quotes): those can change the folder while the deploy reads it. Write the deploy as a plain `cd <folder> && HARNESS_OWNER_GO_LIVE=1 vercel deploy --prod`.';
    if (deployPrior) return '`vercel deploy` for production must be the only command on its line, apart from `cd` (a wrapper such as `sh -c` or `npm run` counts too: call vercel directly): an earlier command (a checkout, a merge, a file write) can change the folder after the wall checked it. Run those first, then run the deploy on its own.';
    if (p.flags.has('--prebuilt')) return '`vercel deploy --prebuilt --prod` uploads a build made earlier, possibly from another branch, so the wall can\'t tie it to this checkout. Deploy from source: `vercel deploy --prod` in an up-to-date checkout of the default branch.';
    const v = folder ? deps.deployFreshness?.(folder) : null;
    return v?.problem ? `\`vercel deploy\` for production was stopped: ${v.problem}` : null;
  };
  // The folder is the one the command runs in (--cwd honored). Every go-live command's arguments are scanned too: a deployment URL, domain or project name can name the project.
  const production = (why, folder = cwdBase) => (goLive ? readyGate(folder, `\`vercel ${why}\``, args) : `\`vercel ${why}\` puts a site on the public internet. Only the owner can approve that: ask the owner in chat. The hub runs it after their go-ahead, with HARNESS_OWNER_GO_LIVE=1 on that one command. A worker deploys a preview (no --prod) to a project the owner already made.`);

  if (sub === 'curl') return `\`vercel curl\` is refused for every session: it auto-creates a "Protection Bypass for Automation" secret on the project, which weakens the preview's login. Have the owner check the preview in their own browser, or use the Vercel MCP tools \`get_access_to_vercel_url\` / \`web_fetch_vercel_url\`.`;

  const made = [...VERCEL_CREATES].find((f) => p.flags.has(f));
  if (made) return `\`vercel ... ${made}\` creates a Vercel project: ${VERCEL_NO_PROJECT}. Deploy a preview to a project the owner already made and linked.`;

  if (sub === 'git' && second === 'connect') return production('git connect');
  // Each of these runs the "set up and link a new project" flow when the folder is not linked.
  if (['pull', 'dev', 'build', 'git', 'env'].includes(sub) && !(sub === 'dev' && p.flags.has('--local'))) {
    const cwdFlag = flag('--cwd');
    const base = typeof cwdFlag === 'string' ? (dir === null ? resolve(hostPath(cwdFlag)) : resolve(dir, hostPath(cwdFlag))) : dir;
    if (base === null || /[$`]/.test(hostPath(`${cwdFlag ?? ''}`)) || !deps.linked(base)) return `\`vercel ${sub}\` in ${base ?? 'a folder named by a variable'}, which has no .vercel/project.json, can set up and create a new Vercel project: ${VERCEL_NO_PROJECT}. Link the folder to the owner's project first: \`vercel link --yes --project <name>\`.`;
  }
  if (sub === 'deploy') {
    const path = implicit ? first : p.positionals[1];
    const cwdFlag = flag('--cwd');
    const unknown = dir === null && !(typeof cwdFlag === 'string' && cwdFlag.startsWith('/'));
    const base = typeof cwdFlag === 'string' ? (dir === null ? resolve(hostPath(cwdFlag)) : resolve(dir, hostPath(cwdFlag))) : dir;
    const target = base === null ? null : resolve(base, hostPath(path ?? '.'));
    const where = target ?? 'a folder named by a variable';
    if (unknown || /[$`]/.test(hostPath(`${cwdFlag ?? ''}`) + hostPath(`${path ?? ''}`)) || !deps.linked(target)) {
      return `\`vercel deploy\` in ${where}, which has no .vercel/project.json, would create a new Vercel project (and its first deploy goes live to everyone): ${VERCEL_NO_PROJECT}. After that, link this folder with \`vercel link --yes --project <the owner's project>\` and deploy a preview. If the folder is only named by a variable, cd to its real path first.`;
    }
    const environment = String(flag('--environment', '--target') ?? '').toLowerCase();
    // The raw words too, so a flag the parser took for a value's partner still counts.
    if (p.flags.has('--prod') || args.includes('--prod') || environment === 'production') return production(environment === 'production' ? 'deploy --environment production' : 'deploy --prod', target) ?? fresh(target);
    if (goLive) return deps.vercelProject(target)?.hasProduction ? null : readyGate(target, '`vercel deploy` (the first deploy of a project goes to production)') ?? fresh(target);
    if (vercelIdsNamed || rcNamesVercelIds() || env.VERCEL_PROJECT_ID || env.VERCEL_ORG_ID || process.env.VERCEL_PROJECT_ID || process.env.VERCEL_ORG_ID) return "`vercel deploy` with VERCEL_PROJECT_ID or VERCEL_ORG_ID set deploys to the project those name, not the one in .vercel/project.json, so the wall can't check it. This line (or a shell startup file such as ~/.zshenv) sets or may set them. Remove them and deploy from the folder linked to the owner's project.";
    const project = deps.vercelProject(target);
    if (!project) return `\`vercel deploy\` in ${target}: the wall could not read this project's settings from Vercel (\`vercel api /v9/projects/<projectId>\`), so it can't tell whether the deploy would be public. Check that you are logged in and that .vercel/project.json names the owner's project, then try again, or ask the owner.`;
    if (!project.protected) return `\`vercel deploy\` to Vercel project "${project.name}": the project has no Deployment Protection, so every deploy URL is public. Ask the owner to turn on Vercel Authentication (Settings > Deployment Protection) before you deploy.`;
    if (!project.hasProduction) return `\`vercel deploy\` to Vercel project "${project.name}": the project has never had a production deploy, and a new project's first deploy goes to production. Only the owner can approve that: ask the owner in chat. The hub runs it after their go-ahead, with HARNESS_OWNER_GO_LIVE=1 on that one command.`;
    return null;
  }
  if (sub === 'link') {
    const named = flag('--project', '-p');
    if (typeof named === 'string' && named) {
      const scope = flag('--scope', '--team', '-S');
      if (deps.projectExists(named, typeof scope === 'string' ? scope : null)) return null;
      return `\`vercel link --project ${named}\`: Vercel has no project "${named}" in this scope (or it could not be checked), and link would create it: ${VERCEL_NO_PROJECT}. Link only to a project the owner already made.`;
    }
    return `\`vercel link\` with no --project may create a new Vercel project: ${VERCEL_NO_PROJECT}. Link to the owner's existing project: \`vercel link --yes --project <name>\`.`;
  }
  if (sub === 'project') {
    if (second === 'add' || second === 'create') return `\`vercel project ${second}\` creates a Vercel project: ${VERCEL_NO_PROJECT}.`;
    if (second === 'protection' && p.positionals[2] === 'disable') return '`vercel project protection disable` turns off Deployment Protection and makes the project public: only the owner does that. To see a protected preview ask the owner to look in their own browser, or use the Vercel MCP `get_access_to_vercel_url`, and leave protection on.';
    return second === 'resume' ? production('project resume') : null;
  }
  if (sub === 'api') {
    const writes = [...p.flags.keys()].some((k) => ['-F', '-f', '--field', '--raw-field', '--input'].includes(k)) || !['GET', 'get', undefined].includes(flag('-X', '--method'));
    return writes ? '`vercel api` with a method or body can create projects or turn off protection: that is the owner\'s step. Read-only GET calls are fine.' : null;
  }
  if (sub === 'rolling-release') return ['configure', 'fetch', 'list', 'ls', undefined].includes(second) ? null : production('rolling-release');
  if (sub === 'deploy-hooks') return second === 'create' ? production('deploy-hooks create') : null;
  if (sub === 'rollback') return production('rollback');
  if (sub === 'redeploy') return p.flags.has('--prod') || args.includes('--prod') || String(flag('--environment', '--target') ?? '').toLowerCase() === 'production' ? production('redeploy --prod') : null;
  if (sub === 'templates') return p.positionals[1] === 'deploy' ? `\`vercel templates deploy\` creates a repo and a new Vercel project: ${VERCEL_NO_PROJECT}.` : null;
  if (sub === 'promote') return production('promote');
  if (sub === 'alias') {
    // `alias set <deployment> <alias>` is the default, so `alias <deployment> <alias>` sets too.
    return !p.positionals[1] || ['list', 'ls', 'remove', 'rm'].includes(p.positionals[1]) ? null : production('alias set');
  }
  if (sub === 'domains') return second === 'add' ? production('domains add') : null;
  return null;
}

// ---- spending ----

const SPEND_RULE = 'The owner wants $0 beyond their subscription and no card on file, so only the owner can approve this: ask the owner in chat. The hub runs it after their go-ahead, with HARNESS_OWNER_SPEND=1 on that one command.';

/** `vercel` subcommands (checked against `vercel <cmd> --help`, CLI 65) that buy, upgrade or create something billed. */
function vercelSpend(p, sub, second, third) {
  const spends = {
    buy: () => 'buy',
    teams: () => (second === 'create' ? 'teams create' : null),
    organizations: () => (second === 'teams' && ['create', 'add'].includes(third) ? `organizations teams ${third}` : null),
    storage: () => (second === 'create' ? 'storage create' : null),
    blob: () => (second === 'create-store' ? 'blob create-store' : null),
    integration: () => (['add', 'update', 'accept-terms'].includes(second) ? `integration ${second}` : second === 'resource' && third === 'create-threshold' ? 'integration resource create-threshold' : null),
    'integration-resource': () => (second === 'create-threshold' ? 'integration-resource create-threshold' : null),
    billing: () => (second === 'budgets' && ['set', 'remove'].includes(third) ? `billing budgets ${third}` : null),
    'ai-gateway': () => (second === 'budgets' && ['set', 'remove'].includes(third) ? `ai-gateway budgets ${third}` : null),
    install: () => 'install',
    i: () => 'install',
    domains: () => (['buy', 'transfer-in', 'renew'].includes(second) || (second === 'auto-renew' && third === 'enable') ? `domains ${second}${second === 'auto-renew' ? ' enable' : ''}` : null),
    // Upgrade only on an explicit `enable`; speed-insights upgrades by default, so only `disable` / `--disable` skips it.
    project: () => {
      if (['observability', 'priority'].includes(second)) return third === 'enable' ? `project ${second} enable` : null;
      if (second === 'speed-insights') return third === 'disable' || p.flags.has('--disable') ? null : 'project speed-insights';
      return null;
    },
  };
  if (p.help) return null;
  return spends[sub]?.() ?? null;
}

/** The endpoint, HTTP verb and arguments of a `gh api` call, or null for any other gh command. */
function parseGhApi(args) {
  if (args[0] !== 'api') return null;
  const rest = args.slice(1);
  const valued = new Set(['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '--input', '-q', '--jq', '-t', '--template', '-p', '--preview', '--hostname', '--cache']);
  const FIELD = new Set(['-f', '--raw-field', '-F', '--field', '--input']);
  let endpoint = null;
  let method = null;
  let body = false;
  let input = null;
  const files = [];
  const fields = [];
  const field = (key, value) => {
    body = true;
    if (key === '--input') input = value;
    const from = key === '--input' ? value : ['-F', '--field'].includes(key) ? value.match(/^[^=]*=@(.*)$/)?.[1] : undefined;
    if (from !== undefined) files.push(from);
    if (key !== '--input') fields.push({ name: value.split('=')[0], value: value.slice(value.indexOf('=') + 1), file: from });
  };
  for (let j = 0; j < rest.length; j++) {
    // -i takes no value, so `-iX PUT` is `-i -X PUT`.
    const a = rest[j].replace(/^-i+(?=[^-i])/, '-');
    const eq = a.indexOf('=');
    const long = a.startsWith('--') && eq > 0;
    const key = long ? a.slice(0, eq) : a;
    const value = () => (long ? a.slice(eq + 1) : (rest[++j] ?? ''));
    if (['-X', '--method'].includes(key)) method = value();
    else if (/^-X./.test(a)) method = a.slice(2).replace(/^=/, '');
    else if (FIELD.has(key)) field(key, value());
    else if (/^-[fF]./.test(a)) field(a.slice(0, 2), a.slice(2));
    else if (valued.has(key)) value();
    else if (!a.startsWith('-') && endpoint === null) endpoint = a;
  }
  return { endpoint, verb: (method ?? (body ? 'POST' : 'GET')).toUpperCase(), args: rest, files, fields, input };
}

/** The text of a file gh reads (`@file`, `--input file`), or null when it is stdin or can't be read. */
const readArg = (f, cwd) => (f === '-' || (cwd === null && !absWord(f)) ? null : readSmall(resolve(cwd ?? '/', hostPath(f))));

/** @returns {string | null} a reason to block this `gh api` call as a billing write, or null */
function ghSpend({ endpoint, verb }, env) {
  if (env.HARNESS_OWNER_SPEND === '1') return null;
  if (!endpoint || verb === 'GET' || !/\/settings\/billing/i.test(endpoint)) return null;
  return `\`gh api ${verb} ${endpoint}\` changes GitHub billing settings (spending limits and budgets). ${SPEND_RULE}`;
}

const GRAPHQL_MERGE = /\b(mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/;
const USE_PR_MERGE = 'merges without the pr-check requirement. Use `gh pr merge <number> -R <owner/repo>` instead.';
// No `mark` prefix: a shell variable can supply it.
const GRAPHQL_READY = /PullRequestReadyForReview\b/;
const isGraphql = (endpoint) => /(^|\/)graphql\/?$/i.test(endpoint.split(/[?#]/)[0]);

// Shell (`$'\x6d'`, `$'\155'`) and JSON (`\u006d`) escapes: a word written with them is the word gh sends.
const unescaped = (t) =>
  t.replace(/\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3}))/g, (m, x, u, U, o) => {
    const code = o === undefined ? parseInt(x ?? u ?? U, 16) : parseInt(o, 8);
    return code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });

/**
 * True when a query holds a shell variable: `${a}`, `$1`, or a `$name` the query does not declare (`$name: Type`). Quotes
 * are gone by now, so a GraphQL variable looks the same as a shell one; only an undeclared name can't be GraphQL.
 */
const shellVariable = (q) => /\$(?![A-Za-z_])/.test(q) || [...q.matchAll(/\$([A-Za-z_]\w*)/g)].some(([, n]) => !new RegExp(`\\$${n}\\s*:`).test(q));

/**
 * Everything a `gh api graphql` call may send: its arguments, the whole line (the query can come from a variable or a
 * heredoc) and the files it reads, each also with its escapes decoded. A string when part of it can't be read: stdin, a
 * missing file, a `$(...)` query.
 */
function graphqlTexts({ args, files, fields }, cwd, command) {
  const texts = [...args, command];
  for (const f of files) {
    const text = readArg(f, cwd);
    if (text === null) return f === '-' ? 'stdin' : f;
    texts.push(text);
  }
  const sub = fields.find((f) => f.name === 'query' && f.file === undefined && /\$\(|`/.test(f.value));
  return sub ? 'a command substitution' : texts.flatMap((t) => [t, unescaped(t)]);
}

/** @returns {string | null} a reason to block this `gh api` call as a merge that skips pr-check, or null */
function ghApiMerge(api, cwd, command) {
  const { endpoint, verb } = api;
  if (!endpoint) return null;
  const path = endpoint.split(/[?#]/)[0];
  if (verb !== 'GET' && /(^|\/)pulls\/[^/]+\/merge\/?$/i.test(path)) return `\`gh api ${verb} ${endpoint}\` ${USE_PR_MERGE}`;
  if (!isGraphql(endpoint)) return null;
  const texts = graphqlTexts(api, cwd, command);
  if (typeof texts === 'string') return `\`gh api graphql\` reads its query from ${texts}, which the wall can't read, so it may be a merge or a push. Pass the query inline with -f query=..., and merge only with \`gh pr merge\`.`;
  const hit = texts.map((t) => t.match(GRAPHQL_MERGE)?.[1]).find(Boolean);
  return hit ? `\`gh api graphql\` with ${hit} ${USE_PR_MERGE}` : null;
}

/** @returns {string | null} a reason to block this `gh api` call as a mark-ready that skips the full gate */
function ghApiReady(api, cwd, command, deps) {
  if (!api.endpoint || !isGraphql(api.endpoint)) return null;
  const texts = graphqlTexts(api, cwd, command);
  if (typeof texts === 'string' || !texts.some((t) => GRAPHQL_READY.test(t))) return null;
  // The mutation names a node id, so the folder does not name the repo: one full gate anywhere refuses it,
  // and so does an unknown folder or an unreadable gate.
  try {
    const projects = deps.registry();
    if (cwd !== null && !anyFullGate(projects) && !needsFullPass(projects, repoOf(deps.originUrl(cwd)), cwd)) return null;
  } catch {}
  return '`gh api graphql` with markPullRequestReadyForReview skips the full gate check: use gh pr ready.';
}

// REST endpoints that write a branch: a merge into `base`, a ref create/move/delete, a file commit to `branch`.
// The owner/repo part is matched loosely, since one variable can stand for both.
const REST_BRANCH_WRITE = /^repos\/(.+?)\/(merges|git\/refs(?:\/(.+))?|contents\/.+)$/i;
const GRAPHQL_BRANCH_WRITE = /\b(updateRefs?|createCommitOnBranch)\b/g;
// A literal string value of a GraphQL argument, also inside JSON (`branchName: \"main\"`).
const graphqlStrings = (texts, key) => texts.flatMap((t) => [...t.matchAll(new RegExp(`\\b${key}\\s*:\\s*\\\\?"([^"\\\\]+)`, 'g'))].map((m) => m[1]));

/**
 * The value gh sends for a body field: from `-f/-F name=...`, `-F name=@file` or the JSON of `--input`.
 * undefined when absent, null when the wall can't read it.
 */
function bodyField({ fields, input }, name, cwd) {
  const f = fields.findLast((x) => x.name === name);
  if (f) {
    if (f.file !== undefined) return readArg(f.file, cwd)?.trim() ?? null;
    return /[$`]/.test(f.value) ? null : f.value;
  }
  if (input === null) return undefined;
  try {
    const v = JSON.parse(readArg(input, cwd))?.[name];
    return v === undefined || typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** The REST path of an endpoint. gh fills {owner}, {repo} and {branch} from the current folder's repo (or GH_REPO); `$` marks a part the wall can't know. */
function apiPath(endpoint, repoFlag, env, cwd, deps) {
  const current = repoOf(repoFlag ?? env.GH_REPO ?? (cwd === null ? null : deps.originUrl(cwd)));
  return endpoint
    .replace(/^https?:\/\/[^/]+\//i, '')
    .replace(/^\//, '')
    .split(/[?#]/)[0]
    .replace(/\/$/, '')
    .replace(/\{owner\}/gi, current?.split('/')[0] ?? '$')
    .replace(/\{repo\}/gi, current?.split('/')[1] ?? '$')
    .replace(/\{branch\}/gi, () => (cwd === null ? null : deps.branch(cwd)) ?? '$');
}

/** @returns {string | null} why this `gh api` call may not write a public branch without the owner's go-ahead, or null */
function ghApiBranchWrite(api, repoFlag, env, cwd, deps, command) {
  if (env.HARNESS_OWNER_PUSH === '1' || !api.endpoint) return null;
  const { endpoint, verb } = api;
  const check = (repo, written, what) => {
    const { branches, name } = publicBranchesFor(cwd, deps, repo);
    if (!branches.length) return null;
    const unread = written.length === 0 || written.some((b) => b === null || b === undefined);
    const hit = written.find((b) => typeof b === 'string' && branches.includes(b.replace(/^(refs\/)?heads\//, '')));
    if (!unread && !hit) return null;
    const why = hit ? `writes ${hit.replace(/^(refs\/)?heads\//, '')}, a public branch` : "writes a branch the wall can't read, so it may be a public one: name the branch as a literal";
    return `\`${what}\` ${why} (public in ${name}: ${branches.join(', ')}). ${PUSH_RULE}`;
  };

  if (isGraphql(endpoint)) {
    const texts = graphqlTexts(api, cwd, command);
    if (typeof texts === 'string') return null; // ghApiMerge refuses it
    const hits = new Set(texts.flatMap((t) => [...t.matchAll(GRAPHQL_BRANCH_WRITE)].map((m) => m[1])));
    // updateRef names its ref by node id and updateRefs its repo by node id, so the repo is unknown.
    if (hits.has('updateRef')) return check(null, [null], 'gh api graphql updateRef');
    // A `$variable` takes its value from elsewhere (`-f`, `--input` JSON), so no literal in the text says which branch is written.
    const variables = texts.some((t) => /\$[A-Za-z_]/.test(t));
    if (hits.has('updateRefs')) {
      const refs = variables ? [] : graphqlStrings(texts, 'name');
      const reason = check(null, refs.length ? refs.map((r) => (r.startsWith('refs/tags/') ? 'refs/tags/' : r)) : [null], 'gh api graphql updateRefs');
      if (reason) return reason;
    }
    if (hits.has('createCommitOnBranch')) {
      const repos = variables ? [] : graphqlStrings(texts, 'repositoryNameWithOwner').map((r) => repoOf(r));
      const named = variables ? [] : graphqlStrings(texts, 'branchName');
      for (const repo of repos.length ? repos : [null]) {
        const reason = check(repo, named.length ? named : [null], 'gh api graphql createCommitOnBranch');
        if (reason) return reason;
      }
    }
    return null;
  }

  if (verb === 'GET' || verb === 'HEAD') return null;
  const path = apiPath(endpoint, repoFlag, env, cwd, deps);
  const m = path.match(REST_BRANCH_WRITE);
  if (!m) return null;
  const repo = /^[^/$`]+\/[^/$`]+$/.test(m[1]) ? m[1].toLowerCase() : null;
  const kind = m[2].toLowerCase();
  const field = (name) => bodyField(api, name, cwd);
  let written;
  if (kind === 'merges') written = field('base');
  else if (kind.startsWith('contents/')) written = field('branch');
  else written = m[3] ?? field('ref');
  if (typeof written === 'string' && /[$`]/.test(written)) written = null;
  if (typeof written === 'string' && /^(refs\/)?tags\//.test(written)) return null;
  return check(repo, [written], `gh api ${verb} ${endpoint}`);
}

// ---- scripts that may run vercel ----

const SCRIPT_MAX_BYTES = 200_000;

function readSmall(path) {
  try {
    return statSync(path).isFile() && statSync(path).size <= SCRIPT_MAX_BYTES ? readFileSync(path, 'utf8') : null;
  } catch {
    return null;
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build']);
let scriptBudget = 0;

function scriptsIn(d) {
  const text = readSmall(join(d, 'package.json'));
  if (!text) return null;
  try {
    return { dir: d, scripts: JSON.parse(text).scripts ?? {} };
  } catch {
    return { dir: d, scripts: {} };
  }
}

/** The nearest package.json at or above dir. */
function nearestPackage(dir) {
  for (let d = dir, i = 0; i < 8; i++) {
    const found = scriptsIn(d);
    if (found) return found;
    if (dirname(d) === d) break;
    d = dirname(d);
  }
  return null;
}

/** Every package.json under dir, three levels deep (a monorepo's apps and packages). */
function packagesBelow(dir, depth = 3, out = []) {
  if (depth < 0 || out.length > 200 || out.visited > 400) return out;
  out.visited = (out.visited ?? 0) + 1;
  let names = [];
  try {
    names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)).map((e) => e.name);
  } catch {}
  for (const n of names) {
    const found = scriptsIn(join(dir, n));
    if (found) out.push(found);
    packagesBelow(join(dir, n), depth - 1, out);
  }
  return out;
}

/**
 * The shell texts a command would run when it is a package script (`npm run deploy`, `yarn deploy`, `npm test`,
 * `pnpm --filter web deploy`) or a shell script file (`./deploy.sh`, `bash deploy.sh`, `source x.sh`), each with the
 * folder it runs in, so the same walls apply inside it. Empty when it is neither.
 */
function scriptRuns(word0, name, args, dir) {
  if (dir === null) return [];
  const runs = [];
  if (VERCEL_RUNNERS.has(name)) {
    if (RUNNER_NOT_RUN.has(runnerVerb(args))) return runs;
    const dd = args.indexOf('--');
    const head = dd >= 0 ? args.slice(0, dd) : args;
    const extra = dd >= 0 ? args.slice(dd + 1).join(' ') : '';
    const stop = head.findIndex((a) => !a.startsWith('-') && isVercelBin(a));
    const words = (stop >= 0 ? head.slice(0, stop) : head).filter((a) => !a.startsWith('-'));
    const moves = head.some((a) => RUNNER_CHDIR.test(a)) || words.some((w) => MONOREPO_TOOLS.has(w)) || MONOREPO_TOOLS.has(name);
    const pkgs = new Map();
    const near = nearestPackage(dir);
    if (near) pkgs.set(near.dir, near);
    if (moves) {
      for (const w of head) {
        const m = w.match(/^(?:-C|--dir|--prefix|--cwd|-w|--workspace)=(.+)$/);
        const at = m ? m[1] : RUNNER_CHDIR.test(w) ? head[head.indexOf(w) + 1] : null;
        const found = at && !at.startsWith('-') ? scriptsIn(resolve(dir, hostPath(at))) : null;
        if (found) pkgs.set(found.dir, found);
      }
      if (near) for (const found of packagesBelow(near.dir)) pkgs.set(found.dir, found);
    }
    for (const pkg of pkgs.values()) {
      const alias = { t: 'test', tst: 'test', it: 'install' };
      for (const word of new Set(words.flatMap((w) => (w === 'restart' ? ['restart', 'stop', 'start'] : [w, alias[w] ?? w])))) {
        if (typeof pkg.scripts[word] !== 'string') continue;
        for (const text of [pkg.scripts[`pre${word}`], `${pkg.scripts[word]} ${extra}`, pkg.scripts[`post${word}`]]) if (typeof text === 'string') runs.push({ text, dir: pkg.dir });
      }
    }
    return runs;
  }
  const files = SHELLS.has(name) ? args.filter((a) => !a.startsWith('-')) : name === 'source' || name === '.' ? args.slice(0, 1) : /\.(sh|bash|zsh)$/.test(word0) || word0.startsWith('./') ? [word0] : [];
  for (const f of files) {
    const text = readSmall(resolve(dir, hostPath(f)));
    if (text) {
      runs.push({ text, dir });
      break;
    }
  }
  return runs;
}

function psClose(src, at) {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '`') i++;
    else if (c === "'") {
      const j = src.indexOf("'", i + 1);
      i = j < 0 ? src.length : j;
    } else if (c === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === '`') i++;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return src.length;
}

const shQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
// An assignment target and its operator, after any type literals: `$x =`, `$env:X=`, `${x} ??=`, `$a, $b =`, `$h.key =`.
const PS_VAR = String.raw`(?:\$\{[^}]*\}|\$[\w?]+(?::[\w?]+)?)(?:\.\w+|\[[^\]]*\])*`;
const PS_ASSIGN = new RegExp(String.raw`${PS_VAR}(?:\s*,\s*${PS_VAR})*\s*(?:\?\?|[-+*/%])?=(?!=)\s*`, 'y');
// A hashtable key and its `=`, as in `@{ a = git status }`.
const PS_KEY = /[A-Za-z_][\w-]*\s*=(?!=)\s*/y;
// A right side that PowerShell runs as a command: a bare word, `&`, or a script path such as `.\x.ps1`.
const PS_COMMAND_START = /[A-Za-z_&]|\.\.?[\\/]|\.\s/y;

function psTypesEnd(src, at) {
  let i = at;
  while (src[i] === '[') {
    let depth = 0;
    let j = i;
    for (; j < src.length; j++) {
      if (src[j] === '[') depth++;
      else if (src[j] === ']') {
        if (--depth === 0) break;
      } else if (!/[\w., ]/.test(src[j])) return i;
    }
    if (j === src.length) return i;
    for (i = j + 1; /\s/.test(src[i] ?? ''); i++);
  }
  return i;
}

function psCommandAt(src, at) {
  for (;;) {
    const join = src[at] !== '`' ? 0 : src[at + 1] === '\n' ? 2 : src[at + 1] === '\r' && src[at + 2] === '\n' ? 3 : 0;
    if (!join) break;
    for (at += join; src[at] === ' ' || src[at] === '\t'; at++);
  }
  if (src[at] === '`' && /[A-Za-z]/.test(src[at + 1] ?? '')) at++;
  PS_COMMAND_START.lastIndex = at;
  return PS_COMMAND_START.test(src);
}
// What a backtick escape stands for inside a PowerShell double-quoted string.
const PS_ESCAPES = { 0: '', a: '', b: '', e: '', f: ' ', n: '\n', r: '', t: '\t', v: ' ' };

function psDoubleQuoted(src, at) {
  let word = '';
  const lit = (s) => (word += s.replace(/[\\"$`]/g, '\\$&'));
  let i = at + 1;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '"' && src[i + 1] === '"') lit(src[++i]);
    else if (c === '"') break;
    else if (c === '`') {
      i++;
      lit(src[i] in PS_ESCAPES ? PS_ESCAPES[src[i]] : (src[i] ?? ''));
    } else if (c === '$' && src[i + 1] === '(') {
      // A subexpression runs PowerShell, so its text stays live.
      const end = psClose(src, i + 1);
      word += `$(${fromPowerShell(src.slice(i + 2, end))})`;
      i = end;
    } else lit(c === '\\' ? '/' : c);
  }
  return [`"${word}"`, i];
}

/**
 * PowerShell command text as text this file's sh reader reads the same way. Each rewrite:
 * - A here-string (@'...'@, @"..."@) becomes one quoted word. Its body is data, never commands.
 * - The backtick is the escape: backtick + newline joins two lines; backtick + any other character is that character.
 * - A backslash is a plain character. It becomes `/`, so Windows paths resolve.
 * - The call operator `&` and the dot-source `.` before a command name are dropped.
 * - An assignment target before a command (`$r = gh pr create`), or a hashtable key (`@{ a = gh pr create }`), is
 *   dropped, so the command is read. A right side that is a value (`$x = 'text'`, `$x = 5`) stays as it is.
 * - `<# ... #>` and `# ...` comments are dropped.
 * - `$(...)`, `@(...)` and `{ ... }` script blocks hold commands, so they are read as commands.
 * - `;`, `|`, `&&`, `||` and newlines separate commands, as in sh.
 * Odd text never throws: an unclosed quote or bracket runs to the end.
 */
export function fromPowerShell(src) {
  let out = '';
  // At the start of a command, where `&` and `.` are operators and not words.
  let atStart = true;
  // After the call operator `&` or the dot-source `.`, where the next word is a command name even when it is a variable.
  let called = false;
  const word = (s) => {
    out += s;
    atStart = false;
    called = false;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (atStart && /[$[A-Za-z_]/.test(c)) {
      const pattern = c === '$' || c === '[' ? PS_ASSIGN : PS_KEY;
      pattern.lastIndex = c === '[' ? psTypesEnd(src, i) : i;
      if (pattern.exec(src) && psCommandAt(src, pattern.lastIndex)) {
        out += ' ';
        i = pattern.lastIndex - 1;
        continue;
      }
    }
    // PowerShell runs a variable as a command only after `&` or `.`: any other statement that starts with one is an expression.
    if (atStart && !called && c === '$' && /[\w{?]/.test(src[i + 1] ?? '')) out += ': ';
    const wordStart = i === 0 || /[\s;|&(){}]/.test(src[i - 1]);
    const here = c === '@' ? src.slice(i).match(/^@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n\1@/) : null;
    if (here) {
      word(shQuote(here[2]));
      i += here[0].length - 1;
    } else if (c === "'") {
      let s = '';
      for (i++; i < src.length; i++) {
        if (src[i] === "'" && src[i + 1] === "'") s += src[++i];
        else if (src[i] === "'") break;
        else s += src[i];
      }
      word(shQuote(s.replace(/\\/g, '/')));
    } else if (c === '"') {
      const [w, end] = psDoubleQuoted(src, i);
      word(w);
      i = end;
    } else if (c === '`') {
      const n = src[i + 1];
      if (n === '\n' || (n === '\r' && src[i + 2] === '\n')) {
        i += n === '\n' ? 1 : 2;
        out += ' ';
      } else if (n !== undefined) {
        word(`\\${n === '\\' ? '/' : n}`);
        i++;
      }
    } else if (c === '<' && src[i + 1] === '#') {
      const end = src.indexOf('#>', i + 2);
      i = end < 0 ? src.length : end + 1;
      out += ' ';
    } else if (c === '#' && wordStart) {
      while (i + 1 < src.length && src[i + 1] !== '\n') i++;
    } else if ((c === '$' || c === '@') && src[i + 1] === '(') {
      out += '$(';
      i++;
      atStart = true;
    } else if (c === '$' && src[i + 1] === '{') {
      // ${env:X} is one variable word.
      const end = src.indexOf('}', i + 2);
      word(shQuote(src.slice(i, end < 0 ? src.length : end + 1)));
      i = end < 0 ? src.length : end;
    } else if (c === '{' || c === '}') {
      out += ' ; ';
      atStart = true;
    } else if (c === '&' && src[i + 1] === '&') {
      out += '&&';
      i++;
      atStart = true;
    } else if (c === '&') {
      // The call operator, or PowerShell 7's trailing background `&`: either way a command starts next.
      out += ' ; ';
      atStart = true;
      called = true;
    } else if (c === '.' && atStart && /[\s'"]/.test(src[i + 1] ?? '')) {
      out += ' ';
      called = true;
    } else if (c === '\\') word('/');
    else if (/[;|\n(]/.test(c)) {
      out += c;
      atStart = true;
      called = false;
    } else if (/\s/.test(c)) out += c;
    else word(c);
  }
  return out;
}

/** cmd.exe command text as sh text: a backslash is a plain character and `^` escapes the next one. */
// `cd /d X` in cmd also changes the drive: it is `cd X`.
const fromCmd = (src) => src.replace(/\\/g, '/').replace(/\^([\s\S])/g, '\\$1').replace(/\b(cd|chdir)\s+\/d\s+/gi, '$1 ');

// powershell/pwsh options that take a value (lower case, without the dash).
const PS_VALUE = new Set(['executionpolicy', 'ep', 'ex', 'windowstyle', 'w', 'version', 'v', 'outputformat', 'o', 'of', 'inputformat', 'if', 'i', 'configurationname', 'config', 'workingdirectory', 'wd', 'psconsolefile', 'settingsfile', 'custompipename']);
const ENCODED = "`powershell -EncodedCommand` runs text the wall can't read, so it can't be checked. Pass the command as plain text: `powershell -Command \"...\"`.";

/**
 * The command text a `powershell` or `pwsh` call runs: what follows -Command (any prefix of it, `-` or `/`), or, for
 * Windows PowerShell, the words after its options. {refuse} for -EncodedCommand; null for a script file or none.
 */
function psCommandText(name, args) {
  for (let j = 0; j < args.length; j++) {
    const flag = /^[-/]/.test(args[j]) ? args[j].replace(/^[-/]+/, '').toLowerCase() : null;
    if (flag === null) return name === 'powershell' ? { text: args.slice(j).join(' ') } : null;
    if (flag === 'e' || flag === 'ec' || (flag.startsWith('en') && 'encodedcommand'.startsWith(flag))) return { refuse: ENCODED };
    if (flag && 'command'.startsWith(flag)) return { text: args.slice(j + 1).join(' ') };
    if (flag && 'file'.startsWith(flag)) return null;
    if (PS_VALUE.has(flag)) j++;
  }
  return null;
}

// ---- the whole command ----

// PowerShell and cmd names that move the folder as `cd` and `pushd` do.
const PS_CD = new Set(['set-location', 'sl', 'chdir', 'push-location']);
const SHELL_NAME = /^(sh|bash|zsh|dash|ksh|csh|tcsh|fish|source|\.|eval)$/;
const STDIN_WRAPPERS = /^(env|command|builtin|exec|nice|nohup|time|timeout|sudo|doas|busybox|stdbuf|arch|noglob|caffeinate|setsid|ionice|gtimeout|su|pkexec|xargs|parallel|\w+=\S*)$/;
// Fail closed: with quotes, backslashes and `${}` removed, a command that names vercel and feeds a
// shell through a pipe, process substitution or heredoc is refused, wherever that vercel text sits.
function stdinShell(command) {
  const flat = command.replace(/\$\{[^}]*\}|['"\\]/g, '');
  if (!/(^|[^\w-])(vercel|vc)(?![\w-])/i.test(flat)) return false;
  if (/(^|[\s;&|])(eval|source)\s+["']?(\$\(|`)[^)`]*(^|[^\w-])(vercel|vc)(?![\w-])/i.test(command) || /(^|[\s;&|])(source|\.)\s+<\(/.test(flat) || />(?=\()[^)]*(^|[\s;&|/(])(sh|bash|zsh|dash|ksh|csh|tcsh|fish)(?![\w-])/.test(flat)) return true;
  const shell = (stage) => {
    const words = stage.split(/[;&\n]/)[0].replace(/[(){}]/g, ' ').replace(/[<>]\S*/g, ' ').trim().split(/\s+/).map(commandName);
    if (SHELL_NAME.test(words[0])) return true;
    if (/^(xargs|parallel)$/.test(words[0]) && words.some((w) => /^(vercel|vc)$/i.test(w))) return true;
    return STDIN_WRAPPERS.test(words[0]) && words.some((w) => SHELL_NAME.test(w));
  };
  if (flat.split(/\|&?/).slice(1).some(shell)) return true;
  if (/(^|[\s;&|(])parallel(?![\w-])[^;&|]*\s(vercel|vc)(\s|$)/.test(flat)) return true;
  return /(^|[\s;&|(])(sh|bash|zsh|dash|ksh|csh|tcsh|fish)(\s+[^\s;&|<>]+)*?\s*\d*(<<|<\s*<?\()/.test(flat);
}

function stdinText(source) {
  if (source.text !== undefined) return source.text;
  if (commandName(source.from?.[0] ?? '') !== 'echo') return undefined;
  const words = source.from.slice(1);
  while (/^-[neE]+$/.test(words[0] ?? '')) words.shift();
  return words.join(' ');
}

const isGitBin = (w) => /^(gh|git)$/i.test(commandName(w));
// A command word that is wholly a substitution or default naming gh or git: `$(which gh)`, `${G:-git}`.
const substitutesGit = (word) => /^(\$\(|\$\{|`)[\s\S]*[)}`]$/.test(word) && /(^|[^\w.])(gh|git)(?![\w.-])/i.test(word);

/**
 * True when the program name `word` runs is built from a variable this line sets and may be vercel, gh or git
 * (`x=ver; ${x}cel`, `G=gh; $G`, `a=$(printf ...); $a`). A literal last path part (`$BIN/eslint`) is not, a plain `$NAME` the line
 * never sets counts as empty, and a variable set to a plain value is filled in and checked
 * (`PY=python3; $PY`).
 */
function assignsNameOf(word, command) {
  let cut = 0;
  let depth = 0;
  for (let i = 0; i < word.length; i++) {
    if (word[i] === '$' && word[i + 1] === '{') {
      depth++;
      i++;
    } else if (word[i] === '}' && depth) depth--;
    else if (word[i] === '/' && !depth) cut = i + 1;
  }
  const tail = word.slice(cut);
  if (!/[$`]/.test(tail)) return false;
  const plain = /\$([A-Za-z_]\w*)|\$\{([A-Za-z_]\w*)\}/g;
  // Other expansions (`${!x}`, `${x,,}`, `${x/a/b}`, `${1}`, `$(...)`) can't be filled in: refuse them when the line sets or reads variables.
  if (/[$`]/.test(tail.replace(plain, ''))) return /=|\b(read|set|for|mapfile|readarray|getopts)\b/.test(command);
  let options = [tail];
  for (const [ref, a, b] of tail.matchAll(plain)) {
    const name = a ?? b;
    if (new RegExp(`\\b(read|for|mapfile|readarray|getopts|printf\\s+-v)\\b[^;&|]*\\b${name}\\b|(^|[^\\w])${name}(\\[[^\\]]*\\]|\\+)=`).test(command)) return true;
    const values = [...command.matchAll(new RegExp(`(^|[^\\w-])${name}=([^\\s;&|]*)`, 'g'))].map((m) => m[2].replace(/['"]/g, ''));
    if (!values.length) values.push('');
    if (values.some((v) => /[$`\\(]/.test(v))) return true;
    options = options.flatMap((o) => values.map((v) => o.replace(ref, v))).slice(0, 64);
  }
  return options.some((o) => isVercelBin(o) || isGitBin(o));
}

// A hook killed at its 45 s timeout lets the line run, so the wall bounds the work for one line. It reads at most 20 git,
// gh and vercel commands, scripts and nested texts included: a git push check costs about five git calls (350 ms on
// Windows). After 15 s it reads no more folders, git or gh commands and refuses the line. One git read can take 5 s, so
// one command's checks can still take about 25 s after that.
const MAX_TOOL_COMMANDS = 20;
const LINE_MS = 15_000;
let lineToolCommands = 0;
let lineDeadline = 0;
const TOO_SLOW = `this line is too long or too slow to check: the wall reads at most ${MAX_TOOL_COMMANDS} git, gh or vercel commands, scripts included, and stops after ${LINE_MS / 1000} s, because a hook that runs out of time lets the line run. Split it into shorter lines.`;

// A shell, a script file, a path run as a command (`./x`, `/c/x`) or a git `!` alias, with quotes and backslashes dropped.
const RUNS_UNREAD = /(^|[^\w.-])(sh|bash|zsh|dash|ksh|csh|tcsh|fish|source|pwsh|powershell|cmd)(\.exe)?(?![\w.-])|(^|[\s;&|(])\.{0,2}\/|(^|[;&|(]\s*)\.\s|\.(sh|bash|zsh|ps1|cmd|bat)(?![\w.-])|alias\.\S*=!/i;
const runsUnread = (command) => RUNS_UNREAD.test(command.replace(/['"\\]/g, ''));

/**
 * @param {string} command the Bash command
 * @param {string} cwd the folder it runs in
 * @param {Record<string, string>} inherited the variables set inline on the command that runs this one
 * @param {string} [typed] the command before fromPowerShell rewrote it
 * @returns {string | null} why it is blocked, or null to let it run
 */
export function decide(command, cwd, deps = realDeps, depth = 0, inherited = {}, typed = command) {
  // The wall reads three levels of eval, sh -c, wrappers, scripts and git aliases. A deeper text is refused when it may
  // call gh, git or vercel: it names one in any case, also with quotes and backslashes dropped, it builds a word from
  // a variable or a command, or it runs a shell, a script file or a git `!` alias, whose text the wall does not read.
  if (depth > 3) return /\b(gh|git|vercel|vc|pr-automerge)\b/i.test(command.replace(/['"\\]/g, '')) || /[$`]|%\w+%/.test(command) || runsUnread(command) ? 'this command nests eval, sh -c, wrappers, scripts or git aliases more than three levels deep, so the wall cannot read it. Run the inner command directly.' : null;
  if (depth === 0) {
    scriptBudget = 60;
    vercelDeadline = Date.now() + 30_000;
    vercelLookups.clear();
    freshnessCache.clear();
    vercelIdsNamed = false;
    lineSawOther = false;
    lineText = command;
    lineTyped = typed.trim() === command.trim() ? command : '';
    lineAliases = new Map();
    lineLate = null;
    scriptLevel = 0;
    lineFolders = [cwd];
    lineTexts = [];
    lineBlind = null;
    lineConfig = null;
    lineGit = new Map();
    lineToolCommands = 0;
    lineDeadline = Date.now() + LINE_MS;
  }
  lineTexts.push(command);
  // `export VERCEL_PROJECT_ID=...` earlier in the line (or in a script) points the CLI at another project. Quotes and
  // backslashes are dropped first (`VERCEL_PROJ''ECT_ID`); `export $(...)` and `set -a` can set it without naming it.
  const bare = command.replace(/['"\\]/g, '');
  if (/VERCEL_(PROJECT|ORG)_ID|\b(export|declare|typeset)\s+(-\S+\s+)*[$`]|\beval\s+(\$\(|`)\s*(cat|<|head|tail|grep|sed|awk|cut)\b|\bset\s+-[a-z]*a/.test(bare)) vercelIdsNamed = true;
  if (/harness-steward\.key/.test(command) && !/\bcos\.mjs['"]?\s+pr-marker\b/.test(command)) return "the PR steward's signing key (harness-steward.key) is read only by `cos.mjs pr-marker`; a review can't be signed by hand.";
  if (stdinShell(command)) return 'a shell that reads its commands from stdin or a heredoc and mentions vercel can\'t be checked. Run the vercel command directly, not through a pipe or heredoc into a shell.';
  let dir = cwd;
  let unlinked = false;
  const saved = [];
  const heads = new Map();
  const inputs = [];
  const commands = splitCommands(command, inputs);
  // The words as the shell gives them to the program, too: `org/a$''pp` is org/app to gh.
  lineTexts.push(...commands.map((words) => words.join(' ')));
  for (const s of inputs) if (!scriptLevel && s.file !== undefined && !s.words.length) lineLate ??= checkSecretStdin([], [], [s.file]);
  for (const raw of commands) {
    if (raw.length === 1 && raw[0] === OPEN) {
      // `name() { ... }` defines a function: a later call runs its body with arguments the wall can't see.
      const at = commands.indexOf(raw);
      if (commands[at + 1]?.[0] === CLOSE && commands[at - 1]?.length === 1) lineBlind ??= `the shell function ${commands[at - 1][0]}`;
      saved.push(dir);
      continue;
    }
    if (raw.length === 1 && raw[0] === CLOSE) {
      if (saved.length) dir = saved.pop();
      continue;
    }
    if (raw[0] === 'command' && /^-[vV]$/.test(raw[1] ?? '')) continue;
    const unwrapped = unwrap(raw);
    const env = { ...inherited, ...unwrapped.env };
    const words = unwrapped.words;
    noteHidden(words.length ? commandName(words[0]) : '', words.slice(1), unwrapped.env);
    // `env -C dir cmd` runs cmd in dir; a folder named by a variable is unknown.
    const here = unwrapped.chdir === null || dir === null ? dir : /[$`]/.test(unwrapped.chdir) ? null : resolve(dir, hostPath(unwrapped.chdir));
    if (unwrapped.inner) {
      const nested = decide(unwrapped.inner, here, deps, depth + 1, env);
      if (nested) return nested;
    }
    const stdin = inputs.filter((s) => s.words === raw);
    if (!scriptLevel) lineLate ??= checkSecretStdin(words, raw, stdin.flatMap((s) => (s.file === undefined ? [] : [s.file])));
    if (!words.length) continue;
    words[0] = words[0].replace(/^=/, '');
    // An empty variable as the command name leaves the next word as the command: `$NOPE gh pr merge`.
    if (/^\$(\w+|\{\w+\})$/.test(words[0]) && words.length > 1) {
      const nested = decide(words.slice(1).map(shQuote).join(' '), here, deps, depth + 1, env);
      if (nested) return nested;
    }
    // A command substitution stays one word with spaces and parses the same at each level, so the depth bounds this.
    // A command name with a space is no gh, git or vercel.
    if (/\s/.test(words[0]) && depth < 3) {
      const nested = decide(words.join(' '), here, deps, depth + 1, env);
      if (nested) return nested;
      if (/\s/.test(commandName(words[0]))) continue;
    }
    const name = commandName(words[0]);
    // Vercel lookups keep their own 30 s budget (vercelDeadline).
    if (/^(git|gh|vercel|vc)$/i.test(name) && (++lineToolCommands > MAX_TOOL_COMMANDS || (/^(git|gh)$/i.test(name) && Date.now() > lineDeadline))) return TOO_SLOW;
    const args = words.slice(1);
    const automerge = checkPrAutomerge(words, unwrapped.xargs, lineText, stdin.map(stdinText).filter((t) => t !== undefined));
    if (automerge) return automerge;
    if (!scriptLevel) lineLate ??= checkSecretRead(name, words[0], args);
    deployPrior = lineSawOther;
    if (!HARMLESS_BEFORE.has(name)) lineSawOther = true;
    if (name === 'popd' || name.toLowerCase() === 'pop-location') {
      dir = null;
      lineFolders.push(dir);
      continue;
    }
    if (name === 'cd' || name === 'pushd' || PS_CD.has(name.toLowerCase())) {
      const target = args.map((a) => a.replace(/^-(literal)?path:/i, '')).find((a) => !a.startsWith('-') || a === '-');
      const t = target === '-' ? '$OLDPWD' : !target && PS_CD.has(name.toLowerCase()) ? '$INPUT' : hostPath(target ?? '~');
      // A folder named by a variable, a command, a PowerShell pipe (`gc f | sl`), cmd %X% or xargs {} can't be known here;
      // checks that need it are skipped.
      dir = dir === null || /[$`]|%\w+%|\{\}/.test(t) ? null : resolve(dir, t);
      lineFolders.push(dir);
      continue;
    }
    for (const run of scriptRuns(words[0], name, args, here)) {
      if (--scriptBudget < 0) {
        // Out of budget: only a script that mentions vercel is worth refusing.
        if (/\b(vercel|vc)\b/i.test(run.text)) return 'this command runs too many nested scripts to check; run the vercel command directly so it can be read.';
        continue;
      }
      scriptLevel++;
      const inner = decide(run.text, run.dir, deps, depth + 1, env);
      scriptLevel--;
      if (inner) return inner;
    }
    if (name === 'eval') {
      const inner = decide(args.join(' '), dir, deps, depth + 1, env);
      if (inner) return inner;
      continue;
    }
    if (SHELLS.has(name)) {
      const c = args.indexOf('-c');
      const flagC = c >= 0 ? c : args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
      const at = args[flagC + 1] === '--' ? flagC + 2 : flagC + 1;
      if (flagC >= 0 && args[at] != null) {
        const inner = decide(args[at], here, deps, depth + 1, env);
        if (inner) return inner;
      } else if (args.every((a) => a.startsWith('-'))) {
        // With no -c and no script file, the shell runs what it reads on stdin.
        for (const text of stdin.map(stdinText)) {
          const inner = text === undefined ? null : decide(text, here, deps, depth + 1, env);
          if (inner) return inner;
        }
      }
      continue;
    }
    if (name === 'cmd') {
      // `cmd /c text` runs the rest of the line; Git Bash writes the switch as //c.
      const c = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
      if (c >= 0 && c + 1 < args.length) {
        const inner = decide(fromCmd(args.slice(c + 1).join(' ')), here, deps, depth + 1, env);
        if (inner) return inner;
      }
      continue;
    }
    if (name === 'powershell' || name === 'pwsh') {
      const ps = psCommandText(name, args);
      if (ps?.refuse) return ps.refuse;
      if (ps) {
        const inner = decide(fromPowerShell(ps.text), here, deps, depth + 1, env);
        if (inner) return inner;
      }
      continue;
    }
    if ((['rm', 'mv', 'unlink', 'rmdir', 'find', 'trash', 'shred'].includes(name) && args.some((a) => /\.vercel\b/.test(a))) || (name === 'git' && args.includes('clean'))) unlinked = true;
    if ((/[$`]/.test(words[0]) && (/(^|[^\w-])(vercel|vc)(?![\w-])/i.test(command.replace(/['"\\]/g, '')) || assignsNameOf(words[0], command))) || substitutesGit(words[0]) || /\\(x[0-9a-f]|u[0-9a-f]|[0-7])/i.test(words[0])) return 'a command name built from a variable, a substitution or an escape code can\'t be checked when the line mentions vercel, or when it may be vercel, gh or git. Run the command by its plain name.';
    if (/^(.*\/)?[^/]*(vercel|vc)[^/]*$/i.test(words[0]) && /[{*?[]/.test(words[0]) && !isVercelBin(words[0])) return 'a command name built from a glob or brace expansion that includes vercel can\'t be checked. Run `vercel` by its plain name.';
    if (STRING_RUNNERS.has(name) || name === 'git') {
      // Programs that run a string they are given as a command line: `watch 'vercel --prod'`, `git rebase -x '...'`, `git -c alias.d='!...' d`.
      const lines = args.flatMap((a, j) => {
        const alias = a.match(/^(?:alias\.[^=]+=)?!([\s\S]*)$/);
        if (name === 'git') return alias ? [alias[1]] : ['foreach', '-x', '--exec', 'run'].includes(args[j - 1]) ? [a] : [];
        return /\s/.test(a) ? [a] : [];
      });
      for (const line of lines) {
        const nested = decide(line, here, deps, depth + 1, env);
        if (nested) return nested;
      }
    }
    if (name === 'find') {
      const e = args.findIndex((a) => a === '-exec' || a === '-execdir' || a === '-ok');
      if (e >= 0) {
        const end = args.findIndex((a, j) => j > e && (a === ';' || a === '+'));
        const inner = decide(args.slice(e + 1, end < 0 ? undefined : end).map((w) => `'${w.replace(/'/g, `'\\''`)}'`).join(' '), here, deps, depth + 1, env);
        if (inner) return inner;
      }
    }
    let vercelArgs = null;
    if (isVercelBin(name)) vercelArgs = args;
    let vdir = here;
    if (!vercelArgs && VERCEL_RUNNERS.has(name)) {
      const call = args.findIndex((a) => a === '-c' || a === '--call');
      if (call >= 0 && args[call + 1] != null) {
        const inner = decide(args[call + 1], here, deps, depth + 1, env);
        if (inner) return inner;
      }
      const at = args.findIndex((a) => !a.startsWith('-') && isVercelBin(a));
      if (at >= 0 && !RUNNER_NOT_RUN.has(runnerVerb(args))) {
        vercelArgs = args.slice(at + 1);
        // A runner option such as `pnpm -C app` or `--filter web` changes the folder.
        if (args.slice(0, at).some((a) => RUNNER_CHDIR.test(a) || a === 'workspace')) vdir = null;
      }
    }
    if (vercelArgs) {
      // A `.vercel` removed earlier on the same line is gone by the time vercel runs.
      if (['-r', '--recursive'].some((f) => args.includes(f)) && VERCEL_RUNNERS.has(name)) vdir = null;
      const sp = parseVercel(vercelArgs);
      const spFirst = sp.positionals[0];
      const spSub = VERCEL_ALIAS[spFirst] ?? spFirst;
      const spend = env.HARNESS_OWNER_SPEND === '1' ? null : vercelSpend(sp, spSub, sp.positionals[1], sp.positionals[2]);
      if (spend && /budgets/.test(spend)) return `\`vercel ${spend}\` changes a budget, which is the owner's Spend Management cap. Removing or raising it is not a worker's step: the owner or the hub does it. ${SPEND_RULE}`;
      if (spend) return `\`vercel ${spend}\` upgrades a plan, adds billing or creates a paid resource. ${SPEND_RULE}`;
      const reason = checkVercel(vercelArgs, env, vdir, unlinked ? { ...deps, linked: () => false } : deps);
      if (reason) return reason;
      // `vercel env run -- <command>` runs the command: check it too.
      const parsed = parseVercel(vercelArgs);
      const dashes = vercelArgs.indexOf('--');
      if (dashes >= 0 && parsed.positionals[0] === 'env' && parsed.positionals[1] === 'run') {
        const inner = decide(vercelArgs.slice(dashes + 1).map((w) => `'${w.replace(/'/g, `'\\''`)}'`).join(' '), vdir, deps, depth + 1, env);
        if (inner) return inner;
      }
      continue;
    }
    if (name === 'gh') {
      if (unwrapped.xargs && takeRepoFlag(args).rest[0] === 'api') return '`xargs gh api` adds arguments the wall can\'t see, so it may merge or write a public branch. Run `gh api` with its arguments written out.';
      const reason = checkGh(args, env, here, deps, command);
      if (reason) return reason;
    }
    if (name !== 'git') continue;
    const alias = expandAlias(args, here ?? cwd, deps);
    if (alias.refuse) return alias.refuse;
    if (alias.shell !== undefined) {
      const nested = decide(alias.shell, here, deps, depth + 1, env);
      if (nested) return nested;
      continue;
    }
    const gitArgs = alias.args;
    const { sub, rest, dir: gitDir } = parseGit(gitArgs, here);
    if (sub === 'send-pack') return '`git send-pack` pushes without the checks `git push` gets. Use `git push origin <your-branch>`.';
    if ((sub === 'config' && rest.filter((a) => !a.startsWith('-')).length > 1 && !rest.some((a) => /^(--get|--list|-l$|get$|list$)/.test(a))) || (sub === 'remote' && ['add', 'set-url', 'rename'].includes(rest[0]))) {
      const why = `\`git ${sub}\` changes the git config`;
      lineBlind ??= why;
      lineConfig ??= why;
    }
    if (unwrapped.xargs && sub === 'push') return '`xargs git push` adds arguments the wall can\'t see, so it may push to another remote or a public branch. Write the push out: `git push origin <your-branch>`.';
    lineLate ??= checkDiscard(sub, unwrapped.xargs ? [...rest, XARGS_INPUT] : rest, gitDir, deps);
    const reason = checkGit(gitArgs, dir ?? cwd, deps) ?? checkPublicPush(gitArgs, env, here, deps, heads) ?? checkLimitedPush(gitArgs, env, here, deps) ?? (sub === 'config' ? noteAliasConfig(rest) : null);
    if (reason) return reason;
    trackSwitch(gitArgs, here, deps, heads);
  }
  return depth === 0 ? lineLate : null;
}

/** Reads the hook input, prints a deny decision when a wall applies. Never throws. */
export function main(stdin, deps = realDeps, write = (s) => process.stdout.write(s)) {
  try {
    const input = JSON.parse(stdin);
    const tool = input?.tool_name;
    if (tool !== 'Bash' && tool !== 'PowerShell') return;
    const command = input?.tool_input?.command;
    if (typeof command !== 'string') return;
    const reason = decide(tool === 'PowerShell' ? fromPowerShell(command) : command, input.cwd || process.cwd(), deps, 0, {}, command);
    if (!reason) return;
    write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Harness wall (walls.mjs): ${reason}` } }));
  } catch {
    // fail open: a bug in this hook must never block a shell command
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let stdin = '';
  try {
    stdin = readFileSync(0, 'utf8');
  } catch {}
  main(stdin);
  process.exitCode = 0;
}
