"""Review right on an existing account, and read-only reviewer accounts. No real database is needed."""
from contextlib import contextmanager
from pathlib import Path

import bcrypt
import pytest
from fastapi.testclient import TestClient

import main
import schema_checks
from auth import AuthService, get_current_user
from payroll_workflow import PayrollWorkflow


class Cursor:
    """Answers queries by matching a fragment of the SQL; records everything executed."""

    def __init__(self, answers=()):
        self.answers, self.executed, self.result, self.rowcount = list(answers), [], [], 1

    def execute(self, sql, params=None):
        text = " ".join(sql.split())
        self.executed.append(text)
        self.result = next((rows for fragment, rows in self.answers if fragment in text), [])

    def fetchone(self):
        return self.result[0] if self.result else None

    def fetchall(self):
        return list(self.result)

    def sql(self):
        return " | ".join(self.executed)


class DB:
    def __init__(self, cursor):
        self.cursor = cursor

    @contextmanager
    def transaction(self):
        yield self.cursor


def auth(answers):
    service, cursor = AuthService(), Cursor(answers)
    service.db = DB(cursor)
    return service, cursor


HR_REVIEWER = {"id": 7, "role": "hr", "username": "a", "full_name": "A", "can_review_payroll": True}
PLAIN_HR = {**HR_REVIEWER, "can_review_payroll": False}
REVIEWER = {**HR_REVIEWER, "role": "reviewer"}


@pytest.fixture
def client(monkeypatch):
    calls = []
    monkeypatch.setattr(main.payroll_workflow_service, "change_batch_status", lambda *a, **k: calls.append(a))
    monkeypatch.setattr(main.audit_logger, "log", lambda *a, **k: None)
    monkeypatch.setattr(main.audit_logger, "log_access", lambda *a, **k: None)
    monkeypatch.setattr(main, "_department_scope", lambda user: None)

    def fetch(sql, params=None):
        if "review_state" in sql:
            return [("PENDING_REVIEW",)], ["review_state"]
        return [(1, 2, 3)], ["id", "department_id", "submitted_by_id"]

    monkeypatch.setattr(main.db, "fetch", fetch)

    def as_user(user):
        main.app.dependency_overrides[get_current_user] = lambda: user
        test_client = TestClient(main.app, base_url="http://localhost")
        test_client.calls = calls
        return test_client

    yield as_user
    main.app.dependency_overrides.clear()


def act(api, action, **extra):
    return api.post("/api/payroll_department_batches/1/action",
                    json={"action": action, "expected_version": 1, **extra},
                    headers={"X-Request-ID": f"{action}-{id(api)}"})


@pytest.mark.parametrize("action,extra", [("review", {}), ("reject", {"reject_reason": "ผิด"})])
def test_account_with_the_review_right_can_act_on_a_pending_review(client, action, extra):
    api = client(HR_REVIEWER)
    assert act(api, action, **extra).status_code == 200
    assert api.calls


@pytest.mark.parametrize("action,extra", [("review", {}), ("reject", {"reject_reason": "ผิด"})])
def test_account_without_the_right_cannot_act_on_a_pending_review(client, action, extra):
    api = client(PLAIN_HR)
    assert act(api, action, **extra).status_code == 403
    assert not api.calls


def test_review_right_does_not_allow_approval(client):
    api = client(HR_REVIEWER)
    assert act(api, "approve").status_code == 403


@pytest.mark.parametrize("method,path,body", [
    ("put", "/api/employees/1", {}),
    ("patch", "/api/employees/1/status", {"status": sorted(main.EMPLOYEE_STATUSES)[0]}),
    ("patch", "/api/employees/1/email", {"email": "a@b.co"}),
])
def test_reviewer_account_cannot_change_employees(client, monkeypatch, method, path, body):
    changed = []
    for name in ("update", "update_status", "update_email"):
        if hasattr(main.employees_service, name):
            monkeypatch.setattr(main.employees_service, name, lambda *a, **k: changed.append(a))
    if method == "put":
        body = {"national_id": "1234567890123", "first_name": "ก", "last_name": "ข", "department_id": 1,
                "employee_type": "CIVIL_SERVANT", "email": "a@b.co", "base_salary": 1}
    response = getattr(client(REVIEWER), method)(path, json=body, headers={"X-Request-ID": path + method})
    assert response.status_code == 403, response.text
    assert not changed


