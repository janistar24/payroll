"""Per-department pay item columns, merge of duplicate types, and totals. No real database is needed."""
from contextlib import contextmanager
from decimal import Decimal

import pytest

from pay_item_types import STANDARD_PAY_ITEM_CODES, PayItemTypes, resolve_visible_codes
from payroll_periods import Payroll_periods


def test_null_list_resolves_to_standard_plus_used_codes():
    assert resolve_visible_codes(None, {"CUSTOM_EARN_A"}) == [*STANDARD_PAY_ITEM_CODES, "CUSTOM_EARN_A"]


def test_saved_list_is_respected_even_when_a_hidden_column_holds_amounts():
    # The user may hide a column that has amounts (after a confirm); the choice must persist.
    assert resolve_visible_codes(["TAX", "SSF"], {"KTB_BANK"}) == ["TAX", "SSF"]


def test_stored_list_does_not_gain_unused_codes():
    assert resolve_visible_codes(["TAX"], set()) == ["TAX"]


def test_empty_department_without_lines_does_not_crash():
    assert resolve_visible_codes(None, set()) == list(STANDARD_PAY_ITEM_CODES)


class FakeFetchDB:
    def __init__(self, results):
        self.results = results

    def fetch_many(self, queries):
        return self.results


def test_batch_listing_returns_resolved_codes():
    period = ([(1, 2026, 12)], ["id", "year", "month"])
    batch = ([(10, 1, 5, None), (11, 1, 6, ["TAX"])], ["id", "payroll_period_id", "department_id", "visible_pay_item_codes"])
    item_cols = ["id", "payroll_period_id", "department_batch_id", "pay_item_type_id", "pay_item_code", "pay_item_name", "pay_item_category", "amount"]
    items = ([
        (100, 1, 10, 9, "CUSTOM_EARN_A", "เงินวิทยฐานะ", "EARNING", Decimal("500.00")),
        (101, 1, 10, 8, "CUSTOM_EARN_ZERO", "ศูนย์", "EARNING", Decimal("0")),
        (102, 1, 11, 7, "KTB_BANK", "ธนาคารกรุงไทย", "DEDUCTION", Decimal("300.00")),
    ], item_cols)
    exclusions = ([], ["department_batch_id", "employee_code"])
    service = Payroll_periods()
    service.db = FakeFetchDB([period, batch, items, exclusions])
    departments = service.dump()[0]["departments"]
    by_id = {d["id"]: d["visible_pay_item_codes"] for d in departments}
    assert by_id[10] == [*STANDARD_PAY_ITEM_CODES, "CUSTOM_EARN_A"]
    assert by_id[11] == ["TAX"]


class SqlCursor:
    """Answers fetchone by SQL fragment and records every statement."""

    def __init__(self, answers=()):
        self.answers, self.executed, self.params, self.current, self.rowcount = list(answers), [], [], None, 1

    def execute(self, sql, params=None):
        text = " ".join(sql.split())
        self.executed.append(text)
        self.params.append(params)
        self.current = next((row for fragment, row in self.answers if fragment in text), None)

    def fetchone(self):
        return self.current

    def fetchall(self):
        return [self.current] if self.current else []


class TxDB:
    def __init__(self, cursor):
        self.cursor = cursor

    @contextmanager
    def transaction(self):
        yield self.cursor


def test_new_batch_copies_previous_period_columns():
    from payroll_workflow import PayrollWorkflow

    cursor = SqlCursor([
        ("FROM public.departments", (1,)),
        ("INSERT INTO public.payroll_periods", (7,)),
        ("INSERT INTO public.payroll_department_batches", (55,)),
    ])
    service = PayrollWorkflow()
    service.db = TxDB(cursor)
    result = service.create_or_get_department_batch(2026, 12, None, None, 3, 5)
    insert = next(sql for sql in cursor.executed if sql.startswith("INSERT INTO public.payroll_department_batches"))
    assert result["batch_id"] == 55
    assert "visible_pay_item_codes" in insert
    assert "prev.department_id" in insert and "prev.is_current = TRUE" in insert
    assert "ORDER BY prev_period.year DESC, prev_period.month DESC LIMIT 1" in insert


def _migration_032():
    from pathlib import Path
    import main
    return (Path(main.__file__).parent / "migrations" / "032_backfill_visible_pay_item_codes.sql").read_text(encoding="utf-8")


