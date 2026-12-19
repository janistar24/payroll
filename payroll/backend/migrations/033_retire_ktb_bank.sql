-- Preserve the exact rows involved in the one-time correction before changing them.
CREATE TABLE IF NOT EXISTS public.ktb_bank_cleanup_backup_20261219 AS
SELECT i.id AS payroll_item_id, i.department_batch_id, i.employee_id,
       i.total_deductions, i.net_pay, l.id AS line_id,
       t.code AS line_code, l.amount AS line_amount, NOW() AS backed_up_at
FROM public.payroll_items i
JOIN public.payroll_item_lines l ON l.payroll_item_id = i.id
JOIN public.pay_item_types t ON t.id = l.pay_item_type_id
WHERE t.code IN ('KTB_BANK', 'KTB_LOAN')
  AND i.id IN (
    SELECT payroll_item_id FROM public.payroll_item_lines source_line
    JOIN public.pay_item_types source_type ON source_type.id = source_line.pay_item_type_id
    WHERE source_type.code = 'KTB_BANK'
  );

-- If a row has a different nonzero value in both columns, stop and roll back.
SELECT 1 / CASE WHEN EXISTS (
  SELECT 1 FROM public.payroll_item_lines source_line
  JOIN public.pay_item_types source_type ON source_type.id = source_line.pay_item_type_id
  JOIN public.payroll_item_lines target_line ON target_line.payroll_item_id = source_line.payroll_item_id
  JOIN public.pay_item_types target_type ON target_type.id = target_line.pay_item_type_id
  WHERE source_type.code = 'KTB_BANK' AND target_type.code = 'KTB_LOAN'
    AND target_line.amount <> 0 AND target_line.amount <> source_line.amount
) THEN 0 ELSE 1 END;

-- Invalidate editors holding an older copy of a batch that carries source lines.
-- This is idempotent because no KTB_BANK lines remain after the first run.
UPDATE public.payroll_department_batches batch
SET edit_version = batch.edit_version + 1,
    last_edited_at = NOW()
WHERE batch.id IN (
  SELECT DISTINCT item.department_batch_id
  FROM public.payroll_items item
  JOIN public.payroll_item_lines line ON line.payroll_item_id = item.id
  JOIN public.pay_item_types item_type ON item_type.id = line.pay_item_type_id
  WHERE item_type.code = 'KTB_BANK'
)
RETURNING batch.id, batch.status, batch.review_state, batch.edit_version;

-- A zero-valued destination receives the source amount first.
UPDATE public.payroll_item_lines target_line
SET amount = source_line.amount
FROM public.payroll_item_lines source_line,
     public.pay_item_types source_type,
     public.pay_item_types target_type
WHERE source_line.pay_item_type_id = source_type.id
  AND target_line.pay_item_type_id = target_type.id
  AND source_type.code = 'KTB_BANK' AND target_type.code = 'KTB_LOAN'
  AND target_line.payroll_item_id = source_line.payroll_item_id
  AND target_line.amount = 0
RETURNING target_line.id, target_line.payroll_item_id, target_line.amount;

-- Where the destination now has the same amount, the source is an exact duplicate.
DELETE FROM public.payroll_item_lines source_line
USING public.payroll_item_lines target_line,
      public.pay_item_types source_type,
      public.pay_item_types target_type
WHERE source_line.pay_item_type_id = source_type.id
  AND target_line.pay_item_type_id = target_type.id
  AND source_type.code = 'KTB_BANK' AND target_type.code = 'KTB_LOAN'
  AND target_line.payroll_item_id = source_line.payroll_item_id
  AND target_line.amount = source_line.amount
RETURNING source_line.id, source_line.payroll_item_id, source_line.amount;

-- If there was no destination line, relabel the existing source line without changing its amount.
UPDATE public.payroll_item_lines source_line
SET pay_item_type_id = target_type.id
FROM public.pay_item_types source_type, public.pay_item_types target_type
WHERE source_line.pay_item_type_id = source_type.id
  AND source_type.code = 'KTB_BANK' AND target_type.code = 'KTB_LOAN'
  AND NOT EXISTS (
    SELECT 1 FROM public.payroll_item_lines target_line
    WHERE target_line.payroll_item_id = source_line.payroll_item_id
      AND target_line.pay_item_type_id = target_type.id
  )
