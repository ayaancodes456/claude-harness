---
name: until-ready
description: Work on a change without stopping until it passes the project's checks (its .claude/gate.json), in its own worktree, ending in a branch that is ready for a draft PR. Turns on a Stop hook that sends Claude back to work on every failure, up to 5 tries. Use for /until-ready, "keep going until it works", "loop till it's ready", "don't stop until QA passes". In a project with no gate yet, it drafts one first.
---

# Keep going until it's ready

One task, one worktree, one branch, one PR. Other sessions may work in the
same repo, so never edit, switch branches or commit in the main checkout for
an until-ready task.

The scripts live in `~/Projects/claude-harness/gate`. Below, `G` means that
folder.

## 1. Get a folder of your own

- If this session already runs in a worktree the app made (`git rev-parse
  --show-toplevel` is not the main checkout), run `G/worktree.sh setup` there.
- Otherwise make one, with a short slug for the task:

  ```bash
  ~/Projects/claude-harness/gate/worktree.sh new <slug>
  cd ../<repo>-tasks/<slug>
  ```

  It prints the base branch. The PR goes against that branch.

Setup clones `node_modules` and the untracked files listed in `gate.json`
`local` (env files, data) from the main checkout. A harness gate has the
same keys. Setup never installs anything.

## 2. Turn the gate on

From inside the worktree, with the goal in the owner's own words:

```bash
node ~/Projects/claude-harness/gate/until-ready.mjs on "<the goal>"
```

It prints the checks you must pass and the project's rules. Follow those
rules for the whole task. If it says the project has no gate, do "No gate
yet" first.
If the gate has a `prepare` command, `on` starts it in the background.
A step with `"full": true` is slow. The early tries run the fast checks only,
and `on` names the steps they skip. See "Full steps" below.

## 3. Work

Don't ask the owner anything routine. Decide, note the decision for the
report, and keep going. Routine means how to build what was asked, never
what to build: don't add people, roles, counts, features, process steps or
facts the owner didn't ask for, and don't guess a decision the work depends
on (who reports to whom, a budget, a date). Those go to the owner as open
questions in the report, with a marked blank in the work.

The gate checks code, not looks: when the work changes what people see,
look at it in the browser pane at 1440px and 375px before ending a turn. Commit as you go on the task branch.

The gate runs through a machine-wide queue, so many sessions don't run tests
at once. If the queue is busy for 8 minutes the hook says "queue busy, retry":
end your turn again. For your own heavy runs use
`node ~/Projects/claude-harness/gate/queue.mjs run -- <cmd>`; `queue.mjs
status` shows who holds the slots and who waits.

## 4. End your turn

For a UI change, first check it at 375px and 390px wide: walk the changed
flows end to end, take phone screenshots for the PR, and fix sideways scroll,
tap targets under 44px and hover-only controls.

Before you end the turn, run the `pstack:deslop` and `pstack:no-comments`
skills on the diff, fix what they find, then record each:

```bash
node ~/Projects/claude-harness/gate/until-ready.mjs ran deslop "<what it found or changed>"
node ~/Projects/claude-harness/gate/until-ready.mjs ran no-comments "<what it found or changed>"
```

The hook checks this after the project's checks pass, as the step "pstack
evidence". It needs a `Skill` call for each in the session transcript
(subagents included) and a record made after that call. The record holds a
fingerprint of the working tree, so any file changed afterwards means running
both again. It fails like any other step. Delegate code-writing to
`pstack:poteto-agent` subagents, never `general-purpose`. The PR body carries
a "## pstack checklist" with five ticked items (`poteto-mode loaded`,
`Design: ...`, `deslop: ...`, `no-comments: ...`, `Independent review:
<reviewer>, <model>`), and `cos.mjs pr-check` fails a body without it.
The independent reviewer writes a review record too (JSON; the shape is in
`~/Projects/claude-harness/skills/cos/reference.md`, "Review record"). Check
it with `node ~/Projects/claude-harness/cos.mjs review-record <file> --commit
<head sha>` and paste the block it prints into the PR body. Without a record
of the head commit, `pr-check` shows a FLAG. A
record with the verdict `findings` or a scope fail fails `pr-check` for that
commit. To clear it, push a new
commit and get a new review of it. A record counts only when a trusted login
wrote the PR body or the comment: the repo owner, or a login in the project's
`trusted` list in `projects.json`.

