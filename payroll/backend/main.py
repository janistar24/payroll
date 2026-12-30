import os
import time
import uuid
import logging
import json
import csv
import io
import re
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field, field_validator, model_validator

from DBHelper import DBHelper
from departments import Departments
from employees import Employees
from positions import Positions
from organizations import Organizations
from payroll_reports import receipts_summary
from payroll_periods import Payroll_periods
from payroll_items import PayrollItems
from payroll_department_batches import PayrollDepartmentBatches
from pay_item_types import PayItemTypes
from payroll_workflow import PayrollWorkflow, StalePayrollVersionError
from schema_checks import validate_required_schema
from email_service import PayslipEmailService
from auth import SessionLimitError, auth_service, get_current_user
from audit import AuditLogger, request_audit_context

app = FastAPI(
    title="Payroll API",
    version="1.0.0",
)

db = DBHelper()
departments_service = Departments()
employees_service = Employees()
positions_service = Positions()
organizations_service = Organizations()
payroll_periods_service = Payroll_periods()
payroll_items_service = PayrollItems()
payroll_department_batches_service = PayrollDepartmentBatches()
pay_item_types_service = PayItemTypes()
payroll_workflow_service = PayrollWorkflow()
payslip_email_service = PayslipEmailService()
audit_logger = AuditLogger()
access_log_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="access-log")
log_retention_days = max(90, min(int(os.getenv("LOG_RETENTION_DAYS", "90")), 730))
bangkok_timezone = timezone(timedelta(hours=7))
access_log_polling_paths = {"/api/auth/me", "/api/payroll-sync-version", "/api/announcements"}
environment = os.getenv("APP_ENV", "development").lower()
release_id = os.getenv("RAILWAY_GIT_COMMIT_SHA", "").strip() or str(uuid.uuid4())
server_started_at = datetime.now(timezone.utc)
allowed_origins = [origin.strip() for origin in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if origin.strip()]
trusted_hosts = [host.strip() for host in os.getenv("TRUSTED_HOSTS", "localhost,127.0.0.1").split(",") if host.strip()]
trusted_proxy_ips = {ip.strip() for ip in os.getenv("TRUSTED_PROXY_IPS", "127.0.0.1,::1").split(",") if ip.strip()}

# Railway calls the health endpoint through the service's generated internal
# hostname. Add only this deployment's exact generated hostnames; do not open
# TrustedHostMiddleware to every host.
railway_public_domain = os.getenv("RAILWAY_PUBLIC_DOMAIN", "").strip()
railway_private_domain = os.getenv("RAILWAY_PRIVATE_DOMAIN", "").strip()
railway_service_name = os.getenv("RAILWAY_SERVICE_NAME", "").strip()
for railway_host in (
    "healthcheck.railway.app",
    railway_public_domain,
    railway_private_domain,
    f"{railway_service_name}.railway.internal" if railway_service_name else "",
):
    if railway_host and railway_host not in trusted_hosts:
        trusted_hosts.append(railway_host)

if environment == "production" and (not os.getenv("JWT_SECRET") or not os.getenv("ALLOWED_ORIGINS") or not os.getenv("TRUSTED_HOSTS")):
    raise RuntimeError("production ต้องกำหนด JWT_SECRET, ALLOWED_ORIGINS และ TRUSTED_HOSTS")

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Idempotency-Key"],
)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=trusted_hosts)


def _client_ip(request: Request) -> str:
    """Trust forwarding headers only when the direct peer is our proxy."""
    peer = request.client.host if request.client else "unknown"
    if peer in trusted_proxy_ips:
        forwarded = request.headers.get("x-forwarded-for", "").split(",", 1)[0].strip()
        if forwarded:
            return forwarded[:64]
    return peer[:64]


def _safe_log_path(path: str) -> str:
    """Keep useful routes without retaining invitation secrets in traffic logs."""
    path = re.sub(r"^(/api/invites/)[^/]+", r"\1:token", path)
    return path[:500]


def _request_actor(request: Request):
    actor = getattr(request.state, "audit_actor", None)
    if actor:
        return actor
    authorization = request.headers.get("authorization", "")
    if authorization.lower().startswith("bearer "):
        try:
            claims = auth_service.decode_token(authorization.split(" ", 1)[1])
            return {
                "id": int(claims["sub"]),
                "username": str(claims.get("username") or "")[:100] or None,
                "role": str(claims.get("role") or "")[:30] or None,
            }
        except Exception:
            return None
    return None


@app.middleware("http")
async def prevent_duplicate_mutations(request: Request, call_next):
    """Return the first result when a mutation is retried with the same request id."""
    request_id = request.headers.get("X-Idempotency-Key", "").strip()
    if request.method not in {"POST", "PUT", "PATCH", "DELETE"} or not request_id:
        return await call_next(request)
    try:
        uuid.UUID(request_id)
    except ValueError:
        return JSONResponse(status_code=400, content={"detail": "เลขอ้างอิงคำขอไม่ถูกต้อง"})

    operation_type = f"{request.method} {request.url.path}"[:50]
    try:
        with db.transaction() as cursor:
            cursor.execute(
                """INSERT INTO public.operation_requests(request_id, operation_type, status)
                   VALUES (%s, %s, 'PROCESSING')
                   ON CONFLICT (request_id) DO NOTHING
                   RETURNING request_id""",
                (request_id, operation_type),
            )
            claimed = cursor.fetchone() is not None
            if not claimed:
                cursor.execute(
                    "SELECT operation_type, status, result_data FROM public.operation_requests WHERE request_id=%s",
                    (request_id,),
                )
                existing = cursor.fetchone()
                if existing and existing[0] != operation_type:
                    return JSONResponse(status_code=409, content={"detail": "เลขอ้างอิงนี้ถูกใช้กับคำสั่งอื่นแล้ว"})
                if existing and existing[1] == "SUCCESS" and existing[2] is not None:
                    saved = existing[2]
                    status_code = int(saved.pop("_http_status", 200)) if isinstance(saved, dict) else 200
                    return JSONResponse(status_code=status_code, content=saved)
                if existing and existing[1] == "PROCESSING":
                    return JSONResponse(status_code=409, content={"detail": "คำขอนี้กำลังดำเนินการ กรุณารอสักครู่แล้วตรวจสอบอีกครั้ง", "request_id": request_id})
                cursor.execute(
                    "UPDATE public.operation_requests SET status='PROCESSING', result_data=NULL WHERE request_id=%s",
                    (request_id,),
                )
    except psycopg.errors.UndefinedTable:
        return JSONResponse(status_code=503, content={"detail": "ฐานข้อมูลยังไม่มีตาราง operation_requests กรุณาสร้างตารางก่อนใช้งาน"})

    try:
        response = await call_next(request)
        body = b"".join([chunk async for chunk in response.body_iterator])
        # Only a successful result is replayed.  A rejected request changed
        # nothing, so the same request id must be allowed to run again.
        if response.status_code < 400:
            try:
                saved_result = json.loads(body.decode("utf-8")) if body else {}
                if isinstance(saved_result, dict):
                    saved_result["_http_status"] = response.status_code
                db.execute(
                    "UPDATE public.operation_requests SET status='SUCCESS', result_data=%s::jsonb WHERE request_id=%s",
                    (json.dumps(saved_result), request_id),
                )
            except Exception:
                logging.exception("Could not persist idempotent response for %s", request_id)
        else:
            db.execute("UPDATE public.operation_requests SET status='FAILED' WHERE request_id=%s", (request_id,))
        return Response(content=body, status_code=response.status_code, headers=dict(response.headers), media_type=response.media_type)
    except Exception:
        try:
            db.execute("UPDATE public.operation_requests SET status='FAILED' WHERE request_id=%s", (request_id,))
        except Exception:
            logging.exception("Could not mark idempotent request as failed")
        raise


def _apply_migration(name):
    """Run one additive migration file in a single transaction."""
    sql = (Path(__file__).parent / 'migrations' / name).read_text(encoding='utf-8')
    # Remove single-line comments first: a comment may itself contain a semicolon.
    sql = '\n'.join(line.split('--', 1)[0] for line in sql.splitlines())
    with db.transaction() as cursor:
        for statement in sql.split(';'):
            if statement.strip():
                cursor.execute(statement)


@app.on_event("startup")
def warm_database_connections():
    """Move connection setup out of the first login request."""
    try:
        db.warm_pool()
        reviewer_columns, _ = db.fetch(
            """SELECT COUNT(*) FROM information_schema.columns
               WHERE table_schema = 'public' AND
                 ((table_name = 'users' AND column_name = 'must_change_password') OR
                  (table_name = 'payroll_department_batches' AND column_name IN
                   ('review_state', 'reviewed_by_id', 'reviewed_at')))"""
        )
        reviewer_role, _ = db.fetch("SELECT EXISTS (SELECT 1 FROM public.roles WHERE code = 'reviewer')")
        if reviewer_columns[0][0] != 4 or not reviewer_role[0][0]:
            _apply_migration('029_payroll_reviewer.sql')
        review_right_column, _ = db.fetch(
            """SELECT COUNT(*) FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'can_review_payroll'"""
        )
        if not review_right_column[0][0]:
            _apply_migration('030_payroll_review_right.sql')
        _apply_migration('031_requeue_unreviewed_batches.sql')
        try:
            _apply_migration('032_backfill_visible_pay_item_codes.sql')
        except Exception:
            # Optional tidy-up: reads already resolve an empty column list the same way.
            logging.warning("Could not backfill visible pay item codes", exc_info=True)
        _apply_migration('033_retire_ktb_bank.sql')
        _apply_migration('035_mission_employee_type.sql')
        _apply_migration('036_payroll_employee_order.sql')
        validate_required_schema(db)
        audit_logger.purge_expired(log_retention_days)
    except Exception:
        # Keep local development bootable when the database is temporarily
        # offline; healthcheck and the request handlers still report the error.
        logging.warning("Database pool warm-up or schema check was not ready at startup", exc_info=True)
        if environment == "production":
            raise


@app.on_event("shutdown")
def close_database_connections():
    access_log_executor.shutdown(wait=True, cancel_futures=False)
    DBHelper.close_pool()


@app.exception_handler(HTTPException)
async def secure_http_errors(request: Request, error: HTTPException):
    detail = error.detail
    if error.status_code >= 500:
        logging.error("Request %s failed with status %s", request.url.path, error.status_code)
        detail = {"message": "ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง"}
    return JSONResponse(status_code=error.status_code, content={"detail": detail}, headers=error.headers)


@app.exception_handler(Exception)
async def unexpected_error(request: Request, error: Exception):
    """Keep API errors JSON-shaped so the browser never misreports them as CORS."""
    logging.exception("Unhandled request failure: %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"detail": {"message": "ระบบขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง"}},
    )

