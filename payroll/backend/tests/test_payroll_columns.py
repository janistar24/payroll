"""Per-department pay item columns, merge of duplicate types, and totals. No real database is needed."""
from contextlib import contextmanager
from decimal import Decimal

import pytest

from pay_item_types import STANDARD_PAY_ITEM_CODES, PayItemTypes, resolve_visible_codes
from payroll_periods import Payroll_periods


def test_null_list_resolves_to_standard_plus_used_codes():
    assert resolve_visible_codes(None, {"CUSTOM_EARN_A"}) == [*STANDARD_PAY_ITEM_CODES, "CUSTOM_EARN_A"]


def test_stored_list_keeps_order_and_appends_used_missing_code():
    assert resolve_visible_codes(["TAX", "SSF"], {"KTB_BANK"}) == ["TAX", "SSF", "KTB_BANK"]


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
    assert by_id[11] == ["TAX", "KTB_BANK"]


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
