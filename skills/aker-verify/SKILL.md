---
name: aker-verify
description: Start, sign in to and drive the Aker AI Platform web app on this machine (local Next.js frontend plus FastAPI backend container), then prove a change with evidence. Use for any Aker UI check, "verify on localhost", "test it in the browser", or a localhost handoff to Ayaan. Aker only.
---

# Verify the Aker AI Platform locally

The repo is `C:\Users\ayaan\Desktop\code\Aker-AI-Platform`. Sessions work in
worktrees under `.claude\worktrees\<name>`. This skill lives in the harness,
not in the Aker repo. Never copy it or its logins into the Aker repo.

Helper: `node "$HOME/.claude/skills/aker-verify/aker-stack.mjs" <command>`
(works in PowerShell and Git Bash). Below, `aker-stack` means that command.

## Rules

- Never stop, restart or rebuild a container or dev server that you did not
  start. Ayaan uses them.
- Never change accounts or data on a shared database. A database is local
  only when the backend's `MYSQL_SERVER` is the name of a running container,
  such as `fsgen-real-db`. Treat every other database as shared.
- Never click a control that sends email or a message, such as NOI
  "Create link and send". That is public.
- Never sign in with Microsoft or as an owner account. Use the agent login.
- Never put a password in chat, a PR, a commit, the wiki or evidence.
- The local schemas hold a production copy. Keep its numbers and names in
  local evidence only.

## Doctor (run first)

```
node "$HOME/.claude/skills/aker-verify/aker-stack.mjs" doctor
```

It is read-only. It prints:

- `LOGINS.md`: the agent login was found.
- Backends: each container that runs `uvicorn app.main:app`, its host port,
  its database (`local <host>/<schema>`, or `SHARED DB <host>` when the
  host is not a running container), whether
  password login is on and its end date, `/api/health`, and the worktree
  mounted at `/app`.
- Frontends: each `next dev` on ports 3000-3999, its worktree, and its
  `/api/health` (this goes through the frontend to its backend).
- The compose dev stack and its state.

A stack is worth driving when its backend is `local`, password login is on,
both health checks say `ok`, and the frontend runs from the worktree that has
the code you test. Exit code 1 means LOGINS.md or Docker has a problem.

## Launch

### A. Reuse a running stack (proven)

Pick a frontend from the doctor list. Its worktree must have your code. If no
running frontend has your code, use B. Use C only when your change is in the
backend.

### B. Start your own frontend (not proven yet)

Pick a free port in 3100-3199 that the doctor does not list. In PowerShell,
from your worktree's `frontend` folder:

```
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
corepack pnpm install --prefer-offline
$env:BACKEND_INTERNAL_URL = 'http://127.0.0.1:8141'
$env:NEXT_DIST_DIR = '.next-<slug>'
corepack pnpm exec next dev -p <port>
```

- Run the `install` line only if `node_modules` is missing.
- Run `next dev` in the background (a terminal tab or a background shell).
- `BACKEND_INTERNAL_URL` is the backend that `/api/*` goes to. Use the port
  of a local backend from the doctor.
- `NEXT_DIST_DIR` keeps your build away from other servers on the same
  worktree. Git does not ignore `.next-<slug>`, so add
  `frontend/.next-<slug>/` to `$(git rev-parse --git-common-dir)/info/exclude`.
- Ready: `http://127.0.0.1:<port>/api/health` returns `"status":"healthy"`
  and `/login/password` returns 200. The first compile can take minutes.

### C. Start your own backend container (not proven yet)

Copy the settings of a running local backend, then mount your worktree:

```
docker inspect noi-val-backend --format '{{range .Config.Env}}{{println .}}{{end}}' > <scratchpad>/<slug>.env
docker run -d --name <slug>-backend --network fsgen-net --env-file <scratchpad>/<slug>.env -v <worktree>\backend:/app -p 127.0.0.1:<port>:8000 guides-backend-dev:local sh -c "uvicorn app.main:app --host 0.0.0.0 --port 8000"
```

- Delete the env file at once. It holds secrets.
- The new container uses the same schema (`aker_val`) as `noi-val-backend`.
  Do not change data that another session uses.
- The backend refuses to start when the schema has a migration that your
  checkout does not have. Ask the owner before you migrate a shared schema.
- Ready: `http://127.0.0.1:<port>/api/health` returns `"status":"healthy"`.
  Then run `ensure-login` on it (below).

### The compose dev stack

It uses the shared remote dev database, so the agent login cannot exist there.
Do not use it to verify. If the owner asks for it, always pass
`-f docker-compose-dev.yml -f output/local-stack/noi-local.compose.yml`.
Never run a bare `docker compose up -d`: it starts the wrong stack.

## Sign in