@app.exception_handler(RequestValidationError)
async def friendly_validation_errors(request: Request, error: RequestValidationError):
    """Surface pydantic validation messages the same way other 4xx errors are
    shaped (a plain string in `detail`), instead of FastAPI's default list of
    raw error objects, which the frontend's error parsers cannot read and
    silently replace with a generic failure message."""
    errors = error.errors()
    message = "ข้อมูลที่กรอกไม่ถูกต้อง กรุณาตรวจสอบและลองใหม่"
    if errors:
        raw_message = str(errors[0].get("msg", "")) or message
        prefix = "Value error, "
        message = raw_message[len(prefix):] if raw_message.startswith(prefix) else raw_message
    return JSONResponse(status_code=422, content={"detail": message})



@app.middleware("http")
async def add_utf8_charset(request, call_next):
    started_at = time.perf_counter()
    request_id = str(uuid.uuid4())
    user_agent = request.headers.get("user-agent", "")[:500] or None
    context_token = request_audit_context.set({
        "request_id": request_id,
        "ip_address": _client_ip(request),
        "user_agent": user_agent,
    })

    # Bearer tokens are never accepted from cookies.  Reject cross-site state
    # changes as an additional CSRF boundary before a handler reads the body.
    try:
        if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            origin = request.headers.get("origin")
            fetch_site = request.headers.get("sec-fetch-site", "")
            origin_is_allowed = bool(origin and origin in allowed_origins)
            # Railway hosts the SPA and API on separate *.up.railway.app domains,
            # which browsers correctly classify as cross-site.  An exact allowlist
            # match is authoritative; Sec-Fetch-Site is only a fallback when a
            # cross-site mutation arrives without an Origin header.
            if (origin and not origin_is_allowed) or (not origin and fetch_site == "cross-site"):
                logging.warning("Blocked cross-site mutation method=%s path=%s", request.method, request.url.path)
                response = JSONResponse(status_code=403, content={"detail": "ไม่อนุญาตคำขอจากเว็บไซต์อื่น"})
            else:
                response = await call_next(request)
        else:
            response = await call_next(request)
    finally:
        request_audit_context.reset(context_token)

    if response.headers.get("content-type", "").startswith("application/json"):
        response.headers["content-type"] = "application/json; charset=utf-8"
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; "
        "form-action 'none'; object-src 'none'"
    )
    response.headers["Cache-Control"] = "no-store" if request.url.path.startswith("/api/") else "no-cache"
    if environment == "production":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    response.headers["Server-Timing"] = f"app;dur={(time.perf_counter() - started_at) * 1000:.1f}"
    logging.info(
        "access request_id=%s method=%s path=%s status=%s duration_ms=%.1f client=%s",
        request_id,
        request.method,
        request.url.path,
        response.status_code,
        (time.perf_counter() - started_at) * 1000,
        _client_ip(request),
    )

    should_log_access = (
        request.url.path.startswith("/api/")
        and request.method != "OPTIONS"
        and not (request.method == "GET" and request.url.path in access_log_polling_paths)
    )
    if should_log_access:
        actor = _request_actor(request) or {}
        access_log_executor.submit(
            audit_logger.log_access,
            actor_user_id=actor.get("id"),
            username=actor.get("username"),
            role=actor.get("role"),
            ip_address=_client_ip(request),
            user_agent=user_agent,
            method=request.method,
            path=_safe_log_path(request.url.path),
            status_code=response.status_code,
            request_id=request_id,
            duration_ms=(time.perf_counter() - started_at) * 1000,
        )

    return response

@app.get("/healthz")
def healthcheck():
    try:
        db.fetch("SELECT 1")
    except Exception as error:
        logging.exception("Healthcheck failed")
        raise HTTPException(status_code=503, detail="ระบบยังไม่พร้อมให้บริการ") from error
    return {"status": "ok", "release_id": release_id, "server_started_at": server_started_at}

@app.get("/api/departments")
def get_departments(user=Depends(get_current_user)):
    try:
        departments = departments_service.dump()

        return {
            "success": True,
            "count": len(departments),
            "data": departments
        }

    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถดึงข้อมูลพนักงานได้",
                "error": str(error)
            }
        )
    
@app.get("/api/employees")
def get_employees(user=Depends(get_current_user)):
    try:
        _require_payroll_role(user)
        employees = employees_service.dump()

        return {
            "success": True,
            "count": len(employees),
            "data": employees
        }

    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถดึงข้อมูลพนักงานได้",
                "error": str(error)
            }
        )


@app.get("/api/bootstrap")
def get_bootstrap(user=Depends(get_current_user)):
    """Load the directory data needed immediately after login in one browser request."""
    try:
        _require_payroll_role(user)
        return {
            "success": True,
            "data": {
                "employees": employees_service.dump(),
                "departments": departments_service.dump(),
                "positions": positions_service.dump(),
            },
        }
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "โหลดข้อมูลเริ่มต้นไม่สำเร็จ", "error": str(error)})


@app.get("/api/app-data")
def get_app_data(user=Depends(get_current_user)):
    """Return everything the authenticated shell needs in one browser request.

    This removes a second token-validation query and a browser round-trip at
    login while keeping each service as the single source of database data.
    """
    try:
        department_id = _department_scope(user)
        # These reads are independent.  Keep one HTTP request for the
        # browser, while letting the bounded database pool run the reads in
        # parallel instead of adding their remote latency together.
        with ThreadPoolExecutor(max_workers=6) as executor:
            # The employee directory is shared across departments so an HR
            # user can find and correct a record assigned to the wrong one.
            # Payroll periods remain scoped by department below.
            employees_future = executor.submit(employees_service.dump)
            departments_future = executor.submit(departments_service.dump)
            positions_future = executor.submit(positions_service.dump)
            payroll_future = executor.submit(payroll_periods_service.dump, department_id)
            pay_item_types_future = executor.submit(pay_item_types_service.dump)
            organizations_future = executor.submit(organizations_service.dump)
            # Employee directory data is required for the application shell.
            # Optional payroll-related reads are isolated below so one broken
            # report query cannot make the Employees page fail with the same 500.
            employees = employees_future.result()
            departments = departments_future.result()
            positions = positions_future.result()
            warnings = {}

            def optional_result(name, future):
                try:
                    return future.result()
                except Exception:
                    logging.exception("Unable to load optional app-data section: %s", name)
                    warnings[name] = "ไม่สามารถโหลดข้อมูลส่วนนี้ได้"
                    return []

            payroll_periods = optional_result("payroll_periods", payroll_future)
            pay_item_types = optional_result("pay_item_types", pay_item_types_future)
            organizations = optional_result("organizations", organizations_future)
        return {
            "success": True,
            "data": {
                "employees": employees,
                "departments": departments,
                "positions": positions,
                "payroll_periods": payroll_periods,
                "pay_item_types": pay_item_types,
                "organizations": organizations,
                "warnings": warnings,
            },
        }
    except HTTPException:
        raise
    except Exception as error:
        logging.exception("Unable to load authenticated application data")
        raise HTTPException(status_code=500, detail={"message": "โหลดข้อมูลเริ่มต้นไม่สำเร็จ", "error": str(error)})


EMPLOYEE_TYPES = {
    "CIVIL_SERVANT",
    "MUNICIPAL_EMPLOYEE",
    "PERMANENT_WORKER",
    "TEMPORARY_EMPLOYEE",
    "GENERAL_EMPLOYEE",
    "CONTRACT_EMPLOYEE",
    "MISSION_EMPLOYEE",
    "POLITICAL_OFFICIAL",
    "REGULAR_PENSIONER",
    "TEACHER_PENSIONER",
    "PERMANENT_WORKER_MONTHLY_PENSION",
    "OTHER"
}
EMPLOYEE_STATUSES = {
    "ACTIVE",
    "ON_LEAVE",
    "RESIGNED",
    "RETIRED",
    "TERMINATED"
}


class EmployeeSave(BaseModel):
    # This legacy identifier is generated by the server and never displayed.
    employee_code: str = Field(default="", max_length=30)
    national_id: str = Field(min_length=13, max_length=13)
    prefix: str | None = Field(default=None, max_length=20)
    first_name: str = Field(min_length=1, max_length=150)
    last_name: str = Field(min_length=1, max_length=150)
    department_id: int | None = None
    organization_id: int | None = None
    position_id: int | None = None
    employee_type: str
    employee_type_other: str | None = Field(default=None, max_length=150)
    status: str = "ACTIVE"
    birth_date: date | None = None
    start_date: date | None = None
    end_date: date | None = None
    email: str = Field(min_length=5, max_length=255)
    phone: str | None = Field(default=None, max_length=30)
    bank_name: str | None = Field(default=None, max_length=150)
    bank_account_no: str | None = Field(default=None, max_length=50)
    base_salary: Decimal = Field(gt=0, max_digits=12, decimal_places=2)

    @field_validator("national_id")
    @classmethod
    def validate_national_id(cls, value):
        if not re.fullmatch(r"[0-9]{13}", value):
            raise ValueError("เลขประจำตัวประชาชนต้องเป็นตัวเลข 13 หลัก")
        return value

    @field_validator("first_name", "last_name")
    @classmethod
    def validate_person_name(cls, value):
        if not re.fullmatch(r"[ก-ฺเ-๎A-Za-z]+", value.strip()):
            raise ValueError("ชื่อและนามสกุลต้องเป็นภาษาไทยหรืออังกฤษ ไม่มีตัวเลขหรือสัญลักษณ์")
        return value.strip()

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value):
        if value and not re.fullmatch(r"[0-9]{9,10}", value):
            raise ValueError("โทรศัพท์ต้องเป็นตัวเลข 9–10 หลัก ไม่มีขีดหรือช่องว่าง")
        return value

    @field_validator("bank_account_no")
    @classmethod
    def validate_bank_account(cls, value):
        if value and not re.fullmatch(r"[0-9]+", value):
            raise ValueError("เลขบัญชีธนาคารต้องเป็นตัวเลขเท่านั้น ไม่มีขีดหรือช่องว่าง")
        return value

    @field_validator("employee_type")
    @classmethod
    def validate_employee_type(cls, value):
        if value not in EMPLOYEE_TYPES:
            raise ValueError("ประเภทพนักงานไม่ถูกต้อง")
        return value

    @field_validator("status")
    @classmethod
    def validate_status(cls, value):
        if value not in EMPLOYEE_STATUSES:
            raise ValueError("สถานะพนักงานไม่ถูกต้อง")
        return value

    @field_validator("email")
    @classmethod
    def validate_required_email(cls, value):
        if not re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", value, flags=re.ASCII):
            raise ValueError("อีเมลต้องเป็นภาษาอังกฤษ ไม่มีช่องว่างหรืออักขระภาษาไทย")
        return value.lower()

    @model_validator(mode="after")
    def validate_employee_type_other(self):
        if self.employee_type == "OTHER" and not (self.employee_type_other or "").strip():
            raise ValueError("กรุณาระบุประเภทพนักงานอื่นๆ")
        if self.employee_type != "OTHER":
            self.employee_type_other = None
        return self


