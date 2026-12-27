// No test reaches the real Docker: a fake docker.cmd is first on PATH, and PowerShell functions
// shadow every command that stops, starts or shuts down something.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(fileURLToPath(new URL('..', import.meta.url)), 'tools', 'docker-unstick.ps1');
const quote = (s) => `'${s.replaceAll("'", "''")}'`;

const FAKES = `
$ErrorActionPreference = 'Stop'
function Log($line) { Add-Content -LiteralPath $env:FAKE_LOG -Value $line }
function Get-Process { [CmdletBinding()] param([string[]]$Name)
  foreach ($n in $Name) { New-Object PSObject -Property @{ Name = $n } } }
function Stop-Process { [CmdletBinding()] param([Parameter(ValueFromPipeline)]$InputObject, [switch]$Force)
  process { Log "stop $($InputObject.Name)" } }
function wsl.exe { Log "wsl $args" }
function Start-Process { [CmdletBinding()] param($FilePath)
  Log "start $(Split-Path -Leaf $FilePath)"
  if ($env:FAKE_ENGINE_STARTS) { Set-Content -LiteralPath $env:FAKE_UP -Value up } }
function Start-Sleep { [CmdletBinding()] param($Seconds) }
foreach ($c in 'Get-Process', 'Stop-Process', 'wsl.exe', 'Start-Process', 'Start-Sleep') {
  if ((Get-Command $c).CommandType -ne 'Function') { throw "$c is not fake" } }
if ((Get-Command docker -CommandType Application | Select-Object -First 1).Source -ne $env:FAKE_DOCKER) { throw 'docker is not fake' }
`;

describe('docker-unstick', { skip: process.platform !== 'win32' && 'Windows PowerShell only' }, () => {
  let tmp;
  before(() => { tmp = mkdtempSync(join(tmpdir(), 'unstick-')); });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  function machine(name, { up = false, engineStarts = true, folders = ['Docker/run', 'docker-secrets-engine'] } = {}) {
    const dir = join(tmp, name);
    const root = join(dir, 'appdata');
    const bin = join(dir, 'bin');
    const desktop = join(dir, 'programs', 'Docker', 'Docker');
    for (const d of [root, bin, desktop, join(root, 'Docker', 'wsl'), ...folders.map((f) => join(root, f))]) mkdirSync(d, { recursive: true });
    for (const f of folders) writeFileSync(join(root, f, 'engine.sock'), '');
    writeFileSync(join(desktop, 'Docker Desktop.exe'), '');
    const flag = join(dir, 'up');
    if (up) writeFileSync(flag, 'up');
    const docker = join(bin, 'docker.cmd');
    writeFileSync(docker, `@if not exist "${flag}" exit /b 1\r\n@echo 29.7.2\r\n`);
    const log = join(dir, 'log');
    writeFileSync(log, '');
    const env = { ...process.env, FAKE_LOG: log, FAKE_UP: flag, FAKE_DOCKER: docker, FAKE_ENGINE_STARTS: engineStarts ? '1' : '' };
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    env[key] = `${bin}${delimiter}${env[key]}`;
    return {
      root,
      calls: () => readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean),
      entries: () => [...readdirSync(root), ...readdirSync(join(root, 'Docker')).map((n) => `Docker/${n}`)].sort(),
      run(args = '', setup = '') {
        const command = `${FAKES}\n$env:ProgramFiles = ${quote(join(dir, 'programs'))}\n${setup}& ${quote(SCRIPT)} -LocalAppData ${quote(root)} ${args}\nexit $LASTEXITCODE`;
        const encoded = Buffer.from(command, 'utf16le').toString('base64');
        return spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { env, encoding: 'utf8' });
      },
    };
  }

  const untouched = ['Docker', 'Docker/run', 'Docker/wsl', 'docker-secrets-engine'];

  test('the dry run shows the plan and changes nothing', () => {
    const m = machine('dry');
    const r = m.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Rename .*Docker\\run to .*run\.stale-\d{14}/);
    assert.match(r.stdout, /Rename .*docker-secrets-engine to .*docker-secrets-engine\.stale-\d{14}/);
    assert.match(r.stdout, /Nothing changed\. Run again with -Apply/);
    assert.deepEqual(m.calls(), []);
    assert.deepEqual(m.entries(), untouched);
  });

  test('-Apply does nothing when Docker answers', () => {
    const m = machine('up', { up: true });
    const r = m.run('-Apply');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Docker answers \(server 29\.7\.2\)\. Nothing to do\./);
    assert.deepEqual(m.calls(), []);
    assert.deepEqual(m.entries(), untouched);
  });

  test('-Apply stops, shuts WSL down, moves both folders, starts and prints the version', () => {
    const m = machine('apply');
    const r = m.run('-Apply');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(m.calls(), ['stop Docker Desktop', 'stop com.docker.backend', 'wsl --shutdown', 'start Docker Desktop.exe']);
    assert.match(r.stdout, /Result: Docker answers \(server 29\.7\.2\)\./);
    const after = m.entries();
    assert.equal(after.length, 4, after.join());
    const [run, secrets] = [after.find((n) => n.startsWith('Docker/run.stale-')), after.find((n) => n.startsWith('docker-secrets-engine.stale-'))];
    assert.ok(existsSync(join(m.root, run, 'engine.sock')) && existsSync(join(m.root, secrets, 'engine.sock')));
  });

  test('-Apply skips a folder that is absent', () => {
    const m = machine('one', { folders: ['docker-secrets-engine'] });
    const r = m.run('-Apply');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /Docker\\run/);
    assert.ok(m.entries().some((n) => n.startsWith('docker-secrets-engine.stale-')));
  });

  test('-Apply fails clearly when the engine never answers', () => {
    const m = machine('dead', { engineStarts: false });
    const r = m.run('-Apply -TimeoutSec 2');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /Result: failed\. Docker does not answer after 2 seconds\./);
  });

  test('-Apply does not start Docker Desktop when a folder cannot move', () => {
    const m = machine('held');
    const holder = `$f = [IO.File]::Open(${quote(join(m.root, 'docker-secrets-engine', 'engine.sock'))}, 'Open', 'Read', 'None')\n`;
    const r = m.run('-Apply', holder);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /Could not rename .*docker-secrets-engine[\s\S]*Docker Desktop was not started/);
    assert.ok(!m.calls().some((c) => c.startsWith('start')));
  });
});
