import uuid

from DBHelper import DBHelper

STANDARD_PAY_ITEM_CODES = (
    "EXTRA_PAY", "POS_ALLOW", "KTB_LOAN", "TAX", "SSF",
    "FUNERAL_FUND", "KTB_BANK", "SAVINGS_BANK_LOAN",
)


def resolve_visible_codes(stored, line_codes):
    """Columns a department's table shows.

    A saved list is the department's own choice and is returned as it is, even when a
    hidden column holds amounts (hiding asks for confirmation and totals still count
    those amounts). A department that never saved a list gets the standard items plus
    every item holding a non-zero amount, never every active type, so another
    department's new column stays hidden.
    """
    if stored is not None:
        return list(stored)
    base = list(STANDARD_PAY_ITEM_CODES)
    return base + sorted(code for code in set(line_codes) if code not in base)


class PayItemTypes:

    def __init__(self):
        self.db = DBHelper()

    def dump(self):
        data, columns = self.db.fetch(
            """
            SELECT
                id,
                code,
                name,
                category,
                is_taxable,
                is_active
            FROM public.pay_item_types
            ORDER BY id
            """
        )
        return [dict(zip(columns, row)) for row in data]

    def create(self, name, category):
        """Create a reusable earning/deduction type without trusting client codes."""
        normalized_name = " ".join(name.split())
        if not normalized_name:
            raise ValueError("กรุณาระบุชื่อรายการ")
        if category not in {"EARNING", "DEDUCTION"}:
            raise ValueError("ประเภทรายการไม่ถูกต้อง")

        with self.db.transaction() as cursor:
            cursor.execute(
                """
                SELECT id, code, name, category, is_taxable, is_active
                FROM public.pay_item_types
                WHERE LOWER(BTRIM(name)) = LOWER(BTRIM(%s)) AND category = %s
                LIMIT 1
                """,
                (normalized_name, category),
            )
            existing = cursor.fetchone()
            if existing:
                columns = tuple(desc.name for desc in cursor.description)
                return dict(zip(columns, existing))

            prefix = "EARN" if category == "EARNING" else "DEDUCT"
            code = f"CUSTOM_{prefix}_{uuid.uuid4().hex[:12].upper()}"
            cursor.execute(
                """
                INSERT INTO public.pay_item_types (code, name, category, is_taxable, is_active)
                VALUES (%s, %s, %s, FALSE, TRUE)
                RETURNING id, code, name, category, is_taxable, is_active
                """,
                (code, normalized_name, category),
            )
            columns = tuple(desc.name for desc in cursor.description)
            return dict(zip(columns, cursor.fetchone()))

    def rename(self, item_type_id, name):
        normalized_name = " ".join(name.split())
        if not normalized_name:
            raise ValueError("กรุณาระบุชื่อรายการ")
        with self.db.transaction() as cursor:
            cursor.execute(
                "SELECT id, code, category FROM public.pay_item_types WHERE id=%s FOR UPDATE",
                (item_type_id,),
            )
            existing = cursor.fetchone()
            if existing is None:
                raise ValueError("ไม่พบประเภทรายการ")
            if not existing[1].startswith("CUSTOM_"):
                raise ValueError("ไม่สามารถแก้ชื่อประเภทรายการมาตรฐานของระบบได้")
            cursor.execute(
                """SELECT 1 FROM public.pay_item_types
                   WHERE id<>%s AND category=%s AND LOWER(BTRIM(name))=LOWER(BTRIM(%s))
                   LIMIT 1""",
                (item_type_id, existing[2], normalized_name),
            )
            if cursor.fetchone() is not None:
                raise ValueError("มีชื่อประเภทรายการนี้อยู่แล้ว")
            cursor.execute(
                """UPDATE public.pay_item_types SET name=%s WHERE id=%s
                   RETURNING id, code, name, category, is_taxable, is_active""",
                (normalized_name, item_type_id),
            )
            columns = tuple(desc.name for desc in cursor.description)
            return dict(zip(columns, cursor.fetchone()))

    def _lock_pair(self, cursor, source_id, target_id):
        if source_id == target_id:
            raise ValueError("ไม่สามารถรวมรายการกับตัวเองได้")
        cursor.execute(
            """SELECT id, code, name, category, is_active
               FROM public.pay_item_types
               WHERE id = ANY(%s)
               ORDER BY id
               FOR UPDATE""",
            ([source_id, target_id],),
        )
        found = {row[0]: row for row in cursor.fetchall()}
        if source_id not in found or target_id not in found:
            raise ValueError("ไม่พบประเภทรายการ")
        source, target = found[source_id], found[target_id]
        if source[3] != target[3]:
            raise ValueError("รวมได้เฉพาะรายการประเภทเดียวกัน (รายการรับกับรายการรับ หรือรายการหักกับรายการหัก)")
        if not target[4]:
            raise ValueError("รายการปลายทางถูกปิดใช้งานอยู่")
        return source, target

    def merge_preview(self, source_id, target_id):
        """Read-only: what merging source into target would move."""
        with self.db.transaction() as cursor:
            source, target = self._lock_pair(cursor, source_id, target_id)
            cursor.execute(
                """SELECT COUNT(*), COUNT(DISTINCT line.payroll_item_id), COALESCE(SUM(line.amount), 0)
                   FROM public.payroll_item_lines line WHERE line.pay_item_type_id = %s""",
                (source_id,),
            )
            lines, employees, total = cursor.fetchone()
            cursor.execute(
                """SELECT COUNT(*) FROM public.payroll_item_lines source_line
                   JOIN public.payroll_item_lines target_line
                     ON target_line.payroll_item_id = source_line.payroll_item_id
                    AND target_line.pay_item_type_id = %s
                   WHERE source_line.pay_item_type_id = %s""",
                (target_id, source_id),
            )
            collisions = cursor.fetchone()[0]
            cursor.execute(
                """SELECT department.name, batch.status, COUNT(DISTINCT batch.id)
                   FROM public.payroll_item_lines line
                   JOIN public.payroll_items item ON item.id = line.payroll_item_id
                   JOIN public.payroll_department_batches batch ON batch.id = item.department_batch_id
                   JOIN public.departments department ON department.id = batch.department_id
                   WHERE line.pay_item_type_id = %s
                   GROUP BY department.name, batch.status
                   ORDER BY department.name, batch.status""",
                (source_id,),
            )
            departments = [{"name": name, "status": status, "batches": count} for name, status, count in cursor.fetchall()]
        return {
            "source": {"id": source[0], "code": source[1], "name": source[2]},
            "target": {"id": target[0], "code": target[1], "name": target[2]},
            "lines": int(lines), "employees": int(employees), "total_amount": str(total),
            "collisions": int(collisions), "departments": departments,
        }

    def merge(self, source_id, target_id):
        """Move every amount of source onto target in one transaction.

        An employee who already has an amount on both gets the two added together.
        The source is hidden from every saved column list; a custom source is also
        deactivated, a standard one stays because the app has fixed fields for it.
        """
        with self.db.transaction() as cursor:
            source, target = self._lock_pair(cursor, source_id, target_id)
            cursor.execute(
                """UPDATE public.payroll_item_lines target_line
                   SET amount = target_line.amount + source_line.amount
                   FROM public.payroll_item_lines source_line
                   WHERE target_line.pay_item_type_id = %s AND source_line.pay_item_type_id = %s
                     AND target_line.payroll_item_id = source_line.payroll_item_id""",
                (target_id, source_id),
            )
            collisions = cursor.rowcount
            cursor.execute(
                """DELETE FROM public.payroll_item_lines source_line
                   USING public.payroll_item_lines target_line
                   WHERE source_line.pay_item_type_id = %s AND target_line.pay_item_type_id = %s
                     AND target_line.payroll_item_id = source_line.payroll_item_id""",
                (source_id, target_id),
            )
            cursor.execute(
                "UPDATE public.payroll_item_lines SET pay_item_type_id = %s WHERE pay_item_type_id = %s",
                (target_id, source_id),
            )
            moved = cursor.rowcount
            cursor.execute(
                """UPDATE public.payroll_department_batches batch
                   SET visible_pay_item_codes = (
                       SELECT COALESCE(jsonb_agg(code ORDER BY first_position), '[]'::jsonb)
                       FROM (
                           SELECT code, MIN(position) AS first_position
                           FROM (
                               SELECT CASE WHEN element.value #>> '{}' = %s THEN %s ELSE element.value #>> '{}' END AS code,
                                      element.position
                               FROM jsonb_array_elements(batch.visible_pay_item_codes) WITH ORDINALITY AS element(value, position)
                           ) mapped
                           GROUP BY code
                       ) deduped
                   )
                   WHERE batch.visible_pay_item_codes IS NOT NULL
                     AND batch.visible_pay_item_codes @> to_jsonb(%s::text)""",
                (source[1], target[1], source[1]),
            )
            if source[1].startswith("CUSTOM_"):
                cursor.execute("UPDATE public.pay_item_types SET is_active = FALSE WHERE id = %s", (source_id,))
        return {
            "source": {"id": source[0], "code": source[1], "name": source[2]},
            "target": {"id": target[0], "code": target[1], "name": target[2]},
            "moved": int(moved), "collisions": int(collisions),
        }