RETURNING source_line.id, source_line.payroll_item_id, source_line.amount;

-- Zero-only legacy source rows carry no money and can be removed.
DELETE FROM public.payroll_item_lines line
USING public.pay_item_types source_type
WHERE line.pay_item_type_id = source_type.id
  AND source_type.code = 'KTB_BANK' AND line.amount = 0
RETURNING line.id, line.payroll_item_id;

-- Recompute stored totals for every affected employee, using remaining deduction lines.
UPDATE public.payroll_items item
SET total_deductions = calc.deductions,
    net_pay = item.total_earnings - calc.deductions
FROM (
  SELECT backup.payroll_item_id,
         COALESCE(SUM(line.amount) FILTER (WHERE item_type.category = 'DEDUCTION'), 0) AS deductions
  FROM (SELECT DISTINCT payroll_item_id FROM public.ktb_bank_cleanup_backup_20261219) backup
  LEFT JOIN public.payroll_item_lines line ON line.payroll_item_id = backup.payroll_item_id
  LEFT JOIN public.pay_item_types item_type ON item_type.id = line.pay_item_type_id
  GROUP BY backup.payroll_item_id
) calc
WHERE item.id = calc.payroll_item_id
  AND (item.total_deductions IS DISTINCT FROM calc.deductions
       OR item.net_pay IS DISTINCT FROM item.total_earnings - calc.deductions)
RETURNING item.id, item.department_batch_id, item.total_deductions, item.net_pay;

-- Leave a human-readable, idempotent correction note for each affected employee.
INSERT INTO public.payroll_change_notes
  (department_batch_id, employee_id, employee_name, field_code,
   old_value, new_value, reason, changed_by_id, editor_name)
SELECT source.department_batch_id, source.employee_id,
       CONCAT(COALESCE(employee.prefix, ''), employee.first_name, ' ', employee.last_name),
       CASE WHEN target.line_id IS NULL THEN 'KTB_LOAN' ELSE 'KTB_BANK' END,
       CASE WHEN target.line_id IS NULL THEN 0 ELSE source.line_amount END,
       CASE WHEN target.line_id IS NULL THEN source.line_amount ELSE 0 END,
       'ปรับข้อมูลรายการธนาคารกรุงไทยที่บันทึกซ้ำหรือผิดคอลัมน์',
       NULL, 'ระบบ PayFlow'
FROM public.ktb_bank_cleanup_backup_20261219 source
JOIN public.employees employee ON employee.id = source.employee_id
LEFT JOIN public.ktb_bank_cleanup_backup_20261219 target
  ON target.payroll_item_id = source.payroll_item_id AND target.line_code = 'KTB_LOAN'
WHERE source.line_code = 'KTB_BANK' AND source.line_amount <> 0
  AND NOT EXISTS (
    SELECT 1 FROM public.payroll_change_notes note
    WHERE note.department_batch_id = source.department_batch_id
      AND note.employee_id = source.employee_id
      AND note.reason = 'ปรับข้อมูลรายการธนาคารกรุงไทยที่บันทึกซ้ำหรือผิดคอลัมน์'
  );

-- Remove the retired code from every current and historical column selection.
UPDATE public.payroll_department_batches batch
SET visible_pay_item_codes = batch.visible_pay_item_codes - 'KTB_BANK'
WHERE batch.visible_pay_item_codes ? 'KTB_BANK'
RETURNING batch.id, batch.status, batch.review_state, batch.visible_pay_item_codes;

-- A missing destination on an unexpected batch leaves a FK reference and aborts this transaction.
DELETE FROM public.pay_item_types WHERE code = 'KTB_BANK'
RETURNING id, code, name;

UPDATE public.pay_item_types
SET name = 'เพื่อชำระหนี้ธนาคารกรุงไทย'
WHERE code = 'KTB_LOAN' AND name <> 'เพื่อชำระหนี้ธนาคารกรุงไทย'
RETURNING id, code, name;
