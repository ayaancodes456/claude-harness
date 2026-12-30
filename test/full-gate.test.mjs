// A gate step with "full": true runs only in `qa-gate.mjs full`, and a PR goes ready only after a full pass on its head.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const records = mkdtempSync(join(tmpdir(), 'fullpass-records-'));
process.env.HARNESS_FULL_PASS_DIR = records;
process.env.HARNESS_QUEUE_DIR = mkdtempSync(join(tmpdir(), 'fullpass-queue-'));
after(() => {
  rmSync(records, { recursive: true, force: true });
  rmSync(process.env.HARNESS_QUEUE_DIR, { recursive: true, force: true });
});

const GATE = fileURLToPath(new URL('../gate/qa-gate.mjs', import.meta.url));
const QUEUE = fileURLToPath(new URL('../gate/queue.mjs', import.meta.url));
const UNTIL = fileURLToPath(new URL('../gate/until-ready.mjs', import.meta.url));
const { decide, fromPowerShell, realDeps } = await import('../walls.mjs');
const { runPrCheck } = await import('../cos-tools.mjs');

const slashed = (p) => p.replaceAll('\\', '/');
const FULL_COMMAND = /node "[^"]*\/gate\/qa-gate\.mjs" full/;

const MEDIUM = 'echo "medium confirmed api/keys.js:7 Route returns emails"';
const NAMED = /## Medium security findings" in the PR body:\n- api\/keys\.js:7 Route returns emails/;

/** A registry project whose own checkout, outside the one under test, keeps a gate with a full step. */
function gated(tmp, repos) {
  const checkout = join(tmp, 'gated');
  mkdirSync(join(checkout, '.claude'), { recursive: true });
  writeFileSync(join(checkout, '.claude', 'gate.json'), JSON.stringify({ steps: [{ name: 'slow', run: 'true', full: true }] }));
  return { id: 'gated', name: 'Gated', repos, checkouts: [checkout] };
}

/** A committed checkout of org/app with a fast step and a full step. Each step that runs leaves a mark outside it. */
function project(t) {
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'fullgate-')));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const repo = join(tmp, 'repo');
  const marks = join(tmp, 'marks');
  mkdirSync(join(repo, '.claude'), { recursive: true });
  mkdirSync(join(repo, 'sub'));
  mkdirSync(marks);
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const mark = (name) => `${slashed(marks)}/${name}`;
  const steps = [
    { name: 'fast', run: `echo ran > "${mark('fast')}"` },
    { name: 'slow', run: `echo ran > "${mark('slow')}"; test ! -e "${mark('fail')}"`, full: true },
  ];
  writeFileSync(join(repo, '.claude', 'gate.json'), JSON.stringify({ steps }));
  git('init', '-q', '-b', 'task');
  git('remote', 'add', 'origin', 'https://github.com/org/app.git');
  git('add', '.');
  git('commit', '-qm', 'base');
  const head = () => git('rev-parse', 'HEAD');
  const full = () => spawnSync(process.execPath, [GATE, 'full'], { cwd: repo, encoding: 'utf8' });
  const passed = () => existsSync(join(records, head()));
  const deps = {
    originUrl: () => 'https://github.com/org/app.git', mainCheckout: () => null, defaultBranch: () => 'main', branch: () => 'task', branchExists: () => false, config: () => null, configAll: () => [],
    registry: () => [], prHead: () => head(), hasFullPass: realDeps.hasFullPass,
  };
  const why = (command, over = {}, cwd = repo) => decide(command, cwd, { ...deps, ...over });
  const setSteps = (next) => {
    writeFileSync(join(repo, '.claude', 'gate.json'), JSON.stringify({ steps: next }));
    git('commit', '-qam', 'steps');
  };
  return { tmp, repo, marks, git, head, full, passed, why, setSteps };
}