def test_submit_accepts_a_reviewer_who_kept_their_old_role():
    cursor = Cursor([("SELECT status, edit_version", [("DRAFT", 1, True, "NOT_REQUIRED")]),
                     ("users.can_review_payroll", [(1,)])])
    service = PayrollWorkflow()
    service.db = DB(cursor)
    service.change_batch_status(1, "submit", 10, expected_version=1)
    assert "review_state = 'PENDING_REVIEW'" in cursor.sql()


def test_giving_the_review_right_keeps_the_account_role():
    service, cursor = auth([("WHERE users.id = %s", [(5, 9, "hr", False)])])
    service.assign_reviewer(5)
    assert "SET can_review_payroll = TRUE" in cursor.sql()
    assert "role_id = %s," not in cursor.sql()


def test_only_one_active_account_may_review():
    service, cursor = auth([("WHERE users.id = %s", [(5, 9, "hr", False)]), ("AND id <> %s", [(1,)])])
    with pytest.raises(ValueError, match="มีบัญชีผู้ตรวจสอบอยู่แล้ว"):
        service.assign_reviewer(5)
    assert "SET can_review_payroll" not in cursor.sql()


@pytest.mark.parametrize("account", [(5, 9, "director", False), (5, 9, "admin", True)])
def test_an_approver_cannot_also_be_the_reviewer(account):
    service, cursor = auth([("WHERE users.id = %s", [account])])
    with pytest.raises(ValueError, match="อนุมัติ"):
        service.assign_reviewer(5)
    assert "SET can_review_payroll" not in cursor.sql()


def test_reviewer_cannot_be_given_the_approval_right():
    service, cursor = auth([("SELECT roles.code", [("admin", True)])])
    with pytest.raises(ValueError, match="ผู้ตรวจสอบ"):
        service.update_payroll_approval_permission(5, True)
    assert "SET can_approve_payroll" not in cursor.sql()


def test_admin_can_take_the_review_right_back():
    service, cursor = auth([("SELECT roles.code", [("hr",)])])
    service.revoke_reviewer(5)
    assert "SET can_review_payroll = FALSE" in cursor.sql()


def test_a_dedicated_reviewer_account_is_deactivated_not_revoked():
    service, _ = auth([("SELECT roles.code", [("reviewer",)])])
    with pytest.raises(ValueError, match="ปิดการใช้งาน"):
        service.revoke_reviewer(5)


def test_reactivating_cannot_create_a_second_reviewer():
    service, cursor = auth([("SELECT can_review_payroll", [(True,)]), ("AND id <> %s", [(1,)])])
    with pytest.raises(ValueError, match="ผู้ตรวจสอบ"):
        service.activate_user(5)
    assert "SET is_active = TRUE" not in cursor.sql()


def test_new_reviewer_account_gets_the_review_right():
    service, cursor = auth([("FROM public.employees", [(1, "นาย", "ก", "ข", None)]),
                            ("SELECT id FROM public.roles WHERE code = %s", [(4,)]),
                            ("RETURNING id", [(11,)])])
    service.create_user("rev", "temp-pass-1", 1, "reviewer")
    assert "can_review_payroll" in cursor.sql().split("INSERT INTO public.users")[1]


def test_temporary_password_cannot_be_kept():
    stored = bcrypt.hashpw(b"temp-pass-1", bcrypt.gensalt()).decode()
    service, cursor = auth([("SELECT password_hash", [(stored,)])])
    with pytest.raises(ValueError, match="ไม่ซ้ำ"):
        service.change_password(1, "temp-pass-1", "temp-pass-1")
    assert "UPDATE" not in cursor.sql()


