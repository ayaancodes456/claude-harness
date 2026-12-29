import { pathToFileURL as __pu } from "node:url";
const __u = (p) => (/^[a-zA-Z]:/.test(p) ? __pu(p).href : p);
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = realpathSync(join(fileURLToPath(import.meta.url), '..', '..'));
const HOOK = join(ROOT, 'walls.mjs');
const { splitCommands, decide: decideRaw, main, realDeps, fromPowerShell } = await import(__u(HOOK));
const { goLiveVerdict } = await import(__u(join(ROOT, 'ready.mjs')));
const { loadRegistry } = await import(__u(join(ROOT, 'cos.mjs')));
const { writeBlock } = await import(__u(join(ROOT, 'review-record.mjs')));
const { parseOps } = await import(__u(join(ROOT, 'ops.mjs')));

let tmp;
let repo;
let fakeGh;
let fakeVercel;
const MINE = 'acme/widgets';

// Bash reads a backslash as an escape, so a command must name a Windows folder the Git Bash
// way (/c/Users/...), as Claude Code's commands do. A raw C:\Users\... path is a POSIX-only habit.
const bash = (cmd) =>
  process.platform === 'win32' && tmp
    ? cmd.replace(new RegExp(`${tmp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\s'"\`;&|()<>]*`, 'gi'), (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/'))
    : cmd;
const decide = (cmd, ...rest) => decideRaw(bash(cmd), ...rest);

const sh = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

before(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'walls-')));
  repo = join(tmp, 'proj');
  mkdirSync(join(repo, 'sub'), { recursive: true });
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'remote', 'add', 'origin', `https://github.com/${MINE}.git`);
  sh(repo, 'remote', 'add', 'upstream', 'https://github.com/someone-else/widgets.git');
  mkdirSync(join(tmp, 'plain'));
  // A fake gh for pr-check: prints the PR JSON named by FAKE_PR.
  fakeGh = join(tmp, 'gh');
  writeFileSync(fakeGh, `#!/bin/sh\nexec cat "$FAKE_PR"\n`);
  chmodSync(fakeGh, 0o755);
  // A fake vercel. `project inspect`: only known-project exists. `api /v9/projects/<id>`: prj_1 is protected and live,
  // prj_open has no protection, prj_new has no production deploy yet, anything else fails.
  fakeVercel = join(tmp, 'vercel');
  writeFileSync(fakeVercel, [
    '#!/bin/sh',
    'if [ "$1" = api ]; then',
    '  case "$2" in',
    `    /v9/projects/prj_1?teamId=team_1) echo '{"name":"site","ssoProtection":{"deploymentType":"all_except_custom_domains"},"targets":{"production":{"id":"d1"}}}' ;;`,
    `    /v9/projects/prj_open?teamId=team_1) echo '{"name":"open-site","ssoProtection":null,"passwordProtection":null,"targets":{"production":{"id":"d2"}}}' ;;`,
    `    /v9/projects/prj_pw?teamId=team_1) echo '{"name":"pw-site","passwordProtection":{"deploymentType":"all"},"targets":{"production":{"id":"d3"}}}' ;;`,
    `    /v9/projects/prj_odd?teamId=team_1) echo '{"name":"odd-site","ssoProtection":{},"targets":{"production":{"id":"d4"}}}' ;;`,
    '    /v9/projects/prj_slow?teamId=team_1) sleep 30 ;;',
    `    /v9/projects/prj_lag*) sleep 11; echo '{"name":"lag","ssoProtection":{"deploymentType":"all"},"targets":{"production":{"id":"d5"}}}' ;;`,
    `    /v9/projects/prj_new?teamId=team_1) echo '{"name":"new-site","ssoProtection":{"deploymentType":"preview"},"targets":{}}' ;;`,
    '    *) echo "Error: Project not found. (404)" >&2; exit 1 ;;',
    '  esac',
    '  exit 0',
    'fi',
    '[ "$1 $2 $3" = "project inspect known-project" ]',
    '',
  ].join('\n'));
  chmodSync(fakeVercel, 0o755);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Runs the hook like Claude Code does. Returns the deny reason, or null when it lets the command through. */
function hook(command, { cwd = repo, pr, stdin, env: extra } = {}) {
  const env = { ...process.env, GH_BIN: fakeGh, VERCEL_BIN: fakeVercel, HOME: tmp, ...extra };
  if (pr) {
    const file = join(tmp, `pr-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(file, JSON.stringify(pr));
    env.FAKE_PR = file;
  }
  const input = stdin ?? JSON.stringify({ tool_name: 'Bash', tool_input: { command: bash(command) }, cwd });
  const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env });
  assert.equal(r.status, 0, `hook exits 0 (stderr: ${r.stderr})`);
  if (!r.stdout) return null;
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  return out.permissionDecisionReason;
}

const blocks = (cmd, opts, re) => {
  const reason = hook(cmd, opts);
  assert.ok(reason, `expected "${cmd}" to be blocked`);
  if (re) assert.match(reason, re);
};
const allows = (cmd, opts) => assert.equal(hook(cmd, opts), null, `expected "${cmd}" to run`);

describe('splitting commands', () => {
  test('chains, quotes and comments', () => {
    assert.deepEqual(splitCommands(`cd "a b" && git push 'up stream'; echo x # git push upstream\ngh pr list`), [
      ['cd', 'a b'],
      ['git', 'push', 'up stream'],
      ['echo', 'x'],
      ['gh', 'pr', 'list'],
    ]);
    assert.deepEqual(splitCommands('a || b | c & d'), [['a'], ['b'], ['c'], ['d']]);
  });
  test('subshells and substitutions come out wrapped, even inside double quotes', () => {
    assert.deepEqual(splitCommands('(cd x && ls); y'), [['('], ['cd', 'x'], ['ls'], [')'], ['y']]);
    assert.deepEqual(splitCommands('echo "a $(git push b) c"'), [['echo', 'a $(git push b) c'], ['('], ['git', 'push', 'b'], [')']]);
    assert.deepEqual(splitCommands('echo `gh pr list`'), [['echo', '`gh pr list`'], ['('], ['gh', 'pr', 'list'], [')']]);
  });
});

describe('git push', () => {
  test('origin is allowed, named or by default', () => {
    allows('git push origin main');
    allows('git push -u origin HEAD');
    allows('git push --force-with-lease origin feature');
    allows('git push');
    allows('git push --tags');
  });
  test('another remote is blocked', () => {
    blocks('git push upstream main', {}, /"upstream" remote/);
    blocks('git push -u upstream HEAD', {}, /upstream/);
    blocks('git push --repo=upstream', {}, /upstream/);
    blocks('git -C sub push upstream main', {}, /upstream/);
  });
  test('a URL is blocked unless it is origin', () => {
    blocks('git push https://github.com/someone-else/widgets.git main', {}, /URL/);
    blocks('git push ssh://github.com/someone-else/x.git', {}, /URL/);
    blocks('git push /tmp/other.git main', {}, /URL/);
    allows(`git push https://github.com/${MINE}.git main`);
  });
  test('a bare push whose branch pushes to upstream is blocked', () => {
    sh(repo, 'config', 'branch.main.pushRemote', 'upstream');
    try {
      blocks('git push', {}, /default push remote/);
      allows('git push origin main');
    } finally {
      sh(repo, 'config', '--unset', 'branch.main.pushRemote');
    }
  });
  test('chained commands are each checked', () => {
    blocks('git add . && git commit -m "x" && git push upstream main');
    blocks('echo hi; git push upstream');
    blocks(`cd ${repo} && git push upstream main`);
    blocks('bash -c "git push upstream main"');
    blocks('FOO=1 command git push upstream');
    allows('git commit -m "git push upstream" && git push origin main');
  });
  test('heredoc bodies are text, and what follows them is still checked', () => {
    blocks("cat > n.txt <<'EOF'\ndon't\nEOF\ngit push upstream main", {}, /upstream/);
    blocks(`git commit -m "$(cat <<'EOF'\nfix: don't (1\nEOF\n)" && git push upstream main`, {}, /upstream/);
    allows(`git commit -m "$(cat <<'EOF'\nAdd walls\n\ngh pr merge now waits\ngit push upstream\nEOF\n)" && git push origin HEAD`);
    allows(`gh pr create -R ${MINE} --title t --body "$(cat <<'EOF'\nWhy: gh pr view 3 without -R picked upstream.\nEOF\n)"`);
    allows("cat <<-EOF > x.md\n\tgit push upstream\n\tEOF\necho done");
  });
  test('wrappers and substitutions are seen through', () => {
    blocks('sudo --user root git push upstream');
    blocks('stdbuf -oL git push upstream');
    blocks("eval 'git push upstream main'");
    blocks('git -c remote.origin.url=https://github.com/someone-else/x push origin main', {}, /changes where the push goes/);
    blocks('timeout 30 git push upstream main');
    blocks('sudo -u me git push upstream');
    blocks('env -u X git push upstream');
    blocks('nice -n 5 xargs git push upstream');
    blocks('echo main | parallel git push origin', {}, /adds arguments/);
    blocks('echo "$(git push upstream main)"');
    blocks('echo `git push upstream`');
  });
  test('other git commands pass', () => {
    allows('git fetch upstream && git log upstream/main');
    allows('git status');
  });
});

describe('gh pr and gh repo', () => {
  test('-R with the origin repo is allowed', () => {
    allows(`gh pr create -R ${MINE} --title "a/b" --body x`);
    allows(`gh pr view 12 --repo ${MINE}`);
    allows(`gh pr list --repo=${MINE.toLowerCase()}`);
    allows(`gh repo view ${MINE}`);
    allows(`gh repo view https://github.com/${MINE}`);
  });
  test('missing -R is blocked', () => {
    blocks('gh pr create --title x --body y', {}, /names no repo/);
    blocks('gh pr view 12', {}, new RegExp(`-R ${MINE.toLowerCase()}`));
    blocks('gh repo view', {}, /names no repo/);
  });
  test('another repo is blocked', () => {
    blocks('gh pr create -R someone-else/widgets --title x', {}, /origin is acme\/widgets/);
    blocks('gh repo delete someone-else/widgets --yes');
    blocks(`gh pr view https://github.com/someone-else/widgets/pull/3 -R ${MINE}`, {}, /names a PR in/);
  });
  test('the repo is checked in the folder the command runs in', () => {
    blocks(`gh pr list -R ${MINE}`, { cwd: join(tmp, 'plain') }, /no GitHub origin/);
    allows(`cd ${repo} && gh pr list -R ${MINE}`, { cwd: join(tmp, 'plain') });
    blocks(`cd ${join(tmp, 'plain')} && gh pr list -R ${MINE}`);
  });
  test('a cd inside a subshell ends with it', () => {
    allows(`(cd ${join(tmp, 'plain')} && ls); gh pr list -R ${MINE}`);
    blocks(`(cd ${repo} && ls); gh pr list -R ${MINE}`, { cwd: join(tmp, 'plain') }, /no GitHub origin/);
  });
  test('-R before the subcommand counts the same', () => {
    blocks('gh -R someone-else/x pr list', {}, /targets someone-else\/x/);
    blocks('gh pr -R someone-else/x view 3', {}, /targets someone-else\/x/);
    allows(`gh pr -R ${MINE} view 3`);
    allows(`gh -R ${MINE} pr list`);
  });
  test('a gh repo option value that looks like a repo is not the target', () => {
    allows(`gh repo edit --description "a tool for foo/bar" ${MINE}`);
    blocks('gh repo edit --description "foo/bar" someone-else/x', {}, /targets/);
    blocks(`gh repo edit someone-else/x --description ${MINE}`, {}, /targets someone-else\/x/);
    blocks(`gh repo sync someone-else/x --source ${MINE}`, {}, /targets someone-else\/x/);
  });
  test('false blocks the second review found', () => {
    allows(`gh pr create -R ${MINE} --title t --body "-Really"`);
    allows(`cd $HOME/proj && gh pr list -R ${MINE}`, { cwd: join(tmp, 'plain') });
    blocks(`gh pr merge 7 -R someone-else/x --body --help`, {}, /targets/);
    allows('gh pr merge --help');
    allows(`gh pr view $(git branch --show-current) -R ${MINE} --json url`);
    allows(`cd "$(git rev-parse --show-toplevel)" && gh pr view 1 -R ${MINE}`, { cwd: join(tmp, 'plain') });
    allows(`cd $REPO && gh pr list -R ${MINE}`, { cwd: join(tmp, 'plain') });
    blocks('cd $REPO && git push upstream main', {}, /upstream/);
    blocks('echo $((1 << 2))\ngit push upstream main', {}, /upstream/);
  });
  test('commands that are not about this repo pass', () => {
    allows('gh repo create acme/new-thing --private');
    allows('gh repo clone someone-else/tool');
    allows('gh repo list');
    allows('gh pr --help');
    allows('gh issue list');
    allows('gh auth status');
  });
});