test('until-ready lists the fast checks, and an early stop runs them, skips the full step and asks for a draft', (t) => {
  const { tmp, repo, marks, setSteps } = project(t);
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 'early' };
  const ready = (...args) => {
    const r = spawnSync(process.execPath, [UNTIL, ...args], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const on = ready('on', 'the goal');
  assert.match(on, /^ {2}echo ran > ".*\/fast"$/m);
  assert.doesNotMatch(on, /^ {2}.*\/slow/m);
  assert.match(on, /^Not run at each stop: slow\./m);
  assert.match(on, FULL_COMMAND);
  setSteps([{ name: 'fast', run: `echo ran > "${slashed(marks)}/fast"; ${MEDIUM}` }, { name: 'slow', run: `echo ran > "${slashed(marks)}/slow"`, full: true }]);
  const call = (skill) => JSON.stringify({ timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: skill, name: 'Skill', input: { skill: `pstack:${skill}` } }] } });
  const transcript = join(tmp, 'early.jsonl');
  writeFileSync(transcript, `${call('deslop')}\n${call('no-comments')}\n`);
  ready('ran', 'deslop', 'nothing');
  ready('ran', 'no-comments', 'nothing');
  const stop = spawnSync(process.execPath, [GATE], { input: JSON.stringify({ session_id: 'early', cwd: repo, transcript_path: transcript }), encoding: 'utf8' });
  const { reason } = JSON.parse(stop.stdout);
  assert.match(reason, /^Gate passed \(fast, pstack evidence\)/);
  assert.match(reason, NAMED);
  assert.match(reason, /Not run in this early try: slow\.[\s\S]*ask the owner before any draft PR/);
  assert.match(reason, FULL_COMMAND);
  assert.ok(existsSync(join(marks, 'fast')), 'the fast step ran');
  assert.ok(!existsSync(join(marks, 'slow')), 'the full step did not run');
});

test('gh pr ready waits for a full run on the PR head, and a new commit needs a new run', (t) => {
  const { tmp, marks, git, head, full, why } = project(t);
  const gh = join(tmp, 'gh');
  writeFileSync(gh, `#!/bin/sh\n[ "$2" = repos/org/app/pulls/7 ] && cat "${slashed(tmp)}/pr-head"\n`);
  chmodSync(gh, 0o755);
  const saved = process.env.GH_BIN;
  process.env.GH_BIN = gh;
  t.after(() => (saved === undefined ? delete process.env.GH_BIN : (process.env.GH_BIN = saved)));
  const push = () => writeFileSync(join(tmp, 'pr-head'), `${head()}\n`);
  const ready = () => why('gh pr ready 7 -R org/app', { prHead: realDeps.prHead });

  push();
  assert.match(ready(), /no full gate pass for its head commit/);
  assert.match(ready(), FULL_COMMAND);
  assert.match(why('HARNESS_OWNER_PR=1 gh pr ready 7 -R org/app'), /no full gate pass/, 'the owner flag is no override');

  const first = full();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, new RegExp(`passed on commit ${head()}\\npass: fast\\npass: slow`));
  assert.ok(existsSync(join(marks, 'fast')) && existsSync(join(marks, 'slow')), 'both steps ran');
  assert.equal(ready(), null);

  git('commit', '-q', '--allow-empty', '-m', 'more');
  push();
  assert.match(ready(), /no full gate pass/);
  assert.equal(full().status, 0);
  assert.equal(ready(), null);

  writeFileSync(join(tmp, 'pr-head'), '');
  assert.match(ready(), /could not read/);
});

test('a dirty tree or a failing step records no pass, and a failed rerun removes the pass', (t) => {
  const { repo, marks, git, full, passed } = project(t);
  writeFileSync(join(repo, 'new.txt'), 'not committed\n');
  const dirty = full();
  assert.equal(dirty.status, 1, dirty.stdout);
  assert.match(dirty.stderr, /commit or move these files first[\s\S]*new\.txt/);
  assert.ok(!passed() && !existsSync(join(marks, 'fast')), 'nothing ran and nothing was recorded');

  git('add', '.');
  git('commit', '-qm', 'new');
  writeFileSync(join(marks, 'fail'), '');
  const failed = full();
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stderr, /"slow" failed/);
  assert.ok(!passed());

  rmSync(join(marks, 'fail'));
  assert.equal(full().status, 0);
  assert.ok(passed());
  writeFileSync(join(marks, 'fail'), '');
  assert.equal(full().status, 1);
  assert.ok(!passed(), 'the failed rerun removed the pass');
});

