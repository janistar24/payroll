# Payroll Columns (per-department visibility, merge tool, totals) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pay-item column created by one department stays hidden in the others, duplicate-meaning types can be merged safely by an admin, and totals never depend on which columns are shown.

**Architecture:** `payroll_department_batches.visible_pay_item_codes` stays the source of truth, but the backend always returns a *resolved* list (never "all active types"). New period batches copy the department's previous list. A one-time migration backfills NULLs. A merge service moves `payroll_item_lines` between two `pay_item_types` in one transaction.

**Tech Stack:** FastAPI + psycopg (raw SQL, `DBHelper`), pytest with fake cursors (see `backend/tests/test_reviewer_permission.py`), React/Vite/TS (`frontend/src/App.tsx`, no frontend test runner: verify with `npx tsc --noEmit` and `npm run build`).

**Spec:** `docs/superpowers/specs/2026-12-19-payroll-columns-design.md`

## Global Constraints

- Never connect to the production (Railway) database from the agent; migrations run only at backend startup after the user pushes.
- No block, warning or restriction when a clerk creates a pay item type (user decision).
- Hiding a column never clears amounts; amounts stay in totals.
- Merge only within the same `category` (`EARNING` or `DEDUCTION`); admin role only.
- Standard codes (`EXTRA_PAY, POS_ALLOW, KTB_LOAN, TAX, SSF, FUNERAL_FUND, KTB_BANK, SAVINGS_BANK_LOAN`) are never deactivated or renamed by merge.
- Do not push; local commits only. Thai UI copy.

## Review Focus

- An employee with amounts in both source and target during a merge: amounts are summed into one line, no unique-constraint error.
- Merge across categories, into itself, or into an inactive type is rejected with a Thai message.
- A batch whose saved list omits a code that has non-zero amounts keeps it hidden (user choice, after the confirm popup); only a never-saved list adds codes with amounts.
- A brand-new department (no previous period, NULL list) resolves to standard codes and does not crash.
- The backfill migration is idempotent (second run changes nothing) and leaves every amount and `net_pay` untouched.

## File Structure

- Modify `backend/pay_item_types.py`: `STANDARD_PAY_ITEM_CODES`, `resolve_visible_codes`, `merge_preview`, `merge`.
- Modify `backend/payroll_periods.py`: apply `resolve_visible_codes` to both batch queries' output.
- Modify `backend/payroll_workflow.py`: new batches copy the previous period's list.
- Create `backend/migrations/032_backfill_visible_pay_item_codes.sql`.
- Modify `backend/main.py`: two admin endpoints for merge.
- Create `backend/tests/test_payroll_columns.py`.
- Modify `frontend/src/api/payItemTypes.ts`, `frontend/src/App.tsx`.

---

### Task 1: Resolved visible codes

**Files:** Modify `backend/pay_item_types.py`, `backend/payroll_periods.py`; Test `backend/tests/test_payroll_columns.py`

**Interfaces:**
- Produces: `STANDARD_PAY_ITEM_CODES: tuple[str, ...]` (the eight codes, order above); `resolve_visible_codes(stored: list[str] | None, line_codes: set[str]) -> list[str]`.

- [ ] **Step 1: Failing tests** in `test_payroll_columns.py`:
  - `test_null_list_resolves_to_standard_plus_used_codes`: `resolve_visible_codes(None, {"CUSTOM_EARN_A"})` equals standard codes + `["CUSTOM_EARN_A"]`.
  - `test_stored_list_keeps_order_and_appends_used_missing_code`: `resolve_visible_codes(["TAX","SSF"], {"KTB_BANK"})` == `["TAX","SSF","KTB_BANK"]`.
  - `test_stored_list_does_not_gain_unused_codes`: `resolve_visible_codes(["TAX"], set())` == `["TAX"]`.
  - `test_empty_department_without_lines_does_not_crash`: `resolve_visible_codes(None, set())` == standard codes.
  - `test_batch_listing_returns_resolved_codes`: with a fake DB in the style of `test_reviewer_permission.py`, the dict returned by the `payroll_periods.py` batch listing has no `None` `visible_pay_item_codes` and includes a code present only in that batch's lines.
