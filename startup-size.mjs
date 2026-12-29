// `cos.mjs startup`: what loads into every session before the owner types anything, in bytes and rough tokens
// (chars / 4), and which of it changes from session to session (which breaks prompt caching).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = dirname(fileURLToPath(import.meta.url));
export const approxTokens = (s) => Math.ceil(s.length / 4);

const VARYING = [
  ['date', /\b20\d\d-\d\d-\d\d\b/],
  ['timestamp', /\b\d{2}:\d{2}:\d{2}\b/],
  ['session id', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ['temp path', /\/(?:private\/)?(?:tmp|var\/folders)\/\S+/],
  ['per-prompt route note', /looks like .+ work \(/],
];
export const varying = (text) => VARYING.filter(([, re]) => re.test(text)).map(([name]) => name);

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

/** CLAUDE.md text with its `@path` imports inlined one level deep. */
export function withImports(path, home) {
  const text = read(path);
  return text.replace(/^@(\S+)\s*$/gm, (_, ref) => read(resolve(ref.startsWith('~') ? join(home, ref.slice(1)) : join(dirname(path), ref))));
}

/** Auto-memory belongs to the main checkout, so every worktree of a repo shares one folder. */
function memoryIndex(claudeDir, cwd) {
  const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8', timeout: 5000 });
  const root = git.status === 0 ? dirname(resolve(git.stdout.trim())) : cwd;
  // Claude Code writes the drive letter in either case.
  const key = (name) => (process.platform === 'win32' ? name.toLowerCase() : name);
  const wanted = key(root.replace(/[^A-Za-z0-9]/g, '-'));
  const projects = join(claudeDir, 'projects');
  try {
    const dir = readdirSync(projects).find((d) => key(d) === wanted && existsSync(join(projects, d, 'memory', 'MEMORY.md')));
    return dir ? read(join(projects, dir, 'memory', 'MEMORY.md')) : '';
  } catch {
    return '';
  }
}

/** Every CLAUDE.md that loads for `cwd`: its own folder and each parent. The user's global file is counted apart. */
function projectInstructions(claudeDir, home, cwd) {
  const globals = [resolve(claudeDir, 'CLAUDE.md'), resolve(home, '.claude', 'CLAUDE.md')];
  let out = '';
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    for (const file of ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md']) {
      const path = join(dir, file);
      if (!globals.includes(path)) out += withImports(path, home);
    }
    if (dirname(dir) === dir) return out;
  }
}

const json = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } };

/** Name and description of each skill, command and agent of the enabled plugins. */
function pluginListing(claudeDir, cwd) {
  const settings = [join(claudeDir, 'settings.json'), join(cwd, '.claude', 'settings.json'), join(cwd, '.claude', 'settings.local.json')];
  const enabled = Object.assign({}, ...settings.map((f) => json(f).enabledPlugins));
  const installed = json(join(claudeDir, 'plugins', 'installed_plugins.json')).plugins ?? {};
  const markdown = (dir) => { try { return readdirSync(dir, { recursive: true }).map((f) => join(dir, f)); } catch { return []; } };
  let out = '';
  for (const [id, on] of Object.entries(enabled)) {
    const at = installed[id]?.at(-1)?.installPath;
    if (!on || !at) continue;
    const files = [
      ...markdown(join(at, 'skills')).filter((f) => basename(f) === 'SKILL.md'),
      ...markdown(join(at, 'commands')).filter((f) => f.endsWith('.md')),
      ...markdown(join(at, 'agents')).filter((f) => f.endsWith('.md')),
    ];
    for (const file of files) {
      const head = frontmatter(read(file).replace(/\r\n/g, '\n'));
      if (!/^disable-model-invocation:\s*true/m.test(head)) out += head + '\n';
    }
  }
  return out;
}

/** The frontmatter block of a markdown file (what a skill or agent listing carries). */
export const frontmatter = (text) => text.match(/^---\n([\s\S]*?)\n---/)?.[0] ?? '';

export function measure({ claudeDir = join(homedir(), '.claude'), home = homedir(), cosPath = join(SELF, 'cos.mjs'), cwd = process.cwd() } = {}) {
  const items = [];
  const add = (name, text) => items.push({ name, bytes: Buffer.byteLength(text), tokens: approxTokens(text), varies: varying(text) });
  add('CLAUDE.md + imports', withImports(join(claudeDir, 'CLAUDE.md'), home));
  add('project CLAUDE.md', projectInstructions(claudeDir, home, cwd));
  add('MEMORY.md index', memoryIndex(claudeDir, cwd));
  const front = (sub, file) => {
    let out = '';
    try {
      for (const d of readdirSync(join(claudeDir, sub), { withFileTypes: true })) {
        out += frontmatter(read(sub === 'skills' ? join(claudeDir, sub, d.name, file) : join(claudeDir, sub, d.name))) + '\n';
      }
    } catch {}
    return out;
  };
  add('skill descriptions', front('skills', 'SKILL.md'));
  add('agent descriptions', front('agents'));
  add('plugin skills and agents', pluginListing(claudeDir, cwd));
  const r = spawnSync('node', [cosPath, 'hook'], { input: JSON.stringify({ cwd, prompt: 'status of everything', session_id: 'sample' }), encoding: 'utf8', timeout: 5000, env: { ...process.env, COS_SIZE_STATE_DIR: join(claudeDir, '.startup-sample') } });
  add('cos hook (sample prompt)', r.stdout ?? '');
  const total = items.reduce((a, i) => ({ bytes: a.bytes + i.bytes, tokens: a.tokens + i.tokens }), { bytes: 0, tokens: 0 });
  return { items, total };
}

export function main(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--claude-dir');
  const m = measure(i >= 0 ? { claudeDir: resolve(argv[i + 1]) } : {});
  if (argv.includes('--json')) { console.log(JSON.stringify(m)); return; }
  for (const it of m.items) console.log(`${it.name.padEnd(26)} ${String(it.bytes).padStart(6)} B  ~${String(it.tokens).padStart(5)} tok${it.varies.length ? `   VARIES: ${it.varies.join(', ')}` : ''}`);
  console.log(`${'Total'.padEnd(26)} ${String(m.total.bytes).padStart(6)} B  ~${String(m.total.tokens).padStart(5)} tok`);
}
