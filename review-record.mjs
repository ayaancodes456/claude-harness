// The typed review record: a JSON verdict a reviewer writes for one commit. Shape and rules follow `review()` in
// agent-engineering-harness/lib/contracts.mjs; the finding evidence follows skills/security-audit/report-schema.json.
//
//   cos.mjs review-record <file.json> [--commit <sha>]   validate a record and print the block to paste into the PR
//   cos.mjs pr-marker review --record <file.json>        the signed marker (auto-merge path) from a record
import { readFileSync } from 'node:fs';

export const MODEL_NAMES = ['opus', 'sonnet', 'haiku'];
const AREAS = ['correctness', 'scope', 'security'];
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'nit'];
const MAX_FINDINGS = 32;
const MAX_NITS = 5;
const MAX_TEXT = 4000;
const MAX_BLOCK = 30000; // GitHub refuses a body or comment above 65,536 characters, and the steward's comment also holds the findings in plain words

const KEYS = ['version', 'commit', 'base', 'reviewer', 'covers', 'verdict', 'scope', 'findings'];
const FINDING_KEYS = ['severity', 'area', 'file', 'line', 'text'];
const REVIEWER = new RegExp(`^(?:${MODEL_NAMES.join('|')})(?:[-.][a-z0-9.-]+)?$`, 'i');
const blocking = (f) => f.severity === 'critical' || f.severity === 'high';

// A risky PR needs both of these reviews. A fresh Opus runs each one, and its record names it in `reviewer`.
export const SENIOR_REVIEWS = ['thermos', 'interrogate'];
const SENIOR_REVIEWER = new RegExp(`^opus(?:[-.][a-z0-9.]+)*-(${SENIOR_REVIEWS.join('|')})$`, 'i');

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

function exactKeys(value, keys, label) {
  assert(value && typeof value === 'object' && !Array.isArray(value), `${label}: expected an object`);
  const unknown = Object.keys(value).filter((k) => !keys.includes(k));
  assert(!unknown.length, `${label}: unknown key "${unknown[0]}"`);
  const missing = keys.filter((k) => !Object.hasOwn(value, k));
  assert(!missing.length, `${label}: missing key "${missing[0]}"`);
}

/** @returns the record, or throws one clear message. */
export function parseReview(value) {
  exactKeys(value, KEYS, 'review');
  assert(value.version === 1, 'review: version must be 1');
  assert(typeof value.commit === 'string' && /^[0-9a-f]{40}$/i.test(value.commit), 'review: commit must be the full 40-hex sha');
  assert(typeof value.base === 'string' && /^\S+$/.test(value.base), 'review: base must be a non-empty branch name with no spaces');
  assert(typeof value.reviewer === 'string' && REVIEWER.test(value.reviewer), `review: reviewer must name a model (${MODEL_NAMES.join(', ')})`);
  assert(Array.isArray(value.covers) && value.covers.every((a) => AREAS.includes(a)) && AREAS.every((a) => value.covers.includes(a)), `review: covers must include ${AREAS.join(', ')}`);
  assert(['pass', 'findings'].includes(value.verdict), 'review: verdict must be "pass" or "findings"');
  assert(['pass', 'fail'].includes(value.scope), 'review: scope must be "pass" or "fail"');
  assert(Array.isArray(value.findings) && value.findings.length <= MAX_FINDINGS, `review: findings must be a list of at most ${MAX_FINDINGS}`);
  value.findings.forEach((f, i) => {
    const at = `review: finding ${i + 1}`;
    exactKeys(f, FINDING_KEYS, at);
    assert(SEVERITIES.includes(f.severity), `${at}: severity must be one of ${SEVERITIES.join(', ')}`);
    assert(AREAS.includes(f.area), `${at}: area must be one of ${AREAS.join(', ')}`);
    assert(typeof f.file === 'string' && f.file.trim() !== '' && !/^([/\\]|[A-Za-z]:)/.test(f.file) && !f.file.split(/[/\\]/).includes('..'), `${at}: file must be a relative path`);
    assert(Number.isInteger(f.line) && f.line >= 1, `${at}: line must be an integer of 1 or more`);
    assert(typeof f.text === 'string' && f.text.trim() !== '' && f.text.length <= MAX_TEXT, `${at}: text must be 1 to ${MAX_TEXT} characters`);
  });
  const nits = value.findings.filter((f) => f.severity === 'nit').length;
  assert(nits <= MAX_NITS, `review: at most ${MAX_NITS} nits, found ${nits}`);
  assert(value.verdict !== 'pass' || !value.findings.some(blocking), 'review: a high or critical finding blocks verdict "pass"');
  assert(value.scope !== 'pass' || !value.findings.some((f) => blocking(f) && f.area === 'scope'), 'review: a high or critical scope finding blocks scope "pass"');
  return value;
}

