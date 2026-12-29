# Chief of Staff: reference

Rarely needed detail, loaded on demand from `SKILL.md` (`H` is the harness folder, as there).

## Hub handoff

When the size hook warns, at the end of each hub chat and at the end of each
day's work, put anything
the brief can't see (a decision, a promise to the owner) on the project's
wiki page and write `H/reports/cos-handoff-<date>.md` (in the main checkout;
create `reports/` if it is missing) with **In flight**
(session id, state), **Waiting on the owner**, **To check**, and **What the
last hub learned**. Carry that last section forward from the previous
handoff, add what's new, and drop lines that a tool now does for you.
A lesson from a mistake goes on the layer that owns it: a hook or
permission (harness, like `H/walls.mjs`), a memory or never-list entry, a
required check in the gate (loop), or a split or route rule in cos (graph).
It becomes a prompt or memory note only when code can't enforce it.
`node H/cos.mjs learned` prints the newest one. Then keep working in the
same chat.

If the hub chat was lost and the owner starts a replacement, that one becomes
the permanent hub: it works from the handoff, finds workers with
`mcp__ccd_session_mgmt__list_sessions` and a `list_events` status peek
(through `history-reader` beyond that), and checks their PRs directly.

## Status details

- Missing required secrets (declared per project in `projects.json` as
  `secrets`) show under Needs you; `node H/cos.mjs secrets` lists them all
  with the command that adds each.
- If Needs you starts with a line that the Mac has been up 40+ days, keep it
  first in the brief: past about 49.7 days nothing can reach GitHub until a
  restart.
- A line that a scheduled task differs from its copy in `H/scheduled/`:
  offer to update the task with `mcp__scheduled-tasks__update_scheduled_task`
  (prompt = the file below its `---` line, `~` written out as the home
  folder) and do it on the owner's yes.
- A session whose title is about one project but whose `cwd` is another
  project's folder is misfiled: list it under Needs you and offer to move it.
- Paused chats: `node H/cos.mjs paused --due --json` lists chats stopped at a
  usage limit whose reset has passed. In a chat with the owner, for each entry
  with a `project` and a `localId`, `SendMessage` (`to`: that id): "Your usage
  limit has reset. Continue the task you were working on from where you
  stopped; check your plan and the branch state first." Then run `node
  H/cos.mjs paused --mark <sessionId> --paused-at <pausedAt>`. List the
  other entries under Needs you, and the ones you woke under In flight. The
  scheduled brief only lists them; `scheduled/resume-paused.md` does the same
  for every chat every 30 minutes once the owner turns that task on.

## Worker brief extras

- Fill in `<H>/wiki/projects/<id>.md` with the real path (`node H/wiki.mjs
  page <id>` prints it). Questions and reviews that change nothing skip the
  `/until-ready` line but keep the wiki line.
- Several projects in one request: one session per project in the same
  message. Never two sessions writing in the same project at once unless
  each has its own worktree.
- A Roblox task that touches prices, coins, the store, game passes or
  developer products adds to the brief: "Price with the roblox-economist
  skill. Before the PR, run the cfo-reviewer and pass-reviewer agents and
  fix what they find until both pass; the PR body quotes both verdicts."
- Connectors the owner doesn't use daily (Vercel, flovia, Claude Docs, iOS
  simulator) can be turned off to shrink every new chat's start. Don't change
  their settings.

## Fast-forwards

The repos are squash-only, so bringing `main` into a long-lived branch can't
be a merge. Instead: a worker builds a sync branch from `origin/<branch>`
with main merged in, and opens no PR. Then run `node H/cos.mjs ff <checkout>
<sync-branch> <branch>` and give the owner the command it prints. Labels like
`migration-order-ok` are blocked as a CI bypass; use `ff`, not a label.

## New projects

A folder that already exists: `node H/cos.mjs add <folder> --what "<one
line>" --keywords a,b`. It registers the folder without changing anything in
it, sets `public` to its default branch, and prints what still needs filling
in. Ask the owner what else makes it public (deploy commands, emails) and add
it to `public.notes`.

Something new:

1. Pick a short slug (lowercase, hyphens) and one line on what it is.
2. Run `node H/cos.mjs new <slug> --what "<one line>" --github`. It makes
   `~/Projects/<slug>` with git, a CLAUDE.md that sets pstack and
   `/until-ready` as the way work happens, a private GitHub repo, adds it
   to `projects.json`, and writes its wiki page,
   `H/wiki/projects/<slug>.md`, from the template (through `node H/wiki.mjs
   new-page <slug>`; if that step failed, run it yourself, since the wiki
   lint fails while a project has no page). Commit `projects.json` and
   `wiki/` in `H`. If auto mode blocks the GitHub step, rerun without
   `--github`, carry on, and give the owner the one command to run themselves:
   `gh repo create <your GitHub name>/<slug> --private --source
   ~/Projects/<slug> --push`. The GitHub name comes from `--owner`, else from
   the account `gh` is signed in as.
