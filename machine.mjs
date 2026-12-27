// Health of this computer for `cos.mjs status`: Docker.
import { readdirSync } from 'node:fs';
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
