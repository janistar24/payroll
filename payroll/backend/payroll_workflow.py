import json
from decimal import ROUND_HALF_UP, Decimal

from DBHelper import DBHelper


STANDARD_PAY_ITEM_CATEGORIES = {
    "EXTRA_PAY": "EARNING",
    "POS_ALLOW": "EARNING",
    "KTB_LOAN": "DEDUCTION",
    "TAX": "DEDUCTION",
    "SSF": "DEDUCTION",
    "FUNERAL_FUND": "DEDUCTION",
    "SAVINGS_BANK_LOAN": "DEDUCTION",
}
STANDARD_PAY_ITEM_CODES = set(STANDARD_PAY_ITEM_CATEGORIES)


class StalePayrollVersionError(ValueError):
    """Raised when another user saved a newer version of the same batch."""


class PayrollWorkflow:
    def __init__(self):
        self.db = DBHelper()

    def create_or_get_department_batch(self, year, month, pay_date, note, created_by_id, department_id):
        """Use one current batch per department/month so every authorised editor shares it."""
        with self.db.transaction() as cursor:
            cursor.execute(
                "SELECT id FROM public.departments WHERE id = %s AND is_active = TRUE",
                (department_id,)
            )
            if cursor.fetchone() is None:
                raise ValueError("ไม่พบฝ่ายที่เปิดใช้งาน")
            cursor.execute(
                "SELECT id FROM public.payroll_periods WHERE year = %s AND month = %s FOR UPDATE",
                (year, month)
            )
            existing_period = cursor.fetchone()
            if existing_period is not None:
                period_id = existing_period[0]
                cursor.execute(
                    """SELECT id FROM public.payroll_department_batches
                       WHERE payroll_period_id = %s AND department_id = %s AND is_current = TRUE
                       FOR UPDATE""",
                    (period_id, department_id)
                )
                existing_batch = cursor.fetchone()
                if existing_batch is not None:
                    return {"period_id": period_id, "batch_id": existing_batch[0], "existing": True}
            else:
                cursor.execute(
                    """
                    INSERT INTO public.payroll_periods (year, month, pay_date, note, status, created_by_id, created_at, updated_at)
                    VALUES (%s, %s, %s, %s, 'DRAFT', %s, NOW(), NOW())
                    RETURNING id
                    """,
                    (year, month, pay_date, note, created_by_id),
                )
                period_id = cursor.fetchone()[0]
            cursor.execute(
                """
                INSERT INTO public.payroll_department_batches (
                    payroll_period_id, department_id, status, created_at, visible_pay_item_codes
                )
                SELECT %s, %s, 'DRAFT', NOW(), (
                    SELECT prev.visible_pay_item_codes
                    FROM public.payroll_department_batches prev
                    JOIN public.payroll_periods prev_period ON prev_period.id = prev.payroll_period_id
                    JOIN public.payroll_periods this_period ON this_period.id = %s
                    WHERE prev.department_id = %s AND prev.is_current = TRUE
                      AND (prev_period.year, prev_period.month) < (this_period.year, this_period.month)
                    ORDER BY prev_period.year DESC, prev_period.month DESC LIMIT 1
                )
                RETURNING id
                """,
                (period_id, department_id, period_id, department_id),
            )
            return {"period_id": period_id, "batch_id": cursor.fetchone()[0], "existing": False}

    def create_revision(self, batch_id, revision_type, reason, actor_id):
        with self.db.transaction() as cursor:
            cursor.execute("SELECT payroll_period_id, department_id, status, revision_number, is_current FROM public.payroll_department_batches WHERE id=%s FOR UPDATE", (batch_id,))
            source = cursor.fetchone()
            if source is None or source[2] not in {"APPROVED", "PAID"} or not source[4]:
                raise ValueError("สร้างฉบับแก้ไขได้เฉพาะรายการที่อนุมัติแล้ว")
            cursor.execute("UPDATE public.payroll_department_batches SET is_current=FALSE WHERE payroll_period_id=%s AND department_id=%s AND is_current=TRUE", (source[0], source[1]))
            cursor.execute("""INSERT INTO public.payroll_department_batches (payroll_period_id,department_id,status,created_at,revision_number,parent_batch_id,revision_type,revision_reason,revision_created_by_id,is_current,visible_pay_item_codes,employee_order)
                              SELECT %s,%s,'DRAFT',NOW(),%s,%s,%s,%s,%s,TRUE,visible_pay_item_codes,employee_order
                              FROM public.payroll_department_batches WHERE id=%s RETURNING id""", (source[0],source[1],source[3]+1,batch_id,revision_type,reason.strip(),actor_id,batch_id))
            revision_id=cursor.fetchone()[0]
            cursor.execute("""INSERT INTO public.payroll_items (
                                  payroll_period_id,department_batch_id,department_id,employee_id,
                                  base_salary,calculation_method,full_month_salary,
                                  calculation_base_days,payable_days,calculation_start_date,
                                  calculation_end_date,calculation_reason,
                                  total_earnings,total_deductions,net_pay,created_at)
                              SELECT payroll_period_id,%s,department_id,employee_id,
                                  base_salary,calculation_method,full_month_salary,
                                  calculation_base_days,payable_days,calculation_start_date,
                                  calculation_end_date,calculation_reason,
                                  total_earnings,total_deductions,net_pay,NOW()
                              FROM public.payroll_items WHERE department_batch_id=%s""", (revision_id,batch_id))
            cursor.execute("""INSERT INTO public.payroll_item_lines (payroll_item_id,pay_item_type_id,amount)
                              SELECT new.id,line.pay_item_type_id,line.amount FROM public.payroll_item_lines line JOIN public.payroll_items old ON old.id=line.payroll_item_id JOIN public.payroll_items new ON new.department_batch_id=%s AND new.employee_id=old.employee_id WHERE old.department_batch_id=%s""", (revision_id,batch_id))
            # Keep intentional removals in the revised version as well.  Without
            # this, employees removed from the original batch return after a
            # refresh of the newly created revision.
            cursor.execute(
                """INSERT INTO public.payroll_batch_employee_exclusions (department_batch_id, employee_id)
                   SELECT %s, employee_id
                   FROM public.payroll_batch_employee_exclusions
                   WHERE department_batch_id = %s
                   ON CONFLICT (department_batch_id, employee_id) DO NOTHING""",
                (revision_id, batch_id),
            )
            return revision_id

    def restore_revision(self, current_batch_id, source_batch_id, actor_id):
        """Create a new draft from an immutable historical version."""
        if current_batch_id == source_batch_id:
            raise ValueError("ฉบับที่เลือกเป็นฉบับปัจจุบันอยู่แล้ว")
        with self.db.transaction() as cursor:
            cursor.execute(
                """SELECT id, payroll_period_id, department_id, is_current
                   FROM public.payroll_department_batches
                   WHERE id = %s FOR UPDATE""",
                (current_batch_id,),
            )
            current = cursor.fetchone()
            if current is None or not current[3]:
                raise ValueError("ไม่พบฉบับปัจจุบัน หรือมีผู้ใช้อื่นเปลี่ยนฉบับไปแล้ว")
            cursor.execute(
                """SELECT id, payroll_period_id, department_id, revision_number,
                          visible_pay_item_codes, employee_order
                   FROM public.payroll_department_batches
                   WHERE id = %s FOR UPDATE""",
                (source_batch_id,),
            )
            source = cursor.fetchone()
            if source is None or source[1] != current[1] or source[2] != current[2]:
                raise ValueError("ฉบับที่เลือกไม่ได้อยู่ในรอบเงินเดือนและฝ่ายเดียวกัน")

            cursor.execute(
                """SELECT COALESCE(MAX(revision_number), 0) + 1
                   FROM public.payroll_department_batches
                   WHERE payroll_period_id = %s AND department_id = %s""",
                (current[1], current[2]),
            )
            next_revision = cursor.fetchone()[0]
            cursor.execute(
                """UPDATE public.payroll_department_batches
                   SET is_current = FALSE
                   WHERE payroll_period_id = %s AND department_id = %s AND is_current = TRUE""",
                (current[1], current[2]),
            )
            cursor.execute(
                """INSERT INTO public.payroll_department_batches (
                       payroll_period_id, department_id, status, created_at,
                       revision_number, parent_batch_id, revision_type,
                       revision_reason, revision_created_by_id, is_current,
                       visible_pay_item_codes, employee_order, edit_version,
                       last_edited_at, last_edited_by_id
                   ) VALUES (%s, %s, 'DRAFT', NOW(), %s, %s,
                             'กู้คืนฉบับก่อน', %s, %s, TRUE, %s, %s, 0, NOW(), %s)
                   RETURNING id""",
                (
                    current[1], current[2], next_revision, current_batch_id,
                    f"กู้คืนข้อมูลจากฉบับครั้งที่ {source[3] or 0}", actor_id,
                    json.dumps(source[4]) if source[4] is not None else None,
                    json.dumps(source[5]) if source[5] is not None else '[]',
                    actor_id,
                ),
            )
            restored_id = cursor.fetchone()[0]
            cursor.execute(
                """INSERT INTO public.payroll_items (
                       payroll_period_id, department_batch_id, department_id,
                       employee_id, base_salary, calculation_method,
                       full_month_salary, calculation_base_days, payable_days,
                       calculation_start_date, calculation_end_date,
                       calculation_reason, total_earnings,
                       total_deductions, net_pay, created_at
                   )
                   SELECT payroll_period_id, %s, department_id, employee_id,
                          base_salary, calculation_method, full_month_salary,
                          calculation_base_days, payable_days,
                          calculation_start_date, calculation_end_date,
                          calculation_reason, total_earnings, total_deductions,
                          net_pay, NOW()
                   FROM public.payroll_items
                   WHERE department_batch_id = %s""",
                (restored_id, source_batch_id),
            )
            cursor.execute(
                """INSERT INTO public.payroll_item_lines (
                       payroll_item_id, pay_item_type_id, amount
                   )
                   SELECT restored_item.id, line.pay_item_type_id, line.amount
                   FROM public.payroll_item_lines line
                   JOIN public.payroll_items source_item
                     ON source_item.id = line.payroll_item_id
                   JOIN public.payroll_items restored_item
                     ON restored_item.department_batch_id = %s
                    AND restored_item.employee_id = source_item.employee_id
                   WHERE source_item.department_batch_id = %s""",
                (restored_id, source_batch_id),
            )
            cursor.execute(
                """INSERT INTO public.payroll_batch_employee_exclusions (
                       department_batch_id, employee_id
                   )
                   SELECT %s, employee_id
                   FROM public.payroll_batch_employee_exclusions
                   WHERE department_batch_id = %s
                   ON CONFLICT (department_batch_id, employee_id) DO NOTHING""",
                (restored_id, source_batch_id),
            )
            return restored_id

    def update_visible_columns(self, batch_id, department_id, codes, actor_id):
        with self.db.transaction() as cursor:
            cursor.execute(
                "SELECT status, is_current FROM public.payroll_department_batches WHERE id=%s AND department_id=%s FOR UPDATE",
                (batch_id, department_id),
            )
            batch = cursor.fetchone()
            if batch is None:
                raise ValueError("ไม่พบรายการฝ่ายของรอบเงินเดือน")
            if batch[0] == "APPROVED" or not batch[1]:
                raise ValueError("รายการนี้อนุมัติแล้ว จึงไม่สามารถแก้ไขคอลัมน์ได้")
            if codes:
                cursor.execute(
                    "SELECT code FROM public.pay_item_types WHERE is_active=TRUE AND code = ANY(%s)",
                    (codes,),
                )
                valid_codes = {row[0] for row in cursor.fetchall()}
                if valid_codes != set(codes):
                    raise ValueError("พบประเภทรายการรับหรือรายการหักที่ไม่ถูกต้อง")
            cursor.execute(
                """UPDATE public.payroll_department_batches
                   SET visible_pay_item_codes=%s::jsonb, last_edited_at=NOW(), last_edited_by_id=%s
                   WHERE id=%s""",
                (json.dumps(codes), actor_id, batch_id),
            )
            return codes

    def save_batch_items(
        self,
        batch_id,
        department_id,
        rows,
        change_notes=None,
        changed_by_id=None,
        expected_version=None,
    ):
        change_notes = change_notes or []
        with self.db.transaction() as cursor:
            cursor.execute(
                """
                SELECT batch.id, batch.status, batch.is_current, batch.edit_version
                FROM public.payroll_department_batches batch
                WHERE batch.id = %s AND batch.department_id = %s
                FOR UPDATE
                """,
                (batch_id, department_id),
            )
            batch = cursor.fetchone()
            if batch is None:
                raise ValueError("ไม่พบรายการฝ่ายของรอบเงินเดือน")
            if batch[1] == "APPROVED" or not batch[2]:
                raise ValueError("รายการนี้อนุมัติแล้ว จึงไม่สามารถบันทึกทับได้")
            current_version = int(batch[3] or 0)
            if expected_version is not None and int(expected_version) != current_version:
                raise StalePayrollVersionError(
                    "ข้อมูลรอบเงินเดือนถูกแก้ไขและบันทึกโดยผู้ใช้อื่นแล้ว กรุณาโหลดข้อมูลล่าสุดก่อนแก้ไขอีกครั้ง"
                )

            if changed_by_id is None:
                raise ValueError("ไม่พบผู้แก้ไขข้อมูล")

            employee_ids = [row["employee_id"] for row in rows]
            if len(employee_ids) != len(set(employee_ids)):
                raise ValueError("พบข้อมูลพนักงานซ้ำในตารางเงินเดือน")
            cursor.execute(
                "SELECT id, base_salary FROM public.employees WHERE department_id = %s AND status = 'ACTIVE'",
                (department_id,),
            )
            active_department_salaries = dict(cursor.fetchall())
            salaries = {employee_id: active_department_salaries[employee_id] for employee_id in employee_ids if employee_id in active_department_salaries}
            # An employee can leave after being included in this period. Keep
            # their existing payroll row editable without allowing a new
            # inactive employee to be added to the batch.
            cursor.execute(
                """SELECT item.employee_id, COALESCE(item.full_month_salary, item.base_salary)
                   FROM public.payroll_items item
                   JOIN public.employees employee ON employee.id = item.employee_id
                   WHERE item.department_batch_id = %s
                     AND employee.status <> 'ACTIVE'""",
                (batch_id,),
            )
            for inactive_id, saved_full_salary in cursor.fetchall():
                if inactive_id in employee_ids:
                    salaries[inactive_id] = saved_full_salary
            if len(salaries) != len(set(employee_ids)):
                raise ValueError("พบพนักงานที่ไม่อยู่ในฝ่ายหรือไม่ได้ใช้งาน")
            cursor.execute(
                "UPDATE public.payroll_department_batches SET employee_order=%s::jsonb WHERE id=%s",
                (json.dumps(employee_ids), batch_id),
            )
            active_department_employee_ids = set(active_department_salaries)

            cursor.execute(
                """
                SELECT item.employee_id, item_type.code, line.amount
                FROM public.payroll_items item
                JOIN public.payroll_item_lines line ON line.payroll_item_id = item.id
                JOIN public.pay_item_types item_type ON item_type.id = line.pay_item_type_id
                WHERE item.department_batch_id = %s
                """,
                (batch_id,),
            )
            saved_lines = {
                (employee_id, code): Decimal(str(amount))
                for employee_id, code, amount in cursor.fetchall()
            }
            cursor.execute(
                "SELECT employee_id, base_salary FROM public.payroll_items WHERE department_batch_id = %s",
                (batch_id,),
            )
            saved_item_salaries = {
                employee_id: Decimal(str(base_salary))
                for employee_id, base_salary in cursor.fetchall()
            }
            saved_employee_ids = set(saved_item_salaries)

            # Remember staff intentionally removed from this payroll batch.  Without
            # this, the live employee directory would add them back after a refresh.
            if employee_ids:
                cursor.execute(
                    "DELETE FROM public.payroll_batch_employee_exclusions WHERE department_batch_id = %s AND employee_id = ANY(%s)",
                    (batch_id, employee_ids),
                )
            cursor.execute(
                """
                INSERT INTO public.payroll_batch_employee_exclusions (department_batch_id, employee_id)
                SELECT %s, employee.id
                FROM public.employees employee
                WHERE employee.department_id = %s
                  AND employee.status = 'ACTIVE'
                  AND (CARDINALITY(%s::integer[]) = 0 OR employee.id <> ALL(%s::integer[]))
                ON CONFLICT (department_batch_id, employee_id) DO NOTHING
                """,
                (batch_id, department_id, employee_ids, employee_ids),
            )

            cursor.execute("SELECT id FROM public.payroll_items WHERE department_batch_id = %s", (batch_id,))
            previous_item_ids = [record[0] for record in cursor.fetchall()]
            if previous_item_ids:
                cursor.execute("DELETE FROM public.payroll_item_lines WHERE payroll_item_id = ANY(%s)", (previous_item_ids,))
            cursor.execute("DELETE FROM public.payroll_items WHERE department_batch_id = %s", (batch_id,))

            all_line_codes = {code for row in rows for code in row.get("lines", {})}
            if all_line_codes:
                cursor.execute(
                    """SELECT code, category
                       FROM public.pay_item_types
                       WHERE code = ANY(%s)
                         AND (is_active = TRUE OR code = ANY(%s))""",
                    (list(all_line_codes), list(STANDARD_PAY_ITEM_CODES)),
                )
                line_categories = dict(cursor.fetchall())
                if len(line_categories) != len(all_line_codes):
                    invalid_codes = sorted(all_line_codes - set(line_categories))
                    raise ValueError(f"พบประเภทรายการรับหรือรายการหักที่ไม่ถูกต้อง: {', '.join(invalid_codes)}")
                wrong_standard_categories = sorted(
                    code for code, expected_category in STANDARD_PAY_ITEM_CATEGORIES.items()
                    if code in line_categories and line_categories[code] != expected_category
                )
                if wrong_standard_categories:
                    raise ValueError(
                        "การตั้งค่ารายการรับหรือรายการหักไม่ถูกต้อง กรุณาติดต่อผู้ดูแลระบบ: "
                        + ", ".join(wrong_standard_categories)
                    )
            else:
                line_categories = {}

            incoming_lines = {
                (row["employee_id"], code): Decimal(str(amount))
                for row in rows
                for code, amount in row.get("lines", {}).items()
            }
            incoming_salaries = {
                row["employee_id"]: Decimal(str(row.get("base_salary", salaries[row["employee_id"]])))
                for row in rows
            }
            expected_old_salaries = {
                employee_id: saved_item_salaries.get(employee_id, Decimal(str(salaries[employee_id])))
                for employee_id in incoming_salaries
            }
            changed_salary_employee_ids = {
                employee_id
                for employee_id, incoming_salary in incoming_salaries.items()
                if expected_old_salaries[employee_id] != incoming_salary
            }
            changed_keys = {
                key
                for key in set(saved_lines) | set(incoming_lines)
                if key[0] in set(employee_ids) and saved_lines.get(key, Decimal("0")) != incoming_lines.get(key, Decimal("0"))
            }
            notes_by_key = {}
            membership_notes = []
            for note in change_notes:
                employee_id = note["employee_id"]
                field_code = note["field_code"]
                if employee_id not in set(employee_ids) | saved_employee_ids | active_department_employee_ids:
                    raise ValueError("พบประวัติการแก้ไขของพนักงานที่ไม่อยู่ในรอบเงินเดือน")
                reason = str(note.get("reason") or "").strip()
                if field_code in {"__EMPLOYEE_ADDED__", "__EMPLOYEE_REMOVED__"}:
                    is_valid_add = (
                        field_code == "__EMPLOYEE_ADDED__"
                        and employee_id in set(employee_ids)
                        and employee_id not in saved_employee_ids
                    )
                    is_valid_remove = (
                        field_code == "__EMPLOYEE_REMOVED__"
                        and employee_id in (saved_employee_ids | active_department_employee_ids)
                        and employee_id not in set(employee_ids)
                    )
                    if not (is_valid_add or is_valid_remove):
                        raise ValueError("รายการเพิ่มหรือนำพนักงานออกไม่ตรงกับข้อมูลล่าสุด")
                    membership_notes.append({
                        **note,
                        "reason": reason or (
                            "เพิ่มพนักงานเข้าตารางเงินเดือน"
                            if is_valid_add else "นำพนักงานออกจากรอบเงินเดือนนี้"
                        ),
                        "old_value": Decimal("0") if is_valid_add else Decimal("1"),
                        "new_value": Decimal("1") if is_valid_add else Decimal("0"),
                    })
                    continue
                if field_code == "BASE_SALARY":
                    if employee_id not in changed_salary_employee_ids:
                        raise ValueError("รายการแก้ไขเงินเดือนไม่ตรงกับข้อมูลล่าสุด")
                    if not reason:
                        raise ValueError("กรุณาระบุเหตุผลการจ่ายเงินเดือนไม่เต็มเดือน")
                    normalized = {
                        **note,
                        "reason": reason,
                        "old_value": Decimal(str(note["old_value"])),
                        "new_value": Decimal(str(note["new_value"])),
                    }
                    notes_by_key.setdefault((employee_id, field_code), []).append(normalized)
                    continue
                if field_code not in line_categories and (employee_id, field_code) not in saved_lines:
                    raise ValueError("พบประเภทรายการในประวัติการแก้ไขที่ไม่ถูกต้อง")
                if not reason:
                    raise ValueError("กรุณาระบุเหตุผลของรายการที่แก้ไขให้ครบถ้วน")
                normalized = {
                    **note,
                    "reason": reason,
                    "old_value": Decimal(str(note["old_value"])),
                    "new_value": Decimal(str(note["new_value"])),
                }
                notes_by_key.setdefault((employee_id, field_code), []).append(normalized)

            for key in changed_keys:
                notes = notes_by_key.get(key, [])
                if not notes:
                    raise ValueError("กรุณาระบุเหตุผลของยอดเงินที่เปลี่ยนแปลงทุกช่อง")
                expected_old = saved_lines.get(key, Decimal("0"))
                expected_new = incoming_lines.get(key, Decimal("0"))
                if notes[0]["old_value"] != expected_old or notes[-1]["new_value"] != expected_new:
                    raise ValueError("ค่าเดิมหรือค่าใหม่ในประวัติการแก้ไขไม่ตรงกับข้อมูลล่าสุด กรุณาโหลดหน้าใหม่")
                if any(left["new_value"] != right["old_value"] for left, right in zip(notes, notes[1:])):
                    raise ValueError("ลำดับประวัติการแก้ไขไม่ต่อเนื่อง กรุณาโหลดหน้าใหม่")

            for employee_id in changed_salary_employee_ids:
                notes = notes_by_key.get((employee_id, "BASE_SALARY"), [])
                if not notes:
                    raise ValueError("กรุณาระบุเหตุผลการเปลี่ยนแปลงเงินเดือนของรอบนี้")
                if notes[0]["old_value"] != expected_old_salaries[employee_id] or notes[-1]["new_value"] != incoming_salaries[employee_id]:
                    raise ValueError("ค่าเดิมหรือค่าใหม่ของเงินเดือนไม่ตรงกับข้อมูลล่าสุด กรุณาโหลดหน้าใหม่")
                if any(left["new_value"] != right["old_value"] for left, right in zip(notes, notes[1:])):
                    raise ValueError("ลำดับประวัติการแก้ไขเงินเดือนไม่ต่อเนื่อง กรุณาโหลดหน้าใหม่")

            item_payload = []
            line_payload = []
            for row in rows:
                full_month_salary = Decimal(str(salaries[row["employee_id"]])).quantize(Decimal("0.01"))
                calculation_method = str(row.get("calculation_method") or "FULL_MONTH").upper()
                if calculation_method == "DAILY":
                    calculation_base_days = int(row.get("calculation_base_days") or 0)
                    payable_days = int(row.get("payable_days") or 0)
                    calculation_start_date = row.get("calculation_start_date")
                    calculation_end_date = row.get("calculation_end_date")
                    calculation_reason = str(row.get("calculation_reason") or "").strip()
                    if calculation_base_days < 1 or calculation_base_days > 31:
                        raise ValueError("จำนวนวันฐานคำนวณต้องอยู่ระหว่าง 1 ถึง 31 วัน")
                    if payable_days < 1 or payable_days > calculation_base_days:
                        raise ValueError("จำนวนวันที่ได้รับค่าจ้างไม่ถูกต้อง")
                    if calculation_start_date is None or calculation_end_date is None:
                        raise ValueError("กรุณาระบุวันที่เริ่มและวันที่สิ้นสุดการคำนวณ")
                    if calculation_start_date > calculation_end_date:
                        raise ValueError("วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด")
                    if payable_days != (calculation_end_date - calculation_start_date).days + 1:
                        raise ValueError("จำนวนวันที่ได้รับค่าจ้างไม่ตรงกับช่วงวันที่ระบุ")
                    if not calculation_reason:
                        raise ValueError("กรุณาระบุเหตุผลการจ่ายเงินเดือนไม่เต็มเดือน")
                    # Multiply first and round half up, the same as the browser.
                    expected_salary = (
                        full_month_salary * Decimal(payable_days) / Decimal(calculation_base_days)
                    ).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                    base_salary = Decimal(str(row.get("base_salary", expected_salary))).quantize(Decimal("0.01"))
                    if base_salary != expected_salary:
                        raise ValueError("ยอดเงินเดือนรายวันไม่ตรงกับจำนวนวันที่ระบุ")
                elif calculation_method == "FULL_MONTH":
                    calculation_method = "FULL_MONTH"
                    calculation_base_days = None
                    payable_days = None
                    calculation_reason = None
                    base_salary = full_month_salary
                else:
                    raise ValueError("รูปแบบการคำนวณเงินเดือนไม่ถูกต้อง")
                line_values = row.get("lines", {})
                earnings = sum(Decimal(str(value)) for code, value in line_values.items() if line_categories[code] == "EARNING")
                deductions = sum(Decimal(str(value)) for code, value in line_values.items() if line_categories[code] == "DEDUCTION")
                total_earnings = base_salary + earnings
                net_pay = total_earnings - deductions
                item_payload.append({
                    "employee_id": row["employee_id"],
                    "base_salary": str(base_salary),
                    "calculation_method": calculation_method,
                    "full_month_salary": str(full_month_salary),
                    "calculation_base_days": calculation_base_days,
                    "payable_days": payable_days,
                    "calculation_start_date": row.get("calculation_start_date").isoformat() if calculation_method == "DAILY" and row.get("calculation_start_date") else None,
                    "calculation_end_date": row.get("calculation_end_date").isoformat() if calculation_method == "DAILY" and row.get("calculation_end_date") else None,
                    "calculation_reason": calculation_reason,
                    "total_earnings": str(total_earnings),
                    "total_deductions": str(deductions),
                    "net_pay": str(net_pay),
                })

            # Insert every employee in one SQL call.  The old approach inserted
            # each person, then each pay line, one round-trip at a time.
            item_ids = {}
            if item_payload:
                cursor.execute(
                    """
                    INSERT INTO public.payroll_items (
                        payroll_period_id, department_batch_id, department_id, employee_id,
                        base_salary, calculation_method, full_month_salary,
                        calculation_base_days, payable_days, calculation_start_date,
                        calculation_end_date, calculation_reason,
                        total_earnings, total_deductions, net_pay, created_at
                    )
                    SELECT batch.payroll_period_id, batch.id, batch.department_id,
                           payload.employee_id, payload.base_salary, payload.calculation_method,
                           payload.full_month_salary, payload.calculation_base_days,
                           payload.payable_days, payload.calculation_start_date,
                           payload.calculation_end_date, payload.calculation_reason,
                           payload.total_earnings,
                           payload.total_deductions, payload.net_pay, NOW()
                    FROM public.payroll_department_batches batch
                    CROSS JOIN jsonb_to_recordset(%s::jsonb) AS payload(
                        employee_id integer, base_salary numeric, calculation_method text,
                        full_month_salary numeric, calculation_base_days integer,
                        payable_days integer, calculation_start_date date,
                        calculation_end_date date, calculation_reason text,
                        total_earnings numeric,
                        total_deductions numeric, net_pay numeric
                    )
                    WHERE batch.id = %s
                    RETURNING employee_id, id
                    """,
                    (json.dumps(item_payload), batch_id),
                )
                item_ids = dict(cursor.fetchall())

            for row in rows:
                item_id = item_ids[row["employee_id"]]
                for code, amount in row.get("lines", {}).items():
                    amount = Decimal(str(amount))
                    if amount != 0:
                        line_payload.append({
                            "payroll_item_id": item_id,
                            "code": code,
                            "amount": str(amount),
                        })

            if line_payload:
                cursor.execute(
                    """
                    INSERT INTO public.payroll_item_lines (payroll_item_id, pay_item_type_id, amount)
                    SELECT payload.payroll_item_id, item_type.id, payload.amount
                    FROM jsonb_to_recordset(%s::jsonb) AS payload(
                        payroll_item_id integer, code text, amount numeric
                    )
                    JOIN public.pay_item_types item_type ON item_type.code = payload.code
                    """,
                    (json.dumps(line_payload),),
                )
                if cursor.rowcount != len(line_payload):
                    raise ValueError("พบประเภทรายการรับหรือรายการหักที่ไม่ถูกต้อง")

            persisted_notes = [
                note
                for key in changed_keys
                for note in notes_by_key.get(key, [])
            ]
            persisted_notes.extend(
                note
                for employee_id in changed_salary_employee_ids
                for note in notes_by_key.get((employee_id, "BASE_SALARY"), [])
            )
            # Membership notes are supplied only by explicit add/remove actions
            # in the UI. Employees populated automatically must not create a
            # misleading audit entry.
            persisted_notes.extend(membership_notes)

            if persisted_notes:
                cursor.execute(
                    """INSERT INTO public.payroll_change_notes
                    (department_batch_id, employee_id, employee_name, field_code,
                     old_value, new_value, reason, changed_by_id, editor_name)
                    SELECT %s, payload.employee_id,
                           CONCAT(COALESCE(employee.prefix, ''), employee.first_name, ' ', employee.last_name),
                           payload.field_code, payload.old_value, payload.new_value,
                           payload.reason, %s, COALESCE(editor.full_name, editor.username)
                    FROM jsonb_to_recordset(%s::jsonb) AS payload(
                        employee_id integer,
                        field_code text,
                        old_value numeric,
                        new_value numeric,
                        reason text
                    )
                    LEFT JOIN public.employees employee ON employee.id = payload.employee_id
                    LEFT JOIN public.users editor ON editor.id = %s""",
                    (
                        batch_id,
                        changed_by_id,
                        json.dumps([
                            {
                                **note,
                                "old_value": str(note["old_value"]),
                                "new_value": str(note["new_value"]),
                            }
                            for note in persisted_notes
                        ]),
                        changed_by_id,
                    ),
                )

            cursor.execute(
                """UPDATE public.payroll_department_batches
                   SET edit_version = edit_version + 1,
                       last_edited_at = NOW(),
                       last_edited_by_id = %s
                   WHERE id = %s
                   RETURNING edit_version""",
                (changed_by_id, batch_id),
            )
            new_version = cursor.fetchone()[0]
            cursor.execute(
                """UPDATE public.payroll_periods
                   SET updated_at = NOW()
                   WHERE id = (
                       SELECT payroll_period_id
                       FROM public.payroll_department_batches
                       WHERE id = %s
                   )""",
                (batch_id,),
            )
            return new_version

    def current_batch_version(self, batch_id):
        data, _ = self.db.fetch(
            "SELECT edit_version FROM public.payroll_department_batches WHERE id = %s",
            (batch_id,),
        )
        if not data:
            raise ValueError("ไม่พบรายการฝ่ายของรอบเงินเดือน")
        return int(data[0][0] or 0)

    def change_batch_status(self, batch_id, action, user_id, reject_reason=None, expected_version=None):
        with self.db.transaction() as cursor:
            cursor.execute("SELECT status, edit_version, is_current, review_state FROM public.payroll_department_batches WHERE id = %s FOR UPDATE", (batch_id,))
            record = cursor.fetchone()
            if record is None:
                raise ValueError("ไม่พบรายการฝ่ายของรอบเงินเดือน")
            current_status = record[0]
            if not record[2]:
                raise ValueError("ฉบับนี้ไม่ใช่ฉบับล่าสุด กรุณาเปิดฉบับปัจจุบัน")
            if expected_version is None or int(expected_version) != int(record[1] or 0):
                raise StalePayrollVersionError("มีผู้ใช้อื่นบันทึกข้อมูลใหม่แล้ว กรุณาตรวจสอบฉบับล่าสุดก่อนดำเนินการ")
            if action == "submit":
                if current_status not in {"DRAFT", "REJECTED"}:
                    raise ValueError("รายการนี้ไม่สามารถส่งอนุมัติได้")
                cursor.execute("SELECT 1 FROM public.users users JOIN public.roles roles ON roles.id = users.role_id WHERE (roles.code = 'reviewer' OR users.can_review_payroll = TRUE) AND users.is_active = TRUE LIMIT 1")
                if cursor.fetchone() is None:
                    raise ValueError("ยังไม่มีผู้ตรวจสอบที่เปิดใช้งาน กรุณาให้แอดมินกำหนดผู้ตรวจสอบก่อน")
                cursor.execute("UPDATE public.payroll_department_batches SET status = 'SUBMITTED', review_state = 'PENDING_REVIEW', reviewed_by_id = NULL, reviewed_at = NULL, submitted_by_id = %s, submitted_at = NOW(), reject_reason = NULL WHERE id = %s", (user_id, batch_id))
            elif action == "review":
                if current_status != "SUBMITTED" or record[3] != "PENDING_REVIEW":
                    raise ValueError("ส่งต่อได้เฉพาะรายการที่รอผู้ตรวจสอบ")
                cursor.execute("UPDATE public.payroll_department_batches SET review_state = 'REVIEWED', reviewed_by_id = %s, reviewed_at = NOW() WHERE id = %s", (user_id, batch_id))
            elif action == "approve":
                if current_status != "SUBMITTED" or record[3] != "REVIEWED":
                    raise ValueError("ผู้ตรวจสอบต้องส่งต่อรายการก่อนผู้บริหารอนุมัติ")
                cursor.execute("UPDATE public.payroll_department_batches SET status = 'APPROVED', approved_by_id = %s, approved_at = NOW() WHERE id = %s", (user_id, batch_id))
                cursor.execute(
                    """
                    INSERT INTO public.payslip_email_deliveries (payroll_item_id, status, created_at, updated_at)
                    SELECT item.id, CASE WHEN employee.email IS NULL OR BTRIM(employee.email) = '' THEN 'FAILED' ELSE 'PENDING' END, NOW(), NOW()
                    FROM public.payroll_items item
                    JOIN public.employees employee ON employee.id = item.employee_id
                    WHERE item.department_batch_id = %s
                    ON CONFLICT (payroll_item_id) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()
                    """,
                    (batch_id,),
                )
            elif action == "reject":
                if current_status != "SUBMITTED":
                    raise ValueError("ส่งกลับแก้ไขได้เฉพาะรายการที่รออนุมัติ")
                cursor.execute("UPDATE public.payroll_department_batches SET status = 'REJECTED', review_state = 'NOT_REQUIRED', reject_reason = %s WHERE id = %s", (reject_reason, batch_id))
            else:
                raise ValueError("คำสั่งเปลี่ยนสถานะไม่ถูกต้อง")

            cursor.execute("UPDATE public.payroll_periods SET updated_at = NOW() WHERE id = (SELECT payroll_period_id FROM public.payroll_department_batches WHERE id = %s)", (batch_id,))
