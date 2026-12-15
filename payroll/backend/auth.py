import os
import hashlib
import secrets
from uuid import uuid4
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
import hmac
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from DBHelper import DBHelper


TOKEN_ALGORITHM = "HS256"
TOKEN_LIFETIME_HOURS = 8
LOGIN_MAX_FAILURES = int(os.getenv("LOGIN_MAX_FAILURES", "3"))
LOGIN_GLOBAL_MAX_FAILURES = int(os.getenv("LOGIN_GLOBAL_MAX_FAILURES", "12"))
LOGIN_LOCK_MINUTES = int(os.getenv("LOGIN_LOCK_MINUTES", "5"))
bearer_scheme = HTTPBearer(auto_error=False)
_DUMMY_PASSWORD_HASH = bcrypt.hashpw(b"payflow-timing-only", bcrypt.gensalt())


class SessionLimitError(Exception):
    def __init__(self, sessions):
        super().__init__("บัญชีนี้เข้าสู่ระบบครบ 2 อุปกรณ์แล้ว")
        self.sessions = sessions


class AuthService:
    def __init__(self):
        self.db = DBHelper()
        self.secret = os.getenv("JWT_SECRET")
        if not self.secret:
            raise RuntimeError("กรุณากำหนด JWT_SECRET ในไฟล์ .env")

    def ensure_login_allowed(self, username, ip_address):
        data, _ = self.db.fetch(
            """SELECT COUNT(*) FILTER (WHERE ip_address = %s),
                      COUNT(*),
                      MAX(attempted_at) FILTER (WHERE ip_address = %s),
                      MAX(attempted_at)
                 FROM public.login_failures
                WHERE LOWER(username) = LOWER(%s)
                  AND attempted_at > NOW() - (%s * INTERVAL '1 minute')""",
            (ip_address, ip_address, username, LOGIN_LOCK_MINUTES),
        )
        ip_count, global_count, ip_last_attempt, global_last_attempt = data[0]
        locked_by_ip = ip_count >= LOGIN_MAX_FAILURES
        locked_globally = global_count >= LOGIN_GLOBAL_MAX_FAILURES
        last_attempt = ip_last_attempt if locked_by_ip else global_last_attempt
        if (locked_by_ip or locked_globally) and last_attempt is not None:
            unlock_at = last_attempt + timedelta(minutes=LOGIN_LOCK_MINUTES)
            retry_after = max(1, int((unlock_at - datetime.now(timezone.utc)).total_seconds()))
            raise HTTPException(
                status_code=429,
                detail=f"บัญชีถูกล็อกชั่วคราว กรุณารอ {LOGIN_LOCK_MINUTES} นาทีแล้วลองใหม่",
                headers={"Retry-After": str(retry_after)},
            )

    def record_login_failure(self, username, ip_address):
        with self.db.transaction() as cursor:
            cursor.execute(
                "INSERT INTO public.login_failures (username, ip_address) VALUES (%s, %s)",
                (username, ip_address),
            )
            cursor.execute("DELETE FROM public.login_failures WHERE attempted_at < NOW() - INTERVAL '1 day'")

    def clear_login_failures(self, username, ip_address):
        self.db.execute("DELETE FROM public.login_failures WHERE LOWER(username) = LOWER(%s)", (username,))

    def authenticate(self, username, password):
        data, columns = self.db.fetch(
            """
            SELECT
                users.id,
                users.username,
                users.password_hash,
                users.full_name,
                users.email,
                roles.code AS role,
                users.can_approve_payroll,
                users.can_review_payroll,
                users.must_change_password,
                employees.department_id,
                departments.name AS department_name
            FROM public.users users
            JOIN public.roles roles ON roles.id = users.role_id
            LEFT JOIN public.employees employees ON employees.id = users.employee_id
            LEFT JOIN public.departments departments ON departments.id = employees.department_id
            WHERE LOWER(users.username) = LOWER(%s)
              AND users.is_active = TRUE
            """,
            (username,)
        )
        if not data:
            bcrypt.checkpw(password.encode("utf-8"), _DUMMY_PASSWORD_HASH)
            return None

        user = dict(zip(columns, data[0]))
        if not bcrypt.checkpw(password.encode("utf-8"), user["password_hash"].encode("utf-8")):
            return None
        user.pop("password_hash")
        return user

    @staticmethod
    def device_label(user_agent):
        value = (user_agent or "").lower()
        browser = "Edge" if "edg/" in value else "Chrome" if "chrome" in value else "Safari" if "safari" in value else "Firefox" if "firefox" in value else "Browser"
        device = "iPhone" if "iphone" in value else "iPad" if "ipad" in value else "Android" if "android" in value else "Mac" if "mac os" in value or "macintosh" in value else "Windows" if "windows" in value else "อุปกรณ์"
        return f"{browser} บน {device}"

    def start_session(self, user, ip_address=None, user_agent=None, replace_session_id=None):
        """Create one of at most two active sessions, optionally replacing one."""
        session_id = str(uuid4())
        with self.db.transaction() as cursor:
            cursor.execute("SELECT id FROM public.users WHERE id = %s FOR UPDATE", (user["id"],))
            cursor.execute(
                "UPDATE public.user_sessions SET revoked_at = NOW() WHERE user_id = %s AND revoked_at IS NULL AND created_at < NOW() - (%s * INTERVAL '1 hour')",
                (user["id"], TOKEN_LIFETIME_HOURS),
            )
            if replace_session_id:
                cursor.execute(
                    "UPDATE public.user_sessions SET revoked_at = NOW() WHERE session_id = %s AND user_id = %s AND revoked_at IS NULL RETURNING session_id",
                    (replace_session_id, user["id"]),
                )
                if cursor.fetchone() is None:
                    raise ValueError("ไม่พบอุปกรณ์ที่เลือก หรืออุปกรณ์นั้นออกจากระบบแล้ว")
            cursor.execute(
                """SELECT session_id::text, device_label, ip_address, created_at, last_seen_at
                     FROM public.user_sessions
                    WHERE user_id = %s AND revoked_at IS NULL
                    ORDER BY created_at DESC""",
                (user["id"],),
            )
            active_sessions = cursor.fetchall()
            if len(active_sessions) >= 2:
                raise SessionLimitError([
                    {"session_id": row[0], "device_label": row[1], "ip_address": str(row[2] or ""), "created_at": row[3].isoformat(), "last_seen_at": row[4].isoformat()}
                    for row in active_sessions
                ])
            cursor.execute(
                """INSERT INTO public.user_sessions
                       (session_id, user_id, ip_address, user_agent, device_label)
                     VALUES (%s, %s, %s, %s, %s)""",
                (session_id, user["id"], ip_address, (user_agent or "")[:1000], self.device_label(user_agent)),
            )
            cursor.execute("UPDATE public.users SET current_session_id = %s WHERE id = %s", (session_id, user["id"]))
        return session_id

    def create_token(self, user, session_id):
        now = datetime.now(timezone.utc)
        payload = {
            "sub": str(user["id"]),
            "username": user["username"],
            "role": user["role"],
            "department_id": user["department_id"],
            "sid": session_id,
            "iat": now,
            "exp": now + timedelta(hours=TOKEN_LIFETIME_HOURS)
        }
        return jwt.encode(payload, self.secret, algorithm=TOKEN_ALGORITHM)

    def end_session(self, user_id, session_id):
        with self.db.transaction() as cursor:
            cursor.execute("UPDATE public.user_sessions SET revoked_at = NOW() WHERE user_id = %s AND session_id = %s", (user_id, session_id))
            cursor.execute("UPDATE public.users SET current_session_id = NULL WHERE id = %s AND current_session_id = %s", (user_id, session_id))

    def list_sessions(self, user_id, current_session_id=None):
        data, columns = self.db.fetch(
            """SELECT session_id::text, device_label, ip_address, created_at, last_seen_at
                 FROM public.user_sessions
                WHERE user_id = %s AND revoked_at IS NULL
                ORDER BY created_at DESC""",
            (user_id,),
        )
        return [
            {
                **dict(zip(columns, row)),
                "ip_address": str(row[2] or ""),
                "created_at": row[3].isoformat(),
                "last_seen_at": row[4].isoformat(),
                "is_current": str(row[0]) == str(current_session_id),
            }
            for row in data
        ]

    def revoke_session(self, user_id, session_id):
        with self.db.transaction() as cursor:
            cursor.execute(
                "UPDATE public.user_sessions SET revoked_at = NOW() WHERE user_id = %s AND session_id = %s AND revoked_at IS NULL RETURNING session_id",
                (user_id, session_id),
            )
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบอุปกรณ์ที่เข้าสู่ระบบ")

    def decode_token(self, token):
        try:
            return jwt.decode(token, self.secret, algorithms=[TOKEN_ALGORITHM])
        except jwt.PyJWTError as error:
            raise HTTPException(status_code=401, detail="โทเคนไม่ถูกต้องหรือหมดอายุ") from error

    def current_user(self, credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme)):
        if credentials is None:
            raise HTTPException(status_code=401, detail="กรุณาเข้าสู่ระบบ")
        claims = self.decode_token(credentials.credentials)
        data, columns = self.db.fetch(
            """
            SELECT
                users.id,
                users.username,
                users.full_name,
                users.email,
                roles.code AS role,
                users.can_approve_payroll,
                users.can_review_payroll,
                users.must_change_password,
                employees.department_id,
                departments.name AS department_name
            FROM public.users users
            JOIN public.roles roles ON roles.id = users.role_id
            LEFT JOIN public.employees employees ON employees.id = users.employee_id
            LEFT JOIN public.departments departments ON departments.id = employees.department_id
            WHERE users.id = %s
              AND users.is_active = TRUE
            """,
            (int(claims["sub"]),)
        )
        if not data:
            raise HTTPException(status_code=401, detail="ไม่พบบัญชีผู้ใช้ที่เปิดใช้งาน")
        user = dict(zip(columns, data[0]))
        token_session_id = str(claims.get("sid") or "")
        session_rows, _ = self.db.fetch(
            "SELECT session_id::text FROM public.user_sessions WHERE user_id = %s AND session_id = %s AND revoked_at IS NULL AND created_at > NOW() - (%s * INTERVAL '1 hour')",
            (user["id"], token_session_id or None, TOKEN_LIFETIME_HOURS),
        )
        if not token_session_id or not session_rows or not hmac.compare_digest(token_session_id, str(session_rows[0][0])):
            raise HTTPException(
                status_code=401,
                detail={"code": "SESSION_REPLACED", "message": "บัญชีนี้เข้าสู่ระบบจากอุปกรณ์อื่นแล้ว"},
            )
        return user

    def list_users(self):
        data, columns = self.db.fetch(
            """
            SELECT users.id, users.username, users.full_name, users.email, users.employee_id,
                   users.is_active, users.created_at, roles.code AS role,
                   users.can_approve_payroll,
                   employee.employee_code, employee.first_name, employee.last_name,
                   department.name AS department_name,
                   request.id AS access_request_id
            FROM public.users users
            JOIN public.roles roles ON roles.id = users.role_id
            LEFT JOIN public.employees employee ON employee.id = users.employee_id
            LEFT JOIN public.departments department ON department.id = employee.department_id
            LEFT JOIN public.access_requests request ON request.employee_id = users.employee_id
            ORDER BY users.username
            """
        )
        return [dict(zip(columns, row)) for row in data]

    def create_user(self, username, temporary_password, employee_id, role_code, can_approve_payroll=False):
        password_hash = bcrypt.hashpw(temporary_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        with self.db.transaction() as cursor:
            cursor.execute("SELECT id, prefix, first_name, last_name, email FROM public.employees WHERE id = %s", (employee_id,))
            employee = cursor.fetchone()
            if employee is None:
                raise ValueError("ไม่พบข้อมูลพนักงานที่เลือก")
            cursor.execute("SELECT id FROM public.roles WHERE code = %s", (role_code,))
            role = cursor.fetchone()
            if role is None:
                raise ValueError("ไม่พบสิทธิ์ผู้ใช้งาน")
            if role_code == "reviewer":
                self._ensure_no_other_reviewer(cursor)
            cursor.execute("SELECT id FROM public.users WHERE employee_id = %s", (employee_id,))
            if cursor.fetchone() is not None:
                raise ValueError("พนักงานคนนี้มีบัญชีผู้ใช้งานแล้ว")
            full_name = f"{employee[1] or ''}{employee[2]} {employee[3]}".strip()
            cursor.execute(
                """INSERT INTO public.users (username, password_hash, full_name, email, role_id, employee_id, is_active, can_approve_payroll, can_review_payroll, must_change_password, created_at)
                   VALUES (%s, %s, %s, %s, %s, %s, TRUE, %s, %s, TRUE, NOW()) RETURNING id""",
                (username, password_hash, full_name, employee[4], role[0], employee_id, bool(can_approve_payroll and role_code == "admin"), role_code == "reviewer"),
            )
            return cursor.fetchone()[0]

    def update_payroll_approval_permission(self, user_id, enabled):
        with self.db.transaction() as cursor:
            cursor.execute(
                """SELECT roles.code, users.can_review_payroll
                   FROM public.users users
                   JOIN public.roles roles ON roles.id = users.role_id
                   WHERE users.id = %s
                   FOR UPDATE""",
                (user_id,),
            )
            record = cursor.fetchone()
            if record is None:
                raise ValueError("ไม่พบบัญชีผู้ใช้")
            if enabled and record[1]:
                raise ValueError("ผู้ตรวจสอบรับสิทธิ์อนุมัติเงินเดือนด้วยไม่ได้")
            if enabled and record[0] != "admin":
                raise ValueError("กำหนดสิทธิ์อนุมัติเพิ่มเติมได้เฉพาะบัญชีแอดมิน")
            cursor.execute(
                "UPDATE public.users SET can_approve_payroll = %s WHERE id = %s",
                (bool(enabled), user_id),
            )

    @staticmethod
    def _ensure_no_other_reviewer(cursor, user_id=0):
        """Exactly one active account may review. Locking the role row serialises changes."""
        cursor.execute("SELECT id FROM public.roles WHERE code = 'reviewer' FOR UPDATE")
        cursor.execute("SELECT 1 FROM public.users WHERE can_review_payroll = TRUE AND is_active = TRUE AND id <> %s", (user_id,))
        if cursor.fetchone() is not None:
            raise ValueError("มีบัญชีผู้ตรวจสอบอยู่แล้ว")

    def assign_reviewer(self, user_id):
        """Add the review right to an existing account; its role and login stay as they are."""
        with self.db.transaction() as cursor:
            cursor.execute(
                """SELECT users.id, users.employee_id, roles.code, users.can_approve_payroll
                   FROM public.users users
                   JOIN public.roles roles ON roles.id = users.role_id
                   WHERE users.id = %s
                   FOR UPDATE OF users""",
                (user_id,),
            )
            target = cursor.fetchone()
            if target is None or target[1] is None:
                raise ValueError("ต้องเลือกบัญชีที่เชื่อมกับข้อมูลพนักงาน")
            if target[2] == "director" or target[3]:
                raise ValueError("บัญชีที่มีสิทธิ์อนุมัติเงินเดือนเป็นผู้ตรวจสอบไม่ได้")
            self._ensure_no_other_reviewer(cursor, user_id)
            cursor.execute("UPDATE public.users SET can_review_payroll = TRUE WHERE id = %s", (user_id,))
            cursor.execute("UPDATE public.user_sessions SET revoked_at = NOW() WHERE user_id = %s", (user_id,))

    def revoke_reviewer(self, user_id):
        with self.db.transaction() as cursor:
            cursor.execute(
                """SELECT roles.code
                   FROM public.users users
                   JOIN public.roles roles ON roles.id = users.role_id
                   WHERE users.id = %s
                   FOR UPDATE OF users""",
                (user_id,),
            )
            record = cursor.fetchone()
            if record is None:
                raise ValueError("ไม่พบบัญชีผู้ใช้")
            if record[0] == "reviewer":
                raise ValueError("บัญชีนี้เป็นบัญชีผู้ตรวจสอบโดยเฉพาะ หากต้องการเปลี่ยนคน ให้ปิดการใช้งานบัญชีนี้")
            cursor.execute("UPDATE public.users SET can_review_payroll = FALSE WHERE id = %s", (user_id,))
            cursor.execute("UPDATE public.user_sessions SET revoked_at = NOW() WHERE user_id = %s", (user_id,))

    def reset_password(self, user_id, temporary_password):
        password_hash = bcrypt.hashpw(temporary_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        with self.db.transaction() as cursor:
            cursor.execute("UPDATE public.users SET password_hash = %s, must_change_password = TRUE WHERE id = %s RETURNING id", (password_hash, user_id))
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบบัญชีผู้ใช้")

    def delete_user_and_employee(self, user_id, actor_user_id):
        """Permanently erase an account and every record owned by that employee."""
        if user_id == actor_user_id:
            raise ValueError("ไม่สามารถลบบัญชีที่กำลังเข้าสู่ระบบอยู่ได้")
        with self.db.transaction() as cursor:
            cursor.execute("SELECT employee_id, username FROM public.users WHERE id = %s FOR UPDATE", (user_id,))
            account = cursor.fetchone()
            if account is None:
                raise ValueError("ไม่พบบัญชีผู้ใช้")
            employee_id, username = account
            # Delete dependent payroll records first.  This action is intentionally
            # irreversible and is only exposed to an administrator via confirmation.
            if employee_id is not None:
                cursor.execute("DELETE FROM public.payroll_item_lines WHERE payroll_item_id IN (SELECT id FROM public.payroll_items WHERE employee_id = %s)", (employee_id,))
                cursor.execute("DELETE FROM public.payroll_items WHERE employee_id = %s", (employee_id,))
                cursor.execute("DELETE FROM public.payroll_batch_employee_exclusions WHERE employee_id = %s", (employee_id,))
                cursor.execute("DELETE FROM public.user_invites WHERE id IN (SELECT invite_id FROM public.access_requests WHERE employee_id = %s)", (employee_id,))
                cursor.execute("DELETE FROM public.access_requests WHERE employee_id = %s", (employee_id,))
            cursor.execute("DELETE FROM public.login_failures WHERE username = %s", (username,))
            # Clear every ownership/audit reference to the account.  Payroll
            # periods and batches are shared department records, so deleting the
            # account removes only its attribution, never other staff's payroll.
            cursor.execute("UPDATE public.access_requests SET reviewed_by_id = NULL WHERE reviewed_by_id = %s", (user_id,))
            cursor.execute("UPDATE public.user_invites SET created_by_id = NULL WHERE created_by_id = %s", (user_id,))
            cursor.execute("UPDATE public.payroll_department_batches SET submitted_by_id = NULL WHERE submitted_by_id = %s", (user_id,))
            cursor.execute("UPDATE public.payroll_department_batches SET approved_by_id = NULL WHERE approved_by_id = %s", (user_id,))
            cursor.execute("UPDATE public.payroll_periods SET created_by_id = NULL WHERE created_by_id = %s", (user_id,))
            cursor.execute("UPDATE public.payroll_periods SET approved_by_id = NULL WHERE approved_by_id = %s", (user_id,))
            cursor.execute("UPDATE public.salary_history SET created_by_id = NULL WHERE created_by_id = %s", (user_id,))
            cursor.execute("DELETE FROM public.users WHERE id = %s", (user_id,))
            if employee_id is not None:
                cursor.execute("DELETE FROM public.employees WHERE id = %s", (employee_id,))
            return username

    def deactivate_user(self, user_id, actor_user_id):
        if user_id == actor_user_id:
            raise ValueError("ไม่สามารถปิดการใช้งานบัญชีที่กำลังเข้าสู่ระบบอยู่ได้")
        with self.db.transaction() as cursor:
            cursor.execute("UPDATE public.users SET is_active = FALSE WHERE id = %s RETURNING username", (user_id,))
            record = cursor.fetchone()
            if record is None:
                raise ValueError("ไม่พบบัญชีผู้ใช้")
            return record[0]

    def activate_user(self, user_id):
        with self.db.transaction() as cursor:
            cursor.execute("SELECT can_review_payroll FROM public.users WHERE id = %s", (user_id,))
            account = cursor.fetchone()
            if account and account[0]:
                self._ensure_no_other_reviewer(cursor, user_id)
            cursor.execute("UPDATE public.users SET is_active = TRUE WHERE id = %s RETURNING username", (user_id,))
            record = cursor.fetchone()
            if record is None:
                raise ValueError("ไม่พบบัญชีผู้ใช้")
            return record[0]

    def change_password(self, user_id, current_password, new_password):
        with self.db.transaction() as cursor:
            cursor.execute("SELECT password_hash FROM public.users WHERE id = %s AND is_active = TRUE", (user_id,))
            record = cursor.fetchone()
            if record is None or not bcrypt.checkpw(current_password.encode("utf-8"), record[0].encode("utf-8")):
                raise ValueError("รหัสผ่านปัจจุบันไม่ถูกต้อง")
            if new_password == current_password:
                raise ValueError("รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านปัจจุบัน")
            password_hash = bcrypt.hashpw(new_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
            cursor.execute("UPDATE public.users SET password_hash = %s, must_change_password = FALSE WHERE id = %s", (password_hash, user_id))

    def change_username(self, user_id, username):
        with self.db.transaction() as cursor:
            cursor.execute("UPDATE public.users SET username = %s WHERE id = %s RETURNING id", (username, user_id))
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบบัญชีผู้ใช้")
            # Existing JWTs contain the old username for audit attribution.
            cursor.execute("UPDATE public.user_sessions SET revoked_at = NOW() WHERE user_id = %s", (user_id,))

    def create_invite(self, email, role, actor_id):
        return self.create_invites(email, role, actor_id, 1)[0]

    def create_invites(self, email, role, actor_id, quantity=1):
        normalized_email = (email or "").lower().strip()
        tokens = [secrets.token_urlsafe(32) for _ in range(quantity)]
        with self.db.transaction() as cursor:
            cursor.executemany(
                "INSERT INTO public.user_invites (token_hash,email,requested_role,expires_at,created_by_id) VALUES (%s,%s,%s,NOW()+INTERVAL '14 days',%s)",
                [(hashlib.sha256(token.encode()).hexdigest(), normalized_email, role, actor_id) for token in tokens],
            )
        return tokens

    def validate_invite(self, token):
        data, cols = self.db.fetch("SELECT id,email,requested_role,expires_at FROM public.user_invites WHERE token_hash=%s AND used_at IS NULL AND expires_at>NOW()", (hashlib.sha256(token.encode()).hexdigest(),))
        if not data: raise ValueError("ลิงก์เชิญไม่ถูกต้อง หมดอายุ หรือถูกใช้แล้ว")
        return dict(zip(cols,data[0]))

    def submit_access_request(self, token, username, password, employee_data, position_name=None, organization_name=None):
        password_hash = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        with self.db.transaction() as cursor:
            # Re-check (and lock) the invite inside the transaction instead of
            # trusting the earlier unlocked validate_invite() read. Without
            # FOR UPDATE here, two submissions for the same invite (a
            # double-click, a retried request after a dropped response, or a
            # second manual attempt after the UI showed an error) can both
            # pass the "not used yet" check before either commits, and both
            # end up inserting an access_requests row -- which is exactly how
            # duplicate applicant data was getting into the database even
            # though the user was shown a failure/"already used" message.
            # SELECT ... FOR UPDATE on a WHERE clause over a mutable column
            # (used_at) makes the second request block until the first
            # transaction commits, then re-evaluate the condition against the
            # now-current row, so it correctly sees the invite as used.
            cursor.execute(
                """SELECT id, email, requested_role
                     FROM public.user_invites
                    WHERE token_hash = %s AND used_at IS NULL AND expires_at > NOW()
                    FOR UPDATE""",
                (token_hash,),
            )
            invite_row = cursor.fetchone()
            if invite_row is None:
                raise ValueError("ลิงก์เชิญไม่ถูกต้อง หมดอายุ หรือถูกใช้แล้ว")
            invite = {"id": invite_row[0], "email": invite_row[1], "requested_role": invite_row[2]}
            if invite["email"] and (employee_data.get("email") or "").strip().lower() != invite["email"]:
                raise ValueError("อีเมลต้องตรงกับอีเมลที่ได้รับคำเชิญ")
            if position_name and position_name.strip():
                normalized_position = " ".join(position_name.split())
                cursor.execute("SELECT id FROM public.positions WHERE LOWER(BTRIM(name)) = LOWER(BTRIM(%s)) LIMIT 1", (normalized_position,))
                position = cursor.fetchone()
                if position is None:
                    cursor.execute(
                        """INSERT INTO public.positions (code, name, level, is_active)
                           VALUES ('POS-' || UPPER(SUBSTRING(MD5(%s || CLOCK_TIMESTAMP()::TEXT), 1, 12)), %s, NULL, TRUE)
                           RETURNING id""",
                        (normalized_position, normalized_position),
                    )
                    position = cursor.fetchone()
                employee_data["position_id"] = position[0]
            if organization_name and organization_name.strip():
                normalized_organization = " ".join(organization_name.split())
                cursor.execute("SELECT id FROM public.organizations WHERE LOWER(BTRIM(name)) = LOWER(BTRIM(%s)) LIMIT 1", (normalized_organization,))
                organization = cursor.fetchone()
                if organization is None:
                    cursor.execute("INSERT INTO public.organizations (name, is_active) VALUES (%s, TRUE) RETURNING id", (normalized_organization,))
                    organization = cursor.fetchone()
                employee_data["organization_id"] = organization[0]
            cursor.execute("SELECT id FROM public.users WHERE username = %s", (username,))
            if cursor.fetchone() is not None:
                raise ValueError("ชื่อผู้ใช้นี้ถูกใช้แล้ว")
            # A rejected request is not an account.  Remove its consumed invite
            # and request so the applicant may correct the form and apply again
            # with the same username.
            cursor.execute("SELECT id, invite_id, status FROM public.access_requests WHERE username = %s FOR UPDATE", (username,))
            previous_request = cursor.fetchone()
            if previous_request is not None:
                if previous_request[2] != "REJECTED":
                    raise ValueError("ชื่อผู้ใช้นี้มีคำขอที่กำลังดำเนินการอยู่")
                cursor.execute("DELETE FROM public.user_invites WHERE id = %s", (previous_request[1],))
            # Kept as a defense-in-depth check: with the invite now locked
            # above, this should never find a row, but it costs nothing and
            # guards against any other code path that might reuse an
            # invite_id.
            cursor.execute("SELECT id FROM public.access_requests WHERE invite_id = %s", (invite["id"],))
            if cursor.fetchone() is not None:
                raise ValueError("คำเชิญนี้ถูกส่งข้อมูลแล้ว")
            cursor.execute(
                """INSERT INTO public.access_requests
                   (invite_id, username, password_hash, requested_role, employee_data)
                   VALUES (%s, %s, %s, %s, %s::jsonb)""",
                (invite["id"], username.strip(), password_hash, invite["requested_role"], __import__("json").dumps(employee_data, default=str)),
            )
            cursor.execute("UPDATE public.user_invites SET used_at = NOW() WHERE id = %s", (invite["id"],))

    def approve_access_request_with_employee(self, request_id, actor_id, actual_role):
        """Create/update the employee, account and request status atomically."""
        with self.db.transaction() as cursor:
            cursor.execute(
                """SELECT username, password_hash, status, employee_data
                   FROM public.access_requests WHERE id = %s FOR UPDATE""",
                (request_id,),
            )
            request = cursor.fetchone()
            if request is None or request[2] != "PENDING":
                raise ValueError("ไม่พบคำขอที่รออนุมัติ")
            username, password_hash, _, employee = request
            cursor.execute("SELECT id FROM public.users WHERE username = %s", (username,))
            if cursor.fetchone() is not None:
                raise ValueError("ชื่อผู้ใช้นี้ถูกใช้แล้ว")
            cursor.execute("SELECT id FROM public.roles WHERE code = %s", (actual_role,))
            role = cursor.fetchone()
            if role is None:
                raise ValueError("ไม่พบสิทธิ์ผู้ใช้งาน")

            for table, key in (("departments", "department_id"), ("positions", "position_id"), ("organizations", "organization_id")):
                reference_id = employee.get(key)
                if reference_id is not None:
                    cursor.execute(f"SELECT id FROM public.{table} WHERE id = %s AND is_active = TRUE", (reference_id,))
                    if cursor.fetchone() is None:
                        raise ValueError("ข้อมูลฝ่าย ตำแหน่ง หรือหน่วยงานที่เลือกไม่สามารถใช้งานได้")

            cursor.execute(
                """SELECT employee.id, linked_user.id
                   FROM public.employees employee
                   LEFT JOIN public.users linked_user ON linked_user.employee_id = employee.id
                   WHERE employee.national_id = %s
                   ORDER BY employee.id DESC FOR UPDATE OF employee""",
                ((employee.get("national_id") or "").strip(),),
            )
            existing = cursor.fetchone()
            if existing and existing[1] is not None:
                raise ValueError("เลขประจำตัวประชาชนนี้มีบัญชีผู้ใช้แล้ว")

            salary = employee.get("base_salary")
            if salary is None or float(salary) <= 0:
                raise ValueError("ฐานเงินเดือนต้องมากกว่า 0 กรุณาตรวจสอบข้อมูลคำขอสมัคร")
            values = (
                (employee.get("national_id") or "").strip(), employee.get("prefix"),
                (employee.get("first_name") or "").strip(), (employee.get("last_name") or "").strip(),
                employee.get("department_id"), employee.get("organization_id"), employee.get("position_id"),
                employee.get("employee_type"), employee.get("employee_type_other"), employee.get("status") or "ACTIVE",
                employee.get("birth_date"), employee.get("start_date"), employee.get("end_date"),
                employee.get("email"), employee.get("phone"), employee.get("bank_name"),
                employee.get("bank_account_no"), salary,
            )
            if existing:
                employee_id = existing[0]
                cursor.execute(
                    """UPDATE public.employees SET national_id=%s, prefix=%s, first_name=%s, last_name=%s,
                              department_id=%s, organization_id=%s, position_id=%s, employee_type=%s,
                              employee_type_other=%s, status=%s, birth_date=%s, start_date=%s, end_date=%s,
                              email=%s, phone=%s, bank_name=%s, bank_account_no=%s, base_salary=%s
                       WHERE id=%s""",
                    (*values, employee_id),
                )
            else:
                technical_code = (employee.get("employee_code") or "").strip() or f"SYS-{uuid4().hex[:24].upper()}"
                cursor.execute(
                    """INSERT INTO public.employees
                       (employee_code,national_id,prefix,first_name,last_name,department_id,organization_id,position_id,
                        employee_type,employee_type_other,status,birth_date,start_date,end_date,email,phone,bank_name,
                        bank_account_no,base_salary)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                    (technical_code, *values),
                )
                employee_id = cursor.fetchone()[0]

            full_name = f"{employee.get('prefix') or ''}{employee.get('first_name') or ''} {employee.get('last_name') or ''}".strip()
            cursor.execute(
                """INSERT INTO public.users (username,password_hash,full_name,email,role_id,employee_id,is_active,created_at)
                   VALUES (%s,%s,%s,%s,%s,%s,TRUE,NOW())""",
                (username, password_hash, full_name, employee.get("email"), role[0], employee_id),
            )
            cursor.execute(
                """UPDATE public.access_requests SET status='APPROVED', employee_id=%s,
                          reviewed_by_id=%s, reviewed_at=NOW() WHERE id=%s""",
                (employee_id, actor_id, request_id),
            )
            return employee_id

    def list_access_requests(self):
        data, cols = self.db.fetch(
            """SELECT request.id, request.username, request.requested_role, request.status,
                      request.employee_data, request.created_at,
                      COALESCE(NULLIF(invite.email, ''), request.employee_data->>'email') AS invited_email
                 FROM public.access_requests request
                 JOIN public.user_invites invite ON invite.id = request.invite_id
                ORDER BY request.created_at DESC"""
        )
        return [dict(zip(cols, row)) for row in data]

    def approve_access_request(self, request_id, employee_id, actor_id, actual_role):
        with self.db.transaction() as cursor:
            cursor.execute("SELECT username, password_hash, status FROM public.access_requests WHERE id = %s FOR UPDATE", (request_id,))
            request = cursor.fetchone()
            if request is None or request[2] != "PENDING":
                raise ValueError("ไม่พบคำขอที่รออนุมัติ")
            cursor.execute("SELECT id, prefix, first_name, last_name, email FROM public.employees WHERE id = %s", (employee_id,))
            employee = cursor.fetchone()
            if employee is None:
                raise ValueError("ไม่พบพนักงานที่ตรวจสอบแล้ว")
            cursor.execute("SELECT id FROM public.users WHERE employee_id = %s OR username = %s", (employee_id, request[0]))
            if cursor.fetchone() is not None:
                raise ValueError("พนักงานหรือชื่อผู้ใช้นี้มีบัญชีแล้ว")
            cursor.execute("SELECT id FROM public.roles WHERE code = %s", (actual_role,))
            role = cursor.fetchone()
            if role is None:
                raise ValueError("ไม่พบสิทธิ์ผู้ใช้งาน")
            full_name = f"{employee[1] or ''}{employee[2]} {employee[3]}".strip()
            cursor.execute(
                """INSERT INTO public.users (username, password_hash, full_name, email, role_id, employee_id, is_active, created_at)
                   VALUES (%s, %s, %s, %s, %s, %s, TRUE, NOW())""",
                (request[0], request[1], full_name, employee[4], role[0], employee_id),
            )
            cursor.execute("UPDATE public.access_requests SET status = 'APPROVED', employee_id = %s, reviewed_by_id = %s, reviewed_at = NOW() WHERE id = %s", (employee_id, actor_id, request_id))

    def find_unlinked_employee(self, employee_code, national_id):
        """Return an employee left by an interrupted approval, if it is safe to reuse."""
        data, columns = self.db.fetch(
            """SELECT employee.id, linked_user.id AS user_id
               FROM public.employees employee
               LEFT JOIN public.users linked_user ON linked_user.employee_id = employee.id
               WHERE employee.national_id = %s
               ORDER BY employee.id DESC""",
            (national_id.strip(),),
        )
        if not data:
            return None
        records = [dict(zip(columns, row)) for row in data]
        if any(record["user_id"] is not None for record in records):
            raise ValueError("เลขประจำตัวประชาชนนี้มีบัญชีผู้ใช้แล้ว")
        return records[0]["id"]

    def ensure_username_available(self, username):
        data, _ = self.db.fetch("SELECT id FROM public.users WHERE username = %s", (username.strip(),))
        if data:
            raise ValueError("ชื่อผู้ใช้นี้ถูกใช้แล้ว")

    def reject_access_request(self, request_id, actor_id, reason=None):
        with self.db.transaction() as cursor:
            cursor.execute(
                """SELECT invite_id FROM public.access_requests
                   WHERE id = %s AND status = 'PENDING'
                   FOR UPDATE""",
                (request_id,),
            )
            record = cursor.fetchone()
            if record is None:
                raise ValueError("ไม่พบคำขอที่รอพิจารณา")
            # Deleting the invite cascades to access_requests.  The rejected
            # applicant leaves no personal data, username, or password vault.
            cursor.execute("DELETE FROM public.user_invites WHERE id = %s", (record[0],))


auth_service = AuthService()


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme)
):
    user = auth_service.current_user(credentials)
    if user.get("must_change_password") and request.url.path not in {
        "/api/auth/me", "/api/auth/change-password", "/api/auth/logout"
    }:
        raise HTTPException(status_code=403, detail="กรุณาเปลี่ยนรหัสผ่านชั่วคราวก่อนใช้งาน")
    return user
