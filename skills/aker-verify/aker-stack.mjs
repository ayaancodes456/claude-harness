#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from '../../run.mjs';
import { portsFor } from './ports.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOGINS = 'C:/Users/ayaan/Desktop/aker-work/local-stack/LOGINS.md';

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const out = (cmd, args) => { const r = run(cmd, args); return r.status === 0 ? r.stdout : ''; };

function agentLogin() {
  const section = readFileSync(LOGINS, 'utf8').split('## Agent login')[1]?.split(/\n## /)[0] ?? '';
  const email = section.match(/^- email: (\S+)/m)?.[1];
  const password = section.match(/^- password: (\S+)/m)?.[1];
  if (!email || !password) throw new Error(`${LOGINS} has no "- email:" and "- password:" lines under "## Agent login"`);
  if (!email.endsWith('@example.com')) throw new Error(`refusing: the agent login must use an @example.com address, not ${email}`);
  return { email, password };
}

const isLocalDb = (host) => Boolean(host) && inspect(host)?.state === 'running';

function inspect(name) {
  const info = JSON.parse(out('docker', ['inspect', '--type', 'container', name]) || '[]')[0];
  if (!info) return null;
  const env = Object.fromEntries((info.Config.Env ?? []).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
  const port = info.HostConfig.PortBindings?.['8000/tcp']?.[0]?.HostPort;
  const mount = info.Mounts.find((m) => m.Destination === '/app')?.Source;
  const cmd = [...(info.Config.Entrypoint ?? []), ...(info.Config.Cmd ?? [])].join(' ');
  return { name, env, port, mount, cmd, state: info.State.Status };
}

async function health(url, ms) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return r.ok ? 'ok' : `HTTP ${r.status}`;
  } catch (e) {
    return `down (${e.cause?.code ?? e.name})`;
  }
}

function devServers() {
  const ps = `Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -ge 3000 -and $_.LocalPort -le 3999 } | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; [pscustomobject]@{ port = $_.LocalPort; cmd = $p.CommandLine } } | ConvertTo-Json -Compress`;
  const raw = out('powershell.exe', ['-NoProfile', '-Command', ps]).trim();
  const rows = raw ? [].concat(JSON.parse(raw)) : [];
  const seen = new Set();
  return rows
    .filter((r) => r.cmd?.includes('next') && !seen.has(r.port) && seen.add(r.port))
    .map((r) => ({ port: r.port, folder: r.cmd.match(/([A-Za-z]:\\[^"]*?)\\frontend\\node_modules/)?.[1] ?? '?' }))
    .sort((a, b) => a.port - b.port);
}

async function doctor() {
  let problems = 0;
  try {
    agentLogin();
    console.log(`LOGINS.md: agent login found (${LOGINS})`);
  } catch (e) {
    problems++;
    console.log(`LOGINS.md: ${e.message}`);
  }

  console.log('\nBackends (containers running uvicorn app.main:app):');
  const names = out('docker', ['ps', '--format', '{{.Names}}']).split('\n').filter(Boolean);
  if (!names.length) { problems++; console.log('  docker answers with no containers: is Docker Desktop up?'); }
  for (const b of names.map(inspect).filter((b) => b?.cmd.includes('uvicorn app.main:app'))) {
    const db = isLocalDb(b.env.MYSQL_SERVER) ? `local ${b.env.MYSQL_SERVER}/${b.env.MYSQL_DATABASE}` : `SHARED DB ${b.env.MYSQL_SERVER || '?'} (not a running container: no account changes)`;
    const until = b.env.LOCAL_PASSWORD_LOGIN_EXPIRES_AT || 'no end date set';
    const login = b.env.LOCAL_PASSWORD_LOGIN_ENABLED === 'true' ? `password login on (ends ${until})` : 'password login OFF';
    const h = b.port ? await health(`http://127.0.0.1:${b.port}/api/health`, 5000) : 'no host port';
    console.log(`  ${b.name}  :${b.port ?? '-'}  ${db}  ${login}  health ${h}\n    code: ${b.mount ?? '?'}`);
  }

  console.log('\nFrontends (next dev on ports 3000-3999):');
  const fronts = devServers();
  if (!fronts.length) console.log('  none');
  for (const f of fronts) console.log(`  :${f.port}  ${f.folder}  /api/health ${await health(`http://127.0.0.1:${f.port}/api/health`, 60000)}`);

  const compose = out('docker', ['ps', '-a', '--filter', 'name=aker-ai-platform-backend-1', '--filter', 'name=aker-ai-platform-frontend-1', '--format', '{{.Names}}: {{.Status}}']).trim();
  console.log(`\nCompose dev stack (shared remote DB): ${compose ? compose.replace(/\n/g, '; ') : 'not created'}`);
  process.exitCode = problems ? 1 : 0;
}

function ensureLogin(container) {
  if (!container) throw new Error('usage: node aker-stack.mjs ensure-login <backend container>');
  const b = inspect(container);
  if (!b || b.state !== 'running') throw new Error(`${container} is not a running container`);
  if (!b.cmd.includes('uvicorn app.main:app')) throw new Error(`${container} is not a backend container (no uvicorn app.main:app)`);
  if (!isLocalDb(b.env.MYSQL_SERVER)) throw new Error(`refusing: ${container} uses database host ${b.env.MYSQL_SERVER || '(none)'}, which is not a running container, so treat it as shared; never change accounts there`);
  if (b.env.LOCAL_PASSWORD_LOGIN_ENABLED !== 'true') throw new Error(`${container} has LOCAL_PASSWORD_LOGIN_ENABLED off, so a password login cannot work there`);
  const { email, password } = agentLogin();
  const r = run('docker', ['exec', '-i', '-e', 'AKER_LOGIN_EMAIL', '-e', 'AKER_LOGIN_PASSWORD', container, 'python', '-'], {
    input: readFileSync(join(HERE, 'ensure-login.py'), 'utf8'),
    env: { ...process.env, AKER_LOGIN_EMAIL: email, AKER_LOGIN_PASSWORD: password },
  });
  process.stdout.write(r.stdout);
  if (r.status !== 0) throw new Error(`ensure-login.py failed in ${container}:\n${r.stderr.trim().split('\n').slice(-5).join('\n')}`);
}

function worktreeRoot() {
  const root = out('git', ['rev-parse', '--show-toplevel']).trim();
  if (!root) throw new Error('run this from inside an Aker worktree');
  return root;
}

async function ports() {
  const { frontend, backend } = await portsFor(worktreeRoot());
  console.log(`frontend ${frontend}\nbackend ${backend}`);
}

async function frontend(backendPort) {
  const root = worktreeRoot();
  const own = await portsFor(root);
  const url = `http://127.0.0.1:${backendPort ?? own.backend}`;
  console.log(`http://verify.localhost:${own.frontend} -> backend ${url} (${root})`);
  const server = spawn('corepack', ['pnpm', 'exec', 'next', 'dev', '-p', String(own.frontend)], {
    cwd: join(root, 'frontend'),
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', BACKEND_INTERNAL_URL: url },
    stdio: 'inherit',
  });
  server.on('exit', (code) => { process.exitCode = code ?? 1; });
}

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === 'doctor') await doctor();
  else if (cmd === 'ensure-login') ensureLogin(arg);
  else if (cmd === 'ports') await ports();
  else if (cmd === 'frontend') await frontend(arg);
  else throw new Error('usage: node aker-stack.mjs doctor | ports | frontend [backend port] | ensure-login <backend container>');
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