@pytest.mark.parametrize("method", ["authenticate", "current_user"])
def test_sign_in_reports_the_review_right(method):
    import inspect
    assert "users.can_review_payroll" in inspect.getsource(getattr(AuthService, method))


def test_schema_check_requires_the_new_column():
    assert "can_review_payroll" in schema_checks.REQUIRED_COLUMNS["users"]


def test_startup_adds_the_review_right_to_an_existing_database(monkeypatch):
    cursor = Cursor()

    def fetch(sql, params=None):
        if "can_review_payroll" in sql:
            return [(0,)], ["count"]
        if "COUNT(*)" in sql:
            return [(4,)], ["count"]
        return [(True,)], ["exists"]

    monkeypatch.setattr(main.db, "warm_pool", lambda: None)
    monkeypatch.setattr(main.db, "fetch", fetch)
    monkeypatch.setattr(main.db, "transaction", DB(cursor).transaction)
    monkeypatch.setattr(main, "validate_required_schema", lambda db: None)
    monkeypatch.setattr(main.audit_logger, "purge_expired", lambda days: None)
    main.warm_database_connections()
    statements = cursor.executed
    assert statements[0].startswith("ALTER TABLE public.users ADD COLUMN IF NOT EXISTS can_review_payroll")
    assert any("CREATE UNIQUE INDEX IF NOT EXISTS" in s for s in statements)
    assert "ALTER TABLE public.payroll_department_batches" not in cursor.sql()


def test_batches_submitted_before_the_reviewer_step_go_back_to_the_reviewer():
    import sqlite3
    db = sqlite3.connect(":memory:")
    db.execute("ATTACH ':memory:' AS public")
    db.execute("CREATE TABLE public.payroll_department_batches (id INTEGER, status TEXT, review_state TEXT, reviewed_at TEXT, is_current BOOLEAN)")
    db.executemany("INSERT INTO public.payroll_department_batches VALUES (?,?,?,?,?)", [
        (1, "SUBMITTED", "REVIEWED", None, True),          # sent before the update
        (2, "SUBMITTED", "REVIEWED", "2026-12-15", True),  # really checked by the reviewer
        (3, "APPROVED", "REVIEWED", None, True),
        (4, "DRAFT", "NOT_REQUIRED", None, True),
        (5, "SUBMITTED", "REVIEWED", None, False),         # an old version
    ])
    sql = (Path(main.__file__).parent / "migrations" / "031_requeue_unreviewed_batches.sql").read_text(encoding="utf-8")
    for _ in range(2):
        db.executescript(sql)
    states = dict(db.execute("SELECT id, review_state FROM public.payroll_department_batches"))
    assert states == {1: "PENDING_REVIEW", 2: "REVIEWED", 3: "REVIEWED", 4: "NOT_REQUIRED", 5: "REVIEWED"}


def test_startup_requeues_unreviewed_batches_on_an_up_to_date_database(monkeypatch):
    cursor = Cursor()
    monkeypatch.setattr(main.db, "warm_pool", lambda: None)
    monkeypatch.setattr(main.db, "fetch", lambda sql, params=None: (
        [(1,)] if "can_review_payroll" in sql else [(4,)] if "COUNT(*)" in sql else [(True,)], ["value"]))
    monkeypatch.setattr(main.db, "transaction", DB(cursor).transaction)
    monkeypatch.setattr(main, "validate_required_schema", lambda db: None)
    monkeypatch.setattr(main.audit_logger, "purge_expired", lambda days: None)
    main.warm_database_connections()
    assert "SET review_state = 'PENDING_REVIEW'" in cursor.executed[0]
    assert "SET visible_pay_item_codes" in cursor.executed[1]
    assert any("DELETE FROM public.pay_item_types WHERE code = 'KTB_BANK'" in statement for statement in cursor.executed)