1. Make or repair the agent login on the backend behind your frontend:
   `aker-stack ensure-login <backend container>`. It prints `created`,
   `repaired` or `unchanged`. It refuses a shared database, a container that
   is not a backend, and a backend with password login off. It changes only
   an `@example.com` account named "Verify Agent", which it made.
2. Read the email and password under "Agent login" in
   `C:\Users\ayaan\Desktop\aker-work\local-stack\LOGINS.md`.
3. In the browser pane, open
   `http://verify.localhost:<frontend port>/login/password?next=<route>`,
   for example `?next=%2Fdashboard%2Ffs-generator`.
4. Fill textbox "you@akercompanies.com or jsmith" and textbox "Enter your
   password". Click button "Verify and sign in".
5. Signed in: you land on `<route>`, and button "Sign out" and button
   "Edit profile for Verify Agent" show.

Use the host `verify.localhost`, never `127.0.0.1` or plain `localhost`:

- On `127.0.0.1`, `next dev` scripts do not load. The form then submits as a
  plain GET and puts the password in the URL.
- Plain `localhost` shares cookies across ports with the owner's sign-in in
  the same browser profile. A new sign-in there also ends the current one.
- Every `*.localhost` name has its own cookies. Use another name, such as
  `signedout.localhost`, to test as a signed-out user.

If the right password gives "Incorrect email/username or password.", the
frontend uses a different backend. Run `ensure-login` on that backend.
"Password fallback is unavailable." means the backend's
`LOCAL_PASSWORD_LOGIN_ALLOWED_IPS` does not include your address. A code
prompt means `LOCAL_PASSWORD_LOGIN_TOTP_REQUIRED` is on. Ask the owner for
either one.

## Drive

Use the browser pane tools. Find controls by ARIA role and name with `find`
or `read_page`, not by coordinates. Routes:

| Feature | Route | Map |
| --- | --- | --- |
| Sign in | `/login`, `/login/password` | [sign-in.md](features/sign-in.md) |
| FS Generator | `/dashboard/fs-generator` | [fs-generator.md](features/fs-generator.md) |
| NOI variance | `/dashboard/noi-variance-analysis` | [noi-variance.md](features/noi-variance.md) |

The map in `features/` is the recipe for each feature. Read
[features/README.md](features/README.md) first.

## Try to break it

Do all three on every run:

1. Open your route on `http://signedout.localhost:<port>`. Expect a redirect
   to `/login?next=<route>`.
2. Sign in with a wrong password. Expect the alert "Incorrect email/username
   or password." and no form values in the URL.
3. On the feature you changed, give one hostile input: an empty field, a very
   long value, `"'<script>`, a negative number, a double click on submit, or
   Back in the middle of a flow. Pick the one most likely to break your
   change. Record what happened.

## Evidence

Put proof in
`C:\Users\ayaan\Desktop\aker-work\local-stack\evidence\<YYYY-MM-DD>-<slug>\`
(outside every git repo):

- `doctor.txt`: the doctor output.
- `notes.md`: for each step, the URL, the action, and the ARIA names and text
  of the result (`find` or `read_page` output). Do the same for each "Try to
  break it" step.
- For a change that writes data, a second, read-only view of it: reload the
  page or open it on another route, and record what it shows.
- Console errors (`read_console_messages` with `onlyErrors`) for each page.

Show the real user path, not test endpoints or direct API calls. Record the
action and the result, not only the last screen. Browser pane screenshots
reach you only, not the disk, so the ARIA text is the file proof.

## Cleanup

- Stop only what you started, by its id:
  - your frontend: `Get-NetTCPConnection -LocalPort <port> -State Listen`
    gives `OwningProcess`, then `Stop-Process -Id <that id>`.
  - your backend: `docker rm -f <slug>-backend`.
- Delete your `frontend\.next-<slug>` folder and your env file.
- Close the browser pane tabs you opened.
- Keep the agent login and the evidence folder.

## Gotchas

- `pnpm` is not on the Bash PATH. Use PowerShell and `corepack pnpm`.
- Type-check with `.\node_modules\.bin\tsc.cmd`, not `npx tsc`.
- Frontend source files use CRLF line ends. Keep them.
- Git ignores new files in `frontend/tests/`. Add them with `git add -f`,
  then check `git show --stat HEAD`.
- CI "Test Services" is off. Run pytest and vitest locally and say so in
  the PR. Run backend tests inside your backend container. After you
  create it, run `pip install pytest==9.0.3` there first.
- Password login closes at the backend's `LOCAL_PASSWORD_LOGIN_EXPIRES_AT`
  (the doctor shows it). After that date, ask the owner.
- Do not click "Continue with Microsoft". It starts the owner's Microsoft
  sign-in.
