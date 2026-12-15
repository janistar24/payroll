-- The review right can be added to an existing account without changing its role.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS can_review_payroll BOOLEAN NOT NULL DEFAULT FALSE;

-- Keep the reviewer account that may already exist.
UPDATE public.users
SET can_review_payroll = TRUE
WHERE id = (
  SELECT MIN(users.id)
  FROM public.users users
  JOIN public.roles roles ON roles.id = users.role_id
  WHERE roles.code = 'reviewer' AND users.is_active = TRUE
);

CREATE UNIQUE INDEX IF NOT EXISTS users_single_active_reviewer_idx
  ON public.users ((TRUE))
  WHERE can_review_payroll = TRUE AND is_active = TRUE;
