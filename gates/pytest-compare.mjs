// Compares the failing test ids of two pytest runs.

// Parts of a parametrized id that change from run to run.
const VOLATILE = [
  [/\d{4}-\d\d-\d\d([T _]\d\d[:_]?\d\d([:_]?\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?/g, "<time>"],
  [/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}/gi, "<uuid>"],
  [/0x[0-9a-f]+/gi, "<addr>"],
  [/\b1\d{9}(\.\d+)?\b/g, "<epoch>"],
];

const stable = (id) => id.replace(/\[.*\]$/, (params) => VOLATILE.reduce((p, [find, name]) => p.replace(find, name), params));

/** Change it when the meaning of a result changes. It is part of the base cache key, so an old result never mixes. */
export const COMPARE_VERSION = 2;

/**
 * The count of failures of each FAILED and ERROR node id in the "short test summary info" lines of `pytest -q -rfE`.
 * Two cases of one test can differ only in a time. They share one id, so the count shows one more failing case.
 */
export function failedIds(log) {
  const found = log.matchAll(/^(?:FAILED|ERROR) (tests\/[^ [\r\n]+(?:\[.*?\])?)(?= - |\r?$)/gm);
  const counts = new Map();
  for (const [, raw] of found) {
    const id = stable(raw);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export const fileOf = (id) => id.split("::")[0];

/** The shard each test file ran in, from the "shard <n> <file>" lines of aker-ai-platform-pytest.sh. */
export const shardsOf = (log) => new Map([...log.matchAll(/^shard (\d+) (tests\/.+?)\r?$/gm)].map(([, n, file]) => [file, Number(n)]));

/** The shards that ran the files of the new failures. */
export const rerunShards = (added, shards) => [...new Set(added.map((id) => shards.get(fileOf(id))).filter((n) => n !== undefined))].sort((a, b) => a - b);

const moreThan = (counts, base, id) => (counts.get(id) ?? 0) > (base.get(id) ?? 0);

/** A new failure that the rerun of its shard repeats stays new. One that passes is a flake. Without a shard, it stays new. */
export function splitFlaky(added, base, shards, repeated) {
  const flaky = added.filter((id) => shards.has(fileOf(id)) && !moreThan(repeated, base, id));
  return { added: added.filter((id) => !flaky.includes(id)), flaky };
}

/** The ids that fail more often in the head than in the base. */
export const newIds = (base, head) => [...head.keys()].filter((id) => moreThan(head, base, id)).sort();

const total = (counts) => [...counts.values()].reduce((a, b) => a + b, 0);
const excess = (counts, other) => [...counts].reduce((sum, [id, n]) => sum + Math.max(0, n - (other.get(id) ?? 0)), 0);

/** The text the gate shows: new failures first, then the flakes that passed on the rerun, then the counts. */
export function report(base, head, added, flaky = []) {
  const shown = added.slice(0, 30).map((id) => (head.get(id) > 1 ? `FAILED ${id} (${head.get(id)} cases here, ${base.get(id) ?? 0} in the base)` : `FAILED ${id}`));
  if (added.length > shown.length) shown.push(`... and ${added.length - shown.length} more`);
  shown.push(...flaky.map((id) => `Flaky, passed on the rerun: ${id}`));
  const fresh = excess(new Map(added.map((id) => [id, head.get(id)])), base);
  return [...shown, `Failures: base ${total(base)}, head ${total(head)}, new ${fresh}, fixed ${excess(base, head)}.`].join("\n");
}