class EmployeeStatusUpdate(BaseModel):
    status: str

    @field_validator("status")
    @classmethod
    def validate_status(cls, value):
        if value not in EMPLOYEE_STATUSES:
            raise ValueError("สถานะพนักงานไม่ถูกต้อง")
        return value


class EmployeeEmailUpdate(BaseModel):
    email: str = Field(min_length=5, max_length=255)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value):
        return EmployeeSave.validate_required_email(value)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=255)
    replace_session_id: uuid.UUID | None = None


def _validate_new_username(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9._-]+", value):
        raise ValueError("ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษ ตัวเลข จุด ขีดกลาง หรือขีดล่างเท่านั้น และห้ามเว้นวรรค")
    return value


def _validate_new_password(value: str) -> str:
    if not re.fullmatch(r"[\x21-\x7E]+", value):
        raise ValueError("รหัสผ่านต้องใช้อักษรภาษาอังกฤษ ตัวเลข หรือสัญลักษณ์เท่านั้น และห้ามเว้นวรรค")
    return value


class UserCreateRequest(BaseModel):
    username: str = Field(min_length=3, max_length=100)
    temporary_password: str = Field(min_length=8, max_length=255)
    employee_id: int
    role: str
    can_approve_payroll: bool = False

    @field_validator("username")
    @classmethod
    def validate_username(cls, value):
        return _validate_new_username(value)

    @field_validator("temporary_password")
    @classmethod
    def validate_temporary_password(cls, value):
        return _validate_new_password(value)

    @field_validator("role")
    @classmethod
    def validate_role(cls, value):
        if value not in {"hr", "director", "admin", "reviewer"}:
            raise ValueError("สิทธิ์ผู้ใช้งานไม่ถูกต้อง")
        return value


class PasswordResetRequest(BaseModel):
    temporary_password: str = Field(min_length=8, max_length=255)

    @field_validator("temporary_password")
    @classmethod
    def validate_temporary_password(cls, value):
        return _validate_new_password(value)


class UserPayrollApprovalUpdate(BaseModel):
    enabled: bool


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=255)
    new_password: str = Field(min_length=8, max_length=255)

    @field_validator("new_password")
    @classmethod
    def validate_new_password(cls, value):
        return _validate_new_password(value)


class UsernameChangeRequest(BaseModel):
    username: str = Field(min_length=3, max_length=100)

    @field_validator('username')
    @classmethod
    def validate_username(cls, value):
        return _validate_new_username(value)


class InviteCreateRequest(BaseModel):
    email: str = Field(default="", max_length=255)
    requested_role: str
    quantity: int = Field(default=1, ge=1, le=100)

    @field_validator("email")
    @classmethod
    def validate_optional_email(cls, value):
        normalized = value.strip().lower()
        if normalized and ("@" not in normalized or "." not in normalized.rsplit("@", 1)[-1]):
            raise ValueError("รูปแบบอีเมลไม่ถูกต้อง")
        return normalized

    @model_validator(mode="after")
    def validate_invite_quantity(self):
        if self.email and self.quantity != 1:
            raise ValueError("หากระบุอีเมล จะสร้างลิงก์คำเชิญได้ครั้งละ 1 ลิงก์")
        return self

    @field_validator("requested_role")
    @classmethod
    def validate_requested_role(cls, value):
        if value not in {"hr", "director", "admin"}:
            raise ValueError("สิทธิ์ผู้ใช้งานไม่ถูกต้อง")
        return value


class AccessRequestSubmit(BaseModel):
    username: str = Field(min_length=3, max_length=100)
    password: str = Field(min_length=8, max_length=255)
    position_name: str | None = Field(default=None, max_length=255)
    organization_name: str | None = Field(default=None, max_length=255)
    employee: EmployeeSave

    @field_validator("username")
    @classmethod
    def validate_username(cls, value):
        return _validate_new_username(value)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value):
        return _validate_new_password(value)

    @model_validator(mode="after")
    def validate_required_invite_employee_data(self):
        if self.employee.birth_date is None:
            raise ValueError("กรุณากรอกวันเดือนปีเกิดให้ครบถ้วน")
        if self.employee.department_id is None:
            raise ValueError("กรุณาเลือกฝ่าย")
        if not self.employee.first_name.strip() or not self.employee.last_name.strip():
            raise ValueError("กรุณากรอกชื่อและนามสกุล")
        return self


class AccessRequestApprove(BaseModel):
    actual_role: str

    @field_validator("actual_role")
    @classmethod
    def validate_actual_role(cls, value):
        if value not in {"hr", "director", "admin"}:
            raise ValueError("สิทธิ์ผู้ใช้งานไม่ถูกต้อง")
        return value


class AccessRequestReject(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)

class PayrollRevisionCreate(BaseModel):
    revision_type: str = Field(min_length=1, max_length=40)
    reason: str = Field(min_length=5, max_length=1000)


class PayrollPeriodCreate(BaseModel):
    month: int = Field(ge=1, le=12)
    year: int = Field(ge=2000, le=3000)
    pay_date: date
    note: str | None = Field(default=None, max_length=500)
    department_id: int | None = None


class PayrollRowSave(BaseModel):
    employee_id: int
    base_salary: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    calculation_method: str = "FULL_MONTH"
    calculation_base_days: int | None = Field(default=None, ge=1, le=31)
    payable_days: int | None = Field(default=None, ge=1, le=31)
    calculation_start_date: date | None = None
    calculation_end_date: date | None = None
    calculation_reason: str | None = Field(default=None, max_length=1000)
    lines: dict[str, Decimal] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_salary_calculation(self):
        if self.calculation_method not in {"FULL_MONTH", "DAILY"}:
            raise ValueError("รูปแบบการคำนวณเงินเดือนไม่ถูกต้อง")
        if self.calculation_method == "DAILY":
            if self.calculation_base_days is None or self.payable_days is None:
                raise ValueError("กรุณาระบุจำนวนวันสำหรับคำนวณเงินเดือนให้ครบถ้วน")
            if self.calculation_start_date is None or self.calculation_end_date is None:
                raise ValueError("กรุณาระบุวันที่เริ่มและวันที่สิ้นสุดการคำนวณ")
            if self.payable_days > self.calculation_base_days:
                raise ValueError("จำนวนวันที่ได้รับค่าจ้างต้องไม่เกินจำนวนวันฐานคำนวณ")
            if not (self.calculation_reason or "").strip():
                raise ValueError("กรุณาระบุเหตุผลการจ่ายเงินเดือนไม่เต็มเดือน")
            if self.calculation_start_date and self.calculation_end_date and self.calculation_start_date > self.calculation_end_date:
                raise ValueError("วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด")
            calculated_days = (self.calculation_end_date - self.calculation_start_date).days + 1
            if self.payable_days != calculated_days:
                raise ValueError("จำนวนวันที่ได้รับค่าจ้างไม่ตรงกับช่วงวันที่ระบุ")
        return self

    @field_validator("lines")
    @classmethod
    def validate_lines(cls, value):
        if any(not code or len(code) > 80 or not code.replace("_", "").isalnum() for code in value):
            raise ValueError("รหัสประเภทรายการเงินเดือนไม่ถูกต้อง")
        if any(amount < 0 for amount in value.values()):
            raise ValueError("จำนวนเงินต้องไม่ติดลบ")
        return value


class PayrollChangeNoteSave(BaseModel):
    employee_id: int
    field_code: str = Field(min_length=1, max_length=80)
    old_value: Decimal
    new_value: Decimal
    reason: str = Field(min_length=1, max_length=1000)


class PayrollBatchSave(BaseModel):
    rows: list[PayrollRowSave]
    change_notes: list[PayrollChangeNoteSave] = Field(default_factory=list)
    expected_version: int = Field(ge=0)


class PayItemTypeCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    category: str

    @field_validator("category")
    @classmethod
    def validate_category(cls, value):
        if value not in {"EARNING", "DEDUCTION"}:
            raise ValueError("ประเภทรายการไม่ถูกต้อง")
        return value


class PayItemTypeMerge(BaseModel):
    source_id: int
    target_id: int


class PayItemTypeRename(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class PayrollBatchColumnsUpdate(BaseModel):
    codes: list[str]

    @field_validator("codes")
    @classmethod
    def validate_codes(cls, value):
        if len(value) != len(set(value)):
            raise ValueError("พบประเภทรายการซ้ำกัน")
        if any(not code or len(code) > 80 or not code.replace("_", "").isalnum() for code in value):
            raise ValueError("รหัสประเภทรายการไม่ถูกต้อง")
        return value


class PayrollBatchAction(BaseModel):
    action: str
    reject_reason: str | None = Field(default=None, max_length=500)
    expected_version: int = Field(ge=0)

    @model_validator(mode="after")
    def validate_rejection_reason(self):
        if self.action not in {"submit", "review", "approve", "reject"}:
            raise ValueError("คำสั่งเปลี่ยนสถานะไม่ถูกต้อง")
        if self.action == "reject" and not (self.reject_reason or "").strip():
            raise ValueError("กรุณาระบุเหตุผลที่ส่งกลับแก้ไข")
        return self


class AnnouncementCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=3000)
    starts_at: datetime


def _require_payroll_role(user):
    if user["role"] not in {"hr", "director", "admin", "reviewer", "finance", "dept_head"}:
        raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์เข้าถึงข้อมูลเงินเดือน")


def _department_scope(user):
    _require_payroll_role(user)
    # The payroll team shares one live dataset. Department membership remains
    # profile metadata rather than a visibility boundary, so incorrectly
    # assigned records can always be found and corrected.
    return None


def _can_review(user):
    """A dedicated reviewer account, or any account that was given the review right."""
    return user["role"] == "reviewer" or bool(user.get("can_review_payroll"))


def _block_reviewer_account(user):
    if user["role"] == "reviewer":
        raise HTTPException(status_code=403, detail="ผู้ตรวจสอบดูข้อมูลได้ แต่แก้ไขข้อมูลพนักงานไม่ได้")


def _require_global_payroll_role(user):
    if user["role"] not in {"director", "admin", "reviewer", "finance"}:
        raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์ดูข้อมูลเงินเดือนทุกฝ่าย")


def _require_employee_creation_role(user):
    if user["role"] not in {"hr", "director", "admin"}:
        raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์เพิ่มพนักงาน")


def _ensure_batch_access(batch_id, user, allow_approval=False):
    data, columns = db.fetch(
        "SELECT id, department_id, submitted_by_id FROM public.payroll_department_batches WHERE id = %s",
        (batch_id,)
    )
    if not data:
        raise HTTPException(status_code=404, detail="ไม่พบรายการฝ่ายของรอบเงินเดือน")
    batch = dict(zip(columns, data[0]))
    if allow_approval:
        if user["role"] != "director" and not (user["role"] == "admin" and user.get("can_approve_payroll")):
            raise HTTPException(status_code=403, detail="บัญชีนี้ไม่ได้รับสิทธิ์อนุมัติรอบเงินเดือน")
    else:
        scope = _department_scope(user)
        if scope is not None and batch["department_id"] != scope:
            raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์จัดการข้อมูลของฝ่ายอื่น")
    return batch


