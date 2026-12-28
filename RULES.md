# Rule table

Each rule in `global/CLAUDE.md`, paired with what enforces it. The daily
review reads this (REVIEW.md, "Rule table"). A lesson that repeats on a rule
whose enforcer is "nothing" or a warning is a repeat: propose the fix at the
highest rung that works (structure, then a check whose error names the fix,
then a test, docs last). When an enforcer lands, change its row in the same
change. Drop a row once its mistake can't happen.

Enforcer kinds: **hook** (Claude Code runs it; a block stops the tool call),
**check** (a command whose FAIL a hook or gate acts on), **gate** (a
`.claude/gate.json` step), **test** (`node --test test/*.test.mjs`),
**review** (the daily review looks for it after the fact), **permission rule** (a deny rule in `~/.claude/settings.json`), **nothing**.

| Rule (global/CLAUDE.md) | Enforced by | Kind |
| --- | --- | --- |
| Write in STE | `pstack:technical-writing` skill; nothing checks the wording | nothing |
| Right folder first | `cos.mjs hook` (UserPromptSubmit) adds a note when the prompt names a project in another folder; nothing blocks work in the wrong folder | hook, warn only |
| New sites and apps get a real folder | nothing | nothing |
| Done for UI or wording changes: unslop and a pstack review | `cos.mjs pr-check` `reviewer` line needs a named review; nothing checks that unslop ran | check (review only) |
| Every feature works fully on a phone (375 and 390, screenshots in the PR) | `pr-check` `phone-shots` line, FLAG only: it never blocks | check, warn only |
| Loop until ready | `gate/qa-gate.mjs` Stop hook, once `/until-ready` is on; nothing turns it on | hook, opt-in |
| Build with pstack | the pstack SessionStart hook injects the mandate; nothing checks it was followed | hook, warn only |
| Advisor checks: Sonnet/Haiku workers ask an Opus subagent after the same error twice and before done. Not `claude --advisor`: it turns off on 2027-01-05 (code.claude.com/docs/en/advisor) | nothing | nothing |
| Models: Sonnet for routine is a default only; nothing blocks Opus | `settings.json` `model` and `pstack-models.md` set defaults; no check refuses Opus | nothing |
| Spend usage where it counts: one task per session | nothing | nothing |
| Write state down at ~80k tokens of growth | `size-guard.mjs` via `cos.mjs hook` warns once | hook, warn only |
| Big reads and chat history go to `reader` / `history-reader` | nothing | nothing |
| A worker ends its turn only at a PR, blocked, or with a question | nothing | nothing |
| Size reviews: Opus for 150+ lines or a risky diff | `pr-check` `review-model` line; `walls.mjs` blocks `gh pr merge` until pr-check passes | check + hook |
| Risky work gets a senior review: two fresh Opus reviews, pstack thermos and pstack interrogate. Risky is what a change touches, not its size: 1 money, 2 access, 3 data that cannot be re-made, 4 secrets and settings, 5 public on merge, 6 the checks themselves | `pr-check` `risk` and `senior-review` lines (`riskRows` in `pr-policy.mjs`; row 5 comes only from the PR body's "Risk:" line), blocked at merge by `walls.mjs`; `skills/senior-review/SKILL.md` is the review. `seniorReviewLine` in `review-record.mjs` wants an `opus-thermos` and an `opus-interrogate` record of the head commit. A record is unsigned text, so a trusted login can write one without a review | check + hook (partial) |
| No key in a commit or a push | `gate/key-scan.mjs` through the three hooks in `gate/hooks/` (`pre-commit`, `pre-merge-commit`, `pre-push`), once the owner switches them on; `--no-verify` skips them and nothing stops that | hook, opt-in |
| Security audit before a PR | `gate/security-audit.mjs` as a gate step where a project's gate has it; `pr-check` `security-audit` line (needs the section), blocked at merge by `walls.mjs` | gate, check + hook |
| Frontends run `leak-scan.mjs --dir <build>` | nothing per PR; the daily review runs `leak-scan.mjs --sites` on what is live | review |
| Asked vs delivered in every report and PR | `pr-check` `asked-vs-delivered` and `scope-check` lines, blocked at merge by `walls.mjs`; `scope-check.mjs --file` for reports with no PR | check + hook |
| Always review: an independent reviewer, required checks COMPLETED and green | `pr-check` `reviewer`, `review-record` (a typed review record of the head commit from the PR body or a comment that a trusted login wrote: all three areas, file and line per finding, a high or critical finding blocks a pass; a missing record is a FLAG) and `checks` lines; `walls.mjs` blocks `gh pr merge` until pr-check passes. Docs, artifacts and emails: nothing | check + hook |
| Releases: public merges need the owner's go-ahead in this session | `pr-check` `owner-questions` FAILs a public (or undeclared) base with open owner questions, blocked at merge by `walls.mjs`. Nothing checks the go-ahead itself | check + hook (partial) |
| No paid service without a cap or alert; $0 beyond the subscription | `cos.mjs status` "Needs you" lines from each project's `ops` block (`ops.mjs` `costFlags`); `walls.mjs` refuses buying, upgrading or creating paid resources and setting or removing budgets on Vercel, and `gh api` billing writes, unless `HARNESS_OWNER_SPEND=1` is inline on that command. Only `vercel` and `gh api` are walled; supabase, neon and cloudflare CLIs are not yet covered. Not enforced: a wall stops commands a worker types, not a provider billing a card; only a hard cap or no card on file does that | check + hook (partial) |
| Go-live readiness: a real-data project's first go-live needs backup with a tested restore, error alerts received, uptime and a runbook | `cos.mjs ready <project>` (`ready.mjs`) prints four PASS/FAIL lines; `walls.mjs` accepts `HARNESS_OWNER_GO_LIVE=1` for a project with `ops.realData` yes and `ops.live` no only when it passes. Live projects and `ask-owner` ones are report only and blocked nowhere. Partial because: a git-linked Vercel project publishes on merge to main and skips this gate; the check reads hand-recorded fields (it does not check that the alert channel is the Telegram bot), so nothing proves they are real; an unmapped folder with an unrelated URL is unchanged; a go-live command from an unmapped folder that names no project (e.g. `promote dpl_abc`, `rollback`) is not checked | check + hook (partial) |
| Merges: the owner's yes, except the steward's auto-merge | `cos.mjs pr-automerge` merges only a PR that `pr-check` calls `auto-merge: pass`; nothing checks the owner's yes on any other merge | check (partial) |
| Never destroy work or read secrets: no `git reset --hard`, `git clean`, `git checkout -- <file>`, `git restore`, `git stash drop`; no reading `.env` files; no editing a project's `protectedPaths` | `install.sh` adds deny rules from `global/permissions.json` and each project's `protectedPaths` to `~/.claude/settings.json`; Claude Code enforces them for Bash, PowerShell, Read and Edit. A text rule misses forms such as `git -C . reset --hard` | permission rule (partial) |
| No reviewer without a yes: no session adds Moe or anyone as a PR reviewer until the owner says yes in that session | `walls.mjs` refuses it in a project with steward limits (Aker); nothing elsewhere. CODEOWNERS can still add one on GitHub | hook (partial) |
| PR steward limits (a `steward` object in `projects.json`): listed authors only; no merge, mark ready, reviewer, force push, branch delete, PR close, workflow or run change, or GitHub post | `pr-sweep` plans only those authors; `walls.mjs` refuses the `gh` and `git push` commands unless `HARNESS_OWNER_PR=1` is inline. One rule refuses the command when the folder, or any folder the line enters, is in a limited project; when any word on the line names one (its repo in any host form or case, or its folder, inside quotes too); or when the line can change the target unseen (`eval`, `source`, `read`, `printf -v`, a shell function, a set of `PWD`, `HOME`, `GH_*` or `GIT_*` in any case, PowerShell `$env:`, a `cd` to a variable, `git -c include.path`, a variable or brace in the repo, PR or remote). It refuses some safe lines too. Partial: `curl`, a browser or a script that calls GitHub is not walled; any session can type the override; nothing checks that a push goes to the PR's own branch; a GraphQL mutation names node ids, so only the folder and the line say whose; `env -S`, a brace expansion around a `gh api` path or flag, and a command in an editor or pager variable (`GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, `GH_PAGER`) are not read; in a GraphQL query, a shell variable with the name of a declared GraphQL variable (`$name: Type`) is not read | check + hook (partial) |
| GitHub: your own repo only | `walls.mjs`: `git push` only to `origin`, `gh pr`/`gh repo` only with `-R <origin>` | hook |
| Lessons on the right layer | the daily review's ledger (rung per row) and this table | review |
| Red team on risky PRs | `pr-check` `red-team` line flags the paths; this harness ships no red-team skill | review |
| All my projects at once goes to `/cos` | nothing | nothing |
| `global/CLAUDE.md` stays under 7700 bytes, the cos skill under 17 KB | `test/cos-tools.test.mjs` | test |