test('a confirmed medium finding is named when the full run passes', (t) => {
  const { full, passed, setSteps } = project(t);
  setSteps([{ name: 'slow', run: MEDIUM, full: true }]);
  const run = full();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, NAMED);
  assert.ok(passed());
});

test('a step that writes a file or commits during the full run records no pass', (t) => {
  const { git, full, passed, setSteps } = project(t);
  const refused = () => {
    const r = full();
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /changed during the run/);
    assert.ok(!passed());
  };
  setSteps([{ name: 'writes', run: 'echo x > made.txt', full: true }]);
  refused();
  git('add', '.');
  git('commit', '-qm', 'made');
  setSteps([{ name: 'commits', run: 'git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m moved', full: true }]);
  refused();
});

test('a tree that changes during the queue wait runs nothing and records no pass', async (t) => {
  const { tmp, repo, marks, head } = project(t);
  // One slot of its own, also when this file runs under `queue.mjs run`.
  const env = { ...process.env, HARNESS_QUEUE_SLOTS: '1', HARNESS_QUEUE_DIR: join(tmp, 'queue') };
  delete env.HARNESS_QUEUE_HELD;
  const release = slashed(join(tmp, 'release'));
  const hold = `console.log('held'); setInterval(() => require('fs').existsSync('${release}') && process.exit(0), 50)`;
  const holder = spawn(process.execPath, [QUEUE, 'run', '--', process.execPath, '-e', hold], { env });
  t.after(() => holder.kill());
  await once(holder.stdout, 'data');
  const waiter = spawn(process.execPath, [GATE, 'full'], { cwd: repo, env });
  t.after(() => waiter.kill());
  let stderr = '';
  waiter.stderr.on('data', (chunk) => { stderr += chunk; });
  while (!stderr.includes('queue:')) await once(waiter.stderr, 'data');
  writeFileSync(join(repo, 'new.txt'), 'x');
  writeFileSync(release, '');
  const [status] = await once(waiter, 'close');
  assert.equal(status, 1, stderr);
  assert.match(stderr, /changed during the queue wait/);
  assert.ok(!existsSync(join(marks, 'fast')), 'no step ran');
  assert.ok(!existsSync(join(records, head())));
});

test('a PR opens as a draft', (t) => {
  const { repo, why } = project(t);
  for (const flags of ['--title t --body x', '--fill', '-Bdev --fill', '--draft=false', '-d -d=false', '--draft -d=false', '--help --help=false --fill', '--draft --fill $X', '--draft --fill --draft{=false,}', '--title -d', '--body --draft', '--web'])
    assert.match(why(`gh pr create -R org/app ${flags}`) ?? 'allowed', /needs --draft/, flags);
  assert.match(why('gh pr new -R org/app --fill'), /needs --draft/);
  assert.match(why('gh pr create -R org/app --fill', {}, join(repo, 'sub')), /needs --draft/, 'from a folder inside the checkout');
  for (const flags of ['--draft --fill', '--draft=true --fill', '-d --fill', '-fd', '--help', '--draft -B "$BASE" --head="$HEAD"'])
    assert.equal(why(`gh pr create -R org/app ${flags}`), null, flags);
});

