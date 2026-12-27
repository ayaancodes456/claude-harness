// Health of this computer for `cos.mjs status`: Docker, and installed copies of harness files that differ.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from './run.mjs';

const DOCKER_TIMEOUT_MS = 3_000;
const SOCKET_DIRS = ['Docker/run', 'docker-secrets-engine'];

const hasSocketFile = (root) =>
  SOCKET_DIRS.some((dir) => {
    try {
      return readdirSync(join(root, dir)).some((f) => f.endsWith('.sock'));
    } catch {
      return false;
    }
  });

/** One line about Docker, or null when no docker command exists. A running Docker owns .sock files, so they only matter when it does not answer. */
export function dockerHealth(env = process.env) {
  const r = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { env, encoding: 'utf8', timeout: DOCKER_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error?.code === 'ENOENT') return null;
  if (r.status === 0 && r.stdout.trim()) return { up: true, line: `Docker: up (server ${r.stdout.trim()})` };
  const state = r.error?.code === 'ETIMEDOUT' ? 'not answering' : 'not running';
  const stale = env.LOCALAPPDATA && hasSocketFile(env.LOCALAPPDATA);
  return { up: false, line: `Docker: ${state}${stale ? '. Old .sock files exist: run `powershell -File tools/docker-unstick.ps1` (it shows its plan; `-Apply` does it)' : ''}` };
}

const textOf = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

/** The files install.sh copies when it cannot link them, as [harness path, installed path]. */
function copiedFiles(harness) {
  let agents = [];
  try {
    agents = readdirSync(join(harness, 'agents')).filter((f) => f.endsWith('.md'));
  } catch {}
  return [...agents.map((f) => [`agents/${f}`, `agents/${f}`]), ['global/CLAUDE.md', 'CLAUDE.md'], ['global/pstack-models.md', 'pstack-models.md']];
}

/** A file that is not installed is not drift. */
export function copyDrift(claudeDir, harness) {
  return copiedFiles(harness).flatMap(([source, installed]) => {
    const from = join(harness, source);
    const to = join(claudeDir, installed);
    if (!existsSync(from) || !existsSync(to) || textOf(from) === textOf(to)) return [];
    return [{ source, installed: to, message: `${to} differs from the harness file ${source}; copy the wanted text to ${source}, then run install.sh.` }];
  });
}