def _ensure_payroll_item_access(payroll_item_id, user):
    data, columns = db.fetch(
        """
        SELECT item.id, item.department_id, batch.status AS batch_status
        FROM public.payroll_items item
        JOIN public.payroll_department_batches batch ON batch.id = item.department_batch_id
        WHERE item.id = %s
        """,
        (payroll_item_id,)
    )
    if not data:
        raise HTTPException(status_code=404, detail="ไม่พบรายการสลิปเงินเดือน")
    item = dict(zip(columns, data[0]))
    scope = _department_scope(user)
    if scope is not None and item["department_id"] != scope:
        raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์ส่งอีเมลของฝ่ายอื่น")
    if item["batch_status"] != "APPROVED":
        raise HTTPException(status_code=400, detail="ส่งสลิปได้เมื่อรายการของฝ่ายได้รับอนุมัติแล้วเท่านั้น")
    return item


@app.post("/api/auth/login")
def login(request: LoginRequest, http_request: Request):
    username = request.username.strip()
    client_ip = _client_ip(http_request)
    http_request.state.audit_actor = {"id": None, "username": username[:100], "role": None}
    auth_service.ensure_login_allowed(username, client_ip)
    user = auth_service.authenticate(username, request.password)
    if user is None:
        auth_service.record_login_failure(username, client_ip)
        audit_logger.log(None, "LOGIN_FAILED", "user", None, {"reason": "INVALID_CREDENTIALS"}, outcome="FAILED", actor_username=username)
        logging.warning("login_failed username=%s client=%s", username, client_ip)
        # The third failed attempt is the start of the five-minute lock, not a
        # free extra attempt before the next request discovers the lock.
        auth_service.ensure_login_allowed(username, client_ip)
        raise HTTPException(status_code=401, detail="ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง")
    auth_service.clear_login_failures(username, client_ip)
    try:
        session_id = auth_service.start_session(
            user,
            ip_address=client_ip,
            user_agent=http_request.headers.get("user-agent", ""),
            replace_session_id=str(request.replace_session_id) if request.replace_session_id else None,
        )
    except SessionLimitError as error:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "SESSION_LIMIT",
                "message": "บัญชีนี้เข้าสู่ระบบครบ 2 อุปกรณ์แล้ว กรุณาเลือกอุปกรณ์ที่ต้องการให้ออกจากระบบ",
                "sessions": error.sessions,
            },
        )
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error))
    http_request.state.audit_actor = {"id": user["id"], "username": user["username"], "role": user["role"]}
    audit_logger.log(user["id"], "LOGIN", "user", user["id"], {"client_ip": client_ip, "replaced_session": bool(request.replace_session_id)})
    return {
        "success": True,
        "data": {
            "access_token": auth_service.create_token(user, session_id),
            "token_type": "bearer",
            "user": user
        }
    }


@app.get("/api/auth/me")
def auth_me(user=Depends(get_current_user)):
    return {"success": True, "data": user}


@app.get("/api/auth/sessions")
def auth_sessions(http_request: Request, user=Depends(get_current_user)):
    authorization = http_request.headers.get("authorization", "")
    claims = auth_service.decode_token(authorization.split(" ", 1)[1])
    return {"success": True, "data": auth_service.list_sessions(user["id"], claims.get("sid"))}


@app.delete("/api/auth/sessions/{session_id}")
def revoke_auth_session(session_id: uuid.UUID, http_request: Request, user=Depends(get_current_user)):
    authorization = http_request.headers.get("authorization", "")
    claims = auth_service.decode_token(authorization.split(" ", 1)[1])
    try:
        auth_service.revoke_session(user["id"], str(session_id))
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error))
    audit_logger.log(user["id"], "REVOKE_SESSION", "auth", str(session_id), {})
    return {"success": True, "data": {"revoked_current": str(claims.get("sid")) == str(session_id)}}


@app.post("/api/auth/logout")
def logout(http_request: Request, user=Depends(get_current_user)):
    authorization = http_request.headers.get("authorization", "")
    claims = auth_service.decode_token(authorization.split(" ", 1)[1])
    audit_logger.log(user["id"], "LOGOUT", "user", user["id"])
    auth_service.end_session(user["id"], claims.get("sid"))
    return {"success": True}


def _require_admin(user):
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="เฉพาะผู้ดูแลระบบเท่านั้น")


def _audit_log_filters(source, date_from, date_to, username, action, outcome, ip_address):
    if source not in {"all", "audit", "access"}:
        raise HTTPException(status_code=400, detail="ประเภท log ไม่ถูกต้อง")
    if outcome and outcome not in {"SUCCESS", "FAILED"}:
        raise HTTPException(status_code=400, detail="สถานะ log ไม่ถูกต้อง")
    if date_from and date_to and date_from > date_to:
        raise HTTPException(status_code=400, detail="ช่วงวันที่ไม่ถูกต้อง")
    return {
        "source": source,
        "date_from": datetime.combine(date_from, datetime.min.time(), tzinfo=bangkok_timezone).astimezone(timezone.utc) if date_from else None,
        "date_to": datetime.combine(date_to + timedelta(days=1), datetime.min.time(), tzinfo=bangkok_timezone).astimezone(timezone.utc) if date_to else None,
        "username": (username or "").strip()[:100] or None,
        "action": (action or "").strip()[:100] or None,
        "outcome": outcome,
        "ip_address": (ip_address or "").strip()[:64] or None,
    }


def _csv_safe(value):
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in {"=", "+", "-", "@"} else text


@app.get("/api/admin/audit-logs")
def get_audit_logs(
    source: str = "all", date_from: date | None = None, date_to: date | None = None,
    username: str | None = None, action: str | None = None, outcome: str | None = None,
    ip_address: str | None = None,
    page: int = 1, page_size: int = 100, user=Depends(get_current_user),
):
    _require_admin(user)
    page = max(1, page)
    page_size = max(20, min(page_size, 200))
    filters = _audit_log_filters(source, date_from, date_to, username, action, outcome, ip_address)
    rows = audit_logger.list_logs(**filters, limit=page_size, offset=(page - 1) * page_size)
    return {
        "success": True,
        "data": rows,
        "pagination": {"page": page, "page_size": page_size, "total": rows[0]["total_count"] if rows else 0},
        "retention_days": log_retention_days,
    }


@app.get("/api/admin/audit-logs/export.csv")
def export_audit_logs(
    source: str = "all", date_from: date | None = None, date_to: date | None = None,
    username: str | None = None, action: str | None = None, outcome: str | None = None,
    ip_address: str | None = None,
    user=Depends(get_current_user),
):
    _require_admin(user)
    filters = _audit_log_filters(source, date_from, date_to, username, action, outcome, ip_address)
    rows = audit_logger.list_logs(**filters, limit=50_000, offset=0)
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(["วันเวลา", "ประเภท", "ชื่อผู้ใช้", "สิทธิ์", "เหตุการณ์", "หน้าและฟีเจอร์", "ทรัพยากร", "รหัสรายการ", "ผลลัพธ์", "IP", "Browser / อุปกรณ์", "Request ID", "รายละเอียด"])
    for row in rows:
        writer.writerow([
            row["occurred_at"].astimezone(timezone(timedelta(hours=7))).strftime("%Y-%m-%d %H:%M:%S"),
            "กิจกรรมผู้ใช้" if row["log_type"] == "audit" else "การเข้าใช้งาน",
            _csv_safe(row.get("username")), _csv_safe(row.get("role")), _csv_safe(row.get("action")),
            _csv_safe(row.get("location")),
            _csv_safe(row.get("resource_type")), _csv_safe(row.get("resource_id")),
            "สำเร็จ" if row.get("outcome") == "SUCCESS" else "ไม่สำเร็จ",
            _csv_safe(row.get("ip_address")), _csv_safe(row.get("user_agent")),
            _csv_safe(row.get("request_id")), _csv_safe(json.dumps(row.get("details") or {}, ensure_ascii=False, default=str)),
        ])
    audit_logger.log(user["id"], "EXPORT_AUDIT_LOG_CSV", "audit_log", None, {"source": source, "row_count": len(rows)})
    filename = f"payflow_logs_{datetime.now(timezone.utc).strftime('%Y%m%d')}.csv"
    return StreamingResponse(
        iter(["\ufeff" + output.getvalue()]), media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "X-Content-Type-Options": "nosniff"},
    )


@app.get("/api/announcements")
def get_announcements(user=Depends(get_current_user)):
    _require_payroll_role(user)
    try:
        rows, columns = db.fetch(
            """SELECT announcement.id, announcement.title, announcement.content,
                      announcement.starts_at, announcement.created_at,
                      COALESCE(author.full_name, author.username, 'ผู้ดูแลระบบ') AS created_by_name
               FROM public.system_announcements announcement
               LEFT JOIN public.users author ON author.id = announcement.created_by_id
               WHERE announcement.is_active = TRUE
               ORDER BY announcement.created_at DESC
               LIMIT 10"""
        )
    except psycopg.errors.UndefinedTable:
        return {"success": True, "data": [], "server_time": datetime.now(timezone.utc)}
    return {
        "success": True,
        "data": [dict(zip(columns, row)) for row in rows],
        "server_time": datetime.now(timezone.utc),
    }


@app.post("/api/announcements", status_code=201)
def create_announcement(request: AnnouncementCreate, user=Depends(get_current_user)):
    _require_admin(user)
    if request.starts_at.tzinfo is None:
        raise HTTPException(status_code=422, detail="วัน–เวลาเริ่มอัปเดตต้องระบุเขตเวลา")
    if request.starts_at.astimezone(timezone.utc) < datetime.now(timezone.utc) + timedelta(seconds=30):
        raise HTTPException(status_code=422, detail="กรุณากำหนดเวลาเริ่มอัปเดตล่วงหน้าอย่างน้อย 1 นาที")
    try:
        with db.transaction() as cursor:
            cursor.execute(
                """INSERT INTO public.system_announcements(title, content, starts_at, created_by_id)
                   VALUES (%s, %s, %s, %s)
                   RETURNING id, title, content, starts_at, created_at""",
                (request.title.strip(), request.content.strip(), request.starts_at, user["id"]),
            )
            row = cursor.fetchone()
            columns = tuple(desc.name for desc in cursor.description)
    except psycopg.errors.UndefinedTable:
        raise HTTPException(status_code=503, detail="ฐานข้อมูลยังไม่พร้อม กรุณารัน migration 019_system_announcements.sql")
    result = {**dict(zip(columns, row)), "created_by_name": user.get("full_name") or user.get("username") or "ผู้ดูแลระบบ"}
    audit_logger.log(user["id"], "CREATE_ANNOUNCEMENT", "system_announcement", result["id"], {"title": result["title"]})
    return {"success": True, "data": result}


