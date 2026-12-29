---
name: wiki
description: The owner's project wiki: look up past decisions, people and terms, file reports or notes, update project pages after work lands.
---

# Project wiki

Below, `H` means the harness folder, the one `install.sh` linked this skill
from: `~/.claude/skills/wiki` is a link to `H/skills/wiki`, so
`readlink ~/.claude/skills/wiki` shows it. The wiki is `H/wiki/`. Its
schema, `H/wiki/WIKI.md`, has the full rules. Read it before you write a
page.

`wiki.mjs` reads and writes the `wiki/` of the main checkout, also when you run
it from a harness worktree.

## What goes where

- The wiki holds decisions and open work.
- Auto-memory holds notes about how the owner works.
- A project's `home` folder (`projects.json`) holds raw inputs: meetings,
  briefs, drafts. File one into the wiki only for a fact that must last.

## Ask it first

For any question about past decisions, people, vendors, terms or a
project's state, read the wiki before you guess or search chats:

1. Read `H/wiki/index.md`, then the pages it points to.
2. If you don't know where to look: `node H/wiki.mjs search <words>`.
3. Answer with the page and its source. If the wiki doesn't know, say so,
   then look in the project. If you find the answer, add it to the wiki.

A project's page: `node H/wiki.mjs page <project-id>`. A project with no
page yet: `node H/wiki.mjs new-page <project-id>` writes one from the
template (`cos.mjs new` does this for new projects).

## File a report (ingest)

A report, a research note, a chat extract, or something the owner told you:

1. Save it as a file if it isn't one, then
   `node H/wiki.mjs ingest <file> --title "<title>" --origin "<where from>"`.
   Its pass to blank emails, phone numbers and secrets misses formats it
   doesn't know, so never paste secrets into a source: take them out before
   you ingest. Never edit a raw file afterwards.
2. Read it and update every page it touches. Cite it on each page and bump
   `updated`. Add new pages to `index.md`.

## Record a merged PR

`node H/wiki.mjs record <project-id> --pr <owner/repo#n>` files a merged
PR as a dated bullet in its page's `## Changes`. The daily review runs it after
merges, so don't write these
bullets by hand.

## Update a page

When work is checked and real, update the project page's Decisions, What's
built and Open items, bump `updated`, and append to `H/wiki/log.md`:
`## [YYYY-MM-DD] update | <project>: <what changed>`. Git ignores `H/wiki/`.
Commit it only if the owner tracks it.

## Check it (lint)

`node H/wiki.mjs lint`. Errors (broken links, a project with no page) exit
1; fix them now. Warnings list stale pages, orphans, pages missing from the
index and missing frontmatter. Fix what you can and log the pass as `lint`.

## Rules

- Facts only, each with its source. Mark guesses as guesses.
- Never write secrets, keys, passwords, emails or phone numbers into the
  wiki.
- The wiki holds notes about real people. It stays private and never goes
  into a public repo.
