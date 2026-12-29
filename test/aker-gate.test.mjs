import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadGate } from '../gate/gate-config.mjs';
import { failedIds, newIds, report, rerunShards, shardsOf, splitFlaky } from '../gates/pytest-compare.mjs';
import { posixShell } from '../run.mjs';

const SCRIPT = fileURLToPath(new URL('../gates/aker-ai-platform-pytest.sh', import.meta.url));
const GATE = fileURLToPath(new URL('../gates/aker-ai-platform.mjs', import.meta.url));
const HARNESS = fileURLToPath(new URL('..', import.meta.url));

const withoutPath = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !['PATH', 'NOI_GOLDEN_DIR'].includes(k.toUpperCase())));

// A `python -m pytest` that fails each file in FAKE_FAIL, and each file in FAKE_FLAKY only on its first run.
const FAKE_PYTHON = `#!/bin/sh
status=0
[ -z "$FAKE_NUL" ] || printf 'captured \\000 byte\\n'
for a in "$@"; do
  case "$a" in *.py) ;; *) continue ;; esac
  echo "$a" >> "$FAKE_STATE/ran"
  case " $FAKE_FAIL " in *" $a "*) ;; *) continue ;; esac
  mark="$FAKE_STATE/$(echo "$a" | tr / _)"
  case " $FAKE_FLAKY " in *" $a "*) [ -e "$mark" ] && continue; : > "$mark" ;; esac
  echo "FAILED $a::test_it - AssertionError"
  status=1
done
[ -z "$FAKE_SUMMARY" ] || { echo "a value from a data file"; echo "$FAKE_SUMMARY"; }
exit $status
`;

const summary = (...lines) => [
  '....F..E',
  'ERROR    app.db:session.py:10 a captured log line, not a result',
  '=========================== short test summary info ============================',
  ...lines,
  'SKIPPED [1] tests/test_noi.py:3: NOI_GOLDEN_DIR is not set',
  '2 failed, 5 passed, 1 error in 3.21s',
].join('\n');

test('reads failed tests, setup errors and collection errors', () => {
  const log = summary(
    'FAILED tests/test_a.py::test_one - AssertionError: assert 1 == 2',
    'FAILED tests/test_a.py::TestB::test_two[a - b]] - ValueError: x',
    'ERROR tests/test_c.py::test_three\r',
    "ERROR tests/test_d.py - ImportError: cannot import name 'x'",
  );
  assert.deepEqual([...failedIds(log).keys()], [
    'tests/test_a.py::test_one',
    'tests/test_a.py::TestB::test_two[a - b]]',
    'tests/test_c.py::test_three',
    'tests/test_d.py',
  ]);
});

test('a time or a random id in a parameter does not make an id new', () => {
  const at = (when, uuid) => failedIds(summary(`FAILED tests/test_t.py::test_at[${when}-${uuid}] - AssertionError`));
  const base = at('2026-12-27 10:11:12.123456', '0f8fad5b-d9cb-469f-a165-70867728950e');
  const head = at('2026-12-28 23:59:01.000001', '7c9e6679-7425-40de-944b-e07fc1f90ae7');
  assert.deepEqual(newIds(base, head), []);
});

test('a second failing case of a test that differs only in a date is new', () => {
  const ids = (...days) => failedIds(summary(...days.map((d) => `FAILED tests/test_t.py::test_month_end[${d}] - AssertionError`)));
  const [base, head] = [ids('2023-12-31'), ids('2023-12-31', '2024-02-29')];
  assert.deepEqual(newIds(base, head), ['tests/test_t.py::test_month_end[<time>]']);
  assert.equal(report(base, head, newIds(base, head)), 'FAILED tests/test_t.py::test_month_end[<time>] (2 cases here, 1 in the base)\nFailures: base 1, head 2, new 1, fixed 0.');
  assert.deepEqual(newIds(head, ids('2024-01-31', '2024-03-31')), []);
});

test('an inherited failure is not new, and a different one is', () => {
  const base = failedIds(summary('FAILED tests/test_a.py::test_old - x', 'FAILED tests/test_a.py::test_gone - x'));
  const head = failedIds(summary('FAILED tests/test_a.py::test_old - y', 'FAILED tests/test_a.py::test_broke - z'));
  const added = newIds(base, head);
  assert.deepEqual(added, ['tests/test_a.py::test_broke']);
  assert.equal(report(base, head, added), 'FAILED tests/test_a.py::test_broke\nFailures: base 2, head 2, new 1, fixed 1.');
});

