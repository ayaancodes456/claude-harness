// What counts as a routine PR, and the review/steward markers the PR steward leaves in PR comments.
// Leaf module: cos-tools.mjs (pr-check), pr-sweep.mjs and walls.mjs all read it.
//
// Markers are the first line of a PR comment written by a trusted login (comments by anyone else are ignored):
//   <!-- harness-review commit=<sha> base=<branch> verdict=pass|findings scope=pass|fail reviewer=<model> sig=<hmac> -->
//   <!-- harness-steward commit=<sha> try=<n> -->
// A review counts only for the commit and base branch it names, so a new push is reviewed again and an unchanged commit never is.
// The sig is an HMAC with a per-install key (~/.claude/harness-steward.key, made by `cos.mjs pr-marker`), so text a PR
// author or an injected comment pastes in is not a review. Without the key file no review verifies: nothing auto-merges.
// Residual limit: every session on this Mac runs as the owner's gh login and could call pr-marker itself.
import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const keyFile = () => process.env.HARNESS_STEWARD_KEY_FILE || join(homedir(), '.claude', 'harness-steward.key');

/** The install's signing key. `create` makes it (mode 0600) when missing; otherwise a missing key is null. */
export function stewardKey({ create = false } = {}) {
  const f = keyFile();
  if (existsSync(f)) return readFileSync(f, 'utf8').trim() || null;
  if (!create) return null;
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
  chmodSync(f, 0o600);
  return readFileSync(f, 'utf8').trim();
}

const signed = (a, key) => createHmac('sha256', key).update(`review|${a.commit}|${a.base}|${a.verdict}|${a.scope}|${a.reviewer}`).digest('hex').slice(0, 32);

