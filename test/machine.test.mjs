import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = realpathSync(join(fileURLToPath(import.meta.url), '..', '..'));
const COS = join(ROOT, 'cos.mjs');

let tmp, registry, claudeDir;
before(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'mach-')));
  claudeDir = join(tmp, 'claude');
  mkdirSync(join(claudeDir, 'agents'), { recursive: true });
  registry = join(tmp, 'projects.json');
  mkdirSync(join(tmp, 'proj'));
  writeFileSync(registry, JSON.stringify({ projects: [{ id: 'p', name: 'P', what: 'x', checkouts: [join(tmp, 'proj')] }] }));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

function fakeDocker(name, body) {
  const bin = join(tmp, name);
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), `#!/usr/bin/env node\n${body}\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  return bin;
}

function status(args, { bin, localAppData = join(tmp, 'no-appdata') } = {}) {
  const env = { ...process.env, COS_UPTIME_SEC: '0', COS_CLAUDE_DIR: claudeDir, LOCALAPPDATA: localAppData };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  if (bin) env[key] = `${bin}${delimiter}${env[key]}`;
  const r = spawnSync(process.execPath, [COS, 'status', '--no-gh', ...args, '--registry', registry], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

function staleAppData() {
  const root = join(tmp, 'appdata');
  mkdirSync(join(root, 'Docker', 'run'), { recursive: true });
  writeFileSync(join(root, 'Docker', 'run', 'x.sock'), '');
  return root;
}

describe('status: Docker line', () => {
  test('up shows the server version and no hint, even with socket files', () => {
    const out = status([], { bin: fakeDocker('up', "console.log('29.7.2')"), localAppData: staleAppData() });
    assert.match(out, /^Docker: up \(server 29\.7\.2\)$/m);
    assert.ok(!out.includes('docker-unstick'));
  });

  test('not running with old socket files puts the hint under Needs you', () => {
    const bin = fakeDocker('down', 'process.exit(1)');
    const out = status([], { bin, localAppData: join(tmp, 'appdata') });
    assert.match(out, /# Needs you[\s\S]*- Docker: not running\. Old \.sock files exist: run `powershell -File tools\/docker-unstick\.ps1`[\s\S]*## P/);
    assert.ok(!status([], { bin }).includes('docker-unstick'));
  });

  test('a docker that hangs is "not answering" and status still returns', () => {
    const bin = fakeDocker('hang', 'setTimeout(() => {}, 60000)');
    const started = Date.now();
    assert.equal(JSON.parse(status(['--json'], { bin })).docker.line, 'Docker: not answering');
    assert.ok(Date.now() - started < 30_000);
  });
});

describe('status: installed copies', () => {
  test('names a copy that differs and ignores line endings and missing files', () => {
    const source = spawnSync('git', ['show', 'HEAD:agents/reader.md'], { cwd: ROOT, encoding: 'utf8' }).stdout;
    writeFileSync(join(claudeDir, 'agents', 'reader.md'), source.replace(/\n/g, '\r\n'));
    assert.deepEqual(JSON.parse(status(['--json'])).copyDrift, []);
    writeFileSync(join(claudeDir, 'CLAUDE.md'), 'old rules\n');
    const out = status([]);
    assert.match(out, /CLAUDE\.md differs from the harness file global\/CLAUDE\.md/);
    assert.ok(!out.includes('agents/reader.md'));
  });
});
