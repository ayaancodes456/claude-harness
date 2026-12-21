import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { evaluatePr, policyFor, runPrCheck } from '../cos-tools.mjs';
import { requiredCheckStates, resolveRequiredChecks } from '../required-checks.mjs';

const BODY = `Outcome: done.

## Asked vs delivered

Asked:
> "Fix the login page."

Delivered:
- Login fix (answers: "Fix the login page")

Not asked, suggested:
- none

Open questions for the owner:
- none

Scope review: pass (scope reviewer subagent, opus)

Code review: independent reviewer, Opus subagent, found nothing.
Security audit: no findings.
Phone screenshots at 375 and 390 are attached.

## pstack checklist
- [x] poteto-mode loaded
- [x] Design: one small module, no new layers
- [x] deslop: removed two stray logs
- [x] no-comments: deleted one narrating comment
- [x] Independent review: reviewer subagent, Opus, found nothing
`;
const run = (name, status, conclusion, workflowName = '') => ({ __typename: 'CheckRun', name, workflowName, status, conclusion });
const done = (name, conclusion = 'SUCCESS', wf) => run(name, 'COMPLETED', conclusion, wf);
// The real Aker shape: only CodeQL runs.
const AKER = [done('Analyze (python)', 'SUCCESS', 'CodeQL'), done('Analyze (javascript-typescript)', 'SUCCESS', 'CodeQL'), done('CodeQL', 'SUCCESS', '')];
const pr = (rollup) => ({ body: BODY, files: [{ path: 'app/page.tsx' }], statusCheckRollup: rollup });
const line = (r) => r.lines.find((l) => l.name === 'required-checks');
const stateOf = (entry, rollup) => requiredCheckStates(resolveRequiredChecks([entry]), rollup)[0].state;
const req = (list) => ({ requiredChecks: resolveRequiredChecks(list) });

describe('resolveRequiredChecks', () => {
  test('accepts names and {name, waived} entries; no key is an empty list', () => {
    assert.deepEqual(resolveRequiredChecks(undefined), []);
    assert.deepEqual(resolveRequiredChecks([]), []);
    assert.deepEqual(resolveRequiredChecks(['backend-tests', { name: 'Test Services', waived: 'CI disabled' }]), [
      { name: 'backend-tests', waived: null },
      { name: 'Test Services', waived: 'CI disabled' },
    ]);
  });
  test('throws on a malformed list', () => {
    for (const bad of ['x', {}, [''], ['  '], [1], [null], [['a']], [{ waived: 'r' }], [{ name: 'a', waived: '' }], [{ name: 'a', waived: true }], [{ name: 'a', extra: 1 }], ['A', 'a'], ['A', { name: 'a', waived: 'r' }]]) {
      assert.throws(() => resolveRequiredChecks(bad), /requiredChecks/, JSON.stringify(bad));
    }
  });
});