def test_migration_032_only_fills_null_lists_and_never_touches_amounts():
    # The statement is PostgreSQL-only (unnest, jsonb), so it is checked as text, not run on sqlite.
    sql = " ".join(_migration_032().split())
    assert sql.count("UPDATE ") == 1
    assert "SET visible_pay_item_codes" in sql and "WHERE batch.visible_pay_item_codes IS NULL" in sql
    for forbidden in ("net_pay", "total_earnings", "total_deductions", "DELETE", "payroll_item_lines SET", "UPDATE public.payroll_item"):
        assert forbidden not in sql
    for code in STANDARD_PAY_ITEM_CODES:
        assert f"'{code}'" in sql


def test_migration_032_survives_the_startup_statement_splitter():
    import re
    body = "\n".join(line.split("--", 1)[0] for line in _migration_032().splitlines())
    assert [s for s in body.split(";") if s.strip()] and len([s for s in body.split(";") if s.strip()]) == 1
    assert not re.search(r"'[^']*;[^']*'", body)


def test_startup_applies_migration_032(monkeypatch):
    import main
    applied = []
    monkeypatch.setattr(main, "_apply_migration", lambda name: applied.append(name))
    monkeypatch.setattr(main.db, "warm_pool", lambda: None)
    monkeypatch.setattr(main.db, "fetch", lambda sql, params=None: (
        [(1,)] if "can_review_payroll" in sql else [(4,)] if "COUNT(*)" in sql else [(True,)], ["value"]))
    monkeypatch.setattr(main, "validate_required_schema", lambda db: None)
    monkeypatch.setattr(main.audit_logger, "purge_expired", lambda days: None)
    main.warm_database_connections()
    assert applied[-3:] == ["032_backfill_visible_pay_item_codes.sql", "033_retire_ktb_bank.sql", "035_mission_employee_type.sql"]


def test_mission_employee_type_is_accepted_and_has_a_migration():
    import main
    from pathlib import Path
    assert "MISSION_EMPLOYEE" in main.EMPLOYEE_TYPES
    sql = (Path(main.__file__).parent / "migrations" / "035_mission_employee_type.sql").read_text(encoding="utf-8")
    assert "ADD VALUE IF NOT EXISTS 'MISSION_EMPLOYEE'" in sql


def test_failed_backfill_does_not_stop_the_server_from_starting(monkeypatch):
    import main

    def apply(name):
        if name.startswith("032"):
            raise RuntimeError("boom")

    monkeypatch.setattr(main, "_apply_migration", apply)
    monkeypatch.setattr(main.db, "warm_pool", lambda: None)
    monkeypatch.setattr(main.db, "fetch", lambda sql, params=None: (
        [(1,)] if "can_review_payroll" in sql else [(4,)] if "COUNT(*)" in sql else [(True,)], ["value"]))
    monkeypatch.setattr(main, "validate_required_schema", lambda db: None)
    monkeypatch.setattr(main.audit_logger, "purge_expired", lambda days: None)
    monkeypatch.setattr(main, "environment", "production")
    main.warm_database_connections()


def test_standard_codes_match_the_workflow_module():
    import payroll_workflow
    assert set(STANDARD_PAY_ITEM_CODES) == set(payroll_workflow.STANDARD_PAY_ITEM_CODES)


def test_saved_totals_and_reports_do_not_depend_on_visible_codes():
    # Totals are summed from the submitted lines of every code, shown or hidden.
    # Only the column picker may read or write visible_pay_item_codes.
    import inspect
    import main
    import payroll_workflow
    save_source = inspect.getsource(payroll_workflow.PayrollWorkflow.save_batch_items)
    assert "visible_pay_item_codes" not in save_source
    assert "total_earnings = base_salary + earnings" in save_source
    assert "visible_pay_item_codes" not in inspect.getsource(main).replace("032_backfill_visible_pay_item_codes.sql", "")


class RowsCursor:
    """Returns fixed rows by SQL fragment and records statements with their parameters."""

    def __init__(self, answers=(), rowcount=0):
        self.answers, self.log, self.rows, self.rowcount = list(answers), [], [], rowcount

    def execute(self, sql, params=None):
        text = " ".join(sql.split())
        self.log.append((text, params))
        self.rows = next((rows for fragment, rows in self.answers if fragment in text), [])

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return list(self.rows)

    def statements(self):
        return [text for text, _ in self.log]


def merge_service(cursor):
    service = PayItemTypes()
    service.db = TxDB(cursor)
    return service


# id, code, name, category, is_active
CUSTOM_SOURCE = (11, "CUSTOM_DEDUCT_A", "ธนาคารกรุงไทย", "DEDUCTION", True)
STANDARD_TARGET = (3, "KTB_LOAN", "ชำระหนี้ธนาคารกรุงไทย", "DEDUCTION", True)


