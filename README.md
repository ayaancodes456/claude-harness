<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <img alt="claude-harness: one chat runs all your projects" src="docs/assets/banner-light.svg" width="100%">
</picture>

# claude-harness

One chat runs all your projects. You tell it what you want ("add a dark mode
to the recipe app"), and it starts a worker session in that project. The
worker keeps going until the project's own checks pass (tests, build, lint),
then asks you before it opens a pull request. Nothing public happens without you. Anything that
puts work in front of other people (a production deploy, merging into the
live branch, sending email) waits for your go-ahead in the chat.

This harness runs on Claude Code only. Its base is the public
[RishabhSFI/claude-harness-starter](https://github.com/RishabhSFI/claude-harness-starter).

[docs/guide.html](docs/guide.html) is the guide as one web page.
It shows the state on 2026-12-28. Download the file and open it in a browser.

## Contents

- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [The parts](#the-parts)
- [A gate outside the repo](#a-gate-outside-the-repo)
- [Starter and this harness](#starter-and-this-harness)
- [pstack and poteto-mode](#pstack-and-poteto-mode)
- [Phone control and work that starts itself](#phone-control-and-work-that-starts-itself)
- [Risks and guard rails](#risks-and-guard-rails)
- [What is left](#what-is-left)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-setup-dark.svg">
  <img alt="Part 1. Set it up: install, add a project, say /cos" src="docs/assets/card-setup-light.svg" width="100%">
</picture>

## Quick start

What's in here:

- `cos.mjs` and `skills/cos/`: the Chief of Staff, the hub chat (`/cos`).
- `gate/` and `skills/until-ready/`: the loop that won't let a worker stop
  until the checks pass (`/until-ready`). `gate/security-audit.mjs` and
  `skills/security-audit/` (Cloudflare's skill, MIT) add a security audit of
  each change as one gate step.
- `agents/history-reader.md`: a Haiku subagent that reads and searches chat
  history and returns a short answer, so long chats stay small. `install.sh`
  links it to `~/.claude/agents/`.
- `agents/reader.md`: a Haiku subagent for bulk reading (file sweeps, "what
  does this do", logs) that returns a short answer. `install.sh` links it too.
- `global/CLAUDE.md`: rules for every session.
- `wiki.mjs`, `skills/wiki/` and `starter-wiki/`: a wiki your sessions keep,
  so facts survive from one chat to the next.
- `projects.json`: your project list, made empty on first run.
  `projects.example.json` shows a filled-in one. Projects you stop working
  on move to its `retired` list (`node cos.mjs retire <id>`).
- `CHANGELOG.md`: what changed in each release.

### What you need

- The Claude desktop app. The Chief of Staff starts and messages other
  sessions, and those session tools only exist in the desktop app.
- Node 20 or newer (`node --version`).
- The GitHub CLI, signed in (`gh auth login`, then `gh auth status`).
- Auto mode, if your plan has it. Workers then run without asking you about
  every command.

### Install

1. Install pstack, the way of working the workers follow. In Claude Code,
   run these one at a time:

   ```
   /plugin marketplace add michael-denyer/pstack-claude
   /plugin install pstack@pstack-claude
   /setup-pstack
   ```

2. Clone this repository to `~/Projects/claude-harness`. The skills and rules
   point there. Keep it as the remote called `upstream`, which is how you get
   updates later:

   ```
   git clone https://github.com/ayaancodes456/claude-harness.git ~/Projects/claude-harness
   cd ~/Projects/claude-harness
   git remote rename origin upstream
   ```

   A different folder works too, but then search the files for
   `~/Projects/claude-harness` and change it.

3. From the folder, see what the installer will do, then run it:

   ```
   sh install.sh --dry-run
   sh install.sh
   ```

   It links the skills, the helper agents, the global rules (`CLAUDE.md`)
   and `pstack-models.md` into `~/.claude`, and adds its hooks to
   `~/.claude/settings.json` (it saves a `.bak` copy first). It also adds
   deny rules to `permissions.deny`: `git reset --hard`, `git clean`,
   `git checkout -- <file>`, `git restore` and `git stash drop` in Bash and
   PowerShell, reads of secret `.env` files, and edits of each project's
   `protectedPaths` (`projects.json`). It keeps every rule you have.
   It sets `CLAUDE_CODE_AUTO_COMPACT_WINDOW` to 300000 if you have no value.
   It's safe to run again.

   If you already have a `~/.claude/CLAUDE.md`, it won't overwrite it. Copy
   the rules from `global/CLAUDE.md` into yours by hand. It also keeps a `pstack-models.md` that you already have.

4. Keep your copy in a private GitHub repo:

   ```
   gh repo create claude-harness --private --source . --push
   ```

   Or add a remote by hand: `git remote add origin
   https://github.com/<your GitHub name>/claude-harness.git`, then
   `git push -u origin main`.

### Getting updates

This repository gets new commits when the harness improves. The update
command calls it the starter. To pull the commits in:

```
node cos.mjs update --check    # lists what's new, changes nothing
node cos.mjs update            # merges it, then runs install.sh and the tests
```

`update` needs a clean tree (commit your changes first). It merges the
`upstream` remote and never touches your own files (see below). If one of
the starter's files conflicts with a change you made, it stops, undoes the
merge and lists the files, so nothing is left half done. Then merge by hand
with `git merge upstream/main`, fix the files, commit, and run `update`
again.

<details>
<summary>Your copy is older than this feature, or came from a zip</summary>

Your copy is older than this feature? Fetch the update command once, by hand.
If your copy already has an `upstream` remote, run `git remote set-url` in place
of `git remote add`, with the same address.

```
git remote add upstream https://github.com/ayaancodes456/claude-harness.git
git fetch upstream
git checkout upstream/main -- starter-update.mjs
git commit -m "Get the update command"
node starter-update.mjs
```

If you downloaded a zip instead of cloning, first make it a git repo
(`git init && git add -A && git commit -m "My harness"`), run the lines
above, and end with `node starter-update.mjs --adopt`. That one time, the
starter's version wins for the harness files, and your own files stay as
they are.

</details>

### Your files

These are yours. This repository never ships them, `update` never changes them,
and `.gitignore` lists them so they stay out of the harness history:

- `projects.json`: your project list.
- `wiki/`: your notes, made from `starter-wiki/` on the first run.
- `ledger.md`: lessons the daily review keeps.
- `reports/`: reports the Chief of Staff writes.

Install (or any `cos` command) creates the ones that are missing. If you
want them backed up in your private repo, run `git add -f projects.json`
once (and likewise for the others); git then tracks them even though
`.gitignore` lists them.

These files describe your projects. Never force-add them to a public repo.

### Add your projects

For each project folder you already have:

```
node cos.mjs add ~/Projects/my-app --what "One line on what it is" --keywords "words,you,use,for,it"
```

It changes nothing in the folder. It reads the GitHub repo and default
branch, adds an entry to `projects.json`, and marks the default branch as
public. For a brand new project, ask the Chief of Staff to start one, or
run `node cos.mjs new <name> --what "..." --github`.

Then fill in `public` for each project in `projects.json`, carefully. It
decides what the Chief of Staff may merge or deploy on its own:

- `branches`: branches that go live when something lands in them.
- `remotes`: git remotes that put the site out when pushed to.
- `notes`: anything else that's public, such as `vercel deploy --prod`, live
  database changes, or a job that emails people.

Anything not listed there, the Chief of Staff may do without asking. When
it's unsure, it treats the action as public and asks you. If you leave
`public` out entirely, the default branch counts as public.

### Give each project its checks

The loop only runs in a project that has a gate. A gate is a list of checks
in `.claude/gate.json`. A repo that must not carry one can have
[a gate outside the repo](#a-gate-outside-the-repo). Open a session in the project and type
`/until-ready`. With no gate yet, it drafts one from the project's real
checks and asks you to approve it. Or ask the Chief of Staff: "add a gate to
my-app".

### Use it

Open a session in this folder in the desktop app and type `/cos`. It tells
you where each project stands and what needs you. Then ask for things in
plain words. `node cos.mjs status` prints the same overview in a terminal.

### Optional: a morning brief

You can have the brief waiting for you each morning. In the desktop app,
make a scheduled task that runs in this folder on the days you want, with
`/cos` as its prompt plus a line saying it should only read and report, not
merge or deploy anything. The Chief of Staff already treats its scheduled
run as read-only, and writes the brief to `reports/cos-<date>.md`.

A ready prompt is in `scheduled/morning-brief.md`.

### Telegram alerts: owner steps

`telegram.mjs` sends alerts to your phone through a Telegram bot that
messages only you. The go-live check (`node cos.mjs ready <project>`) asks
for a test alert you received. You do these steps; the token never goes in
chat or on a command line.

> Use these steps on macOS or Linux. On Windows the current code refuses the
> secret file, because Windows does not report file mode 600.

1. In the Telegram app, open the chat with BotFather (the official bot),
   send `/newbot`, and follow the prompts. Copy the token it shows you.
2. Make the secret file, empty and private:

   ```
   mkdir -p ~/.config/claude-harness
   touch ~/.config/claude-harness/telegram.env
   chmod 600 ~/.config/claude-harness/telegram.env
   open -e ~/.config/claude-harness/telegram.env
   ```

3. In the editor that opens, type `TELEGRAM_BOT_TOKEN=` and paste the token
   after it, on one line. Save and close.
4. In Telegram, open your new bot, press Start and send it any word.
5. Run `node telegram.mjs find-chat`. It saves your chat id into the file
   and prints the first name and username of the chat it found (never the
   id or the token). Check that is you; if it is not, remove the
   `TELEGRAM_CHAT_ID` line and revoke the token with BotFather.
6. Run `node telegram.mjs send "test"`. The message should reach your phone.
   `node telegram.mjs check` prints yes or no for each piece, never a value.
7. Tell the Chief of Staff the test arrived. It records the date as
   `ops.alerts.testAlertReceivedOn` for each project whose errors go to this
   bot.

### Cost

Each worker is a full Claude session, and several running at once use a lot
of your plan's usage. Start with one or two projects and one task at a time
until you know what it costs you. `node cos.mjs usage` shows where the usage
goes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-how-dark.svg">
  <img alt="Part 2. How it works: hub, workers, gate, walls, merge" src="docs/assets/card-how-light.svg" width="100%">
</picture>

## How it works

- You talk to one hub chat. It starts a worker session for each task.
- Each worker gets its own git worktree.
- A worker types `/until-ready`. A Stop hook then sends it back to work until the checks pass.
- The worker asks you, then opens a pull request. `pr-check` grades it.
- A wall hook reads every shell command. It blocks a merge that `pr-check` does not pass.
- A wiki keeps facts between chats.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/flow-dark.svg">
  <img alt="Flow from you to the hub chat, worker sessions, gate, pull request, merge wall and merge" src="docs/assets/flow-light.svg" width="420">
</picture>
</p>

### The four hooks

`install.sh` adds them to `~/.claude/settings.json`.

| Hook and what it runs | Job |
| --- | --- |
| UserPromptSubmit<br>`cos.mjs hook` | Wrong-folder note, chat-size warning |
| SessionStart<br>`cos.mjs coord --hook` | Lists claimed and running work |
| Stop<br>`gate/qa-gate.mjs` | Runs the checks when the gate is on |
| PreToolUse<br>`walls.mjs` | Reads Bash and PowerShell commands |

### Where each part lives

| Part | File |
| --- | --- |
| Hub | `cos.mjs`, `skills/cos/` |
| Walls | `walls.mjs` |
| Gate | `gate/qa-gate.mjs`, `skills/until-ready/` |
| PR checks | `cos-tools.mjs`, `pr-policy.mjs` |
| PR steward | `pr-sweep.mjs`, `scheduled/pr-steward.md` |
| Wiki | `wiki.mjs`, `skills/wiki/` |
| Scheduled jobs | `scheduled/*.md` |
| Test queue | `gate/queue.mjs` |
| Extras folders | `extras.mjs` |
| Global rules | `global/CLAUDE.md` |
| What enforces each rule | [`RULES.md`](RULES.md) |

<details>
<summary>Quick answers</summary>

**Which chat is the hub?** The session that you start in the harness folder.

**Where is the wiki?** In `wiki/` in the main harness checkout. Git ignores it.

**Is the PR steward a skill?** No. It is a scheduled-task prompt and a planner script.

**Do the scheduled jobs run by themselves?** Install does not create them. You create each task.

**Who merges?** You say yes first. The PR steward never merges.

</details>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-parts-dark.svg">
  <img alt="Part 3. The parts: what each one does, and its code" src="docs/assets/card-parts-light.svg" width="100%">
</picture>

## The parts

### Hub

The hub chat reads `projects.json`, starts worker sessions and tracks them.
The `cos` skill keeps one hub chat that never ends.

```js
// The hub is the session started in the harness folder itself, not a worktree under it.
const isHubCwd = (cwd) => {
```

- Its hook adds a note when you name a project that lives in another folder.
- It warns when a chat grows large. The hub gets the warning sooner than a worker.
- A claim marks a work item as taken for 12 hours, so two chats do not start it.

<details>
<summary>Useful <code>cos.mjs</code> commands</summary>

| Command | Does |
| --- | --- |
| `status` | Overview of every project |
| `add`, `new`, `retire` | Manage the project list |
| `worktrees` | Lists worktrees and their state |
| `cleanup` | Reports disk use and old files |
| `pr-check` | Grades a pull request |
| `ready` | Go-live checks |
| `secrets` | Names of the secrets each project needs |
| `usage`, `ctx`, `startup` | Where tokens go |
| `paused` | Chats stopped at a usage limit |
| `update` | Gets new commits from `upstream` |

Run each as `node cos.mjs <command>`.

</details>

### Walls

`walls.mjs` is a PreToolUse hook on Bash and PowerShell. It rewrites a
PowerShell command as shell text, so both shells meet the same checks.

```js
//   1. `git push` goes only to `origin` (a named remote, a URL, or the branch's default push remote).
//   2. `gh pr ...` and `gh repo ...` name the repo (-R/--repo) and it is the owner/repo of the folder's origin.
//   3. `cos.mjs pr-automerge` and `HARNESS_AUTOMERGE=1 gh pr merge` are refused: the PR steward never merges.
```

It is a guard rail, not a hard lock. [`RULES.md`](RULES.md) lists what it does
not see.

<details>
<summary>The main rules, and the flags that open them</summary>

A flag goes on one command only, after your yes in chat. The walls cannot check
your yes. That part is a rule for Claude.

| Command | Result |
| --- | --- |
| `git push` to another remote | Refused |
| `gh pr` or `gh repo` without your `-R` repo | Refused |
| `gh pr merge` | Only when `pr-check` passes |
| `vercel` project create | Refused |
| `vercel` production deploy | Needs `HARNESS_OWNER_GO_LIVE=1` |
| Paid resource | Needs `HARNESS_OWNER_SPEND=1` |
| Push to a public branch | Needs `HARNESS_OWNER_PUSH=1` |
| `vercel curl` | Refused |
| `git reset --hard`, `clean`, `restore`, `stash drop`, `checkout` of files | Refused |
| Print a secret `.env` file | Refused |
| Merge, ready, close, comment, review or reviewer change in a limited project | Needs `HARNESS_OWNER_PR=1` |

A limited project has a `steward` object in `projects.json`. There, `"post": true`
lets comments and reviews through. One fixed reply format on a review thread
needs no flag.

</details>

### Gate and /until-ready

`/until-ready` turns the gate on for one session. Each time Claude tries to
stop, the hook runs the checks. On a failure it sends Claude back with the
output.

```js
// Stop hook: while a session has the gate on (/until-ready), Claude can't end
// its turn until the project's checks pass. On failure it sends Claude back to
```

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/gate-steps-dark.svg">
  <img alt="Gate steps in order, from the stop attempt to the pull request" src="docs/assets/gate-steps-light.svg" width="420">
</picture>
</p>

- Steps run in order. The first failure stops the run.
- An optional `serve` and `qa` pair checks a running web app.
- The last step, "pstack evidence", checks that `deslop` and `no-comments` ran on the final files.
- A test step that exits 0 but reports zero tests fails.
- The gate is not on a timer. It runs only when a gated session tries to stop.

#### Try limits

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/try-limits-dark.svg">
  <img alt="Try limits: five tries, or the same failure twice in a row" src="docs/assets/try-limits-light.svg" width="420">
</picture>
</p>

After a pass, or after the gate gives up, the next stop ends the loop.

<details>
<summary>A gate file, and what failures look like</summary>

Example from the `until-ready` skill, for a Next.js app:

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

These messages come from a test of one gate on 2026-12-29.
Each fault was put in on purpose.
Paths, file names, test names and counts are replaced.

**Every failed try starts with this.** Any step.

```text
Gate, try 1 of 5: "<check>" failed in <worktree>. Gate on for <n> min. Stops at 5 tries or the same failure twice. Goal: <goal>
Project rules:
- Don't edit tests to get through the gate.
- Don't commit gate files or .claude/loop/ to this repo.
Fix the cause, never the check, then end your turn again and the gate reruns.
Before you end your turn, append one line to <main>\.claude\loop\<session>.deadends.md saying what you tried and what came of it, so later tries don't repeat it.
```

**Lint.** A let variable that never changes.

```text
<worktree>\frontend\src\lib\example.ts
  3:5  error  'total' is never reassigned. Use 'const' instead  prefer-const
...
✖ <n> problems (1 error, <n> warnings)
[ELIFECYCLE] Command failed with exit code 1.
```

**Build.** A string put into a number.

```text
src/lib/example.ts(3,14): error TS2322: Type 'string' is not assignable to type 'number'.
[ELIFECYCLE] Command failed with exit code 1.
$ next build
Failed to type check.
```

**Leak scan.** A fake secret key in the code.

```text
<worktree>\frontend\.next\static: <n> files
  ! stripe test secret key in chunks\<chunk>.js: sk_test_...(28 chars)

leak-scan: <n> finding(s)
```

**Backend tests.** A value removed from the code.

```text
<n> new failing ids in <n> shards. Those shards run again.
FAILED tests/test_example.py::test_unit_name[pct]
FAILED tests/test_example.py::test_format[12.5-pct]
Failures: base <n>, head <n>, new <n>, fixed 0.
```

**Security audit.** A new route with no sign-in that returns user data.

```text
critical confirmed backend/app/main.py:<line> Unauthenticated endpoint returns every user's email and password hash
  fix: Delete the <name> route and handler. Adding authentication is not enough, because password hashes should never be returned by an API. ...
FAIL: 1 confirmed high+ finding
```

**pstack evidence.** No deslop or no-comments run.

```text
pstack evidence missing:
- pstack:deslop was never run in this session. Run the pstack:deslop skill on the diff, fix what it finds, then record it: node ~/Projects/claude-harness/gate/until-ready.mjs ran deslop "<what it found or changed>"
- pstack:no-comments was never run in this session. ...
```

**Try limits.** The same failure twice, or a fifth failed try.

```text
Gate: "backend tests" failed the same way twice in a row (<signature>), so more tries won't help. Stop and report to the hub (with no hub, to the owner): the goal, what is blocking you, what you tried, and this output. Commit and push the branch so the work isn't lost. Ask the owner before any draft PR.

Gate: "backend tests" still fails after 5 tries. Stop and report to the hub (with no hub, to the owner): ...
```

Turn the gate on, record a skill, or turn it off with
`node gate/until-ready.mjs on "<goal>"`, `ran deslop "<note>"` and `off`.

</details>

### PR checks and reviews

`node cos.mjs pr-check <owner/repo#number>` prints one line per check.
`walls.mjs` allows a merge only when the result is PASS.

<details>
<summary>What <code>pr-check</code> looks at</summary>

| Check | Passes when |
| --- | --- |
| Checks | CI is complete and green |
| Reviewer | A body line names a review by a model or agent |
| Review model | A large or risky diff has an Opus review |
| Risk | The body says `Risk:` yes or no |
| Senior review | A risky diff has two Opus records |
| Asked vs delivered | The section is there |
| Scope check | The section passes |
| Security audit | The body has that line |
| pstack checklist | Five items are ticked |
| Owner questions | No open question on a public base |

It also checks the PR state, the required CI jobs and the review record of the
head commit. Phone screenshots and red-team paths only raise a flag.

</details>

**Asked vs delivered.** Each report and PR quotes your request. It then lists
what was delivered. Extra ideas stay as suggestions.

**Senior review.** A diff is risky by what it touches, not by its size.

| Row | Touches |
| --- | --- |
| 1 | Money |
| 2 | Access |
| 3 | Data that cannot be made again |
| 4 | Secrets and settings |
| 5 | Public on merge |
| 6 | The checks themselves |

A risky PR needs two fresh Opus reviews of the head commit. They are pstack
`thermos` and `interrogate`. See `skills/senior-review/SKILL.md`.

### Security checks

| Check | What it does |
| --- | --- |
| Security audit | Audits the diff with headless Claude Code |
| Leak scan | Looks for keys in build output and live sites |
| Key-scan git hooks | Stop a key at commit or push |
| Deny rules | Block destructive git and `.env` reads |

- The audit fails on a confirmed finding at high or above. It runs on Opus. It caches the result by diff.
- The security-audit skill is a copy of [Cloudflare's skill](https://github.com/cloudflare/security-audit-skill).

<details>
<summary>Switch on the key-scan hooks</summary>

The hooks are opt-in. `install.sh` does not switch them on. Choose one way.

- One repo: link `pre-commit`, `pre-merge-commit` and `pre-push` from `gate/hooks/` into the repo's `.git/hooks/`.
- Every repo: run the line below.

```
git config --global core.hooksPath ~/Projects/claude-harness/gate/hooks
```

The second way replaces each repo's own `.git/hooks`. Check for Git LFS and
other hooks first. A repo that sets its own `core.hooksPath` skips these
hooks. `--no-verify` skips them too.

</details>

### PR steward

The steward is a scheduled task. It reviews open PRs, fixes them and tells the
hub which are ready. It never merges.

```js
// The PR steward's planner: looks at every open PR across the projects in projects.json and says what the steward
// should do with each. It plans and prints; it never merges, pushes or comments. The scheduled task (scheduled/pr-steward.md)
```

- The planner gives each PR one action: review, fix, comments, ready, owner, flag, wait or skip.
- The prompt takes at most 6 PRs per run.
- After 3 failed fix tries it flags the PR.
- The proposed schedule is 9:00 and 15:00 on weekdays.
- `"steward": false` on a project turns it off.
- In a limited project it does not review. It fixes listed authors' PRs and replies briefly on review threads.

### Wiki

The wiki carries facts between chats. It follows the "LLM Wiki" pattern. The
parts are raw sources, pages, a schema (`WIKI.md`), an index, a log and a lint.

```js
    const wikiDir = resolve(flags.wiki ?? join(mainCheckout(SELF_DIR), 'wiki'));
```

A worktree therefore reads and writes the same wiki as the main checkout.

- `node wiki.mjs` with no command prints the usage.
- `ingest` blanks emails, phone numbers and secrets as it copies a source in. This is best effort.
- `lint` checks links, the index, page headers and stale pages.
- The wiki holds decisions and open work. Auto-memory holds how you work.

<details>
<summary>Keep the wiki healthy</summary>

- Back it up. Run `git init` inside `wiki/` and add its own private remote.
- Keep the always-loaded memory file small. Move project facts into the wiki.
- Turn off skills that you do not use. `/skill-doctor` helps you find them.
- Keep a "current" section at the top of long pages. Archive closed items.

Sources: [memory](https://code.claude.com/docs/en/memory),
[skills](https://code.claude.com/docs/en/skills),
[context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents),
[skill best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices).

</details>

### Scheduled jobs

Each file in `scheduled/` is a prompt for a desktop scheduled task. You create
the task. No session creates it on its own.

| Job | Proposed time | Cron |
| --- | --- | --- |
| Daily review | Daily 7:30 | `30 7 * * *` |
| Morning brief | Weekdays 8:00 | `0 8 * * 1-5` |
| PR steward | Weekdays 9:00, 15:00 | `0 9,15 * * 1-5` |
| Resume paused | Every 30 minutes | `*/30 * * * *` |
| Cleanup | 1st and 15th | `0 9 1,15 * *` |

- **Daily review** asks what the agents did wrong. It reads recent sessions, follows `REVIEW.md` and scans your sites for keys. It writes `reports/<date>.md` and `ledger.md`, and commits them. Use this job only in a private copy, because those files describe your projects.
- **Morning brief** asks what needs you today. It changes no project.
- `node cos.mjs status` warns when an installed prompt differs from its file.

### Limits and resume

`limits.mjs` reads transcripts and finds chats that stopped at a usage limit.

```js
// Finds Claude Code sessions that stopped at a usage limit, and when each limit resets.
```

- It takes the reset time from the record, or from the message text.
- With no reset time it assumes 5 hours.
- It finds desktop chats on macOS and on Windows.
- The resume job then wakes each due chat with one fixed message.

### Worktrees and cleanup

- `node cos.mjs worktrees` lists each worktree, its changes and its age.
- A stale worktree is merged, older than a day, and loses nothing on removal.
- `node cos.mjs cleanup` reports disk use and old files.
- `--apply` moves old files into an archive. It removes no worktree and stops no process.
- The report prints one remove command for you to approve.

### Test queue

```js
// Machine-wide queue for heavy runs (tests, gates), so many sessions don't all
// run them at once. A holder is a file in <stateDir>/slots; waiters are ticket
```

- The default is 1 slot. Set `HARNESS_QUEUE_SLOTS` to change it.
- The oldest waiting job goes first.
- A live job keeps its slot for as long as it runs.
- `node gate/queue.mjs status` shows who holds a slot.

### Go-live checks

`node cos.mjs ready <project>` prints four PASS or FAIL lines:

- A backup with a tested restore.
- Error alerts that you received.
- Uptime monitoring.
- A runbook.

You record these facts by hand in `projects.json`. PASS means recorded, not
proven.

### Helpers and tools

| Helper | Job |
| --- | --- |
| `reader` | Reads a lot, returns a short answer (Haiku) |
| `history-reader` | Searches chat history (Haiku) |
| `test-runner` | Runs tests through the queue (Haiku) |
| `digest.py` | Summarizes recent sessions for the review |
| `tools/docker-unstick.ps1` | Fixes a stuck Docker Desktop on Windows |

The Docker script shows its plan first. Add `-Apply` to run it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-work-gate-dark.svg">
  <img alt="Part 4. A gate outside the repo: checks before a pull request" src="docs/assets/card-work-gate-light.svg" width="100%">
</picture>

## A gate outside the repo

Some repos must not carry harness files. Their gate lives outside the repo, as
`gates/<project-id>.json`, in the harness or in an extras folder. The table is
an example for a project with a Python backend and a JavaScript frontend.

| Step | Passes when |
| --- | --- |
| Backend tests | No new failure against the base commit |
| Frontend lint | Install and lint exit 0 |
| Frontend build | The build exits 0 |
| Frontend leak scan | No key shapes in the shipped files |
| Security audit | No confirmed high or critical finding |
| pstack evidence | `deslop` and `no-comments` ran |

The gate gives 5 tries unless its file sets another number. A step can run a
script of your own. Such a script can compare test failures with the base commit,
so an old failure does not block your change.

### Extras folders

An extras folder holds your private skills and gates, so the harness repo holds
only generic files. Keep it in its own private repo. List it in `projects.json`:

```json
{ "extras": ["~/Projects/my-extras"], "projects": [] }
```

Add the `extras` key to your file, and keep your projects.

| File in the folder | What uses it |
| --- | --- |
| `skills/<name>/` | `install.sh` links it into `~/.claude/skills` |
| `gates/<project-id>.json` | The gate runs it for that project |
| `profiles/<project-id>.md` | The `cos` skill reads it for that project |

- Run `sh install.sh` again after you add a folder or a skill.
- A `.claude/gate.json` in the project wins over a gate held outside it.
- A gate in the harness wins over an extras gate for the same project.
- In a held gate, `{harness}` is the harness folder and `{here}` is the folder of the gate file.
- A listed folder that does not exist is skipped, with a warning.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-starter-dark.svg">
  <img alt="Part 5. Where it came from: the starter, and what changed" src="docs/assets/card-starter-light.svg" width="100%">
</picture>

## Starter and this harness

The starter is the base that the top of this page credits. The table compares
it at commit `3ad8379`.

| Part | Starter | This harness |
| --- | --- | --- |
| Hub, gate, audit, wiki | Yes | Yes |
| Commands walls read | Bash | Bash, PowerShell |
| Deny rules | No | Yes |
| Windows command runner | No | Yes |
| Required CI checks | No | Yes |
| Review records | No | Yes |
| Gates held outside the repo | No | Yes |
| Extras folders | No | Yes |
| Limited projects | No | Yes |
| Cleanup, Docker repair | No | Yes |
| Coord and claims | Yes | Yes |
| Key-scan hooks | Yes | Yes, opt-in |
| Senior review | Another model family | Two Opus reviews |
| Codex fallback | Yes | Removed |
| Roblox skill, two reviewers | Yes | Removed |

The starter assumes a Mac in places, such as the path to desktop chats.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-pstack-dark.svg">
  <img alt="Part 6. How workers work: pstack and poteto-mode" src="docs/assets/card-pstack-light.svg" width="100%">
</picture>

## pstack and poteto-mode

pstack is a plugin. poteto-mode is its main skill. The plugin is "pstack
(Claude Code port)", under the MIT license. Version 0.9.186 has 69 skills, 4
agents and a SessionStart hook.

**What poteto-mode asks of a worker**

- Restate the goal first.
- Name the data shape before code.
- Run `deslop` before a commit, and `no-comments` before a review.
- Unslop all prose.
- Prove that the change works.
- Just do reversible work. Always pause before an action that you cannot undo.
- Delegate to `pstack:poteto-agent`, with a model set per role.

**Playbooks.** There are 22, such as feature, bug-fix, shipping,
autonomous-run and pause-safely.

<details>
<summary>Model per role, from <code>global/pstack-models.md</code></summary>

| Role | Model |
| --- | --- |
| Feature, refactoring | Sonnet |
| Bug fix | Opus |
| Performance, hillclimb | Sonnet |
| Judgment and prose | Opus, high effort |
| Reviewers, workers, explorers | Sonnet |

A risky PR gets two Opus reviews, whatever this table says.

</details>

<details>
<summary>Where the harness uses pstack</summary>

| Place | Use |
| --- | --- |
| `global/CLAUDE.md` | Load poteto-mode for real work |
| `cos.mjs` | New projects get a pstack rule |
| `gate/qa-gate.mjs` | Needs `deslop` and `no-comments` |
| `cos-tools.mjs` | Needs the pstack checklist |
| `review-record.mjs` | Names the two senior reviews |
| `install.sh` | Links the model file |

</details>

No code checks that a worker followed every part of poteto-mode.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-away-dark.svg">
  <img alt="Part 7. Away from the desk: phone control and auto-resume" src="docs/assets/card-away-light.svg" width="100%">
</picture>

## Phone control and work that starts itself

These are Claude product features, not harness code. Check the linked pages,
because they change.

| Way | What it does |
| --- | --- |
| [Remote Control](https://code.claude.com/docs/en/remote-control) | Drive a session on your computer from your phone |
| Push notifications | Tell you when a task ends or needs you |
| [Mobile approvals](https://code.claude.com/docs/en/mobile) | Answer permission prompts on the phone |
| [Cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web) | Work on a GitHub clone with your computer off |
| [Claude Duet](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) | A cloud agent that can message sessions |

With Remote Control the session runs on your computer. The computer must be
awake and the app must run.

<details>
<summary>Set up Remote Control</summary>

1. On a team plan, an owner may need to turn Remote Control on first.
2. In the desktop app, open Settings, then Code.
3. Find "Use Remote Control from your phone and other devices".
4. Pick **Continue and start new sessions**.
5. Add your project folders and the harness to the Folders list.
6. In the hub chat, type `/remote-control`.
7. Install the Claude app on the phone. Sign in with the same account.
8. Open Code, then Devices, then your computer.
9. In `/config`, turn on "Push when actions required" and "Push when Claude decides".
10. Turn on Require trusted devices.

A local chat shows on the phone only while Remote Control is connected for it.
The [desktop app guide](https://code.claude.com/docs/en/desktop) has more.

</details>

<details>
<summary>Try Duet with the hub</summary>

1. Turn on Remote Control for the hub chat.
2. From Duet, ask it to send the hub a harmless question, such as "what PRs are open?".
3. Check that the hub answers and that Duet shows the reply.

This path is not confirmed. If it fails, message the hub from the Claude app.

</details>

A merge that you make in the GitHub phone app skips `walls.mjs` and
`pr-check`.

### Start work when a usage limit resets

**Built in: auto-continue.** Claude Code 2.1.234 and later can wait in an open
session and continue after the reset. See the
[rules](https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset).

<details>
<summary>When auto-continue does not act</summary>

- It is not automatic in Remote Control or teammate sessions.
- It is not offered for background sessions or `-p` runs.
- It is not automatic when the reset is more than 24 hours away.
- It stops after three continuations.
- A permission prompt still stops the task.
- After a sleep of more than 30 minutes, it waits for Enter.
- If you exit, the wait ends.

</details>

**In the harness: resume paused.** Every 30 minutes the job does this:

1. Lists chats whose limit reset, with `cos.mjs paused --json --due`.
2. Matches each one to a desktop chat. It skips an unclear match.
3. Sends one fixed message that tells the chat to continue.
4. Marks the chat, so it is not woken twice.
5. Archives its own old runs.

The tests use made-up pauses. Test a wake on a scratch chat before you rely
on it.

**New work at reset** is not built. The job only wakes chats that stopped.

### What you need to run it all day

| Need | Do this |
| --- | --- |
| Power | Keep the computer plugged in |
| Lid | A closed laptop lid can still sleep it |
| Awake | Turn on Keep computer awake |
| App open | Keep the desktop app running |
| Restarts | Add the app to startup apps |
| Network | Use a stable connection |
| Docker | Keep it running if a gate needs it |

[Desktop scheduled tasks](https://code.claude.com/docs/en/desktop-scheduled-tasks)
run only while the app runs and the computer is awake. A missed run gets one
catch-up run.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-guards-dark.svg">
  <img alt="Part 8. Keep these on: risks and guard rails" src="docs/assets/card-guards-light.svg" width="100%">
</picture>

## Risks and guard rails

| Risk | Guard rail |
| --- | --- |
| A tap on your phone approves a command | Keep walls and deny rules on. Never use Bypass mode |
| A tool sends a message without you | Never "Always allow" a send tool |
| A scheduled task sends | Keep send tools out of tasks |
| Someone else drives your session | Require trusted devices |
| Transcripts leave the computer | Keep secrets out of chats |
| Usage runs out overnight | Start one job at a time |
| A merge skips the checks | Merge through the hub |
| An open, unlocked laptop | Lock the screen |

While Remote Control is on, Anthropic servers store the transcript. See
[Remote Control](https://code.claude.com/docs/en/remote-control).

**Keep these on**

- `walls.mjs` and the deny rules.
- The `pr-check` merge wall.
- Your yes for anything public.
- No PR reviewer without your yes.

[`RULES.md`](RULES.md) shows each rule, what enforces it, and where nothing
does.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/card-plan-dark.svg">
  <img alt="Part 9. Not built yet: the plan, in order" src="docs/assets/card-plan-light.svg" width="100%">
</picture>

## What is left

1. **Cheaper gate tries.** The gate can now keep slow steps for one full run before a PR goes ready. Mark each slow step `"full": true` in the project's gate file. No gate in this repo does that yet.
2. **Telegram on Windows.** Replace the file mode check with one that works there.
3. **Prove auto-resume.** Test a real wake, and a wake after an app restart.
4. **New work at reset.** Add a queue of tasks that you approved, and a job that starts the next one.
5. **Wider spend walls.** The paid-resource rule covers `vercel` and `gh api` only.
6. **Rules with no enforcer.** `RULES.md` marks them "nothing".
7. **Red team.** `pr-check` flags risky paths. This harness ships no red-team skill.