test('a rerun of a shard runs its files in the same order, and logs of two files with one name stay apart', (t) => {
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'aker-shards-'))).replaceAll('\\', '/');
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const files = [...Array.from({ length: 12 }, (_, i) => `tests/test_${String(i).padStart(2, '0')}.py`), 'tests/a/test_same.py', 'tests/b/test_same.py'];
  for (const f of files) {
    mkdirSync(join(tmp, 'repo', 'backend', f, '..'), { recursive: true });
    writeFileSync(join(tmp, 'repo', 'backend', f), '');
  }
  writeFileSync(join(tmp, 'repo', 'backend', 'tests', 'test_gold.py'), 'GOLDEN = os.environ.get("NOI_GOLDEN_DIR")\n');
  mkdirSync(join(tmp, 'bin'));
  mkdirSync(join(tmp, 'state'));
  writeFileSync(join(tmp, 'bin', 'python'), FAKE_PYTHON, { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  env.PATH = `${join(tmp, 'bin')}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`;
  Object.assign(env, { REPO: `${tmp}/repo`, FAKE_STATE: `${tmp}/state`, FAKE_FAIL: 'tests/test_03.py tests/test_07.py tests/a/test_same.py tests/b/test_same.py', FAKE_FLAKY: 'tests/test_07.py' });
  const run = (name, ...shards) => {
    writeFileSync(join(tmp, 'state', 'ran'), '');
    const r = spawnSync('sh', [SCRIPT, ...shards], { env: { ...env, WORK: `${tmp}/${name}`, LOGS: `${tmp}/${name}-logs` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return { out: r.stdout, ran: readFileSync(join(tmp, 'state', 'ran'), 'utf8').trim().split('\n') };
  };
  const first = run('first');
  const head = failedIds(first.out);
  assert.deepEqual([...head.keys()].sort(), ['tests/a/test_same.py::test_it', 'tests/b/test_same.py::test_it', 'tests/test_03.py::test_it', 'tests/test_07.py::test_it']);
  const shards = shardsOf(first.out);
  assert.equal(shards.size, files.length);
  const base = new Map([['tests/a/test_same.py::test_it', 1], ['tests/b/test_same.py::test_it', 1]]);
  const added = newIds(base, head);
  const again = rerunShards(added, shards);
  assert.equal(again.length, 2);
  const second = run('second', ...again);
  const order = (ran, n) => ran.filter((f) => shards.get(f) === n);
  for (const n of again) {
    assert.ok(order(first.ran, n).length > 1);
    assert.deepEqual(order(second.ran, n), order(first.ran, n));
  }
  assert.equal(second.ran.length, again.flatMap((n) => order(first.ran, n)).length);
  assert.deepEqual(splitFlaky(added, base, shards, failedIds(second.out)), { added: ['tests/test_03.py::test_it'], flaky: ['tests/test_07.py::test_it'] });
  assert.ok(!first.ran.includes('tests/test_gold.py'), 'a shard ran a golden file');
  Object.assign(env, { FAKE_FAIL: 'tests/test_gold.py', FAKE_SUMMARY: '1 failed, 4 passed, 2 skipped in 0.1s' });
  const gold = run('gold', 'golden');
  assert.deepEqual(gold.ran, ['tests/test_gold.py']);
  assert.equal(gold.out, 'FAILED tests/test_gold.py::test_it - AssertionError\ngolden 4 passed\ngolden 2 skipped\n');
  // A NUL byte in the captured output makes grep call the log binary and hide the FAILED line.
  Object.assign(env, { FAKE_NUL: '1', FAKE_SUMMARY: '4 passed, 1 xfailed, 1 xpassed in 0.1s' });
  assert.equal(run('nul', 'golden').out, 'FAILED tests/test_gold.py::test_it - AssertionError\ngolden 4 passed\ngolden 1 xfailed\ngolden 1 xpassed\n');
  env.FAKE_FAIL = 'tests/test_03.py';
  assert.deepEqual([...failedIds(run('nul-shards').out).keys()], ['tests/test_03.py::test_it']);
});

test('a new failure in a file of no known shard stays new', () => {
  const shards = new Map([['tests/test_a.py', 3]]);
  const added = ['tests/test_a.py::test_x', 'tests/test_b.py::test_y'];
  assert.deepEqual(rerunShards(added, shards), [3]);
  assert.deepEqual(splitFlaky(added, new Map(), shards, new Map()), { added: ['tests/test_b.py::test_y'], flaky: ['tests/test_a.py::test_x'] });
});

test('a flake prints its id and does not count as new', () => {
  const lines = report(new Map(), new Map([['tests/a.py::t', 1]]), [], ['tests/a.py::t']).split('\n');
  assert.deepEqual(lines, ['Flaky, passed on the rerun: tests/a.py::t', 'Failures: base 0, head 1, new 0, fixed 0.']);
});

// An Aker repo whose base is its own HEAD, and a docker that builds nothing. Each `docker run` logs its arguments and
// prints the pytest lines that FAKE_PYTEST holds for the base tree, the head tree, or a rerun of shards (none by default).
function akerRepo(t, prefix) {
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const repo = join(tmp, 'repo');
  mkdirSync(join(repo, 'backend'), { recursive: true });
  mkdirSync(join(repo, 'docker'));
  writeFileSync(join(repo, 'backend', 'requirements-dev.in'), 'pytest==8.3.4\n');
  writeFileSync(join(repo, 'docker', 'python-services.Dockerfile'), 'FROM python:3.12 AS backend_runtime\n');
  const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo }).status, 0);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const runs = join(tmp, 'runs.jsonl');
  const golden = join(tmp, 'golden');
  mkdirSync(golden);
  writeFileSync(join(golden, 'book.xlsx'), 'fake');
  mkdirSync(join(tmp, 'bin'));
  writeFileSync(join(tmp, 'bin', 'docker'), `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'run') {
  require('node:fs').appendFileSync(${JSON.stringify(runs)}, JSON.stringify(args) + '\\n');
  const fake = JSON.parse(process.env.FAKE_PYTEST || '{}');
  const base = args.some((a) => a.includes('aker-base-'));
  const lines = args.at(-1) === 'golden' ? (base ? fake.goldenBase : fake.golden) || ['golden 3 passed']
    : base ? fake.base : args.indexOf('pytest') < args.length - 1 ? fake.rerun : fake.head;
  console.log((lines || []).join('\\n'));
} else console.log('sha256:image');
`, { mode: 0o755 });
  const gate = (env = {}) => {
    rmSync(runs, { force: true });
    const r = spawnSync(process.execPath, [GATE, 'pytest'], { cwd: repo, env: { ...withoutPath(), PATH: `${join(tmp, 'bin')}${delimiter}${process.env.PATH}`, HARNESS_GATE_CACHE: join(tmp, 'cache'), NOI_GOLDEN_DIR: golden, ...env }, encoding: 'utf8' });
    return { status: r.status, out: r.stdout, err: r.stderr, runs: existsSync(runs) ? readFileSync(runs, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] };
  };
  return { tmp, golden, gate };
}
// The shard numbers after the container script's "pytest" argument: none for a run of every shard.
const shardArgs = (args) => args.slice(args.indexOf('pytest') + 1);