test('gh pr ready is typed alone on its line, so no push can move the head after the check', (t) => {
  const { repo, full, why } = project(t);
  assert.equal(full().status, 0);
  const here = slashed(repo);
  for (const command of [
    'git push origin task && gh pr ready 7 -R org/app',
    'git push origin task; gh pr ready 7 -R org/app',
    'git push origin task\ngh pr ready 7 -R org/app',
    `cd ${here} && git push origin task && gh pr ready 7 -R org/app`,
    'gh pr ready 7 -R org/app & git push origin task',
    'gh pr ready 7 -R org/app "$(git push origin task)"',
    'sh -c "git push origin task; gh pr ready 7 -R org/app"',
  ]) assert.match(why(command) ?? 'allowed', /must be alone on its line/, command);
  assert.match(why('gh pr ready 7 -R org/app --undo --undo=false', { hasFullPass: () => false }), /no full gate pass/);
  assert.match(why('gh pr ready 7 -R org/app --undo $X', { hasFullPass: () => false }) ?? 'allowed', /must be alone on its line/);
  assert.match(why('gh pr ready --help --help=false 7 -R org/app', { hasFullPass: () => false }) ?? 'allowed', /no full gate pass/);
  assert.match(why('gh pr ready -R org/app'), /name the PR by number/);
  assert.match(why('gh pr ready my-branch -R org/app'), /name the PR by number/);
  assert.match(why('cd "$X" && gh pr ready 7'), /cannot tell the folder or the repo/);
  for (const command of [
    'gh pr ready 7 -R org/app',
    `cd ${here} && gh pr ready 7 -R org/app`,
    `cd "${here}"; HARNESS_OWNER_PR=1 gh pr ready 7 -R org/app 2>&1`,
    'gh pr ready https://github.com/org/app/pull/7 -R org/app',
    'gh pr ready 7 -R org/app --undo',
  ]) assert.equal(why(command), null, command);
  assert.equal(decide(fromPowerShell('gh pr ready 7 -R org/app'), repo, { originUrl: () => 'https://github.com/org/app.git', registry: () => [], prHead: () => 'f'.repeat(40), hasFullPass: () => true }, 0, {}, 'gh pr ready 7 -R org/app'), null, 'PowerShell');
});

test('the registry gates a listed repo, and a file the wall cannot read refuses', (t) => {
  const { tmp, repo, why } = project(t);
  rmSync(join(repo, '.claude', 'gate.json'));
  const listed = (repos) => ({ registry: () => [gated(tmp, repos)] });
  assert.match(why('gh pr create -R org/app --fill', listed(['Org/App'])), /needs --draft/);
  assert.equal(why('gh pr create -R org/app --fill', listed(['org/other'])), null);
  assert.equal(why('gh pr ready 7 -R org/app', listed(['org/other'])), null);
  const broken = { registry: () => { throw new Error('projects.json: bad JSON'); } };
  assert.match(why('gh pr create -R org/app --fill', broken), /cannot be read \(projects\.json: bad JSON\)/);
  writeFileSync(join(repo, '.claude', 'gate.json'), '{ not json');
  assert.match(why('gh pr ready 7 -R org/app'), /cannot be read/);
});

test('gh api graphql cannot mark a PR ready', (t) => {
  const { why } = project(t);
  assert.match(why("gh api graphql -f query='mutation { markPullRequestReadyForReview(input: {pullRequestId: 1}) { clientMutationId } }'"), /use gh pr ready/);
  assert.equal(why("gh api graphql -f query='{ viewer { login } }'"), null);
});

test('one full gate in the registry refuses the ready mutation from every folder', (t) => {
  const { tmp, why } = project(t);
  const ready = "gh api graphql -f query='mutation { markPullRequestReadyForReview(input: {pullRequestId: 1}) { clientMutationId } }'";
  const other = { registry: () => [gated(tmp, ['org/held'])], originUrl: () => 'https://github.com/org/plain.git' };
  assert.match(why(ready, other, tmp) ?? 'allowed', /use gh pr ready/);
  assert.match(why(`a=mark; gh api graphql -f query="mutation { \${a}PullRequestReadyForReview(input: {pullRequestId: 1}) { clientMutationId } }"`, other, tmp) ?? 'allowed', /use gh pr ready/);
  assert.equal(why(ready, { ...other, registry: () => [{ id: 'no-gate', repos: ['org/plain'], checkouts: [] }] }, tmp), null);
});

