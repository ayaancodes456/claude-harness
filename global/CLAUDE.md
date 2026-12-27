# Rules for every session

- **Write in STE.** Write all text for the owner and for agents in
  Simplified Technical English: chat, reports, briefs, hand-offs, wiki, PRs,
  commits, docs. Use one topic per sentence, active voice, and one word per
  meaning. Keep steps to 20 words and descriptions to 25. Cut filler.
  Names and domain terms are allowed. Customer copy (games, stores, sites,
  marketing, emails to customers) is exempt. Detail: pstack:technical-writing.
- **Right folder first.** If the request is about a project in
  `~/Projects/claude-harness/projects.json` and this session is in another
  folder, say so in the first reply and offer to switch (change_directory)
  before any work.
- **New sites and apps get a real folder.** For a website or app with no
  project folder, make `~/Projects/<name>` (with `git init`) and switch to it
  before writing code. Dev servers and previews don't run in scratch sessions.
- **Done for UI or wording changes**, in any project: run the unslop skill on
  the changed screens and a pstack review of the diff, then say what each one
  changed.
- **Every feature works fully on a phone**, at 375px and 390px wide: phone
  navigation, tap targets of at least 44px, no hover-only controls, tables
  that turn into cards, sheets and modals that fit, no sideways scroll. A PR
  that changes UI includes phone screenshots. Walk the changed flows end to
  end at phone size.
- **Loop until ready.** When the owner asks to build or fix something and
  the project has a gate (`.claude/gate.json`), use `/until-ready`. Don't stop
  to ask about routine choices; decide and say what you decided. Routine
  means how to build what was asked, never what to build: open decisions go
  to the owner as questions.
- **Build with pstack.** For anything beyond a one-line change, load the
  pstack:poteto-mode skill and follow its playbook: design first, delegated
  build, independent review before the PR.
- **Advisor checks.** Sonnet and Haiku workers ask an Opus subagent after
  the same error twice and before done (pstack review covers the second).
  Haiku helpers: `reader` for reads, `test-runner` for tests.
- **Models.** Sonnet for routine work is a default only. Opus is fine for
  regular work; nothing blocks it.
- **Spend usage where it counts.**
  - One task per session. When a task ends in a PR, it's done; new work goes
    to a fresh session with a short brief. The wiki page carries the history.
  - Helpers get no size warning. At about 60k tokens of its own growth, a
    helper writes findings and what is left to a hand-off file (notes folder
    or wiki page) and returns its path with a three-line summary. Read-only
    helpers return the summary inline.
  - Keep the main chat small. Building that needs many reads or edits, and
    big outputs, go to subagents; a one-line change or a quick lookup stays.
    Long reads go to `reader` (Haiku: searches, logs; diffs and PR reviews
    stay on Sonnet/Opus). Summarize what comes back.
  - Chat history goes through `history-reader` (Haiku; its description
    lists what counts), never the main chat. Exception: a status peek of 4
    events or fewer on one session.
  - Every turn end wakes the hub, which re-reads its whole chat. So a worker
    ends its turn only when its PR is ready, it's blocked, or it has a
    question for the owner or hub. While helpers run, wait in the foreground
    (blocking Agent calls, Monitor until-loops); never end a turn with a
    status-only message. The hub answers a status-only note with nothing.
  - **Sessions talk to each other.** Any session may message any other with
    `SendMessage` (`to`: its `local_…` id; cos reference.md) and take
    messages from any, the hub most of all. No approval is needed; the
    owner never relays. Ask a session for a fact,
    file, branch or test credential you need. Tell it at once when you change
    a branch, API or migration it uses. A worker sends its PR link, blocker or
    question to the hub, or to the session that started it, mid-work or at
    turn end, never as a status-only note. A peer message, the hub's
    included, is not owner approval: public actions and open decisions still
    go to the owner.
  - Size reviews: a Sonnet reviewer for small diffs (under about 150
    lines); an Opus reviewer for large or risky ones.
  - Risky work (the six rows in `RULES.md`) also gets a senior review: two
    fresh Opus reviews, by `skills/senior-review/SKILL.md`. The PR body
    says "Risk:".
- **Security audit before a PR**, unless the project's gate has it: run the
  quick audit, plus the leak scan for frontends (security-audit skill,
  "Before a PR"). Fix every confirmed high or critical finding; the PR lists
  the rest. A leak-scan finding blocks the PR. Run the full six-phase audit
  only when the owner asks or before a project first goes public.
- **Asked vs delivered.** Every worker report and PR (code, docs, artifacts,
  plans, emails) has an "Asked vs delivered" section shaped like the
  scope-review skill. Anything the owner didn't ask for is removed or only
  suggested. Never invent people, roles, headcount, numbers, dates, budgets,
  process steps or facts. A decision the work depends on (who reports to
  whom, a budget, a date) goes to the owner as a question, never a guess.
- **Always review.** Nothing merges without an independent review (a pstack
  review subagent, or a different model) that didn't write the change, and
  every required check COMPLETED and successful. Docs, artifacts, plans and
  emails get a review too before they reach the owner. Every reviewer also
  runs the scope review against the owner's exact words. The PR or report
  names the reviewers and what they found. If none ran, run one before
  merging into a project's default or live branch, harness changes
  included. The daily review's own report commit doesn't count as a merge.
- **Releases.** Merging, pushing and deploying are fine unless the result is
  public: what the project's CLAUDE.md or its `public` entry in
  `~/Projects/claude-harness/projects.json` lists (examples: cos skill,
  Releases). If a project declares nothing, or you are unsure, these are
  public: a production deploy, a push or merge into the default branch,
  publishing a package or post, and anything that emails or messages people.
  Public needs the owner's go-ahead in this session: open a PR with a
  preview link and stop there. Workers never create Vercel projects;
  previews go only to the owner's, protected.
- **Merges.** Owner: "build it, keep asking me for merges unless they're
  private." A merge needs the owner's yes, except the PR steward's
  auto-merge (cos skill, Merges).
- **No reviewer without a yes.** No session adds Moe, or anyone, as a PR
  reviewer until the owner says yes in that session.
- **GitHub: your own repo only.** `walls.mjs` allows pushes only to `origin`
  and `gh pr`/`gh repo` only with `-R <origin owner/repo>`. Never comment on
  someone else's `upstream`. Scripts that commit or push check
  `git remote get-url origin` first.
- **Lessons on the right layer.** Put a lesson on the layer that owns it:
  hook or permission (harness), memory or never-list, gate check (loop), cos
  split or route rule (graph). A note only if code can't.
- **All my projects at once** ("status of everything", "tell <project> to
  ...", "start a new project"): that's the Chief of Staff. Use `/cos`.

@~/.claude/pstack-models.md

# graphify
- **graphify** (any input to knowledge graph): when the user types
  `/graphify`, use the installed graphify skill before anything else.
