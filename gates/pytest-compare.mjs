// Compares the failing test ids of two pytest runs.

// Parts of a parametrized id that change from run to run.
const VOLATILE = [
  [/\d{4}-\d\d-\d\d([T _]\d\d[:_]?\d\d([:_]?\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?/g, "<time>"],
  [/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}/gi, "<uuid>"],
  [/0x[0-9a-f]+/gi, "<addr>"],
  [/\b1\d{9}(\.\d+)?\b/g, "<epoch>"],
];

const stable = (id) => id.replace(/\[.*\]$/, (params) => VOLATILE.reduce((p, [find, name]) => p.replace(find, name), params));

/** The FAILED and ERROR node ids in the "short test summary info" lines of `pytest -q -rfE`. */
export function failedIds(log) {
  const found = log.matchAll(/^(?:FAILED|ERROR) (tests\/[^ [\r\n]+(?:\[.*?\])?)(?= - |\r?$)/gm);
  return new Set([...found].map((m) => stable(m[1])));
}

export const fileOf = (id) => id.split("::")[0];

export const newIds = (base, head) => [...head].filter((id) => !base.has(id)).sort();

/** The text the gate shows: new failures first, then the counts. */
export function report(base, head, added) {
  const shown = added.slice(0, 30).map((id) => `FAILED ${id}`);
  if (added.length > shown.length) shown.push(`... and ${added.length - shown.length} more`);
  const fixed = [...base].filter((id) => !head.has(id)).length;
  return [...shown, `Failing test ids: base ${base.size}, head ${head.size}, new ${added.length}, fixed ${fixed}.`].join("\n");
}
