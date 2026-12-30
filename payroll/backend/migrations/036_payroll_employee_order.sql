ALTER TABLE public.payroll_department_batches
ADD COLUMN IF NOT EXISTS employee_order jsonb NOT NULL DEFAULT '[]'::jsonb;
