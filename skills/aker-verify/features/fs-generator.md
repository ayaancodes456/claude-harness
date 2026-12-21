# FS Generator

The Financial Statement Generator builds a financial statement packet for a
property and period. The user picks the packet, previews the rows of each
section, and then previews the packet.

## Sub-features

- F1: the page loads with a property, the data date, and the section count.
- F2: "Preview rows for <section>" opens a dialog with that section's rows.
- F3: "Preview packet" shows the whole packet (not driven yet).
- F4: property, entity level, period (month or quarter to date) and output
  (PDF, Excel) pickers (not driven yet).

## How to get to it (user POV)

- Open `/dashboard/fs-generator` directly. On 2026-12-21 the sidebar had no
  link to it.

## Driving it with the browser pane

Preconditions: signed in as the agent. The backend schema has general ledger
data (`aker_val` has data through 10/31/2026).

- F1: open `http://verify.localhost:<port>/dashboard/fs-generator`. Expect
  title "Financial Statement Generator | AkerAI", heading "Financial
  Statement Generator", text "DATA AS OF <date>", and text "<n> of <n>
  sections ready".
- F2: click button "Preview rows for Balance Sheet". Expect dialog "Balance
  Sheet · Preview rows" with text "Showing <n> of <m> rows." Press Escape.
  Expect the dialog to close.

## Gotchas

- The rows are a production copy. Record row counts and labels in evidence,
  not amounts.
- A schema with no ledger data for the property gives no ready sections.
  Report that as a failed precondition, not as a pass.
