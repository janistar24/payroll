from payroll_reports import (
    HEALTH_ORGANIZATION,
    SCHOOL_ORGANIZATIONS,
    receipts_summary,
)


def make_row(employee_type, base, lines=(), organization="เทศบาลเมืองตาคลี", earnings=None):
    line_list = [{"code": code, "category": "EARNING", "amount": amount} for code, amount in lines]
    return {
        "employee_type": employee_type,
        "organization_name": organization,
        "base_salary": base,
        "total_earnings": earnings if earnings is not None else base + sum(amount for _, amount in lines),
        "lines": line_list,
    }


def amounts(rows):
    return {item["no"]: item["amount"] for item in receipts_summary(rows)}


def test_rows_one_to_seven_follow_employee_type():
    rows = [
        make_row("CIVIL_SERVANT", 30000, [("EXTRA_PAY", 1000), ("POS_ALLOW", 2000)]),
        make_row("CIVIL_SERVANT", 20000, [("EXTRA_PAY", 500)]),
        make_row("PERMANENT_WORKER", 12000, [("EXTRA_PAY", 300)]),
        make_row("GENERAL_EMPLOYEE", 9000, [("EXTRA_PAY", 700)]),
        make_row("CONTRACT_EMPLOYEE", 8000, [("EXTRA_PAY", 900)]),
    ]
    result = amounts(rows)
    assert result[1] == 50000
    assert result[2] == 1500
    assert result[3] == 2000
    assert result[4] == 12000
    assert result[5] == 9000
    assert result[6] == 700
    assert result[7] == 300


def test_mission_employees_count_with_general_employees_in_rows_five_and_six():
    rows = [
        make_row("GENERAL_EMPLOYEE", 9000, [("EXTRA_PAY", 700)]),
        make_row("MISSION_EMPLOYEE", 11380, [("EXTRA_PAY", 2000)]),
    ]
    result = amounts(rows)
    assert result[5] == 20380
    assert result[6] == 2700


def test_civil_servant_top_up_to_the_floor_counts_as_living_allowance_in_row_six():
    # Interim rule: salary + extra pay reaching exactly the 14,600 floor is a living allowance.
    rows = [
        make_row("CIVIL_SERVANT", 14030, [("EXTRA_PAY", 570)]),
        make_row("CIVIL_SERVANT", 40000, [("EXTRA_PAY", 5600)]),
        make_row("CIVIL_SERVANT", 29340, [("EXTRA_PAY", 610)]),
        make_row("GENERAL_EMPLOYEE", 9000, [("EXTRA_PAY", 2000)]),
    ]
    result = amounts(rows)
    assert result[2] == 6210
    assert result[6] == 2570


def test_living_allowance_rule_applies_per_employee_not_per_line_amount():
    rows = [make_row("CIVIL_SERVANT", 20000, [("EXTRA_PAY", 570)])]
    result = amounts(rows)
    assert result[2] == 570
    assert result[6] == 0


def test_same_employee_in_two_departments_is_summed():
    rows = [make_row("CIVIL_SERVANT", 10000), make_row("CIVIL_SERVANT", 5000)]
    assert amounts(rows)[1] == 15000


def test_organization_rows_sum_total_earnings_of_that_organization():
    school, day_care, day_care_school = SCHOOL_ORGANIZATIONS
    rows = [
        make_row("CIVIL_SERVANT", 40000, [("POS_ALLOW", 3000)], organization=school),
        make_row("GENERAL_EMPLOYEE", 9000, organization=school),
        make_row("GENERAL_EMPLOYEE", 8000, organization=day_care),
        make_row("GENERAL_EMPLOYEE", 7000, organization=day_care_school),
        make_row("GENERAL_EMPLOYEE", 6000, organization="เทศบาลเมืองตาคลี"),
    ]
    result = amounts(rows)
    assert result[8] == 52000
    assert result[9] == 8000
    assert result[10] == 7000


def test_health_row_sums_total_earnings_of_health_organization():
    rows = [
        make_row("GENERAL_EMPLOYEE", 9000, [("EXTRA_PAY", 500)], organization=HEALTH_ORGANIZATION),
        make_row("CIVIL_SERVANT", 20000, organization=HEALTH_ORGANIZATION),
        make_row("CIVIL_SERVANT", 15000, organization="เทศบาลเมืองตาคลี"),
    ]
    assert amounts(rows)[11] == 29500


def test_rows_one_to_seven_skip_people_counted_in_rows_eight_to_eleven():
    school = SCHOOL_ORGANIZATIONS[0]
    rows = [
        make_row("CIVIL_SERVANT", 40000, [("EXTRA_PAY", 100), ("POS_ALLOW", 200)], organization=school),
        make_row("CIVIL_SERVANT", 54090, [("EXTRA_PAY", 300)], organization=HEALTH_ORGANIZATION),
        make_row("PERMANENT_WORKER", 22760, [("EXTRA_PAY", 50)], organization=SCHOOL_ORGANIZATIONS[1]),
        make_row("GENERAL_EMPLOYEE", 9000, [("EXTRA_PAY", 2000)], organization=HEALTH_ORGANIZATION),
        make_row("CIVIL_SERVANT", 10000),
    ]
    result = amounts(rows)
    assert result[1] == 10000
    assert result[2] == 0 and result[3] == 0
    assert result[4] == 0 and result[5] == 0 and result[6] == 0 and result[7] == 0
    assert result[8] == 40300
    assert result[9] == 22810
    assert result[11] == 54390 + 11000


