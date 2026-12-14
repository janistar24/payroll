from uuid import uuid4

from DBHelper import DBHelper


class Employees:

    def __init__(self):
        self.db = DBHelper()

    @staticmethod
    def _technical_employee_code(employee):
        """Create a hidden legacy identifier only when a new record has none."""
        supplied = (employee.employee_code or "").strip()
        return supplied or f"SYS-{uuid4().hex[:24].upper()}"

    def dump(self, department_id=None):
        data, columns = self.db.fetch(
            """
            SELECT
                employee.*,
                department.code AS department_code,
                department.name AS department_name,
                organization.name AS organization_name,
                position.code AS position_code,
                position.name AS position_name,
                position.level AS position_level
            FROM public.employees employee
            LEFT JOIN public.departments department ON department.id = employee.department_id
            LEFT JOIN public.organizations organization ON organization.id = employee.organization_id
            LEFT JOIN public.positions position ON position.id = employee.position_id
            WHERE employee.status <> 'TERMINATED'
              AND (%s::integer IS NULL OR employee.department_id = %s)
            ORDER BY employee.employee_code
            """,
            (department_id, department_id)
        )

        employees = []

        for row in data:
            employees.append(dict(zip(columns, row)))

        return employees

    def read(self, employee_id):
        data, columns = self.db.fetch(
            """
            SELECT employee.*,
                   department.code AS department_code,
                   department.name AS department_name,
                   organization.name AS organization_name,
                   position.code AS position_code,
                   position.name AS position_name,
                   position.level AS position_level
            FROM public.employees employee
            LEFT JOIN public.departments department ON department.id = employee.department_id
            LEFT JOIN public.organizations organization ON organization.id = employee.organization_id
            LEFT JOIN public.positions position ON position.id = employee.position_id
            WHERE employee.id = %s
            """,
            (employee_id,)
        )

        if len(data) == 0:
            return (
                {
                    "Is Error": True,
                    "Error Message": (
                        "ไม่พบข้อมูลพนักงาน"
                    )
                },
                {}
            )

        employee = dict(zip(columns, data[0]))

        return (
            {
                "Is Error": False,
                "Error Message": ""
            },
            employee
        )

    @staticmethod
    def _validate_references(cursor, department_id, position_id, organization_id):
        if department_id is not None:
            cursor.execute(
                "SELECT id FROM public.departments WHERE id = %s AND is_active = TRUE",
                (department_id,)
            )
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบหน่วยงานที่เปิดใช้งาน")

        if position_id is not None:
            cursor.execute(
                "SELECT id FROM public.positions WHERE id = %s AND is_active = TRUE",
                (position_id,)
            )
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบตำแหน่งที่เปิดใช้งาน")
        if organization_id is not None:
            cursor.execute("SELECT id FROM public.organizations WHERE id = %s AND is_active = TRUE", (organization_id,))
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบหน่วยงานที่เปิดใช้งาน")

    def create(self, employee):
        with self.db.transaction() as cursor:
            employee.employee_code = self._technical_employee_code(employee)
            self._validate_references(
                cursor,
                employee.department_id,
                employee.position_id,
                employee.organization_id
            )
            cursor.execute(
                """
                INSERT INTO public.employees (
                    employee_code,
                    national_id,
                    prefix,
                    first_name,
                    last_name,
                    department_id,
                    organization_id,
                    position_id,
                    employee_type,
                    employee_type_other,
                    status,
                    birth_date,
                    start_date,
                    end_date,
                    email,
                    phone,
                    bank_name,
                    bank_account_no,
                    base_salary
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s, %s, %s, %s
                )
                RETURNING id
                """,
                (
                    employee.employee_code.strip(),
                    employee.national_id.strip(),
                    employee.prefix.strip() if employee.prefix else None,
                    employee.first_name.strip(),
                    employee.last_name.strip(),
                    employee.department_id,
                    employee.organization_id,
                    employee.position_id,
                    employee.employee_type,
                    employee.employee_type_other.strip() if employee.employee_type_other else None,
                    employee.status,
                    employee.birth_date,
                    employee.start_date,
                    employee.end_date,
                    employee.email.strip() if employee.email else None,
                    employee.phone.strip() if employee.phone else None,
                    employee.bank_name.strip() if employee.bank_name else None,
                    employee.bank_account_no.strip() if employee.bank_account_no else None,
                    employee.base_salary
                )
            )
            return cursor.fetchone()[0]

    def update(self, employee_id, employee, changed_by_id=None):
        with self.db.transaction() as cursor:
            cursor.execute(
                "SELECT base_salary FROM public.employees WHERE id = %s FOR UPDATE",
                (employee_id,)
            )
            previous = cursor.fetchone()
            if previous is None:
                return False
            previous_salary = previous[0]
            # A blank value comes from the new code-free UI.  Preserve the
            # existing technical identifier so historical payroll links stay intact.
            if not (employee.employee_code or "").strip():
                cursor.execute(
                    "SELECT employee_code FROM public.employees WHERE id = %s",
                    (employee_id,)
                )
                current = cursor.fetchone()
                if current is None:
                    return False
                employee.employee_code = current[0]
            self._validate_references(
                cursor,
                employee.department_id,
                employee.position_id,
                employee.organization_id
            )
            cursor.execute(
                """
                UPDATE public.employees
                SET employee_code = %s,
                    national_id = %s,
                    prefix = %s,
                    first_name = %s,
                    last_name = %s,
                    department_id = %s,
                    organization_id = %s,
                    position_id = %s,
                    employee_type = %s,
                employee_type_other = %s,
                status = %s,
                birth_date = %s,
                start_date = %s,
                    end_date = %s,
                    email = %s,
                    phone = %s,
                    bank_name = %s,
                    bank_account_no = %s,
                    base_salary = %s,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id
                """,
                (
                    employee.employee_code.strip(),
                    employee.national_id.strip(),
                    employee.prefix.strip() if employee.prefix else None,
                    employee.first_name.strip(),
                    employee.last_name.strip(),
                    employee.department_id,
                    employee.organization_id,
                    employee.position_id,
                    employee.employee_type,
                    employee.employee_type_other.strip() if employee.employee_type_other else None,
                    employee.status,
                    employee.birth_date,
                    employee.start_date,
                    employee.end_date,
                    employee.email.strip() if employee.email else None,
                    employee.phone.strip() if employee.phone else None,
                    employee.bank_name.strip() if employee.bank_name else None,
                    employee.bank_account_no.strip() if employee.bank_account_no else None,
                    employee.base_salary,
                    employee_id
                )
            )
            if cursor.fetchone() is None:
                return False

            if employee.base_salary != previous_salary:
                # A full-month item follows the employee's directory salary
                # until its batch is approved. Daily calculations and historic
                # versions remain period-specific snapshots.
                cursor.execute(
                    """
                    UPDATE public.payroll_items AS item
                    SET base_salary = %s,
                        full_month_salary = %s,
                        total_earnings = item.total_earnings - item.base_salary + %s,
                        net_pay = item.net_pay - item.base_salary + %s
                    FROM public.payroll_department_batches AS batch
                    WHERE item.department_batch_id = batch.id
                      AND item.employee_id = %s
                      AND batch.is_current = TRUE
                      AND batch.status IN ('DRAFT', 'REJECTED')
                      AND item.calculation_method = 'FULL_MONTH'
                      AND (item.base_salary = %s OR item.base_salary = 0)
                    RETURNING item.department_batch_id, item.payroll_period_id
                    """,
                    (employee.base_salary, employee.base_salary,
                     employee.base_salary, employee.base_salary,
                     employee_id, previous_salary),
                )
                affected = cursor.fetchall()
                if affected:
                    batch_ids = list({row[0] for row in affected})
                    period_ids = list({row[1] for row in affected})
                    cursor.execute(
                        """UPDATE public.payroll_department_batches
                           SET edit_version = edit_version + 1,
                               last_edited_at = NOW(),
                               last_edited_by_id = %s
                           WHERE id = ANY(%s)""",
                        (changed_by_id, batch_ids),
                    )
                    cursor.execute(
                        "UPDATE public.payroll_periods SET updated_at = NOW() WHERE id = ANY(%s)",
                        (period_ids,),
                    )
            return True

    def update_status(self, employee_id, status):
        with self.db.transaction() as cursor:
            cursor.execute(
                """
                UPDATE public.employees
                SET status = %s,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id
                """,
                (status, employee_id)
            )
            return cursor.fetchone() is not None

    def update_email(self, employee_id, email):
        with self.db.transaction() as cursor:
            cursor.execute(
                """
                UPDATE public.employees
                SET email = %s,
                    updated_at = NOW()
                WHERE id = %s
                RETURNING id
                """,
                (email.strip(), employee_id)
            )
            return cursor.fetchone() is not None