test('the full run records no pass for a gate with no full step, or one that replaces the held gate', (t) => {
  const { tmp, repo, git, head, full } = project(t);
  const commit = (gate) => {
    writeFileSync(join(repo, '.claude', 'gate.json'), JSON.stringify(gate));
    git('commit', '-qam', 'gate');
  };
  commit({ steps: [{ name: 'fast', run: 'true' }] });
  const none = full();
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no step with "full": true/);

  // A copy of the harness whose registry holds a full gate for this checkout.
  const harness = join(tmp, 'harness');
  const root = fileURLToPath(new URL('..', import.meta.url));
  cpSync(join(root, 'gate'), join(harness, 'gate'), { recursive: true });
  for (const file of ['run.mjs', 'ready.mjs', 'extras.mjs']) copyFileSync(join(root, file), join(harness, file));
  mkdirSync(join(harness, 'gates'));
  writeFileSync(join(harness, 'projects.json'), JSON.stringify({ projects: [{ id: 'app', checkouts: [repo] }] }));
  writeFileSync(join(harness, 'gates', 'app.json'), JSON.stringify({ steps: [{ name: 'held', run: 'true', full: true }] }));
  commit({ steps: [{ name: 'weak', run: 'true', full: true }] });
  const weak = spawnSync(process.execPath, [join(harness, 'gate', 'qa-gate.mjs'), 'full'], { cwd: repo, encoding: 'utf8' });
  assert.equal(weak.status, 1);
  assert.match(weak.stderr, /replaces the held gate/);
  assert.ok(!existsSync(join(records, head())));
});

test('pr-check fails a gated PR until the full run passes on its head', (t) => {
  const { tmp, head, full } = project(t);
  const registry = join(tmp, 'projects.json');
  const check = (project) => {
    writeFileSync(registry, JSON.stringify({ projects: [project] }));
    let text = '';
    runPrCheck(['org/app#7', '--registry', registry], { fetchPr: () => ({ headRefOid: head(), body: '', files: [] }), out: (s) => { text += s; }, err: (s) => { text += s; } });
    return text;
  };
  const project7 = gated(tmp, ['org/app']);
  assert.match(check(project7), /^full-gate: FAIL - .*qa-gate\.mjs" full$/m);
  assert.equal(full().status, 0);
  assert.equal(JSON.parse(readFileSync(join(records, head()), 'utf8')).steps.join(), 'fast,slow');
  assert.match(check(project7), /^full-gate: pass - /m);
  assert.doesNotMatch(check({ ...project7, checkouts: [] }), /full-gate/);
});

test('a gate held in the harness or in an extras folder counts', async (t) => {
  const { tmp } = project(t);
  const harness = join(tmp, 'harness');
  const extras = join(tmp, 'extras');
  const step = (run) => JSON.stringify({ steps: [{ name: 'slow', run, full: true }] });
  mkdirSync(join(harness, 'gate'), { recursive: true });
  for (const file of ['gate/full-pass.mjs', 'gate/gate-config.mjs', 'extras.mjs', 'ready.mjs']) {
    copyFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), join(harness, file));
  }
  mkdirSync(join(harness, 'gates'));
  mkdirSync(join(extras, 'gates'), { recursive: true });
  writeFileSync(join(harness, 'projects.json'), JSON.stringify({ extras: ['../extras'] }));
  writeFileSync(join(harness, 'gates', 'held.json'), step('true'));
  writeFileSync(join(extras, 'gates', 'private.json'), step('node "{here}/private.mjs"'));
  const { needsFullPass, anyFullGate } = await import(pathToFileURL(join(harness, 'gate', 'full-pass.mjs')));
  const projects = [{ id: 'held', repos: ['Org/Held'], checkouts: [] }, { id: 'private', repos: ['org/private'], checkouts: [] }];
  assert.equal(needsFullPass(projects, 'org/held'), true);
  assert.equal(needsFullPass(projects, 'org/private'), true);
  assert.equal(needsFullPass(projects, 'org/other'), false);
  assert.equal(anyFullGate([projects[1]]), true);
  assert.equal(anyFullGate([{ id: 'none', repos: [], checkouts: [] }]), false);
});