The Stop hook runs the project's checks. It can take a few minutes.

- **It fails:** don't edit the check scripts or tests, skip a test or loosen
  a pass rule to get through.
- **It passes:** get an independent scope review of the work (the
  `scope-review` skill, `~/Projects/claude-harness/skills/scope-review/SKILL.md`)
  beside the code review, and fix what it finds until it passes. Commit. Then
  get a review record for that final commit (a record names one commit, so
  review after the last commit) and add its block to the PR body. Then
  `git push -u origin task/<slug>`. Write the body from
  `~/Projects/claude-harness/templates/pr-body.md`. Other people read the top
  part: why, what changed, decisions you made, the QA lines the hook gave you,
  screenshots. Keep every agent check inside its collapsed `<details>` block.
- **Ask before the PR:** do not open it yet. Report the branch, the QA lines
  and the body file to the hub (with no hub, to the owner). Ask the owner
  before any draft PR. On the owner's yes, run
  `gh pr create --draft --base <base> --title "<title>" --body-file <file>`.
- **Medium security findings:** they do not fail the gate, and its message
  names each one. List every one under "## Medium security findings" in the PR
  body.
- **Full steps:** in a project with full steps, run them before the PR goes ready.
  After the last commit and review, run the full run in the background, in the
  worktree: `node ~/Projects/claude-harness/gate/qa-gate.mjs full`. Put its
  pass lines and commit sha in the PR body. `gh pr ready` and `pr-check` fail
  until the head commit has a full pass. If the run fails, fix it, commit,
  review again and run it again.
- **After the PR is open**, run `node ~/Projects/claude-harness/cos.mjs pr-check
  <n> -R <origin owner/repo>`. Fix every FAIL that you can, then run it again.
  Report with the PR link, the open questions first, and each FAIL that is left.

The hub runs `pr-check` when the owner asks, and before it marks a PR ready.
Never add a reviewer to a PR until the owner says yes in this session. Never
mark a PR of a project with steward limits ready without the owner.

If the repo has no remote, skip the push and PR and report the branch name.

Never merge the PR, push the base branch, deploy or publish. The owner
reviews the PR.

To turn the gate off early: `node ~/Projects/claude-harness/gate/until-ready.mjs off`.
When the PR is merged: `git worktree remove ../<repo>-tasks/<slug>`.

## No gate yet

The harness, or an extras folder that projects.json lists, can hold a gate in
`gates/<project-id>.json`. `until-ready.mjs on` finds it. Do not put a gate file in that project's repo.

A gate is `.claude/gate.json` in the repo. It defines "ready" for the
project, so the owner approves it once:

1. Read `package.json` scripts, CLAUDE.md and any test or QA scripts.
2. Draft the file:
   - `steps`: the project's own checks in order, cheapest first (tests,
     lint, typecheck, build). Use only commands that exist. Add `"full": true`
     to a step that is too slow for every stop.
   - `serve` and `qa` (optional): for a web app with a page-check script,
     a command that serves the build on `{port}` and one that checks `{url}`.
   - `local`: untracked files a worktree needs (`.env.local`, data folders).
   - `rules`: the project's hard rules from CLAUDE.md (files not to touch,
     what never to run, what "done" also needs). For a web app, add the
     phone rule: QA also checks pages at 375px and 390px wide.
   - `tries`: 5.
3. Show the owner the draft in one short message and ask for an OK. This is
   the one question worth asking: the gate decides when work counts as done.
4. Once approved, commit it on the task branch with the work. Make sure
   `.gitignore` doesn't hide it, and that `.claude/loop/` is ignored.

Example (Next.js):

```json
{
  "env": { "NEXT_DIST_DIR": ".next-gate" },
  "steps": [{ "name": "lint", "run": "npm run lint" }, { "name": "build", "run": "npm run build" }],
  "serve": "npx next start -p {port}",
  "qa": "node qa/run.mjs {url}",
  "local": [".env.local"],
  "rules": ["Don't edit qa/ to get through the gate."],
  "tries": 5
}
```

`NEXT_DIST_DIR` needs `distDir: process.env.NEXT_DIST_DIR || ".next"` in
`next.config`, so gate builds never break a running dev server.
