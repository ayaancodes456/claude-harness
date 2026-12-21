# NOI variance

NOI variance runs the monthly close review for each property. The user picks
a property and month, then works through six close steps. The page also
holds the mappings and a list of items that need the user.

## Sub-features

- N1: tabs "Monthly close", "Needs you" and "Mappings".
- N2: comboboxes "Property" and "Month" pick the close.
- N3: six step buttons, "Step 1:" to "Step 6:", each with its state.
- N4: "Share with someone new" makes a link and sends it by email.

## How to get to it (user POV)

- Open `/dashboard/noi-variance-analysis` directly. On 2026-12-21 the sidebar
  had no link to it.

## Driving it with the browser pane

Preconditions: signed in as the agent. The schema has NOI close data
(`aker_val` has November 2026).

- N1: open `http://verify.localhost:<port>/dashboard/noi-variance-analysis`.
  Expect text "NOI variance" and tabs "Monthly close", "Needs you" and
  "Mappings".
- N2: expect comboboxes "Property" and "Month", and buttons "Edit this month"
  and "Prelim v1" (the version name comes from the data).
- N3: `find` "Step 1:" to "Step 6:". Each button name ends with its state,
  for example "(do this now)" or "(not yet)".
- N4: expect button "Share with someone new", an email textbox, and button
  "Create link and send". Do not click "Create link and send".

## Gotchas

- "Create link and send" emails real people. That is public. Never click it.
- Step names hold data, such as the manager's name. Match on "Step <n>:".
- The tab "Needs you" shows a count in its text, for example "Needs you 10".