@app.delete("/api/announcements/{announcement_id}")
def close_announcement(announcement_id: int, user=Depends(get_current_user)):
    _require_admin(user)
    with db.transaction() as cursor:
        cursor.execute("DELETE FROM public.system_announcements WHERE id=%s RETURNING id", (announcement_id,))
        if cursor.fetchone() is None:
            raise HTTPException(status_code=404, detail="ไม่พบประกาศที่เปิดใช้งาน")
    audit_logger.log(user["id"], "DELETE_ANNOUNCEMENT", "system_announcement", announcement_id, {})
    return {"success": True}


@app.get("/api/users")
def get_users(user=Depends(get_current_user)):
    _require_admin(user)
    return {"success": True, "data": auth_service.list_users()}


@app.post("/api/users", status_code=201)
def create_user(request: UserCreateRequest, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        user_id = auth_service.create_user(request.username.strip(), request.temporary_password, request.employee_id, request.role, request.can_approve_payroll)
        audit_logger.log(user["id"], "CREATE_USER", "user", user_id, {"username": request.username, "employee_id": request.employee_id, "role": request.role, "can_approve_payroll": request.can_approve_payroll})
        return {"success": True, "data": {"id": user_id}}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="Username นี้ถูกใช้งานแล้ว")


@app.post("/api/users/{user_id}/reset-password")
def reset_user_password(user_id: int, request: PasswordResetRequest, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        auth_service.reset_password(user_id, request.temporary_password)
        audit_logger.log(user["id"], "RESET_PASSWORD", "user", user_id)
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/users/{user_id}/assign-reviewer")
def assign_reviewer(user_id: int, user=Depends(get_current_user)):
    _require_admin(user)
    try:
        auth_service.assign_reviewer(user_id)
        audit_logger.log(user["id"], "ASSIGN_REVIEWER", "user", user_id)
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/users/{user_id}/revoke-reviewer")
def revoke_reviewer(user_id: int, user=Depends(get_current_user)):
    _require_admin(user)
    try:
        auth_service.revoke_reviewer(user_id)
        audit_logger.log(user["id"], "REVOKE_REVIEWER", "user", user_id)
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.delete("/api/users/{user_id}")
def delete_user(user_id: int, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        username = auth_service.delete_user_and_employee(user_id, user["id"])
        audit_logger.log(user["id"], "DELETE_USER_AND_EMPLOYEE", "user", user_id, {"username": username})
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/users/{user_id}/deactivate")
def deactivate_user(user_id: int, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        username = auth_service.deactivate_user(user_id, user["id"])
        audit_logger.log(user["id"], "DEACTIVATE_USER", "user", user_id, {"username": username})
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/users/{user_id}/activate")
def activate_user(user_id: int, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        username = auth_service.activate_user(user_id)
        audit_logger.log(user["id"], "ACTIVATE_USER", "user", user_id, {"username": username})
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.patch("/api/users/{user_id}/payroll-approval")
def update_user_payroll_approval(user_id: int, request: UserPayrollApprovalUpdate, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        auth_service.update_payroll_approval_permission(user_id, request.enabled)
        audit_logger.log(user["id"], "UPDATE_PAYROLL_APPROVAL_PERMISSION", "user", user_id, {"enabled": request.enabled})
        return {"success": True, "data": {"enabled": request.enabled}}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/auth/change-password")
def change_my_password(request: PasswordChangeRequest, user=Depends(get_current_user)):
    try:
        auth_service.change_password(user["id"], request.current_password, request.new_password)
        audit_logger.log(user["id"], "CHANGE_PASSWORD", "user", user["id"])
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.patch("/api/auth/username")
def change_my_username(request: UsernameChangeRequest, user=Depends(get_current_user)):
    try:
        auth_service.change_username(user["id"], request.username)
        audit_logger.log(user["id"], "CHANGE_USERNAME", "user", user["id"], {"new_username": request.username})
        return {"success": True}
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="ชื่อผู้ใช้นี้ถูกใช้งานแล้ว")
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/admin/invites", status_code=201)
def create_invite(request: InviteCreateRequest, http_request: Request, user=Depends(get_current_user)):
    _require_admin(user)
    tokens = auth_service.create_invites(request.email, request.requested_role, user["id"], request.quantity)
    # The API and the SPA are separate during development; deployment sets this
    # to the public PayFlow domain so an invite always opens the frontend route.
    public_url = os.getenv("PUBLIC_APP_URL") or os.getenv("FRONTEND_URL") or "http://127.0.0.1:5173"
    invite_urls = [f"{public_url}/invite/{token}" for token in tokens]
    audit_logger.log(user["id"], "CREATE_INVITE", "user_invite", None, {"email": request.email or None, "requested_role": request.requested_role, "quantity": request.quantity})
    return {"success": True, "data": {"invite_url": invite_urls[0], "invite_urls": invite_urls, "expires_in_days": 14}}


@app.get("/api/invites/{token}")
def get_invite(token: str):
    try:
        invite = auth_service.validate_invite(token)
        return {"success": True, "data": {"email": invite["email"], "requested_role": invite["requested_role"], "departments": departments_service.dump(), "positions": positions_service.dump(), "organizations": organizations_service.dump()}}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.post("/api/invites/{token}/submit", status_code=201)
def submit_access_request(token: str, request: AccessRequestSubmit):
    try:
        auth_service.submit_access_request(
            token, request.username, request.password,
            request.employee.model_dump(mode="json"),
            request.position_name, request.organization_name,
        )
        audit_logger.log(None, "SUBMIT_ACCESS_REQUEST", "access_request", None, {}, actor_username=request.username, actor_role="applicant")
        return {"success": True, "message": "ส่งคำขอเรียบร้อยแล้ว"}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="ชื่อผู้ใช้นี้ถูกใช้แล้ว")


@app.get("/api/admin/access-requests")
def get_access_requests(user=Depends(get_current_user)):
    _require_admin(user)
    return {"success": True, "data": auth_service.list_access_requests()}


@app.post("/api/admin/access-requests/{request_id}/approve")
def approve_access_request(request_id: int, request: AccessRequestApprove, user=Depends(get_current_user)):
    _require_admin(user)
    requests = {item["id"]: item for item in auth_service.list_access_requests()}
    item = requests.get(request_id)
    if item is None or item["status"] != "PENDING":
        raise HTTPException(status_code=404, detail="ไม่พบคำขอที่รออนุมัติ")
    try:
        # Re-validate stored form data before entering the transaction. The
        # service then creates employee + account + approval in one commit.
        EmployeeSave(**item["employee_data"])
        employee_id = auth_service.approve_access_request_with_employee(request_id, user["id"], request.actual_role)
        audit_logger.log(user["id"], "APPROVE_ACCESS_REQUEST", "access_request", request_id, {"employee_id": employee_id, "role": request.actual_role})
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="เลขประจำตัวประชาชนหรือชื่อผู้ใช้นี้ถูกใช้งานแล้ว")


@app.post("/api/admin/access-requests/{request_id}/reject")
def reject_access_request(request_id: int, request: AccessRequestReject, user=Depends(get_current_user)):
    _require_admin(user)
    try:
        auth_service.reject_access_request(request_id, user["id"], request.reason)
        audit_logger.log(user["id"], "REJECT_ACCESS_REQUEST", "access_request", request_id, {"purged": True})
        return {"success": True}
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error))


def _employee_database_error(error):
    if isinstance(error, psycopg.errors.UniqueViolation):
        raise HTTPException(
            status_code=409,
            detail="เลขประจำตัวประชาชนถูกใช้งานแล้ว"
        )
    if isinstance(error, ValueError):
        raise HTTPException(status_code=400, detail=str(error))
    raise HTTPException(
        status_code=500,
        detail={"message": "บันทึกข้อมูลพนักงานไม่สำเร็จ", "error": str(error)}
    )


EMPLOYEE_AUDIT_FIELDS = {
    "national_id": "เลขประจำตัวประชาชน", "prefix": "คำนำหน้า", "first_name": "ชื่อ",
    "last_name": "นามสกุล", "department_id": "ฝ่าย/กอง", "organization_id": "หน่วยงาน",
    "position_id": "ตำแหน่ง", "employee_type": "ประเภทพนักงาน",
    "employee_type_other": "ประเภทพนักงานอื่น", "status": "สถานะ", "birth_date": "วันเดือนปีเกิด",
    "start_date": "วันที่เริ่มงาน", "end_date": "วันที่สิ้นสุด", "email": "อีเมล", "phone": "โทรศัพท์",
    "bank_name": "ธนาคาร", "bank_account_no": "เลขบัญชีธนาคาร", "base_salary": "ฐานเงินเดือน",
}
EMPLOYEE_SENSITIVE_AUDIT_FIELDS = {"national_id", "birth_date", "email", "phone", "bank_account_no", "base_salary"}
EMPLOYEE_RELATION_DISPLAY_FIELDS = {
    "department_id": "department_name", "organization_id": "organization_name", "position_id": "position_name",
}


def _employee_name(employee):
    return f"{employee.get('prefix') or ''}{employee.get('first_name') or ''} {employee.get('last_name') or ''}".strip()


def _employee_changes(before, after):
    changes = []
    for field, label in EMPLOYEE_AUDIT_FIELDS.items():
        if before.get(field) == after.get(field):
            continue
        item = {"field": field, "label": label}
        if field not in EMPLOYEE_SENSITIVE_AUDIT_FIELDS:
            display_field = EMPLOYEE_RELATION_DISPLAY_FIELDS.get(field, field)
            item["old_value"] = before.get(display_field)
            item["new_value"] = after.get(display_field)
        changes.append(item)
    return changes


@app.get("/api/employees/{employee_id}")
def get_employee(employee_id: int, user=Depends(get_current_user)):
    _require_payroll_role(user)
    error, employee = employees_service.read(employee_id)
    if error["Is Error"]:
        raise HTTPException(status_code=404, detail=error["Error Message"])
    return {"success": True, "data": employee}


@app.post("/api/employees", status_code=201)
def create_employee(request: EmployeeSave, user=Depends(get_current_user)):
    try:
        _require_employee_creation_role(user)
        employee_id = employees_service.create(request)
        read_error, saved_employee = employees_service.read(employee_id)
        if read_error["Is Error"]:
            raise ValueError("บันทึกแล้วแต่ไม่สามารถอ่านข้อมูลพนักงานกลับมาได้")
        audit_logger.log(user["id"], "CREATE", "employee", employee_id, {"employee_name": _employee_name(saved_employee)})
        return {"success": True, "data": saved_employee}
    except Exception as error:
        _employee_database_error(error)