- [ ] **Step 2:** Run `cd backend && python3 -m pytest tests/test_payroll_columns.py -q`; expect FAIL (names missing).
- [ ] **Step 3:** Implement the constant and the pure function in `pay_item_types.py` (stored order first, then used codes not yet listed in sorted order). In `payroll_periods.py`, after lines are grouped per batch (both queries near lines 44 and 164), set each batch's `visible_pay_item_codes` to `resolve_visible_codes(stored, {line codes with non-zero amount})`.
- [ ] **Step 4:** Run the test file; expect PASS. Run `python3 -m pytest tests -q`; expect no new failures.
- [ ] **Step 5:** Commit `git add backend/pay_item_types.py backend/payroll_periods.py backend/tests/test_payroll_columns.py && git commit -m "Resolve visible pay item codes per batch"`.

### Task 2: New batches inherit the previous column list

**Files:** Modify `backend/payroll_workflow.py` (batch INSERT near line 65); Test `backend/tests/test_payroll_columns.py`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: new DRAFT batches have `visible_pay_item_codes` = same department's most recent earlier current batch's list, else NULL.

- [ ] **Step 1: Failing test** `test_new_batch_copies_previous_period_columns`: with the fake cursor, calling the create-period-batch method issues an INSERT whose SQL contains `visible_pay_item_codes` and a subquery selecting it from `payroll_department_batches` for the same `department_id` with `is_current` ordered by period newest first, `LIMIT 1`.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Change the INSERT at line 65 to `INSERT ... SELECT %s, %s, 'DRAFT', NOW(), (subquery)`; subquery joins `payroll_periods` and picks the latest period earlier than the new one.
- [ ] **Step 4:** Run the test file; expect PASS.
- [ ] **Step 5:** Commit `git commit -am "Copy previous period columns into new batches"` (add the test file).

### Task 3: Backfill migration

**Files:** Create `backend/migrations/032_backfill_visible_pay_item_codes.sql`; Test `backend/tests/test_payroll_columns.py`

- [ ] **Step 1: Failing test** `test_migration_032_backfills_only_null_lists_and_is_idempotent`: on in-memory sqlite (same technique used to verify migration 031) with minimal tables, run the SQL twice; batches with NULL get standard codes + their non-zero line codes, batches with a stored list are unchanged, `payroll_item_lines.amount` and `payroll_items.net_pay` unchanged.
- [ ] **Step 2:** Run; expect FAIL (file missing).
- [ ] **Step 3:** Write the migration as `UPDATE ... SET visible_pay_item_codes = ... WHERE visible_pay_item_codes IS NULL`. Keep it a single statement shape the startup migration parser accepts (look at 030/031 and the "migration startup parser" commit c1faeb9 first). Postgres-only JSON functions must have a sqlite-compatible equivalent in the test harness, or test the statement text and the pure resolution with the Python function instead; state which in the test docstring.
- [ ] **Step 4:** Run the test file; expect PASS.
- [ ] **Step 5:** Commit `git add backend/migrations/032_backfill_visible_pay_item_codes.sql backend/tests/test_payroll_columns.py && git commit -m "Backfill visible pay item codes for batches without a saved list"`.

### Task 4: Totals do not depend on visibility

**Files:** Test `backend/tests/test_payroll_columns.py`; Modify `backend/payroll_workflow.py` / `backend/main.py` only if a test fails

- [ ] **Step 1: Failing/pinning tests**:
  - `test_saved_totals_ignore_visible_codes`: `save_batch_items` with a row whose `lines` include a code absent from the batch's `visible_pay_item_codes` stores `total_earnings`/`total_deductions`/`net_pay` including that code.
  - `test_report_queries_do_not_filter_on_visible_codes`: assert the SQL of the report/aggregate queries at `main.py` ~1625, ~1732, ~1983 contains no `visible_pay_item_codes`.
- [ ] **Step 2:** Run; any FAIL shows a real bug to fix in step 3, PASS means the behavior is pinned.
- [ ] **Step 3:** Fix only what a failing test shows; each fix is the smallest change that sums all lines.
- [ ] **Step 4:** Run the whole suite `python3 -m pytest tests -q`; expect PASS.
- [ ] **Step 5:** Commit `git commit -am "Pin totals independent of visible columns"`.

### Task 5: Merge service and admin endpoints

**Files:** Modify `backend/pay_item_types.py`, `backend/main.py`; Test `backend/tests/test_payroll_columns.py`

**Interfaces:**
- Produces: `PayItemTypes.merge_preview(source_id: int, target_id: int) -> dict` with keys `source`, `target`, `lines`, `employees`, `total_amount`, `collisions`, `departments: list[{name, batches, status_counts}]`; `PayItemTypes.merge(source_id: int, target_id: int) -> dict` (same keys plus `moved`). Both raise `ValueError` with Thai messages. Endpoints `POST /api/pay_item_types/merge/preview` and `POST /api/pay_item_types/merge`, body `{source_id:int, target_id:int}`, admin only, audit action `MERGE_PAY_ITEM_TYPES`.