describe('requiredCheckStates', () => {
  test('none matched is missing', () => assert.equal(stateOf('backend-tests', AKER), 'missing'));
  test('an empty or absent rollup is missing', () => {
    assert.equal(stateOf('x', []), 'missing');
    assert.equal(stateOf('x', undefined), 'missing');
  });
  test('any matched check not completed is pending', () => {
    assert.equal(stateOf('t', [done('t'), run('t', 'IN_PROGRESS', '')]), 'pending');
    assert.equal(stateOf('t', [run('t', 'QUEUED', null)]), 'pending');
    assert.equal(stateOf('t', [{ context: 't', state: 'PENDING' }]), 'pending');
  });
  test('only skipped or neutral non-successes are skipped', () => {
    assert.equal(stateOf('t', [done('t', 'SKIPPED')]), 'skipped');
    assert.equal(stateOf('t', [done('t', 'NEUTRAL'), done('t', 'SUCCESS')]), 'skipped');
  });
  test('a failure, cancel or timeout is failed, even beside a skip', () => {
    for (const k of ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED']) assert.equal(stateOf('t', [done('t', k)]), 'failed', k);
    assert.equal(stateOf('t', [done('t', 'SKIPPED'), done('t', 'FAILURE')]), 'failed');
    assert.equal(stateOf('t', [{ context: 't', state: 'FAILURE' }]), 'failed');
  });
  test('all matched checks SUCCESS is ok', () => {
    assert.equal(stateOf('t', [done('t'), done('t')]), 'ok');
    assert.equal(stateOf('t', [{ context: 't', state: 'SUCCESS' }]), 'ok');
  });
  test('matches by check name, workflow name, or "workflow / name", case-insensitive', () => {
    assert.equal(stateOf('ANALYZE (PYTHON)', AKER), 'ok');
    assert.equal(stateOf('codeql', AKER), 'ok');
    assert.equal(stateOf('codeql / analyze (python)', AKER), 'ok');
    assert.equal(stateOf('Test Services / backend-tests', [done('backend-tests', 'SUCCESS', 'Test Services')]), 'ok');
    assert.equal(stateOf('Test Services', [done('backend-tests', 'FAILURE', 'Test Services')]), 'failed');
    assert.equal(stateOf('python', AKER), 'missing', 'no substring match');
  });
  test('a pending run of a workflow beats a finished one of the same name', () => {
    assert.equal(stateOf('CodeQL', [done('a', 'SUCCESS', 'CodeQL'), run('b', 'IN_PROGRESS', '', 'CodeQL')]), 'pending');
  });
});

describe('the required-checks line in evaluatePr', () => {
  test('no key or an empty list: n/a, and the other lines are unchanged', () => {
    assert.equal(line(evaluatePr(pr(AKER))).status, 'n/a');
    assert.match(line(evaluatePr(pr(AKER))).note, /no required checks named for this project in projects\.json/);
    assert.equal(line(evaluatePr(pr(AKER), req([]))).status, 'n/a');
    const names = (r) => r.lines.map((l) => `${l.name}:${l.status}`).filter((s) => !s.startsWith('required-checks'));
    assert.deepEqual(names(evaluatePr(pr(AKER), req([]))), names(evaluatePr(pr(AKER))));
  });
  test('every entry ok: pass, with the names', () => {
    const l = line(evaluatePr(pr(AKER), req(['CodeQL', 'Analyze (python)'])));
    assert.equal(l.status, 'pass');
    assert.match(l.note, /CodeQL, Analyze \(python\)/);
  });
  test('a waived entry that ran and passed says the waiver can go', () => {
    const l = line(evaluatePr(pr(AKER), req([{ name: 'CodeQL', waived: 'was off' }])));
    assert.equal(l.status, 'pass');
    assert.match(l.note, /the waiver for CodeQL can go: it ran and passed/);
  });
  test('a missing non-waived entry is FAIL and names the entry', () => {
    const l = line(evaluatePr(pr(AKER), req(['backend-tests'])));
    assert.equal(l.status, 'FAIL');
    assert.match(l.note, /required check "backend-tests" did not run/);
  });
  test('a skipped non-waived entry is FAIL', () => {
    const l = line(evaluatePr(pr([...AKER, done('backend-tests', 'SKIPPED', 'Test Services')]), req(['backend-tests'])));
    assert.equal(l.status, 'FAIL');
    assert.match(l.note, /"backend-tests" was skipped/);
  });
  test('a failed or pending non-waived entry is FAIL', () => {
    assert.match(line(evaluatePr(pr([...AKER, done('t', 'FAILURE')]), req(['t']))).note, /"t" failed/);
    assert.match(line(evaluatePr(pr([...AKER, run('t', 'IN_PROGRESS', '')]), req(['t']))).note, /"t" has not finished/);
  });
  test('every entry names its state when several are not ok', () => {
    const l = line(evaluatePr(pr(AKER), req(['a', 'b'])));
    assert.match(l.note, /"a" did not run/);
    assert.match(l.note, /"b" did not run/);
  });
  test('Aker: only CodeQL ran and "Test Services" is waived: FLAG with the reason', () => {
    const l = line(evaluatePr(pr(AKER), req([{ name: 'Test Services', waived: 'Test Services CI is disabled' }])));
    assert.equal(l.status, 'FLAG');
    assert.match(l.note, /"Test Services" did not run; waived: Test Services CI is disabled/);
  });
  test('a non-waived entry beside a waived one still fails', () => {
    const l = line(evaluatePr(pr(AKER), req([{ name: 'Test Services', waived: 'off' }, 'backend-tests'])));
    assert.equal(l.status, 'FAIL');
  });
  test('--allow-no-checks does not waive a required check', () => {
    const r = evaluatePr(pr([]), { allowNoChecks: true, ...req(['backend-tests']) });
    assert.equal(line(r).status, 'FAIL');
  });
  test('the checks line stays as it was', () => {
    const r = evaluatePr(pr(AKER), req(['backend-tests']));
    assert.equal(r.lines.find((l) => l.name === 'checks').status, 'pass');
  });
});

describe('pr-check wiring', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reqchecks-'));
  const registry = (project) => {
    const f = join(dir, `p${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify({ projects: [{ id: 'aker', name: 'Aker', checkouts: [], repos: ['aker-holdings/Aker-AI-Platform'], ...project }] }));
    return f;
  };
  const check = (reg, rollup = AKER) => {
    const out = [];
    const errs = [];
    const code = runPrCheck(['--registry', reg, '-R', 'aker-holdings/aker-ai-platform', '534'], { fetchPr: () => pr(rollup), out: (l) => out.push(l), err: (l) => errs.push(l) });
    return { code, text: out.join('\n'), errs: errs.join('\n') };
  };
  test('the repo match ignores case, and the project key reaches the line', () => {
    assert.deepEqual(policyFor('AKER-HOLDINGS/aker-ai-platform', registry({ requiredChecks: ['x'] })).requiredChecks, [{ name: 'x', waived: null }]);
  });
  test('no registry file is no policy; a registry that is not JSON stops pr-check', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reg-'));
    assert.deepEqual(policyFor('aker-holdings/aker-ai-platform', join(dir, 'absent.json')).requiredChecks, []);
    const broken = join(dir, 'projects.json');
    writeFileSync(broken, '{ "projects": [');
    const { code, text, errs } = check(broken);
    assert.equal(code, 2);
    assert.equal(text, '');
    assert.match(errs, /projects\.json can't be read/);
  });
  test('waived "Test Services" on an Aker rollup: FLAG, and pr-check does not fail for it', () => {
    const { code, text } = check(registry({ requiredChecks: [{ name: 'Test Services', waived: 'CI disabled' }] }));
    assert.match(text, /required-checks[^\n]*FLAG/);
    assert.equal(code, 0);
  });
  test('the same entry, not waived: FAIL and pr-check fails', () => {
    const { code, text } = check(registry({ requiredChecks: ['Test Services'] }));
    assert.match(text, /required-checks[^\n]*FAIL/);
    assert.equal(code, 1);
  });
  test('a malformed list fails closed', () => {
    const { code, errs } = check(registry({ requiredChecks: [{ name: 'a', waived: '' }] }));
    assert.equal(code, 2);
    assert.match(errs, /requiredChecks/);
  });
  test('no key: the old behaviour, exit 0 on a green PR', () => {
    const { code, text } = check(registry({}));
    assert.match(text, /required-checks[^\n]*n\/a/);
    assert.equal(code, 0);
  });
  test('cleanup', () => rmSync(dir, { recursive: true, force: true }));
});