const BLOCK = /<!--\s*harness-review-record[ \t]*\r?\n([\s\S]*?)-->/g;

/** The block to paste. `>` and `<` are escaped inside the JSON so a finding's text can't close the comment. */
export function writeBlock(record) {
  const json = JSON.stringify(parseReview(record), null, 2).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const block = `<!-- harness-review-record\n${json}\n-->`;
  assert(block.length <= MAX_BLOCK, `review record block is ${block.length} characters, over the ${MAX_BLOCK} limit: shorten the finding texts`);
  return block;
}

/**
 * Every record block in `text`, in order: {record} when valid, {error, commit} when not.
 * `commit` is the sha the block names (from its JSON, else the first 40-hex run in it), or null.
 */
export function readBlocks(text) {
  const found = [];
  for (const m of String(text ?? '').matchAll(BLOCK)) {
    const raw = m[1];
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      found.push({ error: 'review record is not valid JSON', commit: raw.match(/\b[0-9a-f]{40}\b/i)?.[0].toLowerCase() ?? null });
      continue;
    }
    const commit = typeof value?.commit === 'string' ? value.commit.toLowerCase() : null;
    try {
      found.push({ record: parseReview(value), commit });
    } catch (e) {
      found.push({ error: e.message, commit });
    }
  }
  return found;
}

const HOW_TO = 'write a review record (shape: skills/cos/reference.md "Review record"), check it with `cos.mjs review-record <file> --commit <head sha>`, and paste the block it prints into the PR body or a comment of the PR author or a trusted login';

/** The blocks of the PR body and of the comments by the PR author or a trusted login. */
function allowedBlocks(pr, trusted) {
  const allowed = new Set([pr?.author?.login, ...trusted].filter(Boolean).map((l) => String(l).toLowerCase()));
  const comments = (Array.isArray(pr?.comments) ? pr.comments : []).filter((c) => allowed.has(String(c?.author?.login ?? '').toLowerCase()));
  return [pr?.body, ...comments.map((c) => c?.body)].flatMap(readBlocks);
}

/**
 * The pr-check `review-record` line, from the records of the PR body and of the comments by the PR author or a trusted login.
 * A missing record, or one of an older commit, is a FLAG; a record or broken block that names the head can FAIL.
 * @param {string[]} [trusted] logins whose comments count (compared without case), besides the PR author
 * @returns {{status: 'pass' | 'FLAG' | 'FAIL', note: string}}
 */