const isGolden = (args) => args.at(-1) === 'golden';
const mountsGolden = (args) => args.some((a) => a.includes('target=/golden') || a.startsWith('NOI_GOLDEN_DIR='));

test('only the golden run gets the NOI_GOLDEN_DIR folder, read-only and with no network', (t) => {
  const { golden, gate } = akerRepo(t, 'aker-golden-');
  const r = gate();
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /^Golden tests: 3 passed, 0 skipped, 0 xfailed, 0 xpassed, 0 failing ids, 0 with errors\.$/m);
  assert.deepEqual(r.runs.map(isGolden), [true, false, true, false], 'the base and the head, each golden first');
  for (const args of r.runs) {
    assert.equal(mountsGolden(args), isGolden(args), args.join(' '));
    assert.equal(args[args.indexOf('--network') + 1], 'none');
    if (isGolden(args)) assert.ok(args.includes(`type=bind,source=${golden},target=/golden,readonly`), args.join(' '));
  }
});

test('the gate fails when NOI_GOLDEN_DIR is not set, not a folder, or holds no file', (t) => {
  const { tmp, gate } = akerRepo(t, 'aker-nogold-');
  mkdirSync(join(tmp, 'empty', 'inner'), { recursive: true });
  writeFileSync(join(tmp, 'file'), '');
  // A `reg` with no value, so the value of this machine is not read.
  writeFileSync(join(tmp, 'bin', 'reg'), '#!/usr/bin/env node\nprocess.exit(1);\n', { mode: 0o755 });
  const cases = [['', 'is not set'], [join(tmp, 'missing'), 'is not a folder'], [join(tmp, 'file'), 'is not a folder'], [join(tmp, 'empty'), 'is a folder with no files']];
  for (const [dir, problem] of cases) {
    const r = gate({ NOI_GOLDEN_DIR: dir });
    assert.equal(r.status, 1, r.out + r.err);
    assert.match(r.err, new RegExp(`NOI_GOLDEN_DIR .*${problem}\\. Run: setx NOI_GOLDEN_DIR "%USERPROFILE%`));
    assert.deepEqual(r.runs, []);
  }
});