// The risk test. A change is risky when a mistake in it could cost money, let the wrong person in, lose or expose data,
// leak a secret, go public, or weaken the checks. Size is not part of it. A risky PR needs a senior review: two fresh
// Opus reviews (skills/senior-review/SKILL.md). Row 5 (public on merge) has no path rule: the PR body's "Risk:" line carries it.
// The path words are a backstop. The builder's "Risk:" line can raise the risk and can never lower what a path shows.
const GATE_CODE = 'walls|pr-policy|cos-tools|cos|scope-check|pr-sweep|qa-gate|leak-scan|key-scan|security-audit|until-ready|fingerprint|ready|coord|claim|review-record|make-starter|starter-update|required-checks|run';
// Row 6: the gate's own code and its tests (everything under a gate/ folder), the per-project gates (gates/), the project registry the gate reads,
// CI and hook settings, commit hooks, the key scan's allow list, and the rule files the agents and reviewers follow.
export const GATE_PATH = new RegExp(
  `(^|/)(test/)?(${GATE_CODE})(\\.test)?\\.mjs$|(^|/)gates?/|(^|/)projects\\.json$|(^|/)install\\.sh$|(^|/)\\.github/workflows/|(^|/)\\.(husky|githooks)/|(^|/)githooks/|(^|/)\\.key-scan-allow$|(^|/)\\.claude/(settings[^/]*\\.json$|hooks/)|(^|/)gate\\.json$` +
    '|(^|/)(AGENTS|CLAUDE)[^/]*\\.md$|(^|/)(RULES|REVIEW)\\.md$|(^|/)skills/(senior-review|scope-review|security-audit|until-ready|red-team|cos)/|(^|/)agents/[^/]*review[^/]*\\.md$|(^|/)scheduled/[^/]+\\.md$',
  'i',
);
// The harness tools that remove worktrees or move folders aside: rows 3 and 6. They stay out of GATE_PATH, which rows 1 to 3 skip.
const FOLDER_TOOLS = /(^|\/)(test\/)?cleanup(\.test)?\.mjs$|(^|\/)(test\/cos-)?worktrees(\.test)?\.mjs$|(^|\/)tools\/docker-unstick\.ps1$/i;
export const RISK_ROWS = Object.freeze([
  [1, 'money', /payment|billing|stripe|invoice|payout|refund|accounting|money|wallet|payroll|settlement|pricing|robux|receipt|storeids?|game-?pass|dev-?product|checkout|subscription/i],
  [2, 'access', /auth|login|passw|session|jwt|cookie|middleware|(?<![a-z])rls(?![a-z])|polic|permission|sign-?in|sign-?up|2fa|two-?factor|totp|(?<![a-z])mfa(?![a-z])|(?<![a-z])roles?(?![a-z])|rbac|(?<![a-z])admin/i],
  [3, 'data that cannot be re-made', /delete|purge|migrat|\.sql$|export|backup|restore|retention|erase/i],
  [3, 'data that cannot be re-made', FOLDER_TOOLS],
  [4, 'secrets and settings', /secret|crypto|\.env|credential|api-?key|\.pem$|(^|\/)vercel\.json$|netlify\.toml$|wrangler\.toml$|next\.config\.|(^|\/)Dockerfile/i],
  [6, 'the checks themselves', GATE_PATH],
  [6, 'the checks themselves', FOLDER_TOOLS],
  // Merge machinery by name (auto-merge, merge-watch). A plain "merge" in an app file name (merge-sort, mergeCart) is not the checks.
  [6, 'the checks themselves', /(^|\/)[^/]*(auto-?merge|merge-?(watch|wall|gate|policy|steward|guard)|pr-?merge)/i],
]);
export const RISK_ROW_NAMES = Object.freeze({ 1: 'money', 2: 'access', 3: 'data that cannot be re-made', 4: 'secrets and settings', 5: 'public on merge', 6: 'the checks themselves' });
// A review of a large diff still needs Opus, risky or not.
export const RISKY_LINES = 150;
export const RISKY_PATH = /auth|login|passw|secret|session|jwt|cookie|middleware|crypto|\.env|\brls\b|polic|permission|payment|billing|stripe|invoice|payout|refund|accounting|money|wallet|delete|purge|migration|\.sql$|merge/i;
const rtWord = (s) => {
  const lo = s.toLowerCase();
  const title = s[0].toUpperCase() + lo.slice(1);
  const up = s.toUpperCase();
  return `(?:(?:^|[^a-zA-Z0-9]|[0-9])${lo}(?=$|[^a-zA-Z0-9]|[A-Z0-9])|${title}(?=$|[^a-zA-Z0-9]|[A-Z0-9])|(?:^|[^a-zA-Z0-9]|[a-z0-9])${up}(?=$|[^a-zA-Z0-9]|[A-Z][a-z]|[0-9]))`;
};
const RT_WORDS = ['roles?', 'isolation', 'tenants?', 'uploads?', 'docs', 'files', 'portal', 'public', 'tokens?', 'intake', 'ai', 'secrets?'].map(rtWord).join('|');
const RT_KEY_PREFIX = ['api', 'secret', 'access', 'auth', 'client', 'signing', 'private', 'master', 'encryption', 'session', 'token', 'hmac', 'webhook', 'service', 'anon', 'jwt', 'ssh'].map(rtWord).join('|');
const RT_KEYS = `(?:${RT_KEY_PREFIX})[_-]?(?:keys?|Keys?|KEYS?)(?=$|[^a-zA-Z0-9]|[A-Z0-9])`;
export const REDTEAM_PATH = new RegExp(`${RT_WORDS}|${RT_KEYS}|[sS]\\/\\[(?:tenant|Tenant|TENANT)\\]`);
export const redteamPaths = (files) => files.filter((f) => REDTEAM_PATH.test(f));
// Paths that are not "risky" but still need the owner's eye: CI, deploy and harness guard files.
const SENSITIVE_PATH = /(^|\/)\.(github|claude|husky)\/|(^|\/)AGENTS\.md|(^|\/)\.npmrc|(^|\/)\.mcp\.json|(^|\/)\.(codex|agents|cursor|vscode)\/|GEMINI\.md|CLAUDE\.local\.md|\.pnpmfile|\.pre-commit-config|\.gitlab-ci|(yarn|pnpm)-lock|requirements[^/]*\.txt|(^|\/)(Cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|poetry\.lock|uv\.lock|Pipfile(\.lock)?|Gemfile(\.lock)?|bun\.lockb?|\.cursorrules)$|(^|\/)Makefile|netlify\.toml|next\.config\.|(^|\/)supabase\/functions\/|vercel\.json|(^|\/)walls\.mjs|(^|\/)cos\.mjs|projects\.json|(^|\/)CLAUDE\.md|(^|\/)gate\.json|package(-lock)?\.json|Dockerfile/i;
// A file with "merge" in its name needs the owner's eye for the routine tier, but is not row 6 of the risk test.
const MERGE_NAME = /merge/i;
const DOC_FILE = /\.(md|rst)$/i;
// Files an agent reads as instructions. A PR that changes one is never "docs only".
// Any text file in a dot folder counts (.agent/rules, .cursor, .claude): that is where agents keep their rules.
export const INSTRUCTION_FILE = /(^|\/)SKILL\.md$|(^|\/)(skills|agents|prompts|scheduled|global|rules|workflows)\/.+\.(md|mdc|txt)$|(^|\/)\.[^/]+\/.*\.(md|mdc|txt)$|(^|\/)(AGENTS|CLAUDE)[^/]*\.md$|\.prompt\.md$|(^|\/)\.cursorrules$|\.mdc$/i;
// Pictures, video, fonts and PDFs: a risky word in such a name (a screenshot called "login.png") says nothing about the change. SVG stays in: it can carry script.
const MEDIA_FILE = /\.(png|jpe?g|gif|webp|avif|ico|bmp|mp4|mov|webm|mp3|wav|pdf|woff2?|ttf|otf)$/i;
// A test of money, access or data code is not that code, so rows 1 to 3 skip it. The gate's own tests stay in row 6, and a secret in a test file stays in row 4.
// Rows 1 to 3 also skip the gate's own files (pr-policy.mjs is not an access policy): row 6 already has them.
// A test file is told by its own name (auth.test.ts, login.spec.ts, test_billing.py), by a folder that only ever holds tests (__tests__, e2e),
// or by a test/ or tests/ folder at the repo root. A folder named test deeper down is not enough (app/api/test/login/route.ts is a route),
// and a .sql file is never a test.
const TEST_CODE = '(?:[cm]?[jt]sx?|py|go|rb|rs|luau?)';
const TEST_FILE = new RegExp(`[._-](test|spec)\\.${TEST_CODE}$|(^|/)test_[^/]+\\.py$|^(__tests__|e2e|cypress|playwright)/.*\\.${TEST_CODE}$|(^|/)__tests__/.*\\.${TEST_CODE}$|^tests?/.*\\.${TEST_CODE}$`, 'i');
export const MAX_TRIES = 3;
const GH_FILE_CAP = 100;

