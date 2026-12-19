-- A batch with no saved column list used to show every active pay item type, so a column
-- one department created appeared in the others. Give each such batch an explicit list:
-- the standard items plus any item that holds a non-zero amount in that batch.
-- Safe to run again: only batches whose list is still empty are changed, amounts are untouched.
UPDATE public.payroll_department_batches batch
SET visible_pay_item_codes = (
    SELECT to_jsonb(array_agg(codes.code ORDER BY codes.position))
    FROM (
        SELECT standard.code, standard.position
        FROM unnest(ARRAY['EXTRA_PAY', 'POS_ALLOW', 'KTB_LOAN', 'TAX', 'SSF', 'FUNERAL_FUND', 'KTB_BANK', 'SAVINGS_BANK_LOAN'])
            WITH ORDINALITY AS standard(code, position)
        UNION
        SELECT item_type.code, 100 + item_type.id
        FROM public.payroll_items item
        JOIN public.payroll_item_lines line ON line.payroll_item_id = item.id
        JOIN public.pay_item_types item_type ON item_type.id = line.pay_item_type_id
        WHERE item.department_batch_id = batch.id
          AND line.amount <> 0
          AND item_type.code <> ALL (ARRAY['EXTRA_PAY', 'POS_ALLOW', 'KTB_LOAN', 'TAX', 'SSF', 'FUNERAL_FUND', 'KTB_BANK', 'SAVINGS_BANK_LOAN'])
    ) codes
)
WHERE batch.visible_pay_item_codes IS NULL;
