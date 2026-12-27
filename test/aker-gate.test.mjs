import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failedIds, newIds, report } from '../gates/pytest-compare.mjs';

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
  assert.deepEqual([...failedIds(log)], [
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

test('an inherited failure is not new, and a different one is', () => {
  const base = failedIds(summary('FAILED tests/test_a.py::test_old - x', 'FAILED tests/test_a.py::test_gone - x'));
  const head = failedIds(summary('FAILED tests/test_a.py::test_old - y', 'FAILED tests/test_a.py::test_broke - z'));
  const added = newIds(base, head);
  assert.deepEqual(added, ['tests/test_a.py::test_broke']);
  assert.equal(report(base, head, added), 'FAILED tests/test_a.py::test_broke\nFailing test ids: base 2, head 2, new 1, fixed 1.');
});

test('the report shows at most 30 new ids, and the counts last', () => {
  const added = Array.from({ length: 34 }, (_, i) => `tests/test_a.py::test_${i}`);
  const lines = report(new Set(), new Set(added), added).split('\n');
  assert.equal(lines.filter((l) => l.startsWith('FAILED ')).length, 30);
  assert.deepEqual(lines.slice(-2), ['... and 4 more', 'Failing test ids: base 0, head 34, new 34, fixed 0.']);
});