def lock_rows(*rows):
    return [("FROM public.pay_item_types", list(rows))]


def test_merge_rejects_same_type():
    with pytest.raises(ValueError, match="ตัวเอง"):
        merge_service(RowsCursor(lock_rows(CUSTOM_SOURCE))).merge(11, 11)


def test_merge_rejects_other_category():
    earning = (3, "POS_ALLOW", "เงินประจำตำแหน่ง", "EARNING", True)
    with pytest.raises(ValueError, match="ประเภทเดียวกัน"):
        merge_service(RowsCursor(lock_rows(CUSTOM_SOURCE, earning))).merge(11, 3)


def test_merge_rejects_inactive_target():
    inactive = (3, "KTB_LOAN", "x", "DEDUCTION", False)
    with pytest.raises(ValueError, match="ปิดใช้งาน"):
        merge_service(RowsCursor(lock_rows(CUSTOM_SOURCE, inactive))).merge(11, 3)


def test_merge_sums_when_employee_has_both_then_moves_the_rest():
    cursor = RowsCursor(lock_rows(CUSTOM_SOURCE, STANDARD_TARGET), rowcount=2)
    merge_service(cursor).merge(11, 3)
    statements = cursor.statements()
    add = next(i for i, s in enumerate(statements) if s.startswith("UPDATE public.payroll_item_lines") and "target_line.amount + source_line.amount" in s)
    drop = next(i for i, s in enumerate(statements) if s.startswith("DELETE FROM public.payroll_item_lines"))
    move = next(i for i, s in enumerate(statements) if s.startswith("UPDATE public.payroll_item_lines SET pay_item_type_id"))
    assert add < drop < move


def test_merge_replaces_code_in_visible_lists_without_duplicates():
    cursor = RowsCursor(lock_rows(CUSTOM_SOURCE, STANDARD_TARGET))
    merge_service(cursor).merge(11, 3)
    text, params = next((t, p) for t, p in cursor.log if t.startswith("UPDATE public.payroll_department_batches"))
    assert "visible_pay_item_codes" in text and "GROUP BY code" in text
    assert "CUSTOM_DEDUCT_A" in params and "KTB_LOAN" in params


def test_merge_deactivates_custom_source_but_not_standard_source():
    cursor = RowsCursor(lock_rows(CUSTOM_SOURCE, STANDARD_TARGET))
    merge_service(cursor).merge(11, 3)
    assert any("SET is_active = FALSE" in s for s in cursor.statements())
    standard_source = (4, "KTB_BANK", "ธนาคารกรุงไทย", "DEDUCTION", True)
    cursor = RowsCursor(lock_rows(standard_source, STANDARD_TARGET))
    merge_service(cursor).merge(4, 3)
    assert not any("SET is_active = FALSE" in s for s in cursor.statements())


@pytest.fixture
def merge_api(monkeypatch):
    import main
    from auth import get_current_user
    from fastapi.testclient import TestClient

    calls = []
    monkeypatch.setattr(main.pay_item_types_service, "merge", lambda s, t: calls.append(("merge", s, t)) or {"moved": 1})
    monkeypatch.setattr(main.pay_item_types_service, "merge_preview", lambda s, t: calls.append(("preview", s, t)) or {"lines": 1})
    monkeypatch.setattr(main.audit_logger, "log", lambda *a, **k: None)
    monkeypatch.setattr(main.audit_logger, "log_access", lambda *a, **k: None)

    def as_user(role):
        main.app.dependency_overrides[get_current_user] = lambda: {"id": 1, "role": role, "username": "u", "full_name": "U"}
        client = TestClient(main.app, base_url="http://localhost")
        client.calls = calls
        return client

    yield as_user
    main.app.dependency_overrides.clear()


def test_merge_endpoints_are_admin_only(merge_api):
    body = {"source_id": 11, "target_id": 3}
    for role in ("hr", "director", "reviewer"):
        api = merge_api(role)
        assert api.post("/api/pay_item_types/merge/preview", json=body).status_code == 403
        assert api.post("/api/pay_item_types/merge", json=body, headers={"X-Request-ID": f"m-{role}"}).status_code == 403
        assert not api.calls
    api = merge_api("admin")
    assert api.post("/api/pay_item_types/merge/preview", json=body).status_code == 200
    assert api.post("/api/pay_item_types/merge", json=body, headers={"X-Request-ID": "m-admin"}).status_code == 200
    assert api.calls == [("preview", 11, 3), ("merge", 11, 3)]