@app.put("/api/employees/{employee_id}")
def update_employee(employee_id: int, request: EmployeeSave, user=Depends(get_current_user)):
    try:
        _require_payroll_role(user)
        _block_reviewer_account(user)
        current_error, current_employee = employees_service.read(employee_id)
        if current_error["Is Error"]:
            raise HTTPException(status_code=404, detail="ไม่พบพนักงาน")
        if not employees_service.update(employee_id, request, changed_by_id=user["id"]):
            raise HTTPException(status_code=404, detail="ไม่พบพนักงาน")
        read_error, saved_employee = employees_service.read(employee_id)
        if read_error["Is Error"]:
            raise ValueError("บันทึกแล้วแต่ไม่สามารถอ่านข้อมูลพนักงานกลับมาได้")
        changes = _employee_changes(current_employee, saved_employee)
        audit_logger.log(user["id"], "UPDATE", "employee", employee_id, {
            "employee_name": _employee_name(saved_employee), "changed_fields": changes,
        })
        return {"success": True, "data": saved_employee}
    except HTTPException:
        raise
    except Exception as error:
        _employee_database_error(error)


@app.patch("/api/employees/{employee_id}/status")
def update_employee_status(employee_id: int, request: EmployeeStatusUpdate, user=Depends(get_current_user)):
    _require_payroll_role(user)
    _block_reviewer_account(user)
    error, employee = employees_service.read(employee_id)
    if error["Is Error"]:
        raise HTTPException(status_code=404, detail=error["Error Message"])
    if not employees_service.update_status(employee_id, request.status):
        raise HTTPException(status_code=404, detail="ไม่พบพนักงาน")
    audit_logger.log(user["id"], "UPDATE_STATUS", "employee", employee_id, {
        "employee_name": _employee_name(employee),
        "changed_fields": [{"field": "status", "label": "สถานะ", "old_value": employee.get("status"), "new_value": request.status}],
    })
    return {"success": True}


@app.patch("/api/employees/{employee_id}/email")
def update_employee_email(employee_id: int, request: EmployeeEmailUpdate, user=Depends(get_current_user)):
    _require_payroll_role(user)
    _block_reviewer_account(user)
    error, employee = employees_service.read(employee_id)
    if error["Is Error"]:
        raise HTTPException(status_code=404, detail=error["Error Message"])
    if not employees_service.update_email(employee_id, request.email):
        raise HTTPException(status_code=404, detail="ไม่พบพนักงาน")
    audit_logger.log(user["id"], "UPDATE_EMAIL", "employee", employee_id, {
        "employee_name": _employee_name(employee),
        "changed_fields": [{"field": "email", "label": "อีเมล"}],
    })
    return {"success": True, "data": {"email": request.email}}

@app.get("/api/positions")
def get_positions(user=Depends(get_current_user)):
    try:
        positions = positions_service.dump()

        return {
            "success": True,
            "count": len(positions),
            "data": positions
        }

    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถดึงข้อมูลตำแหน่งงานได้",
                "error": str(error)
            }
        )


class PositionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)


class OrganizationCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)


@app.post("/api/positions", status_code=201)
def create_position(request: PositionCreate, user=Depends(get_current_user)):
    try:
        _require_employee_creation_role(user)
        position = positions_service.create(request.name)
        audit_logger.log(user["id"], "CREATE", "position", position["id"], {"name": request.name})
        return {"success": True, "data": position}
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถเพิ่มตำแหน่งงานได้",
                "error": str(error)
            }
        )


@app.get("/api/organizations")
def get_organizations(user=Depends(get_current_user)):
    return {"success": True, "data": organizations_service.dump()}


@app.post("/api/organizations", status_code=201)
def create_organization(request: OrganizationCreate, user=Depends(get_current_user)):
    try:
        _require_employee_creation_role(user)
        organization = organizations_service.create(request.name)
        audit_logger.log(user["id"], "CREATE", "organization", organization["id"], {"name": organization["name"]})
        return {"success": True, "data": organization}
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "ไม่สามารถเพิ่มหน่วยงานได้", "error": str(error)})

@app.get("/api/payroll_periods")
def get_payroll_periods(user=Depends(get_current_user)):
    try:
        payroll_periods = payroll_periods_service.dump(_department_scope(user))

        return {
            "success": True,
            "count": len(payroll_periods),
            "data": payroll_periods
        }

    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถดึงข้อมูลรอบการจ่ายเงินได้",
                "error": str(error)
            }
        )


@app.get("/api/payroll-sync-version")
def get_payroll_sync_version(user=Depends(get_current_user)):
    """Return a tiny change token so open browsers can refresh only when needed."""
    try:
        department_id = _department_scope(user)
        rows, _ = db.fetch(
            """SELECT MD5(CONCAT(
                       COALESCE((
                           SELECT STRING_AGG(
                               CONCAT_WS(':', batch.id, batch.status, batch.edit_version,
                                   batch.is_current, batch.submitted_at, batch.review_state, batch.reviewed_at, batch.approved_at,
                                   batch.reject_reason),
                               '|' ORDER BY batch.id
                           )
                           FROM public.payroll_department_batches batch
                           WHERE (%s::INTEGER IS NULL OR batch.department_id = %s::INTEGER)
                       ), ''),
                       '|employees|',
                       COALESCE((
                           SELECT STRING_AGG(
                               CONCAT_WS(':', employee.id, employee.updated_at, employee.status,
                                   employee.department_id, employee.organization_id, employee.position_id,
                                   employee.first_name, employee.last_name, employee.email, employee.base_salary),
                               '|' ORDER BY employee.id
                           )
                           FROM public.employees employee
                       ), '')
                   )) AS version""",
            (department_id, department_id),
        )
        return {"success": True, "data": {"version": rows[0][0]}}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={"message": "ไม่สามารถตรวจสอบสถานะรอบเงินเดือนได้", "error": str(error)},
        )


@app.get("/api/reports/annual-tax")
def get_annual_tax_report(year: int, department_id: int | None = None, report_type: str = "tax", user=Depends(get_current_user)):
    """Read annual tax or income data directly from approved payroll snapshots.

    The report is derived on demand so it cannot become out of sync with the
    saved payroll tables. HR is always restricted to their own department.
    """
    try:
        if year < 2000 or year > 3000:
            raise HTTPException(status_code=400, detail="ปีที่เลือกไม่ถูกต้อง")
        if report_type not in {"tax", "income", "social_security"}:
            raise HTTPException(status_code=400, detail="ประเภทรายงานไม่ถูกต้อง")
        scoped_department_id = _department_scope(user)
        effective_department_id = scoped_department_id if scoped_department_id is not None else department_id
        amount_join = ""
        amount_expression = "item.total_earnings"
        if report_type in {"tax", "social_security"}:
            pay_item_code = "TAX" if report_type == "tax" else "SSF"
            amount_join = """
                LEFT JOIN (
                    SELECT line.payroll_item_id, line.amount
                    FROM public.payroll_item_lines line
                    JOIN public.pay_item_types item_type ON item_type.id = line.pay_item_type_id
                    WHERE item_type.code = %s
                ) selected_line ON selected_line.payroll_item_id = item.id
            """
            amount_expression = "COALESCE(selected_line.amount, 0)"
        monthly_columns = ",\n                   ".join(
            f"COALESCE(SUM(CASE WHEN period.month = {month} THEN {amount_expression} ELSE 0 END), 0) AS month_{month}"
            for month in range(1, 13)
        )
        monthly_presence_columns = ",\n                   ".join(
            f"COUNT(*) FILTER (WHERE period.month = {month}) > 0 AS has_month_{month}"
            for month in range(1, 13)
        )
        query = """
            SELECT employee.id AS employee_id,
                   COALESCE(employee.prefix, '') AS prefix,
                   employee.first_name,
                   employee.last_name,
                   department.name AS department_name,
                   COALESCE(position.name, '–') AS position_name,
                   {monthly_columns},
                   {monthly_presence_columns}
            FROM public.payroll_items item
            JOIN public.payroll_department_batches batch ON batch.id = item.department_batch_id
            JOIN public.payroll_periods period ON period.id = item.payroll_period_id
            JOIN public.employees employee ON employee.id = item.employee_id
            JOIN public.departments department ON department.id = item.department_id
            LEFT JOIN public.positions position ON position.id = employee.position_id
            {amount_join}
            WHERE period.year = %s
              AND batch.is_current = TRUE
              AND batch.status IN ('APPROVED', 'PAID')
              AND (%s::integer IS NULL OR item.department_id = %s)
            GROUP BY employee.id, employee.prefix, employee.first_name, employee.last_name,
                     department.name, position.name
            ORDER BY department.name, employee.first_name, employee.last_name, employee.id
        """.format(
            monthly_columns=monthly_columns,
            monthly_presence_columns=monthly_presence_columns,
            amount_join=amount_join,
        )
        query_params = ((pay_item_code,) if report_type in {"tax", "social_security"} else ()) + (
            year, effective_department_id, effective_department_id,
        )
        data, columns = db.fetch(query, query_params)
        rows = []
        for value in data:
            record = dict(zip(columns, value))
            months = [float(record[f"month_{month}"] or 0) for month in range(1, 13)]
            approved_months = [bool(record[f"has_month_{month}"]) for month in range(1, 13)]
            rows.append({
                "employee_id": record["employee_id"],
                "full_name": f"{record['prefix']}{record['first_name']} {record['last_name']}",
                "department_name": record["department_name"],
                "position_name": record["position_name"],
                "months": months,
                "approved_months": approved_months,
                "total": sum(months),
            })
        return {"success": True, "data": {"year": year, "department_id": effective_department_id, "report_type": report_type, "rows": rows}}
    except HTTPException:
        raise
    except Exception as error:
        logging.exception("Unable to load annual tax report")
        raise HTTPException(status_code=500, detail={"message": "ไม่สามารถโหลดรายงานภาษีประจำปีได้", "error": str(error)})