def test_people_with_other_or_no_organization_stay_in_rows_one_to_seven():
    rows = [
        make_row("CIVIL_SERVANT", 32450, organization="สถานีขนส่งผู้โดยสารเทศบาลเมืองตาคลี"),
        make_row("CIVIL_SERVANT", 1000, organization=None),
        make_row("CIVIL_SERVANT", 500, organization="–"),
    ]
    assert amounts(rows)[1] == 33950


def test_grand_total_of_all_rows_counts_everyone_once():
    school = SCHOOL_ORGANIZATIONS[2]
    rows = [
        make_row("CIVIL_SERVANT", 30000, [("EXTRA_PAY", 1000), ("POS_ALLOW", 2000)]),
        make_row("PERMANENT_WORKER", 12000, [("EXTRA_PAY", 300)]),
        make_row("GENERAL_EMPLOYEE", 9000, [("EXTRA_PAY", 2000)]),
        make_row("CIVIL_SERVANT", 40000, [("POS_ALLOW", 3000)], organization=school),
        make_row("GENERAL_EMPLOYEE", 9000, organization=HEALTH_ORGANIZATION),
    ]
    assert sum(amounts(rows).values()) == sum(row["total_earnings"] for row in rows)


def test_empty_report_has_eleven_zero_rows():
    result = receipts_summary([])
    assert [item["no"] for item in result] == list(range(1, 12))
    assert all(item["amount"] == 0 for item in result)


def test_missing_fields_do_not_crash_and_amounts_round_to_cents():
    rows = [{"base_salary": 0.1, "lines": []}, make_row("CIVIL_SERVANT", 0.1)]
    assert amounts(rows)[1] == 0.1
    rows = [make_row("CIVIL_SERVANT", 0.1), make_row("CIVIL_SERVANT", 0.2)]
    assert amounts(rows)[1] == 0.3


def test_labels_are_fixed_and_ordered():
    labels = [item["label"] for item in receipts_summary([])]
    assert labels[:7] == [
        "เงินเดือน", "เงินเพิ่ม", "เงินประจำตำแหน่ง", "ค่าจ้าง",
        "ค่าตอบแทนพนักงานจ้าง", "เงินค่าครองชีพ", "เงินเพิ่มต่างๆ ของลูกจ้างประจำ",
    ]
    assert labels[7] == f"ค่าใช้จ่ายให้หน่วยงาน{SCHOOL_ORGANIZATIONS[0]}"
    assert labels[10] == "ค่าใช้จ่ายให้หน่วยบริการสาธารณสุข"


def test_monthly_report_endpoint_returns_rows_and_receipts_summary(monkeypatch):
    import main

    columns = ["payroll_item_id", "employee_id", "prefix", "first_name", "last_name", "department_name",
               "organization_id", "organization_name", "employee_type", "position_name",
               "base_salary", "total_earnings", "total_deductions", "net_pay", "batch_status",
               "pay_item_code", "pay_item_name", "pay_item_category", "amount"]
    data = [
        (1, 10, "นาย", "ก", "ข", "กองคลัง", 1, "เทศบาลเมืองตาคลี", "CIVIL_SERVANT", "นักวิชาการ",
         30000, 31000, 500, 30500, "DRAFT", "EXTRA_PAY", "เงินเพิ่ม", "EARNING", 1000),
        (2, 11, "นาย", "ค", "ง", "กองสาธารณสุขและสิ่งแวดล้อม", 2, "ศูนย์บริการสาธารณสุข", "GENERAL_EMPLOYEE",
         "พนักงาน", 9000, 9000, 0, 9000, "SUBMITTED", None, None, None, None),
    ]
    queries = []

    def fake_fetch(sql, params=None):
        queries.append(sql)
        return data, columns

    monkeypatch.setattr(main.db, "fetch", fake_fetch)
    result = main.get_monthly_payroll_report(2026, 12, None, None, {"id": 1, "role": "admin"})
    summary = {item["no"]: item["amount"] for item in result["data"]["receipts_summary"]}
    assert "batch.status IN" not in queries[0]  # drafts and pending batches are reported too
    assert [row["batch_status"] for row in result["data"]["rows"]] == ["DRAFT", "SUBMITTED"]
    assert len(result["data"]["rows"]) == 2
    assert result["data"]["rows"][0]["employee_type"] == "CIVIL_SERVANT"
    assert summary[1] == 30000 and summary[2] == 1000 and summary[5] == 0
    assert summary[11] == 9000


def test_school_rows_are_base_salary_plus_every_earning_line_of_the_organization():
    school = "โรงเรียนเทศบาลตาคลี (ขุนตาคลีคณะกิจ)"
    day_care_school = "ศูนย์พัฒนาเด็กเล็กโรงเรียนเทศบาลตาคลี (ขุนตาคลีคณะกิจ)"
    day_care = "ศูนย์พัฒนาเด็กเล็กเทศบาลเมืองตาคลี (บ้านโพนทอง)"
    teacher = make_row("CIVIL_SERVANT", 40000, [("EXTRA_PAY", 5600), ("CUSTOM_EARN_A", 3500)], organization=school)
    teacher["lines"].append({"code": "TAX", "category": "DEDUCTION", "amount": 2000})
    rows = [
        teacher,
        make_row("GENERAL_EMPLOYEE", 13900, [("EXTRA_PAY", 700)], organization=day_care_school),
        make_row("GENERAL_EMPLOYEE", 26740, organization=day_care),
        make_row("GENERAL_EMPLOYEE", 9000, [("EXTRA_PAY", 500)]),
    ]
    result = amounts(rows)
    assert result[8] == 49100  # salary + extra pay + วิทยฐานะ; the tax deduction is not added
    assert result[9] == 14600
    assert result[10] == 26740
    assert result[5] == 9000