const sizeOf = (pr) => (Number(pr?.additions) || 0) + (Number(pr?.deletions) || 0);
const short = (paths) => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` (+${paths.length - 3})` : ''}`;
// A plain doc is not risky by its name. An instruction file, a gate file and a doc named for a secret still are.
const plainDoc = (f) => DOC_FILE.test(f) && !GATE_PATH.test(f) && !INSTRUCTION_FILE.test(f) && !/secret|\.env/i.test(f);

/** The risk rows a PR's paths touch: [{row, name, paths}], lowest row first. Empty when no path is risky. `tests: true` also counts test files in rows 1 to 3 (the approval tier does). */
export function riskRows(files, { tests = false } = {}) {
  const code = files.filter((f) => !MEDIA_FILE.test(f) && !plainDoc(f));
  const byRow = new Map();
  for (const [row, , re] of RISK_ROWS) {
    const paths = code.filter((f) => re.test(f) && (tests || row > 3 || (!TEST_FILE.test(f) && !GATE_PATH.test(f))));
    if (paths.length) byRow.set(row, [...new Set([...(byRow.get(row) ?? []), ...paths])]);
  }
  return [...byRow].sort((a, b) => a[0] - b[0]).map(([row, paths]) => ({ row, name: RISK_ROW_NAMES[row], paths }));
}

/** Why a PR is risky by its paths (needs a senior review), or null. Size is not part of it. */
export function riskOf(pr, files) {
  const rows = riskRows(files);
  return rows.length ? rows.map((r) => `row ${r.row} ${r.name}: ${short(r.paths)}`).join('; ') : null;
}

/** Why a PR's review needs Opus, or null when a Sonnet review is enough. */
export function strongReviewWhy(pr, files) {
  const size = sizeOf(pr);
  const why = [];
  if (size >= RISKY_LINES) why.push(`${size} changed lines`);
  const risk = riskOf(pr, files);
  if (risk) why.push(`risky paths (${risk})`);
  // Nothing that the path rule on main sends to a strong reviewer may need less here, tests and merge names included.
  const mainRule = files.filter((f) => RISKY_PATH.test(f));
  if (mainRule.length && !risk) why.push(`path rule from main (${short(mainRule)})`);
  return why.length ? why.join('; ') : null;
}

// ---- the reviewer model and the risk mark, from the PR body ----

/** A review line names Opus and no weaker model, and not "Opus was out of usage". */
export const isStrongReview = (text) => STRONG_MODEL.test(text) && !WEAK_MODEL.test(text);
const WEAK_MODEL = /\b(?:sonnet|haiku)\b/i;
const STRONG_MODEL = /\bopus\b(?![^\n]{0,12}\b(?:was\b|unavailable|out of|failed|skipped|did not|didn't))/i;
// A line inside a code fence or an HTML comment is not one of the body's own lines.
const visible = (body) => {
  let fence = null;
  return String(body ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split('\n')
    .filter((l) => {
      const m = /^[ \t]*(```|~~~)/.exec(l);
      if (m && !fence) fence = m[1];
      else if (m && fence === m[1]) fence = null;
      else return !fence;
      return false;
    })
    .join('\n');
};
const bodyLines = (body, label) => [...visible(body).matchAll(new RegExp(`^[ \\t]*(?:[-*][ \\t]+)?\\**${label}:\\**[ \\t]*([^\\n]*)$`, 'gim'))].map((m) => m[1].trim());

