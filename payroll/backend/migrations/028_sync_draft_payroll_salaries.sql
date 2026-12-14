-- Repair full-month draft items left at zero after employee salaries changed.
-- Approved, submitted, historic, and daily-calculated items remain untouched.
WITH updated_items AS (
  UPDATE public.payroll_items AS item
  SET base_salary = employee.base_salary,
      full_month_salary = employee.base_salary,
      total_earnings = item.total_earnings - item.base_salary + employee.base_salary,
      net_pay = item.net_pay - item.base_salary + employee.base_salary
  FROM public.employees AS employee,
       public.payroll_department_batches AS batch
  WHERE item.employee_id = employee.id
    AND item.department_batch_id = batch.id
    AND batch.is_current = TRUE
    AND batch.status IN ('DRAFT', 'REJECTED')
    AND item.calculation_method = 'FULL_MONTH'
    AND item.base_salary = 0
    AND employee.base_salary > 0
  RETURNING item.department_batch_id, item.payroll_period_id
), updated_batches AS (
  UPDATE public.payroll_department_batches AS batch
  SET edit_version = batch.edit_version + 1,
      last_edited_at = NOW()
  WHERE batch.id IN (SELECT DISTINCT department_batch_id FROM updated_items)
  RETURNING batch.payroll_period_id
)
UPDATE public.payroll_periods AS period
SET updated_at = NOW()
WHERE period.id IN (SELECT DISTINCT payroll_period_id FROM updated_batches);
