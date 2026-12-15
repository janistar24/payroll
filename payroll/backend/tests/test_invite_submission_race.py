"""
Regression test for duplicate access_requests rows on repeated/concurrent
invite submissions.

Context
-------
A user reported: when submitting the self-registration form behind an
invite link, the submission sometimes fails or reports "this link has
already been used" -- but they keep clicking submit, and the data still
ends up in the database multiple times.

Root cause (confirmed by reading auth.py `AuthService.submit_access_request`):
the invite was validated with a plain SELECT *outside* any lock
(`validate_invite()`), and the "has this invite already been submitted"
guard inside the transaction was a plain SELECT with no `FOR UPDATE`:

    cursor.execute("SELECT id FROM public.access_requests WHERE invite_id = %s", (invite["id"],))
    if cursor.fetchone() is not None:
        raise ValueError("...")
    cursor.execute("INSERT INTO public.access_requests ...")
    cursor.execute("UPDATE public.user_invites SET used_at = NOW() ...")

Two submissions for the same invite token (a double click, the frontend's
own automatic retry in src/api/idempotency.ts, or a manual second attempt
after the UI showed an error) that arrive close together can both run that
SELECT before either one commits its INSERT + UPDATE -- both see "not
submitted yet" and both insert a row.

Fix: the invite is now re-validated with `SELECT ... FOR UPDATE` *inside*
the same transaction that performs the insert. Postgres makes a second,
concurrent `SELECT ... FOR UPDATE` against the same row block until the
first transaction commits, then re-evaluate the WHERE clause (`used_at IS
NULL`) against the now-current row -- so the second submission correctly
sees the invite as already used and raises cleanly, instead of racing past
the check.

How to run
----------
This sandbox has no working Python environment for this project (both
venvs point at interpreters that no longer exist on this machine, and
there is no network access to rebuild one), so this test could not be
executed here. Once you have a working venv with a real Postgres database
to test against:

    pip install -r requirements.txt pytest
    pytest tests/test_invite_submission_race.py -v

The test below drives AuthService directly against a real (test) database
and fires two submissions concurrently for the same invite token. Before
the fix, both threads can succeed and you'll find two rows in
access_requests for the same invite_id. After the fix, exactly one thread
should succeed and the other should raise ValueError("... ถูกใช้แล้ว").
"""

import threading

import pytest

from auth import AuthService


SAMPLE_EMPLOYEE = {
    "national_id": "1111111111119",
    "first_name": "ทดสอบ",
    "last_name": "ระบบ",
    "department_id": None,
    "employee_type": "CIVIL_SERVANT",
    "status": "ACTIVE",
    "birth_date": "1990-01-01",
    "email": "test@example.com",
    "base_salary": "15000.00",
}


@pytest.mark.integration
def test_concurrent_submissions_only_create_one_access_request(db_with_schema, invite_token):
    """Fire the same invite token from two threads at (almost) the same
    moment. Exactly one must succeed; the other must fail with a clean
    "already used" error -- never two rows in access_requests."""
    auth_service = AuthService()
    results = []

    def submit(username):
        try:
            auth_service.submit_access_request(
                invite_token, username, "ValidPass123", dict(SAMPLE_EMPLOYEE)
            )
            results.append(("ok", username))
        except ValueError as error:
            results.append(("error", str(error)))

    threads = [
        threading.Thread(target=submit, args=("race_user_a",)),
        threading.Thread(target=submit, args=("race_user_b",)),
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    successes = [r for r in results if r[0] == "ok"]
    failures = [r for r in results if r[0] == "error"]
    assert len(successes) == 1, f"expected exactly one successful submission, got {results}"
    assert len(failures) == 1

    data, _ = db_with_schema.fetch(
        "SELECT COUNT(*) FROM public.access_requests WHERE invite_id = (SELECT id FROM public.user_invites WHERE token_hash = %s)",
        (invite_token,),
    )
    assert data[0][0] == 1, "exactly one access_requests row should exist for this invite, never more"