@app.get("/api/reports/monthly-payroll")
def get_monthly_payroll_report(
    year: int,
    month: int,
    department_id: int | None = None,
    organization_id: int | None = None,
    user=Depends(get_current_user),
):
    """Return the current payroll of one month, including drafts, without changing stored data."""
    try:
        if year < 2000 or year > 3000 or month < 1 or month > 12:
            raise HTTPException(status_code=400, detail="เดือนหรือปีที่เลือกไม่ถูกต้อง")
        scoped_department_id = _department_scope(user)
        effective_department_id = scoped_department_id if scoped_department_id is not None else department_id
        query = """
            SELECT item.id AS payroll_item_id,
                   employee.id AS employee_id,
                   COALESCE(employee.prefix, '') AS prefix,
                   employee.first_name,
                   employee.last_name,
                   department.name AS department_name,
                   organization.id AS organization_id,
                   COALESCE(organization.name, '–') AS organization_name,
                   employee.employee_type::text AS employee_type,
                   COALESCE(position.name, '–') AS position_name,
                   item.base_salary,
                   item.total_earnings,
                   item.total_deductions,
                   item.net_pay,
                   batch.status::text AS batch_status,
                   item_type.code AS pay_item_code,
                   item_type.name AS pay_item_name,
                   item_type.category::text AS pay_item_category,
                   line.amount
            FROM public.payroll_items item
            JOIN public.payroll_department_batches batch ON batch.id = item.department_batch_id
            JOIN public.payroll_periods period ON period.id = item.payroll_period_id
            JOIN public.employees employee ON employee.id = item.employee_id
            JOIN public.departments department ON department.id = item.department_id
            LEFT JOIN public.positions position ON position.id = employee.position_id
            LEFT JOIN public.organizations organization ON organization.id = employee.organization_id
            LEFT JOIN public.payroll_item_lines line ON line.payroll_item_id = item.id
            LEFT JOIN public.pay_item_types item_type ON item_type.id = line.pay_item_type_id
            WHERE period.year = %s
              AND period.month = %s
              AND batch.is_current = TRUE
              AND (%s::integer IS NULL OR item.department_id = %s)
              AND (%s::integer IS NULL OR employee.organization_id = %s)
            ORDER BY department.name, employee.first_name, employee.last_name,
                     employee.id, item_type.category, item_type.id
        """
        data, columns = db.fetch(query, (
            year, month,
            effective_department_id, effective_department_id,
            organization_id, organization_id,
        ))
        grouped = {}
        for value in data:
            record = dict(zip(columns, value))
            item_id = record["payroll_item_id"]
            if item_id not in grouped:
                grouped[item_id] = {
                    "employee_id": record["employee_id"],
                    "full_name": f"{record['prefix']}{record['first_name']} {record['last_name']}",
                    "department_name": record["department_name"],
                    "organization_id": record["organization_id"],
                    "organization_name": record["organization_name"],
                    "employee_type": record["employee_type"],
                    "position_name": record["position_name"],
                    "base_salary": float(record["base_salary"] or 0),
                    "total_earnings": float(record["total_earnings"] or 0),
                    "total_deductions": float(record["total_deductions"] or 0),
                    "net_pay": float(record["net_pay"] or 0),
                    "batch_status": record["batch_status"],
                    "lines": [],
                }
            if record["pay_item_code"]:
                grouped[item_id]["lines"].append({
                    "code": record["pay_item_code"],
                    "name": record["pay_item_name"],
                    "category": record["pay_item_category"],
                    "amount": float(record["amount"] or 0),
                })
        rows = list(grouped.values())
        return {
            "success": True,
            "data": {
                "year": year,
                "month": month,
                "department_id": effective_department_id,
                "organization_id": organization_id,
                "rows": rows,
                "receipts_summary": receipts_summary(rows),
            },
        }
    except HTTPException:
        raise
    except Exception as error:
        logging.exception("Unable to load monthly payroll report")
        raise HTTPException(status_code=500, detail={"message": "ไม่สามารถโหลดรายงานประจำเดือนได้", "error": str(error)})


@app.post("/api/payroll_periods", status_code=201)
def create_payroll_period(request: PayrollPeriodCreate, user=Depends(get_current_user)):
    try:
        if user["role"] not in {"hr", "admin"}:
            raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์สร้างรอบเงินเดือน")
        if request.department_id is None:
            raise HTTPException(status_code=400, detail="กรุณาเลือกฝ่ายที่ต้องการจัดทำ")
        department_id = request.department_id
        result = payroll_workflow_service.create_or_get_department_batch(
            request.year, request.month, request.pay_date,
            request.note.strip() if request.note else None, user["id"], department_id
        )
        audit_logger.log(user["id"], "CREATE_OR_OPEN", "payroll_department_batch", result["batch_id"], {"year": request.year, "month": request.month, "department_id": department_id, "existing": result["existing"]})
        return {"success": True, "data": result}
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="มีรอบเงินเดือนของเดือนและปีนี้แล้ว")
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "สร้างรอบเงินเดือนไม่สำเร็จ", "error": str(error)})


@app.delete("/api/payroll_periods/{period_id}")
def delete_payroll_period(period_id: int, user=Depends(get_current_user)):
    """Remove draft payroll data within the caller's permitted scope."""
    try:
        if user["role"] not in {"hr", "director", "admin"}:
            raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์ลบรอบเงินเดือน")
        with db.transaction() as cursor:
            cursor.execute("SELECT id FROM public.payroll_periods WHERE id = %s FOR UPDATE", (period_id,))
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบรอบเงินเดือน")
            cursor.execute("SELECT id, status FROM public.payroll_department_batches WHERE payroll_period_id = %s FOR UPDATE", (period_id,))
            batches = cursor.fetchall()
            if user["role"] == "hr":
                department_id = user.get("department_id")
                if department_id is None:
                    raise HTTPException(status_code=403, detail="บัญชีพนักงานฝ่ายธุรการยังไม่ได้ผูกกับฝ่าย จึงไม่สามารถลบรอบได้")
                cursor.execute(
                    "SELECT id, status FROM public.payroll_department_batches WHERE payroll_period_id = %s AND department_id = %s FOR UPDATE",
                    (period_id, department_id),
                )
                own_batch = cursor.fetchone()
                if own_batch is None:
                    raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์ลบรอบเงินเดือนของฝ่ายนี้")
                if own_batch[1] != "DRAFT":
                    raise ValueError("ลบได้เฉพาะรอบของฝ่ายที่ยังเป็นแบบร่างเท่านั้น")
                batch_ids = [own_batch[0]]
            else:
                if any(status != "DRAFT" for _, status in batches):
                    raise ValueError("ลบได้เฉพาะรอบที่ทุกฝ่ายยังเป็นแบบร่างเท่านั้น")
                batch_ids = [batch_id for batch_id, _ in batches]
            if batch_ids:
                cursor.execute("SELECT id FROM public.payroll_items WHERE department_batch_id = ANY(%s)", (batch_ids,))
                item_ids = [row[0] for row in cursor.fetchall()]
                if item_ids:
                    cursor.execute("DELETE FROM public.payslip_email_deliveries WHERE payroll_item_id = ANY(%s)", (item_ids,))
                    cursor.execute("DELETE FROM public.payroll_item_lines WHERE payroll_item_id = ANY(%s)", (item_ids,))
                cursor.execute("DELETE FROM public.payroll_items WHERE department_batch_id = ANY(%s)", (batch_ids,))
                cursor.execute("DELETE FROM public.payroll_batch_employee_exclusions WHERE department_batch_id = ANY(%s)", (batch_ids,))
                cursor.execute("DELETE FROM public.payroll_department_batches WHERE id = ANY(%s)", (batch_ids,))
            cursor.execute("SELECT COUNT(*) FROM public.payroll_department_batches WHERE payroll_period_id = %s", (period_id,))
            if cursor.fetchone()[0] == 0:
                cursor.execute("DELETE FROM public.payroll_periods WHERE id = %s", (period_id,))
        audit_logger.log(user["id"], "DELETE_PAYROLL_PERIOD", "payroll_period", period_id, {})
        return {"success": True}
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "ไม่สามารถลบรอบเงินเดือนได้", "error": str(error)})


@app.post("/api/payroll_department_batches/{batch_id}/revisions", status_code=201)
def create_payroll_revision(batch_id: int, request: PayrollRevisionCreate, user=Depends(get_current_user)):
    if user["role"] == "reviewer":
        raise HTTPException(status_code=403, detail="ผู้ตรวจสอบไม่สามารถแก้ไขรอบเงินเดือนได้")
    batch = _ensure_batch_access(batch_id, user)
    try:
        revision_id = payroll_workflow_service.create_revision(batch_id, request.revision_type, request.reason, user["id"])
        audit_logger.log(user["id"], "CREATE_PAYROLL_REVISION", "payroll_department_batch", revision_id, {"source_batch_id": batch_id, "department_id": batch["department_id"], "reason": request.reason})
        return {"success": True, "data": {"batch_id": revision_id}}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception:
        # Return a normal API response so CORS middleware can add its headers;
        # the browser should never mask a server-side revision error as CORS.
        raise HTTPException(status_code=500, detail="สร้างฉบับแก้ไขไม่สำเร็จ กรุณาลองใหม่อีกครั้ง")


@app.get("/api/payroll_department_batches/{batch_id}/history")
def get_payroll_batch_history(batch_id: int, user=Depends(get_current_user)):
    # HR users may inspect previous versions of their own department. Global
    # roles keep access to every department through the normal scope helper.
    _ensure_batch_access(batch_id, user)
    try:
        return {"success": True, "data": payroll_periods_service.batch_history(batch_id)}
    except Exception:
        raise HTTPException(status_code=500, detail="ไม่สามารถโหลดประวัติฉบับเงินเดือนได้")


@app.post("/api/payroll_department_batches/{batch_id}/restore/{source_batch_id}", status_code=201)
def restore_payroll_batch_version(batch_id: int, source_batch_id: int, user=Depends(get_current_user)):
    if user["role"] not in {"hr", "admin"}:
        raise HTTPException(status_code=403, detail="เฉพาะพนักงานฝ่ายธุรการหรือแอดมินเท่านั้นที่กู้คืนฉบับได้")
    current = _ensure_batch_access(batch_id, user)
    source = _ensure_batch_access(source_batch_id, user)
    if current["department_id"] != source["department_id"]:
        raise HTTPException(status_code=400, detail="ฉบับที่เลือกไม่ได้อยู่ในฝ่ายเดียวกัน")
    try:
        restored_id = payroll_workflow_service.restore_revision(batch_id, source_batch_id, user["id"])
        audit_logger.log(
            user["id"], "RESTORE_PAYROLL_VERSION", "payroll_department_batch", restored_id,
            {"current_batch_id": batch_id, "source_batch_id": source_batch_id, "department_id": current["department_id"]},
        )
        return {"success": True, "data": {"batch_id": restored_id}}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception:
        logging.exception("Restore payroll version failed")
        raise HTTPException(status_code=500, detail="กู้คืนฉบับเงินเดือนไม่สำเร็จ กรุณาลองใหม่อีกครั้ง")


@app.put("/api/payroll_department_batches/{batch_id}/items")
def save_payroll_batch_items(batch_id: int, request: PayrollBatchSave, user=Depends(get_current_user)):
    try:
        if user["role"] == "reviewer":
            raise HTTPException(status_code=403, detail="ผู้ตรวจสอบดูข้อมูลได้ แต่แก้ไขตารางเงินเดือนไม่ได้")
        batch = _ensure_batch_access(batch_id, user)
        edit_version = payroll_workflow_service.save_batch_items(
            batch_id,
            batch["department_id"],
            [row.model_dump() for row in request.rows],
            [note.model_dump() for note in request.change_notes],
            user["id"],
            request.expected_version,
        )
        audit_logger.log(user["id"], "SAVE_ITEMS", "payroll_batch", batch_id, {
            "row_count": len(request.rows),
            "change_note_count": len(request.change_notes),
        })
        return {"success": True, "data": {"edit_version": edit_version}}
    except HTTPException:
        raise
    except StalePayrollVersionError as error:
        raise HTTPException(status_code=409, detail=str(error))
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={"message": "บันทึกตารางเงินเดือนไม่สำเร็จ", "error": str(error)},
        )


