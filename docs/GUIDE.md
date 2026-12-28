# Your harness, end to end

One chat starts the work. Three hooks hold the line. Most of the rest waits on PR #2.

## Status as of 2026-12-28

- `main` is `14b4dfe`.
- [PR #2](https://github.com/ayaancodes456/claude-harness/pull/2) is open and not merged. Its head is `237882c` on branch `claude/h-e2e`.
- The starter is `upstream/main` at `3ad8379`.
- This guide comes from the code on that day, the linked docs and your comment threads.
- "Observation" marks an inference.
- The page version of this guide is a [private artifact](https://claude.ai/code/artifact/abbb3976-6493-45f8-9536-1e838afbdffd).

Status words:

- **live**: runs today from `main`.
- **PR #2**: exists only on branch `claude/h-e2e`.
- **not installed**: the files exist, but no hook or task runs them.
- **requested**: sent to the harness session, but not in the code yet.

## Contents

1. [Start here](#1-start-here)
2. [Each part](#2-each-part)
3. [The Aker gate](#3-the-aker-gate)
4. [Starter and your harness](#4-the-starter-and-your-harness)
5. [pstack and poteto-mode](#5-pstack-and-poteto-mode)
6. [Live and pending](#6-live-and-pending)
7. [Phone control and work that starts itself](#7-phone-control-and-work-that-starts-itself)

## 1. Start here

### In plain words

- You talk to one hub chat. It starts a worker session for each task.
- Each worker gets its own git worktree.
- A worker types `/until-ready`. A Stop hook then sends it back to work until the project's checks pass. Then it opens a PR.
- A wall hook reads every Bash and PowerShell command. It blocks the unsafe ones.
- A wiki keeps facts between chats.
- Job prompts can resume paused chats, review the day, review PRs and clean up. None of them is installed.
- pstack is the working style that workers follow.

### The flow

1. You (phone or laptop). You approve every public step.
2. Hub chat (`cos.mjs`, `/cos`). **live**
3. Worker session: one task, one worktree. **live**
4. Gate (`/until-ready`, `qa-gate.mjs`). **live**, Aker gate in **PR #2**
5. Pull request. `pr-check` grades it. **live**
6. Merge wall. `walls.mjs` runs `pr-check`. **live**
7. Merge, only after your yes.

Beside the flow: wiki (**live**), test queue (**live**), upkeep jobs and PR steward (**not installed**).

### The three live hooks

All three run from the main checkout, `~/Projects/claude-harness`.

- **UserPromptSubmit**: `cos.mjs hook`. It adds a wrong-folder note and a chat-size warning.
- **Stop**: `gate/qa-gate.mjs`. It runs the project's checks when a session with the gate on tries to stop.
- **PreToolUse**: `walls.mjs`, on Bash and PowerShell. It blocks commands that break your rules.

Source: the hooks section of `~/.claude/settings.json`.

### Where each part lives

- Harness code: `~/Projects/claude-harness`. **live**
- Hub skill: [`skills/cos/`](../skills/cos/), linked at `~/.claude/skills/cos`. **live**
- Aker hub skill: `~/.claude/skills/aker-cos`, its own copy. PR #2 makes it an alias of `cos`. **live**
- Walls: [`walls.mjs`](../walls.mjs). **live**
- Gate: [`gate/qa-gate.mjs`](../gate/qa-gate.mjs) and [`skills/until-ready/`](../skills/until-ready/). **live**
- Aker gate: `gates/aker-ai-platform.json`. **PR #2**
- Wiki: `wiki/` in the harness folder, git-ignored. **live**
- Job prompts: [`scheduled/`](../scheduled/). **not installed**
- Installed tasks: `~/.claude/scheduled-tasks/` (Aker morning brief, Fireflies sync). **live**
- Helper agents: `~/.claude/agents/` (`reader`, `history-reader`, `test-runner`). **live**
- Global rules: `~/.claude/CLAUDE.md` and `~/.claude/pstack-models.md`. **live**
- pstack: `~/.claude/plugins/cache/pstack-claude/pstack/0.9.186`. **live**
- Test queue state: `~/.claude/harness-queue`. **live**
- Worktrees: `.claude/worktrees/` under each repo.

### Six questions, short answers

- **Is the Chief of Staff chat the hub?** Not by the code. The hub is the session started in the harness folder. Your chat runs in the Aker repo. It works as your Aker hub through the `aker-cos` skill.
- **Where is the wiki?** `~/Projects/claude-harness/wiki`. GitHub has no copy.
- **Is the PR steward a skill?** No. It is a scheduled-task prompt plus scripts. It is not installed.
- **Does upkeep work?** The prompts and scripts exist and have tests. None is installed.
- **Why is PR #2 not merged?** Your rule needs an independent review first.
- **Why skip golden tests?** There is no reason. The folder is now set, and a skip will fail the gate (requested).

## 2. Each part

### Hub (live)

- Files: [`cos.mjs`](../cos.mjs) and [`skills/cos/`](../skills/cos/).
- The hub reads `projects.json`, starts worker sessions and tracks them.
- Its hook adds a wrong-folder note and a chat-size warning ([`size-guard.mjs`](../size-guard.mjs)).
- The hub is the session started in the harness folder itself (`cos.mjs:1141`).
- Your Chief of Staff chat runs in the Aker repo. So it gets the worker warning at 80k tokens of growth, not the hub warning at 40k.
- To make a chat the hub by code, start it in `~/Projects/claude-harness` and type `/cos`.
- PR #2 makes `/aker-cos` an alias of `cos` with an Aker profile.

### Walls (live)

[`walls.mjs`](../walls.mjs) converts a PowerShell command to shell syntax first. So both shells meet the same checks.

The main rules:

1. `git push` goes only to `origin`.
2. `gh pr` and `gh repo` name the repo with `-R`, and it matches the folder's origin.
3. `gh pr merge` runs only when `cos.mjs pr-check` passes.

Some actions need a flag on that one command, set after your yes:

- `HARNESS_OWNER_GO_LIVE=1` for production.
- `HARNESS_OWNER_SPEND=1` for paid resources.
- `HARNESS_OWNER_PUSH=1` for a public branch.

**PR #2** adds steward limits on Aker. Walls then refuses merge, ready, comment, review, adding reviewers, `gh api` writes and force pushes there. The flag `HARNESS_OWNER_PR=1` allows one.

**Known gap.** Walls cannot see `curl`, a browser or a script that calls GitHub.

- So the steward limits are a guard rail, not a hard lock.
- A worker could merge or comment on Aker that way without the owner flag.
- The real fixes are branch protection on GitHub and a narrower token.
- Your call: this is fine for now.

### Gate and /until-ready (live, Aker gate in PR #2)

- Files: [`gate/qa-gate.mjs`](../gate/qa-gate.mjs) and [`skills/until-ready/`](../skills/until-ready/).
- `/until-ready` turns the gate on for one session.
- Each time Claude tries to stop, the hook runs the checks.
- On a failure, it sends Claude back with the output.
- A last step, "pstack evidence", checks that deslop and no-comments ran on the final diff.
- On `main`, the gate reads `.claude/gate.json` in the project. The Aker repo has none. So today `/until-ready` runs no Aker checks.
- PR #2 adds `gate/gate-config.mjs`. It falls back to `gates/<project-id>.json` in the harness. The Aker repo never carries gate files.

#### When the gate runs

- It is not on a timer.
- It runs only when a worker with `/until-ready` on tries to stop.
- It stops after 5 failed tries, or after the same failure twice in a row.
- It caches the base result once per base commit.
- A machine-wide queue runs one heavy job at a time.
- The costly part is the Opus security audit. It runs on each try where all the earlier steps pass.

**Your choice ("Go with 2"), not built yet:**

- Early tries run only lint, build and the leak scan.
- The full backend tests and the Opus audit run once, when the PR is ready.
- This was sent to the harness session as a separate small PR after PR #2 merges.

#### What a failure looks like

These are made-up examples, not real runs. The checks exist only on PR #2.

- **Backend tests.** A change to a date helper breaks a test that passes on `origin/main`. Claude gets the test id and the output.
- **Frontend lint.** An unused import. Claude gets the lint lines.
- **Frontend build.** A type error. Claude gets the build error.
- **Leak scan.** An API key ends up in `.next/static`. Claude gets the file and the key shape.
- **Security audit.** A new endpoint skips the auth check, confirmed at high. Claude gets the finding.
- **pstack evidence.** Claude edited after deslop ran. Claude gets a note to run both skills again.

After 5 failed tries, the gate stops sending Claude back.

#### How to make the list better

1. Make a skipped golden test fail (requested).
2. Fix the masked-id compare (requested).
3. Later, consider a fail on medium security findings in risky paths.

### PR steward (not installed)

- Files: [`pr-sweep.mjs`](../pr-sweep.mjs), [`pr-policy.mjs`](../pr-policy.mjs), [`scheduled/pr-steward.md`](../scheduled/pr-steward.md).
- It is not a skill. A scheduled task runs the prompt.
- `pr-sweep` plans each open PR: review, fix, merge, owner, flag, wait or skip.
- The code today also merges a PR whose `pr-check` says "auto-merge: pass", through walls.

**Your rule (2026-12-28): look-ahead only.**

- The steward must never merge.
- It must tell you which PRs are ready for your yes.
- It must run at most twice a day: 9:00 and 15:00 on weekdays (`0 9,15 * * 1-5`). Today the code still merges, the prompt still says every 2 hours, and the steward is not installed.

**Requested for PR #2, not in it yet:**

- The steward reports "ready to merge: link, why" and does not merge.
- The steward exception leaves the Merges rule in `CLAUDE.md` and the `cos` skill.
- Walls block `cos.mjs pr-automerge`.
- The prompt file gets the 9:00 and 15:00 schedule.

Do not install the steward before these land.

### Wiki (live)

- Files: [`wiki.mjs`](../wiki.mjs) and [`skills/wiki/`](../skills/wiki/).
- It lives at `~/Projects/claude-harness/wiki` and holds 14 files.
- **No backup.** `.gitignore` lists `/wiki/`, and git tracks no wiki file.
- **Bug on `main`.** From a worktree, the path points at the wrong wiki. PR #2 fixes it.
- PR #2 gives each store one job. The wiki holds decisions and open work. Auto-memory holds how you work. The chief-of-staff folder holds raw inputs.

#### Are we following best practice?

**Verdict: mostly yes.**

- The design follows Karpathy's LLM-wiki pattern: raw sources, pages, a schema (`WIKI.md`), an index, a log and a lint.
- Facts carry dates and sources.
- The wiki is not loaded at startup.
- The lint ran clean on `main` on 2026-12-28.
- The weak points: no backup, and most token savings are outside the wiki.

#### Seven improvements, best first

Token numbers are rough estimates (characters ÷ 4). None of these is done.

1. **Back up the wiki.** Run `git init` inside `wiki/` and add its own private remote. Effort: 30 min.
2. **Merge PR #2.** It fixes the worktree path bug.
3. **Slim the Aker `MEMORY.md`.** It loads about 1,600 tokens in every Aker session. Move about 8 to 10 project entries to the wiki. Saves about 500 tokens. Effort: 1 h.
4. **Cut the skill list.** Run `/skill-doctor`, then turn off unused skills with `/plugin`. Saves about 1,000 to 3,000 tokens (a guess). Effort: 30 min.
5. **Slim the always-loaded rules.** Move hub, merge and release rules into the `cos` skill. Move the timezone section into a path-scoped rule. Keep the safety rules. Saves about 600 to 900 tokens. Effort: 1 to 2 h.
6. **Make the lint stricter.** Add a page-size warning, a secret scan and a stale check for topic pages. Run an LLM pass monthly. Effort: 1 to 2 h.
7. **Keep big files short.** Two raw sources are about 4,200 and 8,400 tokens. The chief-of-staff board and reminders are about 5,700 and 6,800. Keep a "current" section at the top and archive closed items. Effort: 1 h.

The pick: do 1 and 2 first for safety. Then do 3 to 5 for the token savings.

Sources:

- [Karpathy's LLM wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
- [Claude Code memory](https://code.claude.com/docs/en/memory)
- [Claude Code skills](https://code.claude.com/docs/en/skills)
- [Context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [Skill best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices)

### Upkeep jobs (not installed)

The files in [`scheduled/`](../scheduled/) are prompts for desktop scheduled tasks. You create each task. No session creates one on its own.

- `daily-review.md`: daily 7:30 (`30 7 * * *`).
- `morning-brief.md`: weekdays 8:00 (`0 8 * * 1-5`).
- `pr-steward.md`: weekdays 9:00 and 15:00 (`0 9,15 * * 1-5`). The file in PR #2 still says every 2 hours.
- `resume-paused.md`: every 30 min (`*/30 * * * *`).
- `cleanup.md` (PR #2): 1st and 15th, 9:00 (`0 9 1,15 * *`).

Installed today instead:

- "Aker: morning brief at 9am", weekdays 09:06.
- "Aker: Fireflies sync after standup", weekdays 11:32.

You said these two are good.

#### Daily review and morning brief

**Daily review: "What did the agents do wrong yesterday?"**

- The harness checks itself.
- It reads the last 24 hours of sessions and follows [`REVIEW.md`](../REVIEW.md).
- It fixes repeated mistakes with a hook, rule or check.
- It runs the leak scan on your sites.
- It writes `reports/<date>.md` and commits it.
- You read it only when it flags something.

**Morning brief: "What needs you today?"**

- It is for you, and it changes no project.
- It runs `cos.mjs status` and lists open sessions.
- It reads the daily review, so the review runs first.
- It lints the wiki.
- It writes `reports/cos-<date>.md` for the hub to read to you.

**Open choice.** "Aker: morning brief" already runs, so the harness brief would be a second brief.

- (a) Keep only the harness brief, with Aker folded in.
- (b) Keep the Aker brief and skip the harness one.
- The lean is (a). It is your call.

### Limits and usage resume (not installed)

- Files: [`limits.mjs`](../limits.mjs) and [`scheduled/resume-paused.md`](../scheduled/resume-paused.md).
- It finds chats that stopped at a usage limit.
- It takes the reset time from the record, else from the message text, else it assumes 5 hours.
- The job sends each due chat one fixed "continue" message.
- It marks the chat so it is not woken twice.

#### Does it work end to end?

**Not proven.**

- ✅ Your real 5-hour and weekly limit records parse.
- ✅ Detect, list and mark pass on a fake paused session. PR #2's 3 path tests pass.
- ⚠ On `main`, it looks for desktop chats in the Mac folder. PR #2 finds your 167 chats.
- ⚠ "Out of credits" and "spend limit" count as pauses. A 5-hour reset does not clear them.
- ❌ The scheduled task is not installed.
- ❓ Not tested: permission prompts with nobody watching.
- ❓ Not tested: waking a chat after an app restart.

#### Windows limits

- **Closing the lid sleeps the PC today.** This is the biggest risk.
- Tasks run only with the app open and the PC awake. On wake you get one catch-up run ([doc](https://code.claude.com/docs/en/desktop-scheduled-tasks)).
- Windows Update can restart the PC. It is not checked whether the app reopens.
- Closing the app takes Remote Control offline.
- Time zones are fine, because reset times are absolute.
- Usage credits are on. At a limit, work may spend credits instead of pausing.

#### The 8-step plan

Times are estimates. Steps 1 to 3 need your yes or your hands.

1. **Laptop, 20 min.** Plug in. Set the lid on power to "Do nothing". Set update active hours. Test: close the lid for 10 min, then message the PC from your phone.
2. **Remote Control, 15 min.** Set the desktop dropdown to "Continue and start new sessions". Test on cellular.
3. **Credits, 5 min.** Your call: keep them on, or stop at the plan limit.
4. **Windows fix.** Merge PR #2.
5. **Credit and spend pauses, 1 to 2 h.** Report them instead of resuming. Test with fake records.
6. **End-to-end test, 30 min.** Point a manual run at a fake pause tied to a scratch chat. Repeat after an app restart.
7. **Install the task, 15 min.** Run it hourly on Haiku, not every 30 min. Click "Run now" once and approve its prompts.
8. **Restart recovery, 1 h.** Make the app open at sign-in, then test with a reboot.

After steps 1 and 2, you can steer sessions from your phone. After step 7, work starts again on its own at a reset.

### Worktrees and cleanup (command live, cleanup in PR #2)

- [`worktrees.mjs`](../worktrees.mjs) lists each linked worktree. `cos.mjs worktrees` shows them.
- PR #2 adds `cleanup.mjs`: disk use, stale worktrees, idle sessions and old files.
- `--apply` archives old files. It removes no worktree without your yes.

### Test queue (live)

- [`gate/queue.mjs`](../gate/queue.mjs) is one queue for the whole machine.
- The default is 1 slot.
- It ignores a slot that a run holds too long, so one hung run cannot block every gate.
- The `test-runner` agent runs every command through it.

## 3. The Aker gate

The gate lives in the harness, never in the Aker repo. It exists only on PR #2: `gates/aker-ai-platform.json`.

### Before the steps

- "prepare" works out the base result once per base commit.
- The base is the merge-base of your branch and `origin/main`.
- It caches the result in `~/.claude/harness-gate/aker-ai-platform`.
- Workers must not edit tests to get through the gate.
- Tries: 5.

### The six steps

1. **Backend tests.** pytest in Docker, with no network and read-only mounts. Pass: the branch adds no failing test id that the base lacks. A new failure that passes on a shard rerun counts as flaky.
2. **Frontend lint.** `corepack pnpm install --frozen-lockfile`, then `pnpm lint`. Pass: exit code 0.
3. **Frontend build.** `pnpm build`. Pass: exit code 0.
4. **Frontend leak scan.** `gate/leak-scan.mjs` on `frontend/.next/static`. Pass: no key shapes.
5. **Security audit.** Headless Claude Code on the diff, on Opus, 600 s. Pass: no confirmed finding at high or above.
6. **pstack evidence.** Pass: deslop and no-comments ran on the current tree.

### Hole 1: golden tests skip quietly

- On PR #2, when `NOI_GOLDEN_DIR` names a folder, the gate mounts it read-only at `/golden`.
- Otherwise the gate prints one line and goes on. The test file skips too.
- You ran the `setx` line on 2026-12-28, and it worked.
- Only new processes see the value. Fully quit and reopen the Claude app.
- The test wants `yardi-upload/`, `rose-finals/`, `rose-prelims/` and `aker-workbooks/`.
- `~/Desktop/aker-work/noi-variance/inputs` has all four. Observation: only the names were checked.

The line, for PowerShell:

```powershell
setx NOI_GOLDEN_DIR "$env:USERPROFILE\Desktop\aker-work\noi-variance\inputs"
```

**Requested for PR #2, not built yet:**

- A missing or empty golden folder fails the gate.
- The folder stays read-only with no network.
- The data never goes into git or logs.

### Hole 2: the masked-id gap

- `gates/pytest-compare.mjs` swaps a date inside `[...]` for `<time>`.
- Two cases of one test that differ only in a date then get the same id.
- The second one gets " (case 2)" by position, not by name.

Example:

- On `main`, case `[2026-09-30]` fails and case `[2026-10-31]` passes.
- Your branch fixes the first and breaks the second.
- The gate counts 0 new failures, so the backend tests pass.

Fix idea, not built:

- Keep the raw ids beside the stable ones.
- Fail when the set of raw ids under one stable id gains a member.

Your yes to fix it, with a test, was sent to the harness session. That session's auto mode blocked this edit once before. If it blocks again, you may need to type the yes there.

## 4. The starter and your harness

The starter is [RishabhSFI/claude-harness-starter](https://github.com/RishabhSFI/claude-harness-starter), your `upstream` remote.

- Fork point: `0e98493`.
- `upstream/main`: `3ad8379`, Dec 25.
- Your `main`: `14b4dfe`, Dec 27.

### The HTML file

No HTML file was found in the starter or linked from it. The search covered every file, the history, branches, tags, releases and GitHub Pages. You said the repository covers it.

### The 5 newer starter commits

All five are in PR #2. None is in your `main`.

- `2e0e4b6` (Dec 16): `coord.mjs` lists live claims, open loops, worktrees and open PRs.
- `971a30f` (Dec 16): small fixes to `coord.mjs`.
- `a5f9a16` (Dec 16): `pr-check` accepts Gemini Pro as the strong reviewer of a risky diff.
- `8086996` (Dec 18): a `pr-check` "red-team" line flags risky paths. This harness ships no red-team skill.
- `3ad8379` (Dec 25): claims across agent tools, a key scan with three git hooks, senior review, a Codex fallback, and queue and risk-rule changes.

PR #2 keeps Claude Code only. Senior review becomes two fresh Opus reviews: thermos and interrogate.

### What differs

In all three: hub, gate, security audit, scope review and wiki. Your wiki breaks from a worktree on `main`.

In your `main`, not in the starter:

- Walls reads PowerShell too.
- Deny rules (`permissions.mjs`).
- A Windows command runner (`run.mjs`).
- Required CI checks and typed review records.
- The `aker-verify` skill.

Only in your PR #2:

- The Aker gate, and an Aker profile with the `/aker-cos` alias.
- Steward limits on Aker, and trusted logins.
- Cleanup, Docker health and `docker-unstick.ps1`.
- The Windows desktop path in `limits.mjs`.

In the starter, not in your `main`:

- Coord and claims. **PR #2** brings them in.
- Key scan with git hooks. **PR #2** brings it in, opt-in.
- Senior review and the red-team line. **PR #2** brings in Claude-only versions.
- Codex fallback and the Roblox skill. **PR #2** drops them.

Observation: the starter assumes a Mac. Most of your own changes are Windows fixes.

## 5. pstack and poteto-mode

### What pstack is

- "pstack (Claude Code port)", version 0.9.186, MIT license.
- Michael Denyer ported it from Lauren Tan's (poteto) pstack for Cursor.
- It brings 69 skills, 4 agents and a SessionStart hook.
- The starter has it too.

### What poteto-mode does

- **Non-negotiables.** Restate the goal. Name the data shape before code. Unslop all prose. Run deslop and no-comments. Prove it works.
- **Playbooks.** 22 files in `skills/poteto-mode/playbooks/`.
- **Autonomy.** It acts on reversible work. It always pauses before irreversible writes.
- **Subagents.** It delegates to `pstack:poteto-agent`, with a model per role.

Your models: feature and refactoring on Sonnet, bug-fix on Opus, judgment and prose on Opus at high effort.

### Are the playbooks worth reading?

Not all of them. Workers load poteto-mode and follow them. Two are worth a skim:

- **autonomous-run**: what a worker does when you are not watching.
- **pause-safely**: how a chat stops at a usage limit.

This advice comes from their names only.

### Where your harness uses it

- `~/.claude/CLAUDE.md`: load poteto-mode for anything beyond a one-line change.
- [`cos.mjs`](../cos.mjs): each new project's `CLAUDE.md` tells workers to use it.
- [`gate/qa-gate.mjs`](../gate/qa-gate.mjs): deslop and no-comments drive the "pstack evidence" step.
- [`cos-tools.mjs`](../cos-tools.mjs): `pr-check` needs a "## pstack checklist" with five ticked items.
- [`review-record.mjs`](../review-record.mjs) (PR #2): thermos and interrogate for risky PRs.
- [`install.sh`](../install.sh): links `global/pstack-models.md` into `~/.claude`.

No code checks that a worker followed poteto-mode.

## 6. Live and pending

### Live today

- `cos.mjs` hook.
- `qa-gate.mjs`, only where a project has `.claude/gate.json`. Aker has none.
- `walls.mjs` with its merge wall.
- 20 deny rules in `~/.claude/settings.json`.
- Skills `cos`, `until-ready`, `wiki`, `scope-review`, `security-audit`, `aker-verify`, `aker-cos`.
- Agents `reader`, `history-reader`, `test-runner`.
- pstack, the wiki and the test queue.
- The two Aker tasks.

### Pending

**Merge PR #2 to get:**

- The Aker gate.
- The wiki fix for worktrees.
- Steward limits and "no reviewer without your yes" on Aker.
- The SessionStart coord hook and claims. Then run `sh install.sh --dry-run` and `sh install.sh`.
- The Windows path in `limits.mjs`.
- Cleanup and senior review.
- Key-scan git hooks. You switch them on.

**Also pending:**

- Resume paused chats: no task yet.
- Daily review, morning brief, steward, cleanup: no tasks yet.
- Golden tests: restart the app. Fail-on-skip is requested.
- Start new sessions from the phone: the desktop setting only continues existing sessions today.
- Telegram alerts: **not needed**. You said you do not need them.

### PR #2

- State: open, merge state CLEAN.
- Checks: `test` and `test-windows` pass.
- Reviews: 0. Comments: 0.
- You said "should be good to merge". The harness session has your words.
- The session was fixing two walls regressions (round 3). This is its own report.
- It merges after both Opus reviews and the scope review pass and their findings are fixed.
- Then it runs `install.sh`. It publishes nothing to the starter.

## 7. Phone control and work that starts itself

### My view, in short

This part is an opinion, not a fact from the docs.

- Your plan is sound. A plugged-in laptop that never sleeps is enough.
- First: merge PR #2, keep the laptop awake, then turn on Remote Control and push notifications.
- Automate the restart, not the sends.
- Use Duet as your front door, not as the engine. The work stays on the PC, where walls and the gate guard it.

### Claude Duet

- An Anthropic app on iPhone, Android, Mac and the web, on Pro, Max, Ultra and Team plans.
- It runs on its own cloud computer and keeps working after you close it.
- It can start a Claude Code session and send a message to one. It asks first, unless you allow it always.
- For a session on your computer, it may ask you to limit the chat to trusted devices.
- It asks before important actions, such as sending email.
- Its morning brief and check-ins count to your weekly limit, not the 5-hour one.
- An owner of your Claude org must have it on: Organization settings, Products, Claude Duet.

Source: [Get started with Claude Duet](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet).

**Duet and Microsoft 365:**

- Duet can use your Microsoft 365 connector, because it checks your connected apps ([article](https://support.claude.com/en/articles/15183774-connect-to-microsoft-365)).
- Today that means reading Outlook mail, calendar and Teams.
- The Duet article does not name Microsoft 365 for sending.
- Teams sending from Duet is not confirmed.

### Duet and the hub: the 10-minute test

You want Duet to send messages back and forth with the hub, so the hub does the work. This looks possible.

1. Turn on Remote Control for the hub chat (`/remote-control`).
2. From Duet on your phone, ask it to send the hub a harmless question, such as "what PRs are open?".
3. Check that the hub answers and that Duet shows the reply.

**Not confirmed:**

- That replies come back into Duet.
- The exact path. A guess: Remote Control.
- That Duet can reach a chat that is already running.

If the test fails, message the hub from the Claude app (Code, then Devices).

### Ways to work from the phone

- **Remote Control**: drive or start a session on your PC from the Claude app or claude.ai/code. The PC must be awake and the app running ([doc](https://code.claude.com/docs/en/remote-control)).
- **Push notifications**: a push when a task finishes or needs a decision.
- **Approve from the phone**: answer permission prompts. There is no Bypass mode ([doc](https://code.claude.com/docs/en/mobile)).
- **Cloud sessions**: run with the PC off, on a GitHub clone ([doc](https://code.claude.com/docs/en/claude-code-on-the-web)).
- **GitHub app**: read and review PRs. **A merge you make there skips walls and the `pr-check` merge wall.**

### Set up Remote Control

1. **Org switch, once.** A Team Owner turns on Remote Control at <https://claude.ai/admin-settings/claude-code>. If your org needs Trusted Devices, enroll the phone and the PC.
2. **Desktop app.** Settings, Code, "Use Remote Control from your phone and other devices": pick **Continue and start new sessions**.
3. **Folders.** Add the Aker repo, `aker-work` and the harness to the Folders list.
4. **Current chat.** In the hub chat, type `/remote-control`.
5. **Phone.** Install the Claude app with the same account and org. Allow notifications. Go to Code, Devices, your PC.
6. **Push.** Turn on "Push when actions required" and "Push when Claude decides". The settings keys are `inputNeededNotifEnabled` and `agentPushNotifEnabled`.
7. **PC awake.** Plug it in. Set the lid on power to "Do nothing". Keep the app open with "Keep computer awake" on.

Missing chats on the phone are expected. A local chat shows only while Remote Control is connected for it. Cloud chats and local chats are separate lists.

Docs: [Remote Control](https://code.claude.com/docs/en/remote-control), [desktop app](https://code.claude.com/docs/en/desktop). You said you will come back to this.

### Email and Teams

- Your Microsoft 365 connector has read scopes only (checked 2026-12-28).
- It has no `Mail.Send` and no `ChatMessage.Send`.
- So today Claude drafts, and you send.
- No scheduled task of yours sends.
- The connector article warns that a scheduled task can send without asking when its send tools are set to "allow without asking". None of yours are.

To allow sends, Aker IT must turn on write tools:

1. A Claude org Owner turns on the connector's write tools.
2. An Entra Global Admin consents to the extra permissions.
3. Teams write tools get unblocked, if they are off.

Write tools cannot attach files.

Your rule stays: two explicit yeses before any email or message.

### Start work when the usage window resets

**Layer 1, built in: auto-continue** ([doc](https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset))

- On by default. Your version has it.
- It does not start on its own in Remote Control or teammate sessions.
- Not offered for background sessions or `-p` runs.
- Not automatic when the reset is more than 24 hours away.
- It stops after three continuations.
- If the limit reset while the PC slept for more than 30 minutes, it waits for Enter.
- Observation: the doc does not say whether desktop app chats auto-continue.

**Layer 2: resume-paused.** See [Limits and usage resume](#limits-and-usage-resume-not-installed).

**Layer 3: new work at reset. Not built.**

- Suggestion: a queue of tasks you approved, plus a job that starts the next one.
- This needs your go.

### What 24/7 needs

- **Power.** Keep it plugged in. On AC, sleep and hibernate are off. On battery it sleeps after 30 minutes.
- **Lid.** Your lid sleeps the PC today. Set lid close on AC to "Do nothing", or keep it open.
- **Keep-awake.** Turn on "Keep computer awake" in the desktop app.
- **App open.** Local tasks run only while the app runs and the PC is awake.
- **Restarts.** Your active hours are 9:00 to 3:00. Updates can restart the PC outside them ([doc](https://learn.microsoft.com/en-us/windows/deployment/update/waas-restart)). Add the app to startup apps.
- **Network.** `claude remote-control` server mode exits after about 10 minutes offline.
- **Docker.** Docker Desktop must run for the Aker backend tests.

### Risks and guard rails

- **A tap on your phone is an approval.** Keep walls and the deny rules on. Never use Bypass mode.
- **A send goes out without you.** Never pick "Always allow" on a send tool. Keep the two-yes rule.
- **Someone else steers your sessions.** Turn on Require trusted devices.
- **Transcripts leave the PC.** With Remote Control on, Anthropic servers store the transcript. Keep secrets out of chats.
- **Usage runs out overnight.** Five workers used 49% of a 5-hour window in about an hour. Start one job at a time.
- **A merge you did not see.** The steward must never merge. That code change is not built yet. A GitHub app merge skips walls.
- **An open laptop.** Lock the screen with Win+L. Tasks keep running.

Keep these on:

- `walls.mjs` and the deny rules.
- The `pr-check` merge wall.
- Your yes for anything public.
- Two yeses for email and messages.
- No PR reviewer without your yes.

### The plan, in order

Effort and risk are estimates.

1. **Finish PR #2.** In progress in the harness session. Effort medium, risk medium.
2. **Golden tests.** `setx` is done. Restart the app. The two code changes are requested. Effort small, risk low.
3. **Keep the laptop awake.** Effort small, risk low.
4. **Control from the phone.** See [Set up Remote Control](#set-up-remote-control). Effort small, risk medium.
5. **Auto-resume.** Create `resume-paused-sessions` after step 1. The limits plan suggests hourly on Haiku, after a test. Effort small, risk low.
6. **Email and Teams.** Ask your Microsoft 365 admin about write tools. Try Duet on read-only work first. Effort small plus IT time, risk high.
7. **The other jobs, one at a time.** Daily review, then cleanup, then the steward. Effort small each, risk medium.
8. **New work at reset.** Build the task queue as a harness PR. It needs your go. Effort medium, risk medium.

You said "let's get this done" on this list. The harness session has steps 1 and 2.
