// Required CI jobs per project (`requiredChecks` in projects.json), and what a PR's check rollup says about each one.
// Leaf module: cos-tools.mjs (pr-check) turns the states into the `required-checks` line.

/**
 * The project's required checks from projects.json. Each entry is a name or {name, waived: "<reason>"}.
 * Throws on a malformed list, so pr-check fails closed.
 * @returns {{name: string, waived: string | null}[]}
 */
export function resolveRequiredChecks(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('requiredChecks must be a list');
  const seen = new Set();
  return raw.map((e, i) => {
    let name;
    let waived = null;
    if (typeof e === 'string') name = e;
    else if (e && typeof e === 'object' && !Array.isArray(e)) {
      const bad = Object.keys(e).filter((k) => k !== 'name' && k !== 'waived');
      if (bad.length) throw new Error(`requiredChecks[${i}] has unknown key(s): ${bad.join(', ')}`);
      name = e.name;
      if ('waived' in e) {
        if (typeof e.waived !== 'string' || !e.waived.trim()) throw new Error(`requiredChecks[${i}].waived must be a non-empty reason`);
        waived = e.waived;
      }
    } else throw new Error(`requiredChecks[${i}] must be a name or {name, waived}`);
    if (typeof name !== 'string' || !name.trim()) throw new Error(`requiredChecks[${i}] needs a non-empty name`);
    const key = name.trim().toLowerCase();
    if (seen.has(key)) throw new Error(`requiredChecks names "${name}" twice`);
    seen.add(key);
    return { name: name.trim(), waived };
  });
}

const up = (v) => String(v ?? '').toUpperCase();

/** One rollup check as 'pending', 'success', 'skipped' (SKIPPED or NEUTRAL) or 'failed'. */
function outcome(c) {
  if (c && typeof c === 'object' && 'status' in c) {
    if (up(c.status) !== 'COMPLETED') return 'pending';
    const k = up(c.conclusion);
    return k === 'SUCCESS' ? 'success' : k === 'SKIPPED' || k === 'NEUTRAL' ? 'skipped' : 'failed';
  }
  const s = up(c?.state);
  return s === 'SUCCESS' ? 'success' : s === 'PENDING' || s === 'EXPECTED' ? 'pending' : 'failed';
}

/** An entry matches a check by check name (or status context), workflow name, or "<workflow> / <name>", case-insensitive. */
function matches(entry, c) {
  const want = entry.toLowerCase();
  const name = String(c?.name || c?.context || '').toLowerCase();
  const wf = String(c?.workflowName ?? '').toLowerCase();
  return want === name || (!!wf && (want === wf || want === `${wf} / ${name}`));
}

/**
 * The state of each required entry against the rollup.
 * @returns {{name: string, waived: string | null, state: 'ok' | 'missing' | 'pending' | 'skipped' | 'failed'}[]}
 */
export function requiredCheckStates(entries, rollup) {
  const checks = Array.isArray(rollup) ? rollup : [];
  return entries.map((e) => {
    const got = checks.filter((c) => matches(e.name, c)).map(outcome);
    let state;
    if (!got.length) state = 'missing';
    else if (got.includes('pending')) state = 'pending';
    else if (got.includes('failed')) state = 'failed';
    else if (got.includes('skipped')) state = 'skipped';
    else state = 'ok';
    return { ...e, state };
  });
}