/** The body's "Risk:" mark: {risky, rows, text}, {invalid: text} for a line that is not "no" or "yes (row N)", or null when there is none. Any "yes" line wins. */
export function riskMark(body) {
  const lines = bodyLines(body, 'Risk');
  if (!lines.length) return null;
  const yes = lines.filter((l) => /^yes\b/i.test(l));
  const rows = [...new Set(yes.flatMap((l) => [...l.matchAll(/\brows?\s*((?:[1-6]\s*(?:,|and|&)?\s*)+)/gi)].flatMap((m) => m[1].match(/[1-6]/g) ?? [])).map(Number))].sort();
  if (yes.length) return rows.length ? { risky: true, rows, text: yes.join('; ') } : { invalid: yes[0] };
  const bad = lines.find((l) => !/^no\b/i.test(l));
  return bad !== undefined ? { invalid: bad } : { risky: false, rows: [], text: lines[0] };
}

export const DEFAULT_APPROVAL = Object.freeze({ autoMerge: true, routineMaxLines: RISKY_LINES, riskyPaths: [] });

/** The project's approval policy from projects.json (`approval`), defaults filled in. Throws on a malformed entry. */
export function resolveApproval(raw) {
  if (raw == null) return { ...DEFAULT_APPROVAL, riskyPaths: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('approval must be an object');
  const bad = Object.keys(raw).filter((k) => !(k in DEFAULT_APPROVAL));
  if (bad.length) throw new Error(`approval has unknown key(s): ${bad.join(', ')}`);
  const a = { ...DEFAULT_APPROVAL, riskyPaths: [] };
  if ('autoMerge' in raw) {
    if (typeof raw.autoMerge !== 'boolean') throw new Error('approval.autoMerge must be true or false');
    a.autoMerge = raw.autoMerge;
  }
  if ('routineMaxLines' in raw) {
    // A project may only be stricter than the global 150-line rule.
    if (!Number.isInteger(raw.routineMaxLines) || raw.routineMaxLines < 0 || raw.routineMaxLines > RISKY_LINES) throw new Error(`approval.routineMaxLines must be a whole number from 0 to ${RISKY_LINES}`);
    a.routineMaxLines = raw.routineMaxLines;
  }
  if ('riskyPaths' in raw) {
    if (!Array.isArray(raw.riskyPaths) || raw.riskyPaths.some((s) => typeof s !== 'string' || !s)) throw new Error('approval.riskyPaths must be a list of regex strings');
    raw.riskyPaths.forEach((s) => new RegExp(s, 'i'));
    a.riskyPaths = [...raw.riskyPaths];
  }
  return a;
}

/**
 * The extra trusted logins and the PR steward setting of a projects.json entry. `steward` is true, false, or
 * `{"authors": [logins], "post": false}`: the steward runs with limits (only those authors' PRs, no merge, ready,
 * reviewer or force push, and no GitHub post unless `post` is true). Throws on a bad shape, naming the project.
 * @returns {{trusted: string[], steward: boolean, limits: {authors: string[], post: boolean} | null}}
 */
export function resolveProjectPr(p) {
  const bad = (what) => new Error(`projects.json: project "${p?.id}": ${what}`);
  const trusted = p?.trusted ?? [];
  const logins = (v) => Array.isArray(v) && v.every((t) => typeof t === 'string' && /^\S+$/.test(t));
  if (!logins(trusted)) throw bad('trusted must be a list of GitHub logins');
  const raw = p?.steward ?? true;
  if (typeof raw === 'boolean') return { trusted, steward: raw, limits: null };
  const { authors, post = false, ...unknown } = raw && typeof raw === 'object' ? raw : {};
  if (!logins(authors) || !authors.length || typeof post !== 'boolean' || Object.keys(unknown).length) throw bad('steward must be true or false, or {"authors": [GitHub logins], "post": false}');
  return { trusted, steward: true, limits: { authors, post } };
}

/**
 * "routine" or "needs you". Routine is docs only (no secrets, CI/deploy files, gate files or agent instruction files), or under the line cap with no risky path.
 * @returns {{tier: 'routine' | 'needs you', why: string}}
 */
export function tierOf(pr, files, approval = DEFAULT_APPROVAL) {
  if (!files.length) return { tier: 'needs you', why: 'no changed files listed' };
  if (Number(pr?.changedFiles) > files.length) return { tier: 'needs you', why: `gh listed ${files.length} of ${pr.changedFiles} changed files, so the rest can't be checked` };
  if (files.length >= GH_FILE_CAP) return { tier: 'needs you', why: `${files.length} files listed; gh may cut the list at ${GH_FILE_CAP}, so it can't be checked` };
  const extra = approval.riskyPaths.map((s) => new RegExp(s, 'i'));
  const hits = (f, ...res) => res.some((re) => re.test(f));
  const sensitive = files.filter((f) => hits(f, SENSITIVE_PATH, MERGE_NAME, ...extra));
  if (sensitive.length) return { tier: 'needs you', why: `sensitive path: ${sensitive.slice(0, 3).join(', ')}` };
  // An agent reads these as its rules, so a change to one is never "docs only", whatever its extension.
  const instructions = files.filter((f) => GATE_PATH.test(f) || INSTRUCTION_FILE.test(f));
  if (instructions.length) return { tier: 'needs you', why: `agent instruction or gate file: ${short(instructions)}` };
  if (files.every(plainDoc)) return { tier: 'routine', why: 'docs only' };
  // Main's path rule still counts, so a doc or picture with a risky name beside code needs the owner, as it does on main.
  const risky = [...riskRows(files, { tests: true }).flatMap((r) => r.paths), ...files.filter((f) => RISKY_PATH.test(f))];
  if (risky.length) return { tier: 'needs you', why: `risky path: ${[...new Set(risky)].slice(0, 3).join(', ')}` };
  const size = sizeOf(pr);
  if (size >= approval.routineMaxLines) return { tier: 'needs you', why: `${size} changed lines (routine is under ${approval.routineMaxLines})` };
  return { tier: 'routine', why: `${size} changed lines, no risky paths` };
}

// ---- markers ----

const REVIEW_MARK = /^<!--\s*harness-review\s+([^>]*?)\s*-->/;
const STEWARD_MARK = /^<!--\s*harness-steward\s+([^>]*?)\s*-->/;
const attrs = (s) => Object.fromEntries([...s.matchAll(/(\w+)=(\S+)/g)].map((m) => [m[1], m[2]]));

/** A comment counts only when its author is one of `trusted` (logins, case-insensitive). */
const trustedComments = (comments, trusted) => {
  const ok = new Set(trusted.map((t) => t.toLowerCase()));
  return (Array.isArray(comments) ? comments : []).filter((c) => ok.has(String(c?.author?.login ?? '').toLowerCase()) && typeof c.body === 'string');
};

/** Reviews of the PR, oldest first: {commit, verdict, scope, reviewer}. */
export function reviewsOf(comments, trusted) {
  const key = stewardKey();
  if (!key) return [];
  return trustedComments(comments, trusted)
    .map((c) => REVIEW_MARK.exec(c.body.trimStart()))
    .filter(Boolean)
    .map((m) => attrs(m[1]))
    .filter((a) => /^[0-9a-f]{7,40}$/i.test(a.commit ?? '') && a.sig === signed(a, key));
}

/** The review of exactly `head`, or null. Any findings or scope failure on that commit beats a pass, so a later pass can't erase them. */
export function reviewOfHead(comments, head, trusted, base = '') {
  const h = String(head ?? '').toLowerCase();
  if (!h) return null;
  const mine = reviewsOf(comments, trusted).filter((r) => r.commit.toLowerCase() === h && r.base === String(base));
  return mine.find((r) => !reviewClean(r)) ?? mine.at(-1) ?? null;
}

/** True when the newest review of `head` found nothing, on both the code and the scope review. */
export const reviewClean = (r) => !!r && r.verdict === 'pass' && r.scope === 'pass';

/** How many fix tries the steward has already spent on this PR. */
export function stewardTries(comments, trusted) {
  return trustedComments(comments, trusted).filter((c) => STEWARD_MARK.test(c.body.trimStart())).length;
}

export function reviewMarker({ commit, base, verdict, scope, reviewer }, key = stewardKey({ create: true })) {
  const a = { commit, base: String(base).replace(/\s+/g, ''), verdict, scope, reviewer: String(reviewer).replace(/\s+/g, '-') };
  return `<!-- harness-review commit=${a.commit} base=${a.base} verdict=${a.verdict} scope=${a.scope} reviewer=${a.reviewer} sig=${signed(a, key)} -->`;
}
export const stewardMarker = ({ commit, try: n }) => `<!-- harness-steward commit=${commit} try=${n} -->`;
