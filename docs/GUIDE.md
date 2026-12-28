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