- [ ] **Step 1: Failing tests**:
  - `test_merge_rejects_same_type`, `test_merge_rejects_other_category`, `test_merge_rejects_inactive_target`.
  - `test_merge_sums_when_employee_has_both` (collision → one UPDATE adding amounts then DELETE of source line, never two lines for one employee/type).
  - `test_merge_replaces_code_in_visible_lists_without_duplicates` (SQL touches `visible_pay_item_codes`).
  - `test_merge_keeps_standard_source_active_and_deactivates_custom_source`.
  - `test_merge_runs_in_one_transaction_and_endpoint_requires_admin` (non-admin gets 403, one `db.transaction()` used).
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement with `FOR UPDATE` on both type rows, set-based SQL over `payroll_item_lines` (merge colliding lines first, then re-point the rest), update batch lists with `jsonb` array replace + dedupe, deactivate source only when its code starts with `CUSTOM_`. `merge_preview` reads only. Endpoints follow the pattern of `rename_pay_item_type` in `main.py` (~line 2165) and log via `audit_logger.log`.
- [ ] **Step 4:** Run the test file; expect PASS.
- [ ] **Step 5:** Commit `git commit -am "Add admin merge for pay item types"` (include new files).

### Task 6: Frontend defaults and hide confirmation

**Files:** Modify `frontend/src/App.tsx`

**Interfaces:** Consumes the resolved `visiblePayItemCodes` from Task 1.

- [ ] **Step 1:** At line ~2192 change the fallback in `useState` for `selectedPayItemCodes` from "all active types" to `[...STANDARD_PAY_ITEM_CODES]` (the frontend Set at line 348). Keep `addPayItemType` selecting the new code only in this department's draft (already so).
- [ ] **Step 2:** In the column modal's `−` button (line ~3410) when the item's current amounts (from `rows`: `customIncome`/`customDeduction`, or `extra`, `posAllowance`, `debtKTB`, `tax`, `social`, `funeral`, `ktb`, `gsb` for standard codes) include a non-zero value, open a confirm `Modal` first: shows people count and sum, text "ซ่อนแล้วยอดยังอยู่และยังถูกรวมในยอดรวม", buttons ยกเลิก / ยืนยันการซ่อน. No clearing of amounts.
- [ ] **Step 3:** Run `cd frontend && npx tsc --noEmit && npm run build`; expect exit 0.
- [ ] **Step 4:** Manual check list recorded in the commit message: department B opens its table after A adds a column (not shown); hiding a column with amounts shows the confirm; totals row unchanged after hide.
- [ ] **Step 5:** Commit `git commit -am "Default new columns to hidden in other departments and confirm hiding"`.

### Task 7: Frontend merge dialog (admin)

**Files:** Modify `frontend/src/api/payItemTypes.ts`, `frontend/src/App.tsx`

**Interfaces:** Consumes Task 5 endpoints. Produces `previewMergePayItemTypes(sourceId: number, targetId: number): Promise<MergePreview>` and `mergePayItemTypes(sourceId: number, targetId: number): Promise<MergePreview>` (type `MergePreview` mirrors Task 5's keys), using `idempotentFetch` and `authorizationHeaders` like `savePayrollBatchColumns`.

- [ ] **Step 1:** Add the two API functions and the type.
- [ ] **Step 2:** In the column modal, for `role === 'admin'` only, add a "รวมรายการซ้ำ" button opening a `Modal`: choose source and target (same category list), "ดูตัวอย่าง" shows people, total, collisions and departments, then "ยืนยันรวมรายการ" calls merge, refreshes `payItemTypes` and reloads payroll (`reloadPayroll`).
- [ ] **Step 3:** Run `npx tsc --noEmit && npm run build`; expect exit 0.
- [ ] **Step 4:** Commit `git commit -am "Admin dialog to merge duplicate pay item types"`.

### Task 8: Verify and hand over

- [ ] **Step 1:** Run `cd backend && python3 -m pytest tests -q` and the frontend build; expect all PASS.
- [ ] **Step 2:** Report to the user: commits are local and not pushed; migration 032 runs at backend startup after they push; the KTB data move is done afterwards with the admin merge dialog (they choose source and target after the read-only SELECT).
