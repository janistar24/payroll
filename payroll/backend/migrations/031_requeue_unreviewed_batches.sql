-- Batches submitted before the reviewer step existed were marked as reviewed
-- although nobody checked them (no reviewed_at). Put them in the reviewer queue.
-- Safe to run again: a real review always records reviewed_at.
UPDATE public.payroll_department_batches
SET review_state = 'PENDING_REVIEW'
WHERE status = 'SUBMITTED'
  AND reviewed_at IS NULL
  AND review_state <> 'PENDING_REVIEW'
  AND is_current = TRUE;
