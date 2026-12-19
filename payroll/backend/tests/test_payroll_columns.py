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
