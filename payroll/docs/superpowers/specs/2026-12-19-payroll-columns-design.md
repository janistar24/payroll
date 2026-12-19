# Payroll table columns: per-department visibility, merge tool, totals

Approved by the user in chat on 2026-12-19 (short design; small change).

## Intent
Clerks in each department (กอง) add pay-item columns freely. Today this breaks three things:
a new column leaks into other departments, duplicate-meaning columns split data, totals depend on what is shown.

## Goals
1. A column a department creates is selected only in that department's table; others see it hidden until they tick it in the column picker.
2. Admin "merge pay item types" tool: move amounts from a wrong type to the right one, preview before/after, one transaction, audit log, old type deactivated.
3. Totals are computed from all real amounts, independent of shown/hidden columns.
4. Hiding a column that holds non-zero amounts is allowed, with a confirm popup (people count + sum). Hiding keeps the amounts and they stay in totals.

## Non-goals / anti-goals
- No block or warning on creating similar-named items: clerks must stay free to add columns.
- Never touch production data without a previewed, user-confirmed step. Read-only checks first.

## Approaches considered
- A (chosen): fix defaults (NULL visible list = standard + items with amounts), one backfill migration, new periods copy the previous period's column list.
- B: add an explicit per-department "enabled" table. More schema, no extra benefit now.
- C: block similar names at creation. Rejected by the user.

## Design calls (mine, correctable)
- New period batches copy the department's previous period column list; if none, standard + items with amounts.
- A department that never saved a column list shows standard items plus items holding amounts; a saved list is respected as is (hiding is the user's choice, confirmed by a popup, amounts stay in totals).
- "Hide" never clears amounts; clearing is a separate action.

## Open (needs user data)
- Which departments filled "ธนาคารกรุงไทย" (KTB_BANK) vs "ชำระหนี้ธนาคารกรุงไทย" (KTB_LOAN): user runs a read-only SELECT; the merge direction is the user's call.