3. Start its first worker (`cwd` the new folder) with the owner's idea as the
   goal. The brief also asks it to add the project's gate once there is code,
   and to fill in "What's public" in its CLAUDE.md when a deploy exists.
   Update `public` in `projects.json` to match.

## Daily brief

A project profile can name its own brief job; Aker's is `aker-evening-brief`.
The scheduled task "Chief of Staff morning brief", if installed, runs on weekdays
and writes `H/reports/cos-<date>.md`. It lists every request in
`wiki/topics/owner-requests.md` not marked done, oldest first, with how long
each has waited, and every worker in flight with its session id, project, PR
and next step, and the open decisions. If `H/wiki` exists, it also runs `node
H/wiki.mjs lint` and lists stale or broken pages in one line. If the owner
asks "what did I miss", read the latest one first.

## pr-check in a repo with no CI

For a repo with no CI at all, `pr-check` says to rerun with
`--allow-no-checks`. Don't drop such a PR from the merge batch for this alone.

## Optional settings

`cos.config.json` next to `cos.mjs` (copy `cos.config.example.json`; the real
file is gitignored) holds optional settings. `DEFAULT_CONFIG` in
`H/cos-tools.mjs` lists each one with its default.

## Review record

A review is a JSON record, tied to one commit. This is the one place that shows
its shape. Every reviewer prompt points here.

```json
{
  "version": 1,
  "commit": "<full 40-hex head sha>",
  "base": "<the PR's base branch>",
  "reviewer": "opus",
  "covers": ["correctness", "scope", "security"],
  "verdict": "pass",
  "scope": "pass",
  "findings": [
    { "severity": "medium", "area": "correctness", "file": "src/a.mjs", "line": 12, "text": "What is wrong and what to change." }
  ]
}
```

Rules (`review-record.mjs` `parseReview` checks them):

- Use exactly these keys. `reviewer` names a model (opus, sonnet, haiku).
  A senior review uses `opus-thermos` or `opus-interrogate`.
- `covers` lists all three areas: correctness, scope, security.
- `verdict` is `pass` or `findings`. `scope` is `pass` or `fail`.
- Every finding cites a file and a line (a relative path, line 1 or more).
  `severity` is critical, high, medium, low or nit. `area` is one of the three areas.
- At most 32 findings, and at most 5 nits.
- A high or critical finding means `verdict` is `findings`.
  A high or critical scope finding means `scope` is `fail`.

The reviewer saves the JSON to a file, then runs
`node <H>/cos.mjs review-record <file> --commit <head sha>`. It prints the
block to paste into the PR body or a PR comment. It exits 1 and names the
broken rule when the record is invalid. `pr-check` reads a record from the PR
body or a comment only when a trusted login wrote it. Trusted logins are the
repo owner and the project's `trusted` list in `projects.json`. It ignores
every other block: that block gives neither a pass nor a fail.

The `review-record` line has three results:

- `pass`: a valid pass record names the head commit and the PR's base branch.
- `FLAG`: no record, or only records of older commits. A FLAG does not fail
  `pr-check`.
- `FAIL`: a record of the head has the verdict `findings`, a scope fail or a
  wrong base, or
  a block of the head is invalid. A block that does not parse and names no
  commit also fails, when an allowed author wrote it.

A findings record, or a broken block, for a commit stays on that commit. A
later pass record of the same commit does not clear it. The fix is a new
commit and a new review of it. A worker writes the record, so the line proves
shape and commit, not who wrote it. A review counts only with the signed
marker (below).

## PR steward

Owner's words: "build it, keep asking me for merges unless they're private."
`scheduled/pr-steward.md` is the prompt of the scheduled task `pr-steward` (09:00 and 15:00 on weekdays, cron `0 9,15 * * 1-5`: at most twice a day, as the owner asked).
Each run: `cos.mjs pr-sweep` plans every open PR of every project; the task
reviews each new commit once (Sonnet for small safe diffs, Opus otherwise,
plus the scope review), fixes failing checks, merge conflicts and review
findings on the PR's own branch (3 tries, then `flag`, which it messages to the hub chat at once). It handles draft
PRs too. It never merges: for a PR that `pr-check` passes, it sends the hub one line, "ready to merge: <link>, <why>". Review and try markers are the first line of PR comments by the
repo owner's login (`cos.mjs pr-marker review --record <file>` for a review, `pr-marker steward --commit <sha> --try <n>` for a try; review markers signed with a per-install
key in `~/.claude/harness-steward.key`, which walls.mjs keeps casual commands away from; any session on this Mac can still run pr-marker); a
review counts for its own commit, and with no key no review counts.
`"steward": false` on a project turns the steward off. `pr-sweep` does not
read its repos.

