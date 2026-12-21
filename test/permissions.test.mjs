import { pathToFileURL as __pu } from 'node:url';
const __u = (p) => (/^[a-zA-Z]:/.test(p) ? __pu(p).href : p);
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const { denyRules, parseProtectedPaths } = await import(__u(join(ROOT, 'permissions.mjs')));
const generic = JSON.parse(readFileSync(join(ROOT, 'global', 'permissions.json'), 'utf8'));
const PATH = 'app/tests/golden_example.py';

describe('global/permissions.json', () => {
  test('names the git commands for both shells and the secret env files', () => {
    for (const tool of ['Bash', 'PowerShell']) {
      for (const cmd of ['git reset --hard*', 'git clean*', 'git checkout -- *', 'git restore*', 'git stash drop*']) {
        assert.ok(generic.deny.includes(`${tool}(${cmd})`), `${tool}(${cmd})`);
      }
    }
    for (const f of ['.env', '.env.local', '.env.*.local', '.env.development', '.env.dev', '.env.production', '.env.prod', '.env.staging', '.env.test']) {
      assert.ok(generic.deny.includes(`Read(//**/${f})`), f);
    }
  });
  test('leaves .env.example readable', () => {
    assert.equal(generic.deny.some((r) => r.includes('example')), false);
  });
});

describe('denyRules', () => {
  test('with no registry it returns the generic rules only', () => {
    assert.deepEqual(denyRules(generic, null), generic.deny);
    assert.deepEqual(denyRules(generic, undefined), generic.deny);
    assert.deepEqual(denyRules(generic, { projects: [] }), generic.deny);
  });
  test('adds one Edit rule per protected path after the generic rules', () => {
    const rules = denyRules(generic, { projects: [{ id: 'a', protectedPaths: [PATH, 'x.txt'] }, { id: 'b' }, { id: 'c', protectedPaths: [PATH] }] });
    assert.deepEqual(rules, [...generic.deny, `Edit(//**/${PATH})`, 'Edit(//**/x.txt)']);
  });
  test('does not mutate its input', () => {
    const before = JSON.stringify(generic);
    denyRules(generic, { projects: [{ id: 'a', protectedPaths: [PATH] }] });
    assert.equal(JSON.stringify(generic), before);
  });
  test('throws a clear error for a malformed protectedPaths, naming the project', () => {
    const bad = (v) => () => denyRules(generic, { projects: [{ id: 'acme', protectedPaths: v }] });
    assert.throws(bad('a.txt'), /acme.*protectedPaths must be a list/);
    assert.throws(bad(['']), /protectedPaths\[0\].*non-empty/);
    assert.throws(bad([3]), /non-empty string/);
    assert.throws(bad(['a\\b.txt']), /forward slashes/);
    assert.throws(bad(['/abs/a.txt']), /relative/);
    assert.throws(bad(['C:/a.txt']), /relative/);
    assert.throws(bad(['a/../b.txt']), /"\.\."/);
    for (const v of [' a.txt', 'a.txt ', './a.txt', 'tests/']) assert.throws(bad([v]), /must name a file or a glob/, v);
    for (const v of ['*', '**', '**/*', '*.*', '*.js', '**/*.py']) assert.throws(bad([v]), /wildcard in every part/, v);
  });
  test('throws for a permissions file with no deny list', () => {
    assert.throws(() => denyRules({}, null), /permissions\.json/);
    assert.throws(() => denyRules({ deny: ['ok', ''] }, null), /permissions\.json/);
  });
  test('throws for a registry whose projects is not a list', () => {
    assert.throws(() => denyRules(generic, { projects: {} }), /projects\.json/);
  });
});

describe('parseProtectedPaths', () => {
  test('a missing key is an empty list', () => assert.deepEqual(parseProtectedPaths(undefined), []));
  test('a valid list passes through', () => assert.deepEqual(parseProtectedPaths([PATH]), [PATH]));
  test('a glob with one part named in full is valid', () => assert.deepEqual(parseProtectedPaths(['tests/golden/**', 'tests/test_*_golden.py']), ['tests/golden/**', 'tests/test_*_golden.py']));
});
