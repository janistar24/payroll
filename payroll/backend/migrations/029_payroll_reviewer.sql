-- A single organization-wide reviewer checks payroll before director approval.
INSERT INTO public.roles (code, name)
SELECT 'reviewer', 'ผู้ตรวจสอบ'
WHERE NOT EXISTS (SELECT 1 FROM public.roles WHERE code = 'reviewer')
ON CONFLICT DO NOTHING;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.payroll_department_batches
  ADD COLUMN IF NOT EXISTS review_state VARCHAR(20) NOT NULL DEFAULT 'NOT_REQUIRED',
  ADD COLUMN IF NOT EXISTS reviewed_by_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

-- Existing submissions stay in the director queue; only new submissions enter review.
UPDATE public.payroll_department_batches
SET review_state = 'REVIEWED'
WHERE status = 'SUBMITTED' AND review_state = 'NOT_REQUIRED';

ALTER TABLE public.payroll_department_batches
  DROP CONSTRAINT IF EXISTS payroll_batches_review_state_check;
ALTER TABLE public.payroll_department_batches
  ADD CONSTRAINT payroll_batches_review_state_check
  CHECK (review_state IN ('NOT_REQUIRED', 'PENDING_REVIEW', 'REVIEWED'));

CREATE INDEX IF NOT EXISTS payroll_batches_review_queue_idx
  ON public.payroll_department_batches (review_state, payroll_period_id)
  WHERE is_current = TRUE AND status = 'SUBMITTED';
