// Compares the failing test ids of two pytest runs.

// Parts of a parametrized id that change from run to run.
const VOLATILE = [
  [/\d{4}-\d\d-\d\d([T _]\d\d[:_]?\d\d([:_]?\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?/g, "<time>"],
  [/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}/gi, "<uuid>"],
  [/0x[0-9a-f]+/gi, "<addr>"],
  [/\b1\d{9}(\.\d+)?\b/g, "<epoch>"],
];

const stable = (id) => id.replace(/\[.*\]$/, (params) => VOLATILE.reduce((p, [find, name]) => p.replace(find, name), params));

/**
 * The FAILED and ERROR node ids in the "short test summary info" lines of `pytest -q -rfE`.
 * Two cases of one test can differ only in a time. The second one gets " (case 2)", and so on,
 * so one more failing case of a test is a new id.
 */
export function failedIds(log) {
  const found = log.matchAll(/^(?:FAILED|ERROR) (tests\/[^ [\r\n]+(?:\[.*?\])?)(?= - |\r?$)/gm);
  const seen = new Map();
  return new Set([...found].map((m) => {
    const id = stable(m[1]);
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return n === 1 ? id : `${id} (case ${n})`;
  }));
}

export const fileOf = (id) => id.split("::")[0];

/** The shard each test file ran in, from the "shard <n> <file>" lines of aker-ai-platform-pytest.sh. */
export const shardsOf = (log) => new Map([...log.matchAll(/^shard (\d+) (tests\/.+?)\r?$/gm)].map(([, n, file]) => [file, Number(n)]));

/** The shards that ran the files of the new failures. */
export const rerunShards = (added, shards) => [...new Set(added.map((id) => shards.get(fileOf(id))).filter((n) => n !== undefined))].sort((a, b) => a - b);

/** A new failure that the rerun of its shard repeats stays new. One that passes is a flake. Without a shard, it stays new. */
export function splitFlaky(added, shards, repeated) {
  const flaky = added.filter((id) => shards.has(fileOf(id)) && !repeated.has(id));
  return { added: added.filter((id) => !flaky.includes(id)), flaky };
}

export const newIds = (base, head) => [...head].filter((id) => !base.has(id)).sort();

/** The text the gate shows: new failures first, then the flakes that passed on the rerun, then the counts. */
export function report(base, head, added, flaky = []) {
  const shown = added.slice(0, 30).map((id) => `FAILED ${id}`);
  if (added.length > shown.length) shown.push(`... and ${added.length - shown.length} more`);
  shown.push(...flaky.map((id) => `Flaky, passed on the rerun: ${id}`));
  const fixed = [...base].filter((id) => !head.has(id)).length;
  return [...shown, `Failing test ids: base ${base.size}, head ${head.size}, new ${added.length}, fixed ${fixed}.`].join("\n");
}
