# Aker AI Platform verification map

This folder is the recipe for each user-facing feature that agents check.
Read this index, then the file for your feature.

## Baseline preconditions

- `aker-stack doctor` shows a local backend with password login on and a
  frontend with `/api/health ok` (see `../SKILL.md`, Doctor).
- `aker-stack ensure-login <backend>` printed `created`, `repaired` or
  `unchanged` for the backend behind your frontend.
- The browser pane is signed in as the agent on
  `http://verify.localhost:<frontend port>`.

## Driving conventions

- Find controls with `find` or `read_page` by ARIA role and name. Many names
  hold data (a property, a month). Match on the fixed part, such as
  "Step 1:" or "Preview rows for".
- Use another `*.localhost` name, such as `signedout.localhost`, for a
  signed-out check. It has its own cookies.
- Never click a control that sends email or a message.

## Proof

- Record the URL, the action, and the ARIA text of the result.
- For a write, record a second, read-only view after a reload.
- Write proof to the evidence folder that `../SKILL.md` names.
- Report a path you could not reach, with the step and the missing
  precondition. Do not report it as verified through another path.

## Features

- [Sign in](sign-in.md): signed-out redirect, password sign-in, wrong
  password.
- [FS Generator](fs-generator.md): pick the packet, preview section rows,
  preview the packet.
- [NOI variance](noi-variance.md): monthly close steps, property and month
  pickers, sharing.
