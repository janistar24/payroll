"""Aggregations for the monthly payroll report, kept free of database access."""

# Rows 8, 9 and 10 of the receipts table, by the exact organization name stored in the database.
SCHOOL_ORGANIZATIONS = (
    "โรงเรียนเทศบาลตาคลี (ขุนตาคลีคณะกิจ)",
    "ศูนย์พัฒนาเด็กเล็กโรงเรียนเทศบาลตาคลี (ขุนตาคลีคณะกิจ)",
    "ศูนย์พัฒนาเด็กเล็กเทศบาลเมืองตาคลี (บ้านโพนทอง)",
)
HEALTH_ORGANIZATION = "ศูนย์บริการสาธารณสุข"
HEALTH_ROW_LABEL = "ค่าใช้จ่ายให้หน่วยบริการสาธารณสุข"
_UNIT_ORGANIZATIONS = frozenset(SCHOOL_ORGANIZATIONS) | {HEALTH_ORGANIZATION}

# Hired staff (พนักงานจ้าง) are general employees plus mission employees.
_HIRED = ("GENERAL_EMPLOYEE", "MISSION_EMPLOYEE")

# (no, label, employee_type(s), field): field is "base" or a pay item code.
_BY_EMPLOYEE_TYPE = (
    (1, "เงินเดือน", "CIVIL_SERVANT", "base"),
    (2, "เงินเพิ่ม", "CIVIL_SERVANT", "EXTRA_PAY"),
    (3, "เงินประจำตำแหน่ง", "CIVIL_SERVANT", "POS_ALLOW"),
    (4, "ค่าจ้าง", "PERMANENT_WORKER", "base"),
    (5, "ค่าตอบแทนพนักงานจ้าง", _HIRED, "base"),
    (6, "เงินค่าครองชีพ", _HIRED, "EXTRA_PAY"),
    (7, "เงินเพิ่มต่างๆ ของลูกจ้างประจำ", "PERMANENT_WORKER", "EXTRA_PAY"),
)


# TEMPORARY (December 2569): extra pay was keyed as one lump, so a civil servant's
# living allowance cannot be read directly. It is the top-up that brings salary plus
# extra pay to exactly this floor. Delete this rule once living allowance is stored
# as its own pay item and read that column instead.
LIVING_ALLOWANCE_FLOOR = 14600.0


def _is_living_allowance_top_up(row):
    extra = _line_amount(row, "EXTRA_PAY")
    return extra > 0 and abs(_number(row.get("base_salary")) + extra - LIVING_ALLOWANCE_FLOOR) < 0.005


def _number(value):
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def _line_amount(row, code):
    return sum(_number(line.get("amount")) for line in row.get("lines") or [] if line.get("code") == code)


def _school_receipts(row):
    """Base salary plus every earning line (extra pay, วิทยฐานะ and the like); deductions are left out."""
    earnings = sum(
        _number(line.get("amount")) for line in row.get("lines") or [] if line.get("category") == "EARNING"
    )
    return _number(row.get("base_salary")) + earnings


def receipts_summary(rows):
    """Return the 11 summary rows of the monthly receipts table.

    Rows 8-11 follow the organization (three schools and the health service).
    Rows 1-7 follow the employee type and skip everyone whose organization is
    one of those four units, so every employee is counted once and the rows add
    up to the report's total earnings.
    """
    summary = []
    for no, label, employee_type, field in _BY_EMPLOYEE_TYPE:
        total = 0.0
        for row in rows:
            types = (employee_type,) if isinstance(employee_type, str) else employee_type
            if row.get("employee_type") not in types or row.get("organization_name") in _UNIT_ORGANIZATIONS:
                continue
            if field == "base":
                total += _number(row.get("base_salary"))
            elif field == "EXTRA_PAY" and no == 2:
                total += 0.0 if _is_living_allowance_top_up(row) else _line_amount(row, field)
            else:
                total += _line_amount(row, field)
        if no == 6:
            total += sum(
                _line_amount(row, "EXTRA_PAY")
                for row in rows
                if row.get("employee_type") == "CIVIL_SERVANT"
                and row.get("organization_name") not in _UNIT_ORGANIZATIONS
                and _is_living_allowance_top_up(row)
            )
        summary.append({"no": no, "label": label, "amount": round(total, 2)})

    for offset, organization in enumerate(SCHOOL_ORGANIZATIONS):
        total = sum(_school_receipts(row) for row in rows if row.get("organization_name") == organization)
        summary.append({"no": 8 + offset, "label": f"ค่าใช้จ่ายให้หน่วยงาน{organization}", "amount": round(total, 2)})

    total = sum(_number(row.get("total_earnings")) for row in rows if row.get("organization_name") == HEALTH_ORGANIZATION)
    summary.append({"no": 11, "label": HEALTH_ROW_LABEL, "amount": round(total, 2)})
    return summary