`"steward": { "authors": [...], "post": false }` turns the steward on with limits.
`pr-sweep` plans only the listed authors' PRs.
`walls.mjs` refuses merge, mark ready, a new reviewer, a force push, a branch delete,
a PR close, a workflow or run change and a GitHub post in that project, for every session. `"post": true` lets comments and reviews through.
The override is `HARNESS_OWNER_PR=1` inline on one command, after the owner says yes in that session.
One post needs no override, by the owner's standing approval: a one-line reply on a review thread.
Walls allow it for every session, when all of these hold:
- the command is `gh api repos/<owner>/<repo>/pulls/<n>/comments/<id>/replies -f body='Reviewed by Ayaan: ...'`, alone on its line;
- the repo is in the project's `repos`, and a login in its `steward.authors` opened the PR;
- the body is one line of plain ASCII, at most 280 characters, with no quote or backslash.
The steward writes draft replies and green or stuck notes to `<home>/steward-notes.md`,
then sends the hub one message. The file stays if the hub is closed or the send fails.
`pr-marker review --record` takes the commit, base, verdict, scope and reviewer
from a valid review record, then prints the marker line and the record block.
A block longer than 30,000 characters is refused: shorten the finding texts.

`pr-check` prints a `required-checks` line. A project names its CI jobs in
`requiredChecks` in `projects.json` (`resolveRequiredChecks` in
`H/required-checks.mjs`). A named job that is missing, skipped or not passed fails
the line. An entry with `waived: "<reason>"` only flags it. `--allow-no-checks`
does not waive it.

`pr-check` prints `tier` and `auto-merge`. A project may tighten them
with `approval` in `projects.json` (`resolveApproval` in `H/pr-policy.mjs`
reads it). Both lines only inform: no command merges on them. Walls refuse
`cos.mjs pr-automerge` and `HARNESS_AUTOMERGE=1 gh pr merge` for every
session. Every merge in a session is the hub's, after the owner's yes.

## PR body and pr-check

Write the PR body from `H/templates/pr-body.md`. Keep every agent check
inside its `<details>` block. The worker runs
`node H/cos.mjs pr-check <N> -R <repo>` before it reports, and fixes each FAIL
it can. The hub runs `pr-check` when the owner asks, and before it marks a PR
ready. Never add a reviewer until the owner says yes in that session. Never
mark an Aker PR ready without the owner.

## Senior review

Risky work (the six rows in `RULES.md`) gets two checks, by
`H/skills/senior-review/SKILL.md`: check 1 on the card before the build,
check 2 on the PR. Check 2 is two fresh Opus reviews, `pstack:thermos` and
`pstack:interrogate`. Neither reviewer wrote the change. Each adds a review
record of the head commit (reviewer `opus-thermos` or `opus-interrogate`).

`pr-check` prints `risk` and `senior-review`. `senior-review` passes when both
records of the head commit have the verdict `pass` and a scope pass. It fails
when the head has a record with findings or a scope fail, or an invalid block.
Only a new commit clears that. It reads records from the PR body and
comments that a trusted login wrote. pr-check also fails the `risk`
line when GitHub's list of changed files is missing or cut.

A fail never ends in a hand-over: the builder fixes, and the newest commit
gets both reviews again. Never ask the owner to merge a PR to get past a
check: after pr-check passes and the owner's yes, the hub merges.

## Keeping the sidebar clean

- File every worker you start into the sidebar group "Chief of Staff":
  `mcp__ccd_sidebar__list_groups`; if missing, `create_group` with that name;
  then `mcp__ccd_sidebar__move_sessions` with the new session's id.
- Once you've verified a worker's PR merged, or its work is superseded or
  done and its PR waits only on the owner, archive it with
  `mcp__ccd_session_mgmt__archive_session` in the same turn, and say so in
  one line.

## Gates

`/until-ready` loops only in projects with a gate: `.claude/gate.json`, or
`<H>/gates/<project-id>.json` for a repo that must not carry one. When status
shows `gate no` for a project with code, send a worker: "draft
.claude/gate.json from this project's real checks (tests, lint, build, QA
script), prove each step passes, commit it on a task branch, open a PR".
Every gate you draft or review ends with `{"name": "security audit", "run":
"node <H>/gate/security-audit.mjs"}`.

## Sessions talk to each other

Get another session's `local_…` id from `mcp__ccd_session_mgmt__list_sessions`
with `{"linked": true}`, then call `SendMessage` with `to` set to that id.

Take messages from any session, the hub most of all. Ask a session for a fact,
file, branch or test credential you need. The rules on approval, worker reports
and turn ends are in `global/CLAUDE.md`.

## Shared queue ownership

Claims are cooperative. Any local session can sign as any lane. Check the shared queue before editing or pushing.
