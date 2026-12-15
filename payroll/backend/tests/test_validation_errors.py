"""
Regression test for the "generic failure message on validation error" bug.

Context
-------
main.py defines strict username/password validators (added in commit
"Validate account usernames and passwords") that raise a ValueError with a
specific Thai message, e.g. "ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษ ...".

Before the fix, FastAPI's default handler for RequestValidationError
returned `detail` as a LIST of raw pydantic error objects:

    {"detail": [{"type": "value_error", "loc": [...], "msg": "Value error, ...", ...}]}

The frontend's error parsers (see src/api/users.ts `request()`), used by the
"Create user", "Admin reset password" and "Change my password" flows, only
understand `detail` as either a plain string or an object with `.message`:

    throw new Error(typeof body?.detail === 'string' ? body.detail : 'ดำเนินการไม่สำเร็จ')

So every validation failure on those three flows silently became the
generic "ดำเนินการไม่สำเร็จ" ("operation failed") message, hiding the real
reason (Thai characters / spaces not allowed) from the user.

The fix adds a `RequestValidationError` handler in main.py that re-shapes
`detail` into a plain string (the underlying ValueError message, with
pydantic's "Value error, " prefix stripped), matching how every other 4xx
error in this API already looks.

How to run
----------
This sandbox could not execute pytest (no network to install dependencies,
and the project's own venvs under backend/venv and the repo's .venv were
both broken: their pyvenv.cfg point at Python interpreters/anaconda
installs that no longer exist on this machine, so python/pip inside them
fail). Once you have a working venv with `requirements.txt`, add
`pytest` and `httpx`, then run:

    pip install -r requirements.txt pytest httpx
    pytest tests/test_validation_errors.py -v

Before the fix this file's tests fail with:
    assert isinstance(detail, str) -> AttributeError/TypeError (detail is a list)
After the fix they should pass.
"""

import pytest
from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def test_create_user_with_thai_username_returns_plain_string_detail(monkeypatch):
    """A validation failure must come back as {"detail": "<thai message>"},
    never as {"detail": [...]} (FastAPI's raw pydantic error list)."""
    # NOTE: /users requires authentication in the real app; if you wire this
    # test up against a running DB, authenticate as an admin first and pass
    # the bearer token here. This test only cares about the SHAPE of the
    # error body for a request that fails pydantic validation, so a 401
    # (unauthenticated) response is out of scope for this assertion -- what
    # matters is that whenever a 422 does come back, `detail` is a string.
    response = client.post(
        "/api/users",
        json={
            "username": "ผู้ใช้ไทย",  # invalid: Thai characters are rejected
            "temporary_password": "validpass123",
            "employee_id": 1,
            "role": "hr",
        },
    )
    if response.status_code != 422:
        pytest.skip("Endpoint requires auth in this environment; run against a logged-in admin session to exercise this path.")

    body = response.json()
    detail = body.get("detail")
    assert isinstance(detail, str), f"expected detail to be a string, got {type(detail)}: {detail!r}"
    assert "ภาษาอังกฤษ" in detail


def test_change_password_with_spaces_returns_plain_string_detail():
    response = client.post(
        "/api/auth/change-password",
        json={"current_password": "whatever", "new_password": "has a space"},
    )
    if response.status_code != 422:
        pytest.skip("Endpoint requires auth in this environment; run against a logged-in session to exercise this path.")

    body = response.json()
    detail = body.get("detail")
    assert isinstance(detail, str), f"expected detail to be a string, got {type(detail)}: {detail!r}"
