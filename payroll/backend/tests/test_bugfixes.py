"""Regression tests for bugs found in the 2026-12 review. No real database is needed."""
import uuid
from contextlib import contextmanager
from datetime import date
from decimal import Decimal

import psycopg
import pytest
from fastapi.testclient import TestClient

import main
from auth import get_current_user
from email_service import PayslipEmailService
from payroll_workflow import PayrollWorkflow


class _WorkflowCursor:
    def __init__(self, salary):
        self.salary, self.result, self.rowcount = salary, [], 1

    def execute(self, sql, params=None):
        text = " ".join(sql.split())
        if "batch.edit_version FROM public.payroll_department_batches" in text:
            self.result = [(1, "DRAFT", True, 0)]
        elif "SELECT id, base_salary FROM public.employees" in text:
            self.result = [(5, self.salary)]
        elif "FROM public.pay_item_types" in text and "code, category" in text:
            self.result = [(c, "EARNING") for c in params[0]]
        elif "INSERT INTO public.payroll_items " in text or "INSERT INTO public.payroll_items(" in text:
            self.result = [(5, 100)]
        elif text.startswith("INSERT") or text.startswith("UPDATE"):
            self.result = [(1,)]
        else:
            self.result = []

    def executemany(self, sql, params):
        self.result = []

    def fetchone(self):
        return self.result[0] if self.result else None

    def fetchall(self):
        return list(self.result)


class _FakeDB:
    def __init__(self, cursor):
        self.cursor = cursor

    @contextmanager
    def transaction(self):
        yield self.cursor


def test_daily_salary_on_a_half_satang_is_accepted_as_the_browser_rounds_it():
    # 15000.01 / 30 * 15 = 7500.005, which the browser shows and sends as 7500.01
    service = PayrollWorkflow()
    service.db = _FakeDB(_WorkflowCursor(Decimal("15000.01")))
    row = {
        "employee_id": 5, "base_salary": Decimal("7500.01"), "calculation_method": "DAILY",
        "calculation_base_days": 30, "payable_days": 15,
        "calculation_start_date": date(2026, 11, 1), "calculation_end_date": date(2026, 11, 15),
        "calculation_reason": "เริ่มงานกลางเดือน", "lines": {},
    }
    note = {"employee_id": 5, "field_code": "BASE_SALARY", "old_value": "15000.01",
            "new_value": "7500.01", "reason": "เริ่มงานกลางเดือน"}
    service.save_batch_items(1, 1, [row], change_notes=[note], changed_by_id=1, expected_version=0)


class _OperationStore:
    """Stands in for the operation_requests table used by the duplicate-request guard."""

    def __init__(self):
        self.rows, self.result = {}, None

    @contextmanager
    def transaction(self):
        yield self

    def execute(self, sql, params=None):
        text = " ".join(sql.split())
        if text.startswith("INSERT INTO public.operation_requests"):
            key, operation = params
            if key in self.rows:
                self.result = None
            else:
                self.rows[key] = [operation, "PROCESSING", None]
                self.result = (key,)
        elif text.startswith("SELECT operation_type"):
            self.result = tuple(self.rows[params[0]])
        elif "status='SUCCESS'" in text:
            import json
            self.rows[params[1]][1:] = ["SUCCESS", json.loads(params[0])]
        elif "status='FAILED'" in text:
            self.rows[params[0]][1] = "FAILED"
        elif "status='PROCESSING'" in text:
            self.rows[params[0]][1:] = ["PROCESSING", None]

    def fetchone(self):
        return self.result


def test_retry_after_fixing_a_conflict_is_processed_again(monkeypatch):
    attempts = []

    def create(request):
        attempts.append(request.national_id)
        if len(attempts) == 1:
            raise psycopg.errors.UniqueViolation("duplicate")
        return 7

    monkeypatch.setattr(main, "db", _OperationStore())
    monkeypatch.setattr(main.employees_service, "create", create)
    monkeypatch.setattr(main.employees_service, "read", lambda i: ({"Is Error": False}, {"id": i}))
    monkeypatch.setattr(main.audit_logger, "log", lambda *a, **k: None)
    monkeypatch.setattr(main.access_log_executor, "submit", lambda *a, **k: None)
    main.app.dependency_overrides[get_current_user] = lambda: {"id": 1, "role": "hr", "username": "u"}
    try:
        client = TestClient(main.app, base_url="http://localhost")
        headers = {"X-Idempotency-Key": str(uuid.uuid4())}
        body = {
            "national_id": "1111111111111", "first_name": "สม", "last_name": "ใจ", "department_id": 1,
            "employee_type": "CIVIL_SERVANT", "base_salary": "30000", "email": "a@b.co",
            "birth_date": "1990-01-01", "status": "ACTIVE",
        }
        first = client.post("/api/employees", json=body, headers=headers)
        assert first.status_code == 409, first.text
        second = client.post("/api/employees", json={**body, "national_id": "2222222222222"}, headers=headers)
        assert second.status_code == 201, second.text
    finally:
        main.app.dependency_overrides.clear()


def test_missing_birth_date_marks_the_delivery_as_failed(monkeypatch):
    service = PayslipEmailService()
    statuses = []
    monkeypatch.setattr(service, "_ensure_configured", lambda: None)
    monkeypatch.setattr(service, "_load_item", lambda i: {
        "email": "a@b.co", "birth_date": None, "month": 11, "year": 2026,
        "prefix": "นาย", "first_name": "สม", "last_name": "ใจ",
    })
    monkeypatch.setattr(service, "_set_status", lambda *args: statuses.append(args))
    with pytest.raises(ValueError):
        service.send_payslip(3)
    assert statuses and statuses[0][1] == "FAILED"