test('the gate reads NOI_GOLDEN_DIR from the Windows user variables when the process lacks it', { skip: process.platform !== 'win32' }, (t) => {
  const { tmp, golden, gate } = akerRepo(t, 'aker-reg-');
  const reply = '\r\nHKEY_CURRENT_USER\\Environment\r\n    NOI_GOLDEN_DIR    REG_EXPAND_SZ    %AKER_TEST_ROOT%\\golden\r\n\r\n';
  writeFileSync(join(tmp, 'bin', 'reg'), `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(reply)});\n`);
  const r = gate({ NOI_GOLDEN_DIR: '', AKER_TEST_ROOT: tmp });
  assert.equal(r.status, 0, r.out + r.err);
  assert.ok(r.runs[0].includes(`type=bind,source=${golden},target=/golden,readonly`), r.runs[0].join(' '));
});

test('a golden test that skips, errors, xfails or xpasses fails the gate, also when the base has it, and so does a golden run that passes none', (t) => {
  const { tmp, gate } = akerRepo(t, 'aker-goldskip-');
  let runs = 0;
  // A new cache for each run, so that the base runs these lines too.
  const run = (lines) => gate({ FAKE_PYTEST: JSON.stringify({ golden: lines, goldenBase: lines }), HARNESS_GATE_CACHE: join(tmp, `cache-${runs++}`) });
  const fails = (lines) => {
    const r = run(lines);
    assert.equal(r.status, 1, r.out + r.err);
    assert.match(r.err, /a golden test must not skip, xfail, xpass or error/);
    assert.ok(r.runs.at(-1).at(-1) === 'golden', 'the other tests ran after the failed golden run');
  };
  fails(['golden 4 passed', 'golden 1 skipped']);
  fails(['golden 5 skipped']);
  fails(['FAILED tests/test_g.py::test_a - FileNotFoundError']);
  fails([]);
  // A golden file that is not in the folder errors at setup, in the base too.
  fails(['ERROR tests/test_g.py::test_b - FileNotFoundError', 'golden 2 passed']);
  fails(['ERROR tests/test_g.py - ImportError', 'golden 2 passed']);
  fails(['golden 2 passed', 'golden 1 xfailed']);
  fails(['golden 2 passed', 'golden 1 xpassed']);
  const inherited = run(['FAILED tests/test_g.py::test_a - AssertionError', 'golden 2 passed']);
  assert.equal(inherited.status, 0, inherited.out + inherited.err);
});

test('a new golden failure fails the gate, and its message is not printed', (t) => {
  const { gate } = akerRepo(t, 'aker-goldnew-');
  const r = gate({ FAKE_PYTEST: JSON.stringify({ golden: ['FAILED tests/test_g.py::test_a - AssertionError: 1234.56', 'golden 2 passed'] }) });
  assert.equal(r.status, 1, r.out + r.err);
  assert.match(r.out, /^FAILED tests\/test_g\.py::test_a\nFailures: base 0, head 1, new 1, fixed 0\.$/m);
  assert.doesNotMatch(r.out + r.err, /1234\.56/);
});