export function reviewRecordLine(pr, head, trusted = []) {
  const h = typeof head === 'string' ? head.toLowerCase() : '';
  if (!/^[0-9a-f]{40}$/.test(h)) return { status: 'FLAG', note: 'head commit unknown' };
  const blocks = allowedBlocks(pr, trusted);
  if (!blocks.length) return { status: 'FLAG', note: `no review record: ${HOW_TO}` };
  const mine = blocks.filter((b) => b.commit === h || (b.commit === null && b.error));
  const bad = mine.find((b) => b.error);
  if (bad) return { status: 'FAIL', note: `review record for ${h.slice(0, 7)} is invalid: ${bad.error}` };
  if (!mine.length) {
    const old = blocks.at(-1).commit;
    return { status: 'FLAG', note: `the review is of ${old ? old.slice(0, 7) : 'another commit'}, the head is ${h.slice(0, 7)}: review the new commit` };
  }
  const base = pr?.baseRefName;
  const wrongBase = base ? mine.find((b) => b.record.base !== base) : null;
  if (wrongBase) return { status: 'FAIL', note: `review record for ${h.slice(0, 7)} is for base "${wrongBase.record.base}", the PR base is "${base}"` };
  const worst = mine.map((b) => b.record).find((r) => r.verdict !== 'pass' || r.scope !== 'pass');
  if (worst) {
    const hard = worst.findings.filter(blocking);
    const first = hard[0] ?? worst.findings[0];
    const where = first ? `; first: ${first.file}:${first.line}` : '';
    const why = worst.scope === 'fail' ? 'scope fail' : 'findings';
    return { status: 'FAIL', note: `typed review of ${h.slice(0, 7)} by ${worst.reviewer}: ${why}, ${hard.length} high/critical${where}` };
  }
  const r = mine.at(-1).record;
  const nits = r.findings.filter((f) => f.severity === 'nit').length;
  return { status: 'pass', note: `typed review of ${h.slice(0, 7)} by ${r.reviewer}: ${r.covers.join(', ')}; ${r.findings.length} findings, ${nits} nits` };
}

/**
 * The pr-check `senior-review` line of a risky PR: an Opus thermos record and an Opus interrogate record of the head,
 * and no record of the head that fails. Nothing proves that a fresh reviewer wrote a record.
 * @returns {{status: 'pass' | 'FAIL', note: string}}
 */
export function seniorReviewLine(pr, head, trusted = []) {
  const typed = reviewRecordLine(pr, head, trusted);
  if (typed.status === 'FAIL') return { status: 'FAIL', note: `${typed.note}. Fix it in a new commit and get both reviews of that commit` };
  const h = typeof head === 'string' ? head.toLowerCase() : '';
  if (!/^[0-9a-f]{40}$/.test(h)) return { status: 'FAIL', note: 'head commit unknown' };
  const done = allowedBlocks(pr, trusted).filter((b) => b.commit === h && b.record).map((b) => SENIOR_REVIEWER.exec(b.record.reviewer)?.[1].toLowerCase());
  const missing = SENIOR_REVIEWS.filter((name) => !done.includes(name));
  if (missing.length) return { status: 'FAIL', note: `no Opus ${missing.join(' or ')} record of commit ${h.slice(0, 7)}: a fresh Opus that did not write the change runs skills/senior-review/SKILL.md, then adds its record with reviewer "opus-<review name>"` };
  return { status: 'pass', note: `Opus ${SENIOR_REVIEWS.join(' and ')} passed commit ${h.slice(0, 7)}` };
}

/** Reads and validates a record file. Throws one message. */
export function loadRecord(file) {
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read a JSON record from ${file}: ${e.message}`);
  }
  return parseReview(value);
}

/** `cos.mjs review-record <file.json> [--commit <sha>]`: prints the block; exit 1 with the reason when the record is invalid. */
export function runReviewRecord(args, { out = console.log, err = console.error } = {}) {
  try {
    const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--commit');
    const ci = args.indexOf('--commit');
    const commit = ci >= 0 ? args[ci + 1] : null;
    if (!file || (ci >= 0 && !commit)) throw new Error('usage: cos.mjs review-record <file.json> [--commit <sha>]');
    const record = loadRecord(file);
    if (commit && record.commit.toLowerCase() !== commit.toLowerCase()) throw new Error(`the record names commit ${record.commit}, not ${commit}`);
    out(writeBlock(record));
    return 0;
  } catch (e) {
    err(`review-record: ${e.message}`);
    return 1;
  }
}