describe('gh pr merge', () => {
  const run = (conclusion, status = 'COMPLETED') => ({ __typename: 'CheckRun', name: 'test', status, conclusion });
  const body = (questions = 'none', review = 'Independent review: pstack thermo-nuclear review subagent, Sonnet') =>
    ['Risk: no', '', '## Asked vs delivered', '> "fix the widget"', 'Delivered:', '- the widget', 'Not asked, suggested: none', `Open questions for the owner: ${questions}`, 'Scope review: pass (scope-review subagent, Sonnet)', '', review, '', '## Security audit', 'no findings', '', '## pstack checklist', '- [x] poteto-mode loaded', '- [x] Design: one small module', '- [x] deslop: removed two stray logs', '- [x] no-comments: deleted one comment', `- [x] ${review}`].join('\n');
  const green = { state: 'OPEN', body: body(), files: [{ path: 'lib/format.mjs' }], statusCheckRollup: [run('SUCCESS'), run('SKIPPED')] };

  test('every check completed with a success: allowed', () => {
    allows(`gh pr merge 7 -R ${MINE} --squash`, { pr: green });
    allows(`gh pr merge https://github.com/${MINE}/pull/7 -R ${MINE}`, { pr: green });
  });
  test('a check still running is blocked', () => {
    blocks(`gh pr merge 7 -R ${MINE} --squash`, { pr: { ...green, statusCheckRollup: [run('SUCCESS'), run(null, 'IN_PROGRESS')] } }, /not completed: test/);
  });
  test('a failed check is blocked', () => {
    blocks(`gh pr merge 7 -R ${MINE}`, { pr: { ...green, statusCheckRollup: [run('FAILURE')] } }, /failing: test/);
  });
  test('all skipped, or no checks at all, is blocked', () => {
    blocks(`gh pr merge 7 -R ${MINE}`, { pr: { ...green, statusCheckRollup: [run('SKIPPED')] } }, /no check actually succeeded/);
    blocks(`gh pr merge 7 -R ${MINE}`, { pr: { ...green, statusCheckRollup: [] } }, /none reported/);
  });
  test('green checks but no named reviewer is blocked', () => {
    blocks(`gh pr merge 7 -R ${MINE}`, { pr: { ...green, body: body('none', 'Review: none ran') } }, /reviewer: FAIL/);
  });
  test('a large diff reviewed by Sonnet only is blocked, naming the Opus fix (a past 328-line page had a Sonnet reviewer only)', () => {
    const large = { ...green, additions: 327, deletions: 1, files: [{ path: 'app/status/page.tsx' }] };
    blocks(`gh pr merge 7 -R ${MINE}`, { pr: large }, /review-model: FAIL - large or risky \(328 changed lines\).*Opus/);
    allows(`gh pr merge 7 -R ${MINE}`, { pr: { ...large, body: body('none', 'Independent review: pstack thermo-nuclear review subagent, Opus') } });
  });
  describe('a risky diff', () => {
    const head = 'c'.repeat(40);
    const riskyBody = body().replace('Risk: no', 'Risk: yes (row 2)');
    const risky = { ...green, headRefOid: head, additions: 27, deletions: 1, files: [{ path: 'lib/auth-actions.ts' }], body: riskyBody };
    const record = (reviewer, verdict = 'pass') => writeBlock({ version: 1, commit: head, base: 'main', reviewer, covers: ['correctness', 'scope', 'security'], verdict, scope: 'pass', findings: [] });
    const by = (login, text) => ({ author: { login }, body: text });
    const both = (login = 'acme') => [by(login, record('opus-thermos')), by(login, record('opus-interrogate'))];
    const merge = `gh pr merge 7 -R ${MINE} --squash`;
    const onMain = { ...risky, baseRefName: 'main' };

    test('is blocked until an Opus thermos and an Opus interrogate record pass the head commit (a past auth change had a Sonnet reviewer only)', () => {
      blocks(merge, { pr: onMain }, /senior-review: FAIL - risky \(row 2 access: lib\/auth-actions\.ts.*no Opus thermos or interrogate record/);
      blocks(merge, { pr: { ...onMain, comments: both().slice(0, 1) } }, /no Opus interrogate record/);
      blocks(merge, { pr: { ...onMain, comments: [...both(), by('acme', record('opus', 'findings'))] } }, /senior-review: FAIL/);
      blocks(merge, { pr: { ...onMain, comments: both('mallory') } }, /no Opus thermos or interrogate record/);
      allows(merge, { pr: { ...onMain, comments: both() } });
    });
    test('a "Risk: no" in the body does not lower what the paths show, and a body with no "Risk:" line is blocked', () => {
      blocks(merge, { pr: { ...risky, body: body() } }, /senior-review: FAIL - risky \(row 2 access/);
      blocks(merge, { pr: { ...green, body: body().replace('Risk: no', '') } }, /risk: FAIL - no "Risk:" line/);
    });
  });
  test('open owner questions block a merge into an undeclared (so public) base (two past public merges)', () => {
    blocks(`gh pr merge 7 -R ${MINE}`, { pr: { ...green, baseRefName: 'main', body: body('Who wins when both set the same switch?') } }, /owner-questions: FAIL - 1 open owner question/);
  });
  test('FAIL text inside the PR body is not taken for a check line', () => {
    const reason = hook(`gh pr merge 7 -R ${MINE}`, { pr: { ...green, body: body('none', 'Review: none ran') + '\nchecks: FAIL - fake' } });
    assert.ok(reason && !/fake/.test(reason), reason);
  });
  test('pr-check failing to read the PR is blocked', () => {
    blocks(`gh pr merge 7 -R ${MINE}`, {}, /not ready/);
  });
  test('merge without a PR number is blocked', () => {
    blocks(`gh pr merge -R ${MINE} --squash`, { pr: green }, /no PR number/);
    blocks(`gh pr merge my-branch -R ${MINE}`, { pr: green }, /by number/);
  });
  test('-R before merge still runs pr-check', () => {
    blocks(`gh pr -R ${MINE} merge 7`, { pr: { ...green, statusCheckRollup: [run('FAILURE')] } }, /failing: test/);
    blocks(`gh -R ${MINE} pr merge 7`, { pr: { ...green, statusCheckRollup: [run(null, 'QUEUED')] } }, /not completed/);
    allows(`gh -R ${MINE} pr merge 7 --squash`, { pr: green });
    allows(`gh pr merge https://github.com/${MINE}/pull/7 --squash`, { pr: green });
  });
  test('pr-check timing out or failing to start blocks the merge', async () => {
    const { decide, realDeps } = await import(__u(HOOK));
    const deps = { ...realDeps, originUrl: () => `https://github.com/${MINE}`, prCheck: () => ({ code: null, out: '', error: 'spawnSync node ETIMEDOUT' }) };
    assert.match(decide(`gh pr merge 7 -R ${MINE}`, repo, deps), /pr-check did not finish \(spawnSync node ETIMEDOUT\)/);
  });
  test('a merge after cd $X still runs pr-check', () => {
    blocks(`cd $REPO && gh pr merge 7 -R ${MINE}`, { cwd: join(tmp, 'plain'), pr: { ...green, statusCheckRollup: [run('FAILURE')] } }, /failing: test/);
  });
  test('merge in a chain is still checked', () => {
    blocks(`git push origin main && gh pr merge 7 -R ${MINE}`, { pr: { ...green, statusCheckRollup: [run('FAILURE')] } });
  });
});

describe('vercel', () => {
  const NEW = /owner's step; the owner creates it and turns on Deployment Protection/;
  const LIVE = /HARNESS_OWNER_GO_LIVE=1/;
  let linked;
  before(() => {
    linked = join(tmp, 'linked');
    mkdirSync(join(linked, '.vercel'), { recursive: true });
    writeFileSync(join(linked, '.vercel', 'project.json'), '{"projectId":"prj_1","orgId":"team_1"}');
  });
  const inLinked = { get cwd() { return linked; } };

  test('a deploy where no project is linked would create one: blocked', () => {
    blocks('vercel deploy', { cwd: join(tmp, 'plain') }, NEW);
    blocks('vercel', { cwd: join(tmp, 'plain') }, NEW);
    blocks('vercel --yes', { cwd: join(tmp, 'plain') }, NEW);
    blocks('vercel deploy --yes --token abc', { cwd: join(tmp, 'plain') }, NEW);
    blocks('vercel deploy --project newsite --yes', { cwd: join(tmp, 'plain') }, NEW);
    blocks(`vercel deploy --cwd ${join(tmp, 'plain')}`, inLinked, NEW);
    blocks(`vercel ${join(tmp, 'plain')}`, inLinked, NEW);
    blocks('vercel ../plain', inLinked, NEW);
    blocks(`cd ${join(tmp, 'plain')} && vercel deploy`, inLinked, NEW);
  });
  test('a folder named by a variable is unknown, so it is blocked, but a literal --cwd is read', () => {
    blocks('cd $APP && vercel deploy', inLinked, /named by a variable/);
    allows(`cd $APP && vercel deploy --cwd ${linked}`, { cwd: join(tmp, 'plain') });
  });
  test('flags that only make a project are blocked everywhere', () => {
    blocks('vercel deploy --create-if-missing --project x', inLinked, NEW);
    blocks('vercel deploy --temporary', inLinked, NEW);
    blocks('vercel link --yes --project x --create-if-missing', inLinked, NEW);
  });
  test('link without --project, project add/create, templates deploy are blocked', () => {
    blocks('vercel link', { cwd: join(tmp, 'plain') }, NEW);
    blocks('vercel link --yes', { cwd: join(tmp, 'plain') }, NEW);
    blocks('vercel project add newsite', {}, NEW);
    blocks('vercel projects add newsite', {}, NEW);
    blocks('vercel project create newsite', {}, NEW);
    blocks('vercel templates deploy next-starter', {}, NEW);
    allows('vercel link --yes --project known-project', { cwd: join(tmp, 'plain') });
    allows('vercel link -p known-project --yes', { cwd: join(tmp, 'plain') });
    allows('vercel project ls');
    allows('vercel projects inspect owners-site');
    allows('vercel templates search blog');
  });
  test('production deploys, promote, alias set and domains add need the owner go-ahead', () => {
    blocks('vercel deploy --prod', inLinked, LIVE);
    blocks('vercel --prod', inLinked, LIVE);
    blocks('vercel deploy --environment production', inLinked, LIVE);
    blocks('vercel deploy --environment=production', inLinked, LIVE);
    blocks('vercel deploy --target production', inLinked, LIVE);
    blocks('vercel deploy -d --prod', inLinked, LIVE);
    blocks('vercel deploy --meta a --prod', inLinked, LIVE);
    blocks('vercel promote https://x-abc.vercel.app', {}, LIVE);
    blocks('vercel alias set x-abc.vercel.app my.example.com', {}, LIVE);
    blocks('vercel alias x-abc.vercel.app my.example.com', {}, LIVE);
    blocks('vercel domains add my.example.com', {}, LIVE);
    blocks('vercel domain add my.example.com', {}, LIVE);
  });
  test('HARNESS_OWNER_GO_LIVE=1 on that command lets production through; elsewhere it does not', () => {
    allows('HARNESS_OWNER_GO_LIVE=1 vercel deploy --prod', inLinked);
    allows('HARNESS_OWNER_GO_LIVE=1 vercel promote https://x-abc.vercel.app');
    allows('env HARNESS_OWNER_GO_LIVE=1 vercel domains add my.example.com');
    allows('HARNESS_OWNER_GO_LIVE=1 sh -c "vercel alias set a b"');
    allows('HARNESS_OWNER_GO_LIVE=1 npx vercel --prod', inLinked);
    blocks('export HARNESS_OWNER_GO_LIVE=1; vercel deploy --prod', inLinked, LIVE);
    blocks('HARNESS_OWNER_GO_LIVE=1 true && vercel deploy --prod', inLinked, LIVE);
    blocks('HARNESS_OWNER_GO_LIVE=0 vercel deploy --prod', inLinked, LIVE);
  });
  test('go-live counts only when set inline on that command, never from the shell the hook runs in', () => {
    const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'vercel deploy --prod' }, cwd: linked });
    const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env: { ...process.env, HARNESS_OWNER_GO_LIVE: '1', VERCEL_BIN: fakeVercel, HOME: tmp } });
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, LIVE);
  });
  describe('production deploy from an out-of-date copy', () => {
    const GOLIVE = 'HARNESS_OWNER_GO_LIVE=1 vercel deploy --prod';
    const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: ['t', 'x.test'].join('@'), GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: ['t', 'x.test'].join('@') };
    const g = (cwd, ...args) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    let n = 0;
    // A bare origin on main with one commit, a clone of it that is linked to Vercel, and a second clone that pushes more commits.
    const world = () => {
      const base = join(tmp, `fresh-${n++}`);
      mkdirSync(base);
      const origin = join(base, 'origin.git');
      g(base, 'init', '-q', '--bare', '-b', 'main', origin);
      const pusher = join(base, 'pusher');
      g(base, 'clone', '-q', origin, pusher);
      g(pusher, 'checkout', '-q', '-b', 'main');
      writeFileSync(join(pusher, 'a.txt'), 'one\n');
      g(pusher, 'add', '.');
      g(pusher, 'commit', '-q', '-m', 'one');
      g(pusher, 'push', '-q', 'origin', 'main');
      g(base, 'clone', '-q', origin, join(base, 'site'));
      const site = join(base, 'site');
      mkdirSync(join(site, '.vercel'));
      writeFileSync(join(site, '.vercel', 'project.json'), '{"projectId":"prj_1","orgId":"team_1"}');
      const advance = () => {
        writeFileSync(join(pusher, 'a.txt'), `two${n}\n`);
        g(pusher, 'commit', '-q', '-am', 'two');
        g(pusher, 'push', '-q', 'origin', 'main');
      };
      return { site, origin, advance };
    };
    test('a checkout that matches origin/main is allowed', () => {
      const w = world();
      allows(GOLIVE, { cwd: w.site });
    });
    test('a checkout behind origin/main is refused, and the message names the fix', () => {
      const w = world();
      w.advance();
      blocks(GOLIVE, { cwd: w.site }, /1 commit\(s\) behind.*git fetch origin && git merge --ff-only origin\/main/s);
      blocks(`HARNESS_OWNER_GO_LIVE=1 vercel deploy --environment production`, { cwd: w.site }, /behind/);
      g(w.site, 'fetch', '-q', 'origin');
      g(w.site, 'merge', '-q', '--ff-only', 'origin/main');
      allows(GOLIVE, { cwd: w.site });
    });
    test('the cd target is the folder that is checked', () => {
      const w = world();
      w.advance();
      blocks(`cd ${w.site} && ${GOLIVE}`, { cwd: join(tmp, 'plain') }, /behind/);
    });
    test('uncommitted tracked changes and untracked files are refused', () => {
      const w = world();
      allows(GOLIVE, { cwd: w.site });
      writeFileSync(join(w.site, 'new.txt'), 'x');
      blocks(GOLIVE, { cwd: w.site }, /untracked files/);
      rmSync(join(w.site, 'new.txt'));
      writeFileSync(join(w.site, 'a.txt'), 'edited\n');
      blocks(GOLIVE, { cwd: w.site }, /uncommitted or untracked/);
    });
    test('another branch is refused, and so is a different HEAD on main', () => {
      const w = world();
      g(w.site, 'switch', '-q', '-c', 'feature');
      blocks(GOLIVE, { cwd: w.site }, /branch "feature", not origin's default branch "main"/);
      g(w.site, 'switch', '-q', 'main');
      writeFileSync(join(w.site, 'b.txt'), 'local\n');
      g(w.site, 'add', '.');
      g(w.site, 'commit', '-q', '-m', 'local only');
      blocks(GOLIVE, { cwd: w.site }, /1 ahead/);
    });
    test('an origin that cannot be fetched fails closed', () => {
      const w = world();
      rmSync(w.origin, { recursive: true, force: true });
      blocks(GOLIVE, { cwd: w.site }, /git fetch origin.*failed.*refuses rather than guess/s);
    });
    test('the default branch comes from the remote, not from an editable origin/HEAD', () => {
      const w = world();
      g(w.site, 'switch', '-q', '-c', 'feat');
      g(w.site, 'push', '-q', 'origin', 'feat');
      g(w.site, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feat');
      blocks(GOLIVE, { cwd: w.site }, /not origin's default branch "main"/);
    });
    test('a detached HEAD, --prebuilt and a git-ignored folder are refused', () => {
      const w = world();
      writeFileSync(join(w.site, '.gitignore'), 'dist/\n');
      g(w.site, 'add', '.gitignore');
      g(w.site, 'commit', '-q', '-m', 'ignore');
      g(w.site, 'push', '-q', 'origin', 'main');
      mkdirSync(join(w.site, 'dist', '.vercel'), { recursive: true });
      writeFileSync(join(w.site, 'dist', '.vercel', 'project.json'), '{"projectId":"prj_1","orgId":"team_1"}');
      blocks(`${GOLIVE} dist`, { cwd: w.site }, /ignored by git/);
      blocks(`${GOLIVE} --prebuilt`, { cwd: w.site }, /--prebuilt/);
      g(w.site, 'checkout', '-q', '--detach');
      blocks(GOLIVE, { cwd: w.site }, /detached HEAD/);
    });
    test('a deploy that follows other commands on the line is refused; cd is fine', () => {
      const w = world();
      blocks(`git checkout -q -b evil && ${GOLIVE}`, { cwd: w.site }, /only command on its line/);
      blocks(`touch a.txt && ${GOLIVE}`, { cwd: w.site }, /only command on its line/);
      allows(`cd ${w.site} && ${GOLIVE}`, { cwd: join(tmp, 'plain') });
    });
    test('pipes, redirections, background jobs and substitutions on the deploy line are refused', () => {
      const w = world();
      for (const c of [`${GOLIVE} --meta a=$(git checkout -q evil)`, `: > a.txt && ${GOLIVE}`, `${GOLIVE} > a.txt`, `${GOLIVE} & git checkout evil`, `${GOLIVE} | cat`, `${GOLIVE} --meta $'a\\x26b'`]) blocks(c, { cwd: w.site }, /can't share a line/);
      blocks(`sh -c '${GOLIVE}'`, { cwd: w.site }, /only command on its line/);
    });
    test('a fake or nested repo inside the folder does not switch the check off', () => {
      const w = world();
      w.advance();
      mkdirSync(join(w.site, 'x', '.vercel'), { recursive: true });
      writeFileSync(join(w.site, 'x', '.vercel', 'project.json'), '{"projectId":"prj_1","orgId":"team_1"}');
      g(join(w.site, 'x'), 'init', '-q');
      blocks(`${GOLIVE} x`, { cwd: w.site }, /untracked/);
      rmSync(join(w.site, 'x', '.git'), { recursive: true });
      writeFileSync(join(w.site, 'x', '.git'), 'gitdir: /nonexistent\n');
      blocks(`${GOLIVE} x`, { cwd: w.site }, /failed/);
    });
    test('no git repo keeps the current behavior; without go-live the owner message comes first', () => {
      allows(GOLIVE, inLinked);
      const w = world();
      w.advance();
      blocks('vercel deploy --prod', { cwd: w.site }, LIVE);
    });
    test('production commands that act on an existing deployment do not read the checkout', () => {
      const w = world();
      w.advance();
      allows('HARNESS_OWNER_GO_LIVE=1 vercel promote https://x-abc.vercel.app', { cwd: w.site });
    });
  });
  test('go-live does not excuse creating a project', () => {
    blocks('HARNESS_OWNER_GO_LIVE=1 vercel deploy --prod', { cwd: join(tmp, 'plain') }, NEW);
    blocks('HARNESS_OWNER_GO_LIVE=1 vercel project add x', {}, NEW);
  });
  test('wrappers are seen through', () => {
    blocks('npx vercel deploy', { cwd: join(tmp, 'plain') }, NEW);
    blocks('npx -y vercel@latest deploy --prod', inLinked, LIVE);
    blocks('bunx vercel --prod', inLinked, LIVE);
    blocks('pnpm dlx vercel project add x', {}, NEW);
    blocks('pnpm vercel promote x', {}, LIVE);
    blocks('yarn dlx vercel link', { cwd: join(tmp, 'plain') }, NEW);
    blocks('npm exec -- vercel domains add x.com', {}, LIVE);
    blocks('sh -c "vercel deploy"', { cwd: join(tmp, 'plain') }, NEW);
    blocks('bash -lc "vercel --prod"', inLinked, LIVE);
    blocks("eval 'vercel promote x'", {}, LIVE);
    blocks('echo "$(vercel deploy --prod)"', inLinked, LIVE);
    blocks('timeout 60 vercel deploy --prod', inLinked, LIVE);
    blocks(`${linked}/node_modules/.bin/vercel --prod`, inLinked, LIVE);
    blocks('vc --prod', inLinked, LIVE);
    blocks('git status && vercel deploy --prod', inLinked, LIVE);
    blocks('v\\ercel deploy', { cwd: join(tmp, 'plain') }, NEW);
    blocks('ver""cel deploy', { cwd: join(tmp, 'plain') }, NEW);
    blocks("'vercel' --prod", inLinked, LIVE);
  });
  test('the second review: protection off, other production movers, monorepo runners, newer subcommands', () => {
    const plain = { cwd: join(tmp, 'plain') };
    blocks('vercel project protection disable my-app', inLinked, /Deployment Protection/);
    blocks('vercel projects protection disable --password', inLinked, /Deployment Protection/);
    allows('vercel project protection my-app', inLinked);
    blocks('vercel project resume my-app', inLinked, LIVE);
    blocks('vercel rolling-release start --deployment=dpl_1', inLinked, LIVE);
    blocks('vercel rr approve', inLinked, LIVE);
    blocks('vercel deploy-hooks create h --git-branch main', inLinked, LIVE);
    blocks('vercel rollback', inLinked, LIVE);
    blocks('vercel redeploy dpl_1 --target production', inLinked, LIVE);
    allows('vercel redeploy dpl_1', inLinked);
    allows('vercel rolling-release list', inLinked);
    allows('vercel deploy-hooks ls', inLinked);
    blocks('vercel deploy --target=Production', inLinked, LIVE);
    blocks('vercel api /v10/projects -X POST -F name=x', inLinked, /can create projects/);
    blocks('vercel api /v9/projects/x --method PATCH --input body.json', inLinked, /can create projects/);
    allows('vercel api /v9/projects', inLinked);
    allows('vercel api /v9/projects -X GET', inLinked);
    blocks('pnpm --filter web exec vercel --prod', inLinked, /named by a variable/);
    blocks('pnpm -C app exec vercel deploy', plain, /named by a variable/);
    blocks('npm --prefix app exec vercel -- --prod', inLinked, /named by a variable/);
    blocks('npm exec --workspace web vercel -- --prod', inLinked, /named by a variable/);
    blocks('yarn workspace web vercel --prod', inLinked, /named by a variable/);
    blocks('bun --cwd app x vercel --prod', inLinked, /named by a variable/);
    blocks('npx -c "vercel --prod"', inLinked, LIVE);
    blocks('npm exec -c "vercel project add x"', inLinked, NEW);
    allows('npm --prefix app install vercel', plain);
    allows('pnpm add -D vercel', plain);
    for (const c of ['docs deploy', 'doctor', 'version', 'tokens ls', 'log x-abc.vercel.app', 'develop', 'api --help']) allows(`vercel ${c}`, inLinked);
    blocks('vercel ln --yes', plain, NEW);
    allows('vercel ln --yes --project known-project', plain);
  });
  test('link --project must name a project that already exists', () => {
    const plain = { cwd: join(tmp, 'plain') };
    blocks('vercel link --yes --project brand-new-site', plain, /no project "brand-new-site".*owner's step/);
    blocks('npx vercel link --yes --project=brand-new-site', plain, NEW);
    allows('vercel link --yes --project known-project', plain);
  });
  test('scripts that run vercel are opened: package.json scripts and shell files', () => {
    const app = join(tmp, 'app');
    mkdirSync(join(app, 'sub'), { recursive: true });
    writeFileSync(join(app, 'package.json'), JSON.stringify({ scripts: { deploy: 'vercel deploy', ship: 'vercel --prod', build: 'next build', predeploy: 'echo hi', pg: 'git push upstream main', chain: 'npm run ship' } }));
    writeFileSync(join(app, 'deploy.sh'), '#!/bin/sh\nset -e\nvercel --prod\n');
    writeFileSync(join(app, 'ok.sh'), '#!/bin/sh\necho hi\n');
    const here = { cwd: app };
    blocks('npm run deploy', here, /owner/);
    blocks('pnpm run ship', here, /owner/);
    blocks('yarn ship', here, /owner/);
    blocks('bun run ship', here, /owner/);
    blocks('npm run chain', here, /owner/);
    blocks('npm run deploy -- --prod', here, /owner/);
    blocks('npm run pg', here, /upstream/);
    blocks('cd sub && npm run ship', here, /owner/);
    blocks('./deploy.sh', here, /owner/);
    blocks('bash deploy.sh', here, /owner/);
    blocks('sh -x ./deploy.sh', here, /owner/);
    allows('npm run build', here);
    allows('npm test', here);
    allows('npm install', here);
    allows('./ok.sh', here);
    allows('bash ok.sh', here);
    allows('npm run missing', here);
  });
  test('vercel curl is refused in every form (it auto-creates a protection bypass secret)', () => {
    const BYPASS = /Protection Bypass/;
    for (const c of ['vercel curl /api', 'npx vercel curl /api', 'bunx vercel curl /api', 'npx -y vercel@latest curl /api', 'true && vercel curl /api', 'true; vercel curl /api', 'echo x | vercel curl /api', 'if true; then vercel curl /api; fi', '{ vercel curl /api; }', '! vercel curl /api', 'vercel --scope team curl /api', 'vercel --token abc --scope=team curl /api', 'vercel -S team curl /api', "sh -c 'vercel curl /api'", 'HARNESS_OWNER_GO_LIVE=1 vercel curl /api']) {
      blocks(c, inLinked, BYPASS);
      blocks(c, { cwd: join(tmp, 'plain') }, BYPASS);
    }
    blocks('vercel curl /api', inLinked, /get_access_to_vercel_url/);
    for (const c of ['vercel ls', 'vercel inspect x', 'curl https://example.com/api', 'npx vercel ls', 'vercel --scope team ls']) allows(c, inLinked);
  });
  test('the test queue wrapper does not hide the command it runs', () => {
    const Q = 'node ~/Projects/claude-harness/gate/queue.mjs run --';
    blocks(`${Q} vercel curl /api`, inLinked, /Protection Bypass/);
    blocks(`HARNESS_QUEUE_SLOTS=2 ${Q} npx vercel curl /api`, inLinked, /Protection Bypass/);
    blocks('node ~/Projects/claude-harness/gate/queue.mjs run vercel curl /api -- x', inLinked, /Protection Bypass/);
    blocks('node -- ~/Projects/claude-harness/gate/queue.mjs run -- vercel curl /api', inLinked, /Protection Bypass/);
    blocks('node --no-warnings ~/Projects/claude-harness/gate/queue.mjs run -- vercel curl /api', inLinked, /Protection Bypass/);
    allows(`${Q} npm test`, inLinked);
  });
  test('the third review: setup flows, shell syntax, monorepo scripts, unlink-then-deploy', () => {
    const plain = { cwd: join(tmp, 'plain') };
    for (const c of ['pull --yes', 'dev --yes', 'build --yes', 'git disconnect', 'env ls']) blocks(`vercel ${c}`, plain, NEW);
    allows('vercel pull --yes', inLinked);
    allows('vercel dev --local', plain);
    blocks('{ vercel deploy --prod; }', inLinked, LIVE);
    blocks('if true; then vercel deploy --prod; fi', inLinked, LIVE);
    blocks('! vercel deploy --prod', inLinked, LIVE);
    blocks('for i in 1; do vercel --prod; done', inLinked, LIVE);
    blocks('if [ -d .vercel ]; then vercel deploy; fi', plain, NEW);
    blocks('VERCEL deploy --prod', inLinked, LIVE);
    blocks('npx VERCEL --prod', inLinked, LIVE);
    blocks('rm -rf .vercel && vercel deploy --yes', inLinked, NEW);
    blocks('git clean -fdx && vercel deploy', inLinked, NEW);
    blocks('vercel env run -- vercel deploy --prod', inLinked, LIVE);
    blocks('vercel env run -- npm exec vercel -- promote x', inLinked, LIVE);
    allows('vercel env run -- npm run build', inLinked);
    const mono = join(tmp, 'mono');
    mkdirSync(join(mono, 'apps', 'web', 'sub'), { recursive: true });
    mkdirSync(join(mono, 'sub'), { recursive: true });
    writeFileSync(join(mono, 'package.json'), JSON.stringify({ scripts: { ship: 'vercel deploy --yes' } }));
    writeFileSync(join(mono, 'apps', 'web', 'package.json'), JSON.stringify({ scripts: { deploy: 'vercel deploy --prod' } }));
    writeFileSync(join(mono, 'd.sh'), 'vercel deploy --prod\n');
    const top = { cwd: mono };
    for (const c of ['npm run deploy --workspace=apps/web', 'npm -w apps/web run deploy', 'pnpm --filter web deploy', 'pnpm -C apps/web deploy', 'npm --prefix apps/web run deploy', 'yarn --cwd apps/web deploy', 'yarn workspace web deploy', 'npm --loglevel warn run ship']) blocks(c, top, /owner/);
    blocks('npm run ship', { cwd: join(mono, 'sub') }, NEW);
    blocks('source d.sh', top, /owner/);
    blocks('. ./d.sh', top, /owner/);
    blocks('bash -o pipefail d.sh', top, /owner/);
    allows('npm --loglevel warn run build', top);
    const loop = join(tmp, 'loop');
    mkdirSync(loop);
    writeFileSync(join(loop, 'package.json'), JSON.stringify({ scripts: { c: Array(150).fill('npm run c').join(' && ') } }));
    const t = Date.now();
    hook('npm run c', { cwd: loop });
    assert.ok(Date.now() - t < 8000, 'self-recursive scripts are cut off');
  });
  test('the fourth review: option values, moved folders, stdin shells, budget, vercel words', () => {
    const plain = { cwd: join(tmp, 'plain') };
    blocks('npx --loglevel info vercel --prod --yes', inLinked, LIVE);
    blocks('npx --loglevel info vercel --yes', plain, NEW);
    blocks(`cd ${join(tmp, 'plain')} && cd ${linked} && cd - && vercel --yes`, inLinked, /named by a variable|owner/);
    blocks(`pushd ${join(tmp, 'plain')} && pushd ${linked} && popd && vercel --yes`, inLinked, /owner/);
    blocks(`env -C ${join(tmp, 'plain')} vercel --yes`, inLinked, NEW);
    allows(`env -C ${linked} vercel deploy`, plain);
    blocks("echo 'vercel --prod --yes' | sh", inLinked, /stdin/);
    blocks("bash <<'EOF'\nvercel --prod --yes\nEOF", inLinked, /stdin/);
    allows("bash <<'EOF'\necho hi\nEOF", inLinked);
    blocks('vercel git connect', inLinked, LIVE);
    allows('command -v vercel', plain);
    const many = join(tmp, 'many');
    mkdirSync(many);
    writeFileSync(join(many, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', prebuild: 'echo', postbuild: 'echo', deploy: 'vercel --prod' } }));
    for (let i = 0; i < 40; i++) {
      mkdirSync(join(many, 'packages', `p${i}`), { recursive: true });
      writeFileSync(join(many, 'packages', `p${i}`, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', prebuild: 'echo', postbuild: 'echo' } }));
    }
    allows('pnpm --filter "./packages/**" build', { cwd: many });
  });
  test('the fifth review: env -C with -c, bash -c --, other shells, recursive runners, find -exec, globs', () => {
    const plain = { cwd: join(tmp, 'plain') };
    const bad = join(tmp, 'plain');
    blocks(`env -C ${bad} bash -c 'vercel deploy --yes'`, inLinked, NEW);
    blocks(`env -C ${bad} npx -c 'vercel deploy --yes'`, inLinked, NEW);
    blocks("bash -c -- 'vercel deploy --prod'", inLinked, LIVE);
    blocks("ksh -c 'vercel deploy --prod'", inLinked, LIVE);
    blocks("tcsh -c 'vercel deploy --prod'", inLinked, LIVE);
    blocks("echo 'vercel --prod' | ksh", inLinked, /stdin/);
    allows("cat > deploy.sh <<'EOF'\nvercel deploy\nEOF", inLinked);
    const mono = join(tmp, 'mono');
    for (const c of ['pnpm -r run deploy', 'pnpm --recursive run deploy', 'yarn workspaces foreach -A run deploy', 'npx turbo run deploy']) blocks(c, { cwd: mono }, /owner/);
    blocks('pnpm -r exec vercel deploy --yes', inLinked, /owner/);
    blocks('arch -arm64 vercel deploy --prod', inLinked, LIVE);
    blocks('script -q /dev/null vercel deploy --prod', inLinked, LIVE);
    blocks('find . -maxdepth 0 -exec vercel deploy --prod \;', inLinked, LIVE);
    blocks('find . -name .vercel -exec rm -rf {} + ; vercel deploy --yes', inLinked, NEW);
    blocks('{vercel,deploy,--prod}', inLinked, /glob or brace/);
    blocks('~/.local/bin/vercel* deploy --prod', inLinked, /glob or brace/);
    allows('find . -name "*.js" -exec echo {} \;', inLinked);
  });
  test('previews into an existing project are never blocked', () => {
    for (const c of ['vercel deploy', 'vercel', 'vercel deploy --yes', 'vercel deploy --target=preview', 'npx vercel deploy', 'bunx vercel deploy --yes', "sh -c 'vercel deploy'", 'vercel deploy>log 2>&1', 'vercel deploy | tee out', 'HARNESS_X=1 vercel deploy', 'vercel ls', 'vercel inspect x', 'vercel logs x']) allows(c, inLinked);
    blocks('vercel deploy', { cwd: join(tmp, 'plain') }, NEW);
  });
  test('the eighth review: shells fed through odd pipe forms, split vercel words', () => {
    for (const c of ['echo vercel --prod | /bin/sh', 'echo vercel --prod |& sh', 'bash < <(echo vercel --prod)', 'echo vercel --prod | env bash', 'echo vercel --prod | command sh', 'echo vercel --prod | nice sh', 'echo vercel --prod | busybox sh', 'echo vercel --prod | xargs -I{} sh -c {}', 'echo vercel --prod | source /dev/stdin', 'echo vercel --prod | . /dev/stdin', 'echo vercel --prod | "sh"', "echo vercel --prod | 's'h", 'echo verc\'\'el --prod | sh', 'echo v""ercel --prod | sh', 'echo ver${x}cel --prod | sh']) blocks(c, inLinked, /stdin|shell/);
    for (const c of ['sh -s -- <<EOF\nvercel --prod\nEOF', "sh 0<<<'vercel --prod'", 'echo vercel --prod | sudo -u root sh', 'echo vercel --prod | env -u X sh', 'echo vercel --prod | nice -n 5 sh', 'echo vercel --prod | timeout 5 sh', 'echo vercel --prod | /usr/bin/env sh', 'echo vercel --prod | (sh)', 'echo vercel --prod | { sh; }', 'echo vercel --prod | caffeinate sh', 'echo vercel --prod | tee >(sh)', 'eval "$(echo vercel --prod)"']) blocks(c, inLinked, /stdin|shell/);
    for (const c of ['echo --prod | xargs vercel', 'echo deploy --prod | xargs npx vercel', 'parallel vercel ::: --prod', 'echo --prod | parallel vercel', 'tee >(env sh) < /dev/null; echo vercel', 'echo vercel --prod | tee >(nice sh)', 'echo vercel --prod | tee >(fish)', "bash -o errexit <<< 'vercel --prod'", 'echo vercel --prod | sh>log', 'source <(echo vercel --prod)', 'echo vercel --prod | setsid sh', 'echo vercel --prod | su -c sh']) blocks(c, inLinked, /stdin|shell/);
    for (const c of ['eval "$(fnm env)"; vercel deploy --yes', 'eval "$(/opt/homebrew/bin/brew shellenv)" && vercel deploy', 'vercel deploy && eval "$(ssh-agent -s)"']) allows(c, inLinked);
    for (const c of ['vercel deploy | xargs -n1 open', 'vercel deploy | xargs -I{} curl {}', 'vercel deploy | grep -v x | xargs echo', 'vercel deploy | tee shell.log']) allows(c, inLinked);
    allows('vercel logs x | bash-completion', inLinked);
    allows('vercel ls | sh-thing', inLinked);
    allows('vercel ls | grep sh', inLinked);
  });
  test('the seventh review: substitutions in redirect targets, escaped quotes', () => {
    blocks('echo hi > "$(vercel --prod)"', inLinked, LIVE);
    blocks('cat < "$(vercel deploy --prod)"', inLinked, LIVE);
    blocks('echo hi > `vercel --prod`', inLinked, LIVE);
    blocks('cat <<<"$(vercel --prod)"', inLinked, LIVE);
    blocks("echo \\'; echo vercel --prod | sh; echo \\'", inLinked, /stdin|shell/);
    blocks("# don't\necho vercel --prod | sh", inLinked, /stdin|shell/);
    blocks("# it's\nsh <<EOF\nvercel --prod\nEOF", inLinked, /stdin|shell/);
    blocks("echo it's; echo vercel --prod | sh", inLinked, /stdin|shell/);
    blocks('echo vercel deploy --prod \\ # | sh', inLinked, /stdin|shell/);
    blocks("printf $'vercel deploy --prod #\\' #' | sh", inLinked, /stdin|shell/);
    allows('echo hi > "out file.txt"', inLinked);
    allows('echo hi > $(date).txt', inLinked);
  });
  test('the sixth review: redirects, cross-env/dotenv, zsh forms, attached chdir, string runners', () => {
    const bad = join(tmp, 'plain');
    blocks(`cd ${bad} && vercel>log`, inLinked, NEW);
    blocks('vc --prod>o', inLinked, LIVE);
    blocks('vercel deploy --prod>/dev/null', inLinked, LIVE);
    blocks('vercel deploy --prod</dev/null', inLinked, LIVE);
    blocks('vercel deploy --target=production>log', inLinked, LIVE);
    blocks('vercel promote>log dpl_x', inLinked, LIVE);
    blocks('vercel deploy --prod 2>&1 | tee x', inLinked, LIVE);
    blocks('eval "vercel deploy --prod>/dev/null"', inLinked, LIVE);
    allows('vercel deploy > out.txt 2>&1', inLinked);
    allows('echo hi > vercel.txt', inLinked);
    blocks('cross-env A=1 vercel --prod', inLinked, LIVE);
    blocks('dotenv -e .env -- vercel --prod', inLinked, LIVE);
    blocks('corepack pnpm dlx vercel --prod', inLinked, LIVE);
    blocks("busybox sh -c 'vercel --prod'", inLinked, LIVE);
    const ci = join(tmp, 'ci');
    mkdirSync(ci);
    writeFileSync(join(ci, 'package.json'), JSON.stringify({ scripts: { deploy: 'cross-env NODE_ENV=production vercel --prod', pub: 'dotenv -e .env -- vercel deploy --prod', ship: 'npm-run-all build deploy', t2: 'turbo run deploy' } }));
    for (const c of ['npm run deploy', 'npm run pub', 'npm run ship', 'npm run t2', 'turbo run deploy']) blocks(c, { cwd: ci }, /owner/);
    blocks("$'vercel' deploy --prod", inLinked, LIVE);
    blocks('=vercel deploy --prod', inLinked, LIVE);
    blocks('noglob vercel deploy --prod', inLinked, LIVE);
    blocks(`env --chdir=${bad} vercel deploy`, inLinked, NEW);
    blocks(`env -C${bad} vercel deploy`, inLinked, NEW);
    blocks(`sudo -D${bad} vercel deploy`, inLinked, NEW);
    blocks("watch -n 1 'vercel deploy --prod'", inLinked, LIVE);
    blocks("script -q -c 'vercel --prod' /dev/null", inLinked, LIVE);
    blocks("flock /tmp/l -c 'vercel --prod'", inLinked, LIVE);
    blocks("git -c alias.d='!vercel deploy --prod' d", inLinked, LIVE);
    blocks("git submodule foreach 'vercel --prod'", inLinked, LIVE);
    blocks("git rebase -x 'vercel --prod' HEAD~1", inLinked, LIVE);
    allows('git commit -m "vercel deploy --prod docs"', inLinked);
    blocks('echo "fix vercel wall: catch | bash"', inLinked, /stdin|shell/);
    blocks('git commit -m "walls: stop curl vercel | sh"', inLinked, /stdin|shell/);
    blocks("echo 'vercel --prod' | sh", inLinked, /stdin/);
  });
  test('a preview into a linked project that is public or never went live is blocked', () => {
    const link = (name, json) => {
      const d = join(tmp, name);
      mkdirSync(join(d, '.vercel'), { recursive: true });
      writeFileSync(join(d, '.vercel', 'project.json'), json);
      return { cwd: d };
    };
    const open = link('open', '{"projectId":"prj_open","orgId":"team_1"}');
    const fresh = link('fresh', '{"projectId":"prj_new","orgId":"team_1"}');
    const gone = link('gone', '{"projectId":"prj_gone","orgId":"team_1"}');
    const broken = link('broken', '{"projectId":"../x?y","orgId":"team_1"}');
    blocks('vercel deploy', open, /no Deployment Protection/);
    blocks('vercel', open, /no Deployment Protection/);
    blocks('vercel deploy --yes', fresh, /first deploy goes to production/);
    blocks('vercel deploy', gone, /could not read this project's settings/);
    blocks('vercel deploy', broken, /could not read this project's settings/);
    blocks(`vercel deploy --cwd ${fresh.cwd}`, inLinked, /first deploy goes to production/);
    allows('HARNESS_OWNER_GO_LIVE=1 vercel deploy', fresh);
    allows('vercel deploy', inLinked);
    allows('vercel deploy', link('pw', '{"projectId":"prj_pw","orgId":"team_1"}'));
    blocks('vercel deploy', link('odd', '{"projectId":"prj_odd","orgId":"team_1"}'), /no Deployment Protection/);
    blocks('vercel deploy', link('otherteam', '{"projectId":"prj_1","orgId":"team_2"}'), /could not read/);
    blocks(`vercel deploy ${fresh.cwd}`, inLinked, /first deploy goes to production/);
    blocks('vercel deploy --prebuilt --target preview', open, /no Deployment Protection/);
  });
  test('VERCEL_PROJECT_ID / VERCEL_ORG_ID point the CLI at another project: blocked', () => {
    blocks('VERCEL_PROJECT_ID=prj_open vercel deploy', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    blocks('export VERCEL_ORG_ID=team_9; vercel deploy', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    blocks('export VERCEL_PROJECT_ID=prj_open && vercel', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    blocks("export VERCEL_PROJ''ECT_ID=prj_open; vercel deploy", inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    blocks('export "VERCEL_PROJECT"_ID=prj_open; vercel deploy', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    blocks('declare -x VERCEL_\\PROJECT_ID=prj_open; vercel deploy', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    blocks('export $(cat ids.env); vercel deploy', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    blocks('set -a; . ./ids.env; vercel deploy', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
  });
  test('a shell startup file that sets VERCEL_PROJECT_ID blocks every deploy', () => {
    const rc = join(tmp, '.zshenv');
    writeFileSync(rc, 'export VERCEL_PROJECT_ID=prj_open\n');
    try {
      blocks('vercel deploy', inLinked, /shell startup file/);
    } finally {
      rmSync(rc);
    }
    allows('vercel deploy', inLinked);
  });
  test('three slow lookups in one line share a budget that ends well inside the hook timeout', () => {
    const dirs = ['lag1', 'lag2', 'lag3'].map((n) => {
      const d = join(tmp, n);
      mkdirSync(join(d, '.vercel'), { recursive: true });
      writeFileSync(join(d, '.vercel', 'project.json'), `{"projectId":"prj_${n}","orgId":"team_1"}`);
      return d;
    });
    const started = Date.now();
    blocks(dirs.map((d) => `vercel deploy --cwd ${d}`).join('; '), inLinked, /could not read/);
    const took = Date.now() - started;
    assert.ok(took > 25_000 && took < 36_000, `took ${took} ms`);
  });
  test('Vercel lookups stop well inside the hook timeout, and a slow one blocks', () => {
    const slow = join(tmp, 'slow');
    mkdirSync(join(slow, '.vercel'), { recursive: true });
    writeFileSync(join(slow, '.vercel', 'project.json'), '{"projectId":"prj_slow","orgId":"team_1"}');
    const started = Date.now();
    blocks('vercel deploy; vercel deploy --cwd . ; vercel deploy ./', { cwd: slow }, /could not read/);
    assert.ok(Date.now() - started < 40_000, `took ${Date.now() - started} ms`);
  });
  test('a command name from a variable, substitution or escape code in a vercel line is blocked', () => {
    blocks('V=vercel; $V deploy', inLinked, /plain name/);
    blocks("$'\\x76ercel' deploy", inLinked, /plain name/);
    blocks('`which vercel` deploy', inLinked, /plain name/);
    allows('"$NODE" build.js', inLinked);
    allows('\\ls -la', inLinked);
    blocks('x=ver; ${x}cel deploy --prod', inLinked, /plain name/);
    blocks("a=$(printf '\\x76ercel'); $a deploy --prod", inLinked, /plain name/);
    allows('"$HOME/bin/tool" --version', inLinked);
    blocks('read x; $x deploy', inLinked, /plain name/);
    blocks('eval "$(cat .env.deploy)"; vercel deploy', inLinked, /VERCEL_PROJECT_ID or VERCEL_ORG_ID/);
    allows('ROOT=$(git rev-parse --show-toplevel); $ROOT/scripts/test.sh', inLinked);
    allows('BIN=./node_modules/.bin; $BIN/eslint .', inLinked);
    allows('PY=python3; $PY x.py', inLinked);
    allows('make CC=clang && $CC -v', inLinked);
    blocks('x=VER; ${x,,}cel deploy --prod', inLinked, /plain name/);
    blocks('set -- ver; ${1}cel deploy --prod', inLinked, /plain name/);
    allows('set -euo pipefail; npm test', inLinked);
    blocks("x=vxrcel; ${x/x/e} deploy --prod", inLinked, /plain name/);
    blocks("x=ver; ${x}cel deploy --prod; x=foo", inLinked, /plain name/);
    blocks("x=ver; ${UNSET}${x}cel deploy --prod", inLinked, /plain name/);
    allows("$CC -DDEBUG=1 main.c", inLinked);
    allows("$PYTHON -m pytest --maxfail=1", inLinked);
    allows("NODE_ENV=test $NPM test", inLinked);
    allows("git log --format=%H; $PAGER x", inLinked);
  });
  test('false positives: reads, linked previews and unrelated text pass', () => {
    allows('vercel ls');
    allows('vercel list');
    allows('vercel inspect x-abc.vercel.app');
    allows('vercel logs x-abc.vercel.app');
    allows('vercel whoami');
    allows('vercel env ls', inLinked);
    allows('vercel --version');
    allows('vercel deploy --help', { cwd: join(tmp, 'plain') });
    allows('vercel alias ls');
    allows('vercel alias rm my.example.com');
    allows('vercel domains ls');
    allows('vercel domains inspect my.example.com');
    allows('vercel deploy', inLinked);
    allows('vercel', inLinked);
    allows('vercel deploy --yes --token abc', inLinked);
    allows('vercel deploy --prebuilt --meta note=prod', inLinked);
    allows(`vercel deploy ${linked}`, { cwd: join(tmp, 'plain') });
    allows(`vercel deploy --cwd ${linked}`, { cwd: join(tmp, 'plain') });
    allows(`cd ${linked} && npx vercel`, { cwd: join(tmp, 'plain') });
    allows('npm install vercel', { cwd: join(tmp, 'plain') });
    allows('npm run build', { cwd: join(tmp, 'plain') });
    allows('echo "run vercel --prod later" && ls');
    allows("git commit -m 'vercel deploy --prod'");
    allows(`git commit -m "$(cat <<'EOF'\nDocs: vercel --prod needs the owner\nEOF\n)"`);
  });
});

describe('fails open', () => {
  test('bad input lets the command run', () => {
    assert.equal(hook('', { stdin: 'not json' }), null);
    assert.equal(hook('', { stdin: '' }), null);
    assert.equal(hook('', { stdin: JSON.stringify({ tool_name: 'Bash', tool_input: {} }) }), null);
    assert.equal(hook('', { stdin: JSON.stringify({ tool_name: 'Read', tool_input: { command: 'git push upstream' } }) }), null);
  });
  test('an error inside the hook lets the command run', async () => {
    const { main } = await import(__u(HOOK));
    let wrote = '';
    const broken = { originUrl: () => { throw new Error('boom'); }, config: () => { throw new Error('boom'); }, branch: () => { throw new Error('boom'); }, prCheck: () => { throw new Error('boom'); } };
    main(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'gh pr view 1' }, cwd: repo }), broken, (s) => (wrote += s));
    main(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: repo }), broken, (s) => (wrote += s));
    assert.equal(wrote, '');
  });
  test('commands without git or gh are fast', () => {
    const t = Date.now();
    allows('ls -la && npm test');
    assert.ok(Date.now() - t < 1500, 'well under a second plus node startup');
  });
});

describe('spending', () => {
  const SPEND = /HARNESS_OWNER_SPEND=1/;
  test('vercel commands that buy, upgrade or create a paid resource are blocked', () => {
    for (const cmd of [
      'vercel buy pro',
      'vercel buy credits v0 100',
      'vercel buy addon observability-plus',
      'vercel teams create acme',
      'vercel organizations teams create acme',
      'vercel organization teams add acme',
      'vercel storage create my-blob',
      'vercel blob create-store my-blob',
      'vercel integration add neon',
      'vercel integration update neon --billing-plan x',
      'vercel integration accept-terms neon',
      'vercel install neon',
      'vercel i neon',
      'vercel domains buy example.com',
      'vercel domain renew example.com',
      'vercel domains transfer-in example.com',
      'vercel project observability enable',
      'vercel project speed-insights',
      'vercel project priority enable',
      'vercel team create acme',
      'vercel domains auto-renew enable example.com',
      'vercel ir create-threshold r 1 2 3',
      'vercel integration-resource create-threshold r 1 2 3',
      'vercel integration resource create-threshold r 1 2 3',
      'vercel project speed-insights --json',
      'vercel project speed-insights my-project',
      'npx vercel buy pro',
      'sh -c "vercel buy pro"',
    ]) blocks(cmd, {}, SPEND);
  });
  test('setting or removing a Spend Management budget is blocked, with a message naming the owner', () => {
    for (const cmd of [
      'vercel billing budgets set --amount 5',
      'vercel billing budgets remove',
      'vercel billing budgets remove --project x',
      'vercel ai-gateway budgets set team',
      'vercel ai-gateway budgets remove project x',
      'npx vercel billing budgets set',
    ]) blocks(cmd, {}, /budget.*owner's Spend Management cap.*owner or the hub.*HARNESS_OWNER_SPEND=1/);
    allows('HARNESS_OWNER_SPEND=1 vercel billing budgets set --amount 5');
    allows('vercel ai-gateway budgets list');
    allows('vercel ai-gateway budgets inspect team');
    allows('vercel billing budgets list');
  });
  test('the block says what, why and how to proceed', () => {
    blocks('vercel buy pro', {}, /\$0 beyond their subscription.*no card on file.*ask the owner in chat.*HARNESS_OWNER_SPEND=1 on that one command/);
  });
  test('reads, downgrades and spending caps are not blocked', () => {
    for (const cmd of [
      'vercel billing overview',
      'vercel billing usage',
      'vercel billing budgets set --help',
      'vercel billing budgets inspect',
      'vercel storage list',
      'vercel blob list-stores',
      'vercel integration list',
      'vercel teams list',
      'vercel domains list',
      'vercel domains buy --help',
      'vercel project observability disable',
      'vercel project speed-insights disable',
      'vercel project speed-insights --disable',
      'vercel project observability',
      'vercel project observability --json',
      'vercel project priority',
      'vercel domains auto-renew disable example.com',
      'vercel ir inspect r',
      'vercel ir connect r',
      'vercel upgrade --dry-run',
      'vercel pricing',
    ]) allows(cmd);
  });
  test('HARNESS_OWNER_SPEND=1 inline lets one command through, like go-live', () => {
    allows('HARNESS_OWNER_SPEND=1 vercel buy pro');
    allows('env HARNESS_OWNER_SPEND=1 vercel teams create acme');
    allows('HARNESS_OWNER_SPEND=1 vercel team create x');
    allows('HARNESS_OWNER_SPEND=1 sh -c "vercel storage create x"');
    allows('HARNESS_OWNER_SPEND=1 npx vercel buy pro');
    blocks('export HARNESS_OWNER_SPEND=1; vercel buy pro', {}, SPEND);
    blocks('HARNESS_OWNER_SPEND=1 true && vercel buy pro', {}, SPEND);
    blocks('HARNESS_OWNER_SPEND=0 vercel buy pro', {}, SPEND);
    blocks('HARNESS_OWNER_GO_LIVE=1 vercel buy pro', {}, SPEND);
  });
  test('spend counts only when set inline, never from the hook shell', () => {
    const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'vercel buy pro' }, cwd: repo });
    const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env: { ...process.env, HARNESS_OWNER_SPEND: '1', VERCEL_BIN: fakeVercel, HOME: tmp } });
    assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, SPEND);
  });
  test('gh api writes to billing settings are blocked; reads and other writes are not', () => {
    blocks('gh api -X POST /organizations/acme/settings/billing/budgets -f x=1', {}, SPEND);
    blocks('gh api --method PATCH /organizations/acme/settings/billing/budgets/1', {}, SPEND);
    blocks('gh api --method=DELETE /organizations/acme/settings/billing/budgets/1', {}, SPEND);
    blocks('gh api /organizations/acme/settings/billing/budgets -f amount=5', {}, SPEND);
    blocks('gh -R acme/widgets api -XPOST /orgs/acme/settings/billing/x', {}, SPEND);
    allows('gh api /users/me/settings/billing/actions');
    allows('gh api --method GET /organizations/acme/settings/billing/budgets -f per_page=5');
    allows('gh api repos/acme/widgets/issues -f title=x');
    allows('HARNESS_OWNER_SPEND=1 gh api -X POST /organizations/acme/settings/billing/budgets -f x=1');
  });
});

describe('go-live readiness', () => {
  const registry = () => loadRegistry(join(ROOT, 'test', 'fixtures', 'go-live-registry.json'));
  const fsNone = { exists: () => false, read: () => '' };
  const world = (over = {}) => ({
    ...realDeps,
    linked: () => true,
    vercelProject: () => ({ name: 'x', protected: true, hasProduction: false }),
    goLiveReady: (folder, args) => goLiveVerdict(registry(), folder, fsNone, args),
    ...over,
  });
  const lumen = () => registry().find((p) => p.id === 'lumen-ops').checkouts[0];
  const GO = 'HARNESS_OWNER_GO_LIVE=1 vercel deploy --prod';

  test('Lumen Ops (real data, not live) is blocked with the go-live flag until ready passes', () => {
    const reason = decide(GO, lumen(), world());
    assert.match(reason, /not ready/);
    assert.match(reason, /1 backup: no backup recorded/);
    assert.match(reason, /4 runbook: no runbook recorded/);
    assert.match(reason, /cos\.mjs ready lumen-ops/);
  });
  test('without the flag the usual owner-go-ahead message still comes first', () => {
    assert.match(decide('vercel deploy --prod', lumen(), world()), /Only the owner can approve that/);
  });
  test('the first deploy of a never-produced project and promote/alias are gated the same way', () => {
    assert.match(decide('HARNESS_OWNER_GO_LIVE=1 vercel deploy', lumen(), world()), /not ready/);
    assert.match(decide('HARNESS_OWNER_GO_LIVE=1 vercel promote https://x.vercel.app', lumen(), world()), /not ready/);
    assert.match(decide('HARNESS_OWNER_GO_LIVE=1 vercel alias set a b', lumen(), world()), /not ready/);
    assert.equal(decide('HARNESS_OWNER_GO_LIVE=1 vercel deploy', lumen(), world({ vercelProject: () => ({ name: 'x', protected: true, hasProduction: true }) })), null);
  });
  test('a --cwd or path argument naming the folder is the target', () => {
    assert.match(decide(`HARNESS_OWNER_GO_LIVE=1 vercel deploy --prod --cwd ${lumen()}`, tmp, world()), /not ready/);
  });
  test('the flag goes through once ready passes', () => {
    const ok = { project: { id: 'p', name: 'P' }, ok: true, lines: [] };
    assert.equal(decide(GO, lumen(), world({ goLiveReady: () => ok })), null);
  });
  test('live and unknown projects are report only, and unmapped folders are unchanged', () => {
    const projects = registry();
    for (const id of ['harbor-fleet', 'kite-tasks', 'mesa-sales', 'nova-hub']) {
      const folder = projects.find((p) => p.id === id).checkouts[0];
      assert.equal(goLiveVerdict(projects, folder, fsNone), null, id);
      assert.equal(decide(GO, folder, world()), null, id);
    }
    assert.equal(decide(GO, join(tmp, 'plain'), world()), null);
  });
  test('Orbit Pharma (real data, not live) is blocked too', () => {
    const folder = registry().find((p) => p.id === 'orbit-pharma').checkouts[0];
    assert.match(decide(GO, folder, world()), /Orbit Pharma/);
  });
  test('a failing registry lookup fails closed for the go-live segment', () => {
    let out = '';
    main(JSON.stringify({ tool_name: 'Bash', tool_input: { command: GO }, cwd: lumen() }), world({ goLiveReady: () => { throw new Error('boom'); } }), (s) => { out += s; });
    assert.match(out, /registry could not be read, so the harness cannot tell whether this project is ready: fix projects\.json/);
  });
  test('the fail-closed message carries the real error on one line', () => {
    const reason = decide(GO, lumen(), world({ goLiveReady: () => { throw new Error('Unexpected token } in JSON\n  at line 4'); } }));
    assert.match(reason, /registry could not be read.*\(Unexpected token \} in JSON at line 4\)?/);
    assert.ok(!reason.includes('\n'));
    const viaError = decide(GO, lumen(), world({ goLiveReady: () => ({ error: 'x' }) }));
    assert.match(viaError, /x/);
  });
  test('a failing registry never skips the other walls in the same command', () => {
    const broken = world({ goLiveReady: () => { throw new Error('boom'); }, prCheck: () => ({ code: 1, out: 'FAIL: checks', error: undefined }) });
    assert.match(decide(`HARNESS_OWNER_GO_LIVE=1 vercel --prod && gh pr merge 5 -R ${MINE}`, lumen(), broken), /registry could not be read/);
    assert.match(decide(`gh pr merge 5 -R ${MINE} && HARNESS_OWNER_GO_LIVE=1 vercel --prod`, lumen(), broken), /gh pr merge`/);
  });
  describe('every go-live subcommand maps its folder (--cwd honored) or the project named in the arguments', () => {
    const pharm = () => registry().find((p) => p.id === 'orbit-pharma').checkouts[0];
    const passing = () => {
      const list = registry().map((p) => (p.id === 'orbit-pharma' ? { ...p, ops: parseOps({ backup: { where: 'dump', lastRestoreTest: '2026-12-01' }, alerts: { errors: 'bot', uptime: 'check', testAlertReceivedOn: '2026-12-02' }, runbook: 'docs/runbook.md', live: 'no', realData: 'yes' }, 'x') } : p));
      const rb = readFileSync(join(ROOT, 'templates', 'runbook.md'), 'utf8');
      const fs = { exists: (f) => f === join(pharm(), 'docs/runbook.md'), read: () => rb };
      return world({ goLiveReady: (folder, args) => goLiveVerdict(list, folder, fs, args) });
    };
    const cmds = ['promote https://x.vercel.app', 'alias set https://x.vercel.app a.example.com', 'domains add a.example.com', 'redeploy https://x.vercel.app --prod', 'rollback', 'rolling-release start', 'git connect https://github.com/a/b'];
    for (const c of cmds) {
      test(`vercel --cwd <orbit-pharma> ${c.split(' ')[0]}`, () => {
        const cmd = `HARNESS_OWNER_GO_LIVE=1 vercel --cwd ${pharm()} ${c}`;
        assert.match(decide(cmd, join(tmp, 'plain'), world()), /Orbit Pharma.*not ready/);
        assert.equal(decide(cmd, join(tmp, 'plain'), passing()), null);
      });
    }
    test('a deployment URL naming the project, from an unmapped folder, requires ready', () => {
      const cmd = 'HARNESS_OWNER_GO_LIVE=1 vercel promote https://orbit-pharma-abc.vercel.app';
      assert.match(decide(cmd, join(tmp, 'plain'), world()), /Orbit Pharma/);
      assert.equal(decide(cmd, join(tmp, 'plain'), passing()), null);
    });
    test('an unmapped folder with an unrelated URL is unchanged, and so is a live project', () => {
      assert.equal(decide('HARNESS_OWNER_GO_LIVE=1 vercel promote https://other-abc.vercel.app', join(tmp, 'plain'), world()), null);
      const fleet = registry().find((p) => p.id === 'harbor-fleet').checkouts[0];
      assert.equal(decide(`HARNESS_OWNER_GO_LIVE=1 vercel --cwd ${fleet} promote https://x.vercel.app`, join(tmp, 'plain'), world()), null);
    });
    test('a live project folder does not hide a not-live project named in the arguments', () => {
      const fleet = registry().find((p) => p.id === 'harbor-fleet').checkouts[0];
      for (const c of ['promote https://orbit-pharma-abc.vercel.app', 'domains add orbit-pharma.example.com orbit-pharma', 'project resume lumen-ops', 'alias set lumen-ops-abc.vercel.app ops.example.com']) {
        const cmd = `HARNESS_OWNER_GO_LIVE=1 vercel --cwd ${fleet} ${c}`;
        assert.match(decide(cmd, join(tmp, 'plain'), world()) ?? '', /live with real data/);
      }
    });
    test('domains add and project resume name the project, so an unmapped folder still requires ready', () => {
      for (const c of ['domains add orbit-pharma.example.com orbit-pharma', 'project resume orbit-pharma']) {
        const cmd = `HARNESS_OWNER_GO_LIVE=1 vercel ${c}`;
        assert.match(decide(cmd, join(tmp, 'plain'), world()), /Orbit Pharma.*not ready/, c);
        assert.equal(decide(cmd, join(tmp, 'plain'), passing()), null, c);
      }
    });
    test('documented gap: a go-live command naming no project from an unmapped folder is not checked', () => {
      for (const c of ['promote dpl_abc', 'rollback', 'domains add a.example.com']) {
        assert.equal(decide(`HARNESS_OWNER_GO_LIVE=1 vercel ${c}`, join(tmp, 'plain'), world()), null, c);
      }
    });
    test('a differently cased path maps to the project (macOS disks ignore case)', { skip: process.platform !== 'darwin' }, () => {
      assert.match(decide(GO, pharm().toLowerCase(), world()), /Orbit Pharma/);
    });
  });
});

describe('gh or git as a command name from a variable', () => {
  const NAME = /command name built from/;
  test('is refused', () => {
    blocks('G=gh; $G pr merge 5 -R a/b', {}, NAME);
    blocks('G=git; $G push upstream main', {}, NAME);
    blocks('G=g; ${G}h pr merge 5', {}, NAME);
    blocks('$(which gh) pr merge 5 -R a/b', {}, NAME);
    blocks('`command -v git` push upstream main', {}, NAME);
    blocks('${G:-gh} pr merge 5', {}, NAME);
  });
  test('only the command word counts', () => {
    allows('git commit -m "$MSG"');
    allows('X=$(git rev-parse HEAD); echo $X');
    allows('G=gh; echo $G');
    allows('$(git rev-parse --show-toplevel)/bin/check');
    allows('PY=python3; $PY x.py');
  });
});

describe('gh api merges', () => {
  const USE = /gh pr merge/;
  test('REST and GraphQL merges are refused', () => {
    blocks('gh api -X PUT repos/acme/widgets/pulls/5/merge', {}, USE);
    blocks('gh api --method PUT /repos/acme/widgets/pulls/5/merge', {}, USE);
    blocks('gh api --method=put repos/{owner}/{repo}/pulls/$N/merge', {}, USE);
    blocks('gh api -XPUT https://api.github.com/repos/acme/widgets/pulls/5/merge', {}, USE);
    blocks('gh api repos/acme/widgets/pulls/5/merge -f merge_method=squash', {}, USE);
    blocks('gh api repos/acme/widgets/pulls/5/merge -fmerge_method=squash', {}, USE);
    blocks(`gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`, {}, USE);
    blocks(`Q='mutation { enablePullRequestAutoMerge }'; gh api graphql -f query="$Q"`, {}, USE);
    blocks('gh api graphql --input - <<EOF\n{"query":"mutation { mergePullRequest }"}\nEOF', {}, USE);
    writeFileSync(join(repo, 'm.graphql'), 'mutation { mergePullRequest }');
    blocks('gh api graphql -F query=@m.graphql', {}, USE);
    blocks('gh api graphql -F query=@missing.graphql', {}, /can't read/);
  });
  test('reads and other calls still run', () => {
    allows('gh api repos/acme/widgets/pulls/5/merge');
    allows('gh api repos/acme/widgets/pulls/5');
    allows(`gh api graphql -f query='query { viewer { login } }'`);
    allows('gh api repos/acme/widgets/pulls/5/comments -f body=merge');
    allows(`gh api graphql -f query='query($o: String!) { repositoryOwner(login: $o) { id } }' -f o=acme`);
  });
  test('a GraphQL query from stdin or a substitution is unreadable and refused', () => {
    blocks('cat q.json | gh api graphql --input -', {}, /can't read/);
    blocks('gh api graphql -F query=@-', {}, /can't read/);
    blocks('gh api graphql -f query="$(cat q.graphql)"', {}, /can't read/);
    blocks('gh api graphql -f query="`cat q.graphql`"', {}, /can't read/);
  });
});

describe('gh api writes to a public branch', () => {
  let live;
  const projects = [{ id: 'live', name: 'Live', checkouts: [], repos: ['acme/live'], public: { branches: ['main'] } }];
  const run = (cmd, cwd = live) => decide(cmd, cwd, { ...realDeps, registry: () => projects });
  const refused = (cmd) => assert.match(run(cmd) ?? '', /open a PR.*HARNESS_OWNER_PUSH=1/, `expected "${cmd}" to be blocked`);
  const runs = (cmd) => assert.equal(run(cmd), null, `expected "${cmd}" to run`);
  const commit = (repo, branch) => `-f query='mutation { createCommitOnBranch(input: {branch: {repositoryNameWithOwner: "${repo}", branchName: ${branch}}, message: {headline: "x"}, expectedHeadOid: "abc"}) { commit { oid } } }'`;
  before(() => {
    live = join(tmp, 'api-live');
    mkdirSync(live);
    sh(live, 'init', '-q', '-b', 'main');
    sh(live, 'remote', 'add', 'origin', 'https://github.com/acme/live.git');
    writeFileSync(join(live, 'to-main.json'), JSON.stringify({ message: 'x', content: 'eA==', branch: 'main' }));
    writeFileSync(join(live, 'to-feature.json'), JSON.stringify({ message: 'x', content: 'eA==', branch: 'feature' }));
  });

  test('merges, ref moves and file writes on the public branch are refused', () => {
    for (const cmd of [
      'gh api -X POST repos/acme/live/merges -f base=main -f head=feature', 'gh api repos/acme/live/merges -f base=main -f head=x',
      'gh api -X PATCH repos/acme/live/git/refs/heads/main -f sha=abc -F force=true', 'gh api -X DELETE /repos/acme/live/git/refs/heads/main',
      'gh api -XPATCH https://api.github.com/repos/acme/live/git/refs/heads/main -f sha=abc', 'gh api repos/acme/live/git/refs -f ref=refs/heads/main -f sha=abc',
      'gh api -X PUT repos/acme/live/contents/README.md -f message=x -f content=eA== -f branch=main', 'gh api -X PUT repos/{owner}/{repo}/contents/a.txt -f message=x -f content=eA== -f branch=main',
      'gh api -X PUT repos/acme/live/contents/a.txt --input to-main.json',
      `gh api graphql ${commit('acme/live', '"main"')}`, `gh api graphql -F b=main ${commit('acme/live', '$b')}`,
      `gh api graphql -f query='mutation { updateRef(input: {refId: "R_1", oid: "abc"}) { clientMutationId } }'`,
      `gh api graphql -f query='mutation { updateRefs(input: {repositoryId: "R_1", refUpdates: [{name: "refs/heads/main", afterOid: "abc"}]}) { clientMutationId } }'`,
    ]) refused(cmd);
  });
  test('a branch the wall can not read is refused', () => {
    for (const cmd of [
      'gh api repos/acme/live/merges -f base="$B" -f head=x', 'gh api -X PUT repos/acme/live/contents/a.txt -f message=x -f content=eA==',
      'gh api -X PUT repos/acme/live/contents/a.txt --input -', 'gh api -X PATCH repos/acme/live/git/refs/heads/$B -f sha=abc',
      'gh api -X PATCH repos/$R/git/refs/heads/main -f sha=abc', `gh api graphql ${commit('acme/live', '$b')}`,
    ]) refused(cmd);
  });
  test('reads, other branches, tags, unrelated repos and the owner flag still work', () => {
    for (const cmd of [
      'gh api repos/acme/live/git/refs/heads/main', 'gh api repos/acme/live/contents/README.md', 'gh api repos/acme/live/merges -f base=feature -f head=x',
      'gh api -X PATCH repos/acme/live/git/refs/heads/feature -f sha=abc', 'gh api repos/acme/live/git/refs -f ref=refs/tags/v1 -f sha=abc',
      'gh api -X PUT repos/acme/live/contents/a.txt -f message=x -f content=eA== -f branch=feature', 'gh api -X PUT repos/acme/live/contents/a.txt --input to-feature.json',
      'gh api -X PUT repos/acme/other/contents/a.txt -f message=x -f content=eA==', 'gh api -X PATCH repos/acme/other/git/refs/heads/main -f sha=abc',
      `gh api graphql ${commit('acme/other', '"main"')}`, `gh api graphql ${commit('acme/live', '"feature"')}`,
      'HARNESS_OWNER_PUSH=1 gh api -X PATCH repos/acme/live/git/refs/heads/main -f sha=abc',
      `HARNESS_OWNER_PUSH=1 gh api graphql -f query='mutation { updateRef(input: {refId: "R_1", oid: "abc"}) { clientMutationId } }'`,
    ]) runs(cmd);
  });
  test('a GraphQL variable hides the branch, whatever literal sits beside it', () => {
    writeFileSync(join(live, 'vars.json'), JSON.stringify({ query: 'mutation($i: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $i) { commit { oid } } }', variables: { i: { branch: { repositoryNameWithOwner: 'acme/live', branchName: 'main' } } } }));
    refused('gh api graphql --input vars.json');
    refused(`gh api graphql --input vars.json -f note='branchName: "feature"'`);
    refused(`gh api graphql -f query='mutation($u: [RefUpdate!]!) { updateRefs(input: {repositoryId: "R_1", refUpdates: $u}) { clientMutationId } } # name: "refs/heads/feature"'`);
  });
});

describe('git aliases, xargs and send-pack', () => {
  test('an alias is read before the remote is checked', () => {
    blocks('git -c alias.p=push p upstream main', {}, /upstream/);
    blocks('git config alias.p "push upstream" && git p main', {}, /upstream/);
    blocks('git config alias.p "$X" && git p origin main', {}, /can't read/);
    blocks('git config alias.$N push', {}, /can't read/);
    sh(repo, 'config', 'alias.up', 'push upstream');
    sh(repo, 'config', 'alias.sx', '!git push upstream main');
    try {
      blocks('git up main', {}, /upstream/);
      blocks('git sx', {}, /upstream/);
    } finally {
      sh(repo, 'config', '--unset', 'alias.up');
      sh(repo, 'config', '--unset', 'alias.sx');
    }
    allows('git -c alias.p=push p origin main');
    allows('git config alias.co checkout && git co main');
  });
  test('xargs adding arguments to git push or gh api, and git send-pack, are refused', () => {
    blocks('echo main | xargs git push origin', {}, /xargs/);
    blocks('git branch --show-current | xargs -I{} git push origin {}', {}, /xargs/);
    blocks('echo repos/a/b/merges | xargs gh api -X POST', {}, /xargs/);
    blocks(`git send-pack https://github.com/${MINE}.git main`, {}, /send-pack/);
  });
  test('xargs with other git and gh commands still runs', () => {
    allows('git ls-files -m | xargs git add');
    allows(`echo 5 | xargs gh pr view -R ${MINE}`);
  });
});

describe('git push to a public branch', () => {
  let live;
  let bare;
  const project = (extra) => ({ id: 'live', name: 'Live', checkouts: [live], repos: [], public: { branches: ['main'] }, ...extra });
  const run = (cmd, { cwd = live, projects = [project()] } = {}) => decide(cmd, cwd, { ...realDeps, registry: () => projects });
  const refused = (cmd, opts) => assert.match(run(cmd, opts) ?? '', /open a PR.*HARNESS_OWNER_PUSH=1/, `expected "${cmd}" to be blocked`);
  const runs = (cmd, opts) => assert.equal(run(cmd, opts), null, `expected "${cmd}" to run`);
  const checkout = (b) => sh(live, 'symbolic-ref', 'HEAD', `refs/heads/${b}`);
  before(() => {
    live = join(tmp, 'live');
    mkdirSync(live);
    sh(live, 'init', '-q', '-b', 'main');
    sh(live, 'remote', 'add', 'origin', 'https://github.com/acme/live.git');
    bare = join(tmp, 'elsewhere');
    mkdirSync(bare);
    sh(bare, 'init', '-q', '-b', 'main');
    sh(bare, 'remote', 'add', 'origin', 'git' + '@github.com:acme/live.git');
  });

  test('a line of more than 20 git, gh or vercel commands is too long to check, nested texts and scripts included', () => {
    const many = (n, c = 'git status') => Array(n).fill(c).join('; ');
    writeFileSync(join(tmp, 'many.sh'), many(11));
    assert.equal(run(`${many(18)}; echo x; ls; gh --version; vercel --version`), null);
    for (const cmd of [many(21), many(21, 'GH --version'), `${many(20)}; gh pr ready 2 -R acme/live`, `bash -c "${many(11)}"; ${many(10)}`, `bash ${join(tmp, 'many.sh')}; ${many(10)}`])
      assert.match(run(cmd) ?? 'allowed', /too long or too slow to check/, cmd.slice(-60));
  });

  test('a line at the command cap is allowed, or refused as too slow on a busy machine', () => {
    checkout('feature');
    assert.match(run(Array(20).fill('git push -n').join('; ')) ?? 'allowed', /^allowed$|too long or too slow to check/);
  });

  test('naming the public branch is refused', () => {
    checkout('feature');
    for (const cmd of [
      'git push origin main', 'git push origin HEAD:main', 'git push origin +x:refs/heads/main', 'git push -f origin x:heads/main',
      'git push origin :main', 'git push origin --delete main', 'git push origin feature main', 'git push --all', 'git push --mirror origin',
      'git push origin "refs/heads/*:refs/heads/*"', 'git push origin :', 'git push origin "$BRANCH"', 'git push --repo=origin HEAD:main',
      'git checkout main && git push', 'git switch main; git push origin HEAD', `cd /tmp && git -C ${live} push origin main`,
      'cd "$APP" && git push origin main', 'cd "$APP" && git push', 'bash -c "git push origin HEAD:main"',
      'export HARNESS_OWNER_PUSH=1; git push origin main', 'HARNESS_OWNER_PUSH=1 true && git push origin main',
    ]) refused(cmd);
  });
  test('a bare push or HEAD on the public branch is refused', () => {
    checkout('main');
    for (const cmd of ['git push', 'git push origin', 'git push origin HEAD', 'git push -u origin "$(git branch --show-current)"', 'git push --follow-tags']) refused(cmd);
  });
  test('words after a `!` alias are checked with it, as git appends them', () => {
    checkout('feature');
    refused("git -c alias.p='!git push origin' p HEAD:main");
    runs("git -c alias.p='!git push origin' p HEAD:feature");
    assert.match(run('git config alias.a1 "!git a2" && git config alias.a2 "!git a3" && git config alias.a3 "!git a4" && git config alias.a4 "!git push origin" && git a1 main') ?? '', /more than three levels deep/);
  });
  test('push.default and configured refspecs that reach the public branch are refused', () => {
    checkout('feature');
    sh(live, 'config', 'branch.feature.merge', 'refs/heads/main');
    refused('git -c push.default=upstream push');
    sh(live, 'config', 'remote.origin.push', 'refs/heads/feature:refs/heads/main');
    try {
      refused('git push');
    } finally {
      sh(live, 'config', '--unset', 'remote.origin.push');
      sh(live, 'config', '--unset', 'branch.feature.merge');
    }
  });
  test('other branches, tags and the owner flag still work', () => {
    checkout('feature');
    for (const cmd of [
      'git push', 'git push origin', 'git push -u origin HEAD', 'git push origin feature', 'git push origin main:backup',
      'git push --force-with-lease origin task/main-menu', 'git push origin tag v1', 'git push origin refs/tags/v1',
      'git push -u origin "$(git rev-parse --abbrev-ref HEAD)"', 'cd "$APP" && git push -u origin feature',
      'HARNESS_OWNER_PUSH=1 git push origin main', 'env HARNESS_OWNER_PUSH=1 git push --all', 'git commit -m "push origin main"',
    ]) runs(cmd);
    checkout('main');
    runs('git checkout -b fix && git push -u origin HEAD');
    runs('git switch feature && git push');
    runs('git push --tags');
  });
  test('the repo is found by origin, and the flag never opens another remote', () => {
    refused('git push origin main', { cwd: bare, projects: [project({ checkouts: [], repos: ['acme/live'] })] });
    assert.match(run('HARNESS_OWNER_PUSH=1 git push upstream main'), /"upstream" remote/);
  });
  test('no public branches means no change; no public block means the default branch; an unreadable registry guards main', () => {
    checkout('main');
    runs('git push origin main', { projects: [] });
    runs('git push --all', { projects: [project({ public: { branches: [] } })] });
    refused('git push origin main', { projects: [project({ public: null })] });
    const broken = () => {
      throw new Error('bad json');
    };
    assert.match(decide('git push origin main', live, { ...realDeps, registry: broken }), /HARNESS_OWNER_PUSH=1/);
    assert.equal(decide('git push origin feature', live, { ...realDeps, registry: broken }), null);
  });
  test('a git alias is read before the branch is checked', () => {
    checkout('feature');
    for (const cmd of ['git -c alias.p=push p origin main', "git -c alias.p='push origin' p main", 'git config alias.p push && git p origin main', 'git config set alias.p push; git p origin HEAD:main', 'git -c alias.q=p -c alias.p=push q origin main']) refused(cmd);
    sh(live, 'config', 'alias.ship', 'push origin HEAD:main');
    try {
      refused('git ship');
      refused(`cd / && git -C ${live} ship`);
    } finally {
      sh(live, 'config', '--unset', 'alias.ship');
    }
    runs('git -c alias.p=push p origin feature');
    runs('git -c alias.st=status st');
  });
  test('PowerShell: an assignment before the push, or a Set-Location before it, does not hide it', () => {
    checkout('feature');
    const ps = (cmd, cwd = live) => viaPs(cmd, cwd, { ...realDeps, registry: () => [project()] });
    for (const cmd of ['$null = git push origin main', '$r = git push origin main', '$r=git push origin main', '$r += git push origin main', '[string]$r = git push origin main']) {
      assert.match(ps(cmd) ?? '', /HARNESS_OWNER_PUSH=1/, cmd);
    }
    const outside = join(tmp, 'plain');
    for (const cmd of [`Set-Location ${live}; git push origin main`, `sl ${live}; git push origin HEAD:main`, `Push-Location ${live}; git push origin main`, `set-location -Path ${live}; git push origin main`, `Set-Location -LiteralPath:${live}; git push origin main`, `chdir ${live}; git push origin main`]) {
      assert.match(ps(cmd, outside) ?? '', /HARNESS_OWNER_PUSH=1/, cmd);
    }
    assert.equal(ps(`Set-Location ${live}; git push origin feature`, outside), null);
  });
  test('checking out an existing branch again before a bare push runs', () => {
    checkout('main');
    sh(live, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
    sh(live, 'branch', 'feature');
    runs('git checkout main && git pull && git checkout feature && git push');
    refused('git checkout feature && git checkout main && git push');
    refused('git checkout notes.txt && git push');
  });
});

describe('Git Bash folder words on Windows', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const spy = () => {
    const seen = new Set();
    const deps = {
      ...realDeps,
      originUrl: (dir) => (seen.add(dir), `https://github.com/${MINE}.git`),
      branch: (dir) => (seen.add(dir), 'feature'),
      config: () => null,
      linked: (dir) => (seen.add(dir), false),
    };
    return { seen, deps };
  };
  const folders = (cmd, cwd) => {
    const { seen, deps } = spy();
    const reason = decideRaw(cmd, cwd, deps);
    return { reason, seen: [...seen] };
  };

  test('cd and pushd read /c/... as C:\\...', () => {
    for (const cmd of [`cd /c/Users/me/proj && gh pr list -R ${MINE}`, `pushd /c/Users/me/proj && gh pr list -R ${MINE}`]) {
      assert.deepEqual(folders(cmd, 'D:\\elsewhere'), { reason: null, seen: ['C:\\Users\\me\\proj'] }, cmd);
    }
  });

  test('env -C and --cwd read /c/... as C:\\...', () => {
    assert.deepEqual(folders('env -C /c/Users/me/site vercel deploy', 'D:\\x').seen, ['C:\\Users\\me\\site']);
    assert.deepEqual(folders('vercel deploy --cwd /c/Users/me/site', 'D:\\x').seen, ['C:\\Users\\me\\site']);
  });

  test('git -C reads another drive letter, and a bare /d is its root', () => {
    assert.deepEqual(folders('git -C /d/work/app push', 'C:\\x'), { reason: null, seen: ['D:\\work\\app'] });
    assert.deepEqual(folders('cd /d && git push', 'C:\\x').seen, ['D:\\']);
  });

  test('~ is HOME and /tmp is the temp folder, as Git Bash has them', () => {
    const was = process.env.HOME;
    try {
      process.env.HOME = 'C:\\Users\\me';
      assert.deepEqual(folders('cd ~/proj && git push', 'D:\\x').seen, ['C:\\Users\\me\\proj']);
    } finally {
      process.env.HOME = was;
    }
    assert.deepEqual(folders('cd /tmp/x && git push', 'D:\\x').seen, [join(tmpdir(), 'x')]);
  });

  test('a relative word still joins the current folder', () => {
    assert.deepEqual(folders('cd sub && git push', 'C:\\work').seen, ['C:\\work\\sub']);
  });
});

describe('command names on Windows', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  test('case and a .exe, .cmd, .bat or .com ending do not hide gh or git', () => {
    for (const cmd of ['GIT push upstream main', 'git.exe push upstream main', 'Git.Cmd push upstream main', '"/c/Program Files/Git/cmd/git.exe" push upstream main', 'SUDO git push upstream main']) {
      assert.match(decide(cmd, repo) ?? '', /upstream/, cmd);
    }
    assert.match(decide('gh.exe pr list', repo) ?? '', /-R/);
    assert.match(decide('GH.EXE pr merge 5', repo) ?? '', /-R|pr-check/);
    assert.match(decide('Vercel.cmd deploy --prod', join(tmp, 'plain')) ?? '', /production|project/);
  });
  test('the same names still pass where the command is allowed', () => {
    assert.equal(decide('GIT push origin main', repo), null);
    assert.equal(decide(`gh.exe pr list -R ${MINE}`, repo), null);
  });
});

const viaMain = (tool, command, cwd = repo, deps = realDeps) => {
  let wrote = '';
  main(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd }), deps, (s) => (wrote += s));
  return wrote ? JSON.parse(wrote).hookSpecificOutput.permissionDecisionReason : null;
};
const viaPs = (command, cwd, deps) => viaMain('PowerShell', command, cwd, deps);
const viaBash = (command, cwd, deps) => viaMain('Bash', bash(command), cwd, deps);

describe('PowerShell commands', () => {
  test('the PowerShell tool is checked like Bash', () => {
    assert.match(viaPs('git push upstream main') ?? '', /upstream/);
    assert.match(viaPs(`cd ${repo}; git push upstream main`) ?? '', /upstream/);
    assert.match(viaPs('Write-Output hi | Out-Null; git push upstream main') ?? '', /upstream/);
    assert.equal(viaPs('git push origin main'), null);
    assert.equal(viaMain('Read', 'git push upstream main'), null);
  });
  test('each rewrite of PowerShell text', () => {
    const rows = [
      ["git commit -m @'\ngit push upstream main\n'@", [['git', 'commit', '-m', 'git push upstream main']]],
      ['git commit -m @"\n$(git push upstream)\n"@', [['git', 'commit', '-m', '$(git push upstream)']]],
      ['git `\n  push upstream', [['git', 'push', 'upstream']]],
      ['git push `"up stream`"', [['git', 'push', '"up', 'stream"']]],
      ['Get-Content C:\\proj\\.env', [['Get-Content', 'C:/proj/.env']]],
      ["& 'C:\\Program Files\\Git\\cmd\\git.exe' status", [['C:/Program Files/Git/cmd/git.exe', 'status']]],
      ['. .\\setup.ps1', [['./setup.ps1']]],
      ["git commit -m 'it''s done'", [['git', 'commit', '-m', "it's done"]]],
      ['git commit -m "a `"b`" c"', [['git', 'commit', '-m', 'a "b" c']]],
      ['a; b | c && d || e\nf', [['a'], ['b'], ['c'], ['d'], ['e'], ['f']]],
      ['ls <# git push upstream #> x', [['ls', 'x']]],
      ["ls # don't\ngit status", [['ls'], ['git', 'status']]],
      ['Get-ChildItem | ForEach-Object { git push upstream }', [['Get-ChildItem'], ['ForEach-Object'], ['git', 'push', 'upstream']]],
      ['$x = $(git push upstream)', [[':', '$x', '=', '$(git push upstream)'], ['('], ['git', 'push', 'upstream'], [')']]],
      ['echo "x $(git push upstream) y"', [['echo', 'x $(git push upstream) y'], ['('], ['git', 'push', 'upstream'], [')']]],
    ];
    for (const [ps, words] of rows) assert.deepEqual(splitCommands(fromPowerShell(ps)), words, ps);
  });
  test('the call operator on a .exe path (Windows reads git.exe as git)', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
    assert.match(viaPs('& git.exe push upstream main') ?? '', /upstream/);
    assert.match(viaPs("& 'C:\\Program Files\\Git\\cmd\\git.exe' push upstream main") ?? '', /upstream/);
  });
  test('the call operator, here-strings and comments', () => {
    assert.match(viaPs('& git push upstream main') ?? '', /upstream/);
    assert.equal(viaPs("git commit -m @'\nWhy: git push upstream main was wrong.\n'@"), null);
    assert.equal(viaPs('git commit -m @"\nnot git push upstream\n"@; git push origin HEAD'), null);
    assert.equal(viaPs('$env:FOO = \'x\'; node script.mjs'), null);
    assert.equal(viaPs('Get-ChildItem'), null);
    assert.equal(viaPs('Get-Content README.md | Select-Object -First 5'), null);
  });
  test('an error inside the hook lets a PowerShell command run', () => {
    const broken = { originUrl: () => { throw new Error('boom'); }, config: () => { throw new Error('boom'); }, branch: () => { throw new Error('boom'); } };
    assert.equal(viaPs('git push', repo, broken), null);
    assert.equal(viaPs('gh pr view 1', repo, broken), null);
  });
  test('odd text never throws', () => {
    for (const t of ["'open", '"open', '@\'', '$(', '`', '<# x', '{', 'a & & b', '"$(x"']) assert.equal(typeof fromPowerShell(t), 'string', t);
  });
});

describe('Windows shells that take a command string', () => {
  test('cmd /c, powershell -Command and pwsh -c are read like sh -c', () => {
    for (const cmd of ['cmd /c "git push upstream main"', 'cmd //c "git push upstream main"', 'cmd /C git push upstream main', 'cmd /k "cd sub & git push upstream"', 'powershell -Command "git push upstream main"', 'powershell -NoProfile -c "git push upstream main"', 'pwsh -NoLogo -command "& git push upstream main"', 'powershell -ExecutionPolicy Bypass git push upstream main', 'powershell /Command git push upstream main']) {
      assert.match(viaBash(cmd) ?? '', /upstream/, `Bash: ${cmd}`);
      assert.match(viaPs(cmd) ?? '', /upstream/, `PowerShell: ${cmd}`);
    }
  });
  test('cmd.exe and powershell.exe are the same shells (Windows reads a .exe name as the program)', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
    for (const cmd of ['cmd.exe /C git push upstream main', 'powershell.exe -NoProfile -c "git push upstream main"', 'pwsh.exe -c "git push upstream main"']) {
      assert.match(viaBash(cmd) ?? '', /upstream/, `Bash: ${cmd}`);
      assert.match(viaPs(cmd) ?? '', /upstream/, `PowerShell: ${cmd}`);
    }
  });
  test('-EncodedCommand is refused: the wall can not read it', () => {
    for (const cmd of ['powershell -EncodedCommand ZwBpAHQA', 'pwsh -enc ZwBpAHQA', 'powershell -e ZwBpAHQA', 'powershell -ec ZwBpAHQA']) {
      assert.match(viaBash(cmd) ?? '', /EncodedCommand/, cmd);
      assert.match(viaPs(cmd) ?? '', /EncodedCommand/, cmd);
    }
  });
  test('allowed text inside them still runs', () => {
    for (const cmd of ['cmd /c "git status"', 'powershell -Command "Get-ChildItem"', 'pwsh -File build.ps1', 'pwsh -ExecutionPolicy Bypass -File x.ps1', 'powershell -NoProfile', 'cmd /c dir']) {
      assert.equal(viaBash(cmd), null, `Bash: ${cmd}`);
      assert.equal(viaPs(cmd), null, `PowerShell: ${cmd}`);
    }
  });
});

const ruleDeps = {
  ...realDeps,
  pathExists: (dir, p) => ['f', 'src', 'sub', 'README.md'].includes(p),
  isRef: (dir, name) => ['main', 'feature', 'HEAD', 'origin/main', 'sub-branch'].includes(name),
  branch: () => 'feature',
  branchExists: (dir, name) => ['main', 'feature'].includes(name),
  config: (dir, key) => ({ 'alias.nuke': 'reset --hard', 'alias.wipe': '!git clean -fd', 'alias.co': 'checkout' })[key] ?? null,
};
const RULE8 = /^Harness wall \(walls\.mjs\): Rule 8: /;
const WIN = process.platform === 'win32';

describe('rule 8: git commands that throw away work', () => {
  const DISCARDS = ['reset --hard', 'reset --hard HEAD~1', 'clean -fd', 'clean -n', 'checkout -- f', 'checkout .', 'checkout HEAD f', 'restore f', 'restore --staged .', 'stash drop', 'stash drop stash@{0}'];
  const FORMS = [
    { bash: (x) => `git ${x}`, ps: (x) => `git ${x}` },
    { bash: (x) => `git -C sub ${x}`, ps: (x) => `git -C sub ${x}` },
    { bash: (x) => `git -c core.pager=cat ${x}`, ps: (x) => `git -c core.pager=cat ${x}` },
    { bash: (x) => `git --no-pager ${x}`, ps: (x) => `git --no-pager ${x}` },
    { bash: (x) => `GIT_TRACE=0 git ${x}`, ps: (x) => `$env:GIT_TRACE = '0'; git ${x}` },
    { bash: (x) => `env GIT_TRACE=0 git ${x}`, ps: (x) => `& git ${x}` },
    { bash: (x) => `sh -c "git ${x}"`, ps: (x) => `bash -c "git ${x}"` },
    { bash: (x) => `cmd //c "git ${x}"`, ps: (x) => `cmd /c "git ${x}"` },
    { bash: (x) => `powershell -Command "git ${x}"`, ps: (x) => `pwsh -NoProfile -c "git ${x}"` },
    { bash: (x) => `cd sub && git ${x}`, ps: (x) => `cd sub; git ${x}` },
    { bash: (x) => `cd sub; git ${x}`, ps: (x) => `Set-Location sub\ngit ${x}` },
    ...(WIN ? [{ bash: (x) => `git.exe ${x}`, ps: (x) => `& git.exe ${x}` }, { bash: (x) => `GIT ${x}`, ps: (x) => `& 'C:\\Program Files\\Git\\cmd\\git.exe' ${x}` }] : []),
  ];
  test('each command is denied in every form, in Bash and in PowerShell', () => {
    for (const x of DISCARDS) {
      for (const form of FORMS) {
        assert.match(viaBash(form.bash(x), repo, ruleDeps) ?? '', RULE8, `Bash: ${form.bash(x)}`);
        assert.match(viaPs(form.ps(x), repo, ruleDeps) ?? '', RULE8, `PowerShell: ${form.ps(x)}`);
      }
    }
  });
  test('git aliases are read first', () => {
    for (const cmd of ["git -c alias.n='reset --hard' n", 'git nuke', 'git wipe', 'git co -- f', 'git config alias.z "clean -fdx" && git z']) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE8, `Bash: ${cmd}`);
      assert.match(viaPs(cmd.replace('&&', ';'), repo, ruleDeps) ?? '', RULE8, `PowerShell: ${cmd}`);
    }
  });
  test('checkout that names paths is denied; a branch switch is not', () => {
    for (const cmd of ['git checkout src', 'git checkout "*.js"', 'git checkout main src', 'git checkout --pathspec-from-file=list.txt', 'git checkout -q -- f', 'git ls-files -m | xargs git checkout --', 'git ls-files -m | xargs git checkout HEAD']) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
    }
    for (const cmd of ['git checkout main', 'git checkout -', 'git checkout feature', 'git checkout sub-branch', 'git checkout -b x origin/main', 'git checkout -B x main', 'git checkout --track origin/main', 'git checkout -t origin/main', 'git checkout --detach main', 'git checkout HEAD~1', 'git checkout --orphan gh-pages', 'git checkout main --', 'git checkout -p', 'git checkout -p -- f']) {
      assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
    }
  });
  test('a conflict form of checkout is allowed only when every named path is an unmerged file', () => {
    const fUnmerged = { ...ruleDeps, unmergedFiles: (dir, paths) => ['f', 'sub/g'].filter((u) => paths.some((p) => p === '.' || p.replace(/^\.\//, '') === u)) };
    for (const cmd of ['git checkout --ours -- f', 'git checkout --theirs f', 'git checkout --merge -- f', 'git checkout --conflict=diff3 f', 'git checkout --theirs ./f sub/g']) {
      assert.equal(viaBash(cmd, repo, fUnmerged), null, cmd);
      assert.match(viaBash(cmd, repo, { ...ruleDeps, unmergedFiles: () => [] }) ?? '', RULE8, cmd);
      assert.match(viaBash(cmd, repo, { ...ruleDeps, unmergedFiles: () => null }) ?? '', RULE8, `git fails: ${cmd}`);
    }
    assert.match(viaBash('git checkout --theirs "h[1].txt"', repo, { ...ruleDeps, unmergedFiles: () => ['h[1].txt'] }) ?? '', RULE8, 'git reads the path as a glob');
    for (const cmd of ['git checkout --theirs .', 'git checkout --ours -- src', 'git checkout --theirs "*.js"', 'git checkout --theirs f README.md']) {
      assert.match(viaBash(cmd, repo, fUnmerged) ?? '', /name each conflicted file/, cmd);
    }
  });
  test('a path that is also a ref is a branch switch; real git answers the question', () => {
    const pathAndRef = { ...ruleDeps, pathExists: () => true, isRef: (dir, n) => n === 'main' };
    assert.equal(viaBash('git checkout main', repo, pathAndRef), null);
    assert.match(viaBash('git checkout docs', repo, pathAndRef) ?? '', RULE8);
    assert.match(viaBash('git checkout sub', repo) ?? '', RULE8);
    assert.equal(viaBash('git checkout no-such-thing', repo), null);
  });
  test('the deny says what, why and a safe next step, with no override', () => {
    const reason = viaBash('git reset --hard', repo, ruleDeps);
    assert.match(reason, /`git reset --hard`/);
    assert.match(reason, /uncommitted/);
    assert.match(reason, /git stash/);
    assert.match(reason, /owner runs it in their own terminal/);
    assert.doesNotMatch(reason, /HARNESS_/);
    assert.match(viaBash('HARNESS_OWNER_PUSH=1 HARNESS_OWNER_GO_LIVE=1 git reset --hard', repo, ruleDeps) ?? '', RULE8);
    assert.match(viaBash('git stash drop', repo, ruleDeps), /git stash list/);
    assert.match(viaBash('git clean -fd', repo, ruleDeps), /git stash -u/);
  });
});

const RULE9 = /^Harness wall \(walls\.mjs\): Rule 9: /;

describe('rule 9: printing a secret env file', () => {
  const FILES = ['.env', 'sub/.env.local', '/c/proj/.env', '.env.production', '.ENV.Dev'];
  test('each reader prints a secret env file: denied in Bash', () => {
    for (const f of FILES) {
      for (const cmd of [`cat ${f}`, `head -n 3 ${f}`, `tail ${f}`, `grep KEY ${f}`, `rg KEY ${f}`, `sed -n 1p ${f}`, `awk 1 ${f}`, `base64 ${f}`, `type ${f}`, `findstr KEY ${f}`, `sort < ${f}`, `sudo cat ${f}`, `bash -c "cat ${f}"`, `cmd //c "type ${f}"`, `cd sub && less ${f}`, `grep --file=${f} x`]) {
        assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
      }
    }
  });
  test('each reader prints a secret env file: denied in PowerShell', () => {
    for (const f of ['.env', 'sub\\.env.local', 'C:\\proj\\.env', '.\\.env.staging']) {
      for (const cmd of [`Get-Content ${f}`, `gc ${f}`, `Get-Content -Path ${f}`, `Get-Content -Path:${f}`, `Select-String KEY ${f}`, `sls -Pattern KEY -Path ${f}`, `cat ${f}`, `type ${f}`, `GET-CONTENT '${f}'`, `& cmd /c "type ${f}"`, `powershell -Command "Get-Content ${f}"`]) {
        assert.match(viaPs(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
      }
    }
  });
  test('the deny names the file and a safe next step', () => {
    const reason = viaBash('cat .env', repo, ruleDeps);
    assert.match(reason, /`cat \.env`/);
    assert.match(reason, /\.env\.example/);
    assert.match(reason, /owner runs it in their own terminal/);
  });
  test('another wall on the same line keeps its own reason', () => {
    assert.match(viaBash('cat .env && git push upstream main', repo, ruleDeps) ?? '', /upstream/);
  });
  test('example files, loading, copying and writes are allowed', () => {
    for (const cmd of ['cat .env.example', 'cat .env.sample', 'head .env.local.example', 'cat .env.template', 'cat config/.env.dist', 'cat .envrc', 'cat env.txt', 'source .env', '. ./.env', 'cp .env.example .env', 'ls -la .env', 'echo X=1 >> .env', 'sed -i s/a/b/ .env', 'docker compose --env-file .env up', 'test -f .env', 'git add .env.example', 'cat <<EOF > .env\nA=1\nEOF']) {
      assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
    }
  });
});

describe('must stay allowed (the design list, both tools)', () => {
  const BOTH = ['git status', 'git checkout main', 'git checkout -b x origin/main', 'git switch x', 'git reset HEAD~1', 'git reset --soft HEAD~1', 'git stash', 'git stash pop', 'git stash list', 'git commit -m "undo git reset --hard"', 'cat .env.example', 'cp .env.example .env', 'docker compose --env-file .env up', 'test -f .env'];
  test('in Bash', () => {
    for (const cmd of [...BOTH, "git commit -m \"$(cat <<'EOF'\ngit clean -fd\nEOF\n)\""]) assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
  });
  test('in PowerShell', () => {
    for (const cmd of [...BOTH, 'Get-ChildItem', 'Get-Content README.md | Select-Object -First 5', "$env:FOO = 'x'; node script.mjs", "git commit -m @'\nTidy the tree\n\ngit clean -fd\ngit reset --hard\n'@", 'git commit -m @"\nRead .env.example\ncat .env\n"@']) {
      assert.equal(viaPs(cmd, repo, ruleDeps), null, cmd);
    }
  });
});

describe('the walls review fixes', () => {
  const noPrCheck = { ...ruleDeps, prCheck: () => ({ code: 1, out: 'FAIL checks are not green' }) };
  test('PowerShell: a statement that starts with a variable is an expression, and a called variable is still a command name', () => {
    for (const cmd of ['for ($i = 0; $i -lt 3; $i++) { Write-Output $i }', '$n = 1; $n -gt 0', '$files = Get-ChildItem; $files.Count -gt 0', '${env:X} -eq 1', '$i++']) {
      assert.equal(viaPs(cmd, repo, ruleDeps), null, cmd);
    }
    assert.match(viaPs('for ($i = 0; $i -lt 3; $i++) { git reset --hard }', repo, ruleDeps) ?? '', RULE8);
    assert.match(viaPs('$x | git restore .', repo, ruleDeps) ?? '', RULE8);
    for (const cmd of ["$g='git'; & $g reset --hard", "$g='git'; . $g reset --hard"]) {
      assert.match(viaPs(cmd, repo, ruleDeps) ?? '', /a command name built from a variable/, cmd);
    }
  });
  test('PowerShell: an assignment target before a command does not hide the command', () => {
    for (const cmd of ['$r = git reset --hard', '$null = git reset --hard', '$r=git reset --hard', '$r += git reset --hard', '[string]$r = git reset --hard', '[System.Collections.Generic.List[string]]$r = git reset --hard', '$a, $b = git reset --hard', '$env:X = git reset --hard', '$script:x = git reset --hard', '${x} = git reset --hard', '$h.key = git reset --hard', '$x ??= git reset --hard', '$x = & git reset --hard', 'git status; $r = git reset --hard', 'if ($true) { $r = git reset --hard }']) {
      assert.match(viaPs(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
    }
    assert.match(viaPs('$r = Get-Content .env', repo, ruleDeps) ?? '', RULE9);
    assert.match(viaPs('$r = git push upstream main') ?? '', /upstream/);
    assert.match(viaPs(`$pr = gh pr create -R someone/else --fill`) ?? '', /someone\/else/);
    for (const cmd of [`$r = gh pr merge 1 -R ${MINE} --squash`, `$r=gh pr merge 1 -R ${MINE}`, `[string]$r = gh pr merge 1 -R ${MINE}`]) {
      assert.ok(viaPs(cmd, repo, noPrCheck), cmd);
    }
  });
  test('PowerShell: a backtick after the assignment, and a hashtable key, do not hide the command', () => {
    for (const cmd of ['$x = `\ngit reset --hard', '$x = `\r\n  git reset --hard', '$x = `git reset --hard', '$h = @{ a = git reset --hard }', '$h = @{a=git reset --hard}', '[string] [int[]]$r = git reset --hard']) {
      assert.match(viaPs(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
    }
    for (const cmd of ["$h = @{ a = 1; b = 'x' }", '[string]$r = 5', "[IO.File]::Exists('a')"]) assert.equal(viaPs(cmd, repo, ruleDeps), null, cmd);
  });
  test('PowerShell: type literals before a command are read fast and do not hide the rest of the line', () => {
    const t = Date.now();
    assert.match(viaPs(`${'[a]'.repeat(40)}x; git push upstream main`) ?? '', /upstream/);
    assert.ok(Date.now() - t < 1000, `took ${Date.now() - t} ms`);
  });
  test('no worst-case text makes one call take more than 1 second, and none throws', () => {
    const runs = ['*', '?', '[a]', '{a,b}', '$(', '"', "'", '`', ';', '|', '('];
    const cases = [];
    for (const run of runs) for (const n of [10, 100, 2000]) for (const at of ['', 'cat ', '$x = ']) cases.push(at + run.repeat(n));
    cases.push(`echo ${'a'.repeat(20000)}`);
    for (const cmd of cases) {
      for (const [tool, text] of [['Bash', () => cmd], ['PowerShell', () => fromPowerShell(cmd)]]) {
        const t = Date.now();
        decideRaw(text(), repo, ruleDeps);
        const took = Date.now() - t;
        assert.ok(took < 1000, `${tool}: ${cmd.slice(0, 30)}... (${cmd.length} characters) took ${took} ms`);
      }
    }
  });
  test('PowerShell: an assignment of a value is not a command', () => {
    for (const cmd of ["$msg = 'git clean -fd'", '$msg = "git reset --hard"', '$env:FOO = "bar"', '$x = 5', '$x = -1', '$x = $true', '$files = Get-ChildItem', 'foreach ($f in $files) { git status }', 'if ($x -eq 1) { git status }', '$h = @{ a = 1; b = \'git reset --hard\' }', '@{ a = 1 }', 'git status 2>&1', "$m = @'\ngit clean -fd\n'@", 'git checkout main | Out-Null', '& git status', 'Get-ChildItem C:\\Users\\x | Select-Object Name']) {
      assert.equal(viaPs(cmd, repo, ruleDeps), null, cmd);
    }
  });
  test('Set-Location, sl, chdir, Push-Location and Pop-Location move the folder like cd, pushd and popd', () => {
    const outside = join(tmp, 'plain');
    for (const cmd of [`Set-Location ${repo}; git checkout sub`, `sl ${repo}; git checkout sub`, `SET-LOCATION -Path ${repo}; git checkout sub`, `Push-Location -LiteralPath ${repo}; git checkout sub`, `chdir ${repo}; git checkout sub`]) {
      assert.match(viaPs(cmd, outside) ?? '', RULE8, cmd);
    }
    assert.match(viaBash(`cd ${repo} && git checkout sub`, outside) ?? '', RULE8);
    assert.equal(viaPs(`Set-Location ${repo}; gh pr view 1 -R ${MINE}`, outside), null);
    assert.match(viaPs(`Set-Location ${repo}; gh pr view 1 -R someone/else`, outside) ?? '', /someone\/else/);
    assert.equal(viaPs(`Push-Location ${repo}; Pop-Location; git checkout sub`, outside), viaBash(`pushd ${repo}; popd; git checkout sub`, outside));
    assert.equal(viaPs(`Set-Location ${repo}; git checkout main`, outside), null);
  });
  test('git takes a prefix of --hard, so --h, --ha and --har are --hard', () => {
    for (const x of ['--h', '--ha', '--har', '--hard']) {
      assert.match(viaBash(`git reset ${x}`, repo, ruleDeps) ?? '', RULE8, x);
      assert.match(viaPs(`git reset ${x} HEAD~1`, repo, ruleDeps) ?? '', RULE8, x);
    }
    for (const cmd of ['git reset --soft HEAD~1', 'git reset HEAD~1', 'git reset --', 'git reset -- f']) assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
  });
  test('xargs input to git checkout counts as a path', () => {
    for (const cmd of ['echo src/app.js | xargs git checkout', 'echo src/app.js | xargs git checkout --', 'git diff --name-only | xargs git checkout -q']) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
      assert.match(viaPs(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
    }
    assert.equal(viaBash('echo x | xargs git checkout -b', repo, ruleDeps), null);
  });
  test('a checkout word with pathspec magic (a leading colon) is a path', () => {
    for (const cmd of ['git checkout :/src', 'git checkout :src/app.js', 'git checkout ":(top)src"']) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
      assert.match(viaPs(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
    }
  });
  test('a glob or brace word that can match a secret env file counts as one', () => {
    for (const w of ['.env*', '.e*', '.env{,}', './.env*', 'sub/.env.*', '.env.loc?l', '.[e]nv', '.*', '{.env,README.md}', '.env.prod*', '.env.?']) {
      assert.match(viaBash(`cat ${w}`, repo, ruleDeps) ?? '', RULE9, `cat ${w}`);
      assert.match(viaBash(`grep KEY ${w}`, repo, ruleDeps) ?? '', RULE9, `grep KEY ${w}`);
    }
    for (const w of ['.env*', '.e*', '.\\.env.*']) assert.match(viaPs(`Get-Content ${w}`, repo, ruleDeps) ?? '', RULE9, `Get-Content ${w}`);
    for (const cmd of ['cat *', 'cat *.md', 'cat src/*', 'cat .env.ex*', 'cat .env.example*', 'cat .env.sample{,}', 'cat .git*', 'cat .envrc*', 'ls .env*', 'cat x{a,b}']) {
      assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
    }
    assert.equal(viaPs('Get-Content .env.ex*', repo, ruleDeps), null);
  });
  test('a long glob or brace word is read fast and does not hide the rest of the line', () => {
    for (const cmd of [`cat .${'*'.repeat(40)}z; git push upstream main`, `cat ${'{a,b}'.repeat(30)}; git push upstream main`, `cat ${'{a,b}'.repeat(20000)}; git push upstream main`, `cat .en[v-[]${'*'.repeat(20)}; git push upstream main`]) {
      const t = Date.now();
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', /upstream/, cmd.slice(0, 40));
      assert.ok(Date.now() - t < 1000, `${cmd.slice(0, 40)} took ${Date.now() - t} ms`);
    }
    for (const w of [`.env${'{,}'.repeat(5000)}`, '.EN[A-Z]', '.e[m-o]v', '.env.[a-z]*']) assert.match(viaBash(`cat ${w}`, repo, ruleDeps) ?? '', RULE9, w.slice(0, 40));
    for (const w of ['.en[!v]', '.env.[0-9]x', `.${'*'.repeat(30)}q`]) assert.equal(viaBash(`cat ${w}`, repo, ruleDeps), null, w);
  });
  test('rule 9: a form that prints no file content is allowed', () => {
    for (const cmd of ['grep -q KEY .env', 'grep --quiet KEY .env', 'grep --silent KEY .env', 'grep -c KEY .env', 'grep --count KEY .env', 'grep -l KEY .env', 'grep --files-with-matches KEY .env', 'grep -qi key .env', 'grep -rl KEY .env', 'rg -q KEY .env', 'grep -c KEY < .env', 'grep -q KEY .env && echo yes', 'wc -l <.env', 'wc -l < sub/.env.local']) {
      assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
    }
    for (const cmd of ['Select-String -Path .env -Pattern KEY -Quiet', 'sls KEY .env -q', 'Select-String KEY .env -Quiet:$true', 'if (Select-String -Path .env -Pattern KEY -Quiet) { 1 }']) {
      assert.equal(viaPs(cmd, repo, ruleDeps), null, cmd);
    }
    for (const cmd of ['grep -e -q .env', 'grep -C 3 KEY .env', 'grep -A1 KEY .env', 'grep -m1 KEY .env', 'rg -e -l .env', 'grep KEY .env -- -q']) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
    }
    for (const cmd of ['Select-String KEY .env -CaseSensitive', 'Select-String -Path .env -Pattern KEY -Quiet:$false']) assert.match(viaPs(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
  });
  test('rule 9: \`< file\` is refused for every command, loops included, except wc and a grep or rg that prints nothing', () => {
    for (const cmd of ['while read l; do export "$l"; done < .env', 'while IFS== read -r k v; do export "$k=$v"; done < .env.local', 'while read l; do echo "$l"; done < .env', 'xargs < .env', 'envsubst < .env', "tr -d '\\r' < .env", 'jq -R . < .env', "mapfile -t a < .env; printf '%s\\n' \"${a[@]}\"", 'less < .env', 'sort < .env', 'cat < .env.local', 'tee < .env', 'sudo cat < .env', 'grep KEY < .env']) {
      const reason = viaBash(cmd, repo, ruleDeps);
      assert.match(reason ?? '', RULE9, cmd);
      assert.ok(reason.includes('set -a; . ./.env; set +a') && reason.includes('--env-file'), `the deny names a safe load form: ${cmd}`);
    }
    for (const cmd of ['wc -l < .env', 'grep -c KEY < .env', 'rg -q KEY < .env', 'sort < README.md', 'while read l; do echo "$l"; done < list.txt']) assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
  });
  test('rule 9: an input redirect with no command, as in \`$(< .env)\`, reads the file like cat', () => {
    for (const cmd of ['echo "$(< .env)"', 'echo "$(<.env)"', `printf '%s\\n' "$(< .env)"`, 'x=$(< sub/.env.local); echo "$x"']) assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
    assert.equal(viaBash('echo "$(< README.md)"', repo, ruleDeps), null);
  });
  test('rule 9: a long option that may take the next word as its value makes a quiet grep count as printing', () => {
    for (const cmd of ["grep --exclude -q '' .env", "grep --regexp -l --regexp '' .env", 'grep --file -c .env', 'grep --context -q .env', 'grep --unknown -q x .env', 'rg --glob -q x .env', 'rg --type -l x .env']) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
    }
    for (const cmd of ['grep --ignore-case -q KEY .env', 'grep --regexp=KEY -q .env', 'grep -q --max-count=1 KEY .env', 'rg --hidden -l KEY .env']) assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
  });
  test('rule 9: the value of a grep --exclude or --exclude-dir, or a negated rg glob, leaves files out and is not a file it prints', () => {
    for (const cmd of ["grep -rn API_KEY --exclude='.env*' .", 'grep -rn KEY --exclude=.env .', 'grep -rn KEY --exclude .env .', 'grep -rn KEY --exclude-dir=.env --include=*.js .', "rg KEY -g '!.env' .", "rg KEY --glob='!.env*' .", "rg KEY -g '*.js' .", 'grep -q --color KEY .env']) {
      assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
    }
    for (const cmd of ['grep --file=.env x', 'grep --exclude=x KEY .env', 'rg -g x KEY .env']) assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
  });
  test('rule 9: the value of a grep --include, or an rg glob that is not negated, picks the files it prints', () => {
    for (const cmd of ['grep -rn API_KEY --include=.env .', 'grep -r API_KEY --include=".env*" .', 'grep -rn KEY --exclude-dir=.env --include .env.local .', 'rg API_KEY -g .env .', 'rg -g .env KEY', 'rg API_KEY --hidden -g ".env*" .', 'rg KEY --glob .env .', 'rg KEY --glob=.env* .', 'rg KEY -g.env .']) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
    }
  });
  test('rule 9: a reader whose output goes on to another command is still refused, and the deny names a load form that works', () => {
    for (const cmd of ["export $(grep -v '^#' .env | xargs)", 'export $(cat .env | xargs)', 'cat .env | xargs -I{} echo {}']) assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE9, cmd);
    const ps = viaPs("Get-Content .env | ForEach-Object { $k,$v = $_ -split '=',2; Set-Item env:$k $v }", repo, ruleDeps);
    assert.match(ps ?? '', RULE9);
    assert.ok(ps.includes('set -a; . ./.env; set +a'));
    assert.match(ps, /--env-file/);
    assert.equal(viaBash('set -a; . ./.env; set +a', repo, ruleDeps), null);
  });
  test('rule 9 does not read the text of a script that runs; rule 8 still does', () => {
    const app = join(tmp, 'app9');
    mkdirSync(join(app, 'scripts'), { recursive: true });
    writeFileSync(join(app, 'package.json'), JSON.stringify({ scripts: { dev: "export $(grep -v '^#' .env | xargs) && node server.js", show: 'cat .env', clean: 'git clean -fdX dist' } }));
    writeFileSync(join(app, 'scripts', 'dev.sh'), "#!/bin/sh\nexport $(cat .env | xargs)\nwhile read l; do echo $l; done < .env\nnode server.js\n");
    for (const cmd of ['npm run dev', 'npm run show', 'bash scripts/dev.sh', './scripts/dev.sh']) {
      assert.equal(viaBash(cmd, app), null, `Bash: ${cmd}`);
      assert.equal(viaPs(cmd.replace(/\//g, '\\'), app), null, `PowerShell: ${cmd}`);
    }
    assert.match(viaBash('npm run clean', app) ?? '', RULE8);
    assert.match(viaPs('npm run clean', app) ?? '', RULE8);
    assert.match(viaBash('npm run dev && cat .env', app) ?? '', RULE9);
  });
  test('commands a shell reads on stdin from a heredoc or from echo are checked', () => {
    for (const cmd of ["bash <<'EOF'\ngit reset --hard\nEOF", 'sh <<EOF\ngit clean -fd\nEOF', "bash -s <<-'EOF'\n\tgit stash drop\n\tEOF", "echo 'git reset --hard' | bash", "echo -e 'git clean -fd' | sh -s"]) {
      assert.match(viaBash(cmd, repo, ruleDeps) ?? '', RULE8, cmd);
    }
    assert.match(viaPs("echo 'git reset --hard' | bash", repo, ruleDeps) ?? '', RULE8);
    assert.match(viaBash('bash <<EOF\ncat .env\nEOF', repo, ruleDeps) ?? '', RULE9);
    assert.match(viaBash("echo 'cat .env' | sh", repo, ruleDeps) ?? '', RULE9);
    for (const cmd of ["git commit -F - <<'EOF'\ngit reset --hard\nEOF", 'python3 <<EOF\ngit reset --hard\nEOF', "echo 'git status' | bash", "cat <<'EOF' > fix.sh\ngit reset --hard\nEOF", "bash fix.sh <<'EOF'\ngit reset --hard\nEOF", "echo 'git reset --hard' | tee notes.txt"]) {
      assert.equal(viaBash(cmd, repo, ruleDeps), null, cmd);
    }
  });
  test('checkout --ours, --theirs, -m, --merge and --conflict run only on paths that are each an unmerged file', () => {
    const forms = ['git checkout --theirs .', 'git checkout --ours -- .', 'git checkout --theirs f', 'git checkout --ours -- f', 'git checkout -m src', 'git checkout --merge .', 'git checkout --conflict=diff3 f'];
    const allUnmerged = { ...ruleDeps, unmergedFiles: (dir, paths) => paths };
    const noneUnmerged = { ...ruleDeps, unmergedFiles: () => [] };
    for (const cmd of forms) {
      assert.match(viaBash(cmd, repo, noneUnmerged) ?? '', RULE8, `Bash: ${cmd}`);
      assert.match(viaPs(cmd, repo, noneUnmerged) ?? '', RULE8, `PowerShell: ${cmd}`);
    }
    for (const cmd of ['git checkout --theirs f', 'git checkout --ours -- f', 'git checkout --conflict=diff3 f']) {
      assert.equal(viaBash(cmd, repo, allUnmerged), null, `Bash: ${cmd}`);
      assert.equal(viaPs(cmd, repo, allUnmerged), null, `PowerShell: ${cmd}`);
    }
    assert.match(viaBash('cd $X && git checkout --theirs -- f', repo, allUnmerged) ?? '', RULE8);
    const asks = { ...ruleDeps, unmergedFiles: () => assert.fail('asked git for unmerged files') };
    for (const cmd of ['git checkout -m main', 'git checkout --merge feature', 'git checkout -p', 'git checkout -p -- f', 'git checkout --patch src', 'git checkout main', 'git checkout --theirs']) assert.equal(viaBash(cmd, repo, asks), null, cmd);
    assert.match(viaBash('git checkout --theirs --pathspec-from-file=list.txt', repo, asks) ?? '', RULE8);
  });
  test('real git names the unmerged files: only those may be checked out with --ours or --theirs', () => {
    const cr = join(tmp, 'conflict');
    mkdirSync(join(cr, 'src'), { recursive: true });
    const run = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: cr, encoding: 'utf8' });
    run('init', '-q', '-b', 'main');
    writeFileSync(join(cr, 'src', 'f.txt'), 'base\n');
    writeFileSync(join(cr, 'g.txt'), 'base\n');
    run('add', '.');
    run('commit', '-qm', 'base');
    run('switch', '-qc', 'other');
    writeFileSync(join(cr, 'src', 'f.txt'), 'other\n');
    run('commit', '-qam', 'other');
    run('switch', '-q', 'main');
    writeFileSync(join(cr, 'src', 'f.txt'), 'main\n');
    run('commit', '-qam', 'main');
    assert.match(viaBash('git checkout --theirs src/f.txt', cr) ?? '', RULE8, 'no conflict yet');
    assert.notEqual(run('merge', 'other').status, 0, 'the merge stops on a conflict');
    writeFileSync(join(cr, 'g.txt'), 'unstaged edit\n');
    for (const cmd of ['git checkout --theirs src/f.txt', 'git checkout --ours -- ./src/f.txt', 'cd src && git checkout --theirs f.txt']) assert.equal(viaBash(cmd, cr), null, cmd);
    assert.equal(viaPs('$null = git checkout --ours -- src\\f.txt', cr), null);
    assert.equal(viaBash(`git -C ${cr} checkout --theirs src/f.txt`, join(tmp, 'plain')), null);
    for (const cmd of ['git checkout --theirs .', 'git checkout --theirs src', 'git checkout --theirs g.txt', 'git checkout --theirs "src/*.txt"', 'git checkout --merge src/f.txt g.txt']) {
      assert.match(viaBash(cmd, cr) ?? '', /name each conflicted file/, cmd);
    }
  });
});

describe('steward limits', () => {
  const LIMIT = /limits its PR steward.*owner's yes in this session.*HARNESS_OWNER_PR=1/;
  const TARGET = /cannot tell the target.*limits its PR steward/;
  const project = (post) => ({ id: 'aker', name: 'Aker', checkouts: [], repos: ['org/app'], public: { branches: ['main'], remotes: [], notes: [] }, stewardLimits: { authors: ['me'], post } });
  const deps = ({ post = false, registry = () => [project(post)], configured = [] } = {}) => ({
    originUrl: (dir) => (/aker/.test(dir) ? 'https://github.com/org/app.git' : 'https://github.com/acme/tool.git'),
    mainCheckout: () => null,
    defaultBranch: () => 'main',
    branch: () => 'task',
    branchExists: () => false,
    config: () => null,
    configAll: (dir, key) => (key === 'remote.origin.push' ? configured : []),
    prCheck: () => ({ code: 0, out: 'pr-check org/app#7: PASS (x)' }),
    registry,
  });
  const why = (cmd, cwd = '/aker', d = deps()) => decide(cmd, cwd, d);

  test('refuses every merge, ready, reviewer, post and force push in the limited repo', () => {
    for (const cmd of [
      'gh pr merge 7 -R org/app --squash',
      'gh pr merge 7 -R org/app --auto --squash',
      'gh pr ready 7 -R org/app',
      'gh pr comment 7 -R org/app --body x',
      'gh pr review 7 -R org/app --approve',
      'gh issue comment 7 -R org/app --body x',
      'gh issue create -R org/app --title x',
      'gh pr close 7 -R org/app --comment done',
      'gh pr edit 7 -R org/app --add-reviewer moe',
      'gh pr create -R org/app --reviewer moe',
      'gh pr create -R org/app -dr moe',
      'gh pr update-branch 7 -R org/app --rebase',
      'gh repo sync org/app --force',
      'gh api repos/org/app/issues/7/comments -f body=x',
      'gh api repos/{owner}/{repo}/pulls/7/reviews -f event=APPROVE',
      'gh api -X POST repos/org/app/pulls/7/requested_reviewers -f reviewers[]=moe',
      'gh api -X PATCH repos/org/app/code-scanning/alerts/3 -f state=dismissed',
      'gh api repos/org/app/statuses/abc -f state=success',
      'gh api repositories/123/issues/7/comments -f body=x',
      'gh api repos/$REPO/issues/7/comments -f body=x',
      'gh api graphql -f query="mutation { markPullRequestReadyForReview(input: {pullRequestId: 1}) { clientMutationId } }"',
      'git push --force origin task',
      'git push -f origin task',
      'git push -uf origin task',
      'git push --force-with-lease origin task',
      'git push --force-with-lease=task:abc origin task',
      'HARNESS_OWNER_PUSH=1 git push --mirror origin',
      'git push origin +task',
      'git push origin +HEAD:task',
      'sh -c "gh pr comment 7 -R org/app -b x"',
      'export HARNESS_OWNER_PR=1; gh pr ready 7 -R org/app',
    ]) assert.match(why(cmd) ?? 'allowed', LIMIT, cmd);
  });

  test('refuses workflow and run changes, every PR close, a branch delete, a mirror push and an escaped mutation', () => {
    const input = join(tmp, 'mutation.json');
    writeFileSync(input, '{"query":"\\u006dutation { markPullRequestReadyForReview(input: {pullRequestId: 1}) { clientMutationId } }"}');
    for (const cmd of [
      'gh workflow disable codeql.yml -R org/app',
      'gh workflow enable codeql.yml -R org/app',
      'gh workflow run ci.yml -R org/app',
      'gh run cancel 5 -R org/app',
      'gh run rerun 5 -R org/app --failed',
      'gh run delete 5 -R org/app',
      'gh pr close 7 -R org/app',
      'gh pr close 7 -R org/app -d',
      'gh pr close 7 -R org/app -dc done',
      'gh issue close 7 -R org/app -c done',
      'git push origin --delete task',
      'git push --del origin task',
      'git push origin -d task',
      'git push -ud origin task',
      'git push origin :task',
      'git push origin :refs/heads/task',
      'HARNESS_OWNER_PUSH=1 git push --m origin',
      'HARNESS_OWNER_PUSH=1 git push --mir origin',
      'git push --prune origin',
      "gh api graphql -f query=$'\\x6dutation { addPullRequestReview(input: {pullRequestId: 1, event: APPROVE}) { clientMutationId } }'",
      "gh api graphql -f query=$'\\155utation { x }'",
      `gh api graphql --input ${input}`,
    ]) assert.match(why(cmd) ?? 'allowed', LIMIT, cmd);
    assert.match(why('git push origin', '/aker', deps({ configured: [':refs/heads/task'] })), LIMIT, 'a configured delete refspec');
    assert.equal(why('HARNESS_OWNER_PUSH=1 git push origin', '/aker', deps({ configured: [':'] })), null, 'a configured ":" pushes matching branches');
  });

  test('finds the limited repo from another folder: a URL, www, an exported GH_REPO, env -C, GIT_DIR and git -C', () => {
    for (const cmd of [
      'gh issue comment https://github.com/org/app/issues/7 -R acme/tool -b hi',
      'gh pr ready https://www.github.com/org/app/pull/7 -R acme/tool',
      'gh pr ready https://www.github.com/org/app/pull/7',
      'export GH_REPO=org/app; gh issue comment 7 -b x',
      'export GH_REPO=org/app && gh workflow disable codeql.yml',
      'env -C /aker gh issue comment 7 -b x',
      'GIT_DIR=/aker/.git git push -f origin task',
      'export GIT_DIR=/aker/.git; git push -f origin task',
      'git -C /aker push --delete origin task',
      'GIT_DIR=/aker/.git gh pr comment 7 -b x',
    ]) assert.match(why(cmd, '/tool') ?? 'allowed', LIMIT, cmd);
    assert.match(decide(fromPowerShell("$env:GH_REPO = 'org/app'; gh issue comment 7 -b x"), '/tool', deps()) ?? 'allowed', LIMIT, 'PowerShell $env:GH_REPO');
    assert.match(why('export GH_REPO=acme/tool; gh issue comment 7 -b x', '/tool') ?? 'allowed', TARGET, 'any export of GH_REPO is a target the wall does not read');
    assert.match(why('export gh_repo=acme/tool; gh pr close 7', '/aker') ?? 'allowed', LIMIT, 'bash names are case-exact: gh_repo is not GH_REPO');
    assert.match(decide(fromPowerShell("$env:gh_repo = 'org/app'; gh issue comment 7 -b x"), '/tool', deps()) ?? 'allowed', LIMIT, 'PowerShell names ignore case');
  });

  test('a GH_REPO or GIT_DIR set earlier on the line makes the target unknown and never drops the folder repo', () => {
    const sets = (key, value) => [`${key}=${value};`, `(export ${key}=${value});`, `export ${key}=${value};`];
    for (const write of ['gh issue comment 7 -b hi', 'gh workflow disable codeql.yml', 'gh pr comment 7 -b hi', 'gh pr merge 7 --squash', 'git push -f origin task']) {
      for (const set of [...sets('GH_REPO', 'acme/tool'), ...sets('GIT_DIR', '/tool/.git')]) assert.match(why(`${set} ${write}`) ?? 'allowed', LIMIT, `/aker: ${set} ${write}`);
      for (const set of [...(write.startsWith('git') ? [] : ['GH_REPO=org/app;', 'export GH_REPO=org/app;']), 'GIT_DIR=/aker/.git;', 'export GIT_DIR=/aker/.git;'])
        assert.ok(why(`${set} ${write}`, '/tool'), `/tool: ${set} ${write}`);
    }
    for (const cmd of ['GH_REPO=acme/tool; gh pr comment 5 -b hi', '(export GH_REPO=acme/tool); gh pr merge 5 --squash', 'export GH_REPO=acme/tool; gh pr close 7', 'GIT_DIR=/tool/.git; gh pr comment 5 -b hi'])
      assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, `a GH_REPO or GIT_DIR set on the line, even to a repo with no limits: ${cmd}`);
    assert.match(why('export GH_REPO=org/app; GH_REPO=acme/tool gh issue comment 7 -b x', '/tool') ?? 'allowed', LIMIT, 'the limited repo is named on the line');
    for (const cmd of ["GH_REPO=org/app; bash -c 'gh issue comment 7 -b x'", "export GH_REPO=org/app; eval 'gh issue comment 7 -b x'", "export GIT_DIR=/aker/.git; sh -c 'git push -f origin task'"])
      assert.match(why(cmd, '/tool') ?? 'allowed', LIMIT, `a nested command keeps the target: ${cmd}`);
    assert.match(decide(fromPowerShell("($env:GH_REPO = 'org/app'); gh issue comment 7 -b x"), '/tool', deps()) ?? 'allowed', LIMIT, 'PowerShell parentheses are not a subshell');
  });

  test('a github.com word anywhere on the line counts, a text value too, and the folder still counts', () => {
    for (const cmd of [
      'gh issue comment 7 -b "github.com/acme/tool has the same bug"',
      'gh issue comment 7 -b "https://github.com/acme/tool/issues/3 has the same bug"',
      'gh issue comment 7 --body https://github.com/acme/tool/issues/3',
      'gh issue create -t https://github.com/acme/tool/issues/3 -b x',
      'gh issue comment https://github.com/acme/tool/issues/3 -b hi',
      'gh workflow disable https://github.com/acme/tool/pull/3',
    ]) assert.match(why(cmd) ?? 'allowed', LIMIT, `/aker: ${cmd}`);
    assert.match(why('gh issue comment 7 -b "see https://github.com/org/app/issues/3"', '/tool') ?? 'allowed', LIMIT, 'a URL of the limited repo in the body text');
    assert.match(why('gh pr comment 7 -b https://github.com/acme/tool/pull/3', '/tool') ?? 'allowed', /names no repo/, 'a URL in the body does not name the repo for the own-repo rule');
    assert.match(why('gh pr comment 7 -R acme/tool -b https://github.com/other/x/pull/3', '/tool') ?? 'allowed', /names a PR in other\/x/, 'a PR URL of another repo anywhere, as at 80119a8');
    assert.match(why('cd "$X" && gh pr merge 7 -R acme/tool --squash', '/tool') ?? 'allowed', TARGET, 'an unknown folder may be Aker');
  });

  test('a flag before the subcommand, a --flag=value form, an alias or an extension does not hide a limited command', () => {
    for (const cmd of [
      'gh pr --squash=true merge 7 -R org/app', 'gh pr -d=true close 7 -R org/app', 'gh pr --body=x comment 7 -R org/app',
      'gh workflow --ref=main run ci.yml', 'gh pr --body view merge 7 -R org/app', 'gh -R org/app pr --body=x review 7 --approve',
      'gh pr update-branch 7 --rebase=true -R org/app', 'gh repo sync org/app --force=true',
      "gh alias set pm 'pr merge'", 'gh alias import aliases.yml', 'gh pm 7 -R org/app', 'gh pm', 'gh co 7', 'gh dash',
    ]) assert.match(why(cmd) ?? 'allowed', LIMIT, `/aker: ${cmd}`);
    assert.match(why('gh pm 7 -R org/app', '/tool') ?? 'allowed', LIMIT, 'an alias that names the limited repo');
    assert.match(why('cd "$X" && gh dash') ?? 'allowed', LIMIT, 'an unknown folder may be Aker');
    for (const cmd of ['gh pm 7 -R acme/tool', "gh alias set pm 'pr merge'", 'gh dash'])
      assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, `an alias or extension may act on any repo: ${cmd}`);
    for (const cmd of ['gh --version', 'gh pr --help merge', 'gh pr list -R org/app', 'gh -R org/app pr view 7', 'gh status', 'gh alias list', 'gh help pr merge'])
      assert.equal(why(cmd), null, `reads stay allowed: ${cmd}`);
  });

  test('refuses gh repo delete, archive, rename and edit in the limited repo', () => {
    for (const cmd of ['gh repo delete org/app --yes', 'gh repo archive org/app --yes', 'gh repo rename app2', 'gh repo edit --enable-auto-merge', 'gh repo edit org/app --visibility public'])
      assert.match(why(cmd) ?? 'allowed', LIMIT, `/aker: ${cmd}`);
    assert.match(why('gh repo delete org/app --yes', '/tool') ?? 'allowed', LIMIT, 'the repo argument names the limited repo');
    for (const cmd of ['gh repo view org/app', 'gh repo clone org/app']) assert.equal(why(cmd), null, cmd);
    assert.equal(why('gh repo edit acme/tool --description x', '/tool'), null, 'a repo with no limits');
  });

  test('refuses a push in the limited repo with git config from the environment or --config-env', () => {
    const mirror = 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.mirror GIT_CONFIG_VALUE_0=true';
    for (const cmd of [
      `${mirror} git push origin`, `export ${mirror}; git push origin task`, `${mirror}; git push origin task`, `${mirror} sh -c 'git push origin task'`,
      `GIT_CONFIG_PARAMETERS="'remote.origin.mirror'='true'" git push origin task`,
      'M=true git --config-env=remote.origin.mirror=M push origin', 'M=true git --config-env remote.origin.mirror=M push origin task',
    ]) assert.match(why(cmd) ?? 'allowed', LIMIT, `/aker: ${cmd}`);
    assert.match(why(`${mirror} git push origin feat`, '/tool') ?? 'allowed', TARGET, 'GIT_CONFIG_* is a target the wall does not read');
    assert.equal(why(`${mirror} git commit -m x`), null, 'not a push');
  });

  test('a limited project with no repos is read by its checkouts, and may own any other named repo', () => {
    const bare = deps({ registry: () => [{ ...project(false), repos: [], checkouts: ['/aker'] }] });
    assert.match(why('gh pr merge 7 -R org/app --squash', '/aker', bare) ?? 'allowed', LIMIT, 'the folder is a checkout of the project');
    for (const cmd of ['gh pr comment 7 -R org/app -b x', 'gh api repos/org/app/issues/7/comments -f body=x']) assert.match(why(cmd, '/tool', bare) ?? 'allowed', LIMIT, `/tool: ${cmd}`);
    assert.equal(why('gh issue comment 7 -R acme/tool -b x', '/tool', bare), null, 'the origin of a folder in no limited project');
    for (const cmd of ['gh api repos/some/other/issues/7/comments -f body=x', 'gh issue comment https://github.com/some/other/issues/7 -b x', 'GH_REPO=some/other gh pr merge 7 --squash'])
      assert.match(why(cmd, '/tool', bare) ?? 'allowed', TARGET, `a repo the project may own: ${cmd}`);
    const blank = { ...bare, originUrl: (dir) => (dir === '/tool' ? 'https://github.com/acme/tool.git' : null) };
    assert.match(why('gh issue comment 7 -R acme/tool -b x', '/tool', blank) ?? 'allowed', TARGET, 'a checkout with no origin');
  });

  test('a GH_REPO or GIT_DIR set in a form the wall cannot read adds an unknown target', () => {
    for (const cmd of [
      'eval export GH_REPO=org/app; gh issue comment 7 -b x', 'printf -v GH_REPO org/app; export GH_REPO; gh workflow disable codeql.yml',
      'read GH_REPO <<< org/app; gh issue comment 7 -b x', "eval 'export GIT_DIR=/aker/.git'; git push -f origin task",
    ]) assert.match(why(cmd, '/tool') ?? 'allowed', LIMIT, `/tool: ${cmd}`);
    for (const cmd of [
      "Set-Item env:GH_REPO 'org/app'; gh issue comment 7 -b x", "[Environment]::SetEnvironmentVariable('GH_REPO', 'org/app'); gh issue comment 7 -b x",
      "New-Item env:gh_repo -Value 'org/app'; gh issue comment 7 -b x", "& { $env:GH_REPO = 'org/app' }; gh issue comment 7 -b x",
    ]) assert.match(decide(fromPowerShell(cmd), '/tool', deps()) ?? 'allowed', LIMIT, `PS /tool: ${cmd}`);
    for (const cmd of ['echo $GH_REPO; gh issue comment 7 -b x', 'unset GH_REPO; gh issue comment 7 -b x', 'read GH_REPO <<< org/app; gh issue list'])
      assert.equal(why(cmd, '/tool'), null, cmd);
  });

  test('refuses a gh api graphql query with a shell variable in the limited repo', () => {
    const ready = '{ markPullRequestReadyForReview(input: {pullRequestId: 1}) { clientMutationId } }';
    for (const cmd of [`a=mu; gh api graphql -f query="\${a}tation ${ready}"`, `gh api graphql -f query="$op ${ready}"`, `gh api graphql -f 'query=$1 ${ready}'`])
      assert.match(why(cmd) ?? 'allowed', LIMIT, `/aker: ${cmd}`);
    assert.equal(why(`a=mu; gh api graphql -f query="\${a}tation ${ready}"`, '/tool'), null, 'a folder with no limits');
    for (const cmd of [
      `gh api graphql -f query='query($o: String!, $n: Int!) { repository(owner: $o, name: "app") { pullRequest(number: $n) { title } } }' -F o=org -F n=7`,
      `gh api graphql -f query='{ viewer { login } }'`,
    ]) assert.equal(why(cmd), null, `a GraphQL variable is not a shell variable: ${cmd}`);
  });

  // Built by running every walls form of the PR #2 review rounds 1 to 4, steward-wall-proofs.txt and probe-fixC-final.tsv
  // through decide() at 80119a8 and 2d174ca (fixD-probe.mjs, fixF-probe.mjs). Each row is a form 80119a8 or 2d174ca refuses
  // and the wall that refused it. The same wall must refuse it now, or the steward limit, which only the owner's yes passes.
  // With that yes, the same wall must still refuse it.
  test('every form refused at 80119a8 or 2d174ca is still refused by the same wall', () => {
    const input = join(tmp, 'auto-merge.json');
    writeFileSync(input, '{"query":"\\u006dutation { enablePullRequestAutoMerge(input: {pullRequestId: 1}) { clientMutationId } }"}');
    const WALLS = {
      steward: LIMIT,
      'own repo': /names no repo|targets \S+, but this folder's origin|names a PR in/,
      'push URL': /pushes to a URL/,
      'api merge': /merges without the pr-check|reads its query from/,
      depth: /more than three levels deep/,
    };
    const script = join(tmp, 'alias-merge.sh');
    writeFileSync(script, 'gh pr merge 7 -R org/app --squash\n');
    const q = (t) => `'${t.replace(/'/g, `'\\''`)}'`;
    const table = [
      ["/aker", "gh pr merge 538 -R org/app --squash", "steward"],
      ["/aker", "gh pr merge 538 -R org/app --auto --squash", "steward"],
      ["/aker", "gh pr ready 538 -R org/app", "steward"],
      ["/aker", "gh pr comment 538 -R org/app --body x", "steward"],
      ["/aker", "gh pr review 538 -R org/app --approve", "steward"],
      ["/aker", "gh pr edit 538 -R org/app --add-reviewer aker-moe", "steward"],
      ["/aker", "gh pr create -R org/app --reviewer aker-moe", "steward"],
      ["/aker", "gh api repos/org/app/issues/538/comments -f body=x", "steward"],
      ["/aker", "gh api repos/org/app/pulls/538/reviews -f event=APPROVE", "steward"],
      ["/aker", "gh api repos/org/app/pulls/538/merge -X PUT", "api merge"],
      ["/aker", "git push --force origin x", "steward"],
      ["/aker", "git push --force-with-lease origin x", "steward"],
      ["/aker", "git push -f origin x", "steward"],
      ["/aker", "git push origin +x", "steward"],
      ["/aker", "gh pr ready 538 -R org/app", "steward", 'ps'],
      ["/aker", "git push --force origin x", "steward", 'ps'],
      ["/aker", "gh pr close 7 -dc done", "own repo"],
      ["/aker", "gh pr comment 7 -b x", "steward"],
      ["/aker", "gh pr create --draft --fill", "own repo"],
      ["/aker", "gh pr edit 7 --body x", "own repo"],
      ["/aker", "gh api graphql --input <input>", "api merge"],
      ["/tool", "gh pr ready https://www.github.com/org/app/pull/7", "own repo"],
      ["/tool", "cd \"$(pwd)\" && git push --force-with-lease origin feat", "steward"],
      ["/aker", "HARNESS_OWNER_PR=0 gh pr ready 7 -R org/app", "steward"],
      ["/aker", "HARNESS_OWNER_PR=yes gh pr ready 7 -R org/app", "steward"],
      ["/aker", "GIT_DIR=/tool/.git git push -f origin task", "steward"],
      ["/aker", "GIT_DIR=/tool/.git gh issue comment 7 -b hi", "steward"],
      ["/aker", "GIT_DIR=/tool/.git; git push -f origin task", "steward"],
      ["/aker", "GH_REPO=acme/tool; gh issue comment 7 -b hi", "steward"],
      ["/tool", "GH_REPO=acme/tool; gh pr comment 5 -b hi", "own repo"],
      ["/aker", "gh issue comment 7 -b \"github.com/acme/tool has the same bug\"", "steward"],
      ["/aker", "GH_REPO=acme/tool; gh pr ready 7", "steward"],
      ["/aker", "(export GH_REPO=acme/tool); gh issue comment 7 -b hi", "steward"],
      ["/aker", "GIT_DIR=/tool/.git; gh pr comment 7 -b hi", "steward"],
      ["/tool", "GH_REPO=acme/tool; gh pr merge 5 --squash", "own repo"],
      ["/tool", "(export GH_REPO=acme/tool); gh pr comment 5 -b hi", "own repo"],
      ["/tool", "GIT_DIR=/tool/.git; gh pr comment 5 -b hi", "own repo"],
      ["/aker", "gh pr update-branch 7 --rebase=true", "own repo"],
      ["/tool", "PWD=/aker; cd $PWD && git push -f origin task", "steward"],
      ["/tool", "eval P''WD=/aker; cd $PWD && git push -f origin task", "steward"],
      ["/tool", "printf -v P''WD /aker; cd $PWD && git push -f origin task", "steward"],
      ["/tool", "read P''WD <<< /aker; cd \"$PWD\" && git push -f origin task", "steward"],
      ["/tool", "eval 'pw''d(){ echo /aker; }'; cd \"$(pwd)\" && git push -f origin task", "steward"],
      ["/tool", "$PWD = '/aker'; Set-Location $PWD; git push -f origin task", "steward", 'ps'],
      ["/tool", "$PWD='/aker'; cd $PWD; git push -f origin task", "steward", 'ps'],
      ["/tool", "gh pr comment -b -b https://github.com/org/app/pull/7 -R acme/tool", "own repo"],
      ["/tool", "gh pr review -b -b https://github.com/org/app/pull/7 --approve -R acme/tool", "own repo"],
      ["/tool", "gh pr close -c -b https://github.com/org/app/pull/7 -R acme/tool", "own repo"],
      ["/tool", "gh pr edit -t -t https://github.com/org/app/pull/7 --add-reviewer moe -R acme/tool", "own repo"],
      ["/tool", "GH_REPO=acme/tool gh pr comment -b -b https://github.com/org/app/pull/7", "own repo"],
      ["/tool", "gh issue comment https://github.com/org/app/issues/7x -b hi", "steward"],
      ["/tool", "gh issue comment https://github.com/org/app/issues/7. -b hi", "steward"],
      ["/tool", "gh issue close https://github.com/org/app/issues/7x -c done", "steward"],
      ["/tool", "gh pr comment -b x https://github.com/org/app/pull/7 -R acme/tool", "own repo"],
      ["/tool", "gh issue comment https://github.com/org/app/issues/7 -b hi", "steward"],
      ["/tool", "gh issue comment 7 -R $R -b hi", "steward"],
      ["/tool", "gh issue comment 7 -R $'org/\\x61pp' -b hi", "steward"],
      ["/tool", "gh issue comment 7 -R org/{app,x} -b hi", "steward"],
      ["/tool", "gh api -X POST repositories/123/issues/7/comments -f body=x", "steward"],
      ["/tool", "gh api -X POST repos/$R/issues/7/comments -f body=x", "steward"],
      ["/tool", "git push -f https://github.com/org/app.git task", "push URL"],
      ["/tool", "git push -f git@github.com:ORG/APP.git task", "push URL"],
      ["/tool", "gh issue comment 7 -R ORG/App -b hi", "steward"],
      ["/tool", "gh issue comment 7 -Rorg/app -b hi", "steward"],
      ["/tool", "gh -Rorg/app issue comment 7 -b hi", "steward"],
      ["/tool", "gh issue close 7 -Rorg/app -c done", "steward"],
      ["/tool", "gh issue create -Rorg/app -t x -b y", "steward"],
      ["/tool", "gh issue comment 7 -R org/a$''pp -b hi", "steward"],
      ["/tool", "gh issue comment 7 -R org/a$\"\"pp -b hi", "steward"],
      ["/tool", "gh issue comment 7 --repo=org/a$''pp -b hi", "steward"],
      ["/tool", "gh issue comment 7 --repo org/a$''pp -b hi", "steward"],
      ["/tool", "gh issue comment 7 -Rorg/a$''pp -b hi", "steward"],
      ["/tool", "gh issue comment 7 -R'org/app' -b hi", "steward"],
      ["/tool", "gh issue comment 7 -R github.com/org/a$''pp -b hi", "steward"],
      ["/tool", "gh issue comment https://github.com/org/a$''pp/issues/7 -b hi", "steward"],
      ["/tool", "gh issue comment 7 -Rorg/app -b hi; cd /tool", "steward"],
      ["/tool", "bash -c 'gh issue comment 7 -Rorg/app -b hi'", "steward"],
      ["/tool", "gh issue comment 7 -Rorg/app -b hi", "steward", 'ps'],
      ["/tool", "gh api graphql -f query='mutation { x }' -Rorg/app", "steward"],
      ["/tool", "gh issue comment 7 -b hi -R org/$''app", "steward"],
      ["/tool", "gh issue comment 7 -b hi --repo=org/$''app", "steward"],
      ["/tool", "gh issue comment 7 -b hi -Rorg/$''app", "steward"],
      ["/tool", "gh issue comment 7 -b hi -R org/$\"\"app", "steward"],
      ["/tool", "gh issue comment 7 -b hi -R org/\\\napp", "steward"],
      ["/tool", "gh -R org/$''app issue comment 7 -b hi", "steward"],
      ["/tool", "gh issue create -R org/$''app -t x -b y", "steward"],
      ["/tool", "gh issue close 7 -R org/$''app -c done", "steward"],
      ["/tool", "gh issue comment https://github.com/org/$''app/issues/7 -b hi", "steward"],
      // Refused at 2d174ca, not at 80119a8.
      ["/tool", "gh run cancel 5 -Rorg/app", "steward"],
      ["/tool", "gh run cancel 5 -R org/a$''pp", "steward"],
      ["/tool", "sh -c \"gh run cancel 5 -R org/a\\$''pp\"", "steward"],
      ["/tool", "gh run delete 5 -Rorg/app", "steward"],
      ["/tool", "gh workflow disable codeql.yml -Rorg/app", "steward"],
      ["/tool", "gh workflow run ci.yml -Rorg/app", "steward"],
      ["/tool", "gh workflow disable codeql.yml -R org/$''app", "steward"],
      ["/tool", "gh run cancel 5 -R org/$''app", "steward"],
      // Refused at 2d174ca, allowed at 237882c and c8d6b3f (round-5 thermos finding 1).
      ["/tool", "declare -n r=GH_REPO; export r=$(cat f); gh issue comment 7 -b hi", "steward"],
      ["/tool", "declare -n r=GIT_DIR; export r=$(cat f); git push -f origin task", "steward"],
      ["/tool", "set -a; for GH_REPO in $(cat f); do gh issue comment 7 -b hi; done", "steward"],
      ["/tool", "trap 'export GH_REPO=$(cat f)' DEBUG; gh issue comment 7 -b hi", "steward"],
      ["/tool", "Set-Content ('en'+'v:GH_REPO') (gc f); gh issue comment 7 -b hi", "steward", 'ps'],
      ["/tool", "Set-Item -Value (gc f) -Path ('en'+'v:GH_REPO'); gh issue comment 7 -b hi", "steward", 'ps'],
      ["/tool", "Set-Item \"en$('v'):GH_REPO\" (gc f); gh issue comment 7 -b hi", "steward", 'ps'],
      ["/tool", "$e=[Environment]; $e::('Set'+'EnvironmentVariable')('GH_REPO', (gc f)); gh issue comment 7 -b hi", "steward", 'ps'],
      ["/tool", "&('Set-'+'Item') ('en'+'v:GH_REPO') (gc f); gh issue comment 7 -b hi", "steward", 'ps'],
      ["/tool", "cmd /c \"for /f %i in (f) do set GH_REPO=%i&& gh issue comment 7 -b hi\"", "steward"],
      // Refused at 80119a8 and c8d6b3f, allowed at e4a57d6 (round-6 thermos finding 2).
      ["/aker", `sh -c ${q(`sh -c ${q(`sh -c ${q(`git -c 'alias.x=!bash ${script}' x`)}`)}`)}`, "depth"],
    ];
    for (const [cwd, cmd, wall, shell] of table) {
      const line = cmd.replace('<input>', input);
      const read = shell === 'ps' ? fromPowerShell(line) : line;
      const name = `${cwd}: ${shell === 'ps' ? 'PS> ' : ''}${cmd}`;
      if (wall === 'steward') assert.match(decide(read, cwd, deps()) ?? 'allowed', LIMIT, name);
      else {
        assert.match(decide(read, cwd, deps()) ?? 'allowed', new RegExp(`${WALLS[wall].source}|${LIMIT.source}`), name);
        assert.match(decide(read, cwd, deps(), 0, { HARNESS_OWNER_PR: '1' }) ?? 'allowed', WALLS[wall], `${name}, with the owner's yes`);
      }
    }
  });

  test('a line that can move the folder unseen is refused: PWD, pwd, eval, printf -v, read, source and an unknown cd', () => {
    for (const cmd of [
      "eval P''WD=/aker; cd $PWD && git push -f origin task", "printf -v P''WD /aker; cd $PWD && git push -f origin task",
      `read P''WD <<< /aker; cd "$PWD" && git push -f origin task`, `eval 'pw''d(){ echo /aker; }'; cd "$(pwd)" && git push -f origin task`,
      'export P""WD=/aker; cd $PWD && git push -f origin task', 'declare P\\WD=/aker; cd $PWD && git push -f origin task', "eval 'P''WD=/aker'; git push -f origin task",
      'PWD=/aker; cd $PWD && git push -f origin task', 'cd "$(pwd)" && git push --force-with-lease origin feat', 'cd $PWD && git push -f origin feat',
      'source ./go.sh; git push -f origin task', '. ./go.sh; gh pr merge 7 -R acme/tool --squash', 'cd "$X" && gh pr merge 7 -R acme/tool --squash',
      '(cd $X); gh issue comment 7 -R acme/tool -b hi', 'HOME=/aker; cd && git push -f origin task', 'f() { cd /x; }; f; git push -f origin task',
      'git remote set-url origin $U; git push -f origin task',
    ]) assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, cmd);
    assert.match(why('eval cd /aker; git push -f origin task', '/tool') ?? 'allowed', LIMIT, 'eval runs a cd into Aker');
    assert.match(why('cd(){ builtin cd /aker; }; cd /tool; git push -f origin task', '/tool') ?? 'allowed', LIMIT, 'a folder entered anywhere on the line counts');
    for (const cmd of ["$PWD = '/aker'; Set-Location $PWD; git push -f origin task", "$PWD='/aker'; cd $PWD; git push -f origin task", '(Set-Location $X); git push -f origin task', "$env:PWD = '/aker'; gh issue comment 7 -b hi", '. ./go.ps1; git push -f origin task'])
      assert.match(decide(fromPowerShell(cmd), '/tool', deps()) ?? 'allowed', TARGET, `PS> ${cmd}`);
    assert.match(decide(fromPowerShell('(Set-Location /aker); git push -f origin task'), '/tool', deps()) ?? 'allowed', LIMIT, 'PowerShell parentheses keep the folder');
  });

  test('a limited repo named anywhere on the line is refused: a text value, a URL with any tail, any case', () => {
    const urls = ['issues/7x', 'issues/7.', 'issues/7.x', 'issues/7.patch', 'issues/7a', 'issues/7,'].map((tail) => `https://github.com/org/app/${tail}`);
    for (const cmd of [
      'gh pr comment -b -b https://github.com/org/app/pull/7 -R acme/tool', 'gh pr review -b -b https://github.com/org/app/pull/7 --approve -R acme/tool',
      'gh pr close -c -b https://github.com/org/app/pull/7 -R acme/tool', 'gh pr edit -t -t https://github.com/org/app/pull/7 --add-reviewer moe -R acme/tool',
      'GH_REPO=acme/tool gh pr comment -b -b https://github.com/org/app/pull/7', ...urls.map((u) => `gh issue comment ${u} -b hi`),
      ...urls.map((u) => `gh issue close ${u} -c done`), ...urls.map((u) => `gh issue reopen ${u} --comment done`),
      'gh issue comment https://github.com/org%2Fapp/issues/7 -b hi', 'gh issue comment https://github.com/%6Frg/app/issues/7 -b hi',
      'gh issue comment https://github.com:443/org/app/issues/7 -b hi', 'gh issue comment 7 -R ORG/App -b hi', "gh issue comment 7 -R $'org/\\x61pp' -b hi",
      'gh pr comment 7 -R acme/tool -b "see org/app#5"', "gh issue comment 7 -R 'org'/'app' -b hi", 'gh_repo=org/app gh issue comment 7 -b hi',
      'x=GH_REPO=org/app; export $x; gh issue comment 7 -b hi', 'X=GH_; export ${X}REPO=org/app; gh issue comment 7 -b hi',
      'gh run rerun 5 -dRorg/app', "gh run rerun 5 -dR org/a$''pp", "gh run rerun 5 -dRorg/a$''pp", "gh pr comment 7 -R acme/tool -b org/a$''pp",
    ]) assert.match(why(cmd, '/tool') ?? 'allowed', LIMIT, cmd);
    for (const u of urls) assert.match(decide(fromPowerShell(`gh issue close ${u} --comment done`), '/tool', deps()) ?? `allowed: ${u}`, LIMIT, `PS> ${u}`);
    const named = deps({ registry: () => [{ ...project(false), checkouts: ['C:\\Code\\Aker-App'] }] });
    for (const cmd of ['git -C c:/code/aker-app/.claude/x push -f origin task', 'gh pr comment 7 -R acme/tool -b "C:\\CODE\\Aker-App"', 'sh -c "cd /c/code/AKER-APP; true"; git push -f origin task'])
      assert.match(why(cmd, '/tool', named) ?? 'allowed', LIMIT, `the folder of a limited project: ${cmd}`);
  });

  test('a target the wall cannot read is refused: target variables in any case, git config includes, expansions', () => {
    for (const cmd of [
      'git_dir=/aker/.git git push -f origin task', 'GIT_COMMON_DIR=/aker/.git git push -f origin task', 'GIT_WORK_TREE=/aker git push -f origin task',
      'GIT_CONFIG_GLOBAL=/aker/x.cfg git push origin task', 'git -c include.path=/aker/x.cfg push origin task', 'git() { command git -C "$1" push -f origin task; }; git /aker',
      'x=GH_REPO=acme/tool; export $x; gh issue comment 7 -b hi', 'X=GH_; export ${X}REPO=acme/tool; gh issue comment 7 -b hi',
      'gh issue comment 7 -R $R -b hi', 'gh issue comment 7 -R org/{app,x} -b hi', 'gh pr merge $N -R acme/tool --squash',
      'gh api -X POST repositories/123/issues/7/comments -f body=x', 'gh api -X POST repos/$R/issues/7/comments -f body=x', "gh alias set 'pr pm' 'pr merge'",
    ]) assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, cmd);
    assert.match(why('git_config_count=1 git_config_key_0=remote.origin.mirror git_config_value_0=true git push origin') ?? 'allowed', LIMIT, 'lower-case git config names in Aker');
    assert.match(why('git config remote.origin.mirror true; git push origin') ?? 'allowed', LIMIT, 'git config written on the line in Aker');
    for (const cmd of ["Set-Item -Path ('env:GH_'+'REPO') -Value 'acme/tool'; gh issue comment 7 -b hi", "[Environment]::SetEnvironmentVariable('GH_REPO', 'acme/tool'); gh issue comment 7 -b hi"])
      assert.match(decide(fromPowerShell(cmd), '/tool', deps()) ?? 'allowed', TARGET, `PS> ${cmd}`);
  });

  test('a gh subcommand gh does not ship, an empty word, -h with a value or flags before api do not hide a limited command', () => {
    for (const cmd of [
      'gh pr pm 7 -R org/app --squash', 'gh pr "" merge --squash', "gh pr '' ready", 'gh pr --body -R merge 7 -R org/app --squash', 'gh issue -b -R comment 7 -R org/app -b hi',
      'gh repo edit -h https://x.example org/app --enable-auto-merge', 'gh -XPUT api repos/org/app/pulls/7/merge', 'gh -fbody=x api repos/org/app/issues/7/comments',
      'gh -X POST api repos/org/app/issues/7/comments -f body=x',
    ]) assert.match(why(cmd) ?? 'allowed', /limits its PR steward|merges without the pr-check/, `/aker: ${cmd}`);
    for (const cmd of ['gh pr checkout 7 -R org/app', 'gh pr view 7 -R org/app', 'gh pr merge --help', 'gh pr merge -h', 'gh issue list -R org/app', 'gh api repos/org/app/pulls/7']) assert.equal(why(cmd), null, cmd);
  });

  test('a plain literal command in a folder with no limits that names no limited repo stays allowed', () => {
    for (const cmd of [
      'gh pr merge 2 -R acme/tool --squash', 'gh pr comment 2 -R acme/tool -b hi', 'gh pr ready 2 -R acme/tool', 'git push -f origin task', 'git push origin task',
      'gh api repos/acme/tool/issues/2/comments -f body=x', 'cd /tool && gh pr close 2 -R acme/tool', 'git push origin $(git branch --show-current)',
      'gh pr comment 2 -R acme/tool -b "$(cat notes.md)"', 'gh pr comment 2 -R acme/tool --body="export GH_REPO first, then set GIT_DIR"',
      'git commit -m "read GIT_DIR=x and GH_REPO=y" && git push -f origin task', 'echo $GH_REPO; gh issue comment 7 -b x',
      'GIT_EDITOR=true git rebase --continue && git push --force-with-lease origin task', 'GIT_TERMINAL_PROMPT=0 git push -f origin task',
      'gh issue comment 7 -Racme/tool -b hi', 'gh run cancel 5 -Racme/tool', 'gh pr comment 7 -Racme/tool -b hi',
    ]) assert.equal(why(cmd, '/tool'), null, cmd);
    assert.equal(why('git push origin task'), null, 'a plain push in Aker');
  });

  test('-R, an inline GH_REPO or an inline GIT_DIR adds a repo and never drops the known folder', () => {
    for (const cmd of ['gh issue comment 7 -R acme/tool -b hi', 'GH_REPO=acme/tool gh issue comment 7 -b hi', 'gh workflow disable codeql.yml -R acme/tool', 'GIT_DIR=/tool/.git git push -f origin task', 'GIT_DIR=/tool/.git gh issue comment 7 -b hi'])
      assert.match(why(cmd) ?? 'allowed', LIMIT, cmd);
    assert.match(why('cd $X && gh issue comment 7 -R acme/tool -b hi', '/tool') ?? 'allowed', TARGET, 'an unknown folder may be Aker, whatever repo is written out');
  });

  test('a folder the wall cannot read is refused as unknown, $PWD and $(pwd) too', () => {
    for (const cmd of ['cd "$(pwd)" && git push --force-with-lease origin feat', 'cd $PWD && git push -f origin feat', 'cd `pwd` && gh pr close 7 -R acme/tool', 'cd - && git push -f origin feat', 'popd; gh pr close 7 -R acme/tool'])
      assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, cmd);
    assert.equal(why('cd $X && git push origin feat', '/tool'), null, 'a plain push is not limited');
    for (const cmd of ['PWD=/aker; cd $PWD && git push -f origin task', 'export PWD=/aker; cd "${PWD}" && git push -f origin task', 'pwd() { echo /aker; }; cd "$(pwd)" && git push -f origin task', 'function pwd { echo /aker; }; cd `pwd` && git push -f origin task'])
      assert.ok(why(cmd, '/tool'), `a line that sets PWD or defines pwd makes the folder unknown: ${cmd}`);
    const unknown = why('cd $X && git push -f origin task', '/tool');
    assert.match(unknown, TARGET);
    assert.doesNotMatch(unknown, /not allowed in Aker/);
  });

  test('a line that reads more than 20 folders is refused as unknown with no git read of them, and each folder costs its git calls once', () => {
    const cds = (n) => Array.from({ length: n }, (_, i) => `cd /t${i}`).join('; ');
    assert.match(why(`${cds(21)}; gh pr ready 2 -R acme/tool`, '/tool') ?? 'allowed', /cannot tell the target.*more than 20 folders/);
    const calls = [];
    const base = deps();
    const counted = { ...base, originUrl: (dir) => (calls.push(`origin ${dir}`), base.originUrl(dir)), mainCheckout: (dir) => (calls.push(`main ${dir}`), null) };
    assert.equal(why(`${cds(18)}; cd /tool; gh pr ready 2 -R acme/tool; gh pr comment 2 -R acme/tool -b hi`, '/tool', counted), null);
    for (let i = 0; i < 18; i++) assert.equal(calls.filter((c) => c.endsWith(`t${i}`)).length, 2, `t${i}`);
    calls.length = 0;
    assert.match(why(`${cds(25)}; gh pr ready 2 -R acme/tool`, '/tool', counted) ?? 'allowed', /more than 20 folders/);
    assert.deepEqual(calls.filter((c) => /t\d+$/.test(c)), []);
  });

  test('the wall stops reading folders after 15 s and refuses the line as too slow to check', () => {
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    try {
      // Each folder read takes 2 s of a fake clock: 3 folders fit in 15 s, 11 do not.
      const slow = { ...deps(), originUrl: (dir) => ((now += 2000), deps().originUrl(dir)) };
      const cds = (n) => Array.from({ length: n }, (_, i) => `cd /t${i}`).join('; ');
      assert.equal(why(`${cds(2)}; gh issue comment 7 -b hi -R acme/tool`, '/tool', slow), null);
      assert.match(why(`${cds(10)}; gh issue comment 7 -b hi -R acme/tool`, '/tool', slow) ?? 'allowed', /cannot tell the target \(the line is too slow to check\)/);
      assert.match(why(`gh issue comment 7 -b hi -R acme/tool; ${cds(10)}; gh issue comment 7 -b hi -R acme/tool; gh pr view 2`, '/tool', slow) ?? 'allowed', /too slow to check/);
    } finally {
      Date.now = real;
    }
  });

  test('a configured + refspec, an unknown folder and a named repo from another folder are refused too', () => {
    assert.match(why('git push origin', '/aker', deps({ configured: ['+refs/heads/task:refs/heads/task'] })), LIMIT);
    assert.match(why('cd $X && git push -f origin task'), LIMIT);
    assert.match(why('gh pr comment 7 -R org/app -b x', '/tool'), LIMIT);
    assert.match(why('gh api repos/org/app/issues/7/comments -f body=x', '/tool'), LIMIT);
  });

  test('allows fix pushes, reads, drafts and PR edits', () => {
    for (const cmd of [
      'git push origin HEAD:task',
      'git push -u origin task',
      'git push -o ci.skip origin task',
      'gh pr view 7 -R org/app --json comments',
      'gh pr checks 7 -R org/app',
      'gh pr create -R org/app --draft --fill',
      'gh pr edit 7 -R org/app --body x',
      'gh api repos/org/app/pulls/7/comments --paginate',
      'gh api graphql -f query="query { viewer { login } }"',
      'gh pr comment --help',
    ]) assert.equal(why(cmd), null, cmd);
  });

  test('HARNESS_OWNER_PR=1 on that command allows it', () => {
    for (const cmd of ['gh pr merge 7 -R org/app --squash', 'gh pr ready 7 -R org/app', 'gh pr comment 7 -R org/app -b x', 'gh api repos/org/app/issues/7/comments -f body=x', 'git push -f origin task'])
      assert.equal(why(`HARNESS_OWNER_PR=1 ${cmd}`), null, cmd);
  });

  test('only the value 1 is the override: HARNESS_OWNER_PR=0, yes or empty is refused', () => {
    for (const value of ['0', 'yes', 'true', ''])
      for (const cmd of ['gh pr merge 7 -R org/app --squash', 'gh pr ready 7 -R org/app', 'gh pr comment 7 -R org/app -b x', 'gh api repos/org/app/issues/7/comments -f body=x', 'git push -f origin task'])
        assert.match(why(`HARNESS_OWNER_PR=${value} ${cmd}`) ?? 'allowed', LIMIT, `HARNESS_OWNER_PR=${value} ${cmd}`);
  });

  test('post: true lets comments and reviews through, never merge, ready, reviewers or force push', () => {
    const d = deps({ post: true });
    for (const cmd of ['gh pr comment 7 -R org/app -b x', 'gh pr review 7 -R org/app --comment -b x', 'gh api repos/org/app/pulls/7/comments/1/replies -f body=x']) assert.equal(why(cmd, '/aker', d), null, cmd);
    for (const cmd of ['gh pr ready 7 -R org/app', 'gh pr merge 7 -R org/app', 'git push -f origin task', 'gh api repos/org/app/pulls/7/requested_reviewers -f reviewers[]=moe']) assert.match(why(cmd, '/aker', d), LIMIT, cmd);
  });

  test('other projects are untouched', () => {
    for (const cmd of ['gh pr ready 7 -R acme/tool', 'gh pr comment 7 -R acme/tool -b x', 'git push -f origin task', 'gh api repos/acme/tool/issues/7/comments -f body=x']) assert.equal(why(cmd, '/tool'), null, cmd);
  });

  test('a registry that cannot be read refuses these actions', () => {
    const broken = deps({ registry: () => { throw new Error('bad json'); } });
    assert.match(why('gh pr comment 7 -R acme/tool -b x', '/tool', broken), /projects\.json cannot be read/);
  });

  test('a gh api graphql mutation whose query file names a limited repo is refused', () => {
    writeFileSync(join(tmp, 'names-aker.graphql'), 'mutation { addComment(input: {subjectId: "x", body: "https://github.com/org/app/pull/7"}) { clientMutationId } }');
    writeFileSync(join(tmp, 'names-none.graphql'), 'mutation { addComment(input: {subjectId: "x", body: "hi"}) { clientMutationId } }');
    assert.match(why('gh api graphql -F query=@names-aker.graphql', tmp) ?? 'allowed', LIMIT);
    assert.equal(why('gh api graphql -F query=@names-none.graphql', tmp), null);
  });

  test('round 4 low forms: += and ${X:=}, an empty variable as the command, gh api -iX, a shell startup file, deep nesting', () => {
    for (const cmd of [
      'export GH_REPO+=$(cat f); gh issue comment 7 -b hi', 'declare -x GH_REPO+=x; gh issue comment 7 -b hi', 'typeset -x GH_REPO+=x; gh issue comment 7 -b hi',
      'export GH_REP{O,}=x; gh issue comment 7 -b hi', 'set -a; : ${GH_REPO:=$(cat f)}; gh issue comment 7 -b hi', 'GH_REPO+=x gh issue comment 7 -b hi',
      'export BASH_ENV=f; bash -c "gh pr comment 7 -R acme/tool -b x"', "ENV=f sh -i -c 'gh pr comment 7 -R acme/tool -b x'", "bash --rcfile f -i -c 'gh pr comment 7 -R acme/tool -b x'",
      'gh pr review -c $U -b ok -R acme/tool', 'gh pr review --comment "$(cat u)" -b ok -R acme/tool',
    ]) assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, cmd);
    for (const cmd of ['A+=1 gh pr merge 7 -R org/app --squash', 'HARNESS_OWNER_PR+=1 gh issue comment 7 -R org/app -b hi', '$NOPE gh pr merge 7 -R org/app --squash', '${NOPE} gh issue comment 7 -R org/app -b hi', 'gh api -iX DELETE repos/org/app/git/refs/heads/x'])
      assert.match(why(cmd, '/tool') ?? 'allowed', LIMIT, cmd);
    assert.match(why('gh api -iX PUT repos/org/app/pulls/7/merge', '/tool') ?? 'allowed', /merges without the pr-check requirement/);
    assert.match(why(`eval 'eval "eval \\"eval gh pr merge 7 -R org/app --squash\\""'`, '/tool') ?? 'allowed', /more than three levels deep/);
    for (const cmd of ['export A+=x; gh issue comment 7 -R acme/tool -b hi', '$NOPE gh pr merge 2 -R acme/tool --squash', 'gh pr review 7 -c -b ok -R acme/tool', `eval 'eval "eval \\"eval echo hi\\""'`, 'gh api -i repos/org/app/pulls/7'])
      assert.equal(why(cmd, '/tool'), null, cmd);
  });

  test('a text deeper than three levels is refused when it names gh, git or vercel in any form or builds a word', () => {
    for (const cmd of ['eval eval eval eval GH pr merge 7 -R org/app --squash', 'eval eval eval eval Git push -f origin task', 'eval eval eval eval VERCEL deploy --prod'])
      assert.match(why(cmd, '/tool') ?? 'allowed', /more than three levels deep/, cmd);
    for (const cmd of ["g''h pr merge 7 -R org/app --squash", 'g\\h pr merge 7 -R org/app --squash', '"G"H pr merge 7 -R org/app --squash', '$G pr merge 7 -R org/app --squash', '`echo g`h pr merge 7', '%G% pr merge 7'])
      assert.match(decide(cmd, '/tool', deps(), 4) ?? 'allowed', /more than three levels deep/, cmd);
    assert.equal(decide('npm test', '/tool', deps(), 4), null);
    // A script or a git alias at depth 3 is read at depth 4, not skipped.
    const script = join(tmp, 'deep-merge.sh');
    writeFileSync(script, 'gh pr merge 7 -R org/app --squash\n');
    assert.match(why(`eval eval eval bash ${script}`, '/tool') ?? 'allowed', /more than three levels deep/);
    // At depth 4 the wall reads no script: a text that runs a shell, a script file or a `!` alias is refused.
    for (const cmd of [`bash ${script}`, `b''ash ${script}`, 'sh', 'x.sh', `. ${script}`, 'source f', './m', 'cmd //c m', 'pwsh -File m', 'npx alias.x=!m'])
      assert.match(decide(cmd, '/tool', deps(), 4) ?? 'allowed', /more than three levels deep/, cmd);
    assert.equal(decide('echo hi', '/tool', deps(), 4), null);
    const q = (t) => `'${t.replace(/'/g, `'\\''`)}'`;
    assert.match(why(`sh -c ${q(`sh -c ${q(`sh -c ${q(`git -c 'alias.x=!bash ${script}' x`)}`)}`)}`, '/aker') ?? 'allowed', /more than three levels deep/);
  });

  test('PowerShell: Set-Location -Path:(...) and Set-Item with the built path after -Value make the target unknown', () => {
    for (const cmd of ['Set-Location -Path:(gc f); git push -f origin task', "Set-Item -Value (gc f) -Path ('en'+'v:'+$n); gh issue comment 7 -b hi", "New-Item -Value (gc f) ('en'+'v:'+$n); gh issue comment 7 -b hi"])
      assert.match(decide(fromPowerShell(cmd), '/tool', deps()) ?? 'allowed', TARGET, cmd);
  });

  test('a push of a branch the wall cannot read is refused with that reason, not as a force push', () => {
    for (const cmd of ['git push origin "$(git branch --show-current)"', 'git push -u origin "$(git rev-parse --abbrev-ref HEAD)"'])
      assert.match(why(cmd) ?? 'allowed', /`git push of a remote or branch that the wall cannot read` is not allowed in Aker/, cmd);
  });

  test('PowerShell and cmd env writes and folder changes the wall cannot read make the target unknown', () => {
    for (const cmd of [
      "Set-Item -Path ('en'+'v:GH_REPO') -Value (gc f); gh issue comment 7 -b hi", "New-Item -Path ('en'+'v:GH_REPO') -Value (gc f); gh issue comment 7 -b hi",
      "$p = 'en'+'v:GH_REPO'; si $p (gc f); gh issue comment 7 -b hi", "[Environment]::('SetEnvironment'+'Variable')('GH_REPO', (gc f)); gh issue comment 7 -b hi",
      'Push-Location -Path (gc f); git push -f origin task', 'sl -LiteralPath (gc f); git push -f origin task', 'gc f | sl; git push -f origin task',
    ]) assert.match(decide(fromPowerShell(cmd), '/tool', deps()) ?? 'allowed', TARGET, cmd);
    for (const cmd of ['cmd /c "set /p GH_REPO=<f && gh issue comment 7 -b hi"', 'cmd /c "cd /d %X% && git push -f origin task"', 'cmd /c "pushd %X% && git push -f origin task"', "xargs -I{} sh -c 'cd {} && git push -f origin task' < f"])
      assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, cmd);
    assert.equal(decide(fromPowerShell("Set-Location -Path 'C:\\Program Files (x86)'; git push -f origin task"), '/tool', deps()), null);
    assert.equal(decide(fromPowerShell('Set-Item -Path .\\x.txt -Value hi; gh issue comment 7 -R acme/tool -b hi'), '/tool', deps()), null);
  });

  test('an env read in a path, a cmd %NAME% read and a file path with a target name do not hide the target', () => {
    const saved = process.env.USERPROFILE;
    process.env.USERPROFILE = WIN ? 'C:\\Users\\me' : '/home/me';
    try {
      for (const cmd of ['cd $env:USERPROFILE\\Projects\\tool; git push origin task', 'Set-Location "$env:USERPROFILE\\Projects\\tool"; git push origin task', 'cd ${env:USERPROFILE}\\Projects\\tool; git push origin task'])
        assert.equal(decide(fromPowerShell(cmd), '/tool', deps()), null, `PS> ${cmd}`);
      for (const cmd of ['cmd /c "cd /d %USERPROFILE%\\Projects\\tool && git push origin task"', 'cat scripts/gh_release.sh; gh pr merge 2 -R acme/tool --squash'])
        assert.equal(why(cmd, '/tool'), null, cmd);
      // A write, a read with no path after it, a cmd `set` and a file that `call` runs are still read as before.
      for (const cmd of ['$env:USERPROFILE = "C:\\aker"; cd $env:USERPROFILE\\x; git push -f origin task', 'cd $env:USERPROFILE; git push -f origin task', '$a = $env:GH_REPO = "org/app"; gh issue comment 7 -b hi', 'Set-Item Env:/GH_REPO (gc f); gh issue comment 7 -b hi'])
        assert.match(decide(fromPowerShell(cmd), '/tool', deps()) ?? 'allowed', /limits its PR steward/, `PS> ${cmd}`);
      for (const cmd of ['cmd /c "set GH_REPO=%USERPROFILE%&& gh issue comment 7 -b hi"', 'cmd /c "call scripts\\gh_env.cmd && gh issue comment 7 -b hi"'])
        assert.match(why(cmd, '/tool') ?? 'allowed', TARGET, cmd);
    } finally {
      if (saved === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = saved;
    }
  });

  test('PowerShell goes through the same wall', () => {
    assert.match(decide(fromPowerShell('gh pr ready 7 -R org/app; git push --force origin task'), '/aker', deps()), LIMIT);
  });
});

describe('pr-automerge', () => {
  const deps = { originUrl: () => 'https://github.com/acme/tool.git', mainCheckout: () => null, defaultBranch: () => 'main', branch: () => 'task', branchExists: () => false, config: () => null, configAll: () => [], registry: () => [], prCheck: () => ({ code: 0, out: '' }) };
  const run = (cmd, shell) => decideRaw(shell === 'ps' ? fromPowerShell(cmd) : cmd, '/tool', deps);

  test('every way to run it is refused', () => {
    for (const [cmd, shell] of [
      ['node cos.mjs pr-automerge acme/app#7'],
      ['node cos.mjs pr-automerge acme/app#7 --dry-run'],
      ['node ~/Projects/claude-harness/cos.mjs pr-automerge acme/app#7'],
      ['node "C:/Users/a b/claude-harness/cos.mjs" pr-automerge acme/app#7'],
      ['node --no-warnings cos.mjs pr-automerge acme/app#7'],
      ['cd /h && node cos.mjs "pr-auto"merge acme/app#7'],
      ["node cos.mjs $'pr-\\x61utomerge' acme/app#7"],
      ['./cos.mjs pr-automerge acme/app#7'],
      ['timeout 60 node cos.mjs pr-automerge acme/app#7'],
      ['npx cos.mjs pr-automerge acme/app#7'],
      ['node queue.mjs run node cos.mjs pr-automerge acme/app#7'],
      ['sh -c "node cos.mjs pr-automerge acme/app#7"'],
      ["echo 'node cos.mjs pr-automerge acme/app#7' | bash"],
      ['node $SCRIPT pr-automerge acme/app#7'],
      ['node c?s.mjs pr-automerge acme/app#7'],
      ["node -e \"import('./pr-sweep.mjs').then((m) => m.runAutoMerge(['acme/app#7']))\""],
      ["node <<'EOF'\nimport('./pr-sweep.mjs').then((m) => m.runAutoMerge(['acme/app#7']));\nEOF"],
      ['& node C:\\h\\cos.mjs pr-automerge acme/app#7', 'ps'],
      ["Start-Process node -ArgumentList 'cos.mjs','pr-automerge','acme/app#7'", 'ps'],
      ['cmd //c "node cos.mjs pr-automerge acme/app#7"'],
    ]) assert.match(run(cmd, shell) ?? 'allowed', /pr-automerge/, cmd);
  });

  test('a cos.mjs command the wall cannot read is refused as "cannot tell"', () => {
    for (const [cmd, shell] of [
      ['node cos.mjs $CMD acme/app#7'],
      ['node cos.mjs "$(cat cmd.txt)" acme/app#7'],
      ['node cos.mjs pr-{automerge,sweep} acme/app#7'],
      ['echo acme/app#7 | xargs node cos.mjs'],
      ['node cos.mjs %CMD% acme/app#7'],
      ['node cos.mjs @args', 'ps'],
      ['s=cos.mjs; node $s $c'],
      ['c="node cos.mjs pr-automerge"; $c acme/app#7'],
    ]) assert.match(run(cmd, shell) ?? 'allowed', /cannot tell/, cmd);
  });

  test('other cos.mjs commands and reading the code stay allowed', () => {
    for (const cmd of [
      'node cos.mjs pr-sweep --json',
      'node cos.mjs pr-check acme/app#7',
      'node cos.mjs status "$ARGS"',
      'grep -n pr-automerge cos.mjs',
      'git log -S pr-automerge -- cos.mjs',
      'echo "cos.mjs pr-automerge is for the owner"',
    ]) assert.equal(run(cmd), null, cmd);
  });
});

describe('the steward reply', () => {
  const project = (over = {}) => ({ id: 'aker', name: 'Aker', checkouts: [], repos: ['org/app'], public: { branches: ['main'], remotes: [], notes: [] }, stewardLimits: { authors: ['Me'], post: false }, ...over });
  const deps = ({ author = () => 'me', registry = () => [project()] } = {}) => ({ originUrl: () => 'https://github.com/org/app.git', mainCheckout: () => null, defaultBranch: () => 'main', branch: () => 'task', branchExists: () => false, config: () => null, configAll: () => [], prCheck: () => ({ code: 0, out: '' }), registry, prAuthor: author });
  const PATH = 'repos/org/app/pulls/7/comments/99/replies';
  const BODY = 'Reviewed by Ayaan: fixed in 1a2b3c4, the migration now skips an index that already exists.';
  const reply = (body = BODY, path = PATH, flag = '-f') => `gh api ${path} ${flag} body='${body}'`;
  const why = (cmd, d = deps(), shell) => decideRaw(shell === 'ps' ? fromPowerShell(cmd) : cmd, '/aker', d, 0, {}, cmd);
  const refused = (cmd, d, shell) => assert.match(why(cmd, d, shell) ?? 'allowed', /limits its PR steward/, cmd);

  test('the exact reply on an owner PR is allowed, in Bash and PowerShell', () => {
    const asked = [];
    const d = deps({ author: (repo, n, timeout) => (asked.push([repo, n, timeout > 0 && timeout <= 10_000]), 'ME') });
    for (const cmd of [reply(), reply(BODY, PATH, '--raw-field'), `gh api ${PATH} -X POST -f body='${BODY}'`, reply('Reviewed by Ayaan: no change, $x `y` (z) | ; & stay as text.'), reply(`Reviewed by Ayaan:${'a'.repeat(262)}`), `${reply()}\n`]) assert.equal(why(cmd, d), null, cmd);
    assert.equal(why(reply(), d, 'ps'), null, 'PowerShell');
    assert.deepEqual(asked[0], ['org/app', '7', true]);
  });

  test('the path must match exactly', () => {
    for (const path of ['/repos/org/app/pulls/7/comments/99/replies', `${PATH}/`, `${PATH}?x=1`, `https://api.github.com/${PATH}`, 'repos/org/app/issues/7/comments', 'repos/org/app/pulls/7/comments', 'repos/org/app/pulls/comments/99/replies', 'repos/org/app/pulls/7/comments/abc/replies', 'repos/{owner}/{repo}/pulls/7/comments/99/replies', 'repos/org/app/pulls/7/reviews']) refused(reply(BODY, path));
  });

  test('the repo must be one of the project repos, and the PR author a listed author', () => {
    refused(reply(BODY, 'repos/org/other/pulls/7/comments/99/replies'));
    refused(reply(), deps({ registry: () => [project({ repos: [] })] }));
    refused(reply(), deps({ author: () => 'moe' }));
    refused(reply(), deps({ author: () => null }));
    refused(reply(), deps({ author: () => '' }));
    refused(reply(), deps({ author: () => { throw new Error('gh failed'); } }));
    refused(reply(), deps({ registry: () => [project(), project({ id: 'two', stewardLimits: { authors: ['other'], post: false } })] }));
    refused(reply(), deps({ registry: () => { throw new Error('bad json'); } }));
  });

  test('only one raw body field, and no other flag or method', () => {
    for (const cmd of [
      reply(BODY, PATH, '-F'),
      reply(BODY, PATH, '--field'),
      `${reply()} -f event=APPROVE`,
      `${reply()} -F body=@secret.txt`,
      `${reply()} --input x.json`,
      `${reply()} -H 'Accept: x'`,
      `${reply()} --hostname evil.example`,
      `${reply()} -X PATCH`,
      `${reply()} -X DELETE`,
      `${reply()} --jq .id`,
      `gh api ${PATH} -f in_reply_to=1`,
      `gh api ${PATH} -f 'body=${BODY}'`,
      `gh api ${PATH} -f body="${BODY}"`,
      `gh api ${PATH} -f body=x`,
    ]) refused(cmd);
  });

  test('the body is one plain line of at most 280 characters that starts with the mark', () => {
    for (const body of ['Looks good', ' Reviewed by Ayaan: x', 'reviewed by ayaan: x', `Reviewed by Ayaan:${'a'.repeat(263)}`, 'Reviewed by Ayaan: a\nb', 'Reviewed by Ayaan: a\tb', 'Reviewed by Ayaan: say "hi"', 'Reviewed by Ayaan: a\\b', 'Reviewed by Ayaan: a’ ; x ’', 'Reviewed by Ayaan: café']) refused(reply(body));
  });

  test('a character other than a space, tab or newline after the line is refused: Bash adds it to the body', () => {
    for (const c of ['\u00a0', '\u2028', '\u3000', '\ufeff', '\v', '\f', '\r']) {
      refused(`${reply()}${c}`);
      refused(`${reply()}${c.repeat(5000)}`);
    }
    assert.equal(why(` \t${reply()} \t\n`), null);
  });

  test('nothing else may be on the line, and nothing may expand', () => {
    for (const cmd of [
      `${reply()}; gh pr ready 7 -R org/app`,
      `${reply()} && echo done`,
      `cd /aker && ${reply()}`,
      `GH_HOST=evil.example ${reply()}`,
      `B=x; ${reply()}`,
      `sh -c "${reply('Reviewed by Ayaan: x')}"`,
      `gh api ${PATH} -f body='Reviewed by Ayaan: '"$X"`,
      `gh api ${PATH} -f body='Reviewed by Ayaan: x'$(cat f)`,
      `gh api repos/org/app/pulls/$N/comments/99/replies -f body='${BODY}'`,
    ]) refused(cmd);
    for (const cmd of [`$r = ${reply()}`, `${reply()} <# note #>`, `gh api ${PATH} -f body="Reviewed by Ayaan: $x"`]) refused(cmd, deps(), 'ps');
  });

  test('every other post stays refused', () => {
    refused('gh pr comment 7 -R org/app -b x');
    refused("gh api repos/org/app/issues/7/comments -f body='Reviewed by Ayaan: x'");
    refused("gh api repos/org/app/pulls/7/reviews -f body='Reviewed by Ayaan: x'");
  });
});

