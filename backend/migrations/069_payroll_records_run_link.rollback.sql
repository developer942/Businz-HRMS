-- Rollback 069: Remove nullable payroll_run_id and salary_structure_id columns from public.payroll_records
-- Does not delete or modify existing salary record rows.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.idx_payroll_records_run_company;

ALTER TABLE public.payroll_records
  DROP COLUMN IF EXISTS salary_structure_id,
  DROP COLUMN IF EXISTS payroll_run_id;

COMMIT;
