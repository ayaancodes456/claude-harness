import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { execFileSync, resolveCommand, spawn, spawnSync, which } from '../run.mjs';

const WIN = process.platform === 'win32';
let tmp;
let echoJs;

const exe = (file, body) => {
  writeFileSync(file, body);
  chmodSync(file, 0o755);
};
const pathEnv = (...dirs) => ({ ...process.env, PATH: [...dirs, dirname(process.execPath), process.env.PATH].join(delimiter) });
const argsOf = (r) => {
  assert.equal(r.error, undefined, r.error?.message);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

before(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'run-test-')));
  echoJs = join(tmp, 'echo.cjs');
  writeFileSync(echoJs, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const HOSTILE = ['plain', 'two words', '', 'say "hi"', 'a"&calc&"b', '%PATH%', '%%', 'a&b', 'x|y', 'c^d', '<in>', '(p)', '!x!', 'trail\\', 'mid\\"q', 'semi;colon,comma', 'star*?'];

describe('shebang and script files', () => {
  test('a node shebang file with no extension runs', () => {
    const bin = join(tmp, 'shebang-node');
    mkdirSync(bin);
    exe(join(bin, 'tool'), `#!/usr/bin/env node\n${'process.stdout.write(JSON.stringify(process.argv.slice(2)));'}\n`);
    assert.deepEqual(argsOf(spawnSync('tool', ['a b', '"q"'], { env: pathEnv(bin), encoding: 'utf8' })), ['a b', '"q"']);
    assert.deepEqual(argsOf(spawnSync(join(bin, 'tool'), ['x'], { encoding: 'utf8' })), ['x']);
  });

  test('a sh shebang file runs through sh, given by full path', () => {
    const bin = join(tmp, 'shebang-sh');
    mkdirSync(bin);
    exe(join(bin, 'say'), '#!/bin/sh\nprintf "%s|" "$@"\n');
    const r = spawnSync(join(bin, 'say'), ['one', 'two words'], { encoding: 'utf8' });
    assert.equal(r.error, undefined, r.error?.message);
    assert.equal(r.stdout, 'one|two words|');
  });

  test('a .mjs file runs with this node', () => {
    const bin = join(tmp, 'mjs');
    mkdirSync(bin);
    exe(join(bin, 'fake.mjs'), '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
    assert.deepEqual(argsOf(spawnSync(join(bin, 'fake.mjs'), ['x'], { encoding: 'utf8' })), ['x']);
  });

  test('execFileSync and spawn take the same route', async () => {
    const bin = join(tmp, 'routes');
    mkdirSync(bin);
    exe(join(bin, 'tool'), '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
    assert.deepEqual(JSON.parse(execFileSync('tool', ['e'], { env: pathEnv(bin), encoding: 'utf8' })), ['e']);
    const out = await new Promise((done, fail) => {
      const child = spawn('tool', ['s'], { env: pathEnv(bin) });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.on('error', fail);
      child.on('close', () => done(text));
    });
    assert.deepEqual(JSON.parse(out), ['s']);
  });

  test('which finds a command on the PATH given, or answers null', () => {
    const bin = join(tmp, 'which');
    mkdirSync(bin);
    exe(join(bin, 'finder'), '#!/bin/sh\n');
    assert.equal(which('finder', { PATH: [join(tmp, 'empty'), bin].join(delimiter) }), join(bin, 'finder'));
    assert.equal(which('finder', { PATH: join(tmp, 'empty') }), null);
    assert.equal(which(join(bin, 'finder'), {}), join(bin, 'finder'));
  });

  test('a command that is not found fails with ENOENT', () => {
    // Only folders this user can read: a PATH folder it may not enter (as on a CI runner) gives EACCES, not ENOENT.
    const r = spawnSync(`no-such-command-${process.pid}`, [], { encoding: 'utf8', env: { ...process.env, PATH: dirname(process.execPath) } });
    assert.equal(r.error?.code, 'ENOENT');
    assert.throws(() => execFileSync(join(tmp, 'missing', 'tool'), []), { code: 'ENOENT' });
  });
});

describe('Windows resolution', { skip: !WIN && 'Windows only' }, () => {
  test('a .cmd file gets every hostile argument back unchanged', () => {
    const bin = join(tmp, 'cmd dir with spaces');
    mkdirSync(bin);
    writeFileSync(join(bin, 'shim.cmd'), `@"${process.execPath}" "${echoJs}" %*\r\n`);
    assert.deepEqual(argsOf(spawnSync('shim', HOSTILE, { env: pathEnv(bin), encoding: 'utf8' })), HOSTILE);
    assert.deepEqual(argsOf(spawnSync(join(bin, 'shim.cmd'), HOSTILE, { encoding: 'utf8' })), HOSTILE);
  });

  test('a hostile argument never runs a second command', () => {
    const bin = join(tmp, 'inject');
    mkdirSync(bin);
    const marker = join(tmp, 'injected');
    writeFileSync(join(bin, 'shim.cmd'), `@"${process.execPath}" "${echoJs}" %*\r\n`);
    const evil = [`a" & echo x > "${marker}" & "`, `" | echo x > "${marker}`, `^" & echo x > "${marker}`];
    assert.deepEqual(argsOf(spawnSync('shim', evil, { env: pathEnv(bin), encoding: 'utf8' })), evil);
    assert.throws(() => realpathSync(marker), { code: 'ENOENT' });
  });

  test('an argument with a line break is refused, since cmd.exe would drop what follows it', () => {
    const bin = join(tmp, 'linebreak');
    mkdirSync(bin);
    writeFileSync(join(bin, 'shim.cmd'), `@"${process.execPath}" "${echoJs}" %*\r\n`);
    for (const arg of ['a\nb', 'a\r\nb', 'a\rb']) {
      assert.throws(() => spawnSync('shim', [arg, 'tail'], { env: pathEnv(bin), encoding: 'utf8' }), /line break/);
    }
    assert.deepEqual(argsOf(spawnSync(process.execPath, [echoJs, 'a\nb', 'tail'], { encoding: 'utf8' })), ['a\nb', 'tail']);
  });

  test('PATHEXT extensions come before the bare name, dir by dir', () => {
    const first = join(tmp, 'order-1');
    const second = join(tmp, 'order-2');
    mkdirSync(first);
    mkdirSync(second);
    exe(join(first, 'gh'), '#!/bin/sh\n');
    writeFileSync(join(first, 'gh.cmd'), '@echo off\r\n');
    writeFileSync(join(second, 'gh.cmd'), '@echo off\r\n');
    assert.deepEqual(resolveCommand('gh', { PATH: [first, second].join(';') }), { file: join(first, 'gh.cmd'), prefix: [], viaCmd: true });
    assert.equal(resolveCommand('gh', { PATH: second }).file, join(second, 'gh.cmd'));
  });

  test('a quoted PATH entry is read', () => {
    const bin = join(tmp, 'quoted dir');
    mkdirSync(bin);
    writeFileSync(join(bin, 'tool.cmd'), '@echo off\r\n');
    assert.equal(which('tool', { PATH: `"${bin}"`, PATHEXT: '.CMD' })?.toLowerCase(), join(bin, 'tool.cmd').toLowerCase());
  });

  test("PATH comes from the child's env, under any key case", () => {
    const bin = join(tmp, 'env-path');
    mkdirSync(bin);
    writeFileSync(join(bin, 'only-here.cmd'), '@echo off\r\n');
    assert.equal(resolveCommand('only-here', { Path: bin })?.file, join(bin, 'only-here.cmd'));
    assert.equal(resolveCommand('only-here', { PATH: tmp }), null);
  });

  test('a shebang names its interpreter, found on PATH', () => {
    const bin = join(tmp, 'interp');
    mkdirSync(bin);
    exe(join(bin, 'tool'), '#!/bin/sh\necho hi\n');
    const r = resolveCommand(join(bin, 'tool'), process.env);
    assert.match(r.file, /sh\.exe$/i);
    assert.deepEqual(r.prefix, [join(bin, 'tool')]);
    assert.equal(resolveCommand(join(bin, 'tool'), { PATH: join(tmp, 'empty') }), null);
  });
});