test('pytest runs again only the shards of new failures: one that comes back fails the gate, one that passes is a flake', (t) => {
  const { gate } = akerRepo(t, 'aker-rerun-');
  const head = ['shard 1 tests/test_a.py', 'shard 2 tests/test_b.py', 'shard 3 tests/test_c.py', 'FAILED tests/test_a.py::test_flaky - x', 'FAILED tests/test_b.py::test_broke - x', 'FAILED tests/test_c.py::test_old - x'];
  const fake = (rerun) => ({ FAKE_PYTEST: JSON.stringify({ base: ['FAILED tests/test_c.py::test_old - x'], head, rerun }) });
  const broke = gate(fake(['FAILED tests/test_b.py::test_broke - x']));
  assert.equal(broke.status, 1, broke.out + broke.err);
  assert.deepEqual(broke.runs.filter((a) => !isGolden(a)).map(shardArgs), [[], [], ['1', '2']], 'the base, the head, then shards 1 and 2 again');
  assert.match(broke.out, /^FAILED tests\/test_b\.py::test_broke\nFlaky, passed on the rerun: tests\/test_a\.py::test_flaky\nFailures: base 1, head 3, new 1, fixed 0\.$/m);
  const flaky = gate(fake([]));
  assert.equal(flaky.status, 0, flaky.out + flaky.err);
  assert.match(flaky.out, /Failures: base 1, head 3, new 0, fixed 0\./);
});

test('pytest runs nothing again when no new failure has a shard, and the failure counts', (t) => {
  const { gate } = akerRepo(t, 'aker-noshard-');
  const r = gate({ FAKE_PYTEST: JSON.stringify({ head: ['shard 1 tests/test_a.py', 'ERROR tests/test_c.py - collection failed'] }) });
  assert.equal(r.status, 1, r.out + r.err);
  assert.equal(r.runs.filter((a) => !isGolden(a)).length, 2, 'the base and the head, and no rerun of every shard');
  assert.match(r.out, /^FAILED tests\/test_c\.py\nFailures: base 0, head 1, new 1, fixed 0\.$/m);
});

test('the leak scan step scans the shipped frontend build, and the security audit runs last', (t) => {
  const steps = JSON.parse(readFileSync(new URL('../gates/aker-ai-platform.json', import.meta.url), 'utf8')).steps;
  assert.deepEqual(steps.slice(-3).map((s) => s.name), ['frontend build', 'frontend leak scan', 'security audit']);
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'aker-leak-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const scan = (distDir) => {
    const { sh, env } = posixShell({ ...withoutPath(), PATH: process.env.PATH, ...(distDir && { NEXT_DIST_DIR: distDir }) });
    const run = steps.find((s) => s.name === 'frontend leak scan').run.replaceAll('{harness}', HARNESS.replaceAll('\\', '/'));
    return spawnSync(sh, ['-c', run], { cwd: tmp, env, encoding: 'utf8' });
  };
  const chunk = (dir, text) => {
    mkdirSync(join(tmp, 'frontend', dir, 'static', 'chunks'), { recursive: true });
    writeFileSync(join(tmp, 'frontend', dir, 'static', 'chunks', 'app.js'), text);
  };
  chunk('.next', 'console.log("clean")');
  assert.equal(scan().status, 0, scan().stdout);
  chunk('.next-gate', `const key = "${['sk', 'live', 'a1B2c3D4e5F6g7H8i9J0'].join('_')}";`);
  assert.equal(scan().status, 0);
  assert.equal(scan('.next-gate').status, 1);
});

test('the last step of the gate the loop loads runs the harness security audit', (t) => {
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'aker-audit-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const harness = join(tmp, 'harness');
  mkdirSync(join(harness, 'gates'), { recursive: true });
  mkdirSync(join(harness, 'gate'));
  writeFileSync(join(harness, 'gates', 'aker-ai-platform.json'), readFileSync(new URL('../gates/aker-ai-platform.json', import.meta.url)));
  const ran = join(tmp, 'ran');
  writeFileSync(join(harness, 'gate', 'security-audit.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(ran)}, process.argv[1]);\n`);
  const last = loadGate(tmp, { harness, id: 'aker-ai-platform' }).config.steps.at(-1);
  assert.equal(last.name, 'security audit');
  const { sh, env } = posixShell({ ...withoutPath(), PATH: process.env.PATH });
  const r = spawnSync(sh, ['-c', last.run], { cwd: tmp, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(ran, 'utf8'), join(harness, 'gate', 'security-audit.mjs'));
});

test('the report shows at most 30 new ids, and the counts last', () => {
  const added = Array.from({ length: 34 }, (_, i) => `tests/test_a.py::test_${i}`);
  const lines = report(new Map(), new Map(added.map((id) => [id, 1])), added).split('\n');
  assert.equal(lines.filter((l) => l.startsWith('FAILED ')).length, 30);
  assert.deepEqual(lines.slice(-2), ['... and 4 more', 'Failures: base 0, head 34, new 34, fixed 0.']);
});