@app.get("/api/payroll_department_batches/{batch_id}/change-notes")
def get_payroll_change_notes(batch_id: int, user=Depends(get_current_user)):
    batch = _ensure_batch_access(batch_id, user)
    note_query = (
        """SELECT note.id, note.employee_id, note.field_code, note.old_value, note.new_value,
                  note.reason, note.changed_at,
                  COALESCE(note.employee_name,
                      CONCAT(COALESCE(employee.prefix, ''), employee.first_name, ' ', employee.last_name)
                  ) AS employee_name,
                  COALESCE(note.editor_name, editor.full_name, editor.username) AS changed_by_name
           FROM public.payroll_change_notes note
           LEFT JOIN public.employees employee ON employee.id = note.employee_id
           LEFT JOIN public.users editor ON editor.id = note.changed_by_id
           WHERE note.department_batch_id = %s
           ORDER BY note.changed_at DESC, note.id DESC""",
        (batch["id"],),
    )
    previous_query = (
        """WITH current_batch AS (
               SELECT batch.department_id, period.year, period.month
               FROM public.payroll_department_batches batch
               JOIN public.payroll_periods period ON period.id = batch.payroll_period_id
               WHERE batch.id = %s
           ), previous_batch AS (
               SELECT batch.id
               FROM public.payroll_department_batches batch
               JOIN public.payroll_periods period ON period.id = batch.payroll_period_id
               CROSS JOIN current_batch current
               WHERE batch.department_id = current.department_id
                 AND batch.is_current = TRUE
                 AND (period.year, period.month) < (current.year, current.month)
               ORDER BY period.year DESC, period.month DESC, batch.id DESC
               LIMIT 1
           )
           SELECT item.employee_id, item_type.code AS field_code, line.amount
           FROM previous_batch previous
           JOIN public.payroll_items item ON item.department_batch_id = previous.id
           JOIN public.payroll_item_lines line ON line.payroll_item_id = item.id
           JOIN public.pay_item_types item_type ON item_type.id = line.pay_item_type_id
           ORDER BY item.employee_id, item_type.code""",
        (batch["id"],),
    )
    (note_data, note_columns), (previous_data, previous_columns) = db.fetch_many(
        [note_query, previous_query]
    )
    return {
        "success": True,
        "data": {
            "notes": [dict(zip(note_columns, row)) for row in note_data],
            "previous_values": [dict(zip(previous_columns, row)) for row in previous_data],
            "current_version": payroll_workflow_service.current_batch_version(batch["id"]),
        },
    }


@app.get("/api/payroll_department_batches/{batch_id}/version")
def get_payroll_batch_version(batch_id: int, user=Depends(get_current_user)):
    batch = _ensure_batch_access(batch_id, user)
    return {"success": True, "data": {"edit_version": payroll_workflow_service.current_batch_version(batch["id"])}}


@app.post("/api/payroll_department_batches/{batch_id}/action")
def change_payroll_batch_status(batch_id: int, request: PayrollBatchAction, user=Depends(get_current_user)):
    try:
        reviewing = request.action == "review"
        if request.action == "reject":
            review_state, _ = db.fetch("SELECT review_state FROM public.payroll_department_batches WHERE id = %s", (batch_id,))
            if not review_state:
                raise HTTPException(status_code=404, detail="ไม่พบรายการฝ่ายของรอบเงินเดือน")
            reviewing = review_state[0][0] == "PENDING_REVIEW"
        batch = _ensure_batch_access(batch_id, user, allow_approval=request.action in {"approve", "reject"} and not reviewing)
        if request.action == "submit" and user["role"] not in {"hr", "admin"}:
            raise HTTPException(status_code=403, detail="บัญชีนี้ไม่มีสิทธิ์ส่งรอบเงินเดือน")
        if reviewing and not _can_review(user):
            raise HTTPException(status_code=403, detail="ขั้นตอนนี้ทำได้เฉพาะผู้ตรวจสอบ")
        if request.action == "approve" and user["role"] == "reviewer":
            raise HTTPException(status_code=403, detail="ผู้ตรวจสอบไม่สามารถอนุมัติรอบเงินเดือนได้")
        is_authorized_admin = user["role"] == "admin" and bool(user.get("can_approve_payroll"))
        if request.action in {"approve", "reject"} and not reviewing and batch.get("submitted_by_id") == user["id"] and not is_authorized_admin:
            raise HTTPException(status_code=403, detail="ไม่สามารถอนุมัติหรือส่งกลับแก้ไขรายการที่ตนเองส่งอนุมัติได้")
        payroll_workflow_service.change_batch_status(
            batch_id, request.action, user["id"], request.reject_reason.strip() if request.reject_reason else None,
            request.expected_version,
        )
        audit_logger.log(user["id"], request.action.upper(), "payroll_batch", batch_id, {
            "submitted_by_same_user": batch.get("submitted_by_id") == user["id"],
        })
        return {"success": True, "data": {"department_id": batch["department_id"]}}
    except HTTPException:
        raise
    except StalePayrollVersionError as error:
        raise HTTPException(status_code=409, detail=str(error))
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "เปลี่ยนสถานะรายการไม่สำเร็จ", "error": str(error)})


@app.post("/api/payslip-email-deliveries/{payroll_item_id}/send")
def send_payslip_email(payroll_item_id: int, user=Depends(get_current_user)):
    try:
        if user["role"] == "reviewer":
            raise HTTPException(status_code=403, detail="ผู้ตรวจสอบไม่สามารถส่งสลิปเงินเดือนได้")
        _ensure_payroll_item_access(payroll_item_id, user)
        recipient = payslip_email_service.send_payslip(payroll_item_id)
        audit_logger.log(user["id"], "SEND_EMAIL", "payroll_item", payroll_item_id, {"recipient": recipient})
        return {"success": True, "data": {"recipient": recipient}}
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "ส่งอีเมลไม่สำเร็จ", "error": str(error)})


@app.get("/api/payslip-email-deliveries/{payroll_item_id}/pdf")
def view_payslip_pdf(payroll_item_id: int, user=Depends(get_current_user)):
    try:
        if user["role"] not in {"hr", "director", "admin", "reviewer"}:
            raise HTTPException(status_code=403, detail="ไม่มีสิทธิ์ดูสลิปเงินเดือน")
        _ensure_payroll_item_access(payroll_item_id, user)
        from fastapi.responses import Response
        pdf_data, filename = payslip_email_service.build_payslip_pdf(payroll_item_id, lock_for_email=False)
        return Response(
            content=pdf_data,
            media_type="application/pdf",
            headers={"Content-Disposition": f'inline; filename="{filename}"'}
        )
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "สร้างไฟล์สลิปไม่สำเร็จ", "error": str(error)})

@app.get("/api/payroll_items")
def get_payroll_items(user=Depends(get_current_user)):
    try:
        _require_global_payroll_role(user)
        payroll_items = payroll_items_service.dump()

        return {
            "success": True,
            "count": len(payroll_items),
            "data": payroll_items
        }

    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถดึงข้อมูลรอบการจ่ายเงินได้",
                "error": str(error)
            }
        )

@app.get("/api/payroll_department_batches")
def get_payroll_department_batches(user=Depends(get_current_user)):
    try:
        _require_global_payroll_role(user)
        batches = payroll_department_batches_service.dump()

        return {
            "success": True,
            "count": len(batches),
            "data": batches
        }

    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถดึงข้อมูลการอนุมัติได้",
                "error": str(error)
            }
        )

@app.get("/api/pay_item_types")
def get_pay_item_types(user=Depends(get_current_user)):
    try:
        pay_item_types = pay_item_types_service.dump()

        return {
            "success": True,
            "count": len(pay_item_types),
            "data": pay_item_types
        }

    except Exception as error:
        raise HTTPException(
            status_code=500,
            detail={
                "message": "ไม่สามารถดึงข้อมูลรอบการจ่ายเงินได้",
                "error": str(error)
            }
        )


@app.post("/api/pay_item_types", status_code=201)
def create_pay_item_type(request: PayItemTypeCreate, user=Depends(get_current_user)):
    try:
        _require_payroll_role(user)
        if user["role"] in {"director", "reviewer"}:
            raise HTTPException(status_code=403, detail="ผู้บริหารไม่สามารถเพิ่มประเภทรายการเงินเดือนได้")
        item_type = pay_item_types_service.create(request.name, request.category)
        audit_logger.log(user["id"], "CREATE_PAY_ITEM_TYPE", "pay_item_type", item_type["id"], {"name": item_type["name"], "category": item_type["category"]})
        return {"success": True, "data": item_type}
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "ไม่สามารถเพิ่มประเภทรายการเงินเดือนได้", "error": str(error)})


@app.post("/api/pay_item_types/merge/preview")
def preview_merge_pay_item_types(request: PayItemTypeMerge, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        return {"success": True, "data": pay_item_types_service.merge_preview(request.source_id, request.target_id)}
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "ดูตัวอย่างการรวมรายการไม่สำเร็จ", "error": str(error)})


@app.post("/api/pay_item_types/merge")
def merge_pay_item_types(request: PayItemTypeMerge, user=Depends(get_current_user)):
    try:
        _require_admin(user)
        result = pay_item_types_service.merge(request.source_id, request.target_id)
        audit_logger.log(user["id"], "MERGE_PAY_ITEM_TYPES", "pay_item_type", request.target_id, {"source_id": request.source_id, "target_id": request.target_id, **result})
        return {"success": True, "data": result}
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "รวมรายการไม่สำเร็จ", "error": str(error)})


@app.patch("/api/pay_item_types/{item_type_id}")
def rename_pay_item_type(item_type_id: int, request: PayItemTypeRename, user=Depends(get_current_user)):
    try:
        _require_payroll_role(user)
        if user["role"] in {"director", "reviewer"}:
            raise HTTPException(status_code=403, detail="ผู้บริหารไม่สามารถแก้ไขประเภทรายการเงินเดือนได้")
        item_type = pay_item_types_service.rename(item_type_id, request.name)
        audit_logger.log(user["id"], "RENAME_PAY_ITEM_TYPE", "pay_item_type", item_type_id, {"name": item_type["name"]})
        return {"success": True, "data": item_type}
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "แก้ชื่อประเภทรายการไม่สำเร็จ", "error": str(error)})


@app.put("/api/payroll_department_batches/{batch_id}/columns")
def update_payroll_batch_columns(batch_id: int, request: PayrollBatchColumnsUpdate, user=Depends(get_current_user)):
    try:
        batch = _ensure_batch_access(batch_id, user)
        if user["role"] in {"director", "reviewer"}:
            raise HTTPException(status_code=403, detail="ผู้บริหารไม่สามารถแก้ไขประเภทรายการเงินเดือนได้")
        codes = payroll_workflow_service.update_visible_columns(
            batch_id, batch["department_id"], request.codes, user["id"]
        )
        audit_logger.log(user["id"], "UPDATE_PAYROLL_COLUMNS", "payroll_batch", batch_id, {"codes": codes})
        return {"success": True, "data": {"codes": codes}}
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail={"message": "บันทึกคอลัมน์ไม่สำเร็จ", "error": str(error)})
